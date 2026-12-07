CREATE TABLE "pan_allotment_scans" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"user_id" varchar(64) NOT NULL,
	"pan_id" varchar(64) NOT NULL,
	"ipo_symbol" varchar(32) NOT NULL,
	"outcome" varchar(32) DEFAULT 'PENDING' NOT NULL,
	"shares_applied" integer DEFAULT 0 NOT NULL,
	"shares_allotted" integer DEFAULT 0 NOT NULL,
	"application_id" varchar(64),
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"last_error_code" varchar(64),
	"checked_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "pan_allotment_scans_pan_symbol_idx" ON "pan_allotment_scans" USING btree ("pan_id","ipo_symbol");--> statement-breakpoint
CREATE INDEX "pan_allotment_scans_user_symbol_idx" ON "pan_allotment_scans" USING btree ("user_id","ipo_symbol");--> statement-breakpoint
-- Same lockdown as 0003: RLS on with no policies, no Supabase API-role access.
ALTER TABLE "pan_allotment_scans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "pan_allotment_scans" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "pan_allotment_scans" FROM authenticated;
  END IF;
END
$$;
