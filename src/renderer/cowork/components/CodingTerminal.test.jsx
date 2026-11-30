import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const hostMock = vi.hoisted(() => ({
  exitListener: null,
  isCodingTerminalRunning: vi.fn(),
  startCodingTerminal: vi.fn(),
  sendCodingTerminalInput: vi.fn(),
  resizeCodingTerminal: vi.fn(),
  onCodingTerminalData: () => () => {},
  onCodingTerminalExit(cb) {
    hostMock.exitListener = cb;
    return () => {};
  },
}));
vi.mock('../../platform/host', () => ({ host: hostMock }));

const terminals = vi.hoisted(() => []);
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor() {
      this.cols = 80;
      this.rows = 24;
      this.options = {};
      this.reset = vi.fn();
      terminals.push(this);
    }
    loadAddon() {}
    open() {}
    onData() {}
    write() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import CodingTerminal from './CodingTerminal';

const RELAUNCH = 'Relaunch on your own sign-in';

beforeEach(() => {
  terminals.length = 0;
  hostMock.exitListener = null;
  hostMock.isCodingTerminalRunning.mockReset().mockResolvedValue(false);
  hostMock.startCodingTerminal.mockReset().mockResolvedValue({ ok: true, notice: 'resumed' });
  hostMock.resizeCodingTerminal.mockReset();
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  }
});

afterEach(() => {
  vi.clearAllMocks();
});

function renderTask() {
  return render(<CodingTerminal taskId="task-1" projectPath="/Users/someone/repo" projectId="project-1" />);
}

describe("a saved Claude Code task's view", () => {
  it('starts nothing when it opens, and offers the relaunch on the user\'s own sign-in', async () => {
    renderTask();

    expect(await screen.findByRole('button', { name: RELAUNCH })).toBeTruthy();
    expect(hostMock.startCodingTerminal).not.toHaveBeenCalled();
  });

  it('relaunches only on the pick, with the project and no message or model, and says it resumed', async () => {
    const user = userEvent.setup();
    renderTask();

    await user.click(await screen.findByRole('button', { name: RELAUNCH }));

    expect(hostMock.startCodingTerminal).toHaveBeenCalledWith('task-1', { projectPath: '/Users/someone/repo', projectId: 'project-1' }, 80, 24);
    expect(await screen.findByRole('status')).toHaveTextContent('Relaunched on your own Claude Code sign-in, in the saved conversation.');
    expect(screen.queryByRole('button', { name: RELAUNCH })).toBeNull();
  });

  it.each([
    ['new-no-transcript', 'in a new conversation, because no saved one was found.'],
    ['new-project-folder', 'in the project folder, because this task has no worktree.'],
  ])('says when the relaunch started a new conversation (%s)', async (notice, text) => {
    const user = userEvent.setup();
    hostMock.startCodingTerminal.mockResolvedValue({ ok: true, notice });
    renderTask();

    await user.click(await screen.findByRole('button', { name: RELAUNCH }));

    expect(await screen.findByRole('status')).toHaveTextContent(text);
  });

  it('shows the reason a relaunch was refused, and keeps offering it', async () => {
    const user = userEvent.setup();
    hostMock.startCodingTerminal.mockResolvedValue({ ok: false, reason: 'Cowork won\'t use /repo/.claude-mindshub, because it is a link.' });
    renderTask();

    await user.click(await screen.findByRole('button', { name: RELAUNCH }));

    expect(await screen.findByText(/because it is a link/)).toBeTruthy();
    expect(screen.getByRole('button', { name: RELAUNCH })).toBeTruthy();
  });

  it('reconnects to a running session without offering a relaunch', async () => {
    hostMock.isCodingTerminalRunning.mockResolvedValue(true);
    renderTask();

    await waitFor(() => expect(hostMock.resizeCodingTerminal).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: RELAUNCH })).toBeNull();
    expect(hostMock.startCodingTerminal).not.toHaveBeenCalled();
  });

  it('offers the relaunch again once Claude Code exits, and clears the old screen before it', async () => {
    const user = userEvent.setup();
    renderTask();
    await user.click(await screen.findByRole('button', { name: RELAUNCH }));
    await screen.findByRole('status');

    act(() => hostMock.exitListener('task-1', 0));
    await user.click(await screen.findByRole('button', { name: RELAUNCH }));

    expect(hostMock.startCodingTerminal).toHaveBeenCalledTimes(2);
    expect(terminals[0].reset).toHaveBeenCalledTimes(2);
  });
});
