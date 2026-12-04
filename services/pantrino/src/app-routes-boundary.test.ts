import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const appDir = fileURLToPath(new URL("./app", import.meta.url));
const SPECIAL_EXPO_ROUTER_FILES = new Set(["+native-intent.ts", "+not-found.tsx", "+html.tsx"]);

async function walk(dir: string, out: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else out.push(full);
  }
  return out;
}

describe("Pantrino Expo Router src/app boundary", () => {
  it("keeps only route screens, layouts, and Expo Router special files in src/app", async () => {
    const files = await walk(appDir);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const file of files) {
      const rel = path.relative(appDir, file);
      const base = path.basename(file);
      if (/\.test\./.test(base)) {
        violations.push(`${rel}: tests must live outside src/app`);
        continue;
      }
      if (SPECIAL_EXPO_ROUTER_FILES.has(base)) continue;
      if (!base.endsWith(".tsx")) {
        violations.push(`${rel}: non-route helper files must live outside src/app`);
        continue;
      }
      const source = await readFile(file, "utf8");
      if (!/\bexport\s+default\b/.test(source)) {
        violations.push(`${rel}: Expo Router route/layout files must have a default export`);
      }
    }
    expect(violations).toEqual([]);
  });
});
