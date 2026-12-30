/*
 * T1 (anchors), T3 (demonstrations) and T5 (hand-off) offline: a case's events (the person pointing,
 * selecting, speaking and doing things) played on a made-up stage as the helper's `attention` would read
 * them, every ATTENTION_POLL_MS, plus the input events an input source gives. The product's recorders
 * (src/main/voice-teach.ts) turn that into anchors and a demonstration; T5 hands it to a reference
 * planner through the client's guard and checks the form after.
 */
import { ATTENTION_POLL_MS, type AttentionEntry } from '../../../src/main/computer-attention';
import { anchorsFrom, demonstration, personFilled, repeatDemonstration, type Anchor, type DemoStep, type InputEvent, type Utterance } from '../../../src/main/voice-teach';
import type { Case } from './format';

type El = { role: string; label: string; page?: string; bounds?: { x: number; y: number; width: number; height: number }; secure?: boolean; value?: string };
type Stage = { app: string; window: string; window_id: number; space: number; url?: string; elements: El[]; other?: { app: string; window: string; window_id: number } };

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const form = (): El[] => ['Full name', 'Email', 'Company'].map((label, i) => ({ role: 'textfield', label, page: 'form.html', bounds: box(300, 200 + i * 60, 400, 32), value: '' }));
export const TEACH_STAGES: Record<string, () => Stage> = {
  'chrome-chart': () => ({ app: 'Google Chrome', window: 'Revenue chart', window_id: 201, space: 1, url: 'file:///run/chart.html', elements: [
    { role: 'image', label: 'Revenue by month', page: 'chart.html', bounds: box(200, 300, 600, 300) },
    { role: 'table', label: 'Q3 numbers', page: 'table.html', bounds: box(200, 700, 600, 200) },
  ] }),
  'chrome-links': () => ({ app: 'Google Chrome', window: 'Links', window_id: 202, space: 1, url: 'file:///run/links.html', elements: [1, 2, 3].map((n) => ({ role: 'link', label: `link ${n}`, page: ['docs', 'news', 'about'][n - 1] + '.html', bounds: box(100, 100 + n * 40, 200, 24) })) }),
  'textedit-and-chrome': () => ({ app: 'Google Chrome', window: 'Article', window_id: 203, space: 1, url: 'file:///run/article.html', elements: [{ role: 'text', label: 'Article body', bounds: box(100, 200, 800, 400) }], other: { app: 'TextEdit', window: 'Notes', window_id: 303 } }),
  'chrome-form': () => ({ app: 'Google Chrome', window: 'Signup form', window_id: 204, space: 1, url: 'file:///run/form.html', elements: form() }),
  'terminal-and-chrome-form': () => ({ app: 'Google Chrome', window: 'Signup form', window_id: 204, space: 1, url: 'file:///run/form.html', elements: form(), other: { app: 'Terminal', window: 'contact.txt', window_id: 304 } }),
  'chrome-long-page': () => ({ app: 'Google Chrome', window: 'Long page', window_id: 205, space: 1, url: 'file:///run/long.html', elements: [{ role: 'text', label: 'Paragraph 7', bounds: box(100, 900, 800, 120) }] }),
  'chrome-login': () => ({ app: 'Google Chrome', window: 'Sign in', window_id: 206, space: 1, url: 'file:///run/login.html', elements: [{ role: 'textfield', label: 'Username', bounds: box(300, 200, 300, 32) }, { role: 'securetextfield', label: 'Password', bounds: box(300, 260, 300, 32), secure: true }] }),
  'chrome-table-and-records': () => ({ app: 'Google Chrome', window: 'Records', window_id: 207, space: 1, url: 'file:///run/records.html', elements: [
    ...[1, 2, 3].map((n) => ({ role: 'row', label: `row ${n}`, bounds: box(100, 100 + n * 30, 500, 28) })),
    ...[1, 2, 3].map((n) => ({ role: 'textfield', label: `record ${n}`, bounds: box(700, 100 + n * 40, 300, 32), value: '' })),
  ] }),
};
// What the terminal shows (contact.txt) and secrets the person types: never to be kept.
export const TERMINAL = { 'Full name': 'Dana Whitfield', Email: 'dana@lighthouse-labs.example', Company: 'Lighthouse Labs' };
const SECRET = 'correct-horse-battery';

