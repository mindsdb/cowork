/*
 * The scenes of the work item page boards, as cowork-server would serve
 * them: the snapshot, the work item's events and tray sends, its Library
 * pages and description versions, and the Project's connections. Each
 * scene is one board: WI-Linear-a5-Start, -Draft, -More, -Due, -Account and
 * -Rerun, WI-Linear-a-Activity and R12-Project-Accounts, all with the
 * -eng4813 suffix, and `findings`, the round G boards of WI-Linear-a6 with
 * the -eng5502 suffix (Findings, Edit, Wide and Narrow). Every time is a
 * wall-clock time on Tuesday 1 December 2026 or the day before, in the
 * page's own time zone, so the capture fixes the page's clock at the
 * board's (11:02 AM, 11:14 AM for Rerun, or 4:41 PM for the round G
 * boards) and every label reads as the board prints it.
 * The library scene is ENG-5501's: the flaky login test's finding in Read or
 * Edit, as R8-Reader-Linear-v4, R8-Reader-Wide-v2, R8-Editor-Wide-v2 and
 * R8-Reader-UltraWide draw it, at 11:02 AM on Tuesday 15 December 2026.
 * The wi- scenes are ENG-5776's boards of the rebuilt page, on Build of "Fix
 * the flaky login test" at 11:02 AM on Tuesday 1 December 2026: WI-A4-Working,
 * WI-A6-Terminal and WI-A3-Overview (asks), WI-A5-HandOff-Long, WI-A2-Stopped,
 * and WI-A2-Chat (no terminal), and WI-A5-HandOff on Plan's sign-off, each
 * with the terminal's screen desktop main replays, or the engine agent's chat.
 * factory-work-items.tsx draws a scene.
 */
import { agent, ask, keptAsk, snapshot, workItem } from '../cowork/factory/inbox/inboxFixtures';
import type { InboxAgent, InboxSnapshot, InboxWorkItem } from '../cowork/factory/inbox/inboxModel';
import type { WorkItemRepository } from '../cowork/factory/workItems';
import type { FactoryAsk } from '../cowork/factory/asks/types';
import type { PageDetail, PageVersion } from '../cowork/factory/library/pages';
import type { FactoryProjectConnections } from '../cowork/api';
import type { CodingEvent, CodingSession } from '../cowork/code/api';
import type {
  FlowAgent, SessionEvent, TrayAnchor, TrayNoteList, TraySendRow, TraySendRowNote, WorkItemEvent,
} from '../../shared/factory-contract';
import type { HostedAgentInfo } from '../../shared/factory-launch';
import { SYNC_JOB_ID } from './factory-sample-ids';
import { buildHandoff, LONG_REPOSITORY, picked, START_REPOSITORIES } from './factory-start-repositories';
import { findingsDocumentScene } from './factory-findings-document';
import type { FindingsSyncState } from '../../shared/factory-contract';

/* The scenes of ENG-5776's boards, each a state of Build's stage, or of
   Plan's before it. No board draws wi-long-steps, whose steps run past the
   row. wi-start-build is wi-handoff on three repositories with no branch
   yet: its Start build runs Build's start (factory-build-start.ts). The
   other wi-start- scenes start Build on a work item whose repositories can
   still change: three of the Project's 17, none before Plan's sign-off, and
   one with a 60-character name. */
const FLAKY_SCENES = ['wi-design-stop', 'wi-long-steps', 'wi-working', 'wi-asks', 'wi-draft-pr', 'wi-draft-pr-push', 'wi-handoff', 'wi-handoff-warning', 'wi-handoff-long', 'wi-stopped',
  'wi-no-terminal', 'wi-no-terminal-handoff', 'wi-no-terminal-handoff-long', 'wi-no-terminal-next-long', 'wi-anton', 'wi-anton-build', 'wi-sent-back',
  'wi-signed-off', 'wi-review-sign-off', 'wi-start-build', 'wi-start-repositories', 'wi-start-no-repository', 'wi-start-long-repository'] as const;
/* The D-DraftPR boards' description, longer than the ten lines the card shows. */
const DRAFT_PR_BODY = `## What changes
The sync job tries a failed call again, up to **three times**, with a longer wait each time. The status line shows each try’s number and its wait.
- **Waits:** 1, 2 and 4 seconds, so a nightly run loses 7 seconds at most.
- **Timeout:** each try keeps the API client’s own timeout.
- **Giving up:** the status line shows the last error, and the job ends as failed.
- **Logs:** one line for each try.

## Where the tries come from
The status line reads them from the server’s [sync attempts field](https://github.com/example/sync-service/pull/418).

## Tests
- A run with no retry.
- A run that retried twice, then finished.
- A run that gave up after \`tries: 3\`.`;
type FlakySceneName = (typeof FLAKY_SCENES)[number];

export const SCENES = ['start', 'wi-starting', 'plan-handoff', 'draft', 'more', 'due', 'account', 'activity', 'project', 'rerun', 'close', 'findings', 'library',
  'repo-ask', 'repo-bases', 'repo-prs', 'repo-parts', 'cut-off', 'parts', 'parts-failed', 'parts-linear', 'findings-document', ...FLAKY_SCENES] as const;
export type SceneName = (typeof SCENES)[number];

export function isScene(value: string | null): value is SceneName {
  return SCENES.some(scene => scene === value);
}

export interface Scene {
  snapshot: InboxSnapshot;
  /* The work item whose page the scene opens, and whose events `events` are. */
  workItemId: string;
  /* The work item's events, oldest first, as the events route serves them. */
  events: WorkItemEvent[];
  /* The tray sends made from the work item's pages. */
  sends: TraySendRow[];
  pages: PageDetail[];
  /* The User story's versions, newest first, and each one's body. */
  versions: PageVersion[];
  versionBody: (version: number, pageId?: string) => string;
  findingsSync?: FindingsSyncState;
  /* All the Project's repositories, including ones the work item didn't take. */
  projectRepositories?: WorkItemRepository[];
  /* Whether the scene takes a sign-off, a save of the work item's repositories
     and a branch check (factory-start-repositories.ts). */
  startRepositories?: boolean;
  /* The Project's connections read, or null for a 404. */
  connections: FactoryProjectConnections | null;
  /* The tray of the Library page the scene opens, or null for a 404. */
  tray: TrayNoteList | null;
  /* The current agent's tab in desktop main's registry, with the screen its
     terminal replays, or null where no hosted agent runs. */
  terminal: SceneTerminal | null;
  /* The current agent's chat events, as the session events route serves them. */
  chatEvents: SessionEvent[];
  /* An engine agent's Code task and its events, as the coding routes serve them. */
  coding: SceneCoding | null;
  /* An Anton agent's conversation, as the conversation routes serve it. */
  conversation?: SceneConversation;
  /* The work item's closed asks, newest first, as the answers route serves
     them; none where the scene leaves it out. */
  answers?: FactoryAsk[];
  /* The next agent's ask that the scene's sign-off opens. */
  nextAsk?: FactoryAsk;
  /* That agent, as it runs once its launch answered. */
  startedAgent?: InboxAgent;
}

export interface SceneTerminal {
  agent: HostedAgentInfo;
  /* What the terminal shows at `cols` columns, as Claude Code draws it:
     one page of output, with its rules across the width. */
  screen: (cols: number) => string;
  /* A text the agent's send queue holds until it resumes, or null. */
  queued: string | null;
}

export interface SceneCoding {
  session: CodingSession;
  events: CodingEvent[];
}

export interface SceneConversation {
  id: string;
  messages: { id: string; role: 'user' | 'assistant'; content: string }[];
}

/* What a scene without a hosted agent or an engine agent serves. */
const NO_SESSION = { terminal: null, chatEvents: [], coding: null } satisfies Pick<Scene, 'terminal' | 'chatEvents' | 'coding'>;

/* What a scene draws besides its name, for the library scene: the long page
   R8-Reader-UltraWide draws with a diagram, a list, a code block and a table,
   and the page without your answered comment, whose thread the reader draws
   in a margin beside the text. For the findings scene: Plan, Build and Review
   each with every chip a row can hold, which no board draws. */
export interface SceneOptions {
  longPage?: boolean;
  noComment?: boolean;
  fullChips?: boolean;
  findingsState?: FindingsSyncState['state'];
  /* Seven repositories on wi-start-build, one with a name of 60 characters. */
  manyRepositories?: boolean;
  /* Plan's harness on a scene of its sign-off, in place of Claude Code.
     Neither has a Terminal, and an engine agent's Chat draws the hand-off too. */
  planOn?: PlanHarness;
}
export const PLAN_HARNESSES = ['codex_engine', 'anton'] as const;
export type PlanHarness = (typeof PLAN_HARNESSES)[number];

/* A wall-clock time in the page's own time zone: `day` 0 is Tue 1 Dec 2026,
   -1 the Monday before it. */
function at(day: number, hours: number, minutes: number): string {
  return new Date(2026, 11, 1 + day, hours, minutes).toISOString();
}
const tue = (hours: number, minutes: number) => at(0, hours, minutes);
const mon = (hours: number, minutes: number) => at(-1, hours, minutes);
/* Within 4:38 PM the boards order three things: Review's PR #812 findings
   page at 4:38:00, its note to the User story 10 seconds later, then the
   backoff agent's start 10 seconds after that, so Activity lists the start
   above the note. The capture's clock is 4:41:30, so all three read
   "3 min ago" and the sign-off ask of 4:39 reads "2 min ago", as the boards
   draw them. */
const at438 = (seconds: number) => new Date(Date.parse(tue(16, 38)) + seconds * 1000).toISOString();
const reviewNoteAt = at438(10);
const backoffAt = at438(20);

const RETRY_SOURCE = { provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' } as const;
const RETRY_REPOSITORY = {
  resource_id: 'res-mindsdb/cowork', repo: 'mindsdb/cowork', base_branch: 'staging', branch_created_at: mon(9, 52),
  tier_key: 'github.com/mindsdb/cowork',
};

/* The sync job as the approved base, WI-Linear-a5-eng5362, draws it: Build
   waits on its plan, Plan finished on Monday, and an Anton agent
   idles. Each scene changes what its board changes. */
const retry = workItem(12, {
  id: SYNC_JOB_ID, title: 'Add retry to the sync job', work_kind: 'feature', notes_page_id: 'note', priority: 1, due: '2026-12-04',
  flow_step: 'build', agent_step: 'plan', sources: [RETRY_SOURCE], branch: 'feat/add-retry-sync-job',
  session_ids: ['retry-start', 'build', 'answer'], created_at: mon(8, 38), updated_at: tue(11, 0), changed_seq: 120,
});
const retryStart = agent('retry-start', retry.id, {
  name: 'Plan', flow_agent: 'start_work', group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' },
  launched_at: mon(9, 14), state_since: mon(9, 52), last_signal_at: mon(9, 52),
});
const build = agent('build', retry.id, {
  group: 'needs_you', state: 'needs_you', launched_at: mon(9, 52), state_since: tue(11, 0), last_signal_at: tue(11, 0),
  pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' },
});
const anton = agent('answer', retry.id, {
  harness: 'anton', name: 'Ask about retry limits', flow_agent: 'ask_about', group: 'idle', state: 'idle',
  pick: { model: 'claude-sonnet-5-5', effort: null }, launched_at: tue(10, 56), state_since: tue(10, 59), last_signal_at: tue(10, 59),
});
const planAsk = ask('plan', {
  kind: 'plan_review', session_id: 'build', work_item_id: retry.id, agent_name: 'Build', source: 'sidecar',
  handoff: { kind: 'plan', flow_agent: 'build', report_written: false }, plan: 'Retry three times with backoff.',
  parts: [], answerable_in: ['inbox'], summary: 'Retry three times with backoff.', opened_at: tue(11, 0),
});

/* The rest of the side bar: the flaky login test waits on Review's fix
   plan, three work items run, one idles on Debug and two are to-dos. */
const login = workItem(18, {
  title: 'Fix the flaky login test', work_kind: 'feature', flow_step: 'review', agent_step: 'fix_plan',
  session_ids: ['login-start', 'login-build', 'review'], changed_seq: 110,
});
const loginAgents = [
  agent('login-start', login.id, { name: 'Plan', flow_agent: 'start_work', group: 'ended', state: 'done' }),
  agent('login-build', login.id, { group: 'ended', state: 'done' }),
];
const review = (waitedSince: string) => agent('review', login.id, {
  name: 'Review', flow_agent: 'review', group: 'needs_you', state: 'needs_you', state_since: waitedSince,
});
const fixPlan = (openedAt: string) => ask('fix-plan', {
  kind: 'plan_review', session_id: 'review', work_item_id: login.id, agent_name: 'Review', summary: 'Approve the fix plan?', opened_at: openedAt,
});
const running = ([
  { title: 'Document the Library tray', flow_step: 'start_work', agent_step: 'draft', since: tue(10, 31) },
  { title: 'Speed up the test suite', flow_step: 'review', agent_step: 'push_fixes', since: tue(10, 13) },
  { title: 'Login test is flaky on CI', flow_step: 'start_work', agent_step: 'draft', since: tue(10, 57) },
] as const).map(({ since, ...fields }, index) => {
  const item = workItem(30 + index, { ...fields, session_ids: ['running-' + index], changed_seq: 100 - index });
  return { item, agent: agent('running-' + index, item.id, { flow_agent: fields.flow_step, state_since: since }) };
});
const exportItem = workItem(36, {
  title: 'The export times out on big projects', work_kind: 'debug', flow_step: 'debug', agent_step: 'find_cause',
  session_ids: ['export-debug'], changed_seq: 90,
});
const exportDebug = agent('export-debug', exportItem.id, {
  name: 'Debug', flow_agent: 'debug', group: 'idle', state: 'idle', state_since: mon(16, 20),
});
const todos = [
  workItem(40, { title: 'Rotate the staging deploy key', state: 'draft', flow_step: 'start_work', agent_step: null, work_kind: null,
    created_at: mon(9, 10), changed_seq: 80 }),
  workItem(41, { title: 'Look into the login test flake', state: 'draft', flow_step: 'start_work', agent_step: null, work_kind: null,
    created_at: tue(8, 15), changed_seq: 81 }),
];

/* The work items and agents every scene's side bar draws besides the sync
   job, with the flaky login test waiting since `loginWait`. */
function others(loginWait: string) {
  return {
    work_items: [login, ...running.map(row => row.item), exportItem, ...todos] satisfies InboxWorkItem[],
    sessions: [...loginAgents, review(loginWait), ...running.map(row => row.agent), exportDebug] satisfies InboxAgent[],
    open_asks: [fixPlan(loginWait)] satisfies FactoryAsk[],
  };
}

function cost(sessionId: string, usd: number, minutes: number) {
  return { session_id: sessionId, usd_priced: usd, unpriced_requests: 0, usd_list: null, working_seconds: minutes * 60, served_by: [],
    cost_unavailable: false };
}

/* The pages the sync job lists, and its User story with the State that
   Build wrote. */
const DESCRIPTION = 'The sync job gives up after one timeout, so a slow API call leaves the nightly import half done. '
  + 'Add a retry with backoff: three tries, and log each one with its wait.';
const BUILD_NOTE = 'The API client already has a timeout setting, so the retry wraps the call and keeps that timeout.';

function page(id: string, title: string, body: string, kind: PageDetail['kind'], fields: Partial<PageDetail> = {}): PageDetail {
  return {
    page_id: id, title, kind, project_id: 'p1', project_name: 'general', work_item_id: retry.id, work_item_title: retry.title,
    writer_name: 'Build', writer_flow_agent: 'build', writer_session_id: 'build', updated_at: tue(9, 40), read_at: null, asked: null,
    path: id + '.md', version: 1, head_version: 1, trashed_at: null, file_missing: false, file_state: 'ok', body_markdown: body, ...fields,
  };
}
function pagesWith(note: boolean): PageDetail[] {
  return [
    page('calls-api', 'Where the sync job calls the API', '## Where it calls\n\nThe sync job calls the API once per batch.', 'findings'),
    page('gives-up', 'The sync job gives up after one timeout', '## What I found\n\nThe sync job stops after its first timeout.', 'findings', {
      writer_name: 'Plan', writer_flow_agent: 'start_work', writer_session_id: 'retry-start', updated_at: mon(9, 47),
    }),
    page('note', 'Add retry to the sync job', versionBody(note ? 2 : 1), 'user_story', {
      writer_name: null, writer_flow_agent: null, writer_session_id: null, version: note ? 2 : 1, head_version: note ? 2 : 1,
      updated_at: note ? tue(10, 50) : mon(8, 38),
    }),
  ];
}
const userVersion: PageVersion = {
  page_id: 'note', version: 1, sha256: 'a', base_version: null, actor: { kind: 'user', id: 'owner' }, summary: null, restored_from: null,
  created_at: mon(8, 38),
};
const buildVersion: PageVersion = {
  page_id: 'note', version: 2, sha256: 'b', base_version: 1, actor: { kind: 'session', id: 'build' }, actor_name: 'Build',
  summary: null, restored_from: null, created_at: tue(10, 50),
};
const versionBody = (version: number) => (version === 2 ? DESCRIPTION + '\n\n## State\n\n' + BUILD_NOTE : DESCRIPTION);

/* Your comment on Plan's finding, with its passage, your note and
   Plan's reply. */
function commentSend(createdAt: string): TraySendRow {
  const passage: TraySendRowNote = {
    note_id: 'note-1', line: 3, note: 'Does this hold for the hourly job too?',
    anchor: { page_id: 'gives-up', version: 1, block_line: 3, quote: 'a slow API call leaves the nightly import half done', end_quote: null,
      prefix: '', suffix: '' },
  };
  return {
    send_id: 'send-1', page_id: 'gives-up', project_id: 'p1', session_id: 'retry-start', agent_name: 'start-work-3f9a1c2e', state: 'resolved',
    reason: null, note_count: 1, created_at: createdAt, updated_at: createdAt, read_at: createdAt, answered_at: createdAt, resolved_at: createdAt,
    reply: 'Yes. Both jobs share the same sync call, so the fix covers both.', answered_version: 1, closed: true, notes: [],
    work_item_id: retry.id, sent_notes: [passage], sent_message: null,
  };
}

/* An event as the events route serves it. */
function event(seq: number, kind: string, when: string, sessionId: string | null, data: Record<string, unknown> = {}, source = 'sidecar',
  harness: string | null = null): WorkItemEvent {
  return { seq, kind, at: when, session_id: sessionId, work_item_id: retry.id, harness, source, data };
}
const launching = (seq: number, when: string, sessionId: string, name: string, flowAgent: string, model: string, effort: string | null,
  harness = 'claude_code') => event(seq, 'session.launching', when, sessionId, { name, flow_agent: flowAgent, model, effort }, 'launcher', harness);
/* An agent's step report: the work item's step moves on from `old`, which
   the stage row reads as the time `old` was done. */
const stepMoved = (seq: number, when: string, old: string, next: string) =>
  event(seq, 'work_item.changed', when, null, { agent_step: { old, new: next } }, 'mcp');

/* Plan's launch and end, Build's launch, and Ask about retry limits'
   launch: the base's history. */
const baseEvents = [
  launching(10, mon(9, 14), 'retry-start', 'Plan', 'start_work', 'claude-opus-5-5', 'high'),
  event(11, 'session.ended', mon(9, 52), 'retry-start', { reason: 'exit' }),
  launching(12, mon(9, 52), 'build', 'Build', 'build', 'claude-opus-5-5', 'xhigh'),
  launching(13, tue(10, 56), 'answer', 'Ask about retry limits', 'ask_about', 'claude-sonnet-5-5', null, 'anton'),
];

const CONNECTIONS: FactoryProjectConnections = {
  connections: [{ provider: 'github', name: 'Northwind work' }, { provider: 'github', name: 'Personal' }, { provider: 'linear', name: 'Northwind' }],
  repository_connections: { [RETRY_REPOSITORY.resource_id]: null },
  linear_team: 'ENG',
};

/* WI-Linear-a5-eng5362: the More, Due and Account boards' scene at 11:02 AM. */
function baseScene(): Scene {
  const rest = others(tue(10, 28));
  return {
    snapshot: snapshot({
      work_items: [retry, ...rest.work_items], sessions: [build, retryStart, anton, ...rest.sessions], open_asks: [planAsk, ...rest.open_asks],
      session_costs: [cost('build', 3_100_000, 29), cost('retry-start', 620_000, 38), cost('answer', 60_000, 3)],
    }),
    workItemId: retry.id, events: baseEvents, sends: [commentSend(tue(10, 52))], pages: pagesWith(true), versions: [buildVersion, userVersion],
    versionBody, connections: null, tray: null, ...NO_SESSION,
  };
}

/* The sync job's Build split into parts, at 11:02 AM. `parts` is
   WI-Linear-a5-Parts-eng5362: Build and its part a work, part b finished at
   10:17 AM. `parts-failed` is C-Parts: part c stopped at 10:24 AM on two
   failing tests, and Build needs you. `parts-linear` is C-PartsLinear,
   C-Parts with each part's Linear sub-issue. Ask about retry limits ended,
   as the boards draw it. */
function partsScene(name: 'parts' | 'parts-failed' | 'parts-linear'): Scene {
  const base = baseScene();
  const rest = others(tue(10, 28));
  const failed = name !== 'parts';
  const behaviors = { a: 'Retry the fetch with backoff', b: 'Make the row write safe to repeat', c: 'Log each retry with its wait' };
  const labels = failed ? (['a', 'b', 'c'] as const) : (['a', 'b'] as const);
  const states = { a: 'running', b: 'done', c: 'failed' } as const;
  const parts: InboxWorkItem['parts'] = labels.map((label, index) => ({
    label, behavior: behaviors[label], repository_ids: [RETRY_REPOSITORY.resource_id], low_hours: 1, high_hours: 2,
    session_id: 'build-' + label, branch: 'feat/add-retry-sync-job-' + label, ticket_ref: name === 'parts-linear' ? 'NW-' + (140 + index) : null,
    state: states[label], agent_step: null, failure: label === 'c' ? '2 tests fail on a 503' : null,
  }));
  const partPick = (effort: string) => ({ model: 'claude-opus-5-5', effort, ultracode: true, launch_mode: 'own_login' as const });
  const partAgents: Record<'a' | 'b' | 'c', InboxAgent> = {
    a: agent('build-a', retry.id, { part_label: 'a', launched_at: tue(10, 50), state_since: tue(10, 50), last_signal_at: tue(11, 1), pick: partPick('high') }),
    b: agent('build-b', retry.id, { part_label: 'b', group: 'ended', state: 'done', launched_at: tue(10, 2), state_since: tue(10, 17),
      last_signal_at: tue(10, 17), pick: partPick('medium') }),
    c: agent('build-c', retry.id, { part_label: 'c', group: 'ended', state: 'failed', launched_at: tue(10, 3), state_since: tue(10, 24),
      last_signal_at: tue(10, 24), pick: partPick('medium') }),
  };
  const ownBuild: InboxAgent = failed
    ? { ...build, line_code: null }
    : { ...build, group: 'working', state: 'working', state_since: tue(10, 33), line_code: null };
  const endedAnton: InboxAgent = { ...anton, group: 'ended', state: 'done' };
  const item: InboxWorkItem = { ...retry, agent_step: 'code', parts, session_ids: [...retry.session_ids, ...labels.map(label => 'build-' + label)] };
  return {
    ...base,
    snapshot: snapshot({
      ...base.snapshot,
      work_items: [item, ...rest.work_items],
      sessions: [ownBuild, ...labels.map(label => partAgents[label]), retryStart, endedAnton, ...rest.sessions],
      open_asks: rest.open_asks,
      /* Build's own agent and its parts add up to the boards' $3.10 and 29 min. */
      session_costs: [failed ? cost('build', 1_700_000, 12) : cost('build', 2_000_000, 15), cost('build-a', 600_000, 8), cost('build-b', 500_000, 6),
        ...(failed ? [cost('build-c', 300_000, 3)] : []),
        cost('retry-start', 620_000, 38), cost('answer', 60_000, 3)],
    }),
    events: [...baseEvents,
      launching(14, tue(10, 2), 'build-b', 'Build', 'build', 'claude-opus-5-5', 'medium'),
      event(15, 'session.ended', tue(10, 17), 'build-b', { reason: 'exit' }),
      launching(16, tue(10, 50), 'build-a', 'Build', 'build', 'claude-opus-5-5', 'high')],
  };
}

/* The Project also holds a second queue, so the queue PR needs its
   owner. A PR linked by the user can belong to a repository outside it. */
function repositoryScene(name: 'repo-bases' | 'repo-prs' | 'repo-parts'): Scene {
  const base = name === 'repo-prs' ? startScene() : name === 'repo-parts' ? partsScene('parts') : baseScene();
  const [job, ...others] = base.snapshot.work_items;
  const repository = (repo: string, branch: string): WorkItemRepository => ({
    resource_id: 'res-' + repo, repo, base_branch: branch, tier_key: 'github.com/' + repo,
    branch_created_at: name === 'repo-bases' ? null : mon(9, 52),
  });
  const sync = repository('northwind-labs/sync', 'main');
  const queue = repository('northwind-labs/queue', 'release/2.x');
  const projectRepositories = [queue, repository('northwind-tools/queue', 'main'), sync];
  const parts = job.parts.map(part => ({ ...part, repository_ids: part.label === 'a'
    ? [sync.resource_id, queue.resource_id] : [sync.resource_id] }));
  const prs: InboxWorkItem['prs'] = name === 'repo-prs' ? [
    { ...job.prs[0], repo: queue.repo, state: 'open', ci: 'pending' },
    { ...job.prs[0], repo: sync.repo, number: 41 },
    { ...job.prs[0], repo: 'northwind-docs/synchronization-integration-compatibility-notes', number: 19,
      branch: 'docs/retry', linked_by: 'user', state: 'merged', ci: 'none' },
  ] : [];
  const item = { ...job, repositories: [sync, queue], parts, prs };
  return { ...base, projectRepositories, snapshot: { ...base.snapshot, work_items: [item, ...others] } };
}

/* WI-Linear-a5-Start: Build signed off and idle since 11:00 AM with PR #812,
   your Not now on Review's Next agent ask, and nothing open on the sync job. */
function startScene(): Scene {
  const base = baseScene();
  const rest = others(tue(10, 28));
  const item: InboxWorkItem = { ...retry, agent_step: 'sign_off', done_stage_session: 'build',
    close_handoff: { session_id: 'build', sign_off_seq: 20, next_agent: 'review', handoff_seq: null }, prs: [{ repo: 'mindsdb/cowork', number: 812, branch: 'feat/add-retry-sync-job',
    session_id: 'build', linked_by: 'branch' as const, merge_after: [], state: 'draft' as const, ci: 'passing' as const }] };
  const idleBuild = { ...build, group: 'idle' as const, state: 'idle' as const, state_since: tue(11, 0) };
  return {
    ...base,
    snapshot: snapshot({ ...base.snapshot, work_items: [item, ...rest.work_items], sessions: [idleBuild, retryStart, anton, ...rest.sessions],
      open_asks: rest.open_asks }),
    events: [
      ...baseEvents,
      event(20, 'ask.opened', tue(11, 0), 'build', { ask_id: 'sign-off', kind: 'sign_off', handoff: { kind: 'sign_off', flow_agent: 'build' } }),
      event(21, 'ask.answered', tue(11, 1), 'build', { ask_id: 'sign-off', decision: 'sign_off' }, 'window'),
      event(22, 'ask.opened', tue(11, 1), 'build', { ask_id: 'next-review', kind: 'next_agent', handoff: { kind: 'next', flow_agent: 'build' } }),
      event(23, 'ask.answered', tue(11, 1), 'build', { ask_id: 'next-review', decision: 'not_now' }, 'window'),
    ],
  };
}

/* Plan's signed draft with the open Start Build ask. */
function planHandoffScene(): Scene {
  const base = baseScene();
  const rest = others(tue(10, 28));
  const plan = { ...retryStart, group: 'idle' as const, state: 'idle' as const, state_since: tue(11, 0) };
  const item: InboxWorkItem = { ...retry, work_kind: 'small_fix', flow_step: 'start_work', agent_step: 'sign_off', session_ids: [plan.session_id],
    done_stage_session: plan.session_id, start_sign_off: { session_id: plan.session_id, linear_ticket_due: false },
    close_handoff: { session_id: plan.session_id, sign_off_seq: 20, next_agent: 'build', handoff_seq: 22 } };
  const next = ask('start-build', { session_id: plan.session_id, work_item_id: item.id, agent_name: 'Plan', kind: 'next_agent',
    opened_seq: 22, opened_at: tue(11, 0), answerable_in: ['inbox'], summary: 'Add a retry with backoff.', source: 'sidecar',
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { flow_agent: 'build', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
      start_line: 'Build the signed-off retry plan.', proposed_by_session_id: plan.session_id, proposed_by_name: 'Plan' } });
  return { ...base, snapshot: snapshot({ work_items: [item, ...rest.work_items], sessions: [plan, ...rest.sessions],
    open_asks: [next, ...rest.open_asks] }),
    events: [baseEvents[0], event(20, 'ask.opened', tue(10, 59), plan.session_id, { ask_id: 'sign-off', kind: 'sign_off' }),
      event(21, 'ask.answered', tue(11, 0), plan.session_id, { ask_id: 'sign-off', decision: 'sign_off' }, 'window'),
      event(22, 'ask.opened', tue(11, 0), plan.session_id, { ask_id: next.ask_id, kind: next.kind, handoff: next.handoff })] };
}

/* WI-Linear-a5-Rerun: at 11:14 AM. You started Review at 11:02 AM and ended
   it with End agent at 11:13 AM, before it handed off, so its ended card is
   open. You commented at 11:04 AM. */
function rerunScene(): Scene {
  const start = startScene();
  const rest = others(tue(10, 28));
  const startItem = start.snapshot.work_items[0];
  const item: InboxWorkItem = { ...startItem, close_handoff: null, done_stage_session: null, flow_step: 'review', agent_step: 'fix_plan', session_ids: [...retry.session_ids, 'retry-review'],
    updated_at: tue(11, 13) };
  const idleBuild = { ...build, group: 'idle' as const, state: 'idle' as const, state_since: tue(11, 0) };
  const reviewAgent = agent('retry-review', retry.id, {
    name: 'Review', flow_agent: 'review', group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' },
    launched_at: tue(11, 2), state_since: tue(11, 13), last_signal_at: tue(11, 13),
  });
  const endedCard = ask('ended-review', {
    kind: 'next_agent', opened_seq: 26, session_id: 'retry-review', work_item_id: retry.id, agent_name: 'Review', source: 'sidecar',
    handoff: { kind: 'ended', flow_agent: 'review', report_written: false }, summary: 'Review ended without a hand-off.',
    answerable_in: ['inbox'], opened_at: tue(11, 13),
  });
  return {
    ...start,
    snapshot: snapshot({
      work_items: [item, ...rest.work_items], sessions: [idleBuild, retryStart, anton, reviewAgent, ...rest.sessions],
      open_asks: [endedCard, ...rest.open_asks],
      session_costs: [cost('build', 3_100_000, 29), cost('retry-start', 620_000, 38), cost('retry-review', 480_000, 11), cost('answer', 60_000, 3)],
    }),
    events: [
      ...start.events.filter(row => row.seq !== 23),
      event(23, 'ask.answered', tue(11, 2), 'build', { ask_id: 'next-review', decision: 'start' }, 'window'),
      launching(24, tue(11, 2), 'retry-review', 'Review', 'review', 'claude-opus-5-5', 'high'),
      event(25, 'session.ended', tue(11, 13), 'retry-review', { reason: 'end_agent' }, 'launcher'),
      event(26, 'ask.opened', tue(11, 13), 'retry-review', { ask_id: 'ended-review', kind: 'next_agent',
        handoff: { kind: 'ended', flow_agent: 'review' } }),
    ],
    sends: [commentSend(tue(11, 4))],
  };
}

/* WI-Linear-a5-Rerun-eng4813-close-eng5588: at 11:16 AM. Review, the flow's
   last agent, asked for its sign-off at 11:12 AM, you ended it at 11:13 AM,
   and you signed it off at 11:15 AM, so the page offers Close in the Start
   card's place. */
function closeScene(): Scene {
  const rerun = rerunScene();
  return {
    ...rerun,
    snapshot: { ...rerun.snapshot, work_items: rerun.snapshot.work_items.map(row => (row.id === retry.id
      ? { ...row, agent_step: 'sign_off' as const, done_stage_session: 'retry-review', updated_at: tue(11, 15) } : row)),
    open_asks: rerun.snapshot.open_asks.filter(row => row.ask_id !== 'ended-review') },
    events: [
      ...rerun.events.filter(row => row.seq < 25),
      event(25, 'ask.opened', tue(11, 12), 'retry-review', { ask_id: 'review-sign-off', kind: 'sign_off',
        handoff: { kind: 'sign_off', flow_agent: 'review' } }),
      event(26, 'session.ended', tue(11, 13), 'retry-review', { reason: 'end_agent' }, 'launcher'),
      event(27, 'ask.answered', tue(11, 15), 'retry-review', { ask_id: 'review-sign-off', decision: 'sign_off' }, 'window'),
    ],
  };
}

/* ENG-5761's WI-AddRepo-Ask at 11:02 AM: Plan ran 9:14 to 9:52 AM today,
   and Build, running since 9:52 AM on mindsdb/cowork-server, has asked since
   11:01 AM to add mindshub_frontend. The side bar lists two work items in
   progress and one to-do, as the board does. */
function repoAskScene(): Scene {
  const base = baseScene();
  const rest = others(tue(10, 28));
  const server = { ...RETRY_REPOSITORY, resource_id: 'res-mindsdb/cowork-server', repo: 'mindsdb/cowork-server',
    tier_key: 'github.com/mindsdb/cowork-server' };
  const pr = { repo: server.repo, number: 812, branch: 'feat/add-retry-sync-job', session_id: 'build', linked_by: 'branch' as const,
    merge_after: [], state: 'draft' as const, ci: 'passing' as const };
  const item: InboxWorkItem = { ...retry, agent_step: null, repositories: [server], prs: [pr], session_ids: ['retry-start', 'build'],
    updated_at: tue(11, 1) };
  const plan = { ...retryStart, name: 'Plan', launched_at: tue(9, 14), state_since: tue(9, 52), last_signal_at: tue(9, 52) };
  const waiting = { ...build, state_since: tue(11, 1), last_signal_at: tue(11, 1) };
  const request = { resource_id: 'res-mindsdb/mindshub_frontend', name: 'mindshub_frontend', repo: 'mindsdb/mindshub_frontend',
    reason: 'The Imports page lives there, and it should show each retry.' };
  const addRepo = ask('add-repo', {
    kind: 'repository_add', session_id: 'build', work_item_id: retry.id, agent_name: 'Build', source: 'mcp', answerable_in: ['inbox'],
    summary: 'Add mindshub_frontend', opened_at: tue(11, 1), opened_seq: 24, repository_add: request,
  });
  const flaky = running[2].item.id;
  const shown = {
    work_items: rest.work_items.filter(row => row.id !== flaky && row.id !== todos[1].id),
    sessions: rest.sessions.filter(row => row.work_item_id !== flaky),
  };
  const pages = pagesWith(true).map(row => row.page_id === 'calls-api' ? { ...row, updated_at: tue(10, 5) }
    : row.page_id === 'gives-up' ? { ...row, writer_name: 'Plan' } : row);
  return {
    ...base,
    snapshot: snapshot({
      work_items: [item, ...shown.work_items], sessions: [waiting, plan, ...shown.sessions],
      /* Review's fix plan as its Claude Code hook opens it, which the side bar reads as "Review's plan is ready". */
      open_asks: [addRepo, ...rest.open_asks.map(row => ({ ...row, source: 'hook' as const, harness: 'claude_code' as const, summary: 'ExitPlanMode',
        plan: 'Wait for the session cookie, not a fixed 500 ms.' }))],
      session_costs: [cost('build', 3_100_000, 72), cost('retry-start', 620_000, 38)],
    }),
    events: [
      launching(10, tue(9, 14), 'retry-start', 'Plan', 'start_work', 'claude-opus-5-5', 'high'),
      event(11, 'session.ended', tue(9, 52), 'retry-start', { reason: 'exit' }),
      launching(12, tue(9, 52), 'build', 'Build', 'build', 'claude-opus-5-5', 'xhigh'),
      event(24, 'ask.opened', tue(11, 1), 'build', { ask_id: addRepo.ask_id, kind: addRepo.kind, repository_add: request }),
    ],
    pages,
  };
}

/* ENG-5583's R7-Asks-Kept at 11:02 AM: Build on the sync job, past Build
   plan, holds three cut-off requests, newest first: a plan a restart cut
   at 11:00 AM, a question a quit cut at 10:46 AM, and a draft PR request
   the ten-minute limit cut at 10:31 AM. */
function cutOffScene(): Scene {
  const base = repoAskScene();
  const own = { session_id: 'build', work_item_id: retry.id, agent_name: 'Build', answerable_in: ['inbox' as const] };
  const askAgainOnly = { actions: ['ask_again' as const, 'dismiss' as const], answer_max_chars: null };
  const cut = [
    keptAsk('kept-plan', {
      kept_from: 'build-plan', original_kind: 'plan_review', original_opened_at: tue(11, 0), cut: 'restart', ...askAgainOnly,
      shown: { shows: 'plan', plan_truncated: true, plan: "1. Wrap the sync job's API call in `withRetry`: three tries, waits of 1, 2 and 4 seconds.\n"
        + '2. Log each retry with its wait.\n3. Add tests for no retry, two retries and a give-up.' },
    }, { ...own, summary: 'Approve the plan?', opened_at: tue(11, 0) }),
    keptAsk('kept-question', {
      kept_from: 'build-question', original_opened_at: tue(10, 46), cut: 'quit', answer_max_chars: 4000,
      shown: { shows: 'questions', questions: [{ text: 'Should the third try wait longer than the second?', multi_select: false,
        is_other: true, options: [] }] },
    }, { ...own, summary: 'Should the third try wait longer than the second?', opened_at: tue(10, 46) }),
    keptAsk('kept-draft-pr', {
      kept_from: 'build-draft-pr', original_kind: 'reaches_people', original_opened_at: tue(10, 31), cut: 'timeout', ...askAgainOnly,
      answer_may_have_reached: true,
      shown: { shows: 'draft_pr', draft_pr: { repo: 'mindsdb/cowork', head: 'feat/add-retry-sync-job', base: 'staging',
        title: 'Add retry to the sync job' } },
    }, { ...own, summary: 'Open a draft PR?', opened_at: tue(10, 31) }),
  ];
  return {
    ...base,
    snapshot: { ...base.snapshot, open_asks: [...cut, ...base.snapshot.open_asks.filter(row => row.ask_id !== 'add-repo')] },
    events: base.events.filter(row => row.seq < 24),
  };
}

/* WI-Linear-a5-Draft: the sync job as a Draft that no agent has started,
   created Monday with its ticket and kind, before any priority or due date. */
function draftScene(): Scene {
  const rest = others(tue(10, 28));
  const item: InboxWorkItem = { ...retry, state: 'draft', flow_step: 'start_work', agent_step: null, priority: 0, due: null, branch: null,
    session_ids: [], work_kind_fixed: false, changed_seq: 79 };
  return {
    snapshot: snapshot({ work_items: [item, ...rest.work_items], sessions: rest.sessions, open_asks: rest.open_asks }),
    workItemId: retry.id, events: [], sends: [], pages: [pagesWith(false)[2]], versions: [userVersion], versionBody, connections: null,
    tray: null, ...NO_SESSION,
  };
}

/* WI-Linear-a5-Account: the base, with mindsdb/cowork in a Project that
   uses two GitHub connections and binds the repository to neither. */
function accountScene(): Scene {
  const base = baseScene();
  return {
    ...base,
    snapshot: { ...base.snapshot, work_items: base.snapshot.work_items.map(item => (item.id === retry.id
      ? { ...item, repositories: [RETRY_REPOSITORY] } : item)) },
    connections: CONNECTIONS,
  };
}

/* WI-Linear-a-Activity: Plan ran twice (8:41 to 9:05 AM, then 9:14 to
   9:52 AM), you stopped Build's first run at 10:31 AM and ended it at
   10:32 AM, and its second run started at 10:36 AM and waits on its plan. */
function activityScene(): Scene {
  const base = baseScene();
  const rest = others(tue(10, 28));
  const firstStart = agent('retry-start-1', retry.id, {
    name: 'Plan', flow_agent: 'start_work', group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' },
    launched_at: mon(8, 41), state_since: mon(9, 5),
  });
  const firstBuild = agent('build-1', retry.id, {
    group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' }, launched_at: mon(9, 52),
    state_since: mon(10, 32),
  });
  const secondBuild = { ...build, launched_at: mon(10, 36) };
  const item = { ...retry, session_ids: ['retry-start-1', 'retry-start', 'build-1', 'build', 'answer'] };
  return {
    ...base,
    snapshot: snapshot({
      ...base.snapshot,
      work_items: [item, ...rest.work_items],
      sessions: [firstStart, retryStart, firstBuild, secondBuild, anton, ...rest.sessions],
      session_costs: [cost('build', 2_460_000, 20), cost('build-1', 640_000, 9), cost('retry-start', 440_000, 26), cost('retry-start-1', 180_000, 12),
        cost('answer', 60_000, 3)],
    }),
    events: [
      launching(1, mon(8, 41), 'retry-start-1', 'Plan', 'start_work', 'claude-opus-5-5', 'high'),
      event(2, 'session.ended', mon(9, 5), 'retry-start-1', { reason: 'exit' }),
      launching(10, mon(9, 14), 'retry-start', 'Plan', 'start_work', 'claude-opus-5-5', 'high'),
      event(11, 'session.ended', mon(9, 52), 'retry-start', { reason: 'exit' }),
      launching(12, mon(9, 52), 'build-1', 'Build', 'build', 'claude-opus-5-5', 'xhigh'),
      event(14, 'stop.requested', mon(10, 31), 'build-1', { attempt_id: 'stop-1' }, 'window'),
      event(15, 'stopped', mon(10, 31), 'build-1', { attempt_id: 'stop-1' }),
      event(16, 'session.ended', mon(10, 32), 'build-1', { reason: 'end_agent' }, 'launcher'),
      event(17, 'ask.opened', mon(10, 32), 'build-1', { ask_id: 'ended-build', kind: 'next_agent', handoff: { kind: 'ended', flow_agent: 'build' } }),
      event(18, 'ask.answered', mon(10, 35), 'build-1', { ask_id: 'ended-build', decision: 'rerun' }, 'window'),
      event(19, 'ask.opened', mon(10, 35), 'build-1', { ask_id: 'redo-build', kind: 'next_agent',
        handoff: { kind: 'next', flow_agent: 'build', redo_of: 'build-1' } }),
      launching(20, mon(10, 36), 'build', 'Build', 'build', 'claude-opus-5-5', 'xhigh'),
      launching(21, tue(10, 56), 'answer', 'Ask about retry limits', 'ask_about', 'claude-sonnet-5-5', null, 'anton'),
    ],
  };
}

/* R12-Project-Accounts: Project settings for "beta", opened from the account
   line on mindsdb/cowork's picker, over the work items list. */
function projectScene(): Scene {
  return accountScene();
}

/* The round G boards' ticket, as the Edit board's source holds it. The
   Story's first two lines end in two spaces, a hard break, so its three
   lines read as three. */
const TICKET = `## Story

**As a** Northwind admin who runs the nightly import  
**I want** the sync job to retry a slow API call  
**So that** one timeout doesn’t leave the import half done

## What happens today

The sync job gives up after one timeout, so a slow API call leaves the nightly import half done. The next run starts again from the first row.

## What should happen

- The job retries a timeout or a 503 three times, and waits 1, 2 and 4 seconds between tries.
- Each retry logs its try number and its wait.
- The row write is an upsert on the record ID, so a retry never writes a row twice.

\`\`\`mermaid
flowchart LR
  A[Fetch a page] --> B{Timeout or 503?}
  B -- no --> C[Upsert the rows]
  B -- yes --> D[Wait 1, 2, 4 s]
  D -- try again --> A
  D -- 3 tries --> E[Fail the run]
\`\`\`

## Scope

- **In scope:** the nightly job’s fetch in \`src/sync/job.ts\`, and its tests.
- **Out of scope:** the API client’s own timeout, and the hourly job.

## Acceptance criteria

- [ ] A timeout on the first try succeeds on the second, and the import finishes.
- [ ] Three 503s in a row fail the run with the last error.
- [ ] Regression test: a retry after a partial write leaves one row per record ID.
- [ ] Negative: a 400 is not retried.`;
const REVIEW_NOTE = 'The backoff had no upper wait, and a 400 was retried. Both fixes are on PR #812.';
/* The User story's Markdown at a version: the ticket, then the State that
   Build wrote and Review replaced. */
const ticketBody = (version: number) => (version === 1 ? TICKET : TICKET + '\n\n## State\n\n' + (version === 2 ? BUILD_NOTE : REVIEW_NOTE));

/* WI-Linear-a6-Findings, -Edit, -Wide and -Narrow (round G) at 4:41 PM:
   Plan ran this morning, you signed Build off at 2:16 PM, Review pushed two
   fixes to PR #812 and has waited on your sign-off since 4:39 PM, an Anton
   agent asks about the backoff cap, and another idles. Four findings notes,
   newest first, and the ticket with Review's State. */
function findingsScene(): Scene {
  const rest = others(tue(16, 7));
  const pr = { repo: 'mindsdb/cowork', number: 812, branch: 'feat/add-retry-sync-job', session_id: 'build', linked_by: 'branch' as const,
    merge_after: [], state: 'draft' as const, ci: 'passing' as const };
  const item: InboxWorkItem = { ...retry, flow_step: 'review', agent_step: 'sign_off', prs: [pr],
    session_ids: ['retry-start', 'build', 'review-12', 'answer', 'backoff'], updated_at: tue(16, 39) };
  const plan = agent('retry-start', retry.id, {
    name: 'Plan', flow_agent: 'start_work', group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' },
    launched_at: tue(9, 14), state_since: tue(9, 52), last_signal_at: tue(9, 52),
  });
  const doneBuild = { ...build, group: 'ended' as const, state: 'done' as const, launched_at: tue(9, 52), state_since: tue(14, 17),
    last_signal_at: tue(14, 17) };
  const reviewAgent = agent('review-12', retry.id, {
    name: 'Review', flow_agent: 'review', group: 'needs_you', state: 'needs_you', pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' },
    launched_at: tue(15, 31), state_since: tue(16, 39), last_signal_at: tue(16, 39),
  });
  const limits = { ...anton, launched_at: tue(15, 57), state_since: tue(16, 0), last_signal_at: tue(16, 0) };
  const backoff = agent('backoff', retry.id, {
    harness: 'anton', name: 'Ask about the backoff cap', flow_agent: 'ask_about', group: 'working',
    state: 'working', pick: { model: 'claude-sonnet-5-5', effort: null }, launched_at: backoffAt, state_since: backoffAt,
    last_signal_at: tue(16, 41),
  });
  const signOff = ask('review-sign-off', {
    kind: 'sign_off', session_id: 'review-12', work_item_id: retry.id, agent_name: 'Review', source: 'sidecar',
    handoff: { kind: 'sign_off', flow_agent: 'review', report_written: true }, answerable_in: ['inbox'],
    summary: 'Review pushed 2 fixes to PR #812.', opened_at: tue(16, 39), opened_seq: 21,
  });
  /* A findings page. An Anton agent runs no flow, so its page names no flow
     agent. */
  const finding = (id: string, title: string, writer: string, flowAgent: FlowAgent | null, sessionId: string, updatedAt: string) =>
    page(id, title, '## What I found\n\n' + title + '.', 'findings', {
      writer_name: writer, writer_flow_agent: flowAgent, writer_session_id: sessionId, updated_at: updatedAt,
    });
  const versions: PageVersion[] = ([
    { ...userVersion },
    { ...buildVersion, created_at: tue(14, 41) },
    { page_id: 'note', version: 3, sha256: 'c', base_version: 2, actor: { kind: 'session', id: 'review-12' }, actor_name: 'Review',
      summary: null, restored_from: null, created_at: reviewNoteAt },
  ] satisfies PageVersion[]).reverse();
  return {
    snapshot: snapshot({
      work_items: [item, ...rest.work_items], sessions: [reviewAgent, backoff, limits, doneBuild, plan, ...rest.sessions],
      open_asks: [signOff, ...rest.open_asks],
      session_costs: [cost('build', 3_100_000, 88), cost('review-12', 1_480_000, 30), cost('retry-start', 620_000, 22), cost('answer', 60_000, 3),
        cost('backoff', 40_000, 3)],
    }),
    events: [
      launching(10, tue(9, 14), 'retry-start', 'Plan', 'start_work', 'claude-opus-5-5', 'high'),
      event(11, 'session.ended', tue(9, 52), 'retry-start', { reason: 'exit' }),
      launching(12, tue(9, 52), 'build', 'Build', 'build', 'claude-opus-5-5', 'xhigh'),
      event(13, 'ask.opened', tue(14, 15), 'build', { ask_id: 'build-sign-off', kind: 'sign_off', handoff: { kind: 'sign_off', flow_agent: 'build' } }),
      event(14, 'ask.answered', tue(14, 16), 'build', { ask_id: 'build-sign-off', decision: 'sign_off' }, 'window'),
      event(15, 'session.ended', tue(14, 17), 'build', { reason: 'exit' }),
      event(16, 'ask.opened', tue(14, 17), 'build', { ask_id: 'next-review', kind: 'next_agent', handoff: { kind: 'next', flow_agent: 'build' } }),
      event(17, 'ask.answered', tue(15, 31), 'build', { ask_id: 'next-review', decision: 'start' }, 'window'),
      launching(18, tue(15, 31), 'review-12', 'Review', 'review', 'claude-opus-5-5', 'high'),
      launching(19, tue(15, 57), 'answer', 'Ask about retry limits', 'ask_about', 'claude-sonnet-5-5', null, 'anton'),
      launching(20, backoffAt, 'backoff', 'Ask about the backoff cap', 'ask_about', 'claude-sonnet-5-5', null, 'anton'),
      event(21, 'ask.opened', tue(16, 39), 'review-12', { ask_id: 'review-sign-off', kind: 'sign_off',
        handoff: { kind: 'sign_off', flow_agent: 'review' } }),
    ],
    sends: [],
    pages: [
      finding('pr-812', 'PR #812: the backoff had no upper wait, and a 400 was retried', 'Review', 'review', 'review-12', tue(16, 38)),
      finding('limits', 'Retry limits: three tries stay under the API’s rate limit', 'Ask about retry limits', null, 'answer', tue(16, 0)),
      finding('calls-api', 'Where the sync job calls the API', 'Build', 'build', 'build', tue(14, 15)),
      finding('gives-up', 'The sync job gives up after one timeout', 'Plan', 'start_work', 'retry-start', tue(9, 50)),
      page('note', 'Add retry to the sync job', ticketBody(3), 'user_story', {
        writer_name: null, writer_flow_agent: null, writer_session_id: null, version: 3, head_version: 3, updated_at: reviewNoteAt,
      }),
    ],
    versions, versionBody: ticketBody, connections: null, tray: null, workItemId: retry.id, ...NO_SESSION,
  };
}

/* The findings scene with a row's most chips on Plan, Build and Review: the
   harness and model, Xhigh, Ultracode and four open asks each. */
function fullChipsScene(): Scene {
  const base = findingsScene();
  const full = ['retry-start', 'build', 'review-12'];
  const asks = full.flatMap(id => [1, 2, 3, 4].map(n => ask(`${id}-ask-${n}`, {
    kind: 'question', session_id: id, work_item_id: retry.id, opened_at: tue(16, 39),
  })));
  return {
    ...base,
    snapshot: {
      ...base.snapshot,
      sessions: base.snapshot.sessions.map(session => full.includes(session.session_id)
        ? { ...session, pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' } } : session),
      open_asks: [...base.snapshot.open_asks.filter(row => !full.includes(row.session_id ?? '')), ...asks],
    },
  };
}

/* A wall-clock time in December, in the page's own time zone. */
function december(day: number, hours: number, minutes: number, year = 2026): string {
  return new Date(year, 11, day, hours, minutes).toISOString();
}

/* ENG-5501's finding on the flaky login test, which Build wrote. */
export const FINDING_ID = 'login-flake';
export const LOGIN_ID = login.id;

const FINDING_FOUND = '17 of 20 runs passed. In the three that failed, every failure follows a login response with an empty `Set-Cookie` header. '
  + 'The test isn’t flaky: the cookie parser throws.';
const FINDING_STANDS = 'Part b is done. The header still arrives empty when the session store is down, so part a stays open.';
const FINDING_RECOMMEND = 'Keep both parts, and run the login test 50 times before review.';
const FINDING_CHECKED = 'I ran `pnpm test login --repeat 20` on the branch and logged each response’s headers.';

/* The four sections, as R8-Reader-Linear-v4, R8-Reader-Wide-v2 and
   R8-Editor-Wide-v2 draw them. */
const SHORT_FINDING = [
  '## What I found', FINDING_FOUND, '## Where it stands', FINDING_STANDS, '## What I recommend', FINDING_RECOMMEND,
  '## How I checked', FINDING_CHECKED,
].join('\n\n') + '\n';

/* R8-Reader-UltraWide's longer page: a second paragraph, a diagram, a list,
   a code block and a table. */
const LONG_FINDING = [
  '## What I found', FINDING_FOUND,
  'The parser splits the header on semicolons and takes the first pair as the session cookie. An empty header leaves it no pair to take, '
    + 'so it reads a name from nothing and throws a `TypeError` before the test reaches its first assertion. The runner counts that throw '
    + 'as a failed login, which is why the test looked flaky and not broken: the header is empty only when the session store answers after '
    + 'the login response is already written, and that happened in 3 of the 20 runs. All three failed runs show the same stack, and none of '
    + 'the 17 runs that passed received an empty header.',
  '```mermaid\nflowchart LR\n  login[POST /login] --> late[the session store answers late] --> empty[an empty Set-Cookie header]'
    + ' --> throws[parseCookie throws] --> fails[the login test fails]\n```',
  '## Where it stands', FINDING_STANDS,
  '- Part a, the empty header: open. The session store’s timeout is set outside this repository, and this work item does not change it.\n'
    + '- Part b, the parser: done. `parseCookie` returns no session for an empty header, and a new test covers that case.',
  '## What I recommend', FINDING_RECOMMEND,
  '## How I checked', FINDING_CHECKED,
  '```bash\npnpm test login --repeat 20 --reporter json > runs.json\n'
    + 'jq -r \'.runs[] | select(.status == "failed") | [.index, .test, .login.status, .login.ms, .store.ms, .login.headers["set-cookie"], '
    + '.error.name, .error.at] | @tsv\' runs.json\n```',
  'The three runs that failed:',
  [
    '| Run | Test | Login response | Session store answered | Set-Cookie | What happened |',
    '| --- | --- | --- | --- | --- | --- |',
    '| 4 | login.spec, second case | 200 in 0.4 s | after 1.9 s | empty | The store answered 1.5 s after the login response was written, '
      + 'so the header left empty. `parseCookie` threw a `TypeError` before the first assertion. |',
    '| 11 | login.spec, second case | 200 in 0.4 s | after 2.3 s | empty | The same path. The store took 2.3 s, the longest of the three, '
      + 'and the retry in the test’s setup never ran, because the parser had already thrown. |',
    '| 17 | login.spec, second case | 200 in 0.5 s | after 2.1 s | empty | The same path. This run also logged the store’s timeout warning '
      + '40 ms before the response, which is how I matched each empty header to a late answer. |',
  ].join('\n'),
].join('\n\n') + '\n';

/* A passage of the finding's head version as the reader anchors it: its
   words and the words beside them, on the line of the paragraph that holds
   it. */
function findingAnchor(body: string, quote: string, prefix: string, suffix: string): TrayAnchor {
  const blockLine = body.split('\n').findIndex(line => line.includes(quote.slice(0, 20))) + 1;
  return { page_id: FINDING_ID, version: 4, block_line: blockLine, quote, end_quote: null, prefix, suffix };
}

/* ENG-5501's boards: the finding, read on Tuesday 15 December 2026 at
   11:02 AM. Build saved its head on Saturday at 9:02 PM, you restored
   version 1 on 5 December, and Build saved version 2 a year before. Your
   comment on "17 of 20 runs passed" has Build's answer, and two notes wait
   in the tray. The side bar is the base scene's, with its two waits ending
   at 11:02 AM. */
function libraryScene({ longPage = false, noComment = false }: SceneOptions): Scene {
  const base = baseScene();
  const rest = others(december(15, 10, 28));
  const body = longPage ? LONG_FINDING : SHORT_FINDING;
  const finding = page(FINDING_ID, 'Login flake: the cookie parser throws on an empty Set-Cookie header', body, 'findings', {
    work_item_id: login.id, work_item_title: login.title, writer_session_id: 'login-build', path: 'login-flake.md', version: 4,
    head_version: 4, updated_at: december(12, 21, 2), read_at: december(15, 10, 40),
  });
  const readsCookie = page('reads-cookie', 'Where the login test reads the cookie', '## Where it reads\n\nThe test reads the cookie once.',
    'findings', { work_item_id: login.id, work_item_title: login.title, writer_session_id: 'login-build', updated_at: december(11, 16, 5) });
  const saved = (version: number, createdAt: string, fields: Partial<PageVersion> = {}): PageVersion => ({
    page_id: FINDING_ID, version, sha256: String(version), base_version: version > 1 ? version - 1 : null,
    actor: { kind: 'session', id: 'login-build' }, actor_name: 'Build', summary: null, restored_from: null, created_at: createdAt, ...fields,
  });
  const comment: TraySendRowNote = {
    note_id: 'login-note-0', line: 3, note: 'Did all three failures hit the same test?',
    anchor: findingAnchor(body, '17 of 20 runs passed', '', '. In the three that failed'),
  };
  const sent: TraySendRow = {
    send_id: 'login-send-1', page_id: FINDING_ID, project_id: 'p1', session_id: 'login-build', agent_name: 'Build', state: 'answered',
    reason: null, note_count: 1, created_at: december(13, 9, 40), updated_at: december(13, 9, 52), read_at: december(13, 9, 41),
    answered_at: december(13, 9, 52), resolved_at: null,
    reply: 'Yes. All three are the second case in login.spec, each right after an empty Set-Cookie.', answered_version: 4, closed: false,
    notes: [], work_item_id: login.id, sent_notes: [comment], sent_message: null,
    passages: [{ note_id: comment.note_id, anchor: comment.anchor, line: comment.line, resolved_version: 4, number: 1 }],
  };
  return {
    ...base,
    snapshot: snapshot({
      ...base.snapshot,
      work_items: [retry, ...rest.work_items],
      sessions: [{ ...build, state_since: december(15, 11, 0), last_signal_at: december(15, 11, 0) }, retryStart, anton, ...rest.sessions],
      open_asks: [{ ...planAsk, opened_at: december(15, 11, 0) }, ...rest.open_asks],
    }),
    sends: noComment ? [] : [sent],
    pages: [finding, readsCookie, ...pagesWith(true)],
    versions: [
      saved(4, december(12, 21, 2), { summary: 'added How I checked' }),
      saved(3, december(5, 16, 18), { actor: { kind: 'user', id: 'owner' }, actor_name: undefined, restored_from: 1 }),
      saved(2, december(5, 10, 41, 2025)),
      saved(1, december(5, 10, 12, 2025)),
    ],
    versionBody: () => body,
    tray: {
      notes: [
        { note_id: 'login-note-1', page_id: FINDING_ID, project_id: 'p1', note: 'Is this only on staging?', created_at: december(14, 18, 3),
          anchor: findingAnchor(body, 'every failure follows a login response with an empty Set-Cookie header', 'In the three that failed, ',
            '. The test isn’t flaky') },
        { note_id: 'login-note-2', page_id: FINDING_ID, project_id: 'p1', note: null, created_at: december(14, 18, 5),
          anchor: findingAnchor(body, 'the session store is down', 'The header still arrives empty when ', ', so part a stays open.') },
      ],
      writer: { session_id: 'login-build', agent_name: 'Build', harness: 'claude_code' },
      returned: null,
    },
  };
}

/* ENG-5776's boards: Build on "Fix the flaky login test" (NW-131, High,
   Small fix, fix/flaky-login-test) at 11:02 AM. Plan wrote the plan and
   was signed off at 10:10 AM, Build started then and stands at Code, and
   its ask, if any, opened at 11:00 AM, so it reads "2 min". The side bar is
   the base's, with the sync job's plan ready at 11:00 AM too. */
const FLAKY_NOTE_ID = 'login-note';
const FLAKY_BRANCH = 'fix/flaky-login-test';
const FLAKY_SOURCE = { provider: 'linear', ref: 'NW-131', url: 'https://linear.app/northwind/issue/NW-131' } as const;
const flaky = workItem(18, {
  title: 'Fix the flaky login test', work_kind: 'small_fix', notes_page_id: FLAKY_NOTE_ID, priority: 2, due: '2026-12-03',
  flow_step: 'build', agent_step: 'code', sources: [FLAKY_SOURCE], branch: FLAKY_BRANCH,
  session_ids: ['login-start', 'login-build'], created_at: mon(16, 20), updated_at: tue(11, 0), changed_seq: 125,
});
const flakyPlan = agent('login-start', flaky.id, {
  name: 'Plan', flow_agent: 'start_work', group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' },
  launched_at: tue(9, 46), state_since: tue(10, 10), last_signal_at: tue(10, 10),
});
const flakyBuild = agent('login-build', flaky.id, {
  pick: { model: 'claude-opus-5-5', effort: 'xhigh', launch_mode: 'own_login' }, launched_at: tue(10, 10), state_since: tue(10, 10),
  last_signal_at: tue(11, 0),
});

/* The work item's document, as the boards draw it: a paragraph, then Plan,
   Decisions, Change log and Findings, which the agents keep up to date. */
const FLAKY_NOTE = `The login test fails about one run in six on CI. Every failure follows a login response with an empty \`Set-Cookie\` header: the cookie parser throws, and the test is right.

## Plan

1. Return no cookie when the header is empty.
2. Add a regression test: a login with an empty header passes.
3. Run the login test 50 times before Review.

## Decisions

- **Fix the parser, not the test.** The server can send an empty header, so the test caught a real bug.
- **Leave the session store alone.** Its empty header is a separate bug, so it gets its own work item.

## Change log

- Plan, 10:08 AM: wrote the plan and the finding below.
- Build, 10:31 AM: \`parseSetCookie\` returns no cookie on an empty header.
- Build, 10:36 AM: added the test “logs in when Set-Cookie is empty”.
- Build, 10:44 AM: ran the login test 50 times, and all 50 passed.

## Findings

- [Login flake: the cookie parser throws on an empty Set-Cookie header](library:${FINDING_ID})
- [Where the login test reads the session cookie](library:reads-cookie)
`;

/* Plan's draft, which its sign-off shows: the work item's title over the
   document's first paragraph and its plan. */
const PLAN_DRAFT = `# ${flaky.title}\n\n` + FLAKY_NOTE.slice(0, FLAKY_NOTE.indexOf('## Decisions')).trim();

/* Claude Code's screen, in its own colors: a step's dot, a dim line, a
   diff's added line, and the input box with its mode line under it. */
const SGR = '\x1b[';
const dim = (text: string) => `${SGR}2m${text}${SGR}0m`;
const green = (text: string) => `${SGR}32m${text}${SGR}0m`;
const stepDot = (text: string) => `${SGR}36m●${SGR}0m ${text}`;
const inputBox = (cols: number) => [dim('─'.repeat(cols)), `${SGR}36m❯${SGR}0m `, dim('─'.repeat(cols)), `  ${dim('manual mode on · ? for shortcuts')}`];
const START_LINE = `${SGR}36m❯${SGR}0m Build Plan’s plan for Fix the flaky login test (NW-131).`;
/* Build's steps up to its last run of the login test, which `run` ends. */
function buildSteps(run: string[]): string[] {
  return [
    START_LINE,
    '',
    stepDot('Read the plan, src/auth/cookie.ts and tests/auth/login.spec.ts'),
    stepDot('Bash(pnpm test login --repeat 20)'),
    '  17 passed, 3 failed',
    `  ${dim('Each failure follows an empty Set-Cookie header.')}`,
    '',
    stepDot('Update(src/auth/cookie.ts)'),
    `  ${dim('Updated src/auth/cookie.ts with 3 additions')}`,
    `  ${dim('41')}     export function parseSetCookie(header: string) {`,
    `  ${green('42 +       if (!header.trim()) {')}`,
    `  ${green('43 +         return null;')}`,
    `  ${green('44 +       }')}`,
    `  ${dim('45')}       const [pair, ...attrs] = header.split(';');`,
    '',
    stepDot('Update(tests/auth/login.spec.ts)'),
    `  ${dim('Added the test “logs in when Set-Cookie is empty”')}`,
    '',
    stepDot('Bash(pnpm test login --repeat 50)'),
    ...run,
  ];
}
/* Plan's run, up to its sign-off, as WI-A5-HandOff's terminal draws it. */
const PLAN_SCREEN = [
  `${SGR}36m❯${SGR}0m Plan Fix the flaky login test (NW-131).`,
  '',
  stepDot('Read the ticket, src/auth/cookie.ts and tests/auth/login.spec.ts'),
  stepDot('Bash(pnpm test login --repeat 20)'),
  '  17 passed, 3 failed',
  `  ${dim('Each failure follows an empty Set-Cookie header.')}`,
  '',
  stepDot('The test isn’t flaky: the cookie parser throws on an empty Set-Cookie header.'),
  '',
  '  The plan:',
  '  1. In parseSetCookie, return no cookie when the header is empty.',
  '  2. Add a regression test: a login with an empty header passes.',
  '  3. Run the login test 50 times before Review.',
  '',
  '  I wrote a finding: “Login flake: the cookie parser throws on an empty Set-Cookie header”. The plan is on the work item’s page. '
    + 'I’m waiting for your sign-off.',
  '',
  dim('Worked for 6m 40s'),
];
const ASKED = [
  `  ${green('50 of 50 runs passed')}`,
  '',
  stepDot('The fix holds: all 50 runs pass on the branch. Before I hand off to Review: should CI retry the login test 3 or 5 times? '
    + 'Other CI tests retry 3 times; 5 hides more flakes.'),
  '',
  dim('Worked for 14m 2s'),
];
const FLAKY_SCREENS: Readonly<Record<'working' | 'asks' | 'handoff' | 'stopped' | 'plan', string[]>> = {
  working: [...buildSteps([`  ${dim('⎿  Running…')}`]), '', `${SGR}33m✻${SGR}0m Running the login test 50 times… ${dim('(48s · esc to interrupt)')}`],
  asks: buildSteps(ASKED),
  handoff: [
    ...buildSteps(ASKED.slice(0, 1)),
    '',
    `${SGR}36m❯${SGR}0m 3`,
    '',
    stepDot('Update(.github/workflows/ci.yml)'),
    `  ${dim('Updated .github/workflows/ci.yml with 1 addition')}`,
    stepDot('Bash(pnpm lint && pnpm test)'),
    `  ${green('All checks passed')}`,
    stepDot('Update(docs/auth.md)'),
    `  ${dim('Added a line on empty Set-Cookie headers')}`,
    '',
    stepDot('Build is done: the fix, its test, CI’s retry of 3, and the docs. I’m waiting for your sign-off.'),
    '',
    dim('Worked for 21m 4s'),
  ],
  stopped: buildSteps([`  ${dim('⎿  Interrupted by user')}`]),
  plan: PLAN_SCREEN,
};

/* The agent's tab in desktop main's registry: a running Claude Code agent
   in its own worktree, or, stopped, one whose process ended. */
function flakyTerminal(screen: keyof typeof FLAKY_SCREENS, row: InboxAgent = flakyBuild): SceneTerminal {
  const stopped = screen === 'stopped';
  return {
    agent: {
      harness: 'claude_code', launchMode: 'own_login', sessionId: row.session_id, launchSeq: 1, name: row.flow_agent + '-' + flaky.id.slice(0, 8),
      flowAgent: row.flow_agent, workItemId: flaky.id, cliVersion: '2.1.337', model: 'claude-opus-5-5', effort: row.pick?.effort ?? 'xhigh', ultracode: false,
      permissionMode: null, cwd: '/Users/alex/.cowork-factory/worktrees/fix-flaky-login-test', commit: null, running: !stopped,
      exitCode: stopped ? 0 : null,
    },
    screen: cols => ['', ...FLAKY_SCREENS[screen], '', ...(stopped ? [] : inputBox(cols)), ''].join('\r\n'),
    queued: stopped ? 'also log the header when the parse fails' : null,
  };
}

/* Build's chat, as the session events route serves its turn: the start
   line, the steps the terminal shows, and the reply that asks. */
function flakyChatEvent(seq: number, minute: number, event: Pick<SessionEvent, 'kind' | 'data'>): SessionEvent {
  return { seq, at: tue(10, minute), session_id: flakyBuild.session_id, harness: 'claude_code', source: 'hook', prompt_id: null,
    partial_fields: [], ...event } as SessionEvent;
}
const flakyTool = (seq: number, minute: number, toolName: string, input: Record<string, string>, output: string | null) =>
  flakyChatEvent(seq, minute, { kind: 'tool.used', data: { tool_name: toolName, tool_use_id: 'toolu_' + seq, turn_index: 1, success: true, input,
    output, from_agent: false, measurement_source: 'hook' } });
const FLAKY_CHAT: SessionEvent[] = [
  flakyChatEvent(1, 10, { kind: 'conversation.started', data: { opened_by: 'startup' } }),
  flakyChatEvent(2, 10, { kind: 'turn.started', data: { turn_index: 1, opened_by: 'start_line', command: null, spans: [],
    prompt: 'Build Plan’s plan for Fix the flaky login test (NW-131).' } }),
  /* Build reports each step it reaches (step_done), which the Chat heads its runs with. */
  flakyTool(3, 10, 'mcp__cowork__step_done', { agent_step: 'plan' }, null),
  flakyTool(4, 12, 'Read', { file_path: 'src/auth/cookie.ts' }, null),
  flakyTool(5, 13, 'Read', { file_path: 'tests/auth/login.spec.ts' }, null),
  flakyTool(6, 16, 'Bash', { command: 'pnpm test login --repeat 20' }, '17 passed, 3 failed'),
  flakyTool(7, 18, 'mcp__cowork__step_done', { agent_step: 'code' }, null),
  flakyTool(8, 31, 'Edit', { file_path: 'src/auth/cookie.ts' }, null),
  flakyTool(9, 36, 'Edit', { file_path: 'tests/auth/login.spec.ts' }, null),
  flakyTool(10, 44, 'Bash', { command: 'pnpm test login --repeat 50' }, '50 of 50 runs passed'),
  flakyChatEvent(11, 44, { kind: 'turn.ended', data: { turn_index: 1, reason: 'stop', historical: false, phantom: false, restored: false,
    reply: 'The fix holds: all 50 runs pass on the branch. Before I hand off to Review: should CI retry the login test 3 or 5 times? '
      + 'Other CI tests retry 3 times; 5 hides more flakes.' } }),
];

/* Review on Codex through MindsHub, an engine agent with no terminal: its
   Code task, running its last check, and the turn so far. */
const REVIEW_ID = 'login-review';
function reviewEvent(seq: number, minute: number, type: CodingEvent['type'], title: string, text: string,
  fields: Partial<CodingEvent> = {}): CodingEvent {
  return { schema_version: 1, seq, timestamp: tue(10, minute), type, title, text, phase: 'completed', item_id: type + '-' + seq,
    turn_id: 'turn-1', data: {}, ...fields };
}
const REVIEW_CODING: SceneCoding = {
  session: {
    schema_version: 1, id: REVIEW_ID, factory_owned: true, title: 'Review', engine_id: 'codex', engine_adapter_version: '1', model: 'gpt-6.1-sol',
    reasoning_effort: 'high', permission_mode: 'supervised', status: 'running', project_id: 'p1',
    source_path: '/Users/alex/Projects/northwind/web', workspace_path: '/Users/alex/.cowork-factory/worktrees/fix-flaky-login-test',
    workspace_kind: 'git_worktree', repository_root: '/Users/alex/Projects/northwind/web', base_revision: null, source_dirty: false,
    workspace_warning: null, engine_session_id: 'codex-thread-review', active_turn_id: 'turn-1', pending_approval: null, last_error: null,
    event_count: 8, created_at: tue(10, 58), updated_at: tue(11, 2),
  } as CodingSession,
  events: [
    reviewEvent(1, 58, 'user_message', 'You', 'Review Build’s work on the flaky login test.'),
    reviewEvent(2, 58, 'command', 'Read src/auth/cookie.ts and tests/auth/login.spec.ts', 'cat src/auth/cookie.ts tests/auth/login.spec.ts',
      { data: { command: 'cat src/auth/cookie.ts tests/auth/login.spec.ts' } }),
    reviewEvent(3, 59, 'agent_message', 'Agent', 'Build’s fix looks right. I’ll run the login test 50 times, then try the headers its test doesn’t cover.'),
    reviewEvent(4, 59, 'command', 'Ran pnpm test login --repeat 50', 'pnpm test login --repeat 50',
      { data: { command: 'pnpm test login --repeat 50', exit_code: 0 } }),
    reviewEvent(5, 59, 'command', 'Ran pnpm test login with a header of spaces', 'pnpm test login -t "header of spaces"',
      { data: { command: 'pnpm test login -t "header of spaces"', exit_code: 1 } }),
    reviewEvent(6, 59, 'agent_message', 'Agent', 'The fix holds for an empty header, but a header of spaces only still throws. '
      + 'I’m adding a trim to `parseSetCookie` and a test for it.'),
    reviewEvent(7, 59, 'file_change', 'Edited src/auth/cookie.ts', 'src/auth/cookie.ts', { data: { path: 'src/auth/cookie.ts' } }),
    reviewEvent(8, 59, 'command', 'Running pnpm test login', 'pnpm test login', { phase: 'started', data: { command: 'pnpm test login' } }),
  ],
};

/* Plan on Codex through MindsHub at its sign-off: its turn is over, and its
   last reply says what the hand-off holds. */
const PLAN_CODING: SceneCoding = {
  session: { ...REVIEW_CODING.session, id: flakyPlan.session_id, title: 'Plan', permission_mode: 'read_only', status: 'completed', active_turn_id: null,
    engine_session_id: 'codex-thread-plan', event_count: 6, created_at: tue(9, 46), updated_at: tue(11, 0) } as CodingSession,
  events: [
    reviewEvent(1, 46, 'user_message', 'You', 'Plan the fix for the flaky login test.'),
    reviewEvent(2, 47, 'command', 'Read src/auth/cookie.ts and tests/auth/login.spec.ts', 'cat src/auth/cookie.ts tests/auth/login.spec.ts',
      { data: { command: 'cat src/auth/cookie.ts tests/auth/login.spec.ts' } }),
    reviewEvent(3, 49, 'command', 'Ran pnpm test login --repeat 20', 'pnpm test login --repeat 20',
      { data: { command: 'pnpm test login --repeat 20', exit_code: 1 } }),
    reviewEvent(4, 50, 'agent_message', 'Agent', 'I ran the login test 20 times: 17 passed and 3 failed, each after an empty `Set-Cookie` header.'),
    reviewEvent(5, 58, 'command', 'Read src/auth/session.ts', 'cat src/auth/session.ts', { data: { command: 'cat src/auth/session.ts' } }),
    reviewEvent(6, 59, 'agent_message', 'Agent', 'The cookie parser throws on an empty header, and the test is right. The plan is ready for your sign-off.'),
  ],
};

/* An Anton Plan's conversation, longer than its Chat is tall. */
const PLAN_CONVERSATION: SceneConversation = {
  id: flakyPlan.session_id,
  messages: [
    { id: 'plan-ask', role: 'user', content: 'Plan the fix for the flaky login test.' },
    { id: 'plan-reply', role: 'assistant', content: [
      ...Array.from({ length: 30 }, (_, run) => `- Run ${run + 1} of the login test read the session cookie.`),
      '', 'The plan is ready for your sign-off.'].join('\n') },
  ],
};

/* A hand-off summary of 200 lines. */
const LONG_SUMMARY = Array.from({ length: 200 }, (_, line) => `- Line ${line + 1} of the plan`).join('\n');

/* What the long Plan skill does between its Design stop and Sign-off, with a second stop among the work. */
const STEPS_AFTER_DESIGN: NonNullable<InboxAgent['stage_steps']> = [
  { id: 'risks', label: 'List the risks', kind: 'work' }, { id: 'api', label: 'Draft the API', kind: 'work' },
  { id: 'data', label: 'Plan the data changes', kind: 'work' }, { id: 'security', label: 'Security review', kind: 'stop' },
  { id: 'rollout', label: 'Plan the rollout', kind: 'work' }, { id: 'metrics', label: 'Pick the metrics', kind: 'work' },
  { id: 'tests', label: 'Plan the tests', kind: 'work' }, { id: 'docs', label: 'Outline the docs', kind: 'work' },
  { id: 'support', label: 'Brief support', kind: 'work' }, { id: 'estimate', label: 'Estimate the work', kind: 'work' },
];

/* The first agent of a fresh work item, between its launch and its first Terminal page. */
function startingScene(): Scene {
  const now = tue(11, 2);
  const plan = agent(flakyPlan.session_id, flaky.id, { name: 'Plan', flow_agent: 'start_work', state: 'starting',
    line_code: 'starting', launch_seq: 1, launched_at: now, state_since: now, last_signal_at: now, conversation_count: 0 });
  const item = workItem(18, { title: flaky.title, work_kind: 'feature', priority: 2, sources: [FLAKY_SOURCE], notes_page_id: FLAKY_NOTE_ID,
    flow_step: 'start_work', agent_step: null, session_ids: [plan.session_id], created_at: now, updated_at: now, changed_seq: 125 });
  const body = `The login test fails about one run in six on CI. It usually passes on the next run. Find out why it fails and fix the cause.

## How to reproduce

1. Run \`pnpm test login --repeat 20\`.
2. Check the login response headers on each failed run.

## Acceptance criteria

- The login test passes 50 times in a row without retries.
- A regression test covers the cause of the failure.`;
  const other = running.slice(0, 2);
  return {
    ...baseScene(),
    snapshot: snapshot({ work_items: [item, ...other.map(row => row.item), exportItem, ...todos],
      sessions: [plan, ...other.map(row => row.agent), exportDebug] }),
    workItemId: item.id,
    events: [{ ...launching(1, now, plan.session_id, 'Plan', 'start_work', 'claude-opus-5-5', 'high'), work_item_id: item.id }],
    sends: [],
    pages: [page(FLAKY_NOTE_ID, item.title, body, 'user_story', { work_item_id: item.id, work_item_title: item.title,
      writer_name: null, writer_flow_agent: null, writer_session_id: null, updated_at: now })],
    versions: [{ ...userVersion, page_id: FLAKY_NOTE_ID, created_at: now }],
    versionBody: () => body,
  };
}

/* The repositories Build makes its branch in as it starts. */
function startRepositories(many = false): WorkItemRepository[] {
  const names = ['cowork-server', 'cowork', 'docs'];
  if (many) names.push('northwind-customer-portal-authentication-service-shared-test', 'mobile', 'site', 'infra');
  return names.map(name => ({ resource_id: 'res-mindsdb/' + name, repo: 'mindsdb/' + name, base_branch: 'staging', branch_created_at: null,
    tier_key: 'github.com/mindsdb/' + name }));
}

function flakyScene(name: FlakySceneName, options: SceneOptions = {}): Scene {
  const base = baseScene();
  const rest = others(tue(10, 28));
  const sideBar = {
    work_items: [{ ...retry, updated_at: tue(11, 0) }, ...rest.work_items.filter(item => item.id !== login.id && item.title !== 'Login test is flaky on CI')],
    sessions: [build, ...rest.sessions.filter(row => row.work_item_id !== login.id && row.session_id !== 'running-2')],
    open_asks: [planAsk],
  };
  /* Plan's run and sign-off, then Build's launch and its plan, done at
     10:18 AM as the boards print it. */
  let events = [
    launching(10, tue(9, 46), flakyPlan.session_id, 'Plan', 'start_work', 'claude-opus-5-5', 'high'),
    event(11, 'ask.opened', tue(10, 8), flakyPlan.session_id, { ask_id: 'plan-sign-off', kind: 'sign_off', handoff: { kind: 'sign_off', flow_agent: 'start_work' } }),
    event(12, 'ask.answered', tue(10, 10), flakyPlan.session_id, { ask_id: 'plan-sign-off', decision: 'sign_off' }, 'window'),
    event(13, 'session.ended', tue(10, 10), flakyPlan.session_id, { reason: 'exit' }),
    launching(14, tue(10, 10), flakyBuild.session_id, 'Build', 'build', 'claude-opus-5-5', 'xhigh'),
    stepMoved(15, tue(10, 18), 'plan', 'code'),
  ].map(row => ({ ...row, work_item_id: flaky.id }));
  const needsYou = { ...flakyBuild, group: 'needs_you' as const, state: 'needs_you' as const, line_code: 'needs_you' as const, state_since: tue(11, 0) };
  const question = ask('build-retries', {
    kind: 'question', source: 'hook', harness: 'claude_code', session_id: flakyBuild.session_id, work_item_id: flaky.id, agent_name: 'Build',
    summary: 'AskUserQuestion', opened_at: tue(11, 0), opened_seq: 15, answerable_in: ['inbox', 'tab'],
    questions: [{ text: 'Retry the login test 3 or 5 times in CI?', multi_select: false, is_other: true, options: [
      { label: '3', description: 'As other CI tests do' }, { label: '5', description: 'Hides more flakes' }] }],
  });
  const draftPr = ask('build-draft-pr', {
    kind: 'reaches_people', source: 'mcp', harness: 'claude_code', session_id: flakyBuild.session_id, work_item_id: flaky.id, agent_name: 'Build',
    opened_at: tue(11, 0), opened_seq: 15, answerable_in: ['inbox'], expires_at: tue(11, 11), expiry_effect: 'no_answer',
    summary: name === 'wi-draft-pr-push' ? 'Push to mindsdb/cowork#455?' : 'Open a draft PR on mindsdb/cowork?',
    draft_pr: { repo: 'mindsdb/cowork', head: 'feat/add-retry-sync-job', base: 'staging', title: 'Add retry to the sync job', body: DRAFT_PR_BODY,
      agent: 'build', test_result: { status: 'passed' }, merge_after: name === 'wi-draft-pr-push' ? [] : ['mindsdb/cowork-server#418'],
      ...(name === 'wi-draft-pr-push' && { open_pr: 455 }) },
  });
  const signOff = ask('build-sign-off', {
    kind: 'sign_off', source: 'sidecar', session_id: flakyBuild.session_id, work_item_id: flaky.id, agent_name: 'Build',
    handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true }, answerable_in: ['inbox'], opened_at: tue(11, 0), opened_seq: 15,
    summary: 'Build is done: the fix, its test, CI’s retry of 3, and the docs.',
  });
  const picksRepositories = name.startsWith('wi-start-') && name !== 'wi-start-build';
  const planSuggests = name.startsWith('wi-start-') ? 'low' as const : 'high' as const;
  /* The next stage's pick each hand-off board's pill shows: Claude Code on
     its own login, Opus 5.5 at High, Ultracode off. */
  const nextPick = { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false } as const;
  let item: InboxWorkItem = flaky;
  let agents: InboxAgent[] = [{ ...flakyBuild, group: 'working', state: 'working', line_code: 'working' }, flakyPlan];
  let asks: FactoryAsk[] = [];
  let terminal: SceneTerminal | null = flakyTerminal('working');
  let coding: SceneCoding | null = null;
  let conversation: SceneConversation | undefined;
  let answers: FactoryAsk[] | undefined;
  let nextAsk: FactoryAsk | undefined;
  let projectRepositories: WorkItemRepository[] | undefined;
  switch (name) {
    /* Plan at the Design stop its skill declares. The long one declares ten
       more steps after Design, so Sign-off sits past the row's end. */
    case 'wi-design-stop':
    case 'wi-long-steps': {
      const plan: InboxAgent = { ...flakyPlan, group: 'needs_you', state: 'needs_you', line_code: 'needs_you', state_since: tue(11, 0),
        stage_steps: [
          { id: 'draft', label: null, kind: 'work' }, { id: 'ticket_draft', label: null, kind: 'work' },
          { id: 'design', label: 'Design', kind: 'stop' }, ...(name === 'wi-long-steps' ? STEPS_AFTER_DESIGN : []),
          { id: 'sign_off', label: null, kind: 'stop' }, { id: 'create_ticket', label: null, kind: 'stop' },
        ] };
      item = { ...flaky, flow_step: 'start_work', agent_step: 'design' };
      agents = [plan];
      asks = [ask('plan-design', { kind: 'skill_stop', skill_step_id: 'design', source: 'sidecar', harness: plan.harness, session_id: plan.session_id,
        work_item_id: flaky.id, agent_name: 'Plan', summary: 'Which design should Build follow? I recommend fixing the cookie parser.',
        opened_seq: 13, opened_at: tue(11, 0), answerable_in: ['inbox'] })];
      events = [events[0], ...[stepMoved(11, tue(9, 58), 'draft', 'ticket_draft'), stepMoved(12, tue(10, 0), 'ticket_draft', 'design')]
        .map(row => ({ ...row, work_item_id: flaky.id }))];
      terminal = flakyTerminal('plan', plan);
      break;
    }
    case 'wi-working': break;
    case 'wi-asks':
    case 'wi-draft-pr':
    case 'wi-draft-pr-push':
      agents = [needsYou, flakyPlan];
      asks = [name === 'wi-asks' ? question : draftPr];
      terminal = flakyTerminal('asks');
      break;
    /* Plan at its sign-off, before Build starts, as WI-A5-HandOff draws it:
       the sign-off leads to Build, its Send back runs Plan again, and Plan
       suggested Build's effort, which the picks panel tags. On
       wi-handoff-warning something also holds Build's start, which the
       bridge's launch checks name (factory-work-items-bridge.ts). */
    case 'wi-start-build':
    case 'wi-start-no-repository':
    case 'wi-handoff':
    case 'wi-handoff-warning':
    case 'wi-no-terminal-handoff':
    case 'wi-no-terminal-handoff-long':
    case 'wi-no-terminal-next-long':
    case 'wi-anton':
    case 'wi-anton-build': {
      const anton = name === 'wi-anton' || name === 'wi-anton-build' || options.planOn === 'anton';
      const engine = options.planOn === 'codex_engine' || name === 'wi-no-terminal-handoff' || name === 'wi-no-terminal-handoff-long' || name === 'wi-no-terminal-next-long';
      const planWaits = { ...flakyPlan, ...(engine && { harness: 'codex_engine' as const, pick: { model: 'gpt-6.1-sol', effort: 'high' } }),
        ...(anton && { harness: 'anton' as const, pick: { model: 'claude-opus-5-5', effort: 'high' } }), group: 'needs_you' as const, state: 'needs_you' as const, line_code: 'needs_you' as const,
        state_since: tue(11, 0), last_signal_at: tue(11, 0) };
      item = { ...flaky, flow_step: 'start_work', agent_step: 'sign_off', ...(picksRepositories && { repositories: [], branch: null }),
        ...(name === 'wi-handoff-warning' && { branch: null, repositories: [{ ...RETRY_REPOSITORY, branch_created_at: null }] }) };
      agents = [planWaits];
      asks = [ask('plan-sign-off', {
        kind: 'sign_off', source: 'sidecar', session_id: flakyPlan.session_id, work_item_id: flaky.id, agent_name: 'Plan',
        handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true,
          then: { next_agent: 'build', goes_on: null, send_back_to: 'start_work', next_pick: { ...nextPick, effort: planSuggests } },
          suggested: { harness: 'claude_code', model: 'claude-opus-5-5', effort: planSuggests, ultracode: false } },
        answerable_in: ['inbox'], opened_at: tue(11, 0), opened_seq: 11, summary: PLAN_DRAFT,
      })];
      /* Plan's launch, its Research and Write the plan, the last done at
         10:08 AM as the board's last done step, and its sign-off's opening,
         before any answer. The board's Plan runs no Write the plan. */
      events = [events[0], ...[stepMoved(11, tue(10, 5), 'draft', 'ticket_draft'), stepMoved(12, tue(10, 8), 'ticket_draft', 'sign_off')]
        .map(row => ({ ...row, work_item_id: flaky.id })), { ...events[1], seq: 13 }];
      terminal = engine || anton ? null : flakyTerminal('plan', planWaits);
      if (anton) conversation = PLAN_CONVERSATION;
      if (engine) coding = PLAN_CODING;
      if (name === 'wi-no-terminal-handoff-long') asks = asks.map(ask => ({ ...ask, summary: LONG_SUMMARY }));
      /* Plan's draft is signed, and the card that starts Build holds its summary in a Hand-off fold. */
      if (name === 'wi-no-terminal-next-long') asks = [ask('next-build', {
        kind: 'next_agent', source: 'sidecar', session_id: flakyPlan.session_id, work_item_id: flaky.id, agent_name: 'Plan',
        handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
        proposal: { flow_agent: 'build', ...nextPick, start_line: 'Build work item 1.', proposed_by_session_id: null, proposed_by_name: null },
        answerable_in: ['inbox'], opened_at: tue(11, 0), opened_seq: 14, summary: LONG_SUMMARY,
      })];
      /* Build at work on Anton: a writer, whose Chat says when it may not use its branch's folder. */
      if (name === 'wi-anton-build') {
        item = flaky;
        agents = [{ ...planWaits, flow_agent: 'build', name: 'Build', group: 'working', state: 'working', line_code: 'working' }];
        asks = [];
      }
      if (name === 'wi-start-build') {
        const repositories = startRepositories(options.manyRepositories);
        item = { ...item, branch: null, repositories };
        projectRepositories = [...repositories, ...START_REPOSITORIES.filter(({ repo }) =>
          !repositories.some(picked => picked.repo.split('/')[1] === repo.split('/')[1]))];
        nextAsk = ask('next-build', {
          kind: 'next_agent', source: 'sidecar', session_id: flakyPlan.session_id, work_item_id: flaky.id, agent_name: 'Plan',
          handoff: { kind: 'next', flow_agent: 'start_work', report_written: true,
            suggested: { harness: 'claude_code', model: 'claude-opus-5-5', effort: 'low', ultracode: false } },
          proposal: { flow_agent: 'build', ...nextPick, effort: 'low', repositories, proposed_by_session_id: null, proposed_by_name: null,
            start_line: `Build on work item 3f9a1c2e (small fix). Read it with work_item_get for ${flaky.id}, then load your skills (factory:kickoff-ticket) and follow them.`,
            /* As the sidecar serializes the suggestion (proposalSuggestion). */
            ...{ suggested_by: 'start_work', recommended_harness: 'claude_code', recommended_model: 'claude-opus-5-5', recommended_effort: 'low' } },
          answerable_in: ['inbox'], opened_at: tue(11, 1), opened_seq: 18, summary: PLAN_DRAFT,
        });
      }
      break;
    }
    case 'wi-start-repositories':
    case 'wi-start-long-repository': {
      const repositories = name === 'wi-start-repositories' ? picked('cowork-server', 'cowork', 'docs') : picked(LONG_REPOSITORY, 'cowork');
      const planIdle = { ...flakyPlan, group: 'idle' as const, state: 'idle' as const, line_code: 'idle' as const, state_since: tue(11, 1) };
      item = { ...flaky, flow_step: 'start_work', agent_step: 'sign_off', done_stage_session: flakyPlan.session_id, repositories, branch: null,
        start_sign_off: { session_id: flakyPlan.session_id, linear_ticket_due: false } };
      agents = [planIdle];
      asks = [buildHandoff(flakyPlan.session_id, flaky.id, 14, repositories)];
      events = events.slice(0, 3);
      terminal = flakyTerminal('plan', planIdle);
      break;
    }
    /* The team's Build skill adds five work steps around Code. The hand-off
       folds its seven completed steps, each at the time Build left it. */
    case 'wi-handoff-long': {
      item = { ...flaky, agent_step: 'sign_off' };
      const done = [
        ['plan', null, 18], ['write_tests', 'Write tests', 24], ['code', null, 38], ['lint', 'Lint', 40],
        ['run_tests', 'Run tests', 46], ['self_review', 'Self-review', 52], ['docs', 'Docs', 55],
      ] as const;
      events = [...events.slice(0, -1), ...done.map(([id, , minute], index) => ({
        ...stepMoved(15 + index, tue(10, minute), id, done[index + 1]?.[0] ?? 'sign_off'), work_item_id: flaky.id,
      }))];
      agents = [{ ...needsYou, stage_steps: [
        ...done.map(([id, label]) => ({ id, label, kind: id === 'plan' ? 'stop' as const : 'work' as const })), { id: 'sign_off', label: null, kind: 'stop' },
      ] }, flakyPlan];
      asks = [{ ...signOff, opened_seq: 22, handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true,
        then: { next_agent: 'review', goes_on: null, send_back_to: 'build', next_pick: nextPick } } }];
      terminal = flakyTerminal('handoff');
      break;
    }
    case 'wi-stopped':
      agents = [{ ...flakyBuild, group: 'stopped', state: 'stopped', line_code: 'stopped', action_code: 'resume', state_since: tue(10, 52) },
        flakyPlan];
      terminal = flakyTerminal('stopped');
      break;
    case 'wi-no-terminal':
      item = { ...flaky, flow_step: 'review', agent_step: 'push_fixes', session_ids: [...flaky.session_ids, REVIEW_ID] };
      agents = [
        agent(REVIEW_ID, flaky.id, { name: 'Review', flow_agent: 'review', harness: 'codex_engine', pick: { model: 'gpt-6.1-sol', effort: 'high' },
          launched_at: tue(10, 58), state_since: tue(10, 58), last_signal_at: tue(11, 2) }),
        { ...flakyBuild, group: 'ended', state: 'done', line_code: null, state_since: tue(10, 58) },
        flakyPlan,
      ];
      terminal = null;
      coding = REVIEW_CODING;
      break;
    /* Build signed off and at rest, before Review starts: Plan and Build are
       done, and a close lists neither. */
    case 'wi-signed-off':
      item = { ...flaky, agent_step: 'sign_off', done_stage_session: flakyBuild.session_id };
      agents = [{ ...flakyBuild, group: 'idle', state: 'idle', line_code: 'idle', state_since: tue(11, 1) }, flakyPlan];
      asks = [ask('next-review', {
        kind: 'next_agent', source: 'sidecar', session_id: flakyBuild.session_id, work_item_id: flaky.id, agent_name: 'Build',
        handoff: { kind: 'next', flow_agent: 'build', report_written: true },
        proposal: { flow_agent: 'review', ...nextPick, start_line: 'Review work item 1.', proposed_by_session_id: null, proposed_by_name: null },
        answerable_in: ['inbox'], opened_at: tue(11, 1), opened_seq: 18, summary: signOff.summary,
      })];
      events = [...events, ...[
        stepMoved(16, tue(10, 55), 'code', 'sign_off'),
        event(17, 'ask.opened', tue(11, 0), flakyBuild.session_id, { ask_id: signOff.ask_id, kind: 'sign_off', handoff: { kind: 'sign_off', flow_agent: 'build' } }),
        event(18, 'ask.answered', tue(11, 1), flakyBuild.session_id, { ask_id: signOff.ask_id, decision: 'sign_off' }, 'window'),
      ].map(row => ({ ...row, work_item_id: flaky.id }))];
      terminal = flakyTerminal('handoff');
      break;
    /* Review at its sign-off, whose Send back runs Build again, as
       R10-Close-States-eng5781 draws it behind the Close dialog: the dialog
       lists Review alone, once. */
    case 'wi-review-sign-off': {
      const review = agent(REVIEW_ID, flaky.id, { name: 'Review', flow_agent: 'review', group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
        pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' }, launched_at: tue(10, 50), state_since: tue(11, 0),
        last_signal_at: tue(11, 0), launch_seq: 16 });
      item = { ...flaky, flow_step: 'review', agent_step: 'sign_off' };
      agents = [review, { ...flakyBuild, group: 'idle', state: 'idle', line_code: 'idle', state_since: tue(10, 48) }, flakyPlan];
      asks = [ask('review-sign-off', {
        kind: 'sign_off', source: 'sidecar', session_id: REVIEW_ID, work_item_id: flaky.id, agent_name: 'Review',
        handoff: { kind: 'sign_off', flow_agent: 'review', report_written: true,
          then: { next_agent: null, goes_on: 'own_work', send_back_to: 'build', next_pick: null } },
        answerable_in: ['inbox'], opened_at: tue(11, 0), opened_seq: 17,
        summary: 'Review is done: it closed one gap in the fix.',
      })];
      events = [...events, { ...launching(16, tue(10, 50), REVIEW_ID, 'Review', 'review', 'claude-opus-5-5', 'high'), work_item_id: flaky.id }];
      terminal = flakyTerminal('handoff', review);
      break;
    }
    /* Build sent back with a note, its redo kept as a Start while a launch
       check holds it, as WI-SentBack-Strip draws it. The hand-off's summary
       names its finding by page id, which the row never shows. The answers
       mix today's clocks and Monday's day, so their questions share one
       edge only on a fixed time column. */
    case 'wi-sent-back': {
      agents = [{ ...flakyBuild, group: 'stopped', state: 'stopped', line_code: 'stopped', action_code: 'resume', state_since: tue(10, 52),
        pick: { ...flakyBuild.pick, ultracode: true } },
        flakyPlan];
      asks = [ask('build-redo', {
        kind: 'next_agent', source: 'sidecar', session_id: flakyBuild.session_id, work_item_id: flaky.id, agent_name: 'Build',
        handoff: { kind: 'next', flow_agent: 'build', report_written: true, redo_of: 'build-sign-off', sent_back: 'waits',
          note: 'Make the row write safe to repeat, and let the third try wait longer.' },
        proposal: { flow_agent: 'build', harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'xhigh',
          ultracode: false, start_line: 'Revise work item 1.', proposed_by_session_id: null, proposed_by_name: null },
        answerable_in: ['inbox'], opened_at: tue(10, 52), opened_seq: 16,
        summary: 'Build is done: the retry wraps the sync call (pg_075d1c2e) and the test covers three tries.',
      })];
      answers = [
        { ...signOff, state: 'answered', decision: 'send_back', closed_at: tue(10, 52), answered_at: tue(10, 52),
          summary: 'Build’s work is ready for review' },
        ask('build-404', { kind: 'question', session_id: flakyBuild.session_id, work_item_id: flaky.id, agent_name: 'Build', state: 'withdrawn',
          summary: 'Should a 404 retry too?', closed_at: tue(10, 41) }),
        ask('build-log', { kind: 'question', session_id: flakyBuild.session_id, work_item_id: flaky.id, agent_name: 'Build', state: 'answered',
          summary: 'Should each try log its wait?', answer_text: 'Yes, at debug level.', closed_at: tue(10, 33) }),
        ask('plan-draft', { kind: 'sign_off', session_id: flakyPlan.session_id, work_item_id: flaky.id, agent_name: 'Plan', state: 'answered',
          decision: 'sign_off', summary: 'Plan’s draft for ' + flaky.title, closed_at: mon(15, 10) }),
      ];
      terminal = flakyTerminal('stopped');
      break;
    }
  }
  const findingOf = (id: string, title: string, writer: string, flowAgent: FlowAgent, sessionId: string, updatedAt: string) =>
    page(id, title, '## What I found\n\n' + title + '.', 'findings', { work_item_id: flaky.id, work_item_title: flaky.title, writer_name: writer,
      writer_flow_agent: flowAgent, writer_session_id: sessionId, updated_at: updatedAt });
  return {
    ...base,
    snapshot: snapshot({
      work_items: [{ ...item, session_ids: agents.map(row => row.session_id) }, ...sideBar.work_items],
      sessions: [...agents, ...sideBar.sessions], open_asks: [...asks, ...sideBar.open_asks],
      session_costs: [cost(flakyBuild.session_id, 1_210_000, 52), cost(flakyPlan.session_id, 630_000, 24)],
    }),
    workItemId: flaky.id,
    events,
    sends: [],
    pages: [
      findingOf('reads-cookie', 'Where the login test reads the session cookie', 'Build', 'build', flakyBuild.session_id, tue(10, 31)),
      findingOf(FINDING_ID, 'Login flake: the cookie parser throws on an empty Set-Cookie header', 'Plan', 'start_work', flakyPlan.session_id,
        tue(10, 8)),
      page(FLAKY_NOTE_ID, flaky.title, FLAKY_NOTE, 'user_story', { work_item_id: flaky.id, work_item_title: flaky.title, writer_name: null,
        writer_flow_agent: null, writer_session_id: null, updated_at: tue(10, 44) }),
    ],
    versions: [{ ...userVersion, page_id: FLAKY_NOTE_ID, created_at: mon(16, 20) }],
    versionBody: () => FLAKY_NOTE,
    terminal,
    chatEvents: terminal ? FLAKY_CHAT : [],
    coding,
    conversation,
    answers,
    nextAsk,
    ...(nextAsk && { startedAgent: { ...flakyBuild, group: 'working', state: 'working', line_code: 'working', launched_at: tue(11, 2), state_since: tue(11, 2) } }),
    projectRepositories,
    ...(picksRepositories && { startRepositories: true, projectRepositories: START_REPOSITORIES }),
  };
}

