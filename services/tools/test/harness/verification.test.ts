import { writeSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandExecutor, CommandOutcome, CommandSpec, StopSignal } from "./command-types.ts";
import { mountedStatusCase, requiredJourneyCases } from "./receipt.ts";
import { absolutePathEntries, runVerification, verify, type VerificationMode } from "./verification.ts";

type Flag =
  | "empty" | "skip" | "setupThrow" | "cleanupThrow" | "draftWriteFail"
  | "journeyMissing" | "journeyUnknown" | "journeyDuplicate" | "journeySkip" | "journeyHookFail" | "journeyExitFail" | "journeyNoReport"
  | "journeyLeak" | "journeyHostFail" | "journeyCleanupFail" | "journeyCleanupStopped"
  | "identityEmpty" | "identitySkip" | "localBlocked" | "localHostFail" | "localCleanupFail";
type Scenario = Partial<Record<Flag, true>> & {
  mode?: VerificationMode;
  failCommand?: string;
  onDraft?: (stop: (signal: StopSignal) => void) => void;
};

const SECRETS = { UPLOAD_TOKEN: "local-upload-token", TOWER_HEARTBEAT_TOKEN: "local-heartbeat-token", ARTIFACT_S3_ACCESS_KEY_ID: "storage-access", ARTIFACT_S3_SECRET_ACCESS_KEY: "storage-secret" };
const JOURNEY_DATABASE_URL = "postgres://local:local-password@127.0.0.1:9/postgres";
const LEAK = [...Object.values(SECRETS), "local-password"].join(" ");

const fixture = vi.hoisted(() => ({
  scenario: {} as Scenario,
  trace: [] as string[],
  stop: undefined as ((signal: StopSignal) => void) | undefined,
}));
const has = (flag: Flag) => fixture.scenario[flag] === true;

vi.mock("node:fs", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:fs")>(),
  writeSync: vi.fn(),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    async writeFile(path: Parameters<typeof actual.writeFile>[0], ...rest: [Parameters<typeof actual.writeFile>[1], Parameters<typeof actual.writeFile>[2]?]) {
      if (String(path).endsWith("receipts.json.tmp")) {
        if (has("draftWriteFail")) throw new Error("EIO");
        fixture.scenario.onDraft?.(fixture.stop!);
      }
      return actual.writeFile(path, ...rest);
    },
  };
});

vi.mock("./commands.ts", () => ({
  withOwnedCommands: <T>(_owner: unknown, use: (commands: CommandExecutor) => Promise<T>) => use({ execute }),
}));

vi.mock("./postgres.ts", () => ({
  rejectInheritedDataEndpoints: () => {},
  async createOwnedPostgres() {
    if (has("setupThrow")) throw new Error("setup rejected");
    return { kind: "ready", fixture: { name: "owned-fixture", url: "postgres://local:private-password@127.0.0.1:9/test", async close() {
      fixture.trace.push("cleanup");
      if (has("cleanupThrow")) throw new Error("cleanup rejected private-password");
      return { kind: "cleaned", name: "owned-fixture" };
    } } };
  },
}));

vi.mock("./minio-image.ts", () => ({
  resolveMinioImage: async () => ({ reference: "tools-verify-minio:fixture", inputDigest: "0".repeat(64), platform: "linux/amd64", imageId: `sha256:${"a".repeat(64)}`, source: "store" }),
}));

