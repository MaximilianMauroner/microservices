import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./validate-tracked-files.mjs', import.meta.url));
const artifactRoot = fileURLToPath(new URL('../.agents/artifacts/validate-tracked-files/', import.meta.url));
const env = {
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: path.join(artifactRoot, 'global.gitconfig'),
  GIT_CEILING_DIRECTORIES: artifactRoot,
};

function git(directory, ...args) {
  const result = spawnSync('git', args, { cwd: directory, encoding: 'utf8', env });
  assert.equal(result.status, 0, result.error?.message || result.stderr);
}

async function repository(t) {
  await mkdir(artifactRoot, { recursive: true });
  const directory = await mkdtemp(path.join(artifactRoot, 'repo-'));
  t.after(() => rm(directory, { recursive: true }));
  git(directory, 'init', '--quiet');
  return directory;
}

function validate(directory, environment = env) {
  return spawnSync(process.execPath, [script], { cwd: directory, encoding: 'utf8', env: environment });
}

test('a tracked private key fails validation', async t => {
  const directory = await repository(t);
  await writeFile(path.join(directory, 'leak.txt'), '-----BEGIN PRIVATE KEY-----\nabc\n');
  git(directory, 'add', 'leak.txt');

  const result = validate(directory);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /private keys or access tokens/);
  assert.match(result.stderr, /leak\.txt/);
});
