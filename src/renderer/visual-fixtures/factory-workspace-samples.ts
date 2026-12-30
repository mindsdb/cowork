import { agent, ask, snapshot, workItem } from '../cowork/factory/inbox/inboxFixtures';
import type { FactoryAsk } from '../cowork/factory/asks/types';
import type { InboxWorkItem } from '../cowork/factory/inbox/inboxModel';
import type { PageDetail } from '../cowork/factory/library/pages';
import { initialWorkspace, workspaceReducer, type WorkspaceRoute } from '../cowork/factory/workspace/workspaceModel';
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

/* A Codex tab's asks on the sync job, from its Plan agent, in the
   shapes cowork-server's codex_permission_asks.py and codex_hook_adapter.py
   open them: `held` a shell command that needs more than Codex's sandbox
   allows, which only the Inbox can answer for 30 seconds, `tab` the same ask
   left to the agent's Terminal, and `plan` a Plan mode question, which Codex
   shows in its Terminal alone. */
export const CODEX_ASK_CASES = ['held', 'tab', 'plan'] as const;
export type CodexAskCase = typeof CODEX_ASK_CASES[number];
const CODEX_HOLD_MS = 30_000;
export function codexAsk(codexCase: CodexAskCase, openedAt: number): FactoryAsk {
  const opening = { session_id: 'codex-start', work_item_id: retry.id, agent_name: 'Plan', harness: 'codex_tab' as const,
    source: 'hook' as const, opened_seq: 20, opened_at: new Date(openedAt).toISOString() };
  if (codexCase === 'plan') return ask('codex-plan', { ...opening, kind: 'question', summary: 'request_user_input', answerable_in: ['tab'] });
  const held = codexCase === 'held';
  return ask('codex-shell', { ...opening, summary: 'Bash',
    grant: { type: 'command', command: 'curl api.github.com', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] },
    answerable_in: held ? ['inbox'] : ['tab'], expires_at: held ? new Date(openedAt + CODEX_HOLD_MS).toISOString() : null,
    expiry_effect: held ? 'tab_dialog' : null });
}
/* The sync job at Plan, whose Codex tab waits on the ask. */
export function codexSample(codexCase: CodexAskCase, openedAt: number) {
  const startWork = agent('codex-start', retry.id, { harness: 'codex_tab', name: 'Plan', flow_agent: 'start_work',
    group: 'needs_you', state: 'needs_you', line_code: 'needs_you', state_since: new Date(openedAt).toISOString(),
    pick: { model: 'gpt-6.1-sol', effort: 'high' } });
  return snapshot({
    work_items: [{ ...retry, flow_step: 'start_work', agent_step: 'draft', session_ids: [startWork.session_id] }],
    sessions: [startWork],
    open_asks: [codexAsk(codexCase, openedAt)],
  });
}

