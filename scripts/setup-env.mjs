// Creates .env from .env.example and fills each empty secret with fresh random bytes.
// Values that are already set are never changed, so it is safe to run again.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const GENERATED = {
  SESSION_SECRET: () => randomBytes(32).toString("base64"),
  AUDIT_HMAC_KEY: () => randomBytes(32).toString("base64"),
  TOKEN_ENCRYPTION_KEYS: () => `1:${randomBytes(32).toString("base64")}`,
  CONTENT_ENCRYPTION_KEYS: () => `1:${randomBytes(32).toString("base64")}`,
};

const source = existsSync(".env") ? ".env" : ".env.example";
const filled = [];
const lines = readFileSync(source, "utf8")
  .split(/\r?\n/)
  .map((line) => {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (!match || match[2] !== "" || !GENERATED[match[1]]) return line;
    filled.push(match[1]);
    return `${match[1]}=${GENERATED[match[1]]()}`;
  });

writeFileSync(".env", lines.join("\n"));
console.log(
  source === ".env.example" ? "Created .env from .env.example." : "Updated .env.",
  filled.length ? `Generated: ${filled.join(", ")}.` : "No secrets needed generating.",
);
console.log("Add your Google and Microsoft sign-in client ids to .env to sign in for real.");
