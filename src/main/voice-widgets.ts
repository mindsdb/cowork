/*
 * Floating widgets (ENG-5836 Phase 7): a result from the call (a summary, a diagram, any widget
 * artifact) shown on the desktop in a window of its own, the way the "Talk to your Mac" pill is
 * (computer-widget-window.ts): frameless, a panel, shown inactive, never taking focus while the person
 * types. The canvas model (voice-canvas.ts) decides where each goes and what each window action does;
 * this mirrors it onto real BrowserWindows (setBounds, showInactive, focus, close) and gives the world
 * model their window numbers, so they are `cowork_widget` windows that voice window actions reach.
 *
 * Each widget is a card in the voice feed too, and stays one after its window closes.
 */
import { healthLog } from './app-health';
import type { BrowserWindow, BrowserWindowConstructorOptions, Rectangle, WebPreferences } from 'electron';
import { IPC } from '../shared/ipc-channels';
import type { DockItem, DockOp } from '../shared/widget-dock';
import { createCanvasModel, type CanvasAction, type CanvasContext, type CanvasOp, type Rect, type ShowRequest, type WidgetCanvas } from './voice-canvas';

/** What a widget window shows: a widget artifact of a task, by its path (the artifact viewer's own loader). */
export interface WidgetCard extends Omit<ShowRequest, 'id'> {
  title: string;
  artifact: { path: string; mtime?: number; draftUrl?: string };
  /** A widget still being made (W4, the owner's 03:50 smoke test): its window streams the task's progress, and the real
   * widget for the same goal swaps in place when it lands. */
  generating?: boolean;
  /** Which version of the artifact this is (the renderer's: the message it came in, and its mtime): a show of the
   * version a window already has reloads nothing. */
  version?: string;
}

/** One line of a generating widget's progress, or its end: the window's HUD stream (IPC.VOICE_WIDGET_PROGRESS).
 * `overlay: 'start'` (with `title`): a change to a widget that is already on screen began; its page lays the HUD over the
 * widget it shows until the new version replaces it, or the change fails and the old one stays. */
/** One step in a generating widget's HUD, kept by its key and updated in place (the renderer's progressLines). */
export const HUD_KINDS = ['message', 'skill', 'code', 'tool', 'other'] as const;
export interface HudEntry { key: string; kind: typeof HUD_KINDS[number]; icon: string; text: string; status: 'running' | 'done' | 'failed' }
export interface WidgetProgress { line?: string; entry?: HudEntry; t?: number; status?: 'running' | 'done' | 'failed'; reason?: string; overlay?: 'start'; title?: string }

/** The window's construction options. Pure, so a test pins them: a frameless panel that never activates on show. */
export function widgetCanvasWindowOptions(bounds: Rectangle, webPreferences: WebPreferences): BrowserWindowConstructorOptions {
  return {
    ...bounds,
    type: 'panel',
    frame: false,
    // It takes focus only when the person clicks it, or a voice "focus it" while they aren't typing.
    focusable: false,
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    // Above the app in front, without Cowork coming forward (the owner's feedback: showing one brought the main
    // window up with it). A panel at the floating level shows over other apps while Cowork stays behind.
    alwaysOnTop: true,
    // The HUD panel (artifact-widget.css) is glass: the window is clear and the OS blurs what is behind it
    // (vibrancy on macOS, acrylic on Windows 11); the page tints it and draws its own glow, so no OS shadow.
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    ...(process.platform === 'darwin' ? { vibrancy: 'hud' as const, visualEffectState: 'active' as const } : {}),
    ...(process.platform === 'win32' ? { backgroundMaterial: 'acrylic' as const } : {}),
    show: false,
    webPreferences,
  };
}

/** The most of the screen's height a widget takes; beyond it, it scrolls inside. */
export const WIDGET_MAX_SCREEN = 0.8;
export const WIDGET_MIN_HEIGHT = 120;

/** A widget window's height for its content's height: the content, within WIDGET_MIN_HEIGHT and 80% of the work area. */
export function fitHeight(content: number, workArea: Rect): number | null {
  if (typeof content !== 'number' || !Number.isFinite(content) || content <= 0) return null;
  return Math.max(WIDGET_MIN_HEIGHT, Math.min(Math.floor(workArea.height * WIDGET_MAX_SCREEN), Math.ceil(content)));
}

/** What a widget's page asks of its own window. */
/** The most fits a widget window takes in a second (a page that follows its own window's height loops). */
export const FIT_MOST = 8;
export type WidgetWindowOp = 'fit' | 'close' | 'ask' | 'open' | 'focus' | 'blur' | 'minimize' | 'move';
export interface WidgetWindowCard { card_id?: string; goal_id?: string; title?: string; kind?: string; artifact?: WidgetCard['artifact']; generating?: boolean; version?: string; updating?: boolean }

/** The window number (macOS CGWindowID) from BrowserWindow.getMediaSourceId ("window:123:0"), or null. */
export function windowNumberOf(mediaSourceId: string): number | null {
  const m = /^window:(\d+):/.exec(String(mediaSourceId || ''));
  return m ? Number(m[1]) : null;
}

export interface WidgetCanvasDeps {
  create(options: BrowserWindowConstructorOptions): BrowserWindow;
  webPreferences(): WebPreferences;
  /** Loads the widget page for a card into its window. */
  load(win: BrowserWindow, card: WidgetCard): void;
  /** The work area of the display the widgets go on. */
  workArea(): Rect;
  now(): number;
  /** Whether the person is typing now (keys in the last moment): a widget never takes focus then. */
  typing(): boolean;
  /** Timers, for the wait until a shown window is really visible (tests give their own). */
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  /** Runs a script in every frame of a widget's page, the answers in frame order (tests give their own). */
  runInPage?(win: BrowserWindow, script: string): Promise<unknown[]>;
  /** The dock (widget-dock.ts): the minimized widgets changed; a widget just minimized from this point (its window's
   *  centre, in global points), for its dot's flight into the orb. */
  dock?: { changed(items: DockItem[]): void; flewIn(id: number, at: { x: number; y: number }): void; flewOut?(id: number, at: { x: number; y: number }): boolean };
}

/** How long a page has to fold itself, by voice, before main hides its window anyway; and a restore's dot flight. */
export const VOICE_FOLD_WAIT_MS = 1200;
export const VOICE_FLIGHT_MS = 700;

