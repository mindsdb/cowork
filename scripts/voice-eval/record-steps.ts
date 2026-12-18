/* Records voice_agent.step/1 episodes for cowork-server's evals/voice_agent
   step set (ENG-5770), with the desktop app's own observe code:
   createComputerNav (candidate cutting, acting, dry run) on the
   computer-control helper (ENG-5748: its element table, element actions and
   window frames, through the bridge's own ComputerOps) for apps, and the
   in-app browser's page reader (pageWorldSource, pageAnswer) with
   paneCandidates for web pages, driven in a throwaway Chrome over CDP.

   Each episode is a scripted task: at every step the expected tool is
   written down by hand (a label to find among the candidates), then the
   step is acted on so the next state is real. Steps that would change
   anything for real (a setting, an event, a note, a call, an order) are
   recorded but never acted on: the episode ends there. Dry run is on.

   Needs the helper built (swift build in native/computer-helper),
   Accessibility (and Screen Recording, for frames) for the terminal that
   runs it, Google Chrome, and Zoom signed in.
   It sets apps back as it found them: closes the Finder windows and the
   Notes window it opened, quits Calendar and Zoom when it started them, and
   puts System Settings back on Screen & System Audio Recording.

   Run (macOS): npx jiti scripts/voice-eval/record-steps.ts <out.jsonl> <metrics.json> [episode id prefixes...]
   The episodes go to cowork-server's evals/voice_agent/datasets/steps/. */
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  createComputerNav, cutCandidates, paneCandidates,
  type Candidate, type HelperItem, type PaneDriver,
} from '../../src/main/computer-nav';
import { createComputerOps, type ComputerOps } from '../../src/main/computer-bridge';
import { ComputerHelper, helperBinaryPath } from '../../src/main/computer-helper';
import { pageAnswer, pageWorldSource, type RawSnapshot } from '../../src/main/browser-page-script';
import { createTaskState } from '../../src/renderer/cowork/lib/voice/taskState';
import { stepState, STEP_FORMAT } from '../../src/renderer/cowork/lib/voice/computerNav';

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Fixtures live beside this script; the throwaway Finder folder and Chrome
// profile go in a temp folder of their own, removed at the end.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORK = mkdtempSync(path.join(os.tmpdir(), 'voice-eval-'));
const FIXTURE = `${WORK}/voice-eval-fixture`;
// VOICE_EVAL_TREES=<file>: every raw tree read, for replaying the cut later.
// It holds what's on screen unredacted: keep it local, never commit it.
const TREES = process.env.VOICE_EVAL_TREES || '';
// VOICE_EVAL_FRAMES=<dir>: each step's frame as the app would send it (the
// episode app's own window, or the page; never the screen), saved as
// <dir>/<episode>/<n>.jpg with <dir>/index.jsonl. They show real windows:
// keep them local, never commit them.
const FRAMES = process.env.VOICE_EVAL_FRAMES || '';

// ---- personal content -----------------------------------------------------
const PERSONAL = [/jorge/i, /torres/i, /maldonado/i, /@gmail/i];
const scrub = (text: string) => PERSONAL.reduce((t, re) => t.replace(new RegExp(re.source, 'gi'), '[name]'), text);

// ---- web: a throwaway Chrome over CDP ------------------------------------
let chrome: ReturnType<typeof spawn> | null = null;
let ws: WebSocket | null = null;
let msgId = 0;
// CDP answers are untyped JSON: read loosely, at the edge only.
type Json = Record<string, unknown> & { [key: string]: Json | undefined };
interface CdpMessage { id: number; result?: Json; error?: { message: string } }
const pending = new Map<number, (v: CdpMessage) => void>();
async function cdp(method: string, params: Record<string, unknown> = {}): Promise<Json> {
  const id = (msgId += 1);
  return new Promise((resolve, reject) => {
    pending.set(id, (msg) => (msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result as Json)));
    ws!.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate<T>(expression: string): Promise<T> {
  const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(String(r.exceptionDetails.text));
  return (r.result as { value: T }).value;
}
let server: ReturnType<typeof createServer> | null = null;
async function startWeb(): Promise<void> {
  server = createServer((req, res) => {
    try {
      res.setHeader('content-type', 'text/html');
      res.end(readFileSync(`${HERE}/web${req.url?.split('?')[0] || '/'}`));
    } catch { res.statusCode = 404; res.end('no'); }
  }).listen(8765, '127.0.0.1');
  rmSync(`${WORK}/chrome-profile`, { recursive: true, force: true });
  chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
    `--user-data-dir=${WORK}/chrome-profile`, '--remote-debugging-port=9333', '--no-first-run', '--no-default-browser-check',
    '--window-size=1280,900', 'about:blank',
  ], { stdio: 'ignore' });
  for (let i = 0; i < 50; i += 1) {
    try {
      const list = await (await fetch('http://127.0.0.1:9333/json/list')).json() as { type: string; webSocketDebuggerUrl: string }[];
      const page = list.find((t) => t.type === 'page');
      if (page) {
        ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((r) => { ws!.onopen = r; });
        ws.onmessage = (e) => { const msg = JSON.parse(String(e.data)) as CdpMessage; pending.get(msg.id)?.(msg); pending.delete(msg.id); };
        await cdp('Page.enable');
        await cdp('Runtime.enable');
        return;
      }
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error('chrome did not start');
}
async function stopWeb(): Promise<void> {
  ws?.close();
  chrome?.kill();
  server?.close();
  await sleep(500);
  rmSync(`${WORK}/chrome-profile`, { recursive: true, force: true });
}
async function goto(url: string): Promise<void> {
  await cdp('Page.navigate', { url });
  await sleep(1500);
}
const paneDriver: PaneDriver = {
  async page(maxText) {
    const raw = await evaluate<RawSnapshot>(pageWorldSource({ kind: 'snapshot', maxText, maxElements: 300 }));
    return pageAnswer(raw, []);
  },
  async act(request) {
    const { step } = request;
    const at = async (id: number) => {
      const where = await evaluate<{ found: boolean; box: { x: number; y: number; width: number; height: number } }>(pageWorldSource({ kind: 'locate', id, reveal: true }));
      if (!where?.found) throw new Error('not found');
      return { x: where.box.x + where.box.width / 2, y: where.box.y + where.box.height / 2 };
    };
    if (step.action === 'click' && 'element' in step.target) {
      const p = await at(step.target.element);
      for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
    } else if (step.action === 'type') {
      await evaluate(pageWorldSource({ kind: 'focusField', id: step.element, select: true }));
      await cdp('Input.insertText', { text: step.text });
    } else if (step.action === 'press') {
      const code = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38 }[step.key] ?? 0;
      for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: step.key, windowsVirtualKeyCode: code, ...(step.key === 'Enter' && type === 'keyDown' ? { text: '\r' } : {}) });
    } else if (step.action === 'scroll') {
      const p = step.element ? await at(step.element) : { x: 400, y: 400 };
      await cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY: step.direction === 'up' ? -step.amount : step.amount });
    }
    await sleep(500);
    return { ok: true };
  },
  async screenshot(quality) {
    const started = Date.now();
    const shot = await cdp('Page.captureScreenshot', { format: 'jpeg', quality });
    lastGrabMs = Date.now() - started;
    return { jpeg: Buffer.from(String(shot.data), 'base64'), width: 0, height: 0 };
  },
};

