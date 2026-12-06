CREATE TABLE "user_app_locks" (
	"user_id" varchar(64) PRIMARY KEY NOT NULL,
	"pin_hash" varchar(128) NOT NULL,
	"pin_salt" varchar(64) NOT NULL,
	"pin_length" integer NOT NULL,
	"auto_lock_seconds" integer DEFAULT 60 NOT NULL,
	"failed_attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Same lockdown as 0003: RLS on with no policies, no Supabase API-role access.
ALTER TABLE "user_app_locks" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "user_app_locks" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "user_app_locks" FROM authenticated;
  END IF;
END
$$;
