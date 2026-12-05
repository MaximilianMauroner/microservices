import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { CommandExecutor, CommandOutcome, CommandSpec } from "./commands.ts";
import { resolveMinioImage } from "./minio-image.ts";
import { VerificationBlocked } from "./receipt.ts";

type Image = {
  Id: string;
  Os: string;
  Architecture: string;
  Config: { Labels: Record<string, string> };
};
type Archive = { reference: string; image: Image };
const inputLabel = "tools.verify.minio-input";
const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

function failed(spec: CommandSpec): Extract<CommandOutcome, { kind: "failed" | "blocked" }> {
  return { kind: "failed", termination: { kind: "natural" }, exit: { kind: "exited", code: 1 },
    escalation: "none", ownership: "released", log: { kind: "written", path: spec.log }, reasons: [] };
}

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "minio-image-test-"));
  directories.push(directory);
  const root = join(directory, "checkout");
  const cacheDirectory = join(directory, "cache");
  await mkdir(root);
  const dockerfile = await readFile(new URL("../../../../Dockerfile.minio.local", import.meta.url));
  await writeFile(join(root, "Dockerfile.minio.local"), dockerfile);
  const calls: CommandSpec[] = [];
  const images = new Map<string, Image>();
  const contexts: { path: string; files: string[]; dockerfile: Buffer }[] = [];
  const state = { platform: "linux/amd64", builds: 0, loads: 0, saves: 0, store: "absent" as "absent" | "matching" | "wrong-label" | "wrong-platform" };
  let respond: (spec: CommandSpec) => Promise<CommandOutcome | undefined> = async () => undefined;
  const commands: CommandExecutor = { async execute(spec) {
    calls.push(spec);
    const response = await respond(spec);
    if (response) return response;
    expect(spec.command).toBe("docker");
    expect(spec.args.slice(0, 2)).toEqual(["--host", "unix:///var/run/docker.sock"]);
    const args = spec.args.slice(2);
    const flag = (name: string) => args[args.indexOf(name) + 1]!;
    let output = "";
    if (args[0] === "version") output = state.platform;
    else if (args[0] === "image" && args[1] === "inspect") {
      const target = args.at(-1)!;
      if (!images.has(target) && state.store !== "absent" && target.startsWith("tools-verify-minio:")) {
        const image: Image = { Id: `sha256:${"a".repeat(64)}`, Os: "linux", Architecture: "amd64",
          Config: { Labels: { [inputLabel]: state.store === "wrong-label" ? "wrong" : target.split(":")[1]! } } };
        if (state.store === "wrong-platform") image.Architecture = "arm64";
        images.set(target, image);
        images.set(image.Id, image);
        state.store = "absent";
      }
      const found = images.get(target);
      if (!found) return failed(spec);
      output = JSON.stringify(found);
    } else if (args[0] === "build") {
      const build = ++state.builds;
      contexts.push({ path: args.at(-1)!, files: await readdir(args.at(-1)!), dockerfile: await readFile(flag("--file")) });
      const [label, digest] = flag("--label").split("=");
      const [Os, Architecture] = flag("--platform").split("/");
      const image: Image = { Id: `sha256:${String(build).padStart(64, "0")}`, Os: Os!, Architecture: Architecture!,
        Config: { Labels: { [label!]: digest! } } };
      images.set(flag("--tag"), image);
      images.set(image.Id, image);
      await writeFile(flag("--iidfile"), image.Id);
    } else if (args[0] === "image" && args[1] === "save") {
      state.saves++;
      const target = args.at(-1)!;
      const image = images.get(target)!;
      const archive: Archive = { reference: target.startsWith("sha256:") ? "" : target, image };
      await writeFile(flag("--output"), JSON.stringify(archive));
    } else if (args[0] === "image" && args[1] === "load") {
      state.loads++;
      let archive: Archive;
      try { archive = JSON.parse(await readFile(flag("--input"), "utf8")); }
      catch { return failed(spec); }
      if (archive.reference) images.set(archive.reference, archive.image);
      images.set(archive.image.Id, archive.image);
    } else throw new Error(`Unexpected Docker command ${JSON.stringify(args)}.`);
    return { kind: "succeeded", stdout: output, log: spec.log };
  } };
  const controller = new AbortController();
  const options = { commands, root, cacheDirectory, signal: controller.signal, log: (step: string) => join(directory, `${step}.log`) };
  return { options, calls, state, images, contexts, controller, dockerfile,
    resolve: () => resolveMinioImage(options),
    respond(handler: typeof respond) { respond = handler; },
    archive: (digest: string) => join(cacheDirectory, `minio-${digest}.tar`),
  };
}