vi.mock("./local-stack.ts", () => ({
  async withVerificationStack(
    _options: unknown,
    use: (stack: unknown) => Promise<void>,
    profile: { kind: string; postgresFixture?: { name: string; url: string } },
  ) {
    const journey = profile.kind !== "identity-contracts";
    const name = journey ? "journey" : "identity";
    const directory = "fixture-stack";
    if (has("localBlocked")) return { kind: "blocked", reason: "local fixture unavailable", cleanup: "retained", directory };
    const host = new AbortController();
    const manifest = journey
      ? { profile: "journeys", project: `${name}-project`, origins: { tools: "http://127.0.0.1:9" }, startedServices: ["postgres", "minio"], prerequisites: { storageHttp: { kind: "passed", reason: "fixture" } } }
      : { profile: "identity-contracts", project: `${name}-project`, origins: { test: "http://127.0.0.1:9" }, startedServices: ["minio"], postgresFixture: profile.postgresFixture!.name, prerequisites: { storageHttp: { kind: "passed", reason: "fixture" } } };
    const pending = use({ manifest, signal: host.signal, environment: {
      ...SECRETS, ARTIFACT_S3_ENDPOINT: "http://127.0.0.1:9", DATABASE_URL: journey ? JOURNEY_DATABASE_URL : profile.postgresFixture!.url,
    } });
    if (has("localHostFail") || (journey && has("journeyHostFail"))) {
      host.abort();
      await pending.catch(() => {});
      fixture.trace.push(`${name}-retained`);
      return { kind: "failed", reason: "owned host failed", cleanup: "retained", directory };
    }
    try { await pending; } catch {
      fixture.trace.push(`${name}-retained`);
      return { kind: "failed", reason: `${name} contracts failed`, cleanup: "retained", directory };
    }
    const retained = has("localCleanupFail") || (journey && has("journeyCleanupFail"));
    const stopped = journey && has("journeyCleanupStopped");
    if (!retained && !stopped) fixture.trace.push(`${name}-disposed`);
    return { kind: "completed", cleanup: retained ? "retained" : stopped ? "stopped" : "disposed", directory };
  },
}));

function failed(spec: CommandSpec, reason: string): CommandOutcome {
  return { kind: "failed", termination: { kind: "natural" }, exit: { kind: "exited", code: 1 }, escalation: "none", ownership: "released", log: { kind: "written", path: spec.log }, reasons: [reason] };
}

async function execute(spec: CommandSpec): Promise<CommandOutcome> {
  const succeeded = (stdout = ""): CommandOutcome => ({ kind: "succeeded", stdout, log: spec.log });
  const vitestChild = spec.args.findIndex((arg) => arg.endsWith("vitest-child.ts"));
  if (vitestChild < 0) {
    fixture.trace.push(`${basename(spec.command)} ${spec.args.join(" ")}`);
    if (spec.args[0] === "rev-parse") return succeeded("fixture-revision\n");
    if (spec.command === "pnpm" && spec.args[1] === "test" && spec.env?.VITEST_MAX_WORKERS !== "1") {
      return failed(spec, "Workspace tests must use one worker");
    }
    if (spec.args[1] === fixture.scenario.failCommand) return failed(spec, "exit 2");
    return succeeded();
  }

  const [phase, reportPath, suite] = spec.args.slice(vitestChild + 1) as ["discover" | "run", string, "postgres" | "identity" | "journeys"];
  fixture.trace.push(`vitest ${suite} ${phase}`);
  if (spec.env?.VITEST_MAX_WORKERS !== "1") return failed(spec, "Owned fixture suites must use one worker");
  if (phase === "run" && suite === "postgres"
    && (spec.env.TEST_DATABASE_URL !== "postgres://local:private-password@127.0.0.1:9/test"
      || spec.env.MARKDOWN_SHARE_TEST_DATABASE_URL !== spec.env.TEST_DATABASE_URL
      || spec.env.MONEY_TEST_DATABASE_CONFIRM !== "money-repository-test"
      || spec.env.TOOLS_TEST_DATABASE_CONFIRM !== "tools-platform-test")) {
    return failed(spec, "PostgreSQL contracts require the owned database and test confirmations");
  }
  const hostFails = phase === "run" && ((suite === "journeys" && has("journeyHostFail")) || (suite === "identity" && has("localHostFail")));
  if (hostFails) {
    await new Promise<void>((resolve) => {
      if (spec.signal?.aborted) resolve();
      else spec.signal?.addEventListener("abort", () => resolve(), { once: true });
    });
    fixture.trace.push(`${suite}-cancelled`);
    return failed(spec, "cancelled");
  }
  if (phase === "run" && suite !== "postgres") {
    const log = suite === "identity" ? LEAK.replace("local-password", "private-password") : LEAK;
    await writeFile(spec.log, spec.redact ? spec.redact(log) : log);
  }

  if (suite === "journeys") {
    const required = has("journeyMissing") ? requiredJourneyCases.filter((identity) => identity !== mountedStatusCase)
      : has("journeyUnknown") ? [...requiredJourneyCases, "unknown case"]
      : has("journeyDuplicate") ? [...requiredJourneyCases, requiredJourneyCases[0]!] : requiredJourneyCases;
    if (phase === "run" && has("journeyNoReport")) return succeeded();
    const observed = required.map((identity) => ({ identity, result: has("journeySkip") ? "skipped" : "passed", evidence: has("journeyLeak") ? [LEAK] : [] }));
    await writeFile(reportPath, JSON.stringify(phase === "discover"
      ? { phase, required, errors: [] }
      : { phase, observed, errors: has("journeyHookFail") ? ["mounted Status afterAll failed"] : [] }));
    return phase === "run" && (has("journeyHookFail") || has("journeyExitFail")) ? failed(spec, "exit 1") : succeeded();
  }

  const identity = suite === "identity";
  await writeFile(reportPath, JSON.stringify(phase === "discover"
    ? { phase, required: has("empty") || (identity && has("identityEmpty")) ? [] : ["required case"], errors: [] }
    : { phase, observed: [{ identity: "required case", result: has("skip") || (identity && has("identitySkip")) ? "skipped" : "passed", evidence: [] }], errors: [] }));
  return succeeded();
}

