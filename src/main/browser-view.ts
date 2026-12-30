/*
 * One tab of the in-app browser: an Electron WebContentsView, a child of the
 * app's window, on the account's browser profile.
 *
 * The pane's tab is placed over the pane's stage; every other tab stays laid
 * out at the stage's size but hidden, so the agent can read and act in it.
 * Page reads run in an isolated world (browser-page-script.ts) and answer
 * 409 page_busy when the page doesn't answer in time. A read Electron holds
 * behind a document that reached dom-ready but still loads (a hung ad script)
 * stops that loading once, and the page says so (`stopped`). Agent steps attach the
 * debugger for the step only (browser-input.ts). Screenshots are captured
 * without showing a hidden tab (browser-screenshot.ts).
 *
 * After a click, type, press or select, the tab waits for the page to react
 * (settleAfterStep): a new main-frame document the step started is waited for
 * until its DOMContentLoaded, not until its resources load, then the page's
 * nodes and text must go quiet with no document or fetch the step started
 * still in flight (browser-requests.ts).
 *
 * Popups become tabs of the same task, keeping window.opener for sign-in
 * flows, and only right after an agent step or the person's own input. A
 * site's sign-in prompt (HTTP authentication) goes to the person in the pane,
 * and a site that asks for a client certificate gets none.
 *
 * When the person takes the browser, a step in flight ends at once: its
 * input stops, and its waits, a navigation's included, answer 409
 * human_in_control.
 */

import { type BrowserWindow, type Certificate, type HandlerDetails, type Input, nativeImage, type Session, type WebContents, WebContentsView, type WindowOpenHandlerResponse } from 'electron';
import { diagnostic } from '../shared/diagnostics';
import {
  BridgeError, FRAGMENT_CHARS, FRAGMENT_LEVELS, type InspectAnswer, type InspectRequest, type PageSnapshot, type SliderStop, STEP_TIMEOUT_MS, type StepRequest,
} from '../shared/browser-contract';
import { type AgentInput, type Pacing, type Point, realPacing, runStep, type StepHost, withAgentInput } from './browser-input';
import {
  challengesFrom,
  type ChangeCount,
  type FieldMark,
  type FocusFieldResult,
  type FocusResult,
  type InspectResult,
  type LocateResult,
  PAGE_READ_TIMEOUT_MS,
  PAGE_WORLD_ID,
  pageAnswer,
  pageWorldSource,
  type PageWorldRequest,
  type PointControl,
  type QuietResult,
  type RawSnapshot,
  type SelectResult,
  type SliderReading,
  type SliderTrack,
  type Suggestions,
  type TypingFocus,
  type TypingTarget,
} from './browser-page-script';
import { browserViewPreferences, guardNavigation, navigationAllowed, refusedDestination } from './browser-profile';
import type { PageRequests } from './browser-requests';
import { CLOSE_UP_SCROLL_QUIET_MS, closeUpTarget, renderCloseUp, renderScreenshot, type Screenshot, screenshotScale } from './browser-screenshot';
import type { TabFactory, TabHooks, TabView, ViewBounds } from './browser-sessions';
import { isLetterKey } from '../shared/letter-key';
import type { UserTerminalChord } from '../shared/user-terminal-chords';
import { ctrlChordOf, takeUserTerminalChord } from './factory/user-terminal-keys';

/* A navigation the agent asks for answers once the page loads, or after this
   long with the page still loading; anton reads the page either way. It is
   shorter than STEP_TIMEOUT_MS, so a slow load answers 200, not page_blocked. */
export const NAVIGATION_WAIT_MS = 30_000;
const MAX_ELEMENTS = 300;
/** The post-step wait never runs longer, nor past STEP_TIMEOUT_MS from the step's start. */
export const POST_STEP_WAIT_MS = 6_000;
/* A main-frame navigation that starts this soon after a step is the step's. */
const NAVIGATION_START_MS = 150;
/* Main's own limit on a quiet request: Electron holds isolated-world scripts
   while the main frame loads, so the page's own limit may never get to run. */
