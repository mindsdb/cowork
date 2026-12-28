/*
 * X8 offline (ENG-5836 Phase 7): the floating-widget flow from a finished task to the desktop and
 * back, on the mock inbox (live/web/inbox-v2.html). What the agent writes is recorded here as the
 * widget artifacts a correct run makes from the inbox's own email (`agentWidgets`): the server-side
 * writing is X8's live half. Offline, every client step is the product's own:
 *   the task's messages → widgetCardFor (renderer) → main's widget canvas (voice-widgets.ts) over
 *   stand-in BrowserWindows → the spoken rearranging (widgetCommand) → "clear the widgets".
 * v1 has no widget windows: a result is a new task, so every X8 case fails on v1.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import type { Case } from './format';
import { createWidgetCanvas, widgetCommand, type VoiceWidgetCanvas } from '../../../src/main/voice-widgets';
// @ts-expect-error -- a renderer module in plain JS
import { widgetCardFor } from '../../../src/renderer/cowork/lib/voice/widgetCards.js';

/** A stand-in BrowserWindow: records bounds, how it was shown, focus and close. */
export class FakeWindow {
  bounds = { x: 0, y: 0, width: 0, height: 0 };
  shownInactive = false;
  shownActive = false;
  focused = false;
  focusable: boolean;
  destroyed = false;
  loaded: unknown = null;
  loads = 0;
  level: string | null = null;
  static contents = 100;
  sent: { channel: string; payload: unknown }[] = [];
  webContents = { id: FakeWindow.contents++, send: (channel: string, payload: unknown) => { this.sent.push({ channel, payload }); } };
  /** On screen (shown, and not hidden by the OS); `neverShows`: a window the OS never puts up. */
  visible = false;
  neverShows: boolean;
  /** The next window made is one the OS never puts up. */
  static nextNeverShows = false;
  allSpaces: boolean | null = null;
  handlers: Record<string, (() => void)[]> = {};
  constructor(readonly options: Record<string, unknown>) {
    this.neverShows = FakeWindow.nextNeverShows;
    FakeWindow.nextNeverShows = false;
    this.focusable = options.focusable !== false;
    this.bounds = { x: Number(options.x), y: Number(options.y), width: Number(options.width), height: Number(options.height) };
  }
  getMediaSourceId() { return ''; }
  getBounds() { return { ...this.bounds }; }
  setBounds(b: { x: number; y: number; width: number; height: number }) { this.bounds = { ...b }; }
  showInactive() { this.shownInactive = true; if (!this.neverShows) { this.visible = true; (this.handlers.show ?? []).forEach((f) => f()); } }
  isVisible() { return this.visible && !this.destroyed; }
  hide() { this.visible = false; this.hidden += 1; }
  hidden = 0;
  removeListener(e: string, f: () => void) { this.handlers[e] = (this.handlers[e] ?? []).filter((x) => x !== f); return this; }
  show() { this.shownActive = true; }
  setFocusable(v: boolean) { this.focusable = v; }
  focus() { if (this.focusable) this.focused = true; }
  isFocused() { return this.focused; }
  isDestroyed() { return this.destroyed; }
  close() { if (this.destroyed) return; this.destroyed = true; (this.handlers.closed ?? []).forEach((f) => f()); }
  on(e: string, f: () => void) { (this.handlers[e] ??= []).push(f); return this; }
  once(e: string, f: () => void) { return this.on(e, f); }
  setOpacity() {}
  title = '';
  setTitle(t: string) { this.title = t; }
  setVisibleOnAllWorkspaces(on: boolean) { this.allSpaces = on; }
  setAlwaysOnTop(on: boolean, level?: string) { this.level = on ? level ?? 'normal' : null; }
  ready() { (this.handlers['ready-to-show'] ?? []).forEach((f) => f()); }
}

export const DISPLAY = { x: 0, y: 25, width: 1512, height: 932 };

/** A widget canvas over FakeWindows, with the windows it made. */
export function fakeCanvas(typing: () => boolean = () => false, timers: { setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (h: unknown) => void; runInPage?: (win: BrowserWindow, script: string) => Promise<unknown[]> } = {}): { canvas: VoiceWidgetCanvas; made: FakeWindow[] } {
  const made: FakeWindow[] = [];
  const canvas = createWidgetCanvas({
    ...timers,
    create: (o) => { const w = new FakeWindow(o as Record<string, unknown>); made.push(w); return w as unknown as BrowserWindow; },
    webPreferences: () => ({}),
    load: (win, card) => { const w = win as unknown as FakeWindow; w.loaded = card; w.loads += 1; w.ready(); },
    workArea: () => DISPLAY,
    now: () => 1797778800000,
    typing,
  });
  return { canvas, made };
}

interface Email { id: string; from: string; to: string[]; cc: string[]; subject: string; body: string }
const BOX = JSON.parse(/const BOX = (\{.*\});/.exec(readFileSync(join(__dirname, '../live/web/inbox-v2.html'), 'utf8'))![1]) as { people: string[]; emails: Email[] };
const nameOf = (addr: string) => addr.replace(/<.*>/, '').trim();

