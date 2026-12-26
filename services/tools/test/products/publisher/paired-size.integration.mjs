import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import postgres from 'postgres';
import { backup, configuration, preflight, restore, verify } from '../../../products/publisher/scripts/release-paired-backup.mjs';

// Like paired-restore.integration.mjs, run separately with fresh disposable release fixtures.
test('paired recovery works when the database exceeds the single-string limit', async t => {
  const source = configuration(process.env);
  const target = configuration(process.env, true);
  const root = join(tmpdir(), 'agent-scratch/microservices/publisher-restore');
  await mkdir(root, { recursive: true });
  const stage = await mkdtemp(join(root, 'size-'));
  t.after(() => rm(stage, { recursive: true, force: true }));
  const directory = join(stage, 'backup');
  assert.equal((await preflight(source, [stage])).releaseReady, true);
  const sql = postgres(source.databaseUrl, { max: 1 });
  try {
    await sql`create table tools.backup_fixture (id int primary key, picture bytea)`;
  } catch (error) {
    await sql.end();
    throw error;
  }
  t.after(async () => {
    try { await sql`drop table tools.backup_fixture`; } finally { await sql.end(); }
  });
  await sql`insert into tools.backup_fixture select i, decode(repeat('ab', 4096), 'hex') from generate_series(1, 16) i`;

  // Each hex-encoded picture fits, but the 128 KiB of rows together cannot.
  const limit = 64 * 1024;
  const { stringify, parse } = JSON;
  t.mock.method(JSON, 'stringify', (...args) => {
    const result = stringify(...args);
    if (result?.length > limit) throw new RangeError('Invalid string length');
    return result;
  });
  t.mock.method(JSON, 'parse', (value, ...args) => {
    if (value.length > limit) throw new RangeError('Invalid string length');
    return parse(value, ...args);
  });

  await backup(source, [stage], directory);
  assert.equal((await verify(source, directory, { source: true })).verified, true);
  assert.equal((await restore(target, directory)).verified, true);
  const restored = postgres(target.databaseUrl, { max: 1 });
  t.after(() => restored.end());
  const [{ bytes }] = await restored`select sum(length(picture))::int as bytes from tools.backup_fixture`;
  assert.equal(bytes, 16 * 4096);
  await restored`update tools.backup_fixture set picture = set_byte(picture, 0, 0) where id = 1`;
  await assert.rejects(verify(target, directory), /restored canonical rows/);
});
