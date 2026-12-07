/**
 * Listing-gain model for every IPO, trained on real listed IPOs.
 *
 * The boosted trees, the 90% ranges and the accuracy figures come from
 * src/services/ml/listingGainModel.trained.json, produced by scripts/ml/train-listing-gain-model.mjs
 * from the IPOLENS database (one row per listed IPO, inputs known before listing day). Nothing here
 * is a hand-picked weight. See trainedListingGainModel.ts for how a forecast is computed.
 */
import {
  predictWithTrainedModel,
  TRAINED_MODEL,
  type TrainedFactor,
  type TrainedStage,
} from '@/services/ml/trainedListingGainModel';

export interface MultiSourceGmpQuote {
  sourceName: string;
  gmp: number;
  percent: number;
  asOf?: string;
  reliability: 'HIGH' | 'MEDIUM' | 'UNOFFICIAL';
}

export interface CompanyProfile {
  platform: 'Mainboard' | 'SME';
  issueSizeCr: number;
  issueType?: 'Book Built' | 'Fixed Price';
  faceValue?: number;
  priceBandMin?: number;
  priceBandMax?: number;
  lotSize?: number;
}

export interface IpoMarketFeatures {
  symbol: string;
  companyName: string;
  issuePrice: number;
  gmp: number;
  gmpPercent?: number;
  qibSubscriptionMultiple?: number;
  niiSubscriptionMultiple?: number;
  retailSubscriptionMultiple?: number;
  totalSubscriptionMultiple?: number;
  issueSizeCr: number;
  marketMomentumPct?: number; // 30-day Nifty 50 momentum (-5% to +10%)
  isSme?: boolean;
  status?: 'upcoming' | 'open' | 'closed' | 'listed';
  listingPrice?: number;
  actualListingGainPct?: number;
  companyProfile?: CompanyProfile;
  multiSourceQuotes?: MultiSourceGmpQuote[];
  /** True when the feed has a grey-market quote, even a 0 one. Default: a non-zero GMP. */
  hasGmpQuote?: boolean;
}

export interface FactorAttribution {
  factor: string;
  contributionPct: number;
  impact: 'positive' | 'negative' | 'neutral';
  explanation: string;
}

export interface MlListingGainPrediction {
  symbol: string;
  companyName: string;
  lifecycleStage: 'PRE_BIDDING' | 'BIDDING_ACTIVE' | 'BIDDING_CLOSED' | 'LISTED_SECONDARY';
  naiveGmpGainPct: number;
  mlPredictedGainPct: number;
  predictedListingPrice: number;
  actualListingPrice?: number;
  actualListingGainPct?: number;
  predictionErrorPct?: number; // For listed IPOs: actual - predicted
  currency: 'INR';
  horizon: 'Listing Day Open (T+3)';
  asOfTimestamp: string;
  modelVersion: string;
  provenance: 'VERIFIED_EXCHANGE_PRIMARY' | 'INVESTORGAIN_LIVE_FEED' | 'CHITTORGARH_OTC_DESK' | 'HISTORICAL_OBSERVATION';
  caveat: string;
  confidenceInterval: {
    lowerPct: number;
    upperPct: number;
    lowerPrice: number;
    upperPrice: number;
  };
  sentimentVerdict: 'STRONG_POP' | 'MODERATE_POP' | 'FLAT' | 'DISCOUNT_RISK';
  manipulationRisk: boolean; // Flagged when GMP is divorced from institutional QIB demand
  multiSourceConsensus: {
    sources: MultiSourceGmpQuote[];
    consensusGmp: number;
    consensusGainPct: number;
    sourceSpreadPct: number;
    confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  };
  attributions: FactorAttribution[];
  /** Held-out test results of the trained model for this IPO's segment and input type. */
  benchmarkComparison: {
    /** Error of the plain GMP forecast on held-out IPOs that had a quote. */
    naiveGmpMae: number;
    /** Error of this model on the same kind of held-out IPOs as this one. */
    mlModelMae: number;
    /** Error of the baseline it is compared with (GMP when quoted, else a 0% forecast). */
    baselineMae: number;
    baselineLabel: 'GMP' | '0% forecast';
    /** Positive: the model beat the baseline; negative: it did worse. */
    errorReductionPct: number;
    testSampleSize: number;
    trainedOnIpos: number;
  };
}

