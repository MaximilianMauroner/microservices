import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Sql, TransactionSql } from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import {
  askText, hasAnswer, MAX_OWN_IMAGES, parseReviewAnswer, ReviewAnswersChanged, ReviewConflict, ReviewInputError, sendProblems,
  HOLD_MS, UNDO_MS, type InboxRound, type ReviewAnswer, type ReviewBrief, type ReviewCategory, type ReviewDocument, type ReviewHistory, type ReviewReplies, type ReviewImage, type ReviewItem, type ReviewItemType, type ReviewOption, type ReviewPicture,
  type ReviewRound, type ReviewRoundInput, type ReviewRoundSummary, type ReviewState
} from "./domain.js";

type SummaryRow = { id: string; key: string; round: number; project: string | null; title: string; category: ReviewCategory; blocking: boolean; state: ReviewState; later: boolean; snoozed_until: Date | null; unread: boolean; item_count: number; answered_count: number; created_at: Date; sent_at: Date | null; closed_at: Date | null };
type InboxRow = SummaryRow & { items: { type: ReviewItemType; options: number; multiple: boolean; answer: ReviewAnswer | null; outcome: string }[] };
type RoundRow = SummaryRow & { thread: string; context: string; next_step: string; if_unanswered: string; link: string | null; note: string };
type ItemRow = { round_id: string; id: string; type: ReviewItemType; title: string; body: string; link: string | null; pictures: ReviewPicture[]; document: ReviewDocument | null; parts: ReviewOption[] | null; brief: ReviewBrief | null; options: ReviewOption[]; multiple: boolean; recommended: string | null; changed: string; answer: ReviewAnswer | null; outcome: string; replies: ReviewReplies };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Finished rounds keep their text. Their images go after this time, because they take nearly all of the space. */
const IMAGE_RETENTION_DAYS = 90;

/** Only a page from before notes were drafts sends a note along, and it cannot say which one it started from. */
const OLD_PAGE = "This review was changed in another tab, or this page is older than the last update. Copy what you wrote, then reload the page.";

/** Undo holds it alone, and agents share it while they read. */
const UNDO_LOCK = "reviews:undo";

export type ReviewRepository = ReturnType<typeof reviewRepository>;
/** `project: null` finds the rounds without a project. */
export type ReviewFilter = Readonly<{ state?: ReviewState; project?: string | null; key?: string }>;

export function createPostgresReviewRepository(databaseUrl: string, options: { readOnly?: boolean }) {
  return reviewRepository(connectPostgres(databaseUrl, { max: 2, idle_timeout: 120, connection: options.readOnly ? { default_transaction_read_only: true } : undefined }));
}

