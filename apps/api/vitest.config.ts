import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    // Integration tests share one database and one Redis, so files run one at a time.
    fileParallelism: false,
  },
});
