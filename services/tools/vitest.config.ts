import babel from "@rolldown/plugin-babel";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

const HANG_LIMIT_MS = 30_000;

export default defineConfig({
  // The document editor depends on which callbacks React Compiler keeps, so its tests run the compiled code.
  plugins: [babel({ include: /\/products\/documents\/[^/]+\.tsx?$/, exclude: /\/test\//, presets: [reactCompilerPreset()] })],
  resolve: {
    alias: {
      "@": new URL("./platform/ui", import.meta.url).pathname
    }
  },
  test: {
    environment: "node",
    // A worker thread per file starts faster than a process per file. Files stay isolated.
    pool: "threads",
    maxWorkers: 1,
    testTimeout: HANG_LIMIT_MS,
    hookTimeout: HANG_LIMIT_MS,
    exclude: [...configDefaults.exclude],
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["./test/support/router-link-mock.tsx"]
  }
});
