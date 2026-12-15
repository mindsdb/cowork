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
 * factory-work-items.tsx draws a scene.
 */
import { agent, ask, snapshot, workItem } from '../cowork/factory/inbox/inboxFixtures';
import type { InboxAgent, InboxSnapshot, InboxWorkItem } from '../cowork/factory/inbox/inboxModel';
import type { FactoryAsk } from '../cowork/factory/asks/types';
import type { PageDetail, PageVersion } from '../cowork/factory/library/pages';
import type { FactoryProjectConnections } from '../cowork/api';
import type { FlowAgent, TraySendRow, TraySendRowNote, WorkItemEvent } from '../../shared/factory-contract';
import { SYNC_JOB_ID } from './factory-sample-ids';

export const SCENES = ['start', 'draft', 'more', 'due', 'account', 'activity', 'project', 'rerun', 'findings'] as const;
export type SceneName = (typeof SCENES)[number];

export function isScene(value: string | null): value is SceneName {
  return SCENES.some(scene => scene === value);
}

export interface Scene {
  snapshot: InboxSnapshot;
  /* The sync job's events, oldest first, as the events route serves them. */
  events: WorkItemEvent[];
  /* The tray sends made from the sync job's pages. */
  sends: TraySendRow[];
  pages: PageDetail[];
  /* The description's versions, newest first, and each one's body. */
  versions: PageVersion[];
  versionBody: (version: number) => string;
  /* The Project's connections read, or null for a 404. */
  connections: FactoryProjectConnections | null;
}

/* A wall-clock time in the page's own time zone: `day` 0 is Tue 1 Dec 2026,
   -1 the Monday before it. */
function at(day: number, hours: number, minutes: number): string {
  return new Date(2026, 11, 1 + day, hours, minutes).toISOString();
}
const tue = (hours: number, minutes: number) => at(0, hours, minutes);
const mon = (hours: number, minutes: number) => at(-1, hours, minutes);
/* Within 4:38 PM the boards order three things: Review's PR #812 findings
   page at 4:38:00, its note to the Description 10 seconds later, then the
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
   waits on its plan, Start work finished on Monday, and an Anton agent
   idles. Each scene changes what its board changes. */
