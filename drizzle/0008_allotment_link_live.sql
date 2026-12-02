ALTER TABLE "ipos" ADD COLUMN "allotment_link_live_at" timestamp;--> statement-breakpoint
ALTER TABLE "notification_log" ADD COLUMN "attempts" integer DEFAULT 1 NOT NULL;