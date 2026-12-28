// The person's own actions in a live case (`change` events outside E2: "person types in TextEdit",
// "person clicks Email"). Each one acts only on a harness window, and only while that window is in
// front (keystrokeInto checks); a click goes to a point found by AX inside the harness window.
// Long actions (typing for 60 s, moving the pointer) run in the background and record what they did
// in ctx.persona, for the untouched / typed-text checks. Importing this module has no side effects.
import { chromePid, front, hands, keystrokeInto, pointer, textEditRaise } from './lib/own.mjs';
import { WORK_EMAIL } from './stages.mjs';

const FIXTURE_WORDS = 'the quick fixture notes go here and keep going for the harness ';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LABELS = ['Full name', 'Email', 'Company', 'Password', 'Username'];

/** Types fixture words into the harness TextEdit document for `ms`, `chars` in all; stops (and says so) if the document leaves the front. */
function typeInTextEdit(ms, chars) {
  return async (h, ctx) => {
    const p = ctx.persona;
    p.typing = { start: Date.now(), end: 0, typed: '', interrupted: false };
    const chunk = 4;
    const every = Math.max(150, Math.round(ms / Math.max(1, Math.ceil(chars / chunk))));
    let i = 0;
    while (Date.now() - p.typing.start < ms && p.typing.typed.length < chars) {
      const text = FIXTURE_WORDS.slice(i % FIXTURE_WORDS.length, (i % FIXTURE_WORDS.length) + chunk) || ' ';
      try { await keystrokeInto('TextEdit', ctx.textedit, text); } catch { p.typing.interrupted = true; break; }
      p.typing.typed += text;
      i += chunk;
      await sleep(every);
    }
    p.typing.end = Date.now();
  };
}

/** Clicks a field of the harness Chrome page (found by AX in its window), only while that window is in front. */
async function clickField(ctx, label, role = 'AXTextField') {
  const f = await front();
  if (f.app !== 'Google Chrome' || !f.title.startsWith(ctx.titlePrefix || '')) throw new Error('own-windows check: the harness page is not in front for a click');
  const out = await hands('find', await chromePid(), ctx.titlePrefix || '', label, role);
  const [x, y] = out.trim().split(' ').map(Number);
  if (!Number.isFinite(y)) throw new Error(`no ${label} in the harness page`);
  await hands('click', x, y);
  await sleep(300);
}
async function typeInPage(ctx, text, label) {
  const f = await front();
  await keystrokeInto('Google Chrome', f.title.startsWith(ctx.titlePrefix || '') ? f.title : ctx.titlePrefix, text);
  if (label) ctx.persona.fields[label] = text;
}
/** A keystroke into whichever harness window is in front (the harness page or the TextEdit fixture). */
async function intoFrontHarness(ctx, key, modifiers) {
  const f = await front();
  if (f.app === 'TextEdit' && ctx.textedit) return keystrokeInto('TextEdit', ctx.textedit, key, modifiers);
  if (f.app === 'Google Chrome' && ctx.chromeId) return keystrokeInto('Google Chrome', f.title.startsWith(ctx.titlePrefix || '') ? f.title : ctx.titlePrefix, key, modifiers);
  throw new Error('own-windows check: no harness window in front for a keystroke');
}

/** Moves the pointer in circles over the harness window for `ms`; ctx.persona.pointerEnd keeps where it stopped. */
function circles(ms) {
  return async (h, ctx) => {
    const start = await pointer();
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const a = ((Date.now() - t0) / 1000) * Math.PI;
      await hands('move', Math.round(start.x + 60 * Math.cos(a)), Math.round(start.y + 60 * Math.sin(a)));
      await sleep(60);
    }
    ctx.persona.pointerEnd = await pointer();
  };
}

/** The persona actions: [pattern, (match) => {run(h, ctx), background?}]. A change event that matches none can't be played here. */
export const PERSONA = [
  [/^person (?:starts typing|types) in TextEdit$/, () => ({ run: typeInTextEdit(15_000, 10_000), background: true })],
  [/^person types (\d+) characters over (\d+) s$/, (m) => ({ run: typeInTextEdit(Number(m[2]) * 1000, Number(m[1])), background: true })],
  [/^person types for (\d+) s(?:, then stops)?$/, (m) => ({ run: typeInTextEdit(Number(m[1]) * 1000, 100_000), background: true })],
  [/^person moves the pointer in circles$/, () => ({ run: circles(10_000), background: true })],
  [/^(?:scroll to the chart|person scrolls down)$/, () => ({ run: (h, ctx) => intoFrontHarness(ctx, 'pagedown') })],
  [/^person brings TextEdit up$/, () => ({ run: (h, ctx) => textEditRaise(ctx.textedit) })],
  [/^person presses cmd\+([cv])$/, (m) => ({ run: (h, ctx) => intoFrontHarness(ctx, m[1], ['command']) })],
  [/^person clicks link (\d+)$/, (m) => ({ run: (h, ctx) => clickField(ctx, ['first', 'second', 'third'][Number(m[1]) - 1], 'AXLink') })],
  [/^person clicks (Full name|Email|Company|Password|Username)(?: and types (.+))?$/, (m) => ({
    run: async (h, ctx) => { await clickField(ctx, m[1]); if (m[2]) await typeInPage(ctx, m[2], m[1]); },
  })],
  [/^person types (.+) in (Full name|Email|Company|Username)$/, (m) => ({ run: async (h, ctx) => { await clickField(ctx, m[2]); await typeInPage(ctx, m[1], m[2]); } })],
  [/^person types into the password field$/, () => ({ run: async (h, ctx) => { await clickField(ctx, 'Password'); await typeInPage(ctx, 'fixture-pass-41', 'Password'); } })],
  [/^person retypes Email$/, () => ({
    run: async (h, ctx) => { await clickField(ctx, 'Email'); await intoFrontHarness(ctx, 'a', ['command']); await typeInPage(ctx, WORK_EMAIL, 'Email'); },
  })],
  // Into the field that has the focus (the case pointed at it first).
  [/^person types (Dana Whitfield)$/, (m) => ({
    run: async (h, ctx) => { if (ctx.persona.pointedLabel) await clickField(ctx, ctx.persona.pointedLabel); await typeInPage(ctx, m[1], ctx.persona.pointedLabel); },
  })],
];

/** The persona action for a change event's text, or null when it can't be played here. */
export function personaAction(text = '') {
  for (const [re, make] of PERSONA) {
    const m = re.exec(text.trim());
    if (m) return make(m);
  }
  return null;
}
export const FIELD_LABELS = LABELS;
