import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo, TerminalChunk, TerminalPage } from '../../../../shared/factory-launch';

const xterm = vi.hoisted(() => ({
  written: [] as string[],
  dispose: vi.fn(),
  onData: null as ((data: string) => void) | null,
  onKey: null as ((event: { key: string; domEvent: KeyboardEvent }) => void) | null,
  keyHandler: null as ((event: KeyboardEvent) => boolean) | null,
  /* What the key handler answered for the last key pressed. */
  keyHandled: null as boolean | null,
  failToOpen: false,
  /* The theme the last terminal opened with. */
  theme: undefined as { foreground?: string } | undefined,
}));
const attest = vi.hoisted(() => vi.fn());
const launch = vi.hoisted(() => ({
  dataListeners: new Set<(sessionId: string, chunk: TerminalChunk) => void>(),
  page: vi.fn(),
  write: vi.fn(),
  resize: vi.fn(),
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    static strings = { promptLabel: '', tooMuchOutput: '' };
    cols = 80;
    rows = 24;
    options = {};
    constructor(options?: { theme?: { foreground?: string } }) {
      xterm.theme = options?.theme;
      if (xterm.failToOpen) throw new Error('xterm failed to load');
    }
    loadAddon() {}
    textarea: HTMLTextAreaElement | undefined;
    /* Like xterm, it reads keys in a textarea inside the container, and a
       key its handler lets through reaches onKey and onData. */
    open(container: HTMLElement) {
      this.cols = Number(container.parentElement?.dataset.columns) || 80;
      const textarea = document.createElement('textarea');
      container.appendChild(textarea);
      this.textarea = textarea;
      textarea.addEventListener('keydown', (event) => {
        xterm.keyHandled = xterm.keyHandler?.(event) ?? true;
        if (!xterm.keyHandled) return;
        const data = event.key === 'Escape' ? '\x1b' : event.key;
        xterm.onKey?.({ key: data, domEvent: event });
        xterm.onData?.(data);
      });
    }
    focus() {}
    blur() {}
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { xterm.keyHandler = handler; }
    onData(handler: (data: string) => void) { xterm.onData = handler; }
    onKey(handler: (event: { key: string; domEvent: KeyboardEvent }) => void) { xterm.onKey = handler; return { dispose() {} }; }
    hasSelection() { return false; }
    getSelection() { return ''; }
    write(data: string, callback?: () => void) {
      xterm.written.push(data);
      queueMicrotask(() => callback?.());
    }
    dispose() { xterm.dispose(); }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('./inputOrigins', async (importOriginal) => ({
  ...await importOriginal<typeof import('./inputOrigins')>(),
  attestTerminalInput: attest,
}));
/* The page's End agent reaches the rest of the host through its requests, so
   only the terminal's calls are replaced. */
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: {
    page: launch.page,
    write: launch.write,
    resize: launch.resize,
    onData: (listener: (sessionId: string, chunk: TerminalChunk) => void) => {
      launch.dataListeners.add(listener);
      return () => { launch.dataListeners.delete(listener); };
    },
  },
}));

import { AgentTerminal } from './AgentTerminal';
import { HostedAgentTerminal } from './HostedAgentTerminal';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';

function push(sessionId: string, seq: number, data: string) {
  for (const listener of launch.dataListeners) listener(sessionId, { seq, data });
}

function page(items: TerminalChunk[], nextSeq: number): TerminalPage {
  return { items, firstSeq: items[0]?.seq ?? nextSeq, nextSeq, status: 'running', exitCode: null };
}

beforeEach(() => {
  xterm.written = [];
  xterm.dispose.mockClear();
  xterm.onData = null;
  xterm.onKey = null;
  xterm.keyHandler = null;
  xterm.keyHandled = null;
  xterm.failToOpen = false;
  attest.mockReset();
  launch.dataListeners.clear();
  launch.page.mockReset();
  launch.write.mockReset();
  launch.resize.mockReset();
});

