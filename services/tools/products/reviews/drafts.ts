import type { ReviewAnswer, ReviewRound, SavedAnswers } from "./domain.js";

/** The note about the whole round is a draft like the answers. An item id never starts with a colon. */
export const NOTE = ":note";

export const EMPTY: ReviewAnswer = { picks: [], comment: "" };

/** An answer, `null` for none that is saved, or the text of the note. */
export type Draft = ReviewAnswer | string | null;
export type SaveDraft = (roundId: string, key: string, draft: Draft, bases: readonly Draft[]) => Promise<Readonly<{ saved: Draft; conflict?: undefined }> | Readonly<{ conflict: SavedAnswers }>>;

/** Lost replies that a save still accounts for. Without the older ones, the worst case is a question which version counts. */
const MAX_LOST = 15;

/** What Max wrote and the server does not have yet, by round. It outlives the page of the round, so leaving never loses it. */
const unsaved = new Map<string, ReviewDrafts>();
function warn(event: BeforeUnloadEvent) {
  if (!unsaved.size) return;
  for (const drafts of unsaved.values()) drafts.saveNow();
  event.preventDefault();
}

/** Sends what is still unsaved, so that a page which loads next does not show older answers. A failed save shows on its own round. */
export async function saveAllDrafts(): Promise<void> {
  await Promise.allSettled([...unsaved.values()].map((drafts) => drafts.flush()));
}

/** The drafts for a page that shows `round`. What an earlier page of this tab could not save is still in them. */
export function draftsOf(round: ReviewRound, save: SaveDraft): ReviewDrafts {
  // Once it was sent, nothing can be saved any more, and the page shows what was sent.
  if (round.state !== "open") unsaved.delete(round.id);
  const kept = unsaved.get(round.id);
  kept?.reload(round);
  return kept ?? new ReviewDrafts(round, save);
}

/**
 * Saves the drafts of one round one at a time and in order, so a slow save never overwrites a newer answer.
 * Each save names the answers that it may replace. When another tab or device has saved a different one, both stay until Max chooses.
 */
export class ReviewDrafts {
  /** Every draft that can be the saved one: the last one the server confirmed, then those whose reply never came. */
  readonly #bases = new Map<string, readonly Draft[]>();
  readonly #waiting = new Map<string, Draft>();
  readonly #roundId: string;
  readonly #save: SaveDraft;
  readonly #listeners = new Set<() => void>();
  #running: Promise<void> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #state: Readonly<{ failed: boolean; /** The saved versions that differ from what Max wrote here. */ conflicts: ReadonlyMap<string, Draft> }> = { failed: false, conflicts: new Map() };

  constructor(round: ReviewRound, save: SaveDraft) {
    this.#roundId = round.id;
    this.#save = save;
    this.reload(round);
  }

  /** Starts from a newly loaded round. A draft that is not saved yet keeps the answer it was based on, so a newer one still shows as a conflict. */
  reload(round: ReviewRound) {
    for (const [key, saved] of [[NOTE, round.note] as const, ...round.items.map((item) => [item.id, item.answer ?? null] as const)]) if (!this.#waiting.has(key)) this.#bases.set(key, [saved]);
  }

  /** What Max wrote and the server does not have yet. */
  get unsaved(): ReadonlyMap<string, Draft> { return this.#waiting; }

  readonly state = () => this.#state;
  readonly subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  #set(state: Partial<ReturnType<typeof this.state>>) { this.#state = { ...this.#state, ...state }; for (const listener of this.#listeners) listener(); }

  save(key: string, draft: Draft, delay: number) {
    this.#waiting.set(key, draft);
    this.#keep();
    clearTimeout(this.#timer);
    if (delay) this.#timer = setTimeout(this.saveNow, delay); else this.saveNow();
  }

  readonly saveNow = () => { if (this.#waiting.size) this.flush().catch(() => undefined); };

  /** Resolves once everything is saved. */
  flush(): Promise<void> {
    clearTimeout(this.#timer);
    this.#running ??= this.#drain().then(() => { if (this.#state.failed) this.#set({ failed: false }); }, (error: unknown) => { this.#set({ failed: true }); throw error; }).finally(() => { this.#running = undefined; this.#keep(); });
    return this.#running.then(() => { if (this.#state.conflicts.size) throw new Error("You also changed this review in another tab or on another device. Choose which version counts first."); });
  }

  async #drain() {
    for (let key = this.#next(); key !== undefined; key = this.#next()) {
      const draft = this.#waiting.get(key)!, bases = this.#bases.get(key) ?? [null];
      this.#waiting.delete(key);
      let result;
      try { result = await this.#save(this.#roundId, key, draft, bases); }
      catch (error) {
        // It can be saved although the reply was lost, so the next save may also replace this one.
        this.#bases.set(key, [bases[0]!, ...bases.slice(1).filter((base) => base !== draft), draft].filter((_, index, all) => !index || index >= all.length - MAX_LOST));
        if (!this.#waiting.has(key)) this.#waiting.set(key, draft);
        throw error;
      }
      if (result.conflict) this.conflict(result.conflict, { [key]: draft });
      else this.#bases.set(key, [result.saved]);
    }
  }

  #next() { return [...this.#waiting.keys()].find((key) => !this.#state.conflicts.has(key)); }

  /** Keeps both versions. `shown` holds what this page has, unless Max wrote more since. */
  conflict({ answers, note }: SavedAnswers, shown: Readonly<Record<string, Draft>>) {
    const saved: [string, Draft][] = [...Object.entries(answers), ...(note === undefined ? [] : [[NOTE, note] as [string, Draft]])];
    for (const [key] of saved) if (!this.#waiting.has(key)) this.#waiting.set(key, shown[key] ?? (key === NOTE ? "" : EMPTY));
    this.#keep();
    this.#set({ conflicts: new Map([...this.#state.conflicts, ...saved]) });
  }

  /** Max chose a version. Keeping this page's one replaces the saved one that he saw, and no newer one. */
  choose(key: string, version: "here" | "saved") {
    this.#bases.set(key, [this.#state.conflicts.get(key) ?? null]);
    if (version === "saved") this.#waiting.delete(key);
    this.#set({ conflicts: new Map([...this.#state.conflicts].filter(([other]) => other !== key)) });
    this.#keep();
    this.saveNow();
  }

  #keep() {
    if (this.#waiting.size || this.#running) unsaved.set(this.#roundId, this); else if (unsaved.get(this.#roundId) === this) unsaved.delete(this.#roundId);
    if (typeof window === "undefined") return;
    if (unsaved.size) window.addEventListener("beforeunload", warn); else window.removeEventListener("beforeunload", warn);
  }
}
