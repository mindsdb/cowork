import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const hostMock = vi.hoisted(() => ({
  exitListener: null,
  isCodingTerminalRunning: vi.fn(),
  getCodingTerminalMode: vi.fn(),
  killCodingTerminal: vi.fn(),
  startCodingTerminal: vi.fn(),
  sendCodingTerminalInput: vi.fn(),
  resizeCodingTerminal: vi.fn(),
  openExternal: vi.fn(),
  onCodingTerminalData: () => () => {},
  onCodingTerminalExit(cb) {
    hostMock.exitListener = cb;
    return () => {};
  },
}));
vi.mock('../../platform/host', () => ({ host: hostMock }));

const terminals = vi.hoisted(() => []);
/* The click handler the last web-links addon was built with. */
const webLinks = vi.hoisted(() => ({ handler: null }));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor(options) {
      this.cols = 80;
      this.rows = 24;
      this.options = { ...options };
      this.reset = vi.fn();
      this.focus = vi.fn();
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
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class { constructor(handler) { webLinks.handler = handler; } },
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import CodingTerminal, { __resetRelaunchesForTests } from './CodingTerminal';
import { PROMPT_ICON_FONTS } from '../terminal/terminalFont';

const RELAUNCH = 'Relaunch on your own sign-in';

beforeEach(() => {
  __resetRelaunchesForTests();
  terminals.length = 0;
  hostMock.exitListener = null;
  hostMock.isCodingTerminalRunning.mockReset().mockResolvedValue(false);
  hostMock.getCodingTerminalMode.mockReset().mockResolvedValue(null);
  hostMock.killCodingTerminal.mockReset().mockResolvedValue(undefined);
  hostMock.startCodingTerminal.mockReset().mockResolvedValue({ ok: true, notice: 'resumed' });
  hostMock.resizeCodingTerminal.mockReset();
  hostMock.openExternal.mockReset().mockResolvedValue(undefined);
  webLinks.handler = null;
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  }
});

afterEach(() => {
  vi.clearAllMocks();
});

/* A saved Claude Code task, with the model it ran on, as ChatView shows it. */
function taskView(taskId = 'task-1') {
  return <CodingTerminal taskId={taskId} projectPath="/Users/someone/repo" model="claude-sonnet" />;
}

/* ChatView keys the view by task, so each task it shows gets a new view. */
function keyedView(taskId) {
  return <CodingTerminal key={taskId} taskId={taskId} projectPath="/Users/someone/repo" model="claude-sonnet" />;
}

function renderTask() {
  return render(taskView());
}

/* A start that settles only when the test calls the function it returns. */
function startThatWaits() {
  let settle;
  hostMock.startCodingTerminal.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
  return (result) => settle(result);
}

async function refusedWith(result) {
  const user = userEvent.setup();
  hostMock.startCodingTerminal.mockResolvedValue(result);
  renderTask();
  await user.click(await screen.findByRole('button', { name: RELAUNCH }));
}

