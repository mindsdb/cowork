import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readVersion, type PageSummary, type PageVersionDetail } from '../library/pages';
import { readFindingsSync } from '../workItems';
import { agent, minutesAgo, NOW, workItemUuid } from './inboxFixtures';
import { dateTitle, stepTimeLabel } from './inboxLabels';
import { WorkItemFindings } from './WorkItemFindings';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const ID = workItemUuid(12);

function finding(id: string, title: string, fields: Partial<PageSummary> = {}): PageSummary {
  return { page_id: id, project_id: 'p1', project_name: 'general', kind: 'findings', title, path: id + '.md',
    writer_session_id: null, writer_flow_agent: null, work_item_id: ID, work_item_title: null, head_version: 1,
    updated_at: minutesAgo(30), read_at: null, asked: null, trashed_at: null, file_missing: false, ...fields };
}

const review = agent('review', ID, { name: 'review-3f9a', flow_agent: 'review' });
const shared = finding('canonical', 'Findings · Retry the sync job');
const markdown = '# Findings\n\n## Signed plan\n\n1. Reproduce the retry.\n\n## Decisions\n\n- Keep the retry.\n\n## Findings\n\n### Build\n\n#### First observation\n- What it means.\n- Recommendation.\n\n#### Second observation\n- What it means.\n\n## Change log\n';

vi.mock('../library/pages', async importOriginal => ({
  ...await importOriginal<typeof import('../library/pages')>(), readVersion: vi.fn(),
}));
vi.mock('../workItems', async importOriginal => ({
  ...await importOriginal<typeof import('../workItems')>(), readFindingsSync: vi.fn(),
}));

const reviewVersion: PageVersionDetail = {
  page_id: shared.page_id, version: 1, base_version: null, sha256: 'ab', body_markdown: markdown,
  actor: { kind: 'session', id: review.session_id }, actor_flow_agent: 'review', actor_name: 'Review',
  summary: null, restored_from: null, created_at: shared.updated_at,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readVersion).mockResolvedValue(reviewVersion);
});

