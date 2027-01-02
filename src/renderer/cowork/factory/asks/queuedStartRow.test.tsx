/* A next agent's row while another agent works in the branch's folder: its
   Start queues on the sidecar, the row says what the queue waits on, and its
   buttons cancel it or start the agent where it needs the person. */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactoryStartPick } from '../../../../shared/factory-contract';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { QUEUED_START_MARKER, type CancelQueuedStartResult, type QueuedStart } from '../../../../shared/factory-queued-start';
import type { WorktreeOpening, WorktreePreview } from '../../../../shared/factory-worktree';
import type { FactoryVersionResult } from '../factoryVersion';
import { agent, ask, queuedStart, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { forgetSpawnChecks } from '../start/spawnChecks';
import { forgetStartRecords, startRecordOf } from '../start/startRecord';
import type { WorkItemRepository } from '../workItems';
import { FactoryAskCards, type FactoryAskCardsProps } from './FactoryAskCards';
import type { FactoryAsk } from './types';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn(), supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(),
  readPermission: vi.fn(), readMemory: vi.fn(), checkBranch: vi.fn(), heldSetup: vi.fn(), launch: vi.fn(), mindshubNotices: vi.fn(),
  cancelQueuedStart: undefined as ((askId: string, queuedAt: string) => Promise<CancelQueuedStartResult>) | undefined,
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
const api = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../api', async importActual => ({ ...await importActual<typeof import('../../api')>(), authFetch: api.authFetch }));
const version = vi.hoisted(() => ({ result: null as FactoryVersionResult | null }));
vi.mock('../useFactoryVersion', async importActual => ({
  ...await importActual<typeof import('../useFactoryVersion')>(), useFactoryVersion: () => ({ result: version.result, refresh: async () => {} }),
}));
vi.mock('../skills/useSkillLayers', () => ({ useSkillLayers: () => ({ load: { status: 'unavailable' }, reload: () => {} }) }));
vi.mock('../../code/api', async importActual => ({
  ...await importActual<typeof import('../../code/api')>(),
  codingApi: { project: async () => ({ resources: [{ kind: 'repository', id: 'server', name: 'server', local_path: '/work/server', default_branch: 'main' }] }),
    models: async () => ({ items: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../projectSettings/FactoryProjectSettings', async importActual => ({
  ...await importActual<typeof import('../projectSettings/FactoryProjectSettings')>(), useOpenFactoryProjectSettings: () => vi.fn(),
}));
vi.mock('../start/firstStart', async importActual => ({
  ...await importActual<typeof import('../start/firstStart')>(), readLaunchOpening: vi.fn(async () => null), readFirstStart: vi.fn(async () => null),
}));

const WORK_ITEM = workItemUuid(12);
const QUEUED_AT = '2026-12-30T15:00:00.000000Z';
const PROPOSED = { launch_mode: 'mindshub', model: 'claude-sonnet-5-5', effort: 'high', ultracode: false } as const satisfies FactoryStartPick;
const CHOSEN: FactoryStartPick = { ...PROPOSED, model: 'claude-opus-5-5' };
const REPOSITORY = { resource_id: 'server', repo: 'mindsdb/server', base_branch: 'main', branch_created_at: '2026-12-30T10:00:00Z', tier_key: null } as WorkItemRepository;
const SEEN: LaunchCheck = { code: 'effort_env_exported', level: 'warning' };
const OFFER = 'Build is still working in this folder. Review starts when Build is idle.';
const FREE: WorktreePreview = { held_by: 'build-12', holder_session_id: 'build', holder_busy: false, holder_background: false, holder_state_since: null,
  uncommitted: [], ports: {} };
const BUSY: WorktreePreview = { ...FREE, holder_busy: true };
const folder = (value: WorktreePreview) => { host.previewWorktree.mockResolvedValue({ kind: 'ok', value }); };

/* Build's hand-off to Review, with the queue its row carries. */
function next(queue: Partial<QueuedStart> | null = null): FactoryAsk {
  return ask('next', {
    kind: 'next_agent', work_item_id: WORK_ITEM, session_id: 'build', opened_seq: 12, summary: 'Build is done.',
    handoff: { kind: 'next', flow_agent: 'build', report_written: true },
    proposal: { flow_agent: 'review', work_kind: 'feature', harness: 'claude_code', ...PROPOSED, start_line: 'Review the export.',
      proposed_by_session_id: null, proposed_by_name: null },
    ...(queue && { queued_start: queuedStart({ queued_at: QUEUED_AT, click: { pick: PROPOSED, start_line: null, warnings: [] }, ...queue }) }),
  });
}

const sessions = [agent('build', WORK_ITEM, { name: 'build-12' }), agent('debug', WORK_ITEM, { name: 'debug-3', flow_agent: 'debug' })];
function show(asks: FactoryAsk[], onAnswer: FactoryAskCardsProps['onAnswer'] = vi.fn(async () => undefined)) {
  const page = (shown: FactoryAsk[]) => <InboxSnapshotProvider value={snapshot({ sessions, work_items: [workItem(12, { repositories: [REPOSITORY], work_kind: 'feature' })] })}>
    <FactoryAskCards layout="rows" asks={shown} onAnswer={onAnswer} onOpenTerminal={vi.fn()} workItemMode={() => 'manual'} announce />
  </InboxSnapshotProvider>;
  const view = render(page(asks));
  return { onAnswer: vi.mocked(onAnswer), draw: (shown: FactoryAsk[]) => view.rerender(page(shown)) };
}
/* The row alone. Its Details, mounted beside it, hold the card's own copy. */
const rowElement = () => document.querySelector<HTMLElement>('.factory-ask-row[data-factory-ask-kind="next_agent"]')!;
const row = () => within(rowElement());
const kind = () => rowElement().querySelector('.factory-ask-row__kind')!.textContent;
const line = () => rowElement().querySelector('.factory-ask-row__text')!.textContent;
const under = () => [...rowElement().querySelectorAll('.factory-ask-row__queue')].map(element => element.textContent);
/* The row's buttons by their words, without the ⋯ menu's. */
const buttons = () => {
  const more = row().queryByRole('button', { name: /^More actions/ });
  return row().getAllByRole('button').filter(button => button !== more).map(button => button.textContent!.replace('⌘↵', ''));
};
const start = (name: string | RegExp = /^Start/) => row().getByRole('button', { name });
const puts = () => api.authFetch.mock.calls.filter(([, init]) => init?.method === 'PUT').map(([url, init]) => ({ url: String(url), body: JSON.parse(init.body) }));
async function clickStart(name?: string) {
  await waitFor(() => expect(start(name)).toBeEnabled());
  fireEvent.click(start(name));
}

beforeEach(() => {
  vi.resetAllMocks();
  forgetSpawnChecks();
  forgetStartRecords();
  version.result = { kind: 'version', version: 'a', markers: [QUEUED_START_MARKER], branch: null, commit: null };
  host.cancelQueuedStart = vi.fn(async () => ({ ok: true as const }));
  api.authFetch.mockImplementation(async (_url: string, init?: RequestInit) =>
    init?.method === 'PUT' ? Response.json({ queued_at: QUEUED_AT }) : new Response(null, { status: 404 }));
  folder(BUSY);
  host.preflight.mockResolvedValue([]);
  host.projectChecks.mockResolvedValue([]);
  host.supportsHostedClaude.mockReturnValue(true);
  host.supportsEngine.mockReturnValue(true);
  host.readPermission.mockResolvedValue(null);
  host.readMemory.mockResolvedValue({ level: 'normal', swap: '' });
  host.checkBranch.mockResolvedValue({ ok: false, error: 'unavailable' });
  host.heldSetup.mockResolvedValue(null);
  host.mindshubNotices.mockResolvedValue([]);
});

describe('Start while another agent works in the folder', () => {
  it('says what the click does, then queues the Start with one PUT and launches nothing', async () => {
    const { onAnswer, draw } = show([next()]);
    await waitFor(() => expect(under()).toEqual([OFFER]));
    expect(kind()).toBe('Start Review?');
    await clickStart();
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].url).toMatch(/\/factory\/asks\/next\/queued-start$/);
    expect(puts()[0].body).toMatchObject({
      answer: { decision: 'start', opened_seq: 12, start_line: 'Review the export.', pick: PROPOSED }, holder_session_id: 'build',
      accepted: { acknowledged_warnings: [], codex_checkouts: [] }, branch_name: null,
    });
    /* The sidecar's row then carries the queue. */
    draw([next({})]);
    expect([kind(), line(), under(), buttons()]).toEqual(['Review', 'Starts when Build is idle', [], ['Cancel', 'Details']]);
    expect(onAnswer).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
    expect(puts()).toHaveLength(1);
  });

  /* The stage keeps the working agent for as long as the record stays at its
     checks (startMayQueue). */
  it('asks for no launch on its record while the queue’s PUT is out', async () => {
    let during: unknown;
    api.authFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method !== 'PUT') return new Response(null, { status: 404 });
      during = startRecordOf(next())?.state;
      return Response.json({ queued_at: QUEUED_AT });
    });
    show([next()]);
    await clickStart();
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(during).toMatchObject({ kind: 'running', stage: 'checking' });
    await waitFor(() => expect(startRecordOf(next())).toBeNull());
  });

  it('starts at once, as today, where the click finds the folder free', async () => {
    const { onAnswer } = show([next()]);
    await waitFor(() => expect(start()).toBeEnabled());
    folder(FREE);
    fireEvent.click(start());
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    expect(onAnswer.mock.calls[0].slice(0, 2)).toEqual(['next', expect.objectContaining({ decision: 'start', opened_seq: 12 })]);
    expect(onAnswer.mock.calls[0][4]).toEqual({ workItemId: WORK_ITEM, flowAgent: 'review', expectedHolder: 'build' });
    expect(puts()).toEqual([]);
  });

  it('starts nothing and says why where the click can’t read the folder', async () => {
    const { onAnswer } = show([next()]);
    await waitFor(() => expect(start()).toBeEnabled());
    host.previewWorktree.mockResolvedValue({ kind: 'unreachable' });
    fireEvent.click(start());
    expect(await row().findByText('Cowork couldn’t read what Review needs to start. Try again.')).toBeVisible();
    expect(onAnswer).not.toHaveBeenCalled();
    expect(puts()).toEqual([]);
  });

  it('shows the queue and no error where the Start is queued already', async () => {
    api.authFetch.mockImplementation(async () => Response.json({ reason: 'already_queued' }, { status: 409 }));
    const { draw } = show([next()]);
    await clickStart();
    await waitFor(() => expect(puts()).toHaveLength(1));
    await act(async () => {});
    expect(row().queryByRole('alert')).toBeNull();
    draw([next({})]);
    expect(line()).toBe('Starts when Build is idle');
  });

  it.each<[string, () => void]>([
    ['the sidecar keeps no queue', () => { version.result = { kind: 'version', version: 'a', markers: [], branch: null, commit: null }; }],
    ['this desktop starts no queued ask', () => { host.cancelQueuedStart = undefined; }],
    ['only End agent frees the folder', () => { folder({ ...BUSY, holder_reason: 'holder_codex_terminal' }); }],
  ])('stays off where %s', async (_case, without) => {
    without();
    show([next()]);
    await waitFor(() => expect(host.previewWorktree).toHaveBeenCalled());
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
    expect(start()).toBeDisabled();
    expect(under()).toEqual([]);
    expect(rowElement()).not.toHaveAttribute('data-queue');
  });
});

