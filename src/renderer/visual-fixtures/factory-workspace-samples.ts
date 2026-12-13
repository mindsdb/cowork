import { agent, ask, snapshot, workItem } from '../cowork/factory/inbox/inboxFixtures';
import type { PageDetail } from '../cowork/factory/library/pages';
import { initialWorkspace, restoredLayout, workspaceReducer, type WorkspaceRoute } from '../cowork/factory/workspace/workspaceModel';
import { savedWorkspace } from '../../shared/factory-workspace';
import { SYNC_JOB_BRANCH, SYNC_JOB_ID } from './factory-sample-ids';

/* The sync job carries the ID the boards draw and the branch Factory names
   for it with no ticket. */
const retry = workItem(12, { id: SYNC_JOB_ID, title: 'Add retry to the sync job', session_ids: ['build'], work_kind: 'feature',
  notes_page_id: 'note', branch: SYNC_JOB_BRANCH });
const login = workItem(18, { title: 'Fix the flaky login test', session_ids: ['review'], work_kind: 'feature' });
const question = workItem(2, { title: 'How do we store user sessions today?', session_ids: ['answer'],
  work_kind: 'general', flow_step: 'answer', agent_step: 'answer' });
const build = agent('build', retry.id, { group: 'needs_you', state: 'needs_you' });
const review = agent('review', login.id, { name: 'Review', flow_agent: 'review' });
const anton = agent('answer', question.id, { harness: 'anton', name: 'Answer', flow_agent: 'answer', group: 'idle', state: 'idle' });
const sample = {
  work_items: [retry, login, question, workItem(3, { title: 'Speed up the test suite' })],
  sessions: [build, review, anton],
  open_asks: [ask('plan', { session_id: build.session_id, work_item_id: retry.id, summary: 'Approve the plan?' })],
};
export const workspaceSample = snapshot(sample);

/* The R14 workspace boards' side bar: the login test, its Review waiting
   on a fix plan for 34 minutes, above the sync job's Build, waiting 2
   minutes after its Start work finished; then three work items in
   progress, the Anton question idle and two to-dos. n3b's sync job waits
   on its code, the others' on its plan, and G-MoveTab lists one fewer in
   progress and to-do. */
const minutesBefore = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
/* The last given weekday before today, 0 for Sunday, as a to-do's "added Mon"
   reads it, moved `daysEarlier` days back. */
function lastWeekday(day: number, daysEarlier = 0) {
  const at = new Date();
  at.setDate(at.getDate() - ((at.getDay() - day + 7) % 7 || 7) - daysEarlier);
  return at.toISOString();
}
/* C-Details' sync job: its ticket, its repository, the branch the ticket
   names and its draft PR, created on Monday. */
