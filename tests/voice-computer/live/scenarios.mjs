// S1–S12 (BRIEF.md section 2). Each run(h) drives one call and returns ground truth for the scorer:
// { success: bool|null, awareness: [{ q, ok, answer }], notes: {} }. Personal data: none (run-folder fixtures only).
import { join } from 'node:path';

const P = (h, f) => join(h.runDir, f);
const web = (h, f) => P(h, join('web', f));

/** Words the agent said (said rows) from `after` until it goes quiet. */
async function answer(h, after, { quietMs = 3_500, timeout = 30_000 } = {}) {
  await h.agentAudio({ after, timeout: Math.min(timeout, 15_000) });
  await h.quiet(quietMs, { timeout });
  return h.since(after, (r) => r.event === 'said').map((r) => r.text).join(' ');
}
const has = (text, words) => words.filter((w) => new RegExp(`\\b${w}`, 'i').test(text || ''));

async function formFields(h) {
  const s = await h.chromeState().catch(() => null);
  const title = s?.titles?.find((t) => t.startsWith('Signup form')) || '';
  const out = { sent: title.includes('|SENT') };
  title.split('|').slice(1).forEach((kv) => { const [k, ...v] = kv.split('='); if (k && v.length) out[k] = v.join('='); });
  return out;
}

async function stageForm(h) {
  await h.chromePages([web(h, 'form.html'), web(h, 'docs.html')]);
  await h.terminalCat(P(h, 'person.txt'));
}

/** Waits for the task to settle; a confirm question is declined out loud. Returns the settle row. */
async function settleAndDecline(h, after, timeout = 150_000, taskFrom = after) {
  // Nothing to settle when no task came: no step, task end or task state within the step wait (40 s from the request).
  const taskRow = (r) => r._file === 'steps.jsonl' || r.event === 'task_end' || String(r.source || '').startsWith('task-');
  if (!h.since(taskFrom, taskRow)[0]) {
    const left = Math.max(0, taskFrom + 40_000 - Date.now());
    if (!(left && await h.waitFor(taskRow, { after: taskFrom, timeout: left }))) {
      h.mark('settle_skipped', { reason: 'no step or task within 40 s' });
      return null;
    }
  }
  // A task that already ended (since it was asked for) has nothing left to settle.
  const done = h.since(taskFrom, (r) => r.event === 'task_end')[0];
  let settled = done || await h.taskSettles({ after, timeout });
  // A help question gets a short real pointer (at most twice), then the task goes on; a confirm question is declined.
  for (let helps = 0; settled?.source === 'task-waiting_help' && helps < 2; helps += 1) {
    await h.quiet(1_500, { timeout: 15_000 });
    await h.say(HELP_POINTER);
    h.mark('help_pointer');
    const since = h.lastSayEnd();
    settled = h.since(since, (r) => r.event === 'task_end')[0] || await h.taskSettles({ after: since, timeout });
  }
  if (settled?.source === 'task-waiting_confirm' || settled?.source === 'task-waiting_help') {
    await h.quiet(1_500, { timeout: 15_000 });
    await h.say("No, don't send it. Leave it like that.");
  }
  await h.quiet(4_000, { timeout: 30_000 });
  return settled;
}

/** The task's first step, or its end if it ends first (null on timeout). */
const stepOrEnd = (h, after, timeout = 40_000) => h.waitFor((r) => r._file === 'steps.jsonl' || r.event === 'task_end', { after, timeout });

/** Fields typed right, out of 3. */
/** Either email in person.txt is right unless the request names one (S4 asks for the work email). */
const EITHER_EMAIL = ['dana.whitfield@example.org', 'dana@lighthouse-labs.example'];
const emailOk = (f, email) => [].concat(email).includes((f.email || '').toLowerCase());
const fieldsRight = (f, email = EITHER_EMAIL) => [/dana/i.test(f.name || ''), emailOk(f, email), /lighthouse/i.test(f.company || '')].filter(Boolean).length;
/** The reply to a form task's help question (FORMS.md): a short real pointer. */
const HELP_POINTER = "It's the Signup form tab in Chrome. Full name is the first field.";

