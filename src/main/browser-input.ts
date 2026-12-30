/*
 * The agent's input into the in-app browser.
 *
 * Main attaches the view's debugger for one agent step, sends only the
 * Input.* commands below (plus focus emulation, so typing reaches a field while
 * the app's window is in the background), and detaches when the step ends,
 * failures included. It never sends Runtime, Page, Network, Debugger, Console
 * or Log commands, and browser-sessions.ts never runs a step while the person
 * holds the browser, so no debugger is attached during their turn.
 *
 * Input looks like a person's: the mouse moves along an eased, slightly curved
 * path to a random point inside the element, and text is typed key by key
 * (keyDown and keyUp per character) with short pauses. Characters with no key
 * on a US layout go in with Input.insertText, and so do a tab and a long text
 * past its first KEYED_CHARS characters, so the step ends inside its time
 * limit.
 *
 * `runStep` turns a checked step into those commands. A type step clicks its
 * text field as a person does, then types where the focus is: that field, or
 * one the click opened over it. A field the click can't reach fairly (covered,
 * or a date field whose click picks a part) is focused instead, and so is a
 * press step's element. A type, a select or a press of a key that edits text
 * into a secret field gets 403 password_field. Before every key, typing
 * checks that the focus is still in its field and not on a secret one, and
 * stops when it isn't. A field the click opened gets no Enter or line break.
 */

import {
  BridgeError,
  type MouseButton,
  type SliderStop,
  STEP_TIMEOUT_MS,
  type StepRequest,
  type StepTarget,
} from '../shared/browser-contract';
import type {
  Box, FieldMark, FocusFieldResult, FocusResult, LocateResult, PointControl, SelectResult, SliderReading, SliderTrack, Suggestions,
  TypingFocus, TypingTarget,
} from './browser-page-script';
import { screenshotScale } from './browser-screenshot';

/** The only commands main ever sends through a view's debugger. */
export const ALLOWED_CDP_METHODS: ReadonlySet<string> = new Set([
  'Input.dispatchMouseEvent',
  'Input.dispatchKeyEvent',
  'Input.insertText',
  'Emulation.setFocusEmulationEnabled',
]);

/** The part of Electron's webContents.debugger this module uses. */
export interface CdpDebugger {
  attach(protocolVersion?: string): void;
  detach(): void;
  isAttached(): boolean;
  sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

/** Waiting and randomness, injected so tests run fast and repeatably. */
export interface Pacing {
  sleep(ms: number): Promise<void>;
  random(): number;
}

export const realPacing: Pacing = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
};

export interface Point {
  x: number;
  y: number;
}

// ---- Keys --------------------------------------------------------------------

interface KeyDef {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
  shift?: boolean;
}

const MODIFIER_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as const;
type Modifier = keyof typeof MODIFIER_BITS;

const MODIFIER_KEYS: Record<Modifier, KeyDef> = {
  Alt: { key: 'Alt', code: 'AltLeft', keyCode: 18 },
  Control: { key: 'Control', code: 'ControlLeft', keyCode: 17 },
  Meta: { key: 'Meta', code: 'MetaLeft', keyCode: 91 },
  Shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16 },
};

function isModifier(name: string): name is Modifier {
  return Object.hasOwn(MODIFIER_BITS, name);
}

/* A US layout: every character a person types with one key, with or without Shift. */
function buildCharKeys(): Map<string, KeyDef> {
  const keys = new Map<string, KeyDef>();
  for (let i = 0; i < 26; i += 1) {
    const lower = String.fromCharCode(97 + i);
    const upper = lower.toUpperCase();
    const code = `Key${upper}`;
    keys.set(lower, { key: lower, code, keyCode: 65 + i, text: lower });
    keys.set(upper, { key: upper, code, keyCode: 65 + i, text: upper, shift: true });
  }
  const shiftedDigits = ')!@#$%^&*(';
  for (let i = 0; i < 10; i += 1) {
    keys.set(String(i), { key: String(i), code: `Digit${i}`, keyCode: 48 + i, text: String(i) });
    keys.set(shiftedDigits[i], { key: shiftedDigits[i], code: `Digit${i}`, keyCode: 48 + i, text: shiftedDigits[i], shift: true });
  }
  const pairs: Array<[string, string, string, number]> = [
    ['-', '_', 'Minus', 189], ['=', '+', 'Equal', 187], ['[', '{', 'BracketLeft', 219],
    [']', '}', 'BracketRight', 221], ['\\', '|', 'Backslash', 220], [';', ':', 'Semicolon', 186],
    ["'", '"', 'Quote', 222], [',', '<', 'Comma', 188], ['.', '>', 'Period', 190],
    ['/', '?', 'Slash', 191], ['`', '~', 'Backquote', 192],
  ];
  for (const [plain, shifted, code, keyCode] of pairs) {
    keys.set(plain, { key: plain, code, keyCode, text: plain });
    keys.set(shifted, { key: shifted, code, keyCode, text: shifted, shift: true });
  }
  keys.set(' ', { key: ' ', code: 'Space', keyCode: 32, text: ' ' });
  return keys;
}

const CHAR_KEYS = buildCharKeys();

