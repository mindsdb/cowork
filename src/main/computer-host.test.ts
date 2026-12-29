import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputerHost, readComputerSwitch, readHelperProbe, toAccelerator, TURN_IDLE_MS, type ComputerHostDeps, type HelperProbe } from './computer-host';
import { win32Platform } from './computer-platform-win32';
import { COMPUTER_REGISTRATION_PATH, COMPUTER_STATUS_PATH } from '../shared/computer-contract';
import type { ComputerWidgetWindow } from './computer-widget-window';
import type { ComputerTray } from './computer-tray';
import { fakeHelperSpawner } from '../../tests/computer-fake-helper';

describe('the server switch', () => {
  it('is on only when enabled and no reason keeps it off', () => {
    expect(readComputerSwitch({ enabled: true, reason: null })).toEqual({ on: true, reason: null });
    expect(readComputerSwitch({ enabled: true, reason: 'not_registered' })).toEqual({ on: true, reason: 'not_registered' });
    expect(readComputerSwitch({ enabled: true, reason: 'zdr_restricted' })).toEqual({ on: false, reason: 'zdr_restricted' });
    expect(readComputerSwitch({ enabled: false, reason: 'disabled' })).toEqual({ on: false, reason: 'disabled' });
    expect(readComputerSwitch(null)).toEqual({ on: false, reason: 'unreadable' });
    expect(readComputerSwitch({ enabled: true, reason: 'agent_unsupported' })).toEqual({ on: false, reason: 'agent_unsupported' });
    expect(readComputerSwitch({ enabled: true, reason: 'org_disabled' })).toEqual({ on: false, reason: 'org_disabled' });
    expect(readComputerSwitch({ enabled: true, reason: 'unsupported_platform' })).toEqual({ on: false, reason: 'unsupported_platform' });
    expect(readComputerSwitch({ enabled: true, reason: 'agent_unsupported_platform' })).toEqual({ on: false, reason: 'agent_unsupported_platform' });
    // A reason this build doesn't know fails closed.
    expect(readComputerSwitch({ enabled: true, reason: 'something_new' })).toEqual({ on: false, reason: 'something_new' });
  });

  it('spells a shortcut as an Electron accelerator', () => {
    expect(toAccelerator('ctrl+alt+space')).toBe('Control+Alt+Space');
    expect(toAccelerator('cmd+shift+space')).toBe('Command+Shift+Space');
  });
});

function fakeWidget() {
  return {
    open: true,
    visible: true,
    hide: vi.fn(),
    setSticky: vi.fn(),
    popup: vi.fn(),
    show: vi.fn(),
    close: vi.fn(),
    sendEvent: vi.fn(),
    sendTalk: vi.fn(),
    toLocal: vi.fn((x: number, y: number) => ({ x: x - 10, y: y - 20 })),
    forbiddenRects: vi.fn(() => []),
    isWidget: vi.fn(() => true),
    setPill: vi.fn(),
  };
}

const fakeTray = () => ({
  show: vi.fn(), destroy: vi.fn(), setBusy: vi.fn(), setListening: vi.fn(), setLabels: vi.fn(),
  setBrand: vi.fn(), setWidgetShown: vi.fn(), currentLabels: { hideWidget: 'Hide widget', type: 'Type', settings: 'Settings', turnOff: 'Turn off' },
});

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'computer-host-')); });
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function host(switchBody: unknown = { enabled: true, reason: 'not_registered' }, lastInjection = { at: 0, acting: false }, extra: Partial<ComputerHostDeps> = {}) {
  const { spawn, spawned } = fakeHelperSpawner((method) => {
    if (method === 'set_shortcut') return { registered: true, via: 'hotkey' };
    if (method === 'last_injection') return lastInjection;
    if (method === 'act') return { results: [{ i: 0, ok: true, via: 'hid-events' }], stopped: null, last_seq: 1 };
    return {};
  });
  const calls: Array<{ url: string; method: string; body: unknown; headers: Record<string, string> }> = [];
  let body = switchBody;
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined, headers: init.headers as Record<string, string> });
    if (url.endsWith(COMPUTER_STATUS_PATH)) return { ok: true, status: 200, json: async () => body } as Response;
    // A typed request's stream that runs until it is cancelled.
    if (url.endsWith('/api/v1/responses')) return new Response(new ReadableStream({ start() {} }), { status: 200 });
    return { ok: true, status: 200 } as Response;
  });
  const widget = fakeWidget();
  const tray = fakeTray();
  const mainWin: { current: unknown } = { current: null };
  const h = new ComputerHost({
    platform: 'darwin',
    helperBinary: () => '/bin/helper',
    spawn,
    ownerPids: () => [99],
    serverPort: () => 26866,
    authHeader: () => ({ Authorization: 'Bearer sidecar', 'X-Cowork-Window-Proof': 'proof' }),
    fetch: fetch as unknown as typeof globalThis.fetch,
    microphoneGranted: () => true,
    askMicrophone: async () => true,
    openExternal: vi.fn(),
    settingsFile: () => path.join(dir, 'computer-control.json'),
    widget: widget as unknown as ComputerWidgetWindow,
    tray: tray as unknown as ComputerTray,
    mainWindow: () => mainWin.current as never,
    registerShortcut: vi.fn(() => true),
    unregisterShortcut: vi.fn(),
    showSettings: vi.fn(),
    buildMenu: vi.fn((template) => template as never),
    ...extra,
  });
  return { h, spawned, calls, widget, tray, mainWin, fetch, setSwitch: (next: unknown) => { body = next; } };
}

