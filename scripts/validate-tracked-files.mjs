import { spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const ignoredResult = spawnSync('git', [
  'ls-files', '--cached', '--ignored', '--exclude-per-directory=.gitignore', '-z',
], { encoding: 'utf8' });

if (ignoredResult.error || ignoredResult.status !== 0) {
  console.error('Unable to check tracked files with Git.');
  console.error(ignoredResult.error?.message || ignoredResult.stderr?.trim() || `Git exited with status ${ignoredResult.status} and signal ${ignoredResult.signal}.`);
  process.exitCode = 1;
} else {
  const ignoredPaths = ignoredResult.stdout.split('\0').filter(Boolean);
  if (ignoredPaths.length > 0) {
    console.error('Tracked files match .gitignore rules:');
    for (const filePath of ignoredPaths) console.error(`  ${JSON.stringify(filePath)}`);
    process.exitCode = 1;
  }

  const trackedResult = spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8' });
  if (trackedResult.error || trackedResult.status !== 0) {
    console.error('Unable to list tracked files with Git.');
    console.error(trackedResult.error?.message || trackedResult.stderr?.trim() || `Git exited with status ${trackedResult.status} and signal ${trackedResult.signal}.`);
    process.exitCode = 1;
  } else {
    const trackedPaths = trackedResult.stdout.split('\0').filter(Boolean);
    const forbiddenEnv = [];
    const secretHits = [];
    const secretPatterns = [
      { label: 'private key PEM header', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
      { label: 'GitHub token', regex: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,})\b/ },
      { label: 'AWS access key ID', regex: /\bAKIA[0-9A-Z]{16}\b/ },
      { label: 'Google API key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
    ];

    for (const filePath of trackedPaths) {
      if (/(?:^|\/)\.env(?:\..+)?$/.test(filePath) && !filePath.endsWith('.env.example')) {
        forbiddenEnv.push(filePath);
      }
      if (filePath === 'scripts/validate-tracked-files.mjs' || filePath === 'scripts/validate-tracked-files.test.mjs') continue;
      let stats;
      try { stats = statSync(filePath); } catch { continue; }
      if (!stats.isFile() || stats.size > 1_000_000) continue;
      const buf = readFileSync(filePath);
      if (buf.includes(0)) continue;
      const text = buf.toString('utf8');
      for (const { label, regex } of secretPatterns) {
        if (regex.test(text)) secretHits.push(`${filePath} (${label})`);
      }
    }

    if (forbiddenEnv.length > 0) {
      console.error('Tracked .env files are forbidden (only .env.example is allowed):');
      for (const filePath of forbiddenEnv) console.error(`  ${JSON.stringify(filePath)}`);
      process.exitCode = 1;
    }
    if (secretHits.length > 0) {
      console.error('Tracked files contain potential secret material:');
      for (const hit of secretHits) console.error(`  ${hit}`);
      process.exitCode = 1;
    }
  }
}
