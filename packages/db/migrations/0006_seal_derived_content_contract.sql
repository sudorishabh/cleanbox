-- Stops, changing nothing, if a row still has only its plain text: nothing is dropped unencrypted.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "classifications" WHERE "reason_enc" IS NULL)
    OR EXISTS (SELECT 1 FROM "action_items" WHERE "text_enc" IS NULL)
    OR EXISTS (SELECT 1 FROM "meetings" WHERE "title_enc" IS NULL) THEN
    RAISE EXCEPTION 'Existing rows are not encrypted yet. Run pnpm db:migrate with CONTENT_ENCRYPTION_KEYS set.';
  END IF;
END $$;--> statement-breakpoint
ALTER TABLE "action_items" ALTER COLUMN "text_enc" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "action_items" ALTER COLUMN "content_key_version" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "classifications" ALTER COLUMN "reason_enc" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "classifications" ALTER COLUMN "content_key_version" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "meetings" ALTER COLUMN "title_enc" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "meetings" ALTER COLUMN "content_key_version" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "action_items" DROP COLUMN "text";--> statement-breakpoint
ALTER TABLE "classifications" DROP COLUMN "reason";--> statement-breakpoint
ALTER TABLE "meetings" DROP COLUMN "title";--> statement-breakpoint
ALTER TABLE "meetings" DROP COLUMN "location";--> statement-breakpoint
ALTER TABLE "meetings" DROP COLUMN "join_url";
