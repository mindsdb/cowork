// Scenario runner. Needs the dev app up (run-live-5822.sh) with CDP on --port.
//   node run.mjs --run-dir <overnight/run-xxxx> [--scenarios S1,S2|all] [--reps 3] [--port 9341] [--label baseline]
// Writes harness-events.jsonl into <run-dir>/rec (the app's COWORK_VOICE_RECORD_DIR), one run id per scenario rep.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { createHarness, sleep } from './lib/harness.mjs';
import { HANDS_BIN, SPACE_BIN } from './lib/paths.mjs';
import { SCENARIOS as BASE } from './scenarios.mjs';
import { HANDS_SCENARIOS } from './scenarios-hands.mjs';
const SCENARIOS = { ...BASE, ...HANDS_SCENARIOS };
const HANDS = HANDS_BIN;

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]?.startsWith('--') || all[i + 1] === undefined ? '1' : all[i + 1]]] : acc), []));
const runDir = args['run-dir'] && resolve(args['run-dir']);
if (!runDir) { console.error('--run-dir is required'); process.exit(2); }
const rec = join(runDir, 'rec');
const port = Number(args.port || 9341);
const reps = Number(args.reps || 1);
const label = args.label || 'run';
const ids = !args.scenarios || args.scenarios === 'all' ? Object.keys(SCENARIOS).filter((k) => /^S\d+$/.test(k)) : args.scenarios.split(',');
/** Whether the Mac's screen is locked now (ioreg's console session). */
const screenLocked = () => { try { return /"CGSSessionScreenIsLocked"=Yes/.test(execFileSync('ioreg', ['-n', 'Root', '-d1'], { encoding: 'utf8' })); } catch { return null; } };
const SPACE = SPACE_BIN;
const spaceNow = () => { try { return execFileSync(SPACE, { encoding: 'utf8' }).trim(); } catch { return '0'; } };
const START_SPACE = spaceNow();
/** Back to the start Space: the harness app's window lives there, so bringing its process forward goes back. */
async function backToStart(note) {
  if (spaceNow() === START_SPACE) return true;
  const pid = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((l) => /Contents\/MacOS\/Electron /.test(l) && l.includes('remote-debugging-port=9341')).map((l) => Number(l.trim().split(/\s+/)[0]))[0];
  if (pid) execFileSync('osascript', ['-e', 'on run argv', '-e', 'tell application "System Events" to set frontmost of (first process whose unix id is ((item 1 of argv) as integer)) to true', '-e', 'end run', String(pid)]);
  await sleep(1500);
  const ok = spaceNow() === START_SPACE;
  console.error(`space return (${note}): ${ok ? 'ok' : 'FAILED'}`);
  return ok;
}
console.error(`start space ${START_SPACE}`);
const LIMIT_MS = Number(args['limit-ms'] || 6 * 60_000);

for (let rep = 1; rep <= reps; rep++) {
  for (const id of ids) {
    const sc = SCENARIOS[id];
    if (!sc) { console.error(`no scenario ${id}`); continue; }
    // The renderer may have reloaded (a dev server restart): wait until it offers the call button again.
    try { execFileSync('node', [join(import.meta.dirname, 'wait-ready.mjs'), String(port), '120000'], { stdio: 'ignore' }); } catch { console.error('renderer not ready'); }
    const runId = `${label}-${id}-r${rep}-${randomBytes(2).toString('hex')}`;
    // The owner's clipboard, whole, saved before each run and put back after (never read or logged).
    const saved = join(runDir, `.clip-${randomBytes(4).toString('hex')}`);
    execFileSync(HANDS, ['save', saved]);
    if (screenLocked()) { execFileSync(HANDS, ['restore', saved]); execFileSync('rm', ['-f', saved]); console.error('screen locked: stopping'); process.exit(3); }
    const h = await createHarness({ port, rec, runId, scenario: id, rep, runDir });
    h.mark('run_start', { label, title: sc.title, screen_locked: screenLocked(), client: args.client || null, server: args.server || null });
    const t0 = Date.now();
    let result;
    try {
      result = await Promise.race([sc.run(h), sleep(LIMIT_MS).then(() => { throw new Error('scenario time limit'); })]);
    } catch (err) {
      result = { success: false, error: String(err?.message || err) };
      try { if (await h.callLive()) await h.hangUp({ wait: false }); } catch { /* the app may be gone */ }
    }
    // Leave no harness pages behind: the next run starts from exactly one fresh set of tabs.
    await h.closeOwnChrome().catch(() => 0);
    h.mark('run_end', { result, ms: Date.now() - t0 });
    console.log(JSON.stringify({ run: runId, ms: Date.now() - t0, ...result }));
    h.close();
    try { execFileSync(HANDS, ['restore', saved]); } finally { execFileSync('rm', ['-f', saved]); }
    if (!(await backToStart(runId))) { console.error('could not return to the start Space: stopping'); process.exit(4); }
    // Back to the starting Space (the harness never leaves it on purpose; checked).
    await sleep(3_000);
  }
}
