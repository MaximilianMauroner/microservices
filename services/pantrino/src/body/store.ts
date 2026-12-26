import { parseDay, workoutSession, type Workout, supportsCommandReceipt, type BodyshopAction, type FoodLibraryAction, type BodyshopAppSnapshot } from "@tools-platform/service/bodyshop-contract";
import { useSyncExternalStore } from "react";
import { Offline, SignedOut } from "../auth/session";
import { healthSync } from "../health/sync";
import { vault } from "../storage/vault";
import { bodyshopApi, NoAccess, Refused } from "../sync/api";
import type { Tagged } from "../sync/model";

/**
 * `unknown` until the first answer. `no-access` when the account has no Bodyshop, so the app hides it.
 * Offline, the last day read stays on screen and changes wait for a connection.
 */
export type BodyStatus = "unknown" | "ready" | "loading" | "offline" | "no-access" | "failed";
export type BodyState = Readonly<{ snapshot: Tagged<BodyshopAppSnapshot> | null; status: BodyStatus; savedAwaitingRefresh?: boolean }>;
export type BodyResult = { ok: true; repeated: boolean; id?: string } | { ok: false; reason: "offline" | "refused" | "failed" | "cancelled"; message?: string; currentWorkout?: Workout };

const CACHE = "bodyshop";
const DENIED = "no-access";
let state: BodyState = { snapshot: null, status: "unknown" };
/** Goes up at each reset. An answer that arrives after a sign-out or an account change is dropped. */
let epoch = 0;
let readVersion = 0;
let requestedDay: string | undefined;
function activeDay(): string | undefined {
  if (state.status === "loading") return requestedDay;
  const snapshot = state.snapshot;
  if (snapshot?.day === snapshot?.today) return undefined;
  return snapshot?.day;
}
const listeners = new Set<() => void>();
type Stored = Tagged<BodyshopAppSnapshot> | typeof DENIED | null;
/** What the vault should hold, and what it is known to hold. They differ after a failed save, so the next answer saves again, even an unchanged one. */
let wanted: Stored = null;
let stored: Stored = null;
let writing: Promise<void> = Promise.resolve();

/** One write at a time, and only the latest value, so a slow older write cannot end up on top of a newer one. */
function persist(value: NonNullable<Stored>): Promise<void> {
  wanted = value;
  const write = writing.then(async () => {
    if (wanted !== value || stored === value) return;
    stored = null;
    await vault.saveSetting(CACHE, value === DENIED ? DENIED : JSON.stringify(value));
    if (wanted === value) stored = value;
  });
  writing = write.catch(() => undefined);
  return write;
}

/** Shows a snapshot and stores it, unless the vault holds it already. */
function set(next: Partial<BodyState>) {
  state = { ...state, ...next };
  if (next.status === "ready" || next.snapshot === null) state = { snapshot: state.snapshot, status: state.status };
  if (next.snapshot) void persist(next.snapshot).catch(() => undefined);
  listeners.forEach((listener) => listener());
}

async function denyAccess() {
  epoch += 1;
  set({ snapshot: null, status: "no-access" });
  await persist(DENIED);
}

function failed(error: unknown): BodyStatus {
  if (error instanceof NoAccess) return "no-access";
  if (error instanceof Offline) return "offline";
  return "failed";
}

