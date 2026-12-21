#!/usr/bin/env node
// Runs a built computer helper (the Windows CoworkComputerHelper.exe, or the Mac
// helper) against the shared contract in src/main/__fixtures__/computer-contract:
// it spawns the helper the way src/main/computer-helper.ts does, waits for
// `ready`, and checks the answers' keys and JSON types against the fixtures.
//
//   node scripts/computer-helper-contract-check.mjs <helper> [--notepad]
//
// --notepad (Windows only) also opens Notepad and requires real answers for it:
// a frame of the screen and of its window that isn't held, its element table by
// its name and by its exe, then types into its editor with el_type, reads the
// text back and closes it.
// No dependencies. Exits non-zero with a message per failed check.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = join(ROOT, 'src', 'main', '__fixtures__', 'computer-contract');
const REQUEST_TIMEOUT_MS = 20_000;

/** The JSON kind of a value, every number as one kind. */
export function kind(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'boolean') return 'bool';
  return typeof v; // 'number' | 'string' | 'object'
}

/**
 * Differences between a fixture and an answer: every fixture key present with the
 * same kind (a null on either side matches anything), recursively, array items
 * against the fixture's first item; keys the fixture lacks are reported unless
 * listed in `extras` as "$.path.key".
 */
export function shapeDiff(expected, actual, at = '$', extras = new Set()) {
  const out = [];
  if (expected === null || actual === null || expected === undefined || actual === undefined) return out;
  if (kind(expected) !== kind(actual)) {
    out.push(`${at}: contract has ${kind(expected)}, helper sent ${kind(actual)}`);
    return out;
  }
  if (kind(expected) === 'object') {
    for (const k of Object.keys(expected)) {
      if (!(k in actual)) out.push(`${at}.${k} is missing`);
      else out.push(...shapeDiff(expected[k], actual[k], `${at}.${k}`, extras));
    }
    for (const k of Object.keys(actual)) {
      if (!(k in expected) && !extras.has(`${at}.${k}`)) out.push(`${at}.${k} is not in the contract`);
    }
  } else if (kind(expected) === 'array' && expected.length > 0) {
    actual.forEach((item, i) => out.push(...shapeDiff(expected[0], item, `${at}[${i}]`, extras)));
  }
  return out;
}

/** The helper's observe answer is the bridge's minus `ok`, plus what main keeps for itself. */
export const HELPER_EXTRAS = new Set(['$.frame.capture', '$.frame.geometry', '$.elements.blocked', '$.elements.text', '$.elements.other_windows']);

export function fixture(name) {
  const json = JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));
  delete json.ok;
  return json;
}

/** A line-protocol client over the helper's stdin and stdout. */
class Helper {
  constructor(exe) {
    this.child = spawn(exe, ['--owner-pid', String(process.pid)], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.next = 1;
    this.pending = new Map();
    this.events = [];
    this.waiters = [];
    this.stderr = '';
    this.child.stderr.on('data', (d) => { this.stderr += d.toString(); });
    this.exited = new Promise((res) => this.child.on('exit', (code, signal) => res({ code, signal })));
    createInterface({ input: this.child.stdout }).on('line', (line) => this.#line(line));
  }

  #line(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { console.error(`non-JSON line from helper: ${line.slice(0, 200)}`); return; }
    if (msg.event) {
      this.events.push(msg);
      this.waiters = this.waiters.filter((w) => !(w.name === msg.event && (w.resolve(msg), true)));
      return;
    }
    const p = this.pending.get(msg.id);
    if (p) { this.pending.delete(msg.id); clearTimeout(p.timer); p.resolve(msg); }
  }

  event(name, ms = 15_000) {
    const seen = this.events.find((e) => e.event === name);
    if (seen) return Promise.resolve(seen);
    return new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error(`no ${name} event in ${ms} ms. stderr:\n${this.stderr}`)), ms);
      this.waiters.push({ name, resolve: (m) => { clearTimeout(timer); res(m); } });
    });
  }

  /** The whole response: {id, ok, result} or {id, ok: false, error, message}. */
  request(method, params = {}) {
    const id = this.next++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`${method} got no answer in ${REQUEST_TIMEOUT_MS} ms`)); }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve: res, timer });
      this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  async close() {
    this.child.stdin.end();
    const t = setTimeout(() => this.child.kill(), 5_000);
    const r = await this.exited;
    clearTimeout(t);
    return r;
  }
}