describe('turning the feature on and off', () => {
  it('registers the bridge with the server\'s headers and the proof, and clears it when turned off', async () => {
    const { h, calls, widget, tray, setSwitch, fetch } = host();
    await h.serverStarted();
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.url).toBe(`http://127.0.0.1:26866${COMPUTER_REGISTRATION_PATH}`);
    expect(put.headers).toMatchObject({ Authorization: 'Bearer sidecar', 'X-Cowork-Window-Proof': 'proof' });
    expect(put.body).toEqual({
      url: h.bridgeUrl(), key: h.currentKey(), version: 1, platform: 'darwin',
      permissions: { screen: false, accessibility: false, microphone: true },
    });
    expect(Object.keys(put.body as object).sort()).toEqual(['key', 'permissions', 'platform', 'url', 'version']);
    expect(h.currentKey()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(widget.show).toHaveBeenCalled();
    expect(tray.show).toHaveBeenCalled();

    setSwitch({ enabled: false, reason: 'disabled' });
    // The bridge is closed before the server forgets the key: nothing can act in between.
    let bridgeAtDelete: string | null | undefined;
    const sent = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url: string, init: RequestInit = {}) => {
      if (init.method === 'DELETE') bridgeAtDelete = h.bridgeUrl();
      return sent(url, init);
    });
    await h.refresh();
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: `http://127.0.0.1:26866${COMPUTER_REGISTRATION_PATH}` });
    expect(bridgeAtDelete).toBeNull();
    expect(h.bridgeUrl()).toBeNull();
    expect(widget.close).toHaveBeenCalled();
    expect(tray.destroy).toHaveBeenCalled();
  });

  // cowork-server #1485 gives Anton its desktop tool only to a desktop that answers /voice/anton; released servers
  // forbid unknown body fields but take any boolean permission, so it rides there.
  it('says it answers Anton\'s desktop tool (permissions.voice_anton) once the handler is set, registering again then', async () => {
    const { h, calls } = host();
    await h.serverStarted();
    expect((calls.find((c) => c.method === 'PUT')!.body as { permissions: Record<string, boolean> }).permissions).not.toHaveProperty('voice_anton');
    h.setVoiceAnton(async () => ({ ok: true }));
    await vi.waitFor(() => expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
    expect((calls.filter((c) => c.method === 'PUT')[1].body as { permissions: Record<string, boolean> }).permissions).toEqual({ screen: false, accessibility: false, microphone: true, voice_anton: true });
    h.setVoiceAnton(async () => ({ ok: true }));
    await h.serverStarted();
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts).toHaveLength(3);
    expect((puts[2].body as { permissions: Record<string, boolean> }).permissions.voice_anton).toBe(true);
    await h.stop();
  });

  it('registers again after a server restart', async () => {
    const { h, calls } = host();
    await h.serverStarted();
    await h.serverStarted();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2);
    await h.stop();
  });

  it("shows granted permissions before Save: main's own reading until the helper reports (owner retest)", async () => {
    const granted = { screen: true, accessibility: true };
    const { h, spawned, setSwitch } = host({ enabled: false, reason: 'disabled' }, undefined, {
      screenGranted: () => granted.screen, accessibilityGranted: () => granted.accessibility,
    });
    await h.serverStarted();
    // Off, no helper: what macOS says of the app, live, and the stop controls it would have.
    expect(spawned).toHaveLength(0);
    expect(h.status()).toMatchObject({ permissions: { screen: true, accessibility: true, microphone: true }, stopControls: true });
    granted.accessibility = false;
    expect(h.status()).toMatchObject({ permissions: { accessibility: false }, stopControls: false });
    // On, the helper ready: its own report wins.
    granted.accessibility = true;
    setSwitch({ enabled: true, reason: 'not_registered' });
    await h.refresh();
    spawned[0].emit({ event: 'ready', permissions: { screen: false, accessibility: true }, stop_controls: false });
    expect(h.status()).toMatchObject({ permissions: { screen: false, accessibility: true }, stopControls: false });
  });

  it("Check again reads the helper binary's own permissions before Save, the same reading Save leads to (owner retest)", async () => {
    // Electron says no (a run from the repository: macOS answers for Electron), the helper's probe says yes.
    let probe: HelperProbe | null = { screen: true, accessibility: true, stopControls: true };
    const lines: string[] = [];
    const { h, spawned } = host({ enabled: false, reason: 'disabled' }, undefined, {
      screenGranted: () => false, accessibilityGranted: () => false,
      probeHelper: async () => probe, recordStatus: (line) => lines.push(line),
    });
    await h.serverStarted();
    expect(h.status()).toMatchObject({ permissions: { screen: false, accessibility: false }, stopControls: false });
    // Settings' read (on show, every 2 s, Check again): no Save, no helper started.
    await expect(h.recheck()).resolves.toMatchObject({ enabled: false, permissions: { screen: true, accessibility: true, microphone: true }, stopControls: true });
    expect(spawned).toHaveLength(0);
    expect(JSON.parse(lines[0])).toMatchObject({ from: 'probe', main: { screen: false, accessibility: false }, shown: { screen: true, stopControls: true } });
    // A revoked permission reads as revoked on the next check.
    probe = { screen: true, accessibility: false, stopControls: false };
    await expect(h.recheck()).resolves.toMatchObject({ permissions: { accessibility: false }, stopControls: false });
    // A probe that can't run leaves the last reading.
    probe = null;
    await expect(h.recheck()).resolves.toMatchObject({ permissions: { screen: true, accessibility: false } });
  });

  it('runs one probe at a time: reads while it runs share it', async () => {
    let release: (value: HelperProbe) => void = () => {};
    const probeHelper = vi.fn(() => new Promise<HelperProbe>((resolve) => { release = resolve; }));
    const { h } = host({ enabled: false, reason: 'disabled' }, undefined, { probeHelper });
    await h.serverStarted();
    const reads = [h.recheck(), h.recheck(), h.recheck()];
    expect(probeHelper).toHaveBeenCalledTimes(1);
    release({ screen: true, accessibility: true, stopControls: true });
    for (const status of await Promise.all(reads)) expect(status).toMatchObject({ permissions: { screen: true } });
    // Once it has answered, the next read probes again.
    const next = h.recheck();
    expect(probeHelper).toHaveBeenCalledTimes(2);
    release({ screen: true, accessibility: false, stopControls: false });
    await expect(next).resolves.toMatchObject({ permissions: { accessibility: false } });
  });

  it('reads the probe line, and nothing else, as the probe', () => {
    expect(readHelperProbe('{"screen":true,"accessibility":false,"stop_controls":true}\n')).toEqual({ screen: true, accessibility: false, stopControls: true });
    expect(readHelperProbe('')).toBeNull();
    expect(readHelperProbe('{"screen":"yes"}')).toBeNull();
  });

  it("drops the server's \"not_registered\" once the bridge registered: it was read before the registration (owner retest)", async () => {
    let made: ReturnType<typeof host> | null = null;
    // Once the registration's PUT has gone out, the server has the bridge and says so.
    const authHeader = () => {
      if (made?.calls.some((c) => c.method === 'PUT')) made.setSwitch({ enabled: true, reason: null });
      return { Authorization: 'Bearer sidecar' };
    };
    made = host({ enabled: true, reason: 'not_registered' }, undefined, { authHeader });
    await made.h.serverStarted();
    const gets = made.calls.filter((c) => c.method === 'GET' && c.url.endsWith(COMPUTER_STATUS_PATH));
    expect(gets).toHaveLength(2);
    expect(made.h.status()).toMatchObject({ registered: true, reason: null });
  });

  it("without main's reading, Settings shows what the helper last said", async () => {
    const { h } = host({ enabled: false, reason: 'disabled' });
    await h.serverStarted();
    expect(h.status()).toMatchObject({ permissions: { screen: false, accessibility: false }, stopControls: false });
  });

  it('stays off with the switch off, and under zero data retention', async () => {
    for (const body of [{ enabled: false, reason: 'disabled' }, { enabled: true, reason: 'zdr_restricted' }]) {
      const { h, calls, spawned } = host(body);
      await h.serverStarted();
      expect(calls.some((c) => c.method === 'PUT')).toBe(false);
      expect(spawned).toHaveLength(0);
      expect(h.status()).toMatchObject({ enabled: false, helper: 'off' });
    }
  });

  it('remembers the talk shortcut on this device', async () => {
    const { h } = host();
    await h.setShortcut('alt+space');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'computer-control.json'), 'utf-8'))).toEqual({ talkShortcut: 'alt+space' });
    expect(host().h.status().shortcut).toBe('alt+space');
    await expect(h.setShortcut('cmd+q')).rejects.toThrow();
  });
});