/** A scroll or a press inside a widget's own page (W5), by voice. */
export type WidgetInput = { op: 'scroll'; dir: 'up' | 'down'; amount: 'bit' | 'page' | 'top' | 'bottom' } | { op: 'click'; label: string } | { op: 'set'; label: string; value: string };
/** What a page answers for an input: whether it found its target, whether anything moved, and what shows after. */
export interface WidgetInputRead { found: boolean; moved?: boolean; at?: 'top' | 'bottom' | null; shows?: string[]; pressed?: string; changed?: string[]; control?: string; value?: string; min?: string; max?: string; options?: string[] }

/**
 * A widget's control set to a value said (W5, widget_set), run inside the widget's page (its source goes in the
 * page script, so it reads nothing outside `doc`). The control by its label: its aria-label, aria-labelledby, its
 * <label>, or the text just before it; the only one when there is one. An option is matched by its label or its value
 * under the same folding (case, accents and punctuation aside; the whole name first, then the one option that holds
 * it): the owner's 11:40 call set a <select> to "Exponential" by value when its option's value was another word, so it
 * chose nothing. A custom dropdown (role combobox or listbox) is opened and its option pressed. The read back is the
 * option shown after: the selected option's label, never its value.
 */
export function widgetSetInPage(doc: Document, input: { label: string; value: string }): WidgetInputRead | Promise<WidgetInputRead> {
  const fold = (v: unknown) => String(v ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const shown = (e: Element) => e.getBoundingClientRect().height > 0 || (e as HTMLElement).offsetParent !== null || !!e.getClientRects?.().length;
  const textOf = (e: Element | null | undefined) => String(e ? (e as HTMLElement).innerText || e.textContent || '' : '').trim().replace(/\s+/g, ' ');
  const byIds = (ids: string | null) => (ids || '').split(/\s+/).map((id) => doc.getElementById(id)).filter((x): x is HTMLElement => !!x);
  const nameOf = (e: Element) => (e.getAttribute('aria-label') || byIds(e.getAttribute('aria-labelledby')).map(textOf).join(' ')
    || ((e as HTMLInputElement).labels && (e as HTMLInputElement).labels![0] && textOf((e as HTMLInputElement).labels![0]))
    || textOf(e.previousElementSibling) || e.getAttribute('name') || e.id || '').trim();
  const custom = '[role=combobox], [role=listbox], [aria-haspopup=listbox]';
  const controls = Array.from(doc.querySelectorAll(`input, select, textarea, ${custom}`))
    .filter((e) => shown(e) && (e as HTMLInputElement).type !== 'hidden' && !(e.matches('[role=listbox]') && e.closest('[role=combobox]')));
  const said = fold(input.label);
  const words = said.split(' ').filter((w) => w.length > 2 && !['the', 'slider', 'control', 'field', 'box', 'value', 'selector', 'dropdown', 'menu'].includes(w));
  const el = controls.find((e) => fold(nameOf(e)) === said) || controls.find((e) => words.length > 0 && words.every((w) => fold(nameOf(e)).includes(w))) || (controls.length === 1 ? controls[0] : null);
  if (!el) return { found: false };
  const control = nameOf(el).slice(0, 80);
  const want = fold(input.value);
  // The option meant: its whole label or value; else the one option whose label holds the words.
  const pick = <T extends object>(list: T[], label: (o: T) => string, value: (o: T) => string): T | undefined => list.find((o) => fold(label(o)) === want || fold(value(o)) === want)
    ?? (() => { const holds = list.filter((o) => want.length > 0 && fold(label(o)).includes(want)); return holds.length === 1 ? holds[0] : undefined; })();
  const fire = (e: Element) => { e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); };
  if (el.tagName === 'SELECT') {
    const sel = el as HTMLSelectElement;
    const options = Array.from(sel.options);
    const labelOf = (o: HTMLOptionElement) => (o.label || o.text || '').trim();
    const opt = pick(options, labelOf, (o) => o.value);
    const now = () => labelOf(sel.options[sel.selectedIndex] ?? ({ label: '', text: '' } as HTMLOptionElement));
    if (!opt) return { found: true, control, value: now(), options: options.map(labelOf).filter(Boolean).slice(0, 12) };
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, opt.value);
    fire(sel);
    return { found: true, control, value: now() };
  }
  if (el.matches(custom)) {
    const listOf = () => [el, ...byIds(el.getAttribute('aria-controls')), ...byIds(el.getAttribute('aria-owns'))]
      .flatMap((x) => Array.from(x.querySelectorAll('[role=option]'))).filter((o, i, all) => all.indexOf(o) === i);
    const press = (x: Element) => { for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) x.dispatchEvent(new MouseEvent(t, { bubbles: true })); (x as HTMLElement).click(); };
    const current = () => { const on = listOf().find((o) => o.getAttribute('aria-selected') === 'true'); return on ? textOf(on) : ((el as HTMLInputElement).value ?? textOf(el)); };
    const choose = (): WidgetInputRead => {
      const options = listOf();
      const opt = pick(options, textOf, (o) => o.getAttribute('data-value') || o.getAttribute('value') || '');
      if (!opt) return { found: true, control, value: current(), options: options.map(textOf).filter(Boolean).slice(0, 12) };
      press(opt);
      fire(el);
      return { found: true, control, value: current() };
    };
    if (listOf().some(shown) || el.getAttribute('aria-expanded') === 'true') return choose();
    press(el);
    return new Promise((done) => setTimeout(() => done(choose()), 120));
  }
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, String(input.value));
  fire(el);
  const box = el as HTMLInputElement;
  return { found: true, control, value: String(box.value), min: box.min || undefined, max: box.max || undefined };
}

/**
 * The script a widget page runs for an input. It looks only at the page's own elements: the biggest scrollable area
 * (or the page) for a scroll, the element whose text or label is the one said for a press. It answers what it saw:
 * the first and last lines in view after a scroll, the lines that newly show after a press.
 */