const failures = [];
function check(name, ok, detail = '') {
  if (ok) console.log(`ok   ${name}`);
  else { console.log(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`); failures.push(name); }
}
function checkShape(name, expected, actual) {
  const diff = shapeDiff(expected, actual, '$', HELPER_EXTRAS);
  check(name, diff.length === 0, diff.join('\n     '));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Why an observe answer isn't a real frame (held, missing, not a JPEG), or null when it is. */
export function frameProblem(answer) {
  if (!answer?.ok) return `failed: ${answer?.error ?? '?'} ${answer?.message ?? ''}`.trim();
  const r = answer.result;
  if (r?.frames_held) return `held: ${r.frames_held.reason}`;
  const jpeg = r?.frame?.jpeg_b64;
  if (typeof jpeg !== 'string') return 'no picture';
  if (!Buffer.from(jpeg, 'base64').subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))) return 'not a JPEG';
  return null;
}

/** `--probe`'s answer as main reads it (readHelperProbe): the last stdout line, three booleans. */
export function readProbe(stdout) {
  try {
    const p = JSON.parse(String(stdout).trim().split('\n').pop() || '');
    return ['screen', 'accessibility', 'stop_controls'].every((k) => typeof p[k] === 'boolean') ? p : null;
  } catch {
    return null;
  }
}

function statusShape(s, where) {
  check(`${where}: version is 1`, s?.version === 1, JSON.stringify(s?.version));
  check(`${where}: permissions`, kind(s?.permissions?.screen) === 'bool' && kind(s?.permissions?.accessibility) === 'bool');
  check(`${where}: displays`, Array.isArray(s?.displays) && s.displays.length > 0 && s.displays.every((d) =>
    ['id', 'x', 'y', 'width_pt', 'height_pt', 'scale'].every((k) => kind(d[k]) === 'number') && kind(d.main) === 'bool'),
  JSON.stringify(s?.displays));
  for (const k of ['tap', 'stop_controls', 'busy']) check(`${where}: ${k} is a bool`, kind(s?.[k]) === 'bool');
  check(`${where}: talk`, ['hotkey', 'tap', 'none', 'fn', 'event_tap'].includes(s?.talk) || kind(s?.talk) === 'string', JSON.stringify(s?.talk));
}

async function notepad(helper) {
  if (process.platform !== 'win32') {
    check('--notepad needs Windows', false);
    return;
  }
  const np = spawn('notepad.exe', [], { detached: true, stdio: 'ignore' });
  np.unref();
  try {
    let read = null;
    for (let i = 0; i < 20 && !read; i++) {
      await sleep(500);
      const r = await helper.request('observe', { frame: false, text: true, target_app: 'Notepad' });
      if (r.ok && r.result?.elements?.items?.some((it) => ['textarea', 'textfield'].includes(it.role))) read = r.result;
    }
    check('notepad: element table lists its editor', !!read, 'no textarea/textfield in Notepad within 10 s');
    if (!read) return;
    // Notepad is up: from here a held frame or element_missing is a failure, not a quiet runner.
    const byExe = await helper.request('observe', { frame: false, target_app: 'notepad.exe' });
    check('notepad: target_app by exe reads Notepad', byExe.ok && byExe.result?.elements?.bundle === 'notepad.exe', JSON.stringify(byExe).slice(0, 300));
    const screen = await helper.request('observe', {});
    check('notepad: observe {} is a real frame', frameProblem(screen) === null, frameProblem(screen) ?? '');
    const own = await helper.request('observe', { window: true, target_app: 'Notepad' });
    check('notepad: observe {window:true} is a real frame of it', frameProblem(own) === null && own.result?.elements?.bundle === 'notepad.exe',
      frameProblem(own) ?? JSON.stringify(own.result?.elements?.bundle));
    const editor = read.elements.items.find((it) => it.role === 'textarea') ?? read.elements.items.find((it) => it.role === 'textfield');
    const text = 'Hello from Cowork';
    const act = await helper.request('act', {
      commands: [{ op: 'el_type', n: editor.n, text }],
      table_id: read.elements.table_id,
    });
    const r0 = act.result?.results?.[0];
    check('notepad: el_type answered ok', act.ok && r0?.ok === true, JSON.stringify(act));
    const observedValue = r0?.observed?.value;
    let seen = typeof observedValue === 'string' && observedValue.includes(text);
    for (let i = 0; i < 6 && !seen; i++) {
      await sleep(300);
      const again = await helper.request('observe', { frame: false, text: true, target_app: 'Notepad' });
      const items = again.result?.elements?.items ?? [];
      const lines = again.result?.elements?.text?.lines ?? [];
      seen = items.some((it) => typeof it.value === 'string' && it.value.includes(text))
        || lines.some((l) => typeof l.text === 'string' && l.text.includes(text));
    }
    check('notepad: the typed text reads back', seen, `via ${r0?.via ?? '?'}`);
    // v1.10 (ENG-5836): a window step on Notepad by its handle, then a menu path in it.
    const listed = await helper.request('windows');
    const mine = listed.result?.windows?.find((w) => /notepad/i.test(`${w.app} ${w.title}`) && typeof w.id === 'number');
    check('notepad: windows lists its handle', !!mine, JSON.stringify(listed.result?.windows ?? []).slice(0, 300));
    if (mine) {
      const tiled = await helper.request('window', { op: 'tile', side: 'left', id: mine.id });
      check('notepad: window tile left', tiled.ok && tiled.result?.ok === true && tiled.result?.frame?.x <= mine.x + 20, JSON.stringify(tiled).slice(0, 300));
      const bad = await helper.request('window', { op: 'spin', id: mine.id });
      check('notepad: an unknown window op is bad_command', bad.ok && bad.result?.error === 'bad_command', JSON.stringify(bad).slice(0, 200));
      await helper.request('window', { op: 'raise', id: mine.id });
      const menu = await helper.request('menu', { path: ['Help', 'Nothing Like This'] });
      check('notepad: a menu path that is not there is element_missing', menu.ok && ['element_missing', 'no_menu'].includes(menu.result?.error), JSON.stringify(menu).slice(0, 200));
    }
  } finally {
    spawnSync('taskkill', ['/IM', 'notepad.exe', '/F'], { stdio: 'ignore' });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const exe = args.find((a) => !a.startsWith('--'));
  if (!exe) {
    console.error('usage: node scripts/computer-helper-contract-check.mjs <helper> [--notepad]');
    process.exit(2);
  }
  if (!existsSync(exe)) {
    console.error(`no helper at ${exe}`);
    process.exit(2);
  }
  const version = spawnSync(exe, ['--version'], { encoding: 'utf8', timeout: 15_000 });
  check('--version prints the protocol', /^CoworkComputerHelper protocol 1\s*$/.test(version.stdout ?? ''), JSON.stringify(version.stdout));
  const probe = spawnSync(exe, ['--probe'], { encoding: 'utf8', timeout: 15_000 });
  check('--probe prints its permissions and exits 0', probe.status === 0 && readProbe(probe.stdout ?? '') !== null, JSON.stringify(probe.stdout));

  const helper = new Helper(resolve(exe));
  try {
    const ready = await helper.event('ready');
    statusShape(ready, 'ready');
    const status = await helper.request('status');
    check('status answers ok', status.ok === true, JSON.stringify(status));
    statusShape(status.result, 'status');

    const windows = await helper.request('windows');
    check('windows', windows.ok && Array.isArray(windows.result?.windows), JSON.stringify(windows).slice(0, 400));

    const elementsOnly = await helper.request('observe', { frame: false });
    check('observe {frame:false} answers ok', elementsOnly.ok === true, JSON.stringify(elementsOnly).slice(0, 400));
    if (elementsOnly.ok) {
      checkShape('observe {frame:false} matches observe-elements-only.json', fixture('observe-elements-only.json'), elementsOnly.result);
      check('observe {frame:false} has no picture', elementsOnly.result.frame?.jpeg_b64 === null);
    }

    const full = await helper.request('observe', {});
    check('observe {} answers ok', full.ok === true, JSON.stringify(full).slice(0, 400));
    if (full.ok) {
      checkShape('observe {} matches observe.json', fixture('observe.json'), full.result);
      const f = full.result.frame;
      if (f) {
        check('observe {}: a JPEG', typeof f.jpeg_b64 === 'string' && Buffer.from(f.jpeg_b64, 'base64').subarray(0, 2).equals(Buffer.from([0xff, 0xd8])));
        check('observe {}: long edge at most 1280', Math.max(f.width, f.height) <= 1280, `${f.width}x${f.height}`);
      } else {
        check('observe {}: a frame or a held reason', !!full.result.frames_held, JSON.stringify(full.result.frames_held));
      }
    }

    const win = await helper.request('observe', { window: true, elements: false, skip_own: true });
    if (win.ok) {
      checkShape('observe {window:true} matches observe-window.json', fixture('observe-window.json'), win.result);
      if (win.result.frame) check('observe {window:true}: long edge at most 768', Math.max(win.result.frame.width, win.result.frame.height) <= 768);
    } else {
      // A runner with no app window on screen answers this way; anything else is wrong.
      check('observe {window:true} without a window says element_missing', win.error === 'element_missing', JSON.stringify(win));
    }
    const bad = await helper.request('observe', { window: true, frame: false });
    check('observe {window:true, frame:false} is refused', bad.ok === false && bad.error === 'bad_request', JSON.stringify(bad));

    // Windows' key names (contract v1.6): `delete` is the Delete key.
    const chord = await helper.request('act', { commands: [{ op: 'press', keys: ['ctrl', 'alt', 'delete'] }, { op: 'wait', ms: 0 }] });
    const c = chord.result?.results ?? [];
    const actKeys = Object.keys(fixture('act-response.json')).sort().join(',');
    check('act answer has the keys of act-response.json', chord.ok === true && Object.keys(chord.result ?? {}).sort().join(',') === actKeys,
      JSON.stringify(chord).slice(0, 400));
    check('act refuses ctrl+alt+delete', c[0]?.ok === false && c[0]?.error === 'refused_chord', JSON.stringify(c[0]));
    check('act skips after a refusal', c[1]?.ok === false && c[1]?.error === 'skipped', JSON.stringify(c[1]));

    const badCmd = await helper.request('act', { commands: [{ op: 'eval' }] });
    const b = badCmd.result?.results?.[0];
    check('act refuses an unknown op', b?.ok === false && b?.error === 'bad_command', JSON.stringify(b));

    const unknown = await helper.request('frobnicate');
    check('an unknown method is bad_command', unknown.ok === false && unknown.error === 'bad_command', JSON.stringify(unknown));

    if (args.includes('--notepad')) await notepad(helper);
  } catch (e) {
    check('helper session', false, e instanceof Error ? e.message : String(e));
  } finally {
    const exit = await helper.close();
    check('exits 0 when stdin closes', exit.code === 0, JSON.stringify(exit));
  }

  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nall checks passed');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