describe('on Windows ("Talk to your PC", ENG-5822)', () => {
  // Electron's DIPs at 150 %: the helper measures physical pixels.
  const screen = {
    dipToScreenRect: (_w: null, r: { x: number; y: number; width: number; height: number }) => ({ x: r.x * 1.5, y: r.y * 1.5, width: r.width * 1.5, height: r.height * 1.5 }),
    screenToDipPoint: (p: { x: number; y: number }) => ({ x: p.x / 1.5, y: p.y / 1.5 }),
  };
  const windows = (extra: Partial<ComputerHostDeps> = {}) => host(undefined, undefined, {
    platform: 'win32', computerPlatform: win32Platform({ screen }), openExternal: vi.fn(), ...extra,
  });

  it('registers the helper as win32, asks only for the microphone, and defaults the talk key to Ctrl+Alt+Space', async () => {
    const { h, calls } = windows();
    expect(h.supported()).toBe(true);
    await h.serverStarted();
    expect(calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ platform: 'win32' });
    expect(h.status()).toMatchObject({ os: 'win32', asks: ['microphone'], shortcut: 'ctrl+alt+space', shortcutChoices: ['ctrl+alt+space', 'ctrl+shift+space', 'ctrl+space'] });
    // A Mac's choices aren't a PC's: the Windows key is never a talk key.
    await expect(h.setShortcut('cmd+shift+space')).rejects.toThrow();
    await h.setShortcut('ctrl+shift+space');
    expect(h.status().shortcut).toBe('ctrl+shift+space');
    await h.stop();
  });

  it("opens Windows' microphone page, and no page for what Windows doesn't ask", async () => {
    const openExternal = vi.fn();
    const { h } = windows({ openExternal });
    await h.openPrivacy('microphone');
    expect(openExternal).toHaveBeenCalledWith('ms-settings:privacy-microphone');
    await expect(h.openPrivacy('accessibility')).rejects.toThrow('bad pane');
  });

  it("presses the contract's cmd as Ctrl, refuses Task Manager, and hands the helper the widget's rect in its pixels", async () => {
    const made = windows();
    const { h, widget } = made;
    widget.forbiddenRects.mockReturnValue([[100, 100, 20, 10]] as never);
    await h.serverStarted();
    made.spawned[0].emit({ event: 'ready', permissions: {} });
    await vi.waitFor(() => expect(h.helperState()).toBe('ready'));
    const ops = h.voiceAccess()!.ops;
    expect(await ops.act({ frame_seq: 1, commands: [{ op: 'press', keys: ['cmd', 'l'] }] })).toMatchObject({ results: [{ ok: true }] });
    const act = made.spawned[0].requests.find((r) => r.method === 'act')!;
    expect(act.params).toMatchObject({ commands: [{ op: 'press', keys: ['ctrl', 'l'] }], forbidden_rects: [[150, 150, 30, 15]] });
    const refused = await ops.act({ frame_seq: 1, commands: [{ op: 'press', keys: ['ctrl', 'shift', 'esc'] }] });
    expect(refused.results).toEqual([expect.objectContaining({ ok: false, error: 'refused_chord' })]);
    expect(made.spawned[0].requests.filter((r) => r.method === 'act')).toHaveLength(1);
    await h.stop();
  });

  it('is unsupported where no helper ships', () => {
    expect(host(undefined, undefined, { platform: 'linux', computerPlatform: null }).h.supported()).toBe(false);
    expect(host(undefined, undefined, { helperBinary: () => null }).h.supported()).toBe(false);
  });
});