export function reviewRepository(sql: Sql, holdMs = HOLD_MS) {
  /** Max can still take these answers back. The database decides, with one time for the whole statement. */
  const held = sql`(r.state = 'sent' and r.sent_at > statement_timestamp() - make_interval(secs => ${holdMs / 1000}))`;
  /** What an agent may know of the state: a round it cannot have yet is still open. */
  const agentState = sql`(case when ${held} then 'open' else r.state end)`;
  // A snooze ends by itself, so nothing has to run when its time comes.
  const putOff = sql`(r.later and (r.snoozed_until is null or r.snoozed_until > now()))`;
  const counts = sql`(select count(*)::int from tools.review_items i where i.round_id = r.id) as item_count,
    (select count(*)::int from tools.review_items i where i.round_id = r.id and i.answer is not null) as answered_count`;
  const sharedColumns = sql`r.id, r.key, r.round, r.project, r.thread, r.title, r.context, r.next_step, r.if_unanswered, r.link, r.category, r.blocking, ${putOff} as later, r.snoozed_until, r.unread, r.note, r.created_at, r.closed_at, ${counts}`;
  const roundColumns = sql`${sharedColumns}, r.state, r.sent_at`;
  const agentColumns = sql`${sharedColumns}, ${agentState} as state, case when ${held} then null else r.sent_at end as sent_at`;
  const itemColumns = sql`round_id, id, type, title, body, link, document, parts, brief, options, multiple, recommended, changed, answer, outcome, replies,
    coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'label', p.label, 'own', p.own) order by p.own, p.position) from tools.review_images p where p.round_id = review_items.round_id and p.item_id = review_items.id), '[]'::jsonb) as pictures`;

  async function withItems(rows: readonly RoundRow[]): Promise<ReviewRound[]> {
    if (!rows.length) return [];
    const items = await sql<ItemRow[]>`select ${itemColumns} from tools.review_items where round_id in ${sql(rows.map((row) => row.id))} order by position`;
    return rows.map((row) => ({ ...summary(row), thread: row.thread, context: row.context, next: row.next_step, ifUnanswered: row.if_unanswered, ...(row.link ? { link: row.link } : {}), note: row.note, items: items.filter((item) => item.round_id === row.id).map(itemFromRow) }));
  }

  async function get(id: string): Promise<ReviewRound | undefined> {
    if (!UUID.test(id)) return undefined;
    return (await withItems(await sql<RoundRow[]>`select ${roundColumns} from tools.review_rounds r where r.id = ${id}`))[0];
  }

  /** Reads rounds for an agent. Waits for an Undo that is not committed yet, because the round would still look sent. */
  const readForAgent = async (read: (tx: TransactionSql) => PromiseLike<RoundRow[]>) => withItems(await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock_shared(hashtextextended(${UNDO_LOCK}, 0))`;
    return read(tx);
  }));

  /** An agent changes nothing on a round that Max can still take back. Locks the round, so a Send at the same moment is seen. */
  async function refuseHeld(tx: TransactionSql, id: string) {
    if (!UUID.test(id)) return;
    await tx`select 1 from tools.review_rounds where id = ${id} for update`;
    const [row] = await tx`select 1 from tools.review_rounds r where r.id = ${id} and ${held}`;
    if (row) throw new ReviewConflict("Max has just sent this round and can still take it back. Try again in a few seconds.");
  }

  return {
    get,

    /** One round as an agent may see it. */
    async forAgent(id: string): Promise<ReviewRound | undefined> {
      if (!UUID.test(id)) return undefined;
      return (await readForAgent((tx) => tx<RoundRow[]>`select ${agentColumns} from tools.review_rounds r where r.id = ${id}`))[0];
    },

    /**
     * Opens a round. Asking again under the same key replaces an open round that has no answers yet, so a retry never
     * adds a second one. After the last round is finished, the same key opens the next round.
     */
    async ask(input: ReviewRoundInput): Promise<{ id: string; round: number; replaced: boolean }> {
      return sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtextextended(${`review:${input.key}`}, 0))`;
        const [last] = await tx<{ id: string; round: number; state: ReviewState; later: boolean; snoozed_until: Date | null }[]>`select id, round, state, later, snoozed_until from tools.review_rounds where key = ${input.key} order by round desc limit 1 for update`;
        const replaced = last?.state === "open";
        if (replaced) {
          await refuseStarted(tx, last.id);
          await tx`delete from tools.review_rounds where id = ${last.id}`;
        } else if (last && (last.state === "sent" || last.state === "delivered")) {
          await refuseHeld(tx, last.id);
          throw new ReviewConflict(`Round ${last.round} has answers you have not reported on. Close it first.`);
        }
        await tx`delete from tools.review_images where round_id in
          (select id from tools.review_rounds where closed_at < now() - make_interval(days => ${IMAGE_RETENTION_DAYS}))`;
        const id = randomUUID();
        const round = replaced ? last.round : (last?.round ?? 0) + 1;
        await tx`insert into tools.review_rounds (id, key, round, project, thread, title, category, context, next_step, if_unanswered, link, blocking, state, later, snoozed_until, created_at)
          values (${id}, ${input.key}, ${round}, ${input.project}, ${input.thread}, ${input.title}, ${input.category}, ${input.context}, ${input.next}, ${input.ifUnanswered}, ${input.link ?? null}, ${input.blocking}, 'open', ${replaced && last.later}, ${replaced ? last.snoozed_until : null}, ${new Date()})`;
        for (const [position, item] of input.items.entries()) {
          await tx`insert into tools.review_items (round_id, id, position, type, title, body, link, document, parts, brief, options, multiple, recommended, changed)
            values (${id}, ${item.id}, ${position}, ${item.type}, ${item.title}, ${item.body}, ${item.link ?? null},
              ${item.document ? tx.json(item.document) : null}, ${item.parts ? tx.json(item.parts) : null}, ${item.brief ? tx.json(item.brief) : null}, ${tx.json(item.options)}, ${item.multiple}, ${item.recommended ?? null}, ${item.changed})`;
          for (const [index, picture] of item.pictures.entries()) await tx`insert into tools.review_images (round_id, item_id, id, position, label, content_type, bytes)
            values (${id}, ${item.id}, ${picture.id}, ${index}, ${picture.label}, ${picture.image.contentType}, ${Buffer.from(picture.image.bytes)})`;
        }
        return { id, round, replaced };
      });
    },

    /** Rounds as an agent may see them. */
    async find(filter: ReviewFilter): Promise<ReviewRound[]> {
      return readForAgent((tx) => tx<RoundRow[]>`select ${agentColumns} from tools.review_rounds r
        where ${filter.state ? sql`${agentState} = ${filter.state}` : sql`true`} and ${filter.project === undefined ? sql`true` : sql`r.project is not distinct from ${filter.project}`} and ${filter.key ? sql`r.key = ${filter.key}` : sql`true`}
        order by r.created_at desc limit 50`);
    },

    /** Everything unfinished, then the latest finished rounds. */
    async inbox(): Promise<InboxRound[]> {
      const items = sql`(select jsonb_agg(jsonb_build_object('type', i.type, 'options', jsonb_array_length(i.options), 'multiple', i.multiple, 'answer', i.answer, 'outcome', i.outcome) order by i.position) from tools.review_items i where i.round_id = r.id) as items`;
      const rows = await sql<InboxRow[]>`
        (select ${roundColumns}, ${items} from tools.review_rounds r where r.state in ('open', 'sent', 'delivered') order by r.blocking desc, r.created_at)
        union all
        (select ${roundColumns}, ${items} from tools.review_rounds r where r.state in ('done', 'cancelled') order by r.unread desc, r.closed_at desc limit 20)`;
      return rows.map((row) => ({ ...summary(row), ask: askText(row.items), answered: row.items.map((item) => hasAnswer(item.answer ?? undefined)), result: [...new Set(row.items.flatMap((item) => item.outcome || []))].map((outcome) => /[.!?]$/.test(outcome) ? outcome : `${outcome}.`).join(" ") }));
    },

    /** The rounds that wait for Max, complete, in inbox order. */
    async waiting(): Promise<ReviewRound[]> {
      return withItems(await sql<RoundRow[]>`select ${roundColumns} from tools.review_rounds r where r.state = 'open' and not ${putOff} order by r.blocking desc, r.created_at`);
    },

    async countOpen(): Promise<number> {
      const [row] = await sql<{ count: number }[]>`select count(*)::int as count from tools.review_rounds r where r.state = 'open' and not ${putOff}`;
      return row!.count;
    },

    async history(round: Pick<ReviewRound, "key" | "round">): Promise<ReviewHistory> {
      const rows = await sql<(ItemRow & { round: number })[]>`select distinct on (i.id) r.round, i.id, i.type, i.options, i.document, i.parts, i.answer, i.outcome, i.replies
        from tools.review_items i join tools.review_rounds r on r.id = i.round_id
        where r.key = ${round.key} and r.round < ${round.round} and r.state <> 'cancelled' and i.answer is not null order by i.id, r.round desc`;
      return Object.fromEntries(rows.map((row) => [row.id, { round: row.round, type: row.type, options: row.options, ...(row.document ? { document: row.document } : {}), ...(row.parts ? { parts: row.parts } : {}), answer: row.answer!, outcome: row.outcome, replies: row.replies }]));
    },

    async image(roundId: string, itemId: string, pictureId: string): Promise<ReviewImage | undefined> {
      if (!UUID.test(roundId)) return undefined;
      const [row] = await sql<{ bytes: Buffer; content_type: string }[]>`select bytes, content_type from tools.review_images where round_id = ${roundId} and item_id = ${itemId} and id = ${pictureId}`;
      return row && { bytes: new Uint8Array(row.bytes), contentType: row.content_type };
    },
    /** Stores a picture Max adds. It belongs to the answer only once the draft names it. */
    async addPicture(roundId: string, itemId: string, image: ReviewImage): Promise<string> {
      return sql.begin(async (tx) => {
        await requireState(tx, roundId, ["open"], "This round was already sent, so its answers cannot change.");
        const [item] = await tx<{ used: string[] | null }[]>`select answer->'pictures' as used from tools.review_items where round_id = ${roundId} and id = ${itemId}`;
        if (!item) throw new ReviewInputError("This item is no longer part of the round.");
        if ((item.used?.length ?? 0) >= MAX_OWN_IMAGES) throw new ReviewInputError(`An answer takes up to ${MAX_OWN_IMAGES} pictures.`);
        const id = randomUUID();
        await tx`insert into tools.review_images (round_id, item_id, id, position, own, content_type, bytes)
          select ${roundId}, ${itemId}, ${id}, count(*)::int, true, ${image.contentType}, ${Buffer.from(image.bytes)} from tools.review_images where round_id = ${roundId} and item_id = ${itemId}`;
        return id;
      });
    },

    /**
     * Saves a draft answer on an open round. An empty answer clears it. `bases` holds every answer that can be the saved one
     * as far as the page knows, with `null` for none: the last one it saved or loaded, and those whose reply was lost.
     * When another one is saved, a newer answer from another tab or device is there, and it stays. Returns the saved answer.
     */
    async saveDraft(roundId: string, itemId: string, value: unknown, bases?: readonly unknown[]): Promise<ReviewAnswer | null> {
      return sql.begin(async (tx) => {
        await requireState(tx, roundId, ["open"], "This round was already sent, so its answers cannot change.");
        const [item] = await tx<ItemRow[]>`select ${itemColumns} from tools.review_items where round_id = ${roundId} and id = ${itemId}`;
        if (!item) throw new ReviewInputError("This item is no longer part of the round.");
        const answer = savedForm(item, value);
        // An answer that is already saved is a repeated request.
        if (bases && !isDeepStrictEqual(item.answer, answer) && !bases.some((base) => isSaved(item, base))) throw new ReviewAnswersChanged(OLD_PAGE, { answers: { [itemId]: item.answer } });
        await tx`update tools.review_items set answer = ${answer ? tx.json(answer) : null} where round_id = ${roundId} and id = ${itemId}`;
        return answer;
      });
    },

    /** Saves the draft of the note about the whole round. `bases` works as for an answer. */
    async saveNote(roundId: string, note: string, bases: readonly string[]): Promise<string> {
      return sql.begin(async (tx) => {
        await requireState(tx, roundId, ["open"], "This round was already sent, so its note cannot change.");
        const saved = await savedNote(tx, roundId);
        if (saved !== note && !bases.includes(saved)) throw new ReviewAnswersChanged(OLD_PAGE, { answers: {}, note: saved });
        await tx`update tools.review_rounds set note = ${note} where id = ${roundId}`;
        return note;
      });
    },

    /** Puts an open round off, or back. With `until` it comes back by itself. The drafts and the note stay with it. */
    async postpone(roundId: string, later: boolean, note?: string, until?: Date): Promise<void> {
      await sql.begin(async (tx) => {
        await requireState(tx, roundId, ["open"], "This round was already sent.");
        await addNote(tx, roundId, note);
        await tx`update tools.review_rounds set later = ${later}, snoozed_until = ${later && until ? until : null} where id = ${roundId}`;
      });
    },

    /** Takes back the snooze that ends at `until`. A round that is already back stays as it is, and so does one that was snoozed again since. */
    async undoSnooze(roundId: string, until: Date): Promise<void> {
      await sql.begin(async (tx) => {
        await requireState(tx, roundId, ["open"], "This round was already sent.");
        const [round] = await tx<{ later: boolean; snoozed_until: Date | null }[]>`select ${putOff} as later, r.snoozed_until from tools.review_rounds r where r.id = ${roundId}`;
        if (round!.later && round!.snoozed_until?.getTime() !== until.getTime()) throw new ReviewConflict("This review was snoozed again since, so it stays snoozed.");
        await tx`update tools.review_rounds set later = false, snoozed_until = null where id = ${roundId}`;
      });
    },

    /**
     * `shown` holds the answers on Max's screen. When another tab or device has saved others, nothing is sent.
     * `noteIsDraft` says that the page saved its note before, so a different one is newer.
     */
    async send(roundId: string, note: string, shown?: Readonly<Record<string, unknown>>, noteIsDraft = false): Promise<void> {
      await sql.begin(async (tx) => {
        await requireState(tx, roundId, ["open"], "This round was already sent.");
        const items = await tx<ItemRow[]>`select ${itemColumns} from tools.review_items where round_id = ${roundId}`;
        if (shown) {
          const others = items.filter((item) => !isDeepStrictEqual(savedForm(item, shown[item.id] ?? { picks: [], comment: "" }), item.answer)), saved = await savedNote(tx, roundId);
          const otherNote = saved !== note && (noteIsDraft || saved !== "");
          if (others.length || otherNote) throw new ReviewAnswersChanged("You changed these answers in another tab or on another device. Reload the page to see them, then send.", { answers: Object.fromEntries(others.map((item) => [item.id, item.answer])), ...(otherNote ? { note: saved } : {}) });
        }
        if (!note && !items.some((item) => item.answer)) throw new ReviewInputError("Answer at least one item before you send.");
        if (Object.keys(sendProblems(items.map((item) => ({ id: item.id, ...(item.answer ? { answer: item.answer } : {}) })))).length) throw new ReviewInputError("Say what to change on every item marked Change.");
        // Pictures that were added and then removed again are not sent.
        await tx`delete from tools.review_images p using tools.review_items i where p.round_id = ${roundId} and p.own and i.round_id = p.round_id and i.id = p.item_id
          and not coalesce(i.answer->'pictures', '[]'::jsonb) ? p.id`;
        await tx`update tools.review_rounds set state = 'sent', note = ${note}, sent_at = clock_timestamp() where id = ${roundId}`;
      });
    },

    /** Takes back a Send or a dismissal shortly after it, with every draft in place. The agent does not see the answers before that time is over. */
    async undo(roundId: string): Promise<void> {
      await sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtextextended(${UNDO_LOCK}, 0))`;
        await requireState(tx, roundId, ["sent", "cancelled"], "The agent already has this round.");
        const [undone] = await tx`update tools.review_rounds r set state = 'open', sent_at = null, closed_at = null where r.id = ${roundId}
          and coalesce(r.closed_at, r.sent_at) > clock_timestamp() - make_interval(secs => ${UNDO_MS / 1000}) and not exists (select 1 from tools.review_rounds n where n.key = r.key and n.round > r.round) returning r.id`;
        if (!undone) throw new ReviewConflict("It is too late to undo this.");
      });
    },

    /** Records that the answers reached the thread. Repeating it changes nothing, so a retry is safe. */
    async markDelivered(roundId: string): Promise<void> {
      await sql.begin(async (tx) => {
        await refuseHeld(tx, roundId);
        if (await requireState(tx, roundId, ["sent", "delivered", "done"], "This round has not been sent.") !== "sent") return;
        await tx`update tools.review_rounds set state = 'delivered' where id = ${roundId}`;
      });
    },

    /** Ends a round with what happened to each answer. An answer without an outcome or a question without a reply is refused, so none is dropped silently. */
    async finish(roundId: string, outcomes: Readonly<Record<string, string>>, replies: Readonly<Record<string, ReviewReplies>> = {}): Promise<void> {
      await sql.begin(async (tx) => {
        await refuseHeld(tx, roundId);
        await requireState(tx, roundId, ["sent", "delivered"], "Only a round with sent answers can be closed.");
        const items = await tx<{ id: string; answer: ReviewAnswer | null }[]>`select id, answer from tools.review_items where round_id = ${roundId} order by position`;
        const unknown = Object.keys(outcomes).filter((id) => !items.some((item) => item.id === id));
        if (unknown.length) throw new ReviewInputError(`Unknown items: ${unknown.join(", ")}.`);
        const missing = items.filter((item) => item.answer && !outcomes[item.id]).map((item) => item.id);
        if (missing.length) throw new ReviewInputError(`Say what you did with: ${missing.join(", ")}.`);
        const notes = items.flatMap((item) => (item.answer?.notes ?? []).map((note, index) => ({ ...note, item: item.id, name: `${item.id}#${index + 1}` })));
        if (Object.entries(replies).some(([item, texts]) => Object.keys(texts).some((id) => !notes.some((note) => note.item === item && note.id === id)))) throw new ReviewInputError("A reply names a comment that does not exist.");
        const questions = notes.filter((note) => note.tag === "question" && !replies[note.item]?.[note.id]).map((note) => note.name);
        if (questions.length) throw new ReviewInputError(`Answer Max's question: ${questions.join(", ")}.`);
        for (const [id, texts] of Object.entries(replies)) await tx`update tools.review_items set replies = ${tx.json(texts)} where round_id = ${roundId} and id = ${id}`;
        for (const [id, outcome] of Object.entries(outcomes)) await tx`update tools.review_items set outcome = ${outcome} where round_id = ${roundId} and id = ${id}`;
        await tx`update tools.review_rounds set state = 'done', unread = ${Object.keys(outcomes).length > 0}, closed_at = ${new Date()} where id = ${roundId}`;
      });
    },

    /** The agent no longer needs an open round. */
    async cancel(roundId: string): Promise<void> {
      await sql.begin(async (tx) => {
        await refuseHeld(tx, roundId);
        await requireState(tx, roundId, ["open"], "Only an open round can be cancelled.");
        await refuseStarted(tx, roundId);
        await tx`update tools.review_rounds set state = 'cancelled', closed_at = clock_timestamp() where id = ${roundId}`;
      });
    },

    /** Max does not want to answer an open round. A round that was sent in another tab stays sent. The note stays for an undo. */
    async dismiss(roundId: string, note?: string): Promise<void> {
      await sql.begin(async (tx) => {
        await requireState(tx, roundId, ["open"], "This round was already sent or closed.");
        await addNote(tx, roundId, note);
        await tx`update tools.review_rounds set state = 'cancelled', closed_at = clock_timestamp() where id = ${roundId}`;
      });
    },

    /** Max settles a sent round that no agent will finish. */
    async settle(roundId: string): Promise<void> {
      await sql.begin(async (tx) => {
        await requireState(tx, roundId, ["sent", "delivered"], "Only a sent round can be marked finished.");
        await tx`update tools.review_rounds set state = 'done', closed_at = clock_timestamp() where id = ${roundId}`;
      });
    },

    /** Max has seen the agent's report. */
    async markRead(roundId: string): Promise<void> {
      if (UUID.test(roundId)) await sql`update tools.review_rounds set unread = false where id = ${roundId}`;
    },

    async readiness() { await sql`select 1 from tools.review_rounds limit 1`; },
    close: () => sql.end()
  };
}

