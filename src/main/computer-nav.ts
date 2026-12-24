// The voice call's computer navigation (ENG-5770; Windows too, ENG-5822): main's side
// of the voice steps' loop (lib/voice/computerNav.js). The loop is
// observe -> POST /decide (purpose voice_step, the observe answer in its
// state) -> /act: cowork-server ranks the element table, cuts it to 25
// controls, has the decisions model pick a step and answers that step's
// ready /act body (voice_tools.act_request). Main reads and acts on the
// computer-control helper (ENG-5748), in process, through the bridge's own
// calls (computer-bridge.ts ComputerOps): the same parsing, frame mapping,
// refusals, stop keys and confirm pill as anton's `computer` tool. One
// setting (Settings > Agent > Computer control), one helper, one loop.
//
// - observe: {frame: false, target_app}: the helper's element table alone,
//   no capture and no Screen Recording, names and values clipped. With
//   `window`, {window: true}: the target app's window alone, long side at
//   most 768, password fields masked or the frame held.
// - act_body: the /act body /decide answered, on the table last read. A
//   typing step replaces what the field holds (focus, select all, insert).
//   The helper checks the element is still the one read (stale_target).
// - COWORK_COMPUTER_DRY_RUN=1: a click on a button, link or menu item whose
//   label deletes, buys or pays, or sends, posts or calls stops before it,
//   and says so (isRiskyControl, src/shared/voice-risky-actions.ts). Outside
//   a dry run such a click asks only when its category's "Ask before" switch
//   is on (deleting only, by default): the person's one yes (`confirmed`),
//   on the helper's confirm pill or out loud, whichever comes first.
// - The browser pane beside the chat (`app: "browser"`) reads as a table of
//   the same shape (its page's elements, through the in-app browser's page
//   reading), and its /act bodies run as the agent's browser steps.
// - COWORK_VOICE_RECORD_DIR (unpackaged runs only): each step the executor
//   takes is appended to steps.jsonl there, for evals/voice_agent.

import { AsyncLocalStorage } from 'async_hooks';
import * as path from 'path';
import { attentionEntry, createAttention } from './computer-attention';
import { BACKGROUND_WORDS, connectorFirst, createScreenGate, takesScreen } from './voice-background';
import { HUD_KINDS, nameWords as nameWordsList, widgetCommand, widgetInputLine, widgetIntent, widgetReopen, type HudEntry, type VoiceWidgetCanvas, type WidgetCard, type WidgetInput, type WidgetIntent } from './voice-widgets';
import type { DesktopRegistry } from './voice-desktops';
import { anchorsFrom, demonstration, personFilled, repeatDemonstration, type DemoStep } from './voice-teach';
import type { PageElement, PageSnapshot, StepRequest } from '../shared/browser-contract';
import { ComputerError } from '../shared/computer-contract';
import { aimOf, type AimOf } from '../shared/voice-aim';
import { ASK_BEFORE_DEFAULTS, asksBefore, isMessageBox, isRiskyControl, isTerminal, postsMessage, pressesOnce, riskCategory, type AskBefore } from '../shared/voice-risky-actions';
import type { ComputerOps } from './computer-bridge';
import { appNames, namesSameApp, NOT_ON_THIS_COMPUTER, resolveApp, type AppMatchOptions, type InstalledApp } from './computer-actions';
import { isBrowserApp, tabsSummary, type BrowserTabs } from './browser-tabs';
import type { ResultStore } from './computer-results';
import type { VoiceV2 } from './voice-v2';
import { fastCommand } from './voice-grammar';
import { executorCapabilities, helperCommands } from './voice-executor';
import { MAIN_KINDS, mainKind, type MainKindNav } from './voice-main-kinds';
import type { RuntimeAction } from './voice-runtime';
import { STORE_MOST, type VoiceStore } from './voice-store';
import { cardsFromStore, createCanvasModel } from './voice-canvas';
import { createMapReader, type MapLevel } from './computer-map-read';
import { createComputerApi } from './computer-api-run';
import { dragShare, type ApiCall } from '../shared/computer-api';
import { sameStableTitle } from '../shared/computer-map';
import { desktopLabel, desktopTarget, desktopsSummary, frontWindowId, isStandardWindow, lookTarget, ownWindowShows, pickWindow, runningApps, screenLayout, withOwnName, type DesktopAsk, type DisplayBounds, type HelperAnyWindow, type HelperDesktop, type HelperWindows, type ScreenLayout, type SeenDisplay, type SeenWindow } from './computer-screen';

export const MAX_VALUE_CHARS = 80;
export const MAX_LABEL_CHARS = 120;

/** One element of the helper's table (contract v1.1). */
export interface HelperItem {
  n: number;
  role: string;
  name?: string | null;
  value?: string | null;
  enabled?: boolean;
  focused?: boolean;
  secure?: boolean;
  layer?: string | null;
  dialog?: string | null;
  x: number;
  y: number;
  w?: number;
  h?: number;
  path?: string;
}

const clip = (text: unknown, max: number) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/** The browser pane's page, read and acted on the way the agent's browser steps are (browser-sessions.ts). */
export interface PaneDriver {
  page: (maxText: number) => Promise<PageSnapshot>;
  act: (request: StepRequest) => Promise<unknown>;
  // The page as a JPEG (its view only, no labels drawn), for a frame.
  screenshot?: (quality: number) => Promise<{ jpeg: Buffer; width: number; height: number }>;
}

/** Computer control, when its setting is on and the helper runs. */
export interface ComputerAccess {
  ops: ComputerOps;
  permissions: () => { accessibility: boolean; screen: boolean };
  /** Closes the confirm pill, if one is up (the person said yes or no out loud). */
  dismissConfirm: () => void;
}

/* Size for a captured frame: longest side at most `maxSide`, each side at
   least `minSide`, aspect kept. A frame so long and thin that both can't hold
   keeps the longest side within `maxSide`. */
export function frameSize(width: number, height: number, { maxSide = 768, minSide = 280 } = {}): { width: number; height: number } {
  if (!(width > 0 && height > 0)) return { width: 0, height: 0 };
  const longest = Math.max(width, height);
  const shortest = Math.min(width, height);
  let scale = Math.min(1, maxSide / longest);
  if (shortest * scale < minSide) scale = Math.min(maxSide / longest, minSide / shortest);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}


/** The browser pane's page, read and acted on the way the agent's browser steps are (browser-sessions.ts). */
export interface PaneDriver {
  page: (maxText: number) => Promise<PageSnapshot>;
  act: (request: StepRequest) => Promise<unknown>;
  // The page as a JPEG (its view only, no labels drawn), for a frame.
  screenshot?: (quality: number) => Promise<{ jpeg: Buffer; width: number; height: number }>;
}

/** Computer control, when its setting is on and the helper runs. */
export interface ComputerAccess {
  ops: ComputerOps;
  permissions: () => { accessibility: boolean; screen: boolean };
  /** Closes the confirm pill, if one is up (the person said yes or no out loud). */
  dismissConfirm: () => void;
}

export interface NavDeps {
  /** A helper ships for this OS (a Mac's or a PC's). The one question asked of the OS here. */
  supported: () => boolean;
  /** Null while Computer control is off (or the helper isn't there). */
  computer: () => ComputerAccess | null;
  /** Opens a System Settings privacy pane ("accessibility" | "screen"). */
  openPrivacy: (pane: 'accessibility' | 'screen') => Promise<void> | void;
  /** The permissions this OS asks for (ComputerPlatform.asks); a Mac's three when absent. On
      Windows, which asks for neither screen nor accessibility, the helper's permission_missing
      means an app running as administrator, and its own words say so. */
  asks?: readonly string[];
  // Encoded image bytes to a JPEG at `size`, base64 without a prefix (the browser pane's frame).
  downscale: (image: Buffer, size: (w: number, h: number) => { width: number; height: number }, quality: number) => Promise<{ base64: string; width: number; height: number }>;
  pane: () => PaneDriver | null;
  // Appends one line to the step recording, when recording is on (dev only).
  record: ((line: string) => Promise<void>) | null;
  appName: string;
  dryRun: boolean;
  now: () => number;
  /** The "Ask before" switches, from main's own store (never from an act's arguments), and their save. */
  askBefore?: () => AskBefore;
  /** Step-by-step voice is on (COWORK_VOICE_STEP_MODE): its spoken question about a send is the one confirmation. */
  voiceStepMode?: () => boolean;
  saveAskBefore?: (ask: AskBefore) => void;
  /** The installed apps (computer-actions.ts createAppCatalog), where the OS lists them. */
  apps?: { list: () => Promise<InstalledApp[]> } | null;
  /** How this OS matches app names (ComputerPlatform.appMatch); the shared ranking alone when absent. */
  appMatch?: AppMatchOptions;
  /** Appends a call start's timing to the recording folder (dev only), when it is set. */
  recordDev?: ((file: 'call-timing.jsonl' | 'voice-turns.jsonl' | 'voice-text.jsonl', line: string) => Promise<void>) | null;
  /** Dev only, for the voice test harness: whether the words said and heard may go to voice-text.jsonl (COWORK_VOICE_RECORD_TEXT=1). */
  recordText?: boolean;
  /** Dev builds, always: appends a line to this call's log (`file`, one per call, under the home's memory/voice_calls). */
  callLog?: ((file: string, line: string) => Promise<void>) | null;
  /** The displays, in global points (Electron's screen; ids are CoreGraphics'). */
  displays?: () => DisplayBounds[];
  /** This app's own focused window: its title, and a JPEG of it for look_at_screen asked about Cowork itself. */
  ownWindow?: () => { title: string; capture: () => Promise<{ jpeg: Buffer; width: number; height: number } | null> } | null;
  /** A browser's tabs (browser-tabs.ts on a Mac, browser-tabs-win32.ts on Windows), where the OS lists them. */
  tabs?: BrowserTabs | null;
  /** open_app (computer-actions.ts openApp): activates an installed app, or launches it; its sentence back. */
  openApp?: (name: string) => Promise<string>;
  /** The system clipboard's plain text (Electron's clipboard): copy, paste and "what I copied". Its text is never logged. */
  clipboard?: { readText: () => Promise<string>; writeText: (text: string) => Promise<void> } | null;
  /** The default web browser's name (Electron's app.getApplicationNameForProtocol), '' when unknown. */
  defaultBrowser?: () => string;
  /** What the call's computer tasks did lately, kept across calls (computer-results.ts), and whose they are. */
  results?: ResultStore | null;
  account?: () => string;
  /** Where the person was, for "go back" (createFocusHistory): app memory only, a sign-out forgets it. */
  focus?: FocusHistory | null;
  /** Voice computer control v2 (voice-v2.ts): runs the steps, each checked against the world first. */
  v2: VoiceV2;
  /** Cowork's floating widgets (voice-widgets.ts). */
  canvas?: VoiceWidgetCanvas | null;
  /** The system's own steps (voice-system.ts, app.ts): the volume and a screenshot, on a Mac or a PC. */
  system?: MainKindNav['system'];
  /** Where the mouse pointer is now, in the helper's screen points: "click there" clicks it. */
  cursor?: () => { x: number; y: number } | null;
  /** Desktops Cowork made (voice-desktops.ts): the only ones it may remove. */
  desktops?: DesktopRegistry | null;
  /** How long since the person last typed or moved the pointer (Electron's powerMonitor), for the background lane. */
  idleMs?: () => number;
  /** The OS (tests); process.platform by default. */
  platform?: NodeJS.Platform;
  /** The call's context store (voice-store.ts). */
  store?: VoiceStore | null;
  /** The action orb (voice-aim.ts): flies to a step's target before the step runs; resolves as it lands. */
  aim?: (aim: AimOf & { label: string }) => Promise<void>;
  /** How long a press waits for the screen to change before it clicks with the pointer, then says nothing changed
      (PRESS_VERIFY_MS in the app, with a voice flag on; 0 or absent: a press is not verified). */
  pressVerifyMs?: number;
  /** The steps ended: the orb shows how, then goes home into the widget orb. */
  aimEnd?: (how: 'done' | 'stuck' | 'stopped' | 'ask') => void;
  /** A stage the orb shows where it is, or beside the bear orb when it is home; 'clear' when the step came back. */
  aimStage?: (stage: 'think' | 'ask' | 'look' | 'clear') => void;
  /** "Show the orb while acting" (Settings › Computer control), kept by main; off by default. */
  showOrb?: () => boolean;
  saveShowOrb?: (on: boolean) => void;
  /** "Ask before Anton uses the screen" (Settings › Computer control), kept by main; off by default: Anton's desktop
      work (run_actions with `anton`) waits for a quiet moment and takes the screen without asking. */
  askAntonScreen?: () => boolean;
  saveAskAntonScreen?: (on: boolean) => void;
}

/** A place the person was: the app, its front window's title, a browser's shown tab, and its desktop's Space id (contract v1.8). */
export interface FocusPlace {
  app: string;
  window: string;
  tab?: { title: string; url: string };
  space?: number;
}
export const FOCUS_HISTORY_MAX = 10;

/** Whether two places are the same: the app, its window and its shown tab (by address, else title). */
export const samePlace = (a: FocusPlace, b: FocusPlace): boolean => a.app === b.app && a.window === b.window
  && (a.tab?.url || a.tab?.title || '') === (b.tab?.url || b.tab?.title || '');

/**
 * The places the person was, newest last (ENG-5770 overnight: "go back to
 * what I had before"). A place is noted only when the app in front changes
 * (bringToFront), never on a read, so a task's own reads don't fill it.
 */
export function createFocusHistory(most = FOCUS_HISTORY_MAX) {
  let places: FocusPlace[] = [];
  return {
    /** Where they are now: kept unless it is where they were last. */
    note(place: FocusPlace | null): void {
      if (!place?.app) return;
      const top = places.at(-1);
      if (top && samePlace(top, place)) return;
      places = [...places, place].slice(-most);
    },
    /** The last place that isn't `now`, taken off; null when there is none. */
    back(now: FocusPlace | null): FocusPlace | null {
      while (places.length) {
        const place = places.pop() as FocusPlace;
        if (!now || !samePlace(place, now)) return place;
      }
      return null;
    },
    all: (): FocusPlace[] => places.map((p) => ({ ...p })),
    clear(): void { places = []; },
  };
}
export type FocusHistory = ReturnType<typeof createFocusHistory>;

/** At most this many apps in voice_step's `apps` (running first). */
export const STEP_APPS_MAX = 40;

/** How long switch_app waits for the app it brought up to be in front, and how often it looks. */
export const FRONT_SETTLE_MS = 3_000;
export const FRONT_POLL_MS = 100;

export const needsAccessibility = (appName: string) => `I need permission to use other apps for you. Tell the person: open System Settings, then Privacy & Security, then Accessibility, turn on ${appName}, and ask again. I've opened that page for them.`;
export const needsScreen = (appName: string) => `I need permission to see the screen. Tell the person: open System Settings, then Privacy & Security, then Screen & System Audio Recording, turn on ${appName}, then quit and reopen it. I've opened that page for them.`;
/** A read while the person's stop is pending: the task ends. */
export const STOPPED = 'Stopped by the person.';
export const CONTROL_OFF = 'Computer control is off. Tell the person: turn it on in Settings, then Agent, then Computer control, and ask again.';

/** What the helper's permission_missing means on Windows: an app running as administrator. */
export const ELEVATED = "That app is running as administrator, so Cowork can't control it.";
const elevatedApp = (app: string) => (app ? `${clip(app, 60)} is running as administrator, so Cowork can't control it.` : ELEVATED);

/** Why a frame was held, in words: an administrator app in front, else a password field. */
export function heldMessage(held: unknown): string {
  return (held as { reason?: unknown } | null)?.reason === 'elevated'
    ? "The app in front is running as administrator, so I won't look at it."
    : "A password field is on screen, so I won't look at it.";
}

// A frame for a decision model (ARCHITECTURE.md section 5): JPEG, longest side <= 768.
export const FRAME_MAX_SIDE = 768;
export const FRAME_MIN_SIDE = 280;
export const FRAME_QUALITY = 60;
// How long the confirm pill waits for an answer in a voice call (people
// answer out loud more slowly than they click); running out is a no. The
// renderer may ask for 5 to 60 seconds.
export const CONFIRM_COUNTDOWN_S = 20;
const MIN_VOICE_COUNTDOWN_S = 5;
const MAX_VOICE_COUNTDOWN_S = 60;


// The page's roles as the helper names its own (so the server ranks a page
// as it ranks an app: it keeps unlabelled text roles).
const PANE_ROLES: Record<string, string> = {
  textbox: 'textfield', searchbox: 'searchfield', radio: 'radiobutton', option: 'menuitem', switch: 'checkbox',
};
// The page beside the chat has no tabs nor address bar of its own: the browser's chords (cmd+1, cmd+l) aren't its.
const PANE_KEYS: Record<string, string> = { return: 'Enter', escape: 'Escape', tab: 'Tab', down: 'ArrowDown', up: 'ArrowUp', space: ' ', pagedown: 'PageDown', pageup: 'PageUp' };

type ActAnswer = { ok?: boolean; error?: string; dryRun?: boolean; label?: string; ask?: string; target?: string; results?: unknown[]; notFront?: boolean; code?: string };
/** What `observe` answers: the observe answer as /decide takes it, its window's title, and how long the read took. */
export type ObserveAnswer = { observation?: Record<string, unknown>; window_title?: string; read_ms?: number; error?: string; stopped?: string };