/* The R14 workspace boards' side bar: the login test, its Review waiting
   on a fix plan for 34 minutes, above the sync job's Build, waiting 2
   minutes after its Plan finished; then three work items in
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
  repositories: [{ resource_id: 'res-mindsdb/cowork-server', repo: 'mindsdb/cowork-server', base_branch: 'main', branch_created_at: lastWeekday(1),
    tier_key: 'github.com/mindsdb/cowork-server' }],
  branch: 'feat/add-retry-sync-job',
  prs: [{ repo: 'mindsdb/cowork-server', number: 812, branch: 'feat/add-retry-sync-job', session_id: 'build', linked_by: 'branch',
    merge_after: [], state: 'draft', ci: 'passing' }],
  created_at: lastWeekday(1) }, ...sample.work_items.slice(1)] });
const loginStart = agent('login-start', login.id, { name: 'Plan', flow_agent: 'start_work', group: 'ended', state: 'done' });
const retryStart = agent('retry-start', retry.id, { name: 'Plan', flow_agent: 'start_work', group: 'ended', state: 'done' });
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
/* A to-do has no kind of work until its Start. */
const NO_KIND = { work_kind: null, work_kind_fixed: false };
const todos = [
  workItem(40, { ...NO_KIND, title: 'Rotate the staging deploy key', item_type: 'todo', state: 'draft', flow_step: null, agent_step: null, created_at: lastWeekday(2, 1) }),
  workItem(41, { ...NO_KIND, title: 'Look into the login test flake', item_type: 'todo', state: 'draft', flow_step: null, agent_step: null, created_at: lastWeekday(2) }),
];
export function boardSample(board: string) {
  const fewer = board === 'G-MoveTab' ? 1 : 0;
  const shownRunning = running.slice(0, running.length - fewer);
  const state = snapshot({
    ...sample,
    work_items: [{ ...retry, agent_step: board === 'R14-Nav-n3b' ? 'code' : 'plan', session_ids: ['retry-start', 'build'] }, { ...login, flow_step: 'review', agent_step: 'fix_plan',
      session_ids: ['login-start', 'login-build', 'review'] }, question, ...shownRunning.map(row => row.item), ...todos.slice(0, todos.length - fewer), ...(board === 'R14-Tabs-Overflow' ? [exportItem, cli] : [])],
    sessions: [{ ...build, state_since: minutesBefore(2) }, retryStart, loginStart, loginBuild, loginReview, anton, ...shownRunning.map(row => row.agent)],
    open_asks: [{ ...sample.open_asks[0], opened_at: minutesBefore(2), ...(board === 'R10-Close' && {
      kind: 'plan_review' as const, source: 'hook' as const, harness: 'claude_code' as const,
      summary: 'ExitPlanMode', plan: 'Retry the sync job on network errors.', estimate_text: '2 to 3 h',
    }) }, ask('fix-plan', { kind: 'plan_review', session_id: review.session_id,
      work_item_id: login.id, agent_name: 'Review', summary: 'Approve the fix plan?', opened_at: minutesBefore(34) })],
  });
  if (board !== 'C-Done') return state;
  const hours = new Map<string, Pick<InboxWorkItem, 'took_hours' | 'first_estimate_high_hours'>>([
    [retry.id, { took_hours: 4, first_estimate_high_hours: 3 }],
    [question.id, { took_hours: 1, first_estimate_high_hours: null }],
  ]);
  return {
    ...state,
    work_items: state.work_items.map(item => {
      const measured = hours.get(item.id);
      return measured ? { ...item, ...measured, state: 'done' as const, closed_reason: 'done' as const } : item;
    }),
    sessions: state.sessions.map(session => session.work_item_id && hours.has(session.work_item_id)
      ? { ...session, state: 'done' as const, group: 'ended' as const } : session),
    open_asks: state.open_asks.filter(ask => !ask.work_item_id || !hours.has(ask.work_item_id)),
  };
}
const exportItem = workItem(36, { title: 'The export times out on big projects' });
const cli = workItem(42, { title: 'Add a --version flag to the CLI' });
export const WORK_ITEM_TAB_BOARDS = ['R14-Tabs', 'R14-Tabs-Overflow', 'R14-Tabs-Close', 'R14-Split', 'R14-Light',
  'R14-Relaunch', 'G-MoveTab', 'SideBar-RowMenu', 'RT4-After-Two-v3', 'R11-Keys', 'REF-Keys'];

/* The boards that draw this side bar. */
export const SIDE_BAR_BOARDS = ['R14-Nav-n3b', 'R14-OpenB', ...WORK_ITEM_TAB_BOARDS];

/* The to-do boards, in the Normal style on R14's side bar: R10-Todo opens
   the deploy key's to-do page, ST-Pages-Todo the same page with ?load=error
   or ?load=stale, R11-Capture opens Capture over the flake's finding,
   R8-Reader selects that finding's passage, and C-Done-Todo lists a to-do
   that Mark done ended, under the "To-do added" toast. Their dates read as
   the boards draw them on Saturday 12 Dec 2026 at 10:41 PM, the time the
   canvas capture fixes the page's clock to. */
export const TODO_BOARDS = ['R10-Todo', 'ST-Pages-Todo', 'R11-Capture', 'R8-Reader', 'C-Done-Todo'];
export const TODO_NOTE = 'The staging deploy key expires on Dec 6. Rotate it in the vault, then update the CI secret.';
/* R10-Todo's to-do: Low, due Dec 5, added on Monday 7 Dec, its note on a
   page of its own. */
