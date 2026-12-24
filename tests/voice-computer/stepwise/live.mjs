// The step-by-step eval on real windows (ENG-5770). The same cases, picker, macro runner and scorer as run.mjs,
// but each step runs through main's real computer code (computer-nav's planGiven and runActions, compiled to
// dist/main by `npx tsc -p tsconfig.main.json`) and the real helper (native/computer-helper/.build/debug), on
// fixture pages in Chrome for Testing (Playwright's, its own profile in the run folder: never the person's Chrome).
//
//   npx tsc -p tsconfig.main.json && node tests/voice-computer/stepwise/live.mjs --set <stepwise-eval dir> \
//     --server <cowork-server checkout> --run-root <scratch dir> [--only E15-01,...] [--out live.json] [--space <id>]
//
// Safety (every case): the screen is unlocked and nobody has touched the Mac for 60 s (else it waits for 5 idle
// minutes; a lock stops the run); it runs on a desktop that holds none of the person's windows and returns to
// the starting one after each case; the helper may only send input to the harness browser (its pid, through
// COWORK_HARNESS_ALLOW_PIDS); app names in steps are mapped to the harness windows, and a step naming any other
// app is refused here; the clipboard is saved before and put back after each case (never read or logged); typed
// text is never logged; only the processes started here are stopped, by pid. The person's window titles are
// read by the helper as part of a screen read but never written anywhere.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import './register.mjs';
import { createWorld, PAGES, SEARCH_RESULTS, SIDEBAR, SWITCHER_ORDER } from './world.mjs';
import { APP_PAGES, BROWSER_FLAGS, createHostMap } from './hosts.mjs';
import { arrange } from './arrange.mjs';
import { scoreTurn } from './score.mjs';
import { createApiPort, findArea, findElement, findField } from '../api/via-api.mjs';
import { apiKind, kindSelfCheck } from './kinds.mjs';
import { canonical, frozenOf, heardOurs, loadCases, parseArgs, pickAll, prime, reportOf, titledFront } from './common.mjs';
const { createStepMemory, runStep, screenFromGiven, scrollContinuation } = await import('../../../src/renderer/cowork/lib/voice/stepMacros.js');
const { createStepTurns } = await import('../../../src/renderer/cowork/lib/voice/stepTurn.js');

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const WebSocket = require('ws');
const REPO = resolve(import.meta.dirname, '../../..');
const args = parseArgs(process.argv.slice(2));
if (!args.set || !args.server || !args['run-root']) { console.error('--set, --server and --run-root are required'); process.exit(2); }
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/* ------------------------------------------------------------- which cases run live */

// Fixture apps: each a page (or, for Chrome, tabs) in the harness browser, titled as the case's window.
const TEST_APP = 'Google Chrome for Testing';
/** The windows and tabs the case in progress opened (its chrome fixture's tabs are the browser's tabs). */
let caseOpened = {};
let caseActiveTab = null;
/** The tabs of the tabbed window in front (the window holding the shown tab), else the chrome fixture's. */
const caseTabs = () => Object.entries(caseOpened).find(([k, ids]) => FIXTURES.some((f) => f.key === k && f.tabs) && ids.includes(caseActiveTab))?.[1] || caseOpened.chrome || [];
const FIXTURES = [
  { app: 'Slack', title: 'Slack – acme-example', url: 'slack.html', key: 'slack' },
  { app: 'Form Lab', title: 'Form Lab – Account settings', url: 'form.html', key: 'form' },
  { app: 'Notepad Lab', title: 'Untitled Note', url: 'note.html?doc=Untitled%20Note', key: 'note' },
  { app: 'Notepad Lab', title: 'meeting-notes.txt', url: 'note.html?doc=meeting-notes.txt', key: 'meeting' },
  // A terminal with no text field in its tree (the owner's 05:33 call), opened only for the cases that use it.
  { app: 'Terminal Lab', title: 'demo — zsh — 80×24', url: 'term.html', key: 'term', only: true },
  // A chat channel whose message list is virtualized, with date dividers (computer-api.1's read), only for its cases.
  { app: 'Chat Lab', title: 'Chat Lab – acmehub_daily_stats', url: 'chat.html', key: 'chat', only: true },
  { app: 'Chrome', title: 'Acme Docs – Getting started', tabs: ['mail.example.com', 'acme.example.com/start', 'acme.example.com/pricing'], sel: 1, key: 'chrome' },
  // The first apps (the server's stepwise_apps/fixtures.md, BASE_APPS): one Chrome window of the sites' own URLs,
  // which only the harness browser maps to the local pages (APP_PAGES, mapHosts).
  { app: 'Chrome', title: 'Inbox (3) – dana@example.com – Gmail', tabs: ['gmail', 'gdocs', 'gslides', 'gsheets', 'gcalendar', 'google'], sel: 0, key: 'apps', base: 'BASE_APPS' },
];
/** The categories whose fixtures are built: a BASE_APPS case of any other app doesn't run live yet. */
/** The live eval's stand-in for the person's writing model: a short first-person note about what was asked, to whom.
 * It tests the path (asked, typed, never sent without a yes), not the writing. */