describe("resolveMinioImage", () => {
  it("builds from the checked Dockerfile snapshot and an empty context, then publishes its archive", async () => {
    const setup = await fixture();
    const image = await setup.resolve();
    expect(image.source).toBe("built");
    expect(setup.state).toMatchObject({ builds: 1, loads: 0, saves: 1 });
    expect(setup.contexts).toHaveLength(1);
    expect(setup.contexts[0]!.files).toEqual([]);
    expect(setup.contexts[0]!.dockerfile).toEqual(setup.dockerfile);
    expect(setup.contexts[0]!.path.startsWith(setup.options.root)).toBe(false);
    const archive: Archive = JSON.parse(await readFile(setup.archive(image.inputDigest), "utf8"));
    expect(archive.reference).toBe(image.reference);
    expect(archive.image.Id).toBe(image.imageId);
    expect(archive.image.Config.Labels[inputLabel]).toBe(image.inputDigest);
    expect(await readdir(setup.options.cacheDirectory)).toEqual([`minio-${image.inputDigest}.tar`]);
    for (const spec of setup.calls) {
      expect(Object.keys(spec.env!).sort()).toEqual(["HOME", "PATH", "TMPDIR"]);
      expect(spec.signal).toBe(setup.options.signal);
    }
    expect((await setup.resolve()).imageId).toBe(image.imageId);
    expect(setup.state.builds).toBe(1);
  });

  it.each([
    "ADD https://example.com/file /file", "COPY local /file", "COPY --chown=1000 local /file",
    "COPY local /file --from=build", "ONBUILD COPY file /file", "ONBUILD RUN true",
    "# syntax=docker/dockerfile:1", "  # SYNTAX = docker/dockerfile:1", "# escape=`",
    "RUN --mount=type=bind,target=/src true", "RUN --mount=target=/src true",
    "RUN --mount=type=bind,from=,target=/src true", "RUN --mount=\"type=bind,target=/src\" true",
    "RUN --mount=type=bind,\\\n    target=/src true", "RUN <<EOF\ntrue\nEOF",
    "COPY --from=$SOURCE /file /file", "UNKNOWN file",
  ])("blocks unsupported Dockerfile input before using a cached image, %s", async (instruction) => {
    const setup = await fixture();
    setup.state.store = "matching";
    await writeFile(join(setup.options.root, "Dockerfile.minio.local"), `${setup.dockerfile.toString()}\n${instruction}\n`);
    await expect(setup.resolve()).rejects.toBeInstanceOf(VerificationBlocked);
    expect(setup.calls).toEqual([]);
    expect(setup.state.builds).toBe(0);
  });

  it("accepts a bind mount with an explicit image source", async () => {
    const setup = await fixture();
    await writeFile(join(setup.options.root, "Dockerfile.minio.local"), `${setup.dockerfile.toString()}\nRUN --mount=from=build,target=/src true\n`);
    expect((await setup.resolve()).source).toBe("built");
    expect(setup.state.builds).toBe(1);
  });

  it("builds the bytes that were checked when the checkout Dockerfile changes during resolution", async () => {
    const setup = await fixture();
    setup.respond(async (spec) => {
      if (spec.args.includes("build")) await writeFile(join(setup.options.root, "Dockerfile.minio.local"), "COPY unsafe /file\n");
      return undefined;
    });
    const image = await setup.resolve();
    expect(image.source).toBe("built");
    expect(setup.contexts[0]!.dockerfile).toEqual(setup.dockerfile);
    await expect(setup.resolve()).rejects.toBeInstanceOf(VerificationBlocked);
    expect(setup.state.builds).toBe(1);
  });
});

it("does not save or return a built image whose label cannot be verified", async () => {
    const setup = await fixture();
    setup.respond(async (spec) => {
      if (!spec.log.endsWith("build-inspect.log")) return undefined;
      const image = setup.images.get(spec.args.at(-1)!)!;
      image.Config.Labels[inputLabel] = "wrong";
      return undefined;
    });
    await expect(setup.resolve()).rejects.toThrow();
    expect(setup.state).toMatchObject({ builds: 1, saves: 0 });
    expect(await readdir(setup.options.cacheDirectory)).toEqual([]);
  });
