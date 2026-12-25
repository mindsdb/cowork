/*
 * computer-api.1's executor on this computer (ENG-5836, the rebuild): a call over computer-map.1 refs, run through
 * main's proven primitives, never around them. Apps and windows go through bringToFront, goToWindow (any desktop),
 * windowStep and carryWindow (the desktop move); desktops through makeDesktop, removeDesktop and desktop; menus
 * through menuPath; everything pressed, typed or scrolled through runActions (its frontmost-PID check, the action
 * orb on each target, the verified press with its pointer retry, and main's own confirm for a Send control). The map
 * is read before and after each call, and the result says only what the read after it shows.
 */
import { checkCall, dragShare, frontApp, guardQuestion, verifyCall, type ApiCall, type CallResult } from '../shared/computer-api';
import { findRef, sameStableTitle, type ComputerMap, type Frame, type MapElement, type RawSession, type RawWindowRead } from '../shared/computer-map';
import { fitItems, mergeItems, toDivider, READ_DEFAULT_ITEMS, READ_DEFAULT_MS, READ_MOST_ITEMS, READ_MOST_MS, screenItems, untilMet, untilOf, type ReadItem, type ReadReached } from '../shared/computer-read';
import type { MainKindNav } from './voice-main-kinds';
import type { RuntimeAction } from './voice-runtime';

/** What the executor needs of main (computer-nav's own functions). */
export interface ApiNav {
  readMap: () => Promise<ComputerMap | { error: string }>;
  /** The stable key a ref was made for: a desktop's Space id, a window's number. */
  keyOf: (ref: string) => string | null;
  lastSession: () => RawSession | null;
  bringToFront: (name: string) => Promise<Record<string, unknown>>;
  goToWindow: (name: string, words: string, opts: { raise: boolean }) => Promise<Record<string, unknown>>;
  windowStep: (name: string, words: string, step: { op: string; x?: number; y?: number; width?: number; height?: number; side?: string }) => Promise<Record<string, unknown>>;
  carryWindow: (name: string, words: string, to: number) => Promise<Record<string, unknown>>;
  makeDesktop: () => Promise<Record<string, unknown>>;
  removeDesktop: (space?: number) => Promise<Record<string, unknown>>;
  desktop: (ask: { space?: number; to?: number }) => Promise<Record<string, unknown>>;
  menuPath: (name: string, path: string[]) => Promise<Record<string, unknown>>;
  /** A pop-up's or a combo box's option, chosen by main's item number. */
  selectOption: (n: number, option: string) => Promise<Record<string, unknown>>;
  planGiven: (app: string) => Promise<Record<string, unknown>>;
  runActions: (actions: RuntimeAction[], goalId: string) => Promise<Record<string, unknown>>;
  /** The clipboard, as main's (read, write: never logged). */
  clipboard: (input: { op: 'read' | 'write'; text?: string }) => Promise<Record<string, unknown>>;
  /** A pause between reads (tests give their own). */
  sleep: (ms: number) => Promise<void>;
  /** The volume and a screenshot (voice-system.ts, as main's own system steps), when this build has them. */
  system?: MainKindNav['system'];
  /** Whether a press on an element of `role` in `app` opens it as a section does (a Chromium or Electron app's
   *  navigation row: its Accessibility press does nothing, its middle may only highlight it). */
  opensBySection?: (app: string, role: string) => boolean;
  /** The front window's raw read with its text whole (computer-api.1's read); none in a build without it. */
  readWindow?: () => Promise<RawWindowRead | { error: string }>;
  /** The time now, in ms (tests give their own). */
  now?: () => number;
  os: 'mac' | 'win';
}

/** What a step ran: ok, its error, main's question, and (for a step checked by its own read-back, not the map) the
 * line and whether it holds. `unsupported`: a tool in the catalog this build doesn't run yet. */
type Ran = { ok: boolean; error?: string; ask?: string; line?: string; verified?: boolean };
const UNSUPPORTED: Ran = { ok: false, error: 'unsupported' };
/** How far a resize goes, by words (a drag goes by DRAG_SHARE of its pane). */
const RESIZE_BY: Record<string, number> = { bit: 0.1, some: 0.25, lot: 0.5 };
/** Reads after an unverified step before it is said so (about 1.2 s in all). */
const SETTLE_READS = 4;
const SETTLE_MS = 300;

