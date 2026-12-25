import type { AppActionResult } from "@tools-platform/service/kitchen-contract";
import { BlockedChange, pushChanges } from "./batch";
import type { KitchenApi } from "./api";
import type { KitchenSync, OutboxItem, QueuedAction, RefusedPortion, SyncNotice, SyncStatus, Tagged } from "./model";
import type { Vault } from "../storage/vault";

/** What the screens read: the server snapshot with the unconfirmed changes applied on top. */
export type SyncState = Readonly<{
  mode: "inactive" | "account" | "local";
  view: KitchenSync | null;
  pending: number;
  notices: readonly SyncNotice[];
  status: SyncStatus;
  signedOut: boolean;
}>;

type Deps = Readonly<{
  vault: Pick<Vault, "snapshot" | "outbox" | "enqueue" | "repair" | "commit" | "notices" | "dismiss">;
  api: KitchenApi;
  project: (snapshot: KitchenSync, outbox: readonly OutboxItem[]) => KitchenSync;
  newId: () => string;
  isSignedOut: (error: unknown) => boolean;
  isOffline: (error: unknown) => boolean;
  now?: () => Date;
  diaryChanged?: () => void;
}>;

/** A change waits this long for the next one, so a run of taps goes to the server in one sync. */
const SETTLE_MS = 1000;

/** The longest a change waits while taps keep coming. */
const MAX_WAIT_MS = 5000;

export const INITIAL: SyncState = { mode: "inactive", view: null, pending: 0, notices: [], status: { kind: "idle", syncedAt: null }, signedOut: false };

/**
 * Keeps the local copy and the server in step. A sync sends the outbox in order, then replaces the snapshot.
 * The sent changes leave the outbox only together with a snapshot that contains them; until then they are sent
 * again, and the server answers a repeat with its first outcome.
 * When the server still has the stored snapshot, the snapshot stays and only the answered changes are settled.
 * Only one sync runs at a time; a request during a sync runs one more sync after it.
 * A change asks for a sync once the taps settle, so a run of changes costs one sync and not one per change.
 *
 * The engine serves one signed-in account at a time. `load` starts it for the stored account and `stop` ends it.
 * Each start is a new epoch. Work from an earlier epoch never sends, stores, or shows anything, so one account's
 * kitchens and changes cannot reach another account.
 */
