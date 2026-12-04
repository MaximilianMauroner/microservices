import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const listed = spawnSync('git', ['ls-files', '-z', '--', '*.md'], { encoding: 'utf8' });
if (listed.error || listed.status !== 0) {
  console.error('Unable to list tracked Markdown files with Git.');
  console.error(listed.error?.message || listed.stderr?.trim());
  process.exit(1);
}

const markdownFiles = listed.stdout.split('\0').filter(Boolean);

const AGENT_INSTRUCTION_BUDGET_BYTES = 512;
const instructionAllowances = new Map([
  ['.agents/skills/verify-microservices/SKILL.md', 7021],
]);
const instructionFiles = spawnSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).stdout.split('\0')
  .filter((file) => /(^|\/)(AGENTS|CLAUDE)\.md$|^\.agents\/skills\/|^\.cursor\/rules\//.test(file));
const sharedInstructionFiles = instructionFiles.filter((file) => !instructionAllowances.has(file));
for (const file of instructionFiles) {
  const allowance = instructionAllowances.get(file);
  if (allowance === undefined) continue;
  const bytes = readFileSync(file).length;
  if (bytes > allowance) {
    console.error(`${file} uses ${bytes} bytes; its individual budget is ${allowance}.`);
    process.exitCode = 1;
  }
}
const instructionBytes = sharedInstructionFiles.reduce((total, file) => total + readFileSync(file).length, 0);
if (instructionBytes > AGENT_INSTRUCTION_BUDGET_BYTES) {
  console.error(`Agent instruction files use ${instructionBytes} bytes; the budget is ${AGENT_INSTRUCTION_BUDGET_BYTES}.`);
  console.error(`  Files: ${sharedInstructionFiles.join(', ')}`);
  console.error('  Put an enforceable rule in a test or lint instead. Raise the budget only with a new ablation result.');
  process.exitCode = 1;
}
const scriptsByDir = new Map();
const failures = [];

for (const file of markdownFiles) {
  const text = readFileSync(file, 'utf8');
  const bases = searchBases(file);
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const where = `${file}:${index + 1}`;
    for (const [, target] of line.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/i.test(target) || target.startsWith('#')) continue;
      const relative = decodeURI(target.split('#')[0]);
      if (relative && !existsSync(path.join(path.dirname(file), relative))) {
        failures.push(`${where}: link target ${JSON.stringify(target)} does not exist`);
      }
    }
    for (const [, code] of line.matchAll(/`([^`]+)`/g)) {
      const candidate = code.trim();
      if (!looksLikeRepoPath(candidate)) continue;
      if (!bases.some((base) => existsSync(path.join(base, candidate)))) {
        failures.push(`${where}: path ${JSON.stringify(candidate)} does not exist (searched ${bases.join(', ')})`);
      }
    }
    for (const match of line.matchAll(/\bpnpm(?:\s+--dir\s+("[^"]+"|'[^']+'|\S+))?\s+run\s+([\w:.-]+)/g)) {
      const script = match[2];
      const explicitDir = match[1]?.replace(/^(['"])(.*)\1$/, '$2');
      if (explicitDir && !packageScripts(explicitDir)) {
        failures.push(`${where}: package manifest ${JSON.stringify(path.join(explicitDir, 'package.json'))} does not exist`);
        continue;
      }
      const dirs = explicitDir ? [explicitDir] : [...new Set(['.', bases.at(-2) ?? '.'])];
      const packageDirs = dirs.filter((dir) => packageScripts(dir));
      if (packageDirs.length > 0 && !packageDirs.some((dir) => packageScripts(dir).has(script))) {
        failures.push(`${where}: script ${JSON.stringify(script)} is not defined in ${packageDirs.map((dir) => path.join(dir, 'package.json')).join(' or ')}`);
      }
    }
  });
}

if (failures.length > 0) {
  console.error('Markdown references that do not resolve. Fix the reference or delete the sentence:');
  for (const failure of failures) console.error(`  ${failure}`);
  process.exitCode = 1;
}

function searchBases(file) {
  const bases = [path.dirname(file)];
  for (let dir = path.dirname(file); dir !== '.' && dir !== ''; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, 'package.json'))) { bases.push(dir); break; }
  }
  bases.push('.');
  return [...new Set(bases)];
}

function looksLikeRepoPath(value) {
  if (/[\s<>*{}$|]|^[a-z]+:|^\/|^@|^#|^-|\.\.\./i.test(value)) return false;
  if (!value.includes('/')) return false;
  const last = value.replace(/\/$/, '').split('/').pop();
  return /\.(?:ts|tsx|js|mjs|cjs|json|ya?ml|md|sh|service|toml|sql)$/.test(last);
}

function packageScripts(dir) {
  if (!scriptsByDir.has(dir)) {
    const file = path.join(dir, 'package.json');
    scriptsByDir.set(dir, existsSync(file) ? new Set(Object.keys(JSON.parse(readFileSync(file, 'utf8')).scripts ?? {})) : null);
  }
  return scriptsByDir.get(dir);
}
