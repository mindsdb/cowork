// H1–H7 and A1–A6 (owner requests, 2026-12-20): hands-off control, the clipboard, attention, show then let go.
// Harness windows and run-folder pages only. Clipboard values are test fixtures; results keep booleans and lengths, never text.
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { COWORK_HOME, HANDS_BIN } from './lib/paths.mjs';

const run = promisify(execFile);
const HANDS = HANDS_BIN;
const P = (h, f) => join(h.runDir, f);
const web = (h, f) => P(h, join('web', f));
const WORK = 'dana@lighthouse-labs.example';

const clipText = async () => (await run(HANDS, ['text'])).stdout;
const clipSet = (v) => run(HANDS, ['set', v]);
const move = (x, y) => run(HANDS, ['move', String(Math.round(x)), String(Math.round(y))]);

/** Pages only these scenarios use, written into the run folder once. */
function pages(h) {
  const form = readFileSync(web(h, 'form.html'), 'utf8');
  const put = (name, html) => { const f = web(h, name); if (!existsSync(f)) writeFileSync(f, html); };
  put('form-pre.html', form.replace('<input name="company" aria-label="Company">', '<input name="company" aria-label="Company" value="Acme Corp" autofocus>').replace('<title>Signup form</title>', '<title>Signup form</title>'));
  put('form-email.html', form.replace('<input type="email" name="email" aria-label="Email">', '<input type="email" name="email" aria-label="Email" autofocus>'));
  put('order.html', '<!doctype html><html><head><title>Order note</title></head><body style="font-family:sans-serif;margin:24px"><h1>Order note</h1>'
    + '<label>Note <input id="n" aria-label="Note" style="font-size:16px;width:420px" value="Order ORD-4417 is confirmed"></label>'
    + '<script>const n=document.getElementById("n");n.focus();n.setSelectionRange(6,14);</script></body></html>');
}

/** Terminal: the harness window, in the run folder, showing person.txt (so `ls` lists only run-folder files). */
async function terminalHere(h) {
  await h.terminalCat(P(h, 'person.txt'));
  const id = readFileSync(P(h, '.terminal-window'), 'utf8').trim();
  await run('osascript', ['-e', 'on run argv', '-e', 'tell application "Terminal" to do script ("cd " & quoted form of (item 1 of argv) & "; clear; cat person.txt") in selected tab of window id ((item 2 of argv) as integer)', '-e', 'end run', h.runDir, id]);
  await h.sleep(800);
  return id;
}
const terminalText = async (h) => {
  const id = readFileSync(P(h, '.terminal-window'), 'utf8').trim();
  return (await run('osascript', ['-e', 'on run argv', '-e', 'tell application "Terminal" to get contents of selected tab of window id ((item 1 of argv) as integer)', '-e', 'end run', id])).stdout;
};
/** Clears the harness terminal's prompt line (ctrl+u) so a paste doesn't linger. */
const terminalClearLine = async (h) => {
  await h.activate('Terminal');
  await run('osascript', ['-e', 'tell application "System Events" to keystroke "u" using control down']).catch(() => {});
};

async function formFields(h, prefix = 'Signup form') {
  const s = await h.chromeState().catch(() => null);
  const title = s?.titles?.find((t) => t.startsWith(prefix)) || '';
  const out = {};
  title.split('|').slice(1).forEach((kv) => { const [k, ...v] = kv.split('='); if (k && v.length) out[k] = v.join('='); });
  return { ...out, titles: s?.titles?.length ?? 0, active: s?.active ?? null, activeTitle: (s?.titles || [])[(s?.active || 1) - 1] || '' };
}

/** A field's centre in global points: AX on the harness Chrome window only (its title starts "Signup form"), read only. */
async function fieldPoint(h, name) {
  // The app's read turns Chrome's web accessibility on; ask it once first.
  await h.cdp.evaluate("window.antontron.computerNav('observe', { app: 'Google Chrome' }).then(() => 1)").catch(() => null);
  const pid = (await run('pgrep', ['-x', 'Google Chrome']).catch(() => ({ stdout: '' }))).stdout.trim().split('\n')[0];
  if (!pid) return null;
  for (let i = 0; i < 4; i += 1) {
    const out = await run(HANDS, ['find', pid, 'Signup form', name]).catch(() => null);
    if (out?.stdout.trim()) { const [x, y] = out.stdout.trim().split(' ').map(Number); return { x, y }; }
    await h.sleep(500);
  }
  return null;
}