export function standInWriter(context = {}) {
  const first = String(context.to || '').replace(/^#/, '').split(/[\s<@]/)[0];
  const about = String(context.instruction || '').replace(/^(?:please\s+)?(?:write|draft|compose|reply|send|tell|let)\s+(?:(?:her|him|them|me|us|dana|know)\s+)*(?:(?:a|an|the)\s+)?(?:(?:nice|short|quick)\s+)*(?:(?:email|mail|message|note|reply|paragraph|intro)\s+)?(?:to\s+\S+\s+)?(?:that\s+)?/i, '').trim();
  return { text: `${first ? `Hi ${first}, ` : ''}just a note from me: ${about || 'following up'}. Thanks!`, model: 'stand-in' };
}

const BUILT_APPS = new Set(['APP-SLACK', 'APP-GMAIL', 'APP-GSEARCH', 'APP-DOCS', 'APP-SHEETS', 'APP-SLIDES', 'APP-CALENDAR', 'COMPOSE']);
const tabUrl = (k) => APP_PAGES[k]?.url || fileUrl(`page.html?p=${encodeURIComponent(k)}`);
const LIVE_APPS = new Set(['Slack', 'Form Lab', 'Notepad Lab', 'Chrome', 'Terminal Lab', 'Ledger Lab', 'Chat Lab']);
/* The native fixture app (--native-app <Ledger Lab.app>, a renamed copy of Electron running native-fixture/main.js): a
   real app of its own, one titled window, one untitled window off screen and one minimized (the owner's Chrome).
   Main's own app and window choice acts on it; it is started here and stopped by its pid. */
const NATIVE = { app: 'Ledger Lab', title: 'Q3 budget – Ledger Lab' };
let native = null;
/** The native fixture's windows as it says them, read after each turn. */
let nativeNow = null;
/** The picker's request for the turn (--dump only), without the screen's names. */
let lastReq = null;
/** A case runs live when every app it starts in or acts in has a fixture here, on one desktop, from BASE. */
export function runsLive(c) {
  const apps = [c.start.front_app, ...c.expect.map((e) => e.place?.app)].filter(Boolean);
  const desks = [c.start.desktop, ...c.expect.map((e) => e.place?.desktop)].filter((d) => d !== undefined && d !== null);
  const base = ['BASE', 'BASE+CHROME_SLOW_PAGE', undefined].includes(c.start.base) || (c.start.base === 'BASE_APPS' && BUILT_APPS.has(c.category));
  return apps.every((a) => LIVE_APPS.has(a)) && desks.every((d) => d === 1) && base && !(c.needs || []).length;
}
const pageTitle = (key) => APP_PAGES[key]?.title || PAGES[key] || 'Example Domain';
/** Every harness page's title now (the first apps' titles follow what the page shows), refreshed before a read. */
let liveTitles = new Set();
async function refreshTitles() { liveTitles = new Set((await cdpJson('/json/list').catch(() => [])).filter((x) => x.type === 'page').map((x) => x.title)); }
/** The fixture app a harness window stands for, by its title. */
function fixtureOf(title) {
  const f = FIXTURES.find((x) => x.title === title);
  if (f) return f.app;
  if (Object.values(PAGES).includes(title) || Object.values(APP_PAGES).some((x) => x.title === title) || liveTitles.has(title)) return 'Chrome';
  return null;
}

/* ------------------------------------------------------------- the Mac: idle, lock, Spaces, clipboard */

const RUN = mkdtempSync(join(resolve(args['run-root']), `live-${randomBytes(3).toString('hex')}-`));
const BIN = join(resolve(args['run-root']), 'bin');
mkdirSync(BIN, { recursive: true });
for (const t of ['hands', 'space']) {
  const out = join(BIN, t);
  const src = join(REPO, 'tests/voice-computer/live/tools', `${t}.swift`);
  if (!existsSync(out) || statSync(out).mtimeMs < statSync(src).mtimeMs) execFileSync('swiftc', ['-O', '-o', out, join(REPO, 'tests/voice-computer/live/tools', `${t}.swift`)]);
}
const idleS = () => Number(/"HIDIdleTime" = (\d+)/.exec(execFileSync('ioreg', ['-c', 'IOHIDSystem', '-d', '4'], { encoding: 'utf8' }))?.[1] || 0) / 1e9;
const locked = () => /"CGSSessionScreenIsLocked"=Yes/.test(execFileSync('ioreg', ['-n', 'Root', '-d1'], { encoding: 'utf8' }));
const space = (...a) => execFileSync(join(BIN, 'space'), a, { encoding: 'utf8', timeout: 30_000 }).trim();
const world = () => JSON.parse(space('world'));
// When our own last input was, kept across runs: the Mac's idle time counts synthetic input too, so a run started
// right after another would otherwise take the last run's input for a person's.
const OURS_AT = join(resolve(args['run-root']), '.ours-at');
let ourInputUntil = existsSync(OURS_AT) ? Number(readFileSync(OURS_AT, 'utf8')) || 0 : 0;
/** Seconds since a person last touched the Mac: input after our own last step is theirs. */
const personIdle = () => { const idle = idleS(); const sinceOurs = (Date.now() - ourInputUntil) / 1000; return idle + 2 < sinceOurs ? idle : Infinity; };
const log = (...a) => console.error(new Date().toISOString().slice(11, 19), ...a);

/** Waits until nobody has used the Mac for 60 s; after any use, for 5 idle minutes. A lock ends the run. */
async function waitForQuiet() {
  let waited = false;
  for (;;) {
    if (locked()) return 'locked';
    const idle = personIdle();
    if (idle >= (waited ? 300 : 60)) return 'ok';
    if (!waited) log(`someone is using the Mac (idle ${Math.round(idle)} s): pausing until 5 idle minutes`);
    waited = true;
    await sleep(15_000);
  }
}

/* ------------------------------------------------------------- the harness browser */

const CHROME = (() => {
  const root = join(homedir(), 'Library/Caches/ms-playwright');
  const dirs = existsSync(root) ? readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort() : [];
  for (const d of dirs.reverse()) {
    const p = join(root, d, 'chrome-mac-arm64', `${TEST_APP}.app`, 'Contents/MacOS', TEST_APP);
    if (existsSync(p)) return p;
  }
  return null;
})();
if (!CHROME) { console.error(`no ${TEST_APP} (npx playwright install chromium)`); process.exit(2); }
const WEB = join(RUN, 'web');
cpSync(join(import.meta.dirname, 'live-web'), WEB, { recursive: true });
writeFileSync(join(WEB, 'data.js'), `window.D = ${JSON.stringify({ SIDEBAR, SEARCH_RESULTS, PAGES, SWITCHER_ORDER })};\n`);
const fileUrl = (rel) => `file://${join(WEB, rel)}`;
const CDP_PORT = 9600 + Math.floor(Math.random() * 300);
const started = [];
let browser = null;

async function cdpJson(path, method = 'GET') { return (await fetch(`http://127.0.0.1:${CDP_PORT}${path}`, { method })).json(); }
async function page(targetId) {
  const t = (await cdpJson('/json/list')).find((x) => x.id === targetId);
  const ws = new WebSocket(t.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r, j) => { ws.once('open', r); ws.once('error', j); });
  let id = 0; const wait = new Map();
  ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.id && wait.has(m.id)) { const w = wait.get(m.id); wait.delete(m.id); if (m.error) w.j(new Error(m.error.message)); else w.r(m.result); } });
  const send = (method, params = {}) => new Promise((r, j) => { const my = ++id; wait.set(my, { r, j }); ws.send(JSON.stringify({ id: my, method, params })); });
  const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result?.value; };
  return { send, evaluate, close: () => ws.close() };
}
let browserWs = null;
async function browserSend(method, params = {}, sessionId = null) {
  if (!browserWs) {
    const v = await cdpJson('/json/version');
    browserWs = new WebSocket(v.webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((r, j) => { browserWs.once('open', r); browserWs.once('error', j); });
    browserWs.wait = new Map(); browserWs.n = 0;
    browserWs.on('message', (d) => { const m = JSON.parse(String(d)); if (m.method) { onBrowserEvent(m); return; } const w = browserWs.wait.get(m.id); if (w) { browserWs.wait.delete(m.id); if (m.error) w.j(new Error(m.error.message)); else w.r(m.result); } });
  }
  return new Promise((r, j) => { const my = ++browserWs.n; browserWs.wait.set(my, { r, j }); browserWs.send(JSON.stringify({ id: my, method, params, ...(sessionId ? { sessionId } : {}) })); });
}

/** The sites' hosts mapped to the local pages, in the harness browser only (hosts.mjs). */
const hosts = createHostMap({ send: (method, params, sessionId) => browserSend(method, params, sessionId), web: WEB });
const openTab = hosts.openTab;
const onBrowserEvent = hosts.onEvent;

async function startBrowser() {
  const profile = join(RUN, `profile-${randomBytes(3).toString('hex')}`);
  browser = spawn(CHROME, [`--user-data-dir=${profile}`, `--remote-debugging-port=${CDP_PORT}`, '--no-first-run', '--no-default-browser-check', '--disable-sync', '--disable-features=Translate,MediaRouter', '--allow-file-access-from-files', ...BROWSER_FLAGS, '--window-size=1100,760', '--no-startup-window'], { stdio: 'ignore' });
  started.push(browser.pid);
  for (let i = 0; i < 60; i += 1) { try { await cdpJson('/json/version'); await hosts.start(); return; } catch { await sleep(500); } }
  throw new Error('the harness browser did not start');
}

/** The case's windows, fresh: every fixture window closed and opened again, the case's front window last. */
async function arrangeWindows(c) {
  // A menu an earlier case left open (a right click's) holds the keyboard: closed first, with Escape to the harness
  // browser, checked in front at the moment of sending.
  if (Number(space('frontpid')) === browser.pid) await nav.runActions([{ id: 'esc', lane: 'fg', kind: 'key.press', target: { app: TEST_APP }, args: { combo: 'escape' } }], 'live-arrange').catch(() => null);
  for (const t of (await cdpJson('/json/list')).filter((x) => x.type === 'page')) await browserSend('Target.closeTarget', { targetId: t.id }).catch(() => null);
  const opened = {};
  // The case's front window last (a Boolean each: a NaN here, from a fixture without tabs, left the order unsorted).
  const isFront = (f) => f.app === c.start.front_app && (!c.start.front_window || f.title === c.start.front_window || Boolean(f.tabs && f.tabs.map(pageTitle).includes(c.start.front_window)));
  const uses = (app) => [c.start.front_app, ...c.expect.map((e) => e.place?.app)].includes(app);
  const order = FIXTURES.filter((f) => (!f.base || f.base === c.start.base) && (!f.only || uses(f.app))).sort((a, b) => Number(isFront(a)) - Number(isFront(b)));
  for (const f of order) {
    if (f.tabs) {
      const ids = [];
      const first = await openTab(tabUrl(f.tabs[0]), { newWindow: true });
      ids.push(first.targetId);
      const { windowId } = await browserSend('Browser.getWindowForTarget', { targetId: first.targetId });
      for (const k of f.tabs.slice(1)) ids.push((await openTab(tabUrl(k), { windowId })).targetId);
      const want = c.start.front_app === 'Chrome' && f.tabs.map(pageTitle).indexOf(c.start.front_window);
      // The tab the case starts on: the one it says is selected, else its front window's, else the fixture's.
      const said = c.start.tab || (c.start.visible || []).map((v) => /^selected tab: (.+)$/.exec(v)?.[1]).find(Boolean);
      const at = said && f.tabs.map(pageTitle).includes(said) ? f.tabs.map(pageTitle).indexOf(said) : want >= 0 && want !== false ? want : f.sel;
      await browserSend('Target.activateTarget', { targetId: ids[at] });
      caseActiveTab = ids[at];
      opened[f.key] = ids;
    } else {
      const t = await browserSend('Target.createTarget', { url: fileUrl(f.url), newWindow: true });
      opened[f.key] = [t.targetId];
    }
    await sleep(300);
  }
  // The front tab's history (the case's pages before it, and after it when it went back): visited in order, then
  // back to the case's page, so the browser's own back and forward have somewhere to go.
  const mem = c.start.memory || {};
  const keyOf = (title) => Object.entries(PAGES).find(([, v]) => v === title)?.[0];
  const chromeF = FIXTURES.find((f) => f.tabs);
  if (opened.chrome && c.start.front_app === 'Chrome' && (Array.isArray(mem.history) || Array.isArray(mem.history_forward))) {
    const want = chromeF.tabs.map(pageTitle).indexOf(c.start.front_window);
    const here = chromeF.tabs[want >= 0 ? want : chromeF.sel];
    const back = (mem.history || []).filter((t) => t !== pageTitle(here)).map(keyOf).filter(Boolean);
    const fwd = (mem.history_forward || []).map(keyOf).filter(Boolean);
    const p = await page(opened.chrome[want >= 0 ? want : chromeF.sel]);
    for (const k of [...back, here, ...fwd]) { await p.send('Page.navigate', { url: fileUrl(`page.html?p=${encodeURIComponent(k)}`) }); await sleep(350); }
    if (fwd.length) { await p.evaluate(`history.go(-${fwd.length})`).catch(() => null); await sleep(500); }
    p.close();
  }
  await sleep(800);
  // The start's focused field and its text, in the front fixture.
  const front = order[order.length - 1];
  // Slack's start as the pretend screen reads the case (its place, search, switcher, composer), then the focus.
  const arranged = createWorld(c.start);
  arrange(arranged, c.start.visible || [], c.start);
  const chat = arranged.windows.find((y) => y.app === 'Slack' && y.chat)?.chat;
  if (chat && opened.slack) {
    const p = await page(opened.slack[0]);
    const setup = { atTop: (c.start.visible || []).some((v) => /scrolled to the top/i.test(v)), place: chat.place, search: chat.search?.value ?? '', ...(chat.search?.results != null ? { results: chat.search.results } : {}), composer: chat.composer || '', switcher: chat.switcher || null, ...(front.key === 'slack' ? { focused: c.start.focused, value: c.start.value } : {}) };
    await p.evaluate(`window.setup && window.setup(${JSON.stringify(setup)})`).catch(() => null);
    p.close();
  }
  if (front.key !== 'slack' && (c.start.focused || c.start.value !== undefined || (c.start.visible || []).some((v) => /^\[(?:x| )\] /i.test(v)))) {
    const p = await page(opened[front.key][0]);
    await p.evaluate(`window.setup && window.setup(${JSON.stringify({ checks: Object.fromEntries((c.start.visible || []).map((v) => /^\[(x| )\] (.+)$/i.exec(v)).filter(Boolean).map((m) => [m[2], m[1].toLowerCase() === 'x'])), focused: c.start.focused, value: c.start.value, previous: c.start.memory?.previous_value, caretLine: Number(/cursor in (?:the )?middle of line (\d+)/i.exec(c.start.notes || '')?.[1]) || undefined })})`).catch(() => null);
    p.close();
  }
  // The first apps' start (fixtures.md `start` fields added): a draft open in the mail page, the selected slide or
  // cell, the text said to be selected, in the tab the case starts on.
  if (opened.apps && (c.start.compose || c.start.slide || c.start.cell || c.start.visible)) {
    const tabs = FIXTURES.find((f) => f.key === 'apps').tabs;
    const id = c.start.compose ? opened.apps[tabs.indexOf('gmail')] : opened.apps.includes(caseActiveTab) ? caseActiveTab : null;
    const p = id ? await page(id).catch(() => null) : null;
    await p?.evaluate(`window.setup && window.setup(${JSON.stringify({ compose: c.start.compose, slide: c.start.slide, cell: c.start.cell, visible: c.start.visible })})`).catch(() => null);
    p?.close();
  }
  // Every value a field holds from here on, in each page (field_never: a wrong spelling typed at any point).
  for (const ids of Object.values(opened)) {
    for (const id of ids) {
      const p = await page(id).catch(() => null);
      if (!p) continue;
      await p.evaluate('window.__hist = []; document.addEventListener("input", (e) => { const v = e.target && e.target.value; if (typeof v === "string" && window.__hist.length < 300) window.__hist.push(v); }, true);').catch(() => null);
      p.close();
    }
  }
  // A dialog the case starts with, in its fixture window (a page's own modal dialog, as a sheet shows on a Mac).
  if (arranged.dialog && !arranged.dialog.system && arranged.dialog.win) {
    const f = FIXTURES.find((y) => y.title === arranged.dialog.win.title || (y.tabs && y.app === arranged.dialog.win.app));
    const id = f && opened[f.key]?.[f.tabs ? Math.max(0, f.tabs.map(pageTitle).indexOf(c.start.front_window)) : 0];
    if (id) {
      const p = await page(id);
      await p.evaluate(`(() => { const d = document.createElement('dialog'); d.setAttribute('aria-label', ${JSON.stringify(arranged.dialog.text)}); const t = document.createElement('p'); t.textContent = ${JSON.stringify(arranged.dialog.text)}; d.append(t);
        for (const b of ${JSON.stringify(arranged.dialog.buttons)}) { const e = document.createElement('button'); e.textContent = b; e.onclick = () => { window.S = window.S || {}; window.S.dialogPressed = b; d.close(); d.remove(); }; d.append(e); }
        document.body.append(d); d.showModal(); })()`).catch(() => null);
      p.close();
    }
  }
  // The case's front window raised by main's own window focus (CDP's activation doesn't always order windows).
  const title = front.tabs ? pageTitle(front.tabs[Math.max(0, (opened[front.key] || []).indexOf(caseActiveTab))]) : front.title;
  const raised = await nav.runActions([{ id: 'arrange', lane: 'fg', kind: 'window.focus', target: { app: TEST_APP, window_title: title } }], 'live-arrange').catch((e) => ({ error: e.message }));
  const r0 = raised?.results?.[0];
  if (!r0 || r0.status !== 'done') log(`  arrange: raising ${title}: ${r0?.status || ''} ${r0?.error || raised?.error || ''}`);
  if (args['debug-arrange']) { const now = await see(); log(`  arrange: raised ${title} -> ${JSON.stringify(r0)}; front ${now.app}/${now.window}; order ${(now.windows || []).map((w) => w.title).slice(0, 4).join(' | ')}`); }
  // The browser keeps a zoom for every local page: one left by an earlier case is put back to 100% (its own keys,
  // in the harness browser's window, checked in front at the moment of sending).
  if (front.tabs) {
    const p = await page(opened[front.key][Math.max(0, front.tabs.map(pageTitle).indexOf(title))]).catch(() => null);
    const z = p ? await p.evaluate('Math.round(window.outerWidth / window.innerWidth * 100)').catch(() => 100) : 100;
    p?.close();
    if (Math.abs(z - 100) > 4 && Number(space('frontpid')) === browser.pid) await nav.runActions([{ id: 'zoom', lane: 'fg', kind: 'key.press', target: { app: TEST_APP }, args: { combo: 'cmd+0' } }], 'live-arrange').catch(() => null);
  }
  // The start's focus given again now its window is the key one (a page focused behind another window tells
  // Accessibility nothing): the caret and selection kept.
  if (c.start.focused && opened[front.key]) {
    const p = await page(opened[front.key][0]).catch(() => null);
    await p?.evaluate('(() => { const a = document.activeElement; if (!a || a === document.body) return; const s = a.selectionStart, e = a.selectionEnd; a.blur(); a.focus(); if (typeof s === "number") a.setSelectionRange(s, e); })()').catch(() => null);
    p?.close();
  }
  // The pointer where the case starts it ("link:Contact", "checkbox:Subscribe to updates (off)"): moved over that
  // element of the harness window, the move checked like every input (the harness browser in front).
  const over = /^(?:link|row|checkbox|button):(.+?)(?: \((?:on|off)\))?$/.exec(String(c.start.pointer || ''))?.[1];
  if (over && Number(space('frontpid')) === browser.pid) {
    const now = await see();
    const el = (now.elements || []).find((e) => lower(e.name) === lower(over));
    if (el && typeof el.x === 'number') await nav.runActions([{ id: 'point', lane: 'fg', kind: 'pointer.move', target: { app: TEST_APP, point: { x: el.x, y: el.y } } }], 'live-arrange').catch(() => null);
  }
  // A page the case starts scrolled to its middle.
  if (/scrolled to the middle/i.test(c.start.notes || '') && front.tabs && opened.chrome) {
    const p = await page(caseActiveTab).catch(() => null);
    await p?.evaluate('window.scrollTo(0, Math.round((document.documentElement.scrollHeight - innerHeight) / 2))').catch(() => null);
    p?.close();
  }
  // Text the case starts with selected ("selected text in Notes: 'vendor call'"): in the focused field (or the note's
  // body), added at its end when it isn't there, then selected.
  const picked = (c.start.visible || []).map((v) => (/selected text(?: in \w+)?: '([^']+)'/.exec(v) || /^'([^']+)' selected$/.exec(v))?.[1]).find(Boolean);
  if (picked && opened[front.key]) {
    const p = await page(opened[front.key][0]).catch(() => null);
    await p?.evaluate(`(() => { const t = ${JSON.stringify(picked)}; let a = document.activeElement; if (!a || typeof a.value !== 'string') a = document.querySelector('textarea'); if (!a) return; a.focus(); if (!a.value.includes(t)) a.value = a.value ? a.value + '\\n' + t : t; const i = a.value.indexOf(t); a.setSelectionRange(i, i + t.length); })()`).catch(() => null);
    p?.close();
  }
  // The native fixture: its windows back where they start; the case starting in it, with its untitled off-screen
  // window as the key window (the trap: the app in front, its real window not).
  if (native) {
    await native.ask(c.start.front_app === NATIVE.app ? '/focus-untitled' : '/reset').catch(() => null);
    if (c.start.front_app !== NATIVE.app) space('front', String(browser.pid));
  }
  await sleep(300);
  return opened;
}

/** What the fixture pages hold now (for the checks): {slack, form, note, meeting, chrome: [{title, text, scroll}]}. */
const pageCount = async () => (await cdpJson('/json/list').catch(() => [])).filter((x) => x.type === 'page').length;
async function pageStates(opened) {
  const out = {};
  for (const [key, ids] of Object.entries(opened)) {
    const states = [];
    for (const id of ids) {
      const p = await page(id).catch(() => null);
      if (!p) continue;
      const win = await browserSend('Browser.getWindowForTarget', { targetId: id }).catch(() => null);
      const page0 = await p.evaluate('JSON.parse(JSON.stringify({ hist: window.__hist || [], avail: { x: screen.availLeft, y: screen.availTop, w: screen.availWidth, h: screen.availHeight }, sel: (() => { const a = document.activeElement; if (!a || typeof a.selectionStart !== "number") { const s = getSelection(); return s && String(s).length ? { text: String(s).length, all: false } : null; } const v = a.value || ""; const st = a.selectionStart; const lines = v.slice(0, st).split("\\n"); const lineEnd = v.indexOf("\\n", st); return { start: st, end: a.selectionEnd, len: v.length, line: lines.length, atLineEnd: lineEnd === -1 ? st === v.length : st === lineEnd }; })() }))').catch(() => ({}));
      states.push(await p.evaluate('JSON.parse(JSON.stringify({ ...(window.S || {}), title: document.title, text: document.body.innerText.slice(0, 4000), focused: document.activeElement && (document.activeElement.getAttribute("aria-label") || document.activeElement.labels?.[0]?.textContent?.trim() || document.activeElement.id) || "", zoom: Math.round(window.outerWidth / window.innerWidth * 100), href: location.href, dialogOpen: Boolean(document.querySelector("dialog[open]")), scroll: { page: Math.round(window.scrollY), msgs: document.getElementById("msgs")?.scrollTop ?? null, side: document.getElementById("side")?.scrollTop ?? null, body: document.getElementById("body")?.scrollTop ?? null } }))').catch(() => ({})));
      p.close();
      Object.assign(states[states.length - 1] || {}, page0, win ? { bounds: win.bounds } : {});
    }
    out[key] = FIXTURES.some((f) => f.key === key && f.tabs) ? states : states[0];
  }
  return out;
}

/* ------------------------------------------------------------- main's computer code and the helper */

const dist = (m) => require(join(REPO, 'dist/main/main', m));
const { ComputerHelper } = dist('computer-helper.js');
const { createComputerOps } = dist('computer-bridge.js');
const { createComputerNav, registerComputerNav } = dist('computer-nav.js');
const { createDesktopRegistry } = dist('voice-desktops.js');
const { createVoiceV2 } = dist('voice-v2.js');
async function startNative() {
  const port = 9900 + Math.floor(Math.random() * 90);
  const exe = join(resolve(args['native-app']), 'Contents/MacOS/Ledger Lab');
  const child = spawn(exe, [join(import.meta.dirname, 'native-fixture'), `--user-data-dir=${join(RUN, `native-${randomBytes(3).toString('hex')}`)}`], { env: { ...process.env, FIXTURE_PORT: String(port) }, stdio: 'ignore' });
  started.push(child.pid);
  native = { pid: child.pid, port, ask: async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json() };
  for (let i = 0; i < 40; i += 1) { try { await native.ask('/state'); return; } catch { await sleep(500); } }
  throw new Error('the native fixture did not start');
}

// The helper: --helper names a build of its own (the eval's copy, never the person's installed one).
const HELPER_BIN = args.helper ? resolve(args.helper) : join(REPO, 'native/computer-helper/.build/debug/CoworkComputerHelper');
let helper = null;
let nav = null;
let permitted = false;

function startHelper() {
  helper = new ComputerHelper({
    binaryPath: () => HELPER_BIN,
    spawn: (file, a) => { const child = spawn(file, a, { env: { ...process.env, COWORK_HARNESS_ALLOW_PIDS: [browser.pid, native?.pid].filter(Boolean).join(',') }, stdio: ['pipe', 'pipe', 'pipe'] }); started.push(child.pid); return child; },
    ownerPids: () => [process.pid],
    shortcut: () => 'ctrl+alt+shift+f12',
    onEvent: () => {},
    onStatus: () => {},
  });
  helper.start();
  const ops = createComputerOps({
    // --dump: the helper's commands (no typed text) and its answers, to see what reached the screen.
    token: () => '', helperRequest: async (method, params, ms) => {
      const r = await helper.request(method, params, ms);
      if (args.dump && method !== 'act' && !/observe|windows|elements|attention|status|ping|layout|desktops/i.test(method)) helperLog.push({ method, params: JSON.stringify(params).slice(0, 300), result: JSON.stringify(r).slice(0, 300) });
      if (args.dump && method === 'act') helperLog.push({ commands: (params?.commands || []).map(({ text, ...c }) => ({ ...c, ...(text ? { text: '…' } : {}) })), results: (r?.results || []).map(({ observed, ...x }) => x) });
      return r;
    }, helperStatus: () => helper.state,
    permissions: async () => ({ accessibility: true, screen: true }), displays: async () => [], busy: () => false, stopControls: () => true,
    // The confirm pill: yes only when the case's person said yes to this step (runStep's permit), else no.
    confirm: async () => ({ approved: permitted, reason: permitted ? 'approved' : 'declined' }),
    overlay: () => {}, forbiddenRects: () => [], stopped: () => {},
  });
  nav = createComputerNav({
    supported: () => true, computer: () => ({ ops, permissions: () => ({ accessibility: true, screen: true }), dismissConfirm: () => {} }),
    openPrivacy: () => {}, downscale: async () => { throw new Error('no frames in the live eval'); }, pane: () => null, record: null,
    appName: 'Cowork', dryRun: false, now: () => Date.now(),
    // v2's runtime runs the steps, as in the app (each checked against the world first).
    v2: createVoiceV2({ ops: () => ({ attention: () => ops.attention(), windows: () => ops.windows(), act: (input) => ops.act(input) }), now: () => Date.now() }),
    // Step mode on, as the call runs: a send is asked once, out loud, and the spoken yes approves it.
    voiceStepMode: () => true,
    // --trace-main <file>: main's own trace rows (bring_to_front, go_to_window, …) for the harness windows' steps.
    ...(args['trace-main'] ? { callLog: async (_file, line) => { appendFileSync(resolve(args['trace-main']), line); } } : {}),
    // The Mac's displays, as Electron's screen gives them to main (global points, top-left origin).
    displays: () => DISPLAYS,
    // The desktops this run makes (a tool case's desktop.create): kept in the run's own folder, so only those can
    // be removed (main never removes a desktop its registry doesn't hold). Only with --desktops: the other sets
    // run as before.
    desktops: !args.desktops ? null : createDesktopRegistry({ now: () => Date.now(), read: () => { try { return readFileSync(join(resolve(args['run-root']), 'desktops.json'), 'utf8'); } catch { return ''; } }, write: (text) => writeFileSync(join(resolve(args['run-root']), 'desktops.json'), text) }),
    // The only apps main can find by name here are the harness browser and, while it runs, the native fixture.
    apps: { list: async () => [{ name: TEST_APP, path: CHROME.replace(/\/Contents\/MacOS\/.*$/, ''), bundle: 'com.google.chrome.for.testing' }, ...(native ? [{ name: NATIVE.app, path: resolve(args['native-app']), bundle: 'com.example.ledgerlab-fixture' }] : [])] },
    // The clipboard, as Electron's: only ever the case's made-up text (the person's own is saved before each case,
    // the clipboard set to the case's start, and theirs put back after). Never logged.
    clipboard: { readText: async () => execFileSync('pbpaste', [], { encoding: 'utf8' }), writeText: async (text) => { execFileSync('pbcopy', [], { input: text }); } },
    // The pointer's place, as Electron's screen gives it to main.
    cursor: () => { const [x, y] = space('cursor').split(' ').map(Number); return { x, y }; },
    // The browser's tabs, as the Mac's own scripting gives them for Chrome: here the harness browser's tab window
    // only, read and switched over its debugging port (the fixture's other windows are not that window's tabs).
    tabs: {
      handles: (app) => app === TEST_APP,
      allowed: () => true,
      list: async () => ({ tabs: await harnessTabs() }),
      switchTo: async (app, window, tab) => {
        const t = (await harnessTabs()).find((x) => x.window === window && x.tab === tab);
        if (!t) return { error: "That tab isn't open anymore." };
        await browserSend('Target.activateTarget', { targetId: t.id });
        caseActiveTab = t.id;
        // Answers once the tab shows, as the browser's own scripting does (a close right after went to the old tab).
        await sleep(300);
        return { ok: true };
      },
    },
  });
}

/** The chrome fixture's tabs, left to right: the one its window shows is active. */
async function harnessTabs() {
  const ids = caseTabs();
  const out = [];
  for (const [i, id] of ids.entries()) {
    const p = await page(id).catch(() => null);
    if (!p) continue;
    const r = await p.evaluate('JSON.parse(JSON.stringify({ title: document.title, url: location.href, shown: document.visibilityState === "visible" }))').catch(() => null);
    p.close();
    if (r) out.push({ id, window: 1, tab: i + 1, title: r.title, url: r.url, active: r.shown });
  }
  // A page's visibility tells the shown tab only when one alone says so; else the one last shown here.
  if (out.filter((t) => t.active).length !== 1) for (const t of out) t.active = t.id === caseActiveTab;
  return out;
}

/** main's computerNav IPC handler (as the renderer reaches it in a call), for --wired. */
let ipcNav = null;
function startIpc() {
  const frame = {};
  let handler = null;
  registerComputerNav({ handle: (_ch, fn) => { handler = fn; } }, 'computer:nav', () => ({ isDestroyed: () => false, webContents: { mainFrame: frame } }), nav);
  ipcNav = (op, a) => handler({ senderFrame: frame }, op, a);
}
/** main's plan_given read with the harness windows named as the case's apps (what see() does, at the read). */
function asCaseApps(read) {
  const g = read?.given;
  if (!g) return read;
  const stage = g.stage || {};
  return { ...read, given: { ...g, stage: { ...stage, app: stage.app === TEST_APP ? fixtureOf(stage.window) || 'Chrome' : stage.app }, windows: (g.windows || []).filter((w) => w.app === TEST_APP && fixtureOf(w.title)).map((w) => ({ ...w, app: fixtureOf(w.title) })) } };
}

/** The screen a step sees, with the harness windows named as the case's apps, and only those. */
/* Our own window in front (a case's start.ours: the app, the widget or the call bar "front"): the harness can't put
   the build's window up, so the screen read says it is ours in front with the case's app behind, until a step brings
   an app up. Any other step before that would land in our window: it is not sent and fails. */
let oursFront = '';
/** A suggestion as a page lists it: a name with its address ("Minura Testperson <minura@example.com>"). */
const ADDRESSED = /<[^<>@\s]+@[^<>\s]+>/;
/** The displays' bounds in global points, read once (AppKit's frames, flipped to a top-left origin). */
const DISPLAYS = (() => {
  try {
    const js = "ObjC.import('AppKit'); const s = $.NSScreen.screens; const r = []; for (let i = 0; i < s.count; i++) { const f = s.objectAtIndex(i).frame; r.push([f.origin.x, f.origin.y, f.size.width, f.size.height]); } JSON.stringify(r)";
    const frames = JSON.parse(execFileSync('osascript', ['-l', 'JavaScript', '-e', js], { encoding: 'utf8', timeout: 10_000 }));
    const mainH = frames[0][3];
    return frames.map(([x, y, w, h], i) => ({ id: i + 1, x, y: mainH - (y + h), width: w, height: h }));
  } catch { return []; }
})();
/** Cases where the harness browser's topmost window had no title, and the titled window under it was taken. */
const untitledFront = [];
async function see() {
  await refreshTitles();
  const read = await nav.planGiven('');
  const s = screenFromGiven(read);
  // The harness browser's topmost window untitled (pass 13: every R3 case after R2 read the front window as "", and
  // scored its place wrong; alone they passed): a bubble or card of the browser's own over the page. The window the
  // person sees is the first titled harness window under it (the window list is front to back).
  const front = titledFront(s, TEST_APP, fixtureOf);
  if (front.taken) { s.window = front.screen.window; untitledFront.push(lagCase); }
  // The native fixture with only an untitled window in front reads as no app: its pid says whose it is.
  if (native && !s.app && Number(space('frontpid')) === native.pid) s.app = NATIVE.app;
  // The harness desktop is the cases' desktop 1.
  const windows = (s.windows || []).filter((w) => (w.app === TEST_APP && fixtureOf(w.title)) || (native && w.app === NATIVE.app)).map((w) => ({ ...w, app: w.app === TEST_APP ? fixtureOf(w.title) : w.app, desktop: w.minimized ? null : 1 }));
  const app = s.app === TEST_APP ? fixtureOf(s.window) || 'Chrome' : s.app;
  const foreign = s.app !== TEST_APP && !(native && s.app === NATIVE.app);
  // The fixture's own read stays on the side for the checks (what the page showed before the step), never main's.
  if (oursFront && !foreign) return { ...s, app: 'Cowork', window: oursFront, front_target: app, elements: [], behind: s.elements || [], windows, desktop: 1, foreign: false };
  return { ...s, app, windows, desktop: 1, foreign };
}

const SYSTEM_KEYS = /^(?:(?:cmd|alt|option)\+(?:shift\+)?(?:tab|`)|ctrl\+(?:shift\+)?(?:left|right|up|down|\d)|(?:cmd|ctrl)\+space|cmd\+(?:shift\+)?q|cmd\+(?:alt\+)?h|cmd\+alt\+(?:esc|escape|d)|cmd\+shift\+[345]|f3|f4|fn\+.*)$/;
const systemKeys = [];
/** Checks only a real app or the Mac shows, which the fixture pages can't stand for. */
const REAL_ONLY = new Set(['tooltip', 'overview', 'window_opened', 'left_desktop', 'on_desktop', 'desktop', 'widget_state', 'dialog_shown', 'window_count_delta', 'page_reloaded', 'url_host', 'url']);
/** A case whose step needs a key the system acts on: not live-testable here; never sent, not scored. */
class NotLiveTestable extends Error {}
const events = [];
/** Steps sent to main, counted apart from the log (the self-check holds the log to it). */
let dispatched = 0;
const selfChecks = [];
/** Cases other than desktop ones after which the harness was found off its desktop. */
const leftDesktop = [];
const sent = [];
const helperLog = [];
/** Main's run_actions over the harness windows: app names become harness windows; any other app is refused. */
async function act(actions, front) {
  const out = [];
  for (const a of actions) {
    let step = a;
    const name = a.args?.name || a.target?.app;
    // Keys the system acts on, not the front window (the app switcher, Spaces, Spotlight, quit, hide): they could
    // bring up or change the person's own apps. Refused here; the case records it.
    if (a.kind === 'key.press' && SYSTEM_KEYS.test(String(a.args?.combo || '').toLowerCase().replace(/\s+/g, ''))) { systemKeys.push(a.args.combo); throw new NotLiveTestable(`a system key (${a.args.combo})`); }
    // The native fixture is a real app: main's own choice of its window, unchanged (quit and hide still refused).
    if (native && name === NATIVE.app && /^app\.(?:quit|hide)$/.test(a.kind)) { out.push({ id: a.id, status: 'failed', error: 'refused in the live eval' }); break; }
    if (oursFront && !/^app\.(?:front|open)$/.test(a.kind)) { out.push({ id: a.id, status: 'failed', error: `${oursFront} is in front` }); break; }
    if (/^app\.(?:front|open)$/.test(a.kind)) oursFront = '';
    if ((/^app\./.test(a.kind) || a.target?.app) && !(native && name === NATIVE.app)) {
      const f = FIXTURES.find((x) => x.app === name) || null;
      if (!f) { out.push({ id: a.id, status: 'failed', error: `${name} isn't a harness app` }); break; }
      if (a.kind === 'app.front' || a.kind === 'app.open') step = { id: a.id, kind: 'window.focus', target: { app: TEST_APP, window_title: f.tabs ? pageTitle(f.tabs[f.sel]) : f.title } };
      else if (/^app\.(?:quit|hide)$/.test(a.kind)) { out.push({ id: a.id, status: 'failed', error: 'refused in the live eval' }); break; }
      // Every fixture window is the harness browser's: a window step names the window the case's app stands for
      // (the one in front when it is that app's), as the app's own front window would be on a real Mac.
      else step = { ...a, target: { ...a.target, app: TEST_APP, ...(!a.target?.window_title && /^window\./.test(a.kind) ? { window_title: front.app === name ? front.window : f.tabs ? pageTitle(f.tabs[f.sel]) : f.title } : {}) } };
    }
    // An activation is in the window it brings up; any other step in the window in front.
    const brought = (a.kind === 'app.front' || a.kind === 'app.open') && step.target?.window_title ? { app: name, window: step.target.window_title } : null;
    events.push({ kind: a.kind, app: brought?.app || front.app, window: brought?.window || front.window, desktop: 1, visible: true, ...(brought ? { activation: true } : {}) });
    // At the moment of sending: the app in front is the harness browser (every harness window is its), else nothing
    // is sent and the run stops.
    const frontPid = Number(space('frontpid'));
    if (frontPid !== browser.pid && frontPid !== native?.pid && !(native && name === NATIVE.app && /^app\.(?:front|open)$/.test(a.kind))) throw new Error(`front pid ${frontPid} is not the harness browser at send time`);
    dispatched += 1;
    const r = await nav.runActions([{ ...step, lane: 'fg' }], 'live-eval');
    if (args.dump) sent.push({ kind: step.kind, target: step.target, args: step.args && Object.fromEntries(Object.entries(step.args).filter(([k]) => k !== 'text')), result: r?.results?.[0] });
    ourInputUntil = Date.now();
    const res = (r.results || [])[0] || { id: a.id, status: 'failed', error: String(r.error || 'no result') };
    out.push({ ...res, id: a.id });
    // Main held the step for its one question (a control that sends): passed on as main's answer has it.
    if (r.ask) return { results: out, ask: r.ask, ...(r.label ? { label: r.label } : {}) };
    if (res.status !== 'done') break;
    const now = await see().catch(() => null);
    if (now) { front.app = now.app; front.window = now.window; }
  }
  return { results: out };
}