export const deployKeyTodo = { ...todos[0], priority: 4 as const, due: '2026-12-05', notes_page_id: 'todo-note',
  created_at: new Date(2026, 11, 7, 9, 30).toISOString() };
export function todoBoardSample(board: string) {
  const sampled = boardSample(board);
  return { ...sampled, work_items: sampled.work_items.map(item => (item.id === deployKeyTodo.id ? deployKeyTodo : item)) };
}
/* The passage R11-Capture quotes and R8-Reader selects, the title the user
   types over it in Capture, and the line Capture names its source with. */
export const CAPTURE_QUOTE = 'run the login test 50 times before review';
export const CAPTURE_TITLE = 'Run the login test 50 times before review tomorrow';
export const CAPTURE_SOURCE = 'From the finding Login flake: the cookie parser throws… · on Fix the flaky login test';
/* The to-do the "To-do added" toast names, as Capture's Add returns it. */
export const capturedTodo = workItem(42, { ...NO_KIND, title: 'Run the login test 50 times before review', item_type: 'todo', state: 'draft',
  flow_step: null, agent_step: null });

function page(id: string, title: string, body: string, kind: PageDetail['kind'], item = retry): PageDetail {
  return { page_id: id, title, kind, project_id: 'p1', project_name: 'engineering',
    work_item_id: item.id, work_item_title: item.title,
    writer_name: 'Build', writer_flow_agent: 'build', writer_session_id: 'build',
    updated_at: retry.updated_at, read_at: null, asked: null, path: id + '.md', version: 1, head_version: 1,
    trashed_at: null, file_missing: false, file_state: 'ok', body_markdown: body };
}
export const samplePages = [
  page('plan', 'Retry the sync job on network errors',
    '## What changes\n\nWrap the sync call in three retries on network errors.\n\n## Tests\n\nA success, a retry after a timeout and a retry after a reset.\n\n## Estimate\n\nThree files change.', 'plan'),
  page('finding', 'Login flake: the cookie parser throws on an empty Set-Cookie header',
    '## What I found\n\nThe parser throws when an empty Set-Cookie header arrives.\n\n## Why it matters\n\nThe request can retry after a short network interruption.\n\n## Next check\n\nAdd a regression test for the empty header.', 'findings'),
  page('note', 'Add retry to the sync job', 'Retry the sync job on network errors and keep the original error if every retry fails.', 'user_story'),
];
/* The to-do boards' pages: the flake's finding as R8-Reader draws it, and
   the deploy key's note. */
export const todoPages = [
  page('flake', 'Login flake: the cookie parser throws on an empty Set-Cookie header', [
    '## What I found',
    '17 of 20 runs passed. In the three that failed, every failure follows a login response with an empty `Set-Cookie` header. '
      + 'The test isn’t flaky: the cookie parser throws.',
    '## Where it stands',
    'Part b is done. The header still arrives empty when the session store is down, so part a stays open.',
    '## What I recommend',
    'Keep both parts, and ' + CAPTURE_QUOTE + '.',
    '## How I checked',
    'I ran `pnpm test login --repeat 20` on the branch and logged each response’s headers.',
  ].join('\n\n'), 'findings', login),
  { ...page('todo-note', 'Rotate the staging deploy key', TODO_NOTE, 'user_story', deployKeyTodo), writer_name: null,
    writer_flow_agent: null, writer_session_id: null },
];
export const navigationPages = [
  { ...page('login-finding', 'Login flake: the cookie parser throws',
    '## What I found\n\nThe parser throws when an empty Set-Cookie header arrives.', 'findings', login), updated_at: new Date(Date.now() - 20 * 60_000).toISOString() },
  { ...page('login-reads', 'Where the login test reads the cookie',
    '## Where it reads\n\nThe login test reads the cookie in its second step.', 'findings', login), updated_at: new Date(Date.now() - 90 * 60_000).toISOString() },
  ...samplePages,
];

