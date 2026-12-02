-- Portfolio / family PAN service fixes.
-- quantity: integer -> numeric(18,4) so CAS imports with fractional ETF / MF units can be stored
-- (inserts of e.g. 12.5 units used to fail). Widening cast, existing values are kept as-is.
-- Indexes back the per-user holdings queries and the PAN ownership look-up by (user_id, pan_hash).
-- The PAN index is deliberately not UNIQUE: rows saved before 0004 may lack a hash or hold
-- duplicates; concurrent inserts are serialised in the app with a per-user advisory lock.
ALTER TABLE "portfolio_holdings" ALTER COLUMN "quantity" SET DATA TYPE numeric(18, 4);--> statement-breakpoint
CREATE INDEX "family_pans_user_pan_hash_idx" ON "family_pans" USING btree ("user_id","pan_hash");--> statement-breakpoint
CREATE INDEX "portfolio_holdings_user_idx" ON "portfolio_holdings" USING btree ("user_id");