import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'check-js-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const dir of ['scripts', 'src/renderer', 'node_modules/typescript/bin']) {
    mkdirSync(join(cwd, dir), { recursive: true });
  }
  copyFileSync(new URL('./check-js-types.mjs', import.meta.url), join(cwd, 'scripts/check-js-types.mjs'));
  const write = (file, content = '') => writeFileSync(join(cwd, file), content);
  write('node_modules/typescript/bin/tsc', '// This fixture has no diagnostics.');
  const git = (...args) => execFileSync('git', args, { cwd });
  git('init', '--quiet');
  const baseline = 'checkjs-baseline.json';
  const snapshot = data => write(baseline, JSON.stringify(data));
  const check = (update = false, base = '') => spawnSync(process.execPath,
    ['scripts/check-js-types.mjs', ...(update ? ['--update-baseline'] : [])],
    { cwd, encoding: 'utf8', env: { ...process.env, CHECKJS_BASE: base } });
  return { cwd, write, git, snapshot, check, baseline: join(cwd, baseline) };
}

test('check and update both require the shipped baseline', t => {
  const { baseline, check } = fixture(t);
  for (const update of [false, true]) {
    assert.match(check(update).stderr, /ENOENT.*checkjs-baseline/);
    assert.equal(existsSync(baseline), false);
  }
});

test('new Unicode and declaration-backed paths fail both modes', t => {
  const { snapshot, write, check } = fixture(t);
  snapshot({});
  write('src/renderer/Résumé.jsx');
  write('src/renderer/Widget.jsx');
  write('src/renderer/Widget.d.ts');
  for (const update of [false, true]) {
    const result = check(update);
    assert.equal(result.status, 1);
    for (const name of ['Résumé.jsx', 'Widget.jsx']) assert.ok(result.stderr.includes(name));
  }
});

test('conversion prunes a tracked file even before its deletion is staged', t => {
  const { cwd, write, git, snapshot, check, baseline } = fixture(t);
  const file = 'src/renderer/Legacy.jsx';
  write(file);
  git('add', file);
  snapshot({ [file]: 7 });
  rmSync(join(cwd, file));
  assert.match(check().stderr, /stale allowance/);
  assert.equal(check(true).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(baseline)), {});
});

test('PR comparison rejects increases, admissions, and new declaration exceptions', t => {
  const { git, snapshot, check, write } = fixture(t);
  const file = 'src/renderer/Legacy.jsx';
  write(file);
  snapshot({ [file]: 1 });
  git('add', 'checkjs-baseline.json');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base');
  for (const proposal of [{ [file]: 2 }, { [file]: null }, { 'src/renderer/New.js': 0 }]) {
    snapshot(proposal);
    assert.match(check(false, 'HEAD').stderr, /exceeds the PR base/);
  }
  snapshot({ [file]: 0 });
  assert.equal(check(false, 'HEAD').status, 0);
  write(file.replace('.jsx', '.d.ts'));
  assert.match(check().stderr, /new declaration-backed exception/);
});