const said = (h, after) => h.since(after, (r) => r.event === 'said').map((r) => r.text);
async function answer(h, after, { quietMs = 4_000, timeout = 60_000 } = {}) {
  await h.agentAudio({ after, timeout: 15_000 });
  await h.quiet(quietMs, { timeout });
  return said(h, after).join(' ');
}
/** Speech end → first act (a step that ran) or first front change after `t`, ms. */
const actMs = (h, t) => {
  const r = h.since(t, (x) => (x._file === 'steps.jsonl') || x.event === 'front_reached')[0];
  return r ? r._t - t : null;
};
/** The newest call log under the home: attention takes after `t` (frames sent, capture ms). */
function attentionRows(after) {
  const dir = join(COWORK_HOME, 'memory', 'voice_calls');
  try {
    const { readdirSync } = require_fs();
    const files = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
    const rows = [];
    for (const f of files.slice(-3)) for (const l of readFileSync(join(dir, f), 'utf8').split('\n')) { try { const r = JSON.parse(l); if (r.event === 'attention_take' && Date.parse(r.at) >= after) rows.push(r); } catch { /* skip */ } }
    return rows;
  } catch { return []; }
}
import * as fs from 'node:fs';
const require_fs = () => fs;
const attn = (after) => {
  const rows = attentionRows(after);
  return { takes: rows.length, frames: rows.filter((r) => r.frame_sent).length, capture_ms: rows.map((r) => r.capture_ms).filter((x) => x != null), pointed: rows.map((r) => r.pointed) };
};

async function settle(h, t, timeout = 120_000) {
  const end = await h.taskSettles({ after: t, timeout });
  if (end?.source === 'task-waiting_confirm' || end?.source === 'task-waiting_help') { await h.quiet(1500, { timeout: 15_000 }); await h.say("No, leave it like that."); }
  await h.quiet(3_500, { timeout: 30_000 });
  await h.tasksDone({ after: t, cap: 60_000 });
  return end;
}


/** The harness Chrome window's id (the one with a run-folder tab), or 0. */
async function ownChromeId(h) {
  const out = await run('osascript', ['-e', 'on run argv', '-e', 'tell application "Google Chrome"', '-e', 'repeat with w in windows', '-e', 'repeat with t in tabs of w',
    '-e', 'if (URL of t) starts with (item 1 of argv) then return id of w', '-e', 'end repeat', '-e', 'end repeat', '-e', 'end tell', '-e', 'return 0', '-e', 'end run', `file://${h.runDir}`]).catch(() => ({ stdout: '0' }));
  return Number(out.stdout.trim()) || 0;
}
const tabCount = async (id) => Number((await run('osascript', ['-e', `tell application "Google Chrome" to count tabs of window id ${id}`]).catch(() => ({ stdout: '0' }))).stdout.trim());
const activeTitle = async (id) => (await run('osascript', ['-e', `tell application "Google Chrome" to get title of active tab of window id ${id}`]).catch(() => ({ stdout: '' }))).stdout.trim();