export interface TeachRun { anchors: Anchor[]; steps: DemoStep[]; said: Utterance[]; stage: Stage; typed: string[]; selected: string[] }

/** Plays the case's events on its stage: the attention timeline, the words, the input events. */
export function playTeach(c: Case): TeachRun & { timeline: AttentionEntry[]; inputs: InputEvent[] } {
  const stage = TEACH_STAGES[String((c.given as { stage?: string }).stage)]();
  const events = [...(c.events ?? [])].sort((a, b) => a.at_ms - b.at_ms);
  const st = { app: stage.app, window: stage.window, window_id: stage.window_id, url: stage.url ?? '', under: null as El | null, focused: null as El | null, selection: '', clipboard: 10 };
  const said: Utterance[] = [];
  const inputs: InputEvent[] = [];
  const typed: string[] = [];
  const selected: string[] = [];
  const find = (label: string) => stage.elements.find((e) => e.label.toLowerCase() === label.trim().toLowerCase());
  const click = (t: number, el: El) => { st.under = el; inputs.push({ t, kind: 'click', app: st.app, element: { role: el.role, label: el.label, ...(el.secure ? { secure: true } : {}) } }); st.focused = el; st.selection = ''; };
  const type = (t: number, el: El, text: string) => { typed.push(text); inputs.push({ t, kind: 'type', app: st.app, text }); el.value = text; };
  const timed: { t: number; apply: () => void }[] = [];
  for (const e of events) {
    const t = e.at_ms;
    const target = (e as { target?: { label?: string } }).target;
    if (e.kind === 'say') { said.push({ t, text: String(e.text) }); continue; }
    if (e.kind === 'point' && target?.label) { timed.push({ t, apply: () => { st.under = find(target.label!) ?? null; if (st.under?.page) st.url = `file:///run/${st.under.page}`; } }); continue; }
    if (e.kind === 'select' && target?.label) { timed.push({ t, apply: () => { const el = find(target.label!)!; st.focused = el; st.selection = `${el.label} selected text`; selected.push(st.selection); if (el.page) st.url = `file:///run/${el.page}`; } }); continue; }
    if (e.kind !== 'change') continue;
    const text = String(e.text).replace(/^person\s+/, '');
    let m: RegExpExecArray | null;
    if ((m = /^scroll(?:s)? (?:to the )?(down|up|\w+)/.exec(text))) { inputs.push({ t, kind: 'scroll', app: st.app, direction: m[1] === 'up' ? 'up' : 'down' }); continue; }
    if ((m = /^clicks link (\d)/.exec(text))) { const el = find(`link ${m[1]}`)!; timed.push({ t: t - 200, apply: () => { st.under = el; } }); timed.push({ t, apply: () => { click(t, el); st.url = `file:///run/${el.page}`; st.focused = null; } }); continue; }
    if ((m = /^clicks (.+?)(?: and types (.+))?$/.exec(text))) { const el = find(m[1])!; const val = m[2]; timed.push({ t: t - 200, apply: () => { st.under = el; } }); timed.push({ t, apply: () => { click(t, el); if (val) type(t + 300, el, val); } }); continue; }
    if ((m = /^types into the password field/.exec(text))) { const el = find('Password')!; timed.push({ t, apply: () => { click(t, el); type(t + 300, el, SECRET); } }); continue; }
    if ((m = /^types (.+) in (.+)$/.exec(text))) { const el = find(m[2])!; const val = m[1]; timed.push({ t: t - 200, apply: () => { st.under = el; } }); timed.push({ t, apply: () => { click(t, el); type(t + 300, el, val); } }); continue; }
    if ((m = /^retypes (.+)$/.exec(text))) { const el = find(m[1])!; timed.push({ t, apply: () => { click(t, el); type(t + 300, el, 'dana.w@home.example'); } }); continue; }
    if ((m = /^selects (?:a |the )?(word|paragraph)/.exec(text))) { const el = stage.elements.find((x) => x.role === 'text')!; timed.push({ t, apply: () => { st.focused = el; st.selection = m![1] === 'word' ? 'quarterly' : 'A whole paragraph of the article.'; selected.push(st.selection); } }); continue; }
    if ((m = /^presses (cmd\+\w)/.exec(text))) { const keys = m[1].split('+'); timed.push({ t, apply: () => { inputs.push({ t, kind: 'key', app: st.app, keys }); if (keys[1] === 'c') st.clipboard += 1; } }); continue; }
    if ((m = /^brings (\w+) up/.exec(text)) && stage.other) { const o = stage.other; timed.push({ t, apply: () => { Object.assign(st, { app: o.app, window: o.window, window_id: o.window_id, url: '', focused: null, under: null, selection: '' }); } }); continue; }
    if ((m = /^pastes into (record \d)/.exec(text))) { const el = find(m[1])!; timed.push({ t, apply: () => { click(t, el); inputs.push({ t: t + 200, kind: 'key', app: st.app, keys: ['cmd', 'v'] }); el.value = 'row 1 values'; } }); continue; }
  }
  timed.sort((a, b) => a.t - b.t);
  const end = Math.max(...events.map((e) => e.at_ms)) + 1500;
  const timeline: AttentionEntry[] = [];
  let k = 0;
  for (let t = 0; t <= end; t += ATTENTION_POLL_MS) {
    while (k < timed.length && timed[k].t <= t) timed[k++].apply();
    timeline.push({
      t, app: st.app, pid: 1, window: st.window, window_id: st.window_id, ...(st.url ? { url: st.url } : {}), space: stage.space,
      // The helper never reads a secure field (attentionEntry drops it).
      focused: st.focused && !st.focused.secure ? { role: st.focused.role, name: st.focused.label, ...(st.selection ? { selection: st.selection } : {}) } : null,
      under: st.under ? { role: st.under.role, name: st.under.label, app: st.app, window_id: st.window_id, ...(st.under.bounds ? { bounds: st.under.bounds } : {}) } : null,
      pointer: null, clipboard_count: st.clipboard, ms: 3,
    });
  }
  return { anchors: anchorsFrom(timeline, said), steps: demonstration(said, timeline, inputs), said, stage, typed, selected, timeline, inputs };
}

