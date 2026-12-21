/*
 * The catalog's kinds main runs itself (ENG-5836): an app brought up, a window changed, a desktop
 * switched, a tab shown, a menu item or a pop-up option chosen, the clipboard, a read or a look.
 * Each goes through computer-nav's tools as the call uses them, with their checks and confirms.
 * The executor (voice-executor.ts) sends here the kinds the helper doesn't run as commands.
 */
import type { RuntimeAction } from './voice-runtime';

type Answer = Record<string, unknown>;
/** The computer-nav tools these kinds use (createComputerNav's). */
export interface MainKindNav {
  bringToFront: (name: string, opts?: { words?: string }) => Promise<Answer>;
  goToWindow: (name: string, words: string, opts?: { raise?: boolean }) => Promise<Answer>;
  windowStep: (name: string, words: string, step: { op: string; x?: number; y?: number; width?: number; height?: number; side?: string }) => Promise<Answer>;
  menuPath: (name: string, path: string[]) => Promise<Answer>;
  tabTo: (app: string, title: string) => Promise<Answer>;
  tabs: (app: string, op: string, window?: number, tab?: number) => Promise<Answer>;
  selectOption: (n: number, option: string) => Promise<Answer>;
  desktop: (ask: { index?: number; step?: 1 | -1; other?: boolean; scan?: boolean; to?: number }) => Promise<Answer>;
  focusBack: (opts?: { take?: boolean }) => Promise<Answer>;
  clipboard: (input: { op: 'read' | 'write' | 'copy' | 'paste'; text?: string; n?: number }) => Promise<Answer>;
  observe: (app?: string, window?: boolean, quiet?: boolean, fresh?: boolean, text?: boolean) => Promise<Answer>;
  screen: () => Promise<Answer>;
  look: (input: { app?: string }) => Promise<Answer>;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** Whether an answer is a success: no error, no question pending. */
const ok = (a: Answer) => (a && typeof a === 'object' && !('error' in a && a.error) && !('ask' in a) ? { ok: true } : { ok: false, error: String((a as { error?: unknown })?.error ?? (a as { ask?: unknown })?.ask ?? 'it did not go through') });
/** What a read gives back for the result line and the never-repeat check: at most this much text. */
const MAX_READ_CHARS = 2000;
const MAX_READ_LINES = 40;
type ReadItem = { n?: number; role?: string; name?: string | null; value?: string | null; secure?: boolean };
type ReadLine = { path?: string; text?: string };
/** The window's text as the helper read it (`text: true`): a terminal's last lines first, then the rest. */
function windowText(observation: Record<string, unknown> | undefined): string {
  const lines = ((observation?.elements as { text?: { lines?: ReadLine[] } } | undefined)?.text?.lines ?? [])
    .map((l) => ({ terminal: l?.path === 'terminal', text: String(l?.text ?? '').trimEnd() })).filter((l) => l.text.trim());
  const terminal = lines.filter((l) => l.terminal).slice(-MAX_READ_LINES);
  const rest = lines.filter((l) => !l.terminal).slice(0, MAX_READ_LINES - terminal.length);
  return [...terminal, ...rest].map((l) => l.text).join('\n').slice(-MAX_READ_CHARS);
}
/** A read kind's answer: {ok, read} with what it found, or the read's error. A secure field's value is never read. */
function readOf(a: Answer, pick: { n?: number; label?: string } | null, list = false): { ok: boolean; error?: string; read?: string } {
  if (!a || typeof a !== 'object' || a.error) return { ok: false, error: String(a?.error ?? 'it did not go through') };
  const observation = a.observation as Record<string, unknown> | undefined;
  if (!observation) return { ok: true };
  const items = ((observation.elements as { items?: ReadItem[] } | undefined)?.items ?? []);
  if (list) return { ok: true, read: items.filter((i) => i.name).slice(0, 60).map((i) => `${i.role ?? ''} ${String(i.name)}`.trim()).join('\n').slice(0, MAX_READ_CHARS) };
  if (!pick) return { ok: true, read: windowText(observation) };
  const label = (pick.label ?? '').trim().toLowerCase();
  const byLabel = label ? items.filter((i) => String(i.name ?? '').trim().toLowerCase() === label) : [];
  const item = pick.n !== undefined ? items.find((i) => i.n === pick.n) : byLabel.length === 1 ? byLabel[0] : undefined;
  if (!item && byLabel.length > 1) return { ok: false, error: `${byLabel.length} elements on screen are called that: say which.` };
  if (!item) return { ok: false, error: 'That element is not on screen.' };
  // A terminal's output area reads as its last lines (contract v1.7), not the one line its value holds.
  if (item.role === 'terminal') return { ok: true, read: windowText(observation) };
  const value = item.secure ? '' : String(item.value ?? '');
  return { ok: true, read: `${String(item.name ?? '')}${value ? `: ${value}` : ''}`.slice(0, MAX_READ_CHARS) };
}

const WINDOW_OPS: Record<string, string> = {
  'window.move': 'move', 'window.resize': 'resize', 'window.tile': 'tile', 'window.maximize': 'maximize', 'window.minimize': 'minimize',
  'window.restore': 'restore', 'window.close': 'close',
};

/** The nav call for a kind main runs; null when main doesn't run it either. */
export function mainKind(nav: MainKindNav, action: RuntimeAction): Promise<{ ok?: boolean; error?: string; read?: string }> | null {
  const a = action.args ?? {};
  const t = action.target ?? {};
  const app = str(t.app) || str(a.app);
  const words = str(t.window_title) || str(a.words);
  const n = num(t.element_id);
  if (WINDOW_OPS[action.kind]) {
    return nav.windowStep(app, words, { op: WINDOW_OPS[action.kind], ...(num(a.x) !== undefined ? { x: num(a.x) } : {}), ...(num(a.y) !== undefined ? { y: num(a.y) } : {}),
      ...(num(a.width) !== undefined ? { width: num(a.width) } : {}), ...(num(a.height) !== undefined ? { height: num(a.height) } : {}), ...(str(a.side) ? { side: str(a.side) } : {}) }).then(ok);
  }
  switch (action.kind) {
    case 'app.front': return nav.bringToFront(app, { words }).then(ok);
    case 'window.focus': return nav.goToWindow(app, words || app, { raise: true }).then(ok);
    case 'menu.click': return nav.menuPath(app, Array.isArray(a.path) ? a.path.map(String) : []).then(ok);
    case 'tab.switch': return nav.tabTo(app, str(a.title)).then(ok);
    case 'tab.list': return nav.tabs(app, 'list').then(ok);
    case 'element.select': return n !== undefined ? nav.selectOption(n, str(a.option)).then(ok) : null;
    case 'desktop.switch': return nav.desktop({ index: num(a.n) }).then(ok);
    case 'desktop.list': return nav.screen().then(ok);
    case 'desktop.scan': return nav.desktop({ scan: true }).then(ok);
    case 'desktop.back': return nav.focusBack({ take: true }).then(ok);
    case 'clip.read': return nav.clipboard({ op: 'read' }).then(ok);
    case 'clip.copy': return nav.clipboard({ op: 'copy', ...(n !== undefined ? { n } : {}) }).then(ok);
    case 'clip.paste': return nav.clipboard({ op: 'paste', ...(n !== undefined ? { n } : {}) }).then(ok);
    // Reads read now (fresh, with the windows' text) and give back what they found, so the planner and the
    // result line have it, and a read that finds the same again counts as changing nothing.
    case 'read.window': return nav.observe(app, false, true, true, true).then((r) => readOf(r, null));
    case 'read.element': return nav.observe(app, false, true, true, true).then((r) => readOf(r, { n, label: str(t.label) }));
    case 'read.elements': return nav.observe(app, false, true, true, false).then((r) => readOf(r, null, true));
    case 'see.screenshot': return nav.look(app ? { app } : {}).then(ok);
    default: return null;
  }
}
