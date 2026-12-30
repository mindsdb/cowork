/*
 * "Talk to your Mac" (ENG-5748): the computer-control contract, in one module.
 *
 * The HTTP half is what Electron main serves on 127.0.0.1 for anton's
 * `computer` tool (src/main/computer-bridge.ts). The contract is shared by
 * anton, cowork-server and this app; src/main/__fixtures__/computer-contract
 * holds byte-identical copies of its fixtures, and the tests parse them
 * through the guards below. The IPC half is what main and the floating
 * widget's renderer send each other.
 *
 * Request bodies are checked by hand-written guards (the app has no schema
 * library); each returns a tagged result.
 */

import type { DockItem, DockOp } from './widget-dock';
import type { AimStage } from './voice-aim';
import { scrubTerminalLine } from './secret-scrub';

/** GET /healthz's `version`, and the registration's. Bumped with any shape change, in every repo. */
export const COMPUTER_BRIDGE_VERSION = 1;

/** Where main registers the bridge with the local server, and where it reads whether the feature is on. */
export const COMPUTER_REGISTRATION_PATH = '/api/v1/runtime-credential/computer';
export const COMPUTER_STATUS_PATH = '/api/v1/computer/status';

/** JSON bodies are capped at 256 KB. */
export const MAX_COMPUTER_BODY_BYTES = 256 * 1024;
export const MAX_COMMANDS = 12;
export const MAX_TYPE_TEXT = 2000;
export const MAX_WAIT_MS = 10_000;
export const MAX_OPEN_TARGET = 200;
export const MAX_OBSERVE_TIMEOUT_MS = 10_000;
/** The bridge keeps the geometry of its last 8 frames. */
export const FRAME_GEOMETRY_RING = 8;

/** The operating systems with a computer-control helper (ENG-5748 macOS, ENG-5822 Windows). */
export type ComputerOs = 'darwin' | 'win32';

/** The talk shortcut's setting and its default (on a Mac). */
export const DEFAULT_TALK_SHORTCUT = 'ctrl+space';
/** The shortcuts Settings offers on a Mac. Each is one key plus modifiers the helper registers globally. */
export const TALK_SHORTCUT_CHOICES = ['ctrl+space', 'alt+space', 'ctrl+alt+space', 'cmd+shift+space', 'ctrl+shift+space'] as const;
/** On Windows: Ctrl+Space switches input languages and Alt+Space opens a window's
    system menu, so the default is Ctrl+Alt+Space, and the Windows key is never offered. */
export const WINDOWS_TALK_SHORTCUT_CHOICES = ['ctrl+alt+space', 'ctrl+shift+space', 'ctrl+space'] as const;

/** Each OS's talk-shortcut choices, its default first. */
export function talkShortcutChoices(os: ComputerOs | null | undefined): readonly string[] {
  return os === 'win32' ? WINDOWS_TALK_SHORTCUT_CHOICES : TALK_SHORTCUT_CHOICES;
}

export type HelperStatus = 'ready' | 'starting' | 'missing' | 'crashed';

export interface ComputerPermissions {
  screen: boolean;
  accessibility: boolean;
  microphone: boolean;
}

export interface DisplayInfo {
  id: number;
  x: number;
  y: number;
  width_pt: number;
  height_pt: number;
  scale: number;
  main: boolean;
}

/** A frame's display geometry, as the helper reports it with each frame. */
export interface FrameGeometry {
  x: number;
  y: number;
  width_pt: number;
  height_pt: number;
  width: number;
  height: number;
}

// ---- Errors ---------------------------------------------------------------

/** The contract's per-command error codes, plus the bridge's own refusals. */
export type ComputerErrorCode =
  | 'stale_target' | 'element_missing' | 'element_disabled' | 'no_frame_mapping' | 'refused_chord'
  | 'self_target' | 'off_screen' | 'not_front' | 'open_not_found' | 'permission_missing' | 'helper_unavailable'
  | 'stopped' | 'skipped' | 'bad_command' | 'timeout'
  | 'unauthorized' | 'forbidden' | 'not_found' | 'too_large' | 'internal';

export const COMPUTER_ERROR_STATUS: Record<ComputerErrorCode, number> = {
  bad_command: 400,
  unauthorized: 401,
  forbidden: 403,
  permission_missing: 403,
  refused_chord: 403,
  self_target: 403,
  not_found: 404,
  element_missing: 404,
  open_not_found: 404,
  stale_target: 409,
  element_disabled: 409,
  no_frame_mapping: 409,
  off_screen: 409,
  not_front: 409,
  stopped: 409,
  skipped: 409,
  too_large: 413,
  internal: 500,
  helper_unavailable: 503,
  timeout: 504,
};

/** A refusal the bridge answers as `{ok: false, error, message}` with the code's status. */
export class ComputerError extends Error {
  readonly code: ComputerErrorCode;

  constructor(code: ComputerErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'ComputerError';
  }

  get status(): number {
    return COMPUTER_ERROR_STATUS[this.code];
  }

  body(): { ok: false; error: ComputerErrorCode; message: string } {
    return { ok: false, error: this.code, message: this.message };
  }
}

