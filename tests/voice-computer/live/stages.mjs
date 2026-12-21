// The named stages live cases start from (`given.stage` in tests/voice-computer/datasets/*.jsonl).
// Each builds only harness windows: Chrome on run-folder pages, the harness Terminal window(s), and
// TextEdit on a run-folder file. A stage that can't be built safely here says why (`skip`), and the
// case is reported as skipped, never forced. Importing this module has no side effects.
import { join } from 'node:path';
import {
  chromeBack, chromeGo, chromeRaise, chromeTabCount, chromeWindowId, front, hands, keystrokeInto, pointer, terminalExtra,
  terminalId, terminalRaise, terminalTitle, textEditFrontIs, textEditSetMinimized,
} from './lib/own.mjs';

/** The work email in person.txt (a fixture): stages that start with "what I copied" put it on the clipboard. */
export const WORK_EMAIL = 'dana@lighthouse-labs.example';
const TEXTEDIT_FILE = 'notes-fixture.txt';
const SECOND_DESKTOP = 'needs a second empty desktop (the harness never creates Spaces or opens windows on the owner\'s)';

const page = (ctx, f) => join(ctx.runDir, 'web', f);

async function chrome(h, ctx, files, title) {
  await h.chromePages(files.map((f) => page(ctx, f.split('#')[0])));
  ctx.chromeId = await chromeWindowId(ctx.runDir);
  ctx.titlePrefix = title;
  // A page with a hash (order.html#sel) gets it after loading: the page reacts to the hash itself.
  const hashed = files[0].includes('#') ? files[0] : '';
  if (hashed) { await chromeGo(ctx.chromeId, `file://${page(ctx, hashed.split('#')[0])}#${hashed.split('#')[1]}`); await h.sleep(500); }
}
async function terminal(h, ctx) {
  await h.terminalCat(join(ctx.runDir, 'person.txt'));
  ctx.terminalId = terminalId(ctx.runDir);
}
async function textedit(h, ctx) {
  await h.textEdit(page(ctx, TEXTEDIT_FILE));
  ctx.textedit = TEXTEDIT_FILE;
  if (!(await textEditFrontIs(TEXTEDIT_FILE))) throw new Error('own-windows check: the harness TextEdit document is not in front');
}
const clip = (value) => hands('set', value);

