import { randomUUID } from "node:crypto";
import type { Sql, TransactionSql } from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import {
  parseReviewAnswer, ReviewConflict, ReviewInputError, sendProblems,
  type ReviewAnswer, type ReviewCategory, type ReviewDocument, type ReviewHistory, type ReviewImage, type ReviewItem, type ReviewItemType, type ReviewOption,
  type ReviewRound, type ReviewRoundInput, type ReviewRoundSummary, type ReviewState
} from "./domain.js";

type SummaryRow = { id: string; key: string; round: number; project: string; title: string; category: ReviewCategory; blocking: boolean; state: ReviewState; item_count: number; answered_count: number; created_at: Date; sent_at: Date | null; closed_at: Date | null };
type RoundRow = SummaryRow & { thread: string; context: string; next_step: string; if_unanswered: string; link: string | null; note: string };
type ItemRow = { round_id: string; id: string; type: ReviewItemType; title: string; body: string; link: string | null; has_image: boolean; document: ReviewDocument | null; options: ReviewOption[]; multiple: boolean; recommended: string | null; changed: string; answer: ReviewAnswer | null; outcome: string };

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Finished rounds keep their text. Their images go after this time, because they take nearly all of the space. */
const IMAGE_RETENTION_DAYS = 90;

export type ReviewRepository = ReturnType<typeof reviewRepository>;
export type ReviewFilter = Readonly<{ state?: ReviewState; project?: string; key?: string }>;

export function createPostgresReviewRepository(databaseUrl: string, options: { readOnly?: boolean }) {
  return reviewRepository(connectPostgres(databaseUrl, { max: 2, idle_timeout: 120, connection: options.readOnly ? { default_transaction_read_only: true } : undefined }));
}

