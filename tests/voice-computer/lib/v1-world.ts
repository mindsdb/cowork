/*
 * v1 under the evals (ENG-5836 Phase 0 baseline): main's real computer-nav, over a fake helper that
 * holds a recorded world (the helper's window answer, contract v1.8+) and moves through it as the real
 * one would: a desktop switch changes the current desktop, a raised window goes in front. It records
 * every helper call, so a case can check what v1 asked the helper to do. No screen is touched.
 */
import { createComputerNav, createFocusHistory, type HelperItem, type NavDeps } from '../../../src/main/computer-nav';
import type { ComputerOps } from '../../../src/main/computer-bridge';
import { directV2 } from './direct-v2';

export interface WorldWindow { id: number; pid: number; app: string; title: string; desktop: number | null; own?: boolean; minimized?: boolean; x?: number; y?: number; width?: number; height?: number }
export interface WorldDesktop { id: number; number: number; display: number; index: number; full_screen: boolean }
export interface WorldState {
  /** Front to back, every desktop. */
  everywhere: WorldWindow[];
  desktops: WorldDesktop[];
  current: number;
  running?: { app: string; bundle?: string; pid: number; hidden?: boolean }[];
  /** The elements of the front window, for observe. */
  items?: HelperItem[];
}

export interface HelperCall { method: string; input?: unknown }

export const DEFAULT_ITEMS: HelperItem[] = [
  { n: 1, role: 'textfield', name: 'Full name', value: '', enabled: true, layer: null, dialog: null, x: 100, y: 100, w: 320, h: 22, path: 'Signup form' },
  { n: 2, role: 'textfield', name: 'Email', value: '', enabled: true, layer: null, dialog: null, x: 100, y: 140, w: 320, h: 22, path: 'Signup form' },
  { n: 3, role: 'textfield', name: 'Company', value: 'Acme Corp', enabled: true, layer: null, dialog: null, x: 100, y: 180, w: 320, h: 22, path: 'Signup form' },
  { n: 4, role: 'button', name: 'Send', value: null, enabled: true, layer: null, dialog: null, x: 100, y: 220, w: 60, h: 24, path: 'Signup form' },
  { n: 5, role: 'checkbox', name: 'Newsletter', value: '0', enabled: true, layer: null, dialog: null, x: 100, y: 260, w: 20, h: 20, path: 'Signup form' },
];

const KNOWN_APPS = [
  { name: 'Terminal', path: '/System/Applications/Utilities/Terminal.app', bundle: 'com.apple.Terminal' },
  { name: 'Slack', path: '/Applications/Slack.app', bundle: 'com.tinyspeck.slackmacgap' },
  { name: 'Google Chrome', path: '/Applications/Google Chrome.app', bundle: 'com.google.Chrome' },
  { name: 'Safari', path: '/Applications/Safari.app', bundle: 'com.apple.Safari' },
  { name: 'TextEdit', path: '/System/Applications/TextEdit.app', bundle: 'com.apple.TextEdit' },
  { name: 'Notes', path: '/System/Applications/Notes.app', bundle: 'com.apple.Notes' },
  { name: 'Visual Studio Code', path: '/Applications/Visual Studio Code.app', bundle: 'com.microsoft.VSCode' },
  { name: 'Finder', path: '/System/Library/CoreServices/Finder.app', bundle: 'com.apple.finder' },
];

/** The helper's window answer for a world, as contract v1.8 shapes it. */
export function windowsAnswer(w: WorldState): Record<string, unknown> {
  const here = w.everywhere.filter((x) => x.desktop === w.current && !x.minimized);
  const top = here[0];
  const pids = new Map<string, number>();
  for (const x of w.everywhere) if (!pids.has(x.app)) pids.set(x.app, x.pid);
  return {
    frontmost: top ? { app: top.app, pid: top.pid, own: Boolean(top.own) } : null,
    pointer: { x: 640, y: 410 },
    windows: here.map((x) => ({ pid: x.pid, app: x.app, title: x.title, own: Boolean(x.own), x: x.x ?? 0, y: x.y ?? 25, width: x.width ?? 1200, height: x.height ?? 800 })),
    running: w.running ?? [...pids].map(([app, pid]) => ({ app, pid, hidden: false, on_screen: here.some((x) => x.app === app), desktops: [...new Set(w.everywhere.filter((x) => x.app === app && x.desktop !== null).map((x) => x.desktop))] })),
    desktops: { current: w.current, list: w.desktops.map((d) => ({ ...d, shown: d.number === w.current })) },
    everywhere: w.everywhere.map((x) => ({ id: x.id, pid: x.pid, app: x.app, title: x.title, own: Boolean(x.own), on_screen: x.desktop === w.current && !x.minimized, desktop: x.minimized ? null : x.desktop, x: x.x ?? 0, y: x.y ?? 25, width: x.width ?? 1200, height: x.height ?? 800 })),
  };
}