// ---- Guards ---------------------------------------------------------------

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };
const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const refuse = <T>(message: string): Parsed<T> => ({ ok: false, message });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInt = (v: unknown): v is number => Number.isInteger(v);

export interface ObserveRequest {
  display?: number;
  target_app?: string;
  elements: boolean;
  max_edge: number;
  after_seq?: number;
  timeout_ms: number;
  /** Contract v1.1. False: the element table alone, no capture and no Screen
      Recording needed; the frame has the display's own points and `jpeg_b64` null. */
  frame?: boolean;
  /** Contract v1.1. True: capture the target app's frontmost window alone,
      long edge at most WINDOW_MAX_EDGE, instead of the whole display. */
  window?: boolean;
  /** Contract v1.2. With no target_app: the topmost app that isn't this one,
      when this one is in front ("what's on my screen" asked from Cowork). */
  skip_own?: boolean;
  /** v1.3: report a pending stop in `stopped` without clearing it (the voice loop's and the screen's reads). */
  keep_stop?: boolean;
  /** v1.5: add `elements.text`, what the windows say (a task that reads). */
  text?: boolean;
}

/** The longest edge of a `window: true` frame. */
export const WINDOW_MAX_EDGE = 768;

/** v1.7: a terminal's output, the one value a read carries: its table role and its `text` lines' path. */
export const TERMINAL_ROLE = 'terminal';
export const TERMINAL_PATH = 'terminal';

/**
 * An observe answer's `elements` with a terminal's output masked (v1.7):
 * secret-shaped values in its `text` lines and in its item's value become
 * [redacted] before the answer leaves the desktop. Everything else as it was.
 */
export function maskTerminalOutput<T>(elements: T): T {
  if (!elements || typeof elements !== 'object') return elements;
  const e = elements as { items?: unknown; text?: { lines?: unknown } };
  const items = Array.isArray(e.items)
    ? e.items.map((item) => {
      const it = item as { role?: unknown; value?: unknown };
      return it && it.role === TERMINAL_ROLE && typeof it.value === 'string' ? { ...it, value: scrubTerminalLine(it.value) } : item;
    })
    : e.items;
  const lines = Array.isArray(e.text?.lines)
    ? e.text.lines.map((line) => {
      const l = line as { path?: unknown; text?: unknown };
      return l && l.path === TERMINAL_PATH && typeof l.text === 'string' ? { ...l, text: scrubTerminalLine(l.text) } : line;
    })
    : undefined;
  return {
    ...e,
    ...(Array.isArray(e.items) ? { items } : {}),
    ...(lines ? { text: { ...e.text, lines } } : {}),
  } as T;
}

export function parseObserveRequest(body: unknown): Parsed<ObserveRequest> {
  const b = body === undefined ? {} : body;
  if (!isRecord(b)) return refuse('the body must be a JSON object');
  const out: ObserveRequest = { elements: true, max_edge: 1280, timeout_ms: 1500 };
  if (b.display !== undefined) {
    if (!isInt(b.display) || b.display < 0) return refuse('display must be a display id');
    out.display = b.display;
  }
  if (b.target_app !== undefined && b.target_app !== null) {
    if (typeof b.target_app !== 'string' || !b.target_app.trim() || b.target_app.length > MAX_OPEN_TARGET) return refuse('target_app must be an app name or bundle id');
    out.target_app = b.target_app;
  }
  if (b.elements !== undefined) {
    if (typeof b.elements !== 'boolean') return refuse('elements must be true or false');
    out.elements = b.elements;
  }
  if (b.max_edge !== undefined) {
    if (!isInt(b.max_edge) || b.max_edge < 320 || b.max_edge > 1920) return refuse('max_edge must be 320 to 1920');
    out.max_edge = b.max_edge;
  }
  if (b.after_seq !== undefined && b.after_seq !== null) {
    if (!isInt(b.after_seq) || b.after_seq < 0) return refuse('after_seq must be a frame seq');
    out.after_seq = b.after_seq;
  }
  if (b.timeout_ms !== undefined) {
    if (!isInt(b.timeout_ms) || b.timeout_ms < 0 || b.timeout_ms > MAX_OBSERVE_TIMEOUT_MS) return refuse(`timeout_ms must be 0 to ${MAX_OBSERVE_TIMEOUT_MS}`);
    out.timeout_ms = b.timeout_ms;
  }
  if (b.frame !== undefined) {
    if (typeof b.frame !== 'boolean') return refuse('frame must be true or false');
    if (!b.frame) out.frame = false;
  }
  if (b.window !== undefined) {
    if (typeof b.window !== 'boolean') return refuse('window must be true or false');
    if (b.window) out.window = true;
  }
  if (b.skip_own !== undefined) {
    if (typeof b.skip_own !== 'boolean') return refuse('skip_own must be true or false');
    if (b.skip_own) out.skip_own = true;
  }
  if (b.keep_stop !== undefined) {
    if (typeof b.keep_stop !== 'boolean') return refuse('keep_stop must be true or false');
    if (b.keep_stop) out.keep_stop = true;
  }
  if (b.text !== undefined) {
    if (typeof b.text !== 'boolean') return refuse('text must be true or false');
    if (b.text) out.text = true;
  }
  if (out.frame === false && out.window) return refuse('frame: false takes no window');
  return ok(out);
}

