import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo, LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { validHandoffStartLine } from '../../../../shared/factory-start-line';
import { HostedStartComposer } from './HostedStartComposer';
import { DEFAULT_START_PICK } from './StartPicks';
import { StartRequestError } from './startRequest';

const project = vi.hoisted(() => vi.fn(async (): Promise<{ resources: unknown[] }> => ({ resources: [] })));
const openSettings = vi.hoisted(() => vi.fn());
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => openSettings }));
const host = vi.hoisted(() => ({
  supportsHostedClaude: vi.fn(() => true),
  preflight: vi.fn(async (): Promise<readonly LaunchCheck[]> => []),
  readMemory: vi.fn(async () => null),
  agents: vi.fn(async (): Promise<HostedAgentInfo[]> => []),
  opened: new Set<(agent: HostedAgentInfo) => void>(),
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryLaunch: { ...host, onOpened: (listener: (agent: HostedAgentInfo) => void) => {
    host.opened.add(listener);
    return () => { host.opened.delete(listener); };
  } },
}));
vi.mock('../../code/api', () => ({
  codingApi: { project },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));

const agent: HostedAgentInfo = {
  sessionId: 'session-12', workItemId: 'wi_12', name: 'start-work-12', flowAgent: 'start_work',
  cwd: '/work', commit: null, running: true, exitCode: null, claudeVersion: null, model: null,
  effort: null, ultracode: false, permissionMode: null,
};
const props = {
  projectId: 'project-1', agent: 'Start work', pick: DEFAULT_START_PICK, onPick: vi.fn(),
  ready: true, failureMessage: 'Start failed.',
};
const pending: LaunchResult = { ok: false, refusal: { code: 'row_pending', sessionId: agent.sessionId } };

async function clickStart() {
  const button = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

beforeEach(() => {
  project.mockReset().mockResolvedValue({ resources: [] });
  host.supportsHostedClaude.mockReset().mockReturnValue(true);
  openSettings.mockReset();
  host.agents.mockReset().mockResolvedValue([]);
  host.opened.clear();
});

afterEach(() => vi.useRealTimers());

describe('HostedStartComposer', () => {
  it.each([
    ['2.1.283', 'high', false],
    ['2.1.283', 'xhigh', true],
    ['2.1.284', 'high', true],
  ] as const)('offers Ultracode on Claude %s at %s: %s', async (version, effort, allowed) => {
    host.preflight.mockResolvedValueOnce([{ code: 'claude_below_2_1_337', level: 'warning', detail: { version } }]);
    const onPick = vi.fn();
    render(<HostedStartComposer {...props} pick={{ model: 'opus', effort, ultracode: allowed }}
      onPick={onPick} onStart={async () => pending} />);
    await screen.findByRole('button', { name: 'Start anyway' });
    fireEvent.click(screen.getByRole('button', { name: 'Effort' }));
    expect(Boolean(screen.queryByRole('menuitemcheckbox', { name: /Ultracode/i }))).toBe(allowed);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Low' }));
    expect(onPick).toHaveBeenCalledWith({ model: 'opus', effort: 'low', ultracode: version === '2.1.284' });
  });

  it('requires a separate Start anyway click for a warning first seen at launch', async () => {
    const checks: LaunchCheck[] = [{ code: 'effort_env_exported', level: 'warning' }];
    const start = vi.fn().mockResolvedValueOnce({ ok: false, refusal: { code: 'checks', checks } })
      .mockResolvedValueOnce({ ok: true, agent });
    render(<HostedStartComposer {...props} onStart={start} />);
    await clickStart();
    const confirm = await screen.findByRole('button', { name: 'Start anyway' });
    expect(start).toHaveBeenCalledExactlyOnceWith(DEFAULT_START_PICK, null, expect.any(AbortSignal), undefined, undefined);
    fireEvent.click(confirm);
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(DEFAULT_START_PICK, null, expect.any(AbortSignal), undefined, checks);
  });

  it('opens only the awaited session once when its row is confirmed', async () => {
    const onPendingConfirmed = vi.fn();
    render(<HostedStartComposer {...props} onPendingConfirmed={onPendingConfirmed} onStart={async () => pending} />);
    await clickStart();
    await waitFor(() => expect(host.opened.size).toBe(1));
    act(() => { for (const listener of host.opened) listener({ ...agent, sessionId: 'unrelated' }); });
    expect(onPendingConfirmed).not.toHaveBeenCalled();
    act(() => { for (const listener of host.opened) { listener(agent); listener(agent); } });
    expect(onPendingConfirmed).toHaveBeenCalledExactlyOnceWith(agent);
    expect(host.opened.size).toBe(0);
  });

  it('recovers a confirmation already saved before the pending reply arrives', async () => {
    const onPendingConfirmed = vi.fn();
    host.agents.mockResolvedValue([agent]);
    render(<HostedStartComposer {...props} onPendingConfirmed={onPendingConfirmed} onStart={async () => pending} />);
    await clickStart();
    await waitFor(() => expect(onPendingConfirmed).toHaveBeenCalledExactlyOnceWith(agent));
  });

  it('drops a confirmation lookup after leaving the view', async () => {
    let resolve!: (value: HostedAgentInfo[]) => void;
    host.agents.mockReturnValue(new Promise(done => { resolve = done; }));
    const onPendingConfirmed = vi.fn();
    const view = render(<HostedStartComposer {...props} onPendingConfirmed={onPendingConfirmed} onStart={async () => pending} />);
    await clickStart();
    await waitFor(() => expect(host.opened.size).toBe(1));
    view.unmount();
    expect(host.opened.size).toBe(0);
    await act(async () => { resolve([agent]); });
    expect(onPendingConfirmed).not.toHaveBeenCalled();
  });

  it.each([
    [new Error('raw upstream failure'), props.failureMessage],
    [new StartRequestError('Check the selected project.'), 'Check the selected project.'],
  ])('shows one user-facing failure message', async (error, message) => {
    render(<HostedStartComposer {...props} onStart={async () => { throw error; }} />);
    await clickStart();
    expect((await screen.findByRole('alert')).textContent).toBe(message);
  });
});

it('checks only the repositories in the opening, including an empty General selection', async () => {
  project.mockResolvedValue({ resources: [
    { id: 'local', kind: 'repository', local_path: '/checkout' }, { id: 'remote', kind: 'repository', local_path: null },
  ] });
  const start = vi.fn();
  const view = render(<HostedStartComposer {...props} repositories={[{ resource_id: 'local' }]} onStart={start} />);
  const button = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(button).toBeEnabled());
  view.rerender(<HostedStartComposer {...props} repositories={[{ resource_id: 'remote' }]} onStart={start} />);
  const card = await screen.findByRole('note');
  expect(card).toHaveTextContent(/^RefusedClone this project's repositoryStart work works in a local copy/);
  expect(button).toBeDisabled();
  fireEvent.click(within(card).getByRole('button', { name: 'Project settings' }));
  expect(openSettings).toHaveBeenCalledExactlyOnceWith('project-1');
  view.rerender(<HostedStartComposer {...props} repositories={[]} onStart={start} />);
  await waitFor(() => expect(button).toBeEnabled());
});

it('reads machine preflight and memory once while several hosted cards are visible', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  host.preflight.mockClear();
  host.readMemory.mockClear();
  const view = render(<><HostedStartComposer {...props} onStart={vi.fn()} /><HostedStartComposer {...props} onStart={vi.fn()} /></>);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Start' }).every(button => !button.hasAttribute('disabled'))).toBe(true));
  expect(host.readMemory).toHaveBeenCalledTimes(1);
  expect(host.preflight).toHaveBeenCalledTimes(1);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(host.preflight).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(host.readMemory).toHaveBeenCalledTimes(2);
  view.unmount();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(host.readMemory).toHaveBeenCalledTimes(2);
});

it("reads a Codex tab's checks for codex, apart from Claude Code's, and keeps Start off without the CLI", async () => {
  host.preflight.mockImplementation(async (harness?: string): Promise<readonly LaunchCheck[]> =>
    harness === 'codex_tab' ? [{ code: 'codex_missing', level: 'refusal' }] : []);
  host.preflight.mockClear();
  const codex = { ...DEFAULT_START_PICK, harness: 'codex_tab' } as const;
  render(<><HostedStartComposer {...props} pick={codex} handoff={{ flowAgent: 'build', canDefer: true }} agent="Build" onStart={vi.fn()} />
    <HostedStartComposer {...props} onStart={vi.fn()} /></>);
  expect(await screen.findByText("The Codex CLI isn't installed on this computer")).toBeVisible();
  expect(screen.getByText('Before Build starts')).toBeVisible();
  const [tab, claude] = screen.getAllByRole('button', { name: 'Start' });
  await waitFor(() => expect(claude).toBeEnabled());
  expect(tab).toBeDisabled();
  /* Claude Code's read names no harness, as before Codex tabs. */
  expect(host.preflight.mock.calls).toEqual(expect.arrayContaining([['codex_tab'], []]));
  expect(host.preflight).toHaveBeenCalledTimes(2);
  host.preflight.mockImplementation(async () => []);
});

it.each([
  ['the Start box', undefined],
  ['the next-agent ask', { flowAgent: 'build', canDefer: true }],
] as const)('shows no Terminal permission line on %s when no launch check applies', async (_, handoff) => {
  render(<HostedStartComposer {...props} handoff={handoff} onStart={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  expect(screen.queryByText(/permission prompts in Terminal|needs an update before/)).toBeNull();
});

it('still shows the Claude Code version check under the picks', async () => {
  host.preflight.mockResolvedValueOnce([{ code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.300' } }]);
  render(<HostedStartComposer {...props} onStart={vi.fn()} />);
  expect(await screen.findByText('Claude Code needs an update before you can answer Start work’s asks from the Inbox.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Start anyway' })).toBeVisible();
});

/* jsdom lays nothing out, so this reads the stylesheet: the Start box's row
   must wrap, agent's picks as one group with Start at the right, once its
   frame is narrower than the board's full-width row. */
function containerBlock(css: string, name: string): string {
  const head = css.match(new RegExp(`@container ${name} \\(([^)]*)\\)\\s*\\{`));
  if (!head || head.index === undefined) return '';
  let depth = 0;
  for (let at = head.index + head[0].length - 1; at < css.length; at++) {
    if (css[at] === '{') depth++;
    if (css[at] === '}' && --depth === 0) return css.slice(head.index, at + 1);
  }
  return '';
}

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return css.match(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
}

it('wraps the Start box\'s picks in a frame narrower than the board\'s row, and keeps one line at full width', () => {
  const { container } = render(<HostedStartComposer {...props} onStart={vi.fn()} />);
  const row = container.querySelector('.factory-start__picks');
  expect(row).not.toHaveClass('factory-start__picks--wrap');
  expect(row?.closest('.composer-frame')).toHaveClass('factory-start__frame');

  const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/start/start-box.css'), 'utf8');
  expect(rule(css, '.factory-start__frame')).toMatch(/container:\s*factory-start\s*\/\s*inline-size;/);
  expect(rule(css, '.factory-start__picks')).toMatch(/flex-wrap:\s*nowrap;/);
  const narrow = containerBlock(css, 'factory-start');
  expect(narrow).toMatch(/@container factory-start \(width < 654px\)/);
  expect(rule(narrow, '.factory-start__picks')).toMatch(/flex-wrap:\s*wrap;/);
  const agentPicks = rule(narrow, '.factory-start__picks .factory-start__agent-picks');
  expect(agentPicks).toMatch(/display:\s*flex;/);
  expect(agentPicks).toMatch(/flex-wrap:\s*wrap;/);
  expect(rule(narrow, '.factory-start__picks .factory-start__go')).toMatch(/margin-left:\s*auto;/);
});

it('leaves a refused edited start line available to change before the click', async () => {
  render(<HostedStartComposer {...props} handoff={{ flowAgent: 'answer', canDefer: true, startLine: 'help' }} onStart={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Edit the start line');
  expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
});

it('counts Unicode characters at the prompt limit and keeps Claude commands valid as ordinary Engine prompts', () => {
  const limit = '😀'.repeat(200_000);
  expect(validHandoffStartLine(limit, true)).toBe(true);
  expect(validHandoffStartLine(limit + 'a', true)).toBe(false);
  expect(validHandoffStartLine('help', true)).toBe(true);
  expect(validHandoffStartLine('help', false)).toBe(false);
});

describe('Refused cards under the Start box', () => {
  it('shows the Apple silicon refusal as a card with no fix, and keeps Start off', async () => {
    host.supportsHostedClaude.mockReturnValue(false);
    render(<HostedStartComposer {...props} onStart={vi.fn()} />);
    const card = await screen.findByRole('note');
    expect(card).toHaveTextContent('RefusedTerminal tabs need a Mac with Apple siliconStart stays off on this Mac.');
    expect(within(card).queryByRole('button')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
  });

  it("shows a project it couldn't read as a card whose Retry reads it again, and keeps Start off", async () => {
    project.mockRejectedValueOnce(new Error('offline'));
    render(<HostedStartComposer {...props} onStart={vi.fn()} />);
    const card = await screen.findByRole('alert');
    expect(card).toHaveTextContent('RefusedCouldn’t read this project’s repositoriesStart stays off until Cowork reads them.');
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    fireEvent.click(within(card).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
    expect(project).toHaveBeenCalledTimes(2);
  });

  it('shows a missing Claude Code as a card and keeps Start off', async () => {
    host.preflight.mockResolvedValueOnce([{ code: 'cli_missing', level: 'refusal' }]);
    render(<HostedStartComposer {...props} onStart={vi.fn()} />);
    const card = await screen.findByRole('alert');
    expect(card).toHaveTextContent(/^RefusedClaude Code isn't installed on this computer/);
    expect(within(card).getByRole('button', { name: 'Retry' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
  });

  /* As before the card: a launch refusal that isn't held leaves Start on,
     and its Retry is the Start click again, never setup's retry. */
  it("shows a launch that didn't start as a card whose Retry starts again", async () => {
    const start = vi.fn().mockResolvedValueOnce({ ok: false, refusal: { code: 'go_unanswered' } })
      .mockResolvedValueOnce({ ok: true, agent });
    render(<HostedStartComposer {...props} onStart={start} />);
    await clickStart();
    const card = await screen.findByRole('alert');
    expect(card).toHaveTextContent("RefusedStart work didn't startCowork's service didn't answer, so Start work didn't start.");
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled();
    fireEvent.click(within(card).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(DEFAULT_START_PICK, null, expect.any(AbortSignal), undefined, undefined);
  });

  it("keeps setup's Retry as the setup retry", async () => {
    const start = vi.fn().mockResolvedValueOnce({ ok: false, refusal: { code: 'setup_failed', output: '', timedOut: false } })
      .mockResolvedValueOnce({ ok: true, agent });
    render(<HostedStartComposer {...props} onStart={start} />);
    await clickStart();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(DEFAULT_START_PICK, null, expect.any(AbortSignal), 'retry', undefined);
  });
});
