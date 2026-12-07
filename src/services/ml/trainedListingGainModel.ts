/**
 * The listing-gain model trained on real listed IPOs (scripts/ml/train-listing-gain-model.mjs).
 * Trees, blend weights, ranges and test metrics all come from listingGainModel.trained.json; none
 * are typed in by hand. Retrain with:
 *
 *   node --env-file=.env.local scripts/ml/build-listing-dataset.mjs
 *   node scripts/ml/train-listing-gain-model.mjs
 *
 * Forecast = GMP % (0 without a quote) + blend × boosted-tree correction, clipped to the exchange's
 * listing-price limits. The 90% range comes from two quantile-boosted models (5th / 95th
 * percentile) widened by a conformal offset. Attributions are exact Shapley values of the
 * correction against a background of recent IPOs, so they add up to the forecast.
 */
import trained from './listingGainModel.trained.json';

export type TrainedStage = 'pre-bidding' | 'full';
type Segment = 'mainboard' | 'sme';
/** A leaf value, or [featureIndex, threshold, left, right] (left when x <= threshold). */
type TreeNode = number | [number, number, TreeNode, TreeNode];
interface Gbm {
  base: number;
  lr: number;
  trees: TreeNode[];
}
interface SegmentMetrics {
  n: number;
  modelMae: number;
  modelRmse: number;
  zeroForecastMae: number;
  withGmp: { n: number; modelMae: number; gmpForecastMae: number };
  withoutGmp: { n: number; modelMae: number; zeroForecastMae: number };
  directionHitPct: number;
  rangeCoveragePct: number;
}
interface StageModel {
  features: string[];
  blend: Record<string, number>;
  point: Gbm;
  lower: Gbm;
  upper: Gbm;
  rangeOffset: number;
  background: number[][];
  test: Record<'all' | Segment, SegmentMetrics>;
}
interface TrainedModelFile {
  version: string;
  algorithm: string;
  trainedAt: string;
  sampleSize: number;
  dataRange: { from: string; to: string };
  split: { train: number; test: number; testFrom: string; testTo: string };
  clip: { sme: [number, number]; main: [number, number] };
  featureDefaults: { issueSizeCr: number; issuePrice: number };
  stats: {
    withGmp: { n: number; medianGainMinusGmp: number; meanGainMinusGmp: number };
    withoutGmp: { n: number; medianGain: number };
  };
  stages: Record<TrainedStage, StageModel>;
}

export const TRAINED_MODEL = trained as unknown as TrainedModelFile;

export interface TrainedModelInputs {
  /** Grey-market premium as % of the issue price; null when there is no quote. */
  gmpPct: number | null;
  isSme: boolean;
  issueSizeCr?: number | null;
  issuePrice?: number | null;
  /** Overall subscription multiple (final once bidding has closed). */
  totalSubscription?: number | null;
}

/** One Shapley player: a group of model features that are attributed together. */
export type TrainedFactor = 'gmpLevel' | 'isSme' | 'logSize' | 'logPrice' | 'logTotal';

export interface TrainedTerm {
  feature: TrainedFactor;
  contributionPct: number;
}

export interface TrainedPrediction {
  gainPct: number;
  lowerPct: number;
  upperPct: number;
  /** 'gmp-anchored': GMP plus the learned correction. 'no-gmp': no quote, learned forecast from 0%. */
  method: 'gmp-anchored' | 'no-gmp';
  stage: TrainedStage;
  segment: Segment;
  /** GMP part of the forecast (0 when there is no quote). */
  gmpAnchorPct: number;
  /** Correction the model applies to a typical recent IPO (the Shapley baseline). */
  interceptPct: number;
  /** Share of the learned correction applied for this segment, chosen on validation data. */
  blendWeight: number;
  /** Shapley contribution of each input to this IPO's correction (only when attributions requested). */
  terms: TrainedTerm[];
  /** Change from the listing-price limit (SME issues cannot list above +90%). */
  clipAdjustmentPct: number;
  metrics: SegmentMetrics;
}

