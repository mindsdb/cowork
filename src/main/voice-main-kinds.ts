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
  observe: (app?: string) => Promise<Answer>;
  screen: () => Promise<Answer>;
  look: (input: { app?: string }) => Promise<Answer>;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** Whether an answer is a success: no error, no question pending. */
const ok = (a: Answer) => (a && typeof a === 'object' && !('error' in a && a.error) && !('ask' in a) ? { ok: true } : { ok: false, error: String((a as { error?: unknown })?.error ?? (a as { ask?: unknown })?.ask ?? 'it did not go through') });
const WINDOW_OPS: Record<string, string> = {
  'window.move': 'move', 'window.resize': 'resize', 'window.tile': 'tile', 'window.maximize': 'maximize', 'window.minimize': 'minimize',
  'window.restore': 'restore', 'window.close': 'close',
};

/** The nav call for a kind main runs; null when main doesn't run it either. */
export function mainKind(nav: MainKindNav, action: RuntimeAction): Promise<{ ok?: boolean; error?: string }> | null {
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
    case 'read.window': return nav.observe(app).then(ok);
    case 'see.screenshot': return nav.look(app ? { app } : {}).then(ok);
    default: return null;
  }
}
