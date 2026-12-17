import { supportsCommandReceipt, type BodyshopAction, type FoodLibraryAction, type BodyshopAppSnapshot } from "@tools-platform/service/bodyshop-contract";
import { useSyncExternalStore } from "react";
import { Offline, SignedOut } from "../auth/session";
import { healthSync } from "../health/sync";
import { vault } from "../storage/vault";
import { bodyshopApi, NoAccess, Refused } from "../sync/api";

/**
 * `unknown` until the first answer. `no-access` when the account has no Bodyshop, so the app hides it.
 * Offline, the last day read stays on screen and changes wait for a connection.
 */
export type BodyStatus = "unknown" | "ready" | "loading" | "offline" | "no-access" | "failed";
export type BodyState = Readonly<{ snapshot: BodyshopAppSnapshot | null; status: BodyStatus; savedAwaitingRefresh?: boolean }>;
export type BodyResult = { ok: true; repeated: boolean; id?: string } | { ok: false; reason: "offline" | "refused" | "failed" | "cancelled"; message?: string };

const CACHE = "bodyshop";
const DENIED = "no-access";
let state: BodyState = { snapshot: null, status: "unknown" };
/** Goes up at each reset. An answer that arrives after a sign-out or an account change is dropped. */
let epoch = 0;
let readVersion = 0;
const listeners = new Set<() => void>();

function set(next: Partial<BodyState>) {
  state = { ...state, ...next };
  if (next.status === "ready" || next.snapshot === null) state = { snapshot: state.snapshot, status: state.status };
  if (next.snapshot) void vault.saveSetting(CACHE, JSON.stringify(next.snapshot));
  listeners.forEach((listener) => listener());
}

async function denyAccess() {
  epoch += 1;
  set({ snapshot: null, status: "no-access" });
  await vault.saveSetting(CACHE, DENIED);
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
    const cached = await vault.setting(CACHE);
    if (mine !== epoch) return;
    if (cached === DENIED) set({ snapshot: null, status: "no-access" });
    else if (cached) set({ snapshot: JSON.parse(cached) as BodyshopAppSnapshot });
    await bodyStore.refresh();
  },

  /** Reads `day`, or the shown day, or today. A signed-out error is left to the Kitchen sync, which owns the session. */
  async refresh(day = state.snapshot?.day, mode: "full" | "day" | "after-save" = "full") {
    const mine = epoch;
    const version = ++readVersion;
    if (state.status !== "no-access") set({ status: "loading" });
    try {
      if (mode !== "full" && day && state.snapshot) {
        const panel = await bodyshopApi.day(day);
        if (mine !== epoch || version !== readVersion) return;
        const snapshot = { ...state.snapshot, ...panel };
        if (mode === "day") return set({ snapshot, status: "ready" });
        set({ snapshot });
      }
      const snapshot = await bodyshopApi.today(day);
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
      const { result, snapshot } = await bodyshopApi.act(action, state.snapshot?.day, clientActionId);
      if (mine !== epoch) return { ok: false, reason: "cancelled" };
      if (snapshot) {
        readVersion += 1;
        set({ snapshot, status: "ready" });
      } else {
        set({ savedAwaitingRefresh: true });
        void bodyStore.refresh(state.snapshot?.day, "after-save");
      }
      void healthSync.sync();
      return { ok: true, repeated: Boolean(result.repeated), id: result.id };
    } catch (error) {
      if (mine !== epoch) return { ok: false, reason: "cancelled" };
      if (error instanceof Refused) return { ok: false, reason: "refused", message: error.message };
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
    set({ snapshot: null, status: "unknown" });
  },
};

export function useBody(): BodyState {
  return useSyncExternalStore(bodyStore.subscribe, bodyStore.getState);
}
