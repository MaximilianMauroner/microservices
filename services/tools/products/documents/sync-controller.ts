import { classifySyncError } from "./sync-failure.js";
import type { EditorView } from "@tiptap/pm/view";
import { Step } from "@tiptap/pm/transform";
import { getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import type { SubmitSteps, SyncUpdate } from "./types.js";

export function receiveUpdate(view: EditorView, update: SyncUpdate): boolean {
  const startVersion = update.version - update.steps.length;
  const version = getVersion(view.state);
  if (startVersion > version) throw new Error("The document update has a gap.");
  const offset = Math.max(0, version - startVersion);
  if (offset >= update.steps.length) return false;
  const clientId = sendableSteps(view.state)?.clientID;
  const clientIds = update.clientIds.slice(offset);
  view.dispatch(receiveTransaction(view.state,
    update.steps.slice(offset).map((step) => Step.fromJSON(view.state.schema, step)), clientIds));
  return clientId !== undefined && clientIds.includes(String(clientId));
}

/** Shortest time between two reconnects, so a flapping connection cannot cause a request storm. */
const RECONNECT_INTERVAL_MS = 5000;

type SyncTransport = {
  /** With `wait`, the server holds the request until something changes. */
  pull: (version: number, signal: AbortSignal, wait: boolean) => Promise<SyncUpdate>;
  submit: (steps: SubmitSteps, signal: AbortSignal) => Promise<SyncUpdate>;
};

export function createSyncController(view: EditorView, transport: SyncTransport, callbacks: {
  update: (update: SyncUpdate) => void;
  error: (error: Error) => void;
  recovered: () => void;
}) {
  let stopped = false;
  let paused = false;
  let saving = false;
  let retryAt = 0;
  let failures = 0;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectedAt = -Infinity;
  let saveAbort: AbortController | undefined;
  let pollAbort: AbortController | undefined;
  let connected = false;
  let metadataVersion = getVersion(view.state);
  let pollGeneration = 0;

  const stop = () => {
    stopped = true;
    saveAbort?.abort();
    pollAbort?.abort();
    clearTimeout(saveTimer);
    clearTimeout(pollTimer);
    clearTimeout(reconnectTimer);
  };
  const fail = (caught: unknown) => {
    if (stopped) return;
    const error = caught instanceof Error ? caught : new Error("Synchronization failed.");
    if (error.name === "AbortError") return;
    callbacks.error(error);
    if (classifySyncError(error).kind !== "retryable") return stop();
    failures += 1;
    retryAt = Date.now() + Math.min(30_000, 500 * 2 ** Math.min(failures - 1, 6));
  };
  const accept = (update: SyncUpdate, from: "save" | "poll") => {
    if (stopped) return;
    const acknowledgedLocalSteps = receiveUpdate(view, update);
    // Presence and checkpoints can change without a new version. At the same version a late save answer may be older
    // than the last poll, and the next poll would not correct it, because the server compares with that poll.
    if (update.version > metadataVersion || (from === "poll" && update.version === metadataVersion)) {
      metadataVersion = update.version;
      callbacks.update(update);
    }
    if (acknowledgedLocalSteps || !sendableSteps(view.state)) {
      failures = 0;
      retryAt = 0;
      callbacks.recovered();
    }
  };
  const scheduleSave = () => {
    if (stopped || saving || saveTimer || !sendableSteps(view.state)) return;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      void save();
    }, Math.max(0, retryAt - Date.now()));
  };
  const save = async () => {
    const pending = sendableSteps(view.state);
    if (stopped || saving || !pending) return;
    saving = true;
    saveAbort = new AbortController();
    try {
      accept(await transport.submit({ version: pending.version, clientId: String(pending.clientID),
        steps: pending.steps.slice(0, 1000).map((step) => step.toJSON()) }, saveAbort.signal), "save");
    } catch (error) {
      fail(error);
    } finally {
      saving = false;
      scheduleSave();
    }
  };
  const poll = async () => {
    if (stopped || paused) return;
    const generation = pollGeneration;
    pollAbort = new AbortController();
    try {
      const update = await transport.pull(getVersion(view.state), pollAbort.signal, connected);
      if (generation !== pollGeneration) return;
      connected = true;
      accept(update, "poll");
      scheduleSave();
    } catch (error) {
      if (generation !== pollGeneration) return;
      connected = false;
      fail(error);
    }
    if (!stopped && !paused && generation === pollGeneration) pollTimer = setTimeout(() => void poll(), Math.max(50, retryAt - Date.now()));
  };
  const cancelPoll = () => { pollGeneration += 1; clearTimeout(pollTimer); pollAbort?.abort(); };
  const saveNow = () => {
    retryAt = 0;
    clearTimeout(saveTimer);
    saveTimer = undefined;
    scheduleSave();
  };
  const reconnect = () => {
    reconnectTimer = undefined;
    reconnectedAt = Date.now();
    failures = 0;
    // Requests from before the outage can hang on the dead connection. The server ignores a save it already
    // accepted, so sending it again is safe. An aborted save schedules its own successor.
    saveAbort?.abort();
    cancelPoll();
    saveNow();
    void poll();
  };
  void poll();
  scheduleSave();
  return {
    changed: scheduleSave,
    /** The network is back: stop waiting out the backoff. A hidden tab still saves, but does not poll. */
    online() {
      if (stopped || reconnectTimer) return;
      const delay = reconnectedAt + RECONNECT_INTERVAL_MS - Date.now();
      if (delay > 0) reconnectTimer = setTimeout(reconnect, delay);
      else reconnect();
    },
    pause() { paused = true; cancelPoll(); },
    /** Tries once right away. Unlike `online`, this keeps the backoff, because the server may be what failed. */
    resume() {
      if (!paused || stopped) return;
      paused = false;
      void poll();
      saveNow();
    },
    destroy: stop,
  };
}