export const ACTIVE_MODEL_VERSION = TRAINED_MODEL.version;
export const REGULATORY_DISCLAIMER =
  'DISCLAIMER: Grey Market Premium (GMP) is an unofficial, unregulated OTC indicator. Predictions are statistical estimates from a model trained on past Indian IPO listings, and the range shown is where 90% of past forecast errors fell. They do not constitute financial advice, SEBI investment recommendations, or guaranteed listing outcomes. Do not make investment decisions solely based on predicted gains.';

const fmtX = (v: number) => `${v.toFixed(v >= 10 ? 0 : 2)}x`;
const FACTOR_LABELS: Record<TrainedFactor, { factor: string; describe: (f: IpoMarketFeatures, gmpPct: number | null) => string }> = {
  gmpLevel: {
    factor: 'GMP level effect',
    describe: (_f, g) =>
      g == null
        ? 'No grey-market quote; past unquoted IPOs are used instead'
        : `How IPOs quoted near ${g.toFixed(1)}% GMP actually listed versus their GMP`,
  },
  isSme: { factor: 'SME platform', describe: (f) => (f.isSme ? 'Listed on the SME platform' : 'Mainboard issue') },
  logSize: {
    factor: 'Issue size',
    describe: (f) => (f.issueSizeCr && f.issueSizeCr > 0 ? `Issue size ₹${f.issueSizeCr.toLocaleString('en-IN')} Cr` : 'Issue size not published; typical size used'),
  },
  logPrice: { factor: 'Issue price', describe: (f) => `Issue price ₹${f.issuePrice.toLocaleString('en-IN')}` },
  logTotal: {
    factor: 'Overall subscription',
    describe: (f) => `Subscribed ${fmtX(f.totalSubscriptionMultiple ?? 0)} overall`,
  },
};

const impactOf = (v: number): FactorAttribution['impact'] => (v > 0.5 ? 'positive' : v < -0.5 ? 'negative' : 'neutral');
const fmtPct = (v: number) => `${v > 0 ? '+' : ''}${v}%`;

/**
 * Summarises the GMP quotes actually available (scraped sources only; nothing is synthesised)
 */
function buildMultiSourceTelemetry(
  baseGmp: number,
  issuePrice: number,
  existingQuotes?: MultiSourceGmpQuote[]
): {
  sources: MultiSourceGmpQuote[];
  consensusGmp: number;
  consensusGainPct: number;
  sourceSpreadPct: number;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
} {
  if (existingQuotes && existingQuotes.length > 0) {
    const sumGmp = existingQuotes.reduce((acc, q) => acc + q.gmp, 0);
    const avgGmp = Math.round(sumGmp / existingQuotes.length);
    const gmpVals = existingQuotes.map((q) => q.gmp);
    const maxVal = Math.max(...gmpVals);
    const minVal = Math.min(...gmpVals);
    const spreadPct = Number((((maxVal - minVal) / Math.max(1, avgGmp)) * 100).toFixed(1));
    const consensusGainPct = issuePrice > 0 ? Number(((avgGmp / issuePrice) * 100).toFixed(2)) : 0;
    const confidence: 'HIGH' | 'MEDIUM' | 'LOW' =
      spreadPct <= 10 ? 'HIGH' : spreadPct <= 20 ? 'MEDIUM' : 'LOW';

    return {
      sources: existingQuotes,
      consensusGmp: avgGmp,
      consensusGainPct,
      sourceSpreadPct: spreadPct,
      confidence,
    };
  }

  // Only the real scraped InvestorGain quote is reported. Other desks are not scraped, so no
  // figures are invented for them (a single source has no spread to measure).
  const igGmp = Math.max(0, baseGmp);
  const sources: MultiSourceGmpQuote[] = [
    {
      sourceName: 'InvestorGain',
      gmp: igGmp,
      percent: issuePrice > 0 ? Number(((igGmp / issuePrice) * 100).toFixed(2)) : 0,
      asOf: 'Latest scraped quote',
      reliability: 'MEDIUM',
    },
  ];

  const avgGmp = igGmp;
  const spreadPct = 0;
  const consensusGainPct = issuePrice > 0 ? Number(((avgGmp / issuePrice) * 100).toFixed(2)) : 0;
  const confidence: 'HIGH' | 'MEDIUM' | 'LOW' = igGmp > 0 ? 'MEDIUM' : 'LOW';

  return {
    sources,
    consensusGmp: avgGmp,
    consensusGainPct,
    sourceSpreadPct: spreadPct,
    confidence,
  };
}

