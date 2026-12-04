import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { renameSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { withOwnedCommands, type CommandExecutor, type CommandOutcome, type CommandSpec } from "./commands.ts";
import { resolveMinioImage, type MinioImage } from "./minio-image.ts";
import { createOwnedPostgres, rejectInheritedDataEndpoints } from "./postgres.ts";
import { withVerificationStack, type VerificationStackManifest } from "./local-stack.ts";
import { decodeReport, redactDatabase, redactFixture, manualAcceptance, requiredCaseReceipt, VerificationBlocked, type ChildReport, journeyReceipts, requiredJourneyCases, type CheckReceipt } from "./receipt.ts";
import type { StopSignal } from "./command-types.ts";

export type VerificationMode = "workspace" | "money-postgres";
type Requirement =
  | Readonly<{ kind: "prerequisites" | "discover" | "fixture" | "schema" | "contracts" | "identity-discover" | "identity-contracts" | "journey-discover" | "journey-contracts" | "minio-image" | "cleanup" }>
  | Readonly<{ kind: "workspace-command"; command: "typecheck" | "test" | "build" }>;
type StepResult =
  | Readonly<{ kind: "pending" }>
  | Readonly<{ kind: "passed"; evidence: readonly string[] }>
  | Readonly<{ kind: "failed" | "blocked" | "not-run"; reasons: readonly string[]; evidence: readonly string[]; command?: CommandOutcome }>;
type Cell = { readonly requirement: Requirement; result: StepResult; durationMs: number };
type Interruption = Readonly<{ kind: "none" }> | Readonly<{ kind: "received"; first: StopSignal }>;
type Decision = Readonly<{ kind: "passed" }> | Readonly<{ kind: "failed" | "blocked"; reasons: readonly string[] }> | Readonly<{ kind: "interrupted"; first: StopSignal }>;
type RunRecord = Readonly<{
  mode: VerificationMode;
  revision: string;
  fixture: string;
  cells: readonly Readonly<Cell>[];
  required: readonly string[];
  contracts: ReturnType<typeof requiredCaseReceipt> | undefined;
  identity: Readonly<{ required: readonly string[]; contracts?: ReturnType<typeof requiredCaseReceipt>; fixture?: VerificationStackManifest }>;
  minio?: MinioImage;
  journeys: readonly CheckReceipt[];
  interruption: Interruption;
  automatedDecision: Decision;
  manualAcceptance: ReturnType<typeof manualAcceptance>;
}>;
type Completion = Readonly<{ kind: "published"; path: string }> | Readonly<{ kind: "unpublished"; stage: string }>;
const toolsRoot = fileURLToPath(new URL("../../", import.meta.url));
const root = resolve(toolsRoot, "../..");
const vitestChild = fileURLToPath(new URL("./vitest-child.ts", import.meta.url));
const tsxLoader = process.features.typescript ? undefined : fileURLToPath(import.meta.resolve("tsx"));
const interruptedExit = { SIGINT: 130, SIGTERM: 143 } as const;

function typescriptArgs(entry: string, args: readonly string[]) {
  return process.features.typescript
    ? ["--experimental-strip-types", entry, ...args]
    : ["--import", tsxLoader!, entry, ...args];
}

function planFor(mode: VerificationMode): Cell[] {
  const workspace: Requirement[] = mode === "workspace"
    ? (["typecheck", "test", "build"] as const).map((command) => ({ kind: "workspace-command", command })) : [];
  const identity: Requirement[] = mode === "workspace" ? [{ kind: "identity-discover" }, { kind: "journey-discover" }, { kind: "minio-image" }, { kind: "identity-contracts" }, { kind: "journey-contracts" }] : [];
  const requirements: Requirement[] = [{ kind: "prerequisites" }, { kind: "discover" }, { kind: "fixture" }, ...workspace, { kind: "schema" }, { kind: "contracts" }, ...identity, { kind: "cleanup" }];
  return requirements.map((requirement) => ({ requirement, result: { kind: "pending" }, durationMs: 0 }));
}

function label(requirement: Requirement) {
  return requirement.kind === "workspace-command" ? requirement.command : requirement.kind;
}

function commandResult(outcome: CommandOutcome): StepResult {
  switch (outcome.kind) {
    case "succeeded": return { kind: "passed", evidence: [outcome.log] };
    case "not-started": return { kind: "not-run", reasons: [`Command not started. ${outcome.reason}`], evidence: [] };
    case "failed":
    case "blocked": return {
      kind: outcome.kind, command: outcome,
      reasons: [`Command ${outcome.kind}. ${outcome.termination.kind}`, ...outcome.reasons],
      evidence: [outcome.log.path],
    };
  }
}

function decide(cells: readonly Cell[], interruption: Interruption): Decision {
  if (interruption.kind === "received") return { kind: "interrupted", first: interruption.first };
  const reasons = cells.filter((cell) => cell.result.kind !== "passed").map((cell) => `${label(cell.requirement)} ${cell.result.kind}`);
  if (!cells.length) reasons.push("Empty verification plan.");
  if (!reasons.length) return { kind: "passed" };
  return { kind: cells.some((cell) => cell.result.kind === "blocked") ? "blocked" : "failed", reasons };
}

async function childReport<Phase extends ChildReport["phase"]>(phase: Phase, commands: CommandExecutor, directory: string, env: NodeJS.ProcessEnv, signal: AbortSignal, redact: (text: string) => string, suite: "postgres" | "identity" | "journeys" = "postgres") {
  const name = suite === "postgres" ? phase : `${suite}-${phase}`;
  const path = join(directory, `${name}-report.json`);
  const outcome = await commands.execute({
    command: process.execPath, args: typescriptArgs(vitestChild, [phase, path, suite]),
    cwd: toolsRoot, env: { ...env, VITEST_MAX_WORKERS: "1" }, signal, redact,
    deadlineMs: phase === "discover" ? 300_000 : suite === "journeys" ? 180_000 : 600_000,
    log: join(directory, `${name}.log`),
  });
  try {
    const raw = await readFile(path, "utf8");
    const redacted = redact(raw);
    if (redacted !== raw) await writeFile(path, redacted, { mode: 0o600 });
    const report = decodeReport(redacted, phase);
    return { outcome, report, errors: report.errors };
  } catch (error) {
    return { outcome, report: undefined, errors: [redact((error as Error).message)] };
  }
}

export type VerificationRun = Readonly<{ record: RunRecord; completion: Completion; exit: number }>;
export type StopListener = (stop: (signal: StopSignal) => void) => void;

export function absolutePathEntries(path: string, cwd: string): string {
  return path.split(delimiter).map((entry) => isAbsolute(entry) ? entry : `${cwd}${sep}${entry}`).join(delimiter);
}

export async function runVerification(mode: VerificationMode, paths?: Readonly<{ artifactParent: string }>): Promise<never> {
  if (process.env.PATH !== undefined) process.env.PATH = absolutePathEntries(process.env.PATH, process.cwd());
  const { record, completion, exit } = await verify(mode, paths?.artifactParent ?? join(root, ".agents/artifacts/verify"), (stop) => {
    process.on("SIGINT", () => stop("SIGINT"));
    process.on("SIGTERM", () => stop("SIGTERM"));
  });
  if (completion.kind === "unpublished") {
    try { writeSync(2, `${JSON.stringify({ completion, interruption: record.interruption, automatedDecision: record.automatedDecision, manualAcceptance: record.manualAcceptance })}\n`); } catch {}
  }
  try { writeSync(1, `${JSON.stringify({ completion, automatedDecision: record.automatedDecision, manualAcceptance: record.manualAcceptance, interruption: record.interruption, exit })}\n`); } catch {}
  process.exit(exit);
}

export async function verify(mode: VerificationMode, artifactParent: string, listen: StopListener): Promise<VerificationRun> {
  let interruption: Interruption = { kind: "none" };
  let sealed = false;
  const work = new AbortController();
  const force = new AbortController();
  const onSignal = (signal: StopSignal) => {
    if (sealed) return;
    if (interruption.kind === "none") {
      interruption = { kind: "received", first: signal };
      work.abort({ kind: "interrupted", signal });
    } else force.abort();
  };
  listen(onSignal);

  const cells = planFor(mode);
  const directory = join(artifactParent, `runtime-${randomUUID()}`);
  let revision = "unknown";
  let required: readonly string[] = [];
  let contracts: ReturnType<typeof requiredCaseReceipt> | undefined;
  let identityRequired: readonly string[] = [];
  let journeyRequired: readonly string[] = [];
  let identityContracts: ReturnType<typeof requiredCaseReceipt> | undefined;
  let identityFixture: VerificationStackManifest | undefined;
  let minioImage: MinioImage | undefined;
  let journeys: readonly CheckReceipt[] | undefined;
  let fixture: Extract<Awaited<ReturnType<typeof createOwnedPostgres>>, { kind: "ready" }>["fixture"] | undefined;
  let fixtureState = "none";
  let failure: { stage: string; reason: string } | undefined;
  let current = cells[0]!;
  const fixtureEnvironments: Readonly<Record<string, string | undefined>>[] = [];
  let currentStageStarted: number | undefined;
  const redact = (text: string) => fixtureEnvironments.reduce((value, environment) => redactFixture(value, environment), redactDatabase(text, fixture?.url));
  try {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await withOwnedCommands({ graceMs: 5_000, force: force.signal }, async (commands) => {
      await withOwnedCommands({ graceMs: 5_000 }, async (cleanupCommands) => {
        try {
          for (const cell of cells) {
            current = cell;
            currentStageStarted = performance.now();
            const { requirement } = cell;
            if (requirement.kind === "cleanup") {
              currentStageStarted = undefined;
              continue;
            }
            if (work.signal.aborted || cells.some((other) => other.result.kind === "failed" || other.result.kind === "blocked" || other.result.kind === "not-run")) {
              cell.result = { kind: "not-run", reasons: [work.signal.aborted ? "Interrupted before admission." : "Earlier step did not pass."], evidence: [] };
              cell.durationMs = Math.round(performance.now() - currentStageStarted);
              currentStageStarted = undefined;
              continue;
            }
            const spec = (command: string, args: readonly string[], name: string, deadlineMs: number, env = process.env, cwd = root): CommandSpec => ({
              command, args, cwd, env, deadlineMs, signal: work.signal, redact, log: join(directory, `${name}.log`),
            });
            switch (requirement.kind) {
              case "prerequisites": {
                rejectInheritedDataEndpoints(process.env);
                const head = await commands.execute(spec("git", ["rev-parse", "HEAD"], "revision", 10_000));
                cell.result = commandResult(head);
                if (head.kind !== "succeeded") break;
                revision = head.stdout.trim();
                const status = await commands.execute(spec("git", ["status", "--porcelain"], "worktree", 10_000));
                cell.result = commandResult(status);
                if (status.kind === "succeeded" && status.stdout.trim()) revision += "+dirty";
                break;
              }
              case "discover":
              case "identity-discover":
              case "journey-discover": {
                const suite = requirement.kind === "journey-discover" ? "journeys" : requirement.kind === "identity-discover" ? "identity" : "postgres";
                const discovery = await childReport("discover", commands, directory, process.env, work.signal, redact, suite);
                cell.result = commandResult(discovery.outcome);
                if (discovery.outcome.kind !== "succeeded") break;
                const found = discovery.report?.required ?? [];
                if (discovery.errors.length || !found.length || found.some((identity) => !identity.trim()) || new Set(found).size !== found.length) {
                  cell.result = { kind: "failed", reasons: ["Required discovery is empty, duplicated, or invalid.", ...discovery.errors], evidence: [join(directory, suite === "postgres" ? "discover-report.json" : `${suite}-discover-report.json`)] };
                  break;
                }
                if (suite === "journeys") {
                  journeyRequired = found;
                  const missing = requiredJourneyCases.filter((identity) => !found.includes(identity));
                  const unknown = found.filter((identity) => !requiredJourneyCases.includes(identity));
                  if (missing.length || unknown.length) {
                    cell.result = { kind: "failed", reasons: [
                      ...missing.map((identity) => `Required journey was not discovered: ${identity}`),
                      ...unknown.map((identity) => `Unknown journey was discovered: ${identity}`),
                    ], evidence: [join(directory, "journeys-discover-report.json")] };
                    break;
                  }
                } else if (suite === "identity") identityRequired = found;
                else required = found;
                await writeFile(join(directory, suite === "postgres" ? "required.json" : `${suite}-required.json`), JSON.stringify(found, null, 2), { mode: 0o600 });
                break;
              }
              case "fixture": {
                const setup = await createOwnedPostgres(process.env, { work: commands, cleanup: cleanupCommands }, directory, work.signal);
                if (setup.kind === "ready") {
                  fixture = setup.fixture;
                  fixtureState = fixture.name;
                  cell.result = { kind: "passed", evidence: [fixture.name] };
                } else {
                  if (setup.kind === "retained-unverified") fixtureState = setup.name;
                  cell.result = { kind: setup.kind === "blocked" ? "blocked" : "failed", reasons: [setup.reason], evidence: [fixtureState] };
                }
                break;
              }
              case "minio-image": {
                const cacheBase = process.env.XDG_CACHE_HOME ?? join(process.env.HOME ?? homedir(), ".cache");
                minioImage = await resolveMinioImage({
                  commands,
                  root,
                  cacheDirectory: process.env.TOOLS_VERIFY_CACHE_DIR ?? join(cacheBase, "tools-verify"),
                  signal: work.signal,
                  log: (step) => join(directory, `${step}.log`),
                });
                cell.result = { kind: "passed", evidence: [`${minioImage.source} ${minioImage.reference} ${minioImage.imageId}`] };
                break;
              }
              case "workspace-command": {
                const env = requirement.command === "test" ? { ...process.env, VITEST_MAX_WORKERS: "1" } : process.env;
                cell.result = commandResult(await commands.execute(spec("pnpm", ["run", requirement.command], requirement.command, requirement.command === "test" ? 900_000 : 600_000, env)));
                break;
              }
              case "schema": {
                if (!fixture) throw new Error("No verified PostgreSQL fixture.");
                const env = { ...process.env, TEST_DATABASE_URL: fixture.url, TOOLS_TEST_DATABASE_CONFIRM: "tools-platform-test", MONEY_TEST_DATABASE_CONFIRM: "money-repository-test" };
                cell.result = commandResult(await commands.execute(spec("pnpm", ["run", "db:push-postgres:test"], "schema", 120_000, env, toolsRoot)));
                break;
              }
              case "contracts": {
                if (!fixture) throw new Error("No verified PostgreSQL fixture.");
                const env = { ...process.env, TEST_DATABASE_URL: fixture.url, TOOLS_TEST_DATABASE_CONFIRM: "tools-platform-test", MONEY_TEST_DATABASE_CONFIRM: "money-repository-test", MARKDOWN_SHARE_TEST_DATABASE_URL: fixture.url };
                const result = await childReport("run", commands, directory, env, work.signal, redact);
                contracts = requiredCaseReceipt(required, result.report?.observed ?? [], result.errors);
                cell.result = commandResult(result.outcome);
                if (result.outcome.kind === "succeeded" && contracts.result !== "passed") cell.result = { kind: "failed", reasons: contracts.evidence, evidence: [join(directory, "run-report.json")] };
                break;
              }
              case "journey-contracts": {
                if (!minioImage) throw new Error("No verified MinIO image.");
                const local = await withVerificationStack({
                  commands: { work: commands, cleanup: cleanupCommands },
                  environment: process.env, signal: work.signal, lifetimeMs: 300_000,
                }, async (stack) => {
                  fixtureEnvironments.push(stack.environment);
                  if (stack.manifest.prerequisites.storageHttp.kind !== "passed") {
                    throw new VerificationBlocked(stack.manifest.prerequisites.storageHttp.reason);
                  }
                  const env = {
                    PATH: process.env.PATH, HOME: process.env.HOME,
                    TOOLS_JOURNEY_ORIGIN: stack.manifest.origins.tools,
                    TOOLS_JOURNEY_FIXTURE: stack.manifest.project,
                    TOOLS_JOURNEY_UPLOAD_TOKEN: stack.environment.UPLOAD_TOKEN,
                    TOWER_HEARTBEAT_TOKEN: stack.environment.TOWER_HEARTBEAT_TOKEN,
                    DATABASE_URL: stack.environment.DATABASE_URL,
                    TOOLS_S3_BUCKET: stack.environment.TOOLS_S3_BUCKET,
                    TOOLS_S3_ENDPOINT: stack.environment.TOOLS_S3_ENDPOINT,
                    TOOLS_S3_REGION: stack.environment.TOOLS_S3_REGION,
                    TOOLS_S3_ACCESS_KEY_ID: stack.environment.TOOLS_S3_ACCESS_KEY_ID,
                    TOOLS_S3_SECRET_ACCESS_KEY: stack.environment.TOOLS_S3_SECRET_ACCESS_KEY,
                    TOOLS_S3_FORCE_PATH_STYLE: stack.environment.TOOLS_S3_FORCE_PATH_STYLE,
                  };
                  const result = await childReport("run", commands, directory, env, stack.signal, redact, "journeys");
                  const observed = result.report?.observed ?? [];
                  const reportPath = join(directory, "journeys-run-report.json");
                  const errors = [...result.errors];
                  if (result.outcome.kind !== "succeeded") errors.push("The journey command did not complete a valid case report.");
                  const receipt = requiredCaseReceipt(journeyRequired, observed, errors);
                  journeys = journeyReceipts(revision, stack.manifest.project, observed, errors)
                    .map((receipt) => ({ ...receipt, evidence: [...receipt.evidence, reportPath] }));
                  cell.result = commandResult(result.outcome);
                  if (result.outcome.kind === "succeeded" && receipt.result !== "passed") {
                    cell.result = { kind: "failed", reasons: receipt.evidence, evidence: [reportPath] };
                  }
                  if (cell.result.kind !== "passed") throw new Error("Required journey contracts did not pass.");
                }, { kind: "journeys", workspaceBuild: { outputDirectory: join(toolsRoot, ".output") }, minio: minioImage });
                if (!journeys) journeys = journeyReceipts(revision, local.manifest?.project ?? "unavailable");
                if (local.kind !== "completed" || local.cleanup !== "disposed") {
                  cell.result = { kind: local.kind === "blocked" ? "blocked" : "failed", reasons: [local.reason ?? "Journey fixture did not complete cleanup."], evidence: [local.directory] };
                }
                break;
              }
              case "identity-contracts": {
                if (!fixture) throw new Error("No verified PostgreSQL fixture.");
                if (!minioImage) throw new Error("No verified MinIO image.");
                const databaseUrl = fixture.url;
                let identityResult: StepResult = { kind: "pending" };
                const local = await withVerificationStack({
                  commands: { work: commands, cleanup: cleanupCommands },
                  environment: process.env, signal: work.signal, lifetimeMs: 900_000,
                }, async (stack) => {
                  identityFixture = stack.manifest;
                  fixtureEnvironments.push(stack.environment);
                  if (stack.manifest.prerequisites.storageHttp.kind !== "passed") {
                    throw new VerificationBlocked(stack.manifest.prerequisites.storageHttp.reason);
                  }
                  const env = {
                    ...process.env, TEST_DATABASE_URL: databaseUrl, MONEY_TEST_DATABASE_CONFIRM: "money-repository-test",
                    PUBLISHER_TRANSFER_TEST_DATABASE_URL: databaseUrl,
                    PUBLISHER_TRANSFER_TEST_S3_ENDPOINT: stack.environment.ARTIFACT_S3_ENDPOINT,
                    PUBLISHER_TRANSFER_TEST_ORIGIN: stack.manifest.origins.test,
                    PUBLISHER_TRANSFER_TEST_S3_ACCESS_KEY_ID: stack.environment.ARTIFACT_S3_ACCESS_KEY_ID,
                    PUBLISHER_TRANSFER_TEST_S3_SECRET_ACCESS_KEY: stack.environment.ARTIFACT_S3_SECRET_ACCESS_KEY,
                  };
                  const result = await childReport("run", commands, directory, env, stack.signal, redact, "identity");
                  identityContracts = requiredCaseReceipt(identityRequired, result.report?.observed ?? [], result.errors);
                  identityResult = commandResult(result.outcome);
                  if (result.outcome.kind === "succeeded" && identityContracts.result !== "passed") identityResult = { kind: "failed", reasons: identityContracts.evidence, evidence: [join(directory, "identity-run-report.json")] };
                  if (identityResult.kind !== "passed") throw new Error("Required identity contracts did not pass.");
                }, { kind: "identity-contracts", postgresFixture: fixture, minio: minioImage });
                identityFixture ??= local.manifest;
                cell.result = identityResult;
                if (local.kind !== "completed" || local.cleanup !== "disposed") {
                  cell.result = { kind: local.kind === "blocked" ? "blocked" : "failed", reasons: [local.reason ?? "Local identity fixture did not complete cleanup."], evidence: [local.directory] };
                }
                break;
              }
            }
            cell.durationMs = Math.round(performance.now() - currentStageStarted);
            currentStageStarted = undefined;
          }
        } catch (error) {
          current.result = { kind: error instanceof VerificationBlocked ? "blocked" : "failed", reasons: [redact((error as Error).message)], evidence: [] };
          if (currentStageStarted !== undefined) {
            current.durationMs = Math.round(performance.now() - currentStageStarted);
            currentStageStarted = undefined;
          }
        } finally {
          const cleanup = cells.find((cell) => cell.requirement.kind === "cleanup")!;
          const cleanupStarted = performance.now();
          try {
            if (fixture) {
              const closed = await fixture.close();
              fixtureState = `${closed.name} ${closed.kind}`;
              cleanup.result = closed.kind === "cleaned" ? { kind: "passed", evidence: [fixtureState] }
                : { kind: "failed", reasons: [closed.reason], evidence: [fixtureState] };
            } else cleanup.result = { kind: "passed", evidence: ["No verified fixture lease to close."] };
          } catch (error) {
            cleanup.result = { kind: "failed", reasons: [redact((error as Error).message)], evidence: [fixtureState] };
          } finally {
            cleanup.durationMs = Math.round(performance.now() - cleanupStarted);
          }
        }
      });
    });
  } catch (error) {
    current.result = { kind: "failed", reasons: [redact((error as Error).message)], evidence: [] };
    if (currentStageStarted !== undefined) current.durationMs = Math.round(performance.now() - currentStageStarted);
  }
  for (const cell of cells) {
    if (cell.result.kind === "pending") cell.result = { kind: "not-run", reasons: ["Execution stopped before this step."], evidence: [] };
  }
  const snapshot = (): RunRecord => ({
    mode, revision, fixture: fixtureState,
    cells: cells.map((cell) => ({ requirement: cell.requirement, result: cell.result, durationMs: cell.durationMs })),
    required, contracts, identity: { required: identityRequired, contracts: identityContracts, fixture: identityFixture }, minio: minioImage,
    journeys: journeys ?? (mode === "workspace" ? journeyReceipts(revision, "unavailable") : []),
    interruption, automatedDecision: decide(cells, interruption), manualAcceptance: manualAcceptance(revision),
  });
  const path = join(directory, "receipts.json");
  const temporary = `${path}.tmp`;
  let draft: string | undefined;
  try {
    draft = redact(JSON.stringify(snapshot(), null, 2));
    await writeFile(temporary, draft, { mode: 0o600 });
  } catch (error) {
    failure = { stage: "draft-write", reason: redact((error as Error).message) };
  }
  await new Promise<void>((resolve) => setImmediate(resolve));

  // Signal handlers can update the record until this synchronous suffix.
  sealed = true;
  const record = snapshot();
  let completion: Completion;
  try {
    if (failure) throw new Error(failure.reason);
    const final = redact(JSON.stringify(record, null, 2));
    if (final !== draft) writeFileSync(temporary, final, { mode: 0o600 });
    renameSync(temporary, path);
    completion = { kind: "published", path };
  } catch {
    completion = { kind: "unpublished", stage: failure?.stage ?? "final-write-or-rename" };
    try { unlinkSync(temporary); } catch {}
  }
  const exit = record.interruption.kind === "received" ? interruptedExit[record.interruption.first]
    : completion.kind === "published" && record.automatedDecision.kind === "passed" ? 0 : 1;
  return { record, completion, exit };
}
