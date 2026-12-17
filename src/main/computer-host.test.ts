import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputerHost, readComputerSwitch, toAccelerator } from './computer-host';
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
  });

  it('spells a shortcut as an Electron accelerator', () => {
    expect(toAccelerator('ctrl+alt+space')).toBe('Control+Alt+Space');
    expect(toAccelerator('cmd+shift+space')).toBe('Command+Shift+Space');
  });
});

function fakeWidget() {
  return {
    open: true,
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

const fakeTray = () => ({ show: vi.fn(), destroy: vi.fn(), setBusy: vi.fn(), setListening: vi.fn(), setLabels: vi.fn() });

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'computer-host-')); });
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function host(switchBody: unknown = { enabled: true, reason: 'not_registered' }) {
  const { spawn, spawned } = fakeHelperSpawner((method) => (method === 'set_shortcut' ? { registered: true, via: 'hotkey' } : {}));
  const calls: Array<{ url: string; method: string; body: unknown; headers: Record<string, string> }> = [];
  let body = switchBody;
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : undefined, headers: init.headers as Record<string, string> });
    if (url.endsWith(COMPUTER_STATUS_PATH)) return { ok: true, status: 200, json: async () => body } as Response;
    return { ok: true, status: 200 } as Response;
  });
  const widget = fakeWidget();
  const tray = fakeTray();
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
    mainWindow: () => null,
    registerShortcut: vi.fn(() => true),
    unregisterShortcut: vi.fn(),
    showSettings: vi.fn(),
  });
  return { h, spawned, calls, widget, tray, setSwitch: (next: unknown) => { body = next; } };
}

describe('turning the feature on and off', () => {
  it('registers the bridge with the server\'s headers and the proof, and clears it when turned off', async () => {
    const { h, calls, widget, tray, setSwitch } = host();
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
    await h.refresh();
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', url: `http://127.0.0.1:26866${COMPUTER_REGISTRATION_PATH}` });
    expect(h.bridgeUrl()).toBeNull();
    expect(widget.close).toHaveBeenCalled();
    expect(tray.destroy).toHaveBeenCalled();
  });

  it('registers again after a server restart', async () => {
    const { h, calls } = host();
    await h.serverStarted();
    await h.serverStarted();
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(2);
    await h.stop();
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
    h.onConfirmAnswer({ id: 'c-2', choice: 'approve' });
    vi.advanceTimersByTime(600);
    h.onConfirmAnswer({ id: 'c-other', choice: 'approve' });
    h.onConfirmAnswer({ id: 'c-2', choice: 'approve' });
    await expect(answer).resolves.toEqual({ approved: true, reason: 'approve' });
  });

  it('pauses while hovered', async () => {
    vi.useFakeTimers();
    const { h } = host();
    const answer = h.askConfirm('c-3', 'Pay?', '', 1, null);
    h.onConfirmAnswer({ id: 'c-3', hover: true });
    vi.advanceTimersByTime(5000);
    h.onConfirmAnswer({ id: 'c-3', hover: false });
    h.onConfirmAnswer({ id: 'c-3', choice: 'cancel' });
    await expect(answer).resolves.toEqual({ approved: false, reason: 'cancel' });
  });
});