export type MouseButton = 'left' | 'right' | 'middle';

export type ComputerCommand =
  | { op: 'move'; x: number; y: number }
  | { op: 'click'; x: number; y: number; button?: MouseButton; count?: number }
  | { op: 'drag'; x1: number; y1: number; x2: number; y2: number }
  | { op: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { op: 'type'; text: string }
  | { op: 'press'; keys: string[] }
  | { op: 'wait'; ms: number }
  | { op: 'open'; target: string }
  | { op: 'el_press'; n: number }
  | { op: 'el_focus'; n: number }
  | { op: 'el_type'; n: number; text: string }
  // A field's value set by Accessibility alone (contract v1.11, the background lane): no focus, pointer or keys.
  | { op: 'el_set'; n: number; text: string };

const MODIFIER_ALIASES: Record<string, string> = {
  command: 'cmd', meta: 'cmd', super: 'cmd', '⌘': 'cmd',
  option: 'alt', opt: 'alt', '⌥': 'alt',
  control: 'ctrl', ctl: 'ctrl', '⌃': 'ctrl',
  esc: 'escape', enter: 'return',
};

/** A key name as the refusal list compares it. */
export function normalizeKey(name: string): string {
  const k = name.trim().toLowerCase();
  return MODIFIER_ALIASES[k] ?? k;
}

/** The contract's hard refusals: lock, log out and force-quit chords, as
    modifiers plus one main key. */
const REFUSED_CHORDS: ReadonlyArray<{ modifiers: readonly string[]; key: string }> = [
  { modifiers: ['ctrl', 'cmd'], key: 'q' },
  { modifiers: ['cmd', 'shift'], key: 'q' },
  { modifiers: ['cmd', 'alt', 'shift'], key: 'q' },
  { modifiers: ['cmd', 'alt'], key: 'escape' },
  { modifiers: ['cmd', 'alt', 'shift'], key: 'escape' },
  { modifiers: ['cmd', 'ctrl'], key: 'power' },
  { modifiers: ['ctrl', 'alt', 'cmd'], key: 'eject' },
];
const MODIFIERS = new Set(['cmd', 'ctrl', 'alt', 'shift', 'fn']);

/** Whether pressing `keys` together would send a refused chord. A press is
    refused when one of its main keys is a refused chord's key and its
    modifiers include all of that chord's: an extra key or modifier
    (cmd+alt+shift+q+a, fn+ctrl+cmd+q) still sends the keystroke. `fn` is
    ignored. The helper applies the same rule (ChordRefusal in Swift). */
export function isRefusedChord(keys: readonly string[]): boolean {
  const all = new Set(keys.map(normalizeKey).filter((k) => k !== 'fn'));
  const held = [...all].filter((k) => MODIFIERS.has(k));
  return REFUSED_CHORDS.some((chord) => all.has(chord.key) && chord.modifiers.every((m) => held.includes(m)));
}

/** One command's shape, or why not. Coordinates are frame pixels; bounds are checked against the frame later. */
export function parseCommand(raw: unknown): Parsed<ComputerCommand> {
  if (!isRecord(raw) || typeof raw.op !== 'string') return refuse('each command needs an op');
  const nums = (...names: string[]) => names.every((n) => isNum(raw[n]));
  const text = (max: number) => typeof raw.text === 'string' && raw.text.length <= max;
  switch (raw.op) {
    case 'move':
      return nums('x', 'y') ? ok({ op: 'move', x: raw.x as number, y: raw.y as number }) : refuse('move needs x and y');
    case 'click': {
      if (!nums('x', 'y')) return refuse('click needs x and y');
      const button = raw.button ?? 'left';
      if (button !== 'left' && button !== 'right' && button !== 'middle') return refuse('button must be left, right or middle');
      const count = raw.count ?? 1;
      if (!isInt(count) || count < 1 || count > 3) return refuse('count must be 1 to 3');
      return ok({ op: 'click', x: raw.x as number, y: raw.y as number, button, count });
    }
    case 'drag':
      return nums('x1', 'y1', 'x2', 'y2')
        ? ok({ op: 'drag', x1: raw.x1 as number, y1: raw.y1 as number, x2: raw.x2 as number, y2: raw.y2 as number })
        : refuse('drag needs x1, y1, x2 and y2');
    case 'scroll':
      if (!nums('x', 'y') || !isInt(raw.dx) || !isInt(raw.dy)) return refuse('scroll needs x, y, dx and dy');
      return ok({ op: 'scroll', x: raw.x as number, y: raw.y as number, dx: raw.dx as number, dy: raw.dy as number });
    case 'type':
      return text(MAX_TYPE_TEXT) ? ok({ op: 'type', text: raw.text as string }) : refuse(`type needs text of at most ${MAX_TYPE_TEXT} characters`);
    case 'press': {
      const keys = raw.keys;
      if (!Array.isArray(keys) || keys.length < 1 || keys.length > 6 || !keys.every((k) => typeof k === 'string' && k.trim())) {
        return refuse('press needs keys: a list of 1 to 6 key names');
      }
      return ok({ op: 'press', keys: keys as string[] });
    }
    case 'wait':
      return isInt(raw.ms) && (raw.ms as number) >= 0 && (raw.ms as number) <= MAX_WAIT_MS
        ? ok({ op: 'wait', ms: raw.ms as number })
        : refuse(`wait needs ms from 0 to ${MAX_WAIT_MS}`);
    case 'open': {
      const target = raw.target;
      if (typeof target !== 'string' || !target.trim() || target.length > MAX_OPEN_TARGET) return refuse(`open needs a target of at most ${MAX_OPEN_TARGET} characters`);
      if (target.includes(':') && !/^(https:\/\/|mailto:)/i.test(target.trim())) return refuse('open takes only https:// and mailto: links');
      return ok({ op: 'open', target });
    }
    case 'el_press':
    case 'el_focus':
      return isInt(raw.n) && (raw.n as number) >= 1 ? ok({ op: raw.op, n: raw.n as number }) : refuse(`${raw.op} needs n`);
    case 'el_type':
      if (!isInt(raw.n) || (raw.n as number) < 1) return refuse('el_type needs n');
      return text(MAX_TYPE_TEXT) ? ok({ op: 'el_type', n: raw.n as number, text: raw.text as string }) : refuse(`el_type needs text of at most ${MAX_TYPE_TEXT} characters`);
    // The helper has run el_set since contract v1.11; main refused it here, so a value set by Accessibility never ran.
    case 'el_set':
      if (!isInt(raw.n) || (raw.n as number) < 1) return refuse('el_set needs n');
      return text(MAX_TYPE_TEXT) ? ok({ op: 'el_set', n: raw.n as number, text: raw.text as string }) : refuse(`el_set needs text of at most ${MAX_TYPE_TEXT} characters`);
    default:
      return refuse(`unknown op ${String(raw.op)}`);
  }
}

export interface ActRequest {
  frame_seq: number;
  table_id: string | null;
  /** Raw commands: each is checked on its own, so a bad one fails in its place in the batch. */
  commands: unknown[];
  confirmed: number[];
}

export function parseActRequest(body: unknown): Parsed<ActRequest> {
  if (!isRecord(body)) return refuse('the body must be a JSON object');
  if (!isInt(body.frame_seq) || body.frame_seq < 0) return refuse('frame_seq is required');
  if (body.table_id !== undefined && body.table_id !== null && (typeof body.table_id !== 'string' || !/^[A-Za-z0-9._-]{1,64}$/.test(body.table_id))) {
    return refuse('table_id must be the table id observe returned');
  }
  if (!Array.isArray(body.commands) || body.commands.length === 0 || body.commands.length > MAX_COMMANDS) {
    return refuse(`commands must list 1 to ${MAX_COMMANDS} commands`);
  }
  const confirmed = body.confirmed ?? [];
  if (!Array.isArray(confirmed) || !confirmed.every(isInt)) return refuse('confirmed must list command indexes');
  return ok({ frame_seq: body.frame_seq, table_id: (body.table_id as string | undefined) ?? null, commands: body.commands, confirmed: confirmed as number[] });
}

export interface ConfirmRequest {
  id: string;
  summary: string;
  detail: string;
  target: { x: number; y: number; frame_seq: number } | null;
  countdown_s: number;
}

export const DEFAULT_CONFIRM_COUNTDOWN_S = 10;
export const MAX_CONFIRM_COUNTDOWN_S = 60;

export function parseConfirmRequest(body: unknown): Parsed<ConfirmRequest> {
  if (!isRecord(body)) return refuse('the body must be a JSON object');
  if (typeof body.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(body.id)) return refuse('id is required');
  if (typeof body.summary !== 'string' || !body.summary.trim() || body.summary.length > 200) return refuse('summary is required (at most 200 characters)');
  const detail = body.detail ?? '';
  if (typeof detail !== 'string' || detail.length > 400) return refuse('detail must be at most 400 characters');
  let target: ConfirmRequest['target'] = null;
  if (body.target !== undefined && body.target !== null) {
    const t = body.target;
    if (!isRecord(t) || !isNum(t.x) || !isNum(t.y) || !isInt(t.frame_seq)) return refuse('target needs x, y and frame_seq');
    target = { x: t.x, y: t.y, frame_seq: t.frame_seq };
  }
  const countdown = body.countdown_s ?? DEFAULT_CONFIRM_COUNTDOWN_S;
  if (!isNum(countdown) || countdown < 1 || countdown > MAX_CONFIRM_COUNTDOWN_S) return refuse(`countdown_s must be 1 to ${MAX_CONFIRM_COUNTDOWN_S}`);
  return ok({ id: body.id, summary: body.summary, detail, target, countdown_s: countdown });
}

export const WIDGET_STATES = ['idle', 'listening', 'thinking', 'working', 'waiting', 'done', 'error', 'stopped'] as const;
export type WidgetState = typeof WIDGET_STATES[number];

export type OverlayRequest =
  | { op: 'state'; state: WidgetState; label: string }
  | { op: 'preview'; x: number; y: number; frame_seq: number; label: string }
  | { op: 'cancel_preview' }
  | { op: 'answer'; text: string };

export function parseOverlayRequest(body: unknown): Parsed<OverlayRequest> {
  if (!isRecord(body)) return refuse('the body must be a JSON object');
  const label = body.label ?? '';
  if (typeof label !== 'string' || label.length > 120) return refuse('label must be at most 120 characters');
  switch (body.op) {
    case 'state':
      return (WIDGET_STATES as readonly unknown[]).includes(body.state)
        ? ok({ op: 'state', state: body.state as WidgetState, label })
        : refuse(`state must be one of ${WIDGET_STATES.join(', ')}`);
    case 'preview':
      return isNum(body.x) && isNum(body.y) && isInt(body.frame_seq)
        ? ok({ op: 'preview', x: body.x, y: body.y, frame_seq: body.frame_seq, label })
        : refuse('preview needs x, y and frame_seq');
    case 'cancel_preview':
      return ok({ op: 'cancel_preview' });
    case 'answer':
      return typeof body.text === 'string' && body.text.length <= 4000 ? ok({ op: 'answer', text: body.text }) : refuse('answer needs text');
    default:
      return refuse('op must be state, preview, cancel_preview or answer');
  }
}

// ---- Mapping -------------------------------------------------------------

/** Frame pixels to global points (Quartz, top-left origin), by the contract's formula. */
export function frameToGlobal(g: FrameGeometry, cx: number, cy: number): { x: number; y: number } {
  const round = (v: number) => Math.round(v * 10) / 10;
  return {
    x: round(g.x + (cx + 0.5) * g.width_pt / g.width),
    y: round(g.y + (cy + 0.5) * g.height_pt / g.height),
  };
}

/** Global points back to frame pixels, or null off the frame's display. */
export function globalToFrame(g: FrameGeometry, gx: number, gy: number): { x: number; y: number } | null {
  const lx = gx - g.x;
  const ly = gy - g.y;
  if (lx < 0 || ly < 0 || lx >= g.width_pt || ly >= g.height_pt) return null;
  return { x: Math.floor(lx * g.width / g.width_pt), y: Math.floor(ly * g.height / g.height_pt) };
}

export function onFrame(g: FrameGeometry, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < g.width && y < g.height;
}

/** A command as the helper runs it: coordinates in global points. Scroll deltas stay in pixels. */
export type HelperCommand = Record<string, unknown> & { op: string };

/** Maps one checked command into global points, or names the refusal. */
export function toHelperCommand(cmd: ComputerCommand, g: FrameGeometry): { ok: true; command: HelperCommand } | { ok: false; error: ComputerErrorCode; message: string } {
  const pts: Array<[number, number]> = [];
  if ('x' in cmd) pts.push([cmd.x, cmd.y]);
  if (cmd.op === 'drag') pts.push([cmd.x1, cmd.y1], [cmd.x2, cmd.y2]);
  for (const [x, y] of pts) {
    if (!onFrame(g, x, y)) return { ok: false, error: 'off_screen', message: `(${x}, ${y}) is outside the ${g.width}x${g.height} frame` };
  }
  if (cmd.op === 'press' && isRefusedChord(cmd.keys)) {
    return { ok: false, error: 'refused_chord', message: 'That key combination locks, logs out or force-quits, so it is never sent.' };
  }
  switch (cmd.op) {
    case 'move': {
      const p = frameToGlobal(g, cmd.x, cmd.y);
      return { ok: true, command: { op: 'move', x: p.x, y: p.y } };
    }
    case 'click': {
      const p = frameToGlobal(g, cmd.x, cmd.y);
      return { ok: true, command: { op: 'click', x: p.x, y: p.y, button: cmd.button ?? 'left', count: cmd.count ?? 1 } };
    }
    case 'scroll': {
      const p = frameToGlobal(g, cmd.x, cmd.y);
      return { ok: true, command: { op: 'scroll', x: p.x, y: p.y, dx: cmd.dx, dy: cmd.dy } };
    }
    case 'drag': {
      const a = frameToGlobal(g, cmd.x1, cmd.y1);
      const b = frameToGlobal(g, cmd.x2, cmd.y2);
      return { ok: true, command: { op: 'drag', x1: a.x, y1: a.y, x2: b.x, y2: b.y } };
    }
    default:
      return { ok: true, command: { ...cmd } };
  }
}

/** The geometry of the last `capacity` frames, by seq. */
export class FrameGeometryRing {
  private readonly items: Array<[number, FrameGeometry]> = [];

  constructor(private readonly capacity = FRAME_GEOMETRY_RING) {}

  add(seq: number, g: FrameGeometry): void {
    const at = this.items.findIndex(([s]) => s === seq);
    if (at >= 0) this.items.splice(at, 1);
    this.items.push([seq, g]);
    while (this.items.length > this.capacity) this.items.shift();
  }

  /** Forgets every frame: the helper's capture restarted, so none of them maps the screen any more. */
  clear(): void {
    this.items.length = 0;
  }

  get(seq: number): FrameGeometry | null {
    return this.items.find(([s]) => s === seq)?.[1] ?? null;
  }

  latest(): { seq: number; geometry: FrameGeometry } | null {
    const last = this.items[this.items.length - 1];
    return last ? { seq: last[0], geometry: last[1] } : null;
  }
}

// ---- The confirm pill ----------------------------------------------------

/** Clicks in the pill's first half second are ignored. */
export const CONFIRM_ARM_MS = 500;
/** Hovering pauses the countdown for at most this long in all, so a pointer
    left resting on the pill can't hold a confirm (and anton's call) open. */
export const MAX_CONFIRM_PAUSE_MS = 30_000;

export type ConfirmReason = 'timeout' | 'cancel' | 'approve' | 'escape' | 'no_widget';

/**
 * The pill's clock and its rules, the same in main and in the widget:
 * running out the clock is no; a click before CONFIRM_ARM_MS is ignored;
 * hovering pauses the countdown. There is no keyboard shortcut.
 */
export class ConfirmClock {
  private remainingMs: number;
  private runningSince: number | null;
  private readonly shownAt: number;
  private answered: ConfirmReason | null = null;
  private pausedMs = 0;

  constructor(countdownS: number, now: number) {
    this.remainingMs = countdownS * 1000;
    this.shownAt = now;
    this.runningSince = now;
  }

  /* When the current pause began, or null while the clock runs. */
  private pausedSince: number | null = null;

  /** What is left of the countdown at `now`. A pause past its allowance runs the clock again. */
  left(now: number): number {
    if (this.pausedSince !== null) {
      const over = this.pausedMs + (now - this.pausedSince) - MAX_CONFIRM_PAUSE_MS;
      return over > 0 ? Math.max(0, this.remainingMs - over) : this.remainingMs;
    }
    const running = this.runningSince === null ? 0 : now - this.runningSince;
    return Math.max(0, this.remainingMs - running);
  }

  hover(on: boolean, now: number): void {
    if (this.answered) return;
    if (on && this.pausedSince === null) {
      this.remainingMs = this.left(now);
      this.runningSince = null;
      this.pausedSince = now;
    } else if (!on && this.pausedSince !== null) {
      this.remainingMs = this.left(now);
      this.pausedMs = Math.min(MAX_CONFIRM_PAUSE_MS, this.pausedMs + (now - this.pausedSince));
      this.pausedSince = null;
      this.runningSince = now;
    }
  }

  /** The answer once there is one: a click after the arm time, or the clock running out. */
  click(choice: 'approve' | 'cancel', now: number): ConfirmReason | null {
    if (this.answered) return this.answered;
    if (now - this.shownAt < CONFIRM_ARM_MS) return null;
    if (this.expired(now)) return this.answered;
    this.answered = choice;
    return choice;
  }

  /** True once the countdown ran out; the answer is then `timeout`. */
  expired(now: number): boolean {
    if (this.answered) return this.answered === 'timeout';
    if (this.left(now) > 0) return false;
    this.answered = 'timeout';
    return true;
  }

  get answer(): ConfirmReason | null {
    return this.answered;
  }
}

// ---- IPC: main <-> the widget --------------------------------------------

export interface WidgetConfirm {
  id: string;
  summary: string;
  detail: string;
  countdownS: number;
  /** Where the target is, in widget (CSS) pixels, or null. */
  at: { x: number; y: number } | null;
}

/** What main pushes to the widget on `computer:widget-state`. */
export type WidgetEvent =
  | { kind: 'state'; state: WidgetState; label: string }
  | { kind: 'preview'; x: number; y: number; label: string }
  | { kind: 'cancel_preview' }
  /** The action orb (voice-aim.ts): to (x, y) over `ms`, showing `stage`; with no point, `stage` where it is. */
  | { kind: 'aim'; stage: AimStage; label: string; ms: number; x?: number; y?: number; dir?: 'up' | 'down' | 'left' | 'right'; from?: { x: number; y: number } }
  /** The voice steps ended: how, then the action orb goes home (at once on a stop). */
  | { kind: 'aim_end'; how: 'done' | 'stuck' | 'stopped' | 'ask' }
  /** The minimized widgets (widget-dock.ts), for the orb's pip and its hover list. */
  | { kind: 'dock'; items: DockItem[] }
  /** A widget was just minimized from (x, y) (widget pixels): its dot flies into the orb. */
  | { kind: 'dock_in'; id: number; x: number; y: number }
  | { kind: 'dock_out'; id: number; x: number; y: number }
  | { kind: 'answer'; text: string }
  | { kind: 'confirm'; confirm: WidgetConfirm }
  | { kind: 'confirm_closed'; id: string }
  | { kind: 'stop' }
  | { kind: 'type' }
  /** The orb's icon: the organization's (a data: URI), or null for the stock bear. */
  | { kind: 'brand'; icon: string | null }
  /** The widget's typed request, run by main: its streamed text, its end, or its failure. */
  | { kind: 'turn'; event: WidgetTurnEvent }
  /** The voice call in the app's window, as the widget shows it. */
  | { kind: 'call'; call: CallState };

export type WidgetTurnEvent =
  | { type: 'started'; conversationId: string | null }
  | { type: 'chunk'; text: string }
  | { type: 'progress'; text: string }
  | { type: 'done' }
  | { type: 'failed'; message: string; code?: string };

/**
 * The voice call (the app's voice mode, useVoiceCall) as the widget shows it:
 * "Talk to your Mac" is that call, run by the app's window, with control of
 * the whole Mac. Levels are 0..1, for the wave and the rings.
 */
export interface CallState {
  phase: 'idle' | 'starting' | 'live' | 'ending' | 'ended' | 'unavailable';
  micOn: boolean;
  handsFree: boolean;
  agentSpeaking: boolean;
  working: boolean;
  user: string;
  agent: string;
  userLevel: number;
  agentLevel: number;
  notice: string;
  /** The call's computer task, for the widget's status and legend; null with none (or one long over). */
  task: CallTask | null;
  /** The agent's name, for the legend ("Asking Anton"). */
  agentName: string;
  /** The whole of a long answer that was said in short: shown in the widget's answer card. */
  detail: string;
  /** Voice work still pending with or without a call (a plan or step running, Anton's desktop `do`, a widget voice is
   * changing or making): Esc twice stops it all while this, or a live call, holds. */
  pending: boolean;
}

export const CALL_TASK_STATUSES = ['running', 'waiting_confirm', 'waiting_help', 'blocked', 'done', 'failed', 'stopped'] as const;
// plan, help: the stuck ladder asking Anton (a plan, then a look at the screen).
// switch_app: the task moved to another app ("In Terminal").
// read_from, fill: a task that reads one app for what it then types in another ("Reading Terminal…", "Filling the form in Chrome…").
export const CALL_TASK_ACTIONS = ['read', 'open', 'click', 'type', 'scroll', 'press_key', 'plan', 'help', 'look', 'read_from', 'fill', 'switch_app'] as const;

/**
 * The computer task as the widget shows it: how it stands, what it is doing
 * this instant (`action` on `target`: "Clicking New Meeting"), and the note
 * of a task that ended or waits.
 */
export interface CallTask {
  status: (typeof CALL_TASK_STATUSES)[number];
  action: (typeof CALL_TASK_ACTIONS)[number] | '';
  target: string;
  note: string;
}

function parseCallTask(value: unknown): CallTask | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!(CALL_TASK_STATUSES as readonly unknown[]).includes(v.status)) return null;
  const action = (CALL_TASK_ACTIONS as readonly unknown[]).includes(v.action) ? v.action as CallTask['action'] : '';
  return {
    status: v.status as CallTask['status'],
    action,
    target: action ? text(v.target, 80) : '',
    note: text(v.note, 200),
  };
}