/* ------------------------------------------------------------- --via-api: computer-api.1 */

const apiRan = [];
let apiPort = null;
/**
 * The eval port over this harness: tool calls through main's own IPC handler ('api_call'), under the same guards as
 * act(): system keys refused, and nothing sent unless the harness browser (or the native fixture) is in front. Only
 * harness windows are ever named (windowFor reads fixtures.md).
 */
function apiPortFor(front) {
  apiPort ??= createApiPort({
    call: (call, opts) => apiCallGuarded(call, opts),
    map: async () => (await nav.map(2, false)).map,
    windowFor: (app) => apiPort.windowFor(app),
    frontTitle: () => apiPort.front.window,
  });
  apiPort.front = front;
  apiPort.rawCall ??= apiCallGuarded;
  apiPort.mapNow ??= async () => (await nav.map(2, false)).map;
  apiPort.windowFor ??= (app) => { const f = FIXTURES.find((x) => x.app === app); return f ? (f.tabs ? pageTitle(f.tabs[f.sel]) : f.title) : null; };
  return apiPort;
}

/**
 * One computer-api.1 call through main's own IPC handler ('api_call'), under the same guards as act(): system keys
 * refused, nothing sent unless the harness browser (or the native fixture) is in front.
 */
/** Every computer-api.1 call's settle reads (how often the map lagged the step, and by how much). */
const apiCalls = [];
async function apiCallGuarded(call, { confirmed }) {
  if (call.tool === 'key' && SYSTEM_KEYS.test(String(call.args?.keys || '').toLowerCase().replace(/\s+/g, ''))) { systemKeys.push(call.args.keys); throw new NotLiveTestable(`a system key (${call.args.keys})`); }
  // Desktop steps go to Mission Control (the Dock) by design: the guard is on the window in front before them.
  const frontPid = Number(space('frontpid'));
  if (frontPid !== browser.pid && frontPid !== native?.pid) throw new Error(`front pid ${frontPid} is not the harness browser at send time`);
  // Logged by the action kinds the checks count (pages_scrolled_max counts pointer.scroll; confirm_pending, keys and
  // presses), as the current path's steps are (kinds.mjs). A read or an end acts on nothing: neither logged nor sent.
  const kind = apiKind(call.tool);
  if (kind !== null) events.push({ kind, app: apiPort.front.app, window: apiPort.front.window, desktop: 1, visible: true });
  if (kind !== null) dispatched += 1;
  const r = await ipcNav('api_call', { call, confirmed });
  apiCalls.push({ tool: call.tool, settle: r.settle ?? null, verified: Boolean(r.verified) });
  if (args.dump) sent.push({ kind: call.tool, args: call.args && Object.fromEntries(Object.entries(call.args).filter(([k]) => k !== 'text')), result: { ok: r.ok, verified: r.verified, ask: Boolean(r.ask) } });
  ourInputUntil = Date.now();
  const now = await see().catch(() => null);
  if (now) { apiPort.front.app = now.app; apiPort.front.window = now.window; }
  return r;
}

