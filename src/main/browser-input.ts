/*
 * The agent's input into the in-app browser.
 *
 * Main attaches the view's debugger for one agent step, sends the Input.*
 * commands below (plus focus emulation, so typing reaches a field while the
 * app's window is in the background) and the reads browser-frames.ts makes,
 * and detaches when the step ends, failures included. browser-sessions.ts
 * never runs a step while the person holds the browser, so no input of the
 * agent's reaches the page during their turn, but for the release of each
 * button and key a step holds down as their Take over ends it
 * (AgentInput.letGo). The one debugger attach in
 * that turn is the hand-over watch's look into the page's frames just
 * before it hands back, which sends no input and ends before the hand-back
 * (BrowserSessions.readWatched).
 *
 * Input looks like a person's: the mouse moves along an eased, slightly curved
 * path to a random point inside the element, and text is typed key by key
 * (keyDown and keyUp per character) with short pauses. Characters with no key
 * on a US layout go in with Input.insertText, and so do a tab and a long text
 * past its first KEYED_CHARS characters, so the step ends inside its time
 * limit, and a space while the field sits in a control a Space key may click
 * (a "Delete account" button around a text field), whose keyup would click
 * it.
 *
 * `runStep` turns a checked step into those commands. As on the web pod, a
 * type or press step focuses its element rather than clicking it, and a type,
 * a select or a press of a key that edits text into a secret field gets 403
 * password_field. Before every key, typing checks that the focus is still in
 * its field and not on a secret one, and stops when it isn't. An editing key
 * into a frame of another site, or into a closed shadow root, is refused
 * when the field focused there is a secret one, or can't be read
 * (`keysGoToSecret`). A type with focused true names no element: it types
 * only into a text entry that isn't secret or named for a card where the
 * focus rests, in a frame of any site too, and stops once the focus leaves
 * it (`typeIntoFocus`). A
 * click by
 * number presses only where both the page's hit test and the debugger's,
 * which sees inside closed shadow roots, find its element and no frame. Just
 * before each press, a click or a drag checks its point again, and presses
 * nothing once the page slid a frame or another element under it
 * (`pressPoint`). A press by position, or a drag's release, whose point lands
 * in a frame is refused, at the step's start and just before it, unless anton
 * says the person approved a one-step card for a step that may land in one,
 * and then it goes only into the frame that was there when the step began,
 * and a press only onto an element there with the role and accessible name
 * of the one under the point then (`frameGuard`).
 */

import {
  BridgeError,
  type MouseButton,
  type StepRequest,
  type StepTarget,
} from '../shared/browser-contract';
import { type CdpDebugger, type FocusedField, FRAME_READ_MS, FrameReads, type PressedIn, TimedOut, withDebugger, withTimeout } from './browser-frames';
import type { FocusedSecret, FocusFieldResult, FocusResult, HitTestResult, LocateResult, PointControl, SelectResult, TypingFocus } from './browser-page-script';
import { screenshotScale } from './browser-screenshot';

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

/** What typing reads before each key (AgentInput.typeText): whether a space
    typed now goes in as inserted text rather than as the Space key, as it
    must while the field sits in a control a Space key may click, such as a
    "Delete account" button around a text field, whose keyup a key event
    reaches. */
export interface KeyCheck {
  spaceAsText: boolean;
}

const BUTTON_BITS: Record<MouseButton, number> = { left: 1, right: 2, middle: 4 };

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/* Why a drag into a frame let go where it began: the frame under the
   pointer stopped answering its moves. */
const stalledDrop = () =>
  new BridgeError('stale_element', 'the frame under the pointer stopped answering during the drag, as one does while it loads another page, so nothing was dropped; read the page again');

/* A command that lets go of a button or a key the agent's input holds
   down (AgentInput.letGo). */
interface Release {
  method: string;
  params: Record<string, unknown>;
}

/** One step's input, sent through an attached debugger. */
export class AgentInput {
  private mouse: Point;
  /* This input's mouse commands in flight, and whether its wheel ticks run. */
  private mouseCommands = 0;
  private wheeling = false;
  /* The release of each button and key this input holds down, by button or
     key code, in the order they went down: a press or a key down adds its
     release as it goes out, so one in flight counts, and the release takes
     it off as it goes out. */
  private readonly held = new Map<string, Release>();
  /* How long each mouse command waits for its answer while a drag into a
     frame holds the button (drag), or null for as long as it takes. One
     that gets none in that time throws TimedOut. */
  private answerMs: number | null = null;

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