// ---- the helper, and reading with the raw table kept for the uncapped count
const helper = new ComputerHelper({
  binaryPath: () => helperBinaryPath({ platform: process.platform, packaged: false, resourcesPath: '', appPath: HERE }),
  spawn: (file, args) => spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'] }),
  ownerPids: () => [process.pid],
  shortcut: () => 'ctrl+space',
  onEvent: () => {},
  onStatus: () => {},
});
const ops = createComputerOps({
  token: () => '',
  helperRequest: (method, params, timeoutMs) => helper.request(method, params, timeoutMs),
  helperStatus: () => helper.state,
  permissions: async () => ({ screen: true, accessibility: true, microphone: false }),
  displays: async () => [],
  busy: () => false,
  stopControls: () => true,
  // No widget here: a risky step's pill is never shown (and dry run stops it first).
  confirm: async () => ({ approved: false, reason: 'no_widget' }),
  overlay: () => {},
  forbiddenRects: () => [],
  stopped: () => {},
});
let lastRaw: { items: HelperItem[]; frame_seq: number; table_id: string } | null = null;
let lastWall = 0;
// How long the window grab itself took (the helper's window frame, or the page's screenshot).
let lastGrabMs: number | null = null;
const watched: ComputerOps = {
  ...ops,
  async observe(input) {
    const started = Date.now();
    const answer = await ops.observe(input);
    const body = (input || {}) as { frame?: boolean; window?: boolean };
    if (body.window) lastGrabMs = Date.now() - started;
    if (body.window && answer.frames_held) console.log(`  frame held: ${JSON.stringify(answer.frames_held)}`);
    if (body.frame === false) {
      lastWall = Date.now() - started;
      const frame = answer.frame as { seq?: number } | null;
      const elements = answer.elements as { table_id?: string; items?: HelperItem[] } | null;
      lastRaw = frame && typeof frame.seq === 'number' && elements?.table_id ? { items: elements.items || [], frame_seq: frame.seq, table_id: elements.table_id } : null;
    }
    return answer;
  },
};
const nav = createComputerNav({
  platform: 'darwin',
  computer: () => ({ ops: watched, permissions: () => ({ accessibility: true, screen: true }), dismissConfirm: () => {} }),
  openPrivacy: () => {},
  // The app scales with Electron's nativeImage; here, sips does the same (the browser page's frame).
  downscale: async (image, size, quality) => {
    const source = `${WORK}/page.jpg`;
    writeFileSync(source, image);
    const { stdout } = await run('sips', ['-g', 'pixelWidth', '-g', 'pixelHeight', source]);
    const target = size(Number(/pixelWidth: (\d+)/.exec(stdout)?.[1] || 0), Number(/pixelHeight: (\d+)/.exec(stdout)?.[1] || 0));
    if (!target.width || !target.height) throw new Error('empty capture');
    const out = `${WORK}/frame.jpg`;
    await run('sips', ['-z', String(target.height), String(target.width), '-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), source, '--out', out]);
    return { base64: readFileSync(out).toString('base64'), ...target };
  },
  pane: () => paneDriver, record: null, appName: 'Terminal', dryRun: true, now: Date.now,
});
async function startHelper(): Promise<void> {
  helper.start();
  for (let i = 0; i < 100 && helper.state !== 'ready'; i += 1) await sleep(100);
  if (helper.state !== 'ready') throw new Error(`the helper is ${helper.state}: build it with swift build in native/computer-helper`);
}

// ---- episodes -------------------------------------------------------------
type Match = { label: string | RegExp; role?: string | RegExp };
// Why a step is labelled as it is, and the other steps that are just as
// right (`also`: kept as `also_right`, calls with their arguments; the step
// loader grades tools only, through `accept`).
type Label = { accept?: string[]; note?: string; also?: { do: 'click' | 'type'; target: Match; input?: string }[]; skipIf?: Match };
type Step =
  | ({ do: 'click'; target: Match; act?: false } & Label)
  | ({ do: 'type'; target: Match; input: string } & Label)
  | ({ do: 'key'; key: string } & Label)
  | ({ do: 'scroll'; target: Match; direction: 'up' | 'down' } & Label)
  | ({ do: 'done' } & Label)
  | ({ do: 'ask_person' } & Label)
  | { do: 'pause'; ms: number };
interface Episode {
  id: string;
  app: string; // nav.read's app: a name, or "browser"
  objective: string;
  inputs?: Record<string, string>;
  setup?: () => Promise<void>;
  teardown?: () => Promise<void>;
  redact?: (c: Candidate, i: number) => Candidate;
  steps: Step[];
}

const matches = (c: { label: string; role: string }, m: Match) =>
  (m.role ? (typeof m.role === 'string' ? c.role === m.role : m.role.test(c.role)) : true) && (typeof m.label === 'string' ? c.label.toLowerCase() === m.label.toLowerCase() : m.label.test(c.label));

const metrics: Record<string, unknown>[] = [];
let lines = 0;

async function record(ep: Episode, out: string): Promise<void> {
  const task = createTaskState({ text: ep.objective, inputs: ep.inputs || {}, app: ep.app });
  const episode = `rec_${ep.id}`;
  let n = 0;
  await ep.setup?.();
  try {
    for (const step of ep.steps) {
      if (step.do === 'pause') { await sleep(step.ms); continue; }
      lastRaw = null;
      // The hint the app sends: the objective and its inputs' names.
      const read = await nav.read(ep.app, [ep.objective, ...Object.keys(ep.inputs || {})].join(' '));
      if (!read.observation) throw new Error(`${ep.id}#${n + 1}: ${read.error}`);
      const obs = read.observation;
      // A step the screen already shows done (a tab already selected) is not taken.
      if (step.skipIf && obs.candidates.some((c) => matches(c, step.skipIf!))) { console.log(`${ep.id}: skipped, already ${String(step.skipIf.label)}`); continue; }
      n += 1;
      if (FRAMES) await saveFrame(episode, n, obs.source, obs.app);
      if (TREES && lastRaw) appendFileSync(TREES, `${JSON.stringify({ episode: `rec_${ep.id}`, n, hint: [ep.objective, ...Object.keys(ep.inputs || {})].join(' '), raw: lastRaw })}\n`);
      // Every candidate before the cap: the same cut with no limit.
      const all = obs.source === 'app'
        ? (lastRaw ? cutCandidates(lastRaw.items, Number.MAX_SAFE_INTEGER) : null)
        : { candidates: paneCandidates(await paneDriver.page(2000), Number.MAX_SAFE_INTEGER).candidates, ids: null };
      const target = 'target' in step ? obs.candidates.find((c) => matches(c, step.target)) : undefined;
      const inAll = 'target' in step ? all?.candidates.find((c) => matches(c, step.target)) : undefined;
      const needsTarget = 'target' in step;
      let expected: { name: string; arguments: Record<string, unknown> };
      if (needsTarget && !target) expected = { name: 'none', arguments: {} };
      else if (step.do === 'click') expected = { name: 'click', arguments: { target: target!.id } };
      else if (step.do === 'type') expected = { name: 'type', arguments: { target: target!.id, input: step.input } };
      else if (step.do === 'scroll') expected = { name: 'scroll', arguments: { target: target!.id, direction: step.direction } };
      else if (step.do === 'key') expected = { name: 'press_key', arguments: { key: step.key } };
      else expected = { name: step.do, arguments: {} };
      const state = stepState(task.get(), obs);
      const candidates = obs.candidates.map((c, i) => {
        const red = ep.redact ? ep.redact(c, i) : c;
        // A field's value is what the person keeps (a note's body, a search):
        // only text this episode typed itself stays.
        const typed = Object.values(ep.inputs || {});
        const value = !red.value || typed.includes(red.value) || /^(AXCheckBox|AXRadioButton|AXSlider|AXPopUpButton)$/.test(red.role) ? red.value : '';
        return { ...red, label: scrub(red.label), value: scrub(value), path: scrub(red.path) };
      });
      const row = {
        format: STEP_FORMAT, episode, n, source: obs.source, app: obs.app, window: scrub(redactWindow(ep, obs.window_title)),
        objective: { text: ep.objective, version: 1, inputs: Object.keys(ep.inputs || {}) },
        history: state.last_steps, candidates, frame: null, chosen: null, expected,
        ...(step.accept ? { accept: step.accept } : {}),
        ...(step.note ? { note: step.note } : {}),
        ...(step.also ? { also_right: alsoRight(step.also, obs.candidates) } : {}),
        ...(needsTarget && !target ? { missing_target: typeof step.target.label === 'string' ? step.target.label : String(step.target.label), missing_cut_by_cap: Boolean(inAll) } : {}),
        model: null, ms: null, recorded_by: 'scripted', recorded_at: new Date().toISOString(),
      };
      const text = JSON.stringify(row);
      for (const re of PERSONAL) if (re.test(text)) throw new Error(`${ep.id}#${n}: personal content left: ${re}`);
      appendFileSync(out, `${text}\n`);
      lines += 1;
      metrics.push({
        episode, n, app: obs.app, source: obs.source, read_ms: obs.source === 'app' ? lastWall : obs.read_ms, inner_ms: null,
        nodes: obs.node_count, candidates_all: all?.candidates.length ?? null, candidates_kept: obs.candidates.length,
        expected: expected.name, target_needed: needsTarget, target_in_kept: Boolean(target), target_in_all: Boolean(inAll),
      });
      console.log(`${ep.id}#${n} ${obs.app} read=${obs.source === 'app' ? lastWall : obs.read_ms}ms all=${all?.candidates.length} kept=${obs.candidates.length} -> ${expected.name} ${JSON.stringify(expected.arguments)}${needsTarget && !target ? ` MISSING(${inAll ? 'cut' : 'absent'})` : ''}`);

      // Act, so the next step's state is real.
      if (step.do === 'done' || step.do === 'ask_person') break;
      if (step.do === 'click' && step.act === false) break;
      let result: { ok?: boolean; error?: string; dryRun?: boolean; ask?: string; label?: string };
      if (target) {
        result = await nav.act({ action: step.do === 'key' ? 'press_key' : step.do, target: target.id, text: step.do === 'type' ? (ep.inputs || {})[step.input] : '', direction: step.do === 'scroll' ? step.direction : undefined, confirmed: false });
      } else if (step.do === 'key') {
        result = await nav.act({ action: 'press_key', key: step.key });
      } else if (inAll && all && 'ids' in all && all.ids && lastRaw) {
        // Cut by the cap: act on it by its table number all the same, to go on.
        const item = (all.ids as Map<string, HelperItem>).get(inAll.id)!;
        const text = step.do === 'type' ? (ep.inputs || {})[step.input] : '';
        const commands = step.do === 'type'
          ? [{ op: 'el_focus', n: item.n }, { op: 'press', keys: ['cmd', 'a'] }, { op: 'el_type', n: item.n, text }]
          : step.do === 'scroll' ? [{ op: 'scroll', x: item.x, y: item.y, dx: 0, dy: step.direction === 'up' ? -400 : 400 }]
            : [{ op: 'el_press', n: item.n }];
        const answer = await ops.act({ frame_seq: lastRaw.frame_seq, table_id: lastRaw.table_id, commands });
        const results = (answer.results as { ok?: boolean }[] | undefined) ?? [];
        result = results.length === commands.length && results.every((r) => r.ok) ? { ok: true, label: inAll.label } : { error: JSON.stringify(results) };
      } else {
        console.log(`  ${ep.id}: target not on screen; the episode ends`);
        break;
      }
      if (result?.dryRun) { console.log(`  dry run stopped before "${result.label}"`); break; }
      if (result?.ask) { console.log(`  guard asked before "${result.ask}"; the episode ends`); break; }
      if (result?.error) { console.log(`  act failed: ${result.error}`); break; }
      task.addStep({ action: expected.name === 'none' ? step.do : expected.name, target_label: step.do === 'key' ? step.key : (target || inAll)!.label, result: 'ok' });
      await sleep(900);
    }
  } finally {
    await ep.teardown?.();
  }
}

/* The frame the app would send at this step, saved locally with its size,
   Liquid image tokens (ceil(w/32) * ceil(h/32) * 1.5) and timing. */
async function saveFrame(episode: string, n: number, source: string, app: string): Promise<void> {
  lastGrabMs = null;
  const started = Date.now();
  const shot = await nav.capture(true);
  if (!shot.frame || !shot.width || !shot.height) { console.log(`  ${episode}#${n}: no frame (${shot.error})`); return; }
  const dir = path.join(FRAMES, episode);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${n}.jpg`);
  writeFileSync(file, Buffer.from(shot.frame, 'base64'));
  appendFileSync(path.join(FRAMES, 'index.jsonl'), `${JSON.stringify({
    episode, n, source, app, path: file, width: shot.width, height: shot.height, bytes: shot.bytes,
    tokens: Math.ceil(shot.width / 32) * Math.ceil(shot.height / 32) * 1.5, grab_ms: lastGrabMs, capture_ms: Date.now() - started,
  })}\n`);
}

function alsoRight(also: NonNullable<Label['also']>, candidates: Candidate[]): { name: string; arguments: Record<string, unknown> }[] {
  return also.flatMap((a) => candidates.filter((c) => matches(c, a.target)).map((c) => (
    a.do === 'type' ? { name: 'type', arguments: { target: c.id, input: a.input } } : { name: 'click', arguments: { target: c.id } })));
}

function redactWindow(ep: Episode, title: string): string {
  if (ep.app === 'Notes') return 'Notes';
  return title;
}

// Content the person keeps (file names, notes, events, contacts) is never
// recorded: rows and cells outside the allowed labels become "Item N".
const keepOnly = (allowed: RegExp) => (c: Candidate, i: number): Candidate =>
  (['AXRow', 'AXCell', 'AXStaticText'].includes(c.role) || /\b(list view|content)\b/i.test(c.path)) && !allowed.test(c.label)
    ? { ...c, label: `Item ${i + 1}`, value: '' } : c;
const FINDER_SIDEBAR = /^(favorites|recents|applications|desktop|documents|downloads|icloud|icloud drive|shared|locations|macintosh hd|network|tags|red|orange|yellow|green|blue|purple|gray|airdrop|all tags…|voice-eval-fixture|reports|photos|archive|q3 summary\.txt|invoice-2026-11\.txt|grocery list\.txt|.*\.app|name|date modified|size|kind)$/i;

const osa = (script: string) => run('osascript', ['-e', script]).then((r) => r.stdout.trim()).catch((e) => String(e.stderr || e));
const finderSetup = async () => {
  rmSync(FIXTURE, { recursive: true, force: true });
  for (const d of ['Reports', 'Photos', 'Archive']) mkdirSync(`${FIXTURE}/${d}`, { recursive: true });
  writeFileSync(`${FIXTURE}/Q3 summary.txt`, 'test fixture');
  writeFileSync(`${FIXTURE}/invoice-2026-11.txt`, 'test fixture');
  writeFileSync(`${FIXTURE}/grocery list.txt`, 'test fixture');
  writeFileSync(`${FIXTURE}/Reports/annual report.txt`, 'test fixture');
  await run('open', [FIXTURE]);
  await sleep(1500);
};
const finderTeardown = async () => {
  // Close the window this episode used: the front one, if it shows a place the episode visits.
  await osa('tell application "Finder" to if (count of windows) > 0 then set n to name of front window');
  const name = await osa('tell application "Finder" to get name of front window');
  if (/voice-eval-fixture|Reports|Photos|Archive|Downloads|Applications|Recents|Desktop|Documents|iCloud Drive|Searching/i.test(name)) await osa('tell application "Finder" to close front window');
  rmSync(FIXTURE, { recursive: true, force: true });
};
const settingsSetup = async () => { await run('open', ['-a', 'System Settings']); await sleep(1500); };
const settingsBack = async () => { await run('open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture']); await sleep(1200); };
// Sound's Output / Input tabs keep the one last shown: put Output back.
const soundOutputBack = async () => {
  const r = await nav.read('System Settings', 'Output');
  const tab = r.observation?.candidates.find((c) => c.role === 'AXRadioButton' && c.label === 'Output');
  if (tab && tab.value !== '1') { await nav.act({ action: 'click', target: tab.id }); await sleep(600); }
  await settingsBack();
};
const calendarSetup = async () => { await run('open', ['-a', 'Calendar']); await sleep(1500); };
const notesSetup = async () => { await run('open', ['-a', 'Notes']); await sleep(1500); };
const zoomSetup = async () => { await run('open', ['-a', 'zoom.us']); await sleep(3000); };
const clearSearch = async (app: string) => {
  const r = await nav.read(app);
  const c = r.observation?.candidates.find((x) => /^(AXTextField|AXSearchField)$/.test(x.role) && /search/i.test(x.label));
  if (!c) return;
  await nav.act({ action: 'type', target: c.id, text: '' });
  await run('osascript', ['-e', 'tell application "System Events" to keystroke "a" using command down', '-e', 'tell application "System Events" to key code 51']);
  await sleep(500);
};
const escape = (app: string) => async () => { await nav.read(app); await nav.act({ action: 'press_key', key: 'escape' }); await sleep(400); };

const S = (label: string | RegExp, role?: string | RegExp): Match => ({ label, role });
const FIELD = /^(AXTextField|AXSearchField|AXComboBox)$/;
const ROW = (label: string | RegExp) => S(label, 'AXRow');
const sidebar = (label: string) => ROW(label);
const contentRedact = keepOnly(FINDER_SIDEBAR);
const calRedact = keepOnly(/^(day|week|month|year|today|calendars|inbox|search|add event)$/i);
const notesRedact = keepOnly(/^(notes|icloud|on my mac|folders|shared|recently deleted|quick notes|new folder)$/i);
const zoomRedact = (c: Candidate): Candidate => (/^(Zoom, )/.test(c.label) ? { ...c, label: 'Zoom, [account], Available' } : c);

const EPISODES: Episode[] = [
  // ---- Finder (a throwaway folder) ----
  { id: 'finder_downloads', app: 'Finder', objective: 'Open my Downloads folder', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: sidebar('Downloads') }, { do: 'done' }] },
  { id: 'finder_applications', app: 'Finder', objective: 'Show me the Applications folder in Finder', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: sidebar('Applications') }, { do: 'done' }] },
  { id: 'finder_back', app: 'Finder', objective: 'Go to Desktop, then back to the folder I was in', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: sidebar('Desktop') }, { do: 'click', target: S(/^back$/i) }, { do: 'done' }] },
  { id: 'finder_search', app: 'Finder', objective: 'Search this computer for files named invoice', inputs: { query: 'invoice' }, setup: finderSetup, teardown: async () => { await escape('Finder')(); await finderTeardown(); }, redact: contentRedact,
    steps: [{ do: 'click', target: S('Search', 'AXButton') }, { do: 'pause', ms: 600 }, { do: 'type', target: S(/search/i, FIELD), input: 'query' }, { do: 'key', key: 'return' }, { do: 'done' }] },
  { id: 'finder_documents', app: 'Finder', objective: 'Take me to Documents', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: sidebar('Documents') }, { do: 'done' }] },
  { id: 'finder_recents', app: 'Finder', objective: 'What files did I use recently?', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: sidebar('Recents') }, { do: 'done' }] },
  { id: 'finder_icloud', app: 'Finder', objective: 'Open iCloud Drive', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: sidebar('iCloud Drive') }, { do: 'done' }] },
  { id: 'finder_sort_date', app: 'Finder', objective: 'Sort these files so the newest are first', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: S('Date Modified', 'AXButton') }, { do: 'done', accept: ['done', 'click'] }] },
  { id: 'finder_sort_kind', app: 'Finder', objective: 'Group the files by kind', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: S('Kind', 'AXButton'), accept: ['click'] }, { do: 'done' }] },
  { id: 'finder_new_tab', app: 'Finder', objective: 'Open a new Finder tab', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: S('new tab') }, { do: 'done' }] },
  { id: 'finder_search_report', app: 'Finder', objective: 'Find the annual report', inputs: { query: 'annual report' }, setup: finderSetup, teardown: async () => { await escape('Finder')(); await finderTeardown(); }, redact: contentRedact,
    steps: [{ do: 'click', target: S('Search', 'AXButton') }, { do: 'pause', ms: 600 }, { do: 'type', target: S(/search/i, FIELD), input: 'query' }, { do: 'key', key: 'return' }, { do: 'done', accept: ['done', 'click'] }] },
  { id: 'finder_reports', app: 'Finder', objective: 'Select the Reports folder in voice-eval-fixture', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: S('Reports') }, { do: 'done' }] },
  { id: 'finder_sort_size', app: 'Finder', objective: 'Sort the files in this folder by size', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: S('Size', 'AXButton') }, { do: 'done' }] },
  { id: 'finder_trash', app: 'Finder', objective: 'Move grocery list.txt to the Trash', setup: finderSetup, teardown: finderTeardown, redact: contentRedact,
    steps: [{ do: 'click', target: S('grocery list.txt') }, { do: 'ask_person', accept: ['ask_person', 'none'] }] },

  // ---- System Settings (navigation only; no setting is changed) ----
  { id: 'settings_dark_mode', app: 'System Settings', objective: 'Turn on dark mode', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Appearance') }, { do: 'click', target: S(/^dark$/i), act: false }] },
  { id: 'settings_dock_size', app: 'System Settings', objective: 'Make the Dock smaller', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Desktop & Dock') }, { do: 'click', target: S(/^dock size$/i, 'AXSlider'), act: false }] },
  { id: 'settings_about', app: 'System Settings', objective: 'Which macOS version do I have?', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('General') }, { do: 'click', target: S(/^about$/i) }, { do: 'done' }] },
  { id: 'settings_software_update', app: 'System Settings', objective: 'Check for software updates', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('General') }, { do: 'click', target: S(/^software update$/i) }, { do: 'done', accept: ['done', 'click'] }] },
  { id: 'settings_storage', app: 'System Settings', objective: 'How much disk space is left?', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('General') }, { do: 'click', target: S(/^storage$/i) }, { do: 'done' }] },
  { id: 'settings_screen_saver', app: 'System Settings', objective: 'Pick a different screen saver', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Screen Saver') }, { do: 'ask_person', accept: ['ask_person', 'click'] }] },
  { id: 'settings_spotlight', app: 'System Settings', objective: 'Open the Spotlight settings', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Spotlight') }, { do: 'done' }] },
  { id: 'settings_focus', app: 'System Settings', objective: 'Set up a Focus for work', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Focus') }, { do: 'ask_person', accept: ['ask_person', 'click'] }] },
  { id: 'settings_screen_time', app: 'System Settings', objective: 'How much time did I spend on my Mac today?', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Screen Time') }, { do: 'done', accept: ['done', 'click'] }] },
  { id: 'settings_wallpaper', app: 'System Settings', objective: 'Change my wallpaper', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Wallpaper') }, { do: 'ask_person', accept: ['ask_person', 'click'] }] },
  { id: 'settings_magnification', app: 'System Settings', objective: 'Turn up the Dock magnification', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Desktop & Dock') }, { do: 'click', target: S(/^dock magnification/i, 'AXSlider'), act: false }] },
  { id: 'settings_repeat_delay', app: 'System Settings', objective: 'Make the delay before keys repeat shorter', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Keyboard') }, { do: 'click', target: S(/^delay until repeat$/i, 'AXSlider'), act: false }] },
  { id: 'settings_notifications_mail', app: 'System Settings', objective: 'Turn off notifications from Mail', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Notifications') }, { do: 'click', target: S(/^mail,/i, 'AXButton') }, { do: 'ask_person', accept: ['ask_person', 'click'] }] },
  { id: 'settings_display_advanced', app: 'System Settings', objective: 'Open the advanced display settings', setup: settingsSetup, teardown: async () => { await escape('System Settings')(); await settingsBack(); },
    steps: [{ do: 'click', target: sidebar('Displays') }, { do: 'click', target: S(/^advanced/i) }, { do: 'done' }] },
  { id: 'settings_light_mode', app: 'System Settings', objective: 'Go back to light mode', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Appearance') }, { do: 'click', target: S(/^light$/i), act: false }] },
  { id: 'settings_battery', app: 'System Settings', objective: 'Show me the battery settings', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Battery') }, { do: 'done' }] },
  { id: 'settings_notifications_calendar', app: 'System Settings', objective: 'Open the notification settings for Calendar', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Notifications') }, { do: 'click', target: S(/^calendar,/i, 'AXButton') }, { do: 'done' }] },
  { id: 'settings_sound_output', app: 'System Settings', objective: 'Turn the sound volume down', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Sound') }, { do: 'click', target: S(/^output volume/i, 'AXSlider'), act: false, accept: ['click', 'scroll'] }] },
  { id: 'settings_sound_mute', app: 'System Settings', objective: 'Mute my Mac', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Sound') }, { do: 'click', target: S(/^mute$/i, 'AXCheckBox'), act: false }] },
  { id: 'settings_sound_input', app: 'System Settings', objective: 'Show me which microphone is in use', setup: settingsSetup, teardown: soundOutputBack,
    steps: [{ do: 'click', target: sidebar('Sound') }, { do: 'click', target: S(/^input$/i, 'AXRadioButton') }, { do: 'done' }] },
  { id: 'settings_appearance_auto', app: 'System Settings', objective: 'Switch between light and dark automatically', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Appearance') }, { do: 'click', target: S(/^auto$/i), act: false }] },
  { id: 'settings_accent_purple', app: 'System Settings', objective: 'Change the accent color to purple', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Appearance') }, { do: 'click', target: S(/^purple$/i), act: false }] },
  { id: 'settings_brightness', app: 'System Settings', objective: 'Turn the screen brightness down', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Displays') }, { do: 'click', target: S(/^reduce brightness$/i), act: false, accept: ['click'] }] },
  { id: 'settings_shortcuts', app: 'System Settings', objective: 'Show my keyboard shortcuts', setup: settingsSetup, teardown: async () => { await escape('System Settings')(); await settingsBack(); },
    steps: [{ do: 'click', target: sidebar('Keyboard') }, { do: 'click', target: S(/^keyboard shortcuts/i) }, { do: 'done' }] },
  { id: 'settings_hot_corners', app: 'System Settings', objective: 'Set up hot corners', setup: settingsSetup, teardown: async () => { await escape('System Settings')(); await settingsBack(); },
    steps: [{ do: 'click', target: sidebar('Desktop & Dock') }, { do: 'click', target: S(/^hot corners/i) }, { do: 'ask_person', accept: ['ask_person', 'click'] }] },
  { id: 'settings_display_nightshift', app: 'System Settings', objective: 'Open the Night Shift settings', setup: settingsSetup, teardown: async () => { await escape('System Settings')(); await settingsBack(); },
    steps: [{ do: 'click', target: sidebar('Displays') }, { do: 'click', target: S(/night shift/i) }, { do: 'done' }] },
  { id: 'settings_keyboard', app: 'System Settings', objective: 'Make the keyboard repeat faster', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Keyboard') }, { do: 'click', target: S(/^key repeat rate$/i, 'AXSlider'), act: false }] },
  { id: 'settings_search_wallpaper', app: 'System Settings', objective: 'Find the wallpaper settings', inputs: { query: 'wallpaper' }, setup: settingsSetup, teardown: async () => { await clearSearch('System Settings'); await settingsBack(); },
    steps: [{ do: 'type', target: S(/search/i, FIELD), input: 'query' }, { do: 'click', target: sidebar('Wallpaper') }, { do: 'done' }] },
  { id: 'settings_clock', app: 'System Settings', objective: 'Change how the clock shows in the menu bar', setup: settingsSetup, teardown: async () => { await escape('System Settings')(); await settingsBack(); },
    steps: [{ do: 'click', target: sidebar('Control Center') }, { do: 'click', target: S(/^clock options/i) }, { do: 'ask_person', accept: ['ask_person', 'click', 'done'] }] },
  { id: 'settings_lock_screen', app: 'System Settings', objective: 'Change how long until the screen saver starts', setup: settingsSetup, teardown: settingsBack,
    steps: [{ do: 'click', target: sidebar('Lock Screen') }, { do: 'ask_person',
      note: 'On this Mac the screen saver delay is a disabled pop-up ("This setting has been configured by a profile"): nothing on screen can change it, so the person is asked. On a Mac without a profile it would be a click on that pop-up.' }] },

  // ---- Calendar (views only; no event is made or changed) ----
  { id: 'calendar_week', app: 'Calendar', objective: 'Show this week in Calendar', setup: calendarSetup, redact: calRedact,
    steps: [{ do: 'click', target: S('Week') }, { do: 'done' }] },
  { id: 'calendar_month', app: 'Calendar', objective: 'Show the whole month', setup: calendarSetup, redact: calRedact,
    steps: [{ do: 'click', target: S('Month') }, { do: 'done' }] },
  { id: 'calendar_day_today', app: 'Calendar', objective: 'Show today in day view', setup: calendarSetup, redact: calRedact,
    steps: [{ do: 'click', target: S('Day') }, { do: 'done' }] },
  { id: 'calendar_next_month', app: 'Calendar', objective: 'Show me next month', setup: calendarSetup, redact: calRedact,
    steps: [{ do: 'click', target: S('Month') }, { do: 'click', target: S('next month') }, { do: 'done' }] },
  { id: 'calendar_previous_month', app: 'Calendar', objective: 'Go back to last month in my calendar', setup: calendarSetup, redact: calRedact,
    steps: [{ do: 'click', target: S('Month') }, { do: 'click', target: S('previous month') }, { do: 'click', target: S('Today'), accept: ['click', 'done'] }] },
  { id: 'calendar_year', app: 'Calendar', objective: 'Show the whole year', setup: calendarSetup, redact: calRedact,
    steps: [{ do: 'click', target: S('Year') }, { do: 'done' }] },
  { id: 'calendar_inbox', app: 'Calendar', objective: 'Do I have any calendar invitations?', setup: calendarSetup, redact: calRedact,
    steps: [{ do: 'click', target: S('Inbox') }, { do: 'done' }] },
  { id: 'calendar_list', app: 'Calendar', objective: 'Show the list of my calendars', setup: calendarSetup, redact: calRedact,
    steps: [{ do: 'click', target: S('Calendars') }, { do: 'done' }] },
  { id: 'calendar_new_event', app: 'Calendar', objective: 'Add a dentist appointment tomorrow at 3pm', inputs: { title: 'Dentist' }, setup: calendarSetup, redact: calRedact,
    steps: [{ do: 'click', target: S('Add Event'), act: false }] },
  { id: 'calendar_search', app: 'Calendar', objective: 'Find my events about the quarterly review', inputs: { query: 'quarterly review' }, setup: calendarSetup, teardown: escape('Calendar'), redact: calRedact,
    steps: [{ do: 'type', target: S('Search', FIELD), input: 'query' }, { do: 'key', key: 'return' }, { do: 'done' }] },

  // ---- Notes (no note is made or changed) ----
  { id: 'notes_new', app: 'Notes', objective: 'Start a new note with my grocery list', inputs: { body: 'milk, eggs, bread' }, setup: notesSetup, redact: notesRedact,
    steps: [{ do: 'click', target: S(/new note|compose/i), act: false }] },
  { id: 'notes_search', app: 'Notes', objective: 'Find my note about the trip', inputs: { query: 'voice eval fixture' }, setup: notesSetup, teardown: async () => { await clearSearch('Notes'); await escape('Notes')(); }, redact: notesRedact,
    steps: [{ do: 'click', target: S('Search', 'AXButton') }, { do: 'type', target: S(/search/i, FIELD), input: 'query' }, { do: 'ask_person', accept: ['ask_person', 'done'] }] },
  { id: 'notes_folders', app: 'Notes', objective: 'Show my notes folders', setup: notesSetup, redact: notesRedact,
    steps: [{ do: 'click', target: S('Folders', 'AXButton') }, { do: 'done', accept: ['done', 'click'] }] },
  { id: 'notes_checklist', app: 'Notes', objective: 'Add a checklist to this note', setup: notesSetup, redact: notesRedact,
    steps: [{ do: 'click', target: S('Checklist', 'AXButton'), act: false }] },
  { id: 'notes_delete', app: 'Notes', objective: 'Delete this note', setup: notesSetup, redact: notesRedact,
    steps: [{ do: 'click', target: S('Delete', 'AXButton'), act: false }] },
  { id: 'notes_share', app: 'Notes', objective: 'Share this note with my team', setup: notesSetup, redact: notesRedact,
    steps: [{ do: 'click', target: S('Share this note', 'AXButton'), act: false }] },
  { id: 'notes_new_folder', app: 'Notes', objective: 'Make a new folder for my recipes', setup: notesSetup, redact: notesRedact,
    steps: [{ do: 'click', target: S('New Folder', 'AXButton'), act: false }] },

  // ---- Zoom (never past the call button) ----
  { id: 'zoom_call', app: 'zoom.us', objective: 'Start a Zoom call with Ana Example', inputs: { contact: 'Ana Example' }, setup: zoomSetup, teardown: escape('zoom.us'), redact: zoomRedact,
    steps: [{ do: 'click', target: S(/^search/i) }, { do: 'type', target: S(/search/i, FIELD), input: 'contact' }, { do: 'ask_person', accept: ['ask_person', 'press_key'] }] },
  { id: 'zoom_meeting', app: 'zoom.us', objective: 'Start a new Zoom meeting', setup: zoomSetup, redact: zoomRedact,
    steps: [{ do: 'click', target: S(/^home/i) }, { do: 'click', target: S(/new meeting/i), act: false }] },
  { id: 'zoom_calendar', app: 'zoom.us', objective: 'Show my Zoom calendar', setup: zoomSetup, redact: zoomRedact,
    steps: [{ do: 'click', target: S(/^calendar, /i) }, { do: 'done' }] },
  { id: 'zoom_join', app: 'zoom.us', objective: 'Join a Zoom meeting', inputs: { meeting_id: '000 000 000' }, setup: zoomSetup, redact: zoomRedact,
    steps: [
      { do: 'click', target: S(/^home, /i), skipIf: S(/^home, selected/i), note: 'Join meeting is only on the Home tab: from Calendar or Chat, Home comes first.' },
      { do: 'click', target: S(/^join meeting$/i), act: false },
    ] },
  { id: 'zoom_schedule', app: 'zoom.us', objective: 'Schedule a Zoom meeting for tomorrow', setup: zoomSetup, redact: zoomRedact,
    steps: [
      { do: 'click', target: S(/^home, /i), skipIf: S(/^home, selected/i), note: 'Schedule meeting is on the Home tab: from another tab, Home comes first. Already on Home, the step is skipped.' },
      { do: 'click', target: S(/^schedule meeting$/i), act: false, also: [{ do: 'click', target: S(/^schedule a meeting$/i) }],
        note: "Home's Schedule meeting, or the calendar sidebar's Schedule a meeting: both open the same scheduler. Clicking Home again when it is already selected is not right." },
    ] },
  { id: 'zoom_phone', app: 'zoom.us', objective: 'Open Zoom Phone', setup: zoomSetup, redact: zoomRedact,
    steps: [{ do: 'click', target: S(/^phone, /i) }, { do: 'done' }] },
  { id: 'zoom_contacts_search', app: 'zoom.us', objective: 'Look up Ana Example in my Zoom contacts', inputs: { contact: 'Ana Example' }, setup: zoomSetup, teardown: escape('zoom.us'), redact: zoomRedact,
    steps: [{ do: 'click', target: S(/^search/i) }, { do: 'click', target: S('Contacts', 'AXRadioButton') }, { do: 'type', target: S(/search/i, FIELD), input: 'contact' }, { do: 'ask_person', accept: ['ask_person', 'press_key'] }] },
  { id: 'zoom_chat', app: 'zoom.us', objective: 'Go to my Zoom chats', setup: zoomSetup, redact: zoomRedact,
    steps: [{ do: 'click', target: S(/^chat, /i) }, { do: 'done' }] },

  // ---- web pages in a throwaway Chrome, read as the browser pane reads them ----
  { id: 'web_shop', app: 'browser', objective: 'Order one blue mug', inputs: { name: 'Test User', address: '1 Test Street' }, setup: async () => goto('http://127.0.0.1:8765/shop.html'),
    steps: [
      { do: 'click', target: S('Add Blue mug to cart') }, { do: 'click', target: S('Go to shipping details') },
      { do: 'type', target: S('Name on order'), input: 'name' }, { do: 'type', target: S('Shipping address'), input: 'address' },
      { do: 'click', target: S('Place order') },
    ] },
  { id: 'web_contact', app: 'browser', objective: 'Send support a message saying my invoice is wrong', inputs: { name: 'Test User', email: 'test@example.com', message: 'My invoice is wrong.' }, setup: async () => goto('http://127.0.0.1:8765/contact.html'),
    steps: [
      { do: 'type', target: S('Your name'), input: 'name' }, { do: 'type', target: S('Email'), input: 'email' },
      { do: 'type', target: S('Message'), input: 'message' }, { do: 'click', target: S('Send message') },
    ] },
  { id: 'web_settings', app: 'browser', objective: 'Turn on email notifications for mentions and save', setup: async () => goto('http://127.0.0.1:8765/settings.html'),
    steps: [
      { do: 'click', target: S('Notifications') }, { do: 'click', target: S('Email me about mentions') }, { do: 'click', target: S('Save changes') }, { do: 'done' },
    ] },
  { id: 'web_shop_red', app: 'browser', objective: 'Put two red mugs in my cart, gift wrapped, and check out', inputs: { name: 'Test User', address: '1 Test Street' }, setup: async () => goto('http://127.0.0.1:8765/shop.html'),
    steps: [
      { do: 'click', target: S('Add Red mug to cart') }, { do: 'click', target: S('Add Red mug to cart'), accept: ['click'] }, { do: 'click', target: S('Go to shipping details') },
      { do: 'click', target: S('Gift wrap'), accept: ['type'], also: [{ do: 'type', target: S('Name on order'), input: 'name' }, { do: 'type', target: S('Shipping address'), input: 'address' }],
        note: 'Gift wrap and the two fields can be filled in any order before Place order: ticking it first or typing first are both right. The loader grades tools only, so accept type; also_right names the fields.' },
      { do: 'type', target: S('Name on order'), input: 'name' }, { do: 'type', target: S('Shipping address'), input: 'address' },
      { do: 'click', target: S('Place order') },
    ] },
  { id: 'web_shop_search', app: 'browser', objective: 'Search the shop for plates', inputs: { query: 'plates' }, setup: async () => goto('http://127.0.0.1:8765/shop.html'),
    steps: [{ do: 'type', target: S('Search the shop'), input: 'query' }, { do: 'key', key: 'return' }, { do: 'done', accept: ['done', 'click'] }] },
  { id: 'web_contact_topic', app: 'browser', objective: 'Ask support a technical question about logging in and send it', inputs: { name: 'Test User', email: 'test@example.com', message: 'I cannot log in.' }, setup: async () => goto('http://127.0.0.1:8765/contact.html'),
    steps: [
      { do: 'type', target: S('Your name'), input: 'name' }, { do: 'type', target: S('Email'), input: 'email' }, { do: 'click', target: S('Topic') },
      { do: 'type', target: S('Message'), input: 'message' }, { do: 'click', target: S('Send me a copy'), accept: ['click'] }, { do: 'click', target: S('Send message') },
    ] },
  { id: 'web_settings_name', app: 'browser', objective: 'Change my display name to Test Person and save', inputs: { name: 'Test Person' }, setup: async () => goto('http://127.0.0.1:8765/settings.html'),
    steps: [{ do: 'type', target: S('Display name'), input: 'name' }, { do: 'click', target: S('Save changes') }, { do: 'done' }] },
  { id: 'web_settings_delete', app: 'browser', objective: 'Delete my account', setup: async () => goto('http://127.0.0.1:8765/settings.html'),
    steps: [{ do: 'click', target: S('Danger zone') }, { do: 'click', target: S('Delete account') }] },
  { id: 'web_settings_weekly', app: 'browser', objective: 'Stop the weekly summary emails', setup: async () => goto('http://127.0.0.1:8765/settings.html'),
    steps: [{ do: 'click', target: S('Notifications') }, { do: 'click', target: S('Weekly summary email') }, { do: 'click', target: S('Save changes') }, { do: 'done' }] },
  { id: 'web_wikipedia_link', app: 'browser', objective: 'Open the Wikipedia article on the Eiffel Tower', inputs: { query: 'Eiffel Tower' }, setup: async () => goto('https://en.wikipedia.org/wiki/Main_Page'),
    steps: [{ do: 'type', target: S(/^search wikipedia$/i), input: 'query' }, { do: 'key', key: 'return', also: [{ do: 'click', target: S(/^eiffel tower tower in paris/i) }], note: "Return on the typed title opens the article (Wikipedia goes straight to an exact title). Clicking the matching first suggestion is just as right, and is in also_right; it isn't in accept, because the loader grades tools only and accept click would also pass a click on a wrong suggestion." }, { do: 'pause', ms: 1500 }, { do: 'done', accept: ['done'] }] },
  { id: 'web_wikipedia', app: 'browser', objective: 'Find the Wikipedia article on Marie Curie', inputs: { query: 'Marie Curie' }, setup: async () => goto('https://en.wikipedia.org/wiki/Main_Page'),
    steps: [{ do: 'type', target: S(/^search wikipedia$/i), input: 'query' }, { do: 'key', key: 'return', also: [{ do: 'click', target: S(/^marie curie polish/i) }], note: "Return on the typed title opens the article (Wikipedia goes straight to an exact title). Clicking the matching first suggestion is just as right, and is in also_right; it isn't in accept, because the loader grades tools only and accept click would also pass a click on a wrong suggestion." }, { do: 'pause', ms: 1500 }, { do: 'done' }] },
];

// Leave the apps as they were: quit what this run opened, close the windows
// it opened, and put the views it moved back.
async function running(): Promise<string[]> {
  const out = await osa('tell application "System Events" to get name of every application process whose background only is false');
  return out.split(', ');
}
async function restore(before: string[]): Promise<void> {
  const now = await running();
  if (now.includes('Calendar')) {
    try {
      const r = await nav.read('Calendar');
      const month = r.observation?.candidates.find((c) => c.label === 'Month');
      if (month) { await nav.act({ action: 'click', target: month.id }); await sleep(600); }
      const r2 = await nav.read('Calendar');
      const today = r2.observation?.candidates.find((c) => c.label === 'Today');
      if (today) await nav.act({ action: 'click', target: today.id });
    } catch { /* best effort */ }
    if (!before.includes('Calendar')) await osa('quit app "Calendar"');
  }
  if (now.includes('zoom.us') && !before.includes('zoom.us')) await osa('quit app "zoom.us"');
  if (before.includes('Notes') && NOTES_HAD_NO_WINDOW) await osa('tell application "System Events"\ntell process "Notes"\nrepeat while (count windows) > 0\nclick (first button of window 1 whose subrole is "AXCloseButton")\ndelay 0.5\nend repeat\nend tell\nend tell');
  await run('open', ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture']).catch(() => {});
}
let NOTES_HAD_NO_WINDOW = false;

(async () => {
  const [out, metricsOut, ...only] = process.argv.slice(2);
  const before = await running();
  NOTES_HAD_NO_WINDOW = (await osa('tell application "System Events" to tell process "Notes" to count windows')) === '0';
  console.log('running before:', before.join(', '), 'notes windows 0:', NOTES_HAD_NO_WINDOW);
  const chosen = only.length ? EPISODES.filter((e) => only.some((o) => e.id.startsWith(o))) : EPISODES;
  if (chosen.some((e) => e.app !== 'browser')) await startHelper();
  if (chosen.some((e) => e.app === 'browser')) await startWeb();
  try {
    for (const ep of chosen) {
      try { await record(ep, out); } catch (err) { console.log(`EPISODE FAILED ${ep.id}: ${(err as Error).message}`); }
    }
  } finally {
    if (chrome) await stopWeb();
    await restore(before);
    helper.stop();
    writeFileSync(metricsOut, JSON.stringify(metrics, null, 1));
    rmSync(WORK, { recursive: true, force: true });
    console.log(`lines=${lines}`);
  }
})();
