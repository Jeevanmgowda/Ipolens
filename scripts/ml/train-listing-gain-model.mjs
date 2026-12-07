/**
 * Trains the listing-gain model on real listed IPOs and measures it honestly.
 *
 *   node scripts/ml/train-listing-gain-model.mjs
 *
 * Reads data/ml/listing-gain-dataset.json (built by build-listing-dataset.mjs) and writes
 * src/services/ml/listingGainModel.trained.json, which the app uses for predictions.
 *
 * Method
 *  - Two stages: "pre-bidding" (GMP, issue size, SME) for IPOs whose book is not final yet, and
 *    "full" (adds the final overall subscription) for IPOs whose bidding has closed.
 *  - Each stage has two parts:
 *      withGmp: when a grey-market quote exists, the forecast is GMP % plus a learned correction
 *               (the model learns gain - GMP). A strong penalty shrinks the correction towards a
 *               constant when the data does not support more, so it cannot do much worse than GMP.
 *      noGmp:   when there is no quote, a regression on issue size, SME and subscription.
 *  - Linear regression with a ridge penalty and a Huber loss (robust to SME issues that hit the
 *    listing cap), on standardised features. All coefficients are learned from the data.
 *  - Chronological evaluation: the newest 20% of listings are held out, never used for fitting or
 *    for choosing settings. Settings (penalty, Huber threshold, feature set) are chosen by
 *    expanding-window validation inside the older 80%.
 *  - Test metrics are for that held-out 20%, against two baselines: the last pre-listing GMP used
 *    as the forecast, and a flat 0% forecast.
 *  - Shipped coefficients are refitted on all rows with the chosen settings. The 90% range shown
 *    in the app is the 5th..95th percentile of held-out errors, per segment.
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const { rows: all, builtAt } = JSON.parse(fs.readFileSync(path.join(root, 'data/ml/listing-gain-dataset.json'), 'utf8'));

// ---------- features (kept in step with src/services/ml/trainedListingGainModel.ts) ----------
const log1p = (v) => Math.log1p(Math.max(0, v ?? 0));
const FEATURES = {
  gmpPct: (r) => r.gmpPct ?? 0,
  logSize: (r) => Math.log10(Math.max(1, r.issueSizeCr || 1)),
  isSme: (r) => (r.isSme ? 1 : 0),
  smeGmp: (r) => (r.isSme ? r.gmpPct ?? 0 : 0),
  // The feed stores the overall subscription for every IPO; the QIB/NII/retail split is mostly
  // missing (stored as 0), so only the total is used.
  logTotal: (r) => log1p(r.total),
  smeLogTotal: (r) => (r.isSme ? log1p(r.total) : 0),
  undersubscribed: (r) => ((r.total ?? 0) < 1 ? 1 : 0),
};
const STAGES = {
  'pre-bidding': {
    withGmp: [['gmpPct', 'logSize', 'isSme', 'smeGmp'], ['logSize', 'isSme']],
    noGmp: [['logSize', 'isSme']],
  },
  full: {
    withGmp: [
      ['gmpPct', 'logSize', 'isSme', 'smeGmp'],
      ['gmpPct', 'logSize', 'isSme', 'smeGmp', 'logTotal'],
      ['gmpPct', 'logSize', 'isSme', 'smeGmp', 'logTotal', 'smeLogTotal', 'undersubscribed'],
    ],
    noGmp: [
      ['logSize', 'isSme', 'logTotal'],
      ['logSize', 'isSme', 'logTotal', 'smeLogTotal', 'undersubscribed'],
    ],
  },
};
const CLIP = { sme: [-20, 90], main: [-35, 150] };

// ---------- linear algebra ----------
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) M[c][c] = 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/** Huber-loss ridge regression (IRLS) on standardised X; returns coefficients in original units. */
function fit(rows, names, target, { lambda, delta, none }) {
  // "none": no correction at all (plain GMP, or a flat 0% when there is no GMP), as a candidate.
  if (none) return { features: [], intercept: 0, coefficients: {} };
  const X = rows.map((r) => names.map((n) => FEATURES[n](r)));
  const y = rows.map(target);
  const p = names.length;
  const mean = names.map((_, j) => X.reduce((s, x) => s + x[j], 0) / X.length);
  const std = names.map((_, j) => Math.sqrt(X.reduce((s, x) => s + (x[j] - mean[j]) ** 2, 0) / X.length) || 1);
  const Z = X.map((x) => x.map((v, j) => (v - mean[j]) / std[j]));
  let w = y.map(() => 1);
  let beta = new Array(p).fill(0);
  let intercept = 0;
  for (let iter = 0; iter < 100; iter++) {
    const sw = w.reduce((a, b) => a + b, 0);
    const zbar = names.map((_, j) => Z.reduce((s, z, i) => s + w[i] * z[j], 0) / sw);
    const ybar = y.reduce((s, v, i) => s + w[i] * v, 0) / sw;
    const A = names.map(() => new Array(p).fill(0));
    const b = new Array(p).fill(0);
    for (let i = 0; i < Z.length; i++) {
      const zc = Z[i].map((v, j) => v - zbar[j]);
      for (let j = 0; j < p; j++) {
        b[j] += w[i] * zc[j] * (y[i] - ybar);
        for (let k = 0; k < p; k++) A[j][k] += w[i] * zc[j] * zc[k];
      }
    }
    for (let j = 0; j < p; j++) A[j][j] += lambda * sw;
    const next = solve(A, b);
    intercept = ybar - next.reduce((s, c, j) => s + c * zbar[j], 0);
    const change = next.reduce((s, c, j) => s + Math.abs(c - beta[j]), 0);
    beta = next;
    w = Z.map((z, i) => {
      const r = Math.abs(y[i] - (intercept + z.reduce((s, v, j) => s + v * beta[j], 0)));
      return r <= delta ? 1 : delta / r;
    });
    if (change < 1e-8) break;
  }
  const coef = beta.map((c, j) => c / std[j]);
  return {
    features: names,
    intercept: intercept - coef.reduce((s, c, j) => s + c * mean[j], 0),
    coefficients: Object.fromEntries(names.map((n, j) => [n, coef[j]])),
  };
}

