import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { WorkspaceViewShownContext } from '../workspace/workspaceViewContext';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EndAgentResult, EngineAgentInfo, HostedAgentInfo, HostedAgentStatus, ResumeResult, StartAgainRow, TerminalChunk } from '../../../../shared/factory-launch';
import type { QueuedText, ReturnedText, SendQueueActionOutcome, SendQueueSnapshot, SendTypeOutcome } from '../../../../shared/factory-send-queue';
import type { ClaudeTrustWaitFolder, FactoryStateInclude, SessionContinue, WorkItemEvent } from '../../../../shared/factory-contract';
import type { WorktreeAuthority, WorktreeCall } from '../../../../shared/factory-worktree';
import type { ContinueResult, ResumeEdit, ResumePreview } from '../../../../shared/factory-resume';

import { authFetch } from '../../api';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';

vi.mock('../../api', () => ({ authFetch: vi.fn(), SHORT_REQUEST_TIMEOUT_MS: 5000, BASE: 'http://localhost/api/v1' }));
/* The agent's send records from Chat, none unless a test lists some. */
vi.mock('../followFactoryEvents', () => ({
  followFactoryEvents: vi.fn((follow: { read: () => void }) => {
    follow.read();
    return () => {};
  }),
}));
vi.mock('../queue/sendRecords', () => ({ listSendRecords: vi.fn(async () => []) }));

const openSkillsLibrary = vi.hoisted(() => vi.fn());
vi.mock('../projectSettings/FactoryProjectSettings', async actual => ({
  ...await actual<typeof import('../projectSettings/FactoryProjectSettings')>(),
  useOpenFactorySkillsLibrary: () => openSkillsLibrary,
}));

const launch = vi.hoisted(() => ({
  agents: vi.fn(async () => [] as HostedAgentInfo[]),
  status: undefined as ((sessionId: string, launchSeq?: number | null) => Promise<HostedAgentStatus>) | undefined,
  statusChanged: new Set<(sessionId: string) => void>(),
  setVisible: vi.fn(async () => {}),
  endAgent: vi.fn<(sessionId: string, askIds: readonly string[] | null) => Promise<EndAgentResult>>(async () => ({ ok: true })),
  resumeAgent: vi.fn<(sessionId: string) => Promise<ResumeResult>>(async () => ({ ok: true })),
  startAgain: vi.fn<(sessionId: string, row?: StartAgainRow) => Promise<ResumeResult>>(async () => ({ ok: true })),
  /* The note Resume's preview and its confirmed continue. */
  previewStoppedAgent: vi.fn<(sessionId: string) => Promise<ResumePreview | null>>(async () => null),
  continueStoppedAgent: vi.fn<(sessionId: string, revision: string, edits: readonly ResumeEdit[], reviewed: boolean) => Promise<ContinueResult>>(
    async () => ({ ok: true })),
  /* A writer holds its branch's folder, so its page shows no reclaim line. */
  worktreeAuthority: vi.fn<(sessionId: string) => Promise<WorktreeCall<WorktreeAuthority>>>(),
  /* Desktop main types a Sign off line into the agent's tab. */
  deliverSignOff: vi.fn<(sessionId: string, askId: string) => Promise<SendTypeOutcome>>(),
  opened: new Set<(agent: HostedAgentInfo) => void>(),
  exited: new Set<(sessionId: string, exitCode: number | null, resumable?: boolean) => void>(),
  data: new Set<(sessionId: string, chunk: TerminalChunk) => void>(),
  relaunched: new Set<(sessionId: string) => void>(),
}));

vi.mock('../../../platform/host', async actual => ({
  ...await actual<typeof import('../../../platform/host')>(),
  deliverFactorySignOff: launch.deliverSignOff,
  factoryLaunch: {
    agents: launch.agents,
    get agentStatus() { return launch.status; },
    onAgentStatusChanged: (listener: (sessionId: string) => void) => {
      launch.statusChanged.add(listener);
      return () => { launch.statusChanged.delete(listener); };
    },
    supportsEngine: () => true,
    /* What a next agent's Start card reads: nothing holds it. */
    preflight: async () => [], readPermission: async () => null, readMemory: async () => null, heldSetup: async () => null,
    checkBranch: async () => ({ ok: false, error: 'unavailable' }), previewWorktree: async () => ({ kind: 'unreachable' }),
    supportsHostedClaude: () => true,
    setVisible: launch.setVisible,
    endAgent: launch.endAgent,
    resumeAgent: launch.resumeAgent,
    startAgain: launch.startAgain,
    previewStoppedAgent: launch.previewStoppedAgent,
    continueStoppedAgent: launch.continueStoppedAgent,
    worktreeAuthority: launch.worktreeAuthority,
    onOpened: (listener: (agent: HostedAgentInfo) => void) => {
      launch.opened.add(listener);
      return () => { launch.opened.delete(listener); };
    },
    onExit: (listener: (sessionId: string, exitCode: number | null, resumable?: boolean) => void) => {
      launch.exited.add(listener);
      return () => { launch.exited.delete(listener); };
    },
    onData: (listener: (sessionId: string, chunk: TerminalChunk) => void) => {
      launch.data.add(listener);
      return () => { launch.data.delete(listener); };
    },
    onRelaunched: (listener: (sessionId: string) => void) => {
      launch.relaunched.add(listener);
      return () => { launch.relaunched.delete(listener); };
    },
  },
}));
/* Answer shows only where Cowork records Claude Code's trust: Cowork's
   desktop app, off Windows. */
vi.mock('../projects/useClaudeTrust', async actual => ({
  ...await actual<typeof import('../projects/useClaudeTrust')>(), recordsClaudeTrust: () => true,
}));
vi.mock('./AntonAgentChat', () => ({
  AntonAgentChat: ({ sessionId, name, ended, stopped, projectedQuestionIds }: { sessionId: string; name: string; ended: boolean; stopped: boolean; projectedQuestionIds: string[] }) =>
    <div data-testid="anton-chat" data-projected-questions={projectedQuestionIds.join(',')} data-conversation={sessionId} data-ended={ended} data-stopped={stopped}>{name}</div>,
}));
/* The engine Chat stands in with the folder's holder its page read for it. */
vi.mock('./EngineAgentChat', () => ({
  EngineAgentChat: ({ agent, active, authority }: { agent: EngineAgentInfo; active: boolean; authority: { call?: WorktreeCall<WorktreeAuthority> } }) =>
    <div data-testid="chat" data-active={String(active)}
      data-authorized={authority.call?.kind === 'ok' ? String(authority.call.value.authorized) : String(authority.call?.kind)}>
      {agent.name ?? agent.sessionId}</div>,
  EngineAgentRecordsDeleted: () => <div data-testid="records-deleted" />,
}));
/* The hosted Chat stands in as its props, with its terminal prompt line, a
   note's Open Terminal link and its footer, the composer, which stands in as
   its own props. */
vi.mock('./HostedAgentChat', () => ({
  HostedAgentChat: ({ sessionId, harness, agentName, watchLevel, watchCause, terminalPrompt, trustWait, recordsDeleted, store, active, onOpenTerminal, footer, draftSlot, terminalMissing }: HostedAgentChatProps) =>
    <div data-testid="hosted-chat" data-session={sessionId} data-harness={harness} data-agent={agentName} data-watch={String(watchLevel)}
      data-terminal-missing={String(terminalMissing)}
      data-watch-cause={String(watchCause)} data-trust-wait={trustWait ? `${trustWait.projectId}:${trustWait.folder.target}` : 'null'}
      data-records-deleted={String(recordsDeleted)} data-store={store ? `${store.epoch}:${store.as_of_seq}` : 'null'} data-active={String(active)}>
      {terminalPrompt !== null && <p>{terminalPrompt}</p>}
      <button type="button" onClick={onOpenTerminal}>Open the Terminal from a Chat note</button>
      <div ref={draftSlot} />
      {footer}
    </div>,
}));
vi.mock('./HostedAgentComposer', () => ({
  HostedAgentComposer: ({ sessionId, harness, agentName, live, picksHeld, row, hosted }: HostedAgentComposerProps) =>
    <div data-testid="composer" data-session={sessionId} data-harness={harness} data-agent={agentName} data-live={String(live)}
      data-picks-held={String(picksHeld)} data-row={String(Boolean(row))} data-hosted={String(Boolean(hosted))} />,
}));
vi.mock('../factoryRead', async actual => ({ ...await actual<typeof import('../factoryRead')>(), readFactoryRoute: vi.fn() }));
import { readFactoryRoute } from '../factoryRead';
const terminal = vi.hoisted(() => ({ mounts: 0 }));
vi.mock('./AgentTerminal', async () => {
  const { useEffect } = await import('react');
  return {
    AgentTerminal: ({ sessionId }: { sessionId: string }) => {
      useEffect(() => { terminal.mounts += 1; }, []);
      return <div data-testid="terminal">{sessionId}</div>;
    },
  };
});

import type { FactoryAsk } from '../asks/types';
import { currentLocale } from '../../../lib/i18n';
import { clockTime } from '../inbox/inboxLabels';
import { agent, ask, DRAFT_PR_GRANT, draftPrAsk, keptAsk, minutesAgo, NOW, workItem, snapshot, workItemUuid } from '../inbox/inboxFixtures';
import { sessionOf } from '../subSessions/sessionFixtures';
import type { InboxAgent, InboxSnapshot, InboxWorkItem } from '../inbox/inboxModel';
import { createSendQueueStore, SendQueueStoreProvider } from '../queue/sendQueueStore';
import { listSendRecords } from '../queue/sendRecords';
import { FactoryAgentTab } from './FactoryAgentTab';
import { closeDetails, openDetails, pickMore } from '../asks/askRowsTesting';
import { agentFolderLine, agentTopLine } from './agentPage';
import type { HostedAgentChatProps } from './HostedAgentChat';
import type { HostedAgentComposerProps } from './HostedAgentComposer';

type PageProps = ComponentProps<typeof FactoryAgentTab>;

const AGENT: HostedAgentInfo = {
  sessionId: '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55',
  name: 'build-12',
  flowAgent: 'build',
  workItemId: workItemUuid(12),
  cliVersion: '2.1.322',
  model: 'claude-opus-5-5',
  effort: 'xhigh',
  ultracode: true,
  permissionMode: 'plan',
  cwd: '/Users/me/.cowork/worktrees/wt_1',
  commit: 'abc1234def5678',
  running: true,
  exitCode: null,
};

const OTHER: HostedAgentInfo = { ...AGENT, sessionId: '7c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e', name: 'review-12' };

/* A Library folder that holds the tab's Claude Code config folder, as
   desktop main names both, and the line beside Resume or Start: it
   names both folders, the shell variables that move a config folder, and
   the Project's deletion, since a saved Library folder can't be changed. */
const NOTES_OVERLAP = { libraryFolder: '/Users/me/notes', configFolder: '/Users/me/notes/claude' };
const NOTES_OVERLAP_LINE = 'An agent keeps its settings in /Users/me/notes/claude, which is, holds or sits inside /Users/me/notes, a Project’s '
  + 'Library folder, so the agent would write its own files there. If your shell sets CLAUDE_CONFIG_DIR, CLAUDE_CODE_PLUGIN_CACHE_DIR or '
  + 'CODEX_HOME to /Users/me/notes/claude, set it to a folder outside /Users/me/notes that doesn’t hold it either, then try again. '
  + 'Otherwise, delete the Project whose Library folder is /Users/me/notes.';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const t = (key: string, options?: Record<string, unknown>) => `${key}${options ? JSON.stringify(options) : ''}`;

/* The work item's history, as its events route answers it: none unless a
   test lists some. The agent's continue route says the line is due for the
   answered sign-off so-1, and its POST re-arms the line for the window;
   every other route answers nothing, as before. */
let historyEvents: WorkItemEvent[] = [];
let continueDue: SessionContinue;
let continuePost: { status: number; body: unknown };
const AUTHORIZED: WorktreeAuthority = {
  authorized: true, held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null,
};

beforeEach(() => {
  historyEvents = [];
  continueDue = { due: true, ask_id: 'so-1', line: 'sign_off' };
  continuePost = { status: 200, body: { delivery: 'window', ask_id: 'so-1', line: 'sign_off' } };
  vi.mocked(authFetch).mockImplementation(async (url: string | URL | Request) => {
    const path = String(url);
    if (path.includes('/factory/work-items/') && path.includes('/events?')) {
      return new Response(JSON.stringify({ items: historyEvents, as_of_seq: historyEvents.length, epoch: 1, more: false }));
    }
    if (path.endsWith('/continue')) return new Response(JSON.stringify(continuePost.body), { status: continuePost.status });
    return undefined as unknown as Response;
  });
  vi.mocked(authFetch).mockClear();
  // End agent's confirm reads its close check through the same route reader.
  vi.mocked(readFactoryRoute).mockImplementation(async (path: string) => (path.endsWith('/close-check')
    ? { kind: 'body', body: {
      session_id: AGENT.sessionId, name: AGENT.name, open_asks: [], running_turn: true, background_tasks: 0, recurring_crons: 0,
      pending_wakeups: 0,
    } }
    : path.endsWith('/continue') ? { kind: 'body', body: continueDue }
    : { kind: 'body', body: { epoch: 1, as_of_seq: 0 } }));
  launch.worktreeAuthority.mockReset();
  /* A writer holds its branch's folder, so its page shows no reclaim line. */
  launch.worktreeAuthority.mockResolvedValue({ kind: 'ok', value: AUTHORIZED });
  launch.deliverSignOff.mockReset();
  launch.deliverSignOff.mockResolvedValue({ kind: 'typed', id: 'rec_' + 'd'.repeat(32), agentName: 'review-12', state: 'typed' });
  vi.mocked(readFactoryRoute).mockClear();
  launch.setVisible.mockClear();
  launch.endAgent.mockClear();
  launch.resumeAgent.mockReset();
  launch.resumeAgent.mockResolvedValue({ ok: true });
  launch.startAgain.mockReset();
  launch.startAgain.mockResolvedValue({ ok: true });
  launch.agents.mockReset();
  launch.agents.mockResolvedValue([AGENT]);
  terminal.mounts = 0;
  launch.status = undefined;
  launch.statusChanged.clear();
  launch.opened.clear();
  launch.exited.clear();
  launch.data.clear();
  launch.relaunched.clear();
});

const TRUST_BAND = 'Codex asks you before each git push and GitHub write only once it trusts Cowork’s hooks. '
  + 'Pick “Trust all and continue” in Codex, or trust them in /hooks, then click Start. Codex opened with no start line.';
/* A trust step opened in place of a resume owes no start line: its button reads Resume and resumes the conversation. */
const RESUME_BAND = TRUST_BAND.replace('then click Start. Codex opened with no start line.', 'then click Resume. Resume continues its conversation.');

describe('the agent lines', () => {
  it('name the version, model, effort, ultracode and permission mode', () => {
    expect(agentTopLine(AGENT, t)).toBe(
      'agent.claudeCodeVersion{"version":"2.1.322"} · Opus 5.5 · xhigh · agent.ultracode · agent.permissionModes.plan',
    );
  });

  it("fall back to the harness's defaults, and name no mode Claude Code picks itself", () => {
    const plain = { ...AGENT, cliVersion: null, model: null, effort: null, ultracode: false, permissionMode: null };
    expect(agentTopLine(plain, t)).toBe('agent.claudeCode · agent.defaultModel');
    expect(agentTopLine({ ...plain, permissionMode: 'yolo' }, t)).toBe('agent.claudeCode · agent.defaultModel');
    expect(agentTopLine({ ...plain, permissionMode: 'default' }, t)).toBe('agent.claudeCode · agent.defaultModel · agent.permissionModes.default');
  });

  it("name the user's own Codex by its command and folder, with no version, model or effort", () => {
    const codex = { ...AGENT, harness: 'codex_tab', cliVersion: '0.173.0', model: 'gpt-5.5', effort: 'high', ultracode: false, permissionMode: null } as const;
    expect(agentTopLine(codex, t)).toBe('agent.codexTopLine{"path":"/Users/me/.cowork/worktrees/wt_1"}');
  });

  it("show the folder under the home folder as ~, with the branch, else the worktree's commit", () => {
    expect(agentFolderLine(AGENT, '/Users/me', 'feat/add-retry')).toBe('~/.cowork/worktrees/wt_1 (feat/add-retry)');
    expect(agentFolderLine(AGENT, '/Users/me')).toBe('~/.cowork/worktrees/wt_1 (abc1234)');
    expect(agentFolderLine({ ...AGENT, commit: null }, '/Users/me')).toBe('~/.cowork/worktrees/wt_1');
    expect(agentFolderLine({ ...AGENT, commit: null }, '')).toBe('/Users/me/.cowork/worktrees/wt_1');
  });
});


function inboxWith(data: InboxSnapshot | null, failed = false) {
  return {
    load: { snapshot: data, failed, stale: false, live: !failed, loading: !data && !failed, syncedAt: null, retry: vi.fn() },
    asks: [], answer: vi.fn(), latest: [],
  };
}

const item = workItem(12, { title: 'Fix the flaky login test', flow_step: 'build', agent_step: 'plan' });
const agentRow = agent(AGENT.sessionId, item.id);
const loaded = inboxWith(snapshot({ work_items: [item], sessions: [agentRow] }));
const props = { sessionId: AGENT.sessionId, inbox: loaded, onOutcome: vi.fn(), onBack: vi.fn(), active: true };
/* A Codex · your sign-in agent: hosted in a Terminal, its page keeps Chat and Messages. */
const codexTab = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'codex_tab' }] }));

