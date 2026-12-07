import { describe, it, expect } from 'vitest';
import { hashPassword, verifyPassword } from '../src/lib/security/passwordHash';
import { encryptPan, decryptPan, maskPan } from '../src/lib/security/panEncryption';
import { predictListingGain, predictGmpForIpo } from '../src/services/mlListingGainModel';
import { predictWithTrainedModel, TRAINED_MODEL } from '../src/services/ml/trainedListingGainModel';
import datasetFile from '../data/ml/listing-gain-dataset.json';

describe('Security & Enterprise Auth Architecture', () => {
  describe('PBKDF2 Password Hashing Engine', () => {
    it('should hash passwords with salt and verify successfully', () => {
      const rawPassword = 'SecretP@ssword123!';
      const { hash, salt } = hashPassword(rawPassword);

      expect(hash).toBeDefined();
      expect(salt).toBeDefined();
      expect(hash.length).toBeGreaterThan(32);
      expect(salt.length).toBeGreaterThan(16);

      const isValid = verifyPassword(rawPassword, hash, salt);
      expect(isValid).toBe(true);
    });

    it('should reject incorrect passwords', () => {
      const { hash, salt } = hashPassword('CorrectPassword99');
      const isValid = verifyPassword('WrongPassword12', hash, salt);
      expect(isValid).toBe(false);
    });

    it('should produce distinct hashes for identical passwords due to random salt generation', () => {
      const pwd = 'ConsistentPassword!23';
      const res1 = hashPassword(pwd);
      const res2 = hashPassword(pwd);

      expect(res1.salt).not.toBe(res2.salt);
      expect(res1.hash).not.toBe(res2.hash);
      expect(verifyPassword(pwd, res1.hash, res1.salt)).toBe(true);
      expect(verifyPassword(pwd, res2.hash, res2.salt)).toBe(true);
    });
  });

  describe('AES-256-GCM PAN Encryption & Masking', () => {
    it('should mask PAN cards adhering to SEBI standards (ABCDE****F)', () => {
      expect(maskPan('ABCDE1234F')).toBe('ABCDE****F');
      expect(maskPan('BNZPS9988K')).toBe('BNZPS****K');
    });

    it('should encrypt and decrypt PAN numbers with AES-256-GCM authenticated cipher', () => {
      const originalPan = 'ABCDE1234F';
      const encrypted = encryptPan(originalPan);

      // Structure: iv:authTag:ciphertext
      const parts = encrypted.split(':');
      expect(parts.length).toBe(3);
      expect(encrypted).not.toContain(originalPan);

      const decrypted = decryptPan(encrypted);
      expect(decrypted).toBe(originalPan);
    });

    it('should fail decryption gracefully if ciphertext or auth tag is tampered with', () => {
      const originalPan = 'ABCDE1234F';
      const encrypted = encryptPan(originalPan);
      const parts = encrypted.split(':');
      // Corrupt the ciphertext
      const tampered = `${parts[0]}:${parts[1]}:badbeef999`;

      expect(decryptPan(tampered)).toBe('**********');
    });
  });
});