export const QUIET_HOLD_MS = 3_500;
/** A request the step started stops holding the wait after this long: a
    long poll or a hung call would hold every step. A site's results query
    can take longer than 1 s. */
export const STEP_REQUEST_MS = 3_000;
/* How often the wait for requests looks again, so one that stops counting
   by age ends it. */
const REQUEST_RECHECK_MS = 250;
/* How long the wait asks the page for its change count before it learns nothing. */
const CHANGE_COUNT_MS = 500;
/* How long a read waits for Electron to run it before it stops a document's
   loading that is past dom-ready. */
const HELD_READ_MS = 2_000;
/* After a stop, the page's quiet before the read is made again. */
const STOPPED_QUIET_MS = 1_000;

function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(onTimeout()), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const tookOver = () => new BridgeError('human_in_control', 'The person took over the browser.');
const pageClosedItself = () => new BridgeError('tab_not_found', 'The tab closed itself during the step, as a sign-in popup does once it is done. Another tab of the task is active now.');

/* The main frame's navigations since a step began: how many new documents
   started, and whether the latest one is over: it reached dom-ready, or the
   tab stopped loading without a document (a download, a 204). */
class StepWatch {
  readonly startedAt = Date.now();
  starts = 0;
  ready = false;
  private wakers: Array<() => void> = [];

  started(): void {
    this.starts += 1;
    this.ready = false;
    this.wake();
  }

  navigationEnded(): void {
    if (!this.starts) return;
    this.ready = true;
    this.wake();
  }

  /* Something a waiter checks changed: one of the step's requests ended. */
  poke(): void {
    this.wake();
  }

  /* Resolves true once `done` holds, false when `ms` runs out or `signal` aborts. */
  async until(done: () => boolean, ms: number, signal: AbortSignal): Promise<boolean> {
    const end = Date.now() + ms;
    while (!done()) {
      const left = end - Date.now();
      if (left <= 0 || signal.aborted) return false;
      let timer: NodeJS.Timeout | undefined;
      let onAbort: () => void = () => {};
      await new Promise<void>((resolve) => {
        timer = setTimeout(resolve, left);
        onAbort = resolve;
        signal.addEventListener('abort', onAbort, { once: true });
        this.wakers.push(resolve);
      });
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
    return true;
  }

  private wake(): void {
    const wakers = this.wakers;
    this.wakers = [];
    for (const wake of wakers) wake();
  }
}

/* What Electron's loadURL rejects with: Chromium's error name, and the
   address that failed, which is a redirect's target when the redirect failed. */
interface LoadError {
  code?: string;
  url?: string;
}

/* The Terminal panel's chord a press is, or null: Cmd+J or Cmd+T alone on
   macOS, and the panel's Ctrl keys elsewhere (user-terminal-chords.ts). */
function terminalChordOf(input: Input): UserTerminalChord | null {
  if (input.isComposing) return null;
  if (process.platform !== 'darwin') {
    return ctrlChordOf(input);
  }
  if (!input.meta || input.control || input.shift) return null;
  return isLetterKey(input, 'j') ? 'toggle' : isLetterKey(input, 't') ? 'new' : null;
}

function hostOf(address: string): string | null {
  try {
    return new URL(address).host;
  } catch {
    return null;
  }
}

/* Runs `work` unless `signal` has aborted, and answers 409 human_in_control
   as soon as it does. */
function unlessTakenOver<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(tookOver());
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(tookOver());
    signal.addEventListener('abort', abort, { once: true });
    work().then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/**
 * Where a parked tab sits: the stage's size, above and left of the window
 * with only its bottom-right pixel inside the window's top-left corner.
 * Chromium lays a view out only while it overlaps its window: one hidden with
 * setVisible(false), or placed wholly outside, keeps a zero-sized viewport
 * (or its old size), and the agent can't read or click it. That one pixel
 * sits under the window's rounded corner on macOS.
 */
export function parkedBounds(bounds: ViewBounds): ViewBounds {
  return { x: -(bounds.width - 1), y: -(bounds.height - 1), width: bounds.width, height: bounds.height };
}

/** What every tab needs from the host. */
export interface TabContext {
  /** The app's window, the tabs' parent. */
  window(): BrowserWindow | null;
  /** The account's browser profile session. */
  session(): Session;
  /** Tells the host which tab owns a page, for downloads. */
  register(contents: WebContents, hooks: TabHooks): void;
  /** The profile's requests in flight, by page. */
  requests(): PageRequests | null;
}

export class ElectronTab implements TabView {
  private readonly view: WebContentsView;
  private mouse: Point | null = null;
  /* The step in flight, which abortInput ends. */
  private step: AbortController | null = null;
  /* The main frame's navigations since the last step began, for settleAfterStep. */
  private stepWatch: StepWatch | null = null;
  /* The post-step wait in flight, which abortInput ends. */
  private settling: AbortController | null = null;
  private closed = false;
  private closedByPage = false;
  /* The current main-frame document: past dom-ready, and whether its loading was stopped (unheld). */
  private documentState = { ready: false, stopped: false };

