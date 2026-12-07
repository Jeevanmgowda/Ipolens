/**
 * Trains the listing-gain model on real listed IPOs and measures it honestly.
 *
 *   node scripts/ml/train-listing-gain-model.mjs
 *
 * Reads data/ml/listing-gain-dataset.json (built by build-listing-dataset.mjs) and writes
 * src/services/ml/listingGainModel.trained.json, which the app uses for predictions.
 *
 * Method
 *  - Two stages: "pre-bidding" (GMP, issue size, issue price, SME) for IPOs whose book is not final
 *    yet, and "full" (adds the final overall subscription) once bidding has closed.
 *  - Forecast = GMP % (0 when there is no quote) + a learned correction. The correction is a
 *    gradient-boosted ensemble of shallow regression trees with a Huber loss, so it can learn
 *    non-linear effects the old linear model could not (e.g. SME issues with a 20-40% GMP list
 *    well below it, mainboard issues with a very high GMP list above it, hot books undershoot GMP).
 *  - Recent listings count more: rows are weighted with an exponential time decay whose half-life
 *    is chosen by validation, so the model follows the current market regime.
 *  - 90% ranges come from two more boosted models trained with the pinball (quantile) loss at the
 *    5th and 95th percentile, then widened by conformal calibration so they hold their coverage on
 *    unseen IPOs. Each IPO therefore gets its own range, not one fixed band per segment.
 *  - Chronological evaluation: the newest 20% of listings are held out, never used for fitting or
 *    for choosing settings. Settings (tree depth, leaf size, Huber threshold, half-life, number of
 *    trees) are chosen by expanding-window validation inside the older 80%.
 *  - Shipped models are refitted on all rows with the chosen settings.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fitGbm, evalModel, compactModel } from './gbm-core.mjs';

const root = process.cwd();
const { rows: all, builtAt } = JSON.parse(fs.readFileSync(path.join(root, 'data/ml/listing-gain-dataset.json'), 'utf8'));

// ---------- features (kept in step with src/services/ml/trainedListingGainModel.ts) ----------
const sizeDefault = (() => {
  const s = all.map((r) => r.issueSizeCr || 0).filter((v) => v > 0).sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
})();
const FEATURES = {
  hasGmp: (r) => (r.gmpPct != null ? 1 : 0),
  gmpPct: (r) => r.gmpPct ?? 0,
  isSme: (r) => (r.isSme ? 1 : 0),
  logSize: (r) => Math.log10(Math.max(1, r.issueSizeCr > 0 ? r.issueSizeCr : sizeDefault)),
  logPrice: (r) => Math.log10(Math.max(1, r.issuePrice || 100)),
  // The feed stores the overall subscription for every IPO; the QIB/NII/retail split is mostly
  // missing (stored as 0), so only the total is used.
  logTotal: (r) => Math.log1p(Math.max(0, r.total ?? 0)),
};
const STAGES = {
  'pre-bidding': ['hasGmp', 'gmpPct', 'isSme', 'logSize', 'logPrice'],
  full: ['hasGmp', 'gmpPct', 'isSme', 'logSize', 'logPrice', 'logTotal'],
};
const CLIP = { sme: [-20, 90], main: [-35, 150] };

const anchor = (r) => r.gmpPct ?? 0;
const clip = (isSme, v) => {
  const [lo, hi] = isSme ? CLIP.sme : CLIP.main;
  return Math.min(hi, Math.max(lo, v));
};
const vec = (names, r) => names.map((n) => FEATURES[n](r));

const mae = (e) => e.reduce((s, v) => s + Math.abs(v), 0) / (e.length || 1);
const rmse = (e) => Math.sqrt(e.reduce((s, v) => s + v * v, 0) / (e.length || 1));
const quantile = (a, q) => {
  const s = [...a].sort((x, y) => x - y);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (pos - lo);
};
const r2 = (n) => Number(n.toFixed(2));
const days = (a, b) => (new Date(b) - new Date(a)) / 864e5;

// ---------- chronological split ----------
const rows = [...all].sort((a, b) => a.listingDate.localeCompare(b.listingDate));
const cut = Math.floor(rows.length * 0.8);
const train = rows.slice(0, cut);
const test = rows.slice(cut);

const weights = (data, halfLife) => {
  const last = data.at(-1).listingDate;
  return data.map((r) => (halfLife ? 0.5 ** (days(r.listingDate, last) / halfLife) : 1));
};

function fitPoint(data, names, s, nTrees = s.nTrees) {
  return fitGbm(
    data.map((r) => vec(names, r)),
    data.map((r) => r.listingGainPct - anchor(r)),
    weights(data, s.halfLife),
    { loss: 'huber', delta: s.delta, nTrees, lr: s.lr, depth: s.depth, minLeaf: s.minLeaf }
  );
}
function fitQuantile(data, names, s, q) {
  return fitGbm(
    data.map((r) => vec(names, r)),
    data.map((r) => r.listingGainPct - anchor(r)),
    weights(data, s.halfLife),
    { loss: 'quantile', q, nTrees: 120, lr: 0.05, depth: 2, minLeaf: Math.max(30, s.minLeaf) }
  );
}
// How much of the learned correction is applied, per segment and quote type (chosen by validation):
// 1 = all of it, 0 = none (GMP alone, or a flat 0% without a quote).
const groupOf = (r) => `${r.isSme ? 'sme' : 'mainboard'}-${r.gmpPct != null ? 'gmp' : 'noGmp'}`;
const GROUPS = ['mainboard-gmp', 'mainboard-noGmp', 'sme-gmp', 'sme-noGmp'];
const ALPHAS = [0, 0.25, 0.5, 0.75, 1];
const predictWith = (m, names, r, k, blend) =>
  clip(r.isSme, anchor(r) + (blend?.[groupOf(r)] ?? 1) * evalModel(m, vec(names, r), k));

// ---------- settings search: expanding-window validation inside the training 80% ----------
const MAX_TREES = 300;
const TREE_STEPS = [0, 20, 40, 60, 80, 100, 150, 200, 300];
const GRID = [];
for (const depth of [2, 3])
  for (const delta of [5, 15])
    for (const halfLife of [null, 120, 240, 365]) GRID.push({ depth, minLeaf: 30, delta, halfLife, lr: 0.05 });

function search(names) {
  const folds = [];
  for (let k = 1; k <= 4; k++) {
    const end = Math.floor((train.length * (k + 4)) / 9);
    const vEnd = Math.floor((train.length * (k + 5)) / 9);
    folds.push([train.slice(0, end), train.slice(end, vEnd)]);
  }
  let best = null;
  for (const s of GRID) {
    // Out-of-fold corrections at every tree count.
    const oof = TREE_STEPS.map(() => []);
    for (const [fitRows, valRows] of folds) {
      const m = fitPoint(fitRows, names, s, MAX_TREES);
      for (const r of valRows) TREE_STEPS.forEach((k, i) => oof[i].push([r, evalModel(m, vec(names, r), k)]));
    }
    TREE_STEPS.forEach((k, i) => {
      const blend = {};
      const errs = [];
      for (const g of GROUPS) {
        const items = oof[i].filter(([r]) => groupOf(r) === g);
        let bestA = { a: 1, e: null };
        for (const a of ALPHAS) {
          const e = items.map(([r, c]) => r.listingGainPct - clip(r.isSme, anchor(r) + a * c));
          if (bestA.e == null || mae(e) < mae(bestA.e) - 1e-9) bestA = { a, e };
        }
        blend[g] = bestA.a;
        errs.push(...(bestA.e ?? []));
      }
      const score = mae(errs);
      if (!best || score < best.score - 1e-9) best = { settings: { ...s, nTrees: k }, blend, score };
    });
  }
  // Same folds, GMP-only forecast, for context in the log.
  const gmpErrs = folds.flatMap(([, v]) => v.filter((r) => r.gmpPct != null).map((r) => r.listingGainPct - r.gmpPct));
  return { ...best, gmpValidationMae: mae(gmpErrs) };
}

// ---------- conformalised quantile ranges ----------
function conformalOffset(lo, hi, names, calib) {
  const scores = calib.map((r) => {
    const l = anchor(r) + evalModel(lo, vec(names, r));
    const h = anchor(r) + evalModel(hi, vec(names, r));
    return Math.max(l - r.listingGainPct, r.listingGainPct - h);
  });
  const n = scores.length;
  return quantile(scores, Math.min(1, (0.9 * (n + 1)) / n));
}

function evaluate(point, lo, hi, off, names, set, blend) {
  const pred = (r) => predictWith(point, names, r, point.trees.length, blend);
  const seg = (f) => {
    const s = set.filter(f);
    const g = s.filter((r) => r.gmpPct != null);
    const ng = s.filter((r) => r.gmpPct == null);
    const covered = s.filter((r) => {
      const p = pred(r);
      const l = Math.min(p, clip(r.isSme, anchor(r) + evalModel(lo, vec(names, r)) - off));
      const h = Math.max(p, clip(r.isSme, anchor(r) + evalModel(hi, vec(names, r)) + off));
      return r.listingGainPct >= l - 1e-9 && r.listingGainPct <= h + 1e-9;
    }).length;
    return {
      n: s.length,
      modelMae: r2(mae(s.map((r) => r.listingGainPct - pred(r)))),
      modelRmse: r2(rmse(s.map((r) => r.listingGainPct - pred(r)))),
      zeroForecastMae: r2(mae(s.map((r) => r.listingGainPct))),
      withGmp: {
        n: g.length,
        modelMae: r2(mae(g.map((r) => r.listingGainPct - pred(r)))),
        gmpForecastMae: r2(mae(g.map((r) => r.listingGainPct - r.gmpPct))),
      },
      withoutGmp: {
        n: ng.length,
        modelMae: r2(mae(ng.map((r) => r.listingGainPct - pred(r)))),
        zeroForecastMae: r2(mae(ng.map((r) => r.listingGainPct))),
      },
      // Right side of 0 (a move under 1% either way counts as flat and right).
      directionHitPct: r2(
        (100 * s.filter((r) => Math.abs(r.listingGainPct) < 1 || Math.sign(pred(r)) === Math.sign(r.listingGainPct)).length) / (s.length || 1)
      ),
      rangeCoveragePct: r2((100 * covered) / (s.length || 1)),
    };
  };
  return { all: seg(() => true), mainboard: seg((r) => !r.isSme), sme: seg((r) => r.isSme) };
}

// ---------- train each stage ----------
const stagesOut = {};
for (const [name, names] of Object.entries(STAGES)) {
  const chosen = search(names);
  const s = chosen.settings;

  // Held-out run: fit on the training 80%; ranges calibrated on its newest 20%; scored on test.
  const calCut = Math.floor(train.length * 0.8);
  const point = fitPoint(train, names, s);
  const loCal = fitQuantile(train.slice(0, calCut), names, s, 0.05);
  const hiCal = fitQuantile(train.slice(0, calCut), names, s, 0.95);
  const offCal = conformalOffset(loCal, hiCal, names, train.slice(calCut));
  const lo = fitQuantile(train, names, s, 0.05);
  const hi = fitQuantile(train, names, s, 0.95);
  const testMetrics = evaluate(point, lo, hi, offCal, names, test, chosen.blend);

  // Shipped: refit on every row; range offset calibrated on the held-out test residuals.
  const finalPoint = fitPoint(rows, names, s);
  const finalLo = fitQuantile(rows, names, s, 0.05);
  const finalHi = fitQuantile(rows, names, s, 0.95);
  const finalOff = conformalOffset(lo, hi, names, test);

  // Background sample for Shapley attributions: 48 IPOs spread over the last year of listings.
  const recent = rows.filter((r) => days(r.listingDate, rows.at(-1).listingDate) <= 365);
  const background = Array.from({ length: 48 }, (_, i) => recent[Math.floor((i * recent.length) / 48)]).map((r) =>
    vec(names, r).map((v) => Number(v.toPrecision(5)))
  );

  stagesOut[name] = {
    features: names,
    settings: s,
    blend: chosen.blend,
    validationMae: r2(chosen.score),
    validationGmpMae: r2(chosen.gmpValidationMae),
    point: compactModel(finalPoint),
    lower: compactModel(finalLo),
    upper: compactModel(finalHi),
    rangeOffset: r2(finalOff),
    background,
    test: testMetrics,
  };
  console.log(`\n[${name}] features: ${names.join(', ')}`);
  console.log(`  settings ${JSON.stringify(s)} blend ${JSON.stringify(chosen.blend)}  validation MAE ${r2(chosen.score)} (GMP alone ${r2(chosen.gmpValidationMae)})`);
  for (const [k, m] of Object.entries(testMetrics))
    console.log(
      `  test ${k.padEnd(9)} n=${String(m.n).padEnd(4)} MAE ${String(m.modelMae).padEnd(6)}| GMP rows n=${m.withGmp.n}: model ${m.withGmp.modelMae} vs GMP ${m.withGmp.gmpForecastMae} | no-GMP n=${m.withoutGmp.n}: model ${m.withoutGmp.modelMae} vs 0% ${m.withoutGmp.zeroForecastMae} | direction ${m.directionHitPct}% | 90% range covers ${m.rangeCoveragePct}%`
    );
}

const model = {
  version: `gbm-huber-${new Date().toISOString().slice(0, 10)}`,
  algorithm: 'Gradient-boosted regression trees (Huber loss) on the GMP error, quantile-boosted 90% ranges with conformal calibration, Shapley attributions',
  trainedAt: new Date().toISOString(),
  datasetBuiltAt: builtAt,
  sampleSize: rows.length,
  dataRange: { from: rows[0].listingDate, to: rows.at(-1).listingDate },
  split: { train: train.length, test: test.length, testFrom: test[0].listingDate, testTo: test.at(-1).listingDate },
  target: 'Listing-day gain % = (listing price - issue price) / issue price',
  clip: CLIP,
  // Used when an input is missing at prediction time (median over the training rows).
  featureDefaults: { issueSizeCr: r2(sizeDefault), issuePrice: 100 },
  // Plain facts from the data, quoted in the app's explanations.
  stats: {
    withGmp: {
      n: rows.filter((r) => r.gmpPct != null).length,
      medianGainMinusGmp: r2(quantile(rows.filter((r) => r.gmpPct != null).map((r) => r.listingGainPct - r.gmpPct), 0.5)),
      meanGainMinusGmp: r2(rows.filter((r) => r.gmpPct != null).reduce((s, r) => s + r.listingGainPct - r.gmpPct, 0) / rows.filter((r) => r.gmpPct != null).length),
    },
    withoutGmp: {
      n: rows.filter((r) => r.gmpPct == null).length,
      medianGain: r2(quantile(rows.filter((r) => r.gmpPct == null).map((r) => r.listingGainPct), 0.5)),
    },
  },
  stages: stagesOut,
};
const dest = path.join(root, 'src/services/ml/listingGainModel.trained.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(model) + '\n');
console.log(`\nWrote ${path.relative(root, dest)} (${(fs.statSync(dest).size / 1024).toFixed(0)} KB, trained on ${rows.length} IPOs, ${model.dataRange.from} .. ${model.dataRange.to})`);