/** What the widget asks of the call: start it hands-free, end it, mute or unmute it (mic_off, mic_on), stop its computer task and keep it (stop_task); talk_down and talk_up, from older widgets, hold the microphone open. */
export type CallAction = 'talk_down' | 'talk_up' | 'hands_free' | 'end' | 'stop_task' | 'mic_on' | 'mic_off';
/** What main asks of the app's window besides the widget's actions: Esc twice stops everything voice runs and ends
 * the call (stop_all); an Esc that may be the first of a pair, for the call's log (stop_key). Never from the widget. */
export type MainCallAction = CallAction | 'stop_all' | 'stop_key';

export function parseCallAction(value: unknown): CallAction | null {
  return value === 'talk_down' || value === 'talk_up' || value === 'hands_free' || value === 'end' || value === 'stop_task' || value === 'mic_on' || value === 'mic_off' ? value : null;
}

const clamp01 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(-max) : '');
const CALL_PHASES = ['idle', 'starting', 'live', 'ending', 'ended', 'unavailable'] as const;

/** A call state from the app's window, checked and capped before it goes on to the widget. */
export function parseCallState(value: unknown): CallState | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!(CALL_PHASES as readonly unknown[]).includes(v.phase)) return null;
  return {
    phase: v.phase as CallState['phase'],
    micOn: v.micOn === true,
    handsFree: v.handsFree === true,
    agentSpeaking: v.agentSpeaking === true,
    working: v.working === true,
    user: text(v.user, 300),
    agent: text(v.agent, 300),
    userLevel: clamp01(v.userLevel),
    agentLevel: clamp01(v.agentLevel),
    notice: text(v.notice, 300),
    task: parseCallTask(v.task),
    agentName: text(v.agentName, 40),
    detail: typeof v.detail === 'string' ? v.detail.slice(0, 2000) : '',
    pending: v.pending === true,
  };
}