let directory: string;
beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), "verification-")); });
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });
beforeEach(() => { fixture.trace = []; fixture.stop = undefined; fixture.scenario = {}; vi.mocked(writeSync).mockClear(); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

async function run(scenario: Scenario = {}) {
  fixture.scenario = scenario;
  const result = await verify(scenario.mode ?? "money-postgres", directory, (stop) => { fixture.stop = stop; });
  const published = result.completion.kind === "published" ? JSON.parse(await readFile(result.completion.path, "utf8")) : undefined;
  return { ...result, published, trace: fixture.trace.join("\n") };
}

type Cell = { requirement: { kind: string }; result: { kind: string; reasons?: string[] }; durationMs: number };
const cell = (record: { cells: readonly unknown[] }, kind: string) => (record.cells as Cell[]).find((entry) => entry.requirement.kind === kind)!;
const identityCells = (record: { cells: readonly unknown[] }) => (record.cells as Cell[]).filter((entry) => entry.requirement.kind.startsWith("identity-")).map((entry) => entry.result.kind);

it("anchors relative PATH entries to the caller directory without resolving symlinks", () => {
  expect(absolutePathEntries(["tools-bin", "link/../bin", "/caller/link/../bin"].join(":"), "/caller"))
    .toBe(["/caller/tools-bin", "/caller/link/../bin", "/caller/link/../bin"].join(":"));
});

describe("verify()", () => {
  it("publishes one complete plan and succeeds only when every required case runs", async () => {
    const result = await run();
    expect(result.exit).toBe(0);
    expect(result.published).toEqual(JSON.parse(JSON.stringify(result.record)));
    expect(result.record.automatedDecision).toEqual({ kind: "passed" });
    expect((result.record.cells as Cell[]).map((entry) => entry.requirement.kind)).toEqual(["prerequisites", "discover", "fixture", "schema", "contracts", "cleanup"]);
    expect(result.record.contracts).toMatchObject({ required: ["required case"], executed: ["required case"], skipped: [] });
    expect(result.trace.match(/^cleanup$/gm)).toHaveLength(1);
  });

  it.each([["empty", "discover"], ["skip", "contracts"]] as const)("fails when the required case set is %s", async (flag, stage) => {
    const result = await run({ [flag]: true });
    expect(result.exit).toBe(1);
    expect(cell(result.record, stage).result.kind).toBe("failed");
  });

  it.each([["setupThrow", "fixture"], ["cleanupThrow", "cleanup"]] as const)("publishes a redacted failure after %s", async (flag, stage) => {
    const result = await run({ [flag]: true });
    expect(result.exit).toBe(1);
    expect(cell(result.record, stage).result.reasons!.join(" ")).toContain("rejected");
    expect(JSON.stringify(result.published)).not.toContain("private-password");
  });

  it("requires identity, built Tools, and mounted Status receipts before workspace success, without leaking fixture secrets", async () => {
    vi.stubEnv("VITEST_MAX_WORKERS", "2");
    const result = await run({ mode: "workspace", journeyLeak: true });
    vi.unstubAllEnvs();
    const { record } = result;
    expect(result.exit).toBe(0);
    expect((record.cells as Cell[]).every((entry) => Number.isFinite(entry.durationMs) && entry.durationMs >= 0)).toBe(true);
    expect(result.trace).toMatch(/pnpm run typecheck\npnpm run test\npnpm run build/);
    expect(cell(record, "minio-image").result.kind).toBe("passed");
    expect(record.journeys.some((receipt) => receipt.suite === "mounted-status" && receipt.result === "passed")).toBe(true);
    expect(record.identity).toMatchObject({ required: ["required case"], contracts: { executed: ["required case"], skipped: [] } });
    expect(identityCells(record)).toEqual(["passed", "passed"]);
    expect(result.trace).toContain("identity-disposed");
    expect(result.trace).toContain("journey-disposed");
    expect(record.manualAcceptance).toMatchObject({ kind: "blocked", owner: "Max", revision: "fixture-revision" });
    expect(record.manualAcceptance.gates.map((gate) => [gate.result, gate.revision])).toEqual(Array(3).fill(["blocked", "fixture-revision"]));
    if (result.completion.kind !== "published") throw new Error("The receipt was not published.");
    const runDirectory = dirname(result.completion.path);
    const artifacts = await Promise.all((await readdir(runDirectory)).map((name) => readFile(join(runDirectory, name), "utf8")));
    for (const secret of [...LEAK.split(" "), "private-password"]) expect(artifacts.join("\n")).not.toContain(secret);
  });

  it.each(["journeyMissing", "journeyUnknown", "journeyDuplicate"] as const)("rejects a journey discovery with %s", async (flag) => {
    const result = await run({ mode: "workspace", [flag]: true });
    expect(result.exit).toBe(1);
    expect(cell(result.record, "journey-discover").result.kind).toBe("failed");
    expect(result.record.journeys.some((receipt) => receipt.result !== "passed")).toBe(true);
  });

  it.each(["journeySkip", "journeyHookFail", "journeyExitFail", "journeyNoReport"] as const)("retains the journey fixture when the run reports %s", async (flag) => {
    const result = await run({ mode: "workspace", [flag]: true });
    expect(result.exit).toBe(1);
    expect(cell(result.record, "journey-contracts").result.kind).toBe("failed");
    expect(result.trace).toContain("journey-retained");
    expect(result.trace).not.toContain("journey-disposed");
    expect(result.record.journeys.some((receipt) => receipt.result !== "passed")).toBe(true);
  });

  it.each(["identityEmpty", "identitySkip", "localBlocked", "localCleanupFail"] as const)("does not pass workspace verification with %s", async (flag) => {
    const result = await run({ mode: "workspace", [flag]: true });
    expect(result.exit).toBe(1);
    expect(identityCells(result.record).some((kind) => kind !== "passed")).toBe(true);
    if (flag === "identitySkip") {
      expect(result.trace).toContain("identity-retained");
      expect(result.trace).not.toContain("identity-disposed");
    }
  });

  it.each(["journeyCleanupFail", "journeyCleanupStopped"] as const)("fails the journey cell when disposal is incomplete through %s", async (flag) => {
    const result = await run({ mode: "workspace", [flag]: true });
    expect(result.exit).toBe(1);
    expect(identityCells(result.record)).toEqual(["passed", "passed"]);
    expect(cell(result.record, "journey-contracts").result).toMatchObject({ kind: "failed", reasons: ["Journey fixture did not complete cleanup."] });
  });

  it("cancels identity contracts when their owned host fails and keeps the fixture failure", async () => {
    const result = await run({ mode: "workspace", localHostFail: true });
    expect(result.exit).toBe(1);
    expect(result.record.identity.contracts?.result).toBe("failed");
    expect(cell(result.record, "identity-contracts").result).toMatchObject({ kind: "failed", reasons: ["owned host failed"] });
    expect(result.trace).toContain("identity-retained");
    expect(result.trace).toContain("identity-cancelled");
  });

  it("cancels journey work before a failed host can dispose its fixture", async () => {
    const result = await run({ mode: "workspace", journeyHostFail: true });
    expect(result.exit).toBe(1);
    expect(cell(result.record, "journey-contracts").result).toMatchObject({ kind: "failed", reasons: ["owned host failed"] });
    expect(result.trace).toContain("identity-disposed");
    expect(result.trace).toContain("journey-retained");
    expect(result.trace).toContain("journeys-cancelled");
    expect(result.trace).not.toContain("journey-disposed");
  });

  it("stops workspace admission after the first command failure and still cleans up", async () => {
    const result = await run({ mode: "workspace", failCommand: "typecheck" });
    expect(result.exit).toBe(1);
    expect(result.trace).toContain("pnpm run typecheck");
    expect(result.trace).not.toContain("pnpm run test");
    expect(result.trace).toContain("cleanup");
  });

  it.each([["SIGINT", 130], ["SIGTERM", 143]] as const)("keeps %s received during the draft write in both receipt and exit", async (signal, exit) => {
    const result = await run({ onDraft: (stop) => stop(signal) });
    expect(result.exit).toBe(exit);
    expect(result.published.interruption).toEqual({ kind: "received", first: signal });
    expect(result.published.automatedDecision).toEqual({ kind: "interrupted", first: signal });
  });

  it("keeps the first signal when more signals arrive during publication", async () => {
    const result = await run({ onDraft: (stop) => { stop("SIGINT"); stop("SIGTERM"); } });
    expect(result.exit).toBe(130);
    expect(result.published.interruption.first).toBe("SIGINT");
  });

  it("returns nonzero without a receipt when publication fails", async () => {
    const result = await run({ draftWriteFail: true });
    expect(result.exit).toBe(1);
    expect(result.completion).toEqual({ kind: "unpublished", stage: "draft-write" });
    expect(result.published).toBeUndefined();
  });
});

describe("runVerification() CLI boundary", () => {
  it.each([
    { signal: undefined, publicationFails: false, exit: 0 },
    { signal: "SIGINT", publicationFails: false, exit: 130 },
    { signal: "SIGTERM", publicationFails: false, exit: 143 },
    { signal: undefined, publicationFails: true, exit: 1 },
  ] as const)("prints evidence and exits with $exit", async ({ signal, publicationFails, exit }) => {
    const handlers = new Map<string, () => void>();
    vi.spyOn(process, "on").mockImplementation((event, listener) => {
      handlers.set(String(event), listener);
      return process;
    });
    const exited = new Error("CLI exit");
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => { throw exited; });
    vi.stubEnv("PATH", "bin:/usr/bin");
    fixture.scenario = { draftWriteFail: publicationFails || undefined, onDraft: () => { if (signal) handlers.get(signal)!(); } };

    await expect(runVerification("money-postgres", { artifactParent: directory })).rejects.toBe(exited);

    expect([...handlers.keys()]).toEqual(["SIGINT", "SIGTERM"]);
    expect(process.env.PATH).toBe(`${process.cwd()}/bin:/usr/bin`);
    expect(exitSpy).toHaveBeenCalledWith(exit);
    const output = vi.mocked(writeSync).mock.calls;
    const terminal = JSON.parse(String(output.find(([fd]) => fd === 1)![1]));
    expect(terminal.exit).toBe(exit);
    expect(terminal.interruption).toEqual(signal ? { kind: "received", first: signal } : { kind: "none" });
    if (publicationFails) {
      expect(terminal.completion).toEqual({ kind: "unpublished", stage: "draft-write" });
      const fallback = JSON.parse(String(output.find(([fd]) => fd === 2)![1]));
      expect(fallback).toMatchObject({ completion: terminal.completion, automatedDecision: terminal.automatedDecision, manualAcceptance: terminal.manualAcceptance });
    } else {
      expect(output.some(([fd]) => fd === 2)).toBe(false);
      expect(JSON.parse(await readFile(terminal.completion.path, "utf8"))).toMatchObject({ interruption: terminal.interruption, automatedDecision: terminal.automatedDecision });
    }
  });
});