function fakeMainWindow() {
  const contents = { send: vi.fn(), setBackgroundThrottling: vi.fn(), isDestroyed: () => false, mainFrame: { id: 'main' } };
  return { webContents: contents, isDestroyed: () => false };
}

describe('the widget\'s typed request and its voice', () => {
  it('runs the typed request in main, with main\'s headers, and the widget never sees the token or the proof', async () => {
    const made = host();
    const { h, widget, fetch } = made;
    await h.serverStarted();
    made.spawned[0].emit({ event: 'ready', permissions: {} });
    await vi.waitFor(() => expect(h.helperState()).toBe('ready'));
    const stream = `data: ${JSON.stringify({ type: 'response.created', conversation_id: 'conv-7' })}\n\n`
      + `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: 'On it' })}\n\n`
      + `data: ${JSON.stringify({ type: 'response.completed' })}\n\n`;
    fetch.mockImplementation(async (url: string, init: RequestInit = {}) => {
      made.calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined, headers: init.headers as Record<string, string> });
      if (url.endsWith('/api/v1/responses')) return new Response(stream, { status: 200 });
      return { ok: true, status: 200, json: async () => ({ enabled: true, reason: 'not_registered' }) } as Response;
    });
    expect(await h.onSubmit('open Mail')).toBe(true);
    await vi.waitFor(() => expect(widget.sendEvent).toHaveBeenCalledWith({ kind: 'turn', event: { type: 'done' } }));
    const post = made.calls.find((c) => c.url.endsWith('/api/v1/responses'))!;
    expect(post.headers).toMatchObject({ Authorization: 'Bearer sidecar', 'X-Cowork-Window-Proof': 'proof' });
    expect(post.body).toMatchObject({ input: 'open Mail', computer: true });
    expect(widget.sendEvent).toHaveBeenCalledWith({ kind: 'turn', event: { type: 'chunk', text: 'On it' } });
    const seen = JSON.stringify([...widget.sendEvent.mock.calls, ...widget.setSticky.mock.calls]);
    expect(seen).not.toContain('Bearer sidecar');
    expect(seen).not.toContain('proof');
    await h.stop();
  });

  it('hands the widget\'s call actions to the app\'s window, and the call back to the widget', async () => {
    const made = host();
    const { h, widget, mainWin } = made;
    const win = fakeMainWindow();
    mainWin.current = win;
    await h.serverStarted();
    const listeners = new Map<string, (event: unknown, value: unknown) => void>();
    h.registerIpc({ handle: vi.fn(), on: (channel: string, fn: (event: unknown, value: unknown) => void) => listeners.set(channel, fn) } as never);
    listeners.get('computer:call-request')!({ sender: {}, senderFrame: {} }, 'talk_down');
    expect(win.webContents.send).toHaveBeenCalledWith('computer:call-control', 'talk_down', expect.any(Number));
    listeners.get('computer:call-request')!({ sender: {}, senderFrame: {} }, 'dance');
    expect(win.webContents.send.mock.calls.filter(([channel]) => channel === 'computer:call-control').map(([, a]) => a)).toEqual(['talk_down']);
    const live = { phase: 'live', micOn: true, handsFree: false, agentSpeaking: false, working: true, user: 'open Mail', agent: '', userLevel: 0.4, agentLevel: 0, notice: '', task: null, agentName: 'Anton', detail: '', pending: false };
    // Only the app's window reports the call.
    listeners.get('computer:call-state')!({ senderFrame: { id: 'other' } }, live);
    expect(widget.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'call' }));
    listeners.get('computer:call-state')!({ senderFrame: win.webContents.mainFrame }, live);
    expect(widget.sendEvent).toHaveBeenCalledWith({ kind: 'call', call: live });
    // A live call keeps the hidden app window running.
    expect(win.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
    listeners.get('computer:call-state')!({ senderFrame: win.webContents.mainFrame }, { ...live, phase: 'idle', working: false });
    expect(win.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(true);
    await h.stop();
  });

  it('starts the call on the talk key\'s down edge itself, unthrottled, and the next tap ends it; the widget only shows it', async () => {
    const made = host();
    const win = fakeMainWindow();
    made.mainWin.current = win;
    await made.h.serverStarted();
    const controls = () => win.webContents.send.mock.calls.filter(([channel]) => channel === 'computer:call-control').map(([, a]) => a);
    const listeners = new Map<string, (event: unknown, value: unknown) => void>();
    made.h.registerIpc({ handle: vi.fn(), on: (channel: string, fn: (event: unknown, value: unknown) => void) => listeners.set(channel, fn) } as never);
    // Without voice (the widget's word), the key starts nothing: the widget opens its typed field.
    made.spawned[0].emit({ event: 'talk_down' });
    made.spawned[0].emit({ event: 'talk_up' });
    await vi.waitFor(() => expect(made.widget.sendTalk).toHaveBeenCalledTimes(2));
    expect(controls()).toEqual([]);
    listeners.get('computer:voice-available')!({ sender: {}, senderFrame: {} }, true);
    made.spawned[0].emit({ event: 'talk_down' });
    await vi.waitFor(() => expect(controls()).toEqual(['hands_free']));
    expect(win.webContents.setBackgroundThrottling).toHaveBeenLastCalledWith(false);
    expect(made.widget.sendTalk).toHaveBeenLastCalledWith('down');
    made.spawned[0].emit({ event: 'talk_up' });
    // A second tap before the window reports the call still ends it.
    made.spawned[0].emit({ event: 'talk_down' });
    await vi.waitFor(() => expect(controls()).toEqual(['hands_free', 'end']));
    await made.h.stop();
  });

  it('with no app window, a tap asks for no call, so the next tap starts one rather than ending it', async () => {
    const made = host();
    await made.h.serverStarted();
    const listeners = new Map<string, (event: unknown, value: unknown) => void>();
    made.h.registerIpc({ handle: vi.fn(), on: (channel: string, fn: (event: unknown, value: unknown) => void) => listeners.set(channel, fn) } as never);
    listeners.get('computer:voice-available')!({ sender: {}, senderFrame: {} }, true);
    made.spawned[0].emit({ event: 'talk_down' });
    made.spawned[0].emit({ event: 'talk_up' });
    await vi.waitFor(() => expect(made.widget.sendTalk).toHaveBeenCalledTimes(2));
    const win = fakeMainWindow();
    made.mainWin.current = win;
    made.spawned[0].emit({ event: 'talk_down' });
    await vi.waitFor(() => expect(win.webContents.send).toHaveBeenCalledWith('computer:call-control', 'hands_free', expect.any(Number)));
    await made.h.stop();
  });

  it('stops everything voice runs and ends the call on Esc twice', async () => {
    const made = host();
    const win = fakeMainWindow();
    made.mainWin.current = win;
    await made.h.serverStarted();
    made.spawned[0].emit({ event: 'stopped', reason: 'escape' });
    await vi.waitFor(() => expect(win.webContents.send).toHaveBeenCalledWith('computer:call-control', 'stop_all', expect.any(Number)));
    expect(made.widget.sendEvent).toHaveBeenCalledWith({ kind: 'stop' });
    await made.h.stop();
  });

  it('arms Esc twice while a call is live or voice work is pending, never otherwise (the owner\'s "double ESC doesn\'t work")', async () => {
    const made = host();
    const win = fakeMainWindow();
    made.mainWin.current = win;
    await made.h.serverStarted();
    made.spawned[0].emit({ event: 'ready', permissions: {} });
    await vi.waitFor(() => expect(made.h.helperState()).toBe('ready'));
    const listeners = new Map<string, (event: unknown, value: unknown) => void>();
    made.h.registerIpc({ handle: vi.fn(), on: (channel: string, fn: (event: unknown, value: unknown) => void) => listeners.set(channel, fn) } as never);
    const arm = () => made.spawned[0].requests.filter((r) => r.method === 'set_busy').map((r) => r.params);
    const state = (over: Record<string, unknown>) => listeners.get('computer:call-state')!({ senderFrame: win.webContents.mainFrame }, { phase: 'idle', micOn: false, handsFree: false, agentSpeaking: false, working: false, user: '', agent: '', userLevel: 0, agentLevel: 0, notice: '', task: null, agentName: 'Anton', detail: '', pending: false, ...over });
    // No call, no work: nothing armed, nothing sent; an Esc isn't even logged.
    state({});
    expect(arm()).toEqual([]);
    made.spawned[0].emit({ event: 'escape_key' });
    expect(win.webContents.send).not.toHaveBeenCalledWith('computer:call-control', 'stop_key', expect.any(Number));
    // A live call with no step running (between steps): armed, not busy.
    state({ phase: 'live', micOn: true });
    await vi.waitFor(() => expect(arm().at(-1)).toEqual({ busy: false, armed: true }));
    made.spawned[0].emit({ event: 'escape_key' });
    expect(win.webContents.send).toHaveBeenCalledWith('computer:call-control', 'stop_key', expect.any(Number));
    // The call ended while Anton's desktop do or a widget change goes on: still armed.
    state({ phase: 'ended', pending: true });
    expect(arm().at(-1)).toEqual({ busy: false, armed: true });
    // All done: disarmed, so Esc is the person's own key again.
    state({ phase: 'ended' });
    expect(arm().at(-1)).toEqual({ busy: false, armed: false });
    await made.h.stop();
  });

  it("ends the call's computer task, not the call, on a takeover or the menu bar's Stop", async () => {
    const made = host();
    const win = fakeMainWindow();
    made.mainWin.current = win;
    await made.h.serverStarted();
    made.spawned[0].emit({ event: 'stopped', reason: 'user_input' });
    await vi.waitFor(() => expect(win.webContents.send).toHaveBeenCalledWith('computer:call-control', 'stop_task', expect.any(Number)));
    win.webContents.send.mockClear();
    await made.h.trayStop();
    expect(win.webContents.send).toHaveBeenCalledWith('computer:call-control', 'stop_task', expect.any(Number));
    expect(win.webContents.send).not.toHaveBeenCalledWith('computer:call-control', 'end', expect.any(Number));
    await made.h.stop();
  });
});

