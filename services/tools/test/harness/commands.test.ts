import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withOwnedCommands, type CommandExecutor, type CommandSpec } from "./commands.ts";

let directory: string;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "owned-command-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function node(code: string, overrides: Partial<CommandSpec> = {}): CommandSpec {
  return { command: process.execPath, args: ["-e", code], deadlineMs: 20_000, log: join(directory, "command.log"), ...overrides };
}

async function waitForFile(path: string) {
  for (;;) {
    const text = await readFile(path, "utf8").catch(() => undefined);
    if (text) return text;
    await delay(5);
  }
}

async function waitForExit(pid: number) {
  for (;;) {
    try { process.kill(pid, 0); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
      throw error;
    }
    await delay(10);
  }
}

async function executeWithClockAdvancedBeforeReady(deadlineMs: number, advanceMs: number) {
  return withOwnedCommands({ graceMs: 100 }, async (commands) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const pending = commands.execute(node("process.exit(0)", { deadlineMs }));
      vi.advanceTimersByTime(advanceMs);
      return pending;
    } finally {
      vi.useRealTimers();
    }
  });
}

describe("owned command lifecycle", () => {
  it("keeps a deadline failure when TERM makes the target exit zero", async () => {
    const marker = join(directory, "ready");
    const code = `process.on("SIGTERM", () => process.exit(0));
      require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ready");
      setInterval(() => {}, 1000);`;
    const outcome = await withOwnedCommands({ graceMs: 3_000 }, async (commands) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const pending = commands.execute(node(code, { deadlineMs: 250 }));
        await waitForFile(marker);
        vi.advanceTimersByTime(250);
        return pending;
      } finally {
        vi.useRealTimers();
      }
    });
    expect(outcome).toMatchObject({ kind: "failed", termination: { kind: "deadline" }, exit: { kind: "exited", code: 0 }, ownership: "released" });
  });

  it("allows slow anchor startup within the command deadline", async () => {
    expect(await executeWithClockAdvancedBeforeReady(10_000, 9_000)).toMatchObject({ kind: "succeeded" });
  });

  it("counts anchor startup against the command deadline", async () => {
    expect(await executeWithClockAdvancedBeforeReady(10_000, 10_000)).toMatchObject({
      kind: "failed", termination: { kind: "deadline", limitMs: 10_000 }, exit: { kind: "unavailable" },
    });
  });

  it("sweeps an in-group descendant after the target exits naturally", async () => {
    const marker = join(directory, "descendant");
    const code = `const {spawn}=require('node:child_process'); const fs=require('node:fs');
      const child=spawn(process.execPath,['-e','setTimeout(() => {}, 4000)'],{stdio:'inherit'});
      fs.writeFileSync(${JSON.stringify(marker)}, String(child.pid)); console.log('finished'); process.exit(0);`;
    const outcome = await withOwnedCommands({ graceMs: 100 }, (commands) => commands.execute(node(code)));
    expect(outcome).toMatchObject({ kind: "succeeded", stdout: "finished\n" });
    await waitForExit(Number(await readFile(marker, "utf8")));
  });

  it("closes active commands when readiness or an assertion throws", async () => {
    const marker = join(directory, "ready");
    const code = `require('node:fs').writeFileSync(${JSON.stringify(marker)},String(process.pid)); process.on('SIGTERM',()=>{}); setTimeout(()=>{},4000);`;
    await expect(withOwnedCommands({ graceMs: 100 }, async (commands) => {
      void commands.execute(node(code));
      await waitForFile(marker);
      throw new Error("readiness failed");
    })).rejects.toThrow("readiness failed");
    await waitForExit(Number(await readFile(marker, "utf8")));
  });

  it("does not admit pre-aborted or already-due work", async () => {
    const marker = join(directory, "unexpected");
    const spec = node(`require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'bad')`);
    const controller = new AbortController();
    controller.abort({ kind: "interrupted", signal: "SIGTERM" });
    await withOwnedCommands({ graceMs: 100 }, async (commands) => {
      expect(await commands.execute({ ...spec, signal: controller.signal })).toEqual({ kind: "not-started", reason: "interrupted" });
      expect(await commands.execute({ ...spec, deadlineMs: 0 })).toEqual({ kind: "not-started", reason: "deadline" });
    });
    await expect(readFile(marker)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not admit a retained executor after its scope closes", async () => {
    let retained: CommandExecutor | undefined;
    await withOwnedCommands({ graceMs: 100 }, async (commands) => { retained = commands; });
    expect(await retained!.execute(node("process.exit(0)"))).toEqual({ kind: "not-started", reason: "scope-closed" });
  });

  it("fails when a command log cannot be published", async () => {
    const outcome = await withOwnedCommands({ graceMs: 100 }, (commands) => commands.execute(node("process.exit(0)", { log: join(directory, "missing", "log") })));
    expect(outcome).toMatchObject({ kind: "failed", log: { kind: "failed" } });
  });

  it("reports a missing executable as blocked", async () => {
    const outcome = await withOwnedCommands({ graceMs: 100 }, (commands) => commands.execute({ ...node(""), command: join(directory, "absent") }));
    expect(outcome).toMatchObject({ kind: "blocked", exit: { kind: "unavailable", reason: "ENOENT" } });
  });

  it("redacts command output before writing it", async () => {
    const outcome = await withOwnedCommands({ graceMs: 100 }, (commands) => commands.execute(node("console.log('private-password')", { redact: (text) => text.replaceAll("private-password", "[redacted]") })));
    expect(outcome).toMatchObject({ kind: "succeeded", stdout: "[redacted]\n" });
    expect(await readFile(join(directory, "command.log"), "utf8")).toBe("[redacted]\n");
  });
});