/**
 * The talk key and the orb, like the app's voice card: a tap (or a click)
 * starts a hands-free call, its microphone open the whole call with the
 * call's own turn-taking, and a tap ends it. Letting go does nothing. Pure,
 * so tests can drive it.
 */
export interface TalkState {
  /** A call is on (starting or live), as the app's window last reported it. */
  inCall: boolean;
}

export const INITIAL_TALK: TalkState = { inCall: false };

export function talkInput(state: TalkState, input: 'down' | 'up' | 'click'): { state: TalkState; action: CallAction | null } {
  if (input === 'up') return { state, action: null };
  return state.inCall ? { state: { inCall: false }, action: 'end' } : { state: { inCall: true }, action: 'hands_free' };
}

/** The talk key, pushed on `computer:talk`. */
export type TalkEdge = 'down' | 'up';

/** A rectangle the widget reports, in its own CSS pixels. */
export interface PillRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function parsePillRect(value: unknown): PillRect | null {
  if (value === null) return null;
  if (!isRecord(value)) return null;
  const { x, y, width, height } = value;
  if (![x, y, width, height].every(isNum)) return null;
  if ((width as number) < 0 || (height as number) < 0 || (width as number) > 4000 || (height as number) > 4000) return null;
  return { x: x as number, y: y as number, width: width as number, height: height as number };
}

