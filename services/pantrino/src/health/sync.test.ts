import type { HealthFeed } from "@tools-platform/service/bodyshop-contract";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { healthSync } from "./sync";

const mocks = vi.hoisted(() => ({
  storage: new Map<string, string>(),
  feed: vi.fn(),
  importWeight: vi.fn(),
  importCheckIns: vi.fn(),
  stepCount: vi.fn(),
  sleepSessions: vi.fn(),
  request: vi.fn(),
  upsertNutrition: vi.fn(),
  deleteNutrition: vi.fn(),
  weightChanges: vi.fn(),
  weights: vi.fn(),
  permissions: vi.fn(),
}));

vi.mock("../storage/vault", () => ({ vault: {
  setting: async (key: string) => mocks.storage.get(key) ?? null,
  saveSetting: async (key: string, value: string) => { mocks.storage.set(key, value); },
} }));
vi.mock("../sync/api", () => ({ bodyshopApi: { healthFeed: mocks.feed, importWeight: mocks.importWeight, importHealthCheckIns: mocks.importCheckIns } }));
vi.mock("./adapter", () => ({ healthAdapter: {
  availability: async () => "available",
  permissions: mocks.permissions,
  request: mocks.request,
  stepCount: mocks.stepCount,
  sleepSessions: mocks.sleepSessions,
  weights: mocks.weights,
  weightChanges: mocks.weightChanges,
  upsertNutrition: mocks.upsertNutrition,
  deleteNutrition: mocks.deleteNutrition,
} }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.storage.clear();
  mocks.storage.set("account", "owner");
  mocks.permissions.mockResolvedValue(["weight", "nutrition"]);
  mocks.request.mockResolvedValue(true);
});

afterEach(() => healthSync.clearSession());

const nutrition = { baseline: "4", after: "4", namespace: "owner" };
const changes: HealthFeed = {
  kind: "changes", dayStartHour: 4, changes: [
    { cursor: "5", id: "food", revision: 1, food: {
      food: "Apple", day: "2026-10-25", time: null, meal: "Snack",
      nutrients: { kcal: 52, protein: null, carbs: 14, fat: null, fiber: null },
    } },
    { cursor: "6", id: "food", revision: 2, food: null },
  ],
};

const saved = () => JSON.parse(mocks.storage.get("health-connect:owner") ?? "{}");

it("retries only the unfinished nutrition operation and commits the cursor after deletion", async () => {
  mocks.storage.set("health-connect:owner", JSON.stringify({ nutrition }));
  mocks.feed.mockResolvedValueOnce(changes).mockResolvedValue({ kind: "changes", dayStartHour: 4, changes: [] });
  mocks.deleteNutrition.mockRejectedValueOnce(new Error("interrupted")).mockResolvedValue(undefined);
  await healthSync.connectSession(() => undefined);
  await vi.waitFor(() => expect(healthSync.snapshot().status).toBe("failed"));
  expect(saved().nutrition).toEqual({
    ...nutrition, pending: { cursor: "6", operations: [{ delete: "bodyshop:owner:food" }] },
  });
  await healthSync.sync();
  expect(mocks.upsertNutrition).toHaveBeenCalledTimes(1);
  expect(mocks.deleteNutrition).toHaveBeenCalledTimes(2);
  expect(saved().nutrition.after).toBe("6");
});

it("retains the weight token if the backend cannot apply a deletion", async () => {
  const weight = { since: "2026-10-26T00:00:00.000Z", token: "old" };
  mocks.storage.set("health-connect:owner", JSON.stringify({ weight }));
  mocks.weightChanges.mockResolvedValue({ changes: [{ type: "delete", externalId: "a" }], token: "new", more: false, expired: false });
  mocks.importWeight.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  await healthSync.connectSession(() => undefined);
  await vi.waitFor(() => expect(healthSync.snapshot().status).toBe("failed"));
  expect(saved().weight.token).toBe("old");
  await healthSync.sync();
  expect(saved().weight.token).toBe("new");
});

it("stops stale feed operations on account changes and requires new consent", async () => {
  mocks.storage.set("health-connect:owner", JSON.stringify({ nutrition }));
  let givePage!: (feed: HealthFeed) => void;
  mocks.feed.mockImplementation(() => new Promise<HealthFeed>((resolve) => { givePage = resolve; }));
  await healthSync.connectSession(() => undefined);
  await vi.waitFor(() => expect(mocks.feed).toHaveBeenCalled());
  healthSync.clearSession();
  mocks.storage.set("account", "another-owner");
  await healthSync.connectSession(() => undefined);
  givePage(changes);
  await vi.waitFor(() => expect(mocks.permissions).toHaveBeenCalledTimes(2));
  expect(mocks.upsertNutrition).not.toHaveBeenCalled();
  expect(healthSync.snapshot().preferences).toEqual({});
});

