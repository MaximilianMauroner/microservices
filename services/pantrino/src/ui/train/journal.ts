import type { Workout } from "@tools-platform/service/bodyshop-contract";
import type { Vault } from "../../storage/vault";
import { readJournal, type Draft, type Journal } from "./model";

type SendResult = { ok: true } | { ok: false; reason: string; message?: string };

export async function readTraining(local: boolean, devices: Record<"local" | "account", Pick<Vault, "setting" | "saveSetting">>) {
  const storage = local ? devices.local : devices.account;
  const owner = local ? "local" : await storage.setting("account");
  if (!owner) throw new Error("Missing training owner.");
  const key = `training-v1:${owner}`;
  return {
    saved: readJournal(await storage.setting(key)),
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
  async function drain(send: (workout: Workout) => Promise<SendResult>): Promise<SendResult> {
    while (!closed && state.history.length) {
      const first = state.history[0]!;
      const result = await send(first);
      if (!result.ok || closed) return result;
      await change(current => ({ ...current, history: current.history.filter(workout => workout.id !== first.id) }));
    }
    return { ok: true };
  }
  return {
    draft: (draft: Draft | null) => change(current => ({ ...current, draft })),
    finish: (workout: Workout) => change(current => {
      if (current.draft?.id !== workout.id) return current;
      return { draft: null, history: [...current.history, workout] };
    }),
    sync(send: (workout: Workout) => Promise<SendResult>) {
      uploading ??= drain(send).finally(() => { uploading = undefined; });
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