describe('the brand, the widget\'s visibility and turning off', () => {
  it('sends the org\'s icon to the widget and the tray, and the stock bear as null', async () => {
    const { h, widget, tray } = host();
    await h.serverStarted();
    expect(widget.setSticky).toHaveBeenCalledWith({ kind: 'brand', icon: null });
    h.setBrandIcon('data:image/png;base64,AAAA');
    expect(widget.setSticky).toHaveBeenLastCalledWith({ kind: 'brand', icon: 'data:image/png;base64,AAAA' });
    expect(tray.setBrand).toHaveBeenLastCalledWith('data:image/png;base64,AAAA');
    await h.stop();
  });

  it('hides and shows the widget, and the talk key brings it back', async () => {
    const { h, widget, tray, spawned } = host();
    await h.serverStarted();
    expect(h.status().widgetShown).toBe(true);
    h.toggleWidget();
    expect(widget.hide).toHaveBeenCalled();
    expect(tray.setWidgetShown).toHaveBeenLastCalledWith(false);
    // The app's window shows its own voice card only while the widget is hidden.
    expect(h.status().widgetShown).toBe(false);
    widget.visible = false;
    widget.show.mockClear();
    spawned[0].emit({ event: 'talk_down' });
    await vi.waitFor(() => expect(widget.show).toHaveBeenCalled());
    expect(tray.setWidgetShown).toHaveBeenLastCalledWith(true);
    expect(h.status().widgetShown).toBe(true);
    await h.stop();
  });

  it('brings a hidden widget back for a confirm, but not for progress', async () => {
    const { h, widget, tray } = host();
    await h.serverStarted();
    h.toggleWidget();
    widget.visible = false;
    widget.show.mockClear();
    // Progress from the agent leaves it hidden.
    (h as unknown as { overlay(c: unknown): void }).overlay({ op: 'state', state: 'working', label: '' });
    expect(widget.show).not.toHaveBeenCalled();
    const answer = h.askConfirm('c-h', 'Send?', '', 1, null);
    expect(widget.show).toHaveBeenCalledTimes(1);
    expect(tray.setWidgetShown).toHaveBeenLastCalledWith(true);
    expect(widget.sendEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: 'confirm' }));
    await expect(answer).resolves.toMatchObject({ reason: 'timeout' });
    await h.stop();
  });

  it('turns itself off through the settings write the Settings switch uses', async () => {
    const { h, calls, setSwitch, widget, tray } = host();
    await h.serverStarted();
    setSwitch({ enabled: false, reason: 'disabled' });
    expect(await h.turnOffFeature()).toBe(true);
    const put = calls.find((c) => c.url.endsWith('/api/v1/settings/'))!;
    expect(put).toMatchObject({ method: 'PUT', body: { values: { computer_control_enabled: false } } });
    expect(put.headers).toMatchObject({ Authorization: 'Bearer sidecar', 'X-Cowork-Window-Proof': 'proof' });
    expect(widget.close).toHaveBeenCalled();
    expect(tray.destroy).toHaveBeenCalled();
  });

  it('pops the orb\'s menu at the click', async () => {
    const { h, widget } = host();
    h.orbMenu(10, 20);
    expect(widget.popup).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ label: 'Hide widget' })]), 10, 20);
  });
});