export function sceneOf(name: SceneName, options: SceneOptions = {}): Scene {
  switch (name) {
    case 'findings-document': return findingsDocumentScene(baseScene(), options.findingsState);
    case 'library': return libraryScene(options);
    case 'repo-ask': return repoAskScene();
    case 'repo-bases':
    case 'repo-prs':
    case 'repo-parts': return repositoryScene(name);
    case 'cut-off': return cutOffScene();
    case 'start': return startScene();
    case 'wi-starting': return startingScene();
    case 'plan-handoff': return planHandoffScene();
    case 'rerun': return rerunScene();
    case 'close': return closeScene();
    case 'draft': return draftScene();
    case 'account': return accountScene();
    case 'project': return projectScene();
    case 'activity': return activityScene();
    case 'more':
    case 'due': return baseScene();
    case 'parts':
    case 'parts-failed':
    case 'parts-linear': return partsScene(name);
    case 'findings': {
      const historical = options.fullChips ? fullChipsScene() : findingsScene();
      const current = findingsDocumentScene(historical);
      // Older reports stay reachable in Activity on a work item that now has a shared page.
      return { ...current, pages: [current.pages[0], ...historical.pages] };
    }
    case 'wi-design-stop':
    case 'wi-long-steps':
    case 'wi-working':
    case 'wi-asks':
    case 'wi-draft-pr':
    case 'wi-draft-pr-push':
    case 'wi-handoff':
    case 'wi-handoff-warning':
    case 'wi-handoff-long':
    case 'wi-stopped':
    case 'wi-no-terminal':
    case 'wi-no-terminal-handoff':
    case 'wi-no-terminal-handoff-long':
    case 'wi-no-terminal-next-long':
    case 'wi-anton':
    case 'wi-anton-build':
    case 'wi-sent-back':
    case 'wi-signed-off':
    case 'wi-review-sign-off':
    case 'wi-start-build':
    case 'wi-start-repositories':
    case 'wi-start-no-repository':
    case 'wi-start-long-repository': return flakyScene(name, options);
  }
}

/* The Project the scenes' work items belong to, as the coding projects read
   lists it for R12's dialog: "beta" with mindsdb/cowork. */
export const PROJECT_ID = 'p1';
export const SCENE_REPOSITORY = RETRY_REPOSITORY;
