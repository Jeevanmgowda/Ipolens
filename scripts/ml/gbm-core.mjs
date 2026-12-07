/**
 * Gradient-boosted regression trees, shared by the trainer (scripts/ml/train-listing-gain-model.mjs)
 * and mirrored at runtime by src/services/ml/trainedListingGainModel.ts (tree evaluation only).
 *
 * Trees are stored compactly: a leaf is a number, a split is [featureIndex, threshold, left, right]
 * (go left when x[featureIndex] <= threshold).
 */

const MAX_BINS = 32;

/** Candidate thresholds per feature: midpoints between distinct quantiles of the training values. */
export function buildThresholds(X) {
  const p = X[0].length;
  const out = [];
  for (let j = 0; j < p; j++) {
    const vals = [...new Set(X.map((x) => x[j]))].sort((a, b) => a - b);
    if (vals.length <= 1) {
      out.push([]);
      continue;
    }
    const picks = [];
    if (vals.length <= MAX_BINS) {
      for (let i = 0; i < vals.length - 1; i++) picks.push((vals[i] + vals[i + 1]) / 2);
    } else {
      for (let b = 1; b < MAX_BINS; b++) {
        const i = Math.floor((b * (vals.length - 1)) / MAX_BINS);
        picks.push((vals[i] + vals[i + 1]) / 2);
      }
    }
    out.push([...new Set(picks)]);
  }
  return out;
}

/**
 * Fits one tree to pseudo-residuals g (weighted least squares on g), then sets each leaf value with
 * `leafValue(indices)` so the loss (Huber / pinball) is optimised leaf by leaf.
 */
function growTree(X, g, w, idx, thresholds, depth, minLeaf, leafValue) {
  const sumW = idx.reduce((s, i) => s + w[i], 0);
  if (depth === 0 || idx.length < 2 * minLeaf) return leafValue(idx);
  const sumG = idx.reduce((s, i) => s + w[i] * g[i], 0);
  const parentScore = (sumG * sumG) / sumW;
  let best = null;
  for (let j = 0; j < thresholds.length; j++) {
    const ths = thresholds[j];
    if (!ths.length) continue;
    // Accumulate per-threshold bin sums in one pass.
    const binW = new Float64Array(ths.length + 1);
    const binG = new Float64Array(ths.length + 1);
    const binN = new Int32Array(ths.length + 1);
    for (const i of idx) {
      const v = X[i][j];
      let lo = 0;
      let hi = ths.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (v <= ths[mid]) hi = mid;
        else lo = mid + 1;
      }
      binW[lo] += w[i];
      binG[lo] += w[i] * g[i];
      binN[lo] += 1;
    }
    let lw = 0;
    let lg = 0;
    let ln = 0;
    for (let t = 0; t < ths.length; t++) {
      lw += binW[t];
      lg += binG[t];
      ln += binN[t];
      const rn = idx.length - ln;
      if (ln < minLeaf || rn < minLeaf) continue;
      const rw = sumW - lw;
      const rg = sumG - lg;
      const gain = (lg * lg) / lw + (rg * rg) / rw - parentScore;
      if (gain > 1e-9 && (!best || gain > best.gain)) best = { gain, j, t: ths[t] };
    }
  }
  if (!best) return leafValue(idx);
  const L = [];
  const R = [];
  for (const i of idx) (X[i][best.j] <= best.t ? L : R).push(i);
  return [
    best.j,
    best.t,
    growTree(X, g, w, L, thresholds, depth - 1, minLeaf, leafValue),
    growTree(X, g, w, R, thresholds, depth - 1, minLeaf, leafValue),
  ];
}

export function evalTree(node, x) {
  while (typeof node !== 'number') node = x[node[0]] <= node[1] ? node[2] : node[3];
  return node;
}

export function evalModel(m, x, nTrees = m.trees.length) {
  let s = m.base;
  for (let k = 0; k < nTrees; k++) s += m.lr * evalTree(m.trees[k], x);
  return s;
}

function weightedQuantile(vals, ws, q) {
  const order = vals.map((v, i) => [v, ws[i]]).sort((a, b) => a[0] - b[0]);
  const total = ws.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (const [v, wt] of order) {
    acc += wt;
    if (acc >= q * total) return v;
  }
  return order.at(-1)[0];
}

/**
 * Gradient boosting.
 *  loss 'huber' (delta): robust point forecast.  loss 'quantile' (q): pinball loss, for ranges.
 * Leaves hold the loss-optimal step for their rows; each tree is added with shrinkage `lr`.
 * Validation at any tree count k is done with evalModel(m, x, k).
 */
export function fitGbm(X, y, w, { loss, delta = 10, q = 0.5, nTrees, lr, depth, minLeaf, subsample = 0.8, seed = 7 }) {
  const n = X.length;
  const thresholds = buildThresholds(X);
  const all = [...Array(n).keys()];
  const base = loss === 'quantile' ? weightedQuantile(y, w, q) : weightedQuantile(y, w, 0.5);
  const F = new Float64Array(n).fill(base);
  const trees = [];
  let rnd = seed;
  const rand = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let k = 0; k < nTrees; k++) {
    const r = all.map((i) => y[i] - F[i]);
    let g;
    let leafValue;
    if (loss === 'quantile') {
      g = r.map((v) => (v > 0 ? q : q - 1));
      leafValue = (idx) => weightedQuantile(idx.map((i) => r[i]), idx.map((i) => w[i]), q);
    } else {
      // Huber: gradient is the residual clipped at delta; leaf = one Newton-style robust step.
      g = r.map((v) => Math.max(-delta, Math.min(delta, v)));
      leafValue = (idx) => {
        const med = weightedQuantile(idx.map((i) => r[i]), idx.map((i) => w[i]), 0.5);
        const sw = idx.reduce((s, i) => s + w[i], 0);
        const adj = idx.reduce((s, i) => s + w[i] * Math.max(-delta, Math.min(delta, r[i] - med)), 0) / sw;
        return med + adj;
      };
    }
    const sample = subsample < 1 ? all.filter(() => rand() < subsample) : all;
    const tree = growTree(X, g, w, sample, thresholds, depth, minLeaf, leafValue);
    trees.push(tree);
    for (let i = 0; i < n; i++) F[i] += lr * evalTree(tree, X[i]);
  }
  return { base, lr, trees };
}

/** Rounds leaves and thresholds so the shipped JSON stays small. */
export function compactModel(m) {
  const r = (v) => Number(v.toPrecision(5));
  const walk = (node) => (typeof node === 'number' ? r(node) : [node[0], r(node[1]), walk(node[2]), walk(node[3])]);
  return { base: r(m.base), lr: m.lr, trees: m.trees.map(walk) };
}
