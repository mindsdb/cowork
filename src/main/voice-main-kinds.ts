/*
 * The catalog's kinds main runs itself (ENG-5836): an app brought up, a window changed, a desktop
 * switched, a tab shown, a menu item or a pop-up option chosen, the clipboard, a read or a look.
 * Each goes through computer-nav's tools as the call uses them, with their checks and confirms.
 * The executor (voice-executor.ts) sends here the kinds the helper doesn't run as commands.
 */
import { createHash } from 'node:crypto';
import type { RuntimeAction } from './voice-runtime';

type Answer = Record<string, unknown>;
/** The computer-nav tools these kinds use (createComputerNav's). */
export interface MainKindNav {
  bringToFront: (name: string, opts?: { words?: string }) => Promise<Answer>;
  goToWindow: (name: string, words: string, opts?: { raise?: boolean }) => Promise<Answer>;
  windowStep: (name: string, words: string, step: { op: string; x?: number; y?: number; width?: number; height?: number; side?: string }) => Promise<Answer>;
  /** A window carried to desktop N by its title bar (Mac). */
  carryWindow: (name: string, words: string, to: number) => Promise<Answer>;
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
  /** The system's own steps (voice-system.ts): the volume, a screenshot; absent where main can't run them. */
  system?: {
    volume: (ask: { step?: 'up' | 'down'; level?: number; mute?: boolean }) => Promise<{ ok: true; system: { volume: number; muted: boolean } } | { ok: false; error: string }>;
    screenshot: () => Promise<{ ok: true; system: { saved: string; folder: string } } | { ok: false; error: string }>;
  };
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
/** Whether an answer is a success: no error, no question pending. */
const ok = (a: Answer) => (a && typeof a === 'object' && !('error' in a && a.error) && !('ask' in a) ? { ok: true } : { ok: false, error: String((a as { error?: unknown })?.error ?? (a as { ask?: unknown })?.ask ?? 'it did not go through') });
/** What a read gives back for the result line and the never-repeat check: at most this much text. */
const MAX_READ_CHARS = 2000;
/** A window's text, for "summarize what happened": the planner's attempt.text holds up to 8000 (draft.9). */
const MAX_WINDOW_CHARS = 8000;
const MAX_READ_LINES = 250;
/** A look's picture sent back (base64 JPEG), at most (draft.10 attempt.image). */
const MAX_IMAGE_CHARS = 400_000;
type ReadItem = { n?: number; role?: string; name?: string | null; value?: string | null; secure?: boolean };
type ReadLine = { path?: string; text?: string };
/** The window's text as the helper read it (`text: true`): a terminal's last lines first, then the rest, keeping the
 *  rest's end when it doesn't all fit (ENG-5836: a chat's newest message is last; the head was what was kept). */
function windowText(observation: Record<string, unknown> | undefined): { text: string; cut: boolean } {
  const read = (observation?.elements as { text?: { lines?: ReadLine[]; cut?: boolean } } | undefined)?.text;
  const lines = (read?.lines ?? [])
    .map((l) => ({ terminal: l?.path === 'terminal', text: String(l?.text ?? '').trimEnd() })).filter((l) => l.text.trim());
  const terminal = lines.filter((l) => l.terminal).slice(-MAX_READ_LINES);
  const others = lines.filter((l) => !l.terminal);
  const rest = others.slice(Math.max(0, others.length - (MAX_READ_LINES - terminal.length)));
  const all = [...terminal, ...rest].map((l) => l.text).join('\n');
  const text = all.slice(-MAX_WINDOW_CHARS);
  return { text, cut: read?.cut === true || rest.length < others.length || text.length < all.length };
}
/** A read kind's answer: {ok, read} with what it found, or the read's error. A secure field's value is never read. */
function readOf(a: Answer, pick: { n?: number; label?: string } | null, list = false): { ok: boolean; error?: string; read?: string; cut?: boolean } {
  if (!a || typeof a !== 'object' || a.error) return { ok: false, error: String(a?.error ?? 'it did not go through') };
  const observation = a.observation as Record<string, unknown> | undefined;
  if (!observation) return { ok: true };
  const items = ((observation.elements as { items?: ReadItem[] } | undefined)?.items ?? []);
  if (list) return { ok: true, read: items.filter((i) => i.name).slice(0, 60).map((i) => `${i.role ?? ''} ${String(i.name)}`.trim()).join('\n').slice(0, MAX_READ_CHARS) };
  if (!pick) {
    const { text, cut } = windowText(observation);
    return { ok: true, read: text, ...(cut ? { cut: true } : {}) };
  }
  const label = (pick.label ?? '').trim().toLowerCase();
  const byLabel = label ? items.filter((i) => String(i.name ?? '').trim().toLowerCase() === label) : [];
  const item = pick.n !== undefined ? items.find((i) => i.n === pick.n) : byLabel.length === 1 ? byLabel[0] : undefined;
  if (!item && byLabel.length > 1) return { ok: false, error: `${byLabel.length} elements on screen are called that: say which.` };
  if (!item) return { ok: false, error: 'That element is not on screen.' };
  // A terminal's output area reads as its last lines (contract v1.7), not the one line its value holds.
  if (item.role === 'terminal') return { ok: true, read: windowText(observation).text.slice(-MAX_READ_CHARS) };
  const value = item.secure ? '' : String(item.value ?? '');
  return { ok: true, read: `${String(item.name ?? '')}${value ? `: ${value}` : ''}`.slice(0, MAX_READ_CHARS) };
}

/** The kinds main runs (mainKind below), for the executor's capabilities. Kept in step by a test. */
export const MAIN_KINDS = [
  'window.move', 'window.resize', 'window.tile', 'window.maximize', 'window.minimize', 'window.restore', 'window.close', 'window.to_desktop', 'app.front', 'window.focus',
  'menu.click', 'tab.switch', 'tab.list', 'element.select', 'desktop.switch', 'desktop.list', 'desktop.scan', 'desktop.back', 'clip.read', 'clip.copy',
  'clip.paste', 'read.window', 'read.element', 'read.elements', 'see.screenshot', 'system.volume', 'system.screenshot',
] as const;

const WINDOW_OPS: Record<string, string> = {
  'window.move': 'move', 'window.resize': 'resize', 'window.tile': 'tile', 'window.maximize': 'maximize', 'window.minimize': 'minimize',
  'window.restore': 'restore', 'window.close': 'close',
};

/** A clipboard text's length and a short digest: enough to tell a copy changed it, nothing of what it says. */
export function clipSig(text: string): { chars: number; sig: string } {
  return { chars: text.length, sig: createHash('sha256').update(text).digest('hex').slice(0, 16) };
}

/** The nav call for a kind main runs; null when main doesn't run it either. */
export function mainKind(nav: MainKindNav, action: RuntimeAction): Promise<{ ok?: boolean; error?: string; read?: string; cut?: boolean; image?: string; clip?: { chars: number; sig: string }; system?: Record<string, unknown> }> | null {
  const a = action.args ?? {};
  const t = action.target ?? {};
  // An app brought up may come named in args.name (step mode's place: the owner's 17:18 call brought up "").
  const app = str(t.app) || str(a.app) || (action.kind === 'app.front' ? str(a.name) : '');
  const words = str(t.window_title) || str(a.words);
  const n = num(t.element_id);
  if (WINDOW_OPS[action.kind]) {
    return nav.windowStep(app, words, { op: WINDOW_OPS[action.kind], ...(num(a.x) !== undefined ? { x: num(a.x) } : {}), ...(num(a.y) !== undefined ? { y: num(a.y) } : {}),
      ...(num(a.width) !== undefined ? { width: num(a.width) } : {}), ...(num(a.height) !== undefined ? { height: num(a.height) } : {}), ...(str(a.side) ? { side: str(a.side) } : {}) }).then(ok);
  }
  switch (action.kind) {
    case 'app.front': return nav.bringToFront(app, { words }).then(ok);
    case 'window.focus': return nav.goToWindow(app, words || app, { raise: true }).then(ok);
    case 'window.to_desktop': return num(a.n) !== undefined ? nav.carryWindow(app, words, num(a.n) as number).then(ok) : null;
    case 'menu.click': return nav.menuPath(app, Array.isArray(a.path) ? a.path.map(String) : []).then(ok);
    case 'tab.switch': return nav.tabTo(app, str(a.title)).then(ok);
    case 'tab.list': return nav.tabs(app, 'list').then(ok);
    case 'element.select': return n !== undefined ? nav.selectOption(n, str(a.option)).then(ok) : null;
    case 'desktop.switch': return nav.desktop({ index: num(a.n) }).then(ok);
    case 'desktop.list': return nav.screen().then(ok);
    case 'desktop.scan': return nav.desktop({ scan: true }).then(ok);
    case 'desktop.back': return nav.focusBack({ take: true }).then(ok);
    // What a step needs from a clipboard read is whether it changed and how long it is: its length and a digest, never
    // its text (the step path never says, logs or keeps what the clipboard holds).
    case 'clip.read': return nav.clipboard({ op: 'read' }).then((r) => (typeof (r as { text?: unknown }).text === 'string' ? { ok: true, clip: clipSig((r as { text: string }).text) } : ok(r)));
    case 'clip.copy': return nav.clipboard({ op: 'copy', ...(n !== undefined ? { n } : {}) }).then(ok);
    case 'clip.paste': return nav.clipboard({ op: 'paste', ...(n !== undefined ? { n } : {}) }).then(ok);
    // Reads read now (fresh, with the windows' text) and give back what they found, so the planner and the
    // result line have it, and a read that finds the same again counts as changing nothing.
    case 'read.window': return nav.observe(app, false, true, true, true).then((r) => readOf(r, null));
    case 'read.element': return nav.observe(app, false, true, true, true).then((r) => readOf(r, { n, label: str(t.label) }));
    case 'read.elements': return nav.observe(app, false, true, true, false).then((r) => readOf(r, null, true));
    // draft.10: the picture goes back to the plan loop (the person's multimodal model judges with it); never stored.
    case 'see.screenshot': return nav.look(app ? { app } : {}).then((r) => {
      const done = ok(r);
      const image = (r as { image?: unknown })?.image;
      return done.ok && typeof image === 'string' && image.length <= MAX_IMAGE_CHARS ? { ...done, image } : done;
    });
    // The volume and a screenshot, each said from what was read back after it (the level, the file saved).
    case 'system.volume': return nav.system ? nav.system.volume({
      ...(a.step === 'up' || a.step === 'down' ? { step: a.step } : {}), ...(num(a.level) !== undefined ? { level: num(a.level) } : {}), ...(typeof a.mute === 'boolean' ? { mute: a.mute } : {}),
    }) : null;
    case 'system.screenshot': return nav.system ? nav.system.screenshot() : null;
    default: return null;
  }
}