export function widgetInputScript(input: WidgetInput): string {
  const body = `(() => {
    const input = ${JSON.stringify(input)};
    const text = (e) => String(e.getAttribute && e.getAttribute('aria-label') || e.innerText || e.textContent || '').trim().replace(/\\s+/g, ' ');
    const inView = (box) => [...document.querySelectorAll('li, tr, [role=row], [role=listitem], p, h1, h2, h3, button, a, td, span')]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.bottom > box.top && r.top < box.bottom && !e.querySelector('li, tr, [role=row], p'); })
      .map(text).filter((t) => t && t.length < 120);
    if (input.op === 'scroll') {
      const all = [document.scrollingElement, ...document.querySelectorAll('*')].filter((e) => e && e.scrollHeight > e.clientHeight + 4 && (e === document.scrollingElement || /auto|scroll/.test(getComputedStyle(e).overflowY)));
      if (!all.length) return { found: false };
      const area = all.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
      const before = area.scrollTop;
      const step = input.amount === 'bit' ? area.clientHeight * 0.3 : area.clientHeight * 0.9;
      area.scrollTop = input.amount === 'top' ? 0 : input.amount === 'bottom' ? area.scrollHeight : before + (input.dir === 'up' ? -step : step);
      const box = area === document.scrollingElement ? { top: 0, bottom: innerHeight } : area.getBoundingClientRect();
      const at = area.scrollTop <= 0 ? 'top' : area.scrollTop + area.clientHeight >= area.scrollHeight - 2 ? 'bottom' : null;
      return { found: true, moved: area.scrollTop !== before, at, shows: inView(box) };
    }
    const said = String(input.label || '').trim().toLowerCase();
    if (input.op === 'set') return (${widgetSetInPage.toString()})(document, input);
    const cands = [...document.querySelectorAll('button, a, [role=button], [role=tab], [aria-label], li, tr, [role=row], td, span, div')].filter((e) => e.getBoundingClientRect().height > 0);
    const hit = cands.find((e) => text(e).toLowerCase() === said) || cands.find((e) => /^(BUTTON|A)$/.test(e.tagName) && text(e).toLowerCase().includes(said));
    if (!hit) return { found: false };
    const was = new Set(inView({ top: 0, bottom: innerHeight }));
    hit.click();
    return new Promise((done) => setTimeout(() => done({ found: true, pressed: text(hit).slice(0, 80), changed: inView({ top: 0, bottom: innerHeight }).filter((t) => !was.has(t)).slice(0, 3) }), 250));
  })()`;
  return body;
}