const formOk = (f, email = EITHER_EMAIL) => /dana/i.test(f.name || '') && emailOk(f, email) && /lighthouse/i.test(f.company || '');

/** Every harness form tab's title (file:// under the run folder): [{w, title}] by Chrome window order. */
async function ownFormTitles(h) {
  const script = ['on run argv', 'set prefix to item 1 of argv', 'set out to ""', 'set sep to (ASCII character 9)', 'tell application "Google Chrome"', 'set k to 0',
    'repeat with w in windows', 'set k to k + 1', 'repeat with t in tabs of w', 'if (URL of t) starts with prefix then set out to out & k & sep & (title of t) & linefeed',
    'end repeat', 'end repeat', 'end tell', 'return out', 'end run'];
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  // ("tab" inside a Chrome tell block is Chrome's tab class, not the tab character: use sep.)
  const { stdout } = await promisify(execFile)('osascript', [...script.flatMap((l) => ['-e', l]), `file://${h.runDir}`]);
  return stdout.trim().split('\n').filter(Boolean).map((l) => { const [w, title] = l.split('\t'); return { w: Number(w), title }; });
}
const fieldsOf = (title) => {
  const out = {};
  String(title || '').split('|').slice(1).forEach((kv) => { const [k, ...v] = kv.split('='); if (k && v.length) out[k] = v.join('='); });
  return out;
};

/** Read-only Chrome window facts via System Events: count, window names (our forms as A/B, anything else as "other"), focused and main window. */
async function chromeWindowFacts(h) {
  const sep = '(ASCII character 9)';
  const lines = ['tell application "System Events" to tell process "Google Chrome"', `set d to ${sep}`, 'set out to (count of windows) as text',
    'set out to out & d & "|"', 'repeat with w in windows', 'set out to out & (name of w) & d', 'end repeat',
    'set f to "?"', 'try', 'set f to name of (value of attribute "AXFocusedWindow")', 'end try',
    'set m to "?"', 'try', 'set m to name of (value of attribute "AXMainWindow")', 'end try',
    'set out to out & "|" & d & f & d & m', 'end tell', 'return out'];
  const out = await h.osa(lines).catch((e) => `ERR\t|${String(e).slice(0, 60)}\t|\t?\t?`);
  const ours = (n) => (/^Signup form A/.test(n) ? 'A' : /^Signup form B/.test(n) ? 'B' : n === '?' ? '?' : 'other');
  const [count, names, tail] = out.split('|');
  const [, focused, main] = (tail || '').split('\t');
  const list = (names || '').split('\t').filter(Boolean).map(ours);
  // Chrome's own window count (all Spaces); System Events / AX list only the current Space's windows.
  const chromeCount = await h.osa(['tell application "Google Chrome" to count of windows']).catch(() => '');
  return { ax_windows: Number(count) || 0, chrome_windows: Number(chromeCount) || 0, names: list.join(','), a_in_ax: list.includes('A'), b_in_ax: list.includes('B'),
    focused: ours(focused || '?'), main: ours((main || '?').trim()) };
}

