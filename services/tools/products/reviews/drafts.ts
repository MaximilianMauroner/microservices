import { hasAnswer, NOTE, type Draft, type DraftWrite, type ReviewAnswer, type ReviewRound, type SavedDraft, type SavedDrafts } from "./domain.js";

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
  failed: boolean;
  /** The item of each upload that still runs. */
  uploads: readonly string[];
  /** A Send, Snooze or Dismiss is on its way, so nothing may change. */
  frozen: boolean;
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
  /** Changed since the last save began. */
  readonly #changed = new Set<string>();
  /** Saves without a reply. Each is repeated exactly as it was, so the server knows it again and it never counts as a newer one. */
  readonly #unsure = new Map<string, Readonly<{ draft: Draft; write: DraftWrite }>>();
  /** Written on this page, so what it knows is newer than a round that was loaded meanwhile. */
  readonly #written = new Set<string>();
  readonly #listeners = new Set<() => void>();
  #open = true;
  #running: Promise<void> | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #state: State = { here: new Map(), conflicts: {}, failed: false, uploads: [], frozen: false };

  constructor(round: ReviewRound, server: DraftServer) {
    this.#roundId = round.id;
    this.#server = server;
    this.reload(round);
  }

  /** Takes over a newly loaded round, except where Max wrote something here. That keeps its old revision, so a newer answer still shows as a conflict. */
  reload(round: ReviewRound) {
    this.#open = round.state === "open";
    const here = new Map(this.#state.here);
    for (const [key, draft] of [[NOTE, round.note] as const, ...round.items.map((item) => [item.id, item.answer ?? null] as const)]) {
      // A save can have arrived without a reply before the round was sent.
      if (!this.#open && this.unsent().includes(key) && sameDraft(here.get(key) ?? null, draft)) this.#forget(key);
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
  unsent(): readonly string[] { return [...new Set([...this.#unsure.keys(), ...this.#changed])]; }
  answer(itemId: string): ReviewAnswer { const draft = this.#state.here.get(itemId); return draft && typeof draft !== "string" ? draft : EMPTY; }
  /** Everything as the page shows it. */
  snapshot(): Readonly<{ answers: Readonly<Record<string, ReviewAnswer>>; note: string }> {
    return { answers: Object.fromEntries([...this.#state.here.keys()].flatMap((key) => key !== NOTE && hasAnswer(this.answer(key)) ? [[key, this.answer(key)]] : [])), note: String(this.#state.here.get(NOTE) ?? "") };
  }

  save(key: string, draft: Draft, delay: number) {
    if (this.#state.frozen) return;
    this.#changed.add(key);
    this.#written.add(key);
    this.#set({ here: new Map(this.#state.here).set(key, draft) });
    this.#keep();
    clearTimeout(this.#timer);
    if (delay) this.#timer = setTimeout(this.saveNow, delay); else this.saveNow();
  }

  /** Adds pictures to an answer, one after the other. It goes on when Max leaves the round, and Send waits for it. */
  async upload(itemId: string, files: readonly File[]): Promise<void> {
    if (this.#state.frozen) return;
    this.#set({ uploads: [...this.#state.uploads, itemId] });
    this.#keep();
    try {
      for (const file of files) {
        const id = await this.#server.addPicture(this.#roundId, itemId, file), answer = this.answer(itemId);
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
  thaw() { this.#set({ frozen: false }); this.#keep(); }

  readonly saveNow = () => { if (this.#next(new Set()) !== undefined) this.flush().catch(() => undefined); };

  /** Resolves once everything is saved. */
  flush(): Promise<void> {
    clearTimeout(this.#timer);
    if (!this.#open) return Promise.resolve();
    this.#running ??= this.#drain().then(() => { if (this.#state.failed) this.#set({ failed: false }); }, (error: unknown) => { this.#set({ failed: true }); throw error; }).finally(() => { this.#running = undefined; this.#keep(); });
    return this.#running.then(() => {
      if (Object.keys(this.#state.conflicts).length) throw new Error("You also changed this review in another tab or on another device. Choose which version counts first.");
      // Something can have changed right after the last save.
      if (this.unsent().length) return this.flush();
    });
  }

  async #drain() {
    const refused = new Map<string, string>();
    for (let key = this.#next(refused); key !== undefined; key = this.#next(refused)) {
      const save = this.#unsure.get(key) ?? { draft: this.#state.here.get(key) ?? null, write: { id: crypto.randomUUID(), base: this.#revisions.get(key) ?? "" } };
      if (!this.#unsure.has(key)) this.#changed.delete(key);
      this.#unsure.set(key, save);
      const reply = await this.#server.save(this.#roundId, key, save.draft ?? EMPTY, save.write);
      if ("saved" in reply) { this.#unsure.delete(key); this.#revisions.set(key, reply.saved.revision); }
      else if ("conflict" in reply) { this.#unsure.delete(key); this.conflict(reply.conflict); }
      else if ("refused" in reply) { this.#unsure.delete(key); this.#changed.add(key); refused.set(key, reply.refused); }
      // Not a reply of this version of the server.
      else throw new Error("This was not saved.");
    }
    for (const reason of refused.values()) throw new Error(reason);
  }

  #next(refused: Pick<ReadonlySet<string>, "has">) { return this.unsent().find((key) => !Object.hasOwn(this.#state.conflicts, key) && !refused.has(key)); }

  /** Keeps both versions. */
  conflict(saved: SavedDrafts) {
    for (const key of Object.keys(saved)) { this.#changed.add(key); this.#written.add(key); }
    this.#set({ conflicts: { ...this.#state.conflicts, ...saved } });
    this.#keep();
  }

  /** Max chose a version. Keeping this page's one replaces the saved one that he saw, and no newer one. */
  choose(key: string, version: "here" | "saved") {
    const { [key]: saved, ...conflicts } = this.#state.conflicts;
    if (!saved || this.#state.frozen) return;
    this.#revisions.set(key, saved.revision);
    if (version === "saved") this.#changed.delete(key);
    this.#set({ conflicts, ...(version === "saved" ? { here: new Map(this.#state.here).set(key, saved.draft) } : {}) });
    this.#keep();
    this.saveNow();
  }

  /** Gives up what was not sent, once Max has seen it on a round that is already sent. */
  discard() {
    for (const key of this.unsent()) this.#forget(key);
    this.#set({ conflicts: {}, failed: false });
    this.#keep();
  }

  #forget(key: string) { this.#changed.delete(key); this.#unsure.delete(key); }

  #keep() {
    if (this.unsent().length || this.#running || this.#state.uploads.length || this.#state.frozen) unfinished.set(this.#roundId, this);
    else if (unfinished.get(this.#roundId) === this) unfinished.delete(this.#roundId);
    if (typeof window === "undefined") return;
    if (unfinished.size) window.addEventListener("beforeunload", warn); else window.removeEventListener("beforeunload", warn);
  }
}

/** The server trims texts, leaves out what is empty and orders the fields its own way. */
function sameDraft(one: Draft, other: Draft): boolean {
  const form = (value: unknown): unknown => typeof value === "string" ? value.trim() : Array.isArray(value) ? value.map(form)
    : value && typeof value === "object" ? Object.entries(value).filter(([, entry]) => typeof entry !== "object" || Object.keys(entry as object).length).sort(([a], [b]) => a < b ? -1 : 1).map(([key, entry]) => [key, form(entry)]) : value;
  const empty = (draft: Draft) => draft === null || (typeof draft !== "string" && !hasAnswer(draft));
  return empty(one) ? empty(other) : !empty(other) && JSON.stringify(form(one)) === JSON.stringify(form(other));
}