export const bodyStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
  getState: () => state,

  /** Shows the last day from the vault at once, then asks Tools for a fresh one. */
  async load() {
    const mine = epoch;
    const cached = await vault.setting(CACHE).catch(() => null);
    if (mine !== epoch) return;
    if (cached === DENIED) {
      set({ snapshot: null, status: "no-access" });
      wanted = stored = DENIED;
    }
    else if (cached) {
      try {
        const snapshot = JSON.parse(cached) as Tagged<BodyshopAppSnapshot>;
        if (parseDay(snapshot.day) === snapshot.day && parseDay(snapshot.today) === snapshot.today &&
          snapshot.targets && typeof snapshot.targets === "object" &&
          [snapshot.entries, snapshot.foods, snapshot.templates, snapshot.weights, snapshot.history].every(Array.isArray) &&
          snapshot.foods.every(food => typeof food?.name === "string" && food.nutrients) &&
          snapshot.templates.every(template => typeof template?.name === "string" && Array.isArray(template.parts)) &&
          snapshot.entries.every(entry => entry?.nutrients && typeof entry.food === "string") &&
          snapshot.history.every(row => Number.isFinite(row?.kg) && parseDay(row.day) === row.day) &&
          (!snapshot.trends || Array.isArray(snapshot.trends) && snapshot.trends.every(row => parseDay(row.day) === row.day)) &&
          (!snapshot.workouts || workoutSession.array().safeParse(snapshot.workouts).success)) {
          wanted = stored = snapshot;
          set({ snapshot });
        }
      } catch { /* A damaged cache must not prevent online recovery. */ }
    }
    await bodyStore.refresh();
  },

  /** Reads `day`, or the shown day, or today. A signed-out error is left to the Kitchen sync, which owns the session. */
  async refresh(day = activeDay(), mode: "full" | "day" | "after-save" = "full") {
    const mine = epoch;
    requestedDay = day;
    const version = ++readVersion;
    if (state.status !== "no-access") set({ status: "loading" });
    try {
      if (mode !== "full" && day && state.snapshot) {
        const panel = await bodyshopApi.day(day);
        if (mine !== epoch || version !== readVersion) return;
        // Two answers in one: no tag describes it, so the next full read downloads it.
        const snapshot = { ...state.snapshot, ...panel, tag: undefined };
        if (mode === "day" && !state.savedAwaitingRefresh) return set({ snapshot, status: "ready" });
        set({ snapshot });
      }
      const snapshot = await bodyshopApi.today(day, state.snapshot);
      if (mine === epoch && version === readVersion) set({ snapshot, status: "ready" });
    } catch (error) {
      if (mine !== epoch || version !== readVersion) return;
      if (error instanceof NoAccess) return denyAccess();
      if (state.status === "no-access") return;
      if (error instanceof SignedOut) return set({ status: "failed" });
      set({ status: failed(error) });
    }
  },

  /** Sends one change and shows the day Tools answers with. Nothing is queued: an offline change says so and stays in its form. */
  async act(action: BodyshopAction | FoodLibraryAction, mine = epoch, clientActionId?: string): Promise<BodyResult> {
    if (mine !== epoch) return { ok: false, reason: "cancelled" };
    try {
      const version = readVersion;
      const { result, snapshot } = await bodyshopApi.act(action, state.status === "loading" ? requestedDay : activeDay(), clientActionId);
      if (mine !== epoch) return { ok: false, reason: "cancelled" };
      if (snapshot && version === readVersion) {
        readVersion += 1;
        set({ snapshot, status: "ready" });
      } else {
        set({ savedAwaitingRefresh: true });
        const day = state.status === "loading" ? requestedDay : state.snapshot?.day;
        void bodyStore.refresh(day, snapshot ? "full" : "after-save");
      }
      void healthSync.sync();
      return { ok: true, repeated: Boolean(result.repeated), id: result.id };
    } catch (error) {
      if (mine !== epoch) return { ok: false, reason: "cancelled" };
      if (error instanceof Refused) return { ok: false, reason: "refused", message: error.message, currentWorkout: error.currentWorkout };
      const status = failed(error);
      if (status === "no-access") await denyAccess();
      return { ok: false, reason: status === "offline" ? "offline" : "failed" };
    }
  },

  actionSender(newId?: () => string) {
    const mine = epoch;
    // Only the open form holds retry identity. Never persist unsent diary data.
    const pending = new Map<string, string>();
    return async (action: BodyshopAction | FoodLibraryAction) => {
      if (!newId || !supportsCommandReceipt(action.type)) return bodyStore.act(action, mine);
      const key = JSON.stringify(action);
      const id = pending.get(key) ?? newId();
      pending.set(key, id);
      const result = await bodyStore.act(action, mine, id);
      if (result.ok || result.reason === "refused") pending.delete(key);
      return result;
    };
  },

  reset() {
    epoch += 1;
    wanted = stored = null;
    set({ snapshot: null, status: "unknown" });
  },
};

export function useBody(): BodyState {
  return useSyncExternalStore(bodyStore.subscribe, bodyStore.getState);
}
