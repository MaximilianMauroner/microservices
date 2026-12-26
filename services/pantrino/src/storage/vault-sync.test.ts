import { DatabaseSync } from "node:sqlite";
import { beforeEach, expect, it, vi } from "vitest";
import type { KitchenSync, Tagged } from "../sync/model";

const files = vi.hoisted(() => new Map<string, unknown>());
const written = vi.hoisted(() => ({ bytes: 0, fail: "", busy: false, pause: undefined as (() => Promise<void>) | undefined }));

vi.mock("expo-crypto", () => ({ getRandomBytes: (size: number) => new Uint8Array(size).fill(1) }));
vi.mock("expo-secure-store", () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: "device-only", getItemAsync: async () => "key", setItemAsync: async () => undefined, deleteItemAsync: async () => undefined }));
vi.mock("expo-sqlite", () => ({
  deleteDatabaseAsync: async (file: string) => { files.delete(file); },
  openDatabaseAsync: async (file: string) => {
    const db = files.get(file) as DatabaseSync | undefined ?? new DatabaseSync(":memory:");
    files.set(file, db);
    return {
      getFirstAsync: async (query: string, ...args: string[]) => {
        if (written.busy && query === "PRAGMA user_version") {
          written.busy = false;
          throw new Error("SQLITE_BUSY");
        }
        return query === "PRAGMA cipher_version" ? { cipher_version: "4" } : db.prepare(query).get(...args) ?? null;
      },
      getAllAsync: async (query: string, ...args: string[]) => db.prepare(query).all(...args),
      runAsync: async (query: string, ...args: string[]) => {
        if (query.includes("delete from outbox")) await written.pause?.();
        if (written.fail && query.includes(written.fail)) throw new Error("disk full");
        written.bytes += args.join("").length;
        db.prepare(query).run(...args);
      },
      execAsync: async (query: string) => { if (!query.startsWith("PRAGMA key")) db.exec(query); },
      withTransactionAsync: async (work: () => Promise<void>) => { db.exec("begin"); try { await work(); db.exec("commit"); } catch (error) { db.exec("rollback"); throw error; } },
      closeAsync: async () => undefined,
    };
  },
}));

const first: Tagged<KitchenSync> = { today: "2026-12-24", planFrom: "2026-11-23", kitchens: [], tag: 'W/"one"' };
const second = { ...first, today: "2026-12-25", tag: 'W/"two"' };
const change = { clientActionId: "a", kitchenId: "home", queuedAt: "2026-12-24T10:00:00Z", action: { type: "extra.add", name: "Milk" } } as const;

beforeEach(() => { vi.resetModules(); files.clear(); written.bytes = 0; written.fail = ""; written.busy = false; written.pause = undefined; });

it("settles answered changes without writing the unchanged snapshot", async () => {
  const { vault } = await import("./vault");
  await vault.commit(first, [], []);
  await vault.enqueue(change);
  written.bytes = 0;
  await vault.commit(null, ["a"], [{ clientActionId: "a", message: "Gone." }]);
  expect(written.bytes).toBeLessThan(20);
  expect([await vault.snapshot(), await vault.outbox(), await vault.notices()]).toEqual([first, [], [{ clientActionId: "a", message: "Gone." }]]);
});

it("keeps the tag with its own snapshot when a commit fails, and drops both with the account", async () => {
  const { vault, wipeVault } = await import("./vault");
  await vault.commit(first, [], []);
  await vault.enqueue(change);
  written.fail = "delete from outbox";
  await expect(vault.commit(second, ["a"], [])).rejects.toThrow("disk full");
  expect(await vault.snapshot()).toEqual(first);
  expect(await vault.outbox()).toHaveLength(1);
  await wipeVault();
  expect(await vault.snapshot()).toBeNull();
});

it("forgets the tags but keeps the content and the queue when the layout changes", async () => {
  const before = (await import("./vault")).vault;
  await before.commit(first, [], []);
  await before.enqueue(change);
  await before.saveSetting("bodyshop", "no-access");
  (files.get("kitchen.db") as DatabaseSync).exec("PRAGMA user_version = 0");
  vi.resetModules();
  const { vault } = await import("./vault");
  const { tag: _, ...content } = first;
  expect(await vault.snapshot()).toEqual(content);
  expect(await vault.setting("bodyshop")).toBe("no-access");
  expect(await vault.outbox()).toHaveLength(1);
});

it.each([0, 1])("retries a busy version read without discarding schema %i", async (version) => {
  const before = (await import("./vault")).vault;
  await before.enqueue(change);
  await before.saveSetting("training-v1:a", "draft");
  (files.get("kitchen.db") as DatabaseSync).exec(`PRAGMA user_version = ${version}`);
  vi.resetModules();
  written.busy = true;
  const { vault } = await import("./vault");
  await vault.outbox().catch(() => undefined);
  expect(await vault.outbox()).toMatchObject([change]);
  expect(await vault.setting("training-v1:a")).toBe("draft");
});

it("keeps a concurrent journal save through rollback and restart", async () => {
  const { vault } = await import("./vault");
  await vault.saveSetting("training-v1:a", "old");
  await vault.enqueue(change);
  let entered!: () => void;
  let resume!: () => void;
  const paused = new Promise<void>(resolve => { entered = resolve; });
  written.pause = () => new Promise<void>(resolve => { resume = resolve; entered(); });
  written.fail = "delete from outbox";
  const failed = expect(vault.commit(second, ["a"], [])).rejects.toThrow("disk full");
  await paused;
  const saved = vault.saveSetting("training-v1:a", "set");
  await new Promise(resolve => setTimeout(resolve, 0));
  resume();
  await Promise.all([saved, failed]);
  vi.resetModules();
  const reopened = (await import("./vault")).vault;
  expect(await reopened.setting("training-v1:a")).toBe("set");
  expect(await reopened.outbox()).toMatchObject([change]);
  expect(await reopened.snapshot()).toBeNull();
});

it("distinguishes a new vault from an unmarked journal or queue", async () => {
  const { vault, wipeVault } = await import("./vault");
  expect(await vault.isEmpty()).toBe(true);
  await vault.enqueue(change);
  expect(await vault.isEmpty()).toBe(false);
  await wipeVault();
  await vault.saveSetting("training-v1:a", "draft");
  expect(await vault.isEmpty()).toBe(false);
});