/** main's computer-nav over the world. `calls` lists every helper request, in order. */
export function v1World(start: WorldState, extra: Partial<NavDeps> & { focus_history?: { app: string; window: string; space?: number }[] } = {}) {
  const world: WorldState = structuredClone(start);
  const calls: HelperCall[] = [];
  let clip = '';
  let t = 1_000;
  // Each read is a new element table, as the helper's are.
  let tables = 0;
  const items = () => world.items ?? DEFAULT_ITEMS;
  const front = () => world.everywhere.find((x) => x.desktop === world.current && !x.minimized);
  const raise = (id: number) => {
    const i = world.everywhere.findIndex((x) => x.id === id);
    if (i < 0) return;
    const [win] = world.everywhere.splice(i, 1);
    // A minimized window comes back on the desktop in front.
    if (win.minimized || win.desktop === null) win.desktop = world.current;
    win.minimized = false;
    world.everywhere.unshift(win);
    if (win.desktop !== null) world.current = win.desktop;
  };
  const ops = {
    healthz: async () => ({ ok: true }),
    observe: async (input: Record<string, unknown>) => {
      calls.push({ method: 'observe', input });
      const app = String(input.target_app || front()?.app || '');
      return { ok: true, frame: { seq: 1, captured_at: 1, width: 1512, height: 982, display: 1, changed: true, changed_rect: null, jpeg_b64: input.frame || input.window ? 'QUJD' : null },
        elements: input.elements === false ? null : { table_id: `t${++tables}`, truncated: false, app, pid: front()?.pid ?? 1, items: items(), text: { lines: [{ text: 'New attendee' }] } },
        frontmost: front() ? { app: front()?.app, pid: front()?.pid } : null, pointer: null, frames_held: null, stopped: null };
    },
    act: async (input: { commands: Record<string, unknown>[] }) => {
      calls.push({ method: 'act', input });
      return { ok: true, results: input.commands.map((_, i) => ({ i, ok: true })), stopped: null, last_seq: 1 };
    },
    confirm: async () => ({ ok: true, approved: true, reason: 'approve' }),
    overlay: async () => ({ ok: true }),
    stop: async () => ({ ok: true }),
    windows: async () => { calls.push({ method: 'windows' }); return windowsAnswer(world); },
    desktop: async (input: { op: string; to?: number; space?: number; id?: number }) => {
      calls.push({ method: 'desktop', input });
      const from = world.current;
      const fromSpace = world.desktops.find((d) => d.number === from)?.id;
      if (input.op === 'switch') {
        const to = input.space ? world.desktops.find((d) => d.id === input.space)?.number : input.to;
        if (!to) return { ok: false, error: 'no_desktop' };
        world.current = to;
      } else if (input.op === 'window' && input.id) raise(input.id);
      return { ok: true, from, from_space: fromSpace, to: world.current, to_space: world.desktops.find((d) => d.number === world.current)?.id, via: 'keys', ms: 1 };
    },
    attention: async () => ({ ok: true }),
    // Contract v1.10: window steps and menu paths, on the fixture world (Format > Font > Bold exists).
    windowStep: async (input: { op: string; id: number }) => {
      calls.push({ method: 'window', input });
      const w = world.everywhere.find((x) => x.id === input.id);
      if (!w) return { ok: false, error: 'no_such_window' };
      if (input.op === 'minimize') w.minimized = true;
      if (input.op === 'restore') { w.minimized = false; raise(w.id); }
      if (input.op === 'close') world.everywhere = world.everywhere.filter((x) => x.id !== w.id);
      return { ok: true, op: input.op };
    },
    menu: async (input: { path: string[] }) => {
      calls.push({ method: 'menu', input });
      return input.path.join('>').toLowerCase() === 'format>font>bold' ? { ok: true, path: input.path } : { ok: false, error: 'element_missing' };
    },
    geometry: { lookup: () => null },
  };
  const focus = createFocusHistory();
  for (const p of extra.focus_history ?? []) focus.note(p);
  const deps: NavDeps = {
    supported: () => true,
    computer: () => ({ ops: ops as unknown as ComputerOps, permissions: () => ({ accessibility: true, screen: true }), dismissConfirm: () => undefined }) as never,
    v2: directV2((body) => (ops as unknown as ComputerOps).act(body)),
    openPrivacy: () => undefined,
    downscale: async (_image, size) => ({ base64: 'QUJD', ...size(1512, 982) }),
    pane: () => null,
    record: null,
    appName: 'MindsHub Cowork',
    dryRun: false,
    now: () => { t += 5; return t; },
    apps: { list: async () => KNOWN_APPS },
    focus,
    openApp: async (name: string) => { calls.push({ method: 'open_app', input: name }); const w = world.everywhere.find((x) => x.app === name); if (w) raise(w.id); return 'Opened.'; },
    clipboard: { readText: async () => clip, writeText: async (text: string) => { clip = text; } },
    defaultBrowser: () => 'Safari',
    ...extra,
  };
  return { nav: createComputerNav(deps), world, calls, focus, clipboard: { get: () => clip, set: (v: string) => { clip = v; } } };
}