it('opens the one Library record, and its sections at the original lines, without marking the page read', async () => {
  const open = vi.fn();
  const user = userEvent.setup();
  render(<WorkItemFindings page={shared} workItemId={ID} agents={[review]} onOpenFinding={open} />);
  const decisions = await screen.findByRole('button', { name: 'Decisions 1' });
  expect(screen.getByText('Only in the Library · no Linear ticket')).toBeVisible();
  expect(screen.getByText(/Last changed by Review/)).toHaveAttribute('title', dateTitle(shared.updated_at, 'en'));
  expect(readFindingsSync).not.toHaveBeenCalled();
  expect(readVersion).toHaveBeenCalledWith('canonical', 1, expect.any(AbortSignal));
  await user.click(screen.getByRole('button', { name: /Findings · Retry the sync job/ }));
  expect(open).toHaveBeenLastCalledWith(shared);
  await user.click(decisions);
  expect(open).toHaveBeenLastCalledWith(shared, 7);
  expect(screen.getByRole('button', { name: 'Plan' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Build’s findings 2' })).toBeVisible();
});

it.each(['\r\n', '\r', '\n'])('counts stage decisions and dated hand-offs in documents using %j', async separator => {
  const open = vi.fn();
  const user = userEvent.setup();
  const lines = [
    '---', 'title: Build', '---', '', '<!--', '## Decisions', '- Hidden', '-->', '',
    '## Decisions', '', '### Plan', '', '- Keep retries.', '', '### Build', '', '- Skip 404.', '',
    '~~~md', '## Change log', '- Example', '~~~', '',
    '## Change log', '', '**2026-12-01 10:52** · Build: sent a request.', '',
    '**2026-12-01 09:52** · Plan: handed off to Build.', '',
    '## Findings', '', '### Build', '', '#### A real finding', '', '- A detail.',
  ];
  vi.mocked(readVersion).mockResolvedValue({ ...reviewVersion, body_markdown: lines.join(separator) });
  render(<WorkItemFindings page={shared} workItemId={ID} agents={[review]} onOpenFinding={open} />);
  await user.click(await screen.findByRole('button', { name: 'Decisions 2' }));
  expect(open).toHaveBeenLastCalledWith(shared, lines.lastIndexOf('## Decisions') + 1);
  await user.click(screen.getByRole('button', { name: 'Change log 2' }));
  expect(open).toHaveBeenLastCalledWith(shared, lines.lastIndexOf('## Change log') + 1);
  expect(screen.getAllByRole('button', { name: /Decisions|Change log/ })).toHaveLength(2);
  expect(screen.getByRole('button', { name: 'Build’s findings 1' })).toBeVisible();
});

it('shows the actual destination and sync state for a linked document', async () => {
  vi.mocked(readFindingsSync).mockResolvedValue({
    page_id: shared.page_id, state: 'synced', common_version: 1, conflict_version: null, error: null,
    destination: null, document_url: 'https://linear.app/sample/document/findings', last_synced_at: shared.updated_at,
  });
  render(<WorkItemFindings page={shared} workItemId={ID} ticket="NW-128" agents={[]} onOpenFinding={vi.fn()} />);
  expect(await screen.findByText('In step', { exact: false })).toBeVisible();
  expect(screen.getByText(/On Linear with NW-128/)).toBeVisible();
});

it('replaces a stale success when the next status read fails', async () => {
  vi.mocked(readFindingsSync).mockResolvedValueOnce({
    page_id: shared.page_id, state: 'synced', common_version: 1, conflict_version: null, error: null,
    destination: null, document_url: 'https://linear.app/sample/document/findings', last_synced_at: shared.updated_at,
  }).mockRejectedValueOnce(new Error('offline'));
  const props = { page: shared, workItemId: ID, ticket: 'NW-128', agents: [], onOpenFinding: vi.fn() };
  const card = render(<WorkItemFindings {...props} refresh={1} />);
  expect(await screen.findByText('In step')).toBeVisible();
  card.rerender(<WorkItemFindings {...props} refresh={2} />);
  expect(await screen.findByText('Couldn’t sync')).toBeVisible();
  expect(screen.queryByText('In step')).toBeNull();
});

it('rechecks a pending push on the same head and pauses when the card is hidden', async () => {
  vi.useRealTimers();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const link = { page_id: shared.page_id, common_version: 1, conflict_version: null, error: null,
    destination: null, document_url: 'https://linear.app/sample/document/findings', last_synced_at: shared.updated_at };
  vi.mocked(readFindingsSync).mockResolvedValueOnce({ ...link, state: 'pending' }).mockResolvedValue({ ...link, state: 'synced' });
  const props = { page: shared, workItemId: ID, ticket: 'NW-128', agents: [], onOpenFinding: vi.fn() };
  const card = render(<WorkItemFindings {...props} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(screen.getByText('Syncing')).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(screen.getByText('In step')).toBeVisible();
  card.rerender(<WorkItemFindings {...props} visible={false} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(readFindingsSync).toHaveBeenCalledTimes(2);
  expect(readVersion).toHaveBeenCalledTimes(1);
  card.unmount();
});

it('shows when the work item seeded its findings document without naming an editor', async () => {
  const created = minutesAgo(50);
  vi.mocked(readVersion).mockResolvedValue({ ...reviewVersion, actor: { kind: 'user', id: 'owner' },
    actor_name: undefined, actor_flow_agent: undefined, body_markdown: '## Signed plan\n\n## Decisions\n',
    summary: "Created the work item's findings document", created_at: created });
  render(<WorkItemFindings page={shared} workItemId={ID} agents={[]} onOpenFinding={vi.fn()} />);
  expect(await screen.findByText('Created · ' + stepTimeLabel(created, NOW, 'en'))).toHaveAttribute('dateTime', created);
  expect(screen.queryByText(/Last changed by/)).toBeNull();
});

it.each([
  [{ kind: 'user', id: 'owner' }, 'You'],
  [{ kind: 'auto', id: null }, 'Auto'],
  [{ kind: 'external', id: null }, 'Your editor'],
  [{ kind: 'external', id: null, provider: 'linear' }, 'Linear'],
  [{ kind: 'session', id: null }, 'Agent'],
] as const)('attributes a later save from %o using the Library’s English label', async (actor, author) => {
  vi.mocked(readVersion).mockResolvedValue({ ...reviewVersion, actor, actor_name: undefined, actor_flow_agent: undefined,
    version: 2, base_version: 1 });
  render(<WorkItemFindings page={{ ...shared, head_version: 2 }} workItemId={ID} agents={[]} onOpenFinding={vi.fn()} />);
  expect(await screen.findByText(`Last changed by ${author}, ${stepTimeLabel(shared.updated_at, NOW, 'en')}`)).toBeVisible();
});
