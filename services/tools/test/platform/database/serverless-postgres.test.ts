import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  connectPostgres,
  MAX_SERVERLESS_IDLE_TIMEOUT_SECONDS
} from "../../../platform/database/runtime-postgres.js";
import { type AstNode, parseTree, walkAst } from "../../support/source-ast.js";

const toolsRoot = fileURLToPath(new URL("../../../", import.meta.url));
const runtimePostgresFile = path.join(toolsRoot, "platform/database/runtime-postgres.ts");

/** Short-lived one-shot CLI scripts that open a connection, run a task, and exit immediately. */
const ONE_SHOT_CLI_POSTGRES_FILES = new Set([
  "platform/auth/review-account-cli.ts",
  "platform/database/push-postgres.ts",
  "products/documents/import-convex.ts",
  "products/feedback/encrypt-existing.ts",
  "products/publisher/artifact-backfill.ts",
  "products/publisher/scripts/release-paired-backup.mjs"
]);

describe("serverless Postgres pools", () => {
  it("rejects idle_timeout values that exceed Railway's inactivity window", () => {
    expect(() => connectPostgres("postgres://user@127.0.0.1:5432/db", { idle_timeout: 0 })).toThrow(RangeError);
    expect(() => connectPostgres("postgres://user@127.0.0.1:5432/db", { idle_timeout: MAX_SERVERLESS_IDLE_TIMEOUT_SECONDS + 1 })).toThrow(RangeError);
  });

  it("closes idle connections within 120s in every production Postgres pool", async () => {
    const checkedCalls: string[] = [];
    const violations: string[] = [];

    for (const { file, rel, ast } of await parseTree(toolsRoot, ["app", "platform", "products"], /\.(ts|tsx|mjs|js)$/, "ostgres(")) {
      if (file === runtimePostgresFile) continue;
      walkAst(ast, (node) => {
        if (node.type !== "CallExpression") return;
        const callee = node.callee as AstNode | undefined;
        if (!callee || callee.type !== "Identifier") return;
        const name = callee.name as string;
        if (name !== "connectPostgres" && name !== "postgres") return;

        checkedCalls.push(`${rel}:${name}`);
        const args = (node.arguments as AstNode[]) ?? [];
        const opts = args[1];
        const props = opts?.type === "ObjectExpression" ? (opts.properties as AstNode[]) : [];
        const idleProp = props.find((prop) => {
          if (prop.type !== "ObjectProperty") return false;
          const key = prop.key as AstNode | undefined;
          return (key?.type === "Identifier" && key.name === "idle_timeout") ||
            (key?.type === "StringLiteral" && key.value === "idle_timeout");
        });

        if (name === "postgres" && !ONE_SHOT_CLI_POSTGRES_FILES.has(rel)) {
          violations.push(`${rel}: long-lived web code must use connectPostgres() instead of raw postgres()`);
        } else if (idleProp) {
          const val = idleProp.value as AstNode | undefined;
          const num = val?.type === "NumericLiteral" ? (val.value as number) : NaN;
          if (!Number.isFinite(num) || num <= 0 || num > MAX_SERVERLESS_IDLE_TIMEOUT_SECONDS) {
            violations.push(`${rel}: idle_timeout must be a literal 1..${MAX_SERVERLESS_IDLE_TIMEOUT_SECONDS}`);
          }
        }
      });
    }

    expect(checkedCalls.length).toBeGreaterThanOrEqual(10);
    expect(violations).toEqual([]);
  });
});
