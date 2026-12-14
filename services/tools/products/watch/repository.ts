import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { connectPostgres } from "../../platform/database/runtime-postgres.js";
import { applyAction, emptyRoom, WatchError, type RoomAction, type RoomState } from "./domain.js";

const DAY = 86_400_000;
/** A room lives this long after its last change. */
export const ROOM_LIFETIME_MS = 7 * DAY;
export const WATCH_CHANNEL = "watch_rooms";

export type RoomSnapshot = { token: string; version: number; expiresAt: number; state: RoomState };
type Row = { token: string; version: number; expires_at: string | number; state: RoomState };

export type WatchRepository = {
  create(): Promise<RoomSnapshot>;
  open(token: string): Promise<RoomSnapshot | null>;
  act(token: string, action: RoomAction): Promise<RoomSnapshot>;
  readiness(): Promise<void>;
  close(): Promise<void>;
};

export function roomChangeKey(token: string): string { return createHash("sha256").update(token).digest("hex"); }

function snapshot(row: Row): RoomSnapshot {
  return { token: row.token, version: Number(row.version), expiresAt: Number(row.expires_at), state: row.state };
}

export function createWatchRepository(databaseUrl: string): WatchRepository {
  const sql = connectPostgres(databaseUrl, { max: 4, idle_timeout: 120, connection: { jit: "off" } });
  return {
    async create() {
      const now = Date.now();
      const token = randomBytes(24).toString("hex");
      // Opportunistic cleanup keeps expired rooms from piling up without a scheduled job.
      await sql`DELETE FROM tools.watch_rooms WHERE token IN (SELECT token FROM tools.watch_rooms WHERE expires_at <= ${now} LIMIT 100)`;
      const [row] = await sql<Row[]>`INSERT INTO tools.watch_rooms (token, created_at, updated_at, expires_at, version, state)
        VALUES (${token}, ${now}, ${now}, ${now + ROOM_LIFETIME_MS}, 0, ${sql.json(emptyRoom(now) as never)}) RETURNING token, version, expires_at, state`;
      return snapshot(row!);
    },
    async open(token) {
      const [row] = await sql<Row[]>`SELECT token, version, expires_at, state FROM tools.watch_rooms WHERE token=${token} AND expires_at > ${Date.now()}`;
      return row ? snapshot(row) : null;
    },
    async act(token, action) {
      return sql.begin(async transaction => {
        const tx = transaction as unknown as Sql;
        const now = Date.now();
        const [row] = await tx<Row[]>`SELECT token, version, expires_at, state FROM tools.watch_rooms WHERE token=${token} AND expires_at > ${now} FOR UPDATE`;
        if (!row) throw new WatchError("ROOM_UNAVAILABLE", "This room does not exist or has expired.");
        const next = applyAction(row.state, action, now, randomUUID);
        if (!next) return snapshot(row);
        const [saved] = await tx<Row[]>`UPDATE tools.watch_rooms SET state=${tx.json(next as never)}, version=version+1, updated_at=${now}, expires_at=${now + ROOM_LIFETIME_MS}
          WHERE token=${token} RETURNING token, version, expires_at, state`;
        await tx`SELECT pg_notify(${WATCH_CHANNEL}, ${roomChangeKey(token)})`;
        return snapshot(saved!);
      });
    },
    async readiness() { await sql`SELECT token FROM tools.watch_rooms LIMIT 0`; },
    async close() { await sql.end({ timeout: 5 }); },
  };
}
