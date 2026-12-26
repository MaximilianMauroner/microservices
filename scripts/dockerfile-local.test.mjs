import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('local images copy the workspace patches before the frozen install', async () => {
  const dockerfile = await readFile(new URL('../Dockerfile.local', import.meta.url), 'utf8');
  const install = dockerfile.indexOf('pnpm install --frozen-lockfile');
  assert(install >= 0);
  assert.match(dockerfile.slice(0, install), /^COPY\s+\.?\/?patches\/?\s+\.\/patches\/?\s*$/m);
});