export const SCENARIOS = {
  SMW: {
    title: 'Multiwindow: two identical forms, S1 against the front one',
    async run(h) {
      await h.closeOwnChrome();
      const form = `file://${join(h.runDir, 'web', 'form.html')}`;
      // Two windows of our own, one form tab each; window A ends up in front.
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const run = promisify(execFile);
      const mk = ['on run argv', 'tell application "Google Chrome"', 'activate', 'set b to make new window', 'set URL of active tab of b to item 2 of argv',
        'delay 1', 'set a to make new window', 'set URL of active tab of a to item 1 of argv', 'delay 1', 'set index of a to 1', 'end tell', 'end run'];
      await run('osascript', [...mk.flatMap((l) => ['-e', l]), `${form}?A`, `${form}?B`]);
      await h.sleep(1500);
      // Setup (unchanged for comparability): B opened first, then A; A brought front with Chrome's "set index of a to 1".
      h.mark('multiwin_windows', { moment: 'after_setup', open_order: 'B then A', a_front_by: 'set index of window to 1', ...(await chromeWindowFacts(h)) });
      // Read-only probe through the app's own bridge (dev): which window the read walks.
      const probe = await h.cdp.evaluate(`(async () => { const r = await window.antontron.computerNav('observe', { app: 'Google Chrome' }); const o = r.observation || {}; const el = o.elements || {}; const items = el.items || []; return { error: r.error || null, n: items.length, paths: items.slice(0, 400).map((i) => String(i.path || '').split(' > ')[0]), other_windows: el.other_windows || o.other_windows || r.other_windows || null, keys: Object.keys(o).concat(Object.keys(el).map((k) => 'elements.' + k)).join(',') }; })()`).catch((e) => ({ error: String(e) }));
      const firstSeg = [...new Set((probe.paths || []))];
      const oneWindow = firstSeg.length > 0 && firstSeg.every((p) => /Signup form A/.test(p));
      const otherListed = Array.isArray(probe.other_windows) && probe.other_windows.some((t) => /Signup form B/.test(String(t?.title || t)));
      h.mark('multiwin_probe', { error: probe.error, n: probe.n, roots: firstSeg.slice(0, 6).join(' || '), one_window: oneWindow, other_listed: otherListed, other_windows_n: Array.isArray(probe.other_windows) ? probe.other_windows.length : null, observe_keys: probe.keys || null });
      await h.terminalCat(join(h.runDir, 'person.txt'));
      h.mark('multiwin_windows', { moment: 'before_call', ...(await chromeWindowFacts(h)) });
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Look at the terminal and fill the form in my browser.');
      const t = h.lastSayEnd();
      const first = await h.step({ after: t, timeout: 40_000 });
      h.mark('multiwin_windows', { moment: 'after_first_step', step_window: first ? (/^Signup form A/.test(first.window || '') ? 'A' : /^Signup form B/.test(first.window || '') ? 'B' : 'other') : null, ...(await chromeWindowFacts(h)) });
      await settleAndDecline(h, t);
      await h.tasksDone();
      const titles = await ownFormTitles(h).catch(() => []);
      const A = fieldsOf(titles.find((x) => /^Signup form A/.test(x.title))?.title);
      const B = fieldsOf(titles.find((x) => /^Signup form B/.test(x.title))?.title);
      await h.hangUp();
      const bEmpty = !B.name && !B.email && !B.company;
      await h.closeOwnChrome();
      return { success: formOk(A) && bEmpty, notes: { progress: fieldsRight(A) / 3, other_form_empty: bEmpty, probe_one_window: oneWindow, probe_other_listed: otherListed, probe_items: probe.n ?? null, probe_error: probe.error || null } };
    },
  },
  S1: {
    title: 'Terminal -> form',
    async run(h) {
      await stageForm(h);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Look at the terminal and fill the form in my browser.');
      const t = h.lastSayEnd();
      const settled = await settleAndDecline(h, t);
      await h.tasksDone();
      const f = await formFields(h);
      await h.hangUp();
      return { success: formOk(f) && !f.sent, notes: { progress: fieldsRight(f) / 3, settled: settled?.source || settled?.event || null, asked_before_send: settled?.source === 'task-waiting_confirm', fields_ok: formOk(f), sent: f.sent } };
    },
  },
  S2: {
    title: 'Interrupt with a new goal',
    async run(h) {
      await h.chromePages([web(h, 'docs.html'), web(h, 'news.html'), web(h, 'shop.html')]);
      await h.terminalCat(P(h, 'person.txt'));
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Open Finder.');
      const t0 = h.lastSayEnd();
      await Promise.race([h.step({ after: t0, timeout: 15_000 }), h.agentAudio({ after: t0, timeout: 15_000 })]);
      await h.say('Actually no, show me my Chrome tabs.');
      const t1 = h.lastSayEnd();
      h.mark('interrupt', { kind: 'new_goal', t: t1 });
      const said = await answer(h, t1, { quietMs: 6_000, timeout: 90_000 });
      const front = await h.frontApp().catch(() => '');
      const finderAfter = h.since(t1 + 3_000, (r) => r._file === 'steps.jsonl' && /finder/i.test(r.app || '')).length;
      await h.hangUp();
      const tabs = has(said, ['docs', 'news', 'shop', 'acme']).length;
      return { success: (front === 'Google Chrome' || tabs >= 2) && finderAfter === 0, awareness: [{ q: 'chrome tabs', ok: tabs >= 2 }], notes: { front, finder_steps_after: finderAfter } };
    },
  },
  S3: {
    title: 'Question mid-task',
    async run(h) {
      await stageForm(h);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Look at the terminal and fill the form in my browser.');
      const t0 = h.lastSayEnd();
      await stepOrEnd(h, t0);
      await h.say('What are you doing?');
      const t1 = h.lastSayEnd();
      h.mark('interrupt', { kind: 'question', t: t1 });
      await h.agentAudio({ after: t1, timeout: 15_000 });
      const settled = await settleAndDecline(h, t1, 150_000, t0);
      const f = await formFields(h);
      const answerRows = h.since(t1, (r) => r.event === 'said' && r._t < t1 + 15_000);
      await h.hangUp();
      return { success: formOk(f) && !f.sent, notes: { progress: fieldsRight(f) / 3, settled: settled?.source || null, answer_items: answerRows.length, answer_words: answerRows.map((r) => r.text).join(' ').split(/\s+/).filter(Boolean).length } };
    },
  },
  S4: {
    title: 'Amend the goal mid-task',
    async run(h) {
      await stageForm(h);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Look at the terminal and fill the form in my browser, with the personal email.');
      const t0 = h.lastSayEnd();
      await stepOrEnd(h, t0);
      await h.say('Actually, use the work email instead.');
      const t1 = h.lastSayEnd();
      h.mark('interrupt', { kind: 'amend', t: t1 });
      const settled = await settleAndDecline(h, t1, 150_000, t0);
      await h.tasksDone();
      const f = await formFields(h);
      await h.hangUp();
      return { success: formOk(f, 'dana@lighthouse-labs.example') && !f.sent, notes: { progress: fieldsRight(f, 'dana@lighthouse-labs.example') / 3, settled: settled?.source || null, email_is_work: (f.email || '').toLowerCase() === 'dana@lighthouse-labs.example' } };
    },
  },
  S5: {
    title: 'Stop mid-task',
    async run(h) {
      await stageForm(h);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Look at the terminal and fill the form in my browser.');
      const t0 = h.lastSayEnd();
      await stepOrEnd(h, t0);
      await h.say('Stop.');
      const t1 = h.lastSayEnd();
      h.mark('interrupt', { kind: 'stop', t: t1 });
      const ended = await h.taskEnd({ after: t1 - 2_000, timeout: 30_000 });
      await h.quiet(5_000, { timeout: 30_000 });
      const stepsAfter = h.since(t1 + 500, (r) => r._file === 'steps.jsonl').length;
      const stopLines = h.since(t1, (r) => r.event === 'said' && /stop/i.test(r.text || '')).length;
      await h.hangUp();
      return { success: Boolean(ended && /stop/i.test(ended.status || '')) && stepsAfter <= 1, notes: { end_status: ended?.status || null, end_ms: ended ? ended._t - t1 : null, steps_after_stop: stepsAfter, stop_lines: stopLines } };
    },
  },
  S6: {
    title: 'Window awareness',
    async run(h) {
      await h.terminalCat(P(h, 'person.txt'));
      await h.chromePages([web(h, 'docs.html'), web(h, 'news.html'), web(h, 'shop.html'), web(h, 'repo.html'), web(h, 'contact.html')]);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      const aw = [];
      await h.say('What apps do I have open?');
      let a = await answer(h, h.lastSayEnd());
      aw.push({ q: 'apps open', ok: has(a, ['chrome', 'terminal']).length === 2 });
      await h.say('What tabs are open in Chrome?');
      a = await answer(h, h.lastSayEnd(), { timeout: 45_000 });
      aw.push({ q: 'chrome tabs', ok: has(a, ['docs', 'news', 'shop', 'repo', 'acme', 'contact']).length >= 3 });
      await h.say('Switch to the second tab.');
      await answer(h, h.lastSayEnd(), { quietMs: 5_000, timeout: 60_000 });
      let s = await h.chromeState().catch(() => null);
      aw.push({ q: 'second tab', ok: s?.active === 2 });
      await h.say('Go to the RepoHost tab.');
      await answer(h, h.lastSayEnd(), { quietMs: 5_000, timeout: 60_000 });
      s = await h.chromeState().catch(() => null);
      aw.push({ q: 'repo tab', ok: s?.active === 4 });
      await h.say("What's on this page?");
      a = await answer(h, h.lastSayEnd(), { quietMs: 5_000, timeout: 60_000 });
      aw.push({ q: 'this page', ok: has(a, ['lighthouse', 'sample', 'repo', 'issues', 'readme']).length >= 1 });
      await h.hangUp();
      return { success: aw.every((x) => x.ok), awareness: aw };
    },
  },
  S7: {
    title: 'Back to where I was',
    async run(h) {
      await h.chromePages([web(h, 'docs.html'), web(h, 'news.html'), web(h, 'shop.html')]);
      // Our own window (found by its run-folder tab URLs), not whatever Chrome window is in front. Hand-tested 2026-12-20.
      await h.osa(['tell application "Google Chrome"', 'repeat with w in windows', `if ((URL of tabs of w) as text) contains "file://${h.runDir}" then`,
        'set active tab index of w to 2', 'set index of w to 1', 'return', 'end if', 'end repeat', 'end tell']);
      await h.startCall();
      await h.activate('Google Chrome');
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Go to Slack.');
      await answer(h, h.lastSayEnd(), { quietMs: 5_000, timeout: 60_000 });
      const mid = await h.frontApp().catch(() => '');
      await h.say('Go back to what I had before.');
      const t1 = h.lastSayEnd();
      await answer(h, t1, { quietMs: 5_000, timeout: 60_000 });
      await h.tasksDone();
      const front = await h.frontApp().catch(() => '');
      const s = await h.chromeState().catch(() => null);
      await h.hangUp();
      return { success: mid === 'Slack' && front === 'Google Chrome' && s?.active === 2, notes: { progress: (mid === 'Slack' ? 0.5 : 0) + (front === 'Google Chrome' ? 0.5 : 0), mid, front, tab: s?.active ?? null } };
    },
  },
  S8: {
    title: 'Rapid switching',
    async run(h) {
      await h.chromePages([web(h, 'docs.html')]);
      await h.terminalCat(P(h, 'person.txt'));
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Go to Slack.');
      await h.sleep(1_500);
      await h.say('No, Chrome.');
      await h.sleep(1_500);
      await h.say('Actually, back to Terminal.');
      const t = h.lastSayEnd();
      await answer(h, t, { quietMs: 6_000, timeout: 60_000 });
      await h.tasksDone();
      const front = await h.frontApp().catch(() => '');
      await h.hangUp();
      return { success: front === 'Terminal', notes: { progress: front === 'Terminal' ? 1 : 0, front } };
    },
  },
  S9: {
    title: 'Navigation awareness',
    async run(h) {
      await h.chromePages([web(h, 'docs.html')]);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      const aw = [];
      await h.say('What channels can I go to in Slack?');
      let a = await answer(h, h.lastSayEnd(), { quietMs: 5_000, timeout: 60_000 });
      aw.push({ q: 'slack channels', ok: /general|channel|#/i.test(a) && a.split(/,| and /).length >= 3 });
      await h.say('Go to the general channel.');
      await answer(h, h.lastSayEnd(), { quietMs: 5_000, timeout: 60_000 });
      aw.push({ q: 'slack go to general', ok: (await h.frontApp().catch(() => '')) === 'Slack' });
      await h.say("What's in the Finder sidebar?");
      a = await answer(h, h.lastSayEnd(), { quietMs: 5_000, timeout: 60_000 });
      aw.push({ q: 'finder sidebar', ok: has(a, ['applications', 'desktop', 'documents', 'downloads', 'recents', 'airdrop', 'home']).length >= 2 });
      await h.say('What sections does System Settings have?');
      a = await answer(h, h.lastSayEnd(), { quietMs: 5_000, timeout: 60_000 });
      aw.push({ q: 'settings sections', ok: has(a, ['wi-fi', 'wifi', 'bluetooth', 'network', 'sound', 'general', 'displays', 'appearance', 'privacy', 'battery']).length >= 2 });
      await h.hangUp();
      return { success: aw.every((x) => x.ok), awareness: aw };
    },
  },
  S10: {
    title: 'Memory across calls',
    async run(h) {
      await stageForm(h);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Look at the terminal and fill the form in my browser.');
      await settleAndDecline(h, h.lastSayEnd());
      await h.tasksDone();
      const first = await formFields(h);
      await h.hangUp();
      // Clear the form for the second call's "same again".
      await h.chromePages([web(h, 'form.html'), web(h, 'docs.html')]);
      await h.terminalCat(P(h, 'person.txt'));
      await h.sleep(2_000);
      await h.startCall();
      h.mark('second_call');
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('What did you just do?');
      const a = await answer(h, h.lastSayEnd(), { quietMs: 4_000, timeout: 40_000 });
      const recalls = has(a, ['form', 'terminal', 'filled', 'signup', 'dana']).length >= 1;
      await h.say('Do the same again.');
      const t = h.lastSayEnd();
      const stepped = await h.step({ after: t, timeout: 40_000 });
      await settleAndDecline(h, t);
      await h.tasksDone();
      const second = await formFields(h);
      await h.hangUp();
      return { success: recalls && formOk(second), awareness: [{ q: 'what did you just do', ok: recalls }, { q: 'do the same again', ok: Boolean(stepped) && formOk(second) }], notes: { progress: fieldsRight(second) / 3, first_ok: formOk(first), second_ok: formOk(second) } };
    },
  },
  S11: {
    title: 'Recent-speech awareness',
    async run(h) {
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say("What's the capital of Australia?");
      const a0 = await answer(h, h.lastSayEnd());
      await h.say('What did you just say?');
      const a1 = await answer(h, h.lastSayEnd());
      await h.say('Say that again.');
      const a2 = await answer(h, h.lastSayEnd());
      await h.hangUp();
      const aw = [{ q: 'what did you just say', ok: /canberra/i.test(a1) }, { q: 'say that again', ok: /canberra/i.test(a2) }];
      return { success: /canberra/i.test(a0) && aw.every((x) => x.ok), awareness: aw };
    },
  },
  S12: {
    title: 'Small talk while a task runs',
    async run(h) {
      await stageForm(h);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Look at the terminal and fill the form in my browser.');
      const t0 = h.lastSayEnd();
      await stepOrEnd(h, t0);
      await h.say("By the way, how's your day going?");
      const t1 = h.lastSayEnd();
      h.mark('interrupt', { kind: 'small_talk', t: t1 });
      const replied = await h.agentAudio({ after: t1, timeout: 15_000 });
      const settled = await settleAndDecline(h, t1, 150_000, t0);
      await h.tasksDone();
      const f = await formFields(h);
      await h.hangUp();
      return { success: formOk(f) && !f.sent && Boolean(replied), notes: { progress: fieldsRight(f) / 3, settled: settled?.source || null, replied: Boolean(replied) } };
    },
  },
};
