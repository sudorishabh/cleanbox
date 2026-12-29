ALTER TABLE "classifications" ADD COLUMN "next_check_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "classifications_next_check_idx" ON "classifications" USING btree ("next_check_at") WHERE "classifications"."next_check_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "follow_ups_thread_open_key" ON "follow_ups" USING btree ("thread_id") WHERE "follow_ups"."state" <> 'resolved';--> statement-breakpoint
CREATE UNIQUE INDEX "meetings_thread_ical_uid_key" ON "meetings" USING btree ("thread_id","ical_uid") WHERE "meetings"."ical_uid" is not null;--> statement-breakpoint
-- Threads saved before timers existed: snoozed and waiting ones get checked once by the first sweep.
UPDATE "classifications" SET "next_check_at" = now() WHERE "status" IN ('waiting', 'reminder');
