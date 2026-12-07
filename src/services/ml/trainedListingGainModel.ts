/**
 * The listing-gain model trained on real listed IPOs (scripts/ml/train-listing-gain-model.mjs).
 * Coefficients, error ranges and test metrics all come from listingGainModel.trained.json; none
 * are typed in by hand. Retrain with:
 *
 *   node --env-file=.env.local scripts/ml/build-listing-dataset.mjs
 *   node scripts/ml/train-listing-gain-model.mjs
 */
import trained from './listingGainModel.trained.json';

export type TrainedStage = 'pre-bidding' | 'full';
type Segment = 'mainboard' | 'sme';

interface LinearPart {
  features: string[];
  intercept: number;
  coefficients: Record<string, number>;
}
interface SegmentMetrics {
  n: number;
  modelMae: number;
  modelRmse: number;
  zeroForecastMae: number;
  withGmp: { n: number; modelMae: number; gmpForecastMae: number };
  withoutGmp: { n: number; modelMae: number; zeroForecastMae: number };
  directionHitPct: number;
}
interface StageModel {
  withGmp: LinearPart;
  noGmp: LinearPart;
  test: Record<'all' | Segment, SegmentMetrics>;
  residualBand: Record<Segment, { p5: number; p95: number }>;
}
interface TrainedModelFile {
  version: string;
  trainedAt: string;
  sampleSize: number;
  dataRange: { from: string; to: string };
  split: { train: number; test: number; testFrom: string; testTo: string };
  clip: { sme: [number, number]; main: [number, number] };
  featureDefaults: { issueSizeCr: number };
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
  /** Overall subscription multiple (final once bidding has closed). */
  totalSubscription?: number | null;
}

export interface TrainedTerm {
  feature: string;
  contributionPct: number;
}

export interface TrainedPrediction {
  gainPct: number;
  lowerPct: number;
  upperPct: number;
  /** 'gmp-anchored': GMP plus the learned correction. 'no-gmp': no quote, regression on the rest. */
  method: 'gmp-anchored' | 'no-gmp';
  stage: TrainedStage;
  segment: Segment;
  /** GMP part of the forecast (0 when there is no quote). */
  gmpAnchorPct: number;
  /** The learned constant (historical GMP bias, or the no-quote baseline). */
  interceptPct: number;
  /** Each learned feature term; most are near zero when the data did not support them. */
  terms: TrainedTerm[];
  metrics: SegmentMetrics;
}

// Kept in step with FEATURES in scripts/ml/train-listing-gain-model.mjs.
const log1p = (v: number | null | undefined) => Math.log1p(Math.max(0, v ?? 0));
function featureValue(name: string, x: TrainedModelInputs): number {
  const size = x.issueSizeCr && x.issueSizeCr > 0 ? x.issueSizeCr : TRAINED_MODEL.featureDefaults.issueSizeCr;
  switch (name) {
    case 'gmpPct':
      return x.gmpPct ?? 0;
    case 'logSize':
      return Math.log10(Math.max(1, size));
    case 'isSme':
      return x.isSme ? 1 : 0;
    case 'smeGmp':
      return x.isSme ? x.gmpPct ?? 0 : 0;
    case 'logTotal':
      return log1p(x.totalSubscription);
    case 'smeLogTotal':
      return x.isSme ? log1p(x.totalSubscription) : 0;
    case 'undersubscribed':
      return (x.totalSubscription ?? 0) < 1 ? 1 : 0;
    default:
      throw new Error(`Unknown model feature "${name}"`);
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function predictWithTrainedModel(stage: TrainedStage, x: TrainedModelInputs): TrainedPrediction {
  const model = TRAINED_MODEL.stages[stage];
  const segment: Segment = x.isSme ? 'sme' : 'mainboard';
  const hasGmp = x.gmpPct != null && Number.isFinite(x.gmpPct);
  const part = hasGmp ? model.withGmp : model.noGmp;
  const terms = part.features.map((f) => ({ feature: f, contributionPct: part.coefficients[f] * featureValue(f, x) }));
  const anchor = hasGmp ? (x.gmpPct as number) : 0;
  const raw = anchor + part.intercept + terms.reduce((s, t) => s + t.contributionPct, 0);
  const [lo, hi] = x.isSme ? TRAINED_MODEL.clip.sme : TRAINED_MODEL.clip.main;
  const gainPct = Math.min(hi, Math.max(lo, raw));
  const band = model.residualBand[segment];
  return {
    gainPct: round2(gainPct),
    lowerPct: round2(Math.max(lo, gainPct + band.p5)),
    upperPct: round2(Math.min(hi, gainPct + band.p95)),
    method: hasGmp ? 'gmp-anchored' : 'no-gmp',
    stage,
    segment,
    gmpAnchorPct: round2(anchor),
    interceptPct: round2(part.intercept),
    terms: terms.map((t) => ({ feature: t.feature, contributionPct: round2(t.contributionPct) })),
    metrics: model.test[segment],
  };
}