/**
 * Predicts the listing-day gain with the trained model.
 * Before bidding closes the "pre-bidding" model is used (GMP, size, SME); once it has closed the
 * "full" model also sees the final subscription. When there is a GMP quote the forecast is GMP plus
 * the learned correction; without one it is the model trained on IPOs that had no quote.
 */
export function predictListingGain(features: IpoMarketFeatures): MlListingGainPrediction {
  const {
    symbol,
    companyName = symbol,
    issuePrice,
    gmp,
    qibSubscriptionMultiple = 0,
    niiSubscriptionMultiple = 0,
    retailSubscriptionMultiple = 0,
    totalSubscriptionMultiple = 0,
    issueSizeCr,
    isSme = false,
    status = 'open',
    listingPrice,
    actualListingGainPct,
    multiSourceQuotes,
  } = features;

  const validPrice = issuePrice > 0 ? issuePrice : 100;
  const naiveGmpGainPct = Number(((gmp / validPrice) * 100).toFixed(2));

  let lifecycleStage: MlListingGainPrediction['lifecycleStage'] = 'BIDDING_ACTIVE';
  if (status === 'listed') lifecycleStage = 'LISTED_SECONDARY';
  else if (status === 'closed') lifecycleStage = 'BIDDING_CLOSED';
  else if (status === 'upcoming' || (qibSubscriptionMultiple === 0 && niiSubscriptionMultiple === 0 && retailSubscriptionMultiple === 0 && totalSubscriptionMultiple === 0)) {
    lifecycleStage = 'PRE_BIDDING';
  }
  // The final subscription is only known once bidding has closed; a live, partial book is not
  // comparable with the final figures the model was trained on.
  const stage: TrainedStage = lifecycleStage === 'BIDDING_CLOSED' || lifecycleStage === 'LISTED_SECONDARY' ? 'full' : 'pre-bidding';

  const multiSource = buildMultiSourceTelemetry(gmp, validPrice, multiSourceQuotes);
  const consensusGmpPct = multiSource.consensusGainPct > 0 ? multiSource.consensusGainPct : naiveGmpGainPct;
  const hasGmp = features.hasGmpQuote ?? (gmp !== 0 || (multiSourceQuotes?.length ?? 0) > 0);

  const gmpInput = hasGmp ? consensusGmpPct : null;
  const t = predictWithTrainedModel(
    stage,
    { gmpPct: gmpInput, isSme, issueSizeCr, issuePrice: validPrice, totalSubscription: totalSubscriptionMultiple },
    { attributions: true }
  );
  const mlPredictedGainPct = t.gainPct;
  const predictedListingPrice = Number((validPrice * (1 + mlPredictedGainPct / 100)).toFixed(2));
  const { stats } = TRAINED_MODEL;

  const segmentLabel = isSme ? 'SME' : 'mainboard';
  const attributions: FactorAttribution[] = [
    {
      factor: 'Grey market premium (starting point)',
      contributionPct: t.gmpAnchorPct,
      impact: impactOf(t.gmpAnchorPct),
      explanation: hasGmp
        ? `Latest grey-market quote ₹${multiSource.consensusGmp || gmp} (${fmtPct(Number(consensusGmpPct.toFixed(2)))} of the issue price). In past IPOs this was the strongest single signal, so the forecast starts from it.`
        : `No grey-market quote. Across ${stats.withoutGmp.n} past IPOs without a quote the median listing gain was ${fmtPct(stats.withoutGmp.medianGain)}, so the forecast starts from 0%.`,
    },
    {
      factor: hasGmp ? 'Typical GMP error (learned)' : 'No-quote baseline (learned)',
      contributionPct: t.interceptPct,
      impact: impactOf(t.interceptPct),
      explanation: hasGmp
        ? `Average correction the model applies to recent ${segmentLabel} IPOs. Recent listings count more, so it follows how the gap between GMP and the listing price is moving (across all ${stats.withGmp.n} quoted IPOs since ${TRAINED_MODEL.dataRange.from.slice(0, 4)} the median listing came ${Math.abs(stats.withGmp.medianGainMinusGmp)} pts ${stats.withGmp.medianGainMinusGmp < 0 ? 'below' : 'above'} GMP).`
        : `Average outcome the model expects for a recent ${segmentLabel} IPO without a quote.`,
    },
    ...t.terms.map((term) => {
      const label = FACTOR_LABELS[term.feature];
      const v = term.contributionPct;
      return {
        factor: label.factor,
        contributionPct: v,
        impact: impactOf(v),
        explanation: `${label.describe(features, gmpInput)}. ${
          Math.abs(v) < 0.1
            ? 'Makes almost no difference for this IPO compared with a typical recent one.'
            : `Moves this forecast ${v > 0 ? 'up' : 'down'} ${Math.abs(v).toFixed(2)} pts compared with a typical recent IPO (Shapley value of the boosted-tree model).`
        }`,
      };
    }),
    ...(Math.abs(t.clipAdjustmentPct) >= 0.01
      ? [
          {
            factor: 'Listing price limit',
            contributionPct: t.clipAdjustmentPct,
            impact: impactOf(t.clipAdjustmentPct),
            explanation: isSme
              ? 'SME issues cannot open more than 90% above the issue price, so the forecast is capped there.'
              : 'Capped at the largest listing move seen in training.',
          },
        ]
      : []),
  ];

  let sentimentVerdict: MlListingGainPrediction['sentimentVerdict'] = 'MODERATE_POP';
  if (mlPredictedGainPct >= 35) sentimentVerdict = 'STRONG_POP';
  else if (mlPredictedGainPct >= 10) sentimentVerdict = 'MODERATE_POP';
  else if (mlPredictedGainPct >= 0) sentimentVerdict = 'FLAT';
  else sentimentVerdict = 'DISCOUNT_RISK';

  // A high GMP with a weak institutional book. Only flagged when the QIB figure is actually known.
  const manipulationRisk =
    lifecycleStage !== 'PRE_BIDDING'
      ? naiveGmpGainPct >= 25 && qibSubscriptionMultiple > 0 && qibSubscriptionMultiple < 2.0
      : naiveGmpGainPct >= 35 && multiSource.sourceSpreadPct > 20;

  const actualListingGainVal =
    actualListingGainPct !== undefined
      ? actualListingGainPct
      : listingPrice && validPrice > 0
      ? Number((((listingPrice - validPrice) / validPrice) * 100).toFixed(2))
      : undefined;
  const predictionErrorPct = actualListingGainVal !== undefined ? Number((actualListingGainVal - mlPredictedGainPct).toFixed(2)) : undefined;

  const m = t.metrics;
  const modelMae = hasGmp ? m.withGmp.modelMae : m.withoutGmp.modelMae;
  const baselineMae = hasGmp ? m.withGmp.gmpForecastMae : m.withoutGmp.zeroForecastMae;

  return {
    symbol: symbol.toUpperCase(),
    companyName,
    lifecycleStage,
    naiveGmpGainPct,
    mlPredictedGainPct,
    predictedListingPrice,
    actualListingPrice: listingPrice,
    actualListingGainPct: actualListingGainVal,
    predictionErrorPct,
    currency: 'INR',
    horizon: 'Listing Day Open (T+3)',
    asOfTimestamp: new Date().toISOString(),
    modelVersion: ACTIVE_MODEL_VERSION,
    provenance: 'INVESTORGAIN_LIVE_FEED',
    caveat: REGULATORY_DISCLAIMER,
    confidenceInterval: {
      lowerPct: t.lowerPct,
      upperPct: t.upperPct,
      lowerPrice: Number((validPrice * (1 + t.lowerPct / 100)).toFixed(2)),
      upperPrice: Number((validPrice * (1 + t.upperPct / 100)).toFixed(2)),
    },
    sentimentVerdict,
    manipulationRisk,
    multiSourceConsensus: multiSource,
    attributions,
    benchmarkComparison: {
      naiveGmpMae: m.withGmp.gmpForecastMae,
      mlModelMae: modelMae,
      baselineMae,
      baselineLabel: hasGmp ? 'GMP' : '0% forecast',
      errorReductionPct: baselineMae > 0 ? Number((((baselineMae - modelMae) / baselineMae) * 100).toFixed(1)) : 0,
      testSampleSize: hasGmp ? m.withGmp.n : m.withoutGmp.n,
      trainedOnIpos: TRAINED_MODEL.sampleSize,
    },
  };
}

