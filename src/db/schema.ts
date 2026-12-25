import {
  pgTable, text, varchar, integer, numeric, boolean, timestamp, serial, jsonb,
  index, uniqueIndex, vector, doublePrecision,
} from 'drizzle-orm/pg-core';

/**
 * IPOLENS Production Database Schema (Drizzle ORM for PostgreSQL / Supabase / Neon)
 * Maps domain models for multi-PAN family bidding, applications, holdings, and exchange telemetry.
 */

// 1. Family PAN Profiles Table
export const familyPansTable = pgTable('family_pans', {
  id: varchar('id', { length: 64 }).primaryKey(),
  userId: varchar('user_id', { length: 64 }).notNull().default('default_user'),
  name: varchar('name', { length: 128 }).notNull(),
  relationship: varchar('relationship', { length: 32 }).notNull(), // 'Self' | 'Spouse' | 'Parent' | 'Child' | 'HUF' | 'Other'
  pan: varchar('pan', { length: 16 }).notNull(),                   // Masked/Secure PAN (e.g. ABCDE****F)
  panEncrypted: text('pan_encrypted'),                            // AES-256-GCM Encrypted PAN string
  panHash: varchar('pan_hash', { length: 64 }),                    // HMAC-SHA256 of the PAN for ownership checks (server key)
  broker: varchar('broker', { length: 64 }).notNull(),             // 'Zerodha' | 'Groww' | 'AngelOne' | 'Upstox'
  dematId: varchar('demat_id', { length: 64 }),                    // DP Client ID
  bankUpi: varchar('bank_upi', { length: 64 }),                    // UPI ID for ASBA mandate
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [
  index('family_pans_user_pan_hash_idx').on(t.userId, t.panHash),
]);

// 2. IPO Applications Table (SEBI Multi-PAN Bidding Tracker)
export const ipoApplicationsTable = pgTable('ipo_applications', {
  id: varchar('id', { length: 64 }).primaryKey(),
  userId: varchar('user_id', { length: 64 }).notNull().default('default_user'),
  ipoSymbol: varchar('ipo_symbol', { length: 32 }).notNull(),
  companyName: varchar('company_name', { length: 256 }).notNull(),
  panId: varchar('pan_id', { length: 64 }).notNull(),
  panNumber: varchar('pan_number', { length: 16 }).notNull(),      // Masked PAN
  holderName: varchar('holder_name', { length: 128 }).notNull(),
  relationship: varchar('relationship', { length: 32 }).notNull(),
  category: varchar('category', { length: 32 }).notNull(),         // 'Retail' | 'sNII' | 'bNII' | 'Employee'
  lots: integer('lots').notNull(),
  shares: integer('shares').notNull(),
  bidPrice: numeric('bid_price', { precision: 12, scale: 2 }).notNull(),
  blockedAmount: numeric('blocked_amount', { precision: 14, scale: 2 }).notNull(),
  status: varchar('status', { length: 32 }).notNull().default('Applied'), // 'Applied' | 'Mandate Approved' | 'Allotted' | 'Not Allotted' | 'Refunded'
  allottedShares: integer('allotted_shares').default(0),
  appliedAt: timestamp('applied_at').notNull().defaultNow(),
  // Allotment engine bookkeeping (additive)
  allotmentStatus: varchar('allotment_status', { length: 40 }).notNull().default('PENDING'), // ALLOTTED | NOT_ALLOTTED | PENDING
  checkedAt: timestamp('checked_at'),
  attemptCount: integer('attempt_count').notNull().default(0),
  lastErrorCode: varchar('last_error_code', { length: 64 }),
}, (t) => [
  index('ipo_applications_status_symbol_idx').on(t.allotmentStatus, t.ipoSymbol),
  index('ipo_applications_user_idx').on(t.userId),
]);

// 3. Demat Portfolio Holdings Table (Credential-free Broker Ingestion)
export const portfolioHoldingsTable = pgTable('portfolio_holdings', {
  id: varchar('id', { length: 64 }).primaryKey(),
  userId: varchar('user_id', { length: 64 }).notNull().default('default_user'),
  symbol: varchar('symbol', { length: 32 }).notNull(),
  isin: varchar('isin', { length: 32 }).notNull(),
  companyName: varchar('company_name', { length: 256 }).notNull(),
  quantity: numeric('quantity', { precision: 18, scale: 4 }).notNull(), // fractional for ETF / MF units in a CAS
  averageBuyPrice: numeric('average_buy_price', { precision: 12, scale: 2 }).notNull(),
  currentPrice: numeric('current_price', { precision: 12, scale: 2 }).notNull(),
  isIpoAllotment: boolean('is_ipo_allotment').default(false),
  importedFromBroker: varchar('imported_from_broker', { length: 64 }), // 'Zerodha' | 'Groww' | 'AngelOne' | 'Upstox'
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (t) => [
  index('portfolio_holdings_user_idx').on(t.userId),
]);

// 4. Exchange Telemetry & Subscription Snapshots Table
export const exchangeSnapshotsTable = pgTable('exchange_snapshots', {
  id: serial('id').primaryKey(),
  symbol: varchar('symbol', { length: 32 }).notNull(),
  snapshotType: varchar('snapshot_type', { length: 32 }).notNull(), // 'SUBSCRIPTION' | 'CANDLES' | 'REGISTRAR'
  data: jsonb('data').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [index('exchange_snapshots_symbol_type_idx').on(t.symbol, t.snapshotType, t.createdAt)]);

// Type inference exports
export type FamilyPanSelect = typeof familyPansTable.$inferSelect;
export type FamilyPanInsert = typeof familyPansTable.$inferInsert;

export type IpoApplicationSelect = typeof ipoApplicationsTable.$inferSelect;
export type IpoApplicationInsert = typeof ipoApplicationsTable.$inferInsert;

export type PortfolioHoldingSelect = typeof portfolioHoldingsTable.$inferSelect;
export type PortfolioHoldingInsert = typeof portfolioHoldingsTable.$inferInsert;

export type ExchangeSnapshotSelect = typeof exchangeSnapshotsTable.$inferSelect;
export type ExchangeSnapshotInsert = typeof exchangeSnapshotsTable.$inferInsert;

// 5. Master IPOs Directory Table
export const iposTable = pgTable('ipos', {
  id: varchar('id', { length: 64 }).primaryKey(),
  companyName: varchar('company_name', { length: 256 }).notNull(),
  symbol: varchar('symbol', { length: 32 }).notNull().unique(),
  status: varchar('status', { length: 32 }).notNull(), // 'Upcoming' | 'Open' | 'Closed' | 'Listed'
  series: varchar('series', { length: 16 }).default('EQ'), // 'EQ' | 'SME'
  priceLow: numeric('price_low', { precision: 12, scale: 2 }),
  priceHigh: numeric('price_high', { precision: 12, scale: 2 }),
  lotSize: integer('lot_size'),
  issueSize: varchar('issue_size', { length: 64 }),
  openDate: varchar('open_date', { length: 64 }),
  closeDate: varchar('close_date', { length: 64 }),
  allotmentDate: varchar('allotment_date', { length: 64 }),
  listingDate: varchar('listing_date', { length: 64 }),
  registrar: varchar('registrar', { length: 128 }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
  // Live-ingestion additions
  registrarSlug: varchar('registrar_slug', { length: 32 }),
  registrarCompanyId: varchar('registrar_company_id', { length: 64 }),
  /** When the registrar's public company list first showed this IPO (its allotment link opened). */
  allotmentLinkLiveAt: timestamp('allotment_link_live_at'),
  exchange: varchar('exchange', { length: 16 }), // NSE | BSE | NSE,BSE
  isin: varchar('isin', { length: 16 }),
  issuePrice: numeric('issue_price', { precision: 12, scale: 2 }),
  listingPrice: numeric('listing_price', { precision: 12, scale: 2 }),
  freshIssueCr: numeric('fresh_issue_cr', { precision: 14, scale: 2 }),
  ofsCr: numeric('ofs_cr', { precision: 14, scale: 2 }),
  issueSizeCr: numeric('issue_size_cr', { precision: 14, scale: 2 }),
  source: varchar('source', { length: 64 }),
  fetchedAt: timestamp('fetched_at'),
  raw: jsonb('raw'),
});

// 6. IPO Subscription Telemetry Table
export const ipoSubscriptionsTable = pgTable('ipo_subscription', {
  id: serial('id').primaryKey(),
  ipoId: varchar('ipo_id', { length: 64 }).notNull(),
  symbol: varchar('symbol', { length: 32 }).notNull(),
  retail: numeric('retail', { precision: 8, scale: 2 }).notNull().default('0.00'),
  nii: numeric('nii', { precision: 8, scale: 2 }).notNull().default('0.00'),
  qib: numeric('qib', { precision: 8, scale: 2 }).notNull().default('0.00'),
  employee: numeric('employee', { precision: 8, scale: 2 }).default('0.00'),
  total: numeric('total', { precision: 8, scale: 2 }).notNull().default('0.00'),
  recordedAt: timestamp('recorded_at').notNull().defaultNow(),
}, (t) => [index('ipo_subscription_symbol_idx').on(t.symbol, t.recordedAt)]);

// 7. IPO Grey Market Premium (GMP) History Table
export const ipoGmpHistoryTable = pgTable('ipo_gmp_history', {
  id: serial('id').primaryKey(),
  ipoId: varchar('ipo_id', { length: 64 }).notNull(),
  symbol: varchar('symbol', { length: 32 }).notNull(),
  gmp: numeric('gmp', { precision: 10, scale: 2 }).notNull(),
  gmpPercent: numeric('gmp_percent', { precision: 8, scale: 2 }),
  source: varchar('source', { length: 64 }).default('Market Feed'),
  recordedAt: timestamp('recorded_at').notNull().defaultNow(),
  fetchedAt: timestamp('fetched_at'),
}, (t) => [index('ipo_gmp_history_symbol_idx').on(t.symbol, t.recordedAt)]);

// 8. Live Market Quotes Table
export const marketQuotesTable = pgTable('market_quotes', {
  id: serial('id').primaryKey(),
  symbol: varchar('symbol', { length: 32 }).notNull().unique(),
  ltp: numeric('ltp', { precision: 12, scale: 2 }).notNull(),
  open: numeric('open', { precision: 12, scale: 2 }).notNull(),
  high: numeric('high', { precision: 12, scale: 2 }).notNull(),
  low: numeric('low', { precision: 12, scale: 2 }).notNull(),
  previousClose: numeric('previous_close', { precision: 12, scale: 2 }).notNull(),
  volume: integer('volume').notNull().default(0),
  change: numeric('change', { precision: 12, scale: 2 }).notNull().default('0.00'),
  changePercent: numeric('change_percent', { precision: 8, scale: 2 }).notNull().default('0.00'),
  timestamp: timestamp('timestamp').notNull().defaultNow(),
});

// 9. Market OHLC Candle History Table
export const marketOhlcTable = pgTable('market_ohlc', {
  id: serial('id').primaryKey(),
  symbol: varchar('symbol', { length: 32 }).notNull(),
  timeframe: varchar('timeframe', { length: 16 }).notNull(), // '1m' | '5m' | '15m' | '30m' | '1H' | '1D' | '1W' | '1M'
  timestamp: timestamp('timestamp').notNull(),
  open: numeric('open', { precision: 12, scale: 2 }).notNull(),
  high: numeric('high', { precision: 12, scale: 2 }).notNull(),
  low: numeric('low', { precision: 12, scale: 2 }).notNull(),
  close: numeric('close', { precision: 12, scale: 2 }).notNull(),
  volume: integer('volume').notNull().default(0),
});

// 10. User Market Watchlist Table
export const marketWatchlistTable = pgTable('market_watchlist', {
  id: varchar('id', { length: 64 }).primaryKey(),
  userId: varchar('user_id', { length: 64 }).notNull().default('default_user'),
  symbol: varchar('symbol', { length: 32 }).notNull(),
  companyName: varchar('company_name', { length: 256 }).notNull(),
  addedAt: timestamp('added_at').notNull().defaultNow(),
}, (t) => [index('market_watchlist_user_symbol_idx').on(t.userId, t.symbol)]);

// 11. Registered Users Table (Enterprise Authentication & DPDP Compliance)
export const usersTable = pgTable('users', {
  id: varchar('id', { length: 64 }).primaryKey(),
  name: varchar('name', { length: 128 }).notNull(),
  email: varchar('email', { length: 256 }).notNull().unique(),
  googleSub: varchar('google_sub', { length: 128 }).unique(),
  passwordHash: text('password_hash').notNull(),
  salt: varchar('salt', { length: 64 }).notNull(),
  role: varchar('role', { length: 32 }).notNull().default('retail'), // 'retail' | 'hni' | 'institutional' | 'admin'
  investorCategory: varchar('investor_category', { length: 32 }).notNull().default('Retail'), // 'Retail' | 'sNII' | 'bNII' | 'Institutional'
  primaryPan: varchar('primary_pan', { length: 32 }),                // Masked PAN only (e.g. ABCDE****F)
  primaryPanHash: varchar('primary_pan_hash', { length: 64 }),      // HMAC-SHA256 of the primary PAN for ownership checks
  avatarUrl: text('avatar_url'),
  termsAccepted: boolean('terms_accepted').default(true),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
  phone: varchar('phone', { length: 20 }),
  whatsappOptIn: boolean('whatsapp_opt_in').notNull().default(false), // unused: WhatsApp alerts were removed
  /** Opt-in: look up this user's saved PANs at the registrar once an IPO's allotment link opens. */
  autoAllotmentCheck: boolean('auto_allotment_check').notNull().default(false),
});

// 12. User Sessions Table (HttpOnly Session Security)
export const sessionsTable = pgTable('user_sessions', {
  id: varchar('id', { length: 128 }).primaryKey(), // SHA-256 of the session token (rows from before 0012 hold the token itself)
  userId: varchar('user_id', { length: 64 }).notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),    // Idle timeout: sessions unused for 24 h are revoked
}, (t) => [
  index('user_sessions_user_idx').on(t.userId),
  index('user_sessions_expires_idx').on(t.expiresAt),
]);

// 12b. App lock: one PIN per account, so the same lock applies on every device the user signs in on.
// Only a PBKDF2 hash is stored; PINs are checked on the server with a per-account attempt cap.
export const userAppLocksTable = pgTable('user_app_locks', {
  userId: varchar('user_id', { length: 64 }).primaryKey(),
  pinHash: varchar('pin_hash', { length: 128 }).notNull(),
  pinSalt: varchar('pin_salt', { length: 64 }).notNull(),
  pinLength: integer('pin_length').notNull(),
  autoLockSeconds: integer('auto_lock_seconds').notNull().default(60),
  failedAttempts: integer('failed_attempts').notNull().default(0), // Wrong PINs since the last correct one
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

// 12c. Two-factor sign-in (TOTP authenticator app). The secret is encrypted; recovery codes are hashed.
export const userTwoFactorTable = pgTable('user_two_factor', {
  userId: varchar('user_id', { length: 64 }).primaryKey(),
  secretEncrypted: text('secret_encrypted').notNull(),
  enabledAt: timestamp('enabled_at'), // Null until the first code is confirmed; sign-in ignores the row until then
  lastUsedStep: integer('last_used_step').notNull().default(0), // Newest accepted 30 s step, so a code works once
  recoveryCodeHashes: jsonb('recovery_code_hashes').$type<string[]>().notNull().default([]),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

// 12d. Sign-ins that passed the password or Google step and are waiting for a two-factor code.
export const twoFactorChallengesTable = pgTable('two_factor_challenges', {
  id: varchar('id', { length: 64 }).primaryKey(), // SHA-256 of the token in the HttpOnly challenge cookie
  userId: varchar('user_id', { length: 64 }).notNull(),
  rememberMe: boolean('remember_me').notNull().default(false),
  attempts: integer('attempts').notNull().default(0),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [index('two_factor_challenges_expires_idx').on(t.expiresAt)]);

// 13. In-App & Multi-Channel Notifications Table
export const notificationsTable = pgTable('notifications', {
  id: varchar('id', { length: 64 }).primaryKey(),
  userId: varchar('user_id', { length: 64 }).notNull(),
  type: varchar('type', { length: 32 }).notNull(), // 'GMP_JUMP' | 'SUBSCRIPTION_MILESTONE' | 'ALLOTMENT_OUT' | 'LOCKIN_EXPIRY' | 'SYSTEM'
  title: varchar('title', { length: 256 }).notNull(),
  message: text('message').notNull(),
  symbol: varchar('symbol', { length: 32 }),
  read: boolean('read').notNull().default(false),
  metadata: jsonb('metadata'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [index('notifications_user_created_idx').on(t.userId, t.createdAt)]);

// New Type inference exports
export type IpoMasterSelect = typeof iposTable.$inferSelect;
export type IpoMasterInsert = typeof iposTable.$inferInsert;

export type IpoSubscriptionSelect = typeof ipoSubscriptionsTable.$inferSelect;
export type IpoSubscriptionInsert = typeof ipoSubscriptionsTable.$inferInsert;

export type IpoGmpHistorySelect = typeof ipoGmpHistoryTable.$inferSelect;
export type IpoGmpHistoryInsert = typeof ipoGmpHistoryTable.$inferInsert;

export type MarketQuoteSelect = typeof marketQuotesTable.$inferSelect;
export type MarketQuoteInsert = typeof marketQuotesTable.$inferInsert;

export type MarketOhlcSelect = typeof marketOhlcTable.$inferSelect;
export type MarketOhlcInsert = typeof marketOhlcTable.$inferInsert;

export type MarketWatchlistSelect = typeof marketWatchlistTable.$inferSelect;
export type MarketWatchlistInsert = typeof marketWatchlistTable.$inferInsert;

export type UserSelect = typeof usersTable.$inferSelect;
export type UserInsert = typeof usersTable.$inferInsert;

export type SessionSelect = typeof sessionsTable.$inferSelect;
export type SessionInsert = typeof sessionsTable.$inferInsert;

export type NotificationSelect = typeof notificationsTable.$inferSelect;
export type NotificationInsert = typeof notificationsTable.$inferInsert;


// ==========================================================================
// Additive tables: allotment engine, notifications, P&L, DRHP RAG, GMP model
// ==========================================================================

export const pushSubscriptionsTable = pgTable('push_subscriptions', {
  id: serial('id').primaryKey(),
  userId: varchar('user_id', { length: 64 }).notNull(),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [index('push_subscriptions_user_idx').on(t.userId)]);

export const notificationLogTable = pgTable('notification_log', {
  id: serial('id').primaryKey(),
  applicationId: varchar('application_id', { length: 64 }).notNull(),
  channel: varchar('channel', { length: 16 }).notNull(), // IN_APP | WEB_PUSH (older rows may say WHATSAPP)
  outcome: varchar('outcome', { length: 40 }).notNull(), // ALLOTTED | NOT_ALLOTTED
  status: varchar('status', { length: 16 }).notNull(), // PENDING | SENT | FAILED | SKIPPED
  /** Send attempts; SKIPPED and FAILED slots are retried by later runs (FAILED only a few times). */
  attempts: integer('attempts').notNull().default(1),
  error: text('error'),
  sentAt: timestamp('sent_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('notification_log_dedupe_idx').on(t.applicationId, t.channel, t.outcome)]);

/** IPOs a user asked to be alerted about on allotment day (no application needed). */
export const allotmentFollowsTable = pgTable('allotment_follows', {
  id: serial('id').primaryKey(),
  userId: varchar('user_id', { length: 64 }).notNull(),
  symbol: varchar('symbol', { length: 32 }).notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [uniqueIndex('allotment_follows_user_symbol_idx').on(t.userId, t.symbol), index('allotment_follows_symbol_idx').on(t.symbol)]);

/** Allotment results the user noted down after checking the registrar (optionally tied to an application). */
export const allotmentNotesTable = pgTable('allotment_notes', {
  id: varchar('id', { length: 64 }).primaryKey(),
  userId: varchar('user_id', { length: 64 }).notNull(),
  symbol: varchar('symbol', { length: 32 }).notNull(),
  applicationId: varchar('application_id', { length: 64 }),
  holderLabel: varchar('holder_label', { length: 128 }).notNull(),
  outcome: varchar('outcome', { length: 24 }).notNull(), // ALLOTTED | NOT_ALLOTTED | PENDING
  sharesAllotted: integer('shares_allotted').notNull().default(0),
  note: text('note'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (t) => [
  index('allotment_notes_user_symbol_idx').on(t.userId, t.symbol),
  uniqueIndex('allotment_notes_user_application_idx').on(t.userId, t.applicationId),
]);

/**
 * Automatic allotment look-ups of a user's saved PANs, one row per saved PAN and IPO, so a PAN is not
 * queried again once the registrar gave a final answer. Raw PANs are never stored here.
 */
export const panAllotmentScansTable = pgTable('pan_allotment_scans', {
  id: varchar('id', { length: 64 }).primaryKey(),
  userId: varchar('user_id', { length: 64 }).notNull(),
  panId: varchar('pan_id', { length: 64 }).notNull(),
  ipoSymbol: varchar('ipo_symbol', { length: 32 }).notNull(),
  outcome: varchar('outcome', { length: 32 }).notNull().default('PENDING'), // ALLOTTED | NOT_ALLOTTED | NO_APPLICATION | NO_RECORD (unconfirmed, retried) | PENDING | MANUAL_VERIFICATION_REQUIRED
  sharesApplied: integer('shares_applied').notNull().default(0),
  sharesAllotted: integer('shares_allotted').notNull().default(0),
  applicationId: varchar('application_id', { length: 64 }),
  attemptCount: integer('attempt_count').notNull().default(0),
  lastErrorCode: varchar('last_error_code', { length: 64 }),
  checkedAt: timestamp('checked_at').notNull().defaultNow(),
}, (t) => [
  uniqueIndex('pan_allotment_scans_pan_symbol_idx').on(t.panId, t.ipoSymbol),
  index('pan_allotment_scans_user_symbol_idx').on(t.userId, t.ipoSymbol),
]);

export const portfolioPnlJournalTable = pgTable('portfolio_pnl_journal', {
  id: serial('id').primaryKey(),
  userId: varchar('user_id', { length: 64 }).notNull(),
  applicationId: varchar('application_id', { length: 64 }).notNull().unique(),
  symbol: varchar('symbol', { length: 32 }).notNull(),
  sharesApplied: integer('shares_applied').notNull(),
  sharesAllotted: integer('shares_allotted').notNull(),
  issuePrice: numeric('issue_price', { precision: 12, scale: 2 }).notNull(),
  investedAmount: numeric('invested_amount', { precision: 14, scale: 2 }).notNull(),
  refundAmount: numeric('refund_amount', { precision: 14, scale: 2 }).notNull(),
  listingPrice: numeric('listing_price', { precision: 12, scale: 2 }),
  listingGainAmount: numeric('listing_gain_amount', { precision: 14, scale: 2 }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (t) => [index('pnl_journal_user_idx').on(t.userId)]);

export const drhpDocumentsTable = pgTable('drhp_documents', {
  id: varchar('id', { length: 64 }).primaryKey(),
  userId: varchar('user_id', { length: 64 }).notNull(),
  symbol: varchar('symbol', { length: 32 }),
  companyName: varchar('company_name', { length: 256 }),
  sourceUrl: text('source_url'),
  fileName: varchar('file_name', { length: 256 }),
  sha256: varchar('sha256', { length: 64 }).notNull(),
  pageCount: integer('page_count').notNull().default(0),
  chunkCount: integer('chunk_count').notNull().default(0),
  status: varchar('status', { length: 16 }).notNull().default('QUEUED'), // QUEUED | INDEXING | READY | FAILED
  error: text('error'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (t) => [index('drhp_documents_symbol_idx').on(t.symbol), index('drhp_documents_sha_idx').on(t.sha256)]);

export const drhpPagesTable = pgTable('drhp_pages', {
  id: serial('id').primaryKey(),
  documentId: varchar('document_id', { length: 64 }).notNull(),
  pageNumber: integer('page_number').notNull(),
  text: text('text').notNull(),
}, (t) => [uniqueIndex('drhp_pages_doc_page_idx').on(t.documentId, t.pageNumber)]);

export const drhpChunksTable = pgTable('drhp_chunks', {
  id: serial('id').primaryKey(),
  documentId: varchar('document_id', { length: 64 }).notNull(),
  chunkIndex: integer('chunk_index').notNull(),
  pageStart: integer('page_start').notNull(),
  pageEnd: integer('page_end').notNull(),
  section: varchar('section', { length: 64 }).notNull(),
  content: text('content').notNull(),
  embedding: vector('embedding', { dimensions: 768 }),
}, (t) => [
  index('drhp_chunks_doc_idx').on(t.documentId, t.section),
  index('drhp_chunks_embedding_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
]);

export const drhpAnalysesTable = pgTable('drhp_analyses', {
  id: serial('id').primaryKey(),
  documentId: varchar('document_id', { length: 64 }).notNull(),
  model: varchar('model', { length: 64 }).notNull(),
  status: varchar('status', { length: 16 }).notNull().default('RUNNING'), // RUNNING | READY | FAILED
  result: jsonb('result'),
  error: text('error'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (t) => [index('drhp_analyses_doc_idx').on(t.documentId)]);

export const gmpPredictionsTable = pgTable('gmp_predictions', {
  id: serial('id').primaryKey(),
  symbol: varchar('symbol', { length: 32 }).notNull(),
  modelVersion: varchar('model_version', { length: 64 }).notNull(),
  predictedGainPct: doublePrecision('predicted_gain_pct').notNull(),
  predictedGmp: doublePrecision('predicted_gmp'),
  lowerPct: doublePrecision('lower_pct').notNull(),
  upperPct: doublePrecision('upper_pct').notNull(),
  drivers: jsonb('drivers').notNull(),
  features: jsonb('features').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (t) => [index('gmp_predictions_symbol_idx').on(t.symbol, t.createdAt)]);

export const gmpModelsTable = pgTable('gmp_models', {
  id: serial('id').primaryKey(),
  version: varchar('version', { length: 64 }).notNull().unique(),
  coefficients: jsonb('coefficients').notNull(),
  metrics: jsonb('metrics').notNull(),
  trainedOn: integer('trained_on').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const providerTokensTable = pgTable('provider_tokens', {
  provider: varchar('provider', { length: 32 }).primaryKey(), // 'upstox'
  accessToken: text('access_token').notNull(),
  expiresAt: timestamp('expires_at'),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export type PushSubscriptionSelect = typeof pushSubscriptionsTable.$inferSelect;
export type NotificationLogSelect = typeof notificationLogTable.$inferSelect;
export type AllotmentFollowSelect = typeof allotmentFollowsTable.$inferSelect;
export type AllotmentNoteSelect = typeof allotmentNotesTable.$inferSelect;
export type PnlJournalSelect = typeof portfolioPnlJournalTable.$inferSelect;
export type DrhpDocumentSelect = typeof drhpDocumentsTable.$inferSelect;
export type DrhpChunkSelect = typeof drhpChunksTable.$inferSelect;
export type DrhpAnalysisSelect = typeof drhpAnalysesTable.$inferSelect;
export type GmpPredictionSelect = typeof gmpPredictionsTable.$inferSelect;