const linear = (m, r) => m.intercept + m.features.reduce((s, n) => s + m.coefficients[n] * FEATURES[n](r), 0);
const clip = (r, v) => {
  const [lo, hi] = r.isSme ? CLIP.sme : CLIP.main;
  return Math.min(hi, Math.max(lo, v));
};
const predict = (stage, r) => clip(r, r.gmpPct != null ? r.gmpPct + linear(stage.withGmp, r) : linear(stage.noGmp, r));

const mae = (e) => e.reduce((s, v) => s + Math.abs(v), 0) / (e.length || 1);
const rmse = (e) => Math.sqrt(e.reduce((s, v) => s + v * v, 0) / (e.length || 1));
const quantile = (a, q) => {
  const s = [...a].sort((x, y) => x - y);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (pos - lo);
};
const r2 = (n) => Number(n.toFixed(2));

// ---------- chronological split ----------
const rows = [...all].sort((a, b) => a.listingDate.localeCompare(b.listingDate));
const cut = Math.floor(rows.length * 0.8);
const train = rows.slice(0, cut);
const test = rows.slice(cut);

const PARTS = {
  withGmp: { subset: (r) => r.gmpPct != null, target: (r) => r.listingGainPct - r.gmpPct, pred: (m, r) => clip(r, r.gmpPct + linear(m, r)) },
  // Only IPOs that really had no grey-market quote: a missing quote is itself informative.
  noGmp: { subset: (r) => r.gmpPct == null, target: (r) => r.listingGainPct, pred: (m, r) => clip(r, linear(m, r)) },
};

/** Expanding-window validation inside the training period: 4 folds, each scored on the next block. */
function cvMae(part, names, settings) {
  const data = train.filter(part.subset);
  const errs = [];
  for (let k = 1; k <= 4; k++) {
    const end = Math.floor((data.length * (k + 4)) / 9);
    const vEnd = Math.floor((data.length * (k + 5)) / 9);
    const m = fit(data.slice(0, end), names, part.target, settings);
    for (const r of data.slice(end, vEnd)) errs.push(r.listingGainPct - part.pred(m, r));
  }
  return mae(errs);
}

const GRID = [];
for (const lambda of [0, 0.01, 0.1, 1, 10, 100]) for (const delta of [2, 5, 10, 20, 1e9]) GRID.push({ lambda, delta });
GRID.push({ none: true });