export function reviewRepository(sql: Sql) {
  const counts = sql`(select count(*)::int from tools.review_items i where i.round_id = r.id) as item_count,
    (select count(*)::int from tools.review_items i where i.round_id = r.id and i.answer is not null) as answered_count`;
  const roundColumns = sql`r.id, r.key, r.round, r.project, r.thread, r.title, r.context, r.next_step, r.if_unanswered, r.link, r.category, r.blocking, r.state, r.note, r.created_at, r.sent_at, r.closed_at, ${counts}`;
  const itemColumns = sql`round_id, id, type, title, body, link, image is not null as has_image, document, options, multiple, recommended, changed, answer, outcome`;

  async function withItems(rows: readonly RoundRow[]): Promise<ReviewRound[]> {
    if (!rows.length) return [];
    const items = await sql<ItemRow[]>`select ${itemColumns} from tools.review_items where round_id in ${sql(rows.map((row) => row.id))} order by position`;
    return rows.map((row) => ({ ...summary(row), thread: row.thread, context: row.context, next: row.next_step, ifUnanswered: row.if_unanswered, ...(row.link ? { link: row.link } : {}), note: row.note, items: items.filter((item) => item.round_id === row.id).map(itemFromRow) }));
  }

  async function get(id: string): Promise<ReviewRound | undefined> {
    if (!UUID.test(id)) return undefined;
    return (await withItems(await sql<RoundRow[]>`select ${roundColumns} from tools.review_rounds r where r.id = ${id}`))[0];
  }

  return {
    get,

    /**
     * Opens a round. Asking again under the same key replaces an open round that has no answers yet, so a retry never
     * adds a second one. After the last round is finished, the same key opens the next round.
     */
    async ask(input: ReviewRoundInput): Promise<{ id: string; round: number; replaced: boolean }> {
      return sql.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtextextended(${`review:${input.key}`}, 0))`;
        const [last] = await tx<{ id: string; round: number; state: ReviewState }[]>`select id, round, state from tools.review_rounds where key = ${input.key} order by round desc limit 1 for update`;
        const replaced = last?.state === "open";
        if (replaced) {
          await refuseStarted(tx, last.id);
          await tx`delete from tools.review_rounds where id = ${last.id}`;
        } else if (last && (last.state === "sent" || last.state === "delivered")) {
          throw new ReviewConflict(`Round ${last.round} has answers you have not reported on. Close it first.`);
        }
        await tx`update tools.review_items set image = null, image_type = null where image is not null and round_id in
          (select id from tools.review_rounds where closed_at < now() - make_interval(days => ${IMAGE_RETENTION_DAYS}))`;
        const id = randomUUID();
        const round = replaced ? last.round : (last?.round ?? 0) + 1;
        await tx`insert into tools.review_rounds (id, key, round, project, thread, title, category, context, next_step, if_unanswered, link, blocking, state, created_at)
          values (${id}, ${input.key}, ${round}, ${input.project}, ${input.thread}, ${input.title}, ${input.category}, ${input.context}, ${input.next}, ${input.ifUnanswered}, ${input.link ?? null}, ${input.blocking}, 'open', ${new Date()})`;
        for (const [position, item] of input.items.entries()) {
          await tx`insert into tools.review_items (round_id, id, position, type, title, body, link, image, image_type, document, options, multiple, recommended, changed)
            values (${id}, ${item.id}, ${position}, ${item.type}, ${item.title}, ${item.body}, ${item.link ?? null}, ${item.image ? Buffer.from(item.image.bytes) : null}, ${item.image?.contentType ?? null},
              ${item.document ? tx.json(item.document) : null}, ${tx.json(item.options)}, ${item.multiple}, ${item.recommended ?? null}, ${item.changed})`;
        }
        return { id, round, replaced };
      });
    },

    async find(filter: ReviewFilter): Promise<ReviewRound[]> {
      return withItems(await sql<RoundRow[]>`select ${roundColumns} from tools.review_rounds r
        where ${filter.state ? sql`r.state = ${filter.state}` : sql`true`} and ${filter.project ? sql`r.project = ${filter.project}` : sql`true`} and ${filter.key ? sql`r.key = ${filter.key}` : sql`true`}
        order by r.created_at desc limit 50`);
    },

    /** Everything unfinished, then the latest finished rounds. */
    async inbox(): Promise<ReviewRoundSummary[]> {
      const rows = await sql<SummaryRow[]>`
        (select ${roundColumns} from tools.review_rounds r where r.state in ('open', 'sent', 'delivered') order by r.blocking desc, r.created_at limit 200)
        union all
        (select ${roundColumns} from tools.review_rounds r where r.state in ('done', 'cancelled') order by r.closed_at desc limit 20)`;
      return rows.map(summary);
    },

    async countOpen(): Promise<number> {
      const [row] = await sql<{ count: number }[]>`select count(*)::int as count from tools.review_rounds where state = 'open'`;
      return row!.count;
    },

    async history(round: Pick<ReviewRound, "key" | "round">): Promise<ReviewHistory> {
      const rows = await sql<(ItemRow & { round: number })[]>`select distinct on (i.id) r.round, i.id, i.type, i.options, i.document, i.answer, i.outcome
        from tools.review_items i join tools.review_rounds r on r.id = i.round_id
        where r.key = ${round.key} and r.round < ${round.round} and r.state <> 'cancelled' and i.answer is not null order by i.id, r.round desc`;
      return Object.fromEntries(rows.map((row) => [row.id, { round: row.round, type: row.type, options: row.options, ...(row.document ? { document: row.document } : {}), answer: row.answer!, outcome: row.outcome }]));
    },

    async image(roundId: string, itemId: string): Promise<ReviewImage | undefined> {
      if (!UUID.test(roundId)) return undefined;
      const [row] = await sql<{ image: Buffer; image_type: string }[]>`select image, image_type from tools.review_items where round_id = ${roundId} and id = ${itemId} and image is not null`;
      return row && { bytes: new Uint8Array(row.image), contentType: row.image_type };
    },

    /** Saves a draft answer on an open round. An empty answer clears it. */
    async saveDraft(roundId: string, itemId: string, value: unknown): Promise<void> {
      await sql.begin(async (tx) => {
        await requireState(tx, roundId, ["open"], "This round was already sent, so its answers cannot change.");
        const [item] = await tx<ItemRow[]>`select ${itemColumns} from tools.review_items where round_id = ${roundId} and id = ${itemId}`;
        if (!item) throw new ReviewInputError("This item is no longer part of the round.");
        const answer = parseReviewAnswer(itemFromRow(item), value);
        await tx`update tools.review_items set answer = ${answer ? tx.json(answer) : null} where round_id = ${roundId} and id = ${itemId}`;
      });
    },

    async send(roundId: string, note: string): Promise<void> {
      await sql.begin(async (tx) => {
        await requireState(tx, roundId, ["open"], "This round was already sent.");
        const items = await tx<{ id: string; answer: ReviewAnswer | null }[]>`select id, answer from tools.review_items where round_id = ${roundId}`;
        if (!note && !items.some((item) => item.answer)) throw new ReviewInputError("Answer at least one item before you send.");
        if (Object.keys(sendProblems(items.map((item) => ({ id: item.id, ...(item.answer ? { answer: item.answer } : {}) })))).length) throw new ReviewInputError("Say what to change on every item marked Change.");
        await tx`update tools.review_rounds set state = 'sent', note = ${note}, sent_at = ${new Date()} where id = ${roundId}`;
      });
    },

    /** Records that the answers reached the thread. Repeating it changes nothing, so a retry is safe. */
    async markDelivered(roundId: string): Promise<void> {
      await sql.begin(async (tx) => {
        if (await requireState(tx, roundId, ["sent", "delivered", "done"], "This round has not been sent.") !== "sent") return;
        await tx`update tools.review_rounds set state = 'delivered' where id = ${roundId}`;
      });
    },

    /** Ends a round with what happened to each answer. An answer without an outcome is refused, so none is dropped silently. */
    async finish(roundId: string, outcomes: Readonly<Record<string, string>>): Promise<void> {
      await sql.begin(async (tx) => {
        await requireState(tx, roundId, ["sent", "delivered"], "Only a round with sent answers can be closed.");
        const items = await tx<{ id: string; answer: ReviewAnswer | null }[]>`select id, answer from tools.review_items where round_id = ${roundId} order by position`;
        const unknown = Object.keys(outcomes).filter((id) => !items.some((item) => item.id === id));
        if (unknown.length) throw new ReviewInputError(`Unknown items: ${unknown.join(", ")}.`);
        const missing = items.filter((item) => item.answer && !outcomes[item.id]).map((item) => item.id);
        if (missing.length) throw new ReviewInputError(`Say what you did with: ${missing.join(", ")}.`);
        for (const [id, outcome] of Object.entries(outcomes)) await tx`update tools.review_items set outcome = ${outcome} where round_id = ${roundId} and id = ${id}`;
        await tx`update tools.review_rounds set state = 'done', closed_at = ${new Date()} where id = ${roundId}`;
      });
    },

    /** The agent no longer needs an open round, or Max settles one that no agent will finish. */
    async end(roundId: string, by: "agent" | "max"): Promise<void> {
      await sql.begin(async (tx) => {
        const state = await requireState(tx, roundId, by === "agent" ? ["open"] : ["open", "sent", "delivered"], by === "agent" ? "Only an open round can be cancelled." : "This round is already finished.");
        if (by === "agent") await refuseStarted(tx, roundId);
        await tx`update tools.review_rounds set state = ${state === "open" ? "cancelled" : "done"}, closed_at = ${new Date()} where id = ${roundId}`;
      });
    },

    async readiness() { await sql`select 1 from tools.review_rounds limit 1`; },
    close: () => sql.end()
  };
}

/** An agent never replaces or withdraws a round that already holds draft answers. */
async function refuseStarted(tx: TransactionSql, roundId: string) {
  const [started] = await tx`select 1 from tools.review_items where round_id = ${roundId} and answer is not null limit 1`;
  if (started) throw new ReviewConflict("Max has started answering this round. Wait for the answers.");
}

async function requireState(tx: TransactionSql, id: string, allowed: readonly ReviewState[], refusal: string): Promise<ReviewState> {
  const [row] = UUID.test(id) ? await tx<{ state: ReviewState }[]>`select state from tools.review_rounds where id = ${id} for update` : [];
  if (!row) throw new ReviewInputError("This round no longer exists.");
  if (!allowed.includes(row.state)) throw new ReviewConflict(refusal);
  return row.state;
}

function summary(row: SummaryRow): ReviewRoundSummary {
  return {
    id: row.id, key: row.key, round: row.round, project: row.project, title: row.title, category: row.category, blocking: row.blocking, state: row.state, itemCount: row.item_count, answeredCount: row.answered_count,
    createdAt: row.created_at.toISOString(), ...(row.sent_at ? { sentAt: row.sent_at.toISOString() } : {}), ...(row.closed_at ? { closedAt: row.closed_at.toISOString() } : {})
  };
}

function itemFromRow(row: ItemRow): ReviewItem {
  return {
    id: row.id, type: row.type, title: row.title, body: row.body, hasImage: row.has_image, options: row.options, multiple: row.multiple, changed: row.changed, outcome: row.outcome,
    ...(row.document ? { document: row.document } : {}), ...(row.link ? { link: row.link } : {}), ...(row.recommended ? { recommended: row.recommended } : {}), ...(row.answer ? { answer: row.answer } : {})
  };
}
