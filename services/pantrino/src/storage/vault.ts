import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import * as SQLite from "expo-sqlite";
import type { KitchenSync, Notice, OutboxItem, QueuedAction, Tagged } from "../sync/model";

/** One SQLCipher store with a device-only key in the Keychain or Keystore. */
export type Vault = {
  isEmpty(): Promise<boolean>;
  snapshot(): Promise<Tagged<KitchenSync> | null>;
  saveSnapshot(snapshot: KitchenSync): Promise<void>;
  outbox(): Promise<OutboxItem[]>;
  repair(id: string, replacement: { id: string; action: QueuedAction } | null): Promise<void>;
  enqueue(item: Omit<OutboxItem, "seq">): Promise<void>;
  /**
   * Stores a new snapshot with its tag in one value, or keeps the stored one for `null`. Removes the changes the server answered, and keeps a notice for each change it refused.
   * One transaction, so the phone never shows a snapshot without the changes it does not yet contain.
   */
  commit(snapshot: Tagged<KitchenSync> | null, answered: readonly string[], refused: readonly Notice[]): Promise<void>;
  notices(): Promise<Notice[]>;
  dismiss(clientActionId: string): Promise<void>;
  setting(key: string): Promise<string | null>;
  saveSetting(key: string, value: string): Promise<void>;
};

const SECURE = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

/**
 * Raise this when the tables or the stored content change, and add the step from the old layout to `migrate`.
 * The snapshot can be filled again by the next sync, but the outbox holds changes the server has not seen, so a step must keep them.
 */
const SCHEMA_VERSION = 1;
const SCHEMA = `
  create table if not exists settings (key text primary key, value text not null);
  create table if not exists outbox (seq integer primary key autoincrement, client_action_id text not null unique, kitchen_id text not null, queued_at text not null, action text not null);
  create table if not exists notices (client_action_id text primary key, message text not null);
`;
/** After a layout change the next sync downloads everything again, whatever the step did to the stored content. */
const FORGET_TAGS = "update settings set value = case when json_valid(value) then json_remove(value, '$.tag') else value end where key in ('snapshot', 'bodyshop');";

export type LocalVault = Pick<Vault, "snapshot" | "saveSnapshot" | "setting" | "saveSetting">;

const account = encryptedVault("kitchen.db", "kitchen.database-key");
export const vault = account.vault;
export const wipeVault = account.wipe;
export const localVault: LocalVault = encryptedVault("kitchen-local.db", "kitchen.local-database-key").vault;

