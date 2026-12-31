import { readFileSync } from 'node:fs';
import { CHORD_PLATFORMS, runOn } from '../../../../../tests/helpers/chordPlatforms';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { CodexCheckout, HostedAgentInfo, LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck, LaunchCheckContext } from '../../../../shared/factory-launch-checks';
import { validHandoffStartLine } from '../../../../shared/factory-start-line';
import { RefusalCard } from '../launch/LaunchChecks';
import { HostedStartComposer } from './HostedStartComposer';
import { DEFAULT_START_PICK } from './StartPicks';
import { StartRequestError } from './startRequest';
import { openMore, pickMore } from '../asks/askRowsTesting';

const project = vi.hoisted(() => vi.fn(async (): Promise<{ resources: unknown[] }> => ({ resources: [] })));
const openSettings = vi.hoisted(() => vi.fn());
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => openSettings }));
const host = vi.hoisted(() => ({
  supportsHostedClaude: vi.fn(() => true),
  supportsEngine: vi.fn(() => true),
  getPlatform: vi.fn(() => 'darwin'),
  isIntelMac: vi.fn(() => false),
  preflight: vi.fn<() => Promise<readonly LaunchCheck[]>>(async () => []),
  projectChecks: vi.fn<(context: LaunchCheckContext) => Promise<readonly LaunchCheck[]>>(async () => []),
  readMemory: vi.fn(async () => null),
  agents: vi.fn(async (): Promise<HostedAgentInfo[]> => []),
  opened: new Set<(agent: HostedAgentInfo) => void>(),
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  getPlatform: host.getPlatform,
  isIntelMac: host.isIntelMac,
  factoryLaunch: { ...host, onOpened: (listener: (agent: HostedAgentInfo) => void) => {
    host.opened.add(listener);
    return () => { host.opened.delete(listener); };
  } },
}));
vi.mock('../../code/api', () => ({
  codingApi: { project, models: async () => ({ items: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));

const agent: HostedAgentInfo = {
  sessionId: 'session-12', workItemId: '00000012-0000-4000-8000-000000000012', name: 'start-work-12', flowAgent: 'start_work',
  cwd: '/work', commit: null, running: true, exitCode: null, cliVersion: null, model: null,
  effort: null, ultracode: false, permissionMode: null,
};
const props = {
  projectId: 'project-1', agent: 'Start work', flowAgent: 'start_work' as const, pick: DEFAULT_START_PICK, onPick: vi.fn(),
  ready: true, failureMessage: 'Start failed.',
};
const pending: LaunchResult = { ok: false, refusal: { code: 'row_pending', sessionId: agent.sessionId } };
/* What a click with no warnings hands onStart: the project and agent the checks ran with. */
const shownNone = { checkContext: { projectId: 'project-1', flowAgent: 'start_work' } };

async function clickStart() {
  const button = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

beforeEach(() => {
  project.mockReset().mockResolvedValue({ resources: [] });
  host.supportsHostedClaude.mockReset().mockReturnValue(true);
  host.supportsEngine.mockReset().mockReturnValue(true);
  host.getPlatform.mockReset().mockReturnValue('darwin');
  host.isIntelMac.mockReset().mockReturnValue(false);
  host.preflight.mockReset().mockResolvedValue([]);
  host.projectChecks.mockReset().mockResolvedValue([]);
  openSettings.mockReset();
  host.agents.mockReset().mockResolvedValue([]);
  host.opened.clear();
});

afterEach(() => vi.useRealTimers());

describe("the fixes in Details' action row", () => {
  const onState = vi.fn();
  type Refusal = { title: string; label: string; onClick: () => void };
  const composer = (refusals: Refusal[]) => <HostedStartComposer {...props} onStart={async () => pending}
    details={{ showChecks: true, lead: null, onState }}
    summary={refusals.map(({ title, ...action }) => <RefusalCard key={title} title={title} body="Why." action={action} />)} />;
  const fixes = () => [...document.querySelectorAll('.factory-ask-details__fix')].map(button => button.textContent);

  it('shows one fix for two refusals that share it, runs the newest action, and keeps another refusal’s fix in ⋯', async () => {
    const [first, second, newest, other] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    const clone = { title: 'No clone', label: 'Project settings', onClick: first };
    const folder = { title: 'No folder', label: 'Project settings', onClick: second };
    const view = render(composer([clone, folder, { title: 'No CLI', label: 'Retry now', onClick: other }]));
    await waitFor(() => expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ refused: 3 })));
    expect(fixes()).toEqual(['Project settings']);
    await pickMore('Retry now');
    expect(other).toHaveBeenCalledOnce();
    const button = screen.getByRole('button', { name: 'Project settings' });
    fireEvent.click(button);
    expect([first, second].map(action => action.mock.calls.length)).toEqual([0, 1]);
    view.rerender(composer([clone, { ...folder, onClick: newest }]));
    fireEvent.click(button);
    expect(newest).toHaveBeenCalledOnce();
    /* The button stays, with its focus, for the refusal that is left. */
    button.focus();
    view.rerender(composer([clone]));
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
  });

  it('keeps the first fix, Start and ⋯ on one line after the picks, with no Not now outside a hand-off', async () => {
    render(composer([{ title: 'No CLI', label: 'Retry now', onClick: vi.fn() }, { title: 'No clone', label: 'Project settings', onClick: vi.fn() }]));
    await waitFor(() => expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ refused: 2 })));
    const foot = document.querySelector<HTMLElement>('.factory-ask-details__actions')!;
    const [picks, buttons] = [...foot.children];
    expect(foot.children).toHaveLength(2);
    expect(picks).toHaveClass('factory-start__agent-picks');
    expect(buttons).toHaveClass('factory-ask-details__buttons');
    expect([...buttons.children].map(button => button.textContent)).toEqual(['Retry now', expect.stringMatching(/^Start/), '']);
    expect((await openMore(foot)).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Project settings']);
  });

  it('says in ⋯ why Not now is off while the ask takes no answer', async () => {
    const onNotNow = vi.fn();
    render(<HostedStartComposer {...props} onStart={async () => pending} details={{ showChecks: true, lead: null, onState }}
      handoff={{ flowAgent: 'build', onNotNow, canDefer: false, deferWaits: 'Reconnecting to Cowork…' }}
      summary={<RefusalCard title="No CLI" body="Why." action={{ label: 'Retry now', onClick: vi.fn() }} />} />);
    await waitFor(() => expect(fixes()).toEqual(['Retry now']));
    const item = (await openMore(document.querySelector<HTMLElement>('.factory-ask-details__actions')!)).getByRole('menuitem', { name: /^Not now/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent('Not nowReconnecting to Cowork…');
    expect(onNotNow).not.toHaveBeenCalled();
  });
});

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
    expect(Boolean(screen.queryByRole('switch', { name: 'Ultracode' }))).toBe(allowed);
    fireEvent.click(screen.getByRole('button', { name: 'Effort' }));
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
    expect(start).toHaveBeenCalledExactlyOnceWith(DEFAULT_START_PICK, null, expect.any(AbortSignal), undefined, shownNone);
    fireEvent.click(confirm);
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(DEFAULT_START_PICK, null, expect.any(AbortSignal), undefined, { ...shownNone, acknowledgedWarnings: checks });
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

/* The sidecar leaves such a repository out of the Start. */
it('asks for no clone of a repository the Project no longer holds', async () => {
  project.mockResolvedValue({ resources: [
    { id: 'local', kind: 'repository', local_path: '/checkout' }, { id: 'remote', kind: 'repository', local_path: null },
  ] });
  const view = render(<HostedStartComposer {...props} repositories={[{ resource_id: 'local' }, { resource_id: 'gone' }]} onStart={vi.fn()} />);
  const button = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(button).toBeEnabled());
  view.rerender(<HostedStartComposer {...props} repositories={[{ resource_id: 'remote' }, { resource_id: 'gone' }]} onStart={vi.fn()} />);
  expect(await screen.findByRole('note')).toHaveTextContent(/Clone this project’s repository/);
  expect(button).toBeDisabled();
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
  expect(card).toHaveTextContent(/^RefusedClone this project’s repositoryStart work works in a local copy/);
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
  const view = render(<>
    <HostedStartComposer {...props} onStart={vi.fn()} />
    <HostedStartComposer {...props} onStart={vi.fn()} />
    <HostedStartComposer {...props} projectId="project-2" onStart={vi.fn()} />
  </>);
  await waitFor(() => expect(screen.getAllByRole('button', { name: 'Start' }).every(button => !button.hasAttribute('disabled'))).toBe(true));
  expect(host.readMemory).toHaveBeenCalledTimes(1);
  /* The checks that depend on no project run once for every card, and each
     project's own once for its cards. */
  expect(host.preflight).toHaveBeenCalledTimes(1);
  expect(host.projectChecks.mock.calls).toEqual([[{ projectId: 'project-1', flowAgent: 'start_work' }], [{ projectId: 'project-2', flowAgent: 'start_work' }]]);
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(host.preflight).toHaveBeenCalledTimes(2);
  expect(host.projectChecks).toHaveBeenCalledTimes(4);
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

describe("a Codex tab's repository trust", () => {
  const codex = { ...DEFAULT_START_PICK, harness: 'codex_tab' } as const;
  const unknown: LaunchCheck = { code: 'codex_folder_trust_unknown', level: 'warning' };
  const repositories = { resources: [
    { id: 'a', kind: 'repository', local_path: '/work/a' }, { id: 'b', kind: 'repository', local_path: ' ~/src/b ' },
    { id: 'c', kind: 'repository', local_path: '/work/c' },
  ] };

  afterEach(() => { host.preflight.mockReset().mockResolvedValue([]); });

  it('reads the checks for the only chosen checkout once it is read, shows the warning, and starts anyway with it', async () => {
    let answer!: (value: { resources: unknown[] }) => void;
    project.mockReturnValueOnce(new Promise(done => { answer = done; })).mockResolvedValue(repositories);
    host.preflight.mockReset().mockImplementation(async (harness?: string, checkouts?: readonly CodexCheckout[]): Promise<readonly LaunchCheck[]> =>
      harness === 'codex_tab' && checkouts?.length ? [unknown] : []);
    const start = vi.fn(async (): Promise<LaunchResult> => ({ ok: true, agent }));
    render(<HostedStartComposer {...props} pick={codex} repositories={[{ resource_id: 'b' }]} onStart={start} />);
    await act(async () => {});
    /* No read names the Codex tab before the Project's checkouts are known. */
    expect(host.preflight).not.toHaveBeenCalled();
    await act(async () => { answer(repositories); });
    expect(await screen.findByText(/^Codex will ask whether to trust this folder as the tab opens\. Pick “Trust and continue”/)).toBeVisible();
    expect(host.preflight.mock.calls).toEqual([['codex_tab', [{ path: '~/src/b', baseRef: null, includeCopy: false }]]]);
    fireEvent.click(screen.getByRole('button', { name: 'Start anyway' }));
    await waitFor(() => expect(start).toHaveBeenCalledExactlyOnceWith(codex, null, expect.any(AbortSignal), undefined, { acknowledgedWarnings: [unknown] }, [{ path: '~/src/b', baseRef: null, includeCopy: false }]));
  });

  it('reads no repository’s trust before the go when several are chosen and no folder is named', async () => {
    project.mockResolvedValue(repositories);
    host.preflight.mockReset().mockImplementation(async (harness?: string, checkouts?: readonly CodexCheckout[]): Promise<readonly LaunchCheck[]> =>
      harness === 'codex_tab' && checkouts?.length ? [{ code: 'codex_folder_untrusted', level: 'refusal' }] : []);
    const start = vi.fn(async (): Promise<LaunchResult> => ({ ok: true, agent }));
    render(<HostedStartComposer {...props} pick={codex} repositories={[{ resource_id: 'b' }, { resource_id: 'a' }]} onStart={start} />);
    await clickStart();
    /* Codex reads only its working folder's trust, and the window can't tell
       which repository that is, so the spawn checks it after the go. */
    const named = (host.preflight.mock.calls as readonly unknown[][]).filter(call => Array.isArray(call[1]) && call[1].length > 0);
    expect(named).toEqual([]);
    expect(start).toHaveBeenCalledExactlyOnceWith(codex, null, expect.any(AbortSignal), undefined, {});
  });

  it('keeps Start off when the folder the agent starts in is in a repository Codex doesn’t trust, and names the ref the go makes its worktree at', async () => {
    project.mockResolvedValue(repositories);
    host.preflight.mockReset().mockImplementation(async (harness?: string, checkouts?: readonly CodexCheckout[]): Promise<readonly LaunchCheck[]> =>
      harness === 'codex_tab' && checkouts?.length ? [{ code: 'codex_folder_untrusted', level: 'refusal' }] : []);
    const start = vi.fn();
    render(<HostedStartComposer {...props} pick={codex} agentFolder={{ path: '/work/c', base_ref: 'refs/heads/wi-12' }} onStart={start} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/^RefusedCodex doesn’t trust this repository/);
    expect(host.preflight).toHaveBeenLastCalledWith('codex_tab', [{ path: '/work/c', baseRef: 'refs/heads/wi-12', includeCopy: true }]);
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    expect(start).not.toHaveBeenCalled();
  });

  it('shows a trust warning the launch names first, and the next click acknowledges it with the same checkouts', async () => {
    project.mockResolvedValue(repositories);
    const start = vi.fn().mockResolvedValueOnce({ ok: false, refusal: { code: 'checks', checks: [unknown] } })
      .mockResolvedValueOnce({ ok: true, agent });
    render(<HostedStartComposer {...props} pick={codex} repositories={[{ resource_id: 'c' }]} onStart={start} />);
    await clickStart();
    expect(start).toHaveBeenCalledExactlyOnceWith(codex, null, expect.any(AbortSignal), undefined, {}, [{ path: '/work/c', baseRef: null, includeCopy: false }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Start anyway' }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(codex, null, expect.any(AbortSignal), undefined, { acknowledgedWarnings: [unknown] }, [{ path: '/work/c', baseRef: null, includeCopy: false }]);
  });

  it.each([null, 'upstream'])('reads the same base ref as the worktree when the imported default names remote %s', async (remote) => {
    project.mockResolvedValue({ resources: [
      { id: 'app', kind: 'repository', local_path: '/work/app', repository: 'acme/app', source_url: 'https://github.com/acme/app.git', default_branch: 'main', default_branch_remote: remote },
    ] });
    const start = vi.fn(async (): Promise<LaunchResult> => ({ ok: true, agent }));
    const view = render(<HostedStartComposer {...props} pick={codex} repositories={[{ resource_id: 'app', base_branch: 'release/2.1' }]} onStart={start} />);
    await clickStart();
    const atRelease: CodexCheckout = { path: '/work/app', baseRef: 'release/2.1', includeCopy: true };
    expect(host.preflight).toHaveBeenLastCalledWith('codex_tab', [atRelease]);
    expect(start).toHaveBeenLastCalledWith(codex, null, expect.any(AbortSignal), undefined, {}, [atRelease]);
    view.rerender(<HostedStartComposer {...props} pick={codex} onStart={start} />);
    const atMain: CodexCheckout = { path: '/work/app', baseRef: remote ? 'refs/remotes/upstream/main' : 'main', includeCopy: true };
    await waitFor(() => expect(host.preflight).toHaveBeenLastCalledWith('codex_tab', [atMain]));
    await clickStart();
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(codex, null, expect.any(AbortSignal), undefined, {}, [atMain]);
  });

  it.each([
    ['no repository identity', { repository: null, source_url: null }],
    ['a source that is a path on this computer', { repository: 'work/app', source_url: ' /work/app' }],
    ['an identity of one part', { repository: 'app', source_url: null }],
  ])('names no ref for a checkout with %s, which runs in place', async (_case, remote) => {
    project.mockResolvedValue({ resources: [{ id: 'app', kind: 'repository', local_path: '/work/app', default_branch: 'main', ...remote }] });
    render(<HostedStartComposer {...props} pick={codex} onStart={vi.fn()} />);
    await waitFor(() => expect(host.preflight).toHaveBeenLastCalledWith('codex_tab', [{ path: '/work/app', baseRef: null, includeCopy: false }]));
  });

  it('names no checkouts for Claude Code, or for a Codex tab with no repositories', async () => {
    project.mockResolvedValue(repositories);
    const start = vi.fn(async (): Promise<LaunchResult> => ({ ok: true, agent }));
    const view = render(<HostedStartComposer {...props} onStart={start} />);
    await clickStart();
    expect(start).toHaveBeenLastCalledWith(DEFAULT_START_PICK, null, expect.any(AbortSignal), undefined, shownNone);
    view.rerender(<HostedStartComposer {...props} pick={codex} repositories={[]} onStart={start} />);
    await clickStart();
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(codex, null, expect.any(AbortSignal), undefined, {});
    expect(host.preflight.mock.calls).toEqual([[], ['codex_tab']]);
  });
});

/* The spawn reads the config of the folder Codex starts in, after the go, and
   the read before the go never does. */
describe("the checks a Codex tab's spawn refused after the go", () => {
  const codex = { ...DEFAULT_START_PICK, harness: 'codex_tab' } as const;
  const refused: LaunchResult = { ok: false, refusal: { code: 'spawn_checks',
    checks: [{ code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork' } }] } };
  const reserved = 'Codex’s config.toml has its own server named cowork';

  afterEach(() => { host.preflight.mockReset().mockResolvedValue([]); });

  it('shows them, holds Start through a read again on focus, and reads the checks again at Retry with no new launch', async () => {
    project.mockResolvedValue({ resources: [{ id: 'a', kind: 'repository', local_path: '/work/a' }] });
    const start = vi.fn(async (): Promise<LaunchResult> => refused);
    const onReread = vi.fn();
    render(<HostedStartComposer {...props} pick={codex} onStart={start} onReread={onReread} />);
    await clickStart();
    expect(await screen.findByText(reserved)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    const reads = host.preflight.mock.calls.length;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(host.preflight.mock.calls.length).toBeGreaterThan(reads));
    await act(async () => {});
    expect(screen.getByText(reserved)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    expect(onReread).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onReread).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
    expect(screen.queryByText(reserved)).toBeNull();
    expect(start).toHaveBeenCalledOnce();
  });

  it('shows a held one with the read’s checks, one card for a code both name, and drops it at Retry', async () => {
    host.preflight.mockReset().mockResolvedValue([{ code: 'codex_folder_untrusted', level: 'refusal' }]);
    const held = { code: 'spawn_checks', checks: [{ code: 'codex_folder_untrusted', level: 'refusal' },
      { code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork' } }] } as const;
    const onReread = vi.fn();
    const view = render(<HostedStartComposer {...props} pick={codex} heldRefusal={held} onReread={onReread} onStart={vi.fn()} />);
    expect(await screen.findByText(reserved)).toBeVisible();
    await waitFor(() => expect(host.preflight).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.getAllByText('Codex doesn’t trust this repository')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onReread).toHaveBeenCalledOnce();
    view.rerender(<HostedStartComposer {...props} pick={codex} heldRefusal={null} onReread={onReread} onStart={vi.fn()} />);
    expect(screen.queryByText(reserved)).toBeNull();
  });
});

it.each([
  ['the Start box', undefined],
  ['the next-agent ask', { flowAgent: 'build', canDefer: true }],
] as const)("says before a Codex tab starts on %s that the agent's Factory skills can't load there", async (_, handoff) => {
  const codex = { ...DEFAULT_START_PICK, harness: 'codex_tab' } as const;
  const skills = 'Build’s Factory skills can’t load in a Codex tab yet, so Build starts without them.';
  const view = render(<HostedStartComposer {...props} agent="Build" pick={codex} handoff={handoff} onStart={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  expect(screen.getByText(skills)).toBeVisible();
  /* Claude Code loads the skills the start line names. */
  view.rerender(<HostedStartComposer {...props} agent="Build" pick={DEFAULT_START_PICK} handoff={handoff} onStart={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  expect(screen.queryByText(skills)).toBeNull();
});

it('says nothing of the skills on a Codex tab this computer cannot run', async () => {
  host.supportsHostedClaude.mockReturnValue(false);
  render(<HostedStartComposer {...props} agent="Build" pick={{ ...DEFAULT_START_PICK, harness: 'codex_tab' }} onStart={vi.fn()} />);
  expect(await screen.findByText('Claude Code and Codex tabs don’t run on this computer')).toBeVisible();
  expect(screen.queryByText(/Factory skills/)).toBeNull();
});

it.each([
  ['the Start box', undefined],
  ['the next-agent ask', { flowAgent: 'build', canDefer: true }],
] as const)('shows no Terminal permission line on %s when no launch check applies', async (_, handoff) => {
  render(<HostedStartComposer {...props} handoff={handoff} onStart={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  expect(screen.queryByText(/permission prompts in Terminal|needs an update before/)).toBeNull();
});

describe('the checks for the project the agent starts in', () => {
  const sideload: LaunchCheck = { code: 'sideload_no_worktree', level: 'warning' };

  it('warns that the agent starts without skills and tools, and sends the project with Start anyway', async () => {
    host.projectChecks.mockResolvedValueOnce([sideload]);
    const start = vi.fn().mockResolvedValue({ ok: true, agent });
    render(<HostedStartComposer {...props} onStart={start} />);
    expect(await screen.findByText('Skills and Cowork’s tools can’t load: your organization turns off Claude Code’s sideload flags, '
      + 'and this project has no repository to load them from. Start work starts without them.')).toBeVisible();
    expect(host.preflight).toHaveBeenCalledExactlyOnceWith();
    expect(host.projectChecks).toHaveBeenCalledExactlyOnceWith({ projectId: 'project-1', flowAgent: 'start_work' });
    const button = screen.getByRole('button', { name: 'Start anyway' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(start).toHaveBeenCalledWith(DEFAULT_START_PICK, null, expect.any(AbortSignal), undefined,
      { acknowledgedWarnings: [sideload], checkContext: { projectId: 'project-1', flowAgent: 'start_work' } });
  });

  it('runs no project checks for a card with no project', async () => {
    render(<HostedStartComposer {...props} projectId={null} onStart={vi.fn()} />);
    await waitFor(() => expect(host.preflight).toHaveBeenCalledOnce());
    expect(host.projectChecks).not.toHaveBeenCalled();
  });

  it('shows each card the checks of its own project', async () => {
    host.projectChecks.mockImplementation(async context => context.projectId === 'bare' ? [sideload] : []);
    render(<>
      <HostedStartComposer {...props} projectId="bare" agent="Build" onStart={vi.fn()} />
      <HostedStartComposer {...props} projectId="project-1" agent="Answer" onStart={vi.fn()} />
    </>);
    expect(await screen.findByText(/Build starts without them\.$/)).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
    expect(screen.getAllByRole('button', { name: 'Start anyway' })).toHaveLength(1);
    expect(screen.queryByText(/Answer starts without them/)).toBeNull();
    expect(host.preflight).toHaveBeenCalledOnce();
    expect(host.projectChecks.mock.calls).toEqual([[{ projectId: 'bare', flowAgent: 'start_work' }], [{ projectId: 'project-1', flowAgent: 'start_work' }]]);
  });
});

it('still shows the Claude Code version check under the picks', async () => {
  host.preflight.mockResolvedValueOnce([{ code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.300' } }]);
  render(<HostedStartComposer {...props} onStart={vi.fn()} />);
  expect(await screen.findByText('Claude Code needs an update before you can answer Start work’s asks from the Inbox.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Start anyway' })).toBeVisible();
});

/* happy-dom lays nothing out, so the tests below read the stylesheet's text
   for how the Start box's rows wrap and what its picks may do. */
const START_BOX_CSS = 'src/renderer/cowork/factory/start/start-box.css';

function follows(first: Element, second: Element): boolean {
  return Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
}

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

/* Every rule of a stylesheet, one entry for each selector of its list, with
   the comments dropped. A container block's rules count like any other. The
   split keeps a comma inside one pair of brackets, as in :is(.a, .b). */
function selectorRules(css: string): { selector: string; declarations: string }[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .flatMap(([, selectors, declarations]) => selectors.split(/,(?![^()]*\))/).map(selector => ({ selector: selector.trim(), declarations })));
}

/* The flex-shrink a rule's declarations set, or null when they set none. */
function flexShrink(declarations: string): number | null {
  const longhand = declarations.match(/flex-shrink:\s*([\d.]+)/);
  if (longhand) return Number(longhand[1]);
  const flex = declarations.match(/(?:^|[;\s])flex:\s*([^;]+)/)?.[1].trim();
  if (flex === undefined) return null;
  if (flex === 'none') return 0;
  const shrink = flex.split(/\s+/)[1];
  return shrink !== undefined && /^[\d.]+$/.test(shrink) ? Number(shrink) : 1;
}

it("keeps a hand-off's card as one wrapping row, with no body row and no foot", async () => {
  const { container } = render(<HostedStartComposer {...props} agent="Build"
    handoff={{ flowAgent: 'build', canDefer: true }} onStart={vi.fn()} />);
  expect(container.querySelector('.factory-start__context, .factory-start__foot')).toBeNull();
  const row = container.querySelector<HTMLElement>('.factory-start__picks')!;
  expect(row).toHaveClass('factory-start__picks--wrap');
  expect(row.parentElement).toHaveClass('factory-start__frame');
  const label = within(row).getByText('Build runs on');
  expect(label).toHaveClass('factory-start__runs-on');
  expect(screen.queryByText('Runs on')).toBeNull();
  const start = within(row).getByRole('button', { name: 'Start' });
  expect(follows(label, start)).toBe(true);
  await waitFor(() => expect(start).toBeEnabled());
});

it("lets no pick in the Start box's body or foot shrink or cut its label, and wraps both rows", () => {
  const css = readFileSync(resolve(process.cwd(), START_BOX_CSS), 'utf8');
  /* A selector under a card's row or a Details action row matches nothing in
     the Start box, whose body and foot carry neither class. Any other
     selector that names the project picker, the kind, a pick
     group's children or a pill reaches a pick there, or the text inside one. */
  const elsewhere = /\.factory-start__picks|\.factory-ask-details__actions/;
  const pick = /\.factory-start__(?:project|kind)|\.factory-start__pick-group > \*|\.meta-pill|\.harness-menu-trigger|\[role="combobox"\]/;
  const reaching = selectorRules(css).filter(({ selector }) => pick.test(selector) && !elsewhere.test(selector));
  expect(reaching.map(({ selector }) => selector)).toEqual(expect.arrayContaining([
    ':is(.factory-start__context, .factory-start__foot, .factory-wi-prepared__picks) .meta-pill',
    ':is(.factory-start__context, .factory-start__foot, .factory-wi-prepared__picks) [role="combobox"]',
    '.factory-start__pick-group > *', '.factory-start__project > *', '.factory-start__project .meta-pill',
  ]));
  for (const { selector, declarations } of reaching) {
    expect(declarations, selector).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(declarations, selector).not.toMatch(/(?:^|[;\s])overflow(?:-x)?:\s*hidden/);
    expect(flexShrink(declarations) ?? 0, selector).toBe(0);
  }
  /* A flex item shrinks unless a rule says it doesn't: every child of a pick
     group and the project picker's wrapper say so. */
  expect(flexShrink(rule(css, '.factory-start__pick-group > *'))).toBe(0);
  expect(flexShrink(rule(css, '.factory-start__project > *'))).toBe(0);

  /* The body's row wraps its picks. The foot wraps Start under its picks,
     at the right, and the foot's group wraps the picks themselves. */
  expect(rule(css, '.factory-start__context')).toMatch(/flex-wrap:\s*wrap;/);
  expect(rule(css, '.factory-start__foot')).toMatch(/flex-wrap:\s*wrap;/);
  const group = rule(css, '.factory-start__foot .factory-start__agent-picks');
  expect(group).toMatch(/display:\s*flex;/);
  expect(group).toMatch(/flex-wrap:\s*wrap;/);
  /* Start sits at the foot's right end. */
  const atRight = (selector: string) => selectorRules(css).find(entry => entry.selector === selector)?.declarations ?? '';
  expect(atRight('.factory-start__foot .factory-start__go')).toMatch(/margin-left:\s*auto;/);
  expect(css).toMatch(/@container \(max-width: 480px\) \{[^}]*\.factory-start__foot \.factory-start__runs-on \{\s*flex-basis:\s*100%;/);
});

it("keeps one row for a card with no hand-off, and wraps it in a frame narrower than the board's row", () => {
  const { container } = render(<HostedStartComposer {...props} onStart={vi.fn()} />);
  expect(container.querySelector('.factory-start__context, .factory-start__foot')).toBeNull();
  const row = container.querySelector('.factory-start__picks');
  expect(row).not.toHaveClass('factory-start__picks--wrap');
  expect(row?.closest('.composer-frame')).toHaveClass('factory-start__frame');

  const css = readFileSync(resolve(process.cwd(), START_BOX_CSS), 'utf8');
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

it("keeps a Codex tab hand-off's start line that names a Claude command, which Codex reads as its prompt", async () => {
  render(<HostedStartComposer {...props} pick={{ ...DEFAULT_START_PICK, harness: 'codex_tab' }}
    handoff={{ flowAgent: 'answer', canDefer: true, startLine: 'help' }} onStart={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  expect(screen.queryByText(/Edit the start line/)).toBeNull();
});

it("counts Unicode characters at the prompt limit and keeps Claude commands valid as ordinary prompts on either Codex", () => {
  const limit = '😀'.repeat(200_000);
  expect(validHandoffStartLine(limit, 'codex_engine')).toBe(true);
  expect(validHandoffStartLine(limit + 'a', 'codex_engine')).toBe(false);
  expect(validHandoffStartLine(limit + 'a', 'codex_tab')).toBe(false);
  for (const line of ['help', 'update', '--agent-teams']) {
    expect(validHandoffStartLine(line, 'codex_engine')).toBe(true);
    expect(validHandoffStartLine(line, 'codex_tab')).toBe(true);
    expect(validHandoffStartLine(line, 'claude_code')).toBe(false);
  }
  expect(validHandoffStartLine(' ', 'codex_tab')).toBe(false);
});

it.each(['claude_code', 'codex_tab'] as const)('keeps Start off on a %s hand-off whose start line is too long for a terminal tab, and says so', async (harness) => {
  render(<HostedStartComposer {...props} pick={{ ...DEFAULT_START_PICK, harness }}
    handoff={{ flowAgent: 'answer', canDefer: true, startLine: 'a'.repeat(120_001) }} onStart={vi.fn()} />);
  expect(await screen.findByText('This start line is too long for a terminal tab. Shorten it, or pick Codex · MindsHub or Anton.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
});

it.each([
  ['the card offers Claude Code alone', { claudeOnly: true }, 'a'.repeat(120_001)],
  ['Codex · MindsHub refuses the line too', {}, 'a'.repeat(200_001)],
])('only says to shorten a long start line where %s', async (_name, own, startLine) => {
  render(<HostedStartComposer {...props} {...own} pick={{ ...DEFAULT_START_PICK, harness: 'claude_code' }}
    handoff={{ flowAgent: 'answer', canDefer: true, startLine }} onStart={vi.fn()} />);
  expect(await screen.findByText('This start line is too long for a terminal tab. Shorten it.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
});

it('refuses a Codex tab start line that Codex would run as a shell command, and keeps Claude commands valid there', () => {
  for (const line of ['!touch x', ' !x', '\t!x', '\n!x']) expect(validHandoffStartLine(line, 'codex_tab')).toBe(false);
  for (const line of ['line\n!x', 'a!b', 'help', '--agent-teams']) expect(validHandoffStartLine(line, 'codex_tab')).toBe(true);
  expect(validHandoffStartLine('!touch x', 'codex_engine')).toBe(true);
});

it('keeps Start off on a Codex tab hand-off whose start line begins with !', async () => {
  render(<HostedStartComposer {...props} pick={{ ...DEFAULT_START_PICK, harness: 'codex_tab' }}
    handoff={{ flowAgent: 'answer', canDefer: true, startLine: '!important: run the tests before you push' }} onStart={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Edit the start line');
  expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
});

it.each(CHORD_PLATFORMS)('starts on $hint on $name, and not on Enter with the other key', async platform => {
  runOn(platform);
  const onStart = vi.fn(async () => ({ ok: true, agent } as LaunchResult));
  render(<HostedStartComposer {...props} onStart={onStart} />);
  const button = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(button).toBeEnabled());
  expect(button).toHaveTextContent('Start' + platform.hint);
  expect(button).toHaveAttribute('aria-keyshortcuts', platform.aria);
  fireEvent.keyDown(button, { key: 'Enter', ...platform.otherChord });
  await act(async () => {});
  expect(onStart).not.toHaveBeenCalled();
  fireEvent.keyDown(button, { key: 'Enter', ...platform.chord });
  await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
});

it.each(CHORD_PLATFORMS)('leaves out the key hint only off a Mac where the hint wraps the picks’ row, on $name', async platform => {
  runOn(platform);
  const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.querySelector('.factory-start__go kbd')?.textContent === 'Ctrl+↵' ? 64 : 28;
  });
  onTestFinished(() => { height.mockRestore(); });
  const { container } = render(<HostedStartComposer {...props} onStart={vi.fn()} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
  expect(container.querySelector('.factory-start__picks')?.hasAttribute('data-keys-out')).toBe(platform.name === 'Linux');
});

describe('Refused cards under the Start box', () => {
  describe.each([
    ['Windows', 'win32', false, 'Claude Code and Codex tabs don’t run on Windows yet'],
    ['an Intel Mac', 'darwin', true, 'Claude Code and Codex tabs don’t run on Intel Macs'],
    ['a computer Cowork cannot name', 'web', false, 'Claude Code and Codex tabs don’t run on this computer'],
  ] as const)('on %s', (_, platform, intelMac, title) => {
    beforeEach(() => {
      host.supportsHostedClaude.mockReturnValue(false);
      host.getPlatform.mockReturnValue(platform);
      host.isIntelMac.mockReturnValue(intelMac);
    });

    it.each([
      ['Claude · your sign-in', DEFAULT_START_PICK],
      ['Claude · MindsHub', { ...DEFAULT_START_PICK, launch_mode: 'mindshub' as const }],
      ['Codex · your sign-in', { ...DEFAULT_START_PICK, harness: 'codex_tab' as const }],
    ])('refuses %s in a card with no fix, names the picks that start, and keeps Start off', async (name, pick) => {
      render(<HostedStartComposer {...props} agent="Plan" pick={pick} onStart={vi.fn()} />);
      const card = await screen.findByRole('note');
      expect(card).toHaveTextContent(new RegExp('^Refused' + title
        + `Start stays off for ${name}. Pick Codex · MindsHub or Anton in Agents to start Plan on this computer.$`));
      expect(within(card).queryByRole('button')).toBeNull();
      expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    });

    it.each(['codex_engine', 'anton'] as const)('starts on %s with no refusal', async harness => {
      render(<HostedStartComposer {...props} agent="Plan" pick={{ ...DEFAULT_START_PICK, harness }} onStart={vi.fn()} />);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled());
      expect(screen.queryByText(title)).toBeNull();
      expect(screen.queryByText(/Start stays off/)).toBeNull();
    });
  });

  it.each([
    ['the sidecar runs the start on Claude Code alone', { claudeOnly: true }, true],
    ['the picks are an approval’s', { freezePick: true, approvedPick: true }, true],
    ['the shell runs no service harness', {}, false],
  ])('points to no other pick where %s', async (_, own, engine) => {
    host.supportsHostedClaude.mockReturnValue(false);
    host.supportsEngine.mockReturnValue(engine);
    render(<HostedStartComposer {...props} {...own} onStart={vi.fn()} />);
    expect(await screen.findByText('Start stays off for Claude · your sign-in.')).toBeVisible();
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
    expect(card).toHaveTextContent("RefusedStart work didn’t startCowork's service didn't answer, so Start work didn't start.");
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled();
    fireEvent.click(within(card).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(DEFAULT_START_PICK, null, expect.any(AbortSignal), undefined, shownNone);
  });

  it("keeps setup's Retry as the setup retry", async () => {
    const start = vi.fn().mockResolvedValueOnce({ ok: false, refusal: { code: 'setup_failed', output: '', timedOut: false } })
      .mockResolvedValueOnce({ ok: true, agent });
    render(<HostedStartComposer {...props} onStart={start} />);
    await clickStart();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(start).toHaveBeenLastCalledWith(DEFAULT_START_PICK, null, expect.any(AbortSignal), 'retry', shownNone);
  });
});
