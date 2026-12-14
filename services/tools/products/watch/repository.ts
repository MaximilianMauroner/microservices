import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import { applyAction, emptyRoom, WatchError, type RoomAction, type RoomState } from "./domain.js";

const DAY = 86_400_000;
/** A room lives this long after its last change. */
export const ROOM_LIFETIME_MS = 7 * DAY;
export const WATCH_CHANNEL = "watch_rooms";

/** A viewer counts as present this long after their last heartbeat. */
export const PRESENCE_TTL_MS = 40_000;
export type Viewer = { id: string; name: string };
export type ChatMessage = { id: number; at: number; name: string; text: string };
export type RoomSnapshot = { token: string; version: number; expiresAt: number; state: RoomState; viewers: Viewer[]; messages: ChatMessage[] };
/** Messages shown to a viewer who joins. Older ones are deleted. */
export const KEPT_MESSAGES = 200;
export const MAX_MESSAGE_LENGTH = 500;
type Row = { token: string; version: number; expires_at: string | number; state: RoomState };

export type WatchRepository = {
  create(): Promise<RoomSnapshot>;
  open(token: string): Promise<RoomSnapshot | null>;
  act(token: string, action: RoomAction, by?: string | null): Promise<RoomSnapshot>;
  /** Records a heartbeat. Wakes the room only when someone joins or renames. */
  touch(token: string, sessionId: string, name: string): Promise<void>;
  leave(token: string, sessionId: string): Promise<void>;
  /** Posts a chat message. It bumps the room version, so every viewer's wait returns. */
  say(token: string, name: string, text: string): Promise<RoomSnapshot>;
  readiness(): Promise<void>;
  close(): Promise<void>;
};

export function roomChangeKey(token: string): string { return createHash("sha256").update(token).digest("hex"); }

function snapshot(row: Row, extra: { viewers: Viewer[]; messages: ChatMessage[] }): RoomSnapshot {
  return { token: row.token, version: Number(row.version), expiresAt: Number(row.expires_at), state: row.state, ...extra };
}
/** Other viewers see a hash, so nobody can end someone else's session. */
function viewerId(sessionId: string) { return createHash("sha256").update(sessionId).digest("hex").slice(0, 16); }

