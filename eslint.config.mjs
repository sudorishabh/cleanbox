// Lint config for the Node packages (api, worker, db, shared, ai). apps/web has its own Next.js config.
import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import tseslint from "typescript-eslint";

export default defineConfig([
  globalIgnores(["**/dist/**", "**/node_modules/**", "apps/web/**", "**/migrations/**"]),
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: globals.node },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // Logs must stay content-free (§7): use the structured logger, never console.
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  {
    // Only packages/ai may talk to OpenAI (design §5).
    ignores: ["packages/ai/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        { paths: [{ name: "openai", message: "Call OpenAI only through @clearbox/ai." }], patterns: ["openai/*"] },
      ],
    },
  },
  {
    // Responses API only, never stored (design §5, §7). The runtime guard in
    // responses-only-fetch.ts blocks the same calls if one gets past this rule.
    files: ["packages/ai/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        ...["files", "uploads", "batches", "vectorStores", "conversations", "assistants", "chat", "completions"].map(
          (property) => ({ property, message: "Only the Responses API is allowed (no stored or non-ZDR endpoints)." }),
        ),
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "Property[key.name='previous_response_id'], Property[key.value='previous_response_id']",
          message: "Every request is self-contained; state lives in our database.",
        },
        { selector: "Property[key.name='store'][value.value=true]", message: "store must be false." },
      ],
    },
  },
  {
    // Command-line scripts may print to the terminal.
    files: ["**/*-cli.ts", "scripts/**"],
    rules: { "no-console": "off" },
  },
]);