/** One element of main's own read (plan_given), in the read's own coordinates. */
interface TableItem { n: number; role: string; label: string; x?: number; y?: number; w?: number; h?: number }

const norm = (v: unknown) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const ROLE_ALIASES: Record<string, string> = { radio: 'radiobutton', popup: 'popupbutton', stepper: 'incrementor', divider: 'statictext', heading: 'statictext' };
const sameRole = (mapRole: string, tableRole: string) => {
  const a = ROLE_ALIASES[mapRole] ?? mapRole;
  return a === tableRole || tableRole.startsWith(a) || a.startsWith(tableRole) || (a === 'tab' && tableRole === 'radiobutton');
};

/** A global point as the read's display-local point (main's read is per display, in points from its corner). */
function local(m: ComputerMap, x: number, y: number): { x: number; y: number } {
  const d = m.displays.find((s) => x >= s.frame[0] && x < s.frame[0] + s.frame[2] && y >= s.frame[1] && y < s.frame[1] + s.frame[3]) ?? m.displays.find((s) => s.main);
  return d ? { x: Math.round(x - d.frame[0]), y: Math.round(y - d.frame[1]) } : { x: Math.round(x), y: Math.round(y) };
}
const middle = (f: Frame) => ({ x: f[0] + f[2] / 2, y: f[1] + f[3] / 2 });

/**
 * The pane a divider splits, as the frame a drag by an amount is a share of: the nearest structure around the element
 * that is wider (or, for up and down, taller) than three of it, else the window's own frame, else null.
 */
export function paneFrameOf(m: ComputerMap, e: MapElement, way: string): Frame | null {
  const along = way === 'up' || way === 'down' ? 3 : 2;
  const big = (f: Frame | null | undefined): f is Frame => !!f && !!e.frame && f[along] >= e.frame[along] * 3;
  const all = m.window?.structure ?? [];
  for (let s = all.find((x) => x.ref === e.in), hops = 0; s && hops < 20; s = all.find((x) => x.ref === s?.parent), hops += 1) if (big(s.frame)) return s.frame;
  const w = m.apps.flatMap((a) => a.windows).find((x) => x.ref === m.focus.window);
  return w?.frame ?? null;
}

/**
 * A map element's item in main's read: the same label and kind nearest its middle, else whatever sits at its middle
 * (within 8 points); null when none.
 */
export function matchItem(m: ComputerMap, e: { label: string; role: string; frame: Frame | null }, items: TableItem[]): TableItem | null {
  const at = e.frame ? local(m, middle(e.frame).x, middle(e.frame).y) : null;
  const dist = (i: TableItem) => (at && Number.isFinite(i.x) && Number.isFinite(i.y) ? Math.hypot((i.x as number) - at.x, (i.y as number) - at.y) : 1e9);
  const named = items.filter((i) => norm(i.label) && norm(i.label) === norm(e.label) && sameRole(e.role, i.role)).sort((a, b) => dist(a) - dist(b));
  if (named[0] && (named.length === 1 || dist(named[0]) < 60)) return named[0];
  const near = items.filter((i) => dist(i) <= 8).sort((a, b) => dist(a) - dist(b));
  return near.find((i) => sameRole(e.role, i.role)) ?? near[0] ?? null;
}

const PAGES: Record<string, number> = { bit: 0.33, page: 1, top: 10, bottom: 10 };
/** A read's pause after each scroll, for the list to render its new rows. */
const READ_SETTLE_MS = 250;
const comboFor = (os: 'mac' | 'win', mac: string, win: string) => (os === 'win' ? win : mac);

