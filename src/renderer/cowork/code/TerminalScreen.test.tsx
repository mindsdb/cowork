import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { ILinkHandler } from '@xterm/xterm';
import type { TerminalPage } from './api';

const xterm = vi.hoisted(() => ({
  onData: null as ((data: string) => void) | null,
  options: {} as Record<string, unknown>,
  /* The click handler the last web-links addon was built with. */
  webLink: null as ((event: MouseEvent, uri: string) => void) | null,
}));
const api = vi.hoisted(() => ({
  terminal: vi.fn(async () => ({ status: 'running', items: [], first_seq: 0, next_seq: 0 })),
  startTerminal: vi.fn(),
  terminalInput: vi.fn<(id: string, terminalId: string, data: string) => Promise<TerminalPage>>(async () => ({ process_id: 'p1', status: 'running', items: [], first_seq: 0, next_seq: 0 })),
  resizeTerminal: vi.fn(),
  openStream: vi.fn(() => vi.fn()),
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      this.options = { ...options };
      xterm.options = this.options;
    }
    loadAddon() {}
    open() {}
    focus() {}
    attachCustomKeyEventHandler() {}
    onData(handler: (data: string) => void) { xterm.onData = handler; }
    hasSelection() { return false; }
    getSelection() { return ''; }
    write() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class {
    constructor(handler: (event: MouseEvent, uri: string) => void) { xterm.webLink = handler; }
  },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('./api', () => ({
  codingApi: api,
  openCodingTerminalStream: api.openStream,
}));

import { host } from '../../platform/host';
import { TerminalScreen } from './TerminalScreen';
import { PROMPT_ICON_FONTS } from '../terminal/terminalFont';


function decodeBase64(value: string): string {
  return new TextDecoder().decode(Uint8Array.from(window.atob(value), (character) => character.charCodeAt(0)));
}

function receivedInput(): string {
  return api.terminalInput.mock.calls.map(([, , data]) => decodeBase64(data)).join('');
}

async function renderScreen(onError = vi.fn()) {
  render(
    <TerminalScreen
      sessionId="task-1"
      terminalId="terminal-1"
      onState={vi.fn()}
      onError={onError}
      isDisconnectExpected={() => false}
    />,
  );
  await waitFor(() => expect(xterm.onData).not.toBeNull());
  return onError;
}


beforeEach(() => {
  Object.values(api).forEach((mock) => mock.mockClear());
  xterm.onData = null;
  xterm.webLink = null;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('MutationObserver', class { observe() {} disconnect() {} });
});


it('delivers fast keystrokes to the shell in order over one request at a time', async () => {
  const settle: Array<() => void> = [];
  api.terminalInput.mockImplementation(() => new Promise((resolve) => {
    settle.push(() => resolve({ process_id: 'p1', status: 'running', items: [], first_seq: 0, next_seq: 0 }));
  }));
  await renderScreen();

  act(() => { for (const character of '0123456789') xterm.onData!(character); });

  expect(api.terminalInput).toHaveBeenCalledTimes(1);
  while (settle.length) {
    await act(async () => { settle.shift()!(); });
  }

  expect(receivedInput()).toBe('0123456789');
  expect(api.terminalInput.mock.calls.length).toBeLessThan(10);
});


it('reports a failed write once and keeps sending later keystrokes', async () => {
  api.terminalInput.mockRejectedValueOnce(new Error('Terminal is gone.'));
  const onError = await renderScreen();

  await act(async () => { xterm.onData!('a'); });
  await act(async () => { xterm.onData!('b'); });

  await waitFor(() => expect(receivedInput()).toBe('ab'));
  expect(onError).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledWith('Terminal is gone.');
});


it('opens a URL in the output and a printed hyperlink in the browser on a click, and a file: link nowhere', async () => {
  const openExternal = vi.spyOn(host, 'openExternal').mockResolvedValue(undefined);
  try {
    await renderScreen();
    const click = new MouseEvent('click');
    const range = { start: { x: 1, y: 1 }, end: { x: 1, y: 1 } };
    const hyperlink = xterm.options.linkHandler as ILinkHandler;
    xterm.webLink!(click, 'https://github.com/mindsdb/cowork/pull/1');
    hyperlink.activate(click, 'https://github.com/mindsdb/cowork/pull/2', range);
    xterm.webLink!(click, 'file:///etc/passwd');
    hyperlink.activate(click, 'file:///etc/passwd', range);
    await waitFor(() => expect(openExternal).toHaveBeenCalledTimes(2));
    expect(openExternal.mock.calls).toEqual([['https://github.com/mindsdb/cowork/pull/1'], ['https://github.com/mindsdb/cowork/pull/2']]);
  } finally {
    openExternal.mockRestore();
  }
});

it('draws in the family --font-mono names at 12.5 px, then the prompt icon fonts', async () => {
  document.body.style.setProperty('--font-mono', '"JetBrains Mono", Menlo, monospace');
  try {
    await renderScreen();
    expect(xterm.options).toMatchObject({ fontFamily: `"JetBrains Mono", Menlo, monospace, ${PROMPT_ICON_FONTS}`, fontSize: 12.5 });
  } finally {
    document.body.style.removeProperty('--font-mono');
  }
});