/**
 * Validates whether an IPO feature set is sufficient to generate an econometric prediction
 */
export function validateIpoFeatures(features: Partial<IpoMarketFeatures>): {
  valid: boolean;
  missingFields: string[];
  reason?: string;
} {
  const missingFields: string[] = [];
  if (!features.symbol || features.symbol.trim() === '') missingFields.push('symbol');

  if (missingFields.length > 0) {
    return {
      valid: false,
      missingFields,
      reason: `Insufficient validated primary market data. Missing: ${missingFields.join(', ')}.`,
    };
  }

  return { valid: true, missingFields: [] };
}

/**
 * Accuracy of the trained model on the held-out newest 20% of listings (never used in training),
 * against the plain GMP forecast and a flat 0% forecast. Figures in percentage points of gain.
 */
export function computeEvaluationMetrics() {
  const full = TRAINED_MODEL.stages.full.test;
  const pre = TRAINED_MODEL.stages['pre-bidding'].test;
  return {
    trainedOnIpos: TRAINED_MODEL.sampleSize,
    dataRange: TRAINED_MODEL.dataRange,
    split: TRAINED_MODEL.split,
    sampleSize: full.all.n,
    naiveGmpMae: full.all.withGmp.gmpForecastMae,
    mlModelMaeOnGmpRows: full.all.withGmp.modelMae,
    mlModelMae: full.all.modelMae,
    mlModelRmse: full.all.modelRmse,
    zeroForecastMae: full.all.zeroForecastMae,
    errorReductionVsGmpPct: Number(
      (((full.all.withGmp.gmpForecastMae - full.all.withGmp.modelMae) / full.all.withGmp.gmpForecastMae) * 100).toFixed(1)
    ),
    directionHitPct: full.all.directionHitPct,
    bySegment: { mainboard: full.mainboard, sme: full.sme },
    preBidding: pre.all,
  };
}

