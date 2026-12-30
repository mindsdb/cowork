import type { BrowserWindow, Session, WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANTON_REQUEST_TIMEOUT_MS, parseStepRequest, STEP_TIMEOUT_MS, type StepRequest } from '../shared/browser-contract';
import type { TabHooks } from './browser-sessions';
import { PAGE_READ_TIMEOUT_MS, PAGE_WORLD_ID } from './browser-page-script';
import { PageRequests } from './browser-requests';

/* A WebContentsView whose page answers the isolated-world reads the tab sends. */
const electron = vi.hoisted(() => {
  class FakeContents {
    listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
    openHandler: ((details: { url: string }) => unknown) | null = null;
    attached = false;
    attaches = 0;
    sent: string[] = [];
    destroyed = false;
    url = 'about:blank';
    world: unknown[] = [];
    /* What the page answers to a `changes` request. */
    changes = 0;
    id = 7;
    mainFrame = { framesInSubtree: [] as unknown[] };
    navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack: vi.fn(), goForward: vi.fn() };
    debugger = {
      attach: () => {
        this.attached = true;
        this.attaches += 1;
      },
      detach: () => { this.attached = false; },
      isAttached: () => this.attached,
      sendCommand: async (method: string) => {
        if (!this.attached) throw new Error('detached');
        this.sent.push(method);
        return {};
      },
    };
    on(name: string, cb: (...args: unknown[]) => void) {
      (this.listeners[name] ??= []).push(cb);
      return this;
    }
    once(name: string, cb: (...args: unknown[]) => void) {
      return this.on(name, cb);
    }
    setWindowOpenHandler(handler: (details: { url: string }) => unknown) {
      this.openHandler = handler;
    }
    loadURL = vi.fn(async (url: string) => { this.url = url; });
    getURL() { return this.url; }
    getTitle() { return 'Title'; }
    loading = false;
    isLoading() { return this.loading; }
    stop = vi.fn(() => { this.loading = false; });
    isDestroyed() { return this.destroyed; }
    insertCSS = vi.fn<(css: string, options?: { cssOrigin?: string }) => Promise<string>>(async () => 'css-key');
    close() { this.destroyed = true; }
    reload = vi.fn();
    reloadIgnoringCache = vi.fn();
    executeJavaScriptInIsolatedWorld = vi.fn(async (world: number, scripts: Array<{ code: string }>) => {
      this.world.push(world);
      const code = scripts[0].code;
      if (code.includes('"kind":"viewport"')) return { width: 800, height: 600 };
      if (code.includes('"kind":"locate"')) {
        return { found: true, box: { x: 10, y: 10, width: 100, height: 20 }, shown: true, inViewport: true, covered: false, secret: false, disabled: false, tag: 'button', viewport: { width: 800, height: 600 } };
      }
      if (code.includes('"kind":"focusedSecret"')) return { secret: false };
      if (code.includes('"kind":"watch"')) return { ok: true };
      if (code.includes('"kind":"changes"')) return { count: this.changes };
      return { url: this.url, title: 'Title', scroll: { y: 0, height: 600, viewport: 600 }, elements: [], text: '', truncated: false, frames: [], boxes: [], grids: [], sections: [], cards: [], dialog: null, viewport: { width: 800, height: 600 } };
    });
  }
  class WebContentsView {
    webContents: FakeContents;
    visible = true;
    bounds: unknown = null;
    options: unknown;
    constructor(options: { webContents?: FakeContents } = {}) {
      this.options = options;
      this.webContents = options.webContents ?? new FakeContents();
    }
    setVisible(visible: boolean) { this.visible = visible; }
    setBounds(bounds: unknown) { this.bounds = bounds; }
  }
  return { WebContentsView, FakeContents, nativeImage: { createFromBitmap: vi.fn() } };
});

vi.mock('electron', () => ({ WebContentsView: electron.WebContentsView, nativeImage: electron.nativeImage }));

const diagnostics = vi.hoisted(() => ({ diagnostic: vi.fn() }));
vi.mock('../shared/diagnostics', () => diagnostics);

const { ElectronTab, NAVIGATION_WAIT_MS, POST_STEP_WAIT_MS, QUIET_HOLD_MS, STEP_REQUEST_MS } = await import('./browser-view');
const { setUserTerminalAvailable } = await import('./factory/user-terminal-keys');
const { IPC } = await import('../shared/ipc-channels');

type Contents = InstanceType<typeof electron.FakeContents>;

function stepOf(body: Record<string, unknown>): StepRequest {
  const parsed = parseStepRequest(body);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.value;
}

/* The tab's isolated-world requests of one kind. */
const worldCalls = (contents: Contents, kind: string) =>
  contents.executeJavaScriptInIsolatedWorld.mock.calls.filter(([, scripts]) => scripts[0].code.includes(`"kind":"${kind}"`));

function onPlatform(platform: NodeJS.Platform, run: () => void): void {
  const original = process.platform;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    run();
  } finally {
    Object.defineProperty(process, 'platform', { value: original, configurable: true });
  }
}

function setup(popupAllowed = false) {
  const window = { contentView: { addChildView: vi.fn(), removeChildView: vi.fn() }, isDestroyed: () => false, webContents: { send: vi.fn() } };
  const hooks: TabHooks = {
    changed: vi.fn(),
    personInput: vi.fn(),
    popupAllowed: vi.fn(() => popupAllowed),
    adopt: vi.fn(),
    pageClosed: vi.fn(),
    login: vi.fn(),
    download: vi.fn(),
    personHolds: vi.fn(() => false),
    humanHolds: vi.fn(() => false),
    sessionId: vi.fn(() => 't-a'),
  };
  /* The profile's request events, which the test sends itself. */
  const net: Record<'send' | 'done' | 'fail', (details: object) => void> = { send: () => {}, done: () => {}, fail: () => {} };
  const requestSession = {
    webRequest: {
      onSendHeaders: (listener: (details: object) => void) => { net.send = listener; },
      onCompleted: (listener: (details: object) => void) => { net.done = listener; },
      onErrorOccurred: (listener: (details: object) => void) => { net.fail = listener; },
    },
  };
  const requests = new PageRequests(requestSession as unknown as Session);
  const ctx = { window: () => window as unknown as BrowserWindow, session: () => ({}) as Session, register: vi.fn(), requests: () => requests };
  const tab = new ElectronTab(ctx, hooks, 'https://a.test/');
  const view = window.contentView.addChildView.mock.calls[0][0] as InstanceType<typeof electron.WebContentsView>;
  return { tab, hooks, window, view, contents: view.webContents as Contents, ctx, net };
}