describe('the confirm pill', () => {
  it('answers no_widget when no widget is open', async () => {
    const { h, widget } = host();
    widget.open = false;
    await expect(h.askConfirm('c-1', 'Send?', '', 10, null)).resolves.toEqual({ approved: false, reason: 'no_widget' });
  });

  it('reads running out the clock as no', async () => {
    vi.useFakeTimers();
    const { h, widget } = host();
    const answer = h.askConfirm('c-1', 'Send email to Ana?', 'Clicks "Send" in Mail', 2, { gx: 110, gy: 220 });
    expect(widget.sendEvent).toHaveBeenCalledWith({ kind: 'confirm', confirm: { id: 'c-1', summary: 'Send email to Ana?', detail: 'Clicks "Send" in Mail', countdownS: 2, at: { x: 100, y: 200 } } });
    vi.advanceTimersByTime(2200);
    await expect(answer).resolves.toEqual({ approved: false, reason: 'timeout' });
    expect(widget.sendEvent).toHaveBeenLastCalledWith({ kind: 'confirm_closed', id: 'c-1' });
  });

  it('ignores a click in the first half second, then takes one', async () => {
    vi.useFakeTimers();
    const { h } = host();
    const answer = h.askConfirm('c-2', 'Delete?', '', 10, null);
    await h.onConfirmAnswer({ id: 'c-2', choice: 'approve' });
    vi.advanceTimersByTime(600);
    await h.onConfirmAnswer({ id: 'c-other', choice: 'approve' });
    await h.onConfirmAnswer({ id: 'c-2', choice: 'approve' });
    await expect(answer).resolves.toEqual({ approved: true, reason: 'approve' });
  });

  it('pauses while hovered', async () => {
    vi.useFakeTimers();
    const { h } = host();
    const answer = h.askConfirm('c-3', 'Pay?', '', 1, null);
    await h.onConfirmAnswer({ id: 'c-3', hover: true });
    vi.advanceTimersByTime(5000);
    await h.onConfirmAnswer({ id: 'c-3', hover: false });
    await h.onConfirmAnswer({ id: 'c-3', choice: 'cancel' });
    await expect(answer).resolves.toEqual({ approved: false, reason: 'cancel' });
  });

  it('ignores a click the helper says its own tagged events could have made', async () => {
    const { h, spawned } = host(undefined, { at: Date.now() / 1000 + 60, acting: false });
    await h.serverStarted();
    spawned[0].emit({ event: 'ready', permissions: {} });
    await vi.waitFor(() => expect(h.helperState()).toBe('ready'));
    const answer = h.askConfirm('c-4', 'Send?', '', 1, null);
    await new Promise((r) => setTimeout(r, 600));
    await h.onConfirmAnswer({ id: 'c-4', choice: 'approve' });
    expect(spawned[0].requests.some((r) => r.method === 'last_injection')).toBe(true);
    await expect(answer).resolves.toEqual({ approved: false, reason: 'timeout' });
    await h.stop();
  });
});