/** What Settings reads over `computer:status-get` and hears on `computer:status`. */
export interface ComputerStatus {
  supported: boolean;
  enabled: boolean;
  helper: HelperStatus | 'off';
  permissions: ComputerPermissions;
  shortcut: string;
  /** How hold-to-talk reaches the app: a global hotkey, the input tap, or not at all. */
  talk: 'hotkey' | 'tap' | 'none';
  registered: boolean;
  /** Why the server says the feature is off, when it does. */
  reason: string | null;
  /** The helper's input tap runs, so Esc twice and taking over can stop the agent. */
  stopControls: boolean;
  /** The floating widget is up (on, and not hidden): the app's window shows no voice card of its own. */
  widgetShown: boolean;
  /** The OS the helper runs on (ENG-5822). Missing from an older shell: a Mac. */
  os?: ComputerOs;
  /** The permissions this OS asks the person for, the rows Settings shows. Missing: all three. */
  asks?: PrivacyPane[];
  /** The talk shortcuts this OS offers, its default first. Missing: TALK_SHORTCUT_CHOICES. */
  shortcutChoices?: string[];
}

export type PrivacyPane = 'screen' | 'accessibility' | 'microphone' | 'input';

/** System Settings deep links. */
export const PRIVACY_PANE_URLS: Record<PrivacyPane, string> = {
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  input: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent',
};

