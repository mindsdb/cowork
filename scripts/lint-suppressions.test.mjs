import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./lint-suppressions.mjs', import.meta.url));

test('compare each file and rule against the PR base', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'lint-suppressions-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd });
  const check = (base, ...args) => spawnSync(process.execPath, [script, base, ...args], { cwd, encoding: 'utf8' });
  const save = (baseline) => writeFileSync(join(cwd, 'eslint-suppressions.json'), JSON.stringify(baseline));
  git('init', '--quiet');
  const commit = () => git('-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-qm', 'fixture');
  commit();
  writeFileSync(join(cwd, 'a.js'), '');
  writeFileSync(join(cwd, 'b.js'), '');
  const original = { 'a.js': { 'no-empty': { count: 2 } } };
  save(original);
  assert.equal(check('HEAD').status, 0); // Initial baseline
  assert.notEqual(check('missing-revision').status, 0);
  git('add', 'eslint-suppressions.json');
  commit();

  save({ 'a.js': { 'no-empty': { count: 1 } } });
  const reduced = check('HEAD');
  assert.equal(reduced.status, 0);
  assert.match(reduced.stdout, /1 in 1 files/);
  for (const additions of [
    { 'a.js': { 'no-empty': { count: 3 } } },
    { 'a.js': { 'no-debugger': { count: 2 } } },
    { 'b.js': { 'no-empty': { count: 2 } } },
  ]) {
    save(additions);
    const result = check('HEAD');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /suppressions increased/);
  }

  // A conversion to TypeScript keeps the count, only once the old file is gone.
  writeFileSync(join(cwd, 'a.ts'), '');
  save({ 'a.ts': { 'no-empty': { count: 2 } } });
  assert.match(check('HEAD').stderr, /suppressions increased/);
  rmSync(join(cwd, 'a.js'));
  assert.equal(check('HEAD').status, 0);
  save({ 'a.ts': { 'no-empty': { count: 3 } } });
  assert.match(check('HEAD').stderr, /increased from 2 to 3/);

  save(original);
  const deleted = check('');
  assert.equal(deleted.status, 1);
  assert.match(deleted.stderr, /npm run lint:prune/);
  assert.equal(deleted.stdout, '');

  const accessibility = 'oxlint-suppressions.json';
  writeFileSync(join(cwd, accessibility), JSON.stringify({ 'b.js': { 'jsx-a11y/alt-text': { count: 1 } } }));
  assert.equal(check('HEAD', accessibility).status, 0);
  git('add', accessibility);
  commit();
  writeFileSync(join(cwd, accessibility), JSON.stringify({ 'b.js': { 'jsx-a11y/alt-text': { count: 2 } } }));
  assert.match(check('HEAD', accessibility).stderr, /suppressions increased/);
});
