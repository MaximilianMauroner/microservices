import { type Sql } from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import { ShortLinkInputError, SLUG_PATTERN, type ShortLink, type ShortLinkInput } from "./domain.js";

type Row = { slug: string; target_url: string; note: string; enabled: boolean; clicks: number; last_clicked_at: Date | null; created_at: Date; updated_at: Date };

export type ShortLinkRepository = ReturnType<typeof shortLinkRepository>;

export function createPostgresShortLinkRepository(databaseUrl: string, options: { readOnly?: boolean }) {
  return shortLinkRepository(connectPostgres(databaseUrl, { max: 2, idle_timeout: 120, connection: options.readOnly ? { default_transaction_read_only: true } : undefined }), options);
}

export function shortLinkRepository(sql: Sql, options: { readOnly?: boolean } = {}) {
  const columns = sql`slug, target_url, note, enabled, clicks, last_clicked_at, created_at, updated_at`;
  return {
    async list(): Promise<ShortLink[]> {
      const rows = await sql<Row[]>`select ${columns} from tools.short_links order by created_at desc limit 1000`;
      return rows.map(fromRow);
    },
    async create(input: ShortLinkInput): Promise<ShortLink> {
      const now = new Date();
      const rows = await sql<Row[]>`insert into tools.short_links (slug, target_url, note, enabled, clicks, created_at, updated_at)
        values (${input.slug}, ${input.targetUrl}, ${input.note}, ${input.enabled}, 0, ${now}, ${now})
        on conflict (slug) do nothing returning ${columns}`;
      if (!rows[0]) throw new ShortLinkInputError(`/s/${input.slug} is already taken.`);
      return fromRow(rows[0]);
    },
    /** Changes a link in place. A new slug keeps the click count; the old slug stops working. */
    async update(slug: string, input: ShortLinkInput): Promise<ShortLink> {
      try {
        const rows = await sql<Row[]>`update tools.short_links
          set slug = ${input.slug}, target_url = ${input.targetUrl}, note = ${input.note}, enabled = ${input.enabled}, updated_at = ${new Date()}
          where slug = ${slug} returning ${columns}`;
        if (!rows[0]) throw new ShortLinkInputError("This link no longer exists.");
        return fromRow(rows[0]);
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new ShortLinkInputError(`/s/${input.slug} is already taken.`);
        throw error;
      }
    },
    async delete(slug: string): Promise<boolean> {
      return (await sql`delete from tools.short_links where slug = ${slug} returning slug`).length === 1;
    },
    /** Returns where an enabled link points and counts the visit. HEAD requests and read-only mode do not count. */
    async resolve(slug: string, count: boolean): Promise<string | undefined> {
      if (!SLUG_PATTERN.test(slug)) return undefined;
      if (!count || options.readOnly) {
        const [row] = await sql<{ target_url: string }[]>`select target_url from tools.short_links where slug = ${slug} and enabled`;
        return row?.target_url;
      }
      const [row] = await sql<{ target_url: string }[]>`update tools.short_links set clicks = clicks + 1, last_clicked_at = ${new Date()}
        where slug = ${slug} and enabled returning target_url`;
      return row?.target_url;
    },
    async readiness() { await sql`select 1 from tools.short_links limit 1`; },
    close: () => sql.end()
  };
}

function fromRow(row: Row): ShortLink {
  return {
    slug: row.slug, targetUrl: row.target_url, note: row.note, enabled: row.enabled, clicks: row.clicks,
    ...(row.last_clicked_at ? { lastClickedAt: row.last_clicked_at.toISOString() } : {}),
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString()
  };
}