export function createComputerApi(nav: ApiNav) {
  let seq = 0;
  const goal = () => `api-${(seq += 1)}`;

  async function table(): Promise<{ items: TableItem[]; table_id: string | null }> {
    const read = await nav.planGiven('').catch(() => null) as { given?: { stage?: { elements?: TableItem[]; table_id?: string | null } } } | null;
    return { items: read?.given?.stage?.elements ?? [], table_id: read?.given?.stage?.table_id ?? null };
  }
  /** runActions' answer as ran: ok when every result came back done; ask when main holds it for a yes. */
  async function act(actions: RuntimeAction[]): Promise<{ ok: boolean; error?: string; ask?: string }> {
    const r = await nav.runActions(actions, goal()).catch((e) => ({ error: e instanceof Error ? e.message : String(e) })) as { results?: Array<{ status: string; error?: string }>; error?: string; ask?: string; stopped?: boolean };
    if (r.ask) return { ok: false, ask: String(r.ask) };
    if (r.stopped) return { ok: false, error: 'stopped' };
    if (r.error) return { ok: false, error: String(r.error) };
    const results = r.results ?? [];
    const bad = results.find((x) => x.status !== 'done' && x.status !== 'skipped');
    return results.length && !bad ? { ok: true } : { ok: false, error: bad?.error ?? "It didn't run." };
  }
  const fromNav = (r: Record<string, unknown>): { ok: boolean; error?: string } => (typeof r.error === 'string' ? { ok: false, error: r.error } : r.went === false ? { ok: false, error: "I couldn't get there." } : { ok: true });

  /** A press on a map element: by main's item for it (verified press), else the pointer at its middle. */
  async function pressEl(m: ComputerMap, e: Pick<MapElement, 'label' | 'role' | 'frame'>, how: 'press' | 'double' | 'right' | 'hover' = 'press') {
    const t = await table();
    const item = matchItem(m, e, t.items);
    if (item && how === 'press') return act([{ id: 'l1', kind: 'element.press', target: { element_id: item.n, ...(t.table_id ? { table_id: t.table_id } : {}), label: e.label } } as unknown as RuntimeAction]);
    if (!e.frame) return { ok: false, error: `${e.label || 'That'} isn't on screen now.` };
    const point = local(m, middle(e.frame).x, middle(e.frame).y);
    const kind = how === 'hover' ? 'pointer.move' : 'pointer.click';
    const args = how === 'double' ? { count: 2 } : how === 'right' ? { button: 'right' } : {};
    return act([{ id: 'l1', kind, target: { point, ...(item ? { element_id: item.n } : {}) }, args } as unknown as RuntimeAction]);
  }
  const keys = (combo: string) => act([{ id: 'l1', kind: 'key.press', args: { combo } } as unknown as RuntimeAction]);

  async function goTo(call: ApiCall, m: ComputerMap): Promise<Ran | null> {
    const a = call.args ?? {};
    const front = frontApp(m)?.name ?? '';
    const win = typeof a.window === 'string' ? findRef(m, a.window) : null;
    const winName = win?.app?.name ?? '';
    const winTitle = win?.window?.title ?? '';
    const space = (ref: unknown) => { const k = typeof ref === 'string' ? nav.keyOf(ref) : null; return k && /^\d+$/.test(k) ? Number(k) : undefined; };
    switch (call.tool) {
      case 'app.open': return fromNav(await nav.bringToFront(String(a.app)));
      case 'app.quit': case 'app.hide': {
        const app = findRef(m, String(a.app))?.app;
        if (!app) return { ok: false, error: 'That app is not running.' };
        return fromNav(await nav.menuPath(app.name, [app.name, `${call.tool === 'app.quit' ? 'Quit' : 'Hide'} ${app.name}`]));
      }
      case 'desktop.list': return { ok: true };
      case 'desktop.create': return fromNav(await nav.makeDesktop());
      case 'desktop.remove': return fromNav(await nav.removeDesktop(space(a.desktop)));
      case 'desktop.switch': {
        const s = space(a.desktop);
        return s ? fromNav(await nav.desktop({ space: s })) : { ok: false, error: 'No such desktop.' };
      }
      case 'window.focus': return fromNav(await nav.goToWindow(winName, winTitle, { raise: true }));
      case 'window.minimize': case 'window.restore': case 'window.maximize': case 'window.close':
        return fromNav(await nav.windowStep(winName, winTitle, { op: call.tool.slice('window.'.length) }));
      case 'window.move': return fromNav(await nav.windowStep(winName, winTitle, { op: 'move', x: Number(a.x), y: Number(a.y) }));
      case 'window.resize': {
        // By words: the window's own size now, larger or smaller by a share of it.
        const by = a.by as { direction?: string; amount?: string } | undefined;
        const f = win?.window?.frame;
        if (by && !f) return { ok: false, error: "I can't see that window's size." };
        const k = by ? 1 + (by.direction === 'smaller' ? -1 : 1) * (RESIZE_BY[String(by.amount)] ?? 0.25) : 1;
        const width = by && f ? Math.round(f[2] * k) : Number(a.w);
        const height = by && f ? Math.round(f[3] * k) : Number(a.h);
        return fromNav(await nav.windowStep(winName, winTitle, { op: 'resize', width, height }));
      }
      // A window on every desktop: not yet in this build (the Dock's Options menu, or Cowork's own windows).
      case 'window.all_desktops': return UNSUPPORTED;
      case 'window.tile': return fromNav(await nav.windowStep(winName, winTitle, { op: 'tile', side: String(a.side) }));
      case 'window.fullscreen': {
        const went = fromNav(await nav.goToWindow(winName, winTitle, { raise: true }));
        if (!went.ok) return went;
        const view = fromNav(await nav.menuPath(winName, ['View', 'Enter Full Screen']));
        return view.ok ? view : fromNav(await nav.menuPath(winName, ['Window', 'Enter Full Screen']));
      }
      case 'window.move_to_desktop': {
        const s = space(a.desktop);
        const number = nav.lastSession()?.desktops?.list.find((d) => d.id === s)?.number;
        return number ? fromNav(await nav.carryWindow(winName, winTitle, number)) : { ok: false, error: 'No such desktop.' };
      }
      case 'menu.select': {
        const path = typeof a.menu === 'string' ? findRef(m, a.menu)?.menu?.path : Array.isArray(a.path) ? a.path.map(String) : null;
        return path?.length ? fromNav(await nav.menuPath(front, path)) : { ok: false, error: 'Which menu item?' };
      }
      case 'tab.select': {
        const t = findRef(m, String(a.tab))?.structure;
        return t ? pressEl(m, { label: t.label, role: 'tab', frame: t.frame }) : { ok: false, error: 'No such tab.' };
      }
      case 'pane.focus': {
        const p = findRef(m, String(a.pane))?.structure;
        if (!p?.frame) return { ok: false, error: 'No such pane.' };
        // The first row or field inside it takes the focus by Accessibility: never a click on whatever is there.
        const t = await table();
        const pt = (i: TableItem) => ({ x: i.x ?? -1, y: i.y ?? -1 });
        const box = { ...local(m, p.frame[0], p.frame[1]), w: p.frame[2], h: p.frame[3] };
        const inside = t.items.filter((i) => { const q = pt(i); return q.x >= box.x && q.x <= box.x + box.w && q.y >= box.y && q.y <= box.y + box.h; });
        const pick = inside.find((i) => /row|cell|outline|list|textarea|textfield|webarea/.test(i.role)) ?? inside[0];
        return pick ? act([{ id: 'l1', kind: 'element.focus', target: { element_id: pick.n, ...(t.table_id ? { table_id: t.table_id } : {}) } } as unknown as RuntimeAction]) : { ok: false, error: 'Nothing in that pane takes the focus.' };
      }
      case 'section.open': return null; // run by openSection: it checks each press before the next.
      case 'dialog.dismiss': {
        const b = typeof a.button === 'string' ? findRef(m, a.button)?.element : null;
        return b ? pressEl(m, b) : keys('escape');
      }
      case 'scroll': {
        const area = findRef(m, String(a.area))?.structure;
        if (!area?.frame) return { ok: false, error: 'No such area.' };
        await table();
        const point = local(m, middle(area.frame).x, middle(area.frame).y);
        return act([{ id: 'l1', kind: 'pointer.scroll', target: { point }, args: { direction: String(a.direction), amount: PAGES[String(a.amount ?? 'page')] ?? 1 } } as unknown as RuntimeAction]);
      }
      case 'browser.go': return act([
        { id: 'l1', kind: 'key.press', args: { combo: comboFor(nav.os, 'cmd+l', 'ctrl+l') } }, { id: 'l2', kind: 'key.type', args: { text: String(a.url) } }, { id: 'l3', kind: 'key.press', args: { combo: 'return' } },
      ] as unknown as RuntimeAction[]);
      case 'browser.back': return keys(comboFor(nav.os, 'cmd+[', 'alt+left'));
      case 'browser.forward': return keys(comboFor(nav.os, 'cmd+]', 'alt+right'));
      case 'browser.refresh': return keys(comboFor(nav.os, 'cmd+r', 'ctrl+r'));
      default: return null;
    }
  }

  /**
   * A sidebar or list item opened: the element that opens it first (a link or the text inside the row), then the
   * row itself, each checked by the window then showing something else (the owner's 11:08 call: the row's middle
   * only highlighted it; the text inside opened it).
   */
  async function openSection(m: ComputerMap, ref: string): Promise<{ ran: { ok: boolean; error?: string; ask?: string }; after: ComputerMap | null }> {
    const row = findRef(m, ref)?.element;
    if (!row) return { ran: { ok: false, error: 'No such item.' }, after: null };
    const inner = (m.window?.elements ?? []).filter((e) => e.ref !== row.ref && e.frame && row.frame && middle(e.frame).x >= row.frame[0] && middle(e.frame).x <= row.frame[0] + row.frame[2] && middle(e.frame).y >= row.frame[1] && middle(e.frame).y <= row.frame[1] + row.frame[3]);
    const tries = [...inner.filter((e) => e.role === 'link'), ...inner.filter((e) => e.role === 'statictext' && norm(e.label) === norm(row.label)), row];
    let ran: { ok: boolean; error?: string; ask?: string } = { ok: false, error: 'Nothing to press.' };
    let after: ComputerMap | null = null;
    for (const t of tries.slice(0, 3)) {
      ran = await pressEl(m, t);
      if (ran.ask) return { ran, after: null };
      const read = await nav.readMap();
      after = 'error' in read ? null : read;
      if (after && (!sameStableTitle(after.window?.title, m.window?.title) || frontApp(after)?.ref !== frontApp(m)?.ref)) break;
    }
    return { ran, after };
  }

  /**
   * READ: what a list or pane says, collected with no model: read, merged into what was read by the rows the screens
   * share (a virtualized list renders only what shows), scrolled about two thirds of a screen, read again, until the
   * divider or count asked for, its edge (two scrolls that brought nothing new), max_items or max_ms. The items are the
   * person's content: they go back to the run, never to a log.
   */
  async function readCall(call: ApiCall, m: ComputerMap): Promise<CallResult> {
    const a = call.args ?? {};
    const fail = (error: string): CallResult => ({ ok: false, verified: false, changed: false, error, line: `That didn't run: ${error}.`, digest: m.digest });
    const area = findRef(m, String(a.ref))?.structure;
    if (!area?.frame) return fail('no such list on screen');
    if (!nav.readWindow) return { ...fail('unsupported'), line: "I can't read lists here yet." };
    const direction = a.direction === 'up' || a.direction === 'down' ? a.direction : 'here';
    const until = untilOf(a.until) ?? (direction === 'here' ? null : { edge: true as const });
    const most = Math.min(READ_MOST_ITEMS, Math.max(1, Math.round(Number(a.max_items) || READ_DEFAULT_ITEMS)));
    const budget = Math.min(READ_MOST_MS, Math.max(500, Math.round(Number(a.max_ms) || READ_DEFAULT_MS)));
    const now = nav.now ?? Date.now;
    const started = now();
    const point = local(m, middle(area.frame).x, middle(area.frame).y);
    let items: ReadItem[] = [];
    let reached: ReadReached = 'here';
    let still = 0;
    for (let pass = 0; ; pass += 1) {
      const raw = await nav.readWindow();
      if ('error' in raw) { if (!items.length) return fail(raw.error); reached = 'max_ms'; break; }
      const merged = mergeItems(items, screenItems(raw, area.frame, m.today), direction === 'down' ? 'down' : 'up');
      items = merged.items;
      if (direction === 'here') break;
      if (until && untilMet(items, until)) { reached = 'divider' in until ? 'divider' : 'count'; break; }
      if (items.filter((i) => !i.divider).length >= most) { reached = 'max_items'; break; }
      still = pass > 0 && merged.added === 0 ? still + 1 : 0;
      if (still >= 2) { reached = 'edge'; break; }
      if (now() - started > budget) { reached = 'max_ms'; break; }
      const scrolled = await act([{ id: 'l1', kind: 'pointer.scroll', target: { point }, args: { direction, amount: 0.66 } } as unknown as RuntimeAction]);
      if (!scrolled.ok) { if (!items.length) return fail(scrolled.error ?? "the list didn't scroll"); reached = 'edge'; break; }
      await nav.sleep(READ_SETTLE_MS);
    }
    if (reached === 'divider' && until && 'divider' in until && direction !== 'here') items = toDivider(items, until.divider, direction);
    const sent = fitItems(items, direction);
    const dividers = items.filter((i) => i.divider).map((i) => i.divider!);
    const verified = reached === 'here' || (until !== null && ('divider' in until ? reached === 'divider' : 'count' in until ? reached === 'count' : reached === 'edge'));
    const count = sent.items.filter((i) => !i.divider).length;
    return {
      ok: true, verified, changed: direction !== 'here', digest: m.digest, items: sent.items, dividers, reached, ...(sent.cut ? { cut: true } : {}),
      line: `Read ${count} item${count === 1 ? '' : 's'}${dividers.length ? `, past ${dividers.join(', ')}` : ''} (${reached}).`,
    };
  }

  /** DO: acts on an element of the window in front, each through main's item for it (runActions). */
  async function doCall(call: ApiCall, m: ComputerMap): Promise<Ran | null> {
    const a = call.args ?? {};
    const e = typeof a.element === 'string' ? findRef(m, a.element)?.element ?? null : null;
    const t = e ? await table() : null;
    const item = e && t ? matchItem(m, e, t.items) : null;
    const byItem = (kind: string, args?: Record<string, unknown>) => (item && t
      ? act([{ id: 'l1', kind, target: { element_id: item.n, ...(t.table_id ? { table_id: t.table_id } : {}), ...(e?.label ? { label: e.label } : {}) }, ...(args ? { args } : {}) } as unknown as RuntimeAction])
      : Promise.resolve({ ok: false, error: `${e?.label || 'That'} isn't one I can reach now.` }));
    const focusThen = async (actions: Array<Record<string, unknown>>) => act([
      ...(item && t ? [{ id: 'l0', kind: 'element.focus', target: { element_id: item.n, ...(t.table_id ? { table_id: t.table_id } : {}) } }] : []),
      ...actions,
    ] as unknown as RuntimeAction[]);
    const mod = nav.os === 'win' ? 'ctrl' : 'cmd';
    switch (call.tool) {
      case 'click': {
        const how = String(a.how ?? 'click');
        return e ? pressEl(m, e, how === 'click' ? 'press' : how as 'double' | 'right' | 'hover') : null;
      }
      case 'press': case 'toggle': case 'select': return byItem('element.press');
      // Typed text is only the step's own text; it is never logged here.
      case 'type':
        // Keys with no field named go to the focus: with nothing focused they'd land on the page (its shortcuts).
        if (!e && !m.window?.elements.some((x) => x.focused)) return { ok: false, error: 'nothing has the keyboard focus, so say which field' };
        return focusThen([{ id: 'l1', kind: 'key.type', args: { text: String(a.text ?? '') } }]);
      // Replace as the current path types: the field focused, everything in it selected, and the text typed over it by
      // keys (the live run: the helper's Accessibility insert put "B4" after a web field's "A1", the selection lost).
      case 'replace':
        if (!String(a.text ?? '')) return byItem('element.clear');
        if (!item || !t) return { ok: false, error: `${e?.label || 'That'} isn't one I can reach now.` };
        return focusThen([{ id: 'l1', kind: 'key.press', args: { combo: `${mod}+a` } }, { id: 'l2', kind: 'key.type', args: { text: String(a.text) } }]);
      case 'clear': return byItem('element.clear');
      case 'choose': {
        if (!item) return { ok: false, error: `${e?.label || 'That'} isn't one I can reach now.` };
        return fromNav(await nav.selectOption(item.n, String(a.option ?? '')));
      }
      // A slider's or a stepper's value, set by Accessibility (no keys).
      case 'set_value': return byItem('element.set', { text: String(a.value ?? ''), background: true });
      // An element's own text (a link's address), put on the clipboard and read back; else the selection (its key).
      case 'copy': {
        if (!e) return focusThen([{ id: 'l1', kind: 'key.press', args: { combo: `${mod}+c` } }]);
        const text = e.url || e.value || e.label;
        return text ? copied(text, e.url ? `the link of ${e.label || 'that'}` : `${e.label || 'its'} text`) : { ok: false, error: `${e.label || 'That'} has no text to copy.` };
      }
      case 'copy_link': {
        if (e) return e.url ? copied(e.url, `the link of ${e.label || 'that'}`) : { ok: false, error: `${e.label || 'That'} has no link I can read.` };
        const page = m.window?.url;
        return page ? copied(page, "the page's address") : { ok: false, error: "I can't read this page's address." };
      }
      case 'cut': return focusThen([{ id: 'l1', kind: 'key.press', args: { combo: `${mod}+x` } }]);
      case 'paste': return focusThen([{ id: 'l1', kind: 'key.press', args: { combo: `${mod}+v` } }]);
      case 'select_all': case 'highlight': return focusThen([{ id: 'l1', kind: 'key.press', args: { combo: `${mod}+a` } }]);
      case 'drag': {
        const to = typeof a.to === 'string' ? findRef(m, a.to) : null;
        const toFrame = to?.element?.frame ?? to?.structure?.frame ?? null;
        // No target: a way, by a bit, some or a lot of the pane it splits ("make the sidebar wider": its divider right
        // by some, DRAG_SHARE).
        const way = !to && typeof a.direction === 'string' ? a.direction : '';
        if (!e?.frame || (!toFrame && !way)) return { ok: false, error: 'Drag needs both ends on screen.' };
        await table();
        const from = local(m, middle(e.frame).x, middle(e.frame).y);
        const pane = way ? paneFrameOf(m, e, way) : null;
        if (way && !pane) return { ok: false, error: "I can't tell how wide that pane is." };
        const d = pane ? Math.round(dragShare(a.amount) * pane[way === 'up' || way === 'down' ? 3 : 2]) : 0;
        const dest = toFrame ? local(m, middle(toFrame).x, middle(toFrame).y)
          : { x: from.x + (way === 'right' ? d : way === 'left' ? -d : 0), y: from.y + (way === 'down' ? d : way === 'up' ? -d : 0) };
        return act([{ id: 'l1', kind: 'pointer.drag', target: { point: from }, args: { from, to: dest } } as unknown as RuntimeAction]);
      }
      case 'key': return keys(String(a.keys ?? '').trim().toLowerCase());
      default: return null;
    }
  }

  /** Text on the clipboard, read back: never logged, and the line names what was copied, not its words. */
  async function copied(text: string, what: string): Promise<Ran> {
    const put = await nav.clipboard({ op: 'write', text });
    if (typeof put.error === 'string') return { ok: false, error: put.error };
    const back = await nav.clipboard({ op: 'read' });
    const same = typeof back.text === 'string' && back.text === text.slice(0, back.text.length) && back.text.length > 0;
    return { ok: true, verified: same, line: same ? `Copied ${what}.` : `I copied ${what}, but the clipboard doesn't show it.` };
  }

  /** SYSTEM: the volume and a screenshot, each said from its own read-back. Do Not Disturb and notifications: not yet. */
  async function systemCall(call: ApiCall): Promise<Ran | null> {
    const a = call.args ?? {};
    switch (call.tool) {
      case 'system.volume': {
        if (!nav.system) return UNSUPPORTED;
        const ask = typeof a.mute === 'boolean' ? { mute: a.mute } : a.step === 'up' || a.step === 'down' ? { step: a.step as 'up' | 'down' } : { level: Math.round(Number(a.level)) };
        const r = await nav.system.volume(ask);
        if (!r.ok) return { ok: false, error: r.error };
        const { volume, muted } = r.system;
        const held = 'mute' in ask ? muted === ask.mute : 'level' in ask ? volume === ask.level && !muted : true;
        return { ok: true, verified: held, line: muted ? 'The sound is muted.' : `The volume is at ${volume}.` };
      }
      case 'system.screenshot': {
        // The whole screen, saved where the OS keeps screenshots; to the clipboard or of one window: not yet.
        if (!nav.system || a.to !== 'file' || a.window) return UNSUPPORTED;
        const r = await nav.system.screenshot();
        return r.ok ? { ok: true, verified: true, line: `Saved the screenshot as ${r.system.saved}.` } : { ok: false, error: r.error };
      }
      case 'system.do_not_disturb': case 'notification.dismiss': return UNSUPPORTED;
      default: return null;
    }
  }

  // The text the last type or replace put in (memory only, never logged): a terminal's guard question names it when
  // the terminal's input reads empty.
  let lastTyped = '';
  let lastField = '';

  return {
    /**
     * Runs one call. `confirmed`: the person said yes to this call's question. Returns the result, or {ask} (the
     * question to say first) when the call is guarded and not yet confirmed.
     */
    async run(call: ApiCall, { confirmed = false, quick = false }: { confirmed?: boolean; quick?: boolean } = {}): Promise<CallResult & { ask?: string; settle?: { reads: number; ms: number }; pending?: boolean }> {
      const read = await nav.readMap();
      if ('error' in read) return { ok: false, verified: false, changed: false, error: read.error, line: read.error, digest: '' };
      const before = read;
      const bad = checkCall(call, before);
      if (bad) return { ok: false, verified: false, changed: false, error: bad.error, line: bad.error, digest: before.digest };
      // What was typed counts only while the field it went into is still on screen (pass 11: a compose typed in an
      // earlier goal, long gone, made Gmail's Reply ask with its text).
      const fieldThere = !!lastField && !!findRef(before, lastField)?.element;
      // A read moves nothing but the list's scroll, and asks nothing.
      if (call.tool === 'read') return readCall(call, before);
      const question = confirmed ? null : guardQuestion(call, before, fieldThere ? { lastTyped, lastField } : {});
      if (question) return { ok: false, verified: false, changed: false, error: 'asked first', line: question, digest: before.digest, ask: question };
      let ran: Ran | null;
      let after: ComputerMap | null = null;
      // A press or plain click on a Chromium app's navigation row opens it as section.open does, and is checked as one:
      // the text inside first, then the row, until the window shows it (the owner's simple-mode call: Slack's row was
      // pressed, only highlighted, and was said as done).
      const how = String(call.args?.how ?? 'click');
      const row = (call.tool === 'press' || (call.tool === 'click' && how === 'click')) && typeof call.args?.element === 'string' ? findRef(before, call.args.element)?.element : null;
      const asSection = !!row && !!nav.opensBySection?.(frontApp(before)?.name ?? '', row.role);
      const checked: ApiCall = asSection ? { tool: 'section.open', args: { section: String(call.args?.element) } } : call;
      if (checked.tool === 'section.open') ({ ran, after } = await openSection(before, String(checked.args?.section)));
      else ran = (await goTo(call, before)) ?? (await doCall(call, before)) ?? (await systemCall(call));
      if (!ran || ran.error === 'unsupported') return { ok: false, verified: false, changed: false, error: 'unsupported', line: `I can't do ${call.tool} here yet.`, digest: before.digest };
      if (ran.ask) return { ok: false, verified: false, changed: false, error: 'held for a yes', line: ran.ask, digest: before.digest, ask: ran.ask };
      if (ran.ok && (call.tool === 'type' || call.tool === 'replace')) {
        lastTyped = String(call.args?.text ?? '');
        lastField = typeof call.args?.element === 'string' ? call.args.element : before.window?.elements.find((e) => e.focused)?.ref ?? '';
        // `quick` (the voice step loop, the owner: "Done. Want me to send it?" came seconds after the typing): back as
        // soon as the keys went in, unchecked (`pending`); the loop reads the field back while its question is said.
        if (quick && call.tool === 'type') return { ok: true, verified: false, changed: true, line: 'Typed.', digest: before.digest, pending: true };
      }
      if (!after) { const again = await nav.readMap(); after = 'error' in again ? before : again; }
      let result = verifyCall(checked, before, after, ran);
      // The screen settles after a step (a window's minimize animation, a page's new title, a scroll's last frame):
      // an unverified result is read again a few times, a moment apart, before it is said so. How many reads that
      // took, and how long, goes with the result (so a lagging map read shows).
      const settleFrom = Date.now();
      let reads = 0;
      for (; ran.ok && !result.verified && typeof ran.line !== 'string' && reads < SETTLE_READS; reads += 1) {
        await nav.sleep(SETTLE_MS);
        const again = await nav.readMap();
        if ('error' in again) break;
        result = verifyCall(checked, before, again, ran);
      }
      const settle = reads ? { settle: { reads, ms: Date.now() - settleFrom } } : {};
      // A step checked by its own read-back (the clipboard, the volume, a file saved) says that, not the map.
      return ran.ok && typeof ran.line === 'string' ? { ...result, verified: ran.verified === true, line: ran.line } : { ...result, ...settle };
    },
  };
}
