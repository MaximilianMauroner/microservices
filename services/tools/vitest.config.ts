import { configDefaults, defineConfig } from "vitest/config";

const HANG_LIMIT_MS = 30_000;

export default defineConfig({
  resolve: {
    alias: {
      "@": new URL("./platform/ui", import.meta.url).pathname
    }
  },
  test: {
    environment: "node",
    maxWorkers: 2,
    testTimeout: HANG_LIMIT_MS,
    hookTimeout: HANG_LIMIT_MS,
    exclude: [...configDefaults.exclude, "test/harness/journeys.test.ts", "test/products/money/money-repository.integration.test.ts", "test/products/money/money-ledger-contributions.integration.test.ts"],
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["./test/support/router-link-mock.tsx"]
  }
});
