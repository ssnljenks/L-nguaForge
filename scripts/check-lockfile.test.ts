import assert from 'node:assert/strict';
import {test} from 'node:test';
import {diffLockfile, parseBunLock} from './check-lockfile.ts';

const lockText = `{
  "lockfileVersion": 2,
  "workspaces": {
    "": {
      "name": "app",
      "dependencies": {
        "a": "^1.0.0",
        "b": "2.0.0",
      },
      "devDependencies": {
        "c": "^3.0.0",
      },
    },
  },
  "packages": {
    "a": ["a@1.0.1", "", {}, "sha512-x,]"],
  },
}`;

test('parseBunLock tolerates trailing commas but keeps commas inside strings', () => {
  const lock = parseBunLock(lockText) as {
    workspaces: Record<string, {name: string}>;
    packages: Record<string, string[]>;
  };
  assert.equal(lock.workspaces[''].name, 'app');
  assert.equal(lock.packages.a[3], 'sha512-x,]');
});

test('in-sync lockfile reports nothing', () => {
  const pkg = {name: 'app', dependencies: {a: '^1.0.0', b: '2.0.0'}, devDependencies: {c: '^3.0.0'}};
  assert.deepEqual(diffLockfile(pkg, parseBunLock(lockText)), []);
});

test('stale AI Studio lockfile: missing deps, changed range, extra dep and starter name are all reported', () => {
  const pkg = {
    name: 'linguaforge-ilr',
    dependencies: {a: '^1.2.0', d: '^4.0.0'},
    devDependencies: {c: '^3.0.0'},
  };
  const problems = diffLockfile(pkg, parseBunLock(lockText));
  assert.deepEqual(problems, [
    'name: package.json has "linguaforge-ilr", bun.lock has "app"',
    'dependencies: a is "^1.2.0" in package.json, "^1.0.0" in bun.lock',
    'dependencies: d@^4.0.0 is missing from bun.lock',
    'dependencies: b is in bun.lock but not in package.json',
  ]);
});

test('lockfile without a root workspace is out of sync', () => {
  assert.deepEqual(diffLockfile({name: 'x'}, {}), ['bun.lock has no root workspace entry']);
});
