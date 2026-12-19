import type { Workout } from "@tools-platform/service/bodyshop-contract";
import type { Vault } from "../../storage/vault";
import { readJournal, recoverJournal, type Draft, type Journal } from "./model";

type SendResult = { ok: true } | { ok: false; reason: string; message?: string };

export async function readTraining(local: boolean, devices: Record<"local" | "account", Pick<Vault, "setting" | "saveSetting">>) {
  const storage = local ? devices.local : devices.account;
  const owner = local ? "local" : await storage.setting("account");
  if (!owner) throw new Error("Missing training owner.");
  const key = `training-v1:${owner}`;
  const raw = await storage.setting(key);
  let saved: Journal;
  let damaged = false;
  try { saved = readJournal(raw); }
  catch {
    damaged = true;
    saved = recoverJournal(raw!);
  }
  return {
    saved, damaged,
    recover: async () => {
      if (!damaged || !raw) return;
      await storage.saveSetting(`${key}:backup:${Date.now()}`, raw);
      await storage.saveSetting(key, JSON.stringify(saved));
    },
    save: (journal: Journal) => storage.saveSetting(key, JSON.stringify(journal)),
    canUpload: !local,
  };
}

export function openJournal(initial: Journal, save: (journal: Journal) => Promise<void>, changed: (journal: Journal) => void) {
  let state = initial;
  let closed = false;
  let writing = Promise.resolve();
  let uploading: Promise<SendResult> | undefined;
  function change(edit: (journal: Journal) => Journal) {
    const next = writing.then(async () => {
      if (closed) throw new Error("Training journal closed.");
      const result = edit(state);
      await save(result);
      state = result;
      if (!closed) changed(result);
    });
    writing = next.catch(() => undefined);
    return next;
  }
  async function drain(send: (workout: Workout, original?: Workout) => Promise<SendResult>): Promise<SendResult> {
    const skipped = new Set<string>();
    let failure: SendResult | undefined;
    while (!closed) {
      const first = state.history.find(workout => !skipped.has(workout.id));
      if (!first) break;
      const result = await send(first, state.originals?.find(row => row.id === first.id));
      if (closed) return result;
      if (!result.ok) {
        if (result.reason !== "refused") return result;
        skipped.add(first.id);
        failure ??= result;
        continue;
      }
      await change(current => ({
        ...current, history: current.history.filter(workout => workout.id !== first.id),
        originals: current.originals?.filter(row => row.id !== first.id),
      }));
    }
    return failure ?? { ok: true };
  }
  return {
    correct: (workout: Workout, pending = false) => change(current => {
      if (uploading || !current.history.some(one => one.id === workout.id)) throw new Error("Workout changed");
      const original = current.history.find(row => row.id === workout.id)!;
      const originals = pending && !current.originals?.some(row => row.id === workout.id)
        ? [...(current.originals ?? []), original] : current.originals;
      return { ...current, originals, history: current.history.map(one => one.id === workout.id ? workout : one) };
    }),
    resolve: (remote: Workout, keepDevice: boolean) => change(current => {
      if (uploading || !current.history.some(row => row.id === remote.id)) throw new Error("Workout changed");
      const originals = (current.originals ?? []).filter(row => row.id !== remote.id);
      if (keepDevice) originals.push(remote);
      return { ...current, originals, history: current.history.map(row =>
        row.id === remote.id ? { ...remote, sets: keepDevice ? row.sets : remote.sets } : row) };
    }),
    draft: (draft: Draft | null) => change(current => ({ ...current, draft })),
    finish: (workout: Workout) => change(current => {
      if (current.draft?.id !== workout.id) return current;
      return { ...current, draft: null, history: [...current.history, workout] };
    }),
    sync(send: (workout: Workout, original?: Workout) => Promise<SendResult>) {
      uploading ??= writing.then(() => drain(send)).finally(() => { uploading = undefined; });
      return uploading;
    },
    close() { closed = true; },
  };
}

export function visibleWorkouts(history: readonly Workout[], pending: readonly Workout[]) {
  const workouts = new Map(history.map(workout => [workout.id, workout]));
  for (const workout of pending) workouts.set(workout.id, workout);
  return [...workouts.values()];
}