// Kept in step with FEATURES in scripts/ml/train-listing-gain-model.mjs.
function featureValue(name: string, x: TrainedModelInputs): number {
  const d = TRAINED_MODEL.featureDefaults;
  switch (name) {
    case 'hasGmp':
      return x.gmpPct != null && Number.isFinite(x.gmpPct) ? 1 : 0;
    case 'gmpPct':
      return x.gmpPct != null && Number.isFinite(x.gmpPct) ? x.gmpPct : 0;
    case 'isSme':
      return x.isSme ? 1 : 0;
    case 'logSize':
      return Math.log10(Math.max(1, x.issueSizeCr && x.issueSizeCr > 0 ? x.issueSizeCr : d.issueSizeCr));
    case 'logPrice':
      return Math.log10(Math.max(1, x.issuePrice && x.issuePrice > 0 ? x.issuePrice : d.issuePrice));
    case 'logTotal':
      return Math.log1p(Math.max(0, x.totalSubscription ?? 0));
    default:
      throw new Error(`Unknown model feature "${name}"`);
  }
}

const FACTOR_OF: Record<string, TrainedFactor> = {
  hasGmp: 'gmpLevel',
  gmpPct: 'gmpLevel',
  isSme: 'isSme',
  logSize: 'logSize',
  logPrice: 'logPrice',
  logTotal: 'logTotal',
};

/**
 * Trees flattened into typed arrays once, for fast evaluation (Shapley values evaluate the model
 * a few thousand times). feat[i] < 0 marks a leaf whose value is in val[i].
 */
interface CompiledGbm {
  base: number;
  roots: Int32Array;
  feat: Int8Array;
  val: Float64Array;
  left: Int32Array;
  right: Int32Array;
}
const compiled = new WeakMap<Gbm, CompiledGbm>();
function compile(m: Gbm): CompiledGbm {
  const hit = compiled.get(m);
  if (hit) return hit;
  const feat: number[] = [];
  const val: number[] = [];
  const left: number[] = [];
  const right: number[] = [];
  const add = (node: TreeNode): number => {
    const i = feat.length;
    feat.push(-1);
    val.push(0);
    left.push(-1);
    right.push(-1);
    if (typeof node === 'number') {
      val[i] = m.lr * node;
    } else {
      feat[i] = node[0];
      val[i] = node[1];
      left[i] = add(node[2]);
      right[i] = add(node[3]);
    }
    return i;
  };
  const roots = Int32Array.from(m.trees.map(add));
  const c: CompiledGbm = {
    base: m.base,
    roots,
    feat: Int8Array.from(feat),
    val: Float64Array.from(val),
    left: Int32Array.from(left),
    right: Int32Array.from(right),
  };
  compiled.set(m, c);
  return c;
}
function evalGbm(m: Gbm, x: ArrayLike<number>): number {
  const { base, roots, feat, val, left, right } = compile(m);
  let s = base;
  for (let t = 0; t < roots.length; t++) {
    let i = roots[t];
    while (feat[i] >= 0) i = x[feat[i]] <= val[i] ? left[i] : right[i];
    s += val[i];
  }
  return s;
}

/**
 * Exact interventional Shapley values of a boosted model over feature groups, against a background
 * sample: v(S) = mean over background rows b of f(x on S, b elsewhere).
 * The model is a sum of trees and each tree reads only a few features, so v is built tree by tree
 * over just the groups that tree uses (at most 2^depth evaluations per background row).
 */
