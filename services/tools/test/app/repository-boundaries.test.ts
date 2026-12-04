import { access, readdir } from "node:fs/promises";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { feedbackSubmissions } from "../../platform/database/postgres-schema.js";
import { importSpecifiers, parseTree } from "../support/source-ast.js";

const repository = new URL("../../../../", import.meta.url);
const toolsRoot = fileURLToPath(new URL("../../", import.meta.url));
const run = promisify(execFile);

/**
 * Reviewed product-to-product dependencies through relative imports. A new edge
 * is an architecture change: share through a `#` subpath in package.json or move
 * the code to platform/ when more than one product needs it.
 */
const ALLOWED_PRODUCT_EDGES = new Set([
  "bodyshop -> kitchen",
  "dashboard -> feedback",
  "dashboard -> money",
  "kitchen -> bodyshop",
  "status -> dashboard"
]);

describe("repository runtime boundaries", () => {
  it("keeps every tracked deployable under services", async () => {
    const services = await directories(new URL("services/", repository));
    expect(services).toEqual(expect.arrayContaining(["network-console", "pantrino", "tools"]));
    expect(await trackedFiles("apps", "jobs", "packages")).toEqual([]);
  });

  it("keeps tools as a single pnpm package with railway.json only in status", async () => {
    await expect(access(new URL("services/tools/package.json", repository))).resolves.toBeUndefined();
    await expect(access(new URL("services/tools/products/status/railway.json", repository))).resolves.toBeUndefined();

    const nestedPackageJsons = (await trackedFiles("services/tools")).filter(
      (file) => file !== "services/tools/package.json" && file.endsWith("/package.json") && !file.includes("/.kitchen-eval/")
    );
    expect(nestedPackageJsons).toEqual([]);

    const nestedRailwayJsons = (await trackedFiles("services/tools")).filter(
      (file) => file !== "services/tools/railway.json" && file !== "services/tools/products/status/railway.json" && file.endsWith("/railway.json")
    );
    expect(nestedRailwayJsons).toEqual([]);
  });

  it("keeps Tools source in the app, platform, and products folders", async () => {
    const roots = (await directories(new URL("services/tools/", repository))).filter((name) => !name.startsWith(".") && name !== "node_modules");
    expect(roots).toEqual(["app", "platform", "products", "test"]);
  });

  it("allows relative imports between products only along reviewed edges", async () => {
    const productsDir = path.join(toolsRoot, "products");
    const edges = new Map<string, string[]>();
    for (const { file, rel, ast } of await parseTree(toolsRoot, ["products"], /\.(ts|tsx)$/)) {
      const from = rel.split(path.sep)[1]!;
      for (const spec of importSpecifiers(ast)) {
        if (!spec.startsWith(".")) continue;
        const target = path.relative(productsDir, path.resolve(path.dirname(file), spec));
        const to = target.split(path.sep)[0]!;
        if (target.startsWith("..") || to === from) continue;
        const edge = `${from} -> ${to}`;
        edges.set(edge, [...(edges.get(edge) ?? []), `${rel} imports ${spec}`]);
      }
    }
    const unreviewed = [...edges].filter(([edge]) => !ALLOWED_PRODUCT_EDGES.has(edge)).flatMap(([, uses]) => uses);
    expect(unreviewed, "Share through a # subpath or platform/, or review the new edge in ALLOWED_PRODUCT_EDGES.").toEqual([]);
    expect([...ALLOWED_PRODUCT_EDGES].filter((edge) => !edges.has(edge)), "Remove unused ALLOWED_PRODUCT_EDGES entries.").toEqual([]);
  });

  it("keeps platform/domain pure (no storage, HTTP, env, timers, or logging)", async () => {
    const files = await parseTree(toolsRoot, ["platform/domain"], /\.(ts|tsx)$/);
    expect(files.length).toBeGreaterThan(0);

    const violations: string[] = [];
    for (const { rel, source, ast } of files) {
      for (const spec of importSpecifiers(ast)) {
        // node:net supplies the pure isIP() check.
        if (!spec.startsWith("./") && spec !== "node:net") {
          violations.push(`${rel}: forbidden import ${JSON.stringify(spec)}`);
        }
      }
      if (/\bprocess\.env\b/.test(source)) violations.push(`${rel}: forbidden process.env access`);
      if (/\b(fetch|setTimeout|setInterval)\s*\(/.test(source)) violations.push(`${rel}: forbidden IO/timer call`);
      if (/\bconsole\.(log|warn|error|info|debug)\s*\(/.test(source)) violations.push(`${rel}: forbidden console logging`);
    }
    expect(violations).toEqual([]);
  });

  it("does not persist respondent network or browser identifiers in Feedback submissions", () => {
    const columns = Object.keys(feedbackSubmissions);
    for (const forbidden of ["ip", "ipAddress", "ip_address", "userAgent", "user_agent", "referrer", "referer", "cookie", "cookies"]) {
      expect(columns).not.toContain(forbidden);
    }
  });
});

async function directories(url: URL) {
  const entries = await readdir(url, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

async function trackedFiles(...paths: string[]) {
  const { stdout } = await run("git", ["ls-files", "--", ...paths], { cwd: fileURLToPath(repository) });
  return stdout.trim() ? stdout.trim().split("\n") : [];
}
