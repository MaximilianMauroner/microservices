import { type Sql } from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import { recentVisitDays, ShortLinkInputError, SLUG_PATTERN, visitDay, type ShortLink, type ShortLinkInput, type ShortLinkUpdate, type ShortLinkWithVisits } from "./domain.js";

type Row = { slug: string; target_url: string; note: string; enabled: boolean; publish_at: Date | null; clicks: number; last_clicked_at: Date | null; created_at: Date; updated_at: Date };

export type ShortLinkRepository = ReturnType<typeof shortLinkRepository>;

export function createPostgresShortLinkRepository(databaseUrl: string, options: { readOnly?: boolean }) {
  return shortLinkRepository(connectPostgres(databaseUrl, { max: 2, idle_timeout: 120, connection: options.readOnly ? { default_transaction_read_only: true } : undefined }), options);
}

export function shortLinkRepository(sql: Sql, options: { readOnly?: boolean } = {}) {
  const columns = sql`slug, target_url, note, enabled, publish_at, clicks, last_clicked_at, created_at, updated_at`;
  // A slug can move to another link. The creation time stays with the link, so it says which one the page showed.
  // Rows made in the database have microseconds, which a page never sees.
  const shown = (createdAt: string | undefined) => createdAt === undefined ? sql`` : sql`and date_trunc('milliseconds', created_at) = ${new Date(createdAt)}`;
  return {
    async list(now = new Date()): Promise<ShortLinkWithVisits[]> {
      const days = recentVisitDays(now);
      const [rows, counts] = await Promise.all([
        sql<Row[]>`select ${columns} from tools.short_links order by created_at desc, slug`,
        sql<{ slug: string; day: string; visits: number }[]>`select slug, day::text as day, visits from tools.short_link_days where day >= ${days[0]!}`
      ]);
      const visits = new Map(counts.map((row) => [`${row.slug}/${row.day}`, row.visits]));
      return rows.map((row) => ({ ...fromRow(row), recent: days.map((day) => ({ day, visits: visits.get(`${row.slug}/${day}`) ?? 0 })) }));
    },
    async create(input: ShortLinkInput): Promise<ShortLink> {
      const now = new Date();
      const rows = await sql<Row[]>`insert into tools.short_links (slug, target_url, note, enabled, publish_at, clicks, created_at, updated_at)
        values (${input.slug}, ${input.targetUrl}, ${input.note}, ${input.enabled}, ${input.publishAt ?? null}, 0, ${now}, ${now})
        on conflict (slug) do nothing returning ${columns}`;
      if (!rows[0]) throw new ShortLinkInputError(`/s/${input.slug} is already taken.`);
      return fromRow(rows[0]);
    },
    /** Changes a link in place. A new slug keeps the visit counts; the old slug stops working. */
    async update(slug: string, input: ShortLinkUpdate, createdAt?: string): Promise<ShortLink> {
      try {
        const rows = await sql<Row[]>`update tools.short_links
          set slug = ${input.slug}, target_url = ${input.targetUrl}, note = ${input.note}, enabled = ${input.enabled ?? sql`enabled`}, publish_at = ${input.publishAt === undefined ? sql`publish_at` : input.publishAt}, updated_at = ${new Date()}
          where slug = ${slug} ${shown(createdAt)} returning ${columns}`;
        if (!rows[0]) throw new ShortLinkInputError("This link no longer exists.");
        return fromRow(rows[0]);
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new ShortLinkInputError(`/s/${input.slug} is already taken.`);
        throw error;
      }
    },
    /** Pauses a link or turns it on, and leaves everything else as stored. */
    async setEnabled(slug: string, enabled: boolean, createdAt?: string): Promise<ShortLink> {
      const [row] = await sql<Row[]>`update tools.short_links set enabled = ${enabled}, updated_at = ${new Date()} where slug = ${slug} ${shown(createdAt)} returning ${columns}`;
      if (!row) throw new ShortLinkInputError("This link no longer exists.");
      return fromRow(row);
    },
    async delete(slug: string, createdAt?: string): Promise<boolean> {
      return (await sql`delete from tools.short_links where slug = ${slug} ${shown(createdAt)} returning slug`).length === 1;
    },
    /** Counts the visit, open or not, and returns where the link points if it is enabled and its publish time has come. Read-only mode does not count. */
    async resolve(slug: string, count: boolean, now = new Date()): Promise<string | undefined> {
      if (!SLUG_PATTERN.test(slug)) return undefined;
      if (!count || options.readOnly) {
        const [row] = await sql<{ target_url: string }[]>`select target_url from tools.short_links where slug = ${slug} and enabled and (publish_at is null or publish_at <= ${now})`;
        return row?.target_url;
      }
      const [row] = await sql<{ target_url: string }[]>`
        with visited as (
          update tools.short_links set clicks = clicks + 1, last_clicked_at = ${now}
          where slug = ${slug} returning slug, target_url, enabled, publish_at
        ), counted as (
          insert into tools.short_link_days (slug, day, visits) select slug, ${visitDay(now)}::date, 1 from visited
          on conflict (slug, day) do update set visits = short_link_days.visits + 1
        )
        select target_url from visited where enabled and (publish_at is null or publish_at <= ${now})`;
      return row?.target_url;
    },
    async readiness() { await sql`select 1 from tools.short_links limit 1`; },
    close: () => sql.end()
  };
}

function fromRow(row: Row): ShortLink {
  return {
    slug: row.slug, targetUrl: row.target_url, note: row.note, enabled: row.enabled, clicks: row.clicks,
    ...(row.publish_at ? { publishAt: row.publish_at.toISOString() } : {}),
    ...(row.last_clicked_at ? { lastClickedAt: row.last_clicked_at.toISOString() } : {}),
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString()
  };
}