describe("a saved Claude Code task's view", () => {
  it('offers the saved model through MindsHub only after an explicit click', async () => {
    hostMock.startCodingTerminal.mockResolvedValue({ ok: true, mode: 'mindshub', notice: 'resumed' });
    const user = userEvent.setup();
    render(<CodingTerminal taskId="task-1" projectPath="/repo" model="claude-sonnet" />);
    const hosted = await screen.findByRole('button', { name: 'Relaunch on MindsHub' });
    expect(screen.getByRole('button', { name: RELAUNCH })).toBeEnabled();
    expect(hostMock.startCodingTerminal).not.toHaveBeenCalled();
    await user.click(hosted);
    expect(hostMock.startCodingTerminal).toHaveBeenCalledWith('task-1', {
      mode: 'mindshub', model: 'claude-sonnet', projectPath: '/repo',
    }, 80, 24);
    expect(await screen.findByRole('status')).toHaveTextContent('Relaunched on MindsHub in the saved conversation.');
  });

  it.each([
    ['signedOut', 'Sign in to Cowork and try again.'],
    ['organizationKeyUnavailable', "The MindsHub key for this organization isn't available yet. Reconnect and try again."],
  ])('shows the recovery action directly after a %s refusal', async (code, message) => {
    hostMock.startCodingTerminal.mockResolvedValue({ ok: false, code });
    renderTask();
    await userEvent.click(await screen.findByRole('button', { name: 'Relaunch on MindsHub' }));
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.getByRole('button', { name: RELAUNCH })).toBeEnabled();
  });

  it('shows an ended MindsHub session even when a new session could be granted', async () => {
    hostMock.isCodingTerminalRunning.mockResolvedValue(true);
    hostMock.getCodingTerminalMode.mockResolvedValue('mindshub_revoked');
    renderTask();
    expect(await screen.findByRole('status')).toHaveTextContent('MindsHub access ended: your sign-in or organization changed.');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Close terminal' }));
    expect(hostMock.killCodingTerminal).toHaveBeenCalledWith('task-1');
    const relaunchOwn = await screen.findByRole('button', { name: RELAUNCH });
    expect(relaunchOwn).toBeEnabled();
    await waitFor(() => expect(relaunchOwn).toHaveFocus());
  });

  it('says the local service restarted, instead of access ended, for a tab the sidecar no longer knows', async () => {
    hostMock.isCodingTerminalRunning.mockResolvedValue(true);
    hostMock.getCodingTerminalMode.mockResolvedValue('mindshub_restarted');
    renderTask();
    expect(await screen.findByRole('status')).toHaveTextContent('Cowork’s local service restarted, so this tab’s MindsHub access ended. Relaunch on MindsHub to continue.');
    expect(screen.queryByText(/relaunch on your own sign-in$/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Close terminal' })).toBeEnabled();
  });

  it.each([
    ['mindshub_revoked', 'MindsHub access ended: your sign-in or organization changed.'],
    ['mindshub_restarted', 'Cowork’s local service restarted, so this tab’s MindsHub access ended. Relaunch on MindsHub to continue.'],
  ])('keeps the %s line after Claude exits, instead of the launch notice', async (mode, line) => {
    hostMock.startCodingTerminal.mockResolvedValue({ ok: true, mode: 'mindshub', notice: 'resumed' });
    hostMock.getCodingTerminalMode.mockResolvedValue(mode);
    const user = userEvent.setup();
    renderTask();
    await user.click(await screen.findByRole('button', { name: 'Relaunch on MindsHub' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(line));

    act(() => hostMock.exitListener('task-1', 0));

    expect(await screen.findByRole('button', { name: RELAUNCH })).toBeEnabled();
    expect(screen.getByRole('status')).toHaveTextContent(line);
    expect(screen.queryByText('Relaunched on MindsHub in the saved conversation.')).toBeNull();
  });

  it('disables MindsHub with the missing-model line for a task with no saved model', async () => {
    render(<CodingTerminal taskId="task-1" projectPath="/repo" />);
    expect(await screen.findByText('This task has no usable MindsHub model. Relaunch on your own sign-in.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Relaunch on MindsHub' })).toBeDisabled();
    expect(screen.getByRole('button', { name: RELAUNCH })).toBeEnabled();
  });

  it.each(['managedLogin', 'mintFailed'])('keeps the own-sign-in option after a %s refusal', async code => {
    hostMock.startCodingTerminal.mockResolvedValue({ ok: false, code });
    const user = userEvent.setup();
    renderTask();
    await user.click(await screen.findByRole('button', { name: 'Relaunch on MindsHub' }));
    expect(await screen.findByText(/Relaunch on your own sign-in[. ]/)).toBeVisible();
    expect(screen.getByRole('button', { name: RELAUNCH })).toBeEnabled();
  });

  it('starts nothing when it opens, and offers the relaunch on the user\'s own sign-in', async () => {
    renderTask();

    expect(await screen.findByRole('button', { name: RELAUNCH })).toBeTruthy();
    expect(hostMock.startCodingTerminal).not.toHaveBeenCalled();
  });

  it('relaunches only on the pick, with the project and no message or model, and says it resumed', async () => {
    const user = userEvent.setup();
    renderTask();

    await user.click(await screen.findByRole('button', { name: RELAUNCH }));

    expect(hostMock.startCodingTerminal).toHaveBeenCalledWith('task-1', { projectPath: '/Users/someone/repo' }, 80, 24);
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

  it('focuses the terminal once Claude Code starts, so its first prompt takes keys at once', async () => {
    const user = userEvent.setup();
    renderTask();

    await user.click(await screen.findByRole('button', { name: RELAUNCH }));
    await screen.findByRole('status');

    expect(terminals[0].focus).toHaveBeenCalledTimes(1);
  });

  it('shows the reason of a refusal that carries no known code, keeps offering the relaunch, and leaves focus alone', async () => {
    await refusedWith({ ok: false, reason: 'Claude Code is not installed.' });

    expect(await screen.findByText('Claude Code is not installed.')).toBeTruthy();
    expect(screen.getByRole('button', { name: RELAUNCH })).toBeEnabled();
    expect(terminals[0].focus).not.toHaveBeenCalled();
  });

  it("shows a link refusal in the app's own words, with the path, instead of main's English reason", async () => {
    await refusedWith({
      ok: false,
      reason: 'The English sentence main wrote.',
      code: 'link',
      path: '/Users/someone/repo/.claude-mindshub',
    });

    expect(await screen.findByText("Cowork won't use /Users/someone/repo/.claude-mindshub, because it is a link.")).toBeTruthy();
    expect(screen.queryByText('The English sentence main wrote.')).toBeNull();
    expect(screen.getByRole('button', { name: RELAUNCH })).toBeTruthy();
  });

  it('asks for a desktop update when the desktop app is too old to relaunch on the user\'s own sign-in', async () => {
    await refusedWith({ ok: false, reason: 'The English sentence host wrote.', code: 'updateDesktop' });

    expect(await screen.findByText('Update the desktop app to relaunch this task on your own sign-in.')).toBeTruthy();
    expect(screen.queryByText('The English sentence host wrote.')).toBeNull();
  });

  it('asks for a Claude Code update, naming both versions, when the installed Claude Code is too old', async () => {
    await refusedWith({ ok: false, reason: 'The English sentence main wrote.', code: 'oldClaudeCode', version: '2.1.281', minimum: '2.1.282' });

    expect(await screen.findByText("Claude Code 2.1.281 can't reopen a saved conversation. Update Claude Code to 2.1.282 or later, then relaunch.")).toBeTruthy();
    expect(screen.queryByText('The English sentence main wrote.')).toBeNull();
  });

  it('says the terminal is not available, rather than "unsupported", on a build without it', async () => {
    await refusedWith({ ok: false, reason: 'unsupported', code: 'unsupported' });

    expect(await screen.findByText('Embedded terminal is not available on this build.')).toBeTruthy();
    expect(screen.queryByText('unsupported')).toBeNull();
  });

  it.each([
    ['notInstalled', {}, "Cowork can't find Claude Code on this computer. Install it, then relaunch."],
    [
      'recordUnreadable',
      { path: '/Users/someone/.config/sessions.json' },
      "Cowork can't read its record of Claude Code sessions, /Users/someone/.config/sessions.json. Move the file aside, and the next relaunch starts a new record.",
    ],
    ['timedOut', {}, 'Claude Code took too long to start. Try the relaunch again.'],
    ['hostExited', {}, 'The terminal stopped before Claude Code started. Try the relaunch again.'],
    ['stopped', {}, 'The relaunch stopped before Claude Code started.'],
    ['prepareFailed', { detail: 'EACCES: permission denied' }, "Cowork couldn't prepare the relaunch. EACCES: permission denied"],
    ['hostError', { detail: 'posix_spawnp failed.' }, "The terminal couldn't start Claude Code. posix_spawnp failed."],
  ])("words a %s refusal in the app's own words, then any detail, instead of main's English", async (code, extra, text) => {
    await refusedWith({ ok: false, reason: 'The English sentence main wrote.', code, ...extra });

    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByText(/The English sentence main wrote/)).toBeNull();
    expect(screen.getByRole('button', { name: RELAUNCH })).toBeEnabled();
  });

  it.each([
    ['a start', { ok: true, notice: 'resumed' }],
    ['a refusal', { ok: false, reason: 'Claude Code is not installed.' }],
  ])("keeps %s for one task off the next task's view when the user switches before it settles", async (_label, result) => {
    const user = userEvent.setup();
    let settleFirst;
    hostMock.startCodingTerminal.mockImplementationOnce(() => new Promise((resolve) => { settleFirst = resolve; }));
    const { rerender } = render(taskView('task-a'));
    await user.click(await screen.findByRole('button', { name: RELAUNCH }));
    expect(hostMock.startCodingTerminal).toHaveBeenCalledWith('task-a', expect.anything(), 80, 24);

    rerender(taskView('task-b'));
    const relaunchB = await screen.findByRole('button', { name: RELAUNCH });
    await waitFor(() => expect(terminals).toHaveLength(2));
    expect(relaunchB).toBeEnabled();

    await act(async () => settleFirst(result));

    expect(screen.getByRole('button', { name: RELAUNCH })).toBeEnabled();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText('Claude Code is not installed.')).toBeNull();
    expect(terminals[1].focus).not.toHaveBeenCalled();
  });

  it.each([
    ['a new view of the task, as ChatView mounts', keyedView],
    ['the same view switched back', taskView],
  ])('shows a relaunch still starting on %s, then its notice', async (_label, view) => {
    const user = userEvent.setup();
    const settle = startThatWaits();
    const { rerender } = render(view('task-a'));
    await user.click(await screen.findByRole('button', { name: RELAUNCH }));

    rerender(view('task-b'));
    await waitFor(() => expect(terminals).toHaveLength(2));
    expect(await screen.findByRole('button', { name: RELAUNCH })).toBeEnabled();
    rerender(view('task-a'));
    await waitFor(() => expect(terminals).toHaveLength(3));

    expect(await screen.findByRole('button', { name: RELAUNCH })).toBeDisabled();
    await act(async () => settle({ ok: true, notice: 'resumed' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Relaunched on your own Claude Code sign-in, in the saved conversation.');
    expect(screen.queryByRole('button', { name: RELAUNCH })).toBeNull();
    expect(terminals[2].focus).toHaveBeenCalledTimes(1);
    expect(hostMock.startCodingTerminal).toHaveBeenCalledTimes(1);
  });

  it('shows the notice of a relaunch that settled while the user was on another task', async () => {
    const user = userEvent.setup();
    const settle = startThatWaits();
    const { rerender } = render(keyedView('task-a'));
    await user.click(await screen.findByRole('button', { name: RELAUNCH }));
    rerender(keyedView('task-b'));
    await screen.findByRole('button', { name: RELAUNCH });

    await act(async () => settle({ ok: true, notice: 'new-no-transcript' }));
    expect(screen.queryByRole('status')).toBeNull();
    hostMock.isCodingTerminalRunning.mockImplementation(async (id) => id === 'task-a');
    rerender(keyedView('task-a'));

    expect(await screen.findByRole('status')).toHaveTextContent('in a new conversation, because no saved one was found.');
    await waitFor(() => expect(hostMock.resizeCodingTerminal).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: RELAUNCH })).toBeNull();
  });

  /* main.tsx renders under StrictMode, which runs a new view's effect twice:
     the first run takes the stored result, so the second must keep it. */
  it.each([
    ['notice', { ok: true, notice: 'new-no-transcript' }, () => screen.queryByRole('status'), 'in a new conversation, because no saved one was found.'],
    ['refusal', { ok: false, reason: 'MAIN REASON', code: 'timedOut' }, () => screen.queryByText(/took too long to start/), 'Claude Code took too long to start. Try the relaunch again.'],
  ])("keeps the %s of a relaunch that settled while the user was on another task under React's StrictMode", async (_label, result, shown, text) => {
    const user = userEvent.setup();
    const settle = startThatWaits();
    const strictView = (taskId) => <StrictMode>{keyedView(taskId)}</StrictMode>;
    const { rerender } = render(strictView('task-a'));
    await user.click(await screen.findByRole('button', { name: RELAUNCH }));
    rerender(strictView('task-b'));
    await screen.findByRole('button', { name: RELAUNCH });

    await act(async () => settle(result));
    hostMock.isCodingTerminalRunning.mockImplementation(async (id) => id === 'task-a' && result.ok);
    rerender(strictView('task-a'));

    await waitFor(() => expect(shown()).toHaveTextContent(text));
    await waitFor(() => expect(hostMock.isCodingTerminalRunning).toHaveBeenLastCalledWith('task-a'));
    expect(shown()).toHaveTextContent(text);
  });

  it('shows the refusal of a relaunch that settled while the user was on another task, once', async () => {
    const user = userEvent.setup();
    const settle = startThatWaits();
    const { rerender } = render(keyedView('task-a'));
    await user.click(await screen.findByRole('button', { name: RELAUNCH }));
    rerender(keyedView('task-b'));
    await screen.findByRole('button', { name: RELAUNCH });

    await act(async () => settle({ ok: false, reason: 'The English sentence main wrote.', code: 'timedOut' }));
    rerender(keyedView('task-a'));

    expect(await screen.findByText('Claude Code took too long to start. Try the relaunch again.')).toBeTruthy();
    expect(await screen.findByRole('button', { name: RELAUNCH })).toBeEnabled();

    rerender(keyedView('task-b'));
    rerender(keyedView('task-a'));
    await screen.findByRole('button', { name: RELAUNCH });
    expect(screen.queryByText('Claude Code took too long to start. Try the relaunch again.')).toBeNull();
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

  it('opens a URL in the output and a printed hyperlink in the browser on a click, and a file: link nowhere', async () => {
    renderTask();
    await waitFor(() => expect(webLinks.handler).not.toBeNull());
    const click = new MouseEvent('click');
    const range = { start: { x: 1, y: 1 }, end: { x: 1, y: 1 } };
    const hyperlink = terminals.at(-1).options.linkHandler;
    webLinks.handler(click, 'https://github.com/mindsdb/cowork/pull/1');
    hyperlink.activate(click, 'https://github.com/mindsdb/cowork/pull/2', range);
    webLinks.handler(click, 'file:///etc/passwd');
    hyperlink.activate(click, 'file:///etc/passwd', range);
    expect(hostMock.openExternal.mock.calls).toEqual([['https://github.com/mindsdb/cowork/pull/1'], ['https://github.com/mindsdb/cowork/pull/2']]);
  });

  it('draws in the family --font-mono names at 12.5 px over the app background', async () => {
    document.body.style.setProperty('--font-mono', '"JetBrains Mono", Menlo, monospace');
    try {
      renderTask();
      await waitFor(() => expect(terminals).not.toHaveLength(0));
      expect(terminals.at(-1).options).toMatchObject({
        fontFamily: `"JetBrains Mono", Menlo, monospace, ${PROMPT_ICON_FONTS}`,
        fontSize: 12.5,
        theme: { background: 'transparent' },
      });
    } finally {
      document.body.style.removeProperty('--font-mono');
    }
  });
});