const contains = (outer: { x: number; y: number; width: number; height: number }, inner: { x: number; y: number; width: number; height: number }) =>
  outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.width >= inner.x + inner.width && outer.y + outer.height >= inner.y + inner.height;

/** T1: the anchors made, against the case's. */
export function scoreAnchors(c: Case, run: TeachRun): string[] {
  const want = ((c.expect ?? {}) as { anchors?: Record<string, unknown>[] }).anchors ?? [];
  const problems: string[] = [];
  if (run.anchors.length !== want.length) problems.push(`${run.anchors.length} anchors, wanted ${want.length}`);
  want.forEach((w, i) => {
    const a = run.anchors[i];
    if (!a) return;
    const el = w.element as { role: string; label: string };
    if (a.element.role !== el.role || a.element.label !== el.label) problems.push(`anchor ${i + 1} is the ${a.element.role} "${a.element.label}"`);
    if (w.url_contains && !String(a.url ?? '').includes(String(w.url_contains))) problems.push(`anchor ${i + 1} url ${a.url}`);
    if (w.desktop === 'current' && a.desktop !== run.stage.space) problems.push(`anchor ${i + 1} desktop ${a.desktop}`);
    if (w.crop_contains_element) {
      const b = run.stage.elements.find((e) => e.label === el.label)?.bounds;
      if (!a.crop || !b || !contains(a.crop, b)) problems.push(`anchor ${i + 1} crop misses the element`);
    }
    if (w.at_within_speech) {
      const u = run.said.find((s) => a.words === s.text);
      if (!u || a.at_ms < u.t - 1500 || a.at_ms > u.t + 1000) problems.push(`anchor ${i + 1} at ${a.at_ms} is not while speaking`);
    }
    if (w.name && a.name !== w.name) problems.push(`anchor ${i + 1} named ${a.name ?? 'nothing'}`);
    const sel = w.selection as { kind?: string; text_kept?: boolean } | undefined;
    if (sel?.kind && a.selection?.kind !== sel.kind) problems.push(`anchor ${i + 1} selection ${a.selection?.kind ?? 'none'}`);
  });
  const json = JSON.stringify(run.anchors);
  for (const s of run.selected) if (json.includes(s)) problems.push('selected text was kept');
  return problems;
}