function shapleyGbm(m: Gbm, x: number[], background: number[][], groups: number[][]): { base: number; phi: number[] } {
  const { base, roots, feat, val, left, right } = compile(m);
  const n = groups.length;
  const groupOfFeature = new Int8Array(x.length).fill(-1);
  groups.forEach((g, gi) => g.forEach((j) => (groupOfFeature[j] = gi)));
  const v = new Float64Array(1 << n).fill(base);
  const z = new Float64Array(x.length);
  const leafAt = (root: number) => {
    let i = root;
    while (feat[i] >= 0) i = z[feat[i]] <= val[i] ? left[i] : right[i];
    return val[i];
  };
  const usedMask = (root: number): number => {
    let u = 0;
    const stack = [root];
    while (stack.length) {
      const i = stack.pop() as number;
      if (feat[i] < 0) continue;
      u |= 1 << groupOfFeature[feat[i]];
      stack.push(left[i], right[i]);
    }
    return u;
  };
  const sub = new Float64Array(1 << n);
  for (let t = 0; t < roots.length; t++) {
    const u = usedMask(roots[t]);
    // Every submask of u: the tree's mean output with those groups taken from x.
    for (let s = u; ; s = (s - 1) & u) {
      let acc = 0;
      for (const b of background) {
        z.set(b);
        for (let g = 0; g < n; g++) if (s & (1 << g)) for (const j of groups[g]) z[j] = x[j];
        acc += leafAt(roots[t]);
      }
      sub[s] = acc / background.length;
      if (s === 0) break;
    }
    for (let mask = 0; mask < 1 << n; mask++) v[mask] += sub[mask & u];
  }
  const fact = [1];
  for (let i = 1; i <= n; i++) fact[i] = fact[i - 1] * i;
  const phi = groups.map((_, i) => {
    let s = 0;
    for (let mask = 0; mask < 1 << n; mask++) {
      if (mask & (1 << i)) continue;
      let size = 0;
      for (let k = mask; k; k &= k - 1) size++;
      s += ((fact[size] * fact[n - size - 1]) / fact[n]) * (v[mask | (1 << i)] - v[mask]);
    }
    return s;
  });
  return { base: v[0], phi };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

// The same IPO is re-predicted on every render and refresh; inputs fully determine the output.
const cache = new Map<string, TrainedPrediction>();

export function predictWithTrainedModel(
  stage: TrainedStage,
  x: TrainedModelInputs,
  opts: { attributions?: boolean } = {}
): TrainedPrediction {
  const key = JSON.stringify([stage, x.gmpPct, x.isSme, x.issueSizeCr, x.issuePrice, x.totalSubscription, !!opts.attributions]);
  const hit = cache.get(key);
  if (hit) return hit;
  const result = computePrediction(stage, x, opts);
  if (cache.size > 500) cache.clear();
  cache.set(key, result);
  return result;
}

function computePrediction(stage: TrainedStage, x: TrainedModelInputs, opts: { attributions?: boolean }): TrainedPrediction {
  const model = TRAINED_MODEL.stages[stage];
  const segment: Segment = x.isSme ? 'sme' : 'mainboard';
  const hasGmp = x.gmpPct != null && Number.isFinite(x.gmpPct);
  const blend = model.blend[`${segment}-${hasGmp ? 'gmp' : 'noGmp'}`] ?? 1;
  const vec = model.features.map((f) => featureValue(f, x));
  const anchor = hasGmp ? (x.gmpPct as number) : 0;
  const [lo, hi] = x.isSme ? TRAINED_MODEL.clip.sme : TRAINED_MODEL.clip.main;
  const clamp = (v: number) => Math.min(hi, Math.max(lo, v));

  const correction = blend * evalGbm(model.point, vec);
  const raw = anchor + correction;
  const gainPct = clamp(raw);
  const lowerPct = Math.min(gainPct, clamp(anchor + evalGbm(model.lower, vec) - model.rangeOffset));
  const upperPct = Math.max(gainPct, clamp(anchor + evalGbm(model.upper, vec) + model.rangeOffset));

  let interceptPct = correction;
  let terms: TrainedTerm[] = [];
  if (opts.attributions) {
    const factors = [...new Set(model.features.map((f) => FACTOR_OF[f]))];
    const groups = factors.map((fac) => model.features.map((f, j) => (FACTOR_OF[f] === fac ? j : -1)).filter((j) => j >= 0));
    const s = shapleyGbm(model.point, vec, model.background, groups);
    interceptPct = blend * s.base;
    terms = factors.map((feature, i) => ({ feature, contributionPct: round2(blend * s.phi[i]) }));
  }

  return {
    gainPct: round2(gainPct),
    lowerPct: round2(lowerPct),
    upperPct: round2(upperPct),
    method: hasGmp ? 'gmp-anchored' : 'no-gmp',
    stage,
    segment,
    gmpAnchorPct: round2(anchor),
    interceptPct: round2(interceptPct),
    blendWeight: blend,
    terms,
    clipAdjustmentPct: round2(gainPct - raw),
    metrics: model.test[segment],
  };
}
