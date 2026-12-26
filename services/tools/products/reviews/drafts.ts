import { hasAnswer, NOTE, sameDraft, type Draft, type DraftWrite, type ReviewAnswer, type ReviewItem, type ReviewRound, type SavedDraft, type SavedDrafts } from "./domain.js";

export const EMPTY: ReviewAnswer = { picks: [], comment: "" };

/** What the server says to a save. Without a reply, nobody knows whether it was saved. `refused` means that it was not. */
export type SaveReply = Readonly<{ saved: SavedDraft }> | Readonly<{ conflict: SavedDrafts }> | Readonly<{ refused: string }>;
export type DraftServer = Readonly<{
  save: (roundId: string, key: string, draft: Draft, write: DraftWrite) => Promise<SaveReply>;
  addPicture: (roundId: string, itemId: string, file: File) => Promise<string>;
}>;

type State = Readonly<{
  /** What the page shows, by item id, and the note under `NOTE`. */
  here: ReadonlyMap<string, Draft>;
  /** The saved versions that differ from what Max wrote here. */
  conflicts: SavedDrafts;
  /** Why something is not saved, or empty. */
  failed: string;
  /** The item of each upload that still runs. */
  uploads: readonly string[];
  /** A Send, Snooze or Dismiss is on its way, so nothing may change. */
  frozen: boolean;
  /** Its reply was lost, so nobody knows yet whether it happened. */
  unknown: boolean;
}>;

/** Drafts that still have something to save, to upload or to send, by round. They outlive the page of the round, so leaving never loses anything. */
const unfinished = new Map<string, ReviewDrafts>();
function warn(event: BeforeUnloadEvent) {
  if (!unfinished.size) return;
  for (const drafts of unfinished.values()) drafts.saveNow();
  event.preventDefault();
}

/** Sends what is still unsaved, so that a page which loads next does not show older answers. A failed save shows on its own round. */
export async function saveAllDrafts(): Promise<void> {
  await Promise.allSettled([...unfinished.values()].map((drafts) => drafts.flush()));
}

/** The drafts for a page that shows `round`. What an earlier page of this tab did not finish goes on in them. */
export function draftsOf(round: ReviewRound, server: DraftServer): ReviewDrafts {
  const kept = unfinished.get(round.id);
  kept?.reload(round);
  return kept ?? new ReviewDrafts(round, server);
}

/**
 * The drafts of one round. Saves run one at a time and in order. Each one names the revision that it replaces, and the server
 * refuses it when another tab or device has saved since. Then both versions stay until Max chooses.
 */
export class ReviewDrafts {
  readonly #roundId: string;
  readonly #server: DraftServer;
  /** The revision that each draft here is based on. */
  readonly #revisions = new Map<string, string>();
  readonly #items = new Map<string, ReviewItem>();
  /** What the round had when it was last loaded. */
  #loaded: ReadonlyMap<string, SavedDraft> = new Map();
  /** Counts up when Max deletes what was not sent. A save or an upload from before that changes nothing here any more. */
  #discards = 0;
  /** Still has to be saved. */
  readonly #changed = new Set<string>();
  /** The saves without a reply. One of them can have arrived, and then the next save replaces that. */
  readonly #mine = new Map<string, readonly Readonly<{ id: string; draft: Draft }>[]>();
  /** What was not saved in this attempt. It waits, so that the others still save. */
  readonly #failed = new Map<string, Readonly<{ message: string; unknown: boolean }>>();
  /** Written on this page, so what it knows is newer than a round that was loaded meanwhile. */
  readonly #written = new Set<string>();
  readonly #listeners = new Set<() => void>();
  #open = true;
  #running: Promise<void> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #state: State = { here: new Map(), conflicts: {}, failed: "", uploads: [], frozen: false, unknown: false };

  constructor(round: ReviewRound, server: DraftServer) {
    this.#roundId = round.id;
    this.#server = server;
    this.reload(round);
  }