describe('an agent in the workspace', () => {
  it('shows the skills pinned to this agent at launch', async () => {
    resetFactoryVersionStoreForTests();
    vi.mocked(authFetch).mockResolvedValueOnce(new Response(JSON.stringify({
      factory_api_version: '0123456789ab', factory_api_markers: ['skill-dependencies'],
    })));
    const previous = vi.mocked(readFactoryRoute).getMockImplementation()!;
    vi.mocked(readFactoryRoute).mockImplementation((path, signal) =>
      path.endsWith('/sessions/' + AGENT.sessionId + '/skills')
        ? Promise.resolve({ kind: 'body', body: { skills: [
          { name: 'pinned-helper', layer: 'team', source_name: 'Team', version: 'v1', replaced: [] },
        ] } }) : previous(path, signal));
    try {
      render(<FactoryAgentTab {...props} receipt={AGENT} />);
      expect(within(await screen.findByRole('region', { name: 'Skills loaded at launch' })).getByText('pinned-helper')).toBeVisible();
      expect(vi.mocked(readFactoryRoute).mock.calls.some(([url]) => url.includes('skill-dependencies'))).toBe(false);
    } finally {
      resetFactoryVersionStoreForTests();
    }
  });

  it.each([
    ['claude_code', 'Start build'],
    ['codex_tab', 'Sign off and view ticket draft'],
  ] as const)('shows the whole Plan draft once in %s Chat and keeps its hand-off action %s', async (harness, action) => {
    const plan: HostedAgentInfo = { ...AGENT, flowAgent: 'start_work', harness };
    launch.agents.mockResolvedValue([plan]);
    const work: InboxWorkItem = { ...item, work_kind: 'feature', flow_step: 'start_work', agent_step: 'sign_off' };
    const subject = { project_id: item.project_id, session_id: plan.sessionId, work_item_id: item.id, harness, repeatedly_asking: true };
    const draft = ask('draft', { ...subject, kind: 'sign_off', opened_seq: 7,
      summary: '# Retry sync\n\n## Acceptance criteria\n\n- Resume the import',
      handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: false,
        then: { next_agent: action === 'Start build' ? 'build' : null, goes_on: action === 'Sign off and view ticket draft' ? 'linear_ticket' : null,
          next_pick: null, send_back_to: 'start_work' } } });
    const approval = ask('approval', { ...subject, kind: 'plan_review', opened_seq: 6,
      handoff: { kind: 'plan', flow_agent: 'start_work', report_written: false }, summary: 'Confirm the plan.' });
    const inbox = { ...inboxWith(snapshot({ work_items: [work], sessions: [{ ...agentRow, harness, flow_agent: 'start_work' }] })),
      asks: [draft, approval], answer: vi.fn().mockResolvedValue(undefined) };
    const { container } = render(<FactoryAgentTab {...props} inbox={inbox} receipt={plan} section="chat" />);
    const chat = within(await screen.findByTestId('hosted-chat'));
    expect(await chat.findByRole('heading', { name: 'Retry sync' })).toBeVisible();
    expect(chat.getByRole('listitem')).toHaveTextContent('Resume the import');
    expect(chat.getByRole('button', { name: action })).toBeVisible();
    expect(container.querySelectorAll('[data-factory-ask="draft"]')).toHaveLength(1);
    expect(container.querySelector('.factory-agent-tab__cards [data-factory-ask="approval"]')).toBeVisible();

    await userEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(container.querySelector('.factory-agent-tab__cards [data-factory-ask="draft"]')).toHaveAttribute('role', 'group');
    expect(container.querySelectorAll('[data-factory-ask="draft"]')).toHaveLength(1);
    await userEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(chat.getByRole('button', { name: action })).toBeVisible();
    expect(container.querySelectorAll('[data-factory-ask="draft"]')).toHaveLength(1);
    expect(inbox.answer).not.toHaveBeenCalled();
  });

  it('shows each of its open cut-off requests above Terminal: a plan, a question and a draft PR', async () => {
    const on = { session_id: AGENT.sessionId, work_item_id: AGENT.workItemId };
    const askAgainOnly = { actions: ['ask_again', 'dismiss'] as Array<'ask_again' | 'dismiss'>, answer_max_chars: null };
    const asks = [
      keptAsk('k-plan', { shown: { shows: 'plan', plan: '1. Wrap the call in withRetry.', plan_truncated: true }, original_kind: 'plan_review',
        cut: 'restart', ...askAgainOnly }, { ...on, opened_at: minutesAgo(9) }),
      keptAsk('k-question', { cut: 'quit' }, { ...on, opened_at: minutesAgo(6) }),
      keptAsk('k-draft', { shown: { shows: 'draft_pr', draft_pr: { repo: 'mindsdb/cowork', head: 'feat/retry', base: 'staging', title: 'Retry' } },
        original_kind: 'reaches_people', cut: 'timeout', ...askAgainOnly }, { ...on, opened_at: minutesAgo(3) }),
      keptAsk('k-other', {}, { ...on, session_id: OTHER.sessionId }),
    ];
    const { container } = render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks }} receipt={AGENT} section="terminal" />);
    await screen.findByRole('group', { name: /^Cut-off request The plan’s approval was cut off/ });
    expect([...container.querySelectorAll('.factory-agent-tab__cards [data-factory-ask]')].map(row => row.getAttribute('data-factory-ask')))
      .toEqual(['k-draft', 'k-question', 'k-plan']);
  });

  describe("the work item's Manual | Auto switch", () => {
    const patches = () => vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === 'PATCH');
    function answerPatch(response: () => Response) {
      const previous = vi.mocked(authFetch).getMockImplementation()!;
      vi.mocked(authFetch).mockImplementation(async (url, init) => (init?.method === 'PATCH' ? response() : previous(url, init)));
    }

    it('sits in the header before End agent, in place of the mode as a label, and PATCHes the mode the user picks', async () => {
      answerPatch(() => Response.json({ ...item, mode: 'auto' }));
      const { container } = render(<FactoryAgentTab {...props} receipt={AGENT} section="terminal" />);
      const header = container.querySelector('header') as HTMLElement;
      const mode = within(header).getByRole('group', { name: 'Mode' });
      const end = within(header).getByRole('button', { name: /^End/ });
      expect(mode.compareDocumentPosition(end) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(container.querySelector('.factory-agent-tab__mode')).toBeNull();
      expect(within(mode).getByRole('button', { name: 'Manual' })).toHaveAttribute('aria-pressed', 'true');
      await userEvent.click(within(mode).getByRole('button', { name: 'Auto' }));
      await waitFor(() => expect(patches()).toHaveLength(1));
      const [url, init] = patches()[0];
      expect(String(url)).toBe(`http://localhost/api/v1/factory/work-items/${item.id}`);
      expect(init?.body).toBe('{"mode":"auto"}');
      expect(within(mode).getByRole('button', { name: 'Auto' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('goes back and names a refused switch beside it', async () => {
      answerPatch(() => Response.json({ detail: 'window_proof_required' }, { status: 403, headers: { 'X-Cowork-Reason': 'window_proof_required' } }));
      const { container } = render(<FactoryAgentTab {...props} receipt={AGENT} section="terminal" />);
      const header = container.querySelector('header') as HTMLElement;
      await userEvent.click(within(header).getByRole('button', { name: 'Auto' }));
      expect(await within(header).findByRole('alert')).toHaveTextContent('Mode · Couldn’t update Fix the flaky login test.');
      expect(within(header).getByRole('button', { name: 'Manual' })).toHaveAttribute('aria-pressed', 'true');
    });
  });

  it('keeps an in-flight Plan sign-off and its retry when switching from Chat to Terminal', async () => {
    const plan: HostedAgentInfo = { ...AGENT, flowAgent: 'start_work' };
    launch.agents.mockResolvedValue([plan]);
    const work: InboxWorkItem = { ...item, work_kind: 'feature', flow_step: 'start_work', agent_step: 'sign_off' };
    const draft = ask('draft', { kind: 'sign_off', opened_seq: 7, session_id: plan.sessionId, work_item_id: item.id,
      summary: '# Retry sync', handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: false,
        then: { next_agent: null, goes_on: 'linear_ticket', next_pick: null, send_back_to: 'start_work' } } });
    let fail!: (error: Error) => void;
    const answer = vi.fn().mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; })).mockResolvedValue(undefined);
    const inbox = { ...inboxWith(snapshot({ work_items: [work], sessions: [{ ...agentRow, flow_agent: 'start_work' }] })), asks: [draft], answer };
    render(<FactoryAgentTab {...props} inbox={inbox} receipt={plan} section="chat" />);
    const chat = within(await screen.findByTestId('hosted-chat'));
    await userEvent.click(await chat.findByRole('button', { name: 'Sign off and view ticket draft' }));
    const body = { decision: 'sign_off', opened_seq: 7 };
    expect(answer).toHaveBeenCalledExactlyOnceWith('draft', body);
    await userEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(screen.getByRole('button', { name: 'Sign off and view ticket draft' })).toBeDisabled();
    await act(async () => fail(new Error('disconnected')));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    await userEvent.click(retry);
    expect(answer.mock.calls).toEqual([['draft', body], ['draft', body]]);
  });

  it('keeps a failed Linear answer when switching from Terminal to Chat', async () => {
    const draft = ask('parts', { kind: 'reaches_people', source: 'mcp', harness: 'claude_code',
      session_id: AGENT.sessionId, work_item_id: item.id,
      linear_write: { kind: 'sub_issues', team: 'ENG', parent: 'ENG-12', priority: 1, parts: [{ label: 'a', title: 'Retry', description: 'Retry the fetch.' }] } });
    const answer = vi.fn().mockRejectedValueOnce(new Error('disconnected')).mockResolvedValue(undefined);
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [draft], answer }} receipt={AGENT} section="terminal" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    const error = (await screen.findByRole('alert')).textContent;
    await userEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    const chat = within(await screen.findByTestId('hosted-chat'));
    expect(await chat.findByRole('alert')).toHaveTextContent(error!);
    await userEvent.click(chat.getByRole('button', { name: 'Not now' }));
    expect(answer.mock.calls).toEqual([['parts', { decision: 'deny' }], ['parts', { decision: 'deny' }]]);
  });

  it('keeps a repeated Linear draft’s failed answer while Terminal folds it under an earlier ask', async () => {
    const subject = { repeatedly_asking: true, storeEpoch: 1, session_id: AGENT.sessionId, work_item_id: item.id, harness: 'claude_code' } as const;
    const draft = ask('parts', { ...subject, kind: 'reaches_people', source: 'mcp', opened_seq: 8,
      linear_write: { kind: 'sub_issues', team: 'ENG', parent: 'ENG-12', priority: 1, parts: [{ label: 'a', title: 'Retry', description: 'Retry the fetch.' }] } });
    const permission = ask('permission', { ...subject, kind: 'permission', opened_seq: 6, summary: 'Push the branch', source: 'hook' });
    const answer = vi.fn().mockRejectedValueOnce(new Error('disconnected'));
    const { container } = render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [permission, draft], answer }} receipt={AGENT} section="chat" />);
    const chat = within(await screen.findByTestId('hosted-chat'));
    await userEvent.click(await chat.findByRole('button', { name: 'Not now' }));
    expect(await chat.findByRole('alert')).toBeVisible();
    await userEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(container.querySelector('.factory-asks__repeated [data-factory-ask="permission"]')).toBeVisible();
    expect(container.querySelector('[data-factory-ask="parts"]')).toBeNull();
    await userEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(await chat.findByRole('alert')).toBeVisible();
    expect(answer).toHaveBeenCalledOnce();
  });

  it('shows the Linear drafts in Chat and leaves an update above it', async () => {
    const write = (id: string, linear_write: NonNullable<FactoryAsk['linear_write']>) => ask(id, { kind: 'reaches_people',
      session_id: AGENT.sessionId, work_item_id: item.id, source: 'mcp', harness: 'claude_code', linear_write,
      opened_at: new Date(Date.now() - 7 * 60_000).toISOString() });
    const team = { team: 'ENG', priority: 1 } as const;
    const asks = [
      write('parts', { ...team, kind: 'sub_issues', parent: 'ENG-12', parts: [{ label: 'a', title: 'Retry', description: 'Retry the fetch.' }] }),
      write('ticket', { ...team, kind: 'ticket', title: 'Fix the retry', description: 'Recover from a timeout.' }),
      write('update', { team: 'ENG', kind: 'update', issue: 'ENG-12', changes: [{ label: 'status', before: 'Todo', after: 'Done' }] }),
    ];
    const inbox = { ...loaded, asks, answer: vi.fn().mockResolvedValue(undefined) };
    const { container } = render(<FactoryAgentTab {...props} receipt={AGENT} inbox={inbox} section="chat" />);
    const chat = within(await screen.findByTestId('hosted-chat'));
    expect(await chat.findByText('Reaches other people · the sub-issues')).toBeVisible();
    const parts = within(container.querySelector<HTMLElement>('[data-factory-ask="parts"]')!);
    expect(parts.getByText('7 min')).toBeVisible();
    expect(parts.getByRole('listitem')).toHaveTextContent('a · Retry. Retry the fetch.');
    const title = chat.getByRole('textbox', { name: 'Title' });
    expect(title).toBeVisible();
    expect(title).toHaveValue('Fix the retry');
    expect(chat.getByRole('textbox', { name: 'Description' })).toHaveValue('Recover from a timeout.');
    expect(chat.getByRole('button', { name: 'No ticket' })).toBeVisible();
    expect(chat.queryByText('Apply these changes in Linear?')).toBeNull();
    expect(container.querySelector('.factory-agent-tab__cards [data-factory-ask="update"]')).toBeVisible();
    await userEvent.click(parts.getByRole('button', { name: 'Not now' }));
    expect(inbox.answer).toHaveBeenCalledExactlyOnceWith('parts', { decision: 'deny' });
  });

  it('shows only its own open hand-off above Terminal and answers it without leaving the tab', async () => {
    const gate = ask('gate', { kind: 'sign_off', opened_seq: 6, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
      handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true }, summary: 'Check the parser.' });
    const asks = [gate, { ...gate, ask_id: 'other-agent', session_id: OTHER.sessionId, summary: 'Other agent' },
      { ...gate, ask_id: 'other-project', project_id: 'p2', summary: 'Other project' },
      { ...gate, ask_id: 'other-item', work_item_id: workItemUuid(11), summary: 'Other work item' },
      { ...gate, ask_id: 'closed', state: 'answered' as const, summary: 'Closed sign-off' }];
    const answer = vi.fn().mockResolvedValue(undefined);
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks, answer }} receipt={AGENT} section="terminal" />);
    expect(await screen.findByRole('group', { name: /Check the parser\.$/ })).toBeVisible();
    for (const summary of ['Other agent', 'Other project', 'Other work item', 'Closed sign-off']) {
      expect(screen.queryByText(summary)).toBeNull();
    }
    await userEvent.click(screen.getByRole('button', { name: 'Sign off' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('gate', { decision: 'sign_off', opened_seq: 6 });
    expect(screen.getByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
  });

  it.each([
    ['fix_plan', 'Plan approval Review’s fix plan is ready', 'Approve fix plan'],
    ['verify', 'Plan approval Review’s plan is ready', 'Approve plan'],
  ])("shows Review's own plan as its row above Terminal, named by the step Review is at (%s)", async (step, name, approve) => {
    const plan = ask('plan', { kind: 'plan_review', source: 'hook', harness: 'claude_code', opened_seq: 8, session_id: AGENT.sessionId,
      work_item_id: AGENT.workItemId, summary: 'ExitPlanMode', handoff: null, plan: '## Handle the empty header', storeEpoch: 1 });
    const inbox = { ...inboxWith(snapshot({ work_items: [{ ...item, flow_step: 'review', agent_step: step }],
      sessions: [{ ...agentRow, flow_agent: 'review' }] })), asks: [plan] };
    render(<FactoryAgentTab {...props} inbox={inbox} receipt={{ ...AGENT, flowAgent: 'review' }} section="terminal" />);
    const row = await screen.findByRole('group', { name });
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual([approve + 'Ctrl↵', 'Details']);
    expect(screen.queryByRole('button', { name: 'Keep planning' })).toBeNull();
  });

  it("reads an older Review's own plan as a plan while the work item's Fix plan step is a newer Review's", async () => {
    const plan = ask('plan', { kind: 'plan_review', source: 'hook', harness: 'claude_code', opened_seq: 8, session_id: AGENT.sessionId,
      work_item_id: AGENT.workItemId, summary: 'ExitPlanMode', handoff: null, plan: '## Handle the empty header', storeEpoch: 1 });
    const newer = agent('newer-review', item.id, { flow_agent: 'review' });
    const inbox = { ...inboxWith(snapshot({ work_items: [{ ...item, flow_step: 'review', agent_step: 'fix_plan',
      session_ids: [AGENT.sessionId, 'newer-review'] }], sessions: [{ ...agentRow, flow_agent: 'review' }, newer] })), asks: [plan] };
    render(<FactoryAgentTab {...props} inbox={inbox} receipt={{ ...AGENT, flowAgent: 'review' }} section="terminal" />);
    const row = await screen.findByRole('group', { name: 'Plan approval Review’s plan is ready' });
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Approve planCtrl↵', 'Details']);
  });

  it("shows the questions on its own pages above Terminal and opens the finding at the item", async () => {
    const question = ask('page-question', { kind: 'question', opened_seq: 7, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
      answerable_in: ['inbox'], summary: 'Ship both together?', questions: [{ text: 'Ship both together?', options: [], multi_select: false, is_other: true }],
      page_id: 'pg_plan', line: 9, item_key: 'q1', page_title: 'Release plan' });
    const asks = [question, { ...question, ask_id: 'other-agent', session_id: OTHER.sessionId, summary: 'Other agent' }];
    const onOpenPage = vi.fn();
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks }} receipt={AGENT} section="terminal" onOpenPage={onOpenPage} />);
    expect(await screen.findByRole('group', { name: /Ship both together\?$/ })).toBeVisible();
    expect(screen.queryByText('Other agent')).toBeNull();
    const details = await openDetails(/Ship both together\?$/);
    await userEvent.click(details.getByRole('button', { name: 'Open the finding' }));
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith({ id: 'pg_plan', title: 'Release plan', projectId: 'p1', line: 9 });
  });

  it('lists what waits for its tab at the foot of its Terminal, oldest first', async () => {
    const queued = (id: string, text: string): QueuedText => ({
      kind: 'text', id, sessionId: AGENT.sessionId, agentName: 'Build', box: 'dock', text, reason: 'needs_you',
      queuedAt: '2026-12-09T10:00:00Z',
    });
    const older = 'rec_' + 'a'.repeat(32);
    const newer = 'rec_' + 'b'.repeat(32);
    const queue: SendQueueSnapshot = {
      queues: [
        { sessionId: AGENT.sessionId, agentName: 'Build', items: [queued(older, 'also log the wait'), queued(newer, 'and the backoff')] },
        { sessionId: OTHER.sessionId, agentName: 'Review', items: [{ ...queued('rec_' + 'c'.repeat(32), 'not this one'), sessionId: OTHER.sessionId }] },
      ],
      returned: [],
    };
    const store = createSendQueueStore({
      type: vi.fn(), act: vi.fn(), snapshot: vi.fn(async () => queue), onChanged: () => () => {},
    });
    render(<SendQueueStoreProvider value={store}>
      <FactoryAgentTab {...props} receipt={AGENT} section="terminal" />
    </SendQueueStoreProvider>);
    const list = await screen.findByRole('region', { name: 'Queued for Build:' });
    const panel = screen.getByRole('tabpanel');
    expect(panel).toContainElement(list);
    expect(panel.lastElementChild).toBe(list);
    /* The Terminal's foot caps the bar at 40% of the panel (send-queue.css). */
    expect(list).toHaveClass('factory-send-queue', 'factory-send-queue--terminal');
    /* The panel holds the Terminal's least height and the first item's words
       and buttons, from its top padding and the bar's margins, and the bar
       gives way down to them (agent-page.css, sendQueueLayout.test.ts). */
    expect(panel).toHaveClass('factory-agent-tab__terminal-panel', 'pt-3');
    expect(panel).not.toHaveClass('min-h-0');
    expect(list).toHaveClass('mt-2', 'mb-2');
    expect(list).not.toHaveClass('shrink-0');
    expect(within(list).getAllByRole('listitem').map(row => row.dataset.queuedId)).toEqual([older, newer]);
    expect(screen.queryByText('not this one')).toBeNull();
  });

  it('shows an approved plan’s input that came back unsent after a restart at the foot of its Terminal, until Dismiss takes it', async () => {
    const back: ReturnedText = {
      id: 'rec_' + 'f'.repeat(32), sessionId: AGENT.sessionId, agentName: 'Build', box: 'chat_view', text: 'Run the migration first.',
      cause: 'restarted', returnedAt: '2026-12-09T10:00:00Z',
    };
    const queue: SendQueueSnapshot = { queues: [], returned: [
      back,
      { ...back, id: 'rec_' + 'e'.repeat(32), sessionId: OTHER.sessionId, text: 'Another agent’s input.' },
      { ...back, id: 'rec_' + 'd'.repeat(32), box: 'dock', text: 'The panel’s words.' },
    ] };
    const act = vi.fn(async (): Promise<SendQueueActionOutcome> => ({ kind: 'taken' }));
    const store = createSendQueueStore({ type: vi.fn(), act, snapshot: vi.fn(async () => queue), onChanged: () => () => {} });
    render(<SendQueueStoreProvider value={store}>
      <FactoryAgentTab {...props} receipt={AGENT} section="terminal" />
    </SendQueueStoreProvider>);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Build has your approval of the plan, but Cowork didn’t type your input into its Terminal. '
      + 'Cowork restarted before it typed your input. Type it in Build’s Terminal yourself.');
    expect(screen.getByRole('tabpanel')).toContainElement(alert);
    expect(screen.getAllByRole('textbox', { name: 'Your input' }).map(box => (box as HTMLTextAreaElement).value))
      .toEqual(['Run the migration first.']);
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(act).toHaveBeenCalledExactlyOnceWith({ action: 'take_returned', id: back.id });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Your input' })).toBeNull();
  });

  it('shows what became of the messages Chat typed into its tab at the foot of its Terminal, before its queue', async () => {
    vi.mocked(listSendRecords).mockResolvedValueOnce([{
      record_id: 'rec_' + 'd'.repeat(32), session_id: AGENT.sessionId, agent_name: AGENT.name, box: 'chat_view',
      state: 'finished_unanswered', reason: null, text: 'Why does the login test flake?', created_at: '2026-12-09T10:00:00Z',
      updated_at: '2026-12-09T10:04:00Z', written_at: '2026-12-09T10:00:01Z', taken_at: null, read_at: '2026-12-09T10:00:02Z',
      answered_at: null, resolved_at: null,
    }]);
    render(<FactoryAgentTab {...props} receipt={AGENT} section="terminal" />);
    const list = await screen.findByRole('list', { name: 'Your messages to Build' });
    expect(screen.getByRole('tabpanel')).toContainElement(list);
    expect(within(list).getByText('Build finished without answering')).toBeVisible();
    expect(within(list).getAllByRole('button').map(button => button.textContent)).toEqual(['Ask again', 'Resolve']);
    expect(listSendRecords).toHaveBeenLastCalledWith(AGENT.sessionId, expect.any(AbortSignal));
  });

  it.each([
    ['a watch cause', agent(AGENT.sessionId, item.id, { watch_level: 'agent_list', watch_cause: 'agent_view_disabled' }),
      'Waits until Build’s turn ends.'],
    ['a sidecar restart', agent(AGENT.sessionId, item.id, { watch_level: 'agent_list', watch_cause: 'sidecar_restarted' }),
      'Waits until Build is idle in its tab with no dialog: Cowork restarted while it ran.'],
  ] as const)('says at the foot of its Terminal why a no_input_state item waits, with %s', async (_label, row, line) => {
    const queue: SendQueueSnapshot = {
      queues: [{ sessionId: AGENT.sessionId, agentName: 'Build', items: [{
        kind: 'text', id: 'rec_' + 'a'.repeat(32), sessionId: AGENT.sessionId, agentName: 'Build', box: 'dock', text: 'also log the wait',
        reason: 'no_input_state', queuedAt: '2026-12-09T10:00:00Z',
      }] }],
      returned: [],
    };
    const store = createSendQueueStore({
      type: vi.fn(), act: vi.fn(), snapshot: vi.fn(async () => queue), onChanged: () => () => {},
    });
    render(<SendQueueStoreProvider value={store}>
      <FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [row] }))} receipt={AGENT} section="terminal" />
    </SendQueueStoreProvider>);
    const list = await screen.findByRole('region', { name: 'Queued for Build:' });
    expect(within(list).getByText(line)).toBeVisible();
  });

  it.each([false, true])('retries an unavailable registry from Terminal when a cached receipt is present: %s', async cached => {
    launch.agents.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([AGENT]);
    render(<FactoryAgentTab {...props} receipt={cached ? AGENT : null} section="terminal" />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t load your agents.');
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    expect(launch.agents).toHaveBeenCalledTimes(2);
  });

  it('drops an evicted receipt when a retained tab reopens Terminal', async () => {
    const view = render(<FactoryAgentTab {...props} section="terminal" receipt={AGENT} />);
    expect(await screen.findByTestId('terminal')).toBeVisible();
    view.rerender(<FactoryAgentTab {...props} section="terminal" receipt={AGENT} active={false} />);
    launch.agents.mockResolvedValue([]);
    view.rerender(<FactoryAgentTab {...props} section="terminal" receipt={AGENT} />);
    expect(await screen.findByText('This agent’s Terminal is unavailable.')).toBeVisible();
    expect(screen.queryByTestId('terminal')).toBeNull();
    /* The page's 22px margin, which agent-page.css gives this class. */
    expect(screen.getByText('This agent’s Terminal is unavailable.')).toHaveClass('factory-agent-tab__empty');
  });

  it('honors an opened broadcast received during an older registry lookup', async () => {
    const old = deferred<HostedAgentInfo[]>();
    launch.agents.mockReturnValue(old.promise);
    render(<FactoryAgentTab {...props} section="terminal" />);
    act(() => { for (const opened of launch.opened) opened(AGENT); });
    await act(async () => { old.resolve([]); await old.promise; });
    expect(screen.getByTestId('terminal')).toBeVisible();
  });

  it('activates the engine stream only while its Chat is visible', async () => {
    launch.agents.mockResolvedValue([]);
    const engine = { ...props, inbox: inboxWith(snapshot({ sessions: [{ ...agentRow, harness: 'codex_engine' }] })) };
    const view = render(<FactoryAgentTab {...engine} />);
    expect(screen.getByTestId('chat')).toHaveAttribute('data-active', 'true');
    await userEvent.click(screen.getByRole('tab', { name: 'Messages' }));
    expect(screen.getByTestId('chat')).toHaveAttribute('data-active', 'false');
    await userEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    view.rerender(<FactoryAgentTab {...engine} active={false} />);
    expect(screen.getByTestId('chat')).toHaveAttribute('data-active', 'false');
    view.rerender(<FactoryAgentTab {...engine} />);
    expect(screen.getByTestId('chat')).toHaveAttribute('data-active', 'true');
  });

  it.each(['general', 'small_fix'] as const)('shows only Plan’s steps for %s', async kind => {
    const inbox = inboxWith(snapshot({ work_items: [workItem(12, { work_kind: kind, flow_step: 'start_work' })],
      sessions: [{ ...agentRow, flow_agent: 'start_work' }] }));
    render(<FactoryAgentTab {...props} inbox={inbox} />);
    expect(screen.getByText('Sign-off')).toBeVisible();
    if (kind === 'general') expect(screen.queryByText('Create the ticket')).toBeNull();
    else expect(screen.getByText('Create the ticket')).toBeVisible();
  });

  it('opens a tab-only hand-off in the same agent’s Terminal', async () => {
    const gate = ask('gate', { kind: 'sign_off', opened_seq: 6, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
      answerable_in: ['tab'], handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } });
    render(<FactoryAgentTab {...props} inbox={{ ...codexTab, asks: [gate] }} receipt={AGENT} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    expect(codexTab.answer).not.toHaveBeenCalled();
  });

  it("marks no current step on an older Build's page, as the work item page's row shows none", async () => {
    launch.agents.mockResolvedValue([AGENT]);
    const newer = agent('newer-build', item.id);
    const both = inboxWith(snapshot({ work_items: [{ ...item, session_ids: [AGENT.sessionId, 'newer-build'] }], sessions: [agentRow, newer] }));
    render(<FactoryAgentTab {...props} inbox={both} receipt={AGENT} />);
    expect(screen.getByText('Build plan').closest('li')).not.toHaveAttribute('aria-current');
  });

  it("lists no Picks step, and shows a stored picks step as the agent's first step", async () => {
    launch.agents.mockResolvedValue([AGENT]);
    const stored = inboxWith(snapshot({ work_items: [{ ...item, agent_step: 'picks' }], sessions: [agentRow] }));
    render(<FactoryAgentTab {...props} inbox={stored} receipt={AGENT} />);
    const row = screen.getByText('Build plan').closest('ol') as HTMLElement;
    expect(within(row).getAllByRole('listitem').map(step => step.textContent)).toEqual(['Build plan', 'Code', 'Sign-off']);
    expect(screen.getByText('Build plan').closest('li')).toHaveAttribute('aria-current', 'step');
  });

  it('opens on Terminal when sent there, shows its work-item position and steps, and replays its terminal', async () => {
    launch.agents.mockResolvedValue([AGENT]);
    const view = render(<FactoryAgentTab {...props} receipt={AGENT} section="terminal" />);
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Build plan').closest('li')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('Agent 2 of 3')).toBeVisible();
    expect(screen.getByText('Manual')).toBeVisible();
    expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    const same = { ...AGENT, setupOutput: 'Set up complete' };
    view.rerender(<FactoryAgentTab {...props} receipt={same} section="terminal" />);
    expect(terminal.mounts).toBe(1);
    expect(await screen.findByText('Set up complete')).toBeInTheDocument();
    /* The panel's floor counts the setup lines' padding, and the lines give
       way inside it, only as its own child (agent-page.css). */
    expect(screen.getByText('Set up complete').closest('.factory-agent__lines')?.parentElement)
      .toHaveClass('factory-agent-tab__terminal-panel');
    view.unmount();
    expect(launch.setVisible.mock.calls).toEqual([[AGENT.sessionId, true], [AGENT.sessionId, false]]);
    expect(launch.endAgent).not.toHaveBeenCalled();
  });

  it("counts an agent outside its kind's flow among the work item's agents, without the sessions started from them", () => {
    const started = sessionOf(AGENT.sessionId, item.id, [1]);
    const debug = { ...agentRow, session_id: 'debug-12', flow_agent: 'debug' as const };
    const inbox = inboxWith(snapshot({ sessions: [agentRow, started, debug],
      work_items: [{ ...item, session_ids: [AGENT.sessionId, started.session_id, debug.session_id] }] }));
    render(<FactoryAgentTab {...props} sessionId="debug-12" inbox={inbox} receipt={{ ...AGENT, sessionId: 'debug-12', flowAgent: 'debug' }} />);
    expect(screen.getByText('Agent 2 of 2')).toBeVisible();
  });

  it("names End agent's confirm by the agent's kind, and keeps its handle where it is mid-turn", async () => {
    const startWork = { ...AGENT, flowAgent: 'start_work', name: 'start-work-12' };
    launch.agents.mockResolvedValue([startWork]);
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot())} receipt={startWork} />);
    await userEvent.click(screen.getByRole('button', { name: 'End agent' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'End Plan?' }));
    expect(dialog.getByText(
      'The work item keeps going. You can start a new Plan from its page. To pause it and resume it later, use Pause instead.',
    )).toBeVisible();
    expect(await dialog.findByText('start-work-12 is mid-turn.')).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'End agent' }));
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, []);
  });

  it("says a coordinator's End leaves its project's work items going, since it has no work item of its own", async () => {
    const coordinator: HostedAgentInfo = { ...AGENT, name: 'coord-general', flowAgent: 'coordinator', workItemId: null };
    launch.agents.mockResolvedValue([coordinator]);
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot())} receipt={coordinator} />);
    await userEvent.click(screen.getByRole('button', { name: 'End agent' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'End Coordinator?' }));
    expect(dialog.getByText('It stops now, without writing a note.')).toBeVisible();
    expect(dialog.getByText(
      'Its project’s work items keep going. You can start a new coordinator from the coordinator’s panel.',
    )).toBeVisible();
    expect(dialog.queryByText(/this work item|The work item/)).toBeNull();
    expect(await dialog.findByText('coord-general is mid-turn.')).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'End agent' }));
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, []);
  });

  it('preserves an exit that arrives during the registry read, and keeps an open End confirm', async () => {
    const late = deferred<HostedAgentInfo[]>();
    launch.agents.mockReturnValue(late.promise);
    render(<FactoryAgentTab {...props} section="terminal" receipt={AGENT} />);
    await userEvent.click(screen.getByRole('button', { name: 'End agent' }));
    act(() => { for (const exit of launch.exited) exit(AGENT.sessionId, 7); });
    await act(async () => { late.resolve([AGENT]); await late.promise; });
    expect(screen.getByText('Exited with code 7')).toBeVisible();
    const dialog = within(screen.getByRole('dialog'));
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
  });

  it('reapplies an explicit Terminal open after a local section switch', async () => {
    const view = render(<FactoryAgentTab {...props} inbox={codexTab} section="terminal" navigation={{}} receipt={AGENT} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Messages' }));
    expect(screen.getByRole('tab', { name: 'Messages' })).toHaveAttribute('aria-selected', 'true');
    view.rerender(<FactoryAgentTab {...props} inbox={codexTab} section="terminal" navigation={{}} receipt={AGENT} />);
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
  });

  it('supports separate readers of the same agent without marking it hidden when one leaves', async () => {
    const first = render(<FactoryAgentTab {...props} receipt={AGENT} />);
    const second = render(<FactoryAgentTab {...props} receipt={AGENT} />);
    await waitFor(() => expect(launch.setVisible.mock.calls).toEqual([[AGENT.sessionId, true]]));
    first.unmount();
    expect(launch.setVisible.mock.calls).toHaveLength(1);
    second.unmount();
    expect(launch.setVisible).toHaveBeenLastCalledWith(AGENT.sessionId, false);
  });

  it('does not replace the new agent with an earlier lookup that answers late', async () => {
    const late = deferred<HostedAgentInfo[]>();
    launch.agents.mockReturnValueOnce(late.promise).mockResolvedValue([OTHER]);
    const view = render(<FactoryAgentTab {...props} section="terminal" />);
    view.rerender(<FactoryAgentTab {...props} sessionId={OTHER.sessionId} section="terminal" receipt={OTHER} />);
    expect(await screen.findByTestId('terminal')).toHaveTextContent(OTHER.sessionId);
    await act(async () => { late.resolve([AGENT]); await late.promise; });
    expect(screen.getByTestId('terminal')).toHaveTextContent(OTHER.sessionId);
  });

  it('distinguishes a fresh snapshot missing the session from an inaccessible store and retries', async () => {
    const unavailable = inboxWith(null, true);
    launch.agents.mockRejectedValueOnce(Error('offline')).mockResolvedValue([]);
    const report = vi.fn();
    const view = render(<FactoryAgentTab {...props} inbox={unavailable} onOutcome={report} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(unavailable.load.retry).toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith('error', undefined);
    expect(report).not.toHaveBeenCalledWith('missing', undefined);
    view.rerender(<FactoryAgentTab {...props} inbox={inboxWith(snapshot())} onOutcome={report} />);
    await waitFor(() => expect(report).toHaveBeenCalledWith('missing', undefined));
  });

  /* Desktop main's registry lists every Claude Code and Codex tab agent
     whose process runs, and never an Anton agent, which runs in the sidecar. */
  it.each([['claude_code', true], ['codex_tab', true], ['anton', false]] as const)(
    'with a %s receipt the registry doesn’t list and no row yet, says it can’t open the agent: %s',
    async (harness, missing) => {
      launch.agents.mockResolvedValue([]);
      const report = vi.fn();
      const receipt = harness === 'anton'
        ? { harness, sessionId: AGENT.sessionId, workItemId: item.id, flowAgent: 'build', name: AGENT.name }
        : { ...AGENT, harness };
      render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item] }))} onOutcome={report} receipt={receipt} />);
      if (missing) {
        expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t open this agent.');
        expect(report).toHaveBeenCalledWith('missing', undefined);
        expect(screen.queryByRole('tab')).toBeNull();
      } else {
        expect(await screen.findByTestId('anton-chat')).toBeVisible();
        expect(report).toHaveBeenCalledWith('ready', 'Build');
        expect(report).not.toHaveBeenCalledWith('missing', undefined);
      }
    },
  );

  it("shows an engine agent's deleted records in its Chat while the window's snapshot says so", async () => {
    launch.agents.mockResolvedValue([]);
    const deleted = (records_deleted: boolean) => inboxWith(snapshot({ work_items: [item],
      sessions: [{ ...agentRow, harness: 'codex_engine', group: 'stopped', state: 'stopped', records_deleted }] }));
    const view = render(<FactoryAgentTab {...props} inbox={deleted(true)} />);
    expect(await screen.findByTestId('records-deleted')).toBeVisible();
    expect(screen.queryByTestId('chat')).toBeNull();
    /* Code refuses an engine agent's turn while the flag is set, so only a
       new launch clears it, and the chat comes back. */
    view.rerender(<FactoryAgentTab {...props} inbox={deleted(false)} />);
    expect(screen.getByTestId('chat')).toHaveTextContent(agentRow.name);
    expect(screen.queryByTestId('records-deleted')).toBeNull();
  });

  /* When a start applies the records marker of a store no process serves
     again, a quarantine bucket or the store of an organization the person
     left, that store's engine agent loses its Code task whatever its state,
     so if that store is ever served after all, it shows the agent still
     running with its records deleted. */
  it("shows a running engine agent's deleted records in its Chat in place of the chat, and still offers End agent", async () => {
    launch.agents.mockResolvedValue([]);
    const inbox = inboxWith(snapshot({ work_items: [item],
      sessions: [{ ...agentRow, harness: 'codex_engine', group: 'working', state: 'working', records_deleted: true }] }));
    render(<FactoryAgentTab {...props} inbox={inbox} />);
    expect(await screen.findByTestId('records-deleted')).toBeVisible();
    expect(screen.queryByTestId('chat')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('tab', { name: 'Terminal' })).toBeNull();
    expect(screen.getByText('Working')).toBeVisible();
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
  });

  /* A Terminal drawn again from desktop main's buffer at another size loses
     lines (ENG-5311), so a switch away and back keeps the one it drew. */
  it.each([
    ['a Codex tab', 'codex_tab'],
    ['a hosted Claude Code agent', 'claude_code'],
  ] as const)("keeps %s's Terminal it drew across a section switch, another workspace tab and another mode", async (_, harness) => {
    const receipt = { ...AGENT, harness };
    const inbox = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness }] }));
    const view = render(<FactoryAgentTab {...props} inbox={inbox} section="terminal" receipt={receipt} />);
    expect(await screen.findByTestId('terminal')).toBeVisible();
    await userEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(screen.getByTestId('terminal')).not.toBeVisible();
    expect(screen.getByTestId('hosted-chat')).toHaveAttribute('data-harness', harness);
    await userEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(screen.getByTestId('terminal')).toBeVisible();
    view.rerender(<FactoryAgentTab {...props} inbox={inbox} section="terminal" receipt={receipt} active={false} />);
    view.rerender(<FactoryAgentTab {...props} inbox={inbox} section="terminal" receipt={receipt} />);
    expect(await screen.findByTestId('terminal')).toBeVisible();
    expect(terminal.mounts).toBe(1);
  });

  it("opens a Codex tab agent on its Chat, with Terminal, Messages and History after it", async () => {
    render(<FactoryAgentTab {...props} inbox={codexTab} receipt={{ ...AGENT, harness: 'codex_tab' }} />);
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Chat', 'Terminal', 'Messages', 'History']);
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('hosted-chat').dataset).toMatchObject({ harness: 'codex_tab', active: 'true' });
    expect(screen.queryByText(/not on this build yet/)).toBeNull();
  });

  it('mounts an ended agent\'s Terminal again once a records delete cleared its output', async () => {
    const ended = { ...AGENT, running: false, exitCode: 0 };
    launch.agents.mockResolvedValue([ended]);
    const rows = (records_deleted: boolean) => inboxWith(snapshot({ work_items: [item],
      sessions: [{ ...agentRow, harness: 'claude_code', group: 'stopped', state: 'stopped', records_deleted }] }));
    const view = render(<FactoryAgentTab {...props} inbox={rows(false)} section="terminal" receipt={ended} />);
    expect(await screen.findByTestId('terminal')).toBeVisible();
    view.rerender(<FactoryAgentTab {...props} inbox={rows(true)} section="terminal" receipt={ended} />);
    await waitFor(() => expect(terminal.mounts).toBe(2));
  });

  it("keeps a hosted Claude Code agent's Terminal when its row says its records were deleted", async () => {
    const inbox = inboxWith(snapshot({ work_items: [item],
      sessions: [{ ...agentRow, harness: 'claude_code', group: 'stopped', state: 'stopped', records_deleted: true }] }));
    render(<FactoryAgentTab {...props} inbox={inbox} section="terminal" />);
    expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    expect(screen.queryByTestId('records-deleted')).toBeNull();
  });

  it.each(['codex_engine', 'anton'] as const)('opens a %s agent with Chat and Messages and no Terminal', async harness => {
    launch.agents.mockResolvedValue([]);
    const row = { ...agentRow, harness };
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [row] }))} />);
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByRole('tab').map(tab => tab.textContent?.replace(/\d+\+?$/, ''))).toEqual(['Chat', 'Messages', 'History']);
    expect(screen.queryByRole('tab', { name: 'Terminal' })).toBeNull();
    const chat = await screen.findByTestId(harness === 'codex_engine' ? 'chat' : 'anton-chat');
    expect(chat).toHaveTextContent(row.name);
    if (harness === 'anton') expect(chat).toHaveAttribute('data-conversation', row.session_id);
    /* The harness label has its own class, not the position's. */
    expect(document.querySelector('.factory-agent-tab__harness')?.textContent ?? null).toBe(harness === 'anton' ? 'Anton' : null);
    /* An Anton tab says why it has no Terminal, under its title row and above its tabs. */
    const note = screen.queryByText('Anton runs inside Cowork’s service, so this tab has Chat and Messages, and no Terminal.');
    if (harness === 'anton') {
      expect(note).toHaveClass('factory-agent-tab__note');
      expect(document.querySelector('.factory-agent-tab__header')!.nextElementSibling).toBe(note);
      expect(note!.compareDocumentPosition(screen.getByRole('tablist')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } else {
      expect(note).toBeNull();
    }
  });
});