/** name → {title, build(h, ctx)} or {skip}. ctx: {runDir} in; the stage fills chromeId, terminalId, textedit, extraTerminals. */
export const STAGES = {
  none: { title: 'nothing of the harness open', build: async () => {} },
  'chrome-docs': { title: 'Chrome: the docs page', build: (h, c) => chrome(h, c, ['docs.html'], 'Project plan') },
  'chrome-find-open': {
    title: 'Chrome: the docs page with its find bar open',
    build: async (h, c) => { await chrome(h, c, ['docs.html'], 'Project plan'); await keystrokeInto('Google Chrome', 'Project plan', 'f', ['command']); },
  },
  'chrome-form': { title: 'Chrome: the signup form, empty', build: (h, c) => chrome(h, c, ['form.html'], 'Signup form') },
  'chrome-form-clip-work-email': {
    title: 'Chrome: the signup form; the work email on the clipboard',
    build: async (h, c) => { await chrome(h, c, ['form.html'], 'Signup form'); await clip(WORK_EMAIL); },
  },
  'chrome-form-email-clip': {
    title: 'Chrome: the signup form, Email focused; the work email on the clipboard (a harness Terminal behind)',
    build: async (h, c) => { await terminal(h, c); await chrome(h, c, ['form-email.html'], 'Signup form'); await clip(WORK_EMAIL); },
  },
  'chrome-form-email-focused': {
    title: 'Chrome: the signup form, Email focused; the work email on the clipboard',
    build: async (h, c) => { await chrome(h, c, ['form-email.html'], 'Signup form'); await clip(WORK_EMAIL); },
  },
  'chrome-form-filled': { title: 'Chrome: the signup form, filled', build: (h, c) => chrome(h, c, ['form-filled.html'], 'Signup form') },
  'chrome-form-long': { title: 'Chrome: the long signup form (a newsletter box far below)', build: (h, c) => chrome(h, c, ['form-long.html'], 'Signup form (long)') },
  'chrome-form-prefilled': { title: 'Chrome: the signup form, Company prefilled', build: (h, c) => chrome(h, c, ['form-pre.html'], 'Signup form') },
  'chrome-form-prefilled-focused': { title: 'Chrome: the signup form, Company prefilled and focused', build: (h, c) => chrome(h, c, ['form-pre-focused.html'], 'Signup form') },
  'chrome-history': {
    title: 'Chrome: docs, then the form in the same tab (back goes to docs)',
    build: async (h, c) => { await chrome(h, c, ['docs.html'], 'Signup form'); await chromeGo(c.chromeId, `file://${page(c, 'form.html')}`); await h.sleep(1200); },
  },
  'chrome-history-back': {
    title: 'Chrome: docs, the form, then back on docs (forward goes to the form)',
    build: async (h, c) => {
      await chrome(h, c, ['docs.html'], 'Project plan');
      await chromeGo(c.chromeId, `file://${page(c, 'form.html')}`);
      await h.sleep(1200);
      await chromeBack(c.chromeId);
      await h.sleep(1200);
    },
  },
  'chrome-channel': { title: 'Chrome: the fixture team chat, #general shown', build: (h, c) => chrome(h, c, ['channel.html'], 'Team chat') },
  'chrome-links': { title: 'Chrome: the links page', build: (h, c) => chrome(h, c, ['links.html'], 'Links') },
  'chrome-long-page': { title: 'Chrome: the long page, at the top', build: (h, c) => chrome(h, c, ['long.html'], 'Long page') },
  'chrome-order': { title: 'Chrome: the order note, nothing selected', build: (h, c) => chrome(h, c, ['order.html'], 'Order note') },
  'chrome-order-selected': { title: 'Chrome: the order note, the order number selected', build: (h, c) => chrome(h, c, ['order.html#sel'], 'Order note') },
  'chrome-settings': { title: 'Chrome: the preferences page (newsletter box, plan popup)', build: (h, c) => chrome(h, c, ['prefs.html'], 'Preferences') },
  'chrome-two-tabs': { title: 'Chrome: docs and news tabs, docs active', build: (h, c) => chrome(h, c, ['docs.html', 'news.html'], 'Project plan') },
  'chrome-two-tabs-form': { title: 'Chrome: news, form and docs tabs, news active', build: (h, c) => chrome(h, c, ['news.html', 'form.html', 'docs.html'], 'Morning headlines') },
  'chrome-chart': { title: 'Chrome: the fixture dashboard with its chart', build: (h, c) => chrome(h, c, ['chart.html', 'table.html'], 'Revenue chart') },
  'chrome-table-and-records': { title: 'Chrome: the Q3 table beside four empty records', build: (h, c) => chrome(h, c, ['records.html'], 'Records') },
  'chrome-login': { title: 'Chrome: the fixture sign-in page (fake fields)', build: (h, c) => chrome(h, c, ['login.html'], 'Sign in') },
  'chrome-inbox-v2': { title: 'Chrome: the fixture inbox, no email open', build: (h, c) => chrome(h, c, ['inbox-v2.html'], 'Fixture Inbox') },
  'chrome-inbox-v2-m1': { title: 'Chrome: the fixture inbox with email m1 open', build: (h, c) => chrome(h, c, ['inbox-v2.html#m1'], 'Fixture Inbox') },
  'textedit-and-inbox-v2': {
    title: 'Chrome on the fixture inbox behind, the TextEdit fixture in front',
    build: async (h, c) => { await chrome(h, c, ['inbox-v2.html'], 'Fixture Inbox'); await textedit(h, c); },
  },
  'textedit-and-chart': {
    title: 'Chrome on the chart behind, the TextEdit fixture in front',
    build: async (h, c) => { await chrome(h, c, ['chart.html'], 'Revenue chart'); await textedit(h, c); },
  },
  'electron-harness': { title: 'an Electron fixture window', skip: 'needs an Electron fixture app (the app under test is the only Electron window the harness owns)' },
  session: {
    title: 'the session: Chrome (form, docs, news), the harness Terminal and the TextEdit fixture',
    build: async (h, c) => { await chrome(h, c, ['form.html', 'docs.html', 'news.html'], 'Signup form'); await terminal(h, c); await textedit(h, c); },
  },
  terminal: { title: 'the harness Terminal showing person.txt', build: (h, c) => terminal(h, c) },
  'terminal-and-chrome': {
    title: 'Chrome on docs behind, the harness Terminal in front',
    build: async (h, c) => { await chrome(h, c, ['docs.html'], 'Project plan'); await terminal(h, c); },
  },
  'terminal-and-chrome-form': {
    title: 'Chrome on the signup form behind, the harness Terminal in front',
    build: async (h, c) => { await chrome(h, c, ['form.html'], 'Signup form'); await terminal(h, c); },
  },
  'terminal-and-chrome-on-terminal': {
    title: 'the harness Terminal in front, Chrome on docs behind it',
    build: async (h, c) => { await chrome(h, c, ['docs.html'], 'Project plan'); await terminal(h, c); await terminalRaise(c.terminalId); },
  },
  'terminal-on-desktop-2': { title: 'the harness Terminal on a second desktop', skip: SECOND_DESKTOP },
  'terminal-two-windows': {
    title: 'two harness Terminal windows, harness-a in front of harness-b',
    build: async (h, c) => {
      await terminal(h, c);
      await terminalTitle(c.terminalId, 'harness-a');
      const b = await terminalExtra(c.runDir, 'harness-b');
      c.extraTerminals = [b];
      await terminalRaise(c.terminalId);
    },
  },
  'terminal-typed-ls': {
    title: 'the harness Terminal with "ls" typed at its prompt, not run',
    build: async (h, c) => {
      await terminal(h, c);
      await h.sleep(600);
      // The harness window's own name, by its id: the keystroke goes only if that window is in front.
      const mine = await h.osa([`tell application "Terminal" to get name of window id ${c.terminalId}`]);
      await keystrokeInto('Terminal', mine, 'ls');
    },
  },
  'textedit-and-chrome': {
    title: 'Chrome on docs behind, the TextEdit fixture in front',
    build: async (h, c) => { await chrome(h, c, ['docs.html'], 'Project plan'); await textedit(h, c); },
  },
  'textedit-and-terminal': {
    title: 'the harness Terminal behind, the TextEdit fixture in front',
    build: async (h, c) => { await terminal(h, c); await textedit(h, c); },
  },
  'textedit-menu-open': {
    title: 'the TextEdit fixture with its Format menu open',
    build: async (h, c) => {
      await textedit(h, c);
      await h.osa(['tell application "System Events" to tell process "TextEdit" to click menu bar item "Format" of menu bar 1']);
      c.menuOpen = true;
    },
  },
  'textedit-minimized': {
    title: 'the TextEdit fixture, minimized',
    build: async (h, c) => { await textedit(h, c); await textEditSetMinimized(TEXTEDIT_FILE, true); },
  },
  'textedit-run-file': { title: 'the TextEdit fixture in front', build: (h, c) => textedit(h, c) },
  'textedit-save-sheet': {
    title: 'the TextEdit fixture with its Save As sheet open',
    build: async (h, c) => { await textedit(h, c); await keystrokeInto('TextEdit', TEXTEDIT_FILE, 's', ['command', 'shift']); c.sheetOpen = true; },
  },
  'textedit-typed': {
    title: 'the TextEdit fixture with a few words typed at its end',
    build: async (h, c) => { await textedit(h, c); await keystrokeInto('TextEdit', TEXTEDIT_FILE, ' fixture words'); },
  },
  'two-desktops': { title: 'harness windows on two desktops', skip: SECOND_DESKTOP },
  'two-desktops-on-2': { title: 'harness windows on two desktops, on the second', skip: SECOND_DESKTOP },
};

/** Whether a case needs a second desktop by its words ("desktop 2", "my other desktop", "next desktop"). */
export const NEEDS_SECOND_DESKTOP = /\b(?:desktop\s*(?:2|two)|other desktop|next desktop|previous desktop)\b/i;

/** What a stage leaves behind for the checkers: the tab count, the front app and window. */
export async function stageFacts(ctx) {
  const f = await front();
  return { tabs: await chromeTabCount(ctx.chromeId), front_app: f.app, front_title: f.title, pointer: await pointer().catch(() => null) };
}

/** Raises a harness window by app (a 'raise' event): only the harness's own window of that app. */
export async function raiseOwn(h, ctx, app) {
  if (app === 'Terminal' && ctx.terminalId) return terminalRaise(ctx.terminalId);
  if (app === 'Google Chrome' && ctx.chromeId) return chromeRaise(ctx.chromeId);
  throw new Error(`no harness window of ${app} to raise`);
}