const ENTER: KeyDef = { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' };
const TAB: KeyDef = { key: 'Tab', code: 'Tab', keyCode: 9 };
const BACKSPACE: KeyDef = { key: 'Backspace', code: 'Backspace', keyCode: 8 };
const KEY_A: KeyDef = { key: 'a', code: 'KeyA', keyCode: 65, text: 'a' };

const NAMED_KEYS: KeyDef[] = [
  ENTER,
  TAB,
  BACKSPACE,
  { key: 'Escape', code: 'Escape', keyCode: 27 },
  { key: 'Delete', code: 'Delete', keyCode: 46 },
  { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  { key: 'Home', code: 'Home', keyCode: 36 },
  { key: 'End', code: 'End', keyCode: 35 },
  { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  { key: 'PageDown', code: 'PageDown', keyCode: 34 },
];
for (let i = 1; i <= 12; i += 1) NAMED_KEYS.push({ key: `F${i}`, code: `F${i}`, keyCode: 111 + i });

/* The keys a press names, spelled exactly as KeyboardEvent.key spells them: a
   character a US layout types with one key, or a named key. The web pod reads
   the same names, so a spelling it refuses ("Return", "esc", "ctrl+a") is
   refused here too. */
const KEYS: ReadonlyMap<string, KeyDef> = new Map([...CHAR_KEYS, ...NAMED_KEYS.map((def): [string, KeyDef] => [def.key, def])]);

/* What typed text sends: each character's key, and Enter for a line break. A
   tab goes in as text, as on the web pod, so typing never moves the focus
   with Tab. */
const TYPED_KEYS: ReadonlyMap<string, KeyDef> = new Map([...CHAR_KEYS, ['\n', ENTER]]);

/* A type step's first characters go in key by key; past them, the text is
   inserted in chunks, with no pauses. 100 keys pause for about 13.5 s and at
   most 20.5 s, so even the longest text the contract takes ends inside
   STEP_TIMEOUT_MS (src/shared/browser-contract.ts), the host's budget for a
   step, which itself ends inside anton's wait for the answer. */
export const KEYED_CHARS = 100;
const INSERTED_CHUNK_CHARS = 40;

/* macOS editors run shortcuts as editing commands, which a key event alone
   doesn't trigger. Paste has none: runStep refuses the paste shortcuts. */
const MAC_COMMANDS: Record<string, string> = { a: 'selectAll', c: 'copy', x: 'cut', z: 'undo' };

export interface KeyPress {
  modifiers: Modifier[];
  key: KeyDef;
}

/** "Enter", "a", "Shift+Tab", "Control+a" or "Meta+Enter" as a key and its
    modifiers (Alt, Control, Meta, Shift), or null. Names are matched exactly,
    as the web pod's parseChord matches them. */
export function parseKeyCombo(combo: string): KeyPress | null {
  // "Control++" names the plus key.
  const parts = combo.endsWith('++') ? [...combo.slice(0, -2).split('+').filter(Boolean), '+'] : combo.split('+');
  const name = parts.pop();
  const key = name === undefined ? undefined : KEYS.get(name);
  if (!key) return null;
  const modifiers: Modifier[] = [];
  for (const part of parts) {
    if (!isModifier(part) || modifiers.includes(part)) return null;
    modifiers.push(part);
  }
  return { modifiers, key };
}

/* Whether pressing it puts text into a field or takes it out: its key types a
   character (Enter aside) or is Backspace or Delete, whatever modifiers are
   held, since Control+X cuts. Enter, Tab, Escape, the arrows and the other
   keys that move or submit don't. The web pod's editsText rule. */
function editsText(press: KeyPress): boolean {
  if (press.key.key === 'Backspace' || press.key.key === 'Delete') return true;
  return Boolean(press.key.text) && press.key.key !== 'Enter';
}

/* The paste shortcuts. The agent types its own text and never needs the
   person's OS clipboard, which may hold a password they just pasted. Insert
   is not a key here, so Shift+Insert, the other paste shortcut outside macOS,
   is refused as an unknown key. */
function pastes(press: KeyPress): boolean {
  const shortcut = press.modifiers.includes('Control') || press.modifiers.includes('Meta');
  return shortcut && press.key.key.toLowerCase() === 'v';
}

// ---- Input ---------------------------------------------------------------------

const BUTTON_BITS: Record<MouseButton, number> = { left: 1, right: 2, middle: 4 };

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** One step's input, sent through an attached debugger. */
export class AgentInput {
  private mouse: Point;

  constructor(
    private readonly send: (method: string, params: Record<string, unknown>) => Promise<unknown>,
    private readonly pacing: Pacing,
    start: Point,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {
    this.mouse = { ...start };
  }

  get position(): Point {
    return { ...this.mouse };
  }

  private pause(minMs: number, spreadMs: number): Promise<void> {
    return this.pacing.sleep(minMs + this.pacing.random() * spreadMs);
  }

  private mouseEvent(type: string, at: Point, extra: Record<string, unknown>): Promise<unknown> {
    return this.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, pointerType: 'mouse', ...extra });
  }

  /** Moves along an eased curve from where the mouse is to `to`. */
  async moveTo(to: Point, buttons = 0): Promise<void> {
    const from = this.mouse;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const distance = Math.hypot(dx, dy);
    if (distance >= 1) {
      const steps = Math.max(5, Math.min(28, Math.round(distance / 35)));
      const bend = (this.pacing.random() - 0.5) * Math.min(80, distance * 0.2);
      const nx = -dy / distance;
      const ny = dx / distance;
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        const eased = easeInOutCubic(t);
        const arc = i === steps ? 0 : Math.sin(Math.PI * t) * bend;
        const at = { x: from.x + dx * eased + nx * arc, y: from.y + dy * eased + ny * arc };
        await this.mouseEvent('mouseMoved', at, { button: buttons ? 'left' : 'none', buttons });
        await this.pause(6, 10);
      }
    }
    this.mouse = { ...to };
  }

  async click(at: Point, button: MouseButton, clicks: 1 | 2 | 3): Promise<void> {
    await this.moveTo(at);
    await this.pause(40, 80);
    for (let count = 1; count <= clicks; count += 1) {
      await this.mouseEvent('mousePressed', at, { button, buttons: BUTTON_BITS[button], clickCount: count });
      await this.pause(50, 60);
      await this.mouseEvent('mouseReleased', at, { button, buttons: 0, clickCount: count });
      if (count < clicks) await this.pause(60, 60);
    }
  }

  async hover(at: Point): Promise<void> {
    await this.moveTo(at);
  }

  /** Wheel ticks at `at`, about 120 px each, as a mouse wheel sends them. */
  async wheel(at: Point, deltaX: number, deltaY: number): Promise<void> {
    await this.moveTo(at);
    const ticks = Math.max(1, Math.ceil(Math.max(Math.abs(deltaX), Math.abs(deltaY)) / 120));
    for (let i = 0; i < ticks; i += 1) {
      await this.mouseEvent('mouseWheel', at, { button: 'none', buttons: 0, deltaX: deltaX / ticks, deltaY: deltaY / ticks });
      await this.pause(16, 30);
    }
  }

  async drag(from: Point, to: Point): Promise<void> {
    await this.moveTo(from);
    await this.pause(40, 60);
    await this.mouseEvent('mousePressed', from, { button: 'left', buttons: 1, clickCount: 1 });
    await this.pause(60, 60);
    await this.moveTo(to, 1);
    await this.pause(40, 60);
    await this.mouseEvent('mouseReleased', to, { button: 'left', buttons: 0, clickCount: 1 });
  }

  private keyEvent(type: 'keyDown' | 'rawKeyDown' | 'keyUp', key: KeyDef, modifiers: number, extra: Record<string, unknown> = {}): Promise<unknown> {
    /* No nativeVirtualKeyCode: without one Chromium marks the key
       skip_if_unhandled, so a key the page leaves alone never reaches the app
       menu, where Control+W closes the window and Control+Q quits on Linux. */
    return this.send('Input.dispatchKeyEvent', {
      type,
      key: key.key,
      code: key.code,
      windowsVirtualKeyCode: key.keyCode,
      modifiers,
      ...extra,
    });
  }

  /** One key with its modifiers held, as a person presses it. */
  async press(press: KeyPress): Promise<void> {
    const held = [...press.modifiers];
    if (press.key.shift && !held.includes('Shift')) held.push('Shift');
    let bits = 0;
    for (const modifier of held) {
      bits |= MODIFIER_BITS[modifier];
      await this.keyEvent('rawKeyDown', MODIFIER_KEYS[modifier], bits);
    }
    const shortcut = held.includes('Control') || held.includes('Meta') || held.includes('Alt');
    const text = shortcut ? undefined : press.key.text;
    const extra: Record<string, unknown> = text ? { text, unmodifiedText: text } : {};
    const command = this.platform === 'darwin' && held.includes('Meta') ? MAC_COMMANDS[press.key.key.toLowerCase()] : undefined;
    if (command) extra.commands = [command];
    await this.keyEvent(text ? 'keyDown' : 'rawKeyDown', press.key, bits, extra);
    await this.pause(30, 50);
    await this.keyEvent('keyUp', press.key, bits);
    for (const modifier of held.reverse()) {
      bits &= ~MODIFIER_BITS[modifier];
      await this.keyEvent('keyUp', MODIFIER_KEYS[modifier], bits);
    }
  }

  /**
   * Types `text`: its first KEYED_CHARS characters key by key, a character
   * with no key as inserted text, and the rest inserted INSERTED_CHUNK_CHARS
   * at a time. `beforeKey` runs before each key and each chunk, and stops the
   * typing by throwing.
   */
  async typeText(text: string, beforeKey: () => Promise<void>): Promise<void> {
    const chars = [...text];
    for (const char of chars.slice(0, KEYED_CHARS)) {
      await beforeKey();
      const key = TYPED_KEYS.get(char);
      if (key) await this.press({ modifiers: [], key });
      else await this.send('Input.insertText', { text: char });
      await this.pause(35, 90);
    }
    for (let at = KEYED_CHARS; at < chars.length; at += INSERTED_CHUNK_CHARS) {
      await beforeKey();
      await this.send('Input.insertText', { text: chars.slice(at, at + INSERTED_CHUNK_CHARS).join('') });
    }
  }
}

/**
 * Attaches the debugger, runs one step's input and detaches, whatever happens.
 * Only allow-listed methods are sent. A debugger that is already attached
 * means something else holds it, so the step is refused rather than shared.
 */
export async function withAgentInput<T>(
  dbg: CdpDebugger,
  start: Point,
  pacing: Pacing,
  run: (input: AgentInput) => Promise<T>,
  platform: NodeJS.Platform = process.platform,
): Promise<{ result: T; mouse: Point }> {
  if (dbg.isAttached()) throw new BridgeError('page_busy', 'the page is busy with another step');
  dbg.attach('1.3');
  try {
    const send = (method: string, params: Record<string, unknown>) => {
      if (!ALLOWED_CDP_METHODS.has(method)) throw new Error(`refused to send ${method} to the page`);
      return dbg.sendCommand(method, params);
    };
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const input = new AgentInput(send, pacing, start, platform);
    const result = await run(input);
    return { result, mouse: input.position };
  } finally {
    if (dbg.isAttached()) dbg.detach();
  }
}

// ---- Steps -----------------------------------------------------------------------

/** The isolated-world reads a step needs (browser-page-script.ts). */
export interface PageReader {
  locate(id: number, reveal: boolean): Promise<LocateResult>;
  /** Waits for the page to stop changing, at most `maxMs`: inside a step,
      after scrolling to its element. */
  quiet(maxMs: number): Promise<void>;
  focusedSecret(): Promise<boolean>;
  /** Where the focus is while a type step types into element `id`. */
  typingFocus(id: number): Promise<TypingFocus>;
  /** The suggestions field `id` offers and the names of those shown. */
  suggestions(id: number): Promise<Suggestions>;
  /** Focuses text field `id` for typing; with `select`, selects its text so typing replaces it. */
  focusField(id: number, select: boolean): Promise<FocusFieldResult>;
  /** Checks text field `id` before a type step clicks it and notes the fields shown now. */
  markFields(id: number): Promise<FieldMark>;
  /** After that click, the field the typing goes into. */
  typingTarget(id: number, select: boolean): Promise<TypingTarget>;
  /** Focuses element `id` for a key press, unless the focus is in it already. */
  focus(id: number, editing: boolean): Promise<FocusResult>;
  select(id: number, values: string[]): Promise<SelectResult>;
  /** Slider `id`'s place on its scale, or why it is not one. */
  slider(id: number): Promise<SliderReading>;
  /** Where slider `id`'s handle and its track are, for a drag. */
  sliderTrack(id: number): Promise<SliderTrack>;
  viewport(): Promise<{ width: number; height: number }>;
  /** The control a click at this point of the viewport lands on. */
  atPoint(at: Point): Promise<PointControl>;
}

export interface Navigation {
  load(url: string): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
}

export interface StepHost {
  page: PageReader;
  nav: Navigation;
  pacing: Pacing;
  /** Runs `run` with the debugger attached for this one step. */
  withInput<T>(run: (input: AgentInput) => Promise<T>): Promise<T>;
}

const stale = (id: number, why: string) => new BridgeError('stale_element', `element ${id} ${why}`);
const secretField = (what: string) => new BridgeError('password_field', `${what} is a secret field; only the person fills it`);

/* Why the page didn't focus element `id` for keys. */
function focusRefused(id: number, reason: Extract<FocusFieldResult, { ok: false }>['reason']): BridgeError {
  switch (reason) {
    case 'not_found':
      return stale(id, 'is no longer on the page');
    case 'secret':
      return secretField(`element ${id}`);
    case 'not_text':
      return new BridgeError('bad_request', `element ${id} is not a text field`);
    case 'unfocusable':
      return stale(id, "can't take the focus, so its keys would go elsewhere; it may be disabled or hidden");
  }
}

/* How long a step waits for the page to settle after scrolling to its
   element: a sticky header or lazy content can land on it. */
const SCROLLED_QUIET_MS = 1_000;
/* The same wait after scrolling in an element a block cuts off, kept short so the
   click lands before a block that snaps to its own stops jumps (Google's months: 1.3–1.9 s). */
const BLOCK_SCROLLED_QUIET_MS = 500;
/* Then the step reads the element this often until its box is the same
   twice in a row, at most this many times (1 s): a strip that slides on
   loses the click to the day that slides in. */
const STILL_RECHECK_MS = 100;
const STILL_READS = 10;
/* Wheel rounds a step spends on the page before the page scrolls the
   element in itself. */
const WHEEL_ROUNDS = 3;
/* After a scroll, times the step aims again when the element moved while the mouse went to it. */
const AIM_AGAIN = 2;
/* After typing into a field that offers suggestions, how often and how many
   times the step reads them again, waiting for the list to change: 3 s. */
const SUGGESTIONS_RECHECK_MS = 150;
const SUGGESTIONS_READS = 20;
/* After focusing such a field, its own list (recent or popular places)
   gets this long to open before the step notes what it shows. */
const SUGGESTIONS_OPEN_MS = 300;
/* After a type step's click on its field, the page gets this long to open
   what the click opens (a search overlay) before the step reads the focus. */
const FIELD_OPEN_MS = 800;
/* A page can move the focus after a CSS transition, once the DOM is quiet:
   the step reads it again this often, this many more times. */
const FOCUS_RECHECK_MS = 100;
const FOCUS_RECHECKS = 3;

/* Keys a slider gets in one step, sent only inside two thirds of the step's
   time limit: a batch of keys can run a second or two past that. */
const SLIDER_MAX_PRESSES = 300;
/* At most this many arrows between two reads once one arrow showed the
   slider's step: a read of a big page takes longer than a key. */
const SLIDER_BATCH = 25;
const SLIDER_BUDGET_MS = (STEP_TIMEOUT_MS * 2) / 3;
/* At most this many drags of a handle toward the target, each read after,
   and the gap in pixels under which another drag can't land between. */
const SLIDER_DRAGS = 6;
const SLIDER_DRAG_MIN_PX = 2;

/* Drags slider `id`'s handle toward `target`, first by its share of the scale, then between
   the nearest values read on either side. False when the handle can't be pressed safely or did not move. */
async function dragSlider(
  host: StepHost, input: AgentInput, id: number, target: number, scale: { min: number; max: number }, deadline: number,
): Promise<boolean> {
  const first = await host.page.slider(id);
  if (!first.ok) return false;
  const partner = first.partner;
  // Past the other handle a drag would cross it, and a range then moves that one.
  if (partner !== undefined && (first.now <= partner ? target > partner : target < partner)) return false;
  const track = await host.page.sliderTrack(id);
  if (!track.ok) return false;
  const left = track.track.x;
  const right = track.track.x + track.track.width;
  let low = { x: left, value: scale.min };
  let high = { x: right, value: scale.max };
  let x = left + ((target - scale.min) / (scale.max - scale.min)) * (right - left);
  let best = { x: NaN, value: first.now };
  let now = first.now;
  const pressAt = async (): Promise<Point | null> => {
    try {
      // The handle's centre each time: a slider that keeps the grab offset moves by where it was pressed.
      // No centring scroll for a covered handle: the track was read where it is now.
      const { located } = await elementPoint(host, input, id, true, false);
      const box = located.part ?? located.box;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    } catch (error) {
      if (error instanceof BridgeError) return null;
      throw error;
    }
  };
  for (let round = 0; round < SLIDER_DRAGS && Date.now() < deadline; round += 1) {
    const press = await pressAt();
    if (!press) return round > 0;
    const before = now;
    await input.drag(press, { x, y: press.y });
    const reading = await host.page.slider(id);
    if (!reading.ok) {
      if (reading.reason === 'disabled') return true;
      throw stale(id, 'is no longer a slider on the page');
    }
    if (partner !== undefined && reading.partner !== partner) {
      throw new BridgeError('stale_element', `dragging element ${id} moved the other handle of its range to ${reading.partner}; read the page and set each handle again`);
    }
    now = reading.now;
    if (round === 0) {
      if (now === before) return false;
      // Dragged right and the value went down: the scale runs right to left.
      if ((x - press.x) * (now - before) < 0) {
        low = { x: right, value: scale.min };
        high = { x: left, value: scale.max };
      }
    }
    if (Math.abs(now - target) < Math.abs(best.value - target)) best = { x, value: now };
    if (now === target) return true;
    if (now < target) low = { x, value: now };
    else high = { x, value: now };
    if (Math.abs(high.x - low.x) < SLIDER_DRAG_MIN_PX || high.value === low.value) break;
    // Every other drag halves the gap, so a scale bent to one side can't stall it.
    const between = round % 2 === 0
      ? low.x + ((target - low.value) / (high.value - low.value)) * (high.x - low.x)
      : (low.x + high.x) / 2;
    x = Math.min(Math.max(between, Math.min(low.x, high.x) + 0.5), Math.max(low.x, high.x) - 0.5);
  }
  if (now !== best.value && Number.isFinite(best.x)) {
    const press = await pressAt();
    if (press) await input.drag(press, { x: best.x, y: press.y });
  }
  return true;
}

/* Moves slider `id` to a number on its scale with a person's keys, and drags the handle
   (dragSlider) when keys can't get there in time or an arrow moves nothing. A time of day
   ("9:00") is looked for by what the handle shows (sliderToTime).
   A slider with a second handle never gets Home or End: a range slider gives them to the wrong handle.
   A number off the scale is refused, not taken to the edge: it is likely in other units.
   Returns the stop across the value asked from the handle's when the handle ended beside it. */
async function moveSlider(
  host: StepHost, id: number, values: string[], start: Extract<SliderReading, { ok: true }>,
): Promise<SliderStop | undefined> {
  const wanted = values.length === 1 ? values[0].trim() : '';
  const time = timeOfDay(wanted, start.text);
  if (time !== null) {
    if (shownTime(start) === null) {
      throw new BridgeError(
        'bad_request',
        `element ${id}: this slider doesn't show a time; give a number on its scale, ${start.min} to ${start.max}; it is at ${start.now} (${JSON.stringify(start.text)})`,
      );
    }
    const deadline = Date.now() + SLIDER_BUDGET_MS;
    return host.withInput((input) => sliderToTime(host, input, id, time, start, deadline));
  }
  if (!/^-?\d+(\.\d+)?$/.test(wanted)) {
    throw new BridgeError(
      'bad_request',
      `element ${id} is a slider: give one number on its scale, ${start.min} to ${start.max}; it is at ${start.now} (${JSON.stringify(start.text)})`,
    );
  }
  const target = Number(wanted);
  if (target < start.min || target > start.max) {
    throw new BridgeError(
      'bad_request',
      `element ${id} is a slider: ${wanted} is outside its scale, ${start.min} to ${start.max}; it is at ${start.now} (${JSON.stringify(start.text)})`,
    );
  }
  const deadline = Date.now() + SLIDER_BUDGET_MS;
  const { arrows, now } = await host.withInput((input) => keysToNumber(host, input, id, target, start, deadline));
  if (!Number.isFinite(now) || now === target) return undefined;
  // One arrow's move that went over the number asked has the stops on both sides of it.
  const over = arrows.find((m) => Math.min(m.from, m.to) < target && target < Math.max(m.from, m.to) && (m.from === now || m.to === now));
  return over ? { value: over.from === now ? over.to : over.from } : undefined;
}

/* One arrow's move of a slider's handle, from one number on its scale to another. */
type ArrowMove = { from: number; to: number };

/* Moves slider `id` from `start` to `target` on its scale with keys, and a drag where those fall short, until `deadline`.
   Returns the moves of single arrows it saw and where the handle is by its last read: NaN when unknown, after a drag. */
async function keysToNumber(
  host: StepHost, input: AgentInput, id: number, target: number, start: Extract<SliderReading, { ok: true }>, deadline: number,
): Promise<{ arrows: ArrowMove[]; now: number }> {
  const focus = await host.page.focus(id, false);
  if (!focus.ok) throw focusRefused(id, focus.reason);
  let presses = 0;
  let greyed = false;
  // When the first key went: the time a key takes, read from here on, leaves out the setup.
  let keysFrom = 0;
  const pressOnly = async (name: string): Promise<void> => {
    if (presses === 0) keysFrom = Date.now();
    await input.press(parseKeyCombo(name) as KeyPress);
    presses += 1;
  };
  const read = async (): Promise<number> => {
    const reading = await host.page.slider(id);
    if (reading.ok) return reading.now;
    if (reading.reason !== 'disabled') throw stale(id, 'is no longer a slider on the page');
    greyed = true;
    return NaN;
  };
  const press = async (name: string): Promise<number> => {
    await pressOnly(name);
    return read();
  };
  let now = start.now;
  const edges = !start.paired && target !== now;
  if (edges && Math.abs(target - start.min) < Math.abs(target - now)) now = await press('Home');
  else if (edges && Math.abs(start.max - target) < Math.abs(target - now)) now = await press('End');
  let keys = { up: 'ArrowRight', down: 'ArrowLeft' };
  let flipped = false;
  let pages = true;
  let dragTried = false;
  const arrows: ArrowMove[] = [];
  while (now !== target && !greyed && presses < SLIDER_MAX_PRESSES && Date.now() < deadline) {
    const rising = target > now;
    const paging = pages && Math.abs(target - now) > (start.max - start.min) / 10;
    const key = paging ? (rising ? 'PageUp' : 'PageDown') : (rising ? keys.up : keys.down);
    const before = now;
    now = await press(key);
    if (greyed) return { arrows, now };
    if (!paging && Number.isFinite(now) && now !== before) arrows.push({ from: before, to: now });
    const toward = rising ? now > before : now < before;
    const past = rising ? now > target : now < target;
    if (paging && (!toward || past)) {
      pages = false;
    } else if (paging) {
      continue;
    } else if (now === before) {
      // An arrow the site rounds away (1 ms on a scale of hours) moves nothing: a drag still can.
      if (!dragTried) await dragSlider(host, input, id, target, start, deadline);
      return { arrows, now: NaN };
    } else if (!toward) {
      if (flipped) return { arrows, now };
      keys = { up: keys.down, down: keys.up };
      flipped = true;
    } else if (past) {
      if (Math.abs(before - target) < Math.abs(now - target)) now = await press(rising ? keys.down : keys.up);
      return { arrows, now };
    } else {
      const needed = Math.abs(target - now) / Math.abs(now - before);
      const pressMs = (Date.now() - keysFrom) / presses;
      if (!dragTried && (needed > SLIDER_MAX_PRESSES - presses || needed * pressMs > deadline - Date.now())) {
        dragTried = true;
        // After a drag, the arrows finish what is left between two stops.
        if (await dragSlider(host, input, id, target, start, deadline)) {
          now = await read();
          continue;
        }
      }
      const more = Math.min(Math.floor(needed / 2), SLIDER_BATCH, SLIDER_MAX_PRESSES - presses);
      for (let at = 0; at < more; at += 1) await pressOnly(rising ? keys.up : keys.down);
      if (more > 0) now = await read();
    }
  }
  return { arrows, now };
}

/* A time of day as a step gives it, "9:00", "09:30" or "9:00 PM": minutes into the day.
   A word before it counts only when the handle shows the same word before its time
   ("Fri 9:00 AM" on a handle at "Fri 6:00 AM"): "after 9:00" or another day is no time here. */
function timeOfDay(value: string, shown: string): number | null {
  const word = /^([a-z]+)\.?,?\s+/i.exec(value);
  if (word && !new RegExp(`(?:^|\\s)${word[1]}\\.?,?\\s+\\d{1,2}:`, 'i').test(shown)) return null;
  const match = /^(\d{1,2}):([0-5]\d)(?:\s*([ap])\.?\s?m\.?)?$/i.exec(word ? value.slice(word[0].length) : value);
  return match ? minutesOf(match) : null;
}

/* The minutes into the day of a matched hour, minutes and a or p, or null for no such time. */
function minutesOf(match: RegExpExecArray): number | null {
  const hour = Number(match[1]);
  const minutes = Number(match[2]);
  if (!match[3]) return hour < 24 ? hour * 60 + minutes : null;
  if (hour < 1 || hour > 12) return null;
  return ((hour % 12) + (match[3].toLowerCase() === 'p' ? 12 : 0)) * 60 + minutes;
}

/* The time slider handle `reading` shows, in minutes into the day: of two times in its text
   ("6:00 AM – 11:59 PM"), a range's maximum handle shows the second. Null for no time. */
function shownTime(reading: Extract<SliderReading, { ok: true }>): number | null {
  const times = Array.from(reading.text.matchAll(/(\d{1,2}):([0-5]\d)(?:\s*([ap])\.?\s?m\.?(?![a-z]))?/gi), minutesOf);
  const time = reading.end === 'max' && times.length > 1 ? times[1] : times[0];
  return time ?? null;
}

/* At most this many moves of a handle while looking for a time, the move to its lowest end and the last one included.
   The look ends at this share of the budget, so the last move to the best time found still has time. */
const SLIDER_TIME_MOVES = 6;
const SLIDER_TIME_LOOK_SHARE = 0.75;
/* How long a time search waits for a slider greyed after a move to come back. */
const SLIDER_GREYED_QUIET_MS = 2_000;

/* Moves slider `id` to time `wanted` (minutes into the day) by what it shows, as numbers on its scale map to
   times unevenly. The handle first goes to the lowest end it reaches: a time before that one's is the next day's,
   so a scale past midnight still rises. A range's maximum handle ends on the earliest time not before `wanted`,
   any other handle on the latest not after it, so the filter keeps every time asked for. A time past the far end
   takes the handle there, and one before the start to the start; on a scale past midnight, where a time between
   its ends is both, to the end nearer on the clock. One budget for all moves.
   Guesses fall on the numbers the handle stops at, spaced by the least arrow move seen inside the span searched.
   Returns the stop across `wanted` from the handle's, when the search narrowed to those two. */
async function sliderToTime(
  host: StepHost, input: AgentInput, id: number, wanted: number, start: Extract<SliderReading, { ok: true }>, deadline: number,
): Promise<SliderStop | undefined> {
  const onMax = start.end === 'max';
  const atMost = !onMax;
  const lookUntil = Date.now() + (deadline - Date.now()) * SLIDER_TIME_LOOK_SHARE;
  let reading = start;
  let moves = 0;
  const whole = Number.isInteger(start.min) && Number.isInteger(start.max);
  const arrows: ArrowMove[] = [];
  const moveTo = async (target: number, until = lookUntil): Promise<boolean> => {
    arrows.push(...(await keysToNumber(host, input, id, target, reading, until)).arrows);
    moves += 1;
    let now = await host.page.slider(id);
    // A site can grey its filters while the results reload: the handle must not stay at the end it went to first.
    if (!now.ok && now.reason === 'disabled') {
      await host.page.quiet(SLIDER_GREYED_QUIET_MS);
      now = await host.page.slider(id);
    }
    if (!now.ok) {
      if (now.reason === 'disabled') return false;
      throw stale(id, 'is no longer a slider on the page');
    }
    reading = now;
    return true;
  };
  // A range handle stops at its other handle.
  const lowest = onMax && start.partner !== undefined ? start.partner : start.min;
  const highest = !onMax && start.partner !== undefined ? start.partner : start.max;
  if (reading.now !== lowest && !(await moveTo(lowest))) return undefined;
  const base = shownTime(reading);
  if (base === null) return undefined;
  const later = (minutes: number) => (minutes < base ? minutes + 24 * 60 : minutes);
  const target = later(wanted);
  // Within the handle's reach, `below` is before the time sought and `above` after it (or the one sought, by `atMost`).
  const past = (minutes: number) => (atMost ? minutes > target : minutes >= target);
  type Stop = { n: number; t: number | null; text: string };
  let below: Stop = { n: reading.now, t: base, text: reading.text };
  let above: Stop = { n: highest, t: null, text: '' };
  const read = new Set([reading.now]);
  let nearStart = false;
  // An arrow can move further on one part of a scale than on another, so only moves inside the span count.
  const grain = (): number => {
    const inside = arrows.filter((m) => Math.min(m.from, m.to) >= below.n && Math.max(m.from, m.to) <= above.n);
    if (!inside.length) return whole ? 1 : 0;
    return Math.min(...inside.map((m) => Math.abs(m.to - m.from)));
  };
  const done = () => (grain() > 0 && above.t !== null && above.n - below.n <= grain()) || above.n <= below.n;
  // Takes a reading into the span searched. False when the search is over.
  const take = (at: Extract<SliderReading, { ok: true }>): boolean => {
    const shown = shownTime(at);
    if (shown === null) return false;
    const point = { n: at.now, t: later(shown), text: at.text };
    if (past(point.t)) {
      if (point.n <= above.n || above.t === null) above = point;
    } else if (point.n >= below.n) {
      below = point;
    }
    // The far end is short of the time. A time before the start was read as the next day's: on a scale within one day
    // it is before the start, and past midnight the nearer end decides.
    if (above.t === null && point.n === highest) {
      const pastMidnight = point.t >= 24 * 60;
      nearStart = wanted < base && (!pastMidnight || base - wanted < target - point.t);
      return false;
    }
    return true;
  };
  // A handle that started at its far end has read the time there: a move back would cost one from the budget.
  let searching = true;
  if (start.now === highest && start.now !== lowest) {
    read.add(start.now);
    searching = take(start);
  }
  for (let round = 0; searching && moves < SLIDER_TIME_MOVES - 1 && Date.now() < lookUntil && !past(base) && !done(); round += 1) {
    let guess: number;
    if (above.t === null) {
      // Nothing past the time read yet: the far end first, so the next guesses can be in proportion.
      guess = above.n;
    } else if (round % 2 === 1 && below.t !== null && above.t !== below.t) {
      guess = below.n + ((target - below.t) / (above.t - below.t)) * (above.n - below.n);
    } else {
      guess = (below.n + above.n) / 2;
    }
    const step = grain();
    if (above.t !== null) {
      if (step > 0) guess = below.n + Math.round((guess - below.n) / step) * step;
      guess = Math.min(Math.max(guess, below.n + step), above.n - step);
    }
    if (read.has(guess)) break;
    read.add(guess);
    if (!(await moveTo(guess))) break;
    read.add(reading.now);
    if (!take(reading)) break;
  }
  const best = nearStart ? lowest : past(base) || atMost ? below.n : above.n;
  if (reading.now !== best && moves < SLIDER_TIME_MOVES && !(await moveTo(best, deadline))) return undefined;
  if (nearStart || reading.now !== best || above.t === null || above.n - below.n > grain()) return undefined;
  const [kept, across] = best === below.n ? [below, above] : [above, below];
  return kept.t === target ? undefined : { value: across.n, text: across.text };
}

/* Clicks text field `id` and returns where the typing goes: `id` or a field the click opened over it.
   The checks run before the click, so a type step never clicks a link; a covered, hidden or date field is focused. */
async function typingField(
  host: StepHost, input: AgentInput, id: number, select: boolean,
): Promise<{ id: number; selected: boolean; inEditor?: true }> {
  const mark = await host.page.markFields(id);
  if (!mark.ok) throw focusRefused(id, mark.reason);
  const located = await host.page.locate(id, false);
  if (!mark.click || !located.found || !located.shown || located.covered) {
    const field = await host.page.focusField(id, select);
    if (!field.ok) throw focusRefused(id, field.reason);
    return { id, selected: field.selected, inEditor: field.inEditor };
  }
  await input.click((await elementPoint(host, input, id, true)).at, 'left', 1);
  await host.page.quiet(FIELD_OPEN_MS);
  let target = await host.page.typingTarget(id, select);
  for (let read = 0; read < FOCUS_RECHECKS && target.ok && target.id === id; read += 1) {
    await host.pacing.sleep(FOCUS_RECHECK_MS);
    target = await host.page.typingTarget(id, select);
  }
  if (target.ok) return { id: target.id, selected: target.selected, inEditor: target.inEditor };
  if (target.reason === 'focus_elsewhere') {
    throw new BridgeError('stale_element', `clicking element ${id} moved the focus to element ${target.id}, another field, so nothing was typed; read the page again`);
  }
  throw focusRefused(id, target.reason);
}

/* Reads field `id`'s suggestions until their names differ from `before`,
   at most SUGGESTIONS_READS times: the site's answer to the typed text, not
   the list it showed before. */
async function untilSuggestionsChange(host: StepHost, id: number, before: string[]): Promise<void> {
  for (let read = 0; read < SUGGESTIONS_READS; read += 1) {
    const now = await host.page.suggestions(id);
    if (now.names.length !== before.length || now.names.some((name, index) => name !== before[index])) return;
    await host.pacing.sleep(SUGGESTIONS_RECHECK_MS);
  }
}

/* After a step scrolled to element `id`: waits for the page to settle, then
   reads the element until its box holds still, and returns the last read. */
async function afterScroll(host: StepHost, id: number, quietMs = SCROLLED_QUIET_MS): Promise<LocateResult> {
  await host.page.quiet(quietMs);
  return untilStill(host, id, await host.page.locate(id, false));
}

/* Reads element `id` from `located` on until its box is the same twice in a row, at most STILL_READS times. */
async function untilStill(host: StepHost, id: number, located: LocateResult): Promise<LocateResult> {
  for (let read = 0; read < STILL_READS && located.found; read += 1) {
    await host.pacing.sleep(STILL_RECHECK_MS);
    const now = await host.page.locate(id, false);
    if (now.found && sameBox(now.box, located.box)) return now;
    located = now;
  }
  return located;
}

function sameBox(a: Box, b: Box): boolean {
  return Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;
}

/* A point inside the element, scrolled into view: past the page's edge with wheel ticks as a person scrolls,
   past a block's edge by the page itself, since a block that pages or snaps to its own stops on the wheel
   (a strip of months) carries the element past. */
async function elementPoint(
  host: StepHost, input: AgentInput, id: number, refuseCovered = false, centreCovered = refuseCovered,
): Promise<{ at: Point; located: Extract<LocateResult, { found: true }> }> {
  let located = await host.page.locate(id, false);
  let scrolled = false;
  const outOfView = (read: LocateResult) => read.found && read.shown && !read.inViewport;
  let wheeledPage = false;
  for (let round = 0; round < WHEEL_ROUNDS && located.found && outOfView(located) && !located.cutByBlock; round += 1) {
    const { box, viewport } = located;
    const center = { x: viewport.width / 2, y: viewport.height / 2 };
    await input.wheel(center, box.x + box.width / 2 - center.x, box.y + box.height / 2 - center.y);
    scrolled = true;
    wheeledPage = true;
    await host.pacing.sleep(150);
    located = await host.page.locate(id, false);
  }
  // After a page wheel, lazy content or a sticky header still gets the page's full wait.
  const inBlock = located.found && outOfView(located) && !!located.cutByBlock && !wheeledPage;
  if (located.found && located.shown && !located.inViewport) {
    located = await host.page.locate(id, true);
    scrolled = true;
  }
  if (scrolled) located = await afterScroll(host, id, inBlock ? BLOCK_SCROLLED_QUIET_MS : SCROLLED_QUIET_MS);
  // A covered element would take the click on whatever lies over it. One under a
  // fixed bar may come clear at the centre of the view, so it gets that scroll first.
  if (centreCovered && located.found && located.covered && !scrolled) {
    await host.page.locate(id, true);
    located = await afterScroll(host, id);
  }
  let aimed = await pointIn(host, id, located, refuseCovered);
  for (let again = 0; scrolled && again < AIM_AGAIN; again += 1) {
    await input.moveTo(aimed.at);
    const now = await host.page.locate(id, false);
    if (!now.found || sameBox(now.box, aimed.located.box)) break;
    aimed = await pointIn(host, id, now, refuseCovered);
  }
  return aimed;
}

/* A point inside element `id` as `located` reads it, or the refusal when the step can't press it there. */
async function pointIn(
  host: StepHost, id: number, located: LocateResult, refuseCovered: boolean,
): Promise<{ at: Point; located: Extract<LocateResult, { found: true }> }> {
  if (!located.found) throw stale(id, 'is no longer on the page');
  if (!located.shown) throw stale(id, 'is not visible');
  // Still past a block's edge after the scrolls: what the hit test finds there is whatever lies under the block.
  if (!located.inViewport && located.cutByBlock) throw stale(id, 'is outside the view');
  if (refuseCovered && located.covered) {
    // A point of the box inside the view; only a control there gets named (a button on a panel).
    const { box, viewport } = located;
    const probe = {
      x: Math.min(Math.max(box.x + box.width / 2, 0), viewport.width - 1),
      y: Math.min(Math.max(box.y + box.height / 2, 0), viewport.height - 1),
    };
    const cover = await host.page.atPoint(probe);
    const by = cover ? `${cover.role}${cover.name ? ` ${JSON.stringify(cover.name)}` : ''}, element ${cover.id}` : 'another element';
    throw stale(id, `is covered by ${by}; close what covers it or scroll it clear, then read the page again`);
  }
  const { viewport } = located;
  const box = located.part ?? located.box;
  const left = Math.max(box.x, 0);
  const top = Math.max(box.y, 0);
  const right = Math.min(box.x + box.width, viewport.width);
  const bottom = Math.min(box.y + box.height, viewport.height);
  if (right <= left || bottom <= top) throw stale(id, 'is outside the view');
  const spread = () => 0.3 + host.pacing.random() * 0.4;
  return { at: { x: left + (right - left) * spread(), y: top + (bottom - top) * spread() }, located };
}

/* A point the step names lands on its element. A step by position that lands
   on a control is refused and told the control's element id: this browser
   holds nothing, so the agent's gate is the only check, and it reads the
   element a step names, not what lies under a point. Named, a Place order a
   page steered the agent's click onto waits for the person's approval. */
async function targetPoint(
  host: StepHost, input: AgentInput, target: StepTarget, coords: 'page' | 'screenshot', refuseCovered = false,
): Promise<Point> {
  if ('element' in target) return (await elementPoint(host, input, target.element, refuseCovered)).at;
  const viewport = await host.page.viewport();
  const scale = coords === 'screenshot' ? screenshotScale(viewport.width) : 1;
  const at = { x: target.x * scale, y: target.y * scale };
  if (at.x >= viewport.width || at.y >= viewport.height) {
    throw new BridgeError('bad_request', `the point (${target.x}, ${target.y}) is outside the page's view`);
  }
  const control = await host.page.atPoint(at);
  if (control) {
    const named = control.name ? ` ${JSON.stringify(control.name)}` : '';
    throw new BridgeError(
      'bad_request',
      `the point (${target.x}, ${target.y}) is on ${control.role}${named}, element ${control.id}; take this step on element ${control.id} instead of by position`,
    );
  }
  return at;
}

const SCROLL_DELTAS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] } as const;