/** The line for an input, said only from what the page read back. */
export function widgetInputLine(input: WidgetInput, reads: WidgetInputRead[]): { ok: boolean; line: string } {
  const read = reads.find((r) => r && r.found);
  if (!read) return { ok: false, line: input.op === 'scroll' ? "The widget has nothing to scroll." : `I can't find "${input.label}" in the widget.` };
  if (input.op === 'set') {
    const name = read.control || input.label;
    // Said from the control's own value after (a choice's label): a range clamps what it can't take, a list may not
    // have the option said.
    const fold = (v: unknown) => String(v ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const value = String(read.value ?? '');
    if (fold(value) === fold(input.value) || (read.options === undefined && value === String(input.value))) return { ok: true, line: `${name} is at ${value} now.` };
    if (read.options) return { ok: false, line: `${name} has no ${input.value} option; it has ${read.options.join(', ')}${value ? `, and shows ${value}` : ''}.` };
    if (!value) return { ok: false, line: `${name} didn't take ${input.value}; it shows nothing.` };
    return { ok: false, line: `${name} shows ${value}, not ${input.value}${read.min !== undefined && read.max !== undefined ? ` (it goes from ${read.min} to ${read.max})` : ''}.` };
  }
  if (input.op === 'scroll') {
    const shows = (read.shows ?? []).filter(Boolean);
    const range = shows.length > 1 ? `${shows[0]} to ${shows[shows.length - 1]}` : shows[0] ?? '';
    if (!read.moved) return { ok: false, line: `The widget didn't move; it's already at the ${read.at ?? (input.dir === 'up' || input.amount === 'top' ? 'top' : 'bottom')}${range ? `, showing ${range}` : ''}.` };
    return { ok: true, line: range ? `The widget shows ${range} now.` : `The widget moved ${input.amount === 'top' || input.amount === 'bottom' ? `to the ${input.amount}` : input.dir}.` };
  }
  const changed = (read.changed ?? []).filter(Boolean);
  return changed.length
    ? { ok: true, line: `Pressed "${read.pressed}"; the widget shows ${changed.map((c) => `"${c}"`).join(', ')} now.` }
    : { ok: true, line: `Pressed "${read.pressed}"; nothing new shows in the widget.` };
}

/** How long a show waits for its window to be on screen before it says it isn't. */
export const VISIBLE_WAIT_MS = 4_000;
/** Where a widget goes (widget_move): the person's desktop now, every desktop (the default), or desktop N. */
export type WidgetPlace = 'here' | 'all' | 'desktop';

/**
 * The canvas over real windows. `show(card)` opens a widget (inactive); `act(action)` runs a window
 * action on the widget its target names (by its window number); `clear()` closes them all; `ids()`
 * are their window numbers for the world model. Also a `WidgetCanvas`, so the V2/V3 spec runs on it.
 */
export function createWidgetCanvas(deps: WidgetCanvasDeps) {
  const model = createCanvasModel(deps.workArea());
  const wins = new Map<number, BrowserWindow>();
  const about = new Map<number, { kind: string; title?: string }>();
  // Which widget a page is, by its webContents id; and the card it shows (for "Ask about this" and "Open in Cowork").
  const byContents = new Map<number, number>();
  // Each window's fits in the last second, and the windows logged as asking too often.
  const fits = new Map<number, number[]>();
  const fitLoops = new Set<number>();
  const cards = new Map<number, WidgetWindowCard>();
  // The widgets shown this run, newest last, kept after their window closes: "open the widget again" (the owner's
  // 22:07 call) shows the last one, or the one named, again.
  const shown: WidgetCard[] = [];
  let nextId = 1;
  const ctx = (): CanvasContext => ({ typing: deps.typing(), now: deps.now() });
  // A widget's id is its window's number where the OS gives one (what the helper lists), else its own count.
  const remember = (card: WidgetCard) => {
    const i = shown.findIndex((c) => c.card_id === card.card_id);
    if (i >= 0) shown.splice(i, 1);
    shown.push(card);
    if (shown.length > SHOWN_KEPT) shown.shift();
  };
  /* Whether the window is on screen: now, or once it shows within VISIBLE_WAIT_MS. */
  const visible = (win: BrowserWindow) => !win.isDestroyed() && (typeof win.isVisible !== 'function' || win.isVisible());
  const whenVisible = (win: BrowserWindow) => new Promise<boolean>((resolve) => {
    if (visible(win)) { resolve(true); return; }
    const set = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    const clear = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
    let timer: unknown = null;
    const shownNow = () => { clear(timer); resolve(visible(win)); };
    win.once('show', shownNow);
    timer = set(() => { win.removeListener?.('show', shownNow); resolve(visible(win)); }, VISIBLE_WAIT_MS);
  });
  const idFor = (win: BrowserWindow) => windowNumberOf(win.getMediaSourceId?.() ?? '') ?? 1_000_000 + nextId++;

  /* The dock: widgets minimized into the orb (hidden, never closed: their task goes on and their page keeps
     updating), oldest first; each one's steps so far and whether its task failed, for the orb's list. */
  const minimized = new Set<number>();
  const stepKeys = new Map<number, Set<string>>();
  const failedIds = new Set<number>();
  const docked = (): DockItem[] => [...minimized].flatMap((id) => {
    const c = cards.get(id);
    if (!c) return [];
    const status = failedIds.has(id) ? 'failed' : c.generating ? 'compiling' : c.updating ? 'updating' : 'ready';
    return [{ id, title: String(c.title ?? ''), status, steps: stepKeys.get(id)?.size ?? 0 } satisfies DockItem];
  });
  const dockChanged = () => deps.dock?.changed(docked());
  const undock = (id: number) => { if (minimized.delete(id)) dockChanged(); };

  /** Every open window where the model says it is: bounds, focus, gone. */
  function sync() {
    const open = new Map(model.windows().map((w) => [w.id, w]));
    for (const [id, win] of wins) {
      const w = open.get(id);
      if (!w) { wins.delete(id); if (!win.isDestroyed()) win.close(); continue; }
      if (win.isDestroyed()) continue;
      const b = win.getBounds();
      if (b.x !== w.bounds.x || b.y !== w.bounds.y || b.width !== w.bounds.width || b.height !== w.bounds.height) win.setBounds(w.bounds);
      if (w.focused && !win.isFocused()) { win.setFocusable(true); win.focus(); }
      win.setOpacity?.(w.stale ? 0.6 : 1);
    }
  }

  const canvas: WidgetCanvas & {
    show(card: WidgetCard): number | null;
    /** A window action on a widget, now (the person's typing read now). */
    act(action: CanvasAction, c?: CanvasContext): { ok: boolean; error?: string };
    clear(): void;
    ids(): ReadonlySet<number>;
    hasWidgets(): boolean;
    list(): { id: number; kind: string; title?: string; bounds: Rect }[];
    /** The last widget shown (or the one `name` names), on screen again: its open window, else a new one. Its id, or null. */
    reshow(name?: string): number | null;
    /** A widget page's ask about its own window (by its webContents id): fit its height, close; ask/open give its card. */
    windowOp(contentsId: number, op: WidgetWindowOp, args?: { height?: unknown; dx?: unknown; dy?: unknown }): { ok: boolean; card?: WidgetWindowCard; height?: number };
    /** The open widget the words name (fuzzy, by its title; '' the newest), or null. Generating ones count. */
    find(name?: string): { id: number; title: string; goal_id: string; generating: boolean } | null;
    /** The last widget shown (or the named one) on screen again, once its window is really visible: its id and title,
     * or null (none by that name, or it never showed). Never says "back" for a window that isn't. */
    reshowVisible(name?: string): Promise<{ id: number; title: string } | null>;
    /** Closes the named widget, the newest, or all: the titles closed. */
    close(name?: string, all?: boolean): string[];
    /** The named widget (or the newest) on every desktop ('all'), or on the person's desktop only ('here'): its title. */
    place(name: string, where: 'here' | 'all'): string | null;
    /** A change typed into the named widget's ask row and sent (W3): the page shows the words, then sends them to the
     * widget's task. Its title, or null. */
    fill(name: string, text: string, send?: boolean): string | null;
    /** A widget being made for a goal (a task): its window now, its HUD streaming progress until the widget lands. */
    generating(card: { goal_id: string; title: string }): number | null;
    /** A generating window's next progress line, or its end. False when none shows for that goal. */
    progress(goalId: string, update: WidgetProgress): boolean;
    /** Whether a widget window shows for that goal (a task): Cowork is never brought forward over it. */
    showsFor(goalId: string): boolean;
    /** A scroll or a press inside the named widget's page (W5), on screen: what it read back, or null (none open). */
    input(name: string, input: WidgetInput): Promise<{ title: string; reads: WidgetInputRead[] } | null>;
    /** The orb's dock: a minimized widget back where it was ('restore' gives its spot; 'show' shows it), or closed. */
    dockOp(id: number, op: DockOp): { ok: boolean; at?: { x: number; y: number } };
    /** The minimized widgets, oldest first. */
    docked(): DockItem[];
    /** By voice ("minimize the widget"), as its − does: its page folds it, the dot flies into the orb, the window hides
     *  (never closes). The title, whether it already was, or null (none open by that name). */
    minimize(name?: string): Promise<{ title: string; already: boolean } | null>;
    /** By voice ("bring the widget back"): the named minimized widget (or the newest), its dot flying out of the orb
     *  and the window shown where it was. Its title, or null (no minimized widget by that name). */
    restore(name?: string): Promise<{ title: string } | null>;
  } = {
    show(card) {
      // The same goal's window (its generating HUD, a widget being changed, or an earlier version of the widget): the new
      // one swaps in place.
      const same = [...cards.entries()].find(([, c]) => c.goal_id && c.goal_id === card.goal_id && (c.generating || c.updating || c.artifact?.path === card.artifact.path));
      const there = same ? wins.get(same[0]) : undefined;
      if (same && there && !there.isDestroyed()) {
        const [id, was] = same;
        // The version it already shows: nothing to reload (one reload per new version, never a loop).
        const unchanged = !card.generating && !was.generating && !was.updating && was.artifact?.path === card.artifact.path
          && (card.version !== undefined ? was.version === card.version : card.artifact.mtime !== undefined && was.artifact?.mtime === card.artifact.mtime);
        if (unchanged) { if (there.isVisible?.() === false) there.showInactive(); return id; }
        if (!card.generating) remember(card);
        about.set(id, { kind: card.kind ?? 'widget', title: card.title });
        cards.set(id, { card_id: card.card_id, goal_id: card.goal_id, title: card.title, kind: card.kind, artifact: card.artifact, ...(card.version !== undefined ? { version: card.version } : {}), ...(card.generating ? { generating: true } : {}) });
        there.setTitle?.(card.title);
        deps.load(there, card);
        if (there.isVisible?.() === false) there.showInactive();
        return id;
      }
      if (!card.generating) remember(card);
      const win = deps.create(widgetCanvasWindowOptions({ x: 0, y: 0, width: card.width, height: card.height }, deps.webPreferences()));
      const id = idFor(win);
      wins.set(id, win);
      about.set(id, { kind: card.kind ?? 'widget', title: card.title });
      cards.set(id, { card_id: card.card_id, goal_id: card.goal_id, title: card.title, kind: card.kind, artifact: card.artifact, ...(card.version !== undefined ? { version: card.version } : {}), ...(card.generating ? { generating: true } : {}) });
      win.setTitle?.(card.title);
      const contentsId = win.webContents?.id;
      if (typeof contentsId === 'number') byContents.set(contentsId, id);
      // Shown again any way (the dock, "show the widget again", a voice fill): no longer minimized.
      win.on('show', () => undock(id));
      win.on('closed', () => {
        if (typeof contentsId === 'number') byContents.delete(contentsId);
        stepKeys.delete(id);
        failedIds.delete(id);
        undock(id);
        cards.delete(id);
        if (wins.get(id) === win) { wins.delete(id); model.act({ kind: 'window.close', target: { window_id: id } }, ctx()); }
      });
      model.apply({ op: 'show', widget: { ...card, id } }, ctx());
      sync();
      win.setAlwaysOnTop?.(true, 'floating');
      // On every desktop, the default (the owner likes it there); "move it to this desktop" keeps it to one.
      win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      win.once('ready-to-show', () => { if (!win.isDestroyed()) win.showInactive(); });
      deps.load(win, card);
      return id;
    },
    apply(op: CanvasOp, c: CanvasContext) {
      if (op.op === 'show') {
        // The spec's show: a widget with the id it names.
        const win = deps.create(widgetCanvasWindowOptions({ x: 0, y: 0, width: op.widget.width, height: op.widget.height }, deps.webPreferences()));
        wins.set(op.widget.id, win);
        about.set(op.widget.id, { kind: op.widget.kind ?? 'widget' });
        const out = model.apply(op, c);
        sync();
        win.showInactive();
        return out;
      }
      const out = model.apply(op, c);
      sync();
      return out;
    },
    act(action: CanvasAction, c: CanvasContext = ctx()) {
      const out = model.act(action, c);
      sync();
      return out;
    },
    clear() { model.apply({ op: 'clear_widgets' }, ctx()); sync(); },
    reshow(name = '') {
      const words = placeWords(name);
      const named = words.length ? [...shown].reverse().find((c) => words.every((w) => placeWords(c.title).some((t) => t.startsWith(w) || w.startsWith(t)))) : undefined;
      const card = named ?? (words.length ? undefined : shown.at(-1));
      if (!card) return null;
      const open = [...cards.entries()].find(([, c]) => c.card_id === card.card_id);
      const win = open ? wins.get(open[0]) : undefined;
      if (open && win && !win.isDestroyed()) { win.showInactive(); return open[0]; }
      return canvas.show({ ...card, t: deps.now() });
    },
    windowOp(contentsId, op, args = {}) {
      const id = byContents.get(contentsId);
      const win = id === undefined ? undefined : wins.get(id);
      if (id === undefined || !win || win.isDestroyed()) return { ok: false };
      if (op === 'fit') {
        const height = fitHeight(args.height as number, deps.workArea());
        if (height === null) return { ok: false };
        // A page whose height follows its window's (a scrollbar that comes and goes, a 100vh body) asks again and
        // again: each a native resize on the main thread, enough to freeze the app (the owner's dev app, 05:44). At
        // most FIT_MOST a second per window; the rest are dropped, logged once.
        const t = deps.now();
        const recent = (fits.get(id) ?? []).filter((at) => t - at < 1000);
        if (recent.length >= FIT_MOST) {
          if (!fitLoops.has(id)) { fitLoops.add(id); healthLog({ event: 'widget_fit_loop', window: id, fits_per_s: recent.length }); }
          return { ok: false, height };
        }
        fits.set(id, [...recent, t]);
        const b = win.getBounds();
        if (b.height === height) return { ok: true, height };
        const out = model.act({ kind: 'window.resize', target: { window_id: id }, args: { width: b.width, height } }, ctx());
        sync();
        return { ok: out.ok, height };
      }
      if (op === 'close') {
        const out = model.act({ kind: 'window.close', target: { window_id: id } }, ctx());
        sync();
        return { ok: out.ok };
      }
      // The header dragged (the page moves its window itself: a drag region's click brought Cowork forward).
      if (op === 'move') {
        const dx = Number(args.dx);
        const dy = Number(args.dy);
        if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > 10_000 || Math.abs(dy) > 10_000) return { ok: false };
        const b = win.getBounds();
        const out = model.act({ kind: 'window.move', target: { window_id: id }, args: { x: Math.round(b.x + dx), y: Math.round(b.y + dy) } }, ctx());
        sync();
        return { ok: out.ok };
      }
      // − : its page folded it into a dot; the dot flies into the orb, and the window hides (never closes).
      if (op === 'minimize') {
        if (minimized.has(id)) return { ok: true };
        const b = win.getBounds();
        minimized.add(id);
        deps.dock?.flewIn(id, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
        win.hide();
        dockChanged();
        return { ok: true };
      }
      // W2 (the owner's 03:50: the ask icon did nothing): the panel never takes focus by itself, so the ask row the
      // person opened asks for it (keys reach its field), and gives it back when it closes.
      if (op === 'focus') { win.setFocusable(true); win.focus(); return { ok: true }; }
      if (op === 'blur') { win.setFocusable(false); return { ok: true }; }
      if (op === 'ask' || op === 'open') return { ok: true, card: cards.get(id) };
      return { ok: false };
    },
    find(name = '') {
      const open = [...cards.entries()].filter(([id]) => { const w = wins.get(id); return w && !w.isDestroyed(); });
      const words = nameWords(name);
      const scored = open.map(([id, c], i) => ({ id, c, i, score: words.length ? titleScore(words, c.title) : 1 }));
      const best = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || b.i - a.i)[0];
      return best ? { id: best.id, title: best.c.title ?? '', goal_id: best.c.goal_id ?? '', generating: Boolean(best.c.generating) } : null;
    },
    async reshowVisible(name = '') {
      const id = canvas.find(name)?.id ?? canvas.reshow(name);
      if (id === null) return null;
      const win = wins.get(id);
      if (!win || win.isDestroyed()) return null;
      if (!visible(win)) win.showInactive();
      return (await whenVisible(win)) ? { id, title: cards.get(id)?.title ?? '' } : null;
    },
    close(name = '', all = false) {
      const ids = all ? [...wins.keys()] : [canvas.find(name)?.id].filter((x): x is number => typeof x === 'number');
      const titles = ids.map((id) => cards.get(id)?.title ?? '');
      // All: the canvas cleared (the cards stay in the feed), as "clear the widgets" does.
      if (all) { if (ids.length) canvas.clear(); return titles; }
      for (const id of ids) model.act({ kind: 'window.close', target: { window_id: id } }, ctx());
      sync();
      return titles;
    },
    place(name, where) {
      const found = canvas.find(name);
      const win = found ? wins.get(found.id) : undefined;
      if (!found || !win || win.isDestroyed()) return null;
      // On the desktop in front only: shown on every desktop, then not, it stays on the one the person is on.
      win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      if (where === 'here') win.setVisibleOnAllWorkspaces?.(false);
      if (!visible(win)) win.showInactive();
      return found.title;
    },
    fill(name, text, send = true) {
      const found = canvas.find(name);
      const win = found ? wins.get(found.id) : undefined;
      const words = String(text || '').trim().slice(0, 2000);
      if (!found || found.generating || !win || win.isDestroyed() || !words) return null;
      if (!visible(win)) win.showInactive();
      win.webContents?.send(IPC.VOICE_WIDGET_FILL, { text: words, ...(send ? {} : { send: false }) });
      return found.title;
    },
    generating({ goal_id: goalId, title }) {
      if (!goalId) return null;
      // A change to a widget already on screen for this goal: the same window, the HUD laid over what it shows, its
      // title the change's ("Y = SIN(X) // UPDATING") until the new version lands.
      const shownNow = [...cards.entries()].find(([wid, c]) => c.goal_id === goalId && !c.generating && wins.get(wid) && !wins.get(wid)!.isDestroyed());
      if (shownNow) {
        const [id, c] = shownNow;
        const win = wins.get(id)!;
        const heading = String(title || '').slice(0, 80);
        cards.set(id, { ...c, updating: true });
        win.setTitle?.(heading);
        if (!visible(win)) win.showInactive();
        win.webContents?.send(IPC.VOICE_WIDGET_PROGRESS, { overlay: 'start', title: heading, t: deps.now() });
        return id;
      }
      return canvas.show({ card_id: `gen-${goalId}`, goal_id: goalId, kind: 'widget', title: String(title || '').slice(0, 80), width: 440, height: 280, t: deps.now(), artifact: { path: '' }, generating: true });
    },
    progress(goalId, update) {
      const open = [...cards.entries()].find(([, c]) => (c.generating || c.updating) && c.goal_id === goalId);
      const win = open ? wins.get(open[0]) : undefined;
      if (!open || !win || win.isDestroyed()) return false;
      // A change that failed: the old widget stays, under its own title again.
      if (open[1].updating && update.status === 'failed') { cards.set(open[0], { ...open[1], updating: false }); win.setTitle?.(open[1].title ?? ''); }
      win.webContents?.send(IPC.VOICE_WIDGET_PROGRESS, { ...update, t: update.t ?? deps.now() });
      // The dock's line for it: its steps so far, and a failure.
      const [id] = open;
      if (update.entry) { const keys = stepKeys.get(id) ?? new Set<string>(); keys.add(update.entry.key); stepKeys.set(id, keys); }
      if (update.status === 'failed' && !update.entry) failedIds.add(id);
      if (minimized.has(id)) dockChanged();
      return true;
    },
    async input(name, input) {
      const found = canvas.find(name);
      const win = found ? wins.get(found.id) : undefined;
      if (!found || found.generating || !win || win.isDestroyed()) return null;
      // On screen first: the person sees the widget it happens in. It never takes the focus.
      if (!visible(win)) { win.showInactive(); await whenVisible(win); }
      const run = deps.runInPage ?? ((w: BrowserWindow, script: string) => Promise.all((w.webContents?.mainFrame?.framesInSubtree ?? []).map((f) => f.executeJavaScript(script).catch(() => null))));
      const reads = (await run(win, widgetInputScript(input)).catch(() => [])) as WidgetInputRead[];
      return { title: found.title, reads: Array.isArray(reads) ? reads.filter((r): r is WidgetInputRead => Boolean(r) && typeof r === 'object') : [] };
    },
    showsFor(goalId) {
      return Boolean(goalId) && [...cards.entries()].some(([id, c]) => c.goal_id === goalId && wins.get(id) && !wins.get(id)!.isDestroyed());
    },
    dockOp(id, op) {
      const win = wins.get(id);
      if (!minimized.has(id) || !win || win.isDestroyed()) return { ok: false };
      if (op === 'restore') { const b = win.getBounds(); return { ok: true, at: { x: b.x + b.width / 2, y: b.y + b.height / 2 } }; }
      if (op === 'show') { win.showInactive(); undock(id); return { ok: true }; }
      model.act({ kind: 'window.close', target: { window_id: id } }, ctx());
      sync();
      return { ok: true };
    },
    docked,
    async minimize(name = '') {
      const found = canvas.find(name);
      const win = found ? wins.get(found.id) : undefined;
      if (!found || !win || win.isDestroyed()) return null;
      if (minimized.has(found.id)) return { title: found.title, already: true };
      const set = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
      // On screen first, so the fold is seen; its page folds and asks for 'minimize' (the − button's path).
      if (!visible(win)) { win.showInactive(); await whenVisible(win); }
      win.webContents?.send(IPC.VOICE_WIDGET_FOLD, {});
      await new Promise<void>((resolve) => {
        let waited = 0;
        const tick = () => { if (minimized.has(found.id) || waited >= VOICE_FOLD_WAIT_MS || win.isDestroyed()) { resolve(); return; } waited += 100; set(tick, 100); };
        tick();
      });
      // A page that never folded (still loading, a page of its own): hidden as the − would, its dot still flying.
      if (!minimized.has(found.id) && !win.isDestroyed()) {
        const b = win.getBounds();
        minimized.add(found.id);
        deps.dock?.flewIn(found.id, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
        win.hide();
        dockChanged();
      }
      return minimized.has(found.id) ? { title: found.title, already: false } : null;
    },
    async restore(name = '') {
      const words = nameWords(name);
      const ids = [...minimized].filter((id) => { const w = wins.get(id); return w && !w.isDestroyed(); });
      const scored = ids.map((id, i) => ({ id, i, score: words.length ? titleScore(words, cards.get(id)?.title) : 1 }));
      const best = scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score || b.i - a.i)[0];
      const win = best ? wins.get(best.id) : undefined;
      if (!best || !win) return null;
      const b = win.getBounds();
      // Its dot flies out of the orb to where the window was, as a press on it in the dock does; then it shows.
      if (deps.dock?.flewOut?.(best.id, { x: b.x + b.width / 2, y: b.y + b.height / 2 })) {
        const set = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
        await new Promise<void>((resolve) => { set(resolve, VOICE_FLIGHT_MS); });
      }
      if (win.isDestroyed()) return null;
      win.showInactive();
      undock(best.id);
      return (await whenVisible(win)) ? { title: cards.get(best.id)?.title ?? '' } : null;
    },
    windows: () => model.windows(),
    feed: (c: CanvasContext) => model.feed(c),
    focusLog: () => model.focusLog(),
    ids: () => new Set(wins.keys()),
    hasWidgets: () => wins.size > 0,
    list: () => model.windows().map((w) => ({ id: w.id, bounds: w.bounds, ...(about.get(w.id) ?? { kind: 'widget' }) })),
  };
  return canvas;
}

