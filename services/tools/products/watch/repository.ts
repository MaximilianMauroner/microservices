import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import { applyAction, emptyRoom, pauseUnwatched, WatchError, type RoomAction, type RoomState } from "./domain.js";

const DAY = 86_400_000;
/** A room lives this long after its last change. */
export const ROOM_LIFETIME_MS = 7 * DAY;
export const WATCH_CHANNEL = "watch_rooms";

/** A viewer counts as present this long after their last heartbeat. */
export const PRESENCE_TTL_MS = 40_000;
/** Presence rows this old belong to closed tabs and are deleted. */
const STALE_PRESENCE_MS = 10 * 60_000;
/** What a viewer in the video call sends. Absent when the viewer is not in the call. */
export type CallState = { audio: boolean; video: boolean };
/** What a viewer is doing right now, so the others can see it. */
/** `away`: the page is open but not in front, so the viewer isn't really watching right now. */
export type ViewerStatus = { buffering?: boolean; typing?: boolean; away?: boolean };
export type Viewer = { id: string; name: string; call?: CallState; buffering?: true; typing?: true; away?: true };
/** One call setup message (offer, answer or network candidate) for a single viewer. */
export type CallSignal = { id: number; from: string; body: string };
/** Undelivered call setup messages are useless after this long and get deleted. */
export const SIGNAL_TTL_MS = 60_000;
export const MAX_SIGNAL_LENGTH = 12_000;
export type ChatMessage = { id: number; at: number; name: string; text: string; reply?: { id: number; name: string; text: string } };
export type RoomSnapshot = { token: string; version: number; expiresAt: number; state: RoomState; viewers: Viewer[]; messages: ChatMessage[]; relayAllowed?: boolean };
/** Messages shown to a viewer who joins. Older ones are deleted. */
export const KEPT_MESSAGES = 200;
export const MAX_MESSAGE_LENGTH = 500;
type Row = { token: string; version: number; expires_at: string | number; state: RoomState; relay_allowed?: boolean };
/**
 * A room counts as left when nobody was seen for this long. It is longer than the once-a-minute
 * heartbeat a browser allows a background tab, so someone watching in picture in picture still counts.
 */
export const ABANDONED_MS = 3 * 60_000;

export type WatchRepository = {
  create(options?: { relayAllowed?: boolean }): Promise<RoomSnapshot>;
  open(token: string): Promise<RoomSnapshot | null>;
  act(token: string, action: RoomAction, by?: string | null): Promise<RoomSnapshot>;
  /** Records a heartbeat. Wakes the room only when someone joins or renames. */
  touch(token: string, sessionId: string, name: string, call?: CallState | null, status?: ViewerStatus): Promise<void>;
  /** Passes a call setup message from a present viewer to another present viewer, by their public id. */
  signal(token: string, sessionId: string, to: string, body: string): Promise<void>;
  /** Call setup messages for this viewer after `after`, oldest first. */
  /**
   * Deletes the acknowledged messages, then returns every message still waiting for this viewer.
   * Acknowledging instead of reading past a position means a message whose insert commits late,
   * behind a newer one, is still delivered.
   */
  signals(token: string, sessionId: string, ack: number[]): Promise<CallSignal[]>;
  leave(token: string, sessionId: string): Promise<void>;
  /** Posts a chat message. It bumps the room version, so every viewer's wait returns. */
  say(token: string, name: string, text: string, replyTo?: number | null): Promise<RoomSnapshot>;
  readiness(): Promise<void>;
  close(): Promise<void>;
};

export function roomChangeKey(token: string): string { return createHash("sha256").update(token).digest("hex"); }