describe('the row of a queued Start', () => {
  const held = (fields: Partial<NonNullable<QueuedStart['hold']>>) =>
    ({ waits_on: 'ready', holder: null, needs_you: true, hold: { code: 'checks', go: null, reason: null, checks: [], ...fields } }) as const;

  it.each<[string, Partial<QueuedStart>, string, string, string[], string[]]>([
    ['the turn', {}, 'Review', 'Starts when Build is idle', [], ['Cancel', 'Details']],
    ['its launch', { waits_on: 'ready' }, 'Review', 'Starts when Build is idle', [], ['Cancel', 'Details']],
    ['a cut turn', { waits_on: 'cut', needs_you: true }, 'Start Review?', 'Build’s last turn was cut short',
      ['Review didn’t start by itself. Check the folder, then click Start.'], ['Start', 'Cancel']],
    ['a task', { waits_on: 'background', task: 'npm run dev', needs_you: true }, 'Start Review?', 'Build left a task running',
      ['npm run dev still runs in this folder.'], ['Start', 'Cancel']],
    ['a task with no name', { waits_on: 'background', needs_you: true }, 'Start Review?', 'Build left a task running',
      ['A task still runs in this folder.'], ['Start', 'Cancel']],
    ['a Codex tab', { waits_on: 'end_agent', needs_you: true }, 'Start Review?', 'Build’s Codex runs in its terminal. End it to start Review here.',
      [], ['End agent', 'Cancel']],
    ['another agent', { waits_on: 'other_agent', holder: { session_id: 'debug', flow_agent: 'debug', name: 'debug-3' }, needs_you: true }, 'Start Review?',
      'Debug has this folder now', ['Review didn’t start by itself. Click Start to start it after Debug.'], ['Start', 'Cancel']],
    ['a refusal', held({ code: 'setup_failed' }), 'Start Review?', 'Repository setup failed.', [], ['Start', 'Cancel']],
    ['a warning', held({ checks: [SEEN] }), 'Start Review?', 'Your shell sets CLAUDE_CODE_EFFORT_LEVEL, which overrides the effort picked for Review.',
      [], ['Start anyway', 'Cancel']],
  ])('says that it waits on %s, with its buttons', async (_case, queue, title, words, detail, shown) => {
    folder(queue.needs_you ? FREE : BUSY);
    show([next(queue)]);
    expect([kind(), line(), under(), buttons()]).toEqual([title, words, detail, shown]);
    expect(rowElement()).toHaveAttribute('data-queue', queue.needs_you ? 'asks' : 'waits');
    await act(async () => {});
  });

  it('sets the task in code', async () => {
    show([next({ waits_on: 'background', task: 'npm run dev', needs_you: true })]);
    expect(row().getByText('npm run dev', { selector: 'code' })).toBeVisible();
    await act(async () => {});
  });

  it('takes the folder from an agent that left a task running', async () => {
    host.previewWorktree.mockImplementation(async (opening: WorktreeOpening) => ({ kind: 'ok', value: opening.take_background ? FREE : { ...BUSY, holder_background: true } }));
    const { onAnswer } = show([next({ waits_on: 'background', task: 'npm run dev', needs_you: true })]);
    await clickStart();
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    for (const [opening] of host.previewWorktree.mock.calls) expect(opening).toMatchObject({ ask_id: 'next', take_background: true });
    expect(onAnswer.mock.calls[0][4]).toEqual({ workItemId: WORK_ITEM, flowAgent: 'review', expectedHolder: 'build', takeBackground: true });
    expect(puts()).toEqual([]);
  });

  it('queues again behind the other agent that has the folder now', async () => {
    folder({ ...BUSY, held_by: 'debug-3', holder_session_id: 'debug' });
    const { onAnswer } = show([next({ waits_on: 'other_agent', holder: { session_id: 'debug', flow_agent: 'debug', name: 'debug-3' }, needs_you: true })]);
    await clickStart();
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].body.holder_session_id).toBe('debug');
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('starts on the pick and the line of the click it queued, past the warning its row names', async () => {
    folder(FREE);
    host.preflight.mockResolvedValue([SEEN]);
    const click = { pick: CHOSEN, start_line: 'Review the export twice.', warnings: [] };
    const { onAnswer } = show([next({ ...held({ checks: [SEEN] }), click })]);
    await clickStart('Start anyway');
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    expect(onAnswer.mock.calls[0][1]).toMatchObject({ pick: CHOSEN, start_line: 'Review the export twice.' });
    expect(onAnswer.mock.calls[0][2]).toMatchObject({ acknowledgedWarnings: [SEEN] });
  });

  it('cancels from the row, and says so when the start already began', async () => {
    const cancel = vi.fn(async (): Promise<CancelQueuedStartResult> => ({ ok: false, reason: 'began' }));
    host.cancelQueuedStart = cancel;
    show([next({})]);
    fireEvent.click(row().getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(under()).toEqual(['Review is already starting.']));
    expect(cancel).toHaveBeenCalledExactlyOnceWith('next', QUEUED_AT);
  });

  it('keeps the queue and its Cancel where the cancel got no answer', async () => {
    host.cancelQueuedStart = vi.fn(async (): Promise<CancelQueuedStartResult> => ({ ok: false, reason: 'failed' }));
    show([next({})]);
    fireEvent.click(row().getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(under()).toEqual(['Cowork couldn’t cancel this start. Try again.']));
    expect(line()).toBe('Starts when Build is idle');
    expect(row().getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });
});

describe('the list that holds a queued Start', () => {
  const question = ask('q1', { kind: 'question', work_item_id: WORK_ITEM, session_id: 'build', summary: 'Which cookie wins?' });

  it('counts it among the rows that need the person only once it does', async () => {
    const { draw } = show([next({}), question]);
    expect(screen.getByRole('region', { name: '1 needs you' })).toBeVisible();
    /* The Start that waits by itself comes last. */
    const order = [...document.querySelectorAll('.factory-ask-row')].map(element => element.getAttribute('data-factory-ask-kind'));
    expect(order).toEqual(['question', 'next_agent']);
    draw([next({})]);
    const alone = screen.getByRole('region', { name: 'The next agent’s start' });
    expect(within(alone).queryByText(/needs? you/)).toBeNull();
    draw([next({ waits_on: 'cut', needs_you: true })]);
    expect(screen.getByRole('region', { name: '1 needs you' })).toBeVisible();
    await act(async () => {});
  });

  it('announces the next agent once its Start needs the person, and not while it waits', async () => {
    const said = () => row().getAllByRole('status').map(status => status.textContent);
    const { draw } = show([next({})]);
    expect(said().join('')).not.toContain('needs you');
    draw([next({ waits_on: 'cut', needs_you: true })]);
    await waitFor(() => expect(said()).toContain('Review needs you'));
  });
});
