import type { Sql } from "postgres";

/** Creates the Watch Together table. A second run changes nothing. */
export async function applyWatchSchema(sql: Sql): Promise<void> {
  await sql.unsafe(`
    CREATE SCHEMA IF NOT EXISTS tools;
    CREATE TABLE IF NOT EXISTS tools.watch_rooms (
      token text PRIMARY KEY,
      created_at bigint NOT NULL, updated_at bigint NOT NULL, expires_at bigint NOT NULL,
      version integer NOT NULL DEFAULT 0,
      state jsonb NOT NULL
    );
    CREATE INDEX IF NOT EXISTS watch_rooms_expiry ON tools.watch_rooms (expires_at);
    CREATE TABLE IF NOT EXISTS tools.watch_presence (
      token text NOT NULL REFERENCES tools.watch_rooms(token) ON DELETE CASCADE,
      session_id text NOT NULL, name text NOT NULL, seen_at bigint NOT NULL,
      PRIMARY KEY (token, session_id)
    );
    CREATE INDEX IF NOT EXISTS watch_presence_seen ON tools.watch_presence (seen_at);
    CREATE TABLE IF NOT EXISTS tools.watch_messages (
      id bigserial PRIMARY KEY,
      token text NOT NULL REFERENCES tools.watch_rooms(token) ON DELETE CASCADE,
      at bigint NOT NULL, name text NOT NULL, text text NOT NULL
    );
    CREATE INDEX IF NOT EXISTS watch_messages_room ON tools.watch_messages (token, id);
  `);
}