describe('ElectronTab', () => {
  it("refuses to load MindsHub's own hosts or a metadata address for the agent", async () => {
    const { tab, contents } = setup();
    const before = (contents.loadURL as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    await expect(tab.load('https://console.mindshub.ai/')).rejects.toMatchObject({ code: 'bad_request', message: "MindsDB's sign-in and app hosts are blocked in this browser" });
    await expect(tab.load('http://169.254.169.254/')).rejects.toMatchObject({ code: 'bad_request' });
    expect((contents.loadURL as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(before);
  });

  it('builds a locked-down view in the window and loads the page', () => {
    const { view, contents, ctx } = setup();
    expect((view.options as { webPreferences: Record<string, unknown> }).webPreferences).toMatchObject({ sandbox: true, devTools: false, contextIsolation: true });
    expect(contents.loadURL).toHaveBeenCalledWith('https://a.test/');
    expect(ctx.register).toHaveBeenCalledWith(contents, expect.anything());
    expect(Object.keys(contents.listeners)).toEqual(expect.arrayContaining(['will-navigate', 'will-redirect', 'login', 'before-input-event']));
  });

  it('tells the session when the page closes itself, and not when the tab closes it', () => {
    const selfClosed = setup();
    selfClosed.view.webContents = undefined as unknown as Contents;
    selfClosed.contents.listeners.destroyed[0]();
    // Compared by reference: printing a tab would call its inspect() with no request.
    const closedTabs = vi.mocked(selfClosed.hooks.pageClosed).mock.calls.map(([tab]) => tab === selfClosed.tab);
    expect(closedTabs).toEqual([true]);
    expect(selfClosed.window.contentView.removeChildView).toHaveBeenCalledWith(selfClosed.view);
    selfClosed.tab.close();
    expect(selfClosed.window.contentView.removeChildView).toHaveBeenCalledTimes(1);

    const closedByTab = setup();
    closedByTab.tab.close();
    closedByTab.contents.listeners.destroyed[0]();
    expect(closedByTab.hooks.pageClosed).not.toHaveBeenCalled();
  });

  it('refuses a popup without recent input, and makes a tab of one that follows input', () => {
    const quiet = setup(false);
    expect(quiet.contents.openHandler!({ url: 'https://pop.test/' })).toEqual({ action: 'deny' });
    const busy = setup(true);
    expect(busy.contents.openHandler!({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' });
    const allowed = busy.contents.openHandler!({ url: 'https://pop.test/' }) as {
      action: string;
      overrideBrowserWindowOptions: { webPreferences: Record<string, unknown> };
      createWindow: (o: unknown) => WebContents;
    };
    expect(allowed.action).toBe('allow');
    // Electron builds the popup's page from these; the view it is wrapped in ignores its own.
    const popupPreferences = allowed.overrideBrowserWindowOptions.webPreferences;
    expect(popupPreferences).toMatchObject({ sandbox: true, contextIsolation: true, devTools: false, safeDialogs: true, backgroundThrottling: false, spellcheck: false });
    expect(popupPreferences).not.toHaveProperty('session');
    const guest = new electron.FakeContents();
    expect(allowed.createWindow({ webContents: guest })).toBe(guest);
    expect(busy.hooks.adopt).toHaveBeenCalledTimes(1);
    expect(guest.loadURL).not.toHaveBeenCalled();
  });

  it('reads the page in its own isolated world, never the page\'s', async () => {
    const { tab, contents } = setup();
    const page = await tab.read(100);
    expect(page).toMatchObject({ url: 'https://a.test/', challenges: [] });
    expect(page).not.toHaveProperty('boxes');
    expect(contents.world).toEqual([PAGE_WORLD_ID]);
  });

  it('reports a check frame from the frame tree without running script in it', async () => {
    const { tab, contents } = setup();
    const frame = { url: 'https://challenges.cloudflare.com/cdn-cgi/x', executeJavaScript: vi.fn() };
    contents.mainFrame.framesInSubtree = [contents.mainFrame, frame];
    const page = await tab.read(100);
    expect(page.challenges).toEqual([{ host: 'challenges.cloudflare.com', kind: 'cloudflare' }]);
    expect(frame.executeJavaScript).not.toHaveBeenCalled();
  });

  it.each([['linux', 1], ['darwin', 0], ['win32', 0]] as const)('on %s, clears each document\'s own drag region %i time(s) as it loads', (platform, times) => {
    const real = process.platform;
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      const { contents } = setup();
      contents.listeners['dom-ready'][0]();
      expect(contents.insertCSS).toHaveBeenCalledTimes(times);
      // From the moment a new page is on screen, not only once it is parsed.
      contents.listeners['did-navigate'].forEach((navigated: (...args: unknown[]) => void) => navigated());
      expect(contents.insertCSS).toHaveBeenCalledTimes(2 * times);
      if (times) expect(contents.insertCSS).toHaveBeenCalledWith(expect.stringContaining('no-drag !important'), { cssOrigin: 'user' });
    } finally { Object.defineProperty(process, 'platform', { value: real }); }
  });

  it('starts the secret-field watch as each document loads, and when asked', () => {
    const { tab, contents } = setup();
    contents.listeners['dom-ready'][0]();
    contents.listeners['did-frame-navigate'][0]({}, 'https://a.test/next', 200, 'OK', true);
    contents.listeners['did-frame-navigate'][0]({}, 'https://ads.test/', 200, 'OK', false);
    tab.watchSecrets();
    expect(worldCalls(contents, 'watch')).toHaveLength(3);
    expect(contents.world.every((world) => world === PAGE_WORLD_ID)).toBe(true);
  });

  it('starts the watch once a slow page stops loading, past a read\'s time limit, and reports no failure', async () => {
    const { contents } = setup();
    // Electron holds isolated-world script until the page stops loading.
    contents.executeJavaScriptInIsolatedWorld.mockImplementationOnce(() => new Promise((resolve) => {
      contents.once('did-stop-loading', () => resolve({ ok: true }));
    }));
    diagnostics.diagnostic.mockClear();
    vi.useFakeTimers();
    try {
      contents.listeners['dom-ready'][0]();
      // A slow image keeps the page loading past a read's time limit.
      await vi.advanceTimersByTimeAsync(PAGE_READ_TIMEOUT_MS + 5_000);
      for (const listener of contents.listeners['did-stop-loading']) listener();
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      vi.useRealTimers();
    }
    expect(worldCalls(contents, 'watch')).toHaveLength(1);
    expect(diagnostics.diagnostic).not.toHaveBeenCalled();
  });

  it('never throws when the watch cannot start', async () => {
    const { tab, contents } = setup();
    contents.executeJavaScriptInIsolatedWorld.mockRejectedValueOnce(new Error('the frame went away'));
    expect(() => tab.watchSecrets()).not.toThrow();
    contents.executeJavaScriptInIsolatedWorld.mockImplementationOnce(() => {
      throw new Error('Object has been destroyed');
    });
    expect(() => tab.watchSecrets()).not.toThrow();
    // A closed tab doesn't ask its page at all.
    tab.close();
    tab.watchSecrets();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(worldCalls(contents, 'watch')).toHaveLength(2);
  });

  it('attaches the debugger for one step and detaches after it', async () => {
    const { tab, contents } = setup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await tab.act(stepOf({ action: 'click', element: 1 }));
    } finally {
      vi.useRealTimers();
    }
    expect(contents.attached).toBe(false);
    expect(contents.sent).toContain('Input.dispatchMouseEvent');
  });

  it('detaches the debugger at once when the person takes over', async () => {
    const { tab, contents } = setup();
    contents.debugger.attach();
    tab.abortInput();
    expect(contents.attached).toBe(false);
  });

  it('ends a wait at once when the person takes over, though no debugger is attached', async () => {
    const { tab } = setup();
    vi.useFakeTimers();
    try {
      const running = tab.act(stepOf({ action: 'wait', ms: 30_000 }));
      tab.abortInput();
      await expect(running).rejects.toMatchObject({ code: 'human_in_control' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends a step whose page closes itself without saying the person took over', async () => {
    const { tab, contents, view } = setup();
    vi.useFakeTimers();
    try {
      const running = tab.act(stepOf({ action: 'wait', ms: 30_000 }));
      view.webContents = undefined as unknown as Contents;
      contents.listeners.destroyed[0]();
      await expect(running).rejects.toMatchObject({ code: 'tab_not_found' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends a navigation still loading when the person takes over', async () => {
    const { tab, contents } = setup();
    contents.loadURL.mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers();
    try {
      const running = tab.act(stepOf({ action: 'navigate', url: 'https://intranet.test/' }));
      // A sign-in prompt hands the browser to the person mid-load.
      tab.abortInput();
      await expect(running).rejects.toMatchObject({ code: 'human_in_control' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('never attaches when the person takes over while a first step reads the viewport', async () => {
    const { tab, contents } = setup();
    let answer: (viewport: { width: number; height: number }) => void = () => {};
    contents.executeJavaScriptInIsolatedWorld.mockImplementationOnce(() => new Promise<{ width: number; height: number }>((resolve) => { answer = resolve; }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const running = tab.act(stepOf({ action: 'click', element: 1 }));
      tab.abortInput();
      answer({ width: 800, height: 600 });
      await expect(running).rejects.toMatchObject({ code: 'human_in_control' });
    } finally {
      vi.useRealTimers();
    }
    expect(contents.attaches).toBe(0);
    expect(contents.sent).toEqual([]);
  });

  it('ends a first step at once when the person takes over while the page has not answered its viewport read', async () => {
    const { tab, contents } = setup();
    contents.executeJavaScriptInIsolatedWorld.mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers();
    try {
      const running = tab.act(stepOf({ action: 'click', element: 1 }));
      let outcome: unknown = 'still waiting';
      running.catch((error: unknown) => { outcome = error; });
      tab.abortInput();
      // No time passes: the read's own time limit plays no part.
      await vi.advanceTimersByTimeAsync(0);
      expect(outcome).toMatchObject({ code: 'human_in_control' });
    } finally {
      vi.useRealTimers();
    }
    expect(contents.attaches).toBe(0);
  });

  it("ends a step the page blocks with page_blocked while anton's client still waits, with room for an included page read", async () => {
    const { tab, contents } = setup();
    // A dialog holds the page, so a key the agent sends never lands.
    const send = contents.debugger.sendCommand;
    vi.spyOn(contents.debugger, 'sendCommand').mockImplementation((method: string) => (method.startsWith('Input.') ? new Promise<object>(() => {}) : send(method)));
    vi.useFakeTimers();
    try {
      let outcome: unknown = 'still waiting';
      tab.act(stepOf({ action: 'press', key: 'Escape' })).catch((error: unknown) => { outcome = error; });
      await vi.advanceTimersByTimeAsync(ANTON_REQUEST_TIMEOUT_MS - PAGE_READ_TIMEOUT_MS - 1);
      expect(outcome).toMatchObject({ code: 'page_blocked', status: 409 });
    } finally {
      vi.useRealTimers();
    }
    expect(contents.attached).toBe(false);
  });

  it('answers a navigation still loading once its wait runs out, before the step budget calls the page blocked', async () => {
    const { tab, contents } = setup();
    contents.loadURL.mockImplementationOnce(() => new Promise(() => {}));
    vi.useFakeTimers();
    try {
      let outcome: unknown = 'still waiting';
      tab.act(stepOf({ action: 'navigate', url: 'https://slow.test/' })).then(() => { outcome = 'answered'; }, (error: unknown) => { outcome = error; });
      await vi.advanceTimersByTimeAsync(NAVIGATION_WAIT_MS);
      expect(outcome).toBe('answered');
    } finally {
      vi.useRealTimers();
    }
  });

  it('names the host when the profile refuses an address', async () => {
    const { tab, contents } = setup();
    contents.loadURL.mockRejectedValueOnce(Object.assign(new Error('blocked'), { code: 'ERR_BLOCKED_BY_CLIENT' }));
    await expect(tab.load('http://127.0.0.1:5000/x')).rejects.toMatchObject({ code: 'bad_request', message: 'navigation to 127.0.0.1:5000 is blocked in this browser' });
  });

  it('names the refused host, not the one asked for, when an allowed address redirects to it', async () => {
    const { tab, contents } = setup();
    contents.loadURL.mockRejectedValueOnce(Object.assign(new Error('blocked'), { code: 'ERR_BLOCKED_BY_CLIENT', url: 'http://127.0.0.1:5000/' }));
    await expect(tab.load('https://a.example/r')).rejects.toMatchObject({ code: 'bad_request', message: 'navigation to 127.0.0.1:5000 is blocked in this browser' });
    contents.loadURL.mockRejectedValueOnce(Object.assign(new Error('blocked'), { code: 'ERR_BLOCKED_BY_CLIENT', url: 'not an address' }));
    await expect(tab.load('https://a.example/r')).rejects.toMatchObject({ message: 'navigation to a.example is blocked in this browser' });
  });

  it('answers a site that asks for a client certificate with none', () => {
    const { contents } = setup();
    const event = { preventDefault: vi.fn() };
    const callback = vi.fn();
    contents.listeners['select-client-certificate'][0](event, 'https://mtls.test/', [{ subjectName: 'Ada' }], callback);
    expect(event.preventDefault).toHaveBeenCalled();
    expect(callback).toHaveBeenCalledWith();
  });

  it('counts a mouse press as the person acting, never a move or a wheel', () => {
    const { contents, hooks } = setup();
    const mouse = contents.listeners['before-mouse-event'][0];
    mouse({}, { type: 'mouseMove', x: 1, y: 1 });
    mouse({}, { type: 'mouseWheel', x: 1, y: 1 });
    expect(hooks.personInput).not.toHaveBeenCalled();
    mouse({}, { type: 'mouseDown', x: 1, y: 1 });
    expect(hooks.personInput).toHaveBeenCalledTimes(1);
  });

  it.each([['win32', true], ['linux', true], ['darwin', false]] as const)("keeps the person's Control+W in the pane on %s: %s", (platform, kept) => {
    onPlatform(platform, () => {
      const { contents, hooks } = setup();
      const input = contents.listeners['before-input-event'][0];
      const closeKey = { preventDefault: vi.fn() };
      input(closeKey, { type: 'keyDown', key: 'w', code: 'KeyW', control: true, alt: false });
      expect(closeKey.preventDefault).toHaveBeenCalledTimes(kept ? 1 : 0);
      const copyKey = { preventDefault: vi.fn() };
      input(copyKey, { type: 'keyDown', key: 'c', code: 'KeyC', control: true, alt: false });
      expect(copyKey.preventDefault).not.toHaveBeenCalled();
      expect(hooks.personInput).toHaveBeenCalledTimes(2);
      expect(contents.reload).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['win32', 'control', 'meta'],
    ['linux', 'control', 'meta'],
    ['darwin', 'meta', 'control'],
  ] as const)("reloads the site, not the app, on the person's reload chord on %s (%s+R)", (platform, modifier, other) => {
    onPlatform(platform, () => {
      const { contents } = setup();
      const input = contents.listeners['before-input-event'][0];
      const press = (key: Record<string, unknown>) => {
        const event = { preventDefault: vi.fn() };
        input(event, { type: 'keyDown', control: false, meta: false, shift: false, alt: false, ...key });
        return event.preventDefault.mock.calls.length;
      };
      expect(press({ key: 'r', code: 'KeyR', [modifier]: true })).toBe(1);
      expect([contents.reload.mock.calls.length, contents.reloadIgnoringCache.mock.calls.length]).toEqual([1, 0]);
      expect(press({ key: 'R', code: 'KeyR', [modifier]: true, shift: true })).toBe(1);
      expect([contents.reload.mock.calls.length, contents.reloadIgnoringCache.mock.calls.length]).toEqual([1, 1]);
      // The R key on a Cyrillic layout, which the menu matches by its position.
      expect(press({ key: 'к', code: 'KeyR', [modifier]: true })).toBe(1);
      expect(contents.reload).toHaveBeenCalledTimes(2);
      // The page keeps the other modifier's R, the chord with Alt, the key's release, and R on another layout's key.
      expect(press({ key: 'r', code: 'KeyR', [other]: true })).toBe(0);
      expect(press({ key: 'r', code: 'KeyR', [modifier]: true, alt: true })).toBe(0);
      expect(press({ type: 'keyUp', key: 'r', code: 'KeyR', [modifier]: true })).toBe(0);
      expect(press({ key: 'k', code: 'KeyR', [modifier]: true })).toBe(0);
      expect([contents.reload.mock.calls.length, contents.reloadIgnoringCache.mock.calls.length]).toEqual([2, 1]);
    });
  });

  it.each([
    ['the W key on a Cyrillic layout', { key: 'ц', code: 'KeyW' }, true],
    ['the W key on a Hebrew layout', { key: "'", code: 'KeyW' }, true],
    ['w on AZERTY, which sits on the Z key', { key: 'w', code: 'KeyZ' }, true],
    ['z on AZERTY, which sits on the W key', { key: 'z', code: 'KeyW' }, false],
  ] as const)("keeps Control+W in the pane by what the menu matches: %s", (_layout, key, kept) => {
    onPlatform('linux', () => {
      const { contents } = setup();
      const event = { preventDefault: vi.fn() };
      contents.listeners['before-input-event'][0](event, { type: 'keyDown', control: true, alt: false, ...key });
      expect(event.preventDefault).toHaveBeenCalledTimes(kept ? 1 : 0);
    });
  });

  it("sends the person's Cmd+J and Cmd+T to the window's Terminal while the window shows it, and leaves every other chord to the page", () => {
    onPlatform('darwin', () => {
      const { contents, window } = setup();
      const input = contents.listeners['before-input-event'][0];
      const press = (key: Record<string, unknown>) => {
        const event = { preventDefault: vi.fn() };
        input(event, { type: 'keyDown', meta: true, control: false, shift: false, alt: false, isAutoRepeat: false, isComposing: false, ...key });
        return event.preventDefault.mock.calls.length;
      };
      try {
        // Hidden Terminal: the page keeps both chords.
        expect(press({ key: 'j', code: 'KeyJ' })).toBe(0);
        expect(press({ key: 't', code: 'KeyT' })).toBe(0);
        expect(window.webContents.send).not.toHaveBeenCalled();

        setUserTerminalAvailable(true);
        expect(press({ key: 'j', code: 'KeyJ' })).toBe(1);
        expect(press({ key: 't', code: 'KeyT' })).toBe(1);
        // The T key on a Cyrillic layout, which the window matches by position.
        expect(press({ key: 'е', code: 'KeyT' })).toBe(1);
        expect(window.webContents.send.mock.calls).toEqual([[IPC.USER_TERMINAL_TOGGLE], [IPC.USER_TERMINAL_NEW_TAB], [IPC.USER_TERMINAL_NEW_TAB]]);

        // A held Cmd+T stays out of the page and opens no more tabs.
        expect(press({ key: 't', code: 'KeyT', isAutoRepeat: true })).toBe(1);
        // Other chords, a composition and the key's release stay with the page.
        expect(press({ key: 't', code: 'KeyT', shift: true })).toBe(0);
        expect(press({ key: 't', code: 'KeyT', alt: true })).toBe(0);
        expect(press({ key: 't', code: 'KeyT', meta: false, control: true })).toBe(0);
        expect(press({ key: 't', code: 'KeyT', isComposing: true })).toBe(0);
        expect(press({ key: 'k', code: 'KeyK' })).toBe(0);
        expect(press({ type: 'keyUp', key: 't', code: 'KeyT' })).toBe(0);
        expect(window.webContents.send).toHaveBeenCalledTimes(3);
      } finally {
        setUserTerminalAvailable(false);
      }
    });
  });

  it.each(['win32', 'linux'] as const)("sends the person's Ctrl+` and Ctrl+Shift+` to the window's Terminal on %s while the window shows it, and leaves J and T to the page", (platform) => {
    onPlatform(platform, () => {
      const { contents, window } = setup();
      const press = (key: Record<string, unknown>) => {
        const event = { preventDefault: vi.fn() };
        contents.listeners['before-input-event'][0](event, {
          type: 'keyDown', key: '`', code: 'Backquote', meta: false, control: true, shift: false, alt: false, isAutoRepeat: false, isComposing: false, ...key,
        });
        return event.preventDefault.mock.calls.length;
      };
      try {
        // Hidden Terminal: the page keeps both chords.
        expect(press({})).toBe(0);
        expect(press({ key: '~', shift: true })).toBe(0);
        setUserTerminalAvailable(true);
        expect(press({})).toBe(1);
        expect(press({ key: '~', shift: true })).toBe(1);
        expect(press({ isAutoRepeat: true })).toBe(1);
        expect(window.webContents.send.mock.calls).toEqual([[IPC.USER_TERMINAL_TOGGLE], [IPC.USER_TERMINAL_NEW_TAB]]);
        for (const free of [
          { control: false }, { alt: true }, { isComposing: true }, { type: 'keyUp' }, { key: 'j', code: 'KeyJ' }, { key: 't', code: 'KeyT' },
          { key: 't', code: 'KeyT', control: false, meta: true },
        ]) expect(press(free)).toBe(0);
        expect(window.webContents.send).toHaveBeenCalledTimes(2);
      } finally {
        setUserTerminalAvailable(false);
      }
    });
  });

  it('answers a sign-in prompt only through the person', () => {
    const { contents, hooks } = setup();
    const callback = vi.fn();
    const event = { preventDefault: vi.fn() };
    contents.listeners.login[0](event, {}, { host: 'intranet.test' }, callback);
    expect(event.preventDefault).toHaveBeenCalled();
    const request = (hooks.login as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(request.host).toBe('intranet.test');
    request.respond({ username: 'ada', password: 'pw' });
    expect(callback).toHaveBeenCalledWith('ada', 'pw');
  });

  it('shows on top at the stage, parks laid out but off screen, and closes for good', () => {
    const { tab, view, window, contents } = setup();
    tab.show({ x: 1, y: 2, width: 3, height: 4 });
    expect(view.visible).toBe(true);
    expect(view.bounds).toEqual({ x: 1, y: 2, width: 3, height: 4 });
    expect(window.contentView.addChildView).toHaveBeenLastCalledWith(view);
    tab.park({ x: 400, y: 56, width: 800, height: 700 });
    // Still visible, so Chromium keeps laying it out, with one pixel in the window's corner.
    expect(view.visible).toBe(true);
    expect(view.bounds).toEqual({ x: -799, y: -699, width: 800, height: 700 });
    tab.close();
    expect(window.contentView.removeChildView).toHaveBeenCalledWith(view);
    expect(contents.destroyed).toBe(true);
    tab.show({ x: 1, y: 2, width: 3, height: 4 });
    expect(view.bounds).toEqual({ x: -799, y: -699, width: 800, height: 700 });
  });
});

describe('inspect', () => {
  const FRAGMENT = { ok: true, url: 'https://a.test/', html: '<div n="7">Compose</div>', elements: [{ id: 7, role: 'clickable', name: 'Compose' }], truncated: false };
  function answering(contents: Contents, viewportWidth: number, inspected: unknown): void {
    const original = contents.executeJavaScriptInIsolatedWorld.getMockImplementation()!;
    contents.executeJavaScriptInIsolatedWorld.mockImplementation((world: number, scripts: Array<{ code: string }>) => {
      const code = scripts[0].code;
      if (code.includes('"kind":"viewport"')) return Promise.resolve({ width: viewportWidth, height: 1000 });
      if (code.includes('"kind":"inspect"')) return Promise.resolve(inspected) as ReturnType<typeof original>;
      return original(world, scripts);
    });
  }
  const sentTarget = (contents: Contents) => {
    const code = worldCalls(contents, 'inspect')[0][1][0].code;
    return JSON.parse(code.slice(code.lastIndexOf('{"kind":"inspect"'), -1)) as { target: unknown; maxChars: number; maxLevels: number };
  };

  it('scales a screenshot point back to the page and answers the fragment', async () => {
    const { tab, contents } = setup();
    answering(contents, 2048, FRAGMENT);
    const answer = await tab.inspect({ target: { x: 100, y: 50 }, coords: 'screenshot' });
    expect(answer).toEqual({ url: 'https://a.test/', html: FRAGMENT.html, elements: FRAGMENT.elements, truncated: false });
    expect(sentTarget(contents)).toEqual({ kind: 'inspect', target: { x: 200, y: 100 }, maxChars: 2000, maxLevels: 4 });
  });

  it('refuses a point outside the view before it reads the page', async () => {
    const { tab, contents } = setup();
    answering(contents, 800, FRAGMENT);
    await expect(tab.inspect({ target: { x: 900, y: 10 }, coords: 'page' })).rejects.toMatchObject({ code: 'bad_request' });
    expect(worldCalls(contents, 'inspect')).toEqual([]);
  });

  it('answers stale_element for a gone element and bad_request for a point on nothing', async () => {
    const { tab, contents } = setup();
    answering(contents, 800, { ok: false, reason: 'not_found' });
    await expect(tab.inspect({ target: { element: 7 }, coords: 'page' })).rejects.toMatchObject({ code: 'stale_element' });
    expect(sentTarget(contents).target).toEqual({ id: 7 });
    answering(contents, 800, { ok: false, reason: 'nothing' });
    await expect(tab.inspect({ target: { x: 5, y: 5 }, coords: 'page' })).rejects.toMatchObject({ code: 'bad_request' });
  });
});

describe('a read Electron holds behind a loading page', () => {
  afterEach(() => {
    vi.useRealTimers();
    diagnostics.diagnostic.mockClear();
  });

  /* The page reached the given point of its load and still loads; its first
     snapshot runs only once its loading stops. */
  function loadingPage(contents: Contents, domReady: boolean): void {
    contents.loading = true;
    for (const listener of contents.listeners['did-navigate']) listener();
    if (domReady) for (const listener of contents.listeners['dom-ready']) listener();
    const original = contents.executeJavaScriptInIsolatedWorld.getMockImplementation()!;
    let held = true;
    contents.executeJavaScriptInIsolatedWorld.mockImplementation((world: number, scripts: Array<{ code: string }>) => {
      const code = scripts[0].code;
      if (code.includes('"kind":"quiet"')) return Promise.resolve<unknown>({ capped: false }) as ReturnType<typeof original>;
      if (code.includes('"kind":"snapshot"') && held) {
        held = false;
        return new Promise((resolve) => {
          contents.stop.mockImplementation(() => {
            contents.loading = false;
            resolve(original(world, scripts));
          });
        }) as ReturnType<typeof original>;
      }
      return original(world, scripts);
    });
  }

  it('stops a document past dom-ready that still loads, reads the page again once quiet, and says it was stopped', async () => {
    const { tab, contents } = setup();
    loadingPage(contents, true);
    vi.useFakeTimers();
    const reading = tab.read(100);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(contents.stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(reading).resolves.toMatchObject({ stopped: true });
    expect(contents.stop).toHaveBeenCalledTimes(1);
    expect(worldCalls(contents, 'snapshot')).toHaveLength(2);
    expect(worldCalls(contents, 'quiet')[0][1][0].code).toContain('"maxMs":1000');
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.browser-view', 'INFO', 'browser_view_stopped_held_load');
    // Every read of this document says so; the next document starts clean.
    await expect(tab.read(100)).resolves.toMatchObject({ stopped: true });
    for (const listener of contents.listeners['did-navigate']) listener();
    expect(await tab.read(100)).not.toHaveProperty('stopped');
  });

  it('never stops loading once a navigation to a new document started, though the old one was past dom-ready', async () => {
    const { tab, contents } = setup();
    loadingPage(contents, true);
    // A search that commits late: no did-navigate comes before the read limit.
    for (const listener of contents.listeners['did-start-navigation']) listener({ isMainFrame: true, isSameDocument: false });
    vi.useFakeTimers();
    const failed = expect(tab.read(100)).rejects.toMatchObject({ code: 'page_busy' });
    await vi.advanceTimersByTimeAsync(PAGE_READ_TIMEOUT_MS);
    await failed;
    expect(contents.stop).not.toHaveBeenCalled();
  });

  it('never stops loading while a person holds the browser', async () => {
    const { tab, contents, hooks } = setup();
    vi.mocked(hooks.humanHolds).mockReturnValue(true);
    loadingPage(contents, true);
    vi.useFakeTimers();
    const failed = expect(tab.read(100)).rejects.toMatchObject({ code: 'page_busy' });
    await vi.advanceTimersByTimeAsync(PAGE_READ_TIMEOUT_MS);
    await failed;
    expect(contents.stop).not.toHaveBeenCalled();
  });

  it('never stops a document before its dom-ready, and answers page_busy at the read limit', async () => {
    const { tab, contents } = setup();
    loadingPage(contents, false);
    vi.useFakeTimers();
    const reading = tab.read(100);
    const failed = expect(reading).rejects.toMatchObject({ code: 'page_busy' });
    await vi.advanceTimersByTimeAsync(PAGE_READ_TIMEOUT_MS);
    await failed;
    expect(contents.stop).not.toHaveBeenCalled();
  });
});

describe('the wait after a step', () => {
  /* The page's quiet requests answer through `answer`; every other request as before. */
  function quietWith(contents: Contents, answer: () => Promise<unknown>): void {
    const original = contents.executeJavaScriptInIsolatedWorld.getMockImplementation()!;
    contents.executeJavaScriptInIsolatedWorld.mockImplementation((world: number, scripts: Array<{ code: string }>) =>
      (scripts[0].code.includes('"kind":"quiet"') ? answer() as ReturnType<typeof original> : original(world, scripts)));
  }

  const startNavigation = (contents: Contents, isMainFrame = true, isSameDocument = false) => {
    for (const listener of contents.listeners['did-start-navigation']) listener({ isMainFrame, isSameDocument });
  };
  const domReady = (contents: Contents) => {
    for (const listener of contents.listeners['dom-ready']) listener();
  };

  /* Runs a step to its end under fake timers; `during` runs while it runs. */
  async function step(tab: InstanceType<typeof ElectronTab>, body: Record<string, unknown> = { action: 'click', element: 1 }, during = () => {}) {
    const running = tab.act(stepOf(body));
    during();
    await vi.advanceTimersByTimeAsync(5_000);
    await running;
  }

  /* Starts the wait; the getter tells whether it ended. */
  function settle(tab: InstanceType<typeof ElectronTab>): () => boolean {
    let ended = false;
    void tab.settleAfterStep().then(() => { ended = true; });
    return () => ended;
  }

  afterEach(() => {
    vi.useRealTimers();
    diagnostics.diagnostic.mockClear();
  });

  it('still waits after a click whose element it scrolled to and waited for mid-step', async () => {
    const { tab, contents } = setup();
    quietWith(contents, async () => ({ capped: false }));
    const original = contents.executeJavaScriptInIsolatedWorld.getMockImplementation()!;
    let locates = 0;
    contents.executeJavaScriptInIsolatedWorld.mockImplementation((world: number, scripts: Array<{ code: string }>) => {
      if (!scripts[0].code.includes('"kind":"locate"')) return original(world, scripts);
      locates += 1;
      const inViewport = locates > 1;
      return original(world, scripts).then((answer) => ({ ...answer, inViewport, box: { x: 10, y: inViewport ? 10 : 2000, width: 100, height: 20 } })) as ReturnType<typeof original>;
    });
    vi.useFakeTimers();
    await step(tab);
    const midStep = worldCalls(contents, 'quiet');
    expect(midStep).toHaveLength(1);
    expect(midStep[0][1][0].code).toContain('"maxMs":1000');
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(150);
    // The wait after the step runs its own first round, minimum included.
    const quiets = worldCalls(contents, 'quiet');
    expect(quiets).toHaveLength(2);
    expect(quiets[1][1][0].code).toContain('"again":false');
    expect(ended()).toBe(true);
  });

  it("waits for the new document's dom-ready, then for a quiet page", async () => {
    const { tab, contents } = setup();
    let quieted: (result: unknown) => void = () => {};
    quietWith(contents, () => new Promise((resolve) => { quieted = resolve; }));
    vi.useFakeTimers();
    await step(tab, undefined, () => startNavigation(contents));
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(worldCalls(contents, 'quiet')).toHaveLength(0);
    domReady(contents);
    await vi.advanceTimersByTimeAsync(0);
    expect(worldCalls(contents, 'quiet')).toHaveLength(1);
    expect(ended()).toBe(false);
    quieted({ capped: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(ended()).toBe(true);
  });

  it('does not wait again for a dom-ready that came during the step', async () => {
    const { tab, contents } = setup();
    quietWith(contents, async () => ({ capped: false }));
    vi.useFakeTimers();
    await step(tab, undefined, () => {
      startNavigation(contents);
      domReady(contents);
    });
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(0);
    expect(worldCalls(contents, 'quiet')).toHaveLength(1);
    expect(ended()).toBe(true);
  });

  it('ignores a page that was loading before the step and a subframe that loads, and waits only for a quiet page', async () => {
    const { tab, contents } = setup();
    quietWith(contents, async () => ({ capped: false }));
    vi.useFakeTimers();
    startNavigation(contents);
    await step(tab, undefined, () => {
      domReady(contents);
      startNavigation(contents, false);
      startNavigation(contents, true, true);
    });
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(149);
    expect(worldCalls(contents, 'quiet')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(worldCalls(contents, 'quiet')).toHaveLength(1);
    expect(ended()).toBe(true);
  });

  it('switches to the new document when a main-frame navigation starts while the page settles', async () => {
    const { tab, contents } = setup();
    const answers: Array<(result: unknown) => void> = [];
    quietWith(contents, () => new Promise((resolve) => { answers.push(resolve); }));
    vi.useFakeTimers();
    await step(tab);
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(300);
    expect(worldCalls(contents, 'quiet')).toHaveLength(1);
    startNavigation(contents);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(ended()).toBe(false);
    domReady(contents);
    await vi.advanceTimersByTimeAsync(0);
    expect(worldCalls(contents, 'quiet')).toHaveLength(2);
    answers[1]({ capped: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(ended()).toBe(true);
  });

  it('stops waiting for a navigation that ends without a document, such as a download', async () => {
    const { tab, contents } = setup();
    quietWith(contents, async () => ({ capped: false }));
    vi.useFakeTimers();
    await step(tab, undefined, () => startNavigation(contents));
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(500);
    expect(ended()).toBe(false);
    for (const listener of contents.listeners['did-stop-loading']) listener();
    await vi.advanceTimersByTimeAsync(0);
    expect(worldCalls(contents, 'quiet')).toHaveLength(1);
    expect(ended()).toBe(true);
  });

  it('ends at POST_STEP_WAIT_MS when the new document never gets to dom-ready', async () => {
    const { tab, contents } = setup();
    vi.useFakeTimers();
    await step(tab, undefined, () => startNavigation(contents));
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(POST_STEP_WAIT_MS - 1);
    expect(ended()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended()).toBe(true);
    expect(worldCalls(contents, 'quiet')).toHaveLength(0);
  });

  it("waits only what is left of the step's budget, so step and wait end inside STEP_TIMEOUT_MS", async () => {
    const { tab, contents } = setup();
    vi.useFakeTimers();
    const running = tab.act(stepOf({ action: 'wait', ms: 30_000 }));
    startNavigation(contents);
    await vi.advanceTimersByTimeAsync(30_000);
    await running;
    const ended = settle(tab);
    const left = STEP_TIMEOUT_MS - 30_000;
    expect(left).toBeLessThan(POST_STEP_WAIT_MS);
    await vi.advanceTimersByTimeAsync(left - 1);
    expect(ended()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended()).toBe(true);
  });

  it('ends a quiet request Electron holds at main\'s own timer', async () => {
    const { tab, contents } = setup();
    quietWith(contents, () => new Promise(() => {}));
    vi.useFakeTimers();
    await step(tab);
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(150 + QUIET_HOLD_MS - 1);
    expect(ended()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(ended()).toBe(true);
    expect(diagnostics.diagnostic).not.toHaveBeenCalled();
  });

  it('logs a quiet wait that ended at its cap', async () => {
    const { tab, contents } = setup();
    quietWith(contents, async () => ({ capped: true }));
    vi.useFakeTimers();
    await step(tab);
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(150);
    expect(ended()).toBe(true);
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.browser-view', 'INFO', 'browser_view_quiet_cap');
  });

  it('never fails when the quiet request fails, and logs it', async () => {
    const { tab, contents } = setup();
    quietWith(contents, async () => { throw new Error('Script failed to execute'); });
    vi.useFakeTimers();
    await step(tab);
    const settling = tab.settleAfterStep();
    await vi.advanceTimersByTimeAsync(150);
    await expect(settling).resolves.toBeUndefined();
    expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.browser-view', 'INFO', 'browser_view_post_step_wait_failed', expect.any(Error));
  });

  it('waits for a fetch the step started, then for the page to go quiet again', async () => {
    const { tab, contents, net } = setup();
    quietWith(contents, async () => ({ capped: false }));
    vi.useFakeTimers();
    await step(tab);
    net.send({ id: 1, webContentsId: 7, resourceType: 'xhr' });
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(799);
    expect(worldCalls(contents, 'quiet')).toHaveLength(1);
    expect(ended()).toBe(false);
    net.done({ id: 1 });
    await vi.advanceTimersByTimeAsync(0);
    const quiets = worldCalls(contents, 'quiet');
    expect(quiets).toHaveLength(2);
    // Only the first round keeps the minimum for a debounced fetch.
    expect(quiets[0][1][0].code).toContain('"again":false');
    expect(quiets[1][1][0].code).toContain('"again":true');
    expect(ended()).toBe(true);
  });

  it('counts no request that starts after the page first went quiet, such as tracking after a redraw', async () => {
    const { tab, contents, net } = setup();
    quietWith(contents, () => new Promise((resolve) => setTimeout(() => resolve({ capped: false }), 300)));
    vi.useFakeTimers();
    await step(tab);
    net.send({ id: 1, webContentsId: 7, resourceType: 'xhr' });
    const ended = settle(tab);
    // The first quiet ends at 450 ms: 150 ms for a navigation, then 300 ms.
    await vi.advanceTimersByTimeAsync(500);
    net.send({ id: 2, webContentsId: 7, resourceType: 'xhr' });
    net.done({ id: 1 });
    await vi.advanceTimersByTimeAsync(299);
    expect(ended()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(worldCalls(contents, 'quiet')).toHaveLength(2);
    expect(ended()).toBe(true);
  });

  it('counts the requests of a new document from its own start to its own first quiet', async () => {
    const { tab, contents, net } = setup();
    quietWith(contents, () => new Promise((resolve) => setTimeout(() => resolve({ capped: false }), 300)));
    vi.useFakeTimers();
    await step(tab);
    net.send({ id: 1, webContentsId: 7, resourceType: 'xhr' });
    const ended = settle(tab);
    // The first document went quiet at 450 ms, held by request 1.
    await vi.advanceTimersByTimeAsync(500);
    startNavigation(contents);
    // A new document ends the old one's requests.
    net.done({ id: 1 });
    await vi.advanceTimersByTimeAsync(100);
    net.send({ id: 2, webContentsId: 7, resourceType: 'xhr' });
    domReady(contents);
    await vi.advanceTimersByTimeAsync(300);
    const quiets = worldCalls(contents, 'quiet');
    expect(quiets).toHaveLength(2);
    expect(quiets[1][1][0].code).toContain('"again":false');
    expect(ended()).toBe(false);
    net.done({ id: 2 });
    await vi.advanceTimersByTimeAsync(300);
    expect(ended()).toBe(true);
  });

  it('waits for a results query that takes longer than 1 s', async () => {
    const { tab, contents, net } = setup();
    quietWith(contents, async () => ({ capped: false }));
    vi.useFakeTimers();
    await step(tab);
    net.send({ id: 1, webContentsId: 7, resourceType: 'xhr' });
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(ended()).toBe(false);
    net.done({ id: 1 });
    await vi.advanceTimersByTimeAsync(0);
    expect(ended()).toBe(true);
  });

  it('stops waiting for a request that never answers once it is STEP_REQUEST_MS old', async () => {
    const { tab, contents, net } = setup();
    quietWith(contents, async () => ({ capped: false }));
    vi.useFakeTimers();
    await step(tab);
    net.send({ id: 1, webContentsId: 7, resourceType: 'mainFrame' });
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(STEP_REQUEST_MS - 1);
    expect(ended()).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    expect(ended()).toBe(true);
  });

  it('counts no request from before the step, no ping and none of another tab', async () => {
    const { tab, contents, net } = setup();
    quietWith(contents, async () => ({ capped: false }));
    vi.useFakeTimers();
    net.send({ id: 1, webContentsId: 7, resourceType: 'xhr' });
    await vi.advanceTimersByTimeAsync(1);
    // A short step, so the request from before it is far from its age limit.
    const running = tab.act(stepOf({ action: 'wait', ms: 1 }));
    await vi.advanceTimersByTimeAsync(1);
    await running;
    net.send({ id: 2, webContentsId: 7, resourceType: 'ping' });
    net.send({ id: 3, webContentsId: 8, resourceType: 'xhr' });
    net.send({ id: 4, webContentsId: 7, resourceType: 'image' });
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(150);
    expect(worldCalls(contents, 'quiet')).toHaveLength(1);
    expect(ended()).toBe(true);
  });

  describe('requests that only report on the page', () => {
    /* Runs a step whose wait holds on `url` until that request's age limit;
       `during` runs halfway through the hold. Answers how long the wait took. */
    async function holdOn(tab: InstanceType<typeof ElectronTab>, net: { send: (details: object) => void }, id: number, url: string, during = () => {}) {
      await step(tab);
      net.send({ id, webContentsId: 7, resourceType: 'xhr', url });
      const started = Date.now();
      const ended = settle(tab);
      while (!ended()) {
        await vi.advanceTimersByTimeAsync(50);
        if (Date.now() - started === 1_500) during();
      }
      return Date.now() - started;
    }

    it('stops counting the endpoint of a request to another host that held the wait to its age limit while the page did not change', async () => {
      const { tab, contents, net } = setup();
      quietWith(contents, async () => ({ capped: false }));
      vi.useFakeTimers();
      expect(await holdOn(tab, net, 1, 'https://events.other.test/v1/report?x=1')).toBeGreaterThanOrEqual(STEP_REQUEST_MS);
      expect(diagnostics.diagnostic).toHaveBeenCalledWith('main.browser-view', 'INFO', 'browser_view_request_learned_background');
      // The same endpoint with another query no longer holds the next step's wait.
      expect(await holdOn(tab, net, 2, 'https://events.other.test/v1/report?x=2')).toBeLessThan(1_000);
    });

    it('keeps counting a request the page changed during', async () => {
      const { tab, contents, net } = setup();
      quietWith(contents, async () => ({ capped: false }));
      vi.useFakeTimers();
      await holdOn(tab, net, 1, 'https://api.other.test/search', () => { contents.changes += 1; });
      expect(await holdOn(tab, net, 2, 'https://api.other.test/search')).toBeGreaterThanOrEqual(STEP_REQUEST_MS);
    });

    it("never learns a request to the page's own host, which may bring the step's results", async () => {
      const { tab, contents, net } = setup();
      quietWith(contents, async () => ({ capped: false }));
      vi.useFakeTimers();
      await holdOn(tab, net, 1, 'https://a.test/dml/graphql');
      expect(await holdOn(tab, net, 2, 'https://a.test/dml/graphql')).toBeGreaterThanOrEqual(STEP_REQUEST_MS);
    });

    it('learns nothing when the page does not give its change count', async () => {
      const { tab, contents, net } = setup();
      quietWith(contents, async () => ({ capped: false }));
      const original = contents.executeJavaScriptInIsolatedWorld.getMockImplementation()!;
      contents.executeJavaScriptInIsolatedWorld.mockImplementation((world: number, scripts: Array<{ code: string }>) =>
        (scripts[0].code.includes('"kind":"changes"') ? new Promise(() => {}) as ReturnType<typeof original> : original(world, scripts)));
      vi.useFakeTimers();
      await holdOn(tab, net, 1, 'https://events.other.test/v1/report');
      expect(await holdOn(tab, net, 2, 'https://events.other.test/v1/report')).toBeGreaterThanOrEqual(STEP_REQUEST_MS);
    });

    it('never counts a request to a telemetry endpoint', async () => {
      const { tab, contents, net } = setup();
      quietWith(contents, async () => ({ capped: false }));
      vi.useFakeTimers();
      expect(await holdOn(tab, net, 1, 'https://sink.other.test/v1/sink')).toBeLessThan(1_000);
      expect(await holdOn(tab, net, 2, 'https://otel.other.test/v1/Traces/')).toBeLessThan(1_000);
    });
  });

  it('ends a wait for requests at once when the person takes over', async () => {
    const { tab, contents, net } = setup();
    quietWith(contents, async () => ({ capped: false }));
    vi.useFakeTimers();
    await step(tab);
    net.send({ id: 1, webContentsId: 7, resourceType: 'xhr' });
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(400);
    expect(ended()).toBe(false);
    tab.abortInput();
    await vi.advanceTimersByTimeAsync(0);
    expect(ended()).toBe(true);
  });

  it('ends at once when the person takes over', async () => {
    const { tab, contents } = setup();
    vi.useFakeTimers();
    await step(tab, undefined, () => startNavigation(contents));
    const ended = settle(tab);
    await vi.advanceTimersByTimeAsync(100);
    tab.abortInput();
    await vi.advanceTimersByTimeAsync(0);
    expect(ended()).toBe(true);
  });
});
