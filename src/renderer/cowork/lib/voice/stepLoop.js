/*
 * The voice step loop (ENG-5836, contract step-loop.1), behind COWORK_VOICE_LOOP (off unless set). A request is a
 * goal, run as a loop: each turn sends the goal, the screen as it is now and every step so far with its result to the
 * server (POST /voice/next), which answers one exact next step; that step runs here through main's verified
 * primitives (run_actions), is checked against the screen read after it, and goes back with the next turn, until the
 * server says done, asks, or fails, or the budget runs out. No rules picker and no strategy on this side: what the
 * person says during a run joins the goal as a correction, and the run goes on.
 *
 * Nothing is claimed beyond a step's result: a line says what the read after it shows.
 */

import { CHAT_APPS } from './placeNames';
import { isMessageBox, isTerminal, postsMessage, riskCategory } from '../../../../shared/voice-risky-actions';

/** The budget of one run: steps and time. */
const LOOP_MOST_STEPS = 15;
const LOOP_MOST_MS = 90_000;
/** What one state may hold (the contract's limit is 300; fewer keeps each turn quick). */
const STATE_MOST_ELEMENTS = 250;
const TEXT_MOST = 80;
const HISTORY_MOST = 30;
/** Containers a scroll moves: the same kinds main sizes a scroll by. */
const SCROLL_PANES = /^(?:scrollarea|list|table|outline|grid|webarea|textarea|collection|browser)$/i;
const MIN_PANE_H = 80;
const TEXT_ROLE = /text|combo|search|area/i;
/** Rows of a list, table, outline or sidebar. */
const ROW_ROLE = /^(?:ax)?(?:row|cell|outlinerow|treeitem|listitem)$/i;

