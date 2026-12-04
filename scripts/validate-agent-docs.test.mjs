import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./validate-agent-docs.mjs', import.meta.url));
const artifactRoot = fileURLToPath(new URL('../.agents/artifacts/validate-agent-docs/', import.meta.url));
const env = {
  PATH: process.env.PATH,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: path.join(artifactRoot, 'global.gitconfig'),
  GIT_CEILING_DIRECTORIES: artifactRoot,
};

async function repository(t, files) {
  await mkdir(artifactRoot, { recursive: true });
  const directory = await mkdtemp(path.join(artifactRoot, 'repo-'));
  t.after(() => rm(directory, { recursive: true }));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
    await writeFile(path.join(directory, name), content);
  }
  for (const args of [['init', '--quiet'], ['add', '.']]) {
    const result = spawnSync('git', args, { cwd: directory, encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
  }
  return spawnSync(process.execPath, [script], { cwd: directory, encoding: 'utf8', env });
}

const services = {
  'package.json': JSON.stringify({ scripts: { check: 'true' } }),
  'services/api/package.json': JSON.stringify({ scripts: { start: 'true' } }),
  'services/api/src/server.ts': '',
};

test('paths and scripts that exist pass, relative to the doc, its package, or the root', async t => {
  const result = await repository(t, {
    ...services,
    'services/api/README.md': [
      'See `src/server.ts`, `services/api/src/server.ts`, and [root](../../package.json).',
      'Run `pnpm run check`, `pnpm run start`, and `pnpm --dir services/api run start`.',
      'Placeholders such as `products/<name>/index.ts` and URLs such as `https://example.com/a.ts` are skipped.',
    ].join('\n'),
  });
  assert.equal(result.status, 0, result.stderr);
});

test('a missing path, link, or script fails and names the line', async t => {
  const result = await repository(t, {
    ...services,
    'docs/guide.md': [
      'Read `services/api/src/removed.ts`.',
      'Open [the runbook](./missing.md).',
      'Run `pnpm run railway:predeploy`.',
      'Run `pnpm --dir services/api run build`.',
    ].join('\n'),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /docs\/guide\.md:1: path "services\/api\/src\/removed\.ts"/);
  assert.match(result.stderr, /docs\/guide\.md:2: link target "\.\/missing\.md"/);
  assert.match(result.stderr, /docs\/guide\.md:3: script "railway:predeploy"/);
  assert.match(result.stderr, /docs\/guide\.md:4: script "build" is not defined in services\/api\/package\.json/);
});

test('agent instruction files over the byte budget fail validation', async t => {
  const result = await repository(t, {
    ...services,
    'AGENTS.md': 'Run the checks.\n',
    'services/api/AGENTS.md': 'x'.repeat(400),
    '.agents/skills/demo/SKILL.md': 'y'.repeat(200),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Agent instruction files use 616 bytes; the budget is 512/);
  assert.match(result.stderr, /test or lint instead/);
});

const restoredSkill = '.agents/skills/verify-microservices/SKILL.md';

test('restored verification skill has its own byte allowance and shares no budget with other instructions', async t => {
  const result = await repository(t, {
    [restoredSkill]: 'x'.repeat(7021),
    'AGENTS.md': 'y'.repeat(512),
  });
  assert.equal(result.status, 0, result.stderr);
});

test('the restored skill cannot grow even when other instructions are below budget', async t => {
  const result = await repository(t, {
    [restoredSkill]: 'x'.repeat(7020) + 'é',
    'AGENTS.md': 'y'.repeat(10),
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /verify-microservices\/SKILL\.md uses 7022 bytes; its individual budget is 7021/);
});

test('other files beside the restored skill still count toward the shared budget', async t => {
  const result = await repository(t, {
    [restoredSkill]: 'x',
    'AGENTS.md': 'y'.repeat(512),
    '.agents/skills/verify-microservices/features/new.md': 'z',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Agent instruction files use 513 bytes; the budget is 512/);
});

test('an explicit directory needs a package manifest even when the script exists elsewhere', async t => {
  const result = await repository(t, {
    ...services,
    'README.md': 'Run `pnpm --dir services/deleted run check`.',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /README\.md:1: package manifest "services\/deleted\/package\.json" does not exist/);
});

test('quoted explicit package directories resolve their own scripts', async t => {
  const result = await repository(t, {
    ...services,
    'services/with spaces/package.json': JSON.stringify({ scripts: { serve: 'true' } }),
    'README.md': 'Run `pnpm --dir "services/with spaces" run serve`.',
  });
  assert.equal(result.status, 0, result.stderr);
});
