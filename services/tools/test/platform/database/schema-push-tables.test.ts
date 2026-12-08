import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (file: string) => readFileSync(new URL(`../../../platform/database/${file}`, import.meta.url), "utf8");

it("pushes every table declared in the tools schema", () => {
  const declared = [...read("postgres-schema.ts").matchAll(/toolsSchema\.table\("([a-z_]+)"/g)].map((match) => match[1]);
  const filter = read("drizzle.tools.config.ts").match(/tablesFilter:\s*\[([^\]]*)\]/)?.[1] ?? "";
  const pushed = new Set([...filter.matchAll(/"([a-z_]+)"/g)].map((match) => match[1]));
  const missing = declared.filter((table) => !pushed.has(table));
  expect(missing, "Add these tables to tablesFilter in platform/database/drizzle.tools.config.ts, or the schema push skips them.").toEqual([]);
});