/** A spoken line as compared for repeats: lowercase words only. */
const spoken = (v) => String(v ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const clip = (v, n = TEXT_MOST) => { const s = String(v ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const lower = (v) => String(v ?? '').trim().toLowerCase();

/** A short, stable hash (FNV-1a, 32 bits) as hex. */
export function shortHash(text, len = 6) {
  let h = 0x811c9dc5;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i += 1) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0').slice(0, len);
}

/** An element's frame from main's read (centre x, y and size): [left, top, width, height] in global points. */
const frameOf = (e) => (Number.isFinite(e.x) && Number.isFinite(e.y) ? [Math.round(e.x - (e.w || 0) / 2), Math.round(e.y - (e.h || 0) / 2), Math.round(e.w || 0), Math.round(e.h || 0)] : null);
const inside = (e, f) => Number.isFinite(e.x) && Number.isFinite(e.y) && e.x >= f[0] && e.x <= f[0] + f[2] && e.y >= f[1] && e.y <= f[1] + f[3];

/**
 * The state one turn sends (step-loop.1 `state`), from main's plan_given read, and how each id maps to the read's
 * element (`ids`: id -> {n, table_id}). Ids are stable: a hash of role, label and where it sits (main's path), with
 * a #2 suffix for the same again, so a step's target from one turn still names the element in the next.
 */
export function loopState(read) {
  const stage = read?.given?.stage || {};
  const all = Array.isArray(stage.elements) ? stage.elements : [];
  const seen = new Map();
  const dialogIds = new Map();
  const dialogs = [];
  const dialogOf = (text) => {
    if (!text) return undefined;
    if (!dialogIds.has(text)) { const id = `d${dialogIds.size + 1}`; dialogIds.set(text, id); dialogs.push({ id, title: clip(text), role: 'dialog' }); }
    return dialogIds.get(text);
  };
  const rows = all.map((e) => {
    const base = `e${shortHash(`${lower(e.role)}|${lower(e.label)}|${lower(e.path)}`)}`;
    const k = (seen.get(base) || 0) + 1;
    seen.set(base, k);
    return { e, id: k > 1 ? `${base}#${k}` : base, frame: frameOf(e), dialog: dialogOf(e.dialog) };
  });
  // Scroll areas: their visible range, from the labelled elements inside them (first and last by position).
  const window = rows.length ? rows.reduce((f, r) => (r.frame ? [Math.min(f[0], r.frame[0]), Math.min(f[1], r.frame[1]), Math.max(f[2], r.frame[0] + r.frame[2]), Math.max(f[3], r.frame[1] + r.frame[3])] : f), [Infinity, Infinity, -Infinity, -Infinity]) : null;
  const panes = rows.filter((r) => SCROLL_PANES.test(r.e.role || '') && r.frame && r.frame[3] >= MIN_PANE_H && r.frame[2] > 0);
  const scrollOf = new Map();
  for (const p of panes) {
    const f = p.frame;
    // Its children: labelled elements in its columns (above and below it too: a list's rows out of view).
    const column = rows.filter((r) => r !== p && r.e.label && !SCROLL_PANES.test(r.e.role || '') && Number.isFinite(r.e.x) && r.e.x >= f[0] && r.e.x <= f[0] + f[2]).sort((a, b) => a.e.y - b.e.y);
    const shown = column.map((r, i) => (inside(r.e, f) ? i : -1)).filter((i) => i >= 0);
    if (!column.length) continue;
    scrollOf.set(p.id, { visible: shown.length ? [shown[0], shown[shown.length - 1]] : [0, -1], total: column.length, axis: 'vertical', first: shown.length ? clip(column[shown[0]].e.label) : '', last: shown.length ? clip(column[shown[shown.length - 1]].e.label) : '' });
  }
  // The sidebar: the leftmost tall pane in the window's left third; main: the largest.
  const left = window && Number.isFinite(window[0]) ? window[0] + (window[2] - window[0]) / 3 : null;
  const named = new Map();
  const sidebar = left === null ? null : panes.filter((p) => scrollOf.has(p.id) && p.frame[0] + p.frame[2] <= left + 40 && p.frame[3] >= 200).sort((a, b) => a.frame[0] - b.frame[0])[0];
  const main = panes.filter((p) => scrollOf.has(p.id) && p !== sidebar).sort((a, b) => b.frame[2] * b.frame[3] - a.frame[2] * a.frame[3])[0];
  if (sidebar) named.set(sidebar.id, 'sidebar');
  if (main) named.set(main.id, 'main');
  // Bounded: dialogs, the focused one and scroll areas first, then enabled controls, then the rest, in read order.
  const rank = (r) => (r.dialog ? 0 : r.e.focused ? 1 : scrollOf.has(r.id) ? 2 : r.e.enabled !== false && r.e.label ? 3 : 4);
  const kept = new Set(rows.map((r, i) => [rank(r), i, r]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, STATE_MOST_ELEMENTS).map((x) => x[2]));
  const ids = new Map();
  const elements = [];
  for (const r of rows) {
    if (!kept.has(r)) continue;
    ids.set(r.id, { n: r.e.n, table_id: stage.table_id || null, frame: r.frame, role: r.e.role || '', label: r.e.label || '', value: r.e.value ?? '' });
    const scroll = scrollOf.get(r.id);
    elements.push({
      id: r.id, role: r.e.role || '', label: clip(r.e.label), value: clip(r.e.value ?? ''), frame: r.frame,
      focused: Boolean(r.e.focused), enabled: r.e.enabled !== false,
      ...(r.dialog ? { dialog: r.dialog } : {}),
      ...(scroll ? { scroll: { visible: scroll.visible, total: scroll.total, axis: scroll.axis }, ...(named.has(r.id) ? { name: named.get(r.id) } : {}) } : {}),
    });
  }
  const state = {
    front_app: String(stage.app || ''), window: String(stage.window || ''),
    ...(read?.given?.screen && typeof read.given.screen === 'object' ? { screen: read.given.screen } : {}),
    elements, dialogs,
  };
  return { state, ids, scroll: scrollOf, digest: stateDigest(state) };
}

/** What a state is, in 12 hex: app, window, focus, dialogs, values and scroll ranges. */
export function stateDigest(state) {
  const els = state?.elements || [];
  return shortHash(JSON.stringify([state?.front_app, state?.window, els.find((e) => e.focused)?.id || '', (state?.dialogs || []).map((d) => d.title),
    els.filter((e) => e.value).map((e) => [e.id, e.value]), els.filter((e) => e.scroll).map((e) => [e.id, e.scroll.visible])]), 8)
    + shortHash(JSON.stringify([state?.front_app, state?.window]), 4);
}

const comboFor = (os, mac, win) => (os === 'win' ? win : mac);
const PAGES = { bit: 0.33, page: 1, top: 10, bottom: 10 };

/** The point at the middle of a frame. */
const middle = (f) => (f ? { x: Math.round(f[0] + f[2] / 2), y: Math.round(f[1] + f[3] / 2) } : null);

/**
 * The run_actions a step is, against the ids of the state it was decided on; {error} when it names nothing there.
 * Every press goes by element (main's verified press, then its pointer at the middle), a type sends only its text.
 */
export function stepActions(step, view, os = 'mac') {
  const s = step || {};
  const el = (ref) => (ref && ref.id ? view.ids.get(String(ref.id)) : null);
  const t = el(s.target);
  const byEl = (x, label) => ({ element_id: x.n, ...(x.table_id ? { table_id: x.table_id } : {}), ...(label ? { label: clip(label, 120) } : {}) });
  const need = () => ({ error: `No element ${s.target?.id || ''} on screen now.`.replace('  ', ' ') });
  switch (s.action) {
    case 'click': {
      if (t) return [{ id: 'l1', kind: 'element.press', target: byEl(t, t.label) }];
      const at = middle(s.target?.frame);
      return at ? [{ id: 'l1', kind: 'pointer.click', target: { point: at } }] : need();
    }
    case 'double_click': case 'right_click': {
      const at = middle(t?.frame || s.target?.frame);
      if (!at) return need();
      return [{ id: 'l1', kind: 'pointer.click', target: { point: at, ...(t ? { element_id: t.n } : {}) }, args: s.action === 'double_click' ? { count: 2 } : { button: 'right' } }];
    }
    case 'type': {
      const text = String(s.text ?? '');
      if (!text) return { error: 'Nothing to type.' };
      return [...(t ? [{ id: 'l0', kind: 'element.focus', target: byEl(t) }] : []), { id: 'l1', kind: 'key.type', args: { text } }];
    }
    case 'replace': {
      const text = String(s.text ?? '');
      if (!t) return need();
      return [{ id: 'l1', kind: text ? 'element.type' : 'element.clear', target: byEl(t, t.label), ...(text ? { args: { text } } : {}) }];
    }
    case 'key': {
      const keys = String(s.keys ?? '').trim().toLowerCase();
      if (!keys) return { error: 'No keys to press.' };
      return [...(t ? [{ id: 'l0', kind: 'element.focus', target: byEl(t) }] : []), { id: 'l1', kind: 'key.press', args: { combo: keys } }];
    }
    case 'scroll': {
      const area = el({ id: s.scroll_area_id }) || t;
      const at = middle(area?.frame);
      if (!at) return { error: `No scroll area ${s.scroll_area_id || ''} on screen now.`.replace('  ', ' ') };
      const direction = ['up', 'down', 'left', 'right'].includes(s.direction) ? s.direction : 'down';
      return [{ id: 'l1', kind: 'pointer.scroll', target: { point: at }, args: { direction, amount: PAGES[s.amount] ?? 1 } }];
    }
    case 'drag': {
      const from = middle(t?.frame || s.target?.frame);
      const to = middle(el(s.to)?.frame || s.to?.frame);
      return from && to ? [{ id: 'l1', kind: 'pointer.drag', target: { point: from }, args: { from, to } }] : need();
    }
    case 'open_app': return s.app ? [{ id: 'l1', kind: 'app.open', target: { app: String(s.app) }, args: { app: String(s.app) } }] : { error: 'No app named.' };
    case 'go_to_window': return s.app || s.window ? [{ id: 'l1', kind: 'window.focus', target: { app: String(s.app || view.state.front_app), ...(s.window ? { window_title: String(s.window) } : {}) } }] : { error: 'No window named.' };
    case 'browse': {
      const op = s.op || (s.url ? 'open' : '');
      if (op === 'back') return [{ id: 'l1', kind: 'key.press', args: { combo: comboFor(os, 'cmd+[', 'alt+left') } }];
      if (op === 'forward') return [{ id: 'l1', kind: 'key.press', args: { combo: comboFor(os, 'cmd+]', 'alt+right') } }];
      if (op === 'refresh') return [{ id: 'l1', kind: 'key.press', args: { combo: comboFor(os, 'cmd+r', 'ctrl+r') } }];
      if (!s.url) return { error: 'No address to open.' };
      return [{ id: 'l1', kind: 'key.press', args: { combo: comboFor(os, 'cmd+l', 'ctrl+l') } }, { id: 'l2', kind: 'key.type', args: { text: String(s.url) } }, { id: 'l3', kind: 'key.press', args: { combo: 'return' } }];
    }
    case 'wait': return [{ id: 'l1', kind: 'system.wait', args: { ms: Math.min(5000, Math.max(100, Number(s.ms) || 800)) } }];
    default: return { error: `Not a step to run: ${s.action || 'none'}.` };
  }
}

/**
 * A step that sends, posts, deletes or runs (a Send-like press, Return in a terminal, Return in a message box that
 * holds text) becomes the contract's ask, with the text it acts on and the step to run on a yes; null otherwise.
 * The server guards the same: this holds whatever a reply says.
 */
export function guardStep(step, view) {
  const s = step || {};
  if (s.action === 'click' || s.action === 'double_click') {
    const t = s.target?.id ? view.ids.get(String(s.target.id)) : null;
    const label = clip(t?.label || s.target?.label || '', 60);
    if (!label) return null;
    // Main's own table of what sends, deletes, buys or pays (src/shared/voice-risky-actions.ts): a Reply only with a
    // draft in its composer; Forward, Commit and Merge too. A target with no role is taken as a button.
    const box = (view.state.elements || []).find((e) => TEXT_ROLE.test(e.role) && e.value && (/message|reply|body|compose|chat|write/i.test(e.label) || e.focused));
    if (!riskCategory(t?.role || 'button', label, String(box?.value ?? ''))) return null;
    const what = box?.value ? ` "${clip(box.value, 120)}"` : '';
    return { action: 'ask', question: `${label}${what}${view.state.front_app ? ` in ${view.state.front_app}` : ''}? Say yes to go ahead.`, confirm_step: s, expect: 'a yes or a no', why: 'guard: a send or delete is asked first', guard: { kind: 'press', n: t?.n ?? null } };
  }
  // Return, a newline typed (the review of #2127: "…\n" posts like Return), or cmd/ctrl+Return in a mail app.
  const keys = s.action === 'key' ? lower(s.keys) : '';
  const typedReturn = s.action === 'type' && /\n/.test(String(s.text ?? ''));
  if (/^(?:return|enter)$/.test(keys) || typedReturn) {
    const app = view.state.front_app || '';
    const into = (s.target?.id ? view.ids.get(String(s.target.id)) : null) || (view.state.elements || []).find((e) => e.focused);
    const terminal = isTerminal(app);
    const typed = typedReturn ? String(s.text).split(/\r?\n/)[0] : '';
    const held = `${typedReturn && s.target?.id ? '' : String(into?.value || '')}${typed}`;
    const composer = CHAT_APPS.some((a) => lower(a) === lower(app)) && into && TEXT_ROLE.test(into.role) && held.trim();
    if (!terminal && !composer) return null;
    const text = clip(held, 120);
    return { action: 'ask', question: terminal ? `Run${text ? ` "${text}"` : ' that'} in ${app}? Say yes to go ahead.` : `Send "${text}" in ${app}? Say yes to go ahead.`, confirm_step: s, expect: 'a yes or a no', why: 'guard: a send or a terminal Return is asked first', guard: { kind: terminal ? 'terminal' : 'press', n: terminal ? null : view.ids.get(String(into.id))?.n ?? null } };
  }
  if (keys && postsMessage(view.state.front_app || '', keys, view.state.window || '')) {
    const app = view.state.front_app || '';
    const box = (view.state.elements || []).find((e) => e.focused && isMessageBox(app, e.role, e.label, view.state.window || ''));
    const text = clip(box?.value || '', 120);
    if (!text.trim()) return null;
    return { action: 'ask', question: `Send "${text}" in ${app}? Say yes to go ahead.`, confirm_step: s, expect: 'a yes or a no', why: 'guard: a send is asked first', guard: { kind: 'press', n: view.ids.get(String(box?.id))?.n ?? null } };
  }
  return null;
}

const valueOf = (state, id) => (state?.elements || []).find((e) => e.id === id)?.value ?? null;
const focusedOf = (state) => (state?.elements || []).find((e) => e.focused) || null;

/**
 * A step's result (step-loop.1 `history[].result`), from the run_actions answer and the reads before and after it:
 * ok (it ran), verified (its own effect shows), changed (the state is another), changes (what), line (what shows).
 */
export function stepResult(step, ran, before, after) {
  const s = step || {};
  const results = ran?.results || [];
  const ok = !ran?.error && !ran?.stopped && results.length > 0 && results.every((r) => r.status === 'done' || r.status === 'skipped');
  const error = ran?.stopped ? 'stopped' : ran?.error ? String(ran.error) : results.find((r) => r.status !== 'done' && r.status !== 'skipped')?.error || (ok ? undefined : "It didn't run.");
  const b = before.state;
  const a = after?.state || {};
  const changes = {};
  if (b.front_app !== a.front_app) changes.front_app = [b.front_app, a.front_app];
  if (b.window !== a.window) changes.title = [b.window, a.window];
  const fb = focusedOf(b)?.id || '';
  const fa = focusedOf(a)?.id || '';
  if (fb !== fa && fa) changes.focus = fa;
  const opened = (a.dialogs || []).filter((d) => !(b.dialogs || []).some((x) => x.title === d.title));
  const closed = (b.dialogs || []).filter((d) => !(a.dialogs || []).some((x) => x.title === d.title));
  if (opened.length) changes.dialog_opened = opened[0].title;
  if (closed.length) changes.dialog_closed = closed[0].title;
  const target = s.target?.id ? String(s.target.id) : '';
  // The field it typed in: its target, else what had the focus.
  const field = target || fb;
  const vb = field ? valueOf(b, field) : null;
  const va = field ? (valueOf(a, field) ?? valueOf(a, fa)) : null;
  if (field && vb !== va && va !== null) changes.value = { id: field, from: vb ?? '', to: va };
  const area = String(s.scroll_area_id || target || '');
  const rb = before.scroll?.get(area);
  const ra = after?.scroll?.get(area);
  if (rb && ra && (rb.visible[0] !== ra.visible[0] || rb.visible[1] !== ra.visible[1] || rb.first !== ra.first)) changes.scroll = { id: area, visible: ra.visible, first: ra.first, last: ra.last };
  const changed = Boolean(after) && after.digest !== before.digest;
  const pressSaw = results.some((r) => r.verified === true);
  const text = String(s.text ?? '');
  let verified = false;
  let line;
  const name = (id) => clip((a.elements || []).find((e) => e.id === id)?.label || (b.elements || []).find((e) => e.id === id)?.label || 'The field', 40);
  switch (s.action) {
    case 'click': case 'double_click': case 'right_click': {
      /* A list or sidebar row opens what it names only when the window then shows it (its title, a dialog, another
         app): a highlight alone is no open (the owner's 11:08 call: "press verified" on a row that only lit up). */
      const role = String((b.elements || []).find((e) => e.id === target)?.role || s.target?.role || '');
      if (s.action === 'click' && ROW_ROLE.test(role)) {
        verified = ok && Boolean(changes.title || changes.front_app || changes.dialog_opened);
        line = !ok ? `That didn't run: ${error}` : verified ? (changes.title ? `Now in ${changes.title[1]}.` : changes.dialog_opened ? `A dialog opened: ${changes.dialog_opened}.` : `${a.front_app} is in front.`) : `I selected ${clip(s.target?.label || 'the row', 60)}, but it didn't open: the window still shows ${clip(a.window || b.window, 60)}.`;
        break;
      }
      verified = ok && (pressSaw || changed);
      line = !ok ? `That didn't run: ${error}` : verified ? (changes.dialog_opened ? `A dialog opened: ${changes.dialog_opened}.` : changes.title ? `Now in ${changes.title[1]}.` : `Pressed ${clip(s.target?.label || 'it', 60)}.`) : `I pressed ${clip(s.target?.label || 'it', 60)}, but nothing on screen changed.`;
      break;
    }
    case 'type': case 'replace': {
      const now = String(va ?? '');
      verified = ok && (s.action === 'replace' ? now.trim() === text.trim() : now.includes(text));
      line = !ok ? `That didn't run: ${error}` : va === null ? `I typed "${clip(text, 80)}", but I couldn't check it on screen.` : `${name(field || fa)} says "${clip(now, 80)}".`;
      break;
    }
    case 'key':
      verified = ok && changed;
      line = !ok ? `That didn't run: ${error}` : changed ? `Pressed ${s.keys}.` : `Pressed ${s.keys}; I couldn't check anything changed.`;
      break;
    case 'scroll':
      verified = ok && Boolean(changes.scroll);
      line = !ok ? `That didn't run: ${error}` : changes.scroll ? `The list moved: now from "${changes.scroll.first}" to "${changes.scroll.last}".` : 'Nothing moved: that may be the end of the list.';
      break;
    case 'open_app': case 'go_to_window': {
      const appOk = lower(a.front_app).includes(lower(s.app || b.front_app)) || lower(s.app || '').includes(lower(a.front_app));
      const winOk = !s.window || lower(a.window).includes(lower(s.window));
      verified = ok && Boolean(a.front_app) && appOk && winOk;
      line = !ok ? `That didn't run: ${error}` : verified ? `${a.front_app} is in front${a.window ? `: ${clip(a.window, 60)}` : ''}.` : `${a.front_app || 'Something else'} is in front, not ${s.window || s.app}.`;
      break;
    }
    case 'browse':
      verified = ok && Boolean(changes.title);
      line = !ok ? `That didn't run: ${error}` : changes.title ? `Now on ${clip(changes.title[1], 60)}.` : 'The page looks the same.';
      break;
    case 'wait':
      verified = ok;
      line = 'Waited.';
      break;
    default:
      line = error || 'Nothing ran.';
  }
  return { ok, verified, changed, ...(Object.keys(changes).length ? { changes } : {}), ...(ok ? {} : { error }), line, digest: after?.digest || before.digest };
}

/** The option an answer means, of a question's options: the same words (case, accents and punctuation aside), else the
 * one option whose words the answer holds; '' when none or several. */
export function optionSaid(answer, options) {
  if (!Array.isArray(options) || !options.length) return '';
  const fold = (v) => String(v ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const said = fold(answer);
  const exact = options.find((o) => fold(o) === said);
  if (exact) return String(exact);
  const held = options.filter((o) => fold(o) && ` ${said} `.includes(` ${fold(o)} `));
  return held.length === 1 ? String(held[0]) : '';
}

const YES = /^\s*(?:yes|yeah|yep|sure|ok(?:ay)?|go ahead|do it|s[ií]|claro|dale|vale)\b/i;
const NO = /^\s*(?:no|nope|don'?t|stop|cancel|wait)\b/i;
const NEGATED = /\b(?:don'?t|do not|never|not)\s+(?:\w+\s+)?(?:go|do|send|submit|run|press|hit|push|tap|click)\b/i;
// Words that hold the step off or change it first: never a yes, whatever yes comes with them.
const HOLD = /\b(?:before\s+(?:you|it|we|i|sending|that|doing)|after\s+(?:i|you|we)|until|later|in\s+a\s+(?:sec|second|minute|moment)|wait|hold\s+on|hang\s+on|hold\s+off|actually|instead|rather|first|delete|erase|clear|remove|undo|change|edit|fix|rewrite|retype|replace|add|also|as\s+well|but|don'?t|do\s+not|not\s+yet|stop|cancel|never\s*mind|scratch\s+that)\b/i;
// An instruction to change the text first: a correction, never a plain no.
const EDITS = /\b(?:delete|erase|clear|remove|undo|change|edit|fix|rewrite|retype|replace|add|type|write|instead|first)\b/i;
// A no that only stops: nothing after it but these.
const ONLY_NO = /^(?:no|nope|don'?t|stop|cancel|wait|leave it|never ?mind|forget it|thanks?|thank you|not now|not yet|please|okay|ok|[\s,.!])*$/i;

// A bare yes: nothing but yes words, go-on phrases and fillers ("Okay. Send it", "just hit return", "Yes please").
const BARE_YES = /^(?:(?:yes|yeah|yep|yup|sure|ok(?:ay)?|alright|all right|right|correct|perfect|great|fine|cool|s[ií]|claro|dale|vale|please|thanks?|thank you|now|then|go(?:\s+on|\s+ahead)?|do it|send it|submit(?:\s+it)?|run it|that'?s (?:fine|good|right|it)|sounds good|(?:press|hit|push|tap)\s+(?:the\s+)?(?:enter|return|send|it)(?:\s+key)?|click (?:it|send))[\s,.!]*)+$/i;
// What makes a bare reply a yes at all ("thanks" or "now" alone is not one).
const YES_CORE = /\b(?:yes|yeah|yep|yup|sure|ok(?:ay)?|alright|all right|correct|perfect|s[ií]|claro|dale|vale|go\s+(?:on|ahead)|do it|send it|submit|run it|sounds good|press|hit|push|tap|click)\b/i;

/**
 * The reply to a confirm: 'yes' (a bare yes or go-on phrase, nothing else), 'no' (a no and nothing more), or
 * 'correction' (anything else: the run goes on with it and asks again).
 */
export function confirmReply(text) {
  const words = String(text || '').trim();
  // A yes counts only when the reply, read whole, approves the step now and says nothing else (smoke test 7: "Yes,
  // before you send it, can you actually type … delete what you have there" was sent; the review of #2127: "Okay, what
  // did you type?" and "Yeah, send it to Dana not Kenzie" were yeses). Holding off, a question, a name or any extra
  // words is a correction: the run goes on with it and asks again. When in doubt, it asks again; it never sends.
  if (HOLD.test(words)) return ONLY_NO.test(words) || (NEGATED.test(words) && !EDITS.test(words)) ? 'no' : 'correction';
  if (BARE_YES.test(words) && YES_CORE.test(words) && !NO.test(words)) return 'yes';
  if (!NO.test(words)) return 'correction';
  return ONLY_NO.test(words) || NEGATED.test(words) ? 'no' : 'correction';
}

/* The owner's 05:50 call: "Done. Want me to send it?" heard back as "Say it" (speech-to-text for "send it"), which
   the run took as a correction and asked again. Only while a send question is open, "say it" is "send it". */
const SAY_IT = /^(\W*(?:(?:yes|yeah|yep|ok(?:ay)?|sure|please|just)[\s,.!]+)*)say\s+it\b/i;
/** The reply to a question that sends, with "say it" read as "send it". */
export const sendReplyWords = (text) => String(text || '').replace(SAY_IT, '$1send it');

/** Words said after a yes that hold it off: 'stop' (a no), 'change' (something to change first), or null. */
export function heldReply(text) {
  const words = String(text || '').trim();
  if (!words || !HOLD.test(words)) return null;
  return ONLY_NO.test(words) || (NEGATED.test(words) && !EDITS.test(words)) ? 'stop' : 'change';
}

/* The owner's grace on a yes: "OK, sending it." is said before the guarded step runs; what the person says while it
   plays (and a moment after) can still stop it or change it. The line for each kind of step. */
const GRACE_LINES = { send: 'OK, sending it.', delete: 'OK, deleting it.', buy: 'OK, buying it.', commit: 'OK, committing it.', act: 'OK, doing it.' };
export const PRE_APPROVED_LINE = 'Typed it. Sending now.';
const STOPPED_LINES = { send: "OK, I won't send it.", delete: "OK, I won't delete it.", buy: "OK, I won't buy it.", commit: "OK, I won't commit it.", act: "OK, I won't do it." };
export const ASK_AGAIN = 'Sorry, should I still go ahead?';
/** The kind of guarded step a question asks about. */
function graceAction(question, call) {
  const q = String(question || '');
  if (/\bdelet|\bremov|\btrash/i.test(q)) return 'delete';
  if (/\bbuy|\bpurchas|\bpay\b|\border\b/i.test(q)) return 'buy';
  if (/\bcommit\b/i.test(q)) return 'commit';
  if (/\bsend|\brun\b|\bpost\b/i.test(q) || q === SEND_ASK || call?.tool === 'key') return 'send';
  return 'act';
}

/**
 * deps: {nav(op, args), next(body) -> {step, by, model, escalated} | {unavailable}, os, say?(line) (a step's `say`,
 * spoken now), log?(row), now?(), stopped?() -> bool}. Returns the loop: run(goal, {app}) -> Promise<line> (the
 * final result, for the voice to say), correct(text) (a word said during a run joins it), answer(text) (the reply to
 * the run's question; resumes it), running(), parked().
 */
/**
 * Whether a done's evidence (computer-api.1: "title", "value:E4", "scroll:S1", "content", ...) is something this
 * run's steps changed, as their results' changes say. The server's evidence_moved, mirrored. New content counts
 * only when it holds the goal's target words.
 */
const GOAL_SKIP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'what', 'search', 'find', 'look', 'show', 'open', 'please', 'can', 'you', 'about']);
const goalWords = (v) => new Set(String(v || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3 && !GOAL_SKIP.has(w)));

export function evidenceMoved(fact, history, goal = '') {
  const [kind, ...rest] = String(fact || '').split(':');
  const ref = rest.join(':');
  const changes = (history || []).map((h) => h?.result?.changes).filter((c) => c && typeof c === 'object');
  for (const c of changes) {
    if (kind === 'title' && c.title) return true;
    if (kind === 'front_app' && c.front_app) return true;
    if (kind === 'selected' && c.selected && String(c.selected.ref) === ref) return true;
    if (kind === 'value' && c.value && String(c.value.ref) === ref) return true;
    if ((kind === 'scroll' || kind === 'shows') && c.scroll && (kind === 'shows' || String(c.scroll.area) === ref)) return true;
    if (kind === 'dialog' && c.dialog_opened) return true;
    if (kind === 'no_dialog' && c.dialog_closed) return true;
    if ((kind === 'minimized' || kind === 'fullscreen') && (c.title || c.front_app || c.window)) return true;
    // Something that appeared counts only when it holds the goal's target words, never for appearing alone.
    if (kind === 'content' && c.content) {
      const want = goalWords(goal);
      const got = goalWords(c.content.first);
      if ([...want].some((w) => got.has(w))) return true;
    }
  }
  return (kind === 'minimized' || kind === 'fullscreen') && (history || []).some((h) => String(h?.call?.tool || '').startsWith('window.') && h?.result?.verified);
}

/* How long a run that stopped short (no done) can be gone on with by a "yeah" or "keep going" (the owner's simple-mode
   call: each "Yeah" started a run of its own). */
const LOOP_RESUME_MS = 120_000;
/* After a confirmed send (smoke test 4, the owner: "press enter or send the thing and wait to see what changed …
   and tell the user this happened, so more work can continue"): the window is watched until it settles (nothing
   changed for SEND_SETTLE_MS, once something did or SEND_MIN_MS passed), for at most SEND_WATCH_MS, or
   SEND_STREAM_MS in a terminal or a chat, whose replies stream. */
const SEND_POLL_MS = 500;
const SEND_SETTLE_MS = 2_000;
const SEND_MIN_MS = 6_000;
const SEND_WATCH_MS = 20_000;
const SEND_STREAM_MS = 45_000;
// A yes said before the question came ("Send it" while the text was typed) answers it, this long.
const PRE_APPROVED_MS = 60_000;
const STREAMS = /\b(?:terminal|iterm2?|warp|ghostty|kitty|alacritty|wezterm|hyper|claude|slack|messages|discord|teams|whatsapp|telegram|signal)\b/i;
// A question that asks to send what this run typed (a terminal's Return, a chat's send): 'Send "…" …?'.
const SENDS_TYPED = /^Send\s+"/;
/* The owner's smoke test 6: after typing into a field that sends (a terminal, a chat or mail message box, a text
   field beside a Send button), the run asks at once, here, with no server round; a yes presses Return or the Send
   button. A request that says to send it too ("… and send that") is that yes, so nothing is asked. */
export const SEND_ASK = 'Done. Want me to send it?';
const SEND_TOO = /\b(?:and|then)\s+(?:send|submit|post|run)\b|\b(?:and|then)\s+(?:press|hit)\s+(?:enter|return)\b/i;
const NO_SEND = /\b(?:don'?t|do not|without|never|not)\s+(?:send|submit|post|run|press(?:ing)?\s+(?:enter|return)|hit(?:ting)?\s+(?:enter|return))/i;
// A send said with a hold on it ("… and send it, but wait for me", "before you send it …"): asked, not sent.
const SEND_HELD = /\b(?:before\s+(?:you\s+)?send|wait|hold\s+on|hang\s+on|not\s+yet|first|but|after\s+i)\b/i;
/** Whether a request says to send what it types, and doesn't say not to or to wait. */
export const sendsToo = (goal) => SEND_TOO.test(String(goal || '')) && !NO_SEND.test(String(goal || '')) && !SEND_HELD.test(String(goal || ''));
const SEND_BUTTON = /^send(?:\s+(?:message|now|it))?$/i;
const COMPOSER = /\b(?:message|prompt|reply|chat|ask|write)\b/i;
/** The call that sends what was typed into `ref` in the map's window, or null when the field doesn't send. */
export function sendCallFor(map, ref) {
  const w = map?.window;
  if (!w) return null;
  const app = (map.apps || []).find((x) => x.front)?.name || '';
  const elements = Array.isArray(w.elements) ? w.elements : [];
  const el = elements.find((e) => e.ref === ref) || null;
  if (isTerminal(app, el?.label || '')) return { tool: 'key', args: { keys: 'return' } };
  if (!el) return null;
  const button = elements.find((e) => /button/i.test(String(e.role || '')) && SEND_BUTTON.test(String(e.label || '').trim()));
  const click = button ? { tool: 'click', args: { element: button.ref } } : null;
  if (isMessageBox(app, el.role, el.label, w.title)) return postsMessage(app, 'return', w.title) ? { tool: 'key', args: { keys: 'return' } } : click;
  return click && (/text\s*area/i.test(String(el.role || '')) || COMPOSER.test(String(el.label || ''))) ? click : null;
}
const REPLIES = /\b(?:claude|chatgpt|gemini|copilot)\b/i;
// What's said when a streaming reply starts after a send: the report comes once it settles.
// Past this after "Sent. It's replying…", with the person talking since, the report is its first sentence only.
const LATE_REPORT_MS = 10_000;
export const SENT_EARLY = "Sent. It's replying; I'll tell you what it says.";
/* The report after "Sent. It's replying…" (smoke test 8: a plain "Sent." 20 s later, out of the blue): only what it
   adds, the reply's summary or that it's still running, never "Sent" again; nothing when it adds nothing. Late, with
   the person talking since, its first sentence only. */
export function lateReport(line, { late = false } = {}) {
  const text = typeof line === 'string' ? line.trim() : '';
  const rest = text.replace(/^sent\b[\s.;,:!—–-]*/i, '').trim();
  if (!rest || /^but i don'?t see a change yet\.?$/i.test(rest) || /^there'?s new output on screen\.?$/i.test(rest) || STEP_CAP.test(rest)) return '';
  const said = rest.charAt(0).toUpperCase() + rest.slice(1);
  // Spoken whole (the owner's 05:51 call: the report was cut at 120 characters with "…"); only logs are kept short.
  return late ? said.split(/(?<=[.!?])\s+/)[0] : said;
}
// A run's step or time cap ("I stopped after 4 steps."): meaningless to the person after a send, never its report.
const STEP_CAP = /^i stopped after \d+ steps\b/i;
/* After the grace line ("OK, sending it.") the send was said: a report never starts with "Sent" again (the owner's
   05:50 and 05:52 calls: "OK, sending it." then "Sent. It's replying…"). */
export const REPLYING = "It's replying, I'll tell you what it says.";
export function withoutSent(line) {
  const text = typeof line === 'string' ? line.trim() : '';
  const rest = text.replace(/^sent\b[\s.;,:!—–-]*(?:but\s+)?/i, '').trim();
  return rest === text ? text : rest.charAt(0).toUpperCase() + rest.slice(1);
}
// The check of typed text runs this long after the keys went in (the field's value read back).
const TYPED_CHECK_MS = 300;
/* The read-back didn't find the text (the owner's 04:52 call: a terminal's field reads back, but not what was typed):
   the send question stays open, said honestly, and its yes still sends (the same parked question). */
export const TYPED_UNSURE = "I typed it but can't confirm it's there. Send anyway?";
// A run that took no step (no answer from the server) for this long is stalled: new words start a run of their own.
export const LOOP_STALL_MS = 6000;
// Words that join a working run wait this long for its next step; none, and they start a run of their own.
export const HELD_STEP_MS = 4000;
const STEP_POLL_MS = 250;
// How long what a run did (sent, done, left, stopped) answers "did you send it?" after it ended.
const STATUS_MS = 300_000;
const squash = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
// How long a send's reply is watched for its report, at most: past this with no settle, the watch ends quietly.
const SEND_REPORT_MOST_MS = 180_000;
/** The plain report of a watched send, when the server's answer doesn't come (the server's own fallback words). */
export function sentLine(after) {
  if (!after) return 'Sent.';
  if (!after.settled) return "Sent; it's still running. Want me to keep watching?";
  if (after.items?.length) return "Sent. There's new output on screen.";
  if (after.cleared || after.moved) return 'Sent.';
  return "Sent, but I don't see a change yet.";
}
// How much of an answer is said.
const ANSWER_MOST = 1200;
/* The read items the history carries to the server, all reads together: past this, the oldest reads' items go
   (their count stays), so a long run never sends more than the server takes. */
export const HISTORY_READ_CHARS = 48_000;

/** The history as sent: every read's items while they fit HISTORY_READ_CHARS, newest first; older ones by count only. */
export function readsFitted(history) {
  let room = HISTORY_READ_CHARS;
  const out = history.slice();
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const items = out[i]?.result?.items;
    if (!Array.isArray(items)) continue;
    const size = JSON.stringify(items).length;
    if (size <= room) { room -= size; continue; }
    const { items: _gone, ...rest } = out[i].result;
    out[i] = { ...out[i], result: { ...rest, items_dropped: items.length } };
  }
  return out;
}

export function createStepLoop({ nav, next, os = 'mac', say = null, log = null, now = () => Date.now(), stopped = () => false, mostSteps = LOOP_MOST_STEPS, mostMs = LOOP_MOST_MS, api = false, decider = '', grace = null, sleep = (ms) => new Promise((res) => { setTimeout(res, ms); }) }) {
  let run = null;
  // Runs started, so two in the same millisecond still have their own ids.
  let runs = 0;
  let parked = null;
  // When typing into a field that sends last finished (typedAt()).
  let typedAt = 0;
  // When the person last spoke (computerTasks.heard): a late report keeps short once they've moved on.
  let heardAt = 0;
  // The last run that ended short of done, and when: a reaction to its line goes on with it.
  let ended = null;
  // How the last run ended ({at, line, done, sent, typed, left, stopped}): what status() says it did.
  let lastEnd = null;
  const read = async (app = '') => loopState(await Promise.resolve(nav('plan_given', { app })).catch(() => null));
  const readMap = async () => { const got = await Promise.resolve(nav('map', { level: 2 })).catch(() => null); return got?.map && typeof got.map === 'object' ? got.map : null; };

  /* computer-api.1 (with `api`): each turn sends the world map (computer-map.1) and runs the one tool call the server
     answers through main's api_call, which checks it against the map read after it. History entries are
     {call, by, result}. A question (the server's ask, or main's own for a guarded call) parks the run; its yes makes
     the server answer the asked call again, by "confirmed", which runs confirmed. */
  async function loopApi(r) {
    for (;;) {
      if (stopped() || r.stop) return halted(r);
      if (r.history.length - (r.from ?? 0) >= mostSteps || now() - r.started > mostMs) return finish(r, `I stopped after ${r.history.length - (r.from ?? 0)} steps.${lastLine(r)}`);
      const map = await readMap();
      if (!map) return finish(r, "I can't see the screen right now.");
      // The simple decider sees the window as the person does (the owner's simple-mode call): main's capture of the
      // map's window alone, about 1024 px, JPEG, only with Screen Recording on; the server gives it to the planning
      // model on in-window rounds only. Never logged or kept here.
      const screen = decider === 'simple' ? await windowShot(map) : null;
      // A map the server already holds for this run goes by its digest; on map_resend, whole, once.
      // `decider`: the server's mode for this loop ('simple'), sent only when set: unset, the request is as before.
      const ask = (sent) => Promise.resolve(next({ goal: r.goal, corrections: r.corrections.slice(), run_id: r.id, map: sent, history: readsFitted(r.history.slice(-HISTORY_MOST)), ...(decider ? { decider } : {}), ...(screen ? { screen } : {}) })).catch(() => null);
      const same = map.digest && r.sentDigest === map.digest;
      let reply = await ask(same ? { digest: map.digest } : map);
      if (same && reply?.resend) reply = await ask(map);
      if (reply && !reply.unavailable) r.sentDigest = map.digest || null;
      if (stopped() || r.stop) return halted(r);
      if (r.superseded) return 'Sent.';
      const call = reply && !reply.unavailable && reply.call && typeof reply.call.tool === 'string' ? { tool: reply.call.tool, args: reply.call.args && typeof reply.call.args === 'object' ? reply.call.args : {} } : null;
      r.stepAt = now();
      const by = reply?.by ? String(reply.by) : '';
      log?.({ intent: 'step_loop', run: r.id, n: r.history.length + 1, action: call?.tool || null, by: by || null, model: reply?.model || null, escalated: Boolean(reply?.escalated) });
      if (!call) return finish(r, `I couldn't get the next step.${lastLine(r)}`);
      // A done is said only with its evidence: a fact this run's own steps changed (the server holds it to the same).
      if (call.tool === 'done') {
        // The server's "already reported" for a send this run reported (done, evidence "sent"): never said again.
        if (String(call.args.evidence ?? '') === 'sent' && (r.reported || r.sent)) return finish(r, r.reported ? 'Nothing new since.' : clip(call.args.say || sentLine(r.sent), 300), true);
        if (!evidenceMoved(String(call.args.evidence ?? ''), r.history, r.goal)) return finish(r, `I did those steps, but I can't see that it's done.${lastLine(r)}`);
        return finish(r, finalLine(r, call.args.say || 'Done.'), true);
      }
      if (call.tool === 'fail') return finish(r, finalLine(r, call.args.why || "I couldn't do that."));
      // Not screen work (Cowork's connectors, widgets, Anton's tasks): handed back to the operator, which routes it.
      if (call.tool === 'not_screen') {
        finish(r, '', true);
        ended = null;
        return { notScreen: true, text: clip(String(call.args.why || '').trim() || "That isn't on the screen.", 300) };
      }
      // Simple mode's answer, from what was read or noted (the server holds it to that): the run's last words.
      if (call.tool === 'answer') {
        const text = clip(call.args.text || (r.sent ? sentLine(r.sent) : "I couldn't find that."), ANSWER_MOST);
        // A run that reported its send never says that report again (smoke test 6: "Sent. …" twice).
        return finish(r, r.reported && spoken(text) === spoken(r.reported) ? 'Nothing new since.' : text, true);
      }
      if (call.tool === 'ask') { if (await preApproved(r, call, by)) continue; return parkApi(r, call, by); }
      // After a watched send the server's answer is the report; anything else ends the run with the plain one.
      if (r.sent && !['answer', 'done', 'fail'].includes(call.tool)) return finish(r, sentLine(r.sent), true);
      // A note keeps a fact across steps: in the history, nothing on screen.
      if (call.tool === 'note') { r.history.push({ call, ...(by ? { by } : {}), result: { ok: true, verified: true, changed: false, line: 'Noted.' } }); continue; }
      // Confirmed only when the server gives back the very call the person just said yes to.
      const last = r.history.at(-1);
      const confirmed = by === 'confirmed' && last?.call?.tool === 'ask' && last.result?.yes === true && sameCall(last.call.args?.confirm, call);
      // A confirmed send of what this run typed: run and watched, never holding the conversation.
      if (confirmed && SENDS_TYPED.test(String(last.call.args?.question || ''))) {
        const asked = last.call.args?.question || '';
        const line = await sendTyped(r, call, by, { question: asked, yes: last.result.answer || '', before: last.result.said_before === true });
        if (line != null) return line;
        continue;
      }
      // Any other guarded step said yes to (a delete, a purchase): its grace first.
      if (confirmed) {
        const held = await graced(r, call, { question: last.call.args?.question || '', yes: last.result.answer || '' });
        if (held != null) return held;
      }
      // Typing comes back as soon as the keys went in (`quick`): its check runs while its line is said (checkTyped).
      const result = await runCall(call, confirmed, { quick: call.tool === 'type' });
      if (result.ask) {
        const ask = { tool: 'ask', args: { question: result.ask, confirm: call } };
        if (await preApproved(r, ask, by)) continue;
        return parkApi(r, ask, by, result);
      }
      if (call.tool === 'type' || call.tool === 'replace') r.typedInto = typeof call.args.element === 'string' ? call.args.element : r.typedInto;
      r.history.push({ call, ...(by ? { by } : {}), result });
      // Typed into a field that sends: asked here at once ("Done. Want me to send it?"), or sent when already said.
      const send = call.tool === 'type' && result.ok && !NO_SEND.test(r.goal) ? sendCallFor(map, call.args.element) : null;
      if (send) {
        const ask = { tool: 'ask', args: { question: SEND_ASK, confirm: send } };
        typedAt = now();
        if (!(await preApproved(r, ask, 'client'))) {
          const line = parkApi(r, ask, 'client', { local: true });
          if (result.pending) void checkTyped(r, call, result, parked);
          return line;
        }
        // Said to send it too, but the text can't be confirmed: asked first, never sent on a doubt.
        if (result.pending && !(await checkTyped(r, call, result, null))) return parkApi(r, { tool: 'ask', args: { question: TYPED_UNSURE, confirm: send } }, 'client', { local: true });
        const line = await sendTyped(r, send, 'confirmed', { question: SEND_ASK, yes: r.history.at(-1)?.result?.answer || '', before: true });
        if (line != null) return line;
      }
    }
  }
  /* A yes said before the question (pre-approval) answers a question that sends what this run typed, once: the
     person said it plainly, so it isn't asked again. Any other question still asks. */
  async function preApproved(r, ask, by) {
    const yes = r.approved && (r.approved.standing || now() - r.approved.at < PRE_APPROVED_MS) ? r.approved : null;
    if (!yes || !ask.args?.confirm || !(SENDS_TYPED.test(String(ask.args.question || '')) || ask.args.question === SEND_ASK)) return false;
    r.approved = null;
    await askedAbout(ask.args.confirm);
    log?.({ intent: 'step_loop_pre_approved', run: r.id });
    r.history.push({ call: ask, ...(by ? { by } : {}), result: { ok: true, verified: true, changed: false, line: 'Asked.', answer: yes.text, yes: true, said_before: true } });
    return true;
  }
  // The largest list, pane or scroll area of the front window: where a send's output or reply shows.
  function outputArea(map) {
    const areas = (map?.window?.structure || []).filter((x) => ['list', 'pane', 'scroll_area', 'web_area'].includes(x.kind) && Array.isArray(x.frame));
    areas.sort((a, b) => b.frame[2] * b.frame[3] - a.frame[2] * a.frame[3]);
    return areas[0]?.ref || null;
  }
  async function readHere(ref) {
    if (!ref) return [];
    const got = await Promise.resolve(nav('api_call', { call: { tool: 'read', args: { ref, direction: 'here', max_ms: 2000 } }, confirmed: false })).catch(() => null);
    return Array.isArray(got?.items) ? got.items : [];
  }
  async function outputNow(map) {
    const ref = outputArea(map);
    const app = (map?.apps || []).find((x) => x.front)?.name || '';
    // `replies`: something answers what was sent (a terminal's program, an assistant's chat), so its start is said.
    return { ref, before: await readHere(ref), digest: map?.digest || '', streams: STREAMS.test(`${app} ${map?.window?.title || ''}`), replies: isTerminal(app) || REPLIES.test(map?.window?.title || '') };
  }
  /* Sends what this run typed (the confirmed call) and watches the window. The run stops holding the conversation the
     moment it sends: new words start their own run, and only words about this one go on with it. A streaming reply
     (a terminal, a chat) is said as started (SENT_EARLY) and reported once it settles, by one more server round,
     said once. Null: the run goes on (its report round, or a send that didn't land); else the run's line. */
  /* The grace on a yes (the owner's refinement): the step's line said first, the words heard while it plays read
     (grace, computerTasks.confirmGrace). Null: go on and run it; else the run's line (it stopped, changes, or asks
     again). Without `grace` (tests, no call), it runs at once. */
  async function graced(r, call, { question = '', yes = '', before = false } = {}) {
    if (!grace) return null;
    const action = graceAction(question, call);
    const said = before ? PRE_APPROVED_LINE : GRACE_LINES[action];
    // Said: the send's own report never says "Sent" after it.
    r.graced = true;
    const got = await Promise.resolve(grace({ action, question: clip(question, 300), yes: clip(yes, 300), said })).catch(() => null);
    const choice = got?.choice;
    log?.({ intent: 'step_loop_grace', run: r.id, action, choice: choice || 'failed', heard: Boolean(got?.words) });
    if (choice === 'proceed') return null;
    const ask = r.history.findLast((h) => h.call?.tool === 'ask');
    if (ask?.result) { ask.result.yes = false; if (got?.words) ask.result.changed_mind = clip(got.words, 300); }
    if (choice === 'stop') return leftIt(r, STOPPED_LINES[action]);
    if (choice === 'change') {
      r.corrections.push(clip(got.words || '', 500));
      return loopApi(r);
    }
    // No answer from the check: never sent on a doubt; asked again.
    return parkApi(r, { tool: 'ask', args: { question: ASK_AGAIN, confirm: call } }, 'client', { local: true });
  }
  async function sendTyped(r, call, by, { question = '', yes = '', before = false } = {}) {
    const held = await graced(r, call, { question, yes, before });
    if (held != null) return held;
    const sending = await outputNow(await readMap());
    const result = await runCall(call, true);
    if (result.ask || !result.ok) {
      r.history.push({ call, ...(by ? { by } : {}), result: result.ask ? { ok: false, verified: false, changed: false, error: 'held for a yes', line: result.ask } : result });
      return null;
    }
    const entry = { call, ...(by ? { by } : {}), result };
    r.history.push(entry);
    if (run === r) run = null;
    r.watch = (r.watch || 0) + 1;
    const token = r.watch;
    const gone = () => r.stop || r.superseded || stopped() || r.watch !== token;
    ended = { run: r, at: now(), sent: true };
    const w = { started: now(), digest: sending.digest, moved: false, still: now(), map: null };
    const first = await watchSend(sending, r.typedInto, { w, early: sending.replies, gone });
    if (gone()) return r.graced ? '' : 'Sent.';
    const report = async (after) => { result.after = after; r.sent = after; return loopApi(r); };
    if (!first?.early) { result.after = first; r.sent = first; return null; }
    log?.({ intent: 'step_loop_sent_early', run: r.id });
    const saidAt = now();
    /* The report (the owner's 05:53-05:55 call, "two conversations at the same time"): once, when the reply has
       settled, never a "still running" line; a reply that doesn't settle ends the watch quietly. It's a background
       line: it waits for the floor, and drops once the run is let go (a new request) or a newer request is made. */
    void (async () => {
      const after = await watchSend(sending, r.typedInto, { w, gone, cap: SEND_REPORT_MOST_MS });
      if (!after || gone()) return;
      if (!after.settled) { log?.({ intent: 'step_loop_watch_quiet', run: r.id, ms: after.ms }); return; }
      // The report's round has its own allowance: the watch's time is no step cap.
      r.started = now();
      r.from = r.history.length;
      const line = lateReport(await report(after), { late: now() - saidAt > LATE_REPORT_MS && heardAt > saidAt });
      if (gone() || !line) return;
      say?.(line, { background: true, stale: gone });
    })().catch(() => {});
    entry.early = true;
    return r.graced ? REPLYING : SENT_EARLY;
  }
  /* Watches the window after a send until it settles, then reads what's new in its output area: {settled, cleared,
     moved, items, ms}. The items go to the server's planning model only (the run's history), never logged. `early`:
     back at the first change ({early: true}), the watch `w` kept to go on with; `gone`: null once the run moved on. */
  async function watchSend(sending, typedInto, { w = { started: now(), digest: sending.digest, moved: false, still: now(), map: null }, early = false, gone = () => false, cap: most = 0 } = {}) {
    const cap = most || (sending.streams ? SEND_STREAM_MS : SEND_WATCH_MS);
    let settled = false;
    for (;;) {
      await sleep(SEND_POLL_MS);
      if (gone()) return null;
      w.map = await readMap();
      if (w.map?.digest && w.map.digest !== w.digest) { w.digest = w.map.digest; w.moved = true; w.still = now(); }
      if (now() - w.still >= SEND_SETTLE_MS && (w.moved || now() - w.started >= SEND_MIN_MS)) { settled = true; break; }
      if (early && w.moved) return { early: true };
      if (now() - w.started >= cap || stopped()) break;
    }
    const { map, moved, started } = w;
    const key = (i) => `${i.divider ?? ''}|${i.author ?? ''}|${i.time ?? ''}|${i.text}`;
    const had = new Set(sending.before.map(key));
    const items = (await readHere(outputArea(map) || sending.ref)).filter((i) => !had.has(key(i)));
    const field = typedInto ? (map?.window?.elements || []).find((e) => e.ref === typedInto) : null;
    return { settled, cleared: Boolean(field) && !String(field.value ?? '').trim(), moved, items, ms: now() - started };
  }
  async function windowShot(map) {
    const ref = map.window?.ref;
    if (!ref) return null;
    const app = (map.apps || []).find((x) => x.front)?.name || '';
    const got = await Promise.resolve(nav('window_shot', { app })).catch(() => null);
    return got?.image && got.width > 0 && got.height > 0 ? { jpeg_b64: String(got.image), w: got.width, h: got.height, window_ref: ref } : null;
  }
  const sameCall = (a, b) => Boolean(a) && a.tool === b.tool && JSON.stringify(a.args ?? {}) === JSON.stringify(b.args ?? {});
  /* The owner: "Done. Want me to send it?" came seconds after the typing ended. Typing comes back from main as soon as
     the keys went in (quick: no read-back or settle there), the question is said at once, and this checks the field
     meanwhile: the text not found in it, the question stays asked in honest words (TYPED_UNSURE), nothing sent on it.
     Resolves whether the text is there (true when it can't be read). `held`: the question parked for it. */
  async function checkTyped(r, call, result, held) {
    await sleep(TYPED_CHECK_MS);
    const m = await readMap();
    const elements = m?.window?.elements || [];
    const el = elements.find((e) => e.ref === call.args.element) || elements.find((e) => e.focused);
    const want = squash(call.args.text).slice(0, 40);
    const there = !el || el.value == null || !want ? true : squash(el.value).includes(want);
    result.pending = false;
    result.verified = there;
    if (there) return true;
    result.line = TYPED_UNSURE;
    log?.({ intent: 'step_loop_typed_missing', run: r.id });
    // The send question stays open, its words changed to what is known: what is said and what waits always match.
    if (held && parked === held) {
      held.ask = { ...held.ask, args: { ...held.ask.args, question: TYPED_UNSURE } };
      say?.(TYPED_UNSURE, { asks: true });
    }
    return false;
  }
  // `confirmed`: main's guard lets this one call's guarded press or key through (its api_call scope), no pending question.
  async function runCall(call, confirmed, { quick = false } = {}) {
    const got = await Promise.resolve(nav('api_call', { call, confirmed, ...(quick ? { quick: true } : {}) })).catch(() => null);
    if (!got || typeof got !== 'object') return { ok: false, verified: false, changed: false, error: "The step didn't run.", line: "The step didn't run." };
    if (got.ask) return { ask: String(got.ask) };
    // A read's items are the person's content: kept in the run's history for the server's planning model, never logged.
    const read = Array.isArray(got.items) ? { items: got.items, ...(Array.isArray(got.dividers) ? { dividers: got.dividers } : {}), ...(got.reached ? { reached: String(got.reached) } : {}), ...(got.cut ? { cut: true } : {}) } : {};
    return { ok: got.ok === true, verified: got.verified === true, changed: got.changed === true, ...(got.pending === true ? { pending: true } : {}), ...(got.changes ? { changes: got.changes } : {}), ...(got.error ? { error: String(got.error) } : {}), line: String(got.line || got.error || ''), ...read };
  }
  /* Main runs a call confirmed only when it was asked about: the question is told to main as it is put. */
  const askedAbout = (call) => (call?.tool ? Promise.resolve(nav('api_ask', { call })).catch(() => null) : Promise.resolve(null));
  function parkApi(r, ask, by, { local = false } = {}) {
    void askedAbout(ask.args?.confirm);
    parked = { run: r, api: true, ask, ...(by ? { by } : {}), ...(local ? { local: true } : {}) };
    run = null;
    return clip(ask.args?.question || 'Which one?', 300);
  }

  async function loop(r) {
    if (api) return loopApi(r);
    for (;;) {
      if (stopped() || r.stop) return halted(r);
      if (r.history.length - (r.from ?? 0) >= mostSteps || now() - r.started > mostMs) return finish(r, `I stopped after ${r.history.length - (r.from ?? 0)} steps.${lastLine(r)}`);
      const view = await read(r.history.length ? '' : r.app);
      if (!view.state.front_app && !view.state.elements.length) return finish(r, "I can't see the screen right now.");
      const reply = await Promise.resolve(next({ contract: 'step-loop.1', goal: r.goal, corrections: r.corrections.slice(), run_id: r.id, state: view.state, history: r.history.slice(-HISTORY_MOST) })).catch(() => null);
      if (stopped() || r.stop) return halted(r);
      const step = reply && !reply.unavailable && reply.step && typeof reply.step.action === 'string' ? reply.step : null;
      r.stepAt = now();
      log?.({ intent: 'step_loop', run: r.id, n: r.history.length + 1, action: step?.action || null, by: reply?.by || null, model: reply?.model || null, escalated: Boolean(reply?.escalated) });
      if (!step) return finish(r, `I couldn't get the next step.${lastLine(r)}`);
      if (step.action === 'done') return finish(r, finalLine(r, step.say || step.why || 'Done.'), true);
      if (step.action === 'fail') return finish(r, finalLine(r, step.say || step.why || "I couldn't do that."));
      // A send, a delete, or a terminal's Return: asked first, whatever the reply said.
      const asked = step.action === 'ask' ? step : guardStep(step, view);
      if (asked) return park(r, { ...asked, ...(reply.by ? { by: String(reply.by) } : {}) }, view);
      // Each line once: a step that says what an earlier one said (the owner's 11:08 call: "Opening …" twice) is quiet.
      if (step.say && !r.said.has(spoken(step.say))) { r.said.add(spoken(step.say)); say?.(String(step.say).trim()); }
      const result = await execute(r, step, view);
      // Who decided it (the reply's `by`): the server keeps a run on the planning model while its steps don't land.
      r.history.push({ step, result, ...(reply.by ? { by: String(reply.by) } : {}) });
      if (result.held) return park(r, { action: 'ask', question: result.held, confirm_step: step, why: 'main holds this press for a yes', guard: { kind: 'press', n: result.heldN ?? null } }, view, true);
    }
  }

  async function execute(r, step, view) {
    const actions = stepActions(step, view, os);
    if (actions.error) return { ok: false, verified: false, changed: false, error: actions.error, line: actions.error, digest: view.digest };
    const ran = await Promise.resolve(nav('run_actions', { actions, goal_id: r.id })).catch(() => ({ results: [], error: "The step didn't run." }));
    if (ran?.ask) return { ok: false, verified: false, changed: false, error: 'held for a yes', line: String(ran.ask), digest: view.digest, held: String(ran.ask), heldN: actions[0]?.target?.element_id };
    const after = await read('');
    return stepResult(step, ran, view, after);
  }

  async function park(r, asked, view, already = false) {
    // Main holds the spoken question for a Send control or a terminal's Return: the yes said is its approval.
    const g = asked.guard;
    if (g?.kind === 'terminal') await Promise.resolve(nav('voice_ask', { target: 'terminal' })).catch(() => null);
    else if (g?.kind === 'press' && typeof g.n === 'number') await Promise.resolve(nav('voice_ask', { target: `c${g.n}` })).catch(() => null);
    const { guard: _g, by, ...ask } = asked;
    parked = { run: r, ask: already ? { ...ask } : ask, ...(by ? { by } : {}) };
    run = null;
    return clip(ask.question || ask.say || 'Which one?', 300);
  }

  // A stopped run's end: it holds nothing any more (the owner's 04:54 call: a run stopped at the last call's end still
  // counted as running, and took the next call's requests).
  function halted(r) {
    if (run === r) run = null;
    return 'Stopped.';
  }

  function finish(r, line, done = false) {
    if (run === r) run = null;
    // A run another took over from (a new request while it watched its send): nothing of it stays open.
    if (r.superseded) return line;
    // A run that sent and said what happened stays open: the next words go on with it (the owner: "so more work can
    // continue"); one that ended short stays open for a "yeah".
    ended = (!done || r.sent) && !r.stop && !stopped() ? { run: r, at: now(), ...(r.sent ? { sent: true } : {}) } : null;
    if (done && r.sent && r.graced) line = withoutSent(line);
    if (done && r.sent) r.reported = line;
    if (String(line || '').trim()) lastEnd = { at: now(), line: String(line).trim(), done, sent: Boolean(r.sent), typed: r.history.some((h) => (h.call?.tool === 'type' || h.step?.action === 'type') && h.result?.ok) };
    log?.({ intent: 'step_loop_end', run: r.id, steps: r.history.length, done, ms: now() - r.started });
    return line;
  }
  // A no to its question ends the run for good: nothing to go on with.
  function leftIt(r, said = 'OK, I left it.') {
    const line = finish(r, said);
    ended = null;
    if (lastEnd) lastEnd.left = true;
    return line;
  }
  /* The run's last words: never one already said during it, and never a bare "Done." when the last step's checked
     line says more (the owner's 11:08 call: "Done." twice, after a step that had said where it went). */
  function finalLine(r, line) {
    const last = r.history.at(-1)?.result;
    const told = last?.verified && last.line ? last.line : '';
    const bare = /^(?:done|ok(?:ay)?|finished|all set)\.?$/i.test(String(line).trim());
    if ((bare || r.said.has(spoken(line))) && told && !r.said.has(spoken(told))) return clip(told, 300);
    if (r.said.has(spoken(line))) return 'Done.';
    return clip(line, 300);
  }
  /* What the runs actually did, said plainly (the owner's 04:52 call: "Did you send it" was answered "Yep." with nothing
     sent): {line, asks} when there's something to tell, else null. A question still waiting is asked with it. */
  function statusOf() {
    if (run && !run.stop) return { line: "Not yet, I'm still working on it." };
    if (parked) {
      const q = clip(parked.ask?.args?.question || parked.ask?.question || 'Which one?', 300);
      if (parked.local) return { line: q === TYPED_UNSURE ? `Not yet. ${TYPED_UNSURE}` : "Not yet: I typed it, but I haven't sent it. Want me to send it?", asks: true };
      return { line: `Not yet: I'm waiting on your answer. ${q}`, asks: true };
    }
    if (ended?.sent) return { line: ended.run.reported ? `Yes, I sent it. ${withoutSent(ended.run.reported)}`.trim() : 'Yes, I sent it.' };
    const e = lastEnd && now() - lastEnd.at < STATUS_MS ? lastEnd : null;
    if (!e) return null;
    if (e.stopped) return { line: 'No, I stopped it.' };
    if (e.left) return { line: 'No, I left it, as you said.' };
    if (e.sent) { const rest = withoutSent(e.line); return { line: rest ? `Yes, I sent it. ${rest}` : 'Yes, I sent it.' }; }
    if (e.done) return { line: /^(?:done|ok(?:ay)?|finished|all set)\.?$/i.test(e.line) ? "Yes, it's done." : `Yes. ${e.line}` };
    return { line: `${e.typed ? "No, I didn't send it." : "No, it isn't done."} ${e.line}` };
  }
  const lastLine = (r) => { const l = r.history.at(-1)?.result?.line; return l ? ` ${l}` : ''; };

  return {
    /** Simple mode (decider "simple"): follow-ups keep the objective (computerTasks). */
    simple: decider === 'simple',
    running: () => Boolean(run && !run.stop),
    /** Whether the run working now took no step for LOOP_STALL_MS (no answer from the server): stuck, not working. */
    stalled: () => Boolean(run && !run.stop && now() - (run.stepAt || run.started) > LOOP_STALL_MS),
    /** Waits up to `ms` for the working run's next step: true when it took one (or asked, or ended on one). */
    async tookStep(ms = HELD_STEP_MS) {
      const r = run;
      if (!r) return false;
      const since = r.stepAt || r.started;
      const until = now() + ms;
      while (now() < until) {
        await sleep(STEP_POLL_MS);
        if ((r.stepAt || r.started) !== since) return true;
        if (r.stop || (run !== r && parked?.run !== r)) return false;
      }
      return false;
    },
    parked: () => Boolean(parked),
    /** The person spoke just now. */
    noteHeard() { heardAt = now(); },
    /** Whether the run waits on its own "Done. Want me to send it?": the reply, whatever it says, is the run's. */
    asksToSend: () => Boolean(parked?.local),
    /** A new goal: a run of its own (any question left waiting is dropped). */
    async run(goal, { app = '', corrections = [] } = {}) {
      // A run still going stops, and one watching its send lets go: one run at a time.
      if (run) run.stop = true;
      if (ended?.run) ended.run.superseded = true;
      parked = null;
      ended = null;
      runs += 1;
      const r = { id: `loop-${now().toString(36)}${runs > 1 ? `-${runs}` : ''}`, goal: clip(goal, 2000), app, corrections: corrections.map((c) => clip(c, 500)), history: [], said: new Set(), started: now(), stop: false };
      // "… and send that": the yes to its send, said with the request (smoke test 6), good for this run's send.
      if (sendsToo(goal)) r.approved = { at: now(), text: clip(goal, 300), standing: true };
      run = r;
      return loop(r);
    },
    /** A yes said while the run works, before its question (smoke test 4: "Send it" while the text was typed): it
     * answers the run's next question that sends what it typed; nothing else. */
    preApprove(text) {
      if (!run || !String(text || '').trim()) return false;
      run.approved = { at: now(), text: clip(text, 300) };
      return true;
    },
    /** Whether a run that sent is open just now (its next words go on with it). */
    continues: () => Boolean(ended?.sent && !run && !parked && now() - ended.at < LOOP_RESUME_MS),
    /** The app of the run open now (working, waiting, or just sent), '' when none. */
    openApp: () => String((run || parked?.run || (ended?.sent ? ended.run : null))?.app || ''),
    /** Whether a run is open: working, waiting on its question, or just sent. */
    open: () => Boolean(run || parked || (ended?.sent && now() - ended.at < LOOP_RESUME_MS)),
    /** Words said while a run goes on: they join the goal, and the run takes them at its next step. */
    correct(text) {
      if (!run || !String(text || '').trim()) return false;
      run.corrections.push(clip(text, 500));
      return true;
    },
    /** The reply to the run's question: a yes runs the step it asked about (main's spoken approval first), and the
     * run goes on with the answer in its history. */
    async answer(text) {
      const p = parked;
      if (!p) return null;
      parked = null;
      const r = p.run;
      run = r;
      r.started = now() - Math.min(now() - r.started, mostMs / 2);
      r.stepAt = now();
      const words = clip(text, 300);
      if (p.api) {
        // The server reads the answer: a yes to a call it asked about comes back as that call, by "confirmed".
        const sends = Boolean(p.local) || SENDS_TYPED.test(String(p.ask.args?.question || ''));
        const reply = p.ask.args?.confirm ? confirmReply(sends ? sendReplyWords(words) : words) : null;
        const yes = reply ? reply === 'yes' : YES.test(words) && !NO.test(words);
        // The options the question named: the answer as the one it means, when it means one.
        const option = optionSaid(words, p.ask.args?.options);
        r.history.push({ call: p.ask, ...(p.by ? { by: p.by } : {}), result: { ok: true, verified: true, changed: false, line: 'Asked.', answer: option || words, ...(option ? { said: words } : {}), yes } });
        if (reply === 'no') return leftIt(r);
        // A no with an instruction: the run goes on with it as a correction, nothing run on the no.
        if (reply === 'correction') r.corrections.push(words);
        // The run's own question after typing ("Done. Want me to send it?"): the yes sends it here.
        if (p.local && yes) {
          const line = await sendTyped(r, p.ask.args.confirm, 'confirmed', { question: p.ask.args.question, yes: words });
          if (line != null) return line;
        }
        return loop(r);
      }
      r.history.push({ step: p.ask, result: { ok: true, verified: true, changed: false, line: 'Asked.', answer: words }, ...(p.by ? { by: p.by } : {}) });
      const reply = p.ask.confirm_step ? confirmReply(words) : null;
      if (reply === 'yes' && grace) {
        // The grace on a yes, as in the API path: said first, then what was heard meanwhile decides.
        const action = graceAction(p.ask.question, null);
        const got = await Promise.resolve(grace({ action, question: clip(p.ask.question || '', 300), yes: words, said: GRACE_LINES[action] })).catch(() => null);
        if (got?.choice === 'stop') return leftIt(r, STOPPED_LINES[action]);
        if (got?.choice === 'change') { r.corrections.push(clip(got.words || '', 500)); return loop(r); }
        if (got?.choice !== 'proceed') return park(r, { ...p.ask, question: ASK_AGAIN }, null, true);
      }
      if (reply === 'yes') {
        await Promise.resolve(nav('confirm_spoken', {})).catch(() => null);
        const view = await read('');
        const result = await execute(r, p.ask.confirm_step, view);
        r.history.push({ step: p.ask.confirm_step, result });
        if (result.held) return finish(r, `${result.line} It's still waiting for your yes in the app.`);
      } else if (reply === 'no') {
        return leftIt(r);
      } else if (reply === 'correction') {
        r.corrections.push(words);
      }
      return loop(r);
    },
    /** Whether a run ended short of done just now, so a "yeah" or "keep going" goes on with it. */
    resumable: () => Boolean(ended && !run && !parked && now() - ended.at < LOOP_RESUME_MS),
    /** Goes on with the run that ended short: same goal and steps, the words as a correction, its time anew. */
    async resume(text) {
      const e = ended;
      ended = null;
      if (!e || run || parked) return null;
      const r = e.run;
      // A watch still going for its send lets go: the run goes on from here.
      r.watch = (r.watch || 0) + 1;
      if (String(text || '').trim()) r.corrections.push(clip(text, 500));
      // A fresh allowance of steps and time; the steps so far stay in its history.
      r.started = now();
      r.from = r.history.length;
      r.sent = null;
      r.stepAt = now();
      run = r;
      return loop(r);
    },
    /** Whether a run only watches its send now (nothing working, nothing asked). */
    watching: () => Boolean(ended?.sent && !run && !parked && now() - ended.at < LOOP_RESUME_MS),
    /** A new request that isn't the watching run's (the owner's 05:53 call): its watch ends quietly, its report never
     * said, and nothing more goes to it. */
    letGo() {
      if (!ended?.sent || run || parked) return false;
      ended.run.superseded = true;
      log?.({ intent: 'step_loop_let_go', run: ended.run.id });
      ended = null;
      return true;
    },
    /** When the last typing into a field that sends finished, once (the dev log's typed_to_speech_ms), else 0. */
    typedAt() { const at = typedAt; typedAt = 0; return at; },
    /** What the runs actually did: {line, asks} for "did you send it?" or "no, you didn't", else null. */
    status: () => statusOf(),
    stop() {
      if (run || parked) lastEnd = { at: now(), line: 'Stopped.', done: false, sent: false, typed: false, stopped: true };
      if (run) run.stop = true;
      if (ended?.run) ended.run.stop = true;
      if (parked?.run) parked.run.stop = true;
      run = null;
      parked = null;
      ended = null;
    },
    /** The call ended or began: every run stops, and nothing of an earlier call's runs is kept or answered for. */
    reset() { this.stop(); lastEnd = null; typedAt = 0; heardAt = 0; },
  };
}
