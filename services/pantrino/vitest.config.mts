import { defineConfig } from "vitest/config";

// A worker thread per file starts faster than a process per file. Files stay isolated.
export default defineConfig({ test: { include: ["src/**/*.test.ts"], environment: "node", pool: "threads" } });