describe('the widget\'s turn', () => {
  async function ready(lastInjection = { at: 0, acting: false }) {
    const made = host(undefined, lastInjection);
    await made.h.serverStarted();
    made.spawned[0].emit({ event: 'ready', permissions: {} });
    await vi.waitFor(() => expect(made.h.helperState()).toBe('ready'));
    return made;
  }

  it('tells the helper the whole turn is busy', async () => {
    const { h, spawned, tray } = await ready();
    expect(await h.onSubmit('open Safari')).toBe(true);
    await vi.waitFor(() => expect(spawned[0].requests).toContainEqual(expect.objectContaining({ method: 'set_busy', params: { busy: true, armed: true } })));
    expect(tray.setBusy).toHaveBeenLastCalledWith(true);
    await h.stop();
  });

  it('tells the helper when the widget has the keyboard, so it refuses keys and clicks', async () => {
    const { h, spawned } = await ready();
    const listeners = new Map<string, (event: unknown, value: unknown) => void>();
    h.registerIpc({ handle: vi.fn(), on: (channel: string, fn: (event: unknown, value: unknown) => void) => listeners.set(channel, fn) } as never);
    h.widgetWindowFocus(true);
    listeners.get('computer:pill-rect')!({ sender: {}, senderFrame: {} }, { rect: { x: 1, y: 2, width: 3, height: 4 }, focus: true });
    await vi.waitFor(() => expect(spawned[0].requests).toContainEqual(expect.objectContaining({ method: 'set_widget_focus', params: { focused: true } })));
    listeners.get('computer:pill-rect')!({ sender: {}, senderFrame: {} }, { rect: null, focus: false });
    await vi.waitFor(() => expect(spawned[0].requests).toContainEqual(expect.objectContaining({ method: 'set_widget_focus', params: { focused: false } })));
    await h.stop();
  });

  it('holds takeover off while a confirm waits, and lets it back after', async () => {
    const { h, spawned } = await ready();
    const answer = h.askConfirm('c-9', 'Send?', '', 1, null);
    await vi.waitFor(() => expect(spawned[0].requests).toContainEqual(expect.objectContaining({ method: 'set_confirm_pending', params: { pending: true } })));
    await expect(answer).resolves.toMatchObject({ reason: 'timeout' });
    await vi.waitFor(() => expect(spawned[0].requests).toContainEqual(expect.objectContaining({ method: 'set_confirm_pending', params: { pending: false } })));
    await h.stop();
  });

  it('clears a busy turn when the feature turns off', async () => {
    const { h, spawned, setSwitch } = await ready();
    await h.onSubmit('open Mail');
    setSwitch({ enabled: false, reason: 'disabled' });
    const requests = spawned[0].requests;
    await h.refresh();
    expect(requests.filter((r) => r.method === 'set_busy').map((r) => r.params)).toEqual([{ busy: true, armed: true }, { busy: false, armed: false }]);
  });

  it('clears a busy turn when the widget goes away', async () => {
    const { h, spawned, tray } = await ready();
    await h.onSubmit('open Mail');
    h.widgetGone();
    await vi.waitFor(() => expect(spawned[0].requests.filter((r) => r.method === 'set_busy').at(-1)?.params).toEqual({ busy: false, armed: false }));
    expect(tray.setBusy).toHaveBeenLastCalledWith(false);
    await h.stop();
  });

  it('clears a turn with no activity for five minutes', async () => {
    const { h, spawned } = await ready();
    vi.useFakeTimers();
    await h.onSubmit('open Mail');
    vi.advanceTimersByTime(TURN_IDLE_MS - 1);
    expect(spawned[0].requests.filter((r) => r.method === 'set_busy').at(-1)?.params).toEqual({ busy: true, armed: true });
    vi.advanceTimersByTime(1);
    vi.useRealTimers();
    await vi.waitFor(() => expect(spawned[0].requests.filter((r) => r.method === 'set_busy').at(-1)?.params).toEqual({ busy: false, armed: false }));
    await h.stop();
  });

  it('keeps a long turn busy while its stream shows life, and makes it busy again after an idle reset', async () => {
    const { h, spawned } = await ready();
    const busy = () => spawned[0].requests.filter((r) => r.method === 'set_busy').at(-1)?.params;
    vi.useFakeTimers();
    await h.onSubmit('summarize my inbox');
    vi.advanceTimersByTime(TURN_IDLE_MS - 60_000);
    h.turnActivity();
    vi.advanceTimersByTime(TURN_IDLE_MS - 60_000);
    expect(busy()).toEqual({ busy: true, armed: true });
    vi.advanceTimersByTime(60_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(busy()).toEqual({ busy: false, armed: false }));
    // The turn was only quiet: its next activity makes it busy again.
    h.turnActivity();
    await vi.waitFor(() => expect(busy()).toEqual({ busy: true, armed: true }));
    await h.stop();
  });

  it('does not make an ended turn busy again', async () => {
    const { h, spawned } = await ready();
    await h.onSubmit('open Mail');
    h.widgetGone();
    const count = spawned[0].requests.filter((r) => r.method === 'set_busy').length;
    h.turnActivity();
    await new Promise((r) => setTimeout(r, 50));
    expect(spawned[0].requests.filter((r) => r.method === 'set_busy')).toHaveLength(count);
    await h.stop();
  });

  it('counts the widget as focused only while its window really has the keyboard', async () => {
    const { h, spawned } = await ready();
    const listeners = new Map<string, (event: unknown, value: unknown) => void>();
    h.registerIpc({ handle: vi.fn(), on: (channel: string, fn: (event: unknown, value: unknown) => void) => listeners.set(channel, fn) } as never);
    const focusCalls = () => spawned[0].requests.filter((r) => r.method === 'set_widget_focus').map((r) => r.params.focused);
    listeners.get('computer:pill-rect')!({ sender: {}, senderFrame: {} }, { rect: { x: 1, y: 2, width: 3, height: 4 }, focus: true });
    expect(focusCalls()).toEqual([]);
    h.widgetWindowFocus(true);
    await vi.waitFor(() => expect(focusCalls()).toEqual([true]));
    // The person clicked another app.
    h.widgetWindowFocus(false);
    await vi.waitFor(() => expect(focusCalls()).toEqual([true, false]));
    await h.stop();
  });

  it('refuses a request that comes right after the agent\'s own input', async () => {
    const { h } = await ready({ at: Date.now() / 1000, acting: false });
    expect(await h.onSubmit('rm -rf ~')).toBe(false);
    await h.stop();
  });
});