  /** Takes over a newly loaded round, except where Max wrote something here. That keeps its old revision, so a newer answer still shows as a conflict. */
  reload(round: ReviewRound) {
    this.#open = round.state === "open";
    for (const item of round.items) this.#items.set(item.id, item);
    const here = new Map(this.#state.here), drafts = [[NOTE, round.note] as const, ...round.items.map((item) => [item.id, item.answer ?? null] as const)];
    this.#loaded = new Map(drafts.map(([key, draft]) => [key, { draft, revision: round.revisions?.[key] ?? "" }]));
    for (const [key, draft] of drafts) {
      // A save can have arrived without a reply before the round was sent.
      if (!this.#open && this.unsent().includes(key) && sameDraft(this.#items.get(key), here.get(key) ?? null, draft)) this.#forget(key);
      if (this.#written.has(key)) continue;
      here.set(key, draft);
      this.#revisions.set(key, round.revisions?.[key] ?? "");
    }
    this.#state = { ...this.#state, here };
    this.#keep();
  }

  readonly state = () => this.#state;
  readonly subscribe = (listener: () => void) => { this.#listeners.add(listener); return () => { this.#listeners.delete(listener); }; };
  #set(state: Partial<State>) { this.#state = { ...this.#state, ...state }; for (const listener of this.#listeners) listener(); }

  /** What the server does not have yet, as far as this page knows. */
  unsent(): readonly string[] { return [...new Set([...this.#mine.keys(), ...this.#changed])]; }
  answer(itemId: string): ReviewAnswer { const draft = this.#state.here.get(itemId); return draft && typeof draft !== "string" ? draft : EMPTY; }
  /** Nothing of the last attempt was refused, but something got no reply. So all of it can already be saved. */
  uncertain(): boolean { return this.#failed.size > 0 && [...this.#failed.values()].every(({ unknown }) => unknown); }
  /** Everything as the page shows it. */
  snapshot(): Readonly<{ answers: Readonly<Record<string, ReviewAnswer>>; note: string }> {
    return { answers: Object.fromEntries([...this.#state.here.keys()].flatMap((key) => key !== NOTE && hasAnswer(this.answer(key)) ? [[key, this.answer(key)]] : [])), note: String(this.#state.here.get(NOTE) ?? "") };
  }

  save(key: string, draft: Draft, delay: number) {
    if (this.#state.frozen) return;
    this.#changed.add(key);
    this.#written.add(key);
    this.#failed.delete(key);
    this.#set({ here: new Map(this.#state.here).set(key, draft) });
    this.#keep();
    clearTimeout(this.#timer);
    if (delay) this.#timer = setTimeout(this.saveNow, delay); else this.saveNow();
  }

  /** Adds pictures to an answer, one after the other. It goes on when Max leaves the round, and Send waits for it. */
  async upload(itemId: string, files: readonly File[]): Promise<void> {
    if (this.#state.frozen) return;
    const discards = this.#discards;
    this.#set({ uploads: [...this.#state.uploads, itemId] });
    this.#keep();
    try {
      for (const file of files) {
        const id = await this.#server.addPicture(this.#roundId, itemId, file), answer = this.answer(itemId);
        if (discards !== this.#discards) return;
        this.save(itemId, { ...answer, pictures: [...answer.pictures ?? [], id] }, 0);
      }
    } finally {
      const at = this.#state.uploads.indexOf(itemId);
      this.#set({ uploads: this.#state.uploads.filter((_, index) => index !== at) });
      this.#keep();
    }
  }

  /** Nothing changes from here until `thaw`, so what is saved and sent is what Max sees now. Returns false while something else runs. */
  freeze(): boolean {
    if (this.#state.frozen || this.#state.uploads.length) return false;
    this.#set({ frozen: true });
    this.#keep();
    return true;
  }
  thaw() { this.#set({ frozen: false, unknown: false }); this.#keep(); }
  readonly unknown = () => this.#set({ unknown: true });

  readonly saveNow = () => { if ([...this.#changed].some((key) => !Object.hasOwn(this.#state.conflicts, key))) this.flush().catch(() => undefined); };

  /** Resolves once everything is saved. */
  flush(): Promise<void> {
    clearTimeout(this.#timer);
    if (!this.#open) return Promise.resolve();
    this.#running ??= this.#drain().finally(() => { this.#running = undefined; this.#set({ failed: this.#failed.values().next().value?.message ?? "" }); this.#keep(); });
    return this.#running.then(() => {
      if (Object.keys(this.#state.conflicts).length) throw new Error("You also changed this review in another tab or on another device. Choose which version counts first.");
      // Something can have changed right after the last save.
      if (this.unsent().length) return this.flush();
    });
  }

  /** Tries everything once. A save names this page's own ones that got no reply, so a correction can follow one that never works. */
  async #drain() {
    this.#failed.clear();
    let error: unknown;
    for (let key = this.#next(); key !== undefined; key = this.#next()) {
      const mine = this.#mine.get(key) ?? [], id = crypto.randomUUID(), discards = this.#discards, draft = this.#state.here.get(key) ?? EMPTY;
      let refused = "";
      this.#changed.delete(key);
      this.#mine.set(key, [...mine, { id, draft }]);
      try {
        const reply = await this.#server.save(this.#roundId, key, draft, { id, base: this.#revisions.get(key) ?? "", mine: mine.map((lost) => lost.id) });
        if (discards !== this.#discards) continue;
        if ("saved" in reply) {
          this.#mine.delete(key);
          this.#revisions.set(key, reply.saved.revision);
          // Max changed it here meanwhile, without having seen that another page wrote this. So he chooses.
          if (reply.saved.unseen && this.#changed.has(key)) this.conflict({ [key]: { draft: reply.saved.draft, revision: reply.saved.revision } });
        }
        else if ("conflict" in reply) this.conflict(reply.conflict);
        else if ("refused" in reply) {
          if (mine.length) this.#mine.set(key, mine); else this.#mine.delete(key);
          refused = reply.refused;
          throw new Error(refused);
        }
        // Not a reply of this version of the server.
        else throw new Error("This was not saved.");
      } catch (reason) {
        if (discards !== this.#discards) continue;
        // Max changed it again meanwhile. That one is still to be tried, and it takes back the lost one.
        if (this.#changed.has(key)) continue;
        error ??= reason;
        this.#changed.add(key);
        // A refused save of new words is not saved. One that repeats a lost save can have arrived the first time.
        const unknown = !refused || mine.some((lost) => sameDraft(this.#items.get(key), lost.draft, draft));
        this.#failed.set(key, { unknown, message: unknown ? `The connection was lost, so it is not known whether your last change was saved. ${refused || "Sending tries again."}` : `Not saved: ${refused}` });
      }
    }
    if (this.#failed.size) throw error;
  }

  #next() { return [...this.#changed].find((key) => !Object.hasOwn(this.#state.conflicts, key) && !this.#failed.has(key)); }

  /** Keeps both versions. When the other one says what Max sees here, there is nothing to choose. It is saved again, so that no earlier save can still replace it. */
  conflict(saved: SavedDrafts) {
    const others = Object.entries(saved).filter(([key, { draft, revision }]) => {
      this.#mine.delete(key);
      this.#changed.add(key);
      this.#written.add(key);
      if (!sameDraft(this.#items.get(key), this.#state.here.get(key) ?? null, draft)) return true;
      this.#revisions.set(key, revision);
      return false;
    });
    this.#set({ conflicts: { ...this.#state.conflicts, ...Object.fromEntries(others) } });
    this.#keep();
    this.saveNow();
  }

  /** Max chose a version. It replaces the saved one that this page showed, and no newer one. The saved one is saved again too, so that no earlier save can still replace it. */
  choose(key: string, version: "here" | "saved") {
    const { [key]: saved, ...conflicts } = this.#state.conflicts;
    if (!saved || this.#state.frozen) return;
    this.#revisions.set(key, saved.revision);
    this.#changed.add(key);
    this.#set({ conflicts, ...(version === "saved" ? { here: new Map(this.#state.here).set(key, saved.draft) } : {}) });
    this.#keep();
    this.saveNow();
  }

  /** Gives up what was not sent, once Max has seen it on a round that is already sent. The page then has what the round has, also when it opens again. */
  discard() {
    const here = new Map(this.#state.here);
    this.#discards++;
    this.#failed.clear();
    for (const key of this.unsent()) this.#forget(key);
    for (const [key, { draft, revision }] of this.#loaded) { here.set(key, draft); this.#revisions.set(key, revision); this.#written.delete(key); }
    this.#set({ here, conflicts: {}, failed: "" });
    this.#keep();
  }

  #forget(key: string) { this.#changed.delete(key); this.#mine.delete(key); }

  #keep() {
    if (this.unsent().length || this.#running || this.#state.uploads.length || this.#state.frozen) unfinished.set(this.#roundId, this);
    else if (unfinished.get(this.#roundId) === this) unfinished.delete(this.#roundId);
    if (typeof window === "undefined") return;
    if (unfinished.size) window.addEventListener("beforeunload", warn); else window.removeEventListener("beforeunload", warn);
  }
}
