import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import postgres from 'postgres';
import { createMetadataBackedUploadStorage, createPostgresUploadStorage } from '../../../products/publisher/postgres-storage.ts';
import { createS3BodyStorage } from '../../../products/publisher/storage.ts';
import { backup, configuration, preflight, restore, verify } from '../../../products/publisher/scripts/release-paired-backup.mjs';

// Run with node --import tsx --test against disposable RELEASE_* and fresh RELEASE_RESTORE_* fixtures.
test('restore the current pointer and every retained body into independent storage', async t => {
  const source = configuration(process.env);
  const target = configuration(process.env, true);
  const root = join(tmpdir(), 'agent-scratch/microservices/publisher-restore');
  await mkdir(root, { recursive: true });
  const stage = await mkdtemp(join(root, 'stage-'));
  t.after(() => rm(stage, { recursive: true, force: true }));
  const directory = join(stage, 'backup');
  assert.equal((await preflight(source, [stage])).releaseReady, true);
  const storage = createPostgresUploadStorage({ ...source, ...source.credentials }, source.databaseUrl);
  t.after(() => storage.close());
  const owner = storage.owner('restore-fixture');
  const id = randomBytes(24).toString('base64url');
  const file = join(stage, 'fixture.html');
  const versions = new Map();
  for (const body of ['original', 'replacement', 'current']) {
    await writeFile(file, body);
    await owner.putHtml(id, file, { originalName: 'fixture.html', bytes: Buffer.byteLength(body),
      sha256: createHash('sha256').update(body).digest('hex') });
    const stored = await owner.getHtml(id, { headOnly: true });
    stored.body.destroy();
    versions.set(stored.version, body);
  }
  assert.equal(versions.size, 3);
  const saved = await backup(source, [stage], directory);
  await owner.deleteUpload(id);
  assert.equal(await owner.getHtml(id), null);
  const restored = await restore(target, directory);
  assert.equal(restored.objects, saved.objects);
  assert.equal((await verify(target, directory)).verified, true);
  const bodies = createS3BodyStorage({ ...target, ...target.credentials });
  const recovered = createMetadataBackedUploadStorage(bodies, postgres(target.databaseUrl, { max: 1 }));
  t.after(() => recovered.close());
  const active = await recovered.owner('restore-fixture').getHtml(id);
  assert.equal(await active.body.transformToString(), 'current');
  assert.equal(await recovered.owner('another-owner').getHtml(id), null);
  for (const [objectKey, body] of versions) {
    const stored = await bodies.getHtml(id, { objectKey });
    assert.equal(await stored.body.transformToString(), body);
  }
});