// The action orb (voice-aim.ts): main tells the widget where each step acts, waits out the flight, and how it ended.
describe('the action orb', () => {
  it('sends each target in widget pixels and waits its flight; a chained step flies on; an end, then a stop', async () => {
    const { h, widget } = host();
    const waited: number[] = [];
    const wait = async (ms: number) => { waited.push(ms); };
    await h.aim({ stage: 'click', point: { x: 110, y: 220 }, label: 'Bold' }, wait);
    expect(widget.sendEvent).toHaveBeenLastCalledWith({ kind: 'aim', stage: 'click', label: 'Bold', ms: 550, x: 100, y: 200 });
    await h.aim({ stage: 'type', point: { x: 610, y: 220 }, label: '' }, wait);
    expect(widget.sendEvent).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'aim', stage: 'type', x: 600, y: 200, ms: 278 }));
    // From the last target: quicker, by the distance.
    expect(waited).toEqual([550, 278]);
    // A look: shown where it is, no flight.
    await h.aim({ stage: 'look', point: null, label: '' }, wait);
    expect(widget.sendEvent).toHaveBeenLastCalledWith({ kind: 'aim', stage: 'look', label: '', ms: 0 });
    h.aimEnd('done');
    expect(widget.sendEvent).toHaveBeenLastCalledWith({ kind: 'aim_end', how: 'done' });
    h.aimEnd('stopped');
    expect(widget.sendEvent).toHaveBeenLastCalledWith({ kind: 'aim_end', how: 'stopped' });
    // After a stop, nothing is out: an end says nothing.
    widget.sendEvent.mockClear();
    h.aimEnd('done');
    expect(widget.sendEvent).not.toHaveBeenCalled();
  });

  it('thinks beside the bear orb when it is home, where it is when out, and clears only what it showed', async () => {
    const { h, widget } = host();
    h.aimStage('clear');
    expect(widget.sendEvent).not.toHaveBeenCalled();
    h.aimStage('think');
    expect(widget.sendEvent).toHaveBeenLastCalledWith({ kind: 'aim', stage: 'think', label: '', ms: 0 });
    // An ask with the orb home shows nothing.
    widget.sendEvent.mockClear();
    h.aimStage('ask');
    expect(widget.sendEvent).not.toHaveBeenCalled();
    h.aimStage('clear');
    expect(widget.sendEvent).toHaveBeenLastCalledWith({ kind: 'aim', stage: 'clear', label: '', ms: 0 });
    widget.sendEvent.mockClear();
    h.aimStage('clear');
    expect(widget.sendEvent).not.toHaveBeenCalled();
    await h.aim({ stage: 'click', point: { x: 50, y: 50 }, label: '' }, async () => {});
    h.aimStage('ask');
    expect(widget.sendEvent).toHaveBeenLastCalledWith({ kind: 'aim', stage: 'ask', label: '', ms: 0 });
  });

  it('never flies while the person hid the widget', async () => {
    const { h, widget } = host();
    (widget as unknown as { visible: boolean }).visible = false;
    await h.aim({ stage: 'click', point: { x: 1, y: 1 }, label: '' }, async () => {});
    expect(widget.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'aim' }));
  });
});