export type VoiceWidgetCanvas = ReturnType<typeof createWidgetCanvas>;

/** Words that name a widget ("the summary", "the diagram"), its kind or its title. */
function widgetNamed(words: string, widgets: { id: number; kind: string; title?: string }[]): number[] {
  const said = words.toLowerCase();
  return widgets.filter((w) => said.includes(w.kind.toLowerCase()) || (w.title && said.includes(w.title.toLowerCase()))).map((w) => w.id);
}

/** How many shown widgets the canvas remembers for "open the widget again". */
const SHOWN_KEPT = 12;
const placeWords = (text: unknown) => String(text ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !['the', 'my', 'that', 'this', 'one', 'of', 'a', 'an'].includes(w));
// Words that say which widget without naming it ("the widget about this performance": performance).
const NOT_A_NAME = new Set(['the', 'my', 'that', 'this', 'those', 'these', 'one', 'of', 'a', 'an', 'about', 'for', 'on', 'with', 'in', 'all', 'again', 'back', 'please', 'widget', 'widgets', 'chart', 'charts', 'graph', 'graphs', 'infographic', 'panel', 'it', 'up', 'thing', 'new', 'last', 'latest']);
/** A widget's name as said: its meaningful words ("the Acme's stock performance widget": acme, stock, performance). */
export const nameWords = (text: unknown) => placeWords(text).filter((w) => !NOT_A_NAME.has(w));
/** How many of the said words the title has (a prefix of 3+ letters either way counts). */
export function titleScore(words: string[], title: unknown): number {
  const have = placeWords(title);
  return words.filter((w) => have.some((t) => t === w || (Math.min(t.length, w.length) >= 3 && (t.startsWith(w) || w.startsWith(t))))).length;
}