const retry = workItem(12, {
  id: SYNC_JOB_ID, title: 'Add retry to the sync job', work_kind: 'feature', notes_page_id: 'note', priority: 1, due: '2026-12-04',
  flow_step: 'build', agent_step: 'plan', sources: [RETRY_SOURCE], branch: 'feat/add-retry-sync-job',
  session_ids: ['retry-start', 'build', 'answer'], created_at: mon(8, 38), updated_at: tue(11, 0), changed_seq: 120,
});
const retryStart = agent('retry-start', retry.id, {
  name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'high' },
  launched_at: mon(9, 14), state_since: mon(9, 52), last_signal_at: mon(9, 52),
});
const build = agent('build', retry.id, {
  group: 'needs_you', state: 'needs_you', launched_at: mon(9, 52), state_since: tue(11, 0), last_signal_at: tue(11, 0),
  pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true },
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
  agent('login-start', login.id, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done' }),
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

/* The pages the sync job lists, and its description with Build's note. */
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
      writer_name: 'Start work', writer_flow_agent: 'start_work', writer_session_id: 'retry-start', updated_at: mon(9, 47),
    }),
    page('note', 'Add retry to the sync job', note ? DESCRIPTION + '\n\n- ' + BUILD_NOTE : DESCRIPTION, 'note', {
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
const versionBody = (version: number) => (version === 2 ? DESCRIPTION + '\n\n- ' + BUILD_NOTE : DESCRIPTION);

/* Your comment on Start work's finding, with its passage, your note and
   Start work's reply. */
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

/* Start work's launch and end, Build's launch, and Ask about retry limits'
   launch: the base's history. */
const baseEvents = [
  launching(10, mon(9, 14), 'retry-start', 'Start work', 'start_work', 'claude-opus-5-5', 'high'),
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
    events: baseEvents, sends: [commentSend(tue(10, 52))], pages: pagesWith(true), versions: [buildVersion, userVersion], versionBody,
    connections: null,
  };
}

/* WI-Linear-a5-Start: Build signed off and idle since 11:00 AM with PR #812,
   your Not now on Review's Next agent ask, and nothing open on the sync job. */
function startScene(): Scene {
  const base = baseScene();
  const rest = others(tue(10, 28));
  const item = { ...retry, agent_step: 'sign_off', prs: [{ repo: 'mindsdb/cowork', number: 812, branch: 'feat/add-retry-sync-job',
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

/* WI-Linear-a5-Rerun: at 11:14 AM. You started Review at 11:02 AM and ended
   it with End agent at 11:13 AM, before it handed off, so its ended card is
   open. You commented at 11:04 AM. */
function rerunScene(): Scene {
  const start = startScene();
  const rest = others(tue(10, 28));
  const startItem = start.snapshot.work_items[0];
  const item: InboxWorkItem = { ...startItem, flow_step: 'review', agent_step: 'fix_plan', session_ids: [...retry.session_ids, 'retry-review'],
    updated_at: tue(11, 13) };
  const idleBuild = { ...build, group: 'idle' as const, state: 'idle' as const, state_since: tue(11, 0) };
  const reviewAgent = agent('retry-review', retry.id, {
    name: 'Review', flow_agent: 'review', group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'high' },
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

/* WI-Linear-a5-Draft: the sync job as a Draft that no agent has started,
   created Monday with its ticket and kind, before any priority or due date. */
function draftScene(): Scene {
  const rest = others(tue(10, 28));
  const item: InboxWorkItem = { ...retry, state: 'draft', flow_step: 'start_work', agent_step: null, priority: 0, due: null, branch: null,
    session_ids: [], work_kind_fixed: false, changed_seq: 79 };
  return {
    snapshot: snapshot({ work_items: [item, ...rest.work_items], sessions: rest.sessions, open_asks: rest.open_asks }),
    events: [], sends: [], pages: [pagesWith(false)[2]], versions: [userVersion], versionBody, connections: null,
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

/* WI-Linear-a-Activity: Start work ran twice (8:41 to 9:05 AM, then 9:14 to
   9:52 AM), you stopped Build's first run at 10:31 AM and ended it at
   10:32 AM, and its second run started at 10:36 AM and waits on its plan. */
function activityScene(): Scene {
  const base = baseScene();
  const rest = others(tue(10, 28));
  const firstStart = agent('retry-start-1', retry.id, {
    name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'high' },
    launched_at: mon(8, 41), state_since: mon(9, 5),
  });
  const firstBuild = agent('build-1', retry.id, {
    group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true }, launched_at: mon(9, 52),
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
      launching(1, mon(8, 41), 'retry-start-1', 'Start work', 'start_work', 'claude-opus-5-5', 'high'),
      event(2, 'session.ended', mon(9, 5), 'retry-start-1', { reason: 'exit' }),
      launching(10, mon(9, 14), 'retry-start', 'Start work', 'start_work', 'claude-opus-5-5', 'high'),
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
/* The Description's Markdown at a version: the ticket, then the notes Build
   and Review added after it. */
const ticketBody = (version: number) => [TICKET, ...(version >= 2 ? [BUILD_NOTE] : []), ...(version >= 3 ? [REVIEW_NOTE] : [])].join('\n\n');

/* WI-Linear-a6-Findings, -Edit, -Wide and -Narrow (round G) at 4:41 PM:
   Plan ran this morning, you signed Build off at 2:16 PM, Review pushed two
   fixes to PR #812 and has waited on your sign-off since 4:39 PM, an Anton
   agent asks about the backoff cap, and another idles. Four findings notes,
   newest first, and the ticket with Build's and Review's notes. */
function findingsScene(): Scene {
  const rest = others(tue(16, 7));
  const pr = { repo: 'mindsdb/cowork', number: 812, branch: 'feat/add-retry-sync-job', session_id: 'build', linked_by: 'branch' as const,
    merge_after: [], state: 'draft' as const, ci: 'passing' as const };
  const item: InboxWorkItem = { ...retry, flow_step: 'review', agent_step: 'sign_off', prs: [pr],
    session_ids: ['retry-start', 'build', 'review-12', 'answer', 'backoff'], updated_at: tue(16, 39) };
  const plan = agent('retry-start', retry.id, {
    name: 'Plan', flow_agent: 'start_work', group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'high' },
    launched_at: tue(9, 14), state_since: tue(9, 52), last_signal_at: tue(9, 52),
  });
  const doneBuild = { ...build, group: 'ended' as const, state: 'done' as const, launched_at: tue(9, 52), state_since: tue(14, 17),
    last_signal_at: tue(14, 17) };
  const reviewAgent = agent('review-12', retry.id, {
    name: 'Review', flow_agent: 'review', group: 'needs_you', state: 'needs_you', pick: { model: 'claude-opus-5-5', effort: 'high' },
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
      page('note', 'Add retry to the sync job', ticketBody(3), 'note', {
        writer_name: null, writer_flow_agent: null, writer_session_id: null, version: 3, head_version: 3, updated_at: reviewNoteAt,
      }),
    ],
    versions, versionBody: ticketBody, connections: null,
  };
}

export function sceneOf(name: SceneName): Scene {
  switch (name) {
    case 'start': return startScene();
    case 'rerun': return rerunScene();
    case 'draft': return draftScene();
    case 'account': return accountScene();
    case 'project': return projectScene();
    case 'activity': return activityScene();
    case 'more':
    case 'due': return baseScene();
    case 'findings': return findingsScene();
  }
}

/* The Project the scenes' work items belong to, as the coding projects read
   lists it for R12's dialog: "beta" with mindsdb/cowork. */
export const PROJECT_ID = 'p1';
export const SCENE_REPOSITORY = RETRY_REPOSITORY;