describe('AgentTerminal', () => {
  it("draws its output in --ink, as Code mode's terminals do, not the user's panel's --ink-2", async () => {
    document.body.style.setProperty('--ink', '#F2F6FF');
    document.body.style.setProperty('--ink-2', '#C7D2E5');
    try {
      render(<AgentTerminal sessionId={SESSION} />);
      await waitFor(() => expect(xterm.theme).toMatchObject({ foreground: '#F2F6FF' }));
    } finally {
      document.body.style.removeProperty('--ink');
      document.body.style.removeProperty('--ink-2');
    }
  });

  it('draws the buffered page, then what arrived meanwhile past its last seq, once each', async () => {
    launch.page.mockImplementation(async () => {
      push(SESSION, 2, 'b');
      push(SESSION, 3, 'c');
      return page([{ seq: 1, data: 'a' }, { seq: 2, data: 'b' }], 2);
    });
    render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    act(() => push(SESSION, 4, 'd'));
    expect(xterm.written).toEqual(['a', 'b', 'c', 'd']);
    expect(launch.page).toHaveBeenCalledWith(SESSION, 0);
  });

  it('says the Terminal is unavailable when the view cannot open', async () => {
    xterm.failToOpen = true;
    launch.page.mockResolvedValue(page([], 0));
    const view = render(<AgentTerminal sessionId={SESSION} />);
    expect(await view.findByRole('alert')).toHaveTextContent('This agent’s Terminal is unavailable.');
    expect(view.container.querySelector('.factory-agent__terminal')).toBeNull();
  });

  it('offers Retry when the view cannot open, which opens the view again', async () => {
    xterm.failToOpen = true;
    launch.page.mockResolvedValue(page([], 0));
    const view = render(<AgentTerminal sessionId={SESSION} />);
    await view.findByRole('alert');
    xterm.failToOpen = false;
    fireEvent.click(view.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    expect(view.queryByRole('alert')).toBeNull();
    expect(view.container.querySelector('.factory-agent__terminal')).not.toBeNull();
  });

  it("ignores another agent's output", async () => {
    launch.page.mockResolvedValue(page([], 0));
    render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    act(() => push('00000000-0000-4000-8000-000000000000', 1, 'other'));
    expect(xterm.written).toEqual([]);
  });

  it('sends its size and the typed input to the agent', async () => {
    launch.page.mockResolvedValue(page([], 0));
    render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    xterm.onData?.('y\r');
    expect(launch.write).toHaveBeenCalledWith(SESSION, 'y\r');
    expect(launch.resize).toHaveBeenCalledWith(SESSION, 80, 24);
  });

  it("registers a launch's typed line before its Enter reaches the agent, and holds later keys behind it", async () => {
    launch.page.mockResolvedValue(page([], 0));
    let release!: () => void;
    attest.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    render(<AgentTerminal sessionId={SESSION} launchSeq={7} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const type = (key: string) => {
      xterm.onKey?.({ key, domEvent: { isTrusted: true } as KeyboardEvent });
      xterm.onData?.(key);
    };
    type('h');
    type('i');
    type('\r');
    type('x');
    expect(launch.write.mock.calls).toEqual([[SESSION, 'h', 7], [SESSION, 'i', 7]]);
    await waitFor(() => expect(attest).toHaveBeenCalledWith(expect.any(String), SESSION, 7, expect.objectContaining({ prompt: 'hi' })));
    await act(async () => { release(); });
    await waitFor(() => expect(launch.write.mock.calls).toEqual([[SESSION, 'h', 7], [SESSION, 'i', 7], [SESSION, '\r', 7], [SESSION, 'x', 7]]));
  });

  it('sends nothing while read-only, and drops a key that waited behind a typed line when the page turned read-only', async () => {
    launch.page.mockResolvedValue(page([], 0));
    let release!: () => void;
    attest.mockImplementation(() => new Promise<void>((resolve) => { release = resolve; }));
    const { rerender } = render(<AgentTerminal sessionId={SESSION} launchSeq={7} readOnly />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const type = (key: string) => {
      xterm.onKey?.({ key, domEvent: { isTrusted: true } as KeyboardEvent });
      xterm.onData?.(key);
    };
    type('a');
    expect(launch.write).not.toHaveBeenCalled();
    rerender(<AgentTerminal sessionId={SESSION} launchSeq={7} />);
    type('h');
    type('\r');
    expect(launch.write.mock.calls).toEqual([[SESSION, 'h', 7]]);
    await waitFor(() => expect(attest).toHaveBeenCalledOnce());
    rerender(<AgentTerminal sessionId={SESSION} launchSeq={7} readOnly />);
    await act(async () => { release(); });
    rerender(<AgentTerminal sessionId={SESSION} launchSeq={7} />);
    await act(async () => { await Promise.resolve(); });
    expect(launch.write.mock.calls).toEqual([[SESSION, 'h', 7]]);
  });

  it('sizes a shared PTY from the focused pane, including when the panes swap focus', async () => {
    launch.page.mockResolvedValue(page([], 0));
    const pane = (columns: number, focused: boolean) =>
      <div data-columns={columns}><AgentTerminal sessionId={SESSION} focused={focused} /></div>;
    const left = render(pane(60, true));
    await waitFor(() => expect(launch.resize).toHaveBeenCalledWith(SESSION, 60, 24));
    const right = render(pane(120, false));
    await waitFor(() => expect(launch.dataListeners.size).toBe(2));
    expect(launch.resize.mock.calls).toEqual([[SESSION, 60, 24]]);
    left.rerender(pane(60, false));
    right.rerender(pane(120, true));
    expect(launch.resize.mock.calls).toEqual([[SESSION, 60, 24], [SESSION, 120, 24]]);
  });

  it("passes on xterm's answers only from the focused pane while the agent shows in both, and from the other pane once it shows alone", async () => {
    launch.page.mockResolvedValue(page([], 0));
    const answer = '\x1b[1;1R';
    const focusedPane = render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const focusedOnData = xterm.onData;
    render(<AgentTerminal sessionId={SESSION} focused={false} />);
    await waitFor(() => expect(xterm.onData).not.toBe(focusedOnData));
    xterm.onData?.(answer);
    expect(launch.write).not.toHaveBeenCalled();

    focusedPane.unmount();
    xterm.onData?.(answer);
    expect(launch.write).toHaveBeenCalledExactlyOnceWith(SESSION, answer);
  });

  it('replays a replacement process from its first chunk in the same mounted agent page', async () => {
    const agent: HostedAgentInfo = {
      sessionId: SESSION, launchSeq: 41, name: 'work', flowAgent: 'start_work', workItemId: 'wi_1',
      claudeVersion: null, model: null, effort: null, ultracode: false, permissionMode: null,
      cwd: '/work', commit: null, running: true, exitCode: null,
    };
    launch.page.mockResolvedValueOnce(page([{ seq: 100, data: 'prior output' }], 100))
      .mockResolvedValueOnce(page([{ seq: 1, data: 'new prompt' }], 1));
    const view = render(<HostedAgentTerminal agent={agent} />);
    await waitFor(() => expect(xterm.written).toEqual(['prior output']));
    view.rerender(<HostedAgentTerminal agent={{ ...agent, launchSeq: 42 }} />);
    await waitFor(() => expect(xterm.written).toEqual(['prior output', 'new prompt']));
    act(() => push(SESSION, 2, 'new response'));
    expect(xterm.written.at(-1)).toBe('new response');
    expect(xterm.dispose).toHaveBeenCalledOnce();
    expect(launch.page.mock.calls).toEqual([[SESSION, 0], [SESSION, 0]]);
  });

  it("draws nothing from an earlier agent whose page answers after the view moved on", async () => {
    const OTHER = '7c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e';
    let answerFirst!: (page: TerminalPage) => void;
    launch.page.mockImplementation((sessionId: string) => (sessionId === SESSION
      ? new Promise<TerminalPage>((resolve) => { answerFirst = resolve; })
      : Promise.resolve(page([{ seq: 1, data: 'other' }], 1))));
    const view = render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(launch.page).toHaveBeenCalledWith(SESSION, 0));
    view.rerender(<AgentTerminal sessionId={OTHER} />);
    await waitFor(() => expect(xterm.written).toEqual(['other']));
    await act(async () => { answerFirst(page([{ seq: 1, data: 'late' }], 1)); });
    act(() => push(SESSION, 2, 'late-chunk'));
    expect(xterm.written).toEqual(['other']);
  });

  it("returns focus on Cmd+Esc to the element that had it, and a launch's agent gets no keystroke", async () => {
    launch.page.mockResolvedValue(page([], 0));
    const view = render(<div><button type="button">Work items</button><AgentTerminal sessionId={SESSION} launchSeq={7} /></div>);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    const before = view.getByRole('button', { name: 'Work items' });
    const textarea = view.container.querySelector<HTMLTextAreaElement>('.factory-agent__terminal textarea')!;
    before.focus();
    textarea.focus();

    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', metaKey: true, bubbles: true, cancelable: true }));
    expect(xterm.keyHandled).toBe(false);
    expect(document.activeElement).toBe(before);
    await act(async () => {});
    expect(launch.write).not.toHaveBeenCalled();
    expect(attest).not.toHaveBeenCalled();

    /* The mock passes a key the handler lets through to the agent. */
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(launch.write).toHaveBeenCalledWith(SESSION, '\x1b', 7);
  });

  it('stops listening when it unmounts, and leaves the agent running', async () => {
    launch.page.mockResolvedValue(page([], 0));
    const view = render(<AgentTerminal sessionId={SESSION} />);
    await waitFor(() => expect(xterm.onData).not.toBeNull());
    view.unmount();
    expect(launch.dataListeners.size).toBe(0);
    expect(launch.write).not.toHaveBeenCalled();
  });
});