  /** Whether one of this input's mouse commands is in flight. Electron
      reports the move, press or release a command sends as it reports the
      person's, in before-mouse-event, and only until the command answers
      (ElectronTab). */
  get sendingMouse(): boolean {
    return this.mouseCommands > 0;
  }

  /** Whether this input's wheel ticks run, the pause after each included.
      Electron reports each tick as it reports the person's wheel, in
      input-event, while its command is in flight and once more just after
      it answers, which falls in that pause (ElectronTab). */
  get sendingWheel(): boolean {
    return this.wheeling;
  }

  private pause(minMs: number, spreadMs: number): Promise<void> {
    return this.pacing.sleep(minMs + this.pacing.random() * spreadMs);
  }

  private async mouseEvent(type: string, at: Point, extra: Record<string, unknown>): Promise<unknown> {
    const params = { type, x: at.x, y: at.y, pointerType: 'mouse', ...extra };
    const button = `mouse:${String(extra.button)}`;
    // A button goes up where it went down, as a drag called off lets go where it began.
    if (type === 'mousePressed') this.held.set(button, { method: 'Input.dispatchMouseEvent', params: { ...params, type: 'mouseReleased', buttons: 0 } });
    if (type === 'mouseReleased') this.held.delete(button);
    this.mouseCommands += 1;
    // It counts as in flight until it answers, even once a drag stopped waiting for it.
    const sent = this.send('Input.dispatchMouseEvent', params).finally(() => {
      this.mouseCommands -= 1;
    });
    return this.answerMs === null ? sent : withTimeout(sent, this.answerMs, () => new TimedOut('the page did not answer the mouse command'));
  }