export interface GmpPredictionParams {
  symbol: string;
  companyName: string;
  price: number;
  series?: string;
  issueSizeCr?: number;
  currentSubscription?: number;
  qibSubscription?: number;
  retailSubscription?: number;
  niiSubscription?: number;
  status?: string;
}

export interface PredictedGmpResult {
  predictedGmp: number;
  predictedGainPct: number;
  isAiPredicted: boolean;
  predictedListingPrice: number;
  sentiment: 'STRONG_POP' | 'MODERATE_POP' | 'FLAT' | 'DISCOUNT_RISK';
}

/**
 * Expected listing gain for an open or upcoming IPO that has no grey-market quote, from the
 * trained model. In past listings IPOs without a quote listed close to flat, so this usually
 * returns 0% and isAiPredicted: false: callers then keep showing "no GMP" instead of a made-up one.
 */
export function predictGmpForIpo(params: GmpPredictionParams): PredictedGmpResult {
  const p = Math.max(1, params.price || 100);
  const isSme = params.series === 'SME';
  if (params.series === 'DEBT') {
    return { predictedGmp: 0, predictedGainPct: 0, isAiPredicted: false, predictedListingPrice: p, sentiment: 'FLAT' };
  }
  const closed = params.status === 'Closed';
  const t = predictWithTrainedModel(closed ? 'full' : 'pre-bidding', {
    gmpPct: null,
    isSme,
    issueSizeCr: params.issueSizeCr,
    issuePrice: p,
    totalSubscription: closed ? params.currentSubscription : null,
  });
  const predictedGmp = Math.round((p * t.gainPct) / 100);
  const predictedGainPct = Number(t.gainPct.toFixed(1));
  return {
    predictedGmp,
    predictedGainPct,
    isAiPredicted: predictedGmp !== 0,
    predictedListingPrice: Math.round((p + predictedGmp) * 100) / 100,
    sentiment: predictedGainPct >= 20 ? 'STRONG_POP' : predictedGainPct >= 8 ? 'MODERATE_POP' : predictedGainPct >= 0 ? 'FLAT' : 'DISCOUNT_RISK',
  };
}
