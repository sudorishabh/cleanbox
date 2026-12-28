ALTER TABLE "classifications" ADD COLUMN "user_locked_priority" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "classifications" ADD COLUMN "status_override" text;--> statement-breakpoint
ALTER TABLE "classifications" ADD COLUMN "status_override_at" timestamp with time zone;