CREATE TABLE "allotment_follows" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" varchar(64) NOT NULL,
	"symbol" varchar(32) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "allotment_notes" (
	"id" varchar(64) PRIMARY KEY NOT NULL,
	"user_id" varchar(64) NOT NULL,
	"symbol" varchar(32) NOT NULL,
	"application_id" varchar(64),
	"holder_label" varchar(128) NOT NULL,
	"outcome" varchar(24) NOT NULL,
	"shares_allotted" integer DEFAULT 0 NOT NULL,
	"note" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "allotment_follows_user_symbol_idx" ON "allotment_follows" USING btree ("user_id","symbol");--> statement-breakpoint
CREATE INDEX "allotment_follows_symbol_idx" ON "allotment_follows" USING btree ("symbol");--> statement-breakpoint
CREATE INDEX "allotment_notes_user_symbol_idx" ON "allotment_notes" USING btree ("user_id","symbol");--> statement-breakpoint
CREATE UNIQUE INDEX "allotment_notes_user_application_idx" ON "allotment_notes" USING btree ("user_id","application_id");--> statement-breakpoint
-- Same lockdown as 0003: RLS on with no policies, no Supabase API-role access.
ALTER TABLE "allotment_follows" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "allotment_notes" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "allotment_follows", "allotment_notes" FROM anon;
    REVOKE ALL ON SEQUENCE "allotment_follows_id_seq" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "allotment_follows", "allotment_notes" FROM authenticated;
    REVOKE ALL ON SEQUENCE "allotment_follows_id_seq" FROM authenticated;
  END IF;
END
$$;