function snapshot(row: Row, extra: { viewers: Viewer[]; messages: ChatMessage[] }): RoomSnapshot {
  return { token: row.token, version: Number(row.version), expiresAt: Number(row.expires_at), state: row.state, ...(row.relay_allowed ? { relayAllowed: true } : {}), ...extra };
}
/** Other viewers see a hash, so nobody can end someone else's session. */
export function viewerId(sessionId: string) { return createHash("sha256").update(sessionId).digest("hex").slice(0, 16); }
/** The change key a viewer's signal inbox waits on. */
export function signalKey(token: string, id: string) { return `${token}:call:${id}`; }
const callFlags = (call: CallState | null | undefined) => (call ? (call.audio ? 1 : 0) | (call.video ? 2 : 0) : null);
const statusFlags = (status: ViewerStatus | undefined) => (status?.buffering ? 1 : 0) | (status?.typing ? 2 : 0) | (status?.away ? 4 : 0);

export function createWatchRepository(databaseUrl: string): WatchRepository {
  const sql = connectPostgres(databaseUrl, { max: 4, idle_timeout: 120, connection: { jit: "off" } });
  async function viewers(tx: Sql, token: string): Promise<Viewer[]> {
    const rows = await tx<{ session_id: string; name: string; call_flags: number | null; status: number }[]>`SELECT session_id, name, call_flags, status FROM tools.watch_presence
      WHERE token=${token} AND seen_at > ${Date.now() - PRESENCE_TTL_MS} ORDER BY name, session_id LIMIT 50`;
    return rows.map(row => ({
      id: viewerId(row.session_id), name: row.name,
      ...(row.call_flags === null ? {} : { call: { audio: (row.call_flags & 1) === 1, video: (row.call_flags & 2) === 2 } }),
      ...((row.status & 1) === 1 ? { buffering: true as const } : {}),
      ...((row.status & 2) === 2 ? { typing: true as const } : {}),
      ...((row.status & 4) === 4 ? { away: true as const } : {}),
    }));
  }
  async function messages(tx: Sql, token: string): Promise<ChatMessage[]> {
    const rows = await tx<{ id: string; at: string; name: string; text: string; reply_id: string | null; reply_name: string | null; reply_text: string | null }[]>`SELECT
        recent.id, recent.at, recent.name, recent.text, answered.id AS reply_id, answered.name AS reply_name, left(answered.text, 140) AS reply_text
      FROM (SELECT id, at, name, text, reply_to FROM tools.watch_messages WHERE token=${token} ORDER BY id DESC LIMIT ${KEPT_MESSAGES}) recent
      LEFT JOIN tools.watch_messages answered ON answered.id = recent.reply_to AND answered.token = ${token}
      ORDER BY recent.id`;
    return rows.map(row => ({
      id: Number(row.id), at: Number(row.at), name: row.name, text: row.text,
      ...(row.reply_id !== null ? { reply: { id: Number(row.reply_id), name: row.reply_name ?? "", text: row.reply_text ?? "" } } : {}),
    }));
  }
  const extras = async (tx: Sql, token: string) => ({ viewers: await viewers(tx, token), messages: await messages(tx, token) });
  const notify = (tx: Sql, token: string) => tx`SELECT pg_notify(${WATCH_CHANNEL}, ${roomChangeKey(token)})`;
  /**
   * Who is watching changed. Bumping the version as well means a viewer whose wait starts just
   * after the change still sees it at once, instead of after the wait times out.
   */
  const changed = async (tx: Sql, token: string) => {
    await tx`UPDATE tools.watch_rooms SET version=version+1 WHERE token=${token}`;
    await notify(tx, token);
  };
  return {
    async create(options) {
      const now = Date.now();
      const token = randomBytes(24).toString("hex");
      const relayAllowed = options?.relayAllowed === true;
      // Opportunistic cleanup keeps expired rooms from piling up without a scheduled job.
      await sql`DELETE FROM tools.watch_rooms WHERE token IN (SELECT token FROM tools.watch_rooms WHERE expires_at <= ${now} LIMIT 100)`;
      await sql`DELETE FROM tools.watch_presence WHERE ctid IN (SELECT ctid FROM tools.watch_presence WHERE seen_at <= ${now - ROOM_LIFETIME_MS} LIMIT 1000)`;
      const [row] = await sql<Row[]>`INSERT INTO tools.watch_rooms (token, created_at, updated_at, expires_at, version, state, relay_allowed)
        VALUES (${token}, ${now}, ${now}, ${now + ROOM_LIFETIME_MS}, 0, ${sql.json(emptyRoom(now) as never)}, ${relayAllowed}) RETURNING token, version, expires_at, state, relay_allowed`;
      return snapshot(row!, { viewers: [], messages: [] });
    },
    async open(token) {
      const [row] = await sql<Row[]>`SELECT token, version, expires_at, state, relay_allowed FROM tools.watch_rooms WHERE token=${token} AND expires_at > ${Date.now()}`;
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
    async say(token, name, text, replyTo = null) {
      return sql.begin(async transaction => {
        const tx = transaction as unknown as Sql;
        const now = Date.now();
        const [row] = await tx<Row[]>`UPDATE tools.watch_rooms SET version=version+1, updated_at=${now}, expires_at=${now + ROOM_LIFETIME_MS}
          WHERE token=${token} AND expires_at > ${now} RETURNING token, version, expires_at, state`;
        if (!row) throw new WatchError("ROOM_UNAVAILABLE", "This room does not exist or has expired.");
        await tx`INSERT INTO tools.watch_messages (token, at, name, text, reply_to) VALUES (${token}, ${now}, ${name}, ${text}, ${replyTo})`;
        // Message ids count across all rooms, so the newest messages of this room are kept by rank.
        await tx`DELETE FROM tools.watch_messages WHERE token=${token} AND id < (
          SELECT id FROM tools.watch_messages WHERE token=${token} ORDER BY id DESC OFFSET ${KEPT_MESSAGES - 1} LIMIT 1)`;
        await notify(tx, token);
        return snapshot(row, await extras(tx, token));
      });
    },
    async touch(token, sessionId, name, call = null, status) {
      await sql.begin(async transaction => {
        const tx = transaction as unknown as Sql;
        const now = Date.now();
        const [room] = await tx<{ state: RoomState; updated_at: string }[]>`SELECT state, updated_at FROM tools.watch_rooms WHERE token=${token} AND expires_at > ${now} FOR UPDATE`;
        if (!room) throw new WatchError("ROOM_UNAVAILABLE", "This room does not exist or has expired.");
        const flags = callFlags(call);
        const doing = statusFlags(status);
        const [previous] = await tx<{ name: string; seen_at: string; call_flags: number | null; status: number }[]>`SELECT name, seen_at, call_flags, status FROM tools.watch_presence WHERE token=${token} AND session_id=${sessionId}`;
        // The first viewer back in a room everyone left finds it paused where they all stopped watching.
        if (room.state.playback.playing && !(previous && Number(previous.seen_at) > now - ABANDONED_MS)) {
          const [others] = await tx<{ last: string | null }[]>`SELECT max(seen_at) AS last FROM tools.watch_presence WHERE token=${token} AND session_id <> ${sessionId}`;
          const lastSeen = Math.max(Number(others?.last ?? 0), Number(previous?.seen_at ?? 0)) || Number(room.updated_at);
          const paused = lastSeen <= now - ABANDONED_MS ? pauseUnwatched(room.state, lastSeen, now) : null;
          if (paused) await tx`UPDATE tools.watch_rooms SET state=${tx.json(paused as never)}, version=version+1, updated_at=${now} WHERE token=${token}`;
        }
        await tx`INSERT INTO tools.watch_presence (token, session_id, name, seen_at, call_flags, status) VALUES (${token}, ${sessionId}, ${name}, ${now}, ${flags}, ${doing})
          ON CONFLICT (token, session_id) DO UPDATE SET name=EXCLUDED.name, seen_at=EXCLUDED.seen_at, call_flags=EXCLUDED.call_flags, status=EXCLUDED.status`;
        // Joining or leaving the call starts with an empty inbox, so nothing from an earlier call replays.
        if ((previous?.call_flags ?? null) === null || flags === null) {
          if ((previous?.call_flags ?? null) !== flags) await tx`DELETE FROM tools.watch_signals WHERE token=${token} AND to_id=${viewerId(sessionId)}`;
        }
        // Viewers who left without saying goodbye are cleared out as others come and go.
        await tx`DELETE FROM tools.watch_presence WHERE token=${token} AND seen_at < ${now - STALE_PRESENCE_MS}`;
        if (!previous || previous.name !== name || previous.call_flags !== flags || previous.status !== doing || Number(previous.seen_at) <= now - PRESENCE_TTL_MS) await changed(tx, token);
      });
    },
    async leave(token, sessionId) {
      await sql.begin(async transaction => {
        const tx = transaction as unknown as Sql;
        // The room row is locked first, in the same order as presence updates, so the two never deadlock.
        const [room] = await tx<{ state: RoomState }[]>`SELECT state FROM tools.watch_rooms WHERE token=${token} FOR UPDATE`;
        const removed = await tx`DELETE FROM tools.watch_presence WHERE token=${token} AND session_id=${sessionId} RETURNING 1`;
        if (!removed.length) return;
        // The last one out pauses the room, so it waits for them instead of playing to an empty room.
        const now = Date.now();
        // A background tab beats only once a minute, so a viewer counts as gone only after a long silence.
        const [left] = await tx<{ count: string }[]>`SELECT count(*) AS count FROM tools.watch_presence WHERE token=${token} AND seen_at > ${now - ABANDONED_MS}`;
        const paused = room && Number(left?.count ?? 0) === 0 ? pauseUnwatched(room.state, now, now) : null;
        if (paused) await tx`UPDATE tools.watch_rooms SET state=${tx.json(paused as never)}, updated_at=${now} WHERE token=${token}`;
        await changed(tx, token);
      });
    },
    async signal(token, sessionId, to, body) {
      const now = Date.now();
      const present = await sql<{ session_id: string }[]>`SELECT session_id FROM tools.watch_presence WHERE token=${token} AND seen_at > ${now - PRESENCE_TTL_MS}`;
      const ids = new Set(present.map(row => viewerId(row.session_id)));
      const from = viewerId(sessionId);
      if (!present.some(row => row.session_id === sessionId) || !ids.has(to) || to === from) {
        throw new WatchError("INVALID_ACTION", "That viewer is not in this room.");
      }
      await sql.begin(async transaction => {
        const tx = transaction as unknown as Sql;
        await tx`DELETE FROM tools.watch_signals WHERE id IN (SELECT id FROM tools.watch_signals WHERE at <= ${now - SIGNAL_TTL_MS} LIMIT 500)`;
        await tx`INSERT INTO tools.watch_signals (token, to_id, from_id, at, body) VALUES (${token}, ${to}, ${from}, ${now}, ${body})`;
        await tx`SELECT pg_notify(${WATCH_CHANNEL}, ${roomChangeKey(signalKey(token, to))})`;
      });
    },
    async signals(token, sessionId, ack) {
      const to = viewerId(sessionId);
      if (ack.length) await sql`DELETE FROM tools.watch_signals WHERE token=${token} AND to_id=${to} AND id = ANY(${ack}::bigint[])`;
      const rows = await sql<{ id: string; from_id: string; body: string }[]>`SELECT id, from_id, body FROM tools.watch_signals
        WHERE token=${token} AND to_id=${to} AND at > ${Date.now() - SIGNAL_TTL_MS} ORDER BY id LIMIT 200`;
      return rows.map(row => ({ id: Number(row.id), from: row.from_id, body: row.body }));
    },
    async readiness() { await sql`SELECT token FROM tools.watch_rooms LIMIT 0`; },
    async close() { await sql.end({ timeout: 5 }); },
  };
}