/** One of `os`'s talk-shortcut choices (a Mac's when no OS is given). */
export function isTalkShortcut(value: unknown, os?: ComputerOs | null): value is string {
  return typeof value === 'string' && talkShortcutChoices(os).includes(value);
}

/** What the preload exposes as `computer` (platform/host.ts wraps it). */
export interface ComputerControlBridge {
  getStatus(): Promise<ComputerStatus>;
  refresh(): Promise<ComputerStatus>;
  setShortcut(shortcut: string): Promise<ComputerStatus>;
  openPrivacy(pane: string): Promise<void>;
  requestPermission(kind: string): Promise<ComputerStatus>;
  onStatus(cb: (status: ComputerStatus) => void): () => void;
  onOpenSettings(cb: () => void): () => void;
  onWidgetEvent(cb: (event: WidgetEvent) => void): () => void;
  onTalk(cb: (edge: TalkEdge) => void): () => void;
  answerConfirm(answer: { id: string; choice?: 'approve' | 'cancel'; hover?: boolean }): void;
  setPill(rect: PillRect | null, focus: boolean): void;
  /** The widget's typed request: main runs the turn (computer: true) and streams it back as `turn`
      events. False: refused, as it came right after the agent's input. */
  submitText(text: string): Promise<boolean>;
  /** Stops the widget's running typed request. */
  cancelTurn(): void;
  /** The widget asks the call (in the app's window) to talk, stop talking, go hands-free or end. */
  callControl(action: CallAction): void;
  /** The widget says whether voice is available (the server's word), so the
      talk key starts a call only then. Absent from an older shell. */
  setVoiceAvailable?(available: boolean): void;
  /** The app's window hears the widget's call actions. */
  /** `at`: when main handed the action on (epoch ms; absent from an older shell). */
  onCallControl(cb: (action: MainCallAction, at?: number) => void): () => void;
  /** The app's window reports its call's state, for the widget. */
  reportCallState(state: CallState): void;
  /** ENG-5836: Anton's desktop tool asks the app's window's voice call (tell, do, cancel); `answer` sends
      its reply back. Absent from an older shell. */
  onAntonRequest?(cb: (request: Record<string, unknown>, answer: (reply: { ok: boolean; result?: Record<string, unknown>; error?: { code: string; message: string } }) => void) => void): () => void;
  turnEnded(): void;
  /** The turn's stream showed life; main's idle clock for the turn starts over. */
  turnActivity(): void;
  setTrayLabels(labels: Record<string, string>): void;
  /** Right-click on the orb: main shows its menu at this point (widget CSS pixels). */
  orbMenu(x: number, y: number): void;
  /** The dock: a minimized widget's spot to fly back to (widget pixels; 'restore'), shown ('show'), or closed.
      Absent from an older shell. */
  dock?(id: number, op: DockOp): Promise<{ ok: boolean; at?: { x: number; y: number } }>;
}