function encryptedVault(file: string, keyName: string) {
  let opened: SQLite.SQLiteDatabase | undefined;
  let pending = Promise.resolve();

  // Expo transactions also include unrelated statements on this connection.
  // Keep the entire transaction, other operations and explicit wipes in one queue.
  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = pending.then(work);
    pending = next.then(() => undefined, () => undefined);
    return next;
  }

  async function open() {
    const stored = await SecureStore.getItemAsync(keyName, SECURE);
    const key = stored ?? Array.from(Crypto.getRandomBytes(32), byte => byte.toString(16).padStart(2, "0")).join("");
    const db = await SQLite.openDatabaseAsync(file);
    try {
      if (!(await db.getFirstAsync("PRAGMA cipher_version"))) {
        throw new Error("This build has no SQLCipher. Kitchen data would not be encrypted.");
      }
      await db.execAsync(`PRAGMA key = "x'${key}'"`);
      // A missing key can be temporary. SQLCipher must accept the key before we
      // store it, and we must store it before writing the first encrypted page.
      const version = (await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version"))?.user_version;
      if (version === undefined || version > SCHEMA_VERSION) throw new Error("Unsupported kitchen database version.");
      if (!stored) await SecureStore.setItemAsync(keyName, key, SECURE);
      if (version !== SCHEMA_VERSION) await migrate(db);
      return db;
    } catch (error) {
      await db.closeAsync().catch(() => undefined);
      throw error;
    }
  }

  function run<T>(work: (db: SQLite.SQLiteDatabase) => Promise<T>) {
    return serialize(async () => {
      opened ??= await open();
      return work(opened);
    });
  }

  const vault: Vault = {
    isEmpty: () => run(async db => !(await db.getFirstAsync("select 1 from settings union all select 1 from outbox union all select 1 from notices limit 1"))),
    async snapshot() {
      const raw = await this.setting("snapshot");
      return raw ? JSON.parse(raw) as Tagged<KitchenSync> : null;
    },
    async saveSnapshot(snapshot) {
      await this.saveSetting("snapshot", JSON.stringify(snapshot));
    },
    outbox: () => run(async db => {
      const rows = await db.getAllAsync<{ seq: number; client_action_id: string; kitchen_id: string; queued_at: string; action: string }>("select * from outbox order by seq");
      return rows.map((row) => ({ seq: row.seq, clientActionId: row.client_action_id, kitchenId: row.kitchen_id, queuedAt: row.queued_at, action: JSON.parse(row.action) as QueuedAction }));
    }),
    enqueue: (item) => run(async db => {
      await db.runAsync("insert into outbox (client_action_id, kitchen_id, queued_at, action) values (?, ?, ?, ?)", item.clientActionId, item.kitchenId, item.queuedAt, JSON.stringify(item.action));
    }),
    repair: (id, replacement) => run(async db => {
      if (replacement) {
        await db.runAsync("update outbox set client_action_id = ?, action = ? where client_action_id = ?", replacement.id, JSON.stringify(replacement.action), id);
      } else {
        await db.runAsync("delete from outbox where client_action_id = ?", id);
      }
    }),
    commit: (snapshot, answered, refused) => run(async db => {
      await db.withTransactionAsync(async () => {
        if (snapshot) await db.runAsync("insert or replace into settings (key, value) values ('snapshot', ?)", JSON.stringify(snapshot));
        for (const id of answered) await db.runAsync("delete from outbox where client_action_id = ?", id);
        for (const notice of refused) await db.runAsync("insert or replace into notices (client_action_id, message) values (?, ?)", notice.clientActionId, notice.message);
      });
    }),
    notices: () => run(async db => {
      const rows = await db.getAllAsync<{ client_action_id: string; message: string }>("select * from notices order by rowid");
      return rows.map((row) => ({ clientActionId: row.client_action_id, message: row.message }));
    }),
    dismiss: (clientActionId) => run(async db => {
      await db.runAsync("delete from notices where client_action_id = ?", clientActionId);
    }),
    setting: (key) => run(async db => {
      return (await db.getFirstAsync<{ value: string }>("select value from settings where key = ?", key))?.value ?? null;
    }),
    saveSetting: (key, value) => run(async db => {
      await db.runAsync("insert or replace into settings (key, value) values (?, ?)", key, value);
    })
  };

  async function migrate(db: SQLite.SQLiteDatabase): Promise<void> {
    // Version 0: the first builds had no queue time. A queued change gets the time of this upgrade.
    const columns = await db.getAllAsync<{ name: string }>("PRAGMA table_info(outbox)");
    const addQueuedAt = columns.length > 0 && !columns.some((column) => column.name === "queued_at")
      ? `alter table outbox add column queued_at text not null default '${new Date().toISOString()}';`
      : "";
    await db.execAsync(`${addQueuedAt} ${SCHEMA} ${FORGET_TAGS} PRAGMA user_version = ${SCHEMA_VERSION};`);
  }

  /** Deletes this vault and its key. The account vault is the only vault with a public wipe operation. */
  function wipe() {
    return serialize(async () => {
      await opened?.closeAsync();
      opened = undefined;
      await SQLite.deleteDatabaseAsync(file);
      await SecureStore.deleteItemAsync(keyName, SECURE);
    });
  }

  return { vault, wipe };
}