describe("an Anton agent's tab", () => {
  /* As cowork-server's anton_stream adapter opens a question on the
     agent's chat, whose conversation is the agent's session. */
  const antonQuestion = ask('anton-1', {
    kind: 'question', source: 'anton_stream', harness: 'anton', session_id: AGENT.sessionId, work_item_id: item.id,
    conversation_id: AGENT.sessionId, question_id: 'ask:1', summary: 'Which database?', expiry_effect: 'model_told',
    questions: [{ text: 'Which database?', multi_select: false, is_other: false, options: [
      { label: 'Postgres', description: null, value: 'pg' }, { label: 'MySQL', description: null, value: 'my' }] }],
  });

  it.each([
    ['stopped', 'stopped', false], ['stopped', 'failed', false], ['stopped', 'interrupted', false], ['ended', 'done', true],
  ] as const)('opens %s/%s with the conversation’s correct end state', async (group, state, ended) => {
    launch.agents.mockResolvedValue([]);
    const row = { ...agentRow, harness: 'anton' as const, group, state };
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [row] }))} />);
    const chat = await screen.findByTestId('anton-chat');
    expect(chat).toHaveAttribute('data-ended', String(ended));
    expect(chat).toHaveAttribute('data-stopped', String(group === 'stopped'));
  });

  it('shows its own Anton asks above its conversation, and answers them with no Inbox source', async () => {
    launch.agents.mockResolvedValue([]);
    const asks = [
      antonQuestion,
      { ...antonQuestion, ask_id: 'other-agent', session_id: OTHER.sessionId, conversation_id: OTHER.sessionId, summary: 'Other agent' },
      { ...antonQuestion, ask_id: 'mcp-question', source: 'mcp' as const, harness: 'claude_code' as const, summary: 'Not Anton' },
    ];
    const answer = vi.fn().mockResolvedValue(undefined);
    const inbox = { ...inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'anton' }] })), asks, answer };
    render(<FactoryAgentTab {...props} inbox={inbox} />);
    const heading = screen.getByRole('heading', { name: 'Anton asks: Which database?' });
    const chat = screen.getByTestId('anton-chat');
    expect(chat).toHaveAttribute('data-projected-questions', 'ask:1');
    expect(heading.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/Other agent/)).toBeNull();
    expect(screen.queryByText(/Not Anton/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Postgres' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('anton-1', { answers: [{ index: 0, values: ['pg'], text: null }] });
  });

  it('shows the Linear ticket card in Anton’s tab and submits its draft through the Factory answer route', async () => {
    launch.agents.mockResolvedValue([]);
    const ticket = ask('linear', { kind: 'reaches_people', source: 'mcp', harness: 'anton', session_id: AGENT.sessionId,
      work_item_id: item.id, project_id: item.project_id, answerable_in: ['inbox'],
      linear_write: { kind: 'ticket', team: 'ENG', priority: 1, title: 'Retry', description: 'Three attempts' } });
    const answer = vi.fn();
    const inbox = { ...inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'anton' }] })), asks: [ticket], answer };
    render(<FactoryAgentTab {...props} inbox={inbox} />);
    await userEvent.click(screen.getByRole('button', { name: 'Create the ticket' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('linear', { decision: 'allow_once', title: 'Retry', description: 'Three attempts' });
    expect(screen.getByTestId('anton-chat')).toHaveAttribute('data-projected-questions', '');
  });

  it('moves the question it answered to History, as answered in the chat, once the sidecar closes it as answered in the tab', async () => {
    launch.agents.mockResolvedValue([]);
    const inbox = (asks: FactoryAsk[]) => ({ ...inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'anton' }] })), asks });
    const view = render(<FactoryAgentTab {...props} inbox={inbox([{ ...antonQuestion, sent_at: '2026-12-01T10:00:00Z' }])} />);
    expect(screen.getByRole('button', { name: /· Sent$/ })).toBeVisible();
    /* The tab sends no source, so the sidecar's ask.answered says answered_in "tab". */
    view.rerender(<FactoryAgentTab {...props} inbox={inbox([{ ...antonQuestion, state: 'answered_in_tab', closed_at: '2026-12-01T10:00:01Z' }])} />);
    expect(screen.queryByRole('button', { name: /· Sent$/ })).toBeNull();
    expect(screen.getByTestId('anton-chat')).toHaveAttribute('data-projected-questions', '');
    await userEvent.click(screen.getByRole('tab', { name: /^History/ }));
    expect(within(screen.getByRole('region', { name: /^Your answers to / })).getByRole('listitem'))
      .toHaveTextContent('Answered in the agent’s chat');
    expect(screen.queryByText(/Agent reports it moved on/)).toBeNull();
  });

  it('shows the estimate on its Anton plan approval and leaves ordinary questions on the same item unlabeled', () => {
    launch.agents.mockResolvedValue([]);
    const approval = { ...antonQuestion, ask_id: 'plan', question_id: 'ask:plan', summary: 'Approve the plan?',
      questions: [{ text: 'Approve the plan?', multi_select: false, is_other: false,
        options: [{ label: 'Approve', value: 'approve_plan', description: null }] }] };
    const inbox = (estimate: string) => ({
      ...inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'anton' }] })),
      asks: [antonQuestion, { ...approval, estimate_text: estimate }],
    });
    const view = render(<FactoryAgentTab {...props} inbox={inbox('2 to 4 h')} />);
    const card = (prompt: string) => screen.getByRole('heading', { name: 'Anton asks: ' + prompt }).closest('article')!;
    expect(within(card(approval.summary)).getByText('Estimate: 2 to 4 h')).toBeVisible();
    view.rerender(<FactoryAgentTab {...props} inbox={inbox('3 to 6 h')} />);
    expect(within(card(approval.summary)).getByText('Estimate: 3 to 6 h')).toBeVisible();
    expect(within(card(approval.summary)).queryByText('Estimate: 2 to 4 h')).toBeNull();
    expect(within(card(antonQuestion.summary)).queryByText(/^Estimate:/)).toBeNull();
  });

  it('ends from its header behind the same confirm body every harness shows', async () => {
    launch.agents.mockResolvedValue([]);
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'anton' }] }))} />);
    await userEvent.click(screen.getByRole('button', { name: 'End agent' }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(
      /^The work item keeps going\. You can start a new .+ from its page\. To pause it and resume it later, use Pause instead\.$/,
    )).toBeVisible();
  });

  it("shows another harness's agent no Anton ask that names its session", () => {
    launch.agents.mockResolvedValue([]);
    const inbox = { ...inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'codex_tab' }] })), asks: [antonQuestion] };
    render(<FactoryAgentTab {...props} inbox={inbox} />);
    expect(screen.queryByRole('heading', { name: 'Anton asks: Which database?' })).toBeNull();
  });
});

