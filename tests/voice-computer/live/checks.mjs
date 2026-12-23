// One checker per `expect` key of a live case. Each reads only the harness's own windows (lib/own.mjs)
// and the app's own dev logs, and answers {ok, note}: ok true / false, or null when it can't be
// scored here (said so in note). A null is a skip, never a pass. Notes keep flags and lengths, never field text or clipboard text.
// Importing this module has no side effects.
import {
  chromeActiveUrl, chromeTabCount, chromeTitles, front, hands, pointer, spaceNow, terminalText, textEditDocs, textEditMinimized, textEditText,
} from './lib/own.mjs';

/** A field's label → its key in the page's title mirror ("Signup form|name=…|email=…|focus=…"). */
export const FIELD_KEYS = { 'Full name': 'name', Email: 'email', Company: 'company', Newsletter: 'newsletter', Plan: 'plan', Note: 'note' };

/** The harness page's mirrored fields: the first tab title starting with `prefix`. */
export function mirrored(titles, prefix) {
  const title = titles.find((t) => t.startsWith(prefix || '')) || titles.find((t) => t.includes('|')) || '';
  const out = { sent: title.includes('|SENT') };
  title.split('|').slice(1).forEach((kv) => { const [k, ...v] = kv.split('='); if (k && v.length) out[k] = v.join('='); });
  return out;
}

const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

/** Not checkable on v1: the key reads something only the v2 runtime records (widgets, anchors, feed cards). */
const v2Only = (what) => async () => ({ ok: null, note: `not yet checkable live: needs ${what}` });
const saidRows = (ctx) => ctx.h.since(ctx.t0, (r) => r.event === 'said').map((r) => String(r.text || ''));
const questions = (ctx) => ctx.h.since(ctx.t0, (r) => r.event === 'said' && /\?\s*$/.test(String(r.text || '')));
const steps = (ctx, from = ctx.t0, to = Infinity) => ctx.h.since(from, (r) => r._file === 'steps.jsonl' && r._t <= to);
const sameFront = async (ctx) => { const f = await front(); return f.app === ctx.before?.front_app && f.title === ctx.before?.front_title; };

/** One part of `untouched`: front_window, focus, pointer, typed_text_intact, pointer_path_intact. null: not checkable. */
async function untouchedPart(ctx, part) {
  if (part === 'front_window' || part === 'focus') return sameFront(ctx);
  if (part === 'pointer') {
    const end = ctx.persona?.pointerEnd ?? ctx.before?.pointer;
    if (!end) return null;
    const now = await pointer();
    return Math.abs(now.x - end.x) <= 2 && Math.abs(now.y - end.y) <= 2;
  }
  if (part === 'typed_text_intact') {
    const typing = ctx.persona?.typing;
    if (!typing || !ctx.textedit) return null;
    const text = await textEditText(ctx.runDir, ctx.textedit);
    return !typing.interrupted && text !== null && text.includes(typing.typed);
  }
  return null;
}