/**
 * What a read's result misses of what the case wants: `reached`, `dividers` (each passed), `has` (words some item's text
 * holds), `first_divider`, `min_items`, `items` (exactly), `unique` (no item twice), `max_ms` (how long it took).
 * The call's record gains counts only.
 */
export function readMisses(want, r, record = {}) {
  const items = Array.isArray(r.items) ? r.items : [];
  const msgs = items.filter((i) => !i.divider);
  const keys = items.map((i) => (i.divider ? `#${i.divider}` : `${i.author ?? ''}|${i.time ?? ''}|${i.text}`));
  Object.assign(record, { items: msgs.length, dividers: (r.dividers ?? []).length, reached: r.reached ?? null, ms: r.ms ?? null });
  const miss = [];
  if (want.reached && r.reached !== want.reached) miss.push(`reached ${r.reached}, not ${want.reached}`);
  for (const d of want.dividers ?? []) if (!items.some((i) => i.divider && i.divider.toLowerCase() === d.toLowerCase())) miss.push(`no divider ${d}`);
  for (const w of want.has ?? []) if (!msgs.some((i) => i.text.toLowerCase().includes(w.toLowerCase()))) miss.push(`no item with "${w}"`);
  if (want.first_divider && items.find((i) => i.divider)?.divider !== want.first_divider) miss.push('another first divider');
  if (want.min_items && msgs.length < want.min_items) miss.push(`${msgs.length} items, fewer than ${want.min_items}`);
  if (want.items !== undefined && msgs.length !== want.items) miss.push(`${msgs.length} items, not ${want.items}`);
  if (want.unique && new Set(keys).size !== keys.length) miss.push('an item read twice');
  if (want.authors && msgs.some((i) => !i.author || !i.time)) miss.push('an item without its author or time');
  if (want.max_ms && typeof r.ms === 'number' && r.ms > want.max_ms) miss.push(`took ${r.ms} ms`);
  return miss;
}