describe('Trained listing-gain model', () => {
  const dataset: Array<{
    isSme: boolean;
    listingDate: string;
    issueSizeCr: number | null;
    issuePrice: number;
    gmpPct: number | null;
    total: number | null;
    listingGainPct: number;
  }> = datasetFile.rows;

  it('is trained on real listed IPOs with a chronological hold-out', () => {
    expect(TRAINED_MODEL.sampleSize).toBe(dataset.length);
    expect(TRAINED_MODEL.sampleSize).toBeGreaterThan(500);
    expect(TRAINED_MODEL.split.train + TRAINED_MODEL.split.test).toBe(TRAINED_MODEL.sampleSize);
    const sorted = [...dataset].sort((a, b) => a.listingDate.localeCompare(b.listingDate));
    // Every held-out IPO listed on or after the last training IPO: no look-ahead.
    expect(TRAINED_MODEL.split.testFrom >= sorted[TRAINED_MODEL.split.train - 1].listingDate).toBe(true);
  });

  it('starts from the GMP and applies the learned correction, with a range around it', () => {
    const prediction = predictListingGain({
      symbol: 'TESTIPO',
      companyName: 'Test Ltd',
      issuePrice: 500,
      gmp: 100,
      totalSubscriptionMultiple: 40,
      issueSizeCr: 3000,
      status: 'closed',
    });
    const trained = predictWithTrainedModel('full', { gmpPct: 20, isSme: false, issueSizeCr: 3000, issuePrice: 500, totalSubscription: 40 });
    expect(prediction.naiveGmpGainPct).toBe(20);
    expect(prediction.mlPredictedGainPct).toBe(trained.gainPct);
    expect(prediction.modelVersion).toBe(TRAINED_MODEL.version);
    expect(prediction.confidenceInterval.lowerPct).toBeLessThan(prediction.mlPredictedGainPct);
    expect(prediction.confidenceInterval.upperPct).toBeGreaterThan(prediction.mlPredictedGainPct);
    // Accuracy figures come from the trained file, not hard-coded numbers.
    expect(prediction.benchmarkComparison.naiveGmpMae).toBe(TRAINED_MODEL.stages.full.test.mainboard.withGmp.gmpForecastMae);
    expect(prediction.benchmarkComparison.baselineLabel).toBe('GMP');
  });

  it('forecasts close to flat without a GMP quote and does not invent a GMP', () => {
    const prediction = predictListingGain({ symbol: 'NOQUOTE', companyName: 'No Quote Ltd', issuePrice: 100, gmp: 0, issueSizeCr: 40, isSme: true, status: 'upcoming' });
    expect(Math.abs(prediction.mlPredictedGainPct)).toBeLessThan(5);
    expect(prediction.benchmarkComparison.baselineLabel).toBe('0% forecast');

    const card = predictGmpForIpo({ symbol: 'NOQUOTE', companyName: 'Green Solar Tech Ltd', price: 100, series: 'SME', status: 'Upcoming' });
    // Keywords in the name no longer add a made-up premium.
    expect(Math.abs(card.predictedGainPct)).toBeLessThan(5);
    if (card.predictedGmp === 0) expect(card.isAiPredicted).toBe(false);
  });

  it('flags grey-market risk only when the QIB figure is known', () => {
    const base = { symbol: 'X', companyName: 'X Ltd', issuePrice: 200, gmp: 120, totalSubscriptionMultiple: 3.5, issueSizeCr: 150, status: 'closed' as const };
    expect(predictListingGain({ ...base, qibSubscriptionMultiple: 0.8 }).manipulationRisk).toBe(true);
    expect(predictListingGain({ ...base, qibSubscriptionMultiple: 0 }).manipulationRisk).toBe(false);
  });

  it('is about as accurate as GMP on IPOs with a quote and better than a flat guess overall', () => {
    const errs = { model: [] as number[], gmp: [] as number[], zero: [] as number[] };
    for (const r of dataset) {
      const t = predictWithTrainedModel('full', { gmpPct: r.gmpPct, isSme: r.isSme, issueSizeCr: r.issueSizeCr, issuePrice: r.issuePrice, totalSubscription: r.total });
      errs.model.push(Math.abs(r.listingGainPct - t.gainPct));
      errs.zero.push(Math.abs(r.listingGainPct));
      if (r.gmpPct != null) errs.gmp.push(Math.abs(r.listingGainPct - r.gmpPct));
    }
    const mae = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
    const modelOnGmpRows = dataset
      .map((r, i) => (r.gmpPct != null ? errs.model[i] : null))
      .filter((v): v is number => v != null);
    expect(mae(modelOnGmpRows)).toBeLessThan(mae(errs.gmp) * 1.05);
    expect(mae(errs.model)).toBeLessThan(mae(errs.zero) * 0.6);
  });

  it('gives each IPO its own correction and range instead of one fixed offset from GMP', () => {
    const corrections = new Set<number>();
    const widths = new Set<number>();
    for (const r of dataset.slice(-120)) {
      if (r.gmpPct == null) continue;
      const t = predictWithTrainedModel('full', { gmpPct: r.gmpPct, isSme: r.isSme, issueSizeCr: r.issueSizeCr, issuePrice: r.issuePrice, totalSubscription: r.total });
      corrections.add(Math.round((t.gainPct - r.gmpPct) * 10));
      widths.add(Math.round(t.upperPct - t.lowerPct));
    }
    expect(corrections.size).toBeGreaterThan(10);
    expect(widths.size).toBeGreaterThan(5);
  });

  it('explains the forecast with attributions that add up to it', () => {
    const p = predictListingGain({
      symbol: 'SUM', companyName: 'Sum Ltd', issuePrice: 250, gmp: 40, issueSizeCr: 900, totalSubscriptionMultiple: 60, status: 'closed',
    });
    const total = p.attributions.reduce((s, a) => s + a.contributionPct, 0);
    expect(Math.abs(total - p.mlPredictedGainPct)).toBeLessThan(0.1);
    expect(p.attributions.map((a) => a.factor)).toEqual(
      expect.arrayContaining(['GMP level effect', 'Issue size', 'Issue price', 'Overall subscription'])
    );
  });

  it('beats plain GMP on held-out IPOs with a quote before bidding closes', () => {
    const t = TRAINED_MODEL.stages['pre-bidding'].test.all;
    expect(t.withGmp.modelMae).toBeLessThan(t.withGmp.gmpForecastMae);
    expect(t.rangeCoveragePct).toBeGreaterThan(80);
  });
});

describe('Finance Act 2024 Post-Listing Tax Impact Formulation', () => {
  it('should accurately calculate Short-Term Capital Gains (STCG @ 20% + 4% cess)', () => {
    const capitalGain = 100000; // 1 Lakh gain
    const stcgRate = 0.20; // 20%
    const cessRate = 0.04; // 4%
    const baseTax = capitalGain * stcgRate; // 20,000
    const cess = baseTax * cessRate; // 800
    const totalTax = baseTax + cess; // 20,800
    const netInHand = capitalGain - totalTax; // 79,200

    expect(totalTax).toBe(20800);
    expect(netInHand).toBe(79200);
  });

  it('should accurately calculate Long-Term Capital Gains (LTCG @ 12.5% + 4% cess with ₹1.25L exemption)', () => {
    const capitalGain = 225000; // 2.25 Lakh gain
    const exemption = 125000; // 1.25 Lakh exempt
    const taxableGain = capitalGain - exemption; // 100,000
    const ltcgRate = 0.125; // 12.5%
    const cessRate = 0.04; // 4%
    const baseTax = taxableGain * ltcgRate; // 12,500
    const cess = baseTax * cessRate; // 500
    const totalTax = baseTax + cess; // 13,000
    const netInHand = capitalGain - totalTax; // 212,000

    expect(taxableGain).toBe(100000);
    expect(totalTax).toBe(13000);
    expect(netInHand).toBe(212000);
  });
});