/** A spoken widget command (W1, the owner's 03:43-03:50 smoke test): show (again), close (one or all), move. */
export type WidgetIntent =
  | { op: 'show'; name: string }
  | { op: 'close'; name: string; all: boolean }
  | { op: 'move'; name: string; to: WidgetPlace; desktop?: number }
  | { op: 'change'; name: string; change: string }
  | { op: 'minimize'; name: string }
  | { op: 'restore'; name: string };
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const WIDGET_WORD = /\b(?:widgets?|charts?|infographics?|graphs?|panels?)\b/i;
/**
 * What a short request does to the floating widgets: "close the Acme widget", "close all the widgets", "open the
 * widget about this performance again", "move the widget to desktop 2 / this desktop / all desktops / the desktop".
 * Null when the words aren't one ("make a chart of…" is new work: Anton's).
 */
export function widgetIntent(text: string): WidgetIntent | null {
  const said = String(text || '').trim().replace(/[.!?]+$/, '')
    .replace(/^(?:(?:hey|ok|okay|so|and|now|also|alright)[,\s]+)*(?:(?:can|could|would|will) you(?: please)?\s+|please\s+|i want you to\s+)?/i, '')
    .replace(/(?:,?\s*please)$/i, '');
  if (!WIDGET_WORD.test(said) || said.length > 160) return null;
  // W3: "make the Acme revenue chart blue", "add last month to the signups widget": a change to one on screen, through
  // its ask box. Its size and place are window actions (widgetCommand), never a change.
  const change = /^(?:make|change|turn|colou?r|add|remove|update|switch|sort|label|rename|show)\s+(?:.*?\s)?(?:the|that|this|my)\s+(.{0,60}?)\s*\b(?:widgets?|charts?|graphs?|panels?|infographics?)\b(.*)$/i.exec(said);
  if (change && !/\b(?:bigger|smaller|larger|full ?screen|maximi[sz]e|minimi[sz]e|left|right|side by side|again|back)\b/i.test(said) && (change[2].trim() || /^(?:add|remove|update|sort|label|rename)\b/i.test(said))) {
    return { op: 'change', name: nameWords(change[1]).join(' '), change: said };
  }
  // "the/that/this/my/all … widget": one already made, never "a chart of" (that's new work).
  const det = '(?:all(?: of)?\\s+)?(?:the|that|this|my|those|these|all)\\b';
  // The owner's 05:29 call ("minimize the widget" closed it): minimize folds it into the orb, never closes it; and
  // "restore" / "unminimize" bring a minimized one back.
  const fold = new RegExp(`^(minimi[sz]e|hide|fold(?: up| away)?|tuck away|collapse)\\s+(${det}.*?)(?:\\s+(?:away|down|into the (?:orb|dock)))?$`, 'i').exec(said);
  if (fold) return { op: 'minimize', name: nameOf(fold[2]) };
  const back = new RegExp(`^(restore|unminimi[sz]e|unfold|expand)\\s+(${det}.*)$`, 'i').exec(said);
  if (back) return { op: 'restore', name: nameOf(back[2]) };
  const m = new RegExp(`^(re-?open|open|show(?: me)?|bring(?: back| up)?|pull up|put up|close|dismiss|remove|get rid of|move|put|send|pin|take)\\s+(${det}.*)$`, 'i').exec(said);
  if (!m) return null;
  const verb = m[1].toLowerCase();
  let rest = m[2];
  if (/^(?:close|dismiss|remove|get rid of)$/.test(verb)) {
    const all = /^all\b/i.test(rest) || /\b(?:widgets|charts|graphs|panels|infographics)\b/i.test(rest) || /\ball\b/i.test(rest);
    return { op: 'close', name: all ? '' : nameOf(rest), all };
  }
  if (/^(?:move|put|send|pin|take)$/.test(verb)) {
    let to: WidgetPlace | null = null;
    let desktop: number | undefined;
    const n = /\bdesktop\s+(?:number\s+)?(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.exec(rest);
    if (/\b(?:all|every|each)\s+(?:the\s+)?desktops?\b|\beverywhere\b|\bevery space\b/i.test(rest) || verb === 'pin') to = 'all';
    else if (n) { to = 'desktop'; desktop = /^\d+$/.test(n[1]) ? Number(n[1]) : NUMBER_WORDS[n[1].toLowerCase()]; }
    else if (/\b(?:this|the current|my current|my|the)\s+desktop\b|\bhere\b/i.test(rest)) to = 'here';
    if (!to) return null;
    rest = rest.replace(/\s+(?:to|on(?:to)?|onto|over to|across)\s+.*$/i, '').replace(/\s+here$/i, '');
    return { op: 'move', name: nameOf(rest), to, ...(desktop ? { desktop } : {}) };
  }
  // show: "the widget about X again", "the X widget", "that chart back".
  if (verb === 'put up' || verb === 'show' || verb === 'show me' || verb === 'open') {
    // "Open the widget settings in Slack" is no widget: the widget word ends the name or is followed by about/of/again.
    if (!/\b(?:widget|chart|infographic|graph|panel)\b(?:\s+(?:about|of|for|on|with)\b.*|\s+(?:again|back|up))?$/i.test(rest)) return null;
  }
  return { op: 'show', name: nameOf(rest) };
}
/* The widget's name in what follows the verb: its words, as said. */
function nameOf(rest: string): string {
  return nameWords(rest.replace(/\b(?:again|back|up)$/i, '')).join(' ');
}

/**
 * "Open the widget again", "show me the chart again", "bring back the weekly numbers widget" (the owner's 22:07 call,
 * which went to the operator and only brought Cowork forward): the words name a widget to show again. Its name words
 * ('' for "the widget"), or null when the words are about something else.
 */
export function widgetReopen(text: string): { name: string } | null {
  const said = String(text || '').trim().replace(/[.!?]+$/, '')
    .replace(/^(?:(?:hey|ok|okay|so|and|now)[,\s]+)*(?:(?:can|could|would|will) you\s+|please\s+)?/i, '');
  const m = /^(?:re-?open|open|show(?: me)?|bring(?: back| up)?|pull up|put up)\s+(?:the|that|my)\s+(.{0,60}?)\s*(?:widget|chart|infographic|graph)(?:\s+(?:again|back|up))?(?:,?\s*please)?$/i.exec(said);
  if (!m) return null;
  return { name: m[1].trim() };
}

/**
 * What a short voice command does to the widgets on screen, as catalog window actions on them, or
 * null when the words aren't about the widgets. "Clear the widgets" closes them all (the cards stay).
 */
export function widgetCommand(text: string, widgets: { id: number; kind: string; title?: string; bounds: Rect }[]): { clear: true } | CanvasAction[] | null {
  const said = String(text || '').trim().replace(/[.!?]+$/, '');
  if (!widgets.length) return null;
  if (/^(?:clear|close|hide)\s+(?:all\s+)?(?:the\s+)?widgets$/i.test(said)) return { clear: true };
  const named = widgetNamed(said, widgets);
  const one = named.length === 1 ? named[0] : widgets.length === 1 ? widgets[0].id : null;
  if (/\bside by side\b/i.test(said) && widgets.length >= 2) {
    const [a, b] = named.length >= 2 ? named : widgets.slice(-2).map((w) => w.id);
    return [{ kind: 'window.tile', target: { window_id: a }, args: { side: 'left' } }, { kind: 'window.tile', target: { window_id: b }, args: { side: 'right' } }];
  }
  if (one === null) return null;
  const w = widgets.find((x) => x.id === one)!;
  if (/\b(?:bigger|larger)\b/i.test(said)) return [{ kind: 'window.resize', target: { window_id: one }, args: { width: Math.round(w.bounds.width * 1.25), height: Math.round(w.bounds.height * 1.25) } }];
  if (/\bsmaller\b/i.test(said)) return [{ kind: 'window.resize', target: { window_id: one }, args: { width: Math.round(w.bounds.width * 0.8), height: Math.round(w.bounds.height * 0.8) } }];
  if (/^(?:close|hide)\b/i.test(said)) return [{ kind: 'window.close', target: { window_id: one } }];
  if (/\b(?:full ?screen|maximi[sz]e)\b/i.test(said)) return [{ kind: 'window.maximize', target: { window_id: one } }];
  const side = /\b(left|right)\b/i.exec(said);
  if (side && /^(?:move|put)\b/i.test(said)) return [{ kind: 'window.tile', target: { window_id: one }, args: { side: side[1].toLowerCase() } }];
  return null;
}

/** The main window's side of a widget's "Ask about this" and "Open in Cowork". */
export interface WidgetAsk { card: WidgetWindowCard; text?: string; open?: boolean; task?: boolean }

/**
 * IPC.VOICE_WIDGET_WINDOW: a widget page's asks about its own window. Only a widget's own page is answered
 * (its webContents id is one the canvas opened). "ask" passes the words on to the main window, which sends them
 * to the call when one is up, else to the widget's task; it never brings Cowork forward. "open" does: the person
 * asked for Cowork.
 */
export function registerWidgetWindow(
  ipc: { handle(channel: string, fn: (event: { sender: { id: number } }, op: unknown, args: unknown) => unknown): void },
  channel: string,
  canvas: () => VoiceWidgetCanvas | null,
  deps: { send(ask: WidgetAsk): void; focusMain(): void },
): void {
  ipc.handle(channel, (event, op, args) => {
    const c = canvas();
    const which = op === 'fit' || op === 'close' || op === 'ask' || op === 'open' || op === 'focus' || op === 'blur' || op === 'minimize' || op === 'move' ? op : null;
    if (!c || !which) return { ok: false };
    const given = (args && typeof args === 'object' ? args : {}) as { height?: unknown; text?: unknown; task?: unknown; dx?: unknown; dy?: unknown };
    const out = c.windowOp(event.sender.id, which, given);
    if (!out.ok || !out.card) return { ok: out.ok, ...(out.height ? { height: out.height } : {}) };
    if (which === 'ask') {
      const text = typeof given.text === 'string' ? given.text.trim().slice(0, 2000) : '';
      if (!text) return { ok: false };
      // `task`: a change said by voice and typed in by main (W3): it goes to the widget's task, never the call again.
      deps.send({ card: out.card, text, ...(given.task === true ? { task: true } : {}) });
      return { ok: true };
    }
    deps.focusMain();
    deps.send({ card: out.card, open: true });
    return { ok: true };
  });
}