export function createSyncEngine({ vault, api, project, newId, isSignedOut, isOffline, diaryChanged, now = () => new Date() }: Deps) {
  let state: SyncState = INITIAL;
  let snapshot: Tagged<KitchenSync> | null = null;
  let outbox: OutboxItem[] = [];
  // Keep the retry shortcut only for this account session. Never copy notes into a notice.
  const portions = new Map<string, RefusedPortion>();
  const storing = new Set<string>();
  let writes: Promise<unknown> = Promise.resolve();
  let syncedAt: string | null = null;
  let running: { epoch: number; done: Promise<void> } | undefined;
  let again = false;
  let epoch = 0;
  let stopped = true;
  let settle: { timer: ReturnType<typeof setTimeout>; since: number } | undefined;
  const listeners = new Set<() => void>();

  function publish(patch: Partial<SyncState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  /**
   * Reads the outbox again. A change missing from the vault stays only if its write had not ended when the read began,
   * or it came later. Any other missing change was answered by the server or rolled back, so it leaves the screen.
   */
  async function reload(mine: number, patch: Partial<SyncState> = {}, answered: ReadonlySet<string> = new Set()) {
    const before = new Set(outbox.map((item) => item.clientActionId));
    const inFlight = new Set(storing);
    const [stored, notices] = await Promise.all([vault.outbox(), vault.notices()]);
    if (mine !== epoch) return;
    const known = new Set(stored.map((item) => item.clientActionId));
    const last = stored.at(-1)?.seq ?? 0;
    const local = outbox.filter(({ clientActionId: id }) => !known.has(id) && !answered.has(id) && (inFlight.has(id) || !before.has(id)));
    outbox = [...stored, ...local.map((item, index) => ({ ...item, seq: last + index + 1 }))];
    const refusals = notices.map(notice => {
      const portion = portions.get(notice.clientActionId);
      return portion ? { ...notice, portion } : notice;
    });
    publish({ ...patch, view: snapshot && project(snapshot, outbox), pending: outbox.length, notices: [...refusals, ...state.notices.filter((one) => "unsaved" in one)] });
  }

  function cancelSettle() {
    if (settle) clearTimeout(settle.timer);
    settle = undefined;
  }

  function syncWhenSettled() {
    if (running?.epoch === epoch) {
      again = true;
      return;
    }
    const since = settle?.since ?? Date.now();
    cancelSettle();
    const timer = setTimeout(() => { settle = undefined; void engine.sync(); }, Math.max(0, Math.min(SETTLE_MS, since + MAX_WAIT_MS - Date.now())));
    settle = { timer, since };
  }

  async function once(mine: number) {
    publish({ status: { kind: "syncing" } });
    try {
      await writes.catch(() => undefined);
      const sending = await vault.outbox();
      const results = await pushChanges(sending, api.push, () => mine === epoch);
      if (mine !== epoch) return;
      const fresh = await api.pull(snapshot);
      if (mine !== epoch) return;
      const unchanged = fresh === snapshot;
      const committed = writes.catch(() => undefined).then(() => unchanged && !results.length ? undefined : vault.commit(unchanged ? null : fresh, results.map((one) => one.clientActionId), results.filter(isRejected).map(({ clientActionId, message }) => ({ clientActionId, message }))));
      writes = committed;
      await committed;
      if (mine !== epoch) return;
      const rejected = new Set(results.filter(isRejected).map(result => result.clientActionId));
      for (const { clientActionId, action, kitchenId } of sending) {
        if (action.type === "batch.log" && rejected.has(clientActionId)) {
          portions.set(clientActionId, { kitchenId, id: action.id, day: action.day, meal: action.meal });
        }
      }
      const applied = new Set(results.filter((result) => result.status === "applied").map((result) => result.clientActionId));
      if (sending.some((item) => applied.has(item.clientActionId) && (item.action.type === "batch.log" || item.action.type === "batch.correctDiary"))) diaryChanged?.();
      snapshot = fresh;
      syncedAt = now().toISOString();
      await reload(mine, { status: { kind: "idle", syncedAt }, signedOut: false }, new Set(results.map((one) => one.clientActionId)));
    } catch (error) {
      if (mine !== epoch) return;
      if (isSignedOut(error)) publish({ status: { kind: "idle", syncedAt }, signedOut: true });
      else if (isOffline(error)) publish({ status: { kind: "offline", syncedAt } });
      else if (error instanceof BlockedChange) {
        const item = error.item;
        const repair = async (instructions: string | null) => {
          if (mine !== epoch || state.status.kind !== "failed" || state.status.blocked?.item !== item) return;
          if (instructions !== null && item.action.type !== "recipe.save") return;
          const replacement = instructions === null ? null : { id: newId(), action: { ...item.action, instructions } };
          publish({ status: { kind: "syncing" } });
          const write = writes.catch(() => undefined).then(() => vault.repair(item.clientActionId, replacement));
          writes = write;
          try {
            await write;
            if (mine !== epoch) return;
            await reload(mine);
            if (mine === epoch) await engine.sync();
          } catch {
            if (mine === epoch) publish({ status: { kind: "failed", message: "Could not update the queue. Retry sync." } });
          }
        };
        publish({ status: { kind: "failed", message: error.message, blocked: { item, repair } } });
      }
      else publish({ status: { kind: "failed", message: error instanceof Error ? error.message : String(error) } });
    }
  }

  const engine = {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** Starts the engine for the stored account and shows what is on the phone at once, before the first sync answers. */
    async load() {
      epoch += 1;
      stopped = false;
      const mine = epoch;
      const saved = await vault.snapshot();
      if (mine !== epoch) return;
      snapshot = saved;
      outbox = [];
      await reload(mine, { mode: "account" });
    },
    sync(): Promise<void> {
      if (stopped) return Promise.resolve();
      cancelSettle();
      if (running?.epoch === epoch) {
        again = true;
        return running.done;
      }
      const mine = epoch;
      const done = (async () => {
        do {
          again = false;
          await once(mine);
        } while (again && !(state.status.kind === "failed" && state.status.blocked) && !state.signedOut && mine === epoch);
      })().finally(() => { if (running?.epoch === mine) running = undefined; });
      running = { epoch: mine, done };
      return done;
    },
    /** Ends the engine before sign-in or sign-out changes the vault. Waits for a vault write that already started. */
    async stop() {
      epoch += 1;
      stopped = true;
      again = false;
      cancelSettle();
      snapshot = null;
      outbox = [];
      storing.clear();
      portions.clear();
      syncedAt = null;
      await writes.catch(() => undefined);
      state = INITIAL;
      for (const listener of listeners) listener();
    },
    /**
     * Queues a change and shows it at once: the change goes on top of the current view, so the screen does not wait for
     * the vault or replay the whole outbox. Vault writes and commits run one at a time, in order. If the write fails, the
     * change leaves the screen and an unsaved notice says so.
     */
    async change(kitchenId: string, action: QueuedAction) {
      if (stopped) return;
      const mine = epoch;
      const item: OutboxItem = { seq: (outbox.at(-1)?.seq ?? 0) + 1, clientActionId: ("operationId" in action && action.operationId) || newId(), kitchenId, queuedAt: now().toISOString(), action: withCreateId(action, newId) };
      outbox = [...outbox, item];
      storing.add(item.clientActionId);
      publish({ view: state.view && project(state.view, [item]), pending: outbox.length });
      const { seq: _, ...stored } = item;
      const written = writes.catch(() => undefined).then(() => vault.enqueue(stored));
      writes = written;
      try {
        await written;
      } catch {
        storing.delete(item.clientActionId);
        if (mine !== epoch) return;
        outbox = outbox.filter((one) => one.clientActionId !== item.clientActionId);
        publish({ view: snapshot && project(snapshot, outbox), pending: outbox.length, notices: [...state.notices, { clientActionId: item.clientActionId, unsaved: true }] });
        return;
      }
      storing.delete(item.clientActionId);
      if (mine !== epoch) return;
      syncWhenSettled();
    },
    async dismiss(clientActionId: string) {
      if (stopped) return;
      const mine = epoch;
      if (!state.notices.some((one) => one.clientActionId === clientActionId && "unsaved" in one)) await vault.dismiss(clientActionId);
      if (mine !== epoch) return;
      portions.delete(clientActionId);
      publish({ notices: state.notices.filter((one) => one.clientActionId !== clientActionId) });
    }
  };
  return engine;
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;

/** A new item gets its ID on the phone, so later offline changes can name it and the server keeps the same ID. */
export function withCreateId(action: QueuedAction, newId: () => string): QueuedAction {
  if (action.type === "plan.cook") return action.leftover && !action.leftover.createId ? { ...action, leftover: { ...action.leftover, createId: newId() } } : action;
  const creates = action.type === "plan.add" || action.type === "leftover.add" || action.type === "extra.add"
    || ((action.type === "ingredient.save" || action.type === "recipe.save") && !action.id);
  return creates && !action.createId ? { ...action, createId: newId() } as QueuedAction : action;
}

function isRejected(result: AppActionResult): result is AppActionResult & { status: "rejected"; message: string } {
  return result.status === "rejected";
}