  constructor(private readonly ctx: TabContext, private readonly hooks: TabHooks, url: string | null, adopted?: WebContentsView) {
    this.view = adopted ?? new WebContentsView({ webPreferences: browserViewPreferences(ctx.session()) });
    const contents = this.view.webContents;
    ctx.register(contents, hooks);
    guardNavigation(contents);
    contents.setWindowOpenHandler((details) => this.openPopup(details));
    const changed = () => hooks.changed();
    contents.on('did-start-loading', changed);
    contents.on('did-stop-loading', changed);
    contents.on('did-navigate', changed);
    contents.on('did-navigate-in-page', changed);
    contents.on('page-title-updated', changed);
    contents.on('render-process-gone', changed);
    // The page closed itself (window.close()), and the view no longer holds it.
    contents.once('destroyed', () => {
      if (this.closed) return;
      this.closed = true;
      this.closedByPage = true;
      this.step?.abort();
      this.settling?.abort();
      ctx.window()?.contentView.removeChildView(this.view);
      hooks.pageClosed(this);
    });
    contents.on('did-navigate', () => {
      this.documentState = { ready: false, stopped: false };
      this.keepClicks();
    });
    contents.on('dom-ready', () => {
      this.documentState.ready = true;
      this.watchSecrets();
      this.keepClicks();
      this.stepWatch?.navigationEnded();
    });
    contents.on('did-stop-loading', () => this.stepWatch?.navigationEnded());
    contents.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      // The old document's dom-ready no longer counts: a stop would cancel the navigation.
      this.documentState.ready = false;
      this.stepWatch?.started();
    });
    contents.on('did-frame-navigate', (_event, _url, _status, _statusText, isMainFrame) => {
      if (isMainFrame) this.watchSecrets();
    });
    /* Only the person's keys reach this listener. The agent's, which the
       debugger sends, go straight to the page (e2e/in-app-browser.spec.ts
       checks it). */
    contents.on('before-input-event', (event, input) => {
      hooks.personInput();
      if (input.type !== 'keyDown' || input.alt) return;
      /* Outside macOS the app menu's Close (the windowMenu role in app.ts) is
         Control+W, so closing a site's tab as a browser does would close the
         app's window, and every task's browser with it. The pane keeps the
         key. */
      if (process.platform !== 'darwin' && input.control && isLetterKey(input, 'w')) {
        event.preventDefault();
        return;
      }
      /* The window's own key handler can't see this view's keys, so main
         sends the Terminal's chord to the window while it shows the
         Terminal. */
      const chord = terminalChordOf(input);
      if (chord && takeUserTerminalChord(ctx.window(), chord, input.isAutoRepeat)) {
        event.preventDefault();
        return;
      }
      /* The person's reload chord, Command+R on macOS and Control+R
         elsewhere, reloads the site as a browser does, past the cache with
         Shift. The app menu's View > Reload and Force Reload (app.ts) take
         the same chords and act on whichever contents has focus, which is
         this view while the person types in it; a reload of the app's own UI
         would hide the browser and clear its registration (browser-host.ts).
         The pane claims the chord and reloads the site itself, so that never
         rests on which contents the menu finds focused. */
      const reloadModifier = process.platform === 'darwin' ? input.meta : input.control;
      if (reloadModifier && isLetterKey(input, 'r')) {
        event.preventDefault();
        if (input.shift) contents.reloadIgnoringCache();
        else contents.reload();
      }
    });
    contents.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown') hooks.personInput();
    });
    contents.on('login', (event, _details, authInfo, callback) => {
      event.preventDefault();
      hooks.login({
        host: authInfo.host,
        respond: (answer) => (answer ? callback(answer.username, answer.password) : callback()),
      });
    });
    /* Electron's default answers with the first certificate in the OS store,
       which tells any site that asks who the person is. Continue with none:
       the callback takes no certificate, as the app event's typing says,
       though this event's typing asks for one. */
    contents.on('select-client-certificate', (event, _url, _list, callback) => {
      event.preventDefault();
      (callback as (certificate?: Certificate) => void)();
    });
    ctx.window()?.contentView.addChildView(this.view);
    if (!adopted) {
      contents.loadURL(url ?? 'about:blank').catch((error: unknown) => {
        diagnostic('main.browser-view', 'INFO', 'browser_view_first_page_did_not_load', error);
      });
    }
  }

  private get contents(): WebContents {
    return this.view.webContents;
  }

  /* window.open: a tab in this task when it follows input, refused otherwise.
     Electron builds the popup's page from overrideBrowserWindowOptions before
     createWindow runs, and a view given an existing page ignores its own
     preferences, so the lockdown goes there. The page keeps its opener's
     session. */
  private openPopup(details: HandlerDetails): WindowOpenHandlerResponse {
    if (this.closed || !navigationAllowed(details.url) || !this.hooks.popupAllowed()) return { action: 'deny' };
    const { session: _session, ...lockdown } = browserViewPreferences(this.ctx.session());
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { webPreferences: lockdown },
      createWindow: (options) => {
        const view = new WebContentsView({
          webContents: (options as { webContents?: WebContents }).webContents,
          webPreferences: browserViewPreferences(this.ctx.session()),
        });
        this.hooks.adopt(new ElectronTab(this.ctx, this.hooks, null, view));
        return view.webContents;
      },
    };
  }

  url(): string {
    return this.contents.getURL();
  }

  title(): string {
    return this.contents.getTitle();
  }

  loading(): boolean {
    return this.contents.isLoading();
  }

  canGoBack(): boolean {
    return this.contents.navigationHistory.canGoBack();
  }

  canGoForward(): boolean {
    return this.contents.navigationHistory.canGoForward();
  }

  /* Runs `request` in the page's isolated world. Electron holds the script
     until the page stops loading. */
  private runInWorld<T>(request: PageWorldRequest): Promise<T> {
    return this.contents.executeJavaScriptInIsolatedWorld(PAGE_WORLD_ID, [{ code: pageWorldSource(request) }]) as Promise<T>;
  }

  /* A read, which answers 409 page_busy when the page doesn't answer in time. */
  private inWorld<T>(request: PageWorldRequest): Promise<T> {
    return withTimeout(
      this.unheld<T>(request),
      PAGE_READ_TIMEOUT_MS,
      () => new BridgeError('page_busy', 'the page did not answer in time; it may still be loading, or a dialog may be open'),
    );
  }

  /* Runs `request`. When Electron still holds it after HELD_READ_MS, the
     document is past dom-ready and still loads, its loading stops once so
     the request runs. The stop ends the page's other requests too, results
     included, so a page read waits for the page to go quiet and reads again. */
  private async unheld<T>(request: PageWorldRequest): Promise<T> {
    const running = this.runInWorld<T>(request);
    const answered = await Promise.race([running.then(() => true), sleep(HELD_READ_MS).then(() => false)]);
    if (answered || !this.stopLoading()) return running;
    if (request.kind !== 'snapshot') return running;
    await running;
    await this.runInWorld<QuietResult>({ kind: 'quiet', again: true, maxMs: STOPPED_QUIET_MS });
    return this.runInWorld<T>(request);
  }

  /* Whether it stopped the current document's loading: once, past dom-ready,
     and never while a person holds the browser, whose own submit may be loading. */
  private stopLoading(): boolean {
    const state = this.documentState;
    if (state.stopped || !state.ready || this.contents.isDestroyed() || !this.contents.isLoading()) return false;
    if (this.hooks.humanHolds()) return false;
    state.stopped = true;
    this.contents.stop();
    diagnostic('main.browser-view', 'INFO', 'browser_view_stopped_held_load');
    return true;
  }

  /* The addresses of every frame below the main one. Nothing runs in them. */
  private subframeUrls(): string[] {
    const main = this.contents.mainFrame;
    return main.framesInSubtree.filter((frame) => frame !== main).map((frame) => frame.url);
  }

  async read(maxText: number): Promise<PageSnapshot> {
    const raw = await this.inWorld<RawSnapshot>({ kind: 'snapshot', maxText, maxElements: MAX_ELEMENTS });
    const answer = pageAnswer(raw, challengesFrom(this.subframeUrls(), raw.frames));
    return this.documentState.stopped ? { ...answer, stopped: true } : answer;
  }

  /** Starts the page's secret-field watch on its current document
      (browser-page-script.ts). Electron holds the script until the page
      stops loading, however long that takes, so the watch has no read's time
      limit. A failure is logged, never thrown. */
  watchSecrets(): void {
    const watch = async () => {
      if (!this.closed && !this.contents.isDestroyed()) await this.runInWorld<unknown>({ kind: 'watch' });
    };
    watch().catch((error: unknown) => {
      diagnostic('main.browser-view', 'INFO', 'browser_view_secret_watch_did_not_start', error);
    });
  }

  /* On Linux, a site's own drag region outlives its page in a window with no
     native title bar, and then no view of the window gets clicks
     (electron/electron#54743), so a site declares none. */
  private keepClicks(): void {
    if (process.platform !== 'linux') return;
    this.contents.insertCSS('* { -webkit-app-region: no-drag !important; }', { cssOrigin: 'user' }).catch((error: unknown) => {
      diagnostic('main.browser-view', 'INFO', 'browser_view_drag_region_not_cleared', error);
    });
  }

  /* Where the agent's mouse starts in a tab it hasn't used yet. */
  private async viewportCenter(): Promise<Point> {
    const viewport = await this.inWorld<{ width: number; height: number }>({ kind: 'viewport' });
    return { x: viewport.width / 2, y: viewport.height / 2 };
  }

  /* One step's view of the tab. Every page call, pause, wait and navigation
     wait in it ends with 409 human_in_control once `signal` aborts. */
  private stepHost(signal: AbortSignal): StepHost {
    const inStep = <T>(request: PageWorldRequest) => unlessTakenOver(signal, () => this.inWorld<T>(request));
    const pacing: Pacing = { sleep: (ms) => unlessTakenOver(signal, () => realPacing.sleep(ms)), random: realPacing.random };
    return {
      pacing,
      page: {
        locate: (id, reveal) => inStep<LocateResult>({ kind: 'locate', id, reveal }),
        // Its own short wait: the wait after the step (settleAfterStep) still runs as it does.
        quiet: async (maxMs) => { await inStep<QuietResult>({ kind: 'quiet', again: true, maxMs }); },
        focusedSecret: async () => (await inStep<{ secret: boolean }>({ kind: 'focusedSecret' })).secret,
        typingFocus: (id) => inStep<TypingFocus>({ kind: 'typingFocus', id }),
        suggestions: (id) => inStep<Suggestions>({ kind: 'suggestions', id }),
        focusField: (id, select) => inStep<FocusFieldResult>({ kind: 'focusField', id, select }),
        markFields: (id) => inStep<FieldMark>({ kind: 'markFields', id }),
        typingTarget: (id, select) => inStep<TypingTarget>({ kind: 'typingTarget', id, select }),
        focus: (id, editing) => inStep<FocusResult>({ kind: 'focus', id, editing }),
        select: (id, values) => inStep<SelectResult>({ kind: 'select', id, values }),
        slider: (id) => inStep<SliderReading>({ kind: 'slider', id }),
        sliderTrack: (id) => inStep<SliderTrack>({ kind: 'sliderTrack', id }),
        viewport: () => inStep<{ width: number; height: number }>({ kind: 'viewport' }),
        atPoint: (at) => inStep<PointControl>({ kind: 'atPoint', x: at.x, y: at.y }),
      },
      nav: {
        load: (url) => unlessTakenOver(signal, () => this.load(url)),
        back: () => unlessTakenOver(signal, () => this.back()),
        forward: () => unlessTakenOver(signal, () => this.forward()),
        reload: () => unlessTakenOver(signal, () => this.reload()),
      },
      withInput: async <T>(run: (input: AgentInput) => Promise<T>) => {
        if (signal.aborted) throw tookOver();
        const start = this.mouse ?? (await unlessTakenOver(signal, () => this.viewportCenter()));
        // The person may have taken over while the page answered.
        if (signal.aborted) throw tookOver();
        const { result, mouse } = await withAgentInput(this.contents.debugger, start, pacing, run);
        this.mouse = mouse;
        return result;
      },
    };
  }

  async act(request: StepRequest): Promise<SliderStop | void> {
    const step = new AbortController();
    this.step = step;
    this.stepWatch = new StepWatch();
    const waitMs = request.step.action === 'wait' ? request.step.ms : 0;
    try {
      return await withTimeout(runStep(this.stepHost(step.signal), request), STEP_TIMEOUT_MS + waitMs, () => {
        this.abortInput();
        return new BridgeError('page_blocked', 'the page stopped answering during the step; a dialog may be open for the person to close');
      });
    } catch (error) {
      if (step.signal.aborted && !(error instanceof BridgeError && error.code === 'page_blocked')) {
        throw this.closedByPage ? pageClosedItself() : tookOver();
      }
      throw error;
    } finally {
      if (this.step === step) this.step = null;
    }
  }

  /** Waits for the page to react to the step that just ran: a new main-frame
      document it started until DOMContentLoaded, then a quiet page; with
      none started within NAVIGATION_START_MS, a quiet page. Requests count
      only from the step to the document's first quiet: later ones follow
      the redraw (tracking, experiments), not the step. Never throws,
      and never runs past POST_STEP_WAIT_MS or STEP_TIMEOUT_MS from the
      step's start; abortInput ends it. */
  async settleAfterStep(): Promise<void> {
    const watch = this.stepWatch;
    if (!watch || this.closed) return;
    const settling = new AbortController();
    this.settling = settling;
    const end = Date.now() + Math.max(0, Math.min(POST_STEP_WAIT_MS, STEP_TIMEOUT_MS - (Date.now() - watch.startedAt)));
    const left = () => end - Date.now();
    const signal = settling.signal;
    const requests = this.ctx.requests();
    const contentsId = this.contents.id;
    let firstQuiet = null as { starts: number; at: number } | null;
    const pending = () => requests?.pending(contentsId, watch.startedAt, firstQuiet?.at ?? Infinity, STEP_REQUEST_MS) ?? 0;
    const stopWatching = requests?.watch(contentsId, () => watch.poke());
    try {
      await watch.until(() => watch.starts > 0, Math.min(NAVIGATION_START_MS, left()), signal);
      while (left() > 0 && !signal.aborted) {
        if (watch.starts > 0 && !(await watch.until(() => watch.ready, left(), signal))) return;
        const starts = watch.starts;
        const again = firstQuiet?.starts === starts;
        const outcome = await Promise.race([
          this.runInWorld<QuietResult>({ kind: 'quiet', again }),
          watch.until(() => watch.starts !== starts, Math.min(QUIET_HOLD_MS, left()), signal),
        ]);
        // A new document started while the page was settling: wait for it instead.
        if (watch.starts !== starts) continue;
        if (!again) firstQuiet = { starts, at: Date.now() };
        /* Quiet, but a fetch the step started may still bring what it asked
           for: wait for it, then for the page to go quiet again. */
        if (pending() > 0) {
          const changesBefore = this.changeCount();
          while (pending() > 0 && watch.starts === starts && left() > 0 && !signal.aborted) {
            await watch.until(() => pending() === 0 || watch.starts !== starts, Math.min(REQUEST_RECHECK_MS, left()), signal);
          }
          if (pending() > 0 && watch.starts === starts) return;
          if (requests && watch.starts === starts && !signal.aborted) {
            const agedOut = requests.agedOut(contentsId, watch.startedAt, firstQuiet?.at ?? Infinity, STEP_REQUEST_MS, hostOf(this.contents.getURL()));
            if (agedOut.length) await this.learnBackground(requests, agedOut, changesBefore, left());
          }
          continue;
        }
        if (typeof outcome === 'object' && outcome.capped) diagnostic('main.browser-view', 'INFO', 'browser_view_quiet_cap');
        return;
      }
    } catch (error) {
      diagnostic('main.browser-view', 'INFO', 'browser_view_post_step_wait_failed', error);
    } finally {
      stopWatching?.();
      if (this.settling === settling) this.settling = null;
      if (this.stepWatch === watch) this.stepWatch = null;
    }
  }

  /* The page's change count, or null when the page did not answer. */
  private changeCount(): Promise<number | null> {
    return this.runInWorld<ChangeCount>({ kind: 'changes' }).then((answer) => answer.count, () => null);
  }

  /* Requests the wait held on until their age limit while the page made no
     node or text change only report on it: the profile stops counting their
     endpoints. A count the page did not give in time learns nothing. */
  private async learnBackground(requests: PageRequests, endpoints: string[], changesBefore: Promise<number | null>, leftMs: number): Promise<void> {
    const counts = await Promise.race([
      Promise.all([changesBefore, this.changeCount()]),
      sleep(Math.min(CHANGE_COUNT_MS, leftMs)).then(() => null),
    ]);
    if (!counts || counts[0] === null || counts[0] !== counts[1]) return;
    requests.learnBackground(endpoints);
    diagnostic('main.browser-view', 'INFO', 'browser_view_request_learned_background');
  }

  async screenshot(annotate: boolean, quality: number, element?: number): Promise<Screenshot> {
    if (element !== undefined) {
      const area = await closeUpTarget(
        element,
        (reveal) => this.inWorld<LocateResult>({ kind: 'locate', id: element, reveal }),
        async () => { await this.runInWorld<QuietResult>({ kind: 'quiet', again: true, maxMs: CLOSE_UP_SCROLL_QUIET_MS }); },
      );
      const image = await this.contents.capturePage(area, { stayHidden: true });
      return renderCloseUp(image, area, quality, element);
    }
    const raw = annotate ? await this.inWorld<RawSnapshot>({ kind: 'snapshot', maxText: 0, maxElements: MAX_ELEMENTS }) : null;
    const viewport = raw?.viewport ?? await this.inWorld<{ width: number; height: number }>({ kind: 'viewport' });
    const image = await this.contents.capturePage(undefined, { stayHidden: true });
    return renderScreenshot(image, viewport.width, raw?.boxes ?? null, quality, (data, size) => nativeImage.createFromBitmap(data, size));
  }

  async inspect(request: InspectRequest): Promise<InspectAnswer> {
    let target: { id: number } | { x: number; y: number };
    if ('element' in request.target) {
      target = { id: request.target.element };
    } else {
      const viewport = await this.inWorld<{ width: number; height: number }>({ kind: 'viewport' });
      const scale = request.coords === 'screenshot' ? screenshotScale(viewport.width) : 1;
      const { x, y } = request.target;
      target = { x: x * scale, y: y * scale };
      if (target.x >= viewport.width || target.y >= viewport.height) {
        throw new BridgeError('bad_request', `the point (${x}, ${y}) is outside the page's view`);
      }
    }
    const result = await this.inWorld<InspectResult>({ kind: 'inspect', target, maxChars: FRAGMENT_CHARS, maxLevels: FRAGMENT_LEVELS });
    if (!result.ok) {
      if ('element' in request.target) throw new BridgeError('stale_element', `element ${request.target.element} is no longer on the page`);
      throw new BridgeError('bad_request', 'nothing on the page is at that point');
    }
    return { url: result.url, html: result.html, elements: result.elements, truncated: result.truncated };
  }

  async load(url: string): Promise<void> {
    const refused = refusedDestination(url);
    if (refused) throw new BridgeError('bad_request', refused);
    try {
      await Promise.race([this.contents.loadURL(url), sleep(NAVIGATION_WAIT_MS)]);
    } catch (error) {
      const { code = '', url: failed } = error as LoadError;
      // ERR_ABORTED: the page moved on to another address itself.
      if (code === 'ERR_ABORTED') return;
      /* ERR_BLOCKED_BY_CLIENT: the profile's request listener
         (configureBrowserSession in browser-profile.ts) refused the address,
         or the one it redirected to, which the answer names. */
      if (code === 'ERR_BLOCKED_BY_CLIENT') {
        // refusedDestination has parsed `url` already.
        const host = hostOf(failed ?? url) ?? new URL(url).host;
        throw new BridgeError('bad_request', `navigation to ${host} is blocked in this browser`);
      }
      throw new BridgeError('bad_request', `could not open ${url}${code ? ` (${code})` : ''}`);
    }
  }

  private async settle(): Promise<void> {
    if (!this.contents.isLoading()) await sleep(250);
    if (!this.contents.isLoading()) return;
    await Promise.race([
      new Promise<void>((resolve) => this.contents.once('did-stop-loading', () => resolve())),
      sleep(NAVIGATION_WAIT_MS),
    ]);
  }

  async back(): Promise<void> {
    if (!this.contents.navigationHistory.canGoBack()) return;
    this.contents.navigationHistory.goBack();
    await this.settle();
  }

  async forward(): Promise<void> {
    if (!this.contents.navigationHistory.canGoForward()) return;
    this.contents.navigationHistory.goForward();
    await this.settle();
  }

  async reload(): Promise<void> {
    this.contents.reload();
    await this.settle();
  }

  show(bounds: ViewBounds): void {
    if (this.closed) return;
    this.view.setBounds(bounds);
    // Adding a child it already has moves it to the top.
    this.ctx.window()?.contentView.addChildView(this.view);
    this.view.setVisible(true);
  }

  /* Off screen but laid out at the stage's size (parkedBounds). */
  park(bounds: ViewBounds): void {
    if (this.closed) return;
    this.view.setBounds(parkedBounds(bounds));
    this.view.setVisible(true);
  }

  abortInput(): void {
    if (this.closed) return;
    /* Ended whether or not the debugger is attached yet: a step reading the
       page before its input, or waiting, stops too. */
    this.step?.abort();
    this.settling?.abort();
    const dbg = this.contents.debugger;
    if (dbg.isAttached()) dbg.detach();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.abortInput();
    this.ctx.window()?.contentView.removeChildView(this.view);
    if (!this.contents.isDestroyed()) this.contents.close();
  }
}

export function electronTabFactory(ctx: TabContext): TabFactory {
  return { create: (hooks, url) => new ElectronTab(ctx, hooks, url) };
}