it("leaves pending nutrition untouched when write permission is revoked", async () => {
  mocks.storage.set("health-connect:owner", JSON.stringify({ nutrition }));
  mocks.permissions.mockResolvedValue(["weight"]);
  await healthSync.connectSession(() => undefined);
  await vi.waitFor(() => expect(healthSync.snapshot().status).toBe("permission-required"));
  expect(mocks.feed).not.toHaveBeenCalled();
  expect(saved().nutrition).toEqual(nutrition);
});

it("resumes the same changes stream after a history import is interrupted", async () => {
  const weight = { since: "2026-10-26T00:00:00.000Z" };
  mocks.storage.set("health-connect:owner", JSON.stringify({ weight }));
  const first = { changes: [], token: "before-history", more: true, expired: false };
  const deletion = { type: "delete", externalId: "deleted-during-scan" };
  mocks.weightChanges.mockResolvedValueOnce(first).mockResolvedValue({
    changes: [deletion], token: "after-deletion", more: false, expired: false,
  });
  mocks.weights.mockRejectedValueOnce(new Error("interrupted")).mockResolvedValue({ changes: [] });
  await healthSync.connectSession(() => undefined);
  await vi.waitFor(() => expect(healthSync.snapshot().status).toBe("failed"));
  expect(saved().weight).toEqual({ ...weight, bootstrap: first });
  await healthSync.sync();
  expect(mocks.weightChanges.mock.calls).toEqual([[undefined, weight.since], ["before-history", weight.since]]);
  expect(mocks.importWeight).toHaveBeenCalledWith([deletion], expect.any(AbortSignal));
  expect(saved().weight).toEqual({ ...weight, token: "after-deletion" });
});

it("keeps steps disabled and explains when the backend needs an update", async () => {
  mocks.feed.mockResolvedValue({ kind: "baseline", cursor: "0", namespace: "owner" });
  await healthSync.connectSession(() => undefined);
  await healthSync.setEnabled("steps", true);
  expect(healthSync.snapshot().status).toBe("server-update-required");
  expect(healthSync.snapshot().preferences.steps).toBeUndefined();
  expect(mocks.request).not.toHaveBeenCalled();
});

it("reads and imports only the opted-in check-in metric", async () => {
  mocks.permissions.mockResolvedValue(["steps", "sleep"]);
  mocks.feed.mockResolvedValue({ kind: "baseline", cursor: "0", namespace: "owner", checkIns: true });
  mocks.stepCount.mockResolvedValue(undefined).mockResolvedValueOnce(7800);
  await healthSync.connectSession(() => undefined);
  await healthSync.setEnabled("steps", true);
  await vi.waitFor(() => expect(saved().lastSync).toBeDefined());
  expect(mocks.sleepSessions).not.toHaveBeenCalled();
  expect(mocks.importCheckIns).toHaveBeenCalledWith([{ day: expect.any(String), steps: 7800 }], expect.any(AbortSignal));
});

it("reads the diary once after importing weight, steps, and sleep", async () => {
  mocks.permissions.mockResolvedValue(["weight", "steps", "sleep"]);
  mocks.storage.set("health-connect:owner", JSON.stringify({ weight: { since: "2026-10-26T00:00:00.000Z", token: "old" }, steps: true, sleep: true }));
  mocks.weightChanges.mockResolvedValue({ changes: [], token: "new", more: false, expired: false });
  mocks.stepCount.mockResolvedValue(7800);
  mocks.sleepSessions.mockResolvedValue({ sessions: [] });
  const afterImport = vi.fn(() => expect(mocks.importCheckIns).toHaveBeenCalled());
  await healthSync.connectSession(afterImport);
  await vi.waitFor(() => expect(saved().lastSync).toBeDefined());
  expect(afterImport).toHaveBeenCalledOnce();
});