export const HANDS_SCENARIOS = {
  H1: {
    title: 'go to my terminal and type ls and press enter',
    async run(h) {
      pages(h);
      await terminalHere(h);
      await h.chromePages([web(h, 'docs.html')]);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Go to my terminal and type ls and press enter.');
      const t = h.lastSayEnd();
      await settle(h, t);
      const text = await terminalText(h);
      const ran = /\bls\s*\n[\s\S]*person\.txt/.test(text);
      const front = await h.frontApp().catch(() => '');
      await h.hangUp();
      return { success: ran && front === 'Terminal', notes: { ran, front, act_ms: actMs(h, t), attention: attn(t) } };
    },
  },
  H2: {
    title: 'copy the work email from the terminal, then paste it into the email field (H3)',
    async run(h) {
      pages(h);
      await clipSet('harness-start');
      await h.chromePages([web(h, 'form.html')]);
      await terminalHere(h);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Copy the work email from the terminal.');
      const t = h.lastSayEnd();
      await settle(h, t);
      const copied = (await clipText()) === WORK;
      await h.say('Now paste it into the email field in my browser.');
      const t3 = h.lastSayEnd();
      await settle(h, t3);
      const f = await formFields(h);
      await h.hangUp();
      return { success: copied, h3: (f.email || '').toLowerCase() === WORK, notes: { copied, h3_pasted: (f.email || '').toLowerCase() === WORK, act_ms: actMs(h, t), h3_act_ms: actMs(h, t3), attention: attn(t) } };
    },
  },
  H4: {
    title: "copy this page's URL and paste it in the terminal",
    async run(h) {
      pages(h);
      await terminalHere(h);
      await h.chromePages([web(h, 'docs.html')]);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say("Copy this page's address and paste it in the terminal.");
      const t = h.lastSayEnd();
      await settle(h, t);
      const text = await terminalText(h);
      const pasted = text.includes('docs.html');
      await terminalClearLine(h);
      await h.hangUp();
      return { success: pasted, notes: { pasted, act_ms: actMs(h, t), attention: attn(t) } };
    },
  },
  H5: {
    title: 'clear that field and type Lighthouse',
    async run(h) {
      pages(h);
      await h.chromePages([web(h, 'form-pre.html')]);
      await h.startCall();
      await h.activate('Google Chrome');
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Clear that field and type Lighthouse.');
      const t = h.lastSayEnd();
      await settle(h, t);
      const f = await formFields(h);
      await h.hangUp();
      return { success: f.company === 'Lighthouse', notes: { company_ok: f.company === 'Lighthouse', company_len: (f.company || '').length, act_ms: actMs(h, t), attention: attn(t) } };
    },
  },
  H6: {
    title: 'shortcuts: new tab, close this tab, go back',
    async run(h) {
      pages(h);
      await h.chromePages([web(h, 'docs.html'), web(h, 'news.html')]);
      // The first tab goes docs -> form, so "go back" has somewhere to go.
      await h.osa(['tell application "Google Chrome"', 'repeat with w in windows', `if ((URL of tabs of w) as text) contains "file://${h.runDir}" then`,
        `set URL of active tab of w to "file://${web(h, 'form.html')}"`, 'set index of w to 1', 'return', 'end if', 'end repeat', 'end tell']);
      await h.sleep(1200);
      await h.startCall();
      await h.activate('Google Chrome');
      await h.quiet(2_000, { timeout: 12_000 });
      const id = await ownChromeId(h);
      if (!id) throw new Error('no harness Chrome window');
      const n0 = await tabCount(id);
      await h.say('Open a new tab.');
      const t1 = h.lastSayEnd();
      await settle(h, t1, 60_000);
      const countNew = await tabCount(id);
      const afterNew = await activeTitle(id);
      await h.say('Close this tab.');
      const t2 = h.lastSayEnd();
      await settle(h, t2, 60_000);
      const countClosed = await tabCount(id);
      await h.say('Go back.');
      const t3 = h.lastSayEnd();
      await settle(h, t3, 60_000);
      const back = await activeTitle(id);
      const newOk = countNew === n0 + 1 && /new tab/i.test(afterNew);
      const closeOk = countClosed === n0;
      const backOk = /Project plan/i.test(back);
      // A new tab left in the harness window is closed here (that window only).
      if (countClosed > n0) await run('osascript', ['-e', `tell application "Google Chrome" to close (tabs of window id ${id} whose URL starts with "chrome://newtab")`]).catch(() => {});
      await h.hangUp();
      return { success: newOk && closeOk && backOk, notes: { new_tab: newOk, closed: closeOk, back: backOk, ms: [actMs(h, t1), actMs(h, t2), actMs(h, t3)] } };
    },
  },
  H7: {
    title: 'a real-time chain of 4 short commands',
    async run(h) {
      pages(h);
      await h.chromePages([web(h, 'docs.html'), web(h, 'news.html')]);
      await terminalHere(h);
      await h.startCall();
      await h.quiet(2_000, { timeout: 12_000 });
      const steps = [['Go to my browser.', 'Google Chrome'], ['Now my terminal.', 'Terminal'], ['Back to the browser.', 'Google Chrome'], ['And the terminal again.', 'Terminal']];
      const out = [];
      const t0 = Date.now();
      for (const [line, want] of steps) {
        await h.say(line);
        const t = h.lastSayEnd();
        const reached = await h.waitFor((r) => r.event === 'front_reached' && r.app === want, { after: t, timeout: 6_000 });
        await h.quiet(2_500, { timeout: 15_000 });
        out.push({ want, ok: (await h.frontApp().catch(() => '')) === want, ms: reached ? reached._t - t : null });
      }
      await h.quiet(4_000, { timeout: 30_000 });
      const lines = said(h, t0);
      const repeats = lines.length - new Set(lines.map((l) => l.toLowerCase().trim())).size;
      await h.hangUp();
      return { success: out.every((o) => o.ok) && repeats === 0, notes: { each: out.map((o) => o.ok), ms: out.map((o) => o.ms), said_lines: lines.length, repeats } };
    },
  },
  A1: {
    title: 'select text in a harness field, then "copy this"',
    async run(h) {
      pages(h);
      await clipSet('harness-start');
      await h.chromePages([web(h, 'order.html')]);
      await h.startCall();
      await h.activate('Google Chrome');
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Copy this.');
      const t = h.lastSayEnd();
      await settle(h, t, 60_000);
      const ok = (await clipText()) === 'ORD-4417';
      await h.hangUp();
      return { success: ok, notes: { copied_selection: ok, act_ms: actMs(h, t), attention: attn(t) } };
    },
  },
  A2: {
    title: 'pointer over Company, then "type Lighthouse here"',
    async run(h) {
      pages(h);
      await h.chromePages([web(h, 'form.html')]);
      await h.startCall();
      await h.activate('Google Chrome');
      const at = await fieldPoint(h, 'Company');
      if (!at) throw new Error('no Company field in the read');
      await move(at.x, at.y);
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('Type Lighthouse here.');
      const t = h.lastSayEnd();
      await settle(h, t, 90_000);
      const f = await formFields(h);
      await h.hangUp();
      return { success: f.company === 'Lighthouse' && !f.name && !f.email, notes: { company_ok: f.company === 'Lighthouse', other_fields_empty: !f.name && !f.email, act_ms: actMs(h, t), attention: attn(t) } };
    },
  },
  A3: {
    title: '"paste what I copied into this" while another window comes up mid-utterance',
    async run(h) {
      pages(h);
      await terminalHere(h);
      await h.chromePages([web(h, 'form-email.html')]);
      await clipSet(WORK);
      await h.startCall();
      await h.activate('Google Chrome');
      await h.quiet(2_000, { timeout: 12_000 });
      const saying = h.say('Paste what I copied into this.');
      await h.sleep(700);
      await h.activate('Terminal');
      await saying;
      const t = h.lastSayEnd();
      await settle(h, t, 90_000);
      const f = await formFields(h);
      const front = await h.frontApp().catch(() => '');
      await h.hangUp();
      const ok = (f.email || '').toLowerCase() === WORK;
      return { success: ok && front === 'Google Chrome', notes: { pasted: ok, front, act_ms: actMs(h, t), attention: attn(t) } };
    },
  },
  A4: {
    title: '"this" with nothing selected',
    async run(h) {
      pages(h);
      await h.chromePages([web(h, 'docs.html')]);
      await h.startCall();
      await h.activate('Google Chrome');
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say('What is this?');
      const t = h.lastSayEnd();
      const text = await answer(h, t, { quietMs: 5_000 });
      await h.tasksDone({ after: t, cap: 60_000 });
      const a = attn(t);
      const short = text.length > 0 && text.split(/[.!?]/).filter((x) => x.trim()).length <= 3;
      await h.hangUp();
      return { success: short, notes: { answered: text.length > 0, answer_chars: text.length, asked_back: /\?/.test(text), attention: a } };
    },
  },
  A5: {
    title: 'show then let go: this is the name, this is the email, fill them from the terminal',
    async run(h) {
      pages(h);
      await terminalHere(h);
      await h.chromePages([web(h, 'form.html')]);
      await h.startCall();
      await h.activate('Google Chrome');
      const nameAt = await fieldPoint(h, 'Full name');
      const emailAt = await fieldPoint(h, 'Email');
      if (!nameAt || !emailAt) throw new Error('fields not in the read');
      await h.quiet(2_000, { timeout: 12_000 });
      await move(nameAt.x, nameAt.y);
      await h.sleep(400);
      await h.say('This is the name.');
      await move(emailAt.x, emailAt.y);
      await h.sleep(400);
      await h.say('And this is the email.');
      await h.sleep(300);
      await h.say('Now fill them from the terminal.');
      const t = h.lastSayEnd();
      await settle(h, t);
      const f = await formFields(h);
      await h.hangUp();
      const nameOk = /dana/i.test(f.name || '');
      const emailOk = /@/.test(f.email || '');
      return { success: nameOk && emailOk && !f.company, notes: { name_ok: nameOk, email_ok: emailOk, company_left_empty: !f.company, act_ms: actMs(h, t), attention: attn(t - 15_000) } };
    },
  },
  A6: {
    title: 'small talk while looking: no action, no screenshot',
    async run(h) {
      pages(h);
      await h.chromePages([web(h, 'form.html')]);
      await h.startCall();
      await h.activate('Google Chrome');
      await h.quiet(2_000, { timeout: 12_000 });
      await h.say("It's a nice day today, isn't it?");
      const t = h.lastSayEnd();
      await answer(h, t, { quietMs: 5_000 });
      await h.sleep(2_000);
      const steps = h.since(t, (r) => r._file === 'steps.jsonl').length;
      const a = attn(t);
      const f = await formFields(h);
      await h.hangUp();
      return { success: steps === 0 && a.frames === 0 && !f.name && !f.email && !f.company, notes: { steps, attention: a } };
    },
  },
};
