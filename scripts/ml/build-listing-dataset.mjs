/**
 * Builds the training set for the listing-gain model from the IPOLENS database.
 *
 *   node --env-file=.env.local scripts/ml/build-listing-dataset.mjs
 *
 * One row per listed IPO with a real issue price and listing price. Only information that was
 * known before listing day is used as an input:
 *  - GMP: the last grey-market quote dated strictly before the listing date (no listing-day print).
 *  - Subscription: the final multiples, fixed when bidding closed (days before listing).
 * The target is the listing-day gain: (listing price - issue price) / issue price, in percent.
 *
 * Writes data/ml/listing-gain-dataset.json, which scripts/ml/train-listing-gain-model.mjs reads.
 */
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set. Run with: node --env-file=.env.local scripts/ml/build-listing-dataset.mjs');
  process.exit(1);
}

const sql = postgres(url, { ssl: 'require', max: 1 });

const rows = await sql`
  with listed as (
    select id, symbol, company_name, series, listing_date, close_date,
           coalesce(nullif(issue_price, 0), nullif(price_high, 0))::float8 as issue_price,
           listing_price::float8 as listing_price,
           issue_size_cr::float8 as issue_size_cr
    from ipos
    where status = 'Listed'
      and listing_price > 0
      and coalesce(nullif(issue_price, 0), nullif(price_high, 0)) > 0
      and listing_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
  ),
  last_gmp as (
    select distinct on (g.ipo_id) g.ipo_id, g.gmp::float8 as gmp, g.gmp_percent::float8 as gmp_percent,
           g.recorded_at::date as gmp_date
    from ipo_gmp_history g
    join listed l on l.id = g.ipo_id
    where g.recorded_at::date < l.listing_date::date
    order by g.ipo_id, g.recorded_at desc
  ),
  final_sub as (
    select distinct on (s.ipo_id) s.ipo_id, s.qib::float8 as qib, s.nii::float8 as nii,
           s.retail::float8 as retail, s.total::float8 as total
    from ipo_subscription s
    join listed l on l.id = s.ipo_id
    order by s.ipo_id, s.recorded_at desc
  )
  select l.*, g.gmp, g.gmp_percent, g.gmp_date, s.qib, s.nii, s.retail, s.total
  from listed l
  left join last_gmp g on g.ipo_id = l.id
  left join final_sub s on s.ipo_id = l.id
  order by l.listing_date, l.symbol
`;
await sql.end();

const round = (v, d = 4) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(d)));

const dataset = rows.map((r) => {
  const gmpPct = r.gmp_percent ?? (r.gmp != null ? (r.gmp / r.issue_price) * 100 : null);
  return {
    symbol: r.symbol,
    companyName: r.company_name,
    isSme: r.series === 'SME',
    listingDate: r.listing_date,
    issuePrice: round(r.issue_price, 2),
    listingPrice: round(r.listing_price, 2),
    issueSizeCr: round(r.issue_size_cr, 2),
    gmpPct: round(gmpPct, 3),
    gmpDate: r.gmp_date ? new Date(r.gmp_date).toISOString().slice(0, 10) : null,
    qib: round(r.qib, 2),
    nii: round(r.nii, 2),
    retail: round(r.retail, 2),
    total: round(r.total, 2),
    listingGainPct: round(((r.listing_price - r.issue_price) / r.issue_price) * 100, 3),
  };
});

const out = path.join(process.cwd(), 'data', 'ml', 'listing-gain-dataset.json');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(
  out,
  JSON.stringify({ builtAt: new Date().toISOString(), source: 'IPOLENS database (InvestorGain feed)', rows: dataset }, null, 1) + '\n'
);

const withGmp = dataset.filter((d) => d.gmpPct != null).length;
const withSub = dataset.filter((d) => d.total != null).length;
console.log(`Wrote ${dataset.length} listed IPOs to ${path.relative(process.cwd(), out)}`);
console.log(`  with pre-listing GMP: ${withGmp}, with final subscription: ${withSub}`);
console.log(`  listing dates ${dataset[0]?.listingDate} .. ${dataset.at(-1)?.listingDate}`);