export const detailsSample = snapshot({ ...sample, work_items: [{ ...retry,
  sources: [{ provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' }],
  repositories: [{ resource_id: 'res-mindsdb/cowork-server', repo: 'mindsdb/cowork-server', base_branch: 'main', branch_created_at: lastWeekday(1) }],
  branch: 'feat/add-retry-sync-job',
  prs: [{ repo: 'mindsdb/cowork-server', number: 812, branch: 'feat/add-retry-sync-job', session_id: 'build', linked_by: 'branch',
    merge_after: [], state: 'draft', ci: 'passing' }],
  created_at: lastWeekday(1) }, ...sample.work_items.slice(1)] });
const loginStart = agent('login-start', login.id, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done' });
const retryStart = agent('retry-start', retry.id, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done' });
const loginBuild = agent('login-build', login.id, { group: 'ended', state: 'done' });
const loginReview = { ...review, group: 'needs_you' as const, state: 'needs_you' as const, state_since: minutesBefore(34) };
const running = ([
  { title: 'Document the Library tray', flow_step: 'start_work', agent_step: 'draft', minutes: 31 },
  { title: 'Speed up the test suite', flow_step: 'review', agent_step: 'push_fixes', minutes: 49 },
  { title: 'Login test is flaky on CI', flow_step: 'start_work', agent_step: 'draft', minutes: 5 },
] as const).map(({ minutes, ...fields }, at) => {
  /* In progress lists the latest change first: the board's order. */
  const item = workItem(30 + at, { ...fields, session_ids: ['running-' + at], changed_seq: 100 - at });
  return { item, agent: agent('running-' + at, item.id, { flow_agent: fields.flow_step, state_since: minutesBefore(minutes) }) };
});
/* To-dos lists the older to-do first. The flake's was added last Tuesday and
   the deploy key's on the Monday before it, so the key's stays first on every
   day of the week. */
const todos = [
  workItem(40, { title: 'Rotate the staging deploy key', item_type: 'todo', state: 'draft', flow_step: null, agent_step: null, created_at: lastWeekday(2, 1) }),
  workItem(41, { title: 'Look into the login test flake', item_type: 'todo', state: 'draft', flow_step: null, agent_step: null, created_at: lastWeekday(2) }),
];
export function boardSample(board: string) {
  const fewer = board === 'G-MoveTab' ? 1 : 0;
  const shownRunning = running.slice(0, running.length - fewer);
  return snapshot({
    ...sample,
    work_items: [{ ...retry, agent_step: board === 'R14-Nav-n3b' ? 'code' : 'plan', session_ids: ['retry-start', 'build'] }, { ...login, flow_step: 'review', agent_step: 'fix_plan',
      session_ids: ['login-start', 'login-build', 'review'] }, question, ...shownRunning.map(row => row.item), ...todos.slice(0, todos.length - fewer)],
    sessions: [{ ...build, state_since: minutesBefore(2) }, retryStart, loginStart, loginBuild, loginReview, anton, ...shownRunning.map(row => row.agent)],
    open_asks: [{ ...sample.open_asks[0], opened_at: minutesBefore(2) }, ask('fix-plan', { kind: 'plan_review', session_id: review.session_id,
      work_item_id: login.id, agent_name: 'Review', summary: 'Approve the fix plan?', opened_at: minutesBefore(34) })],
  });
}
/* The boards that draw this side bar. */
export const SIDE_BAR_BOARDS = ['R14-Nav-n3b', 'R14-Tabs', 'R14-OpenB', 'R14-Split', 'R14-Relaunch', 'R14-Light', 'G-MoveTab'];

function page(id: string, title: string, body: string, kind: PageDetail['kind'], item = retry): PageDetail {
  return { page_id: id, title, kind, project_id: 'p1', project_name: 'engineering',
    work_item_id: item.id, work_item_title: item.title,
    writer_name: 'Build', writer_flow_agent: 'build', writer_session_id: 'build',
    updated_at: retry.updated_at, read_at: null, asked: null, path: id + '.md', version: 1, head_version: 1,
    trashed_at: null, purge_at: null, file_missing: false, file_state: 'ok', body_markdown: body };
}
export const samplePages = [
  page('plan', 'Retry the sync job on network errors',
    '## What changes\n\nWrap the sync call in three retries on network errors.\n\n## Tests\n\nA success, a retry after a timeout and a retry after a reset.\n\n## Estimate\n\nThree files change.', 'plan'),
  page('finding', 'Login flake: the cookie parser throws on an empty Set-Cookie header',
    '## What I found\n\nThe parser throws when an empty Set-Cookie header arrives.\n\n## Why it matters\n\nThe request can retry after a short network interruption.\n\n## Next check\n\nAdd a regression test for the empty header.', 'findings'),
  page('note', 'Add retry to the sync job', 'Retry the sync job on network errors and keep the original error if every retry fails.', 'note'),
];
export const navigationPages = [
  { ...page('login-finding', 'Login flake: the cookie parser throws',
    '## What I found\n\nThe parser throws when an empty Set-Cookie header arrives.', 'findings', login), updated_at: new Date(Date.now() - 20 * 60_000).toISOString() },
  { ...page('login-reads', 'Where the login test reads the cookie',
    '## Where it reads\n\nThe login test reads the cookie in its second step.', 'findings', login), updated_at: new Date(Date.now() - 90 * 60_000).toISOString() },
  ...samplePages,
];

/* Each board's panes, as the steps the user took to reach them. */
export function boardLayout(board: string) {
  let layout = initialWorkspace();
  if (board === 'Main' || board === 'Terminal') return layout;
  const itemA: WorkspaceRoute = { kind: 'workItem', id: retry.id, title: retry.title };
  const itemB: WorkspaceRoute = { kind: 'workItem', id: login.id, title: login.title };
  const finding: WorkspaceRoute = { kind: 'page', id: 'finding', title: samplePages[1].title };
  const plan: WorkspaceRoute = { kind: 'page', id: 'plan', title: samplePages[0].title };
  const open = (route: WorkspaceRoute, options = {}) => { layout = workspaceReducer(layout, { type: 'open', route, options }); };
  if (board === 'R14-Nav-n3b') {
    /* The board's history starts at the login test, with no Welcome before it. */
    const history: WorkspaceRoute[] = [itemB, { kind: 'agent', id: 'login-build' }, { kind: 'agent', id: 'build' },
      { kind: 'agent', id: 'review', section: 'terminal' }];
    return restoredLayout({ panes: [{ history, index: history.length - 1 }], activePane: 0, splitFraction: layout.splitFraction });
  }
  const first: WorkspaceRoute = board === 'G-AntonTab' ? { kind: 'workItem', id: question.id, title: question.title } : itemA;
  open(first);
  if (board === 'G-AntonTab') {
    open({ kind: 'agent', id: 'answer' });
    return layout;
  }
  if (board === 'R10-Close') return layout;
  if (board === 'C-Done') {
    open({ kind: 'inbox', listTab: 'done' });
    return layout;
  }
  if (board === 'W-Conn' || board === 'R10-Select' || board === 'R10-All') {
    open({ kind: 'inbox' });
    return layout;
  }
  /* The sync job's page alone, whose Details the fixture opens. */
  if (board === 'C-Details') return layout;
  open(itemB);
  if (board === 'R14-Tabs' || board === 'R14-Light' || board === 'R14-OpenB') {
    open(finding);
    open({ kind: 'agent', id: 'review' });
    open(board === 'R14-OpenB' ? itemB : itemA);
  } else if (board === 'R14-Relaunch' || board === 'R14-Split' || board === 'G-MoveTab') {
    if (board === 'R14-Relaunch') open(finding);
    open(itemA);
    if (board === 'R14-Split') open({ kind: 'agent', id: 'build' });
    open(board === 'G-MoveTab' ? finding : plan, { otherPane: true });
  } else if (board === 'R14-AgentChat') {
    open(itemA);
    open({ kind: 'agent', id: 'build' });
  }
  return layout;
}

/* A board's layout as the desktop saves it: each pane's history and the step it shows. */
export function savedBoard(board: string) {
  return savedWorkspace(boardLayout(board));
}