  /** Lets go of each button and key this input holds down, the latest
      first, through `send` at once: a button at the point it went down, a
      key with the modifiers still held then. The person's Take over calls
      it just before it lets the debugger go (withAgentInput), as the web
      pod sends a release after its press with no check between them, so
      the page never keeps a button or key held for an input the Take over
      caught in flight. Electron's debugger.sendCommand hands each command
      to Chromium as it is called, so the releases go out before the detach
      that follows; their answers aren't waited for. */
  letGo(send: (method: string, params: Record<string, unknown>) => Promise<unknown>): void {
    const releases = [...this.held.values()].reverse();
    this.held.clear();
    for (const { method, params } of releases) send(method, params).catch(() => {});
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

  /** Moves to `at` and clicks there. `beforePress` runs just before each
      press, and stops the click by throwing. */
  async click(at: Point, button: MouseButton, clicks: 1 | 2 | 3, beforePress: () => Promise<void> = async () => {}): Promise<void> {
    await this.moveTo(at);
    await this.pause(40, 80);
    for (let count = 1; count <= clicks; count += 1) {
      await beforePress();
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
    this.wheeling = true;
    try {
      for (let i = 0; i < ticks; i += 1) {
        await this.mouseEvent('mouseWheel', at, { button: 'none', buttons: 0, deltaX: deltaX / ticks, deltaY: deltaY / ticks });
        await this.pause(16, 30);
      }
    } finally {
      this.wheeling = false;
    }
  }

  /** Presses at `from`, moves to `to` with the button held and releases.
      `beforePress` runs just before the press and `beforeRelease` just
      before the release, and each stops the drag by throwing. Stopped before
      the release, the pointer goes back to `from` and lets go there, as a
      person calls a drag off, so the button is never left held (the web
      pod's drag does the same). With `answerMs`, as for a drag into a
      frame, which may load another page once the button goes down, each
      mouse command past the press waits that long for its answer: a move
      that gets none lets go where the drag began at once (letGo) and stops
      the drag with 409 stale_element, a move back after `beforeRelease`
      stopped it lets go so and keeps that reason, and a release at `to`
      that gets none counts as sent. */
  async drag(
    from: Point,
    to: Point,
    beforePress: () => Promise<void> = async () => {},
    beforeRelease: () => Promise<void> = async () => {},
    answerMs: number | null = null,
  ): Promise<void> {
    await this.moveTo(from);
    await this.pause(40, 60);
    await beforePress();
    await this.mouseEvent('mousePressed', from, { button: 'left', buttons: 1, clickCount: 1 });
    this.answerMs = answerMs;
    try {
      await this.pause(60, 60);
      await this.moveTo(to, 1).catch((error: unknown) => {
        if (!(error instanceof TimedOut)) throw error;
        this.letGo(this.send);
        throw stalledDrop();
      });
      await this.pause(40, 60);
      try {
        await beforeRelease();
      } catch (error) {
        await this.callOff(from);
        throw error;
      }
      await this.mouseEvent('mouseReleased', to, { button: 'left', buttons: 0, clickCount: 1 }).catch((error: unknown) => {
        if (!(error instanceof TimedOut)) throw error;
      });
    } finally {
      this.answerMs = null;
    }
  }

  /* Calls a drag off: the pointer goes back to `from` and lets go there,
     or, once a move gets no answer in time (drag's `answerMs`), lets go
     there at once (letGo). */
  private async callOff(from: Point): Promise<void> {
    try {
      await this.moveTo(from, 1);
      await this.mouseEvent('mouseReleased', from, { button: 'left', buttons: 0, clickCount: 1 });
    } catch (error) {
      if (!(error instanceof TimedOut)) throw error;
      this.letGo(this.send);
    }
  }

  /* A key event. A key down holds `key` until its key up, which goes with
     `releaseModifiers`, the modifiers held once it is up. */
  private keyEvent(type: 'keyDown' | 'rawKeyDown' | 'keyUp', key: KeyDef, modifiers: number, extra: Record<string, unknown> = {}, releaseModifiers = modifiers): Promise<unknown> {
    /* No nativeVirtualKeyCode: without one Chromium marks the key
       skip_if_unhandled, so a key the page leaves alone never reaches the app
       menu, where Control+W closes the window and Control+Q quits on Linux. */
    const fields = { key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode };
    if (type === 'keyUp') this.held.delete(`key:${key.code}`);
    else this.held.set(`key:${key.code}`, { method: 'Input.dispatchKeyEvent', params: { type: 'keyUp', ...fields, modifiers: releaseModifiers } });
    return this.send('Input.dispatchKeyEvent', { type, ...fields, modifiers, ...extra });
  }

  /** One key with its modifiers held, as a person presses it. */
  async press(press: KeyPress): Promise<void> {
    const held = [...press.modifiers];
    if (press.key.shift && !held.includes('Shift')) held.push('Shift');
    let bits = 0;
    for (const modifier of held) {
      const before = bits;
      bits |= MODIFIER_BITS[modifier];
      await this.keyEvent('rawKeyDown', MODIFIER_KEYS[modifier], bits, {}, before);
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
   * typing by throwing. A space goes in as inserted text, with no key event,
   * when `beforeKey` answers that the field sits in a control a Space key
   * may click (`spaceAsText`): the Space key's keyup would bubble to that
   * control and click it.
   */
  async typeText(text: string, beforeKey: () => Promise<KeyCheck>): Promise<void> {
    const chars = [...text];
    for (const char of chars.slice(0, KEYED_CHARS)) {
      const { spaceAsText } = await beforeKey();
      const key = char === ' ' && spaceAsText ? undefined : TYPED_KEYS.get(char);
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

/* Whether an input command only finishes an input already under way: a
   pointer move, a button's release or a key's release. A press, a key
   down, a wheel tick and inserted text each start one, and the web pod
   checks that the agent still holds the browser just before each of those,
   and before a drag's release. */
function finishesInput(method: string, params: Record<string, unknown>): boolean {
  if (method === 'Input.dispatchMouseEvent') return params.type === 'mouseMoved' || params.type === 'mouseReleased';
  return method === 'Input.dispatchKeyEvent' && params.type === 'keyUp';
}

/* Sends a step's input commands through `send`. The person's Take over
   (`takenOver`) lets the debugger go at once (ElectronTab.abortInput), once
   the step let go of each button and key it holds down (AgentInput.letGo),
   and Electron then fails a command still in flight, though it may have
   reached the page. Such a command counts as sent. After the Take over, a
   command that only finishes an input under way (finishesInput) is
   skipped, since nothing reaches the page once the debugger is gone and
   letGo sent each release that mattered, so a step with nothing else left
   ends as one the Take over cut short, as action.json answers a step whose
   Take over came past its last check. One that starts an input fails,
   since the debugger is gone, and so does the step's next check: either
   stops the step with 409 human_in_control. */
function inputSender(
  send: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  takenOver: AbortSignal,
): (method: string, params: Record<string, unknown>) => Promise<unknown> {
  return async (method, params) => {
    if (takenOver.aborted && finishesInput(method, params)) return undefined;
    const sentBeforeTakeOver = !takenOver.aborted;
    try {
      return await send(method, params);
    } catch (error) {
      if (sentBeforeTakeOver && takenOver.aborted) return undefined;
      throw error;
    }
  };
}

/**
 * Attaches the debugger, runs one step's input and the reads it needs
 * (browser-frames.ts), and detaches, whatever happens (withDebugger). Only
 * allow-listed methods are sent. A debugger that is already attached means
 * something else holds it, so the step is refused rather than shared. When
 * `takenOver` aborts, the step lets go of each button and key it holds down
 * there and then (AgentInput.letGo), before ElectronTab.abortInput, which
 * aborts it, lets the debugger go. An input command in flight then counts
 * as sent, and a move, release or key up after it is skipped (inputSender).
 */
export async function withAgentInput<T>(
  dbg: CdpDebugger,
  start: Point,
  pacing: Pacing,
  takenOver: AbortSignal,
  run: (input: AgentInput, frames: FrameReads) => Promise<T>,
): Promise<{ result: T; mouse: Point }> {
  return withDebugger(dbg, async (session) => {
    const send = (method: string, params: Record<string, unknown>) => session.send(method, params);
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const input = new AgentInput(inputSender(send, takenOver), pacing, start);
    const letGo = () => input.letGo(send);
    takenOver.addEventListener('abort', letGo, { once: true });
    try {
      const result = await run(input, new FrameReads(session));
      return { result, mouse: input.position };
    } finally {
      takenOver.removeEventListener('abort', letGo);
    }
  });
}

// ---- Steps -----------------------------------------------------------------------

/** The isolated-world reads a step needs (browser-page-script.ts). */
export interface PageReader {
  locate(id: number, reveal: boolean): Promise<LocateResult>;
  /** Whether the focus is on a secret field, on a frame of another site the world can't read, or on an element that may keep a closed shadow root. */
  focusedSecret(): Promise<FocusedSecret>;
  /** Where the focus is while a type step types into element `id`. */
  typingFocus(id: number): Promise<TypingFocus>;
  /** Focuses text field `id` for typing; with `select`, selects its text so typing replaces it. */
  focusField(id: number, select: boolean): Promise<FocusFieldResult>;
  /** Focuses element `id` for a key press, unless the focus is in it already. */
  focus(id: number, editing: boolean): Promise<FocusResult>;
  select(id: number, values: string[]): Promise<SelectResult>;
  viewport(): Promise<{ width: number; height: number }>;
  /** Which of `points` a click reaches element `id` at. */
  hitTest(id: number, points: Point[]): Promise<HitTestResult>;
  /** Whether a press at `at` lands on a secret field. */
  secretAt(at: Point): Promise<boolean>;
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
  withInput<T>(run: (input: AgentInput, frames: FrameReads) => Promise<T>): Promise<T>;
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

/* The points a click by number tries after its random one, as fractions of
   the element's visible box from its middle: the middle, then the same points
   out toward the edges every time, as on the web pod. */
const FIXED_POINTS: ReadonlyArray<readonly [number, number]> = [
  [0, 0], [-0.25, 0], [0.25, 0], [0, -0.25], [0, 0.25], [-0.4, -0.4], [0.4, -0.4], [-0.4, 0.4], [0.4, 0.4],
];

/* Why no point of a click by number reaches its element: a frame inside it
   (or a part of the page the isolated world can't read) takes the click, or
   something covers it (a dialog, a banner, a frame laid over it). */
function unreached(id: number, intoFrame: boolean): BridgeError {
  return intoFrame
    ? stale(id, "holds a frame, or a part of the page this browser can't read, where a click by number would land; click inside it by position from a screenshot")
    : stale(id, 'is covered by another element, such as a dialog or banner; deal with that first, or take a screenshot');
}

/* The first of `points` a click reaches element `id` at: the page's hit test
   lands on the element there (`hitTest`), and the debugger's, which sees
   inside closed shadow roots, finds no frame there (`pressLandsInFrame`). A
   control that slots its own text over a frame in its closed shadow root
   reads to the page's hit test as the control, at every point. When no point
   reaches it, the step is refused rather than pressing what lies there
   (`unreached`). A `wheel` may land in a frame inside the element, since a
   wheel activates nothing there. */
async function reachingPoint(host: StepHost, frames: FrameReads, id: number, points: Point[], wheel: boolean): Promise<Point> {
  let intoFrame = false;
  for (let from = 0; from < points.length;) {
    const hit = await host.page.hitTest(id, points.slice(from));
    if (!hit.found) throw stale(id, 'is no longer on the page');
    intoFrame ||= hit.throughFrame >= 0;
    if (hit.reaches < 0) {
      if (wheel && hit.throughFrame >= 0) return points[from + hit.throughFrame];
      break;
    }
    const at = points[from + hit.reaches];
    if (wheel || !(await frames.pressLandsInFrame(at))) return at;
    intoFrame = true;
    from += hit.reaches + 1;
  }
  throw unreached(id, intoFrame);
}

/* A point inside the element, scrolled into view first. The scroll is wheel
   ticks over the page, as a person scrolls; a box that is still out of view
   after that (a scrolled container) is brought in by the page itself. The
   point is a random one, as a person clicks, or else the first fixed point
   that reaches the element (`reachingPoint`). */
async function elementPoint(
  host: StepHost,
  input: AgentInput,
  frames: FrameReads,
  id: number,
  wheel = false,
): Promise<{ at: Point; located: Extract<LocateResult, { found: true }> }> {
  let located = await host.page.locate(id, false);
  for (let round = 0; round < 3 && located.found && located.shown && !located.inViewport; round += 1) {
    const { box, viewport } = located;
    const center = { x: viewport.width / 2, y: viewport.height / 2 };
    await input.wheel(center, box.x + box.width / 2 - center.x, box.y + box.height / 2 - center.y);
    await host.pacing.sleep(150);
    located = await host.page.locate(id, false);
  }
  if (located.found && located.shown && !located.inViewport) located = await host.page.locate(id, true);
  if (!located.found) throw stale(id, 'is no longer on the page');
  if (!located.shown) throw stale(id, 'is not visible');
  const { box, viewport } = located;
  const left = Math.max(box.x, 0);
  const top = Math.max(box.y, 0);
  const right = Math.min(box.x + box.width, viewport.width);
  const bottom = Math.min(box.y + box.height, viewport.height);
  if (right <= left || bottom <= top) throw stale(id, 'is outside the view');
  const width = right - left;
  const height = bottom - top;
  const spread = () => 0.3 + host.pacing.random() * 0.4;
  const points: Point[] = [
    { x: left + width * spread(), y: top + height * spread() },
    ...FIXED_POINTS.map(([dx, dy]) => ({ x: left + width * (0.5 + dx), y: top + height * (0.5 + dy) })),
  ];
  return { at: await reachingPoint(host, frames, id, points, wheel), located };
}

/* A point the step names lands on its element. A step by position that lands
   on a control is refused and told the control's element id: this browser
   holds nothing, so the agent's gate is the only check, and it reads the
   element a step names, not what lies under a point. Named, a Place order a
   page steered the agent's click onto waits for the person's approval. */
async function targetPoint(host: StepHost, input: AgentInput, frames: FrameReads, target: StepTarget, coords: 'page' | 'screenshot'): Promise<Point> {
  if ('element' in target) return (await elementPoint(host, input, frames, target.element)).at;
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

/* Why a press was not sent: something arrived under its point while the
   pointer glided there. */
function movedUnder(where: string, intoFrame: boolean): BridgeError {
  return new BridgeError('stale_element', `${intoFrame ? 'a frame' : 'another element'} moved ${where} as the pointer arrived, so nothing was pressed; read the page again`);
}

/* Why a press anton sent with into_frame was not sent: the frame under its
   point is not the one there when the step began. */
const notTheFrame = (where: string) =>
  new BridgeError('stale_element', `the frame under ${where} is no longer the one there when the step began, so nothing was pressed; read the page again`);

/* Why a press anton sent with into_frame was not sent: neither what lies
   under its point in the frame there nor that frame's moves can be told, or
   what lies there isn't what lay there when the step began. */
const unreadInFrame = (where: string) =>
  new BridgeError('stale_element', `this browser couldn't tell what lies under ${where} in the frame there, so nothing was pressed; read the page again`);
const swappedInFrame = (where: string) =>
  new BridgeError('stale_element', `what lies under ${where} in the frame there is no longer what was there when the step began, so nothing was pressed; read the page again`);

/* Whether a press lands on the same thing in a frame as before (PressedIn):
   an element with the same role and accessible name, as a page draws again
   when it renders the same button anew; content with no role both times;
   a frame's element the debugger names no frame of both times; or the same
   frame, where this browser can't read what lies there both times, with no
   move within its document since. */
function samePress(before: PressedIn, now: PressedIn): boolean {
  if (before === null || now === null || before === 'frame' || now === 'frame') return before === now;
  if ('sealed' in before || 'sealed' in now) {
    return 'sealed' in before && 'sealed' in now && before.sealed.id === now.sealed.id && before.sealed.moves === now.sealed.moves;
  }
  return before.role === now.role && before.name === now.name;
}

/* The check a press, or a drag's release, at a point runs when the step
   starts, and the one it hands back to run just before. anton's commit hold
   judged the step by the frames its last page read showed, and a frame can
   arrive under the point after that read: the page moves one there, or the
   person scrolls. A step anton sends with into_frame (`intoFrame`: the person
   approved a one-step card for a step whose point may land in a frame,
   whatever held it) may press into the frame that
   lies there when it starts, and only into that one, at the address it had
   then (`frameUnder`), and only onto what lies under the point in it then,
   by its role and accessible name (`pressedIn`): once that frame moved
   away, another one lies over it, it navigated, the debugger can't say
   which frame is there, or another element lies there, as when a
   hash-routed widget swaps a Remove button in under the point without a
   navigation, the press is refused, as the web pod lapses an approval
   bound to a frame that changed. The same button drawn again as a new
   element, or a fragment that moves, still presses. In a frame where this
   browser can't read what lies under the point (a payment provider's, one
   at no address, as one that keeps the first document of a page that
   answered 204, or one whose read fails or runs past FRAME_READ_MS), the
   press is bound to that frame's moves within its document instead, and
   any move after the step began holds it, as the debugger reports each
   one: a fragment's, one to the same address, and one away and back; so
   does a read that answers at one end and not at the other, and one where
   the debugger can't count the frame's moves. A button such a frame swaps
   in place under the point without a move still gets the press, since
   nothing this browser reads there tells it apart. A drag's release (`end`
   'release') goes by the frame alone, by its id and its address, never by
   what lies under the drop point, since a drag moves what it drags there
   by design (a slider's handle, a sortable card, a map pin); so a drop
   zone the frame swaps in place goes unseen. A frame that loads another
   page once the drag begins holds what its session is sent until that
   page commits, and may drop the answers to the moves it gets meanwhile,
   so once the button is down the frame's read at the release and each
   mouse command the drag sends (AgentInput.drag) wait at most
   FRAME_READ_MS, as the reads before a click's press do: either one that
   runs out lets go where the drag began, and a page whose main thread
   stalls for less than that on a move still drags, as long as the whole
   drag ends within the step's time.
   Any other press or release whose point lands in a frame is refused, at
   the start and just before it; so is one where a frame arrived during
   the glide. `where` names the point. */
async function frameGuard(frames: FrameReads, at: Point, intoFrame: boolean, where: string, end: 'press' | 'release'): Promise<() => Promise<void>> {
  if (!intoFrame) {
    if (await frames.pressLandsInFrame(at)) {
      throw new BridgeError('stale_element', `a frame is now under ${where}, and the step wasn't approved to press into one, so nothing was pressed; read the page again`);
    }
    return async () => {
      if (await frames.pressLandsInFrame(at)) throw movedUnder(`under ${where}`, true);
    };
  }
  const before = await frames.frameUnder(at);
  if (before === 'unread') throw new BridgeError('stale_element', `this browser couldn't tell which frame lies under ${where}, so nothing was pressed; read the page again`);
  const pressedIn = (frameId: string) => frames.pressedIn(frameId, at).catch((): never => {
    throw unreadInFrame(where);
  });
  const pressed = before === null || end === 'release' ? null : await pressedIn(before.id);
  return async () => {
    const now = await frames.frameUnder(at);
    if (before === null) {
      if (now !== null) throw movedUnder(`under ${where}`, true);
      return;
    }
    if (now === null || now === 'unread' || now.id !== before.id || now.url !== before.url) throw notTheFrame(where);
    if (end === 'press' && !samePress(pressed, await pressedIn(now.id))) throw swappedInFrame(where);
  };
}

/* A step's press point, and the check that runs just before each press there.
   The pointer glides for a while and the page sees it come, so the page can
   slide something under the point after the step's first look. The commit
   hold judged the step by what lay there before. A click by number must still
   reach its element at the point, and never land in a frame (`hitTest`,
   `pressLandsInFrame`); a click by position goes by `frameGuard`. */
async function pressPoint(
  host: StepHost,
  input: AgentInput,
  frames: FrameReads,
  target: StepTarget,
  coords: 'page' | 'screenshot',
  intoFrame: boolean,
): Promise<{ at: Point; beforePress: () => Promise<void> }> {
  if ('element' in target) {
    const id = target.element;
    const { at } = await elementPoint(host, input, frames, id);
    return {
      at,
      beforePress: async () => {
        const hit = await host.page.hitTest(id, [at]);
        if (!hit.found) throw stale(id, 'is no longer on the page');
        const inFrame = hit.throughFrame >= 0 || await frames.pressLandsInFrame(at);
        if (hit.reaches < 0 || inFrame) throw movedUnder(`over element ${id}`, inFrame);
      },
    };
  }
  const at = await targetPoint(host, input, frames, target, coords);
  return { at, beforePress: await frameGuard(frames, at, intoFrame, `the point (${target.x}, ${target.y})`, 'press') };
}

/* The check a drag runs on one of its ends when the step starts, and the
   one it hands back to run just before the press there, or the release. A
   drag that starts on a secret field takes its text out, and one that drops
   onto one puts text in, so either is refused as typing there is (403
   password_field), as the web pod refuses it: by the element the end names
   (LocateResult.secret) and by what lies under its point (secretAt), and
   just before the press or release by what lies under the point then, since
   the page may slide a field there as the pointer arrives (the web pod
   checks only the drop again). secretAt reads the page's own document, not
   a frame under the point: frameGuard holds a point in a frame. `what`
   names the end. */
async function secretGuard(host: StepHost, target: StepTarget, at: Point, what: string): Promise<() => Promise<void>> {
  const clear = async () => {
    if (await host.page.secretAt(at)) throw secretField(what);
  };
  if ('element' in target) {
    const located = await host.page.locate(target.element, false);
    if (located.found && located.secret) throw secretField(what);
  }
  await clear();
  return clear;
}

/* Whether an editing key now goes into a secret field: the focused one,
   followed into frames of the page's origin, or, when the focus rests on a
   frame of another site or on an element that may keep a closed shadow
   root, the one focused in there, read through the debugger
   (`FrameReads.focusedSecret`), which counts what it can't read as secret.
   A key into an ordinary field of an embedded form, or of a closed root,
   still goes in. */
async function keysGoToSecret(host: StepHost, frames: FrameReads): Promise<boolean> {
  const focus = await host.page.focusedSecret();
  return focus.secret || ((focus.otherSite || focus.sealed) && await frames.focusedSecret());
}

/* Why a type with focused true types nothing, by what has the focus when
   it starts. */
function focusNotTyped(kind: Exclude<FocusedField['kind'], 'entry'>): BridgeError {
  switch (kind) {
    case 'secret':
      return secretField('the focused field');
    case 'other':
      return new BridgeError('not_a_text_field', "what has the focus isn't a text field, so nothing was typed; click the field first");
    case 'unreadable':
      return new BridgeError('focus_unreadable', "this browser couldn't read what has the focus, so nothing was typed");
  }
}

/* A type with focused true: `text` at the caret of the field that has the
   focus, in a frame of the page's origin or of another site, or in a closed
   shadow root, read through the debugger (FrameReads.focusedField), with
   nothing cleared first. It types only into a text entry that isn't read
   only, disabled, secret or named for a card. Before every key, and before
   the Enter `submit` adds, it reads the focus again, and stops once the
   focus is anywhere but the field it began in: on a secret field or one
   named for a card (403 password_field), on another field or element, or
   where it can't be read, whatever moved it. */
async function typeIntoFocus(input: AgentInput, frames: FrameReads, text: string, submit: boolean): Promise<void> {
  const start = await frames.focusedField();
  if (start.kind !== 'entry') throw focusNotTyped(start.kind);
  const keepTyping = async (): Promise<KeyCheck> => {
    const now = await frames.focusedField();
    if (now.kind === 'entry' && now.field === start.field) return { spaceAsText: now.inControl };
    if (now.kind === 'secret') throw secretField('the focused field');
    const why = now.kind === 'unreadable' ? "this browser couldn't read the focus" : 'the focus left the field the step began typing into';
    throw new BridgeError('stale_element', `${why}, so the rest was not typed; read the page again`);
  };
  await input.typeText(text, keepTyping);
  if (submit) {
    await keepTyping();
    await input.press({ modifiers: [], key: ENTER });
  }
}

const SCROLL_DELTAS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] } as const;

/** Runs one checked step. */
export async function runStep(host: StepHost, request: StepRequest, platform: NodeJS.Platform = process.platform): Promise<void> {
  const { step, coords, intoFrame } = request;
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
      return host.withInput(async (input, frames) => {
        const { at, beforePress } = await pressPoint(host, input, frames, step.target, coords, intoFrame);
        await input.click(at, step.button, step.clicks, beforePress);
      });
    case 'hover':
      return host.withInput(async (input, frames) => input.hover(await targetPoint(host, input, frames, step.target, coords)));
    case 'drag':
      return host.withInput(async (input, frames) => {
        const from = await pressPoint(host, input, frames, step.from, coords, intoFrame);
        const to = await targetPoint(host, input, frames, step.to, coords);
        const startClear = await secretGuard(host, step.from, from.at, "the drag's start");
        const dropClear = await secretGuard(host, step.to, to, 'the drop target');
        const where = 'element' in step.to ? `the drop point on element ${step.to.element}` : `the drop point (${step.to.x}, ${step.to.y})`;
        const beforeRelease = await frameGuard(frames, to, intoFrame, where, 'release');
        await input.drag(
          from.at,
          to,
          async () => {
            await from.beforePress();
            await startClear();
          },
          async () => {
            await beforeRelease();
            await dropClear();
          },
          intoFrame ? FRAME_READ_MS : null,
        );
      });
    case 'scroll':
      return host.withInput(async (input, frames) => {
        const [sx, sy] = SCROLL_DELTAS[step.direction];
        let at: Point;
        if (step.element !== undefined) {
          at = (await elementPoint(host, input, frames, step.element, true)).at;
        } else {
          const viewport = await host.page.viewport();
          at = { x: viewport.width / 2, y: viewport.height / 2 };
        }
        await input.wheel(at, sx * step.amount, sy * step.amount);
      });
    case 'type':
      if (step.focused) return host.withInput((input, frames) => typeIntoFocus(input, frames, step.text, step.submit));
      return host.withInput(async (input) => {
        const field = await host.page.focusField(step.element, step.clear);
        if (!field.ok) throw focusRefused(step.element, field.reason);
        /* Before every key: typing stops once the focus is on a secret field
           or has left this one, whether a typed line break moved it or the
           page did, so no key goes anywhere the step didn't name, and a
           space goes in as text while the field sits in a control. */
        const keepTyping = async (): Promise<KeyCheck> => {
          const focus = await host.page.typingFocus(step.element);
          if (focus.secret) throw secretField('the focused field');
          if (!focus.inField) {
            throw new BridgeError('stale_element', `the focus left element ${step.element}, so the rest was not typed; read the page again`);
          }
          return { spaceAsText: focus.inControl };
        };
        if (field.selected) {
          await keepTyping();
          await input.press({ modifiers: [], key: BACKSPACE });
        }
        await input.typeText(step.text, keepTyping);
        if (step.submit) {
          await keepTyping();
          await input.press({ modifiers: [], key: ENTER });
        }
      });
    case 'press': {
      const press = parseKeyCombo(step.key);
      if (!press) {
        throw new BridgeError('bad_request', `unknown key ${JSON.stringify(step.key)}; name keys as KeyboardEvent.key does, such as "Enter", "ArrowDown" or "Control+a"`);
      }
      if (pastes(press)) throw new BridgeError('bad_request', "the agent can't paste the person's clipboard; type the text instead");
      const editing = editsText(press);
      return host.withInput(async (input, frames) => {
        if (step.element !== undefined) {
          const focus = await host.page.focus(step.element, editing);
          if (!focus.ok) throw focusRefused(step.element, focus.reason);
        }
        if (editing && await keysGoToSecret(host, frames)) throw secretField('the focused field');
        await input.press(press);
      });
    }
  }
}