/** An agent never replaces or withdraws a round that already holds draft answers or a note. */
async function refuseStarted(tx: TransactionSql, roundId: string) {
  const [started] = await tx`select 1 from tools.review_rounds r where r.id = ${roundId} and (r.note <> '' or exists (select 1 from tools.review_items i where i.round_id = r.id and i.answer is not null))`;
  if (started) throw new ReviewConflict("Max has started answering this round. Wait for the answers.");
}

/** The answer in the form in which the database returns it, or `null` when it is empty. */
const savedForm = (item: ItemRow, value: unknown): ReviewAnswer | null => JSON.parse(JSON.stringify(parseReviewAnswer(itemFromRow(item), value) ?? null)) as ReviewAnswer | null;

/** Whether `base` is the saved answer, as it was loaded or as the page sent it. */
function isSaved(item: ItemRow, base: unknown): boolean {
  if (base === null || item.answer === null) return base === item.answer;
  if (isDeepStrictEqual(base, item.answer)) return true;
  try { return isDeepStrictEqual(savedForm(item, base), item.answer); }
  catch (error) { if (error instanceof ReviewInputError) return false; throw error; }
}

async function savedNote(tx: TransactionSql, roundId: string): Promise<string> {
  const [row] = await tx<{ note: string }[]>`select note from tools.review_rounds where id = ${roundId}`;
  return row!.note;
}

