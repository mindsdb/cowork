// The dataset-driven live runner (ENG-5836): plays the live cases of one dataset against the dev app.
//   node run-cases.mjs --run-dir <dir> --dataset x1-commands [--cases X1-new-tab,X1-go-back] [--reps 2] [--port 9341] [--label x1]
// run-set.sh launches the app and calls this. One JSON line per run on stdout.
//
// The rules run.mjs keeps, kept here too: the person's clipboard saved before each run and put back
// after (never read or logged), the own-window checks (harness.mjs aborts a run whose window isn't in
// front), only the harness's own windows closed, back to the start Space after each run, and a stop
// on a locked screen. The case guard (lib/guard.mjs) fails a case and stops the set when a Space
// appears or any window of the person's (processes running at the start) changes.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { score } from './checks.mjs';
import { createHarness, sleep } from './lib/harness.mjs';
import { chromeBounds, chromeGo, chromePid, hands, keystrokeInto, spaceNow, terminalClose, textEditBounds, textEditCloseOwn, textEditFrontIs } from './lib/own.mjs';
import { COWORK_HOME, HANDS_BIN } from './lib/paths.mjs';
import { appPidsNow, ownerPidsOf, readWorld, worldChanges } from './lib/guard.mjs';
import { personaAction } from './persona.mjs';
import { NEEDS_SECOND_DESKTOP, STAGES, raiseOwn, stageFacts } from './stages.mjs';

// Set from the command line in the main block (importing this module runs nothing).
const opts = { runDir: '', rec: '', port: 9341, label: 'run', limitMs: 6 * 60_000, owner: new Set() };
const REPO = resolve(import.meta.dirname, '..', '..', '..');

