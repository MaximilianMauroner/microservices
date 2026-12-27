import type { Sql } from "postgres";

/** Creates the Watch Together tables. A second run changes nothing. */
export async function applyWatchSchema(sql: Sql): Promise<void> {
  await sql.begin(async transaction => {
    await transaction`SELECT pg_advisory_xact_lock(hashtextextended('tools.watch_schema', 0))`;
    await transaction.unsafe(`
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
    -- Null when the viewer is not in the call; otherwise bit 1 = microphone on, bit 2 = camera on.
    ALTER TABLE tools.watch_presence ADD COLUMN IF NOT EXISTS call_flags smallint;
    -- Short-lived call setup messages between two viewers. Video and audio never pass the server.
    CREATE TABLE IF NOT EXISTS tools.watch_signals (
      id bigserial PRIMARY KEY,
      token text NOT NULL REFERENCES tools.watch_rooms(token) ON DELETE CASCADE,
      to_id text NOT NULL, from_id text NOT NULL, at bigint NOT NULL, body text NOT NULL
    );
    CREATE INDEX IF NOT EXISTS watch_signals_inbox ON tools.watch_signals (token, to_id, id);
    CREATE INDEX IF NOT EXISTS watch_signals_age ON tools.watch_signals (at);
    -- What a viewer is doing right now: bit 1 = their video is buffering, bit 2 = typing in the chat.
    ALTER TABLE tools.watch_presence ADD COLUMN IF NOT EXISTS status smallint NOT NULL DEFAULT 0;
    -- The message a chat message answers, if any.
    ALTER TABLE tools.watch_messages ADD COLUMN IF NOT EXISTS reply_to bigint;
    -- Whether this room issues relay access for WebRTC calls.
    -- Existing rooms keep relay access; new rooms default to false.
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'tools' AND table_name = 'watch_rooms' AND column_name = 'relay_allowed'
      ) THEN
        ALTER TABLE tools.watch_rooms ADD COLUMN relay_allowed boolean NOT NULL DEFAULT true;
        ALTER TABLE tools.watch_rooms ALTER COLUMN relay_allowed SET DEFAULT false;
      END IF;
    END $$;
  `);
  });
}
