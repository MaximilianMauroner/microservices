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
  `);
}
