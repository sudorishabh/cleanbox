// `pnpm db:migrate` applies pending migrations to DATABASE_URL. Text stored unencrypted
// before Milestone 8 is encrypted first, with CONTENT_ENCRYPTION_KEYS, so nothing is lost.
import { parseKeyRing } from "@clearbox/shared/crypto";
import { runMigrations } from "./migrate";
import { hasLegacyContent, sealLegacyContent } from "./seal-legacy";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

if (await hasLegacyContent(url)) {
  const spec = process.env.CONTENT_ENCRYPTION_KEYS;
  if (!spec) throw new Error("CONTENT_ENCRYPTION_KEYS is not set: it's needed to encrypt existing rows before migrating");
  const keys = parseKeyRing(spec, Number(process.env.CONTENT_ENCRYPTION_ACTIVE_VERSION ?? 1), "CONTENT_ENCRYPTION_KEYS");
  const sealed = await sealLegacyContent(url, keys);
  console.log(`Encrypted ${sealed.reasons} reasons, ${sealed.actionItems} action items and ${sealed.meetings} meetings`);
}
await runMigrations(url);
console.log("Migrations applied");