/** Keeps the note of a page that does not save it as a draft, but never replaces a saved one with it. */
async function addNote(tx: TransactionSql, roundId: string, note: string | undefined) {
  if (note === undefined) return;
  const saved = await savedNote(tx, roundId);
  if (saved && saved !== note) throw new ReviewAnswersChanged(OLD_PAGE, { answers: {}, note: saved });
  await tx`update tools.review_rounds set note = ${note} where id = ${roundId}`;
}

async function requireState(tx: TransactionSql, id: string, allowed: readonly ReviewState[], refusal: string): Promise<ReviewState> {
  const [row] = UUID.test(id) ? await tx<{ state: ReviewState }[]>`select state from tools.review_rounds where id = ${id} for update` : [];
  if (!row) throw new ReviewInputError("This round no longer exists.");
  if (!allowed.includes(row.state)) throw new ReviewConflict(refusal);
  return row.state;
}

function summary(row: SummaryRow): ReviewRoundSummary {
  return {
    id: row.id, key: row.key, round: row.round, project: row.project, title: row.title, category: row.category, blocking: row.blocking, state: row.state, later: row.later, ...(row.later && row.snoozed_until ? { snoozedUntil: row.snoozed_until.toISOString() } : {}), unread: row.unread, itemCount: row.item_count, answeredCount: row.answered_count,
    createdAt: row.created_at.toISOString(), ...(row.sent_at ? { sentAt: row.sent_at.toISOString() } : {}), ...(row.closed_at ? { closedAt: row.closed_at.toISOString() } : {})
  };
}

function itemFromRow(row: ItemRow): ReviewItem {
  return {
    id: row.id, type: row.type, title: row.title, body: row.body, pictures: row.pictures, options: row.options, multiple: row.multiple, changed: row.changed, outcome: row.outcome, replies: row.replies,
    ...(row.document ? { document: row.document } : {}), ...(row.parts ? { parts: row.parts } : {}), ...(row.brief ? { brief: row.brief } : {}), ...(row.link ? { link: row.link } : {}), ...(row.recommended ? { recommended: row.recommended } : {}), ...(row.answer ? { answer: row.answer } : {})
  };
}
