/**
 * Fails when bun.lock does not match package.json. Runs in CI before `bun install`, with no
 * dependencies installed, so it only uses Node built-ins.
 *
 * `bun install --frozen-lockfile` also catches most drift, but its error does not say why it
 * keeps happening here, and it ignores the workspace name. The usual cause is AI Studio writing
 * its stale copy of bun.lock back over the repo on push.
 *
 * Usage: node scripts/check-lockfile.ts [dir]   (exit 0 = in sync, 1 = out of sync)
 */
import {readFileSync} from 'node:fs';
import path from 'node:path';

type DepMap = Record<string, string>;
interface Manifest {
  name?: string;
  dependencies?: DepMap;
  devDependencies?: DepMap;
  optionalDependencies?: DepMap;
  peerDependencies?: DepMap;
}

const HINT =
  'bun.lock is out of sync with package.json. If you pushed from AI Studio, its copy of bun.lock is ' +
  'probably stale: copy bun.lock from GitHub main into AI Studio, or run `bun install` and commit the result.';

/** bun.lock is JSON with trailing commas; strip them outside strings before parsing. */
export function parseBunLock(text: string): {workspaces?: Record<string, Manifest>} {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === '\\') out += text[++i] ?? '';
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === '}' || text[j] === ']') continue;
    }
    out += ch;
  }
  return JSON.parse(out);
}

const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;

/** Returns a list of human-readable differences; empty when in sync. */
export function diffLockfile(pkg: Manifest, lock: {workspaces?: Record<string, Manifest>}): string[] {
  const root = lock.workspaces?.[''];
  if (!root) return ['bun.lock has no root workspace entry'];
  const problems: string[] = [];
  if ((pkg.name ?? '') !== (root.name ?? '')) {
    problems.push(`name: package.json has "${pkg.name ?? ''}", bun.lock has "${root.name ?? ''}"`);
  }
  for (const section of SECTIONS) {
    const want = pkg[section] ?? {};
    const have = root[section] ?? {};
    for (const [dep, range] of Object.entries(want)) {
      if (!(dep in have)) problems.push(`${section}: ${dep}@${range} is missing from bun.lock`);
      else if (have[dep] !== range)
        problems.push(`${section}: ${dep} is "${range}" in package.json, "${have[dep]}" in bun.lock`);
    }
    for (const dep of Object.keys(have)) {
      if (!(dep in want)) problems.push(`${section}: ${dep} is in bun.lock but not in package.json`);
    }
  }
  return problems;
}

function main(): void {
  const dir = path.resolve(process.argv[2] ?? '.');
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as Manifest;
  let lock;
  try {
    lock = parseBunLock(readFileSync(path.join(dir, 'bun.lock'), 'utf8'));
  } catch (err) {
    console.error(`::error file=bun.lock::${HINT}`);
    console.error(`Could not read bun.lock: ${(err as Error).message}`);
    process.exit(1);
  }
  const problems = diffLockfile(pkg, lock);
  if (problems.length === 0) {
    console.log('bun.lock matches package.json.');
    return;
  }
  console.error(`::error file=bun.lock::${HINT}`);
  console.error(HINT);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