it("reads the diary when only the first part of an import reached Tools, but not when nothing did", async () => {
  mocks.storage.set("health-connect:owner", JSON.stringify({ steps: true }));
  mocks.permissions.mockResolvedValue(["steps"]);
  mocks.stepCount.mockResolvedValue(1000);
  mocks.importCheckIns.mockResolvedValueOnce(undefined).mockRejectedValue(new Error("offline"));
  const afterImport = vi.fn();
  await healthSync.connectSession(afterImport);
  await vi.waitFor(() => expect(healthSync.snapshot().status).toBe("failed"));
  expect(mocks.importCheckIns).toHaveBeenCalledTimes(2);
  expect(afterImport).toHaveBeenCalledOnce();
  await healthSync.sync();
  expect(healthSync.snapshot().status).toBe("failed");
  expect(afterImport).toHaveBeenCalledOnce();
});

it("reconciles an expired token only inside the readable weight history", async () => {
  const now = Date.now();
  const reading = (externalId: string, days: number) => ({
    type: "upsert", weight: { provider: "health-connect", externalId, measuredAt: new Date(now - days * 86_400_000).toISOString(),
      kg: 70, modifiedAt: new Date(now).toISOString(), offsetSeconds: null, sourceApp: "scale" },
  });
  const kept = reading("kept", 1);
  const old = reading("older", 45);
  const removed = reading("removed", 2);
  const weight = { since: new Date(now - 60 * 86_400_000).toISOString() };
  mocks.storage.set("health-connect:owner", JSON.stringify({ weight }));
  const page = { changes: [], token: "first", more: false, expired: false };
  mocks.weightChanges.mockResolvedValue(page);
  mocks.weights.mockResolvedValueOnce({ changes: [old, kept, removed] });
  await healthSync.connectSession(() => undefined);
  await vi.waitFor(() => expect(saved().weight.token).toBe("first"));
  healthSync.clearSession();
  mocks.importWeight.mockClear();
  mocks.weightChanges.mockResolvedValueOnce({ ...page, expired: true }).mockResolvedValue({ ...page, token: "fresh" });
  mocks.weights.mockResolvedValueOnce({ changes: [], next: "second" }).mockResolvedValueOnce({ changes: [kept] });
  await healthSync.connectSession(() => undefined);
  await vi.waitFor(() => expect(saved().weight.token).toBe("fresh"));
  const sent = mocks.importWeight.mock.calls.flatMap(([changes]) => changes);
  expect(sent.filter(change => change.type === "delete")).toEqual([{ type: "delete", externalId: "removed", provider: "health-connect" }]);
  expect(saved().weight.historyGap).toBe(true);
});

it("does not infer deletions from a failed history page or lost permission", async () => {
  const weight = { since: new Date(Date.now() - 7 * 86_400_000).toISOString(), token: "expired",
    imported: [["a", new Date(Date.now() - 86_400_000).toISOString()]] };
  mocks.storage.set("health-connect:owner", JSON.stringify({ weight }));
  const page = { changes: [], token: "fresh", more: false, expired: false };
  mocks.weightChanges.mockResolvedValueOnce({ ...page, expired: true }).mockResolvedValue(page);
  mocks.weights.mockResolvedValueOnce({ changes: [], next: "second" }).mockRejectedValueOnce(new Error("interrupted"));
  await healthSync.connectSession(() => undefined);
  await vi.waitFor(() => expect(healthSync.snapshot().status).toBe("failed"));
  expect(saved().weight.imported).toEqual(weight.imported);
  expect(mocks.importWeight).not.toHaveBeenCalled();
  mocks.weights.mockResolvedValue({ changes: [] });
  mocks.permissions.mockResolvedValueOnce(["weight"]).mockResolvedValue([]);
  await healthSync.sync();
  expect(mocks.importWeight).not.toHaveBeenCalled();
  expect(saved().weight.token).toBeUndefined();
});

it("flags a legacy token gap without guessing which records were deleted", async () => {
  const weight = { since: "2026-10-26T00:00:00.000Z", token: "expired" };
  mocks.storage.set("health-connect:owner", JSON.stringify({ weight }));
  const page = { changes: [], token: "fresh", more: false, expired: false };
  mocks.weightChanges.mockResolvedValueOnce({ ...page, expired: true }).mockResolvedValue(page);
  mocks.weights.mockResolvedValue({ changes: [] });
  await healthSync.connectSession(() => undefined);
  await vi.waitFor(() => expect(saved().weight.token).toBe("fresh"));
  expect(saved().weight.historyGap).toBe(true);
  expect(mocks.importWeight).not.toHaveBeenCalled();
});
