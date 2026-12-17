import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { expect, it, vi } from "vitest";
import config from "../../../platform/database/drizzle.tools.config.js";
import * as schema from "../../../platform/database/postgres-schema.js";

vi.mock("../../../platform/database/postgres-push-guard.js", () => ({
  consumePushHandoff: () => "postgres://localhost/schema_test",
}));

it("pushes every table declared in the tools schema", () => {
  const tables = Object.values(schema)
    .filter(value => is(value, PgTable))
    .map(table => getTableConfig(table))
    .filter(table => table.schema === "tools")
    .map(table => table.name);
  expect(tables).toContain("money_accounts");
  expect(config.schemaFilter).toContain("tools");
  expect(config.tablesFilter).toEqual(expect.arrayContaining(tables));
});
