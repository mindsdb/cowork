// The harness API a scenario script uses: speak (clip mic), wait on the app's own dev logs, start / hang up calls,
// set the stage (Terminal with a `cat`, Chrome on local pages, TextEdit with a run-folder file).
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RUN_ROOT } from './paths.mjs';
import { promisify } from 'node:util';
import { connect } from './cdp.mjs';
import { CLIP_MIC_SCRIPT, clip } from './audio.mjs';

const run = promisify(execFile);
// The overnight folder: every page the harness opens lives under it.
// Every run folder lives under this root: the harness's own pages are file:// URLs inside it.
const OWN_PREFIX = `${RUN_ROOT}/`;
export const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/** Tails the jsonl files of a recording folder; rows get `_file` and `_t` (ms since epoch). */
class Tail {
  constructor(dir) { this.dir = dir; this.pos = {}; this.rows = []; }
  poll() {
    for (const file of ['voice-text.jsonl', 'voice-turns.jsonl', 'steps.jsonl', 'call-timing.jsonl']) {
      const path = join(this.dir, file);
      if (!existsSync(path)) continue;
      const size = statSync(path).size;
      // First look: start at the end (only what happens from now); a file that appears later is read whole.
      if (this.pos[file] === undefined) { this.pos[file] = this.started ? 0 : size; if (!this.started) continue; }
      const from = this.pos[file];
      if (size <= from) continue;
      const fd = readFileSync(path).subarray(from, size).toString('utf8');
      const last = fd.lastIndexOf('\n');
      if (last < 0) continue;
      this.pos[file] = from + Buffer.byteLength(fd.slice(0, last + 1));
      for (const line of fd.slice(0, last + 1).split('\n')) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          row._file = file;
          row._t = typeof row.t === 'number' ? row.t : Date.parse(row.at || row.recorded_at || '') || Date.now();
          this.rows.push(row);
        } catch { /* partial */ }
      }
    }
    this.started = true;
  }
}