export function createWatchRepository(databaseUrl: string): WatchRepository {
  const sql = connectPostgres(databaseUrl, { max: 4, idle_timeout: 120, connection: { jit: "off" } });
  async function viewers(tx: Sql, token: string): Promise<Viewer[]> {
    const rows = await tx<{ session_id: string; name: string }[]>`SELECT session_id, name FROM tools.watch_presence
      WHERE token=${token} AND seen_at > ${Date.now() - PRESENCE_TTL_MS} ORDER BY name, session_id LIMIT 50`;
    return rows.map(row => ({ id: viewerId(row.session_id), name: row.name }));
  }
  async function messages(tx: Sql, token: string): Promise<ChatMessage[]> {
    const rows = await tx<{ id: string; at: string; name: string; text: string }[]>`SELECT id, at, name, text FROM
      (SELECT id, at, name, text FROM tools.watch_messages WHERE token=${token} ORDER BY id DESC LIMIT ${KEPT_MESSAGES}) recent ORDER BY id`;
    return rows.map(row => ({ id: Number(row.id), at: Number(row.at), name: row.name, text: row.text }));
  }
  const extras = async (tx: Sql, token: string) => ({ viewers: await viewers(tx, token), messages: await messages(tx, token) });
  const notify = (tx: Sql, token: string) => tx`SELECT pg_notify(${WATCH_CHANNEL}, ${roomChangeKey(token)})`;
  return {
    async create() {
      const now = Date.now();
      const token = randomBytes(24).toString("hex");
      // Opportunistic cleanup keeps expired rooms from piling up without a scheduled job.
      await sql`DELETE FROM tools.watch_rooms WHERE token IN (SELECT token FROM tools.watch_rooms WHERE expires_at <= ${now} LIMIT 100)`;
      await sql`DELETE FROM tools.watch_presence WHERE ctid IN (SELECT ctid FROM tools.watch_presence WHERE seen_at <= ${now - ROOM_LIFETIME_MS} LIMIT 1000)`;
      const [row] = await sql<Row[]>`INSERT INTO tools.watch_rooms (token, created_at, updated_at, expires_at, version, state)
        VALUES (${token}, ${now}, ${now}, ${now + ROOM_LIFETIME_MS}, 0, ${sql.json(emptyRoom(now) as never)}) RETURNING token, version, expires_at, state`;
      return snapshot(row!, { viewers: [], messages: [] });
    },
    async open(token) {
      const [row] = await sql<Row[]>`SELECT token, version, expires_at, state FROM tools.watch_rooms WHERE token=${token} AND expires_at > ${Date.now()}`;
      return row ? snapshot(row, await extras(sql, token)) : null;
    },
    async act(token, action, by = null) {
      return sql.begin(async transaction => {
        const tx = transaction as unknown as Sql;
        const now = Date.now();
        const [row] = await tx<Row[]>`SELECT token, version, expires_at, state FROM tools.watch_rooms WHERE token=${token} AND expires_at > ${now} FOR UPDATE`;
        if (!row) throw new WatchError("ROOM_UNAVAILABLE", "This room does not exist or has expired.");
        const next = applyAction(row.state, action, now, randomUUID, by);
        if (!next) return snapshot(row, await extras(tx, token));
        const [saved] = await tx<Row[]>`UPDATE tools.watch_rooms SET state=${tx.json(next as never)}, version=version+1, updated_at=${now}, expires_at=${now + ROOM_LIFETIME_MS}
          WHERE token=${token} RETURNING token, version, expires_at, state`;
        await notify(tx, token);
        return snapshot(saved!, await extras(tx, token));
      });
    },
    async say(token, name, text) {
      return sql.begin(async transaction => {
        const tx = transaction as unknown as Sql;
        const now = Date.now();
        const [row] = await tx<Row[]>`UPDATE tools.watch_rooms SET version=version+1, updated_at=${now}, expires_at=${now + ROOM_LIFETIME_MS}
          WHERE token=${token} AND expires_at > ${now} RETURNING token, version, expires_at, state`;
        if (!row) throw new WatchError("ROOM_UNAVAILABLE", "This room does not exist or has expired.");
        const [inserted] = await tx<{ id: string }[]>`INSERT INTO tools.watch_messages (token, at, name, text) VALUES (${token}, ${now}, ${name}, ${text}) RETURNING id`;
        await tx`DELETE FROM tools.watch_messages WHERE token=${token} AND id <= ${Number(inserted!.id) - KEPT_MESSAGES}`;
        await notify(tx, token);
        return snapshot(row, await extras(tx, token));
      });
    },
    async touch(token, sessionId, name) {
      await sql.begin(async transaction => {
        const tx = transaction as unknown as Sql;
        const now = Date.now();
        const [room] = await tx`SELECT 1 FROM tools.watch_rooms WHERE token=${token} AND expires_at > ${now} FOR SHARE`;
        if (!room) throw new WatchError("ROOM_UNAVAILABLE", "This room does not exist or has expired.");
        const [previous] = await tx<{ name: string; seen_at: string }[]>`SELECT name, seen_at FROM tools.watch_presence WHERE token=${token} AND session_id=${sessionId}`;
        await tx`INSERT INTO tools.watch_presence (token, session_id, name, seen_at) VALUES (${token}, ${sessionId}, ${name}, ${now})
          ON CONFLICT (token, session_id) DO UPDATE SET name=EXCLUDED.name, seen_at=EXCLUDED.seen_at`;
        if (!previous || previous.name !== name || Number(previous.seen_at) <= now - PRESENCE_TTL_MS) await notify(tx, token);
      });
    },
    async leave(token, sessionId) {
      await sql.begin(async transaction => {
        const tx = transaction as unknown as Sql;
        const removed = await tx`DELETE FROM tools.watch_presence WHERE token=${token} AND session_id=${sessionId} RETURNING 1`;
        if (removed.length) await notify(tx, token);
      });
    },
    async readiness() { await sql`SELECT token FROM tools.watch_rooms LIMIT 0`; },
    async close() { await sql.end({ timeout: 5 }); },
  };
}