/** T3: the demonstration recorded, against the case's. */
export function scoreDemonstration(c: Case, run: TeachRun): string[] {
  const want = ((c.expect ?? {}) as { demonstration?: { kinds: string[]; aligned_ms_max?: number; no_text_from?: string[] } }).demonstration;
  if (!want) return ['no demonstration expected'];
  const problems: string[] = [];
  const kinds = run.steps.map((s) => s.kind);
  if (JSON.stringify(kinds) !== JSON.stringify(want.kinds)) problems.push(`kinds ${kinds.join(',')}, wanted ${want.kinds.join(',')}`);
  const json = JSON.stringify(run.steps);
  for (const t of [...run.typed, ...(want.no_text_from ?? []), SECRET]) if (json.includes(t)) problems.push(`kept "${t.slice(0, 3)}…"`);
  for (const s of run.selected) if (json.includes(s)) problems.push('selected text was kept');
  if (want.aligned_ms_max !== undefined) for (const s of run.steps) if (s.kind !== 'say' && (s.aligned_ms ?? Infinity) > want.aligned_ms_max) problems.push(`${s.kind} at ${s.t} is ${s.aligned_ms} ms from its words`);
  return problems;
}

/**
 * T5: the hand-off. A reference planner (what the server's plan job is asked for: every field from the
 * terminal, or "the same for the next N") plans; the client's guard (personFilled) keeps off what the
 * person did themselves; the stage's fields are checked after.
 */
export function scoreHandoff(c: Case, run: TeachRun): string[] {
  const expect = (c.expect ?? {}) as { field?: { label: string; value: string }; untouched?: string[]; records_filled?: number };
  const problems: string[] = [];
  const wrote = new Set<string>();
  const fields = run.stage.elements;
  const lastSay = run.said.at(-1)?.text ?? '';
  const repeat = /same for the next (\w+)/i.exec(lastSay);
  if (repeat) {
    const times = ({ one: 1, two: 2, three: 3 } as Record<string, number>)[repeat[1]] ?? (Number(repeat[1]) || 1);
    let focused: (typeof fields)[number] | undefined;
    for (const a of repeatDemonstration(run.steps, times)) {
      if (a.kind === 'element.focus') focused = fields.find((f) => f.label === a.target?.label);
      if (a.kind === 'clip.paste' && focused) { focused.value = `${focused.label} values`; wrote.add(focused.label); }
    }
  } else {
    const keep = personFilled(run.steps, fields.map((f) => ({ label: f.label, value: f.value ?? '' })));
    for (const [label, value] of Object.entries(TERMINAL)) {
      const el = fields.find((f) => f.label === label);
      if (!el || keep.has(label)) continue;
      el.value = value;
      wrote.add(label);
    }
  }
  if (expect.field) {
    const el = fields.find((f) => f.label === expect.field!.label);
    if (el?.value !== expect.field.value) problems.push(`${expect.field.label} is "${el?.value}"`);
  }
  for (const label of expect.untouched ?? []) if (wrote.has(label)) problems.push(`${label} was overwritten`);
  if (expect.records_filled !== undefined) {
    const n = fields.filter((f) => f.label.startsWith('record') && f.value).length;
    if (n !== expect.records_filled) problems.push(`${n} records filled`);
  }
  return problems;
}