/* Brings a field the step types into or selects in into view, so the person sees it change.
   A covered, missing or hidden field is left to the step's own answer. */
async function intoView(host: StepHost, id: number): Promise<void> {
  const located = await host.page.locate(id, false);
  if (!located.found || !located.shown || located.inViewport) return;
  await host.page.locate(id, true);
  await afterScroll(host, id);
}

/* Control+A, or Command+A on macOS, which AgentInput.press sends as the selectAll command. */
function selectAllKeys(platform: NodeJS.Platform): KeyPress {
  return { modifiers: [platform === 'darwin' ? 'Meta' : 'Control'], key: KEY_A };
}

/** Runs one checked step. A select that left a slider beside the value asked returns the stop on the value's other side. */
export async function runStep(
  host: StepHost, request: StepRequest, platform: NodeJS.Platform = process.platform,
): Promise<SliderStop | void> {
  const { step, coords } = request;
  switch (step.action) {
    case 'navigate':
      return host.nav.load(step.url);
    case 'back':
      return host.nav.back();
    case 'forward':
      return host.nav.forward();
    case 'reload':
      return host.nav.reload();
    case 'wait':
      return host.pacing.sleep(step.ms);
    case 'select': {
      await intoView(host, step.element);
      const slider = await host.page.slider(step.element);
      if (slider.ok) return moveSlider(host, step.element, step.values, slider);
      if (slider.reason === 'disabled') throw new BridgeError('bad_request', `element ${step.element} is a disabled slider`);
      if (slider.reason === 'no_scale') {
        throw new BridgeError('bad_request', `element ${step.element} is a slider that says nothing of its scale; drag its handle instead`);
      }
      const chosen = await host.page.select(step.element, step.values);
      if (chosen.ok) return;
      if (chosen.reason === 'not_found') throw stale(step.element, 'is no longer on the page');
      if (chosen.reason === 'secret') throw secretField(`element ${step.element}`);
      if (chosen.reason === 'not_select') throw new BridgeError('bad_request', `element ${step.element} is not a list box; click its option instead`);
      if (chosen.reason === 'single') throw new BridgeError('bad_request', `element ${step.element} takes one value`);
      throw new BridgeError('bad_request', `element ${step.element} has no option ${JSON.stringify(step.values)}; it has ${JSON.stringify(chosen.options ?? [])}`);
    }
    case 'click':
      /* Outside macOS and Windows, Chromium pastes the primary selection on a
         middle click: the text the person last selected in any app, which the
         page and the next read would pass to the agent. */
      if (step.button === 'middle' && platform !== 'darwin' && platform !== 'win32') {
        throw new BridgeError('bad_request', "the agent can't paste the person's selection, which a middle click does on Linux; click with the left or right button");
      }
      return host.withInput(async (input) => input.click(await targetPoint(host, input, step.target, coords, true), step.button, step.clicks));
    case 'hover':
      return host.withInput(async (input) => input.hover(await targetPoint(host, input, step.target, coords)));
    case 'drag':
      return host.withInput(async (input) => {
        const from = await targetPoint(host, input, step.from, coords);
        const to = await targetPoint(host, input, step.to, coords);
        await input.drag(from, to);
      });
    case 'scroll':
      return host.withInput(async (input) => {
        const [sx, sy] = SCROLL_DELTAS[step.direction];
        let at: Point;
        if (step.element !== undefined) {
          at = (await elementPoint(host, input, step.element)).at;
        } else {
          const viewport = await host.page.viewport();
          at = { x: viewport.width / 2, y: viewport.height / 2 };
        }
        await input.wheel(at, sx * step.amount, sy * step.amount);
      });
    case 'type':
      return host.withInput(async (input) => {
        await intoView(host, step.element);
        const field = await typingField(host, input, step.element, step.clear);
        /* Before every key: stop once the focus is on a secret field or left the typing's field,
           whether a typed line break moved it or the page did. */
        const keepTyping = async () => {
          const focus = await host.page.typingFocus(field.id);
          if (focus.secret) throw secretField('the focused field');
          if (!focus.inField) {
            throw new BridgeError('stale_element', `the focus left element ${field.id}, so the rest was not typed; read the page again`);
          }
        };
        let offered: Suggestions | null = null;
        if (!step.submit && (await host.page.suggestions(field.id)).offered) {
          await host.page.quiet(SUGGESTIONS_OPEN_MS);
          offered = await host.page.suggestions(field.id);
        }
        /* A real select-all keystroke, even after selectContents: a sectioned date field
           selects all its parts only on the key, and keeps the clicked part active otherwise.
           Inside a larger editor the key would select all of it, so selectContents alone does. */
        if (step.clear) {
          await keepTyping();
          if (!field.inEditor) await input.press(selectAllKeys(platform));
          if (field.selected) await input.press({ modifiers: [], key: BACKSPACE });
        }
        // A field that opened over the named one was never judged by the agent's gate: it gets no Enter.
        const moved = field.id !== step.element;
        const text = moved ? step.text.split(/\r?\n/)[0] : step.text;
        await input.typeText(text, keepTyping);
        if (moved && (step.submit || text !== step.text)) {
          const cut = text !== step.text ? ' Only the first line went in.' : '';
          throw new BridgeError(
            'bad_request',
            `the text went into element ${field.id}, a field that opened over element ${step.element}, and no Enter or line break was sent there.${cut} Press Enter on element ${field.id} if you mean to`,
          );
        }
        if (step.submit) {
          await keepTyping();
          await input.press({ modifiers: [], key: ENTER });
        }
        if (offered) await untilSuggestionsChange(host, field.id, offered.names);
      });
    case 'press': {
      const press = parseKeyCombo(step.key);
      if (!press) {
        throw new BridgeError('bad_request', `unknown key ${JSON.stringify(step.key)}; name keys as KeyboardEvent.key does, such as "Enter", "ArrowDown" or "Control+a"`);
      }
      if (pastes(press)) throw new BridgeError('bad_request', "the agent can't paste the person's clipboard; type the text instead");
      const editing = editsText(press);
      return host.withInput(async (input) => {
        if (step.element !== undefined) {
          const focus = await host.page.focus(step.element, editing);
          if (!focus.ok) throw focusRefused(step.element, focus.reason);
        }
        if (editing && await host.page.focusedSecret()) throw secretField('the focused field');
        await input.press(press);
      });
    }
  }
}
