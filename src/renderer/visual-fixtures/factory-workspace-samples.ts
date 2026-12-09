import { agent, ask, snapshot, workItem } from '../cowork/factory/inbox/inboxFixtures';
import type { PageDetail } from '../cowork/factory/library/pages';
import { initialWorkspace, workspaceReducer, type WorkspaceRoute } from '../cowork/factory/workspace/workspaceModel';

const retry = workItem(12, { title: 'Add retry to the sync job', session_ids: ['build'], work_kind: 'feature', notes_page_id: 'note' });
const login = workItem(18, { title: 'Fix the flaky login test', session_ids: ['review'], work_kind: 'feature' });
const question = workItem(2, { title: 'How do we store user sessions today?', session_ids: ['answer'],
  work_kind: 'general', flow_step: 'answer', agent_step: 'answer' });
const build = agent('build', retry.id, { group: 'needs_you', state: 'needs_you' });
const review = agent('review', login.id, { name: 'Review', flow_agent: 'review' });
const anton = agent('answer', question.id, { harness: 'anton', name: 'Answer', flow_agent: 'answer', group: 'idle', state: 'idle' });
export const workspaceSample = snapshot({
  work_items: [retry, login, question, workItem(3, { title: 'Speed up the test suite' })],
  sessions: [build, review, anton],
  open_asks: [ask('plan', { session_id: build.session_id, work_item_id: retry.id, summary: 'Approve the plan?' })],
});

function page(id: string, title: string, body: string, kind: PageDetail['kind']): PageDetail {
  return { page_id: id, title, kind, project_id: 'p1', project_name: 'engineering',
    work_item_id: retry.id, work_item_title: retry.title, work_item_number: retry.number,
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

export function boardLayout(board: string) {
  let layout = initialWorkspace();
  if (board === 'Main' || board === 'Terminal') return layout;
  const itemA: WorkspaceRoute = { kind: 'workItem', id: retry.id, title: retry.title };
  const itemB: WorkspaceRoute = { kind: 'workItem', id: login.id, title: login.title };
  const finding: WorkspaceRoute = { kind: 'page', id: 'finding', title: samplePages[1].title };
  const plan: WorkspaceRoute = { kind: 'page', id: 'plan', title: samplePages[0].title };
  const open = (route: WorkspaceRoute, options = {}) => { layout = workspaceReducer(layout, { type: 'open', route, options }); };
  const first: WorkspaceRoute = board === 'G-AntonTab' ? { kind: 'workItem', id: question.id, title: question.title } : itemA;
  open(first);
  layout = workspaceReducer(layout, { type: 'close', key: 'welcome' });
  if (board === 'G-AntonTab') {
    open(itemA);
    open(first);
    open({ kind: 'agent', id: 'answer' }, { inPlace: true });
    return layout;
  }
  if (board === 'W-Conn') {
    open({ kind: 'inbox' });
    return layout;
  }
  open(itemB);
  if (board === 'R14-Tabs' || board === 'R14-Light' || board === 'R14-OpenB') {
    open(finding);
    open({ kind: 'agent', id: 'review' });
    open(board === 'R14-OpenB' ? itemB : itemA);
  } else if (board === 'R14-Relaunch' || board === 'R14-Split' || board === 'G-MoveTab') {
    if (board === 'R14-Relaunch') open(finding);
    open(itemA);
    if (board === 'R14-Split') open({ kind: 'agent', id: 'build' }, { inPlace: true });
    open(board === 'G-MoveTab' ? finding : plan, { otherPane: true });
  } else if (board === 'R14-AgentChat') {
    open(itemA); open({ kind: 'agent', id: 'build' }, { inPlace: true });
  }
  return layout;
}