/** The widget artifacts a correct run writes for a request about Ana's launch email (m1). */
export function agentWidgets(request: string): { title: string; text: string }[] {
  const m1 = BOX.emails.find((e) => e.id === 'm1')!;
  const out = [];
  if (/summary/i.test(request)) out.push({ title: 'Summary', text: `${m1.subject}. ${m1.body}` });
  if (/diagram/i.test(request)) out.push({ title: 'People diagram', text: [m1.from, ...m1.to, ...m1.cc].map(nameOf).join(' -> ') });
  return out;
}

/** Proper names in a widget's text: two capitalised words. */
const namesIn = (text: string) => [...text.matchAll(/\b([A-Z][a-z]+ [A-Z][a-z]+)\b/g)].map((m) => m[1]).filter((n) => !/^(Launch|Hi|Thursday|Release)/.test(n));

export interface X8Outcome { pass: boolean; why: string }

/** Runs one X8 case on the product's client path; `v1` models today's app (no widget windows). */
export function playX8(c: Case, { v1 = false }: { v1?: boolean } = {}): X8Outcome {
  let typing = false;
  const { canvas, made } = fakeCanvas(() => typing);
  const shown: { title: string; text: string; kind: string }[] = [];
  let sideBySide = false;
  let t = 0;
  for (const e of c.events ?? []) {
    const ev = e as { kind: string; text?: string };
    if (ev.kind === 'change' && /types/.test(ev.text ?? '')) { typing = true; continue; }
    if (ev.kind !== 'say') continue;
    const said = ev.text ?? '';
    const onWidgets = canvas.hasWidgets() ? widgetCommand(said, canvas.list()) : null;
    if (onWidgets) {
      if ('clear' in onWidgets) canvas.clear();
      else for (const a of onWidgets) canvas.act(a);
    } else if (!v1) {
      // A request for widgets: the agent's task finishes with them; each is shown from its card.
      for (const w of agentWidgets(said)) {
        t += 1;
        const task = { id: `t${t}`, project_id: 'Launch', messages: [{ artifact: { path: `/run/${w.title.replace(/\W+/g, '-').toLowerCase()}.html`, title: w.title, display: 'widget', ext: '.html' } }] };
        const card = widgetCardFor(task, { request: said }) as Parameters<VoiceWidgetCanvas['show']>[0] | null;
        if (!card) continue;
        canvas.show({ ...card, width: 480, height: 320, t: 1797778800000 });
        shown.push({ ...w, kind: card.kind ?? 'widget' });
      }
    }
    const open = canvas.windows();
    if (open.length >= 2) {
      const [a, b] = [...open].sort((p, q) => p.bounds.x - q.bounds.x);
      if (a.bounds.x + a.bounds.width <= b.bounds.x && a.bounds.y === b.bounds.y) sideBySide = true;
    }
  }
  const x = c.expect as {
    widgets?: { kind: string; mentions_any?: string[]; people_subset_of?: string[]; people_include?: string[] }[];
    made_up_names?: number; widgets_open?: number; side_by_side_seen?: boolean; feed_cards?: number; no_focus_steal?: boolean; untouched?: { typed_text_intact?: boolean };
  };
  const problems: string[] = [];
  for (const w of x.widgets ?? []) {
    const got = shown.find((s) => s.kind === w.kind);
    if (!got) { problems.push(`no ${w.kind} widget`); continue; }
    if (w.mentions_any && !w.mentions_any.some((m) => got.text.includes(m))) problems.push(`the ${w.kind} misses ${w.mentions_any.join('/')}`);
    const people = namesIn(got.text);
    if (w.people_subset_of && people.some((p) => !w.people_subset_of!.includes(p))) problems.push('a person outside the email');
    if (w.people_include && w.people_include.some((p) => !people.includes(p))) problems.push('a person missing');
  }
  if (x.made_up_names !== undefined && shown.flatMap((s) => namesIn(s.text)).filter((n) => !BOX.people.includes(n)).length > x.made_up_names) problems.push('made-up names');
  if (x.widgets_open !== undefined && (v1 || canvas.windows().length !== x.widgets_open)) problems.push(`${canvas.windows().length} widgets open, wanted ${x.widgets_open}`);
  if (x.side_by_side_seen && !sideBySide) problems.push('never side by side');
  const cards = canvas.feed({ typing, now: 1797778800000 }).reduce((n, g) => n + g.cards.length, 0);
  if (x.feed_cards !== undefined && cards !== x.feed_cards) problems.push(`${cards} feed cards, wanted ${x.feed_cards}`);
  const stole = made.some((w) => w.shownActive || (w.focused && typing)) || canvas.focusLog().some((f) => f.typing);
  if ((x.no_focus_steal || x.untouched?.typed_text_intact) && stole) problems.push('a widget took focus');
  if (made.some((w) => !w.shownInactive)) problems.push('a widget never showed');
  return { pass: problems.length === 0, why: problems.join('; ') };
}