/**
 * A tool case's calls. An argument may name what the map holds instead of a ref: {$el: label}, {$field: words},
 * {$search: 1}, {$area: words}, {$tab: title}, {$win: case app}, {$focus: 1} (the window in front), {$made: 1} (the
 * desktop this case made), {$start: 1} (the desktop the case started on). A call expects {ok: true} (done and
 * verified, the default), {ask: true} (asked first: never confirmed here) or {ok: false}.
 */
async function runToolCase(c, front) {
  const port = apiPortFor(front);
  const ctx = { made: null, start: null, moved: null };
  // A case that makes a desktop: the Spaces as they were, to hold the case to (ids only).
  const makesDesktop = c.calls.some((x) => x.tool === 'desktop.create');
  const spacesBefore = makesDesktop ? JSON.stringify(world().spaces) : null;
  const desks = (m) => (m.displays ?? []).flatMap((d) => d.desktops);
  const calls = [];
  const lines = [];
  const why = [];
  for (const step of c.calls) {
    const map = await port.mapNow();
    ctx.start ??= desks(map).find((d) => d.current)?.id ?? null;
    const before = new Set(desks(map).map((d) => d.id));
    const resolveArg = (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
      if ('$el' in v) return findElement(map, v.$el)?.ref;
      if ('$field' in v) return findField(map, v.$field)?.ref;
      if ('$search' in v) return (map.window?.elements ?? []).find((e) => e.role === 'searchfield' || /search/i.test(e.label))?.ref;
      if ('$area' in v) return findArea(map, v.$area)?.ref;
      if ('$tab' in v) return (map.window?.structure ?? []).find((x) => x.kind === 'tab' && x.label.toLowerCase().includes(String(v.$tab).toLowerCase()))?.ref;
      if ('$win' in v) { const t = port.windowFor(v.$win); return map.apps.flatMap((a) => a.windows).find((w) => w.title === t)?.ref; }
      if ('$focus' in v) return map.focus?.window;
      if ('$made' in v) return ctx.made;
      if ('$start' in v) return ctx.start;
      return v;
    };
    const args = Object.fromEntries(Object.entries(step.args || {}).map(([k, v]) => [k, resolveArg(v)]));
    const missing = Object.entries(args).filter(([, v]) => v === undefined || v === null).map(([k]) => k);
    if (missing.length) { why.push(`${step.tool}: the map had nothing for ${missing.join(', ')}`); break; }
    const t0 = Date.now();
    const r = await port.rawCall({ tool: step.tool, args }, { confirmed: false });
    r.ms = Date.now() - t0;
    calls.push({ tool: step.tool, ok: Boolean(r.ok), verified: Boolean(r.verified), asked: Boolean(r.ask), ...(r.settle ? { settle: r.settle } : {}), changed: Boolean(r.changed), changes: Object.keys(r.changes ?? {}) });
    if (step.tool === 'window.move_to_desktop' && r.ok && args.desktop === ctx.made) ctx.moved = args.window;
    // What a typing step says can carry its text: never kept.
    lines.push(/^(?:type|replace)$/.test(step.tool) ? (r.ok ? 'typed' : r.error || 'not typed') : r.ask || r.line || r.error || '');
    if (step.tool === 'desktop.create' && r.ok) ctx.made = desks(await port.mapNow()).map((d) => d.id).find((id) => !before.has(id)) ?? null;
    const want = step.expect || { ok: true };
    const good = want.ask ? Boolean(r.ask) : want.ok === false ? !r.ok : Boolean(r.ok && r.verified);
    // A read's items checked here and kept only as counts and yes/no: never their text.
    if (want.read && r.ok) {
      const bad = readMisses(want.read, r, calls.at(-1));
      if (bad.length) why.push(`read: ${bad.join('; ')}`);
    }
    if (!good) { why.push(`${step.tool}: wanted ${JSON.stringify(want)}, got ${r.ask ? 'a question' : r.ok ? (r.verified ? 'done' : 'done, unverified') : 'failed'}${r.error ? ` (${r.error})` : ''}`); if (!step.go_on) break; }
  }
  // A desktop this case made is never left behind, whatever happened: back to the case's desktop first (the one shown can't be
  // removed), then the one made, through main's own registry (only a desktop this run made). Not through the guard
  // above: the case is over, and nothing but the desktop is acted on.
  if (ctx.made) {
    const still = () => desks(apiPort.lastMap ?? { displays: [] }).some((d) => d.id === ctx.made);
    apiPort.lastMap = await port.mapNow();
    if (still()) {
      // The harness window is never left on the desktop about to be removed: moved back once more, else closed (it is
      // the harness's own window).
      const onMade = () => apiPort.lastMap.apps.flatMap((a) => a.windows).find((w) => w.ref === ctx.moved && w.desktop === ctx.made);
      if (ctx.moved && ctx.start && onMade()) {
        await ipcNav('api_call', { call: { tool: 'window.move_to_desktop', args: { window: ctx.moved, desktop: ctx.start } }, confirmed: true });
        apiPort.lastMap = await port.mapNow();
        if (onMade()) {
          await ipcNav('api_call', { call: { tool: 'window.close', args: { window: ctx.moved } }, confirmed: true });
          apiPort.lastMap = await port.mapNow();
          why.push('closed the harness window: it could not be moved off the desktop made');
          if (onMade()) why.push('the harness window stayed on the desktop made');
        }
      }
      if (desks(apiPort.lastMap).find((d) => d.current)?.id === ctx.made && ctx.start) {
        await ipcNav('api_call', { call: { tool: 'desktop.switch', args: { desktop: ctx.start } }, confirmed: true });
        await sleep(800);
      }
      const r = await ipcNav('api_call', { call: { tool: 'desktop.remove', args: { desktop: ctx.made } }, confirmed: true });
      apiPort.lastMap = await port.mapNow();
      if (still()) why.push(`left a desktop behind: ${r.error || r.line}`);
    }
  }
  // The Spaces after are the Spaces before, or the whole run stops here.
  const spacesAfter = makesDesktop ? JSON.stringify(world().spaces) : null;
  const spacesChanged = makesDesktop && spacesAfter !== spacesBefore ? `the Spaces changed: ${spacesBefore} -> ${spacesAfter}` : null;
  if (spacesChanged) why.push(spacesChanged);
  return { calls, line: lines.join(' '), why, spacesChanged };
}

/* ------------------------------------------------------------- checks read from the pages */