/* Each board's tabs, as the steps the user took to reach them. */
export function boardLayout(board: string) {
  let layout = initialWorkspace();
  if (board === 'Main' || board === 'Terminal') return layout;
  const itemA: WorkspaceRoute = { kind: 'workItem', id: retry.id, title: retry.title };
  const itemB: WorkspaceRoute = { kind: 'workItem', id: login.id, title: login.title };
  const finding: WorkspaceRoute = { kind: 'page', id: 'finding', workItemId: login.id, title: samplePages[1].title };
  const plan: WorkspaceRoute = { kind: 'page', id: 'plan', workItemId: retry.id, title: samplePages[0].title };
  const open = (route: WorkspaceRoute, options = {}) => { layout = workspaceReducer(layout, { type: 'open', route, options }); };
  if (board === 'R14-Nav-n3b') {
    open(itemA);
    open({ kind: 'agent', id: 'build', workItemId: retry.id });
    open(itemB);
    open({ kind: 'agent', id: 'login-build', workItemId: login.id });
    open({ kind: 'agent', id: 'review', section: 'terminal', workItemId: login.id });
    return layout;
  }
  if (WORK_ITEM_TAB_BOARDS.includes(board)) {
    const speed = running[1].item;
    const tray = running[0].item;
    const names = board === 'R14-Tabs-Overflow' ? [login, retry, speed, tray, running[2].item, exportItem, ...todos, cli]
      : board === 'R14-Relaunch' ? [login, speed, retry] : board === 'R14-Split' ? [retry, login]
      : board === 'G-MoveTab' ? [login, retry, tray, speed] : board === 'R14-Tabs-Close' ? [retry, login, speed, tray]
      : board === 'SideBar-RowMenu' ? [login, retry, tray] : board === 'RT4-After-Two-v3' ? [login]
      : board === 'R11-Keys' || board === 'REF-Keys' ? [] : [retry, login, speed];
    open({ kind: 'inbox' });
    for (const row of names) open({ kind: 'workItem', id: row.id, title: row.title });
    if (board === 'R14-Split') {
      open(plan);
      open({ kind: 'agent', id: 'build', workItemId: retry.id, section: 'terminal' });
    } else if (board === 'R14-Tabs' || board === 'R14-Tabs-Close') {
      open({ kind: 'agent', id: 'login-build', title: 'Build', workItemId: login.id, section: 'terminal' });
    } else if (board === 'G-MoveTab') {
      layout = workspaceReducer(layout, { type: 'move', key: 'workItem:' + tray.id, beforeKey: 'workItem:' + retry.id });
      open(itemB);
    } else if (board === 'R14-Light' || board === 'R14-Relaunch' || board === 'RT4-After-Two-v3') open(itemB);
    else open({ kind: 'inbox' });
    return layout;
  }
  const first: WorkspaceRoute = board === 'G-AntonTab' ? { kind: 'workItem', id: question.id, title: question.title } : itemA;
  open(first);
  if (board === 'G-AntonTab') {
    open({ kind: 'agent', id: 'answer', workItemId: question.id });
    return layout;
  }
  if (board === 'R10-Close') return layout;
  /* R10-Todo and ST-Pages-Todo open the to-do after the sync job, from its
     side bar row (the fixture's OpenTodoBoard); R11-Capture and R8-Reader
     open the flake's finding. */
  if (board === 'R10-Todo' || board === 'ST-Pages-Todo') return layout;
  if (board === 'R11-Capture' || board === 'R8-Reader') {
    open({ kind: 'page', id: 'flake', workItemId: login.id, title: todoPages[0].title });
    return layout;
  }
  if (board === 'C-Done' || board === 'C-Done-Todo') {
    open({ kind: 'inbox', listTab: 'done' });
    return layout;
  }
  if (board === 'W-Conn' || board === 'R10-Select' || board === 'R10-All') {
    open({ kind: 'inbox' });
    return layout;
  }
  /* Build's page, whose History tab the fixture picks (RT2-After-Fold-v4). */
  if (board === 'RT2-History') {
    open({ kind: 'agent', id: 'build', workItemId: retry.id });
    return layout;
  }
  /* The sync job's page alone, whose Details the fixture opens, or in
     Linear's layout. */
  if (board === 'C-Details' || LINEAR_BOARDS.includes(board)) return layout;
  open(itemB);
  if (board === 'R14-OpenB') {
    open(finding);
    open({ kind: 'agent', id: 'review', workItemId: login.id });
    open(itemB);
  } else if (board === 'R14-AgentChat') {
    open(itemA);
    open({ kind: 'agent', id: 'build', workItemId: retry.id });
  }
  return layout;
}