function evaluate(stage, set) {
  const seg = (f) => {
    const s = set.filter(f);
    const g = s.filter((r) => r.gmpPct != null);
    const ng = s.filter((r) => r.gmpPct == null);
    return {
      n: s.length,
      modelMae: r2(mae(s.map((r) => r.listingGainPct - predict(stage, r)))),
      modelRmse: r2(rmse(s.map((r) => r.listingGainPct - predict(stage, r)))),
      zeroForecastMae: r2(mae(s.map((r) => r.listingGainPct))),
      withGmp: {
        n: g.length,
        modelMae: r2(mae(g.map((r) => r.listingGainPct - predict(stage, r)))),
        gmpForecastMae: r2(mae(g.map((r) => r.listingGainPct - r.gmpPct))),
      },
      withoutGmp: {
        n: ng.length,
        modelMae: r2(mae(ng.map((r) => r.listingGainPct - predict(stage, r)))),
        zeroForecastMae: r2(mae(ng.map((r) => r.listingGainPct))),
      },
      // Right side of 0 (a move under 1% either way counts as flat and right).
      directionHitPct: r2(
        (100 * s.filter((r) => Math.abs(r.listingGainPct) < 1 || Math.sign(predict(stage, r)) === Math.sign(r.listingGainPct)).length) /
          (s.length || 1)
      ),
    };
  };
  return { all: seg(() => true), mainboard: seg((r) => !r.isSme), sme: seg((r) => r.isSme) };
}

const round6 = (m) => ({
  features: m.features,
  intercept: Number(m.intercept.toFixed(6)),
  coefficients: Object.fromEntries(Object.entries(m.coefficients).map(([k, v]) => [k, Number(v.toFixed(6))])),
});

const stagesOut = {};
for (const [name, spec] of Object.entries(STAGES)) {
  const chosen = {};
  for (const [partName, candidates] of Object.entries(spec)) {
    const part = PARTS[partName];
    let best = null;
    for (const names of candidates)
      for (const settings of GRID) {
        const score = cvMae(part, names, settings);
        if (!best || score < best.score) best = { names, settings, score };
      }
    chosen[partName] = best;
  }
  const fitAll = (data) =>
    Object.fromEntries(
      Object.entries(chosen).map(([p, b]) => [p, fit(data.filter(PARTS[p].subset), b.names, PARTS[p].target, b.settings)])
    );
  const heldOut = fitAll(train);
  const test_ = evaluate(heldOut, test);
  const resid = (f) => test.filter(f).map((r) => r.listingGainPct - predict(heldOut, r));
  const final = fitAll(rows);
  stagesOut[name] = {
    withGmp: { ...round6(final.withGmp), settings: chosen.withGmp.settings, validationMae: r2(chosen.withGmp.score) },
    noGmp: { ...round6(final.noGmp), settings: chosen.noGmp.settings, validationMae: r2(chosen.noGmp.score) },
    test: test_,
    residualBand: {
      mainboard: { p5: r2(quantile(resid((r) => !r.isSme), 0.05)), p95: r2(quantile(resid((r) => !r.isSme), 0.95)) },
      sme: { p5: r2(quantile(resid((r) => r.isSme), 0.05)), p95: r2(quantile(resid((r) => r.isSme), 0.95)) },
    },
  };
  console.log(`\n[${name}]`);
  for (const p of ['withGmp', 'noGmp'])
    console.log(`  ${p}: ${chosen[p].names.join(', ')}  ${JSON.stringify(chosen[p].settings)}  validation MAE ${r2(chosen[p].score)}`);
  for (const [k, m] of Object.entries(test_))
    console.log(
      `  test ${k.padEnd(9)} n=${String(m.n).padEnd(4)} MAE ${String(m.modelMae).padEnd(6)}| GMP rows n=${m.withGmp.n}: model ${m.withGmp.modelMae} vs GMP ${m.withGmp.gmpForecastMae} | no-GMP n=${m.withoutGmp.n}: model ${m.withoutGmp.modelMae} vs 0% ${m.withoutGmp.zeroForecastMae} | direction ${m.directionHitPct}%`
    );
}

const model = {
  version: `ridge-huber-${new Date().toISOString().slice(0, 10)}`,
  trainedAt: new Date().toISOString(),
  datasetBuiltAt: builtAt,
  sampleSize: rows.length,
  dataRange: { from: rows[0].listingDate, to: rows.at(-1).listingDate },
  split: { train: train.length, test: test.length, testFrom: test[0].listingDate, testTo: test.at(-1).listingDate },
  target: 'Listing-day gain % = (listing price - issue price) / issue price',
  clip: CLIP,
  // Used when an input is missing at prediction time (median over the training rows).
  featureDefaults: { issueSizeCr: r2(quantile(rows.map((r) => r.issueSizeCr || 0).filter((v) => v > 0), 0.5)) },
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
fs.writeFileSync(dest, JSON.stringify(model, null, 2) + '\n');
console.log(`\nWrote ${path.relative(root, dest)} (trained on ${rows.length} IPOs, ${model.dataRange.from} .. ${model.dataRange.to})`);
