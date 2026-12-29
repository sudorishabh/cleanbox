-- Encrypted copies of text taken from email (Milestone 8). They start nullable: `pnpm db:migrate`
-- fills them for existing rows before 0006 makes them required and drops the plain columns.
-- IF NOT EXISTS because that step may already have added them.
ALTER TABLE "action_items" ADD COLUMN IF NOT EXISTS "text_enc" "bytea";--> statement-breakpoint
ALTER TABLE "action_items" ADD COLUMN IF NOT EXISTS "content_key_version" smallint;--> statement-breakpoint
ALTER TABLE "classifications" ADD COLUMN IF NOT EXISTS "reason_enc" "bytea";--> statement-breakpoint
ALTER TABLE "classifications" ADD COLUMN IF NOT EXISTS "content_key_version" smallint;--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "title_enc" "bytea";--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "location_enc" "bytea";--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "join_url_enc" "bytea";--> statement-breakpoint
ALTER TABLE "meetings" ADD COLUMN IF NOT EXISTS "content_key_version" smallint;
