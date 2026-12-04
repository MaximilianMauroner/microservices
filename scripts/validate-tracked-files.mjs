import { spawnSync } from 'node:child_process';

const result = spawnSync('git', [
  'ls-files', '--cached', '--ignored', '--exclude-per-directory=.gitignore', '-z',
], { encoding: 'utf8' });

if (result.error || result.status !== 0) {
  console.error('Unable to check tracked files with Git.');
  console.error(result.error?.message || result.stderr?.trim() || `Git exited with status ${result.status} and signal ${result.signal}.`);
  process.exitCode = 1;
} else {
  const ignoredPaths = result.stdout.split('\0').filter(Boolean);
  if (ignoredPaths.length > 0) {
    console.error('Tracked files match .gitignore rules:');
    for (const path of ignoredPaths) console.error(`  ${JSON.stringify(path)}`);
    process.exitCode = 1;
  }
}

const secretPattern = [
  '-----BEGIN (RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----',
  'ghp_[A-Za-z0-9]{36}', 'github_pat_[A-Za-z0-9_]{40,}', 'AKIA[0-9A-Z]{16}', 'AIza[0-9A-Za-z_-]{35}',
].join('|');
const secrets = spawnSync('git', [
  'grep', '-I', '-l', '-E', '-e', secretPattern, '--', '.', ':!scripts/validate-tracked-files.mjs', ':!scripts/validate-tracked-files.test.mjs',
], { encoding: 'utf8' });

if (secrets.status === 0) {
  console.error('Tracked files contain private keys or access tokens:');
  for (const path of secrets.stdout.split('\n').filter(Boolean)) console.error(`  ${JSON.stringify(path)}`);
  process.exitCode = 1;
} else if (secrets.status !== 1) {
  console.error('Unable to scan tracked files for secrets with Git.');
  console.error(secrets.error?.message || secrets.stderr?.trim());
  process.exitCode = 1;
}