/** The most common first place of the items: their window, as a title. */
function windowTitle(items: HelperItem[]): string {
  const counts = new Map<string, number>();
  for (const item of items) {
    const first = String(item.path || '').split(' > ')[0];
    if (first) counts.set(first, (counts.get(first) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/**
 * What is on the person's screen, for the voice operator, front to back. The
 * top-level fields are the true frontmost app and window, this app
 * included (`own`: then the app describes itself from its own state, and
 * `summary` is empty); `visible` the other windows the person can see; and
 * `displays` each display, the active one first.
 */
/** Where a scroll may land in `w`: its middle first, then four points around it. None without a window. */
export function scrollPoints(w: { x: number; y: number; width: number; height: number } | undefined): { x: number; y: number }[] {
  if (!w || !(w.width > 0) || !(w.height > 0)) return [];
  const at = (fx: number, fy: number) => ({ x: Math.round(w.x + w.width * fx), y: Math.round(w.y + w.height * fy) });
  return [at(0.5, 0.5), at(0.5, 0.3), at(0.5, 0.75), at(0.25, 0.5), at(0.75, 0.5)];
}

/** What a fast step's failure says to the person: what happened, never a guess ("the window changed"). */
export function fastFailure(failed: { error?: string; code?: string }): string {
  const what = `${failed.code ?? ''} ${failed.error ?? ''}`;
  if (/stopped/i.test(what)) return 'Stopped.';
  if (/self_target|Cowork (?:widget|window)/i.test(what)) return 'Cowork is in the way of that window.';
  if (/off_screen|not on any display/i.test(what)) return "That window isn't on a screen.";
  if (/harness_blocked/i.test(what)) return "That app isn't one I may use here.";
  if (/changed|stale|table/i.test(what)) return 'The window changed before I could act.';
  return "That didn't go through.";
}

export interface ScreenContext {
  app: string;
  own?: boolean;
  visible?: SeenWindow[];
  displays?: SeenDisplay[];
  window_title: string;
  focused: { role: string; label: string } | null;
  /** The first labelled controls and text, in screen order: role and label only, never a value. */
  summary: { role: string; label: string }[];
  url?: string;
  /** A browser in front whose tabs were read this session: its front window's tab titles (at most 15), and the one shown. */
  tabs?: { titles: string[]; active: string };
  /** The apps that run, wherever their windows are (another Space, full screen): names only, front first, at most 25. */
  running?: string[];
  /** With more than one desktop: each, the current one marked, with its windows ("Terminal: build"). */
  desktops?: { desktop: string; current: boolean; windows: { app: string; title: string }[] }[];
}
export const SCREEN_RUNNING_APPS = 25;
export const SCREEN_SUMMARY_ITEMS = 20;
const SCREEN_LABEL_CHARS = 80;
// A browser's address field: its value is the page's address.
const ADDRESS_FIELD = /\b(address|url|location)\b|search or (type|enter) (a )?(url|web address)/i;

/** The screen context from a helper element table: labels and roles, never a field's value but a browser's address. */
export function screenContext(app: string, items: HelperItem[]): ScreenContext {
  const focusedItem = items.find((i) => i.focused);
  const labelled = items.filter((i) => String(i.name || '').trim());
  const address = items.find((i) => !i.secure && ADDRESS_FIELD.test(String(i.name || '')) && /^(https?:\/\/|[\w-]+(\.[\w-]+)+(\/|$))/i.test(String(i.value || '').trim()));
  const url = address ? clip(String(address.value), 300) : '';
  return {
    app,
    window_title: windowTitle(items),
    focused: focusedItem ? { role: focusedItem.role, label: clip(String(focusedItem.name || ''), SCREEN_LABEL_CHARS) } : null,
    summary: labelled.slice(0, SCREEN_SUMMARY_ITEMS).map((i) => ({ role: i.role, label: clip(String(i.name), SCREEN_LABEL_CHARS) })),
    ...(url ? { url } : {}),
  };
}

/* The words for an /act result that failed. */
function actError(code: string): string {
  if (code === 'stale_target' || code === 'element_missing') return 'The window changed before I could act.';
  if (code === 'element_disabled') return "That control isn't available right now.";
  if (code === 'stopped') return 'Stopped by the person.';
  if (code === 'self_target') return "I won't act on this app's own window.";
  if (code === 'off_screen') return "That isn't on screen.";
  if (code === 'not_front') return "I couldn't bring the app to the front.";
  return "That didn't work.";
}

/** A table item as /decide reads it: name, value and place clipped, a secret field's value never. */
function sendable(item: HelperItem): HelperItem {
  return {
    ...item,
    name: clip(item.name, MAX_LABEL_CHARS),
    value: item.secure ? '' : clip(item.value, MAX_VALUE_CHARS),
    ...(item.path !== undefined ? { path: clip(item.path, MAX_LABEL_CHARS) } : {}),
  };
}

/** The page beside the chat as a table: its elements on screen, numbered from 1. */
export function paneTable(page: PageSnapshot): { items: HelperItem[]; ids: Map<number, PageElement> } {
  const ids = new Map<number, PageElement>();
  const items = (page.elements || []).filter((e) => !e.offscreen).map((e, i) => {
    ids.set(i + 1, e);
    return sendable({
      n: i + 1, role: PANE_ROLES[e.role] || e.role, name: e.name, value: e.value_hidden ? '' : e.value ?? '',
      enabled: !e.disabled, secure: e.value_hidden === true, x: 0, y: 0, path: clip(page.title, 60),
    });
  });
  return { items, ids };
}

/** How long a string in a dev text row may be, and how many fields a row keeps. */
export const DEV_TEXT_MAX = 2_000;
// The most of the clipboard a step reads or writes, and how long a copy key may take to land.
export const CLIPBOARD_MAX = 2_000;
const CLIPBOARD_WAIT_MS = 600;
// A terminal's output in the element table (contract v1.7: role "terminal", read only).
const isTerminalItem = (item: HelperItem | undefined): boolean => item?.role === 'terminal';
// Keys a call log row never keeps: what was typed, or could be.
const TYPED_KEYS = new Set(['value', 'values', 'typed', 'password', 'secret', 'inputs']);

/** A call log row (dev builds): devTextRow's, with what was typed left out. */
export function callLogRow(value: unknown, now: number): Record<string, unknown> | null {
  const row = devTextRow(value, now);
  if (!row) return null;
  for (const key of Object.keys(row)) if (TYPED_KEYS.has(key.toLowerCase())) row[key] = '[redacted]';
  return row;
}

// The words (3 letters or more) of a window title, or of what was said, to compare as words.
const plainTitleWords = (text: string): string[] => (String(text).toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).slice(0, 80);

/** The file a call's log goes to: its start time, safe as a file name. */
export const callLogFile = (now: number): string => `${new Date(now).toISOString().replace(/[:.]/g, '-')}.jsonl`;

/**
 * Where a call's log is written: `file` reduced to [A-Za-z0-9_-] plus
 * ".jsonl", resolved under `dir`, or null when it would land anywhere else.
 */
export function callLogPath(dir: string, file: string): string | null {
  const stem = String(file || '').replace(/\.jsonl$/i, '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  if (!stem) return null;
  const root = path.resolve(dir);
  const full = path.resolve(root, `${stem}.jsonl`);
  return path.dirname(full) === root ? full : null;
}
export const DEV_TEXT_FIELDS = 24;

/** A dev text row (the voice test harness): `event` and flat fields (strings cut to DEV_TEXT_MAX, finite numbers, flags, null), stamped `at`; null without an event. */
export function devTextRow(value: unknown, now: number): Record<string, unknown> | null {
  const given = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  if (typeof given.event !== 'string' || !given.event) return null;
  const row: Record<string, unknown> = { at: new Date(now).toISOString() };
  for (const [key, v] of Object.entries(given).slice(0, DEV_TEXT_FIELDS)) {
    if (key === 'at') continue;
    if (typeof v === 'string') row[key.slice(0, 40)] = v.slice(0, DEV_TEXT_MAX);
    else if (typeof v === 'number' && Number.isFinite(v)) row[key.slice(0, 40)] = v;
    else if (typeof v === 'boolean' || v === null) row[key.slice(0, 40)] = v;
  }
  return row;
}

/**
 * Whether Cowork's own window may show a secret, from what the renderer says
 * with a look: fail closed. Only an explicit `false` lets it be captured; a
 * missing, malformed or true value refuses.
 */
export function ownWindowMayShowSecret(said: unknown): boolean {
  return said !== false;
}

/** One navigation session: the table last read, so an /act body runs on what /decide saw. */
/**
 * A pointer step with no point of its own: the element it names (the read's items are at their centers), and a
 * scroll that names none goes in the window's main content (mainPanePoint: never its sidebar), never wherever the
 * pointer happens to rest (live eval: a scroll at the screen's corner moved nothing). A plain left click stays a press of the element.
 */
export function pointedAt(action: RuntimeAction, table: { items: Map<number, HelperItem> } | null, n: number | null): RuntimeAction {
  const t = action.target ?? {};
  if (action.kind === 'pointer.drag') return dragAWay(action, table, n);
  if (action.kind === 'pointer.scroll' && table && t.point && typeof t.point === 'object') {
    const p = t.point as { x?: unknown; y?: unknown };
    return typeof p.x === 'number' && typeof p.y === 'number' ? scrollSized(action, [...table.items.values()], { x: p.x, y: p.y }) : action;
  }
  if (!/^pointer\.(?:click|hover|move|scroll)$/.test(action.kind) || (t.point && typeof t.point === 'object')) return action;
  const a = action.args ?? {};
  if (action.kind === 'pointer.click' && (a.button ?? 'left') === 'left' && (a.count ?? 1) === 1) return action;
  const item = table && n !== null ? table.items.get(n) : undefined;
  const sized = (point: { x: number; y: number }) => (action.kind === 'pointer.scroll' && table ? scrollSized(action, [...table.items.values()], point) : action);
  if (item && Number.isFinite(item.x) && Number.isFinite(item.y)) { const point = { x: Math.round(item.x), y: Math.round(item.y) }; return { ...sized(point), target: { ...t, point } }; }
  if (action.kind !== 'pointer.scroll' || !table?.items.size) return action;
  // No pane named: the window's main content (mainPanePoint), never its sidebar.
  const point = mainPanePoint([...table.items.values()]);
  return point ? { ...sized(point), target: { ...t, point } } : action;
}

/* A drag that says a way and an amount, not where to ("make the sidebar a bit wider": the divider right by a bit):
   from the element's middle, by DRAG_SHARE of the pane it splits along that way. The pane: the smallest split group
   around the element, else the window's elements end to end. Any other drag is left as it is. */
const DRAG_WAYS = new Set(['left', 'right', 'up', 'down']);
export function dragAWay(action: RuntimeAction, table: { items: Map<number, HelperItem> } | null, n: number | null): RuntimeAction {
  const a = action.args ?? {};
  const way = String(a.direction ?? '');
  const item = table && n !== null ? table.items.get(n) : undefined;
  if (!DRAG_WAYS.has(way) || a.to !== undefined || !item || !Number.isFinite(item.x) || !Number.isFinite(item.y)) return action;
  const items = [...(table?.items.values() ?? [])].filter((i) => Number.isFinite(i.x) && Number.isFinite(i.y));
  const vertical = way === 'up' || way === 'down';
  const around = items.filter((i) => /^split ?group$/i.test(i.role) && i.n !== item.n && (i.w ?? 0) > 0 && (i.h ?? 0) > 0 && Math.abs(item.x - i.x) * 2 <= (i.w ?? 0) && Math.abs(item.y - i.y) * 2 <= (i.h ?? 0))
    .sort((p, q) => (p.w ?? 0) * (p.h ?? 0) - (q.w ?? 0) * (q.h ?? 0))[0];
  const lo = (i: HelperItem) => (vertical ? i.y - (i.h ?? 0) / 2 : i.x - (i.w ?? 0) / 2);
  const hi = (i: HelperItem) => (vertical ? i.y + (i.h ?? 0) / 2 : i.x + (i.w ?? 0) / 2);
  const span = around ? (vertical ? around.h ?? 0 : around.w ?? 0) : Math.max(...items.map(hi)) - Math.min(...items.map(lo));
  if (!(span > 0)) return action;
  const d = Math.round(dragShare(a.amount) * span) * (way === 'left' || way === 'up' ? -1 : 1);
  const from = { x: Math.round(item.x), y: Math.round(item.y) };
  const to = vertical ? { x: from.x, y: from.y + d } : { x: from.x + d, y: from.y };
  return { ...action, target: { ...(action.target ?? {}), point: from }, args: { ...a, from, to } };
}

/* A scroll's step from the pane it scrolls (the owner's 05:24 call: "you scrolled in the right place but too far"):
   a page is SCROLL_PAGE of the pane's visible height, so its last lines stay on screen as context and nothing is
   skipped; "a bit" is a third. The pane: the smallest scroll area, list or table under the point. With none, the
   executor's fixed step. */
export const SCROLL_PAGE = 0.8;
const SCROLL_PANES = /^(?:scrollarea|list|table|outline|grid|webarea|textarea|collection|browser)$/i;
export function scrollSized(action: RuntimeAction, items: HelperItem[], point: { x: number; y: number }): RuntimeAction {
  const a = action.args ?? {};
  if (typeof a.dy === 'number' || typeof a.dx === 'number') return action;
  const dir = String(a.direction ?? 'down');
  const pages = typeof a.amount === 'number' && a.amount > 0 ? a.amount : 1;
  const panes = items.filter((i) => SCROLL_PANES.test(i.role) && (i.w ?? 0) > 0 && (i.h ?? 0) >= 80
    && Math.abs(point.x - i.x) * 2 <= (i.w ?? 0) && Math.abs(point.y - i.y) * 2 <= (i.h ?? 0));
  const pane = panes.sort((p, q) => (p.w ?? 0) * (p.h ?? 0) - (q.w ?? 0) * (q.h ?? 0))[0];
  if (!pane) return action;
  const along = dir === 'left' || dir === 'right' ? (pane.w ?? 0) : (pane.h ?? 0);
  const px = Math.max(40, Math.round(Math.min(pages, 10) * SCROLL_PAGE * along));
  const signed = dir === 'up' || dir === 'left' ? -px : px;
  return { ...action, args: { ...a, ...(dir === 'left' || dir === 'right' ? { dx: signed, dy: 0 } : { dy: signed, dx: 0 }) } };
}

export function createComputerNav(deps: NavDeps) {
  type AppTable = { source: 'app'; app: string; frame_seq: number; table_id: string; items: Map<number, HelperItem> };
  type PaneTable = { source: 'pane'; table_id: string; items: Map<number, HelperItem>; ids: Map<number, PageElement> };
  let last: AppTable | PaneTable | null = null;
  let paneSeq = 0;
  const notHere = { error: NOT_ON_THIS_COMPUTER };
  const asks = deps.asks ?? ['screen', 'accessibility', 'microphone'];

  /* What a permission_missing means: on an OS that asks for the pane, open it and say how to
     allow it; elsewhere (Windows) the helper's own words: an app running as administrator. */
  async function missing(pane: 'accessibility' | 'screen', error?: unknown, quiet = false): Promise<string> {
    if (asks.includes(pane)) {
      if (!quiet) await deps.openPrivacy(pane);
      return pane === 'screen' ? needsScreen(deps.appName) : needsAccessibility(deps.appName);
    }
    const message = error instanceof ComputerError ? error.message : String((error as { message?: unknown } | undefined)?.message ?? '');
    return message && !/^\s*$/.test(message) ? clip(message, 160) : ELEVATED;
  }

  /* Computer control and Accessibility, or the words for what's missing. */
  async function ready(): Promise<{ computer: ComputerAccess } | { error: string }> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    if (!computer.permissions().accessibility) return { error: await missing('accessibility') };
    return { computer };
  }

  async function observePane(window: boolean): Promise<ObserveAnswer> {
    const pane = deps.pane();
    if (!pane) return { error: "The browser isn't open beside the chat." };
    const started = deps.now();
    if (window) {
      if (!pane.screenshot) return { error: "The browser isn't open beside the chat." };
      try {
        const page = await pane.screenshot(FRAME_QUALITY);
        const fit = (w: number, h: number) => frameSize(w, h, { maxSide: FRAME_MAX_SIDE, minSide: FRAME_MIN_SIDE });
        const shot = await deps.downscale(page.jpeg, fit, FRAME_QUALITY);
        return { observation: { frame: { seq: paneSeq, width: shot.width, height: shot.height, jpeg_b64: shot.base64 }, elements: null }, read_ms: deps.now() - started };
      } catch {
        return { error: "I couldn't capture the page." };
      }
    }
    let page: PageSnapshot;
    try { page = await pane.page(2000); } catch { return { error: "I couldn't read the page in the browser." }; }
    paneSeq += 1;
    const { items, ids } = paneTable(page);
    const table_id = `pane-${paneSeq}`;
    last = { source: 'pane', table_id, items: new Map(items.map((i) => [i.n, i])), ids };
    return {
      observation: { frame: { seq: paneSeq, jpeg_b64: null }, elements: { app: 'Browser', table_id, items } },
      window_title: page.title || page.url, read_ms: deps.now() - started,
    };
  }

  /**
   * The /observe answer for `app` ("" for the front app, "browser" for the
   * browser pane): its element table, or with `window` its window's frame
   * (`quiet`: without Screen Recording, say so but don't open System
   * Settings; the executor asks for frames on its own, mid-call).
   */
  /**
   * A read for the voice loop. It never clears a stop the person made (a
   * menu-bar Stop, a takeover, Esc twice): it reads with keep_stop and
   * answers STOPPED while one is pending. Only a task's first read (`fresh`)
   * clears one, as it came before the task.
   */
  async function observe(app = '', window = false, quiet = false, fresh = false, text = false): Promise<ObserveAnswer> {
    if (app.toLowerCase() === 'browser' || (window && last?.source === 'pane' && !app)) return observePane(window);
    const gate = await ready();
    if ('error' in gate) return gate;
    const started = deps.now();
    if (window) {
      if (!gate.computer.permissions().screen) {
        if (!quiet) await deps.openPrivacy('screen');
        return { error: needsScreen(deps.appName) };
      }
      const target = app || (last?.source === 'app' ? last.app : '');
      try {
        const answer = await gate.computer.ops.observe({ window: true, elements: false, max_edge: FRAME_MAX_SIDE, keep_stop: true, ...(target ? { target_app: target } : {}) });
        if (answer.stopped) return { error: STOPPED, stopped: String(answer.stopped) };
        const frame = answer.frame as { jpeg_b64?: string | null } | null | undefined;
        if (answer.frames_held) return { error: heldMessage(answer.frames_held) };
        if (!frame?.jpeg_b64) return { error: "I couldn't capture the window." };
        return { observation: answer, read_ms: deps.now() - started };
      } catch (error) {
        if (error instanceof ComputerError && error.code === 'permission_missing') return { error: await missing('screen', error, quiet) };
        return { error: "I couldn't capture the window." };
      }
    }
    let answer: Record<string, unknown>;
    try {
      // `text` (contract v1.5): what the windows say, for a task that reads.
      answer = await gate.computer.ops.observe({ frame: false, elements: true, ...(text ? { text: true } : {}), ...(fresh ? {} : { keep_stop: true }), ...(app ? { target_app: app } : {}) });
    } catch (error) {
      if (error instanceof ComputerError && error.code === 'permission_missing') return { error: await missing('accessibility', error) };
      return { error: "I couldn't read the app's window." };
    }
    if (!fresh && answer.stopped) return { error: STOPPED, stopped: String(answer.stopped) };
    const held = answer.frames_held as { reason?: string } | null | undefined;
    if (held?.reason === 'accessibility_off') return { error: await missing('accessibility') };
    const frame = answer.frame as { seq?: number } | null | undefined;
    const elements = answer.elements as { table_id?: string; app?: string; bundle?: string; blocked?: string; items?: HelperItem[] } | null | undefined;
    // Windows keeps a normal app from reading one that runs as administrator (contract v1.6).
    if (elements?.blocked === 'elevated') return { error: elevatedApp(String(elements.app || app)) };
    if (!frame || typeof frame.seq !== 'number' || !elements?.table_id) return { error: `${app || 'That app'} isn't open.` };
    // An app that isn't running reads as the frontmost one: that is not the app asked for.
    if (!namesSameApp(app, String(elements.app || ''), String(elements.bundle || ''))) {
      return { error: `${app} isn't open.` };
    }
    const items = (elements.items || []).map(sendable);
    const appName = String(elements.app || app);
    if (!items.length) return { error: `${appName} has no window open.` };
    last = { source: 'app', app: appName, frame_seq: frame.seq, table_id: elements.table_id, items: new Map(items.map((i) => [i.n, i])) };
    deps.v2.noteElements({ table_id: elements.table_id, items: items as unknown as Record<string, unknown>[] });
    return {
      observation: { ...answer, elements: { ...elements, items } },
      window_title: windowTitle(items), read_ms: deps.now() - started,
    };
  }

  /* A click on a button, link or menu item that deletes, buys or pays, or
     sends, posts or calls: stopped before in a dry run, whatever `ask` says;
     otherwise refused unless `confirmed` when its category asks (the "Ask
     before" switches, deleting only by default). */
  function guard(item: HelperItem, ask: AskBefore): ActAnswer | null {
    const label = clip(item.name, MAX_LABEL_CHARS);
    if (!isRiskyControl(item.role, label)) return null;
    if (deps.dryRun) return { dryRun: true, label };
    // A Reply sends what its composer holds: with none on screen, or an empty one, it only opens the reply box.
    const draft = last ? String([...last.items.values()].find((i) => i !== item && /textarea|webarea|textfield/i.test(i.role)
      && (i.focused || /message|reply|body|compose|chat|write/i.test(String(i.name ?? ''))) && String(i.value ?? '').trim())?.value ?? '') : undefined;
    // A bare Forward in a browser is its history, unless a message or a share dialog is in view.
    const items = last ? [...last.items.values()] : [];
    const where = last ? {
      browser: last.source === 'pane' || isBrowserApp(last.app),
      message: Boolean(item.dialog) || items.some((i) => (i.dialog && /share|forward|message|mail|send/i.test(i.dialog))
        || (/textarea|textfield|webarea/i.test(i.role) && /\b(?:message|body|compose|to|recipients?)\b/i.test(String(i.name ?? '')))),
    } : undefined;
    if (asksBefore(item.role, label, ask, draft, where) && !takeApproval(item, label) && !takeConfirmedCall()) return { ask: label, label };
    return null;
  }

  /* A key that posts the message box's text (Return in a chat app's box, cmd+Return in a mail app's): a send,
     like the Send button, whatever path sent the key. With "Sending, posting or calling" on it stops and asks
     about what the box shows; the yes is for that box, once. Never in a dry run. */
  function guardKey(command: Record<string, unknown>, ask: AskBefore, typedBefore = ''): ActAnswer | null {
    // Typed text with a newline in it is Return too.
    const typedReturn = (command.op === 'type' || command.op === 'el_type') && /\n/.test(String(command.text ?? ''));
    if ((command.op !== 'press' && !typedReturn) || !last || last.source !== 'app' || !ask.send) return null;
    const keys = typedReturn ? ['return'] : Array.isArray(command.keys) ? command.keys.map(String) : [];
    if (typedReturn) typedBefore += String(command.text).split(/\r?\n/)[0];
    const app = last.app;
    // Web mail in a browser is known by its window's title ("… – Gmail").
    const title = windowTitle([...last.items.values()]);
    // A terminal (the owner's 05:33 call): Return after text typed there runs it, or sends it to the program running
    // there. It has no message box to read, so what was typed is what this side typed, since the last Return.
    const focusedName = String([...last.items.values()].find((i) => i.focused)?.name ?? '');
    if (isTerminal(app, focusedName)) {
      const key = keys.map((k) => k.toLowerCase());
      if (key.length !== 1 || !['return', 'enter'].includes(key[0])) return null;
      const typed = typedBefore || (termTyped && termTyped.app === app && deps.now() - termTyped.at < TERM_TYPED_MS ? termTyped.text : '');
      if (!typed.trim()) return null;
      if (deps.dryRun) return { dryRun: true, label: 'terminal' };
      if (takeApproval({ n: -1 } as HelperItem, 'terminal') || takeConfirmedCall()) return null;
      return { ask: `Send "${clip(typed, 60)}" to the terminal`, label: 'terminal', target: 'terminal' };
    }
    // A newline typed into a chat app's message box posts it like Return (the review of #2127): what it sends is the
    // box's text and what this step types (a field step replaces the box's text). In a mail app it is a new line.
    if (typedReturn) {
      if (!postsMessage(app, ['return'], title)) return null;
      const into = typeof command.n === 'number' ? last.items.get(command.n) : [...last.items.values()].find((i) => i.focused);
      if (!into || !isMessageBox(app, into.role, String(into.name ?? ''), title)) return null;
      const text = `${command.op === 'el_type' ? '' : String(into.value ?? '')}${typedBefore}`;
      if (!text.trim()) return null;
      const label = clip(into.name, MAX_LABEL_CHARS) || into.role;
      if (deps.dryRun) return { dryRun: true, label };
      if (takeApproval(into, label) || takeConfirmedCall()) return null;
      return { ask: `Send "${clip(text, 60)}"`, label, target: `c${into.n}` };
    }
    if (!postsMessage(app, keys, title)) return null;
    const box = [...last.items.values()].find((i) => i.focused && isMessageBox(app, i.role, String(i.name ?? ''), title));
    if (!box || !String(box.value ?? '').trim()) return null;
    const label = clip(box.name, MAX_LABEL_CHARS) || box.role;
    if (deps.dryRun) return { dryRun: true, label };
    if (takeApproval(box, label) || takeConfirmedCall()) return null;
    return { ask: `Send "${clip(String(box.value), 60)}"`, label, target: `c${box.n}` };
  }

  /* What a run typed into a terminal since its last Return there (guardKey's "what would be sent"). */
  function noteTerminalTyping(commands: Record<string, unknown>[]): void {
    if (!last || last.source !== 'app') return;
    const focusedName = String([...last.items.values()].find((i) => i.focused)?.name ?? '');
    if (!isTerminal(last.app, focusedName)) return;
    for (const c of commands) {
      if (c.op === 'type' || c.op === 'el_type') {
        const text = String(c.text ?? '');
        const line = text.split(/\r?\n/).at(-1) ?? '';
        termTyped = { app: last.app, text: /\n/.test(text) ? line : `${termTyped?.app === last.app ? termTyped.text : ''}${text}`, at: deps.now() };
      }
      const keys = Array.isArray(c.keys) ? c.keys.map((k) => String(k).toLowerCase()) : [];
      if (c.op === 'press' && keys.length === 1 && ['return', 'enter'].includes(keys[0])) termTyped = null;
      if (c.op === 'press' && keys.join('+') === 'ctrl+c') termTyped = null;
    }
  }

  /* The person's yes, for one action only: the table, the item and its label
     main's own confirm asked about. It is made only by main's pill answering
     yes, or by a spoken yes reported while that very question is pending
     (confirm_spoken), and the click it allows uses it up. */
  // `spoken.at`: the element asked about (its role and middle), so a yes holds only for that one across reads.
  type Approval = { table_id: string; n: number; label: string; spoken?: { app: string; until: number; at?: { role: string; x: number; y: number } } };
  // How far an element's middle may move between the question and its press (a re-layout, a scroll of a few rows).
  const SPOKEN_NEAR_PX = 48;
  // What this side typed into a terminal since its last Return there: a Return now would send it.
  const TERM_TYPED_MS = 10 * 60_000;
  let termTyped: { app: string; text: string; at: number } | null = null;
  let pendingAsk: (Approval & { until: number }) | null = null;
  let approval: Approval | null = null;
  function takeApproval(item: HelperItem, label: string): boolean {
    // A spoken step's yes holds across the reads between the question and the press (each step reads the window
    // again): the same Send control by its label, in the same app, while it lasts.
    const at = approval?.spoken?.at;
    const near = !at || (item.role === at.role && Math.abs(item.x - at.x) <= SPOKEN_NEAR_PX && Math.abs(item.y - at.y) <= SPOKEN_NEAR_PX);
    const ok = !!approval && !!last && approval.label === label && (approval.spoken
      ? deps.now() <= approval.spoken.until && last.source === 'app' && last.app === approval.spoken.app && near
      : approval.table_id === last.table_id && approval.n === item.n);
    if (ok) approval = null;
    return ok;
  }

  /* The step loop's computer-api call run confirmed (api_call with `confirmed`: the person's spoken yes to that very
     call, after its grace): main's guard lets that call's one guarded press or key through, once (the review of #2127:
     a confirmed send or delete was held again forever). Step mode only. The pass lives in the call's own async
     context, so nothing else running meanwhile (Anton's lane, a step the window sends) can use it up; and only a
     call that was asked about (api_ask, or main's own ask for it) within ASKED_CALL_MS can run confirmed, so no
     `confirmed` from the window alone turns a question off. */
  const confirmedPass = new AsyncLocalStorage<{ left: number }>();
  function takeConfirmedCall(): boolean {
    const pass = confirmedPass.getStore();
    if (!pass || pass.left < 1) return false;
    pass.left -= 1;
    return true;
  }
  const ASKED_CALL_MS = 180_000;
  const askedCalls = new Map<string, number>();
  const callKey = (call: ApiCall): string => `${call.tool}\u0000${JSON.stringify(call.args ?? {})}`;
  function noteAskedCall(call: ApiCall): { ok: true } {
    for (const [key, until] of askedCalls) if (until < deps.now()) askedCalls.delete(key);
    askedCalls.set(callKey(call), deps.now() + ASKED_CALL_MS);
    while (askedCalls.size > 8) askedCalls.delete(askedCalls.keys().next().value as string);
    return { ok: true };
  }
  function takeAskedCall(call: ApiCall): boolean {
    const key = callKey(call);
    const until = askedCalls.get(key);
    askedCalls.delete(key);
    return until !== undefined && until >= deps.now();
  }

  /* Step-by-step voice asks about a send out loud, once ("Send 'see you at 3' to Dana?"), and the person's
     spoken yes is the only confirmation (the owner: "yes should be enough"): the question is main's, for the one
     Send control of the table it names, with no pill; confirm_spoken turns the yes into the approval its press
     uses up. Only with step mode on, only for a send control, and only for a minute. Typed and other paths keep
     the pill (confirm). */
  const VOICE_ASK_MS = 60_000;
  function askSpoken(target: string): { ok: boolean } {
    if (!deps.voiceStepMode?.()) return { ok: false };
    // A terminal's Return (guardKey): the question is about what was typed there, in that app.
    if (target === 'terminal' && last?.source === 'app') {
      pendingAsk = { table_id: last.table_id, n: -1, label: 'terminal', until: deps.now() + VOICE_ASK_MS, spoken: { app: last.app, until: deps.now() + VOICE_ASK_MS * 2 } };
      approval = null;
      return { ok: true };
    }
    const n = /^c(\d+)$/.exec(target)?.[1];
    const item = last?.source === 'app' && n ? last.items.get(Number(n)) : undefined;
    if (!item || !last || last.source !== 'app' || (riskCategory(item.role, clip(item.name, MAX_LABEL_CHARS)) !== 'send' && !isMessageBox(last.app, item.role, String(item.name ?? ''), windowTitle([...last.items.values()])))) return { ok: false };
    pendingAsk = { table_id: last.table_id, n: item.n, label: clip(item.name, MAX_LABEL_CHARS), until: deps.now() + VOICE_ASK_MS, spoken: { app: last.app, until: deps.now() + VOICE_ASK_MS * 2, at: { role: item.role, x: item.x, y: item.y } } };
    approval = null;
    return { ok: true };
  }

  /** A spoken yes to the question main's confirm asked (the pill closed as the person answered out loud). */
  function confirmSpoken(): { ok: boolean } {
    if (!pendingAsk || deps.now() > pendingAsk.until) { pendingAsk = null; return { ok: false }; }
    const { until: _until, ...asked } = pendingAsk;
    approval = asked;
    pendingAsk = null;
    return { ok: true };
  }

  /* The table item a command acts on: by number, or a click by the smallest box holding it. */
  function itemFor(command: Record<string, unknown>): HelperItem | undefined {
    if (!last) return undefined;
    if (typeof command.n === 'number') return last.items.get(command.n);
    if (command.op === 'click' && typeof command.x === 'number' && typeof command.y === 'number') {
      const { x, y } = command as { x: number; y: number };
      const hits = [...last.items.values()].filter((i) => (i.w ?? 0) > 0 && (i.h ?? 0) > 0
        && Math.abs(x - i.x) * 2 <= (i.w ?? 0) && Math.abs(y - i.y) * 2 <= (i.h ?? 0));
      return hits.sort((a, b) => (a.w ?? 0) * (a.h ?? 0) - (b.w ?? 0) * (b.h ?? 0))[0];
    }
    return undefined;
  }

  async function actPane(commands: Record<string, unknown>[], ids: Map<number, PageElement>, label: string): Promise<ActAnswer> {
    const pane = deps.pane();
    if (!pane) return { error: "The browser isn't open beside the chat." };
    for (const command of commands) {
      const element = typeof command.n === 'number' ? ids.get(command.n)?.id : undefined;
      let step: StepRequest['step'];
      if (command.op === 'press') {
        const keys = (command.keys as unknown[] | undefined) || [];
        const key = keys.length === 1 ? PANE_KEYS[String(keys[0])] : undefined;
        if (!key) return { error: "That step wasn't one I can take." };
        step = { action: 'press', key };
      } else if (command.op === 'scroll') {
        step = { action: 'scroll', direction: Number(command.dy) < 0 ? 'up' : 'down', amount: 600 };
      } else if (element === undefined) {
        return { error: 'The page changed before I could act.' };
      } else if (command.op === 'el_press') {
        step = { action: 'click', target: { element }, button: 'left', clicks: 1 };
      } else if (command.op === 'el_type') {
        step = { action: 'type', element, text: String(command.text ?? ''), clear: true, submit: false };
      } else {
        return { error: "That step wasn't one I can take." };
      }
      try {
        await pane.act({ step, coords: 'page', includePage: false });
      } catch {
        return { error: "That didn't work in the browser.", label };
      }
    }
    return { ok: true, label };
  }

  /**
   * Runs an /act body (as /decide answered it, its typed text filled in) on
   * the table last read: a risky press stops in a dry run and asks unless
   * `confirmed` when its category asks (`ask`). A typing step replaces what
   * the field holds.
   */
  async function actBody(body: unknown): Promise<ActAnswer> {
    const ask = askBefore();
    const given = (body && typeof body === 'object' ? body : {}) as { frame_seq?: unknown; table_id?: unknown; commands?: unknown };
    if (!last || given.table_id !== last.table_id) return { error: 'The window changed before I could act.' };
    const asked = Array.isArray(given.commands) ? given.commands.filter((c): c is Record<string, unknown> => !!c && typeof c === 'object') : [];
    if (!asked.length) return { error: "That step wasn't one I can take." };
    let label = '';
    let typedHere = '';
    for (const command of asked) {
      if ((command.op === 'el_type' || command.op === 'type') && typeof command.text !== 'string') return { error: 'There was nothing to type.' };
      const item = itemFor(command);
      const presses = command.op === 'el_press' || command.op === 'click';
      // A press on nothing in the table could be anything: never run it unchecked.
      if (!item && presses) return { error: 'The window changed before I could act.' };
      const keyStop = guardKey(command, ask, typedHere);
      if (command.op === 'el_type' || command.op === 'type') typedHere += String(command.text);
      if (keyStop) return keyStop;
      if (!item) continue;
      label ||= clip(item.name, MAX_LABEL_CHARS) || item.role;
      if (presses) {
        const stop = guard(item, ask);
        if (stop) return stop;
      }
    }
    if (!label) label = String((asked[0].keys as unknown[] | undefined)?.join('+') ?? '');
    // The page's own typing step clears the field first.
    if (last.source === 'pane') return actPane(asked, last.ids, label);
    // Replaces what the field holds: focus, select all, then insert. A terminal's output (read only,
    // contract v1.7) takes keystrokes at its prompt instead, with nothing selected or cleared.
    const commands = asked.flatMap((c) => {
      if (isTerminalItem(itemFor(c))) {
        if (c.op === 'el_type') return [{ op: 'type', text: c.text }];
        if (c.op === 'el_focus') return [];
      }
      return c.op === 'el_type' && typeof c.n === 'number' ? [{ op: 'el_focus', n: c.n }, { op: 'press', keys: ['cmd', 'a'] }, c] : [c];
    });
    if (!commands.length) return { ok: true, label, results: [] };
    const gate = await ready();
    if ('error' in gate) return gate;
    try {
      // v2 (ENG-5836): each command checked against the world first, typing in chunks, a stop within a tick.
      const answer = await deps.v2.act({ ...given, commands });
      const results = (answer.results as { ok?: boolean; error?: string }[] | undefined) ?? [];
      const failed = results.find((r) => !r.ok);
      if (failed || results.length !== commands.length) {
        const code = String(failed?.error || '');
        const why = String((failed as { message?: unknown } | undefined)?.message || '');
        // What the helper (or v2's check) really said, and what was in front: the log shows why a step failed.
        const v2 = (answer as { v2?: { why?: unknown; front_app?: unknown; front_window?: unknown } }).v2;
        traceMain('act_failed', { code, ...(why ? { why: why.slice(0, 160) } : {}), ...(v2 ? { v2_why: String(v2.why ?? '').slice(0, 160), front_app: String(v2.front_app ?? '').slice(0, 60), front_window: v2.front_window ?? null } : {}) });
        // The helper names the app it couldn't bring up: "I couldn't bring Slack to the front."
        if (code === 'not_front') {
          const said = String((failed as { message?: unknown }).message || '');
          return { error: /^I couldn't bring .{1,80} to the front\.$/.test(said) ? said : actError(code), label, results, notFront: true };
        }
        if (code === 'permission_missing') return { error: await missing('accessibility', failed), label, results };
        // The real reason, said plainly, when the code alone says nothing ("That didn't work.").
        return { error: why && !/^(?:stale_target|stopped)$/.test(code) ? `${actError(code).replace(/\.$/, '')}: ${why}.` : actError(code), label, results, ...(code ? { code } : {}) };
      }
      noteTerminalTyping(commands);
      return { ok: true, label, results };
    } catch (error) {
      if (error instanceof ComputerError && error.code === 'permission_missing') return { error: await missing('accessibility', error), label };
      if (error instanceof ComputerError && error.code === 'bad_command') return { error: "That step wasn't one I can take.", label };
      return { error: "That didn't work.", label };
    }
  }

  /* The clipboard, for a step (owner live test: "copy the work email from the terminal", "paste it
     into the email field"). read: its text, as data for the next step; write: set it; copy: a
     field's text from the table (never a secret's), else the selection by the copy key, then read;
     paste: the paste key into a field (focused first) or the terminal, or wherever the keyboard is.
     The text never goes to a log. */
  async function clipboard(input: { op: 'read' | 'write' | 'copy' | 'paste'; text?: string; n?: number }): Promise<Record<string, unknown>> {
    return clipboardOp(input).catch(() => ({ error: "I couldn't use the clipboard." }));
  }
  async function clipboardOp(input: { op: 'read' | 'write' | 'copy' | 'paste'; text?: string; n?: number }): Promise<Record<string, unknown>> {
    const board = deps.clipboard;
    if (!board) return { error: "I can't use the clipboard here." };
    const read = async () => String((await board.readText()) ?? '').slice(0, CLIPBOARD_MAX);
    if (input.op === 'read') return { text: await read() };
    if (input.op === 'write') {
      if (typeof input.text !== 'string' || !input.text) return { error: 'There was nothing to copy.' };
      await board.writeText(input.text.slice(0, CLIPBOARD_MAX));
      return { ok: true, chars: Math.min(input.text.length, CLIPBOARD_MAX) };
    }
    const item = typeof input.n === 'number' && last ? last.items.get(input.n) : undefined;
    if (typeof input.n === 'number' && !item) return { error: 'The window changed before I could act.' };
    if (input.op === 'copy' && item && !isTerminalItem(item)) {
      if (item.secure) return { error: "I won't copy a password field." };
      const value = String(item.value ?? '');
      if (!value) return { error: 'That field is empty.' };
      await board.writeText(value.slice(0, CLIPBOARD_MAX));
      return { ok: true, chars: Math.min(value.length, CLIPBOARD_MAX) };
    }
    if (!last) return { error: 'The window changed before I could act.' };
    const key = input.op === 'copy' ? 'c' : 'v';
    const before = input.op === 'copy' ? await read() : '';
    if (input.op === 'copy') await board.writeText('');
    const done = await actBody({
      frame_seq: last.source === 'app' ? last.frame_seq : undefined, table_id: last.table_id,
      commands: [...(item && input.op === 'paste' && !isTerminalItem(item) ? [{ op: 'el_focus', n: item.n }] : []), { op: 'press', keys: ['cmd', key] }],
    });
    if ('error' in done && done.error) {
      if (input.op === 'copy') await board.writeText(before);
      return { error: done.error };
    }
    if (input.op === 'paste') return { ok: true };
    // The copy key lands a moment later: wait for it, else the clipboard is as it was.
    const until = deps.now() + CLIPBOARD_WAIT_MS;
    let got = await read();
    while (!got && deps.now() < until) {
      await new Promise((r) => { setTimeout(r, 25); });
      got = await read();
    }
    if (!got) {
      await board.writeText(before);
      return { error: 'Nothing was selected to copy.' };
    }
    return { ok: true, chars: got.length };
  }

  /* The confirm pill for a risky step, beside the control when it has one:
     resolves with the person's answer there. A timeout or Esc is a no; with
     no pill to show (no widget), `shown` is false and the spoken yes alone decides. */
  async function confirm(summary: string, target = '', countdownS = CONFIRM_COUNTDOWN_S): Promise<{ approved: boolean; reason: string; shown: boolean }> {
    const computer = deps.supported() ? deps.computer() : null;
    if (!computer) return { approved: false, reason: 'no_widget', shown: false };
    const n = /^c(\d+)$/.exec(target)?.[1];
    const asked = last && n ? last.items.get(Number(n)) : undefined;
    const item = last?.source === 'app' ? asked : undefined;
    const at = item && last?.source === 'app' ? { x: item.x, y: item.y, frame_seq: last.frame_seq } : null;
    const countdown = Math.round(Math.min(MAX_VOICE_COUNTDOWN_S, Math.max(MIN_VOICE_COUNTDOWN_S, countdownS)));
    // What this question is about, for one approval: an item in the table, or a terminal's Return (guardKey's target
    // 'terminal', what was typed there: held by its app across the reads before the key, as askSpoken holds it);
    // none otherwise.
    const until = deps.now() + (countdown + 5) * 1000;
    pendingAsk = asked && last ? { table_id: last.table_id, n: asked.n, label: clip(asked.name, MAX_LABEL_CHARS), until }
      : target === 'terminal' && last?.source === 'app' ? { table_id: last.table_id, n: -1, label: 'terminal', until, spoken: { app: last.app, until: until + VOICE_ASK_MS } }
        : null;
    approval = null;
    try {
      const answer = await computer.ops.confirm({
        id: `voice-${deps.now().toString(36)}`, summary: clip(summary, 200) || 'Go ahead?', detail: '', target: at, countdown_s: countdown,
      });
      const reason = String(answer.reason || '');
      if (answer.approved === true && pendingAsk) {
        const { until: _until, ...yes } = pendingAsk;
        approval = yes;
      }
      // Closed for a spoken answer, or never shown: confirm_spoken may still approve this one question.
      if (answer.approved === true || (reason !== 'cancel' && reason !== 'no_widget')) pendingAsk = null;
      return { approved: answer.approved === true, reason, shown: reason !== 'no_widget' };
    } catch {
      return { approved: false, reason: 'no_widget', shown: false };
    }
  }

  /** Closes the pill: the person answered out loud. */
  function dismissConfirm(): { ok: boolean } {
    deps.computer()?.dismissConfirm();
    return { ok: true };
  }

  /** Appends one step to the recording (evals/voice_agent step set), when recording is on. */
  async function record(step: unknown): Promise<{ ok?: boolean; error?: string }> {
    if (!deps.record) return { error: 'Recording is off.' };
    try {
      await deps.record(`${JSON.stringify(step)}\n`);
      return { ok: true };
    } catch {
      return { error: "I couldn't write the recording." };
    }
  }

  /* The helper's window list as the person sees it, or null (an older helper, or it failed). */
  async function layoutOf(computer: ComputerAccess): Promise<{ read: HelperWindows; raw: HelperWindows; layout: ScreenLayout } | null> {
    try {
      const raw = await computer.ops.windows() as unknown as HelperWindows;
      if (!Array.isArray(raw?.windows)) return null;
      const read = withOwnName(raw, deps.appName);
      return { read, raw, layout: screenLayout(read, deps.displays?.() ?? []) };
    } catch {
      return null;
    }
  }

  /* The voice operator's view of the screen, as the person sees it: the
     frontmost app and window, this app included, read as elements only;
     the other visible windows; the displays. No prompt for a missing
     permission (it runs at every request, unasked). For describing only:
     acting never targets this app (skip_own). */
  /* A browser in front, its tabs already read once this session (so this asks
     for no permission): its front window's titles. Never waited on long. */
  async function screenTabs(app: string): Promise<ScreenContext['tabs'] | null> {
    if (!deps.tabs || !deps.tabs.handles(app) || !deps.tabs.allowed(app)) return null;
    const answer = await Promise.race([deps.tabs.list(app), new Promise<null>((r) => { setTimeout(() => r(null), 600); })]);
    return answer && 'tabs' in answer && answer.tabs.length ? tabsSummary(answer.tabs) : null;
  }

  /**
   * A browser's tabs (`op` "list"), or a switch to one ("switch", window
   * and tab 1-based): Chrome, Edge, Brave, Arc and Safari on a Mac; Chrome,
   * Edge, Brave, Firefox and the like on Windows (their tab strips).
   */
  async function tabs(app: string, op: string, window = 0, tab = 0): Promise<Record<string, unknown>> {
    if (!deps.supported()) return notHere;
    if (!deps.tabs || !deps.tabs.handles(app)) return { error: `I can't list ${app || 'that app'}'s tabs.` };
    if (op === 'switch') return deps.tabs.switchTo(app, window, tab);
    return deps.tabs.list(app);
  }

  async function screen(): Promise<{ screen?: ScreenContext; error?: string }> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    const seen = await layoutOf(computer);
    // What runs, wherever it is ("what's open"): names only, this app never.
    const running = runningApps(seen?.raw).slice(0, SCREEN_RUNNING_APPS);
    // Every desktop and what is on it ("Terminal is on Desktop 2"), with more than one.
    const desktops = desktopsSummary(seen?.raw);
    const around = seen ? { visible: seen.layout.visible, displays: seen.layout.displays, ...(running.length ? { running } : {}), ...(desktops.length ? { desktops } : {}) } : {};
    const front = seen?.layout.front ?? null;
    // This app is in front: it describes itself from its own state.
    if (front?.own) {
      return { screen: { app: deps.appName, own: true, window_title: deps.ownWindow?.()?.title || front.title, focused: null, summary: [], ...around } };
    }
    // Without Accessibility, no controls: the window list alone still says what is where.
    if (!computer.permissions().accessibility) {
      return front ? { screen: { app: front.app, window_title: front.title, focused: null, summary: [], ...around } } : { error: 'Accessibility is off.' };
    }
    try {
      const answer = await computer.ops.observe({ frame: false, elements: true, keep_stop: true, ...(front?.app ? { target_app: front.app } : {}) });
      const elements = answer.elements as { app?: string; items?: HelperItem[] } | null | undefined;
      const app = String(elements?.app || front?.app || '');
      // An older helper (no window list): its frontmost may be this app.
      if (!seen && app === deps.appName) return { screen: { app, own: true, window_title: deps.ownWindow?.()?.title || '', focused: null, summary: [] } };
      if (!elements?.items?.length) {
        return front ? { screen: { app: front.app, window_title: front.title, focused: null, summary: [], ...around } } : { error: 'No app has a window open.' };
      }
      const context = screenContext(app, elements.items.map(sendable));
      const tabs = await screenTabs(app);
      return { screen: { ...context, window_title: context.window_title || front?.title || '', ...around, ...(tabs ? { tabs } : {}) } };
    } catch {
      return front ? { screen: { app: front.app, window_title: front.title, focused: null, summary: [], ...around } } : { error: "I couldn't read the screen." };
    }
  }

  /* look_at_screen: a window as a JPEG (longest side at most 1024), with
     its app; password fields hold it. By default the frontmost window on
     the active display that isn't this app's; `display` picks another
     display, `app` another app, and this app's own name its own window. */
  /* This app, by an exact name: its own (MindsHub Cowork, or Cowork), or
     the name its own windows carry (a dev build's Electron). Not "Cowork Notes". */
  function isOwnApp(name: string, read?: HelperWindows | null): boolean {
    const wanted = name.trim().toLowerCase();
    const own = new Set([deps.appName, deps.appName.replace(/^MindsHub\s+/i, '')].map((n) => n.toLowerCase()));
    // The process's own name too (a dev build's Electron).
    for (const w of read?.windows || []) if (w.own) own.add(w.app.toLowerCase());
    if (read?.frontmost?.own) own.add(read.frontmost.app.toLowerCase());
    return own.has(wanted);
  }

  async function look(ask: { display?: number; app?: string; ownSensitive?: boolean } = {}): Promise<{ image?: string; width?: number; height?: number; app?: string; display?: number | null; active_display?: boolean; displays?: number; error?: string }> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    const seen = await layoutOf(computer);
    if (ask.app && isOwnApp(ask.app, seen?.raw)) {
      // This app's own window, captured by itself: only while it shows, and
      // never while it may show a secret (Settings, a revealed key). The app
      // says so with each look; anything but a plain "no" refuses.
      if (ownWindowMayShowSecret(ask.ownSensitive)) return { error: `I won't capture ${deps.appName} while Settings is open.` };
      if (!seen || !ownWindowShows(seen.read, deps.displays?.() ?? [])) return { error: `${deps.appName} isn't visible on screen.` };
      const own = deps.ownWindow?.();
      const shot = own ? await own.capture().catch(() => null) : null;
      if (!shot) return { error: `I can't see ${deps.appName}'s window right now.` };
      const fitted = await deps.downscale(shot.jpeg, (w, h) => frameSize(w, h, { maxSide: 1024, minSide: 1 }), FRAME_QUALITY);
      return { image: fitted.base64, width: fitted.width, height: fitted.height, app: deps.appName };
    }
    if (!computer.permissions().screen) {
      await deps.openPrivacy('screen');
      return { error: needsScreen(deps.appName) };
    }
    const displays = deps.displays?.() ?? [];
    const aim = seen ? lookTarget(seen.read, displays, ask) : { app: ask.app || '', display: null, active: true };
    const target = aim.app;
    // Which screen it is, when there are several.
    const where = displays.length > 1 ? { display: aim.display, active_display: aim.active, displays: displays.length } : {};
    if (seen && !target) {
      if (ask.app) return { error: "That app isn't visible on screen." };
      return { error: ask.display !== undefined ? 'No other app has a window on that display.' : 'No other app has a window open.' };
    }
    try {
      const answer = await computer.ops.observe({ window: true, elements: false, keep_stop: true, max_edge: 1024, ...(target ? { target_app: target } : { skip_own: true }) });
      if (answer.frames_held) return { error: heldMessage(answer.frames_held) };
      const frame = answer.frame as { jpeg_b64?: string | null; width?: number; height?: number } | null | undefined;
      if (!frame?.jpeg_b64) return { error: "I couldn't capture the window." };
      const front = answer.frontmost as { app?: string } | null | undefined;
      return { image: frame.jpeg_b64, width: frame.width, height: frame.height, app: target || String(front?.app || ''), ...where };
    } catch (error) {
      if (error instanceof ComputerError && error.code === 'permission_missing') return { error: await missing('screen', error) };
      return { error: "I couldn't capture the window." };
    }
  }

  /* The window in front as the person sees it, for the simple decider's planning model (the owner's simple-mode call:
     "send a screenshot of the window along so it sees what we see"): that app's window alone, its longest side at most
     1024, as JPEG. Only with Screen Recording already on (never a prompt for it), never this app's own window, and
     held while a password field shows. Never logged or kept. */
  async function windowShot(app = ''): Promise<{ image?: string; width?: number; height?: number; error?: string }> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    if (!computer.permissions().screen) return { error: needsScreen(deps.appName) };
    if (app && isOwnApp(app, (await layoutOf(computer))?.raw)) return { error: 'not this app' };
    try {
      const answer = await computer.ops.observe({ window: true, elements: false, keep_stop: true, max_edge: 1024, ...(app ? { target_app: app } : { skip_own: true }) });
      if (answer.frames_held) return { error: heldMessage(answer.frames_held) };
      const frame = answer.frame as { jpeg_b64?: string | null; width?: number; height?: number } | null | undefined;
      if (!frame?.jpeg_b64) return { error: "I couldn't capture the window." };
      return { image: frame.jpeg_b64, width: frame.width, height: frame.height };
    } catch {
      return { error: "I couldn't capture the window." };
    }
  }

  /** The installed apps' names, for the operator to pick from (no Computer control needed).
      With `running`, the apps with a window come first (the one in front first), by the
      names open_app uses, then the installed ones; this app never, `most` at most:
      voice_step's `apps`, the apps switch_app can go to. */
  async function apps({ running = false, most = 300 }: { running?: boolean; most?: number } = {}): Promise<{ apps: string[] } | { error: string }> {
    if (!deps.apps) return notHere;
    let installed: InstalledApp[];
    try { installed = await deps.apps.list(); } catch { return { apps: [] }; }
    const names = appNames(installed);
    if (!running) return { apps: names.slice(0, most) };
    const computer = deps.supported() ? deps.computer() : null;
    const seen = computer ? await layoutOf(computer) : null;
    // The front app, those on screen, then those running elsewhere (another Space, full screen).
    const open = runningApps(seen?.raw).map((app) => {
      const found = resolveApp(app, installed, deps.appMatch);
      return 'app' in found ? found.app.name : app;
    });
    const out: string[] = [];
    const taken = new Set<string>();
    for (const name of [...open, ...names]) {
      const key = String(name || '').trim().toLowerCase();
      if (!key || taken.has(key) || (deps.appName && key === deps.appName.toLowerCase())) continue;
      taken.add(key);
      out.push(String(name).trim().slice(0, MAX_LABEL_CHARS));
      if (out.length >= most) break;
    }
    return { apps: out };
  }

  /** The one installed app a name means ("clock", "Zoom", "zoom.us"), its bundle id with it. */
  async function resolve(name: string): Promise<ReturnType<typeof resolveApp> | { error: string }> {
    if (!deps.apps) return notHere;
    try { return resolveApp(name, await deps.apps.list(), deps.appMatch); } catch { return { none: true }; }
  }

  /* "The browser" (ENG-5770 owner retest): the one in front or nearest the
     front, else one that runs, else the default one, as an installed app. */
  async function browser(): Promise<ReturnType<typeof resolveApp> | { error: string }> {
    const computer = deps.supported() ? deps.computer() : null;
    const seen = computer ? await layoutOf(computer) : null;
    const named = [
      seen?.layout.front?.app,
      ...(seen?.layout.visible ?? []).map((w) => w.app),
      ...(seen?.read.windows ?? []).map((w) => w.app),
      // The one used last on any desktop (owner retest: "go to my browser"): focus history, then every desktop's windows, front first.
      ...(deps.focus?.all() ?? []).reverse().map((p) => p.app),
      ...(seen?.raw.everywhere ?? []).filter((w) => !w.own).map((w) => w.app),
    ].find((app): app is string => typeof app === 'string' && isBrowserApp(app));
    const pick = named || String(deps.defaultBrowser?.() || '').replace(/\.app$/i, '');
    if (!pick) return { none: true };
    const found = await resolve(pick);
    // No app list here: the name as the windows give it.
    return 'error' in found ? { app: { name: pick, bundle: '' } } : found;
  }

  /* Where the person is now, for the focus history: the front app that isn't
     this one, its window's title, and a browser's shown tab when its tabs
     may be read (so reading asks for nothing), listed once. */
  async function placeNow(computer: ComputerAccess): Promise<FocusPlace | null> {
    const seen = await layoutOf(computer);
    const front = seen?.layout.front;
    if (!front || front.own || !front.app) return null;
    const shown = await shownTab(front.app);
    const space = currentDesktop(seen?.raw)?.id;
    return { app: front.app, window: front.title || '', ...(shown ? { tab: shown } : {}), ...(typeof space === 'number' ? { space } : {}) };
  }
  /* Where the person is, noted before an app opens over it (open_app, whoever asked):
     "go back" after the operator's open_app knew nowhere (ENG-5770 overnight, S7). */
  async function notePlace(): Promise<void> {
    if (!deps.supported() || !deps.focus) return;
    const computer = deps.computer();
    if (computer) deps.focus.note(await placeNow(computer));
  }
  async function shownTab(app: string): Promise<{ title: string; url: string } | null> {
    if (!deps.tabs || !deps.tabs.handles(app) || !deps.tabs.allowed(app)) return null;
    const answer = await Promise.race([deps.tabs.list(app), new Promise<null>((r) => { setTimeout(() => r(null), 600); })]).catch(() => null);
    const tab = answer && 'tabs' in answer ? answer.tabs.find((t) => t.window === 1 && t.active) : null;
    return tab ? { title: tab.title, url: tab.url } : null;
  }

  /* "Go back to what I had before": the last place in the focus history that
     isn't where the person is, brought back: its app to the front, then a
     browser's tab by its address (or title). Where they are goes on the
     history first (bringToFront notes it), so asking again goes back again.
     `take`: only taken off the history, for a running task to go to at its
     next step (it brings the app up itself, never in the middle of a step). */
  async function focusBack({ take = false }: { take?: boolean } = {}): Promise<{ app: string; window: string; tab?: string } | { error: string; not_front?: true }> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    if (!deps.focus) return { error: "I don't know where you were before." };
    const now = await placeNow(computer);
    const place = deps.focus.back(now);
    if (!place) return { error: "I don't know where you were before." };
    if (take) return { app: place.app, window: place.window, ...(place.tab ? { tab: place.tab.title } : {}) };
    // On another desktop: back to it first (the app may have windows on this one too).
    if (place.space && now?.space && place.space !== now.space) await moveDesktop(computer, { op: 'switch', space: place.space });
    const went = await bringToFront(place.app);
    if ('error' in went) return went;
    let tab: string | undefined;
    if (place.tab && deps.tabs?.handles(place.app) && deps.tabs.allowed(place.app)) {
      const listed = await deps.tabs.list(place.app).catch(() => null);
      const tabs = listed && 'tabs' in listed ? listed.tabs : [];
      const found = tabs.find((t) => t.url === place.tab?.url) || tabs.find((t) => t.title === place.tab?.title);
      if (found && !found.active) {
        const switched = await deps.tabs.switchTo(place.app, found.window, found.tab).catch(() => null);
        if (switched && 'ok' in switched) tab = found.title;
      } else if (found) tab = found.title;
    }
    return { app: went.app.name, window: place.window, ...(tab ? { tab } : {}) };
  }

  /* switch_app (ENG-5770 owner retest): `name` matched as open_app matches
     it, brought to the front (activated, else launched: `open -a` on a Mac
     also moves to its Space), then waited for until the window list has it
     in front. {app} once it is; {error, not_front} when it never came. */
  async function bringToFront(name: string, { settleMs = FRONT_SETTLE_MS, pollMs = FRONT_POLL_MS, words = '' } = {}): Promise<{ app: { name: string; bundle: string }; desktop?: string } | { error: string; not_front?: true }> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    const found = await resolve(name);
    if ('error' in found) return found;
    if ('none' in found) return { error: `I couldn't find an app called ${name} on this computer.` };
    if ('ambiguous' in found) return { error: `More than one app matches ${name}: ${found.ambiguous.join(', ')}.` };
    // In front: the helper's front app, or the topmost window on screen being the app's.
    /* In front means one of its windows is on the desktop in view too: an app activated while its window stays on
       another Space shows its menu bar here and nothing else (the owner's 17:18 call: "Chrome's up", still elsewhere). */
    const inFront = async () => {
      const seen = await layoutOf(computer);
      const everywhere = seen?.raw.everywhere;
      if (everywhere?.length && !everywhere.some((w) => w.on_screen && namesSameApp(found.app.name, w.app, found.app.bundle))) return false;
      const front = seen?.layout.front;
      if (front && !front.own && namesSameApp(found.app.name, front.app, found.app.bundle)) return true;
      const top = seen?.read.windows.find((w) => !w.own);
      return !!top && seen?.read.windows[0] === top && namesSameApp(found.app.name, top.app, found.app.bundle);
    };
    const started = deps.now();
    const waitFront = async () => {
      const until = deps.now() + settleMs;
      let ok = await inFront();
      while (!ok && deps.now() < until) {
        await new Promise((r) => { setTimeout(r, pollMs); });
        ok = await inFront();
      }
      return ok;
    };
    // The window meant (owner retest: "bring up my terminal… and stay there"): the one the request
    // names, else where the person was last, else the app's front one, on whatever desktop it is,
    // raised and focused, then confirmed in front. It stays: nothing switches back after.
    // In front already: its real window on the desktop in view, before anything is raised.
    const wasFront = await inFront();
    const raised = await goToWindow(name, words, { raise: true });
    if (raised.went === true) {
      const ok = await waitFront();
      traceMain('bring_to_front', { app: found.app.name, raised: true, ok, ms: deps.now() - started });
      // Which desktop it came from, for the line ("Chrome's up, from desktop 4").
      return ok ? { ...found, ...(typeof raised.desktop === 'string' && !raised.desktop.toLowerCase().startsWith(found.app.name.toLowerCase()) ? { desktop: raised.desktop } : {}) } : { error: `${found.app.name} didn't come to the front.`, not_front: true };
    }
    // The go-to said why it couldn't get there: that, never an open that activates it again and claims nothing, and
    // never "already in front" (the owner's 04:35 call: go_to_window ok:false, then already:true and "Chrome's up"):
    // the go-to activated the app, which is not its window up.
    if (typeof raised.error === 'string' && raised.error) {
      traceMain('bring_to_front', { app: found.app.name, ok: false, ms: deps.now() - started });
      return { error: raised.error, not_front: true };
    }
    if (wasFront || await inFront()) {
      traceMain('bring_to_front', { app: found.app.name, already: true, ms: deps.now() - started });
      return found;
    }
    // Where they were, for "go back".
    deps.focus?.note(await placeNow(computer));
    const said = deps.openApp ? await deps.openApp(found.app.name).catch(() => '') : '';
    if (!deps.openApp || /^I couldn't find|^More than one app|didn't open/.test(said)) return { error: said || `${found.app.name} didn't open.`, not_front: true };
    const ok = await waitFront();
    traceMain('bring_to_front', { app: found.app.name, opened: true, ok, ms: deps.now() - started });
    return ok ? found : { error: `${found.app.name} didn't come to the front.`, not_front: true };
  }

  /* The person's desktops (Mission Control Spaces, contract v1.8; ENG-5822
     owner retest: "not capable of switching between desktops"). A Mac's
     helper moves; a PC's has no desktop op yet (Windows' virtual desktops
     can only be told apart, not switched to, by a documented call). */
  async function moveDesktop(computer: ComputerAccess, input: Parameters<ComputerAccess['ops']['desktop']>[0]): Promise<Record<string, unknown>> {
    try {
      return await computer.ops.desktop(input);
    } catch (error) {
      return { ok: false, error: error instanceof ComputerError && error.code === 'bad_command' ? 'unsupported' : 'failed' };
    }
  }
  const NO_DESKTOPS = "I can only move between desktops on a Mac.";
  /* ENG-5836 v1.12: a desktop made for a task, recorded as Cowork's; only such a desktop removed.
     On a PC the new desktop has no id: it's removed only while it's the one shown (just made). */
  let pcMade = false;
  async function makeDesktop(group = ''): Promise<Record<string, unknown>> {
    const computer = deps.computer();
    if (!computer || !deps.desktops) return { error: "I can't make desktops here." };
    const made = await moveDesktop(computer, { op: 'create' });
    if (made.ok !== true) return { error: made.error === 'unsupported' ? 'This version of the helper cannot do that yet.' : "I couldn't make a new desktop." };
    if (typeof made.space === 'number') deps.desktops.add(made.space, group || undefined);
    else pcMade = true;
    traceMain('desktop_create', { ok: true, via: made.via ?? null, ms: made.ms ?? null });
    return { ok: true, space: made.space ?? null };
  }
  async function removeDesktop(space?: number, group = ''): Promise<Record<string, unknown>> {
    const computer = deps.computer();
    const reg = deps.desktops;
    if (!computer || !reg) return { error: "I can't remove desktops here." };
    if (onPc()) {
      if (!pcMade) return { error: 'I only remove a desktop I made.' };
      const gone = await moveDesktop(computer, { op: 'remove', current: true });
      if (gone.ok === true) pcMade = false;
      return gone.ok === true ? { ok: true } : { error: "I couldn't remove that desktop." };
    }
    const target = space ?? (group ? reg.forGroup(group)?.space : reg.list().at(-1)?.space);
    // Never the person's own desktop: only one this registry holds.
    if (typeof target !== 'number' || !reg.owns(target)) return { error: 'I only remove a desktop I made.' };
    const gone = await moveDesktop(computer, { op: 'remove', space: target });
    if (gone.ok === true || gone.error === 'no_such_desktop') reg.forget(target);
    if (gone.ok === true) return { ok: true, space: target };
    return { error: gone.error === 'shown' ? "That desktop is the one you're on: go to another first." : "I couldn't remove that desktop." };
  }
  const currentDesktop = (read: HelperWindows | undefined) => read?.desktops?.list.find((d) => d.number === read.desktops?.current);
  // By the Space's id when the helper gives one: numbers move as macOS rearranges Spaces by recent use.
  const switchTo = (d: HelperDesktop) => ({ op: 'switch' as const, to: d.number, ...(typeof d.id === 'number' ? { space: d.id } : {}) });
  const windowsOn = (read: HelperWindows | undefined, number: number) => [...new Set((read?.everywhere ?? [])
    .filter((w) => w.desktop === number && !w.own && w.app).map((w) => (w.title ? `${w.app}: ${w.title.slice(0, 80)}` : w.app)))].slice(0, 6);

  /* To a desktop: "Desktop N" (`index`), the next or previous (`step`), or
     "my other desktop"; `scan` goes through every desktop on this display,
     reads what is in front on each, and comes back. Where the person was is
     noted first, so "go back" returns across desktops. */
  async function desktop(ask: DesktopAsk & { scan?: boolean }): Promise<Record<string, unknown>> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    const seen = await layoutOf(computer);
    const list = seen?.raw.desktops?.list ?? [];
    if (!seen || !list.length) return { error: NO_DESKTOPS };
    if (ask.scan) return scanDesktops(computer, seen.raw);
    const target = desktopTarget(seen.raw, ask);
    if (!target) return { error: list.length < 2 ? 'There is only one desktop.' : "There's no such desktop." };
    deps.focus?.note(await placeNow(computer));
    const went = await moveDesktop(computer, switchTo(target));
    const label = desktopLabel(target, seen.raw);
    if (went.error === 'unsupported') return { error: NO_DESKTOPS };
    if (went.ok !== true) return { error: `I couldn't switch to ${label}.` };
    const after = await layoutOf(computer);
    traceMain('desktop', { to: label, space: target.id ?? null, via: went.via ?? null, ms: went.ms ?? null, front: after?.layout.front?.app ?? '' });
    return { desktop: label, ms: went.ms, via: went.via, front: after?.layout.front?.app ?? '', windows: windowsOn(after?.raw, target.number) };
  }

  /* "Scan my desktops": each desktop on this display in turn (timed), its
     windows and the first lines of the one in front (read only: no typing,
     no clicking), then back to where the person was. */
  async function scanDesktops(computer: ComputerAccess, read: HelperWindows): Promise<Record<string, unknown>> {
    const list = read.desktops?.list ?? [];
    const start = list.find((d) => d.number === read.desktops?.current);
    if (!start) return { error: NO_DESKTOPS };
    const out: Record<string, unknown>[] = [];
    for (const d of list.filter((x) => x.display === start.display)) {
      const began = deps.now();
      if (d !== start) {
        const went = await moveDesktop(computer, switchTo(d));
        if (went.error === 'unsupported') return { error: NO_DESKTOPS };
        if (went.ok !== true) { out.push({ desktop: desktopLabel(d, read), reached: false }); continue; }
      }
      const here = await layoutOf(computer);
      const front = here?.layout.front;
      let lines: string[] = [];
      if (front && !front.own && front.app && computer.permissions().accessibility) {
        // A read only (keep_stop: a pending stop stays): what the window in front says, its last lines.
        const answer = await computer.ops.observe({ frame: false, elements: true, text: true, keep_stop: true, target_app: front.app }).catch(() => null);
        const elements = answer?.elements as { app?: string; bundle?: string; text?: { lines?: { text?: string }[] } } | null | undefined;
        if (elements && namesSameApp(front.app, String(elements.app || ''), String(elements.bundle || ''))) {
          lines = (elements.text?.lines ?? []).map((l) => String(l?.text || '').trim()).filter(Boolean).slice(-3).map((l) => l.slice(0, 120));
        }
      }
      out.push({ desktop: desktopLabel(d, read), current: d === start, ms: deps.now() - began, front: front && !front.own ? `${front.app}${front.title ? `: ${front.title.slice(0, 80)}` : ''}` : '', windows: windowsOn(here?.raw ?? read, d.number), lines });
    }
    const began = deps.now();
    const back = await moveDesktop(computer, switchTo(start));
    traceMain('scan', { desktops: out.length, ms: out.map((d) => d.ms ?? null), back: back.ok === true, back_ms: deps.now() - began });
    return { desktops: out, back: back.ok === true, back_ms: deps.now() - began };
  }

  /* The window of `name` a request means, when it is on another desktop
     (pickWindow: its title's words, "my other desktop", "Desktop 2", where
     the person was last): there, raised and in front. {went: false} when
     the one meant is on this desktop (or minimised): the usual read or
     bring-up goes on as before. */
  /* The honest line for a go-to that didn't end with the window in front, by the helper's reason. */
  const goToFailure = (reason: string, app: string, label: string): string => {
    // A full-screen app's Space is labelled by the app ("Google Chrome, full screen").
    if (label.toLowerCase().startsWith(app.toLowerCase())) label = 'its own full-screen desktop';
    if (reason === 'desktop_keys_off') return `${app} is on ${label}, and the desktop shortcuts are off in System Settings, so I can't switch there.`;
    if (reason === 'other_display') return `${app} is on ${label}, on another display, and switching to an app's desktop is off in System Settings.`;
    if (reason === 'not_on_its_desktop' || reason === 'desktop_did_not_change') return `${app} is on ${label}, and I couldn't switch there.`;
    if (reason === 'app_not_in_front' || reason === 'window_not_focused') return `I went to ${label}, but I couldn't bring ${app}'s window to the front.`;
    if (reason === 'harness_blocked') return `I can't bring up ${app} right now.`;
    return `I couldn't bring up ${app} on ${label}.`;
  };
  // The window a bring-up raised last: where the person is looking, for the reads that follow.
  let shown: { app: string; id: number } | null = null;
  async function goToWindow(name: string, words: string, { raise = false }: { raise?: boolean } = {}): Promise<Record<string, unknown>> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    const found = await resolve(name);
    if ('error' in found) return found;
    if (!('app' in found)) return { went: false };
    const seen = await layoutOf(computer);
    const current = seen?.raw.desktops?.current ?? null;
    if (!seen || current === null) { traceMain('go_to_window', { app: found.app.name, raise, went: false, why: seen ? 'no_desktop' : 'no_read' }); return { went: false }; }
    const windows = (seen.raw.everywhere ?? []).filter((w) => namesSameApp(found.app.name, w.app, found.app.bundle));
    const last = deps.focus?.all().reverse().find((p) => namesSameApp(found.app.name, p.app, found.app.bundle));
    const recent = last?.window ?? '';
    // Its desktop: two windows with the same title are told apart by where the person was.
    const recentDesktop = (seen.raw.desktops?.list ?? []).find((d) => d.id === last?.space)?.number ?? null;
    const index = Number(/\bdesktop\s+(\d)\b/i.exec(words)?.[1] || 0);
    const named = index ? desktopTarget(seen.raw, { index }) : null;
    // The person is looking at the app (in front, or the window the call just brought up): a read
    // stays on it (owner retest: "go to my browser, then I give instructions"), unless the words name a desktop.
    // In front means the active app's window on top: the topmost window alone (the layout's front) can be another
    // app's while the active app's window sits behind it (R2-03 live: Slack active, Chrome's window topmost).
    const active = seen.read.frontmost;
    const front = seen.layout.front && (!active || active.own || seen.layout.front.own || namesSameApp(active.app, seen.layout.front.app, '')) ? seen.layout.front
      : active ? { app: active.app, title: '', own: active.own, display: null } : null;
    // The app's window in front that no person uses (untitled and parked off the displays, or untitled and smaller
    // than a window), while the app has a real titled one, is not the app being looked at: the go-to goes on to its
    // real window, never "already in front" (the owner-calls Chrome case).
    const shownOn = deps.displays?.() ?? [];
    // The topmost window of all (a helper window too small for the on-screen list can hold the focus), else the list's.
    const topAny = (seen.raw.everywhere ?? []).find((w) => w.on_screen && !w.own);
    const frontWin: HelperAnyWindow | null = topAny && namesSameApp(found.app.name, topAny.app, found.app.bundle) ? topAny
      : seen.read.windows?.[0] ? { id: -1, desktop: current, on_screen: true, ...seen.read.windows[0] } : null;
    const blankFront = !!front && !!frontWin && !frontWin.own && namesSameApp(found.app.name, frontWin.app, found.app.bundle) && !String(frontWin.title ?? '').trim()
      && !isStandardWindow(frontWin, shownOn)
      && windows.some((w) => String(w.title ?? '').trim() && isStandardWindow(w, shownOn));
    const looking = !blankFront && ((front && !front.own && namesSameApp(found.app.name, front.app, found.app.bundle))
      // The window brought up counts only while nothing else came in front since (the person may have clicked away).
      || (shown && (!front || front.own || namesSameApp(found.app.name, front.app, found.app.bundle)) && namesSameApp(found.app.name, shown.app, '') && windows.some((w) => w.id === shown?.id && w.desktop === current)));
    const target = pickWindow(windows, { words, recent, recentDesktop, current, desktop: named?.number ?? null, displays: shownOn });
    // …and a bring-up of the app in front changes nothing, unless the words name another window.
    // The app's own name is not a window's title ("open Google Chrome" names no "Google …" window), and only the part
    // of what was said that names the app picks its window: "…and go to calendar" is the next step's, in the window in
    // front (the owner's 16:34 call: "open Google Chrome and go to calendar" with Chrome in front tried another desktop).
    const own = new Set(plainTitleWords(`${name} ${found.app.name}`));
    const clauses = String(words).split(/[,;]|\.\s|\b(?:and|then)\b/i);
    const naming = clauses.filter((c) => plainTitleWords(c).some((w) => own.has(w)));
    const said = new Set(plainTitleWords((naming.length ? naming : clauses).join(' ')).filter((w) => !own.has(w)));
    const saysWindow = !!target && plainTitleWords(target.title).some((w) => said.has(w));
    if (looking && !index && !saysWindow && !/\b(?:other|another|next|previous)\s+desktop\b/i.test(words)) {
      traceMain('go_to_window', { app: found.app.name, raise, went: false, why: 'looking', front_untitled: !!frontWin && !String(frontWin.title ?? '').trim(), front_w: frontWin?.width ?? null, front_h: frontWin?.height ?? null, front_x: frontWin?.x ?? null, front_listed: !!topAny && topAny === frontWin, app_windows: windows.length });
      return { went: false, looking: true };
    }
    // A read goes only to another desktop's window. A bring-up (`raise`) also raises one on this
    // desktop that isn't the topmost window: the app's other window, or the app behind another.
    const top = (seen.raw.everywhere ?? []).find((w) => w.on_screen && !w.own);
    const here = target?.desktop === current;
    // Topmost but not active (another app active, its window behind: R2-03 live) still needs the raise.
    const topAndActive = top?.id === target?.id && (!active || active.own || namesSameApp(found.app.name, active.app, found.app.bundle));
    if (!target || target.desktop === null || (here && (!raise || topAndActive))) {
      // Why nothing moved, for the call log (plain values only): the owner-calls go-to that "was already" in front.
      traceMain('go_to_window', { app: found.app.name, raise, went: false, why: !target ? 'no_window' : target.desktop === null ? 'minimized' : !raise ? 'here' : 'top', window_id: target?.id ?? null, top_id: top?.id ?? null, top_app: top?.app ?? null, app_windows: windows.length });
      return { went: false };
    }
    const there = (seen.raw.desktops?.list ?? []).find((d) => d.number === target.desktop) as HelperDesktop;
    deps.focus?.note(await placeNow(computer));
    let went = await moveDesktop(computer, { op: 'window', id: target.id, title: target.title });
    /* An older helper that only activates (no `path` in its answer) and left the window on its Space (the owner's
       17:18 call): the window's desktop by the desktop keys, then the window raised there, then checked. The helper
       now does it all itself: activation, the keys, the raise, and the check (SpaceRoute, GoToCheck). */
    if (went.ok !== true && went.error !== 'unsupported' && !Array.isArray(went.path) && there && !here) {
      const switched = await moveDesktop(computer, switchTo(there));
      if (switched.ok === true) {
        const again = await moveDesktop(computer, { op: 'window', id: target.id, title: target.title });
        const after = await layoutOf(computer);
        const shows = (after?.raw.everywhere ?? []).some((w) => w.id === target.id && w.on_screen);
        went = { ...again, from: went.from ?? switched.from, from_space: went.from_space ?? switched.from_space, to: there.number, to_space: there.id, via: `keys+${String(again.via ?? 'raise')}`, ok: shows };
      }
    }
    if (went.ok === true && raise) shown = { app: found.app.name, id: target.id };
    const label = desktopLabel(there, seen.raw);
    // What was known, what was chosen, the way taken and what the check saw (never a window's contents).
    const all = seen.raw.everywhere ?? [];
    traceMain('go_to_window', { app: found.app.name, window: target.title, window_id: target.id, raise, from: went.from ?? null, from_space: went.from_space ?? null, to: went.to ?? null, to_space: went.to_space ?? null, via: went.via ?? null, ok: went.ok === true, raised: went.raised ?? null, ms: went.ms ?? null, error: went.error ?? null,
      // A call log row keeps plain values only: the inventory and the path as short text.
      inventory: `desktops=${(seen.raw.desktops?.list ?? []).length} current=${current} windows=${all.length} app_windows=${windows.length} on=${[...new Set(windows.map((w) => w.desktop ?? 'min'))].join(',')} switch_on_activate=${seen.raw.desktops?.switch_on_activate ?? '?'} keys=${seen.raw.desktops?.keys ? `${seen.raw.desktops.keys.arrows ? 'arrows' : 'no-arrows'}${(seen.raw.desktops.keys.desktop_n ?? []).map((n) => `,ctrl+${n}`).join('')}` : '?'}`,
      target_desktop: target.desktop, path: Array.isArray(went.path) ? went.path.map(String).join(' > ') : null, verified: went.ok === true, reason: went.reason ?? null, focused_is_window: went.focused_is_window ?? null });
    if (went.error === 'unsupported') return { went: false };
    if (went.ok !== true) return { error: goToFailure(String(went.reason ?? went.error ?? ''), found.app.name, label) };
    return { went: true, app: found.app.name, window: target.title, desktop: desktopLabel(there, seen.raw), from: went.from, from_space: went.from_space, to: went.to, ms: went.ms, via: went.via };
  }

  /* ENG-5836 (contract v1.10): a window of an app moved, sized, tiled, minimized, restored, closed or
     raised; the window the words name (pickWindow), else the app's front one. {ok, app, window, op} or {error}. */
  async function windowStep(name: string, words: string, step: { op: string; x?: number; y?: number; width?: number; height?: number; side?: string }): Promise<Record<string, unknown>> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    // No app named ("minimize this"): the app in front, never this one.
    if (!name.trim()) {
      const now = (await layoutOf(computer))?.layout.front;
      if (!now?.app || now.own) return { error: `${deps.appName} is in front: say which app.` };
      name = now.app;
    }
    const found = await resolve(name);
    if ('error' in found) return found;
    if (!('app' in found)) return { error: `${name} has no window open.` };
    const seen = await layoutOf(computer);
    // A PC lists no `everywhere` (no desktops): its windows, each with its handle (v1.10), on the one desktop.
    const pool: HelperAnyWindow[] = seen?.raw.everywhere ?? (seen?.raw.windows ?? []).filter((w) => typeof w.id === 'number')
      .map((w) => ({ id: w.id as number, pid: w.pid, app: w.app, title: w.title, own: w.own, on_screen: true, desktop: 1 }));
    const windows = pool.filter((w) => namesSameApp(found.app.name, w.app, found.app.bundle));
    // No window named ("minimize it"): the app's window in front, not merely its first in the list.
    const front = seen?.layout.front;
    const inFront = !words.trim() && front?.title && !front.own && namesSameApp(found.app.name, front.app, found.app.bundle) ? front.title : '';
    const target = pickWindow(windows, { words, current: seen?.raw.desktops?.current ?? null, ...(inFront ? { recent: inFront } : {}) });
    if (!target) return { error: `${found.app.name} has no window open.` };
    const answer = await computer.ops.windowStep({ ...step, id: target.id, title: target.title }).catch((e: unknown) => ({ ok: false, error: e instanceof ComputerError ? e.code : 'failed' }));
    traceMain('window_step', { app: found.app.name, window_id: target.id, op: step.op, ok: answer.ok === true, error: answer.error ?? null });
    if (answer.ok === true) return { ok: true, app: found.app.name, window: target.title, op: step.op };
    if (answer.error === 'bad_command' && !('op' in answer)) return { error: 'This version of the helper cannot do that yet.' };
    if (answer.error === 'not_settable') return { error: `${found.app.name} doesn't let its window be changed that way.` };
    return { error: `I couldn't change ${found.app.name}'s window.` };
  }

  /* A window moved to desktop N the way a person does it on a Mac (the owner: "can you make drag work"): the
     helper holds it by its title bar, changes the desktop with the Mission Control keys, lets go, and checks
     which desktop it ended on. Only a window on this desktop, never Cowork's own; a PC has no such step. */
  async function carryWindow(name: string, words: string, to: number): Promise<Record<string, unknown>> {
    if (!deps.supported()) return notHere;
    if (onPc()) return { error: "I can't move a window to another desktop on a PC; Task View (Win+Tab) lets you drag it there." };
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    if (!name.trim()) {
      const now = (await layoutOf(computer))?.layout.front;
      if (!now?.app || now.own) return { error: `${deps.appName} is in front: say which app.` };
      name = now.app;
    }
    const found = await resolve(name);
    if ('error' in found) return found;
    if (!('app' in found)) return { error: `${name} has no window open.` };
    const seen = await layoutOf(computer);
    const list = seen?.raw.desktops?.list ?? [];
    const target = list.find((d) => d.number === to);
    if (!target) return { error: list.length ? `There's no desktop ${to}.` : NO_DESKTOPS };
    const here = seen?.raw.desktops?.current ?? null;
    const windows = (seen?.raw.everywhere ?? []).filter((w) => namesSameApp(found.app.name, w.app, found.app.bundle) && !w.own && (here === null || w.desktop === here));
    const front = seen?.layout.front;
    const inFront = !words.trim() && front?.title && !front.own && namesSameApp(found.app.name, front.app, found.app.bundle) ? front.title : '';
    const win = pickWindow(windows, { words, current: here, ...(inFront ? { recent: inFront } : {}) });
    if (!win) return { error: `${found.app.name} has no window on this desktop.` };
    const went = await moveDesktop(computer, { op: 'carry', id: win.id, title: win.title, to, ...(typeof target.id === 'number' ? { space: target.id } : {}) });
    traceMain('window_carry', { app: found.app.name, window_id: win.id, to, ok: went.ok === true, via: went.via ?? null, error: went.error ?? null, ms: went.ms ?? null });
    if (went.ok === true) return { ok: true, app: found.app.name, window: win.title, desktop: to, via: went.via, on: went.on };
    if (went.error === 'unsupported') return { error: 'This version of the helper cannot carry a window to another desktop yet.' };
    const why: Record<string, string> = {
      no_shortcut: 'the desktop keys are off in System Settings › Keyboard › Shortcuts › Mission Control',
      no_title_bar: "I couldn't find a free spot on its title bar to hold it by",
      desktop_did_not_change: "the desktop didn't change while I held it",
      window_did_not_move: 'it stayed where it was when I let go',
      not_on_this_desktop: "it isn't on this desktop",
    };
    return { error: `I couldn't move ${found.app.name}'s window to desktop ${to}${why[String(went.error)] ? `: ${why[String(went.error)]}` : ''}.` };
  }

  /* ENG-5836 (contract v1.10): a menu item of the app (brought to the front first) pressed by its path. */
  async function menuPath(name: string, path: string[]): Promise<Record<string, unknown>> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    const clean = path.map((p) => String(p).trim().slice(0, 80)).filter(Boolean).slice(0, 6);
    if (!clean.length) return { error: 'Which menu item?' };
    // Its menu bar is the front app's: that app in front first.
    if (name) { const went = await bringToFront(name); if ('error' in went) return went; }
    const answer = await computer.ops.menu({ path: clean }).catch((e: unknown) => ({ ok: false, error: e instanceof ComputerError ? e.code : 'failed' }));
    traceMain('menu_path', { levels: clean.length, ok: answer.ok === true, error: answer.error ?? null });
    if (answer.ok === true) return { ok: true, path: clean };
    if (answer.error === 'element_missing') return { error: `There's no ${clean.join(' > ')} menu item.` };
    if (answer.error === 'element_disabled') return { error: `${clean.at(-1)} is greyed out right now.` };
    return { error: "I couldn't use that menu." };
  }

  /* ENG-5836: a browser tab by its title words, shown. */
  async function tabTo(app: string, title: string): Promise<Record<string, unknown>> {
    // No app named: the browser in front, else the default one.
    if (!app.trim()) {
      const computer = deps.supported() ? deps.computer() : null;
      const now = computer ? (await layoutOf(computer))?.layout.front : null;
      app = now?.app && !now.own && deps.tabs?.handles(now.app) ? now.app : String(deps.defaultBrowser?.() || '');
    }
    if (!deps.tabs?.handles(app) || !deps.tabs.allowed(app)) return { error: `I can't switch ${app}'s tabs.` };
    const listed = await deps.tabs.list(app).catch(() => null);
    const all = listed && 'tabs' in listed ? listed.tabs : [];
    const want = title.trim().toLowerCase();
    const found = all.find((t) => t.title.toLowerCase() === want) ?? all.find((t) => want && t.title.toLowerCase().includes(want));
    if (!found) return { error: `There's no ${title} tab in ${app}.` };
    if (found.active) return { ok: true, tab: found.title };
    const switched = await deps.tabs.switchTo(app, found.window, found.tab).catch(() => null);
    return switched && 'ok' in switched ? { ok: true, tab: found.title } : { error: `I couldn't switch to the ${found.title} tab.` };
  }

  /* ENG-5836: an option of a pop-up button or menu (`n` in the table last read): opened, read again, the
     option pressed by its name. Each press goes through actBody, so its checks and confirms hold. */
  async function selectOption(n: number, option: string): Promise<Record<string, unknown>> {
    if (!last || last.source !== 'app') return { error: 'The window changed before I could act.' };
    const app = last.app;
    // Each press names the read it acts on (frame_seq): the contract refuses one without it.
    const opened = await actBody({ table_id: last.table_id, frame_seq: last.frame_seq, commands: [{ op: 'el_press', n }] });
    if ('error' in opened || 'ask' in opened) return opened;
    await observe(app, false, true, true);
    const now = last as ({ source: 'app'; table_id: string; frame_seq: number; items: Map<number, HelperItem> }) | null;
    const want = option.trim().toLowerCase();
    const item = now ? [...now.items.values()].find((i) => /menuitem|option|cell|row/i.test(i.role) && String(i.name ?? '').trim().toLowerCase() === want) : null;
    // No such option: the menu closed again, nothing chosen, and the options it has said.
    if (!now || !item) {
      const offered = now ? [...now.items.values()].filter((i) => /menuitem|option/i.test(i.role) && String(i.name ?? '').trim()).map((i) => clip(String(i.name), 40)).slice(0, 8) : [];
      if (now) await actBody({ table_id: now.table_id, frame_seq: now.frame_seq, commands: [{ op: 'press', keys: ['escape'] }] }).catch(() => null);
      return { error: `There's no ${option} option${offered.length ? `; it has ${offered.join(', ')}` : ''}.` };
    }
    return actBody({ table_id: now.table_id, frame_seq: now.frame_seq, commands: [{ op: 'el_press', n: item.n }] });
  }

  /* ENG-5836 P2, the fast path: a short command said on its own runs now, no operator turn.
     {handled: false} when the words aren't one (the call goes on as before); else
     {handled: true, ok, line} or {handled: true, error}. */
  /* W1 (the owner's 03:43-03:50 smoke test: "move the widget to the desktop" went to the planner, "close the Acme
     widget" to change_artifact, "open the widget again" to open_task): a widget command, run on Cowork's own windows.
     {handled: false} when there is no widget it could be about (the renderer may look in the call's work). */
  async function widgetStep(intent: WidgetIntent, change = '', send = true): Promise<Record<string, unknown>> {
    const canvas = deps.canvas;
    if (!canvas) return { handled: false };
    const open = () => canvas.list().map((w) => w.title).filter(Boolean).slice(0, 6);
    const none = (name: string) => {
      const titles = open();
      return titles.length ? `No widget called "${name}" is open; the open ones: ${titles.join(', ')}.` : 'No widget is open.';
    };
    if (change) {
      const title = canvas.fill(intent.name, change, send);
      if (title === null) return { handled: true, error: intent.name ? none(intent.name) : 'No widget is open to change.' };
      return { handled: true, ok: true, kind: 'widget.change', title, line: send ? `Sending "${change.slice(0, 80)}" to "${title}".` : `"${change.slice(0, 80)}" is typed in the ask box of "${title}", not sent.` };
    }
    if (intent.op === 'show') {
      // One folded into the orb: back the way it went, its dot flying out ("bring the widget back").
      const found = canvas.find(intent.name);
      if (found && canvas.docked().some((d) => d.id === found.id)) return widgetStep({ op: 'restore', name: intent.name });
      const shown = await canvas.reshowVisible(intent.name);
      // Said only once its window is really on screen (the 03:50 call: "back on screen" for one that wasn't).
      if (shown) return { handled: true, ok: true, kind: 'widget.show', line: "The widget's back on screen." };
      // None this run by that name: the renderer looks in the call's work for one (its task's widget artifact).
      return { handled: false, reopen: { name: intent.name } };
    }
    if (intent.op === 'close') {
      const closed = canvas.close(intent.name, intent.all);
      if (!closed.length) return { handled: true, error: intent.all ? 'No widget is open.' : none(intent.name) };
      return { handled: true, ok: true, kind: 'widget.close', line: closed.length > 1 ? `Closed all ${closed.length} widgets.` : closed[0] ? `Closed "${closed[0]}".` : 'Closed the widget.' };
    }
    if (intent.op === 'change') return widgetStep({ op: 'show', name: intent.name }, intent.change);
    // The owner's 05:29 call ("minimize the widget" closed it): folded into the orb as its − does, never closed.
    if (intent.op === 'minimize') {
      const done = await canvas.minimize(intent.name);
      if (!done) return { handled: true, error: intent.name ? none(intent.name) : 'No widget is open.' };
      return { handled: true, ok: true, kind: 'widget.minimize', line: done.already ? `"${done.title}" is already minimized.` : `Minimized "${done.title}".` };
    }
    if (intent.op === 'restore') {
      const done = await canvas.restore(intent.name);
      if (done) return { handled: true, ok: true, kind: 'widget.restore', line: `"${done.title}" is back.` };
      const docked = canvas.docked().map((d) => d.title).filter(Boolean);
      return { handled: true, error: !docked.length ? 'No widget is minimized.' : intent.name ? `There's no minimized widget called "${intent.name}"; minimized: ${docked.join(', ')}.` : 'No widget is minimized.' };
    }
    let where: 'here' | 'all' = intent.to === 'here' ? 'here' : 'all';
    let later = '';
    if (intent.to === 'desktop' && intent.desktop) {
      // Desktop N: the one the person is on is "here"; another, every desktop for now (no OS call puts a window on
      // another Space), said plainly.
      const computer = deps.computer();
      const read = computer ? (await layoutOf(computer))?.raw : null;
      const here = read?.desktops?.list?.find((d) => d.number === read?.desktops?.current);
      if (here && here.index === intent.desktop) where = 'here';
      else later = ` It's on every desktop for now, desktop ${intent.desktop} included; say "this desktop" there to keep it only there.`;
    }
    const title = canvas.place(intent.name, where);
    if (title === null) return { handled: true, error: intent.name ? none(intent.name) : 'No widget is open.' };
    return { handled: true, ok: true, kind: 'widget.move', line: later ? later.trim() : where === 'here' ? 'The widget stays on this desktop now.' : 'The widget is on every desktop.' };
  }

  async function fastStep(text: string): Promise<Record<string, unknown>> {
    if (!deps.supported()) return { handled: false };
    // W1: "close the Acme widget", "open the widget about this performance again", "move the widget to desktop 2".
    const intent = deps.canvas ? widgetIntent(text) : null;
    if (intent) {
      const done = intent.op === 'change' ? await widgetStep({ op: 'show', name: intent.name }, intent.change) : await widgetStep(intent);
      if (done.handled || done.reopen) return done;
    }
    // Phase 7: "put them side by side", "make the diagram bigger", "clear the widgets": Cowork's own windows.
    const canvas = deps.canvas;
    // "Open the widget again": the last widget (or the named one) back on screen, from this run's widgets. None
    // this run: not handled here (the operator answers).
    const reopen = canvas ? widgetReopen(text) : null;
    if (canvas && reopen) {
      const id = canvas.reshow(reopen.name);
      if (id !== null) return { handled: true, ok: true, kind: 'widget.show', line: "The widget's back on screen." };
      // None shown this run: the renderer looks in the call's work for one (its task's widget artifact).
      return { handled: false, reopen: { name: reopen.name } };
    }
    const onWidgets = canvas?.hasWidgets() ? widgetCommand(text, canvas.list()) : null;
    if (canvas && onWidgets) {
      if ('clear' in onWidgets) { canvas.clear(); return { handled: true, ok: true, kind: 'widgets.clear', line: 'Cleared the widgets. They stay in the feed.' }; }
      const refused = onWidgets.map((a) => canvas.act(a)).find((r) => !r.ok);
      return refused ? { handled: true, error: refused.error === 'the person is typing' ? "Not while you're typing." : "I couldn't do that to the widget." } : { handled: true, ok: true, kind: onWidgets[0].kind, line: 'Done.' };
    }
    const action = fastCommand(text);
    if (!action) return { handled: false };
    const computer = deps.computer();
    if (!computer) return { handled: false };
    const started = deps.now();
    const app = typeof action.target?.app === 'string' ? action.target.app : '';
    let answer: Record<string, unknown>;
    const kind = action.kind;
    if (kind.startsWith('window.') && kind !== 'window.cycle') answer = await windowStep(app, '', { op: kind.slice(7), ...(action.args?.side ? { side: String(action.args.side) } : {}) });
    else if (kind === 'desktop.switch') answer = await desktop(typeof action.args?.n === 'number' ? { index: action.args.n } : { step: action.args?.step === -1 ? -1 : 1 });
    else if (kind === 'tab.switch') answer = await tabTo(app, String(action.args?.title ?? ''));
    else if (kind === 'desktop.create') answer = await makeDesktop();
    else if (kind === 'desktop.remove') answer = await removeDesktop();
    else if (kind === 'teach.repeat') {
      // What the person just showed, again for the next ones, on the window read now.
      const steps = (deps.store?.recent(1, ['demonstration']) ?? [])[0]?.steps as DemoStep[] | undefined;
      const repeat = repeatDemonstration(steps, Number(action.args?.times) || 1);
      if (!repeat.length) return { handled: true, error: "I didn't see what to repeat. Show me once first." };
      const front = (await layoutOf(computer))?.layout.front;
      const read = front?.app ? await observe(front.app, false, true, true) : { error: 'nothing in front' };
      if ('error' in read) return { handled: true, error: 'I could not read the window.' };
      const ran = await runActions(repeat.map((a) => ({ ...a, lane: 'fg' as const })));
      const failed = (ran.results as { status: string; error?: string }[]).find((r) => r.status !== 'done');
      answer = failed ? { error: failed.error ?? 'It stopped partway.' } : { ok: true };
    } else {
      const full = { id: 'fast', lane: 'fg' as const, ...action };
      // A scroll lands inside the window in front, never at a corner of the screen; where this app's own
      // window or widget covers its middle (the helper refuses that point), at another point of it
      // (ENG-5836, the harness's "scroll down": refused, and said as "the window changed").
      const points = kind === 'pointer.scroll' ? scrollPoints((await layoutOf(computer))?.raw.windows?.find((w) => !w.own)) : [null];
      if (!points.length) return { handled: true, error: 'Nothing is in front to scroll.' };
      let failed: { ok?: boolean; error?: string; code?: string } | undefined;
      for (const point of points) {
        if (point) full.target = { point };
        const commands = helperCommands(full, { win: onPc() });
        if (!commands) return { handled: false };
        // A spoken key ("press escape", "press enter"): to whatever is in front, never matched to a window's title.
        const ran = await deps.v2.act({ commands, ...(kind === 'key.press' || kind === 'key.shortcut' ? { front: true } : {}) });
        failed = ((ran.results as { ok?: boolean; error?: string; code?: string }[] | undefined) ?? []).find((r) => !r.ok);
        if (!failed || !/self_target|off_screen|Cowork (?:widget|window)|not on any display/i.test(`${failed.code ?? ''} ${failed.error ?? ''}`)) break;
      }
      answer = failed ? { error: fastFailure(failed) } : { ok: true };
      if (failed) traceMain('fast_step_error', { kind, code: String(failed.code ?? '').slice(0, 40), error: String(failed.error ?? '').slice(0, 120) });
    }
    traceMain('fast_step', { kind, ok: !answer.error, ms: deps.now() - started });
    if (answer.error) return { handled: true, error: String(answer.error) };
    return { handled: true, ok: true, kind, line: fastLine(kind, action.args ?? {}, app) };
  }

  // Phase 6: a background goal waiting for the person to be idle; a stop ends the wait.
  // A spoken stop's count: a runActions under way ends at its next action when it changes (every lane).
  let stops = 0;

  /* ENG-5836 P3: the planner's view (the server's /voice/v2 `given`): the app's window read now, the
     windows on every desktop and where the person was. Values are the read's own (secure fields none). */
  /** The pointer's place now, for "click there" (the step path's click_pointer), when main knows it. */
  function pointerNow(): { pointer?: { x: number; y: number } } {
    const p = deps.cursor?.() ?? null;
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { pointer: { x: Math.round(p.x), y: Math.round(p.y) } } : {};
  }

  /* computer-map.1 (ENG-5836, the rebuild): the whole computer as one JSON, read-only. One reader for main's life,
     so a ref names the same thing across reads. */
  const mapReader = createMapReader({
    computer: () => (deps.supported() ? deps.computer() : null),
    displays: () => deps.displays?.() ?? [],
    installed: async () => (deps.apps ? appNames(await deps.apps.list()) : []),
  });
  async function map(level: MapLevel, structureOnly: boolean): Promise<Record<string, unknown>> {
    if (!deps.supported()) return notHere;
    const m = await mapReader.read({ level, structureOnly });
    return 'error' in m ? m : { map: m };
  }

  /* computer-api.1 (ENG-5836, the rebuild): a tool call over the map's refs, run through the functions below
     (bringToFront, goToWindow, windowStep, carryWindow, the desktops, menuPath, runActions), checked by the map
     read after it. Built lazily: those functions are declared further down. */
  let computerApi: ReturnType<typeof createComputerApi> | null = null;
  function apiCall(call: ApiCall, confirmed: boolean, { quick = false }: { quick?: boolean } = {}): Promise<Record<string, unknown>> {
    computerApi ??= createComputerApi({
      readMap: async () => { const m = await mapReader.read({ level: 2 }); return m; },
      keyOf: (ref) => mapReader.refs.keyOf(ref),
      lastSession: () => mapReader.lastSession(),
      bringToFront: (name) => bringToFront(name),
      goToWindow: (name, words, opts) => goToWindow(name, words, opts),
      windowStep: (name, words, step) => windowStep(name, words, step),
      carryWindow: (name, words, to) => carryWindow(name, words, to),
      makeDesktop: () => makeDesktop(),
      removeDesktop: (space) => removeDesktop(space),
      desktop: (ask) => desktop(ask),
      menuPath: (name, path) => menuPath(name, path),
      selectOption: (n, option) => selectOption(n, option),
      planGiven: (app) => planGiven(app),
      runActions: (actions, goalId) => runActions(actions, goalId),
      clipboard: (input) => clipboard(input),
      sleep: (ms) => new Promise((done) => { setTimeout(done, ms); }),
      ...(deps.system ? { system: deps.system } : {}),
      opensBySection: (app, role) => pointerFirst(app, role),
      readWindow: () => mapReader.rawWindow({ textMax: 1000 }),
      os: onPc() ? 'win' : 'mac',
    });
    const run = computerApi;
    // A yes counts only for a call that was asked about; else it runs unconfirmed, and its guard asks (noted here).
    if (!confirmed || !takeAskedCall(call)) {
      return (run.run(call, { confirmed: false, quick }) as unknown as Promise<Record<string, unknown>>)
        .then((answer) => { if (answer && typeof answer === 'object' && answer.ask) noteAskedCall(call); return answer; });
    }
    if (deps.voiceStepMode?.() !== true) return run.run(call, { confirmed: true }) as unknown as Promise<Record<string, unknown>>;
    return confirmedPass.run({ left: 1 }, () => run.run(call, { confirmed: true }) as unknown as Promise<Record<string, unknown>>);
  }

  async function planGiven(app: string): Promise<Record<string, unknown>> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    const read = await observe(app, false, true, true);
    if ('error' in read) return read;
    const seen = await layoutOf(computer);
    const front = seen?.layout.front;
    const table = last?.source === 'app' ? last : null;
    return {
      given: {
        stage: {
          app: table?.app ?? front?.app ?? app, window: front?.title ?? '', window_id: frontWindowId(seen?.raw.everywhere ?? [], front), table_id: table?.table_id ?? null,
          elements: table ? [...table.items.values()].slice(0, 400).map((i) => ({ n: i.n, role: i.role, label: clip(i.name, MAX_LABEL_CHARS), ...(i.secure ? {} : i.value ? { value: clip(i.value, 200) } : {}), ...(i.enabled === false ? { enabled: false } : {}), ...(i.focused ? { focused: true } : {}), ...(i.dialog ? { dialog: clip(i.dialog, 200) } : {}), ...(Number.isFinite(i.y) ? { y: Math.round(i.y) } : {}), ...(Number.isFinite(i.x) ? { x: Math.round(i.x) } : {}),
            // Its size (the step loop's frames and scroll areas, ENG-5836 step-loop.1).
            ...(Number.isFinite(i.w) && (i.w ?? 0) > 0 ? { w: Math.round(i.w as number) } : {}), ...(Number.isFinite(i.h) && (i.h ?? 0) > 0 ? { h: Math.round(i.h as number) } : {}),
            ...(i.path ? { path: i.path } : {}) })) : [],
        },
        // Minimized: no desktop, or (macOS 15 keeps a minimized window's Space) off screen on the desktop in view.
        windows: (seen?.raw.everywhere ?? []).filter((w) => !w.own).slice(0, 80).map((w) => ({ id: w.id, app: w.app, title: clip(w.title, 120), desktop: w.desktop,
          // Its place and size, so a step that moves or sizes it can be read back.
          ...(typeof w.x === 'number' && typeof w.y === 'number' && typeof w.width === 'number' && typeof w.height === 'number' ? { frame: { x: Math.round(w.x), y: Math.round(w.y), w: Math.round(w.width), h: Math.round(w.height) } } : {}),
          ...(w.desktop === null || (!w.on_screen && w.desktop !== null && w.desktop === (seen?.raw.desktops?.current ?? -1)) ? { minimized: true } : {}) })),
        ...pointerNow(),
        // Widgets folded into the orb, with their status: "bring the Acme widget back" names one.
        ...(deps.canvas ? { widgets_minimized: deps.canvas.docked().map((d) => ({ title: d.title, status: d.status })) } : {}),
        focus_history: deps.focus?.all() ?? [],
        // Teach: what the person showed (named anchors, the last demonstration), from the store.
        anchors: (deps.store?.recent(10, ['anchor']) ?? []).map((e) => e.anchor),
        // The server reads a demonstration as {events: [...]} (cowork-server 2eda2ffff).
        demonstration: (deps.store?.recent(1, ['demonstration']) ?? []).map((e) => (Array.isArray(e.steps) ? { events: e.steps } : null))[0] ?? null,
        // draft.11: what this executor runs; the planner plans nothing else (the owner's 18:33 call: quick_switcher).
        capabilities: executorCapabilities(MAIN_KINDS, { win: onPc() }),
      },
    };
  }

  /* What the pill asks with "Ask before Anton uses the screen" on. */
  const ANTON_SCREEN_ASK = 'Your agent needs the screen for a moment. Go ahead?';
  /* ENG-5836 P3: the planner's actions, in order. Keys, pointer and element steps go through actBody on
     the table planGiven read (its checks, asks and dry run; v2 checks the world first); the rest through
     main's tools. Stops at the first that fails or asks. {results: [{id, status, error?}], ask?}. */
  async function runActions(actions: RuntimeAction[], goal_id = '', { background = false, consented = false, anton = false }: { background?: boolean; consented?: boolean; anton?: boolean } = {}): Promise<Record<string, unknown>> {
    const results: { id: string; status: string; error?: string; read?: string; cut?: boolean; image?: string; verified?: boolean | null; via?: string; code?: string }[] = [];
    const began = stops;
    // Phase 6, the background lane: work that needs the screen waits until the person has been idle a
    // moment; then it goes if they already allowed it ("when I'm done"), else it asks once.
    if (background && actions.some((a) => takesScreen(a))) {
      const idle = deps.idleMs;
      if (!idle) return { results, ask: 'That needs your screen for a moment. Shall I take it now?' };
      const until = deps.now() + BACKGROUND_WAIT_MS;
      const gate = createScreenGate({ now: deps.now, ask: () => {} });
      for (;;) {
        gate.input(deps.now() - idle());
        if (gate.tick() === 'asking') break;
        if (stops !== began || deps.now() >= until) return { results, waiting: true };
        await new Promise((r) => setTimeout(r, 500));
      }
      // Anton's desktop work (the owner's decision): no question once the person is quiet, unless "Ask before Anton
      // uses the screen" is on: then main asks on screen itself (the confirm pill, with or without a call) and goes on
      // a yes; anything else ends it as the person's stop. The person's own background requests ask unless they
      // already allowed it.
      if (!consented && anton && askAntonScreen()) {
        const answer = await confirm(ANTON_SCREEN_ASK);
        if (!answer.approved) return { results, stopped: true, declined: true };
        if (stops !== began) return { results, stopped: true };
      } else if (!consented && !anton) {
        return { results, ask: 'That needs your screen for a moment. Shall I take it now?' };
      }
    }
    const tools = { bringToFront, goToWindow, windowStep, carryWindow, menuPath, tabTo, tabs, selectOption, desktop, focusBack, clipboard, observe, screen, look, ...(deps.system ? { system: deps.system } : {}) } as unknown as MainKindNav;
    let aimed = false;
    const ran = await runEach();
    // The orb, when it flew: how the steps ended, then home.
    if (aimed && !ran.stopped) deps.aimEnd?.(ran.ask ? 'ask' : ran.results.some((r) => r.status !== 'done' && r.status !== 'skipped') ? 'stuck' : 'done');
    return ran;
  async function runEach(): Promise<{ results: typeof results; stopped?: boolean; ask?: unknown }> {
    for (const action of actions.slice(0, 12)) {
      // The person said stop since this began: nothing more of it runs.
      if (stops !== began) return { results, stopped: true };
      deps.store?.write({ kind: 'action', by: 'executor', goal_id, action: { id: action.id, kind: action.kind, target: action.target ?? null } });
      const table = last?.source === 'app' ? last : null;
      const label = typeof action.target?.label === 'string' ? action.target.label.trim().toLowerCase() : '';
      // A label names an element only when one control of the read has it.
      const byLabel = label && table ? [...table.items.values()].filter((i) => String(i.name ?? '').trim().toLowerCase() === label) : [];
      const n = typeof action.target?.element_id === 'number' ? action.target.element_id : byLabel.length === 1 ? byLabel[0].n : null;
      // Teach: a field the person filled themselves while showing it is theirs; the plan keeps off it.
      const mine = table && n !== null && /^element\.(set|type|clear)$/.test(action.kind)
        ? personFilled((deps.store?.recent(1, ['demonstration']) ?? [])[0]?.steps as DemoStep[] | undefined, [...table.items.values()].filter((i) => i.n === n).map((i) => ({ label: String(i.name ?? ''), value: i.secure ? '' : i.value })))
        : null;
      // A window's own title-bar buttons (close, minimize, zoom, full screen) are never pressed by a plan:
      // the zoom button makes a Mac window full screen in a Space of its own. The window.* kinds do it.
      const pressed = table && n !== null && PRESS_KINDS.has(action.kind) ? table.items.get(n) : undefined;
      if (pressed && isWindowButton(pressed)) {
        results.push({ id: action.id, status: 'failed', error: 'refused: a window title-bar button; use window.maximize, window.minimize or window.close' });
        deps.store?.write({ kind: 'result', by: 'executor', goal_id, result: { id: action.id, status: 'failed' } });
        traceMain('plan_window_button_refused', { kind: action.kind });
        break;
      }
      if (mine?.size) {
        results.push({ id: action.id, status: 'skipped', error: 'the person filled that one' });
        deps.store?.write({ kind: 'result', by: 'executor', goal_id, result: { id: action.id, status: 'skipped' } });
        continue;
      }
      // The action orb flies to where this step acts, and the step runs as it lands (never on the background lane).
      if (deps.aim && !background) {
        const item = table && n !== null ? table.items.get(n) : undefined;
        const focused = table ? [...table.items.values()].find((i) => i.focused) : undefined;
        const aim = aimOf(action, item ? { x: item.x, y: item.y } : null, focused ? { x: focused.x, y: focused.y } : null);
        if (aim) {
          aimed = true;
          await deps.aim({ ...aim, label: typeof action.target?.label === 'string' ? action.target.label.slice(0, 80) : '' }).catch(() => {});
          if (stops !== began) { deps.aimEnd?.('stopped'); return { results, stopped: true }; }
        }
      }
      // One verified path for every plain press on an element of the read: pressed, then checked (pressVerified).
      const plain = action.kind !== 'pointer.click' || (!action.target?.point && (action.args?.button ?? 'left') === 'left' && (action.args?.count ?? 1) === 1);
      const verify = (deps.pressVerifyMs ?? 0) > 0 && !background && !deps.dryRun && table && pressed && plain && action.kind !== 'pointer.double_click'
        && !TEXT_ROLES.test(pressed.role) && action === actions.slice(0, 12).at(-1) ? { table, item: pressed } : null;
      // A Chromium or Electron app's row: pressed by the helper's hit-tested route (el_press) from the start, judged as a
      // navigation (only another app, title or rows show it opened), and never clicked again at the read's point.
      const navRow = !!verify && pointerFirst(verify.table.app, verify.item.role) && Number.isFinite(verify.item.x) && Number.isFinite(verify.item.y);
      const before = verify ? pressStateOf([...verify.table.items.values()], verify.item, await frontNow()) : null;
      // The press goes to the helper as el_press, never as a click at the read's point (the owner's 05:24 call: a click
      // at the row's point from the read opened nothing, where el_press had worked at 04:36): the helper reads the row
      // again, hit-tests its centre in global points, scrolls it into view when something else is there, and only then
      // clicks it (PressRoute); a raw click trusts a point that may be under a header, out of view, or moved since.
      const commands = navRow && verify ? [{ op: 'el_press', n: verify.item.n }] : helperCommands(pointedAt(action, table, n), { n, win: onPc() });
      let answer: Record<string, unknown>;
      // A window action on one of Cowork's widgets: main moves its own windows, no helper.
      const widgetId = typeof action.target?.window_id === 'number' && deps.canvas?.ids().has(action.target.window_id) ? action.target.window_id : null;
      if (action.kind === 'desktop.create' || action.kind === 'desktop.remove') {
        const args = action.args ?? {};
        const r = action.kind === 'desktop.create'
          ? await makeDesktop(typeof args.group === 'string' ? args.group : '')
          : await removeDesktop(typeof args.space_id === 'number' ? args.space_id : undefined);
        results.push({ id: action.id, status: r.ok ? 'done' : 'failed', ...(r.ok ? {} : { error: String(r.error ?? 'refused') }) });
        deps.store?.write({ kind: 'result', by: 'executor', goal_id, result: { id: action.id, status: r.ok ? 'done' : 'failed' } });
        if (!r.ok) break;
        continue;
      }
      if (widgetId !== null && deps.canvas && action.kind.startsWith('window.')) {
        const r = deps.canvas.act({ kind: action.kind, target: { window_id: widgetId }, ...(action.args ? { args: action.args } : {}) });
        results.push({ id: action.id, status: r.ok ? 'done' : 'failed', ...(r.ok ? {} : { error: r.error ?? 'refused' }) });
        deps.store?.write({ kind: 'result', by: 'executor', goal_id, result: { id: action.id, status: r.ok ? 'done' : 'failed' } });
        if (!r.ok) break;
        continue;
      }
      if (commands) {
        const table = last;
        answer = table ? await actBody({ table_id: table.table_id, ...(table.source === 'app' ? { frame_seq: table.frame_seq } : {}), commands }) : { error: 'The window changed before I could act.' };
        // A step that missed because the window moved on (or the app wasn't in front yet): read again and try once
        // more on the fresh read, before it counts as failed (ENG-5836). Never for a stop or a refusal.
        const code = String((answer as { code?: unknown }).code ?? '');
        if (answer.error && (code === 'stale_target' || code === 'element_missing' || code === 'not_front' || !table) && stops === began) {
          const app = String(action.target?.app ?? (table?.source === 'app' ? table.app : '') ?? '');
          if (code === 'not_front' && app) await bringToFront(app, {}).catch(() => null);
          await observe(app, false, true, true);
          const fresh = last?.source === 'app' ? last : null;
          const again = label && fresh ? [...fresh.items.values()].filter((i) => String(i.name ?? '').trim().toLowerCase() === label) : [];
          const n2 = typeof action.target?.element_id === 'number' && !label ? action.target.element_id : again.length === 1 ? again[0].n : n;
          const retried = helperCommands(action, { n: n2, win: onPc() });
          if (retried && last) {
            traceMain('act_retry', { code, kind: action.kind });
            answer = await actBody({ table_id: last.table_id, ...(last.source === 'app' ? { frame_seq: last.frame_seq } : {}), commands: retried });
          }
        }
      } else {
        const run = mainKind(tools, action);
        // draft.11: what this executor can't run at all is unsupported, never a failure to try again. A kind it runs
        // that came without what it needs (no element, no text) failed.
        const supported = executorCapabilities(MAIN_KINDS, { win: onPc() }).kinds.includes(action.kind) && action.kind !== 'key.shortcut';
        if (!run && supported) answer = { error: 'That step was missing what it acts on (an element on screen, or its text).' };
        else if (!run) {
          results.push({ id: action.id, status: 'unsupported', error: `I can't do ${action.kind}${action.kind === 'key.shortcut' ? ` ${String(action.args?.name ?? '')}`.trimEnd() : ''} here.` });
          deps.store?.write({ kind: 'result', by: 'executor', goal_id, result: { id: action.id, status: 'unsupported' } });
          traceMain('plan_unsupported', { kind: action.kind, ...(action.kind === 'key.shortcut' ? { name: String(action.args?.name ?? '').slice(0, 40) } : {}) });
          break;
        } else answer = await run;
        if ((answer as { ok?: boolean }).ok === false) answer = { error: String((answer as { error?: string }).error ?? 'it did not go through') };
      }
      let checked: { verified: boolean | null; via: string } | null = null;
      if (verify && before && !answer.error && !('ask' in answer) && stops === began) {
        // How the helper's press landed: its route (hid-events, ax-press) and whether it scrolled the element into view.
        const landed = ((answer as { results?: { via?: unknown; scrolled?: unknown }[] }).results ?? [])[0];
        checked = await pressVerified(verify.table.app, verify.item, before, navRow, String(landed?.via ?? ''), typeof landed?.scrolled === 'boolean' ? landed.scrolled : null);
        if (checked.verified === false) answer = { error: `Nothing on screen changed after pressing ${clip(verify.item.name, 60) || 'it'}.`, code: 'unchanged' };
      }
      const status = 'ask' in answer ? 'asked' : answer.error ? 'failed' : 'done';
      // A read's text goes back to the plan loop (the result line, the never-repeat check), never to the store.
      results.push({ id: action.id, status, ...(answer.error ? { error: String(answer.error) } : {}), ...(checked ? { verified: checked.verified, via: checked.via } : {}), ...(answer.code === 'unchanged' ? { code: 'unchanged' } : {}), ...(typeof answer.read === 'string' && !answer.error ? { read: answer.read, ...((answer as { cut?: boolean }).cut ? { cut: true } : {}) } : {}),
        ...(typeof (answer as { image?: unknown }).image === 'string' && !answer.error ? { image: (answer as { image: string }).image } : {}),
        ...((answer as { clip?: unknown }).clip && !answer.error ? { clip: (answer as { clip: { chars: number; sig: string } }).clip } : {}),
        ...((answer as { system?: unknown }).system && !answer.error ? { system: (answer as { system: Record<string, unknown> }).system } : {}) });
      deps.store?.write({ kind: 'result', by: 'executor', goal_id, result: { id: action.id, status, error: answer.error ?? null } });
      if ('ask' in answer) return { results, ask: answer.ask };
      if (status !== 'done') break;
    }
    return { results };
  }
  }

  /** The app and window in front now, for a press's check (null without the helper's windows). */
  async function frontNow(): Promise<{ app: string; title: string } | null> {
    const computer = deps.computer();
    const f = computer ? (await layoutOf(computer))?.layout.front : null;
    return f ? { app: f.app, title: f.title ?? '' } : null;
  }

  /* A press checked (the owner's 04:35 call): the screen read again until it changed, within pressVerifyMs; nothing
     changed, one real click with the pointer at the element's middle (the helper's guards: never on our own window,
     never another app), then read again. Never pressed twice: a press the helper said landed (its route), a control
     that sends, deletes or pays, a toggle (Star, Mute, Mark read) or a verb with consequences (Approve, Merge, Run). */
  async function pressVerified(app: string, item: HelperItem, before: PressState, pointerUsed: boolean, route = '', scrolled: boolean | null = null): Promise<{ verified: boolean | null; via: string }> {
    const via = pointerUsed ? 'pointer' : 'press';
    const began0 = stops;
    const started = deps.now();
    let after: PressState | null = null;
    let reads = 0;
    // Which part changed (app, title, count, focus, value, layers), for the log: never its words.
    let why = '';
    // What the log needs to tell a click that missed from a check that missed (the owner's 05:24 call): the target's
    // box in the read (frame pixels, centre), the helper's route (hid-events: a hit-tested click; ax-press), the app
    // and title in front before and after, how many reads and how long.
    const about = () => ({
      role: item.role, route: route || null, scrolled, box: [item.x, item.y, item.w ?? null, item.h ?? null], frame_seq: last?.source === 'app' ? last.frame_seq : null,
      front_before: clip(before.app, 40), title_before: clip(before.title, 80), front_after: after ? clip(after.app, 40) : null, title_after: after ? clip(after.title, 80) : null,
      count_before: before.count, count_after: after?.count ?? null, reads, ms: deps.now() - started, why: why || null,
    });
    // true: it changed; false: nothing changed in time; null: the window couldn't be read (or a stop came), unknown.
    const changedWithin = async (): Promise<boolean | null> => {
      const until = deps.now() + (deps.pressVerifyMs ?? PRESS_VERIFY_MS);
      do {
        await new Promise((r) => { setTimeout(r, PRESS_POLL_MS); });
        const read = await observe(app, false, true);
        reads += 1;
        if ('error' in read) return null;
        const now = last?.source === 'app' ? last : null;
        after = now ? pressStateOf([...now.items.values()], item, await frontNow()) : after;
        why = now && after ? pressChange(before, after, { opens: pointerUsed && NAV_ROLES.test(item.role) }) : '';
        if (why) return true;
      } while (deps.now() < until && stops === began0);
      return stops === began0 ? false : null;
    };
    const first = await changedWithin();
    if (first !== false) {
      traceMain('press_verified', { via, verified: first, fallback: false, ...about() });
      return { verified: first, via };
    }
    const label = clip(item.name, MAX_LABEL_CHARS);
    const now = last?.source === 'app' ? last : null;
    const again = now ? [...now.items.values()].filter((i) => i.role === item.role && clip(i.name, MAX_LABEL_CHARS) === label)
      .sort((a, b) => Math.hypot(a.x - item.x, a.y - item.y) - Math.hypot(b.x - item.x, b.y - item.y))[0] : undefined;
    if (pointerUsed || route || !now || !again || !Number.isFinite(again.x) || !Number.isFinite(again.y) || isRiskyControl(item.role, label)
      || pressesOnce(item.role, label, item.value) || stops !== began0) {
      traceMain('press_verified', { via, verified: false, fallback: false, ...about() });
      return { verified: false, via };
    }
    const clicked = await actBody({ table_id: now.table_id, frame_seq: now.frame_seq, commands: [{ op: 'click', x: Math.round(again.x), y: Math.round(again.y), button: 'left', count: 1 }] });
    const second = clicked.error ? false : await changedWithin();
    traceMain('press_verified', { via: 'pointer', verified: second, fallback: true, ...about() });
    return { verified: second, via: 'pointer' };
  }

  /* The app in front, by name, and whether it is this one: for a task that
     follows the person to the app they brought up. No permission asked. */
  async function front(): Promise<{ app: string; own: boolean } | { error: string }> {
    if (!deps.supported()) return notHere;
    const computer = deps.computer();
    if (!computer) return { error: CONTROL_OFF };
    const seen = await layoutOf(computer);
    const app = seen?.layout.front;
    return app ? { app: app.app, own: app.own } : { error: 'Nothing is in front.' };
  }

  /* The call's finished computer tasks, kept for 30 minutes across calls,
     the signed-in account's only (computer-results.ts). */
  const account = () => { try { return deps.account?.() || ''; } catch { return ''; } };
  function rememberResult(result: unknown): { ok: boolean } {
    return { ok: Boolean(deps.results?.remember(account(), result)) };
  }
  function recentResults(): { results: ReturnType<ResultStore['recent']> } {
    return { results: deps.results?.recent(account()) ?? [] };
  }

  const askBefore = (): AskBefore => deps.askBefore?.() ?? ASK_BEFORE_DEFAULTS;
  const showOrb = (): boolean => deps.showOrb?.() ?? false;
  const askAntonScreen = (): boolean => deps.askAntonScreen?.() ?? false;
  function setAskAntonScreen(on: boolean): boolean {
    deps.saveAskAntonScreen?.(on);
    return askAntonScreen();
  }
  function setShowOrb(on: boolean): boolean {
    deps.saveShowOrb?.(on);
    return showOrb();
  }
  const aimStage = (stage: 'think' | 'ask' | 'look' | 'clear'): void => { deps.aimStage?.(stage); };
  function setAskBefore(ask: AskBefore): AskBefore {
    deps.saveAskBefore?.(ask);
    return askBefore();
  }

  /* Dev only, to the recording folder: a call start's timing (its stages in
     ms, and the pre-roll kept), or a turn's screen (sent or why not, the
     capabilities, the app in front). Known fields only: numbers, flags,
     short words; never what anyone said or a window's title. */
  async function devLog(kind: unknown, value: unknown): Promise<{ ok: true } | { error: string }> {
    if (kind === 'text') return textLog(value);
    if (!deps.recordDev) return { error: 'Recording is off.' };
    if (kind !== 'timing' && kind !== 'turn' && kind !== 'speech') return { error: 'There is no such log.' };
    const given = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const row: Record<string, unknown> = { at: new Date(deps.now()).toISOString() };
    const numbers = kind === 'timing'
      ? ['total_ms', 'handoff_ms', 'mic_ms', 'offer_ms', 'session_ms', 'connect_ms', 'preroll_ms']
      : kind === 'speech' ? ['priority', 'waited_ms'] : [];
    for (const key of numbers) {
      const v = given[key];
      row[key] = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
    }
    if (kind === 'turn') {
      row.screen_sent = given.screen_sent === true;
      row.why = typeof given.why === 'string' ? given.why.slice(0, 80) : null;
      row.own = given.own === true;
      row.front_app = typeof given.front_app === 'string' ? given.front_app.slice(0, 60) : null;
      for (const key of ['registered', 'accessibility', 'screen_recording']) row[key] = typeof given[key] === 'boolean' ? given[key] : null;
      for (const key of ['server_reason', 'helper']) row[key] = typeof given[key] === 'string' ? (given[key] as string).slice(0, 40) : null;
      row.capabilities = Array.isArray(given.capabilities) ? given.capabilities.filter((c) => typeof c === 'string').slice(0, 12).map((c) => String(c).slice(0, 40)) : [];
    }
    if (kind === 'speech') {
      // The speech arbiter: what started, was cut (and by what) or dropped (and why).
      for (const key of ['event', 'source', 'by', 'why']) row[key] = typeof given[key] === 'string' ? (given[key] as string).slice(0, 60) : null;
    }
    try {
      await deps.recordDev(kind === 'timing' ? 'call-timing.jsonl' : 'voice-turns.jsonl', `${JSON.stringify(row)}\n`);
      return { ok: true };
    } catch {
      return { error: "I couldn't write the log." };
    }
  }

  /* Dev only, for the voice test harness (COWORK_VOICE_RECORD_TEXT=1 as
     well as the recording folder): one row of what was said or heard, with
     its words, to voice-text.jsonl. Flat rows of strings, numbers, flags. */
  async function textLog(value: unknown): Promise<{ ok: true } | { error: string }> {
    const given = value as { event?: unknown } | null;
    if (given?.event === 'call_start') callFile = '';
    await trace(value);
    if (!deps.recordDev || !deps.recordText) return deps.callLog ? { ok: true } : { error: 'Recording is off.' };
    const row = devTextRow(value, deps.now());
    if (!row) return { error: 'There is no such log.' };
    try {
      await deps.recordDev('voice-text.jsonl', `${JSON.stringify(row)}\n`);
      return { ok: true };
    } catch {
      return { error: "I couldn't write the log." };
    }
  }

  /* Dev builds, always (owner retest: calls left no trace): one JSONL per
     call under the home's memory/voice_calls, of what the call heard, said,
     routed and did, and main's own moves (switches, raises, with Space ids
     and timings). Typed values never (callLogRow). A log never breaks the call. */
  let callFile = '';
  async function trace(value: unknown): Promise<void> {
    if (!deps.callLog) return;
    try {
      const row = callLogRow(value, deps.now());
      if (!row) return;
      if (!callFile) callFile = callLogFile(deps.now());
      await deps.callLog(callFile, `${JSON.stringify(row)}\n`);
    } catch { /* a log never breaks the call */ }
  }
  const traceMain = (event: string, fields: Record<string, unknown>) => { void trace({ event, source: 'main', ...fields }); };

  /* Where the person's attention is while they speak (computer-attention.ts): read on the helper
     (contract v1.9; a helper without it, the window list), a frame beside it. Never in the call's way. */
  const attentionReads = createAttention({
    read: async () => {
      const computer = deps.supported() ? deps.computer() : null;
      if (!computer) return null;
      try {
        return await computer.ops.attention();
      } catch {
        return computer.ops.windows().catch(() => null);
      }
    },
    now: () => deps.now(),
    frame: async (app) => {
      // Passive: never a permission prompt. Without Screen Recording, no frame.
      const computer = deps.supported() ? deps.computer() : null;
      if (!computer?.permissions().screen) return null;
      const shot = await look({ app }).catch(() => null);
      return shot?.image ? { image: shot.image, width: shot.width, height: shot.height } : null;
    },
    trace: (event, fields) => traceMain(event, fields),
  });
  async function attention(input: { op: 'start' | 'stop' | 'take' | 'discard'; words?: string; said?: { t: number; text: string }[] }): Promise<Record<string, unknown>> {
    if (input.op === 'start') return attentionReads.start();
    if (input.op === 'stop') return attentionReads.stop();
    if (input.op === 'discard') { attentionReads.discard(); return { ok: true }; }
    const take = attentionReads.take(String(input.words || ''), input.said ?? []);
    if (!take) return { none: true };
    // ENG-5836 teach: the anchors and the demonstration it showed, into the call's store for the planner.
    if (deps.store) {
      const said = (input.said?.length ? input.said : [{ t: take.at.t, text: String(input.words || '') }]).map((w) => ({ t: w.t, text: w.text }));
      for (const anchor of anchorsFrom(take.timeline, said)) deps.store.write({ kind: 'anchor', by: 'executor', anchor });
      const steps = demonstration(said, take.timeline).filter((st) => st.kind !== 'say');
      if (steps.length) deps.store.write({ kind: 'demonstration', by: 'executor', steps: demonstration(said, take.timeline) });
    }
    // Pointing words, and the window they looked at isn't the one in front now (another came up
    // while they spoke): that window back first, wherever it is, then the task acts on it.
    let restored = false;
    const computer = deps.supported() ? deps.computer() : null;
    if (take.deictic && take.at.window_id !== null && computer) {
      const now = attentionEntry(await computer.ops.attention().catch(() => null), deps.now());
      if (now.window_id !== null && now.window_id !== take.at.window_id) {
        const went = await moveDesktop(computer, { op: 'window', id: take.at.window_id, title: take.at.window });
        restored = went.ok === true;
        traceMain('attention_restore', { app: take.at.app, window_id: take.at.window_id, ok: restored, ms: went.ms ?? null });
      }
    }
    return {
      line: take.line,
      app: take.at.app,
      deictic: take.deictic,
      ...(take.last.focused?.selection || take.at.focused?.selection ? { selection: take.last.focused?.selection || take.at.focused?.selection } : {}),
      pointed: take.pointed.map(({ kind, role, name, app, words }) => ({ kind, role, name, app, words })),
      ...(take.frame ? { image: take.frame.image } : {}),
      restored,
    };
  }

  const stopActions = (): { ok: true } => { stops += 1; deps.v2.kill('stop'); deps.aimEnd?.('stopped'); return { ok: true }; };
  // Phase 6: the background lane's routing, for the renderer's plan loop.
  const backgroundRoute = (goal: string) => ({ background: BACKGROUND_WORDS.test(goal), connector: BACKGROUND_WORDS.test(goal) && connectorFirst(goal), consented: /\b(?:when I'?m done|when you can)\b/i.test(goal) });
  // Windows key names (ctrl for cmd) for v2's keys on a PC.
  const onPc = (): boolean => (deps.platform ?? process.platform) === 'win32';
  const store = deps.store ?? null;
  return { store, canvas: deps.canvas ?? null, map, apiCall, noteAskedCall, widgetStep, makeDesktop, removeDesktop, backgroundRoute, planGiven, runActions, fastStep, windowStep, carryWindow, menuPath, tabTo, selectOption, stopActions, attention, clipboard, observe, actBody, confirm, confirmSpoken, askSpoken, askBefore, setAskBefore, showOrb, setShowOrb, askAntonScreen, setAskAntonScreen, aimStage, dismissConfirm, record, screen, look, windowShot, apps, resolve, browser, front, bringToFront, focusBack, rememberResult, recentResults, devLog, tabs, notePlace, desktop, goToWindow };
}

/** A generating widget's HUD entry as the renderer sent it, checked; null when it isn't one. */
export function hudEntryOf(value: unknown): HudEntry | null {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || typeof v.key !== 'string' || !v.key || typeof v.text !== 'string' || !v.text.trim()) return null;
  const kind = HUD_KINDS.find((k) => k === v.kind) ?? 'other';
  const status = v.status === 'done' || v.status === 'failed' ? v.status : 'running';
  return { key: v.key.slice(0, 80), kind, icon: typeof v.icon === 'string' ? v.icon.slice(0, 20) : '', text: v.text.slice(0, 600), status };
}

/** What the call says after a fast step: what happened, in a few words. */
export function fastLine(kind: string, args: Record<string, unknown>, app: string): string {
  const it = app || 'it';
  const lines: Record<string, string> = {
    'window.minimize': `Minimized ${it}.`, 'window.maximize': `Maximized ${it}.`, 'window.restore': `Brought ${it} back.`,
    'window.tile': `Moved ${it} to the ${String(args.side ?? '')}.`, 'desktop.switch': 'On that desktop.', 'tab.switch': `On the ${String(args.title ?? '')} tab.`,
    'pointer.scroll': `Scrolled ${String(args.direction ?? '')}.`, 'teach.repeat': `Did the same for the next ${String(args.times ?? '')}.`, 'widgets.clear': 'Cleared the widgets.', 'desktop.create': 'A new desktop is ready.', 'desktop.remove': 'Removed the desktop I made.', 'clip.copy': 'Copied.', 'clip.paste': 'Pasted.', 'window.cycle': 'Next window.', 'app.hide': 'Hidden.',
  };
  return lines[kind] ?? 'Done.';
}

/** A request group as the store keeps it (ENG-5836): an overflow entry, recallable, never run on its own. */
export function groupOf(raw: unknown): { id: string; goal: string; state: string } {
  const g = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const text = (v: unknown, most: number) => (typeof v === 'string' ? v.slice(0, most) : '');
  return { id: text(g.id, 80), goal: text(g.goal, 400), state: text(g.state, 20) || 'overflow' };
}
const PRESS_KINDS = new Set(['element.press', 'element.click', 'pointer.click', 'pointer.double_click']);
/** A window's title-bar button: the helper's `window_button` role (v1.12), or an older helper's
 * button named by its Accessibility description ("zoom button", "full screen button"...). */
export function isWindowButton(item: { role?: unknown; name?: unknown }): boolean {
  if (item.role === 'window_button') return true;
  return item.role === 'button' && /^(?:close|minimi[sz]e|zoom|full ?screen|enter full ?screen|exit full ?screen) button$/i.test(String(item.name ?? '').trim());
}
const WINDOW_STEP_OPS = new Set(['move', 'resize', 'frame', 'tile', 'maximize', 'minimize', 'restore', 'close', 'raise']);

/* One verified press (the owner's 04:35 call: "Pressed acmehub_daily_stats", "No, you didn't"). A press is said only
   after the screen changed: the front window's title or app, the focus, the element's value, a menu or dialog that
   opened, rows that came or went. Chromium and Electron apps take an Accessibility press on many rows as done and do
   nothing, so their navigation rows are clicked with the pointer from the start. */
// Long enough for a chat app's channel switch to render and its title to follow (Slack's can take over a second).
export const PRESS_VERIFY_MS = 2000;
/** Whether a step-by-step voice experiment is on (COWORK_VOICE_STEP_MODE or COWORK_VOICE_LOOP is 1 or true). */
export const voiceStepsOn = (env: Record<string, string | undefined>): boolean =>
  /^(?:1|true)$/i.test(env.COWORK_VOICE_STEP_MODE ?? '') || /^(?:1|true)$/i.test(env.COWORK_VOICE_LOOP ?? '');
const PRESS_POLL_MS = 150;
const CHROMIUM_APPS = /^(?:slack|google chrome|chrome|chromium|brave browser|microsoft edge|arc|vivaldi|opera|visual studio code|code|cursor|discord|microsoft teams|teams|notion|figma|obsidian|spotify|linear|whatsapp|signal|postman)$/i;
const NAV_ROLES = /^(?:row|cell|link|treeitem|listitem|outlinerow)$/i;
// A press on a text field only focuses it; nothing to verify.
const TEXT_ROLES = /^(?:textfield|textarea|searchfield|combobox|securetextfield)$/i;
/** Whether a press on `role` in `app` goes as a pointer click from the start (a Chromium or Electron app's row). */
export function pointerFirst(app: string, role: string): boolean {
  return CHROMIUM_APPS.test(String(app || '').trim()) && NAV_ROLES.test(String(role || ''));
}
export interface PressState { app: string; title: string; focused: string; value: string; layers: string; count: number; target?: string }
/** What a press can change, from a read of the window and the window in front. */
export function pressStateOf(items: HelperItem[], target: { role: string; name?: string | null }, front: { app?: string; title?: string } | null): PressState {
  const same = items.filter((i) => i.role === target.role && clip(i.name, MAX_LABEL_CHARS) === clip(target.name, MAX_LABEL_CHARS));
  const focused = items.find((i) => i.focused);
  return {
    app: String(front?.app ?? ''), title: String(front?.title ?? ''), target: `${target.role}|${clip(target.name, MAX_LABEL_CHARS)}`,
    focused: focused ? `${focused.role}|${clip(focused.name, MAX_LABEL_CHARS)}` : '',
    value: same.length === 1 ? String(same[0].secure ? '' : same[0].value ?? '') : '',
    layers: [...new Set(items.map((i) => `${i.layer ?? ''}|${i.dialog ?? ''}`).filter((l) => l !== '|'))].sort().join(','),
    count: items.length,
  };
}
/**
 * What changed between two press states, or '' (a couple of rows that came or went counts). The focus moving onto the
 * pressed element itself is no change: a click focuses what it hits, opened or not. A title whose unread badge moved
 * is the same title. `opens` (a Chromium or Electron app's navigation row, pressed with the pointer): only another
 * app, another title or rows that came or went show it opened; its own highlight, value or a hover layer never do
 * (the owner's simple-mode call: a Slack row "verified" with the title and the read unchanged).
 */
export function pressChange(a: PressState, b: PressState, { opens = false }: { opens?: boolean } = {}): string {
  if (a.app !== b.app) return 'app';
  if (!sameStableTitle(a.title, b.title)) return 'title';
  if (Math.abs(a.count - b.count) >= 2) return 'count';
  if (opens) return '';
  if (a.focused !== b.focused && !(b.focused && b.focused === b.target)) return 'focus';
  if (a.value !== b.value) return 'value';
  if (a.layers !== b.layers) return 'layers';
  return '';
}
/** Whether the screen changed between two press states (pressChange). */
export const pressChanged = (a: PressState, b: PressState, opts: { opens?: boolean } = {}): boolean => Boolean(pressChange(a, b, opts));

/* The pane a scroll means when none is named (the owner's 04:35 call: "scroll up a little" scrolled Slack's sidebar):
   the window's main content, never a sidebar. The sidebar is the leftmost column of five rows or more; the content is
   what lies to its right, its middle. With no sidebar, the middle of the whole read. */
export function mainPanePoint(items: HelperItem[]): { x: number; y: number } | null {
  const all = items.filter((i) => Number.isFinite(i.x) && Number.isFinite(i.y));
  if (!all.length) return null;
  const rows = all.filter((i) => /^(?:button|row|cell|link|treeitem|listitem|outlinerow)$/i.test(i.role) && i.name);
  const cols = new Map<number, HelperItem[]>();
  for (const i of rows) { const k = Math.round(i.x / 40); cols.set(k, [...(cols.get(k) ?? []), i]); }
  const xs0 = all.map((i) => i.x);
  const left = Math.min(...xs0);
  const right = Math.max(...all.map((i) => i.x + (i.w ?? 0) / 2));
  const col = [...cols.entries()].filter(([, v]) => v.length >= 5).sort((a, b) => a[0] - b[0])[0]?.[1];
  // A sidebar is a column on the left side of the window, not the window's one list.
  const edge = col ? Math.max(...col.map((i) => i.x + (i.w ?? 0) / 2)) : null;
  const content = edge !== null && edge < left + (right - left) * 0.5 ? all.filter((i) => i.x > edge) : [];
  const pool = content.length >= 3 ? content : all;
  const xs = pool.map((i) => i.x); const ys = pool.map((i) => i.y);
  return { x: Math.round((Math.min(...xs) + Math.max(...xs)) / 2), y: Math.round((Math.min(...ys) + Math.max(...ys)) / 2) };
}

/** How long a background goal waits for the person to be idle before it gives up (and says so). */
export const BACKGROUND_WAIT_MS = 120_000;

/** IPC.COMPUTER_NAV: `op` observe | act_body | confirm | dismiss_confirm | record | screen | look_at_screen | apps | resolve_app, for the app's own main frame only. */
export function registerComputerNav(
  ipc: { handle: (channel: string, fn: (event: { senderFrame: unknown }, ...args: unknown[]) => unknown) => void },
  channel: string,
  window: () => { isDestroyed: () => boolean; webContents: { mainFrame: unknown } } | null,
  nav: ReturnType<typeof createComputerNav>,
): void {
  ipc.handle(channel, async (event, op: unknown, args: unknown) => {
    const win = window();
    const fromApp = !!win && !win.isDestroyed() && event.senderFrame !== null && event.senderFrame === win.webContents.mainFrame;
    if (!fromApp) throw new Error('refused');
    const given = (args && typeof args === 'object' ? args : {}) as Record<string, unknown>;
    if (op === 'observe') return nav.observe(typeof given.app === 'string' ? given.app : '', given.window === true, given.quiet === true, given.fresh === true, given.text === true);
    if (op === 'tabs') {
      const n = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : 0);
      return nav.tabs(typeof given.app === 'string' ? given.app.slice(0, 120) : '', given.op === 'switch' ? 'switch' : 'list', n(given.window), n(given.tab));
    }
    // `confirmed` and `ask` from the window are not read: main keeps both.
    if (op === 'act_body') return nav.actBody(given.body);
    if (op === 'confirm_spoken') return nav.confirmSpoken();
    if (op === 'voice_ask') return nav.askSpoken(typeof given.target === 'string' ? given.target.slice(0, 20) : '');
    // Settings › Computer control › Ask before: kept by main.
    if (op === 'ask_before') return { ask: nav.askBefore() };
    if (op === 'show_orb') return { on: nav.showOrb() };
    if (op === 'set_show_orb') return { on: nav.setShowOrb(given.on !== false) };
    if (op === 'ask_anton_screen') return { on: nav.askAntonScreen() };
    if (op === 'set_ask_anton_screen') return { on: nav.setAskAntonScreen(given.on === true) };
    if (op === 'aim_stage') {
      if (given.stage === 'think' || given.stage === 'ask' || given.stage === 'look' || given.stage === 'clear') nav.aimStage(given.stage);
      return { ok: true };
    }
    // Only the switches given change (a window that hasn't read main's yet sends just the one it changed).
    if (op === 'set_ask_before') {
      const ask = given.ask && typeof given.ask === 'object' ? given.ask as Record<string, unknown> : {};
      const now = nav.askBefore();
      return { ask: nav.setAskBefore({ delete: typeof ask.delete === 'boolean' ? ask.delete : now.delete, buy: typeof ask.buy === 'boolean' ? ask.buy : now.buy, send: typeof ask.send === 'boolean' ? ask.send : now.send }) };
    }
    if (op === 'confirm') {
      return nav.confirm(
        typeof given.summary === 'string' ? given.summary : '',
        typeof given.target === 'string' ? given.target : '',
        typeof given.countdown_s === 'number' && Number.isFinite(given.countdown_s) ? given.countdown_s : CONFIRM_COUNTDOWN_S,
      );
    }
    if (op === 'dismiss_confirm') return nav.dismissConfirm();
    if (op === 'record') return nav.record(given.step);
    if (op === 'screen') return nav.screen();
    if (op === 'look_at_screen') {
      return nav.look({
        ...(typeof given.display === 'number' && Number.isFinite(given.display) ? { display: given.display } : {}),
        ...(typeof given.app === 'string' && given.app.trim() ? { app: given.app.trim().slice(0, 120) } : {}),
        ownSensitive: ownWindowMayShowSecret(given.own_sensitive),
      });
    }
    if (op === 'apps') return nav.apps(given.running === true ? { running: true, most: STEP_APPS_MAX } : {});
    if (op === 'timing') return nav.devLog('timing', given.timing);
    if (op === 'turn_debug') return nav.devLog('turn', given.turn);
    if (op === 'speech_debug') return nav.devLog('speech', given.speech);
    if (op === 'voice_text') return nav.devLog('text', given.row);
    if (op === 'resolve_app') return nav.resolve(typeof given.name === 'string' ? given.name.slice(0, 120) : '');
    if (op === 'resolve_browser') return nav.browser();
    if (op === 'front_app') return nav.front();
    if (op === 'focus_back') return nav.focusBack({ take: given.take === true });
    if (op === 'bring_to_front') return nav.bringToFront(typeof given.name === 'string' ? given.name.slice(0, 120) : '', { words: typeof given.words === 'string' ? given.words.slice(0, 500) : '' });
    if (op === 'go_to_window') return nav.goToWindow(typeof given.name === 'string' ? given.name.slice(0, 120) : '', typeof given.words === 'string' ? given.words.slice(0, 500) : '');
    if (op === 'desktop') {
      const index = typeof given.index === 'number' && Number.isInteger(given.index) && given.index > 0 && given.index < 20 ? given.index : undefined;
      const to = typeof given.to === 'number' && Number.isInteger(given.to) && given.to > 0 && given.to < 100 ? given.to : undefined;
      const space = typeof given.space === 'number' && Number.isSafeInteger(given.space) && given.space > 0 ? given.space : undefined;
      return nav.desktop({ ...(index ? { index } : {}), ...(to ? { to } : {}), ...(space ? { space } : {}), ...(given.step === 1 || given.step === -1 ? { step: given.step } : {}), other: given.other === true, scan: given.scan === true });
    }
    if (op === 'attention') {
      const which = given.op === 'start' || given.op === 'stop' || given.op === 'take' || given.op === 'discard' ? given.op : null;
      if (!which) return { error: "That step wasn't one I can take." };
      const said = Array.isArray(given.said)
        ? given.said.slice(-60).filter((w): w is { t: number; text: string } => !!w && typeof w === 'object' && typeof (w as { t?: unknown }).t === 'number' && typeof (w as { text?: unknown }).text === 'string')
          .map((w) => ({ t: w.t, text: w.text.slice(0, 500) }))
        : [];
      return nav.attention({ op: which, words: typeof given.words === 'string' ? given.words.slice(0, 500) : '', said });
    }
    if (op === 'clipboard') {
      const which = given.op === 'read' || given.op === 'write' || given.op === 'copy' || given.op === 'paste' ? given.op : null;
      if (!which) return { error: "That step wasn't one I can take." };
      return nav.clipboard({ op: which, ...(typeof given.text === 'string' ? { text: given.text } : {}), ...(typeof given.n === 'number' && Number.isInteger(given.n) ? { n: given.n } : {}) });
    }
    // ENG-5836 (contract v1.10): a window's own steps, a menu path, a tab by title, a pop-up's option.
    if (op === 'window_step') {
      const which = typeof given.op === 'string' && WINDOW_STEP_OPS.has(given.op) ? given.op : null;
      if (!which) return { error: "That step wasn't one I can take." };
      const n = (k: string) => (typeof given[k] === 'number' && Number.isFinite(given[k]) && Math.abs(given[k] as number) < 100_000 ? { [k]: given[k] as number } : {});
      return nav.windowStep(typeof given.name === 'string' ? given.name.slice(0, 120) : '', typeof given.words === 'string' ? given.words.slice(0, 500) : '',
        { op: which, ...n('x'), ...n('y'), ...n('width'), ...n('height'), ...(typeof given.side === 'string' ? { side: given.side.slice(0, 20) } : {}) });
    }
    if (op === 'menu_path') return nav.menuPath(typeof given.name === 'string' ? given.name.slice(0, 120) : '', Array.isArray(given.path) ? given.path.filter((p): p is string => typeof p === 'string') : []);
    if (op === 'tab_to') return nav.tabTo(typeof given.app === 'string' ? given.app.slice(0, 120) : '', typeof given.title === 'string' ? given.title.slice(0, 200) : '');
    if (op === 'select_option') {
      if (typeof given.n !== 'number' || !Number.isInteger(given.n)) return { error: "That step wasn't one I can take." };
      return nav.selectOption(given.n, typeof given.option === 'string' ? given.option.slice(0, 200) : '');
    }
    // computer-map.1: L0, plus the focused window's structure (1) and elements (2); `structure_only` for a census.
    if (op === 'window_shot') return nav.windowShot(typeof given.app === 'string' ? given.app.trim().slice(0, 120) : '');
    if (op === 'map') return nav.map(given.level === 0 || given.level === 1 ? given.level : 2, given.structure_only === true);
    // computer-api.1: one tool call over the map's refs ({call: {tool, args}, confirmed}); the call is checked there.
    if (op === 'api_call') {
      const call = given.call && typeof given.call === 'object' ? given.call as Record<string, unknown> : null;
      if (!call || typeof call.tool !== 'string') return { error: "That step wasn't one I can take." };
      return nav.apiCall({ tool: call.tool.slice(0, 40), args: call.args && typeof call.args === 'object' ? call.args as Record<string, unknown> : {} }, given.confirmed === true, { quick: given.quick === true });
    }
    // The step loop's question about a computer-api call (the server's ask, or "Want me to send it?"): only a call
    // asked about can run confirmed.
    if (op === 'api_ask') {
      const call = given.call && typeof given.call === 'object' ? given.call as Record<string, unknown> : null;
      if (!call || typeof call.tool !== 'string') return { error: "That step wasn't one I can take." };
      return nav.noteAskedCall({ tool: call.tool.slice(0, 40), args: call.args && typeof call.args === 'object' ? call.args as Record<string, unknown> : {} });
    }
    if (op === 'plan_given') return nav.planGiven(typeof given.app === 'string' ? given.app.slice(0, 120) : '');
    if (op === 'run_actions') {
      const actions = (Array.isArray(given.actions) ? given.actions : []).filter((a): a is RuntimeAction => !!a && typeof a === 'object' && typeof (a as { kind?: unknown }).kind === 'string' && typeof (a as { id?: unknown }).id === 'string')
        .map((a) => ({ id: a.id.slice(0, 40), lane: 'fg' as const, kind: a.kind.slice(0, 40), ...(a.args && typeof a.args === 'object' ? { args: a.args } : {}), ...(a.target && typeof a.target === 'object' ? { target: a.target } : {}) }));
      return nav.runActions(actions, typeof given.goal_id === 'string' ? given.goal_id.slice(0, 80) : '', { background: given.background === true, consented: given.consented === true, anton: given.anton === true });
    }
    if (op === 'desktop_create') return nav.makeDesktop(typeof given.group === 'string' ? given.group.slice(0, 80) : '');
    if (op === 'desktop_remove') return nav.removeDesktop(typeof given.space === 'number' ? given.space : undefined, typeof given.group === 'string' ? given.group.slice(0, 80) : '');
    if (op === 'widget_show') {
      const canvas = nav.canvas;
      const card = given.card && typeof given.card === 'object' ? given.card as Record<string, unknown> : null;
      const artifact = card?.artifact && typeof card.artifact === 'object' ? card.artifact as Record<string, unknown> : null;
      if (!canvas || !card || typeof artifact?.path !== 'string' || !artifact.path) return { ok: false };
      const num = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);
      const shown: WidgetCard = {
        card_id: String(card.card_id ?? '').slice(0, 120) || `card-${Date.now()}`, goal_id: String(card.goal_id ?? '').slice(0, 80),
        ...(typeof card.project === 'string' ? { project: card.project.slice(0, 120) } : {}), kind: String(card.kind ?? 'widget').slice(0, 40),
        title: String(card.title ?? '').slice(0, 200), width: num(card.width, 240, 1600, 480), height: num(card.height, 160, 1200, 360), t: Date.now(),
        artifact: { path: artifact.path.slice(0, 2000), ...(typeof artifact.mtime === 'number' ? { mtime: artifact.mtime } : {}), ...(typeof artifact.draftUrl === 'string' ? { draftUrl: artifact.draftUrl.slice(0, 2000) } : {}) },
      };
      const id = canvas.show(shown);
      nav.store?.write({ kind: 'widget', by: 'canvas', goal_id: shown.goal_id, widget: { id, card_id: shown.card_id, kind: shown.kind, title: shown.title } });
      return { ok: id !== null, id };
    }
    if (op === 'background_route') return nav.backgroundRoute(typeof given.goal === 'string' ? given.goal.slice(0, 2000) : '');
    if (op === 'store_write') {
      // The renderer writes only what the conversation and the planner own.
      const kind = typeof given.kind === 'string' ? given.kind : '';
      const by = given.by === 'conversation' || given.by === 'planner' ? given.by : null;
      if (!by || !nav.store) return { ok: false };
      return { ok: Boolean(nav.store.write({ kind: kind as never, by, ...(typeof given.text === 'string' ? { text: given.text } : {}), ...(typeof given.goal_id === 'string' ? { goal_id: given.goal_id.slice(0, 80) } : {}), ...(given.plan && typeof given.plan === 'object' ? { plan: given.plan } : {}), ...(kind === 'group' ? { group: groupOf(given.group) } : {}), ...(kind === 'goal' && (given.status === 'done' || given.status === 'failed' || given.status === 'asked') ? { status: given.status } : {}), ...(kind === 'goal' && (given.tier === 'act' || given.tier === 'think' || given.tier === 'agent') ? { tier: given.tier } : {}), ...(kind === 'goal' && typeof given.after === 'string' && given.after ? { after: given.after.slice(0, 80) } : {}) })) };
    }
    // ENG-5836 P4: the voice feed, one card per goal of the call (the store's), grouped as the canvas groups them.
    if (op === 'feed') {
      const model = createCanvasModel({ x: 0, y: 0, width: 1, height: 1 });
      const now = Date.now();
      const cards = cardsFromStore(nav.store?.recent(STORE_MOST) ?? []);
      for (const card of cards) model.apply({ op: 'card', card }, { typing: false, now });
      return { groups: model.feed({ typing: false, now }), cards };
    }
    if (op === 'store_recent') return { events: nav.store?.recent(typeof given.n === 'number' ? Math.min(200, Math.max(1, given.n)) : 50) ?? [] };
    if (op === 'fast_step') return nav.fastStep(typeof given.text === 'string' ? given.text.slice(0, 200) : '');
    // W1: the operator's widget tools (widget_show / widget_close / widget_move / widget_change) and a widget request
    // that came as operate_computer (`text`): the widget commands, never the planner.
    if (op === 'widget_op') {
      const text = typeof given.text === 'string' ? given.text.slice(0, 200) : '';
      const title = typeof given.title === 'string' ? given.title.slice(0, 120) : '';
      const name = title ? nameWordsList(title).join(' ') : '';
      const tool = typeof given.tool === 'string' ? given.tool : '';
      const heard = text ? widgetIntent(text) : null;
      if (heard?.op === 'change') return nav.widgetStep({ op: 'show', name: heard.name }, heard.change);
      const intent: WidgetIntent | null = text ? heard
        : tool === 'widget_show' ? { op: 'show', name }
        : tool === 'widget_close' ? { op: 'close', name, all: given.all === true }
        : tool === 'widget_move' ? { op: 'move', name, to: given.to === 'here' || given.to === 'desktop' ? given.to : 'all', ...(typeof given.desktop === 'number' ? { desktop: Math.max(1, Math.round(given.desktop)) } : {}) }
        : tool === 'widget_change' ? { op: 'show', name }
        : tool === 'widget_minimize' ? { op: 'minimize', name }
        : tool === 'widget_restore' ? { op: 'restore', name }
        : null;
      // W5: a scroll or a press inside the widget, said from what its page reads back.
      if (!text && (tool === 'widget_scroll' || tool === 'widget_click' || tool === 'widget_set')) {
        const canvas = nav.canvas;
        if (!canvas) return { handled: false };
        const label = typeof given.label === 'string' ? given.label.slice(0, 120) : '';
        const value = typeof given.value === 'number' || typeof given.value === 'string' ? String(given.value).slice(0, 200) : '';
        const input: WidgetInput = tool === 'widget_scroll'
          ? { op: 'scroll', dir: given.dir === 'up' ? 'up' : 'down', amount: given.amount === 'bit' || given.amount === 'top' || given.amount === 'bottom' ? given.amount : 'page' }
          : tool === 'widget_set' ? { op: 'set', label, value } : { op: 'click', label };
        if (input.op === 'click' && !input.label.trim()) return { handled: true, error: 'What should I press in the widget?' };
        if (input.op === 'set' && !value) return { handled: true, error: 'What value should it have?' };
        const done = await canvas.input(name, input);
        if (!done) return { handled: true, error: name ? `No widget called "${title}" is open.` : 'No widget is open.' };
        const said = widgetInputLine(input, done.reads);
        return { handled: true, ok: said.ok, kind: `widget.${input.op}`, line: said.line, ...(said.ok ? {} : { error: said.line }) };
      }
      if (!intent) return { handled: false };
      const change = tool === 'widget_change' && typeof given.change === 'string' ? given.change.slice(0, 2000) : '';
      if (tool === 'widget_change' && !change.trim()) return { handled: true, error: 'What should change in the widget?' };
      return nav.widgetStep(intent, change, given.send !== false);
    }
    // W4: a widget being made for a task: its window now, its progress, its end.
    if (op === 'widget_generating') {
      const canvas = nav.canvas;
      const goalId = typeof given.goal_id === 'string' ? given.goal_id.slice(0, 80) : '';
      if (!canvas || !goalId) return { ok: false };
      return { ok: canvas.generating({ goal_id: goalId, title: typeof given.title === 'string' ? given.title.slice(0, 80) : '' }) !== null };
    }
    if (op === 'widget_progress') {
      const canvas = nav.canvas;
      const goalId = typeof given.goal_id === 'string' ? given.goal_id.slice(0, 80) : '';
      if (!canvas || !goalId) return { ok: false };
      // Entries (a step's own, updated in place as it grows and ends); else the older shape, one line each.
      const entries = Array.isArray(given.entries) ? given.entries.map(hudEntryOf).filter((e): e is HudEntry => e !== null).slice(0, 40) : [];
      const lines = !entries.length && Array.isArray(given.lines) ? given.lines.filter((l): l is string => typeof l === 'string').slice(0, 20) : [];
      const status = given.status === 'done' || given.status === 'failed' ? given.status : undefined;
      let ok = false;
      for (const entry of entries) ok = canvas.progress(goalId, { entry, status: 'running' }) || ok;
      for (const line of lines) ok = canvas.progress(goalId, { line: line.slice(0, 200), status: 'running' }) || ok;
      if (status) ok = canvas.progress(goalId, { status, ...(typeof given.reason === 'string' ? { reason: given.reason.slice(0, 300) } : {}) }) || ok;
      return { ok };
    }
    /* The floating widgets open now, by title only (minimized ones say so), for the operator's tools (the owner's 06:38
       call: "switch tabs" went to widget_change with no widget open). Never a widget's content. Null: no canvas. */
    if (op === 'widget_list') {
      const canvas = nav.canvas;
      if (!canvas) return { widgets: null };
      const minimized = new Set(canvas.docked().map((d) => d.id));
      return { widgets: canvas.list().slice(0, 12).map((w) => ({ title: String(w.title ?? '').slice(0, 120), ...(minimized.has(w.id) ? { minimized: true } : {}) })) };
    }
    if (op === 'widget_shows_for') return { shows: Boolean(nav.canvas?.showsFor(typeof given.goal_id === 'string' ? given.goal_id : '')) };
    // Whether this main runs v2: every main from ENG-5836 on does. A newer window on an older main that has no
    // v2 asks this, and hears nothing.
    if (op === 'v2_state') return { on: true };
    // The person's stop: v2 kills what runs within a tick.
    if (op === 'stop_actions') return nav.stopActions();
    if (op === 'remember_result') return nav.rememberResult(given.result);
    if (op === 'recent_results') return nav.recentResults();
    return { error: `There is no operation ${String(op)}.` };
  });
}