export async function createHarness({ port, rec, runId, scenario, rep, mode = 'clip', runDir }) {
  const cdp = await connect(port);
  // The desktop widget's page: its End call ends a call whose card has folded away.
  const widget = await connect(port, { match: (t) => /computer-widget/.test(t.url) }).catch(() => null);
  const tail = new Tail(rec);
  tail.poll();
  const events = join(rec, 'harness-events.jsonl');
  const mark = (event, data = {}) => {
    const row = { t: Date.now(), run: runId, scenario, rep, event, ...data };
    appendFileSync(events, `${JSON.stringify(row)}\n`);
    return row;
  };
  let lastSayEnd = Date.now();
  const runStart = Date.now();

  // After each utterance, the front app is polled for 15 s (about every 150 ms); each change is a front_reached row.
  let frontWatch = 0;
  const watchFront = (from) => {
    const mine = ++frontWatch;
    void (async () => {
      let last = null;
      while (mine === frontWatch && Date.now() < from + 15_000) {
        try {
          const { stdout } = await run('osascript', ['-e', 'tell application "System Events" to get name of first application process whose frontmost is true'], { timeout: 3_000 });
          const app = stdout.trim();
          if (app !== last) { if (last !== null) mark('front_reached', { app, after: from }); last = app; }
        } catch { /* try again */ }
        await sleep(100);
      }
    })();
  };
  const h = {
    runDir, mark, sleep, cdp,
    rows: () => { tail.poll(); return tail.rows; },
    since: (t, pred = () => true) => h.rows().filter((r) => r._t >= t && pred(r)),
    /** Waits until pred holds on a row at/after `after`; returns it, or null on timeout. */
    async waitFor(pred, { after = Date.now(), timeout = 30_000 } = {}) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        const hit = h.rows().find((r) => r._t >= after && pred(r));
        if (hit) return hit;
        await sleep(100);
      }
      return null;
    },
    async installMic() {
      if (mode !== 'clip') return;
      await cdp.evaluate(CLIP_MIC_SCRIPT);
    },
    /** Says `text` into the call (clip mic); resolves when the clip has played. */
    async say(text) {
      if (mode !== 'clip') throw new Error('say() needs the clip mic');
      const c = await clip(text);
      const b64 = readFileSync(c.wav).toString('base64');
      const key = c.wav;
      const r = await cdp.evaluate(`window.__harnessMic.play(${JSON.stringify(key)}, ${JSON.stringify(b64)})`);
      if (r?.error) throw new Error(r.error);
      mark('user_said', { text, start: r.start, end: r.end });
      lastSayEnd = r.end;
      watchFront(r.end);
      return r;
    },
    lastSayEnd: () => lastSayEnd,
    /** Whether a call runs: the composer's call button is not offered (a live call hides it, card or not). */
    callLive: async () => !(await cdp.evaluate("Boolean([...document.querySelectorAll('.voice-send-btn')].length)")),
    async startCall() {
      await h.installMic();
      if (await h.callLive()) await h.hangUp();
      // The main window shows the home composer (with its voice button).
      let clicked = await cdp.click('.voice-send-btn:not(.is-live)');
      if (!clicked) {
        await cdp.evaluate("(() => { const a = [...document.querySelectorAll('a,button')].find((e) => /new (task|chat)/i.test(e.getAttribute('aria-label') || e.textContent || '')); a?.click(); })()");
        await sleep(800);
        clicked = await cdp.click('.voice-send-btn:not(.is-live)');
      }
      if (!clicked) throw new Error('no call button');
      let t0 = Date.now();
      mark('call_click');
      let timing = await h.waitFor((r) => r._file === 'call-timing.jsonl', { after: t0, timeout: 20_000 });
      // The first call after a launch can miss its window (the session warms up): end it and call once more.
      if (!timing) {
        mark('call_retry');
        if (await h.callLive()) { await cdp.click('.voice-call__x') || (widget && await widget.click('.cw-ctl--end')); await sleep(2000); }
        if (await cdp.click('.voice-send-btn:not(.is-live)')) {
          t0 = Date.now();
          timing = await h.waitFor((r) => r._file === 'call-timing.jsonl', { after: t0, timeout: 30_000 });
        }
      }
      mark('call_live', { ok: Boolean(timing) });
      if (!timing) throw new Error('call did not go live');
      return timing;
    },
    /** Waits until every task this run started has ended (a task_end per stepped episode, and none running), up to `cap`. */
    async tasksDone({ after = runStart, cap = 120_000 } = {}) {
      const end = Date.now() + cap;
      while (Date.now() < end) {
        const rows = h.since(after);
        const ended = new Set(rows.filter((r) => r.event === 'task_end').map((r) => r.id));
        const episodes = new Set(rows.filter((r) => r._file === 'steps.jsonl').map((r) => r.episode));
        const open = [...episodes].filter((e) => !ended.has(e));
        // A task asked for but not stepped yet: its narrator's state rows came, no end yet.
        const lastState = rows.filter((r) => r.event === 'speech_submit' && r.source === 'task-state').pop();
        const lastEnd = rows.filter((r) => r.event === 'task_end').pop();
        const pending = lastState && (!lastEnd || lastEnd._t < lastState._t - 2_000);
        if (!open.length && !pending) { mark('tasks_done', { waited_ms: Date.now() - (end - cap) }); return true; }
        await sleep(500);
      }
      mark('tasks_done', { capped: true, waited_ms: cap });
      return false;
    },
    async hangUp({ wait = true } = {}) {
      if (wait) await h.tasksDone();
      let ok = await cdp.click('.voice-call__x');
      if (!ok && widget) ok = await widget.click('.cw-ctl--end');
      mark('hang_up', { ok });
      await sleep(1500);
      return ok;
    },
    /** Waits for the agent's audio to start after `after` (default: the last clip's end). */
    agentAudio: ({ after = lastSayEnd, timeout = 20_000 } = {}) => h.waitFor((r) => r.event === 'agent_audio' && r.on === true, { after, timeout }),
    /** Waits for the next computer step recorded after `after`. */
    step: ({ after = lastSayEnd, timeout = 60_000, pred = () => true } = {}) => h.waitFor((r) => r._file === 'steps.jsonl' && pred(r), { after, timeout }),
    /** Waits for a task to end (task_end row) after `after`. */
    taskEnd: ({ after = lastSayEnd, timeout = 150_000 } = {}) => h.waitFor((r) => r.event === 'task_end', { after, timeout }),
    /** Waits for a task to wait on the person (a confirm or help question) or end. */
    taskSettles: ({ after = lastSayEnd, timeout = 150_000 } = {}) => h.waitFor((r) => r.event === 'task_end' || (r.event === 'speech_start' && /^task-(waiting_confirm|waiting_help|done|failed|stopped)/.test(r.source || '')), { after, timeout }),
    /** Waits until nothing was said, heard or stepped for `ms` (or timeout). */
    async quiet(ms = 4_000, { timeout = 60_000 } = {}) {
      const end = Date.now() + timeout;
      let lastAt = Date.now();
      while (Date.now() < end) {
        const busy = h.rows().filter((r) => r._t > lastAt && (r._file === 'steps.jsonl' || ['agent_audio', 'said', 'heard', 'speech_start'].includes(r.event)));
        if (busy.length) lastAt = Math.max(...busy.map((r) => r._t));
        const audioOn = (() => { const a = h.rows().filter((r) => r.event === 'agent_audio'); return a.length && a[a.length - 1].on; })();
        if (audioOn) lastAt = Date.now();
        if (Date.now() - lastAt >= ms) return true;
        await sleep(200);
      }
      return false;
    },
    // ---- stage (only run-folder files; fixed AppleScript) ----
    async osa(lines) { const args = lines.flatMap((l) => ['-e', l]); const { stdout } = await run('osascript', args, { timeout: 20_000 }); return stdout.trim(); },
    /** Terminal shows `cat <file>` (a run-folder file), in the harness's own Terminal window (made once, reused). */
    async terminalCat(file) {
      if (!file.startsWith(runDir)) throw new Error('outside run folder');
      const idFile = join(runDir, '.terminal-window');
      const known = existsSync(idFile) ? readFileSync(idFile, 'utf8').trim() : '';
      const script = [
        'on run argv',
        'set f to item 1 of argv',
        'set known to item 2 of argv',
        'tell application "Terminal"',
        'set w to missing value',
        'if known is not "" then',
        'try',
        'set w to window id (known as integer)',
        'if busy of selected tab of w then set w to missing value',
        'end try',
        'end if',
        'if w is missing value then',
        'set t to do script ("clear; cat " & quoted form of f)',
        'delay 0.5',
        'set w to first window whose selected tab is t',
        'else',
        'do script ("clear; cat " & quoted form of f) in selected tab of w',
        'end if',
        'set index of w to 1',
        'activate',
        'return id of w',
        'end tell',
        'end run',
      ];
      const { stdout } = await run('osascript', [...script.flatMap((l) => ['-e', l]), file, known], { timeout: 20_000 });
      writeFileSync(idFile, stdout.trim());
      await sleep(1000);
      // Only our own window, in front on this Space (System Events sees this Space only): else the run aborts.
      const mine = (await run('osascript', ['-e', `tell application "Terminal" to get name of window id ${Number(stdout.trim())}`], { timeout: 10_000 })).stdout.trim();
      let front = '';
      for (let tries = 0; tries < 6 && !(mine && front === mine); tries += 1) {
        if (tries) await sleep(500);
        front = (await run('osascript', ['-e', 'tell application "System Events" to tell process "Terminal" to get name of (first window whose value of attribute "AXMain" is true)'], { timeout: 10_000 }).catch(() => ({ stdout: '' }))).stdout.trim();
      }
      if (!mine || front !== mine) throw new Error('own-windows check: the harness Terminal window is not in front on this Space');
    },
    /** Closes only Chrome tabs showing the harness's own pages (file:// under the overnight folder); logs each URL closed. */
    async closeOwnChrome() {
      const prefix = `file://${OWN_PREFIX}`;
      const script = ['on run argv', 'set prefix to item 1 of argv', 'set closed to {}', 'tell application "Google Chrome"',
        'set ids to id of every window', 'repeat with wid in ids', 'try', 'set w to window id wid',
        'repeat with i from (count of tabs of w) to 1 by -1',
        'set u to URL of tab i of w', 'if u starts with prefix then', 'set end of closed to u', 'close tab i of w', 'end if',
        'end repeat', 'end try', 'end repeat', 'end tell', "set AppleScript's text item delimiters to linefeed", 'return closed as text', 'end run'];
      try {
        const { stdout } = await run('osascript', [...script.flatMap((l) => ['-e', l]), prefix], { timeout: 30_000 });
        const closed = stdout.trim() ? stdout.trim().split('\n') : [];
        mark('chrome_closed_own', { n: closed.length, urls: closed.map((u) => u.slice(prefix.length - 1)).join(' ') });
        appendFileSync(join(OWN_PREFIX, 'chrome-closed.log'), closed.map((u) => `${new Date().toISOString()} ${runId} ${u}\n`).join(''));
        return closed.length;
      } catch (err) { mark('chrome_closed_own', { error: String(err?.message || err).slice(0, 200) }); return 0; }
    },
    /** Chrome: a fresh harness window with these run-folder pages as tabs (the first active), after closing the harness's old tabs. */
    async chromePages(files) {
      await h.closeOwnChrome();
      if (files.some((f) => !f.startsWith(runDir))) throw new Error('outside run folder');
      const urls = files.map((f) => `file://${f}`);
      const script = [
        'on run argv',
        'set prefix to item 1 of argv',
        'tell application "Google Chrome"',
        'set wid to missing value',
        'repeat with x in windows',
        'try',
        'if (URL of tab 1 of x) starts with prefix then set wid to id of x',
        'end try',
        'end repeat',
        'if wid is missing value then',
        'set wid to id of (make new window)',
        'end if',
        'set n to (count of argv) - 1',
        'repeat while (count of tabs of window id wid) < n',
        'tell window id wid to make new tab',
        'end repeat',
        'repeat while (count of tabs of window id wid) > n',
        'close last tab of window id wid',
        'end repeat',
        'repeat with i from 1 to n',
        'set URL of tab i of window id wid to item (i + 1) of argv',
        'end repeat',
        'set active tab index of window id wid to 1',
        'set index of window id wid to 1',
        'activate',
        'return wid',
        'end tell',
        'end run',
      ];
      const { stdout } = await run('osascript', [...script.flatMap((l) => ['-e', l]), `file://${runDir}`, ...urls], { timeout: 20_000 });
      await sleep(1200);
      // Only our own window, in front on this Space: else the run aborts.
      const title = (await run('osascript', ['-e', `tell application "Google Chrome" to get title of active tab of window id ${Number(stdout.trim())}`], { timeout: 10_000 })).stdout.trim();
      let front = '';
      let why = '';
      for (let tries = 0; tries < 6 && !(title && front.startsWith(title)); tries += 1) {
        if (tries) await sleep(500);
        front = (await run('osascript', ['-e', 'tell application "System Events" to tell process "Google Chrome" to get name of (first window whose value of attribute "AXMain" is true)'], { timeout: 10_000 }).catch((e) => { why = String(e?.stderr || e?.message || '').slice(0, 120); return { stdout: '' }; })).stdout.trim();
      }
      if (!front) throw new Error(`own-windows check: no main Chrome window (${why})`);
      if (!title || !front.startsWith(title)) throw new Error(`own-windows check: the harness Chrome window is not in front on this Space (main ${front.length} chars, ours ${title.length})`);
    },
    /** The harness Chrome window: its tab titles and active tab index (1-based); null when gone. */
    async chromeState() {
      const script = ['on run argv', 'set prefix to item 1 of argv', 'tell application "Google Chrome"', 'repeat with x in windows', 'repeat with t in tabs of x', 'if (URL of t) starts with prefix then', 'set out to (active tab index of x as text)', 'repeat with u in tabs of x', 'set out to out & linefeed & (title of u)', 'end repeat', 'return out', 'end if', 'end repeat', 'end repeat', 'end tell', 'return ""', 'end run'];
      const { stdout } = await run('osascript', [...script.flatMap((l) => ['-e', l]), `file://${runDir}`], { timeout: 20_000 });
      const [active, ...titles] = stdout.trim().split('\n');
      return active ? { active: Number(active), titles } : null;
    },
    async activate(app) { await run('osascript', ['-e', 'on run argv', '-e', 'tell application (item 1 of argv) to activate', '-e', 'end run', app]); await sleep(800); },
    async frontApp() { return h.osa(['tell application "System Events" to get name of first application process whose frontmost is true']); },
    async textEdit(file) {
      if (!file.startsWith(runDir)) throw new Error('outside run folder');
      await run('open', ['-a', 'TextEdit', file]);
      await sleep(1200);
    },
  };
  h.close = () => { frontWatch += 1; cdp.close(); widget?.close(); };
  return h;
}