/* A board's layout as the desktop saves it: each tab's history and the step it shows. */
export function savedBoard(board: string) {
  return savedWorkspace(boardLayout(board));
}

/* WI-Linear-a4, WI-Linear-a-Activity and WI-Linear-a-History: the sync job
   on its own page. Plan finished with one finding, Build waits on its
   plan with one finding and Ultracode on, and an Anton agent sits idle. The
   costs add up to the board's $3.78. RT2-History is Build's page on the same
   sample. */
export const LINEAR_BOARDS = ['WI-Linear-a4', 'WI-Linear-a-Activity', 'WI-Linear-a-History', 'RT2-History'];
const linearStart = agent('retry-start', retry.id, { name: 'Plan', flow_agent: 'start_work', group: 'ended', state: 'done',
  pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' }, launched_at: minutesBefore(70), state_since: minutesBefore(32) });
const linearBuild = agent('build', retry.id, { group: 'needs_you', state: 'needs_you', launched_at: minutesBefore(32),
  state_since: minutesBefore(2), pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' } });
const linearAnton = agent('answer', retry.id, { harness: 'anton', name: 'Ask about retry limits', flow_agent: 'ask_about',
  group: 'idle', state: 'idle', pick: { model: 'claude-sonnet-5-5', effort: null }, launched_at: minutesBefore(6), state_since: minutesBefore(3) });
const linearCost = (session_id: string, usd: number, minutes: number) => ({ session_id, usd_priced: usd, unpriced_requests: 0,
  usd_list: null, working_seconds: minutes * 60, served_by: [], cost_unavailable: false });
export const linearSample = snapshot({
  work_items: [{ ...retry, priority: 1, due: nextFriday(), flow_step: 'build', agent_step: 'plan',
    sources: [{ provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' }],
    branch: 'feat/add-retry-sync-job', session_ids: ['retry-start', 'build', 'answer'], created_at: lastWeekday(1) }],
  sessions: [linearBuild, linearStart, linearAnton],
  /* Build's plan as the sidecar opens it, answered from the page. */
  open_asks: [ask('plan', { kind: 'plan_review', session_id: 'build', work_item_id: retry.id, agent_name: 'Build', source: 'sidecar',
    handoff: { kind: 'plan', flow_agent: 'build', report_written: false }, plan: 'Retry three times with backoff.',
    parts: [], answerable_in: ['inbox'], summary: 'Retry three times with backoff', opened_at: minutesBefore(2) })],
  session_costs: [linearCost('build', 3_100_000, 29), linearCost('retry-start', 620_000, 38), linearCost('answer', 60_000, 3)],
});
/* The Linear sample after the coordinator's change card made the sync job
   high priority a moment ago, from medium, with its Undo still offered: the
   work item page's Undo line under the view pills. */
export function changedSample(sample: typeof linearSample): typeof linearSample {
  const raise = {
    action: 'set_priority', work_item_id: retry.id, target_id: null, target_title: null, value: 2, before: 3,
    reason: 'It blocks the nightly import.', selected: true, title: retry.title, outcome: 'applied', refusal: null, undo: true,
  } as const;
  return {
    ...sample, work_items: sample.work_items.map(item => ({ ...item, priority: 2 })),
    recent_change_cards: [ask('change-1', { kind: 'work_item_change', session_id: 'coord-1', agent_name: 'coord-general',
      source: 'sidecar', state: 'answered', summary: 'Plan', answerable_in: ['inbox'], opened_at: minutesBefore(1),
      answered_at: new Date().toISOString(), changes: [raise], undo_available: [0] })],
  };
}
/* The sync job's answered asks, newest close first, as the answers route
   pages them: Plan's picks and its sign-off sent back with a note, and
   two of Build's permissions allowed once. */
export const linearAnswers = [
  ask('build-write', { session_id: 'build', work_item_id: retry.id, agent_name: 'Build', state: 'answered', decision: 'allow_once',
    opened_seq: 14, answered_at: minutesBefore(4), closed_at: minutesBefore(4), summary: 'Write sync_job.py?',
    grant: { type: 'file_write', command: null, paths: ['sync_job.py'], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } }),
  ask('build-bash', { session_id: 'build', work_item_id: retry.id, agent_name: 'Build', state: 'answered', decision: 'allow_once',
    opened_seq: 13, answered_at: minutesBefore(9), closed_at: minutesBefore(9), summary: 'Run pytest tests/sync?',
    grant: { type: 'command', command: 'pytest tests/sync', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } }),
  ask('start-sign-off', { kind: 'sign_off', session_id: 'retry-start', work_item_id: retry.id, agent_name: 'Plan', source: 'sidecar',
    state: 'answered', decision: 'send_back', opened_seq: 11, answered_at: minutesBefore(40), closed_at: minutesBefore(40),
    summary: 'Sign off Plan’s ticket draft?', answerable_in: ['inbox'],
    handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true, note: 'Name the retry limit in the ticket.' } }),
  { ...ask('start-picks', { kind: 'next_agent', session_id: 'retry-start', work_item_id: retry.id, agent_name: 'Plan', source: 'sidecar',
    state: 'answered', decision: 'start', opened_seq: 10, answered_at: minutesBefore(70), closed_at: minutesBefore(70),
    summary: 'Plan runs on?', answerable_in: ['inbox'] }),
  go_pick: { flow_agent: 'start_work', harness: 'claude_code', launch_mode: 'own_login', model: 'claude-sonnet-5-5', effort: 'medium',
    ultracode: false, mode: 'manual', permission_mode: null } },
];
/* The coming Friday, or today on a Friday: the board's due day. */
function nextFriday() {
  const at = new Date();
  at.setDate(at.getDate() + ((5 - at.getDay() + 7) % 7));
  return [at.getFullYear(), at.getMonth() + 1, at.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}
const DESCRIPTION = 'The sync job gives up after one timeout, so a slow API call leaves the nightly import half done. '
  + 'Add a retry with backoff: three tries, and log each one with its wait.';
const BUILD_NOTE = 'The API client already has a timeout setting, so the retry wraps the call and keeps that timeout.';
export const linearPages: PageDetail[] = [
  { ...page('calls-api', 'Where the sync job calls the API', '## Where it calls\n\nThe sync job calls the API once per batch.', 'findings'),
    updated_at: minutesBefore(20) },
  { ...page('gives-up', 'The sync job gives up after one timeout', '## What I found\n\nThe sync job stops after its first timeout.', 'findings'),
    writer_name: 'Plan', writer_flow_agent: 'start_work', writer_session_id: 'retry-start', updated_at: lastWeekday(1) },
  { ...page('note', 'Add retry to the sync job', DESCRIPTION + '\n\n- ' + BUILD_NOTE, 'user_story'), version: 2, head_version: 2 },
];
/* The description's two versions: yours from Monday, and Build's note, which
   the page labels "Build, 12 min ago:" from this version. */
export const linearVersions = [
  { page_id: 'note', version: 2, sha256: 'b', base_version: 1, actor: { kind: 'session' as const, id: 'build' }, actor_name: 'Build',
    summary: null, restored_from: null, created_at: minutesBefore(12) },
  { page_id: 'note', version: 1, sha256: 'a', base_version: null, actor: { kind: 'user' as const, id: 'owner' },
    summary: null, restored_from: null, created_at: lastWeekday(1) },
];
export function linearVersionBody(version: number) {
  return version === 2 ? linearPages[2].body_markdown : DESCRIPTION;
}