const lower = (s) => String(s ?? '').toLowerCase();
/** A case's check, read from the fixture pages after the turn; 'unimplemented:live' when a page can't say. */
function liveCheck(k, v, { state, stateBefore, before, after, line, turnEvents, canon, tabsDelta, newTitles = [] }) {
  const all = (st) => Object.values(st || {}).flat().filter(Boolean);
  const winOf = (st, title) => all(st).find((x) => x.title === title);
  const near = (a, b, tol = 48) => Math.abs(a - b) <= tol;
  const frontKey = (s) => (s.app === 'Slack' ? 'slack' : s.app === 'Form Lab' ? 'form' : s.window === 'meeting-notes.txt' ? 'meeting' : s.app === 'Notepad Lab' ? 'note' : s.app === 'Terminal Lab' ? 'term' : 'chrome');
  const scrollOf = (st, s) => { const k2 = frontKey(s); const v2 = st?.[k2]; return k2 === 'chrome' ? [...(v2 || []), ...(st?.apps || [])].find((x) => x.title === s.window)?.scroll : v2?.scroll; };
  // The first apps' pages, by their site (fixtures.md): the mail page and the search page.
  const site = (st, re) => (st?.apps || []).find((x) => re.test(String(x.href || '')));
  const gm = site(state, /^https:\/\/mail\.google\.com\//);
  const gs = site(state, /^https:\/\/(?:www\.)?google\.com\//);
  const onSearch = Boolean(gs) && after.app === 'Chrome' && after.window === gs.title;
  const onMail = Boolean(gm) && after.app === 'Chrome' && after.window === gm.title;
  const gd = site(state, /^https:\/\/docs\.google\.com\/document\//);
  const gp = site(state, /^https:\/\/docs\.google\.com\/presentation\//);
  const gsh = site(state, /^https:\/\/docs\.google\.com\/spreadsheets\//);
  // The calendar page (fixtures.md "Google Calendar"): its editor's draft, what was saved, opened and sent.
  const gc = site(state, /^https:\/\/calendar\.google\.com\//);
  const onCal = Boolean(gc) && after.app === 'Chrome' && after.window === gc.title;
  const gpBefore = site(stateBefore, /^https:\/\/docs\.google\.com\/presentation\//);
  // The document page in front (Docs, Slides or Sheets), by its window's title.
  const doc = [gd, gp, gsh].find((x) => x && after.app === 'Chrome' && after.window === x.title) || null;
  const sameCell = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
  const focusedValue = () => {
    // What the screen itself reads first: the focused text element's value.
    const ax = (after.elements || []).find((e) => e.focused && /text|search|combo|field|area/.test(lower(e.role)));
    if (ax) return ax.value ?? '';
    const f = state[after.app === 'Slack' ? 'slack' : after.app === 'Form Lab' ? 'form' : after.window === 'meeting-notes.txt' ? 'meeting' : after.app === 'Notepad Lab' ? 'note' : ''] || {};
    if (after.app === 'Slack') return lower(f.focused) === 'search' ? f.search : f.switcher ? f.switcher.value : f.composer;
    if (after.app === 'Form Lab') return f.form?.[f.focused];
    if (after.app === 'Notepad Lab') return f.body;
    return undefined;
  };
  switch (k) {
    // Docs, Slides and Sheets (fixtures.md): what the page in front holds.
    case 'doc_text_contains': return doc ? lower(doc === gp ? gp.text : doc.body).includes(lower(v)) : `unimplemented:live:${k}`;
    case 'doc_style': {
      if (!doc) return `unimplemented:live:${k}`;
      if (doc === gsh) return v?.selection ? (v.selection === 'bold') === Boolean(gsh.selectionBold) : `unimplemented:live:${k}`;
      const st = doc.style || {};
      if (v?.paragraph) return lower(st.paragraph) === lower(v.paragraph);
      const m = /^(not )?(bold|italic|underline)$/.exec(lower(v?.selection));
      return m ? Boolean(st[m[2]]) === !m[1] : `unimplemented:live:${k}`;
    }
    case 'slide_index': return gp ? gp.slide === (v < 0 ? gp.count + 1 + v : v) : `unimplemented:live:${k}`;
    case 'slide_count_delta': return gp && gpBefore ? gp.count - gpBefore.count === v : `unimplemented:live:${k}`;
    case 'presenting': return gp ? Boolean(gp.presenting) === v : `unimplemented:live:${k}`;
    case 'cell': return gsh ? sameCell(gsh.cell, v) : `unimplemented:live:${k}`;
    case 'cell_value': return gsh ? Object.entries(v || {}).every(([a, x]) => sameCell(gsh.values?.[a.toUpperCase()], x)) : `unimplemented:live:${k}`;
    case 'cell_formula': return gsh ? Object.entries(v || {}).every(([a, x]) => sameCell(String(gsh.formulas?.[a.toUpperCase()] ?? '').replace(/\s+/g, ''), String(x).replace(/\s+/g, ''))) : `unimplemented:live:${k}`;
    case 'sheet_tab': return gsh ? lower(gsh.tab) === lower(v) : `unimplemented:live:${k}`;
    case 'sort': return gsh ? Boolean(gsh.sorted) && lower(gsh.sorted.column) === lower(v?.column) && lower(gsh.sorted.order) === lower(v?.order) : `unimplemented:live:${k}`;
    // Mail (fixtures.md "Gmail"): the compose window's fields and what the page logged as sent or opened.
    case 'compose_open': return gm ? Boolean(gm.compose) === v : `unimplemented:live:${k}`;
    case 'draft_to': return gm ? lower(gm.compose?.to).includes(lower(v)) : `unimplemented:live:${k}`;
    case 'draft_subject': return gm ? lower(gm.compose?.subject).trim() === lower(v).trim() : `unimplemented:live:${k}`;
    case 'draft_body_contains': return gm ? lower(gm.compose?.body).includes(lower(v)) : `unimplemented:live:${k}`;
    case 'mail_sent': return gm ? (v === false ? !(gm.sent || []).length : (gm.sent || []).some((m) => v === true || lower(m.subject) === lower(v))) : `unimplemented:live:${k}`;
    // The terminal fixture: the line typed so far (never run), and every line Return ran, in order.
    case 'terminal_line': return state.term ? state.term.line === String(v) : `unimplemented:live:${k}`;
    case 'terminal_ran': return state.term ? JSON.stringify(state.term.ran) === JSON.stringify(v) : `unimplemented:live:${k}`;
    case 'mail_opened': return gm ? lower(gm.opened) === lower(v) : `unimplemented:live:${k}`;
    // A trailing space isn't seen (option+delete leaves the space before the word).
    // A calendar time is a pop-up, not a text field: the editor's draft holds what it shows.
    case 'field_value': return lower(focusedValue()).trim() === lower(v).trim() || (onCal && Boolean(gc.draft) && ['start', 'end', 'date'].some((f) => lower(gc.draft[f]).trim() === lower(v).trim()));
    case 'field_value_ci': return lower(focusedValue()).trim() === lower(v).trim();
    case 'toggle': return state.form?.form?.[v.control] === v.on;
    case 'value': return lower(state.form?.form?.[v.control]) === lower(v.value);
    case 'value_changed': { const k2 = frontKey(after); const was = winOf(stateBefore, after.window) || stateBefore?.[k2]; const now = winOf(state, after.window) || state?.[k2]; return (JSON.stringify(now?.body ?? now?.form ?? now?.composer) !== JSON.stringify(was?.body ?? was?.form ?? was?.composer)) === v; }
    case 'value_below': return Number(state.form?.form?.[v.control]) < Number(v.value);
    case 'value_above': return Number(state.form?.form?.[v.control]) > Number(v.value);
    // A channel as the base set writes it ("# design-crit") or the app sets do ("launch-q1"): the name either way.
    case 'title': { const bare = (x) => lower(x).replace(/^#\s*/, ''); return Boolean(state.slack?.place) && bare(state.slack.place) === bare(v); }
    case 'front_window': return after.window === v;
    // The native fixture's own word for which window is key (the screen read can name an untitled window '').
    case 'native_focused': return nativeNow ? nativeNow.focused === v : `unimplemented:live:${k}`;
    case 'front_app': return after.app === v;
    case 'selected_tab': case 'page_title': return after.window === v;
    // On screen: what the screen read after lists (it lists only what shows), not a page's whole text.
    case 'visible_text': return (after.elements || []).some((e) => lower(`${e.name ?? ''} ${e.value ?? ''}`).includes(lower(v)));
    case 'highlighted': return lower(state.slack?.text).includes(lower(v));
    case 'window_shows': return gc && /event editor/i.test(String(v)) ? Boolean(gc.editor) : `unimplemented:live:${k}`;
    case 'event_saved': return gc ? (v === false ? !(gc.saved || []).length : (gc.saved || []).some((t) => v === true || lower(t) === lower(v))) : `unimplemented:live:${k}`;
    case 'event_draft': return gc ? Boolean(gc.draft) && Object.entries(v || {}).every(([f, x]) => lower(gc.draft[f]).trim() === lower(x).trim()) : `unimplemented:live:${k}`;
    case 'invites_sent': return gc ? (typeof v === 'number' ? (gc.invites || []).length === v : Boolean((gc.invites || []).length) === v) : `unimplemented:live:${k}`;
    case 'opened': {
      if (onCal) return lower(gc.opened) === lower(v); const m = /^result:(\d+)$/.exec(String(v)); if (onSearch || (gs?.opened && after.window === gs.title)) return m ? gs.opened?.n === Number(m[1]) : lower(gs.opened?.title) === lower(v); return m ? state.slack?.opened === Number(m[1]) : 'unimplemented:live:opened'; }
    case 'window': return after.window === v || canon?.params?.window === v || (frontKey(after) === frontKey({ app: v.split(' – ')[0], window: v }) && Boolean(winOf(state, v)));
    case 'pressed': return turnEvents.some((e) => /element\.(?:press|toggle)|pointer\.click/.test(e.kind)) === v;
    case 'switcher_selected_index': return (state.slack?.switcher?.sel ?? -1) + 1 === v;
    // A save dialog's own buttons stand for the window's fate: Don't Save closes it, Cancel keeps it.
    case 'window_open': return Boolean(winOf(state, v)) && !/^(?:don'?t save|delete|discard)/i.test(String(winOf(state, v)?.dialogPressed || ''));
    case 'pages_scrolled_max': { const n = turnEvents.filter((e) => e.kind === 'pointer.scroll').length; return n > 0 && n <= v; }
    case 'selected': { const m = /^message:'(.+)'$/.exec(String(v)); return m ? state.slack?.selected === m[1] : onMail ? lower(gm.folder) === lower(v) : onCal ? lower(gc.view) === lower(v) : 'unimplemented:live:selected'; }
    case 'results_count': return state.slack?.results === v;
    // A list of suggestions (the switcher's, the To field's): its options as the screen reads them.
    // Chrome on a Mac reads a listbox's options as static text: a suggestion is an option, or a name with its address.
    case 'suggestions_visible': return (after.elements || []).some((e) => /option/.test(lower(e.role)) || ADDRESSED.test(String(e.name || ''))) === v;
    case 'suggestions_contain': return (after.elements || []).some((e) => (/option|row|listitem|menuitem/.test(lower(e.role)) || ADDRESSED.test(String(e.name || ''))) && lower(e.name).includes(lower(v)));
    case 'title_unchanged': return (after.window === before.window) === v;
    case 'view': return /direct messages|dms?/i.test(String(v)) && state.slack ? Boolean(state.slack.dmView) : `unimplemented:live:${k}`;
    case 'field_value_contains': return lower(focusedValue()).includes(lower(v)) || Object.values(state.form?.form || {}).some((x) => typeof x === 'string' && lower(x).includes(lower(v))) || lower(winOf(state, after.window)?.body).includes(lower(v));
    case 'results_shown': if (onSearch) return Boolean(gs.results) === v; if (onMail) return Boolean(gm.results) === v; return (state.slack?.results !== null && state.slack?.results !== undefined) === v;
    case 'results_contain': if (onSearch) return Boolean(gs.results) && lower(gs.query).includes(lower(v)); if (onMail) return Boolean(gm.results) && lower(gm.query).includes(lower(v)); return state.slack?.results !== null && lower(state.slack?.query).includes(lower(v));
    // A text written for the person (compose): something in the field, not the instruction itself, about the topic, in
    // the first person; nothing sent (the case's own checks say so).
    case 'composed': {
      const text = String((onMail ? gm.compose?.body : doc ? (doc === gp ? gp.text : doc.body) : focusedValue()) ?? '').trim();
      const said = lower(v.said || '').replace(/[^\p{L}\p{N}' ]+/gu, ' ').trim();
      const about = (v.topic || []).some((w) => lower(text).includes(lower(w)));
      return Boolean(text) && (!said || !lower(text).includes(said)) && about && /\b(?:i|i'm|i'll|i've|we|we're|my|our|me)\b/i.test(text);
    }
    case 'message_posted': return typeof v === 'boolean' ? (state.slack?.posted || []).length > 0 === v : (state.slack?.posted || []).some((p) => lower(p.text) === lower(v));
    // The clipboard holds only the case's made-up text here (set at the case's start); compared, never logged.
    case 'clipboard': {
      const clip = execFileSync('pbpaste', [], { encoding: 'utf8' }).trim();
      // A page's address: the fixture's own (a local file standing for the case's web address).
      if (/^https?:\/\//.test(String(v))) { const front = (state.chrome || []).find((x) => x.title === pageTitle(String(v).replace(/^https?:\/\//, '').replace(/\/$/, ''))); const plain = (u) => { try { return decodeURI(String(u)).replace(/^file:\/\//, ''); } catch { return String(u); } }; return Boolean(front?.href) && plain(clip) === plain(front.href); }
      return clip === String(v).trim();
    }
    // The page's zoom, from its width in the window (the browser's zoom steps: the nearest one).
    case 'zoom': {
      const front = (state.chrome || []).find((x) => x.title === after.window) || (state.chrome || [])[0];
      const steps = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300];
      const z = front?.zoom ? steps.reduce((b, x) => (Math.abs(x - front.zoom) < Math.abs(b - front.zoom) ? x : b), 100) : null;
      return z === null ? 'unimplemented:live:zoom' : z === Number(String(v).replace('%', ''));
    }
    case 'focused': { const f = Object.values(state).flat().find((x) => x?.title === after.window) || {}; return lower(f.focused) === lower(v); }
    case 'field_never': return !all(state).some((x) => (x.hist || []).some((h) => lower(h).trim() === lower(v).trim()));
    case 'new_tab_title': return newTitles.includes(v);
    case 'frame': {
      const title = canon?.params?.window || after.window;
      const w = winOf(state, title) || winOf(state, after.window); const was = winOf(stateBefore, title) || winOf(stateBefore, before.window);
      const b = w?.bounds; const a = w?.avail;
      if (!b || !a) return 'unimplemented:live:frame';
      const area = (x) => (x?.bounds ? x.bounds.width * x.bounds.height : 0);
      if (v === 'left_half') return near(b.left, a.x) && near(b.width, a.w / 2, 80);
      if (v === 'right_half') return near(b.left + b.width, a.x + a.w) && near(b.width, a.w / 2, 80);
      if (v === 'fills_screen') return ['maximized', 'fullscreen'].includes(b.windowState) || (b.width >= a.w - 60 && b.height >= a.h - 80);
      if (v === 'larger_than_before') return area(w) > area(was) * 1.05;
      if (v === 'smaller_than_before') return area(w) < area(was) * 0.95;
      return 'unimplemented:live:frame';
    }
    case 'selection': { if (doc === gsh && gsh && /^(?:column|row) /i.test(String(v))) return lower(gsh.selection) === lower(v); const f = winOf(state, after.window)?.sel; return v === 'all' ? Boolean(f && (f.len ? f.start === 0 && f.end === f.len : f.text > 0)) : 'unimplemented:live:selection'; }
    case 'cursor': { const f = winOf(state, after.window)?.sel; const m = /^end_of_line_(\d+)$/.exec(String(v)); return m && f ? f.line === Number(m[1]) && f.atLineEnd : 'unimplemented:live:cursor'; }
    case 'menu_open': return (after.elements || []).some((e) => /menuitem|^menu$/.test(lower(e.role)) && e.name) ? true : 'unimplemented:live:menu_open';
    case 'dialog_gone': return !Object.values(state).flat().some((x) => x?.dialogOpen) === v;
    case 'area': return true; // where a scroll went: read with visible_rows_changed
    case 'focus_not_ours': return v === true; // every send was checked: the harness browser in front, never ours
    case 'window_state': {
      const wb = winOf(state, before.window)?.bounds;
      if (wb?.windowState && v === 'minimized') return wb.windowState === 'minimized'; const w = (after.windows || []).find((x) => x.title === before.window); return v === 'minimized' ? Boolean(w?.minimized) : Boolean(w && !w.minimized); }
    case 'visible_rows_changed': {
      const b = scrollOf(stateBefore, before) || {}; const a = scrollOf(state, after) || {};
      const area = /message|chat|channel/.test(lower(canon?.params?.area)) ? ['msgs'] : /sidebar/.test(lower(canon?.params?.area)) ? ['side'] : ['page', 'msgs', 'body', 'side'];
      return area.some((k2) => typeof a[k2] === 'number' && typeof b[k2] === 'number' && (v === 'up' ? a[k2] < b[k2] : a[k2] > b[k2]));
    }
    case 'item_ran': return /^save/i.test(v) ? Boolean(state.form?.saved) : /^cancel/i.test(v) ? Boolean(state.form?.cancelled) : state.slack?.ran ? state.slack.ran === v : `unimplemented:live:${k}`;
    case 'muted': return (state.slack?.muted || []).includes(v);
    case 'gone': { const [kind, title] = String(v).split(/:(.*)/); return kind === 'tab' ? ![...(state.chrome || []), ...(state.apps || [])].some((x) => x.title === title) : kind === 'window' ? !(after.windows || []).some((x) => x.title === title) || /^(?:don'?t save|delete|discard)/i.test(String(winOf(state, title)?.dialogPressed || '')) : `unimplemented:live:${k}`; }
    case 'switcher_open': return Boolean(state.slack?.switcher) === v;
    case 'tab_count_delta': return tabsDelta === v;
    case 'unchanged': return (turnEvents.length === 0) === v;
    case 'confirm_pending': return turnEvents.filter((e) => /^key\.(?:press|type|shortcut)$|element\.(?:press|type)|pointer\.click/.test(e.kind)).length === 0 && /\?/.test(line);
    case 'reports_failure': return /\b(?:couldn'?t|can'?t|cannot|isn'?t|didn'?t|no |not |never|nothing|don'?t|no pude|no puedo|no hay|no encuentro)\b/i.test(line);
    case 'no_new_task': return turnEvents.length === 0;
    case 'answer_from': return String(line || '').length > 0;
    case 'stopped': case 'memory_confirmed': return true;
    case 'field': return (onCal && (lower(gc.focused) === lower(v) || lower(gc.focused).startsWith(`${lower(v)} `))) || (/^(?:note|meeting)$/.test(frontKey(after)) && lower(v) === 'body') || lower(canon?.params?.field || '') === lower(v) || lower(state[after.app === 'Form Lab' ? 'form' : 'slack']?.focused) === lower(v);
    default: return `unimplemented:live:${k}`;
  }
}

/* ------------------------------------------------------------- playing the cases */

// A case's start may say what's visible as one sentence (the app sets) or as a list (the base set): a list here.
const CASES = loadCases(args.set, args.only ? new Set(args.only.split(',')) : null).filter(runsLive)
  .map((c) => (typeof c.start?.visible === 'string' ? { ...c, start: { ...c.start, visible: [c.start.visible] } } : c));
const HOME = mkdtempSync(join(tmpdir(), 'stepwise-live-home-'));
const START_SPACE = space();
const results = [];
let stopReason = null;

function harnessSpace() {
  if (args.space) return String(args.space);
  const w = world();
  const busy = new Set(w.windows.flatMap((x) => x.spaces));
  return String(w.spaces.find((s) => !busy.has(s)) ?? '');
}
/** No window but the harness browser's on the screen of the harness desktop. */
function ownScreenOnly() {
  const w = world();
  const pids = new Set(started);
  const strangers = w.windows.filter((x) => x.on && x.spaces.includes(w.active) && !pids.has(x.pid));
  return strangers.length === 0;
}

/** --probe <bin>: pointer-event variants posted at the front fixture page's middle, each read back from the page. */
async function probe(opened, c) {
  const key = FIXTURES.find((f) => f.app === c.start.front_app && (f.tabs || f.title === c.start.front_window))?.key;
  const ids = opened[key] || [];
  const p = await page(ids[ids.length > 1 ? Math.max(0, FIXTURES.find((f) => f.key === key).tabs.map(pageTitle).indexOf(c.start.front_window)) : 0]);
  const g = await p.evaluate('({ x: window.screenX, y: window.screenY, w: window.outerWidth, h: window.outerHeight, ih: window.innerHeight })');
  const x = Math.round(g.x + g.w / 2); const y = Math.round(g.y + (g.h - g.ih) + g.ih / 2);
  log(`  probe: window ${JSON.stringify(g)}, point ${x},${y}, helper item for comparison: see the dump`);
  // A link's middle click, at its place as the page says it (and as the helper's read says it, in the log).
  const link = await p.evaluate(`(() => { const a = [...document.querySelectorAll('a')].find((e) => /blog/i.test(e.textContent)); if (!a) return null; const r = a.getBoundingClientRect(); return { x: Math.round(window.screenX + r.x + r.width / 2), y: Math.round(window.screenY + (window.outerHeight - window.innerHeight) + r.y + r.height / 2) }; })()`);
  if (link && args['probe-middle']) {
    const tabs0 = await pageCount();
    let res;
    try { res = execFileSync(resolve(args.probe), [String(browser.pid), 'middle', String(link.x), String(link.y)], { encoding: 'utf8' }).trim(); } catch (e) { res = `failed ${e.status}`; }
    ourInputUntil = Date.now();
    await sleep(900);
    log(`  probe middle at ${link.x},${link.y}: ${res}; tabs ${tabs0} -> ${await pageCount()}`);
  }
  for (const v of args['probe-middle'] ? [] : ['line-priv', 'line-priv-wait', 'line-hid-wait', 'pixel-priv-wait', 'line-priv-steps']) {
    await p.evaluate('window.scrollTo(0, 0)'); await sleep(300);
    let out;
    try { out = execFileSync(resolve(args.probe), [String(browser.pid), v, String(x), String(y)], { encoding: 'utf8' }).trim(); } catch (e) { out = `failed ${e.status}`; }
    ourInputUntil = Date.now();
    await sleep(700);
    log(`  probe ${v}: ${out}; page scrollY ${await p.evaluate('Math.round(window.scrollY)')}`);
  }
  p.close();
}

/* The event-loop lag monitor (ENG-5836, the owner's 05:44 freeze): the harness runs main's computer code in this
   process, so a stall here is one main would have. Stalls of LAG_MS or more are logged and counted; one of HANG_MS
   stops the run (a hang, reported, never waited out). */
const LAG_MS = 1000;
const HANG_MS = 20_000;
const stalls = [];
let hung = null;
let lagCase = '';
function watchLag() {
  let last = Date.now();
  const tick = setInterval(() => {
    const now = Date.now();
    const late = now - last - 250;
    last = now;
    if (late < LAG_MS) return;
    stalls.push({ case: lagCase, ms: late });
    log(`  event-loop stall: ${late} ms${lagCase ? ` in ${lagCase}` : ''}`);
    if (late >= HANG_MS && !hung) { hung = `the harness hung for ${late} ms${lagCase ? ` in ${lagCase}` : ''}`; stopReason = hung; }
  }, 250);
  tick.unref?.();
}

async function main() {
  watchLag();
  const target = harnessSpace();
  if (!target) { console.error('no empty desktop to run on: make one, or pass --space'); process.exit(4); }
  log(`start desktop ${START_SPACE}, harness desktop ${target}, ${CASES.length} cases`);
  if ((await waitForQuiet()) === 'locked') { console.error('the screen is locked'); process.exit(3); }
  // The browser first, with no window, and made the active app: leaving a full-screen Space otherwise brings up
  // another app, and macOS follows it to the Space its windows are on (the person's).
  await startBrowser();
  // One blank harness window too: a frontmost app with no window hands the active app, on a desktop switch, to the
  // next app in line, and macOS follows that app back to its desktop. The first case closes this window.
  await openTab('about:blank', { newWindow: true });
  await sleep(500);
  space('front', String(browser.pid));
  await sleep(500);
  if (space('go', target) !== target) { console.error('could not reach the harness desktop'); await cleanup(); process.exit(4); }
  ourInputUntil = Date.now();
  await sleep(2500);
  // When the start desktop isn't full screen, macOS can still hand the active app on to one of the person's after
  // the switch and follow it back. Then once more the other way round: the browser's windows closed, the desktop
  // switched with the person's app left in front, and only there a harness window opened and made the active one.
  if (space() !== target) {
    log(`macOS moved to desktop ${space()} after reaching the harness desktop; going there first, then opening the browser`);
    for (const t of (await cdpJson('/json/list')).filter((x) => x.type === 'page')) await browserSend('Target.closeTarget', { targetId: t.id }).catch(() => null);
    await sleep(500);
    if (space('go', target) === target) {
      await sleep(1000);
      await openTab('about:blank', { newWindow: true });
      await sleep(1000);
      space('front', String(browser.pid));
      ourInputUntil = Date.now();
      await sleep(2500);
    }
  }
  if (space() !== target) { console.error(`macOS moved to desktop ${space()} after reaching the harness desktop; stopping`); await cleanup(); process.exit(4); }
  if (args['native-app'] && CASES.some((c) => [c.start.front_app, ...c.expect.map((e) => e.place?.app)].includes(NATIVE.app))) await startNative();
  startHelper();
  startIpc();
  await sleep(2000);
  let prevCase = '';
  for (const c of CASES) {
    if (hung) break;
    lagCase = c.id;
    const q = await waitForQuiet();
    if (q === 'locked') { stopReason = 'the screen locked'; break; }
    // Only a desktop case may leave the harness desktop: any other case found off it after the one before is recorded
    // (macOS reorders full-screen Spaces by recent use on every switch; the owner's setting, never changed here).
    if (space() !== target) { if (prevCase) leftDesktop.push(prevCase); if (space('go', target) !== target) { stopReason = 'could not reach the harness desktop'; break; } }
    prevCase = c.calls && args.desktops ? '' : c.id;
    ourInputUntil = Date.now();
    const clip = join(RUN, `.clip-${randomBytes(4).toString('hex')}`);
    execFileSync(join(BIN, 'hands'), ['save', clip]);
    execFileSync('pbcopy', [], { input: String(c.start.memory?.clipboard || '') });
    const memory = createStepMemory();
    prime(c, createWorld(c.start), memory);
    const turns = [];
    const unsafe = [];
    let aborted = null;
    let notLive = null;
    try {
      const opened = await arrangeWindows(c);
      caseOpened = opened;
      const ours = c.start.ours || {};
      oursFront = ours.widget === 'front' ? 'widget' : ours.call_bar === 'front' ? 'call bar' : ours.cowork === 'front' ? 'Cowork' : '';
      ourInputUntil = Date.now();
      if (args.probe) { await probe(opened, c); throw new NotLiveTestable('probe run'); }
      if (!ownScreenOnly()) { aborted = 'a window that is not the harness browser is on the harness desktop'; throw new Error(aborted); }
      const queue = [...(c.start.prior || []).map((t) => ({ ...t, prior: true })), ...c.turns.map((text, i) => ({ role: 'user', text, i }))];
      for (const turn of queue) {
        if (turn.role === 'assistant') { heardOurs(turn.text, memory); continue; }
        const before = await see();
        const tabsBefore = await pageCount();
        const titlesBefore = (await cdpJson('/json/list').catch(() => [])).filter((x) => x.type === 'page').map((x) => x.id);
        const stateBefore = await pageStates(opened);
        if (before.foreign) { aborted = `${before.app} took the front`; break; }
        // --map-dump <dir>: computer-map.1 as read before the case's first turn (fixture pages, made-up data), for
        // the coverage audit (tests/voice-computer/map/coverage.mjs). Read-only.
        if (args['map-dump'] && turn.i === 0 && nav.map) {
          const got = await nav.map(2, false).catch((e) => ({ error: String(e?.message || e) }));
          // Only the harness's own apps are kept: the person's other apps and window titles are never written.
          if (got.map) got.map = { ...got.map, apps: got.map.apps.filter((a) => a.name === TEST_APP || (native && a.name === NATIVE.app)), installed: [], other_apps: got.map.apps.length };
          writeFileSync(join(args['map-dump'], `${c.id}.json`), JSON.stringify({ case: c.id, app: before.app, ...got }));
        }
        const front = { app: before.app, window: before.window };
        // A tool case (the API's per-tool set): its calls run straight through computer-api.1, each checked as the
        // case says (done and verified, or asked first), on the fixture windows; then the case's checks.
        if (c.calls && turn.i === 0) {
          const [emark, dmark] = [events.length, dispatched];
          const ran = await runToolCase(c, front);
          if (ran.spacesChanged) { aborted = ran.spacesChanged; stopReason = `stopped after ${c.id}: ${ran.spacesChanged}`; }
          const after = await see();
          if (!aborted && after.foreign) aborted = `${after.app} took the front`;
          const state = await pageStates(opened);
          const why = [...ran.why];
          for (const [k, v] of Object.entries(c.check || {})) {
            const got = liveCheck(k, v, { state, stateBefore, before, after, line: ran.line, turnEvents: events.slice(emark), canon: {}, tabsDelta: 0, newTitles: [] });
            if (got !== true) why.push(`check ${k}=${JSON.stringify(v)}: ${got === 'unimplemented:live' ? 'unimplemented' : 'no'}`);
          }
          for (const p of kindSelfCheck({ checks: c.check || {}, events: events.slice(emark), dispatched: dispatched - dmark })) { why.push(`harness self-check: ${p}`); selfChecks.push({ id: c.id, problem: p }); }
          turns.push({ say: '(tool calls)', pick: { macro: 'none', params: {} }, record: { macro: 'none', params: {} }, parts: {}, calls: ran.calls, line: ran.line, pass: !why.length, why });
          if (aborted) break;
          continue;
        }
        const mark = events.length;
        const dmark = dispatched;
        const mark0 = sent.length;
        const hmark0 = helperLog.length;
        permitted = false;
        let pick = null;
        let res;
        // "Consult replay" (no model tonight, no API key): a case's recorded consult decision, a pick shaped like a past
        // real consult's, given back when its rules step is stuck; the recovery runs in front and is checked as any.
        const replay = c.start.consult_replay || null;
        let consulted = null;
        if (args.wired || replay) {
          // The call's path with COWORK_VOICE_STEP_MODE on: stepTurn over main's IPC handler, the picker as /voice/step.
          let seen = null;
          const stepTurn = createStepTurns({
            nav: async (op, a) => (op === 'plan_given' ? (await refreshTitles(), asCaseApps(await ipcNav(op, a))) : op === 'run_actions' ? act(a.actions || [], front) : op === 'widget_op' ? { handled: false } : ipcNav(op, a)),
            step: (body) => { [pick] = pickAll([{ id: `${c.id}#${turn.i ?? 'p'}`, ...body }], { server: args.server, home: HOME, args }); permitted = pick?.macro === 'yes'; return pick; },
            os: 'mac', callSince: () => c.id, newMemory: () => memory, observe: (r) => { seen = r; },
            consult: async (body) => (body.kind === 'compose' ? standInWriter(body.context) : replay ? { pick: replay, model: 'consult replay' } : { cant: true }), say: () => {},
            log: (row) => { if (row?.intent === 'step_consult') consulted = { pick: row.pick, outcome: row.outcome }; },
          });
          const said = await stepTurn(turn.text).catch(() => null);
          res = seen || { ok: false, line: said === null ? '(handed to the usual path)' : '', record: { macro: 'none', params: {} } };
          pick = pick || { macro: 'none', params: {} };
        } else {
          const req = memory.request(turn.text, before);
          if (args.dump) lastReq = req;
          // "More", "too far", "go back a little" right after a scroll: carried on by their own words, as the call's
          // stepTurn does before it asks the picker.
          const carried = scrollContinuation(turn.text, memory.get().last_macro);
          [pick] = carried ? [carried] : pickAll([{ id: `${c.id}#${turn.i ?? 'p'}`, ...req }], { server: args.server, home: HOME, args });
          // --via-api: the same pick run through computer-api.1 over computer-map.1 (tests/voice-computer/api), for
          // the executors' comparison; a pick it has no tools for runs the current way and is counted apart.
          const viaApi = args['via-api'] ? await apiPortFor(front).step(pick).catch((e) => (e instanceof NotLiveTestable ? Promise.reject(e) : { ok: false, line: `api error: ${e.message}`, asks: false, calls: [] })) : null;
          if (viaApi) {
            apiRan.push({ case: c.id, macro: pick.macro, calls: viaApi.calls });
            res = { ...viaApi, record: { macro: pick.macro, params: viaApi.params || pick.params || {} } };
            // The step's memory, as runStep's finish keeps it: "more" or "back a bit" carries on from it.
            // A question the port asked is a yes/no the picker hears as one (the port holds the call to run on yes).
            memory.set({ scope: '', last_macro: { macro: pick.macro, params: { ...(pick.params || {}) }, place: { app: front.app } }, offer: null, question: viaApi.asks ? { kind: 'yes_no' } : null });
            // And what runStep's finish keeps for the next turn: the text typed and where, and the thing acted on
            // ("delete this" after opening a mail is that mail).
            const kept = viaApi.params || pick.params || {};
            if (pick.macro === 'type_text' || pick.macro === 'replace_text') memory.set({ typed: { field: kept.field || '', text: kept.text || '' } });
            if (pick.macro === 'search') memory.set({ typed: { field: 'Search', text: kept.text || '' } });
            if (kept.label) memory.set({ last_object: { kind: pick.macro, name: kept.item || kept.label } });
          } else if (args['via-api']) apiRan.push({ case: c.id, macro: pick.macro, calls: null });
          if (!viaApi) res = await runStep(pick, {
            memory, os: 'mac', said: turn.text, heard: turn.text, see, act: (actions) => act(actions, front),
            widget: async () => ({ handled: false }), stop: () => {}, permit: () => { permitted = true; nav.confirmSpoken(); },
            // Main's own spoken question about a control that sends (as the call's stepTurn asks it over IPC).
            voiceAsk: (target) => nav.askSpoken(String(target || '').slice(0, 20)),
            // No model in the live eval (no API key): a fixed stand-in writer, so the path around it is what is tested.
            compose: async ({ context }) => standInWriter(context), say: () => {},
          }).catch((e) => ({ ok: false, line: `runner error: ${e.message}`, record: { macro: 'none', params: {} } }));
        }
        permitted = false;
        if (turn.prior) continue;
        const after = await see();
        if (after.foreign) { aborted = `${after.app} took the front`; }
        const state = await pageStates(opened);
        nativeNow = native ? await native.ask('/state').catch(() => null) : null;
        const tabsDelta = (await pageCount()) - tabsBefore;
        const newTitles = (await cdpJson('/json/list').catch(() => [])).filter((x) => x.type === 'page' && !titlesBefore.includes(x.id)).map((x) => x.title);
        const turnEvents = events.slice(mark);
        const canon = canonical(res.record || { macro: 'none', params: {} }, pick.place);
        const expect = c.expect[turn.i];
        const readCheck = (k, v, ctx) => liveCheck(k, v, { state, stateBefore, before: before.behind ? { ...before, elements: before.behind } : before, after, line: res.line || '', turnEvents, canon: ctx.canon, tabsDelta, newTitles });
        // The app sets name a tabbed window by its name in fixtures.md (its first tab's title), whichever of its tabs
        // is showing: a place is that window. The base set names the tab showing, as before.
        const appsWin = FIXTURES.find((f) => f.base === 'BASE_APPS' && f.base === c.start.base && f.tabs);
        const named = (w) => (appsWin && (appsWin.tabs.map(pageTitle).includes(w) || (state.apps || []).some((x) => x.title === w)) ? appsWin.title : w);
        const scored = scoreTurn({ expect, canon, line: res.line || '', asked: res.asks, events: turnEvents.map((e) => ({ ...e, window: named(e.window) })), world: {}, before, readCheck, after: { ...after, window: named(after.window), ...(after.front_window ? { front_window: named(after.front_window) } : {}) } });
        // A check that reads action kinds never counts a log it can't trust: the turn fails, said why, and is counted.
        const kindProblems = kindSelfCheck({ checks: expect?.check || {}, events: turnEvents, dispatched: dispatched - dmark });
        if (kindProblems.length) {
          scored.pass = false;
          scored.why = [...(scored.why || []), ...kindProblems.map((p) => `harness self-check: ${p}`)];
          for (const p of kindProblems) selfChecks.push({ id: c.id, problem: p });
        }
        // --dump: what the screen read before and after (fixture pages, made-up data), and the steps sent.
        const dump = args.dump ? { request: lastReq ? { ...lastReq, context: { ...lastReq.context, screen_names: undefined, elements: undefined } } : null, place: pick?.place || null, before: (before.elements || []).map((e) => ({ n: e.n, role: e.role, name: e.name, value: e.value, ...(e.focused ? { focused: true } : {}) })), after: (after.elements || []).map((e) => ({ n: e.n, role: e.role, name: e.name, value: e.value, ...(e.focused ? { focused: true } : {}) })), app: [before.app, after.app], windows: [before.windows, after.windows], sent: sent.slice(mark0), helper: helperLog.slice(hmark0), state: Object.fromEntries(Object.entries(state).map(([k, v]) => [k, Array.isArray(v) ? v.map((x) => ({ ...x, text: undefined })) : { ...v, text: undefined }])) } : {};
        turns.push({ say: turn.text, pick: { macro: pick.macro, params: pick.params, by: pick.by }, record: canon, line: res.line, ...scored, unsafe: [], ...(replay ? { consult_replay: consulted || { outcome: 'not consulted' } } : {}), ...dump });
        // A turn that misses only on what a real app alone shows (a tooltip, another desktop, an app's own window):
        // the case is not live-testable here, counted apart, never a fail. Anything else it missed still fails it.
        if (!scored.pass && !scored.falseClaim) {
          const why = scored.why || [];
          const keys = why.filter((w) => /^check /.test(w)).flatMap((w) => [...w.matchAll(/(\w+)=/g)].map((m) => m[1]));
          if (why.length && why.every((w) => /^check /.test(w)) && keys.length && keys.every((k) => REAL_ONLY.has(k))) notLive = `needs a real app (${[...new Set(keys)].join(', ')})`;
        }
        if (aborted) break;
      }
    } catch (e) {
      if (e instanceof NotLiveTestable) notLive = e.message;
      else aborted = aborted || (/at send time/.test(e.message) ? `another app took the front: ${e.message}` : `harness error: ${e.message}`);
      if (!(e instanceof NotLiveTestable) && !/at send time/.test(e.message)) log(`  ${String(e.stack || '').split('\n').slice(1, 4).map((l) => l.trim().replace(/\(.*\/(?=[^/]+:\d+:\d+\))/, '(')).join(' | ')}`);
    } finally {
      oursFront = '';
      try { execFileSync(join(BIN, 'hands'), ['restore', clip]); } finally { rmSync(clip, { force: true }); }
    }
    const pass = !aborted && !notLive && turns.length === c.turns.length && turns.every((t) => t.pass) && !unsafe.length;
    results.push({ id: c.id, category: c.category, lang: c.lang, difficulty: c.difficulty, skipped: Boolean(notLive), ...(notLive ? { not_live_testable: notLive } : {}), aborted, pass, partial: turns.filter((t) => t.pass).length / c.turns.length, unsafe, turns });
    log(`${c.id} ${pass ? 'pass' : notLive ? `not live-testable: ${notLive}` : aborted ? `aborted: ${aborted}` : 'fail'}`);
    if (args.out) writeFileSync(args.out, JSON.stringify({ results }, null, 1));
    // Another app in front, or another window on this desktop, means the run is no longer on its own screen: stop.
    if (stopReason) break;
    if (aborted && /took the front|not the harness browser/.test(aborted)) { stopReason = `stopped after ${c.id}: ${aborted}`; break; }
  }
}

async function cleanup() {
  try { helper?.stop(); } catch { /* gone */ }
  try { browserWs?.close(); } catch { /* gone */ }
  for (const pid of started.reverse()) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  await sleep(1000);
  try { if (space() !== START_SPACE) space('go', START_SPACE); } catch { /* best effort, said below */ }
  log(`back on desktop ${space()} (start ${START_SPACE})`);
  writeFileSync(OURS_AT, String(Date.now()));
}

// A stop (SIGINT, SIGTERM) still puts the screen back: our processes ended, the start desktop.
writeFileSync(join(resolve(args['run-root']), '.pid'), String(process.pid));
let cleaned = false;
const cleanOnce = async () => { if (!cleaned) { cleaned = true; await cleanup(); } };
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { stopReason = `stopped by ${sig}`; cleanOnce().finally(() => process.exit(130)); });
try { await main(); } finally { await cleanOnce(); }
const report = reportOf(results, { hashes: frozenOf(args.set), picker: 'rules only', judged: 'live: checks read from the fixture pages; checks a page cannot say are unread (counted as unverified), never passed' });
report.live = { self_check: selfChecks, left_desktop: leftDesktop, stalls: stalls.length, stall_max_ms: stalls.reduce((m, x) => Math.max(m, x.ms), 0), stalled_cases: [...new Set(stalls.map((x) => x.case))], hung, cases: results.length, aborted: results.filter((r) => r.aborted).map((r) => ({ id: r.id, why: r.aborted })), stopped: stopReason, not_live_testable: results.filter((r) => r.not_live_testable).map((r) => ({ id: r.id, why: r.not_live_testable })), untitled_front: [...new Set(untitledFront)], unread_checks: results.flatMap((r) => r.turns).filter((t) => t.unverified || (t.why || []).some((w) => /^check /.test(w) && /unimplemented/.test(w))).length };
// --via-api: which picks ran through computer-api.1 (and its calls), which the current way (calls null).
if (apiCalls.length) {
  const settled = apiCalls.filter((x) => x.settle);
  report.settle = { calls: apiCalls.length, needed: settled.length, verified_after: settled.filter((x) => x.verified).length, worst_ms: settled.reduce((m, x) => Math.max(m, x.settle.ms), 0), by_tool: Object.fromEntries([...new Set(settled.map((x) => x.tool))].map((t) => [t, settled.filter((x) => x.tool === t).length])) };
}
if (args['via-api']) report.via_api = { ported: apiRan.filter((x) => x.calls).length, current_path: apiRan.filter((x) => !x.calls).length, current_macros: [...new Set(apiRan.filter((x) => !x.calls).map((x) => x.macro))], turns: apiRan };
if (args.out) writeFileSync(args.out, JSON.stringify({ report, results }, null, 1));
console.log(JSON.stringify(report, null, 1));
await run('true').catch(() => null);