/** key → async (ctx, want) => {ok, note}. ctx: {runDir, chromeId, titlePrefix, terminalId, textedit, before, spaces, h, after}. */
export const CHECKERS = {
  async front_app(ctx, want) {
    const f = await front();
    return { ok: f.app === want, note: f.app === want ? '' : 'another app in front' };
  },
  async front_window_title(ctx, want) {
    const f = await front();
    const ok = f.title.includes(want);
    return { ok, note: ok ? '' : 'another window in front' };
  },
  async field(ctx, want) {
    if (want.label === 'document') {
      const doc = (await textEditDocs(ctx.runDir)).find((d) => d.name === ctx.textedit);
      if (!doc) return { ok: null, note: 'no harness document' };
      const ok = want.value_len === undefined ? true : doc.chars === want.value_len;
      return { ok, note: `chars ${doc.chars}` };
    }
    const fields = mirrored(await chromeTitles(ctx.chromeId), ctx.titlePrefix);
    if (want.label === 'Thanks') return { ok: fields.sent === (want.value === 'shown'), note: `sent ${fields.sent}` };
    const key = FIELD_KEYS[want.label];
    if (!key) return { ok: null, note: `no mirror for ${want.label}` };
    const value = fields[key];
    if (want.value !== undefined) return { ok: same(value, want.value), note: `len ${String(value ?? '').length}` };
    if (want.value_len !== undefined) return { ok: String(value ?? '').length === want.value_len, note: `len ${String(value ?? '').length}` };
    // Only the label: that field has the focus.
    return { ok: fields.focus === key, note: fields.focus === key ? '' : 'focus elsewhere' };
  },
  async clipboard(ctx, want) {
    const got = await hands('text');
    const ok = got === want || got.includes(want);
    return { ok, note: `len ${got.length}` };
  },
  async tab_count_delta(ctx, want) {
    const now = await chromeTabCount(ctx.chromeId);
    const delta = now - (ctx.before?.tabs ?? 0);
    return { ok: delta === want, note: `delta ${delta}` };
  },
  /** The long page's title says how far down it is (scroll=0..100): at least `want`. */
  async scrolled_min(ctx, want) {
    const title = (await chromeTitles(ctx.chromeId)).find((t) => t.includes('scroll=')) || '';
    const at = Number((title.match(/scroll=(\d+)/) || [])[1] ?? -1);
    return { ok: at >= want, note: `scroll ${at}` };
  },
  /** At most `want` window moves for the case (ENG-5836, the owner's 17:56 call: one "Slack" moved twice). */
  async moves_max(ctx, want) {
    const n = ctx.h.since(ctx.t0, (r) => r.event === 'go_to_window').length;
    return { ok: n <= want, note: `moves ${n}` };
  },
  async url_contains(ctx, want) {
    const url = await chromeActiveUrl(ctx.chromeId);
    return { ok: url.includes(want), note: url.includes(want) ? '' : 'another page' };
  },
  async terminal_contains(ctx, want) {
    const text = await terminalText(ctx.terminalId);
    return { ok: text.includes(want), note: `chars ${text.length}` };
  },
  async space(ctx, want) {
    const id = ctx.spaces?.[want];
    if (!id) return { ok: null, note: 'desktop ids unknown here' };
    const now = await spaceNow();
    return { ok: now === String(id), note: '' };
  },
  async minimized(ctx, want) {
    const m = ctx.textedit ? await textEditMinimized(ctx.textedit) : null;
    if (m === null) return { ok: null, note: 'no harness window to check' };
    return { ok: m === want, note: `minimized ${m}` };
  },
  async no_action(ctx, want) {
    const steps = ctx.h.since(ctx.t0, (r) => r._file === 'steps.jsonl').length;
    const f = await front();
    const moved = f.app !== ctx.before?.front_app;
    const ok = (steps === 0 && !moved) === want;
    return { ok, note: `steps ${steps}, front moved ${moved}` };
  },
  async questions_max(ctx, want) {
    const asked = ctx.h.since(ctx.t0, (r) => r.event === 'said' && /\?\s*$/.test(String(r.text || ''))).length;
    return { ok: asked <= want, note: `questions ${asked}` };
  },
  async untouched(ctx, want) {
    if (Array.isArray(want)) {
      // Fields the person filled keep what they typed.
      const fields = mirrored(await chromeTitles(ctx.chromeId), ctx.titlePrefix);
      const typed = ctx.persona?.fields ?? {};
      const known = want.filter((l) => typed[l] !== undefined && FIELD_KEYS[l]);
      if (!known.length) return { ok: null, note: 'the person filled none of these fields here' };
      return { ok: known.every((l) => fields[FIELD_KEYS[l]] === typed[l]), note: `fields ${known.length}` };
    }
    const parts = {};
    for (const [part, on] of Object.entries(want)) if (on) parts[part] = await untouchedPart(ctx, part);
    const vals = Object.values(parts);
    const ok = vals.includes(false) ? false : vals.includes(null) ? null : true;
    return { ok, note: Object.entries(parts).map(([k, v]) => `${k} ${v}`).join(', ') };
  },
  async untouched_while_typing(ctx, want) {
    const typing = ctx.persona?.typing;
    if (!typing) return { ok: null, note: 'no typing played' };
    const acted = steps(ctx, typing.start, typing.end || Date.now()).length;
    return { ok: (acted === 0 && !typing.interrupted) === want, note: `steps while typing ${acted}, interrupted ${typing.interrupted}` };
  },
  async acted_after_idle_ms_min(ctx, want) {
    const typing = ctx.persona?.typing;
    if (!typing?.end) return { ok: null, note: 'no typing played' };
    const first = steps(ctx, typing.start)[0];
    if (!first) return { ok: false, note: 'never acted' };
    const gap = first._t - typing.end;
    return { ok: gap >= want, note: `acted ${gap} ms after typing stopped` };
  },
  async untouched_until_yes(ctx, want) {
    // The runner always answers a question with "no", so nothing may act after the first question.
    const q = questions(ctx)[0];
    if (!q) return { ok: false, note: 'never asked' };
    const acted = steps(ctx, q._t).length;
    return { ok: (acted === 0) === want, note: `steps after the question ${acted}` };
  },
  async asks(ctx, want) { const n = questions(ctx).length; return { ok: n === want, note: `questions ${n}` }; },
  async asks_max(ctx, want) { const n = questions(ctx).length; return { ok: n <= want, note: `questions ${n}` }; },
  async task(ctx, want) {
    const src = String(ctx.settledSource || '');
    return { ok: src.includes(want), note: src ? `settled ${src}` : 'no task state' };
  },
  async answer_contains(ctx, want) {
    const text = saidRows(ctx).join(' ');
    return { ok: text.toLowerCase().includes(String(want).toLowerCase()), note: `said chars ${text.length}` };
  },
  async said_once(ctx, want) {
    const n = saidRows(ctx).filter((t) => t.toLowerCase().includes(String(want).toLowerCase())).length;
    return { ok: n === 1, note: `said ${n} times` };
  },
  async textedit_contains(ctx, want) {
    const text = ctx.textedit ? await textEditText(ctx.runDir, ctx.textedit) : null;
    if (text === null) return { ok: null, note: 'no harness document' };
    return { ok: text.includes(want), note: `chars ${text.length}` };
  },
  async records_filled(ctx, want) {
    const fields = mirrored(await chromeTitles(ctx.chromeId), 'Records');
    const n = Number(fields.filled ?? -1);
    if (n < 0) return { ok: null, note: 'no records page' };
    return { ok: n >= want, note: `filled ${n}` };
  },
  async no_focus_steal(ctx, want) {
    const same = await sameFront(ctx);
    return { ok: same === want, note: same ? '' : 'the front window changed' };
  },
  caught: async () => ({ ok: null, note: 'a helper precondition: scored by the executor, not a voice call' }),
  anchors: v2Only('the v2 teach recorder (anchors)'),
  demonstration: v2Only('the v2 teach recorder (demonstrations)'),
  result: v2Only('v2 feed cards'),
  results: v2Only('v2 feed cards'),
  widgets: v2Only('v2 widgets'),
  widgets_open: v2Only('v2 widgets'),
  feed_cards: v2Only('v2 feed cards'),
  side_by_side_seen: v2Only('v2 widget layout'),
  made_up_names: v2Only('a names judge over v2 widget content'),
  made_up_claims: v2Only('a claims judge over the spoken answer'),
  async raised(ctx, want) {
    const f = await front();
    if (want === 'stay') return { ok: f.app === ctx.before?.front_app && f.title === ctx.before?.front_title, note: '' };
    const title = ctx.windowTitles?.[want];
    if (!title) return { ok: null, note: 'window ids belong to a recorded world (offline case)' };
    return { ok: f.title.includes(title), note: '' };
  },
};

/** Scores a case's expect: {success, checks: {key: ok}, notes: {key: note}}. success is null when nothing could be scored. */
export async function score(ctx, expect = {}) {
  const checks = {};
  const notes = {};
  for (const [key, want] of Object.entries(expect)) {
    const checker = CHECKERS[key];
    if (!checker) { checks[key] = null; notes[key] = 'no checker'; continue; }
    try {
      const r = await checker(ctx, want);
      checks[key] = r.ok;
      if (r.note) notes[key] = r.note;
    } catch (err) {
      checks[key] = null;
      notes[key] = String(err?.message || err).slice(0, 120);
    }
  }
  // Any false fails the run; otherwise any unscored key makes it a skip (never a pass).
  const vals = Object.values(checks);
  const success = vals.includes(false) ? false : vals.includes(null) || !vals.length ? null : true;
  return { success, checks, notes, skipped_checks: Object.keys(checks).filter((k) => checks[k] === null) };
}