describe('an agent whose process exited', () => {
  const exit = (sessionId: string, code: number | null, resumable?: boolean) => act(() => {
    for (const listener of launch.exited) listener(sessionId, code, resumable);
  });
  const open = (agent: HostedAgentInfo) => act(() => { for (const listener of launch.opened) listener(agent); });
  /* The tab with the registry holding `agent`, after its read settled. */
  async function shown(agent: HostedAgentInfo = AGENT, inbox = loaded) {
    launch.agents.mockResolvedValue([agent]);
    const view = render(<FactoryAgentTab {...props} sessionId={agent.sessionId} inbox={inbox} section="terminal" receipt={agent} />);
    await act(async () => {});
    expect(screen.getByTestId('terminal')).toBeVisible();
    return view;
  }

  it('shows the exit code once the agent exits, and drops End agent after an exit Cowork asked for', async () => {
    await shown();
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
    exit(AGENT.sessionId, 0, false);
    expect(screen.getByText('Exited with code 0')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('keeps End agent and offers Resume after an exit Cowork did not ask for, and an older shell offers neither', async () => {
    const view = await shown();
    exit(AGENT.sessionId, 137, true);
    expect(screen.getByText('Exited with code 137')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
    view.unmount();

    await shown(OTHER);
    exit(OTHER.sessionId, 137);
    expect(screen.getByText('Exited with code 137')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
  });

  it('offers End agent while the agent runs, and after an exit Cowork did not ask for, but not after an exit it asked for', async () => {
    const cases: [HostedAgentInfo, boolean][] = [
      [AGENT, true],
      [{ ...AGENT, running: false, exitCode: 0 }, false],
      [{ ...AGENT, running: false }, false],
      [{ ...AGENT, running: false, exitCode: 137, resumable: false }, false],
      [{ ...AGENT, running: false, exitCode: 137, resumable: true }, true],
    ];
    for (const [agent, offered] of cases) {
      const view = await shown(agent);
      if (offered) expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
      else expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
      view.unmount();
    }
  });

  it('shows Resume only after an exit Cowork did not ask for, before End agent, and keeps the exit code', async () => {
    let view = await shown({ ...AGENT, resumable: true });
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    view.unmount();
    view = await shown({ ...AGENT, running: false, exitCode: 0 });
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    view.unmount();
    await shown({ ...AGENT, running: false, exitCode: 137, resumable: true });
    const resume = screen.getByRole('button', { name: 'Resume' });
    expect(resume).toBeEnabled();
    expect(resume.nextElementSibling).toBe(screen.getByRole('button', { name: 'End agent' }));
    expect(screen.getByText('Exited with code 137')).toBeVisible();
  });

  it('reads Stopped with the exit code beside it, whether Cowork asked for the exit or not', async () => {
    const view = await shown({ ...AGENT, running: false, exitCode: 137, resumable: true });
    expect(screen.getByText('Exited with code 137').previousElementSibling).toHaveTextContent(/^Stopped$/);
    view.unmount();
    await shown({ ...AGENT, running: false, exitCode: 0, resumable: false });
    expect(screen.getByText('Exited with code 0').previousElementSibling).toHaveTextContent(/^Stopped$/);
  });

  it.each<[string, Partial<InboxAgent>, string]>([
    ['Paused once its agent wrote its note', { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note' }, 'Paused'],
    ['Paused though the agent left an ask', { group: 'needs_you', state: 'stopped', line_code: 'stopped_wrote_note' }, 'Paused'],
    ['Stopped with no note', { group: 'stopped', state: 'stopped', line_code: 'stopped_no_note' }, 'Stopped'],
    ['Stopped, not Pausing, while the row still says the pause runs', { group: 'working', state: 'stopping', line_code: 'stopping_wrap_up' }, 'Stopped'],
  ])('reads %s', async (_name, fields, word) => {
    const row = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, ...fields }] }));
    await shown({ ...AGENT, running: false, exitCode: 0, resumable: false }, row);
    const state = screen.getByText('Exited with code 0').previousElementSibling as HTMLElement;
    expect(state).toHaveTextContent(new RegExp(`^${word}$`));
    expect(state.querySelector('.factory-dot--pause') !== null).toBe(word === 'Paused');
  });

  it("draws the pause mark in the dot's place while a running agent pauses", async () => {
    const row = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, group: 'working', state: 'stopping', line_code: 'stopping_wrap_up' }] }));
    await shown(AGENT, row);
    const word = screen.getByText('Pausing');
    expect(word.querySelector('.factory-dot--pause')).toHaveAttribute('data-state', 'pausing');
  });

  it('offers neither Resume nor End agent once the agent was ended', async () => {
    const ended = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, group: 'ended', state: 'done' }] }));
    await shown({ ...AGENT, running: false, exitCode: 137, resumable: true }, ended);
    expect(screen.getByText('Exited with code 137')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
  });

  /* A records delete that took the closed launch a Resume relaunches drops
     the row's `resume` action, and the sidecar refuses every Resume. The
     agent still holds its worktree, which only End agent releases. */
  it("offers End agent and no Resume once a records delete took the agent's closed launch", async () => {
    const deleted = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'claude_code',
      group: 'stopped', state: 'failed', action_code: null, records_deleted: true }] }));
    await shown({ ...AGENT, running: false, exitCode: 137, resumable: true }, deleted);
    expect(screen.getByText('Exited with code 137')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
    expect(launch.resumeAgent).not.toHaveBeenCalled();
  });

  /* A delete while the process still ran keeps its launch, so the row keeps
     `resume` and a Resume after the exit relaunches the kept conversation. */
  it('still offers Resume after an exit when the records delete kept the open launch', async () => {
    const kept = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'claude_code',
      group: 'stopped', state: 'failed', action_code: 'resume', records_deleted: true }] }));
    await shown({ ...AGENT, running: false, exitCode: 137, resumable: true }, kept);
    expect(screen.getByText('Exited with code 137')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(launch.resumeAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId);
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
  });

  it('drops Resume and End agent once End agent ends an agent that exited alone, before the snapshot catches up', async () => {
    const stoppedRow = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, group: 'stopped', state: 'stopped' }] }));
    await shown({ ...AGENT, running: false, exitCode: 137, resumable: true }, stoppedRow);
    await userEvent.click(screen.getByRole('button', { name: 'End agent' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'End Build?' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'End agent' })).toBeEnabled());
    launch.agents.mockResolvedValue([{ ...AGENT, running: false, exitCode: 137, resumable: false }]);
    await userEvent.click(dialog.getByRole('button', { name: 'End agent' }));

    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, []);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Exited with code 137')).toBeVisible();
  });

  it('keeps an exit Cowork did not ask for that arrives during the registry read', async () => {
    const late = deferred<HostedAgentInfo[]>();
    launch.agents.mockReturnValue(late.promise);
    render(<FactoryAgentTab {...props} section="terminal" receipt={AGENT} />);
    exit(AGENT.sessionId, 137, true);
    await act(async () => { late.resolve([AGENT]); await late.promise; });
    expect(screen.getByText('Exited with code 137')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Resume' })).toBeVisible();
  });

  it.each(['skill_missing', 'skill_cycle'] as const)('shows the legacy Resume %s and opens the Skills library', async reason => {
    const slug = reason === 'skill_missing' ? 'missing-helper' : 'build';
    const chain = ['build', 'helper', slug];
    launch.resumeAgent.mockResolvedValueOnce({ ok: false, reason, slug, chain });
    await shown({ ...AGENT, launchSeq: 41, running: false, exitCode: 137, resumable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    const card = within(await screen.findByRole('alert'));
    expect(card.getByText(reason === 'skill_missing' ? /A required skill is missing: missing-helper/ : /build → helper → build/)).toBeVisible();
    await userEvent.click(card.getByRole('button', { name: 'Open the Skills library' }));
    expect(openSkillsLibrary).toHaveBeenCalled();
  });

  it("resumes in the same tab, and the new launch's open replays its Terminal in place", async () => {
    const first = { ...AGENT, launchSeq: 41 };
    const view = await shown(first);
    exit(AGENT.sessionId, 137, true);
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(launch.resumeAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId);
    expect(terminal.mounts).toBe(1);

    open({ ...AGENT, launchSeq: 42 });
    expect(terminal.mounts).toBe(2);
    expect(screen.getByRole('status')).toHaveTextContent('Working');
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(view.container.querySelectorAll('.factory-agent')).toHaveLength(1);
    expect(launch.setVisible.mock.calls).toEqual([[AGENT.sessionId, true]]);
  });

  it('resumes the agent once, stays off until the new launch shows, and lets a later exit resume again', async () => {
    await shown({ ...AGENT, launchSeq: 41, running: false, exitCode: 137, resumable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(launch.resumeAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeDisabled();
    expect(screen.queryByRole('alert')).toBeNull();

    open({ ...AGENT, launchSeq: 42 });
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Working');
    exit(AGENT.sessionId, 137, true);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();
  });

  /* Main's order: the new launch's open reaches the tab before Resume's ok
     answer, which waits for the row's write. */
  it("keeps the next Resume on when Resume's ok answer lands after the new launch opened", async () => {
    const answer = deferred<ResumeResult>();
    launch.resumeAgent.mockReturnValueOnce(answer.promise);
    await shown({ ...AGENT, launchSeq: 41, running: false, exitCode: 137, resumable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));

    open({ ...AGENT, launchSeq: 42 });
    await act(async () => { answer.resolve({ ok: true }); await answer.promise; });
    exit(AGENT.sessionId, 137, true);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('turns Resume off while the relaunch is pending, and leaves a short line when it is refused', async () => {
    let answer!: (result: ResumeResult) => void;
    launch.resumeAgent.mockImplementationOnce(() => new Promise(done => { answer = done; }));
    await shown({ ...AGENT, launchSeq: 41, running: false, exitCode: 137, resumable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(screen.getByRole('button', { name: 'Resume' })).toBeDisabled();
    await act(async () => answer({ ok: false, reason: 'not_resumable' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t resume this agent.');
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();

    launch.resumeAgent.mockRejectedValueOnce(new Error('IPC closed'));
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(launch.resumeAgent).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t resume this agent.');
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();
  });

  it('names the extra folder that kept a Resume from starting the agent', async () => {
    launch.resumeAgent.mockResolvedValueOnce({ ok: false, reason: 'extra_folder_unavailable', folder: '/Volumes/Team/notes' });
    await shown({ ...AGENT, launchSeq: 41, running: false, exitCode: 137, resumable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t resume: /Volumes/Team/notes is missing or can’t be used. Put it back or take it off the list in Project settings.');

    launch.resumeAgent.mockResolvedValueOnce({ ok: false, reason: 'extra_folder_unavailable', folder: null });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t resume this agent.');
  });

  it("names both folders when a Library folder holds the tab's agent config folder, and keeps Resume on", async () => {
    launch.resumeAgent.mockResolvedValueOnce({ ok: false, reason: 'library_folder_overlaps_config', overlap: NOTES_OVERLAP });
    await shown({ ...AGENT, launchSeq: 41, running: false, exitCode: 137, resumable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(NOTES_OVERLAP_LINE);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled();
  });

  it('names the skill, or the team skill sources, that kept a Resume from starting the agent, and where to fix it', async () => {
    const refusals: readonly (readonly [ResumeResult, string])[] = [
      [{ ok: false, reason: 'skill_unavailable', skill: { name: 'kickoff-ticket', layer: 'yours' } },
        'Couldn’t resume: kickoff-ticket, a skill in your Skills library, is over 8 MB or can’t be read. Fix it or turn it off in the Skills library, then resume.'],
      [{ ok: false, reason: 'skill_unavailable', skill: { name: 'kickoff-ticket', layer: 'team', source: 'Équipe plateforme' } },
        'Couldn’t resume: kickoff-ticket, a skill from the team skill source Équipe plateforme, is over 8 MB or can’t be read.'
          + ' Fix it in that source, or take it off this project in Code’s Skills Library, then resume.'],
      [{ ok: false, reason: 'skill_unavailable', skill: { name: 'start-work', layer: 'managed' } },
        'Couldn’t resume: start-work, one of your organization’s managed skills, is over 8 MB or can’t be read,'
          + ' or the managed skills folder can’t be read. Ask your administrator to fix it, or turn the skill off for yourself in the Skills library, then resume.'],
      [{ ok: false, reason: 'skill_unavailable', skill: null },
        'Couldn’t resume: a skill this agent uses from your Skills library, a team skill source in Code’s Skills Library, or your organization’s'
          + ' managed skills is over 8 MB or can’t be read. Fix or turn off that skill, then resume.'],
      [{ ok: false, reason: 'team_sources_unreadable' },
        'Couldn’t resume: Cowork can’t read the list of team skill sources. Open Code’s Skills Library to check them, then resume.'],
    ];
    await shown({ ...AGENT, launchSeq: 41, running: false, exitCode: 137, resumable: true });
    for (const [result, line] of refusals) {
      launch.resumeAgent.mockResolvedValueOnce(result);
      await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
      await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(line));
    }
  });

  it('says to reopen Cowork when a sidecar older than this app answered the Resume, and only then', async () => {
    launch.resumeAgent.mockResolvedValueOnce({ ok: false, reason: 'relaunch_unanswered_version_mismatch' });
    await shown({ ...AGENT, launchSeq: 41, running: false, exitCode: 137, resumable: true });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Cowork’s service is older than this app. Quit Cowork and open it again to update it, then start the agent again.');

    launch.resumeAgent.mockResolvedValueOnce({ ok: false, reason: 'relaunch_unanswered_unreadable' });
    await userEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t resume this agent.'));
  });
});

describe('a restored agent tab', () => {
  const output = (sessionId: string) => act(() => {
    for (const listener of [...launch.data]) listener(sessionId, { seq: 1, data: 'Claude Code' });
  });

  it("reads the registry again when a restore's relaunch starts writing, since a restore announces nothing", async () => {
    launch.agents.mockResolvedValue([]);
    render(<FactoryAgentTab {...props} section="terminal" />);
    expect(await screen.findByText('This agent’s Terminal is unavailable.')).toBeVisible();
    expect(launch.agents).toHaveBeenCalledTimes(1);

    output(OTHER.sessionId);
    expect(launch.agents).toHaveBeenCalledTimes(1);
    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 2 }]);
    output(AGENT.sessionId);
    output(AGENT.sessionId);
    expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    expect(screen.queryByText('This agent’s Terminal is unavailable.')).toBeNull();
    expect(launch.agents).toHaveBeenCalledTimes(2);
    expect(launch.opened.size).toBe(1);

    output(AGENT.sessionId);
    expect(launch.agents).toHaveBeenCalledTimes(2);
    expect(launch.data.size).toBe(0);
  });

  it("reads the registry again when main says a restore's row is confirmed, before any output", async () => {
    const relaunched = (sessionId: string) => act(() => {
      for (const listener of [...launch.relaunched]) listener(sessionId);
    });
    launch.agents.mockResolvedValue([]);
    render(<FactoryAgentTab {...props} section="terminal" />);
    expect(await screen.findByText('This agent’s Terminal is unavailable.')).toBeVisible();
    expect(launch.agents).toHaveBeenCalledTimes(1);

    relaunched(OTHER.sessionId);
    expect(launch.agents).toHaveBeenCalledTimes(1);
    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 2 }]);
    relaunched(AGENT.sessionId);
    expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    expect(screen.queryByText('This agent’s Terminal is unavailable.')).toBeNull();
    expect(launch.agents).toHaveBeenCalledTimes(2);
    /* The restore's listeners left. The one that stays is the running tab's,
       for a change to what its page shows. */
    expect(launch.relaunched.size).toBe(1);
    expect(launch.data.size).toBe(0);
  });

  it('hears a silent retry after a failed restore leaves the same page without a tab', async () => {
    const relaunched = async () => {
      await act(async () => { for (const listener of [...launch.relaunched]) listener(AGENT.sessionId); });
    };
    launch.agents.mockResolvedValue([]);
    const view = render(<FactoryAgentTab {...props} section="terminal" />);
    expect(await screen.findByText('This agent’s Terminal is unavailable.')).toBeVisible();
    await relaunched();
    expect(launch.agents).toHaveBeenCalledTimes(2);
    expect(launch.data.size).toBe(0);
    expect(screen.queryByTestId('terminal')).toBeNull();

    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 3 }]);
    await relaunched();
    expect(screen.getByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    view.unmount();
    expect(launch.relaunched.size).toBe(0);
  });

  it('replaces an exited launch the tab still shows with the restored one', async () => {
    const stopped = { ...AGENT, launchSeq: 1, running: false, exitCode: 129 };
    launch.agents.mockResolvedValue([stopped]);
    render(<FactoryAgentTab {...props} section="terminal" receipt={stopped} />);
    await act(async () => {});
    expect(screen.getByRole('status')).toHaveTextContent('Exited with code 129');
    expect(terminal.mounts).toBe(1);

    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 2 }]);
    output(AGENT.sessionId);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Working'));
    /* The status line can read Working a render before the restored launch's Terminal mounts. */
    await waitFor(() => expect(terminal.mounts).toBe(2));
  });
});

describe("a hosted Claude Code agent's page", () => {
  /* A permission ask from this agent, as the store's snapshot lists it. */
  const permission = (askId: string, command: string, fields: Parameters<typeof ask>[1] = {}) => ask(askId, {
    session_id: AGENT.sessionId, agent_name: 'build-12', work_item_id: AGENT.workItemId, harness: 'claude_code', storeEpoch: 1,
    grant: { type: 'command', command, arguments: [], patch: null, withheld: null, program: null, choices: [], paths: [], hosts: [] }, ...fields,
  });
  /* An open ask's row, found by the command in its line. */
  const card = async (command: string) => screen.findByRole('group', { name: new RegExp(command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) });

  it('keeps the embedded Terminal across section and visibility changes', async () => {
    const view = render(<FactoryAgentTab {...props} receipt={AGENT} terminalAlone section="messages" />);
    const pane = await screen.findByTestId('terminal');
    expect(pane).toBeVisible();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByRole('heading', { name: /Messages between/ })).toBeNull();
    view.rerender(<FactoryAgentTab {...props} receipt={AGENT} terminalAlone section="chat" active={false} />);
    view.rerender(<FactoryAgentTab {...props} receipt={AGENT} terminalAlone section="chat" />);
    expect(screen.getByTestId('terminal')).toBe(pane);
    expect(pane).toBeVisible();
    expect(terminal.mounts).toBe(1);
  });

  it('shows Chat first, then Terminal, Messages and History, and opens on Chat unless the link points at another section', async () => {
    for (const section of [undefined, 'chat', 'messages'] as const) {
      const view = render(<FactoryAgentTab {...props} receipt={AGENT} section={section} />);
      expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Chat', 'Terminal', 'Messages', 'History']);
      const selected = section === 'messages' ? 'Messages' : 'Chat';
      await waitFor(() => expect(screen.getByRole('tab', { name: selected })).toHaveAttribute('aria-selected', 'true'));
      const chat = screen.getByTestId('hosted-chat');
      if (selected === 'Chat') expect(chat).toBeVisible();
      else expect(await screen.findByRole('heading', { name: /Messages between/ })).toBeVisible();
      expect(chat.dataset).toMatchObject({
        session: AGENT.sessionId, harness: 'claude_code', agent: 'Build', watch: 'full', recordsDeleted: 'false', store: '1:40', active: String(selected === 'Chat'),
      });
      expect(screen.queryByText(/not on this build yet/)).toBeNull();
      view.unmount();
    }
    render(<FactoryAgentTab {...props} receipt={AGENT} section="terminal" />);
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('terminal')).toHaveTextContent(AGENT.sessionId);
    /* The Chat stays mounted behind the Terminal, and stops following its events. */
    expect(screen.getByTestId('hosted-chat')).toHaveAttribute('data-active', 'false');
  });

  it("shows Chat, Terminal, Messages and History from a receipt before its row loads, since only Claude Code launched receipts with no harness", async () => {
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot())} receipt={AGENT} />);
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Chat', 'Terminal', 'Messages', 'History']);
    /* With no row, whether its records were deleted is unknown. */
    expect(screen.getByTestId('hosted-chat').dataset).toMatchObject({ harness: 'claude_code', watch: 'null', watchCause: 'null', recordsDeleted: 'null', store: '1:40' });
  });

  it('shows only its Terminal on a page that asks for the terminal alone, with no tabs and no Chat reading events', async () => {
    render(<FactoryAgentTab {...props} receipt={AGENT} terminalAlone section="chat" />);
    expect(await screen.findByTestId('terminal')).toBeVisible();
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.queryByTestId('hosted-chat')).toBeNull();
  });

  it("passes the row's watch level, its cause and records-deleted flag to its Chat, and follows only while the Chat shows", async () => {
    const row = { ...agentRow, watch_level: 'agent_list', watch_cause: 'no_hooks' as const, records_deleted: true };
    const view = render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [row] }))} receipt={AGENT} />);
    expect(screen.getByTestId('hosted-chat').dataset).toMatchObject({ watch: 'agent_list', watchCause: 'no_hooks', recordsDeleted: 'true', active: 'true' });
    view.rerender(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [row] }))} receipt={AGENT} active={false} />);
    expect(screen.getByTestId('hosted-chat')).toHaveAttribute('data-active', 'false');
  });

  it.each([
    ['waiting_on_trust', 'Answer the trust prompt in its terminal'],
    ['waiting_on_approval', 'Approve your organization’s managed settings in its terminal'],
  ] as const)('opens on Chat for an agent at %s, which shows the row’s line, and whose Open Terminal selects the Terminal', async (lineCode, line) => {
    const row = { ...agentRow, state: lineCode, group: 'needs_you' as const, line_code: lineCode, watch_level: 'agent_list' };
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [row] }))} receipt={AGENT} />);
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    const chat = screen.getByTestId('hosted-chat');
    expect(within(chat).getByText(line)).toBeVisible();
    await userEvent.click(within(chat).getByRole('button', { name: 'Open the Terminal from a Chat note' }));
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('terminal')).toBeVisible();
  });

  it("names the folder a Claude Code agent waits to trust to its Chat, with Answer's folder while the Project's question answers one", () => {
    const folder = {
      kind: 'repository', target: 'res_anton', name: 'mindsdb/anton', folder: '/Users/me/wt/anton', library: false, working: true, answerable: true,
    } as const;
    const waiting = (trust_folder: ClaudeTrustWaitFolder, answerable_any = trust_folder.answerable) => ({
      ...agentRow, state: 'waiting_on_trust' as const, group: 'needs_you' as const, line_code: 'waiting_on_trust' as const, watch_level: 'agent_list',
      line_args: { ...agentRow.line_args, trust_folder, more_folders: 2, answerable_any },
    });
    const showing = (row: ReturnType<typeof waiting>) =>
      <FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [row] }))} receipt={AGENT} />;
    const view = render(showing(waiting(folder)));
    const chat = screen.getByTestId('hosted-chat');
    expect(within(chat).getByText('Needs you to trust mindsdb/anton and 2 more folders')).toBeVisible();
    expect(chat).toHaveAttribute('data-trust-wait', `${agentRow.project_id}:res_anton`);
    view.rerender(showing(waiting({ ...folder, answerable: false })));
    expect(screen.getByTestId('hosted-chat')).toHaveAttribute('data-trust-wait', 'null');
    /* The question answers a later folder, though not the first. */
    view.rerender(showing(waiting({ ...folder, answerable: false }, true)));
    expect(screen.getByTestId('hosted-chat')).toHaveAttribute('data-trust-wait', `${agentRow.project_id}:res_anton`);
    /* A folder inside a repository reads as its path, in code type, and names the repository. */
    view.rerender(<FactoryAgentTab {...props} receipt={AGENT} inbox={inboxWith(snapshot({ work_items: [item], sessions: [
      waiting({
        ...folder, kind: 'extra_folder', folder: '/Users/me/code/cowork/docs', answerable: false, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork',
      }),
    ] }))} />);
    const path = within(screen.getByTestId('hosted-chat')).getByText('/Users/me/code/cowork/docs');
    expect(path.tagName).toBe('CODE');
    expect(path.parentElement).toHaveTextContent('Needs you to trust /Users/me/code/cowork/docs, inside mindsdb/cowork, and 2 more folders');
  });

  it('gives its Chat no terminal prompt line for any other state', () => {
    render(<FactoryAgentTab {...props} receipt={AGENT} />);
    expect(screen.getByTestId('hosted-chat').querySelector('p')).toBeNull();
  });

  /* The composer sends and keeps its text while the agent runs or can
     resume, as End agent shows. The coordinator's picks stay as they are
     while its newest launch is open, as the sidecar's picks route holds
     them, which this run's tab shows as its process running: Stop keeps the
     process, and an exit on its own closes the launch. */
  it("puts the composer at its Chat's foot, live while the agent runs or can resume, with a running coordinator's picks held", async () => {
    const composer = () => screen.getByTestId('composer');
    const stopped = { group: 'stopped', state: 'stopped' } as const;
    const cases: [HostedAgentInfo, string, { live: string; picksHeld: string }, Partial<typeof agentRow>?][] = [
      [AGENT, 'build', { live: 'true', picksHeld: 'false' }],
      [{ ...AGENT, running: false, exitCode: 137, resumable: true }, 'build', { live: 'true', picksHeld: 'false' }],
      [{ ...AGENT, running: false, exitCode: 0, resumable: false }, 'build', { live: 'false', picksHeld: 'false' }],
      [{ ...AGENT, flowAgent: 'coordinator' }, 'coordinator', { live: 'true', picksHeld: 'true' }],
      [{ ...AGENT, flowAgent: 'coordinator' }, 'coordinator', { live: 'true', picksHeld: 'true' }, stopped],
      [{ ...AGENT, flowAgent: 'coordinator', running: false, exitCode: 137, resumable: true }, 'coordinator', { live: 'true', picksHeld: 'false' }],
      [{ ...AGENT, flowAgent: 'coordinator', running: false, exitCode: null, resumable: true }, 'coordinator', { live: 'true', picksHeld: 'false' }],
    ];
    for (const [hosted, flow, expected, more] of cases) {
      launch.agents.mockResolvedValue([hosted]);
      const row = { ...agentRow, flow_agent: flow, ...more };
      const view = render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [row] }))} receipt={hosted} />);
      await act(async () => {});
      expect(within(screen.getByTestId('hosted-chat')).getByTestId('composer').dataset).toMatchObject({
        session: AGENT.sessionId, harness: 'claude_code', row: 'true', hosted: 'true', ...expected,
      });
      view.unmount();
    }
    /* A coordinator with no tab in this run isn't running, as after a
       relaunch of Cowork that kept it to resume. */
    launch.agents.mockResolvedValue([]);
    const kept = render(<FactoryAgentTab {...props}
      inbox={inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, flow_agent: 'coordinator' }] }))} />);
    await act(async () => {});
    expect(composer().dataset).toMatchObject({ hosted: 'false', picksHeld: 'false' });
    kept.unmount();
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, group: 'ended' }] }))}
      receipt={AGENT} />);
    expect(composer()).toHaveAttribute('data-live', 'false');
  });

  it("selects the Terminal from a Chat note's Open Terminal, and types nothing into it", async () => {
    render(<FactoryAgentTab {...props} receipt={AGENT} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open the Terminal from a Chat note' }));
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findByTestId('terminal')).toBeVisible();
    expect(screen.getByTestId('hosted-chat')).toHaveAttribute('data-active', 'false');
  });

  it("shows its terminal prompts above Chat too, where a card offers Open Terminal in place of the answer line", async () => {
    const own = permission('own', 'touch factory-check.txt', { opened_seq: 3 });
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [own] }} receipt={AGENT} />);
    const ownCard = await card('touch factory-check.txt');
    expect(ownCard.compareDocumentPosition(screen.getByTestId('hosted-chat')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText('Or answer in the Terminal below. The first answer counts.')).toBeNull();
    /* The agent line belongs to the Terminal section. */
    expect(screen.queryByRole('button', { name: 'About this Terminal' })).toBeNull();
    await pickMore('Open Terminal', ownCard);
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    /* The row keeps the answer line in its Details, as on the Terminal section. */
    expect((await openDetails(/touch factory-check\.txt/)).getByText('Or answer in the Terminal below. The first answer counts.')).toBeVisible();
    await closeDetails();
  });

  it("leaves the work item's branch off a reader's line, since a reader may sit on another branch", async () => {
    const startWork = { ...AGENT, flowAgent: 'start_work' };
    launch.agents.mockResolvedValue([startWork]);
    const branched = inboxWith(snapshot({ work_items: [{ ...item, branch: 'fix/flaky-login' }], sessions: [agentRow] }));
    render(<FactoryAgentTab {...props} inbox={branched} receipt={startWork} section="terminal" />);
    const line = (await screen.findByRole('button', { name: 'About this Terminal' })).closest('.factory-agent__line')!;
    expect(line).toHaveTextContent(/ · \/Users\/me\/\.cowork\/worktrees\/wt_1 \(abc1234\)Background/);
  });

  it("names the version, picks, folder and a writer's branch on one line, with both notes behind its info button", async () => {
    const branched = inboxWith(snapshot({ work_items: [{ ...item, branch: 'fix/flaky-login' }], sessions: [agentRow] }));
    render(<FactoryAgentTab {...props} inbox={branched} receipt={AGENT} section="terminal" />);
    const about = await screen.findByRole('button', { name: 'About this Terminal' });
    expect(about).toHaveAccessibleDescription(
      'Background sessions are off in Cowork tabs, and /fork starts a subagent. Messages from your other agents arrive unchecked here.',
    );
    expect(about).toHaveClass('btn', 'subtle', 'sm', 'icon');
    const line = about.closest('.factory-agent__line')!;
    expect(line).toHaveTextContent(/^Claude Code 2\.1\.322·Opus 5\.5·High·plan mode · \/Users\/me\/\.cowork\/worktrees\/wt_1 \(fix\/flaky-login\)Background/);
    expect(screen.getAllByText(/Background sessions are off/).every(node => node.closest('[hidden]'))).toBe(true);
    /* The line sits above the cards and the Terminal. */
    expect(line.compareDocumentPosition(screen.getByTestId('terminal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    /* A click shows both notes and a second click keeps them, where the
       hint's default would close them. */
    const shown = () => screen.queryAllByText(/^Background sessions are off.*arrive unchecked here\.$/).filter(node => !node.closest('[hidden]'));
    await userEvent.click(about);
    expect(about).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(shown()).toHaveLength(1));
    await userEvent.click(about);
    expect(about).toHaveAttribute('aria-expanded', 'true');
    expect(shown()).toHaveLength(1);
  });

  it("shows its own permission ask above Terminal, answers it there, and leaves out another agent's", async () => {
    const own = permission('own', 'touch factory-check.txt', { opened_seq: 3 });
    const other = permission('other', 'rm -rf build', { session_id: OTHER.sessionId });
    const answer = vi.fn().mockResolvedValue(undefined);
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [own, other], answer }} receipt={AGENT} section="terminal" />);
    await card('touch factory-check.txt');
    /* The ask stays above every section. */
    await userEvent.click(screen.getByRole('tab', { name: 'Messages' }));
    expect(await card('touch factory-check.txt')).toBeVisible();
    await userEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    const ownCard = await card('touch factory-check.txt');
    expect(screen.queryByText('rm -rf build')).toBeNull();
    expect(ownCard.compareDocumentPosition(screen.getByTestId('terminal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    /* The cards' region gives way to the Terminal's least height (agent-page.css). */
    expect(ownCard.closest('.factory-agent-tab__cards')).not.toBeNull();
    /* The Terminal sits right below, so the row offers no Open Terminal. */
    expect(screen.queryByRole('button', { name: 'Open Terminal' })).toBeNull();
    /* Details names the agent as its page does, not by its session name. */
    const details = await openDetails(/touch factory-check\.txt/);
    expect(details.getByText('Build · Fix the flaky login test')).toBeVisible();
    expect(details.getByText('Or answer in the Terminal below. The first answer counts.')).toBeVisible();
    await closeDetails();
    await userEvent.click(within(ownCard).getByRole('button', { name: /Allow once/ }));
    expect(answer).toHaveBeenCalledOnce();
    expect(answer.mock.calls[0][0]).toBe('own');
  });

  it('shows a question or a permission only its Terminal can take as a card that says so, with no answer line under it', async () => {
    const question = permission('question', '', { kind: 'question', grant: null, answerable_in: ['tab'], summary: 'Keep it under 300 words?',
      questions: [{ text: 'Keep it under 300 words?', options: [{ label: 'Yes', description: null }], multi_select: false, is_other: false }] });
    /* Cowork could not build this permission's grant, so only Claude Code's dialog takes the answer. */
    const bare = permission('bare', '', { grant: null, summary: 'Edit settings.json?' });
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [question, bare] }} receipt={AGENT} />);
    const card = await screen.findByRole('group', { name: /Keep it under 300 words\?$/ });
    expect(within(card).getByText(/Answer in its terminal/)).toBeVisible();
    expect(within(card).queryByRole('button', { name: 'Yes' })).toBeNull();
    const bareCard = await screen.findByRole('group', { name: /Edit settings\.json\?$/ });
    expect(within(bareCard).getByText(/Answer in its terminal/)).toBeVisible();
    expect(within(bareCard).queryByRole('button', { name: /Allow once/ })).toBeNull();
    expect(screen.queryByText('Or answer in the Terminal below. The first answer counts.')).toBeNull();
  });

  it("shows its own Approve or Revise question above Terminal, and leaves out another agent's", async () => {
    const approve = permission('approve', '', { kind: 'question', grant: null, source: 'mcp', expiry_effect: 'no_answer',
      summary: 'Approve this draft?', questions: [{ text: 'Approve this draft?', options: [{ label: 'Approve', description: null }], multi_select: false, is_other: false }] });
    const otherApprove = { ...approve, ask_id: 'other-approve', session_id: OTHER.sessionId, summary: 'Approve the other draft?',
      questions: [{ ...approve.questions[0], text: 'Approve the other draft?' }] };
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [approve, otherApprove] }} receipt={AGENT} section="terminal" />);
    const card = await screen.findByRole('group', { name: /Approve this draft\?$/ });
    expect(screen.queryByRole('group', { name: /Approve the other draft\?/ })).toBeNull();
    expect(card.compareDocumentPosition(screen.getByTestId('terminal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((await openDetails(/Approve this draft\?$/)).getByRole('button', { name: /Approve/ })).toBeVisible();
  });

  it("puts the notification's ask first among its open cards", async () => {
    const older = permission('older', 'touch older.txt', { opened_seq: 2, opened_at: minutesAgo(10) });
    const notified = permission('notified', 'touch notified.txt', { opened_seq: 5 });
    const notification = { kind: 'agent' as const, workItemId: workItemUuid(12), sessionId: AGENT.sessionId, askId: 'notified', storeEpoch: 1, openedSeq: 5 };
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [older, notified] }} receipt={AGENT} notification={notification} />);
    const first = await card('touch notified.txt');
    expect(first.compareDocumentPosition(await card('touch older.txt')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  /* Claude Code keeps a prompt that arrives while a dialog is open waiting
     behind it, so of two prompts its Terminal shows the older one, and the
     next one once the older one's answer is sent. */
  it("puts the oldest open prompt still unanswered, the one its Terminal shows, first among its open cards", async () => {
    const closed = permission('closed', 'touch closed.txt', { opened_seq: 1, opened_at: minutesAgo(20), state: 'answered', decision: 'allow_once' });
    const oldest = permission('oldest', 'touch oldest.txt', { opened_seq: 2, opened_at: minutesAgo(10) });
    const middle = permission('middle', 'touch middle.txt', { opened_seq: 3, opened_at: minutesAgo(5) });
    const newest = permission('newest', 'touch newest.txt', { opened_seq: 4, opened_at: minutesAgo(1) });
    const shown = () => screen.getAllByRole('group', { name: /touch / }).map(row => row.getAttribute('data-factory-ask'));
    const page = (asks: FactoryAsk[]) => <FactoryAgentTab {...props} inbox={{ ...loaded, asks }} receipt={AGENT} />;
    const view = render(page([newest, closed, oldest, middle]));
    await card('touch oldest.txt');
    expect(shown()).toEqual(['oldest', 'newest', 'middle']);
    /* The oldest one's Allow is sent, so its dialog has left the Terminal for the next. */
    const sent = { sent_at: minutesAgo(0), decision: 'allow_once' };
    view.rerender(page([newest, closed, { ...oldest, ...sent }, middle]));
    expect(shown()).toEqual(['middle', 'newest', 'oldest']);
    /* An Allow whose dialog still shows waits in the Terminal again. */
    view.rerender(page([newest, closed, { ...oldest, ...sent, terminal_reason: 'still_asks' }, middle]));
    expect(shown()).toEqual(['oldest', 'newest', 'middle']);
    /* With every answer sent, the oldest comes first. */
    view.rerender(page([newest, oldest, middle].map(open => ({ ...open, ...sent }))));
    expect(shown()).toEqual(['oldest', 'newest', 'middle']);
  });

  it("puts the prompt waiting in its Terminal before an older hand-off, so a tall card never hides it", async () => {
    const gate = ask('gate', { kind: 'sign_off', opened_seq: 4, opened_at: minutesAgo(10), session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
      handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true }, summary: 'Check the parser.' });
    const waiting = permission('waiting', 'touch factory-check.txt', { opened_seq: 9 });
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [gate, waiting] }} receipt={AGENT} />);
    const prompt = await card('touch factory-check.txt');
    expect(prompt.compareDocumentPosition(screen.getByRole('group', { name: /Check the parser\.$/ })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps one Terminal, and the focus in it, while a card opens and closes above it', async () => {
    const view = render(<FactoryAgentTab {...props} receipt={AGENT} section="terminal" />);
    const screenNode = await screen.findByTestId('terminal');
    screenNode.tabIndex = -1;
    screenNode.focus();
    view.rerender(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [permission('late', 'touch late.txt')] }} receipt={AGENT} section="terminal" />);
    expect(await screen.findByRole('group', { name: /touch late\.txt/ })).toBeVisible();
    view.rerender(<FactoryAgentTab {...props} receipt={AGENT} section="terminal" />);
    expect(screen.queryByText('touch late.txt')).toBeNull();
    expect(screen.getByTestId('terminal')).toBe(screenNode);
    expect(screenNode).toHaveFocus();
    expect(terminal.mounts).toBe(1);
  });
});