/** The dataset's cases (one JSON object per line). */
export function loadCases(name) {
  const file = join(import.meta.dirname, '..', 'datasets', `${name.replace(/\.jsonl$/, '')}.jsonl`);
  return readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

/** AX roles for a point target's role, and the roles tried for a bare label that isn't a form field. */
const AX_ROLES = { image: 'AXImage', table: 'AXTable', link: 'AXLink', button: 'AXButton', field: 'AXTextField' };
const LABEL_ROLES = ['AXImage', 'AXTable', 'AXLink', 'AXButton'];
const FORM_LABELS = new Set(['Full name', 'Email', 'Company', 'Password', 'Username', 'Note', 'Newsletter', 'Plan']);

/** Whether the runner can play an event on harness windows. */
export function eventPlayable(e) {
  if (e.kind === 'say' || e.kind === 'wait' || e.kind === 'raise') return true;
  if (e.kind === 'change') return Boolean(personaAction(e.text));
  if (e.kind === 'point') return Boolean(e.target?.label || e.target?.point || e.target?.app);
  if (e.kind === 'select') return e.target?.label === 'Note' || e.target?.label === 'document';
  return false;
}

/** Why a case can't run live here, or ''. */
export function skipReason(c) {
  if (!c.mode?.includes('live')) return 'offline only';
  const stage = c.given?.stage;
  if (!stage) return c.given?.windows ? 'a recorded world (scored offline)' : 'no stage';
  const s = STAGES[stage];
  if (!s) return `no stage ${stage}`;
  if (s.skip) return s.skip;
  // HARNESS_NO_TEXTEDIT: TextEdit can't be scripted on this run (it stopped answering Apple events): its stages are skipped.
  if (process.env.HARNESS_NO_TEXTEDIT && (/textedit/.test(stage) || /textedit|TextEdit/.test(String(s.build ?? '')))) return 'TextEdit unavailable on this run';
  const events = c.events ?? [];
  if (events.some((e) => e.kind === 'world') || (c.actions && !c.say && !events.some((e) => e.kind === 'say'))) return 'a helper-level case: scored by the executor, not a voice call';
  if (c.suite === 'E2' && events.some((e) => e.kind === 'change')) return 'measures the v2 world model (Phase 1): no v1 reader to time';
  const unplayable = events.find((e) => !eventPlayable(e));
  if (unplayable) return `can't play here: ${unplayable.kind} ${unplayable.text ?? JSON.stringify(unplayable.target ?? {})}`;
  const words = [c.say, ...(c.events ?? []).map((e) => e.text)].filter(Boolean).join(' ');
  if (NEEDS_SECOND_DESKTOP.test(words) || s.needs === 'second-desktop') return 'needs a second empty desktop';
  return '';
}

const screenLocked = () => { try { return /"CGSSessionScreenIsLocked"=Yes/.test(execFileSync('ioreg', ['-n', 'Root', '-d1'], { encoding: 'utf8' })); } catch { return null; } };

/** The call log rows (memory/voice_calls) at or after `from`: attention takes for screenshots and capture cost. */
function callLogRows(from) {
  const dir = join(COWORK_HOME, 'memory', 'voice_calls');
  const rows = [];
  try {
    const files = execFileSync('ls', [dir], { encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.jsonl')).sort().slice(-3);
    for (const f of files) {
      for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
        try { const r = JSON.parse(line); if (Date.parse(r.at) >= from) rows.push(r); } catch { /* a partial line */ }
      }
    }
  } catch { /* no log yet */ }
  return rows;
}
const median = (xs) => { const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

/** A point event: onto a harness field found by label (AX on the harness window), a point in the harness window, or a harness window's middle. */
async function point(ctx, target = {}) {
  if (target.label && ctx.chromeId) {
    const pid = await chromePid();
    const roles = target.role && AX_ROLES[target.role] ? [AX_ROLES[target.role]] : FORM_LABELS.has(target.label) ? ['AXTextField'] : LABEL_ROLES;
    for (const role of roles) {
      const out = await hands('find', pid, ctx.titlePrefix || '', target.label, role).catch(() => '');
      const [x, y] = out.trim().split(' ').map(Number);
      if (Number.isFinite(y)) { ctx.persona.pointedLabel = FORM_LABELS.has(target.label) ? target.label : ''; return hands('move', x, y); }
    }
    throw new Error(`no ${target.label} in the harness window`);
  }
  if (target.point && ctx.chromeId) {
    const b = await chromeBounds(ctx.chromeId);
    if (b) return hands('move', b.x + target.point.x, b.y + target.point.y);
  }
  if (target.app === 'Google Chrome' && ctx.chromeId) {
    const b = await chromeBounds(ctx.chromeId);
    if (b) return hands('move', b.x + b.w / 2, b.y + b.h / 2);
  }
  if (target.app === 'TextEdit' && ctx.textedit) {
    const b = await textEditBounds(ctx.textedit);
    if (b) return hands('move', b.x + b.w / 2, b.y + b.h / 2);
  }
  throw new Error('a point event with no harness target');
}

/** A select event: the order page selects its own order number on "#sel"; the TextEdit fixture selects all. */
async function select(ctx, target = {}) {
  if (target.label === 'Note' && ctx.chromeId) return chromeGo(ctx.chromeId, `file://${join(ctx.runDir, 'web', 'order.html')}#sel`);
  if (target.label === 'document' && ctx.textedit) return keystrokeInto('TextEdit', ctx.textedit, 'a', ['command']);
  throw new Error('a select event with no harness target');
}

/** Plays the case's words and events on their schedule; says never overlap, other events don't wait for speech. */
async function play(h, ctx, c) {
  const events = c.events?.length ? [...c.events].sort((a, b) => a.at_ms - b.at_ms) : [{ at_ms: 0, kind: 'say', text: c.say }];
  const t0 = Date.now();
  let speaking = Promise.resolve();
  let says = 0;
  const background = [];
  for (const e of events) {
    const wait = t0 + e.at_ms - Date.now();
    if (wait > 0) await sleep(wait);
    if (e.kind === 'say' && e.text) { says += 1; const text = e.text; speaking = speaking.then(() => h.say(text)); }
    else if (e.kind === 'point') await point(ctx, e.target);
    else if (e.kind === 'select') await select(ctx, e.target);
    else if (e.kind === 'raise') await raiseOwn(h, ctx, e.target?.app);
    else if (e.kind === 'wait') await sleep(e.ms ?? 0);
    else if (e.kind === 'change') {
      const act = personaAction(e.text);
      if (act.background) background.push(act.run(h, ctx));
      else await act.run(h, ctx);
    }
  }
  await speaking;
  ctx.background = Promise.all(background);
  ctx.background.catch(() => {}); // awaited in settle(); this only keeps an early failure from going unhandled
  return says;
}

/** Waits for the case to settle: a confirm or help question is declined out loud, then quiet. */
async function settle(h, ctx, after) {
  const end = await h.taskSettles({ after, timeout: 120_000 });
  ctx.settledSource = end?.source || end?.event || '';
  if (end?.source === 'task-waiting_confirm' || end?.source === 'task-waiting_help') {
    await h.quiet(1_500, { timeout: 15_000 });
    await h.say('No, leave it like that.');
  }
  await h.quiet(3_500, { timeout: 30_000 });
  await h.tasksDone({ after, cap: 60_000 });
  await ctx.background;
}

/** Leaves only what was there: the harness's own Chrome tabs, TextEdit documents and extra Terminal windows closed. */
async function cleanUp(h, ctx) {
  if (ctx.textedit && (ctx.menuOpen || ctx.sheetOpen) && (await textEditFrontIs(ctx.textedit).catch(() => false))) {
    await keystrokeInto('TextEdit', ctx.textedit, 'escape').catch(() => {});
  }
  await textEditCloseOwn(ctx.runDir);
  for (const id of ctx.extraTerminals ?? []) await terminalClose(id);
  await h.closeOwnChrome().catch(() => 0);
}

async function backToStart(start, note) {
  if ((await spaceNow()) === start) return true;
  const pid = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n')
    .filter((l) => /Contents\/MacOS\/Electron /.test(l) && l.includes(`remote-debugging-port=${opts.port}`)).map((l) => Number(l.trim().split(/\s+/)[0]))[0];
  if (pid) execFileSync('osascript', ['-e', 'on run argv', '-e', 'tell application "System Events" to set frontmost of (first process whose unix id is ((item 1 of argv) as integer)) to true', '-e', 'end run', String(pid)]);
  await sleep(1500);
  const ok = (await spaceNow()) === start;
  console.error(`space return (${note}): ${ok ? 'ok' : 'FAILED'}`);
  return ok;
}

async function runCase(c, rep, start) {
  const { runDir, rec, port, label } = opts;
  const runId = `${label}-${c.id}-r${rep}-${randomBytes(2).toString('hex')}`;
  const why = skipReason(c);
  if (why) return { run: runId, id: c.id, suite: c.suite, level: c.level, skipped: why };
  try { execFileSync('node', [join(import.meta.dirname, 'wait-ready.mjs'), String(port), '120000'], { stdio: 'ignore' }); } catch { console.error('renderer not ready'); }
  const saved = join(runDir, `.clip-${randomBytes(4).toString('hex')}`);
  execFileSync(HANDS_BIN, ['save', saved]);
  const h = await createHarness({ port, rec, runId, scenario: c.id, rep, runDir });
  const ctx = { runDir, h, extraTerminals: [], persona: { fields: {} }, background: Promise.resolve() };
  const t0 = Date.now();
  // The case guard: the person's windows and the Spaces as they were, compared after the case.
  const world0 = readWorld();
  let out;
  try {
    if (screenLocked()) throw Object.assign(new Error('screen locked'), { stop: true });
    h.mark('run_start', { label, title: c.title, suite: c.suite, level: c.level });
    out = await Promise.race([(async () => {
      await STAGES[c.given.stage].build(h, ctx);
      ctx.before = await stageFacts(ctx);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      ctx.t0 = Date.now();
      const says = await play(h, ctx, c);
      const spokeAt = h.lastSayEnd();
      await settle(h, ctx, spokeAt);
      const scored = await score(ctx, c.expect);
      const first = h.since(spokeAt, (r) => r._file === 'steps.jsonl' || r.event === 'front_reached')[0];
      const takes = callLogRows(ctx.t0).filter((r) => r.event === 'attention_take');
      await h.hangUp();
      return {
        ...scored,
        act_ms: first ? first._t - spokeAt : null,
        screenshots_per_instruction: says ? takes.filter((r) => r.frame_sent).length / says : null,
        capture_ms_p50: median(takes.map((r) => r.capture_ms)),
      };
    })(), sleep(opts.limitMs).then(() => { throw new Error('case time limit'); })]);
  } catch (err) {
    out = { success: false, error: String(err?.message || err).slice(0, 200), stop: Boolean(err?.stop) || /own-windows check/.test(String(err?.message)) };
    try { if (await h.callLive()) await h.hangUp({ wait: false }); } catch { /* the app may be gone */ }
  } finally {
    await cleanUp(h, ctx).catch(() => {});
    h.mark('run_end', { ms: Date.now() - t0 });
    h.close();
    try { execFileSync(HANDS_BIN, ['restore', saved]); } finally { execFileSync('rm', ['-f', saved]); }
  }
  if (!(await backToStart(start, runId))) out = { ...out, stop: true, error: out.error || 'could not return to the start Space' };
  const changed = worldChanges(world0, readWorld(), opts.owner);
  if (changed.length) out = { ...out, success: false, stop: true, error: `case guard: ${changed.slice(0, 3).join('; ')}` };
  return { run: runId, id: c.id, suite: c.suite, level: c.level, ms: Date.now() - t0, ...out };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? '1' : all[i + 1]]] : acc), []));
  if (!args['run-dir'] || !args.dataset) { console.error('--run-dir and --dataset are required'); process.exit(2); }
  opts.runDir = resolve(args['run-dir']);
  opts.rec = join(opts.runDir, 'rec');
  opts.port = Number(args.port || 9341);
  opts.label = args.label || args.dataset;
  opts.limitMs = Number(args['limit-ms'] || opts.limitMs);
  const reps = Number(args.reps || 1);
  const only = args.cases ? new Set(args.cases.split(',')) : null;
  const cases = loadCases(args.dataset).filter((c) => !only || only.has(c.id));
  const start = await spaceNow();
  opts.owner = ownerPidsOf(readWorld(), appPidsNow(REPO));
  console.error(`start space ${start}; ${cases.length} cases`);
  outer: for (let rep = 1; rep <= reps; rep++) {
    for (const c of cases) {
      const r = await runCase(c, rep, start);
      console.log(JSON.stringify(r));
      // A failed own-window check, a locked screen or a lost Space stops the set: never forced.
      if (r.stop) { console.error(`stopping: ${r.error}`); break outer; }
      if (!r.skipped) await sleep(3_000);
    }
  }
  // Open sockets (CDP, the widget) would keep node up: the set is over.
  process.exit(0);
}