describe("a Codex tab agent's page", () => {
  const CODEX = { ...AGENT, harness: 'codex_tab' as const };
  const curl = { type: 'command' as const, command: 'curl -sI https://api.github.com', arguments: [], patch: null, withheld: null, program: null, choices: [], paths: [], hosts: [] };
  /* A Codex tab's permission as the sidecar opens it from Codex's
     PermissionRequest hook: held for the Inbox for 30 seconds, while Codex's
     Terminal shows only a status line, and then left to that Terminal. */
  const held = (askId: string, fields: Parameters<typeof ask>[1] = {}) => {
    const opened = Date.now();
    return ask(askId, {
      session_id: AGENT.sessionId, agent_name: 'build-12', work_item_id: AGENT.workItemId, harness: 'codex_tab', source: 'hook', storeEpoch: 1,
      summary: 'Bash', grant: curl, answerable_in: ['inbox'], expiry_effect: 'tab_dialog',
      opened_at: new Date(opened).toISOString(), expires_at: new Date(opened + 30_000).toISOString(), ...fields,
    });
  };

  beforeEach(() => { launch.agents.mockResolvedValue([CODEX]); });

  it('shows its held permission above its Terminal to answer there, and a tab-only one with Open Terminal off the Terminal', async () => {
    const tabOnly = held('tab-only', { opened_seq: 4, answerable_in: ['tab'], grant: { ...curl, command: 'curl -sI https://example.com' } });
    const other = held('other', { session_id: OTHER.sessionId, grant: { ...curl, command: 'rm -rf build' } });
    const answer = vi.fn().mockResolvedValue(undefined);
    render(<FactoryAgentTab {...props} inbox={{ ...codexTab, asks: [held('held', { opened_seq: 3 }), tabOnly, other], answer }}
      receipt={CODEX} section="terminal" />);
    const heldRow = await screen.findByRole('group', { name: /api\.github\.com/ });
    expect(heldRow.closest('.factory-agent-tab__cards')).not.toBeNull();
    expect(heldRow.compareDocumentPosition(screen.getByTestId('terminal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText('rm -rf build')).toBeNull();
    /* Codex's Terminal takes no answer while the Inbox holds the ask. */
    expect(screen.queryByText('Or answer in the Terminal below. The first answer counts.')).toBeNull();
    await userEvent.click(within(heldRow).getByRole('button', { name: /Allow once/ }));
    expect(answer).toHaveBeenCalledOnce();
    expect(answer.mock.calls[0].slice(0, 2)).toEqual(['held', { decision: 'allow_once' }]);
    const tabRow = screen.getByRole('group', { name: /example\.com/ });
    expect(within(tabRow).queryByRole('button', { name: /Allow once/ })).toBeNull();
    /* The Terminal shows right below, so the row offers no Open Terminal. */
    expect(within(tabRow).queryByRole('button', { name: 'Open Terminal' })).toBeNull();
    /* On the Chat, the row's Open Terminal shows the Terminal. */
    await userEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    await userEvent.click(within(screen.getByRole('group', { name: /example\.com/ })).getByRole('button', { name: 'Open Terminal' }));
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe("the Terminal's lines", () => {
  const CODEX: HostedAgentInfo = { ...AGENT, harness: 'codex_tab', cliVersion: '0.173.0', model: null, effort: 'high', ultracode: false,
    permissionMode: null, launchSeq: 3 };
  const open = (next: HostedAgentInfo) => act(() => { for (const listener of launch.opened) listener(next); });
  const exit = (sessionId: string, code: number | null, resumable: boolean) => act(() => {
    for (const listener of launch.exited) listener(sessionId, code, resumable);
  });
  async function shown(next: HostedAgentInfo, inbox = loaded) {
    launch.agents.mockResolvedValue([next]);
    render(<FactoryAgentTab {...props} inbox={inbox} section="terminal" receipt={next} />);
    await act(async () => {});
    expect(screen.getByTestId('terminal')).toBeVisible();
  }

  /* The header holds an unnamed status too, so the band is found by its name. */
  const band = () => screen.queryByRole('status', { name: TRUST_BAND });

  it("say whose own Codex runs, on the user's sign-in, with no Claude Code line", async () => {
    await shown(CODEX);
    const own = screen.getByText('Build’s own Codex, on your sign-in, running in Cowork. Chat shows the same session in Cowork’s words.');
    expect(own).toHaveClass('factory-agent__note');
    expect(screen.queryByText(/Background sessions are off/)).toBeNull();
    expect(screen.queryByText(/arrive unchecked/)).toBeNull();
    expect(screen.queryByText(/Claude Code/)).toBeNull();
    /* The top line names the folder, so no folder line follows it. */
    expect(screen.getByText('codex · /Users/me/.cowork/worktrees/wt_1')).toBeVisible();
    expect(screen.queryByText(/^Worktree /)).toBeNull();
    expect(band()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });

  it("say that a trust step opened in place of a resume resumes the conversation, and never that it owes a start line", async () => {
    await shown({ ...CODEX, trustStep: true, resumesConversation: true });
    expect(band()).toBeNull();
    const trust = screen.getByRole('status', { name: RESUME_BAND });
    expect(within(trust).getByRole('button', { name: 'Resume' })).toBeEnabled();
    expect(screen.queryByText(/no start line/)).toBeNull();
  });

  it('show the trust step first, with Start, which starts the agent with its start line in the same tab', async () => {
    let answer!: (result: ResumeResult) => void;
    launch.startAgain.mockImplementationOnce(() => new Promise(done => { answer = done; }));
    await shown({ ...CODEX, trustStep: true });
    const trust = band()!;
    expect(trust).toHaveTextContent(TRUST_BAND);
    expect(trust.previousElementSibling).toBeNull();
    expect(trust.nextElementSibling).toHaveTextContent(/^Build’s own Codex/);
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    const startAgain = within(trust).getByRole('button', { name: 'Start' });
    expect(startAgain).toHaveClass('btn', 'default');
    await userEvent.click(startAgain);
    expect(launch.startAgain).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId);
    expect(within(trust).getByRole('button', { name: 'Start' })).toBeDisabled();
    await act(async () => answer({ ok: true }));
    expect(within(trust).getByRole('button', { name: 'Start' })).toBeDisabled();
    open({ ...CODEX, launchSeq: 4 });
    expect(band()).toBeNull();
    expect(screen.getByText('codex · /Users/me/.cowork/worktrees/wt_1')).toBeVisible();
  });

  it('keep Start off while its relaunch is pending, across the tab being hidden and shown again', async () => {
    launch.startAgain.mockImplementationOnce(() => new Promise(() => {}));
    launch.agents.mockResolvedValue([{ ...CODEX, trustStep: true }]);
    const view = render(<FactoryAgentTab {...props} section="terminal" receipt={{ ...CODEX, trustStep: true }} />);
    await act(async () => {});
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    view.rerender(<FactoryAgentTab {...props} active={false} section="terminal" receipt={{ ...CODEX, trustStep: true }} />);
    /* The Terminal stays mounted while its tab is inactive (useKeptTerminal), and the workspace hides the
       tab, so the band and its pending Start are kept. */
    expect(band()).not.toBeNull();
    view.rerender(<FactoryAgentTab {...props} section="terminal" receipt={{ ...CODEX, trustStep: true }} />);
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(launch.startAgain).toHaveBeenCalledOnce();
  });

  /* D-Codex's band and R14-AgentTerm's note, in Cowork's tokens. */
  it('draw the trust band in the warning tokens on one row with 10px corners, and the own-harness note in muted sans', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/agent/agent-page.css'), 'utf8');
    const rule = (selector: string) =>
      css.match(new RegExp(`(?:^|[}\\s])${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    const trust = rule('.factory-agent__trust');
    expect(trust).toMatch(/background:\s*var\(--warning-bg\);/);
    expect(trust).toMatch(/border:\s*1px solid var\(--warning-border\);/);
    expect(trust).toMatch(/color:\s*var\(--warning-text\);/);
    expect(trust).toMatch(/border-radius:\s*10px;/);
    expect(trust).not.toMatch(/flex-wrap/);
    const note = rule('.factory-agent__note');
    expect(note).toMatch(/color:\s*var\(--ink-3\);/);
    expect(note).toMatch(/font:\s*400 12px\/1\.5 var\(--font-sans\);/);
  });

  it("keep Start and End agent after the trust step's process exits, and never offer Resume", async () => {
    await shown({ ...CODEX, trustStep: true });
    exit(AGENT.sessionId, 0, false);
    expect(screen.getByText('Exited with code 0')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    exit(AGENT.sessionId, 137, true);
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });

  it('leave a short line when Start is refused, and keep it on', async () => {
    launch.startAgain.mockResolvedValueOnce({ ok: false, reason: 'not_found' });
    await shown({ ...CODEX, trustStep: true });
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t start this agent.');
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled();
  });

  it.each([
    ['hooks_untrusted', 'Codex doesn’t trust Cowork’s hooks yet. Trust them in Codex, then try again.'],
    ['hooks_not_listed', 'Codex’s hooks are still turned off or not loaded. Turn them on in Codex’s config.toml, then try again.'],
    ['hooks_unread', 'Cowork couldn’t ask Codex whether it trusts Cowork’s hooks. Try again.'],
    ['relaunch_unanswered_version_mismatch', 'Cowork’s service is older than this app. Quit Cowork and open it again to update it, then start the agent again.'],
  ] as const)('say why Start waits when main refuses it with %s, and keep it on', async (reason, line) => {
    launch.startAgain.mockResolvedValueOnce({ ok: false, reason });
    await shown({ ...CODEX, trustStep: true });
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(line);
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled();
    expect(screen.getByTestId('terminal')).toBeVisible();
  });

  it("names both folders when a Library folder holds the tab's agent config folder at Start, and keeps it on", async () => {
    launch.startAgain.mockResolvedValueOnce({ ok: false, reason: 'library_folder_overlaps_config', overlap: NOTES_OVERLAP });
    await shown({ ...CODEX, trustStep: true });
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(NOTES_OVERLAP_LINE);
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled();
  });

  it('say to turn Codex’s hooks on, not to trust them, when Codex listed none of Cowork’s hooks', async () => {
    await shown({ ...CODEX, trustStep: true, hooksNotListed: true });
    const line = 'Codex’s hooks are turned off or not loaded: Codex lists none of Cowork’s hooks, so it can’t ask you before a git push '
      + 'or GitHub write. Turn hooks on in Codex’s config.toml, then click Start. Codex opened with no start line.';
    expect(screen.getByRole('status', { name: line })).toBeVisible();
    expect(band()).toBeNull();
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled();
  });

  it('say that the sandbox and the person’s own Codex rules decide what asks in a folder Cowork wrote no rules into', async () => {
    await shown({ ...CODEX, trustStep: true, noWriteAsks: true });
    const line = 'Codex runs Cowork’s hooks only once it trusts them. Pick “Trust all and continue” in Codex, or trust them in /hooks, '
      + 'then click Start. Cowork made no worktree for this agent, so Cowork’s rules for git push and GitHub writes don’t apply here. '
      + 'Codex’s sandbox and your own Codex rules decide what asks you. '
      + 'Codex opened with no start line.';
    expect(screen.getByRole('status', { name: line })).toBeVisible();
    expect(band()).toBeNull();
  });

  it('say the same in a folder Cowork wrote no rules into, and offer Resume, for a trust step opened in place of a resume', async () => {
    await shown({ ...CODEX, trustStep: true, noWriteAsks: true, resumesConversation: true });
    const line = 'Codex runs Cowork’s hooks only once it trusts them. Pick “Trust all and continue” in Codex, or trust them in /hooks, '
      + 'then click Resume. Cowork made no worktree for this agent, so Cowork’s rules for git push and GitHub writes don’t apply here. '
      + 'Codex’s sandbox and your own Codex rules decide what asks you. '
      + 'Resume continues its conversation.';
    const trust = screen.getByRole('status', { name: line });
    expect(within(trust).getByRole('button', { name: 'Resume' })).toBeEnabled();
    expect(screen.queryByRole('status', { name: RESUME_BAND })).toBeNull();
    expect(band()).toBeNull();
    expect(screen.queryByText(/no start line/)).toBeNull();
  });

  it('drop the trust step once the agent was ended', async () => {
    const ended = inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, harness: 'codex_tab', group: 'ended', state: 'done', line_code: 'ended_by_user' }] }));
    await shown({ ...CODEX, trustStep: true, running: false, exitCode: 137 }, ended);
    expect(screen.getByRole('status')).toHaveTextContent('Stopped');
    expect(band()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'End agent' })).toBeNull();
  });

  it.each([
    ['done', 'done', 0],
    ['failed', 'failed_exit', 1],
  ] as const)('show the exit code, not Ended, for a %s row the user did not end', async (rowState, lineCode, code) => {
    const exited = inboxWith(snapshot({ work_items: [item], sessions: [{
      ...agentRow, harness: 'codex_tab', group: rowState === 'done' ? 'ended' : 'stopped', state: rowState, line_code: lineCode,
    }] }));
    await shown({ ...CODEX, running: false, exitCode: code }, exited);
    expect(screen.getByRole('status')).toHaveTextContent(`Exited with code ${code}`);
    expect(screen.getByRole('status')).not.toHaveTextContent('Ended');
  });

  const LINE = 'Fix the flaky login test. Load your Factory skills.';
  const hint = () => screen.queryByText('Codex’s picker shows this agent’s conversation as the one that starts with this line. '
    + 'If none does, this agent’s start line never ran: press Esc and paste it.');

  it("point a restored Codex's picker at the conversation that starts with the go's start line, with Copy", async () => {
    await shown({ ...CODEX, pickHint: LINE });
    const note = hint()!;
    expect(note).toHaveClass('factory-agent__note');
    const block = note.parentElement!;
    expect(block).toHaveClass('factory-agent__pick-hint');
    expect(within(block).getByText(LINE)).toBeVisible();
    expect(within(block).getByRole('button', { name: 'Copy' })).toBeVisible();
    expect(block.compareDocumentPosition(screen.getByTestId('terminal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it.each([
    ['a Codex with no picker', { ...CODEX, pickHint: null }],
    ['a Codex whose process exited', { ...CODEX, pickHint: LINE, running: false, exitCode: 0 }],
    ['Claude Code', { ...AGENT, pickHint: LINE }],
  ])('show no picker note for %s', async (_, next) => {
    await shown(next);
    expect(hint()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
  });

  const GO = 'Your plan is approved. Go on to Code.\n\nKeep the old flag.';
  const untypedGo = () => screen.queryByText('Cowork started Build again with its plan approved, but didn’t type the approval into its Terminal. '
    + 'If Build still waits at its prompt, paste this line there.');
  const relaunched = (sessionId: string) => act(async () => {
    for (const listener of [...launch.relaunched]) listener(sessionId);
  });

  it("show a plan's go that Cowork didn't type into the running launch, with Copy, once main says so, until the next launch", async () => {
    await shown({ ...AGENT, launchSeq: 2, untypedPlanGo: null });
    expect(untypedGo()).toBeNull();
    const reads = launch.agents.mock.calls.length;
    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 2, untypedPlanGo: GO }]);
    /* Another agent's change reads nothing. */
    await relaunched(OTHER.sessionId);
    expect(launch.agents).toHaveBeenCalledTimes(reads);
    await relaunched(AGENT.sessionId);
    const note = await waitFor(() => untypedGo()!);
    expect(note).toHaveClass('factory-agent__note');
    const block = note.parentElement!;
    expect(within(block).getByText((_, node) => node?.tagName === 'PRE' && node.textContent === GO)).toBeVisible();
    expect(within(block).getByRole('button', { name: 'Copy' })).toBeVisible();
    expect(block.compareDocumentPosition(screen.getByTestId('terminal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    /* The agent's next launch carries no untyped go. */
    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 3, untypedPlanGo: null }]);
    await relaunched(AGENT.sessionId);
    await waitFor(() => expect(untypedGo()).toBeNull());
  });

  const RESTART_LINE = 'Restarting Build on effort high with Ultracode off.';
  const restartChip = () => screen.queryByTitle(RESTART_LINE);

  /* Desktop main puts the picks on the launch it ends before the end, and
     on the launch that takes the go, until the go typed. */
  it("read Restarting in the accent tone, with the restart line as its title, in place of Done while main starts the agent again for its plan", async () => {
    await shown({ ...AGENT, launchSeq: 2 });
    expect(restartChip()).toBeNull();
    const picks = { effort: 'high', ultracode: false } as const;
    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 2, running: false, exitCode: null, planRestart: picks }]);
    await relaunched(AGENT.sessionId);
    const chip = await waitFor(() => restartChip()!);
    expect(chip).toHaveAttribute('role', 'status');
    expect(chip).toHaveTextContent('Restarting');
    expect(chip).not.toHaveTextContent('Ended');
    expect(within(chip).getByText('Restarting')).toHaveClass('text-ink-3');
    expect(chip.querySelector('.bg-accent')).not.toBeNull();
    /* The Terminal names the restart above its output, and nothing reads as a failure. */
    const note = screen.getByText(RESTART_LINE);
    expect(note).toHaveClass('factory-agent__note');
    expect(note.compareDocumentPosition(screen.getByTestId('terminal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/Error|Denied|Interrupted/)).toBeNull();
    /* The launch that takes the go keeps it, then the go typed. */
    const reads = launch.agents.mock.calls.length;
    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 3, planRestart: picks }]);
    await relaunched(AGENT.sessionId);
    await waitFor(() => expect(launch.agents.mock.calls.length).toBeGreaterThan(reads));
    await act(async () => { await Promise.resolve(); });
    expect(restartChip()).toHaveTextContent('Restarting');
    launch.agents.mockResolvedValue([{ ...AGENT, launchSeq: 3, planRestart: null }]);
    await relaunched(AGENT.sessionId);
    await waitFor(() => expect(restartChip()).toBeNull());
    expect(screen.queryByText(RESTART_LINE)).toBeNull();
  });

  it('read Stopped, not Restarting, once main took a failed restart\'s picks off', async () => {
    await shown({ ...AGENT, launchSeq: 2, running: false, exitCode: null, planRestart: null });
    expect(restartChip()).toBeNull();
    expect(screen.getByText('Stopped')).toBeVisible();
  });

  it.each([
    ['an agent whose go typed', { ...AGENT, untypedPlanGo: null }],
    ['an agent whose process exited', { ...AGENT, untypedPlanGo: GO, running: false, exitCode: 1 }],
    ['an agent started by a go', AGENT],
  ])("show no untyped plan's go for %s", async (_, next) => {
    await shown(next);
    expect(untypedGo()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
  });
});

describe("a hosted agent's Terminal after a restart or a new launch", () => {
  const absent = { hosted: null, starting: false, restarted: false };
  const ended = { group: 'ended', state: 'done', launch_seq: 5 } as const;
  const stopped = { group: 'stopped', state: 'stopped', action_code: 'resume', launch_seq: 6 } as const;
  const inbox = (fields: Partial<InboxAgent>) => inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, ...fields }] }));
  const terminalTab = () => screen.getByRole('tab', { name: 'Terminal' });
  const openChat = () => screen.getByRole('button', { name: 'Open Chat' });
  const chatActive = () => expect(screen.getByTestId('hosted-chat')).toHaveAttribute('data-active', 'true');
  const statusChanged = async (id = AGENT.sessionId) => {
    await act(async () => { for (const listener of launch.statusChanged) listener(id); });
  };

  it.each(['claude_code', 'codex_tab'] as const)('opens Chat once per %s Terminal visit and leaves a later click on Terminal', async harness => {
    launch.status = vi.fn(async () => ({ ...absent, restarted: true }));
    const visit = { ...props, inbox: inbox({ ...ended, harness }), section: 'terminal', navigation: {} } as const;
    const view = render(<FactoryAgentTab {...visit} />);
    await waitFor(chatActive);
    expect(launch.status).toHaveBeenCalledWith(AGENT.sessionId, ended.launch_seq);
    expect(launch.agents).not.toHaveBeenCalled();
    await userEvent.click(terminalTab());
    expect(await screen.findByText('Cowork doesn’t keep Build’s Terminal output across restarts.')).toBeVisible();
    expect(screen.getByText('Open Chat to read the saved conversation.')).toBeVisible();
    expect(screen.queryByText('Resume starts it again in a new Terminal.')).toBeNull();
    await statusChanged();
    expect(terminalTab()).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(openChat());
    chatActive();
    await userEvent.click(terminalTab());
    view.rerender(<FactoryAgentTab {...visit} navigation={{}} />);
    await waitFor(chatActive);
    expect(launch.resumeAgent).not.toHaveBeenCalled();
  });

  it('opens the same Chat after End during a Codex trust step that displaced a restore', async () => {
    launch.status = async () => absent;
    const source = inbox({ ...ended, harness: 'codex_tab', trust_step: true, owes_start_line: false });
    render(<FactoryAgentTab {...props} inbox={source} section="terminal" />);
    await waitFor(chatActive);
    expect(screen.getByTestId('hosted-chat').dataset).toMatchObject({ session: AGENT.sessionId, terminalMissing: 'true' });
    await userEvent.click(terminalTab());
    expect(openChat()).toBeVisible();
    expect(screen.queryByText(/Terminal is unavailable/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Start|Resume/ })).toBeNull();
    await userEvent.click(openChat());
    chatActive();
  });

  it('keeps Resume but opens Chat for a retained process that exited silently', async () => {
    const hosted = { ...AGENT, launchSeq: 6, running: false, resumable: true, exitCode: 1 };
    launch.status = async () => ({ ...absent, hosted, hasOutput: false });
    render(<FactoryAgentTab {...props} inbox={inbox({ ...stopped, state: 'failed' })} section="terminal" />);
    await waitFor(chatActive);
    expect(screen.getByRole('button', { name: 'Resume' })).toBeVisible();
    await userEvent.click(terminalTab());
    expect(openChat()).toBeVisible();
    expect(screen.queryByTestId('terminal')).toBeNull();
    expect(screen.getByText('Resume starts it again in a new Terminal.')).toBeVisible();
  });

  it.each([true, false])('shows a pending Resume alongside retained output until it settles (success %s)', async success => {
    const previous = { ...AGENT, launchSeq: 6, running: false, exitCode: 0 };
    launch.status = async () => ({ ...absent, hosted: previous, starting: true });
    render(<FactoryAgentTab {...props} inbox={inbox(stopped)} section="terminal" />);
    expect(await screen.findByText('Starting Build…')).toBeVisible();
    expect(screen.getByTestId('terminal')).toBeVisible();
    launch.status = async () => ({ ...absent, hosted: success ? { ...AGENT, launchSeq: 7 } : previous });
    await statusChanged();
    expect(screen.queryByText('Starting Build…')).toBeNull();
    expect(screen.getByTestId('terminal')).toBeVisible();
  });

  it('uses a starting row only on an older bridge until it opens a tab', async () => {
    launch.agents.mockResolvedValue([]);
    const visit = { ...props, inbox: inbox({ state: 'starting', group: 'working' }), section: 'terminal' } as const;
    const view = render(<FactoryAgentTab {...visit} />);
    expect(await screen.findByText('Starting Build…')).toBeVisible();
    act(() => { for (const opened of launch.opened) opened(AGENT); });
    expect(screen.getByTestId('terminal')).toBeVisible();
    expect(screen.queryByText('Starting Build…')).toBeNull();
    view.unmount();
    launch.status = async () => absent;
    render(<FactoryAgentTab {...visit} />);
    expect(await screen.findByText('This agent’s Terminal is unavailable.')).toBeVisible();
  });

  it.each([true, false])('rechecks a manual Terminal on a new plain visit (live %s)', async live => {
    launch.status = async () => ({ ...absent, hosted: live ? AGENT : null });
    const visit = { ...props, inbox: inbox(live ? { state: 'working', group: 'working' } : ended), navigation: {} };
    const view = render(<FactoryAgentTab {...visit} />);
    await userEvent.click(terminalTab());
    view.rerender(<FactoryAgentTab {...visit} active={false} />);
    view.rerender(<FactoryAgentTab {...visit} />);
    await act(async () => {});
    expect(terminalTab()).toHaveAttribute('aria-selected', 'true');
    view.rerender(<FactoryAgentTab {...visit} navigation={{}} />);
    await act(async () => {});
    if (live) {
      expect(screen.getByTestId('terminal')).toBeVisible();
      view.rerender(<FactoryAgentTab {...visit} section="chat" navigation={{}} />);
    }
    chatActive();
  });

  it('uses the neutral reason from an older shell, with one Resume and no relaunch from Open Chat', async () => {
    launch.agents.mockResolvedValue([]);
    render(<FactoryAgentTab {...props} inbox={inbox(stopped)} section="terminal" />);
    await waitFor(chatActive);
    await userEvent.click(terminalTab());
    expect(await screen.findByText('Build’s Terminal output isn’t on this computer.')).toBeVisible();
    expect(screen.getByText('Resume starts it again in a new Terminal.')).toBeVisible();
    expect(screen.getAllByRole('button', { name: /^Resume/ })).toEqual([screen.getByRole('button', { name: 'Resume Build' })]);
    await userEvent.click(openChat());
    chatActive();
    expect(launch.resumeAgent).not.toHaveBeenCalled();
  });

  function stoppedWithAsk(fields: Partial<InboxAgent> = {}) {
    const row: InboxAgent = { ...agentRow, ...stopped, group: 'needs_you', line_code: 'stopped_wrote_note', ...fields };
    const asks = [keptAsk('open', {}, { session_id: row.session_id, work_item_id: item.id })];
    return { ...inboxWith(snapshot({ work_items: [item], sessions: [row], open_asks: asks })), asks };
  }

  it('opens Chat and keeps the question and Resume when an open ask puts a stopped agent in Needs you', async () => {
    launch.status = async () => absent;
    const waiting = stoppedWithAsk();
    render(<FactoryAgentTab {...props} inbox={waiting} section="terminal" />);
    await waitFor(chatActive);
    expect(screen.getByRole('group', { name: /Cut-off request Which database/ })).toBeVisible();
    await userEvent.click(terminalTab());
    expect(screen.getByText('Resume starts it again in a new Terminal.')).toBeVisible();
    expect(screen.getAllByRole('button', { name: /^Resume/ })).toEqual([screen.getByRole('button', { name: 'Resume Build' })]);
    await userEvent.click(openChat());
    chatActive();
    expect(waiting.answer).not.toHaveBeenCalled();
    expect(launch.resumeAgent).not.toHaveBeenCalled();
  });

  it('keeps Terminal for a Codex trust step when the stopped agent has an open ask', async () => {
    launch.status = async () => absent;
    render(<FactoryAgentTab {...props} inbox={stoppedWithAsk({ harness: 'codex_tab', trust_step: true })} section="terminal" />);
    await act(async () => {});
    expect(terminalTab()).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('button', { name: 'Open Chat' })).toBeNull();
    expect(screen.queryByText('Resume starts it again in a new Terminal.')).toBeNull();
  });

  it('opens Chat for an interrupted agent with an open ask', async () => {
    launch.status = async () => absent;
    render(<FactoryAgentTab {...props} inbox={stoppedWithAsk({ state: 'interrupted' })} section="terminal" />);
    await waitFor(chatActive);
  });

  it('clears the last launch’s restart reason while the new launch is still being checked', async () => {
    launch.status = async () => ({ ...absent, restarted: true });
    const view = render(<FactoryAgentTab {...props} inbox={inbox(ended)} />);
    await userEvent.click(terminalTab());
    const reason = 'Cowork doesn’t keep Build’s Terminal output across restarts.';
    expect(await screen.findByText(reason)).toBeVisible();
    const pending = deferred<HostedAgentStatus>();
    launch.status = () => pending.promise;
    view.rerender(<FactoryAgentTab {...props} inbox={inbox(stopped)} />);
    expect(screen.queryByText(reason)).toBeNull();
    await act(async () => { pending.resolve(absent); });
    expect(screen.getByText('Build’s Terminal output isn’t on this computer.')).toBeVisible();
  });

  it('honors pressing the already selected Terminal while the registry is still loading', async () => {
    const pending = deferred<HostedAgentStatus>();
    launch.status = () => pending.promise;
    render(<FactoryAgentTab {...props} section="terminal" inbox={inbox(ended)} />);
    await userEvent.click(terminalTab());
    await act(async () => { pending.resolve(absent); });
    expect(openChat()).toBeVisible();
  });

  it('keeps Start new agent when the transcript is gone and makes no promise about Resume', async () => {
    launch.status = async () => absent;
    render(<FactoryAgentTab {...props} inbox={inbox({ ...stopped, line_code: 'transcript_missing' })} section="terminal" />);
    await waitFor(chatActive);
    await userEvent.click(terminalTab());
    expect(openChat()).toBeVisible();
    expect(screen.getByRole('button', { name: 'Start new agent' })).toBeVisible();
    expect(screen.queryByText('Resume starts it again in a new Terminal.')).toBeNull();
  });

  it.each(['messages', 'history'] as const)('leaves a direct %s visit there', async section => {
    launch.status = async () => absent;
    for (const source of [inbox(ended), stoppedWithAsk()]) {
      const view = render(<FactoryAgentTab {...props} inbox={source} section={section} />);
      await act(async () => {});
      expect(screen.getByRole('tab', { name: new RegExp(section, 'i') })).toHaveAttribute('aria-selected', 'true');
      view.unmount();
    }
  });

  it('leaves deleted records alone', async () => {
    launch.status = async () => absent;
    render(<FactoryAgentTab {...props} inbox={inbox({ ...ended, records_deleted: true })} section="terminal" />);
    expect(await screen.findByText('This agent’s Terminal is unavailable.')).toBeVisible();
    expect(terminalTab()).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('button', { name: 'Open Chat' })).toBeNull();
  });

  it('reads again for the launch the row names after the registry answers first', async () => {
    launch.status = vi.fn(async (_id: string, seq?: number | null) => ({ ...absent, restarted: seq === ended.launch_seq }));
    const view = render(<FactoryAgentTab {...props} inbox={inboxWith(null)} section="terminal" />);
    await act(async () => {});
    expect(launch.status).toHaveBeenCalledWith(AGENT.sessionId, undefined);
    view.rerender(<FactoryAgentTab {...props} inbox={inbox(ended)} section="terminal" />);
    await waitFor(chatActive);
    await userEvent.click(terminalTab());
    expect(await screen.findByText('Cowork doesn’t keep Build’s Terminal output across restarts.')).toBeVisible();
  });

  it('waits for the named launch before acting on an earlier absence', async () => {
    const pending = deferred<HostedAgentStatus>();
    launch.status = (_id, seq) => seq ? pending.promise : Promise.resolve(absent);
    const view = render(<FactoryAgentTab {...props} inbox={inboxWith(null)} section="terminal" />);
    await act(async () => {});
    view.rerender(<FactoryAgentTab {...props} inbox={inbox(ended)} section="terminal" />);
    await act(async () => { pending.resolve({ ...absent, hosted: AGENT }); });
    expect(terminalTab()).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('terminal')).toBeVisible();
  });

  it('keeps a manual Terminal selection made before the registry answered', async () => {
    const pending = deferred<HostedAgentStatus>();
    launch.status = () => pending.promise;
    render(<FactoryAgentTab {...props} inbox={inbox(ended)} section="terminal" />);
    await userEvent.click(screen.getByRole('tab', { name: 'Chat' }));
    await userEvent.click(terminalTab());
    await act(async () => { pending.resolve(absent); });
    expect(openChat()).toBeVisible();
    expect(terminalTab()).toHaveAttribute('aria-selected', 'true');
  });

  it('keeps a retained exit on Terminal through eviction and checks for a restored tab on the next visit', async () => {
    let status: HostedAgentStatus = { ...absent, hosted: { ...AGENT, running: false, exitCode: 0 } };
    launch.status = async () => status;
    const visit = { ...props, inbox: inbox(ended), section: 'terminal', navigation: {} } as const;
    const view = render(<FactoryAgentTab {...visit} />);
    expect(await screen.findByTestId('terminal')).toBeVisible();
    status = absent;
    await statusChanged();
    expect(openChat()).toBeVisible();
    status = { ...absent, hosted: AGENT };
    view.rerender(<FactoryAgentTab {...visit} navigation={{}} />);
    expect(await screen.findByTestId('terminal')).toBeVisible();
    expect(terminalTab()).toHaveAttribute('aria-selected', 'true');
  });

  it('shows the pending launch until main opens it and ignores an older response', async () => {
    const pending = deferred<HostedAgentStatus>();
    launch.status = vi.fn(async () => ({ ...absent, starting: true }));
    const view = render(<FactoryAgentTab {...props} section="terminal" />);
    expect(await screen.findByText('Starting Build…')).toBeVisible();
    await statusChanged(OTHER.sessionId);
    expect(launch.status).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('This agent’s Terminal is unavailable.')).toBeNull();
    launch.status = () => pending.promise;
    await statusChanged();
    expect(screen.getByText('Starting Build…')).toBeVisible();
    act(() => { for (const opened of launch.opened) opened(AGENT); });
    await act(async () => { pending.resolve(absent); });
    expect(screen.getByTestId('terminal')).toBeVisible();
    expect(screen.queryByText('Starting Build…')).toBeNull();
    view.unmount();
    expect(launch.statusChanged.size).toBe(0);
  });

  it('shows Start again when a pending Codex launch fails and keeps Terminal on retry', async () => {
    const setup = inbox({ ...stopped, harness: 'codex_tab', owes_start_line: true, state: 'failed' });
    launch.status = async () => ({ ...absent, starting: true });
    render(<FactoryAgentTab {...props} inbox={setup} section="terminal" />);
    expect(await screen.findByText('Starting Build…')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    launch.status = async () => absent;
    await statusChanged();
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(launch.startAgain).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, { launchSeq: 6, intent: 'start_again' });
    launch.status = async () => ({ ...absent, hosted: { ...AGENT, harness: 'codex_tab', launchSeq: 7 } });
    await statusChanged();
    expect(screen.getByTestId('terminal')).toBeVisible();
  });

  it('waits for the row while main is starting and reports a missing session only after cancellation', async () => {
    launch.status = async () => ({ ...absent, starting: true });
    const onOutcome = vi.fn();
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot())} section="terminal" onOutcome={onOutcome} />);
    await act(async () => {});
    expect(onOutcome).not.toHaveBeenCalled();
    launch.status = async () => absent;
    await statusChanged();
    expect(onOutcome).toHaveBeenCalledWith('missing', undefined);
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t open this agent.');
  });

  it('discards restart evidence from an older launch of the same agent', async () => {
    const prior = deferred<HostedAgentStatus>();
    launch.status = (_id, seq) => seq === ended.launch_seq ? prior.promise : Promise.resolve(absent);
    const view = render(<FactoryAgentTab {...props} section="terminal" inbox={inbox(ended)} />);
    view.rerender(<FactoryAgentTab {...props} section="terminal" inbox={inbox(stopped)} />);
    await waitFor(chatActive);
    await userEvent.click(terminalTab());
    const neutral = 'Build’s Terminal output isn’t on this computer.';
    expect(screen.getByText(neutral)).toBeVisible();
    await act(async () => { prior.resolve({ ...absent, restarted: true }); });
    expect(screen.getByText(neutral)).toBeVisible();
  });

  it('ignores a stale absence after a new receipt arrives', async () => {
    const first = deferred<HostedAgentStatus>();
    launch.status = () => first.promise;
    const visit = { ...props, inbox: inbox(stopped), section: 'terminal' } as const;
    const view = render(<FactoryAgentTab {...visit} />);
    const receipt = { ...AGENT, launchSeq: 7 };
    launch.status = async () => ({ ...absent, hosted: receipt });
    view.rerender(<FactoryAgentTab {...visit} receipt={receipt} />);
    await act(async () => {});
    expect(screen.getByTestId('terminal')).toBeVisible();
    await act(async () => { first.resolve(absent); });
    expect(screen.getByTestId('terminal')).toBeVisible();
  });

  it('waits until a hidden coordinator is shown before choosing Chat once for its Terminal visit', async () => {
    launch.status = async () => absent;
    const onOpenChat = vi.fn();
    const visit = { ...props, terminalAlone: true, onOpenChat, section: 'terminal', inbox: inbox({ ...ended, flow_agent: 'coordinator' }) } as const;
    const view = render(<FactoryAgentTab {...visit} active={false} />);
    await act(async () => {});
    expect(onOpenChat).not.toHaveBeenCalled();
    view.rerender(<FactoryAgentTab {...visit} />);
    await waitFor(() => expect(onOpenChat).toHaveBeenCalledOnce());
    view.rerender(<FactoryAgentTab {...visit} active={false} />);
    view.rerender(<FactoryAgentTab {...visit} />);
    await act(async () => {});
    expect(onOpenChat).toHaveBeenCalledOnce();
  });

  it('asks the coordinator to open its own Chat on entry and on Open Chat', async () => {
    launch.status = async () => absent;
    const onOpenChat = vi.fn();
    render(<FactoryAgentTab {...props} terminalAlone onOpenChat={onOpenChat} section="terminal"
      inbox={inbox({ ...ended, flow_agent: 'coordinator' })} />);
    await waitFor(() => expect(onOpenChat).toHaveBeenCalledOnce());
    await userEvent.click(openChat());
    expect(onOpenChat).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('hosted-chat')).toBeNull();
  });
});

describe("a Codex tab's trust step that stopped before Cowork restarted", () => {
  /* This run holds no tab of the agent, so the Terminal reads its row. */
  const stopped = { harness: 'codex_tab', trust_step: true, owes_start_line: true, state: 'stopped', group: 'stopped', launch_seq: 41 } as const;
  /* The Stopped row a trust step opened in place of a resume leaves at its own exit. */
  const inPlace = { ...stopped, owes_start_line: false, action_code: 'resume' } as const;
  const band = () => screen.queryByRole('status', { name: TRUST_BAND });
  const unavailable = () => screen.queryByText('This agent’s Terminal is unavailable.');
  async function shown(row: Partial<typeof agentRow>) {
    launch.agents.mockResolvedValue([]);
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, ...row }] }))}
      section="terminal" />);
    await act(async () => {});
  }

  it("offers Start with the trust step's words, on the launch the row names, until main opens the new launch", async () => {
    launch.startAgain.mockImplementationOnce(() => new Promise(() => {}));
    await shown(stopped);
    const trust = band()!;
    expect(trust).toHaveTextContent(TRUST_BAND);
    expect(unavailable()).toBeNull();
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
    await userEvent.click(within(trust).getByRole('button', { name: 'Start' }));
    expect(launch.startAgain).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, { launchSeq: 41, intent: 'start_again' });
    expect(within(trust).getByRole('button', { name: 'Start' })).toBeDisabled();
    act(() => {
      for (const listener of launch.opened) listener({ ...AGENT, harness: 'codex_tab', launchSeq: 42 });
    });
    expect(band()).toBeNull();
    expect(screen.getByTestId('terminal')).toBeVisible();
  });

  it('offers Start after a Start that failed to start, whose row is Failed with no trust step', async () => {
    launch.startAgain.mockResolvedValueOnce({ ok: true });
    await shown({ ...stopped, trust_step: false, state: 'failed' });
    await userEvent.click(within(band()!).getByRole('button', { name: 'Start' }));
    expect(launch.startAgain).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, { launchSeq: 41, intent: 'start_again' });
  });

  /* A trust step desktop main opened in place of a restore's, Resume's or
     Reopen's `codex resume` owes no start line. Its exit leaves the row
     Stopped with Resume's action, and its trust step's Resume resumes the conversation
     on the row's launch. */
  it('offers Resume, which resumes the conversation, after a trust step opened in place of a resume', async () => {
    launch.startAgain.mockImplementationOnce(() => new Promise(() => {}));
    await shown(inPlace);
    expect(band()).toBeNull();
    const trust = screen.getByRole('status', { name: RESUME_BAND });
    expect(trust).toHaveTextContent(RESUME_BAND);
    expect(unavailable()).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Resume' })).toEqual([within(trust).getByRole('button', { name: 'Resume' })]);
    expect(screen.getByRole('button', { name: 'End agent' })).toBeVisible();
    await userEvent.click(within(trust).getByRole('button', { name: 'Resume' }));
    expect(launch.startAgain).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, { launchSeq: 41, intent: 'resume' });
    expect(within(trust).getByRole('button', { name: 'Resume' })).toBeDisabled();
    act(() => {
      for (const listener of launch.opened) listener({ ...AGENT, harness: 'codex_tab', launchSeq: 42 });
    });
    expect(screen.queryByRole('status', { name: RESUME_BAND })).toBeNull();
    expect(screen.getByTestId('terminal')).toBeVisible();
  });

  it('sends the start line when a trust step row still owes it, though its action is Resume', async () => {
    await shown({ ...inPlace, owes_start_line: true });
    await userEvent.click(within(band()!).getByRole('button', { name: 'Start' }));
    expect(launch.startAgain).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, { launchSeq: 41, intent: 'start_again' });
  });

  it('leaves a short line when main refuses Start, and keeps it on', async () => {
    launch.startAgain.mockResolvedValueOnce({ ok: false, reason: 'not_found' });
    await shown(stopped);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t start this agent.');
    expect(screen.getByRole('button', { name: 'Start' })).toBeEnabled();
  });

  it.each(['stopped', 'failed'] as const)('opens Chat for an ordinary %s row without setup', async state => {
    await shown({ ...inPlace, state, trust_step: false });
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(screen.getByRole('button', { name: 'Open Chat' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(band()).toBeNull();
  });

  it.each([
    ['a trust step row that owes no start line and offers no Resume', { ...stopped, owes_start_line: false }],
    ['a Failed trust step row that owes no start line', { ...inPlace, state: 'failed' }],
    ['a trust step row still waiting on the trust step', { ...inPlace, state: 'waiting_on_trust', group: 'needs_you' }],
    ['an in-place trust step row with no launch', { ...inPlace, launch_seq: null }],
    ["Claude Code's Stopped row", { ...inPlace, harness: 'claude_code' }],
    ['a row that is not stopped', { ...stopped, state: 'working', group: 'working' }],
    ['an ended row', { ...stopped, state: 'done', group: 'ended' }],
    ['a row with no launch', { ...stopped, launch_seq: null }],
    ["Claude Code's row", { ...stopped, harness: 'claude_code' }],
  ] as const)('offers no Start for %s', async (_, row) => {
    await shown(row);
    expect(band()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(unavailable()).toBeVisible();
  });
});

describe("an agent's History", () => {
  const closedAt = (minutes: number) => minutesAgo(minutes);
  const permission = ask('allowed', { opened_seq: 3, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId, state: 'answered',
    decision: 'allow_once', answered_at: closedAt(30), closed_at: closedAt(30), summary: 'Write probe2.txt?',
    grant: { type: 'file_write', command: null, paths: ['probe2.txt'], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } });
  const sentBack = ask('sent-back', { kind: 'sign_off', opened_seq: 5, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
    state: 'answered', decision: 'send_back', answered_at: closedAt(10), closed_at: closedAt(10), summary: 'Sign off the ticket draft?',
    handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true, note: 'Name the resume card in the hand-off.' } });
  const started = ask('started', { kind: 'next_agent', opened_seq: 2, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
    state: 'answered', decision: 'start', answered_at: closedAt(40), closed_at: closedAt(40), summary: 'Start work runs on?',
    go_pick: { harness: 'claude_code', launch_mode: 'own_login', model: null, effort: 'medium' } });

  /* The sidecar's cursor for the page after the first, which the desktop sends back as it came. */
  const CURSOR = '1797159389123456_5';
  const history = () => screen.getByRole('region', { name: /^Your answers to / });
  const listed = () => within(history()).queryAllByRole('listitem').map(row => row.getAttribute('data-factory-ask'));

  /* Serves each page by its `before`, or `first`; a page that is an Error fails its read. */
  function serveAnswers(pages: Record<string, { asks: FactoryAsk[]; next_before: string | null } | Error>) {
    const reads: string[] = [];
    vi.mocked(readFactoryRoute).mockImplementation(async (path: string) => {
      if (!path.startsWith('/factory/answers?')) return { kind: 'body', body: { epoch: 1, as_of_seq: 0 } };
      reads.push(path);
      const page = pages[new URLSearchParams(path.split('?')[1]).get('before') ?? 'first'];
      if (page instanceof Error) throw page;
      return { kind: 'body', body: page };
    });
    return reads;
  }

  it('lists each closed ask beside Terminal, newest first, with its answer, a Send back note and a Start pick', async () => {
    const reads = serveAnswers({ first: { asks: [sentBack, permission, started], next_before: null } });
    render(<FactoryAgentTab {...props} receipt={AGENT} section="terminal" />);
    const tab = await screen.findByRole('tab', { name: 'History 3' });
    expect(reads).toEqual([`/factory/answers?session_id=${AGENT.sessionId}`]);
    await userEvent.click(tab);
    const rows = within(await screen.findByRole('region', { name: /^Your answers to / })).getAllByRole('listitem');
    expect(rows.map(row => row.getAttribute('data-factory-ask'))).toEqual(['sent-back', 'allowed', 'started']);
    expect(rows[0]).toHaveTextContent('Sent back');
    expect(rows[0]).toHaveTextContent('Your note: “Name the resume card in the hand-off.”');
    expect(rows[1]).toHaveTextContent('Allowed once');
    expect(rows[2]).toHaveTextContent('Claude · your sign-in · Medium');
    expect(rows[2]).toHaveTextContent('Picks');
    expect(within(rows[0]).getByRole('button', { name: /^Details / })).toBeVisible();
    expect(within(rows[1]).queryByRole('button', { name: /^Details / })).toBeNull();
    expect(within(rows[2]).queryByRole('button', { name: /^Details / })).toBeNull();
  });

  it('shows a question answered in your own words as "Your own answer", with no text of it', async () => {
    const own = ask('own', { kind: 'question', opened_seq: 6, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
      state: 'answered', decision: null, answer_chars: 42, answered_at: closedAt(5), closed_at: closedAt(5), summary: 'Which retry limit?',
      questions: [{ text: 'Which retry limit?', options: [{ label: 'Three', description: '' }], multi_select: false, is_other: true }] });
    serveAnswers({ first: { asks: [own], next_before: null } });
    render(<FactoryAgentTab {...props} receipt={AGENT} section="history" />);
    const row = await within(await screen.findByRole('region', { name: /^Your answers to / })).findByRole('listitem');
    expect(row).toHaveTextContent('Which retry limit?');
    expect(row).toHaveTextContent('Your own answer');
    expect(row).not.toHaveTextContent('Three');
  });

  it("opens Details read-only, with no button that answers, and keeps nothing of it while closed", async () => {
    serveAnswers({ first: { asks: [sentBack], next_before: null } });
    render(<FactoryAgentTab {...props} receipt={AGENT} section="history" />);
    const history = await screen.findByRole('region', { name: /^Your answers to / });
    const row = await within(history).findByRole('listitem');
    expect(document.querySelector('.factory-ask--history')).toBeNull();
    await userEvent.click(within(row).getByRole('button', { name: /^Details / }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: 'Sign off' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Send back' })).toBeNull();
    expect(dialog).toHaveTextContent('Sent back');
    await closeDetails();
    expect(document.querySelector('.factory-ask--history')).toBeNull();
  });

  it('shows in Details the hand-off the sidecar stored with the answer, not a newer draft the agent sent since', async () => {
    const answered = { ...sentBack, summary: 'Draft one names the audience.' };
    const newer = ask('redraft', { kind: 'sign_off', opened_seq: 11, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
      summary: 'Draft two names the resume card.', handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } });
    serveAnswers({ first: { asks: [answered], next_before: null } });
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [newer] }} receipt={AGENT} section="history" />);
    const row = await within(history()).findByRole('listitem');
    await userEvent.click(within(row).getByRole('button', { name: /^Details / }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Draft one names the audience.');
    expect(dialog).not.toHaveTextContent('Draft two');
  });

  it("never lists the agent's open ask", async () => {
    serveAnswers({ first: { asks: [permission], next_before: null } });
    const waiting = ask('waiting', { opened_seq: 8, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId, summary: 'Run npm test?',
      grant: { type: 'command', command: 'npm test', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } });
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [waiting] }} receipt={AGENT} section="history" />);
    expect(await screen.findByRole('tab', { name: 'History 1' })).toBeVisible();
    expect(listed()).toEqual(['allowed']);
  });

  it('leaves out a Start that reopened after a failed launch for as long as it is open again', async () => {
    serveAnswers({ first: { asks: [permission, started], next_before: null } });
    const { rerender } = render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [started] }} receipt={AGENT} section="history" />);
    expect(await screen.findByRole('tab', { name: 'History 2' })).toBeVisible();
    /* The sidecar opens the same ask again under a newer opening; the window keeps the closed one it saw. */
    const reopened: FactoryAsk = { ...started, state: 'open', opened_seq: 9, decision: null, answered_at: null, closed_at: null, go_pick: null,
      launch_failure_reason: 'go_check_unanswered' };
    rerender(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [started, reopened] }} receipt={AGENT} section="history" />);
    expect(await screen.findByRole('tab', { name: 'History 1' })).toBeVisible();
    expect(listed()).toEqual(['allowed']);
  });

  it('keeps the asks this window saw close listed when the first page could not load', async () => {
    serveAnswers({ first: new Error('offline') });
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [sentBack] }} receipt={AGENT} section="history" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load your answers.');
    expect(listed()).toEqual(['sent-back']);
  });

  it("lists the window's closed copy and then the sidecar's copy of one ask as one row, with the sidecar's Send back note", async () => {
    serveAnswers({ first: { asks: [], next_before: null } });
    const { rerender } = render(<FactoryAgentTab {...props} receipt={AGENT} section="history" />);
    expect(await screen.findByRole('tab', { name: 'History 0' })).toBeVisible();
    const reread = serveAnswers({ first: { asks: [sentBack], next_before: null } });
    /* The stream's copy closes the ask with no note; the sidecar keeps the note on the answered ask. */
    const live = { ...sentBack, handoff: { ...sentBack.handoff!, note: null } };
    rerender(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [live] }} receipt={AGENT} section="history" />);
    await waitFor(() => expect(within(history()).getByRole('listitem')).toHaveTextContent('Your note: “Name the resume card in the hand-off.”'));
    expect(listed()).toEqual(['sent-back']);
    expect(screen.getByRole('tab', { name: 'History 1' })).toBeVisible();
    expect(reread).toEqual([`/factory/answers?session_id=${AGENT.sessionId}`]);
  });

  it('reads the first page again after a change the store reports, so an allowed draft PR says why it opened no PR', async () => {
    /* Allow once closes the ask before the push, so the window's copy and the
       first read have no failure. The sidecar stores it once GitHub refuses
       the push, and the state change that follows raises fileRead. */
    const allowed = draftPrAsk('draft', { opened_seq: 7, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId, state: 'answered',
      decision: 'allow_once', answered_at: closedAt(1), closed_at: closedAt(1), grant: DRAFT_PR_GRANT });
    const first = serveAnswers({ first: { asks: [allowed], next_before: null } });
    const inbox = (fileRead: number) => ({ ...loaded, load: { ...loaded.load, fileRead }, asks: [allowed] });
    const { rerender } = render(<FactoryAgentTab {...props} inbox={inbox(1)} receipt={AGENT} section="history" />);
    const row = await within(await screen.findByRole('region', { name: /^Your answers to / })).findByRole('listitem');
    expect(row).toHaveTextContent('Allowed once');
    expect(row.querySelector('.factory-answer__note')).toBeNull();
    expect(first).toHaveLength(1);

    const second = serveAnswers({ first: { asks: [{ ...allowed, draft_pr: { ...allowed.draft_pr!,
      failure: { missing: 'contents', reason: 'remote: Permission to mindsdb/cowork.git denied.' } } }], next_before: null } });
    rerender(<FactoryAgentTab {...props} inbox={inbox(2)} receipt={AGENT} section="history" />);
    await waitFor(() => expect(within(history()).getByRole('listitem'))
      .toHaveTextContent('Not pushed: this project’s GitHub connection can’t push to mindsdb/cowork.'));
    expect(second).toEqual([`/factory/answers?session_id=${AGENT.sessionId}`]);
  });

  it('reads no answers while a kept view hides it, and reads once when it shows again', async () => {
    const reads = serveAnswers({ first: { asks: [permission], next_before: null } });
    const inbox = (fileRead: number) => ({ ...loaded, load: { ...loaded.load, fileRead } });
    const tab = (fileRead: number, visible: boolean) => <WorkspaceViewShownContext.Provider value={visible}>
      <FactoryAgentTab {...props} inbox={inbox(fileRead)} receipt={AGENT} section="history" />
    </WorkspaceViewShownContext.Provider>;
    const { rerender } = render(tab(1, true));
    await waitFor(() => expect(reads).toHaveLength(1));
    rerender(tab(1, false));
    rerender(tab(2, false));
    rerender(tab(3, false));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(reads).toHaveLength(1);
    rerender(tab(3, true));
    await waitFor(() => expect(reads).toHaveLength(2));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(reads).toHaveLength(2);
  });

  it("reads no answers for the coordinator page's Terminal alone", async () => {
    const reads = serveAnswers({ first: { asks: [permission], next_before: null } });
    render(<FactoryAgentTab {...props} receipt={AGENT} terminalAlone />);
    expect(await screen.findByTestId('terminal')).toBeVisible();
    await act(async () => {});
    expect(reads).toEqual([]);
  });

  it('adds an ask that closes in this window, and reads the first page again for its stored answer', async () => {
    const reads = serveAnswers({ first: { asks: [permission], next_before: null } });
    const { rerender } = render(<FactoryAgentTab {...props} receipt={AGENT} section="history" />);
    await screen.findByRole('tab', { name: 'History 1' });
    const closed = { ...sentBack, handoff: { ...sentBack.handoff!, note: null } };
    rerender(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [closed] }} receipt={AGENT} section="history" />);
    expect(await screen.findByRole('tab', { name: 'History 2' })).toBeVisible();
    await waitFor(() => expect(reads).toHaveLength(2));
  });

  it('pages older answers with Show more and counts N+ while more remain', async () => {
    const reads = serveAnswers({ first: { asks: [sentBack], next_before: CURSOR }, [CURSOR]: { asks: [permission], next_before: null } });
    render(<FactoryAgentTab {...props} receipt={AGENT} section="history" />);
    await screen.findByRole('tab', { name: 'History 1+' });
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByRole('tab', { name: 'History 2' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(reads[1]).toBe(`/factory/answers?session_id=${AGENT.sessionId}&before=${encodeURIComponent(CURSOR)}`);
  });

  it('says when Show more could not load its page, and Try again loads it', async () => {
    const older = { asks: [permission], next_before: null };
    const pages: Record<string, { asks: FactoryAsk[]; next_before: string | null } | Error> = {
      first: { asks: [sentBack], next_before: CURSOR }, [CURSOR]: new Error('offline') };
    serveAnswers(pages);
    render(<FactoryAgentTab {...props} receipt={AGENT} section="history" />);
    await screen.findByRole('tab', { name: 'History 1+' });
    await userEvent.click(screen.getByRole('button', { name: 'Show more' }));
    const alert = await within(history()).findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t load your answers.');
    expect(listed()).toEqual(['sent-back']);
    pages[CURSOR] = older;
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('tab', { name: 'History 2' })).toBeVisible();
    expect(within(history()).queryByRole('alert')).toBeNull();
    expect(listed()).toEqual(['sent-back', 'allowed']);
  });

  it('says when the answers could not load, and Try again reads them again', async () => {
    let fail = true;
    vi.mocked(readFactoryRoute).mockImplementation(async (path: string) => {
      if (!path.startsWith('/factory/answers?')) return { kind: 'body', body: { epoch: 1, as_of_seq: 0 } };
      if (fail) throw new Error('offline');
      return { kind: 'body', body: { asks: [permission], next_before: null } };
    });
    render(<FactoryAgentTab {...props} receipt={AGENT} section="history" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load your answers.');
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await within(screen.getByRole('region', { name: /^Your answers to / })).findByRole('listitem')).toHaveTextContent('Allowed once');
  });
});

describe("an agent's sign-off on its page", () => {
  const review: HostedAgentInfo = { ...AGENT, name: 'review-12', flowAgent: 'review' };
  const atSignOff: InboxWorkItem = { ...item, flow_step: 'review', agent_step: 'sign_off' };
  const idleReview: InboxAgent = { ...agentRow, name: 'review-12', flow_agent: 'review', state: 'idle', group: 'idle', line_code: 'idle' };
  const signedAt = minutesAgo(4);
  const signedLabel = () => 'Signed off today, ' + clockTime(signedAt, currentLocale());
  const gate = ask('gate', { kind: 'sign_off', opened_seq: 6, session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
    handoff: { kind: 'sign_off', flow_agent: 'review', report_written: true }, summary: 'Check the fixes.' });
  /* The fixtures' clock, so a sign-off minutes ago is from today. */
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /* Review's sign-off ask, answered Sign off at `signedAt` with the line
     its own work goes on with, as the events route gives it. */
  function signedOff(sessionId = AGENT.sessionId): WorkItemEvent[] {
    const base = { session_id: sessionId, work_item_id: item.id, harness: 'claude_code', source: 'window' };
    return [{ ...base, seq: 1, kind: 'ask.opened', at: minutesAgo(9), data: { ask_id: 'so-1', kind: 'sign_off' } },
      { ...base, seq: 2, kind: 'ask.answered', at: signedAt, data: { ask_id: 'so-1', decision: 'sign_off', continue_line: true } }];
  }

  function renderPage(row: InboxAgent, workItem = atSignOff, asks: FactoryAsk[] = [], extra: Partial<PageProps> = {}) {
    launch.agents.mockResolvedValue(row.harness === 'claude_code' ? [review] : []);
    const store = createSendQueueStore({
      type: vi.fn(), act: vi.fn(), snapshot: vi.fn(async () => ({ queues: [], returned: [] })), onChanged: () => () => {},
    });
    const answer = vi.fn();
    const page = (next: InboxAgent, more: Partial<PageProps> = extra) => <SendQueueStoreProvider value={store}>
      <FactoryAgentTab {...props} inbox={{ ...inboxWith(snapshot({ work_items: [workItem], sessions: [next] })), asks, answer }}
        receipt={row.harness === 'claude_code' ? review : undefined} section="terminal" {...more} />
    </SendQueueStoreProvider>;
    const view = render(page(row));
    return { ...view, answer, rerender: (next: InboxAgent, more?: Partial<PageProps>) => view.rerender(page(next, more)) };
  }

  const continueReads = () => vi.mocked(readFactoryRoute).mock.calls.filter(([path]) => path.endsWith('/continue'));
  const continuePosts = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).endsWith('/continue'));

  it('offers Continue to an idle Review at its signed-off step, sends the sign-off line once, and goes once Review works', async () => {
    historyEvents = signedOff();
    const view = renderPage(idleReview);
    const card = await screen.findByRole('group', { name: 'Continue Review' });
    expect(card).toHaveTextContent(`You signed off today, ${clockTime(signedAt, currentLocale())}, and Review has not started its next turn.`);
    expect(card).toHaveTextContent('Continue sends Review the line that a sign-off sends, so its next turn starts.');
    expect(screen.getByText(signedLabel()).closest('li')).toHaveAttribute('aria-current', 'step');
    const go = within(card).getByRole('button', { name: 'Continue' });
    await userEvent.click(go);
    await userEvent.click(go);
    expect(continuePosts()).toHaveLength(1);
    expect(continuePosts()[0][1]).toMatchObject({ method: 'POST' });
    expect(launch.deliverSignOff).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, 'so-1');
    expect(go).toHaveAttribute('aria-disabled', 'true');
    view.rerender({ ...idleReview, state: 'working', group: 'working' });
    expect(screen.queryByRole('group', { name: 'Continue Review' })).toBeNull();
  });

  it('says why a refused send typed nothing, and gives the button back', async () => {
    historyEvents = signedOff();
    launch.deliverSignOff.mockResolvedValue({ kind: 'refused', refusal: 'no_agent' });
    renderPage(idleReview);
    const go = within(await screen.findByRole('group', { name: 'Continue Review' })).getByRole('button', { name: 'Continue' });
    await userEvent.click(go);
    expect(await screen.findByRole('alert')).toHaveTextContent('Review isn’t running in a Cowork tab, so Cowork can’t type there.');
    expect(go).not.toHaveAttribute('aria-disabled', 'true');
  });

  /* The Sign off itself moves a Plan whose Linear ticket is due to Create the ticket. */
  it.each([true, false])('offers Continue to a signed-off Plan at Create the ticket only while the ticket can be created (%s)', async possible => {
    const [opened, answered] = signedOff();
    historyEvents = [opened, { ...answered, data: { ...answered.data, linear_ticket_due: true } }];
    const plan: InboxAgent = { ...idleReview, name: 'plan-12', flow_agent: 'start_work', harness: 'codex_engine' };
    renderPage(plan, { ...item, flow_step: 'start_work', agent_step: 'create_ticket', takes_linear_ticket: possible }, [], { section: 'chat' });
    expect(await screen.findByText(signedLabel())).toBeVisible();
    if (possible) expect(await screen.findByRole('group', { name: 'Continue Plan' })).toBeVisible();
    await act(async () => {});
    expect(screen.queryAllByRole('group', { name: 'Continue Plan' })).toHaveLength(possible ? 1 : 0);
    expect(continueReads()).toHaveLength(possible ? 1 : 0);
  });

  it.each([false, true])('keeps the ticket step complete after Build was deferred (linked: %s)', async linked => {
    const [opened, answered] = signedOff();
    historyEvents = [opened, { ...answered, data: { ...answered.data, linear_ticket_due: true } }];
    const plan = { ...idleReview, name: 'plan-12', flow_agent: 'start_work', harness: 'codex_engine' } as const;
    renderPage(plan, { ...item, flow_step: 'start_work', agent_step: 'create_ticket', takes_linear_ticket: false,
      no_ticket_at: minutesAgo(2), no_ticket_by: 'owner',
      sources: linked ? [{ provider: 'linear', ref: 'NW-22', url: 'https://linear.app/northwind/issue/NW-22' }] : [] }, [], { section: 'chat' });
    expect(await screen.findByText(signedLabel())).toBeVisible();
    const choice = screen.getByText(linked ? 'Create the ticket' : 'No ticket');
    expect(choice).toHaveAttribute('data-complete');
    expect(choice.closest('li')).not.toHaveAttribute('aria-current');
    expect(screen.queryByText(linked ? 'No ticket' : 'Create the ticket')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Continue Plan' })).toBeNull();
    expect(continueReads()).toHaveLength(0);
  });

  it('offers no Continue once the sidecar says a turn of Review started since the answer', async () => {
    historyEvents = signedOff();
    continueDue = { due: false, ask_id: null, line: null };
    renderPage(idleReview);
    expect(await screen.findByText(signedLabel())).toBeVisible();
    await waitFor(() => expect(continueReads()).toHaveLength(1));
    await act(async () => {});
    expect(screen.queryByRole('group', { name: 'Continue Review' })).toBeNull();
  });

  it.each([
    ['working', 'working'],
    ['needs_you', 'needs_you'],
    ['stopped', 'stopped'],
  ] as const)('offers no Continue to a %s agent', async (state, group) => {
    historyEvents = signedOff();
    renderPage({ ...idleReview, state, group });
    expect(await screen.findByText(signedLabel())).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Continue Review' })).toBeNull();
  });

  /* The history still ends on the last answer while the new ask's frame is
     on its way, and the agent's row may still read idle. */
  it('offers no Continue while a sign-off ask of the agent is open, though its history still ends on the last answer', async () => {
    historyEvents = signedOff();
    renderPage(idleReview, atSignOff, [gate]);
    expect(await screen.findByRole('button', { name: 'Sign-off needs you. Open the sign-off.' })).toBeVisible();
    await act(async () => {});
    expect(screen.queryByRole('group', { name: 'Continue Review' })).toBeNull();
    expect(continueReads()).toHaveLength(0);
  });

  it('offers no Continue to an Anton agent, whose Sign off offers the next agent instead', async () => {
    historyEvents = signedOff();
    renderPage({ ...idleReview, harness: 'anton' });
    expect(await screen.findByText(signedLabel())).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Continue Review' })).toBeNull();
  });

  it("shows a sign-off answered elsewhere on mount, and Review's old last step as its Sign-off", async () => {
    historyEvents = signedOff();
    renderPage({ ...idleReview, state: 'working', group: 'working' }, { ...atSignOff, agent_step: 'ask_for_reviews' });
    const chip = await screen.findByText(signedLabel());
    expect(chip).toHaveAttribute('data-complete');
    expect(document.querySelector('.factory-agent-tab__steps li:last-child')).toContainElement(chip);
    expect(screen.queryByText(/ask for reviews/i)).toBeNull();
  });

  it("reads no work item history for an agent whose steps have no Sign-off step", async () => {
    renderPage({ ...agentRow, flow_agent: 'answer', state: 'idle', group: 'idle' }, item);
    expect(await screen.findByTestId('terminal')).toBeVisible();
    await act(async () => {});
    expect(vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).includes('/factory/work-items/'))).toHaveLength(0);
  });

  it('opens a waiting sign-off from its step, answers nothing, and offers no Continue', async () => {
    historyEvents = [{ ...signedOff()[0], data: { ask_id: 'gate', kind: 'sign_off' } }];
    const view = renderPage({ ...idleReview, state: 'needs_you', group: 'needs_you' }, atSignOff, [gate]);
    expect(document.querySelector('.factory-agent-tab__header [role="status"]')).toHaveTextContent('Needs you');
    const step = screen.getByRole('button', { name: 'Sign-off needs you. Open the sign-off.' });
    expect(step).toHaveTextContent('Sign-offNeeds you');
    await userEvent.click(step);
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-factory-ask', 'gate'));
    expect(screen.queryByRole('group', { name: 'Continue Review' })).toBeNull();
    expect(view.answer).not.toHaveBeenCalled();
    expect(launch.deliverSignOff).not.toHaveBeenCalled();
  });

  it("shows a hook's sign-off above Terminal and opens its Details without offering a hand-off action", async () => {
    const hook = { ...gate, handoff: null, source: 'hook', harness: 'claude_code', summary: 'The retry change is ready.' } as const;
    const view = renderPage({ ...idleReview, state: 'needs_you', group: 'needs_you' }, atSignOff, [hook]);
    const name = /Sign-off The retry change is ready\.$/;
    const row = await screen.findByRole('group', { name });
    expect(row.compareDocumentPosition(await screen.findByTestId('terminal')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(row).queryByRole('button', { name: /^Sign off/ })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Sign-off needs you. Open the sign-off.' }));
    await waitFor(() => expect(row).toHaveFocus());
    const details = await openDetails(name);
    expect(details.getByText(hook.summary)).toBeVisible();
    expect(details.queryByRole('button', { name: /^Sign off/ })).toBeNull();
    expect(view.answer).not.toHaveBeenCalled();
  });

  it.each([
    ['Sign off', null],
    ['Sign off', { next_agent: null, next_pick: null, goes_on: 'own_work', send_back_to: 'review' }],
  ] as const)('submits a stage hand-off once from its Terminal row’s %s action', async (label, then) => {
    const handoff = { kind: 'sign_off', flow_agent: 'review', report_written: true, then } as const;
    const view = renderPage({ ...idleReview, state: 'needs_you', group: 'needs_you' }, atSignOff, [{ ...gate, source: 'sidecar', handoff }]);
    const row = await screen.findByRole('group', { name: /Check the fixes\.$/ });
    await userEvent.click(screen.getByRole('button', { name: 'Sign-off needs you. Open the sign-off.' }));
    await waitFor(() => expect(row).toHaveFocus());
    expect(view.answer).not.toHaveBeenCalled();
    const primary = within(row).getByRole('button', { name: label });
    expect(primary).toHaveAttribute('aria-keyshortcuts', 'Meta+Enter');
    await userEvent.click(primary);
    expect(view.answer).toHaveBeenCalledExactlyOnceWith('gate', { decision: 'sign_off', opened_seq: 6 });
  });

  it("puts a notification's ask first on the next visit after the Sign-off step opened its own", async () => {
    const notified = ask('notified', { opened_seq: 9, session_id: AGENT.sessionId, agent_name: 'review-12', work_item_id: AGENT.workItemId,
      harness: 'claude_code', storeEpoch: 1, grant: { type: 'command', command: 'touch notified.txt', arguments: [], patch: null, withheld: null, program: null, choices: [], paths: [], hosts: [] } });
    historyEvents = [{ ...signedOff()[0], data: { ask_id: 'gate', kind: 'sign_off' } }];
    const row = { ...idleReview, state: 'needs_you', group: 'needs_you' } as const;
    const view = renderPage(row, atSignOff, [gate, notified]);
    await userEvent.click(await screen.findByRole('button', { name: 'Sign-off needs you. Open the sign-off.' }));
    const gateCard = () => document.querySelector('[data-factory-ask="gate"]')!;
    const notifiedCard = () => document.querySelector('[data-factory-ask="notified"]')!;
    await waitFor(() => expect(gateCard().compareDocumentPosition(notifiedCard()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
    view.rerender(row, { navigation: {}, notification: { kind: 'agent', workItemId: workItemUuid(12), sessionId: AGENT.sessionId,
      askId: 'notified', storeEpoch: 1, openedSeq: 9 } });
    await waitFor(() => expect(notifiedCard().compareDocumentPosition(gateCard()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
  });

  it("opens a Codex · MindsHub agent's waiting sign-off in its Chat", async () => {
    const engineReview = { ...idleReview, harness: 'codex_engine' as const, state: 'needs_you' as const, group: 'needs_you' as const };
    renderPage(engineReview, atSignOff, [{ ...gate, harness: 'codex_engine' }], { section: 'messages' });
    expect(screen.getByRole('tab', { name: 'Messages' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(await screen.findByRole('button', { name: 'Sign-off needs you. Open the sign-off.' }));
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('chat')).toHaveAttribute('data-active', 'true');
  });

  /* An Anton agent's Chat holds its hand-offs as the rows a Claude Code
     agent's page shows above its Terminal, its sign-off's too. */
  it("shows an Anton agent's waiting sign-off as a row in its Chat and opens it from the step", async () => {
    const antonReview = { ...idleReview, harness: 'anton' as const, state: 'needs_you' as const, group: 'needs_you' as const };
    renderPage(antonReview, atSignOff, [{ ...gate, harness: 'anton' }], { section: 'messages' });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign-off needs you. Open the sign-off.' }));
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    const row = await screen.findByRole('group', { name: /Check the fixes\.$/ });
    expect(row).toHaveAttribute('data-factory-ask', 'gate');
    const chat = screen.getByTestId('anton-chat');
    expect(row.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chat).toHaveAttribute('data-projected-questions', '');
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-factory-ask', 'gate'));
  });

  /* Plan's draft takes its Sign off in Details, where the draft shows, so
     an Anton Plan's Details holds both answers, as a Claude Code Plan's does. */
  const antonPlan: InboxAgent = { ...idleReview, name: 'plan-12', flow_agent: 'start_work', harness: 'anton', state: 'needs_you', group: 'needs_you' };
  const planAtSignOff: InboxWorkItem = { ...item, work_kind: 'general', flow_step: 'start_work', agent_step: 'sign_off' };
  const draft = { ...gate, harness: 'anton', summary: 'Line 12 decides it.', handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true } } as const;

  it("answers an Anton Plan's draft with Sign off from its row's Details", async () => {
    const view = renderPage(antonPlan, planAtSignOff, [draft], { section: 'chat' });
    const row = await screen.findByRole('group', { name: /Line 12 decides it\.$/ });
    expect(within(row).queryByRole('button', { name: /^Sign off/ })).toBeNull();
    await userEvent.click(within(row).getByRole('button', { name: /^Details/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Send back' })).toBeEnabled();
    await userEvent.click(within(dialog).getByRole('button', { name: /^Sign off/ }));
    expect(view.answer).toHaveBeenCalledExactlyOnceWith('gate', { decision: 'sign_off', opened_seq: 6 });
  });

  it("sends an Anton Plan's draft back with a note from its row's Details", async () => {
    const view = renderPage(antonPlan, planAtSignOff, [draft], { section: 'chat' });
    const row = await screen.findByRole('group', { name: /Line 12 decides it\.$/ });
    await userEvent.click(within(row).getByRole('button', { name: /^Details/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send back' }));
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Note for the next run' }), 'Pin the link to the commit.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Run again' }));
    expect(view.answer).toHaveBeenCalledExactlyOnceWith('gate', { decision: 'send_back', opened_seq: 6, note: 'Pin the link to the commit.' });
  });

  /* The sidecar opens the next agent's hand-off on the signing agent's
     session, so the agent's page offers it as a Claude Code agent's does. */
  it("offers the next agent's start card on an Anton agent's page after its sign-off", async () => {
    const next = ask('next', { kind: 'next_agent', opened_seq: 7, harness: 'anton', session_id: AGENT.sessionId, work_item_id: AGENT.workItemId,
      summary: 'The answer is ready to write.', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
      proposal: { flow_agent: 'answer', harness: 'anton', launch_mode: null, model: null, effort: null, ultracode: false,
        start_line: 'Answer work item 12.', proposed_by_session_id: null, proposed_by_name: null } });
    const otherAgent = { ...next, ask_id: 'other-agent', session_id: OTHER.sessionId, summary: 'Another agent is done.' };
    renderPage({ ...antonPlan, state: 'idle', group: 'idle' }, { ...planAtSignOff, flow_step: 'answer', agent_step: null }, [next, otherAgent],
      { section: 'chat' });
    const row = await screen.findByRole('group', { name: 'Start Answer? The answer is ready to write.' });
    expect(row).toHaveAttribute('data-factory-ask', 'next');
    expect(screen.queryByText('Another agent is done.')).toBeNull();
  });

  it("reads a Codex · MindsHub writer's folder once for its Chat and its Continue, and holds Continue while another agent has it", async () => {
    historyEvents = signedOff();
    launch.worktreeAuthority.mockResolvedValue({ kind: 'ok', value: { ...AUTHORIZED, authorized: false, held_by: 'build-12', holder_session_id: 'build' } });
    renderPage({ ...idleReview, harness: 'codex_engine' }, atSignOff, [], { section: 'chat' });
    const go = within(await screen.findByRole('group', { name: 'Continue Review' })).getByRole('button', { name: 'Continue' });
    await waitFor(() => expect(screen.getByTestId('chat')).toHaveAttribute('data-authorized', 'false'));
    expect(go).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(go);
    expect(continuePosts()).toHaveLength(0);
    expect(launch.worktreeAuthority).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId);
  });
});

describe("the note Resume on an agent's page", () => {
  const target = { session_id: AGENT.sessionId, work_item_id: item.id, project_id: agentRow.project_id, flow_agent: 'build',
    harness: 'claude_code', state: 'stopped', launch_seq: 5, turn_seq: 4, name: AGENT.name, hook_ready: true, harness_session_id: 'same',
    stopped_at: minutesAgo(10), pid: null, launch_mode: 'own_login', conversation_empty: false, input: 'continue', note: null } as const;
  const preview = (agent: Partial<ResumePreview['agent']> = {}): ResumePreview => ({ revision: 'one', agent: { ...target, ...agent }, coordinator: null });
  const stopped = { harness: 'claude_code', state: 'stopped', group: 'stopped', action_code: 'resume', line_code: null, launch_seq: 5 } as const;
  /* The quit cut a step: the restored agent reads Idle, with Resume's action. */
  const midTurn = { harness: 'claude_code', state: 'idle', group: 'idle', action_code: 'resume', line_code: 'interrupted_step', launch_seq: 5 } as const;
  const resumes = () => screen.queryAllByRole('button', { name: /^Resume/ });
  async function shown(row: Partial<InboxAgent>, hosted: HostedAgentInfo[] = [], extra: Partial<ComponentProps<typeof FactoryAgentTab>> = {}) {
    launch.agents.mockResolvedValue(hosted);
    render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item], sessions: [{ ...agentRow, ...row }] }))} {...extra} />);
    await act(async () => {});
  }
  beforeEach(() => {
    launch.previewStoppedAgent.mockReset();
    launch.previewStoppedAgent.mockResolvedValue(preview());
    launch.continueStoppedAgent.mockReset();
    launch.continueStoppedAgent.mockResolvedValue({ ok: true });
  });

  it("shows one Resume for a stopped agent that exited alone, which opens the note before it continues", async () => {
    await shown(stopped, [{ ...AGENT, launchSeq: 5, running: false, exitCode: 137, resumable: true }]);
    expect(resumes()).toEqual([screen.getByRole('button', { name: 'Resume Build' })]);
    await userEvent.click(screen.getByRole('button', { name: 'Resume Build' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Resume Build' }));
    expect(launch.previewStoppedAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId);
    expect(launch.continueStoppedAgent).not.toHaveBeenCalled();
    expect(launch.resumeAgent).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole('button', { name: 'Resume' }));
    expect(launch.continueStoppedAgent).toHaveBeenCalledExactlyOnceWith(AGENT.sessionId, 'one', [], true);
    expect(launch.resumeAgent).not.toHaveBeenCalled();
  });

  /* The Agents row continues an interrupted agent with no note on its first
     click; the page always shows the note first. */
  it('reviews an interrupted agent with no note before anything continues', async () => {
    launch.previewStoppedAgent.mockResolvedValue(preview({ state: 'interrupted' }));
    await shown({ ...stopped, state: 'interrupted' });
    await userEvent.click(screen.getByRole('button', { name: 'Resume Build' }));
    expect(await screen.findByRole('dialog', { name: 'Resume Build' })).toBeVisible();
    expect(launch.continueStoppedAgent).not.toHaveBeenCalled();
  });

  it('shows one Resume for a restored agent that reads Idle after its quit cut a step', async () => {
    launch.previewStoppedAgent.mockResolvedValue(preview({ state: 'interrupted' }));
    await shown(midTurn, [{ ...AGENT, launchSeq: 5 }]);
    expect(resumes()).toEqual([screen.getByRole('button', { name: 'Resume Build' })]);
    await userEvent.click(screen.getByRole('button', { name: 'Resume Build' }));
    expect(await screen.findByRole('dialog', { name: 'Resume Build' })).toBeVisible();
    expect(launch.continueStoppedAgent).not.toHaveBeenCalled();
  });

  it.each([
    ['an Idle row with no cut step', { ...midTurn, line_code: null }],
    ['a row with no Resume action', { ...stopped, action_code: null }],
    ['a row whose records were deleted', { ...stopped, records_deleted: true }],
  ] as const)('offers no note Resume for %s', async (_, row) => {
    await shown(row, [{ ...AGENT, launchSeq: 5 }]);
    expect(resumes()).toEqual([]);
  });

  it("offers a Codex trust step's own Resume and no note Resume", async () => {
    await shown({ ...stopped, harness: 'codex_tab', trust_step: true, launch_seq: 41 }, [], { section: 'terminal' });
    expect(resumes()).toEqual([within(screen.getByRole('status', { name: RESUME_BAND })).getByRole('button', { name: 'Resume' })]);
  });

  it('offers no note Resume while a running Codex tab shows its trust step', async () => {
    await shown({ ...stopped, harness: 'codex_tab', launch_seq: 41 }, [{ ...AGENT, harness: 'codex_tab', launchSeq: 41, trustStep: true }]);
    expect(screen.queryByRole('button', { name: 'Resume Build' })).toBeNull();
  });

  it('offers no note Resume beside the Start of a Codex tab that still owes its start line', async () => {
    await shown({ ...stopped, harness: 'codex_tab', owes_start_line: true, launch_seq: 41 }, [], { section: 'terminal' });
    expect(screen.getByRole('button', { name: 'Start' })).toBeVisible();
    expect(resumes()).toEqual([]);
  });

  it("offers Start new agent through the note for a row whose transcript is gone, and nothing once it ended", async () => {
    launch.previewStoppedAgent.mockResolvedValue(preview({ replacement: true }));
    const view = render(<FactoryAgentTab {...props} inbox={inboxWith(snapshot({ work_items: [item],
      sessions: [{ ...agentRow, ...stopped, line_code: 'transcript_missing' }] }))} />);
    await act(async () => {});
    expect(resumes()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Start new agent' }));
    expect(await screen.findByRole('textbox', { name: 'Start line' })).toBeVisible();
    expect(launch.continueStoppedAgent).not.toHaveBeenCalled();
    view.unmount();
    await shown({ ...stopped, state: 'done', group: 'ended', action_code: null, line_code: 'transcript_missing' });
    expect(screen.queryByRole('button', { name: 'Start new agent' })).toBeNull();
  });

  it("leaves the note Resume to the coordinator page's title row when its Terminal shows alone", async () => {
    await shown({ ...stopped, flow_agent: 'coordinator', work_item_id: null }, [{ ...AGENT, launchSeq: 5, running: false, exitCode: 137, resumable: true }],
      { terminalAlone: true });
    expect(resumes()).toEqual([]);
    expect(launch.resumeAgent).not.toHaveBeenCalled();
  });
});

/* A lean read leaves a dropped work item out, so the tab asks the store for
   the dropped items while the state lacks its agent's work item, and its
   title then comes back. */
it("asks the store for the dropped items only while the state lacks its agent's work item", () => {
  const followPart = vi.fn<(part: FactoryStateInclude) => () => void>(() => () => {});
  const lacking = inboxWith(snapshot({ work_items: [], sessions: [agentRow] }));
  const view = render(<FactoryAgentTab {...props} inbox={{ ...lacking, load: { ...lacking.load, followPart } }} receipt={AGENT} />);
  expect(followPart).toHaveBeenCalledWith('dropped');
  view.unmount();
  followPart.mockClear();
  render(<FactoryAgentTab {...props} inbox={{ ...loaded, load: { ...loaded.load, followPart } }} receipt={AGENT} />);
  expect(followPart).not.toHaveBeenCalled();
});

/* A next agent's Start card shows its work item's repositories, which a lean
   read leaves out, and keeps Start off until they read. */
it("asks the store for the work items' repositories while the page shows a start that needs a branch", () => {
  const followed = (kind: 'next_agent' | 'question') => {
    const followPart = vi.fn<(part: FactoryStateInclude) => () => void>(() => () => {});
    const start = ask('next', { kind, session_id: AGENT.sessionId, work_item_id: item.id, opened_seq: 12,
      handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
      proposal: { flow_agent: 'build', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, start_line: 'Build it.',
        proposed_by_session_id: null, proposed_by_name: null } });
    render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [start], load: { ...loaded.load, followPart } }} receipt={AGENT} />).unmount();
    return followPart.mock.calls.map(([part]) => part);
  };
  expect(followed('next_agent')).toEqual(['repositories']);
  expect(followed('question')).toEqual([]);
});

/* A lean read leaves the repositories out too, and the checks a sign-off
   shows of the next agent's start read them first. */
it.each([['build', true], [null, false]] as const)("asks the store for the repositories only while the agent's sign-off starts the next agent: %s", (nextAgent, asked) => {
  const followPart = vi.fn<(part: FactoryStateInclude) => () => void>(() => () => {});
  const signOff = ask('sign-off', { kind: 'sign_off', session_id: AGENT.sessionId, work_item_id: AGENT.workItemId, project_id: item.project_id, opened_seq: 7,
    handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true,
      then: { next_agent: nextAgent, goes_on: nextAgent ? null : 'linear_ticket', next_pick: null, send_back_to: 'start_work' } } });
  render(<FactoryAgentTab {...props} inbox={{ ...loaded, asks: [signOff], load: { ...loaded.load, followPart } }} receipt={AGENT} />);
  expect(followPart.mock.calls.some(([part]) => part === 'repositories')).toBe(asked);
});
