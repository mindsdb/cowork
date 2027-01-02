import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FindingsSyncState } from '../../../../shared/factory-contract';
import { movePageDraft } from '../library/pageDraft';
import { PageEditSession } from '../library/PageEditor';
import { readVersion, savePageVersion, type PageSummary, type PageVersionDetail } from '../library/pages';
import { readFindingsSync, retryFindingsSync } from '../workItems';
import { agent, minutesAgo, NOW, workItemUuid } from './inboxFixtures';
import { dateTitle, stepTimeLabel } from './inboxLabels';
import { changeLocale } from '../../../lib/i18n';
import { STAGE_HEADINGS, WorkItemFindings } from './WorkItemFindings';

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
  ...await importOriginal<typeof import('../library/pages')>(), readVersion: vi.fn(), savePageVersion: vi.fn(),
}));
vi.mock('../workItems', async importOriginal => ({
  ...await importOriginal<typeof import('../workItems')>(), readFindingsSync: vi.fn(), retryFindingsSync: vi.fn(),
}));

const reviewVersion: PageVersionDetail = {
  page_id: shared.page_id, version: 1, base_version: null, sha256: 'ab', body_markdown: markdown,
  actor: { kind: 'session', id: review.session_id }, actor_flow_agent: 'review', actor_name: 'Review',
  summary: null, restored_from: null, created_at: shared.updated_at,
};

const linked: FindingsSyncState = {
  page_id: shared.page_id, state: 'synced', common_version: 1, conflict_version: null, error: null,
  destination: { project_id: 'p1', page_id: shared.page_id, work_item_id: ID, owner_user_id: 'owner', issue_id: 'i',
    workspace_id: 'w', viewer_id: 'v', connection: 'Northwind', team: 'NW', ticket: 'NW-128',
    ticket_url: 'https://linear.app/sample/issue/NW-128' },
  document_url: 'https://linear.app/sample/document/findings', last_synced_at: minutesAgo(2),
};
const NOT_CONNECTED: Partial<FindingsSyncState> = { state: 'unavailable', error: 'connection_unavailable' };
const RETRY = { name: 'Linear: Sync failed · Findings · Retry the sync job' };

function linkedCard(sync: Partial<FindingsSyncState>, props: Partial<Parameters<typeof WorkItemFindings>[0]> = {}) {
  vi.mocked(readFindingsSync).mockResolvedValue({ ...linked, ...sync });
  const open = vi.fn();
  return { open, card: <WorkItemFindings page={shared} workItemId={ID} ticket="NW-128" agents={[]} onOpenFinding={open} {...props} /> };
}

/* The card's sync state, which holds the word that shows. */
async function syncState(word: string): Promise<HTMLElement> {
  return (await screen.findByText(word)).closest<HTMLElement>('[data-sync]')!;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readVersion).mockResolvedValue(reviewVersion);
});

it('opens the one Library record, and its sections at the original lines, without marking the page read', async () => {
  const open = vi.fn();
  const user = userEvent.setup();
  render(<WorkItemFindings page={shared} workItemId={ID} agents={[review]} onOpenFinding={open} />);
  const decisions = await screen.findByRole('button', { name: 'Decisions 1' });
  expect(screen.getByText('Only in the Library')).toBeVisible();
  expect(document.querySelector('[data-sync]')).toBeNull();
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

/* The card's links to the page's sections, in the card's order. */
const links = () => [...document.querySelectorAll('.factory-wi-findings__sections button')].map(button => button.textContent);

it("links each stage's and session's own section and the change log in the page's order, by its name in the user's language", async () => {
  const open = vi.fn();
  const lines = [
    '# Findings · Retry the sync job', '',
    '## Plan', '', 'The retry loop never backs off.', '', '### Decisions', '', '- Keep retries.', '',
    '## Build', '', 'The fixture shares one port.', '',
    '## Session 1', '', 'The port is free.', '',
    '## Session 12', '', 'Another run.', '',
    '## Review', '', 'Nothing to change.', '',
    '## Session notes', '', 'No session wrote this.', '',
    '## Needs your word', '', '- Drop the old flag?', '',
    '## Earlier findings', '', '### Build', '', '- An older one.', '',
    '## Change log', '', '**2026-12-01 09:52** · Plan: handed off to Build.',
  ];
  vi.mocked(readVersion).mockResolvedValue({ ...reviewVersion, body_markdown: lines.join('\n') });
  render(<WorkItemFindings page={shared} workItemId={ID} agents={[review]} onOpenFinding={open} />);
  await screen.findByRole('button', { name: 'Plan’s findings' });
  expect(links()).toEqual(['Plan’s findings', 'Build’s findings', 'Session 1’s findings', 'Session 12’s findings', 'Review’s findings', 'Change log 1']);
  for (const name of ['Review', 'Session 1', 'Session 12']) {
    await userEvent.click(screen.getByRole('button', { name: `${name}’s findings` }));
    expect(open).toHaveBeenLastCalledWith(shared, lines.indexOf(`## ${name}`) + 1);
  }
  await act(() => changeLocale('es'));
  try {
    expect([links()[0], links()[2]]).toEqual(['Hallazgos de Planificación', 'Hallazgos de Sesión 1']);
  } finally { await act(() => changeLocale('en')); }
});

it("links a stage's own section alone on an older page that also holds the stage under Findings", async () => {
  const open = vi.fn();
  const lines = [
    '# Findings · Retry the sync job', '',
    '## Findings', '', '### Build', '', '#### An older finding', '', '### Session 1', '', '### Review', '', '#### A finding', '',
    '## Build', '', 'The fixture shares one port.', '',
    '## Session 1', '', 'The port is free.', '',
    '## Change log',
  ];
  vi.mocked(readVersion).mockResolvedValue({ ...reviewVersion, body_markdown: lines.join('\n') });
  render(<WorkItemFindings page={shared} workItemId={ID} agents={[review]} onOpenFinding={open} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Build’s findings' }));
  expect(open).toHaveBeenLastCalledWith(shared, lines.indexOf('## Build') + 1);
  expect(links()).toEqual(['Review’s findings 1', 'Build’s findings', 'Session 1’s findings', 'Change log']);
});

// The paired contract test supplies the sidecar that writes these headings:
// FACTORY_SIDECAR_CHECKOUT names a cowork-server checkout.
const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
it.skipIf(!sidecar)("names each stage as the paired sidecar heads its section, leaving out the agents that run no stage", () => {
  const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c',
    'import json; from cowork.factory.work_item_contracts import FLOW_AGENT_LABELS, STAGE_AGENTS; ' +
    'print(json.dumps({FLOW_AGENT_LABELS[agent]: agent for agent in STAGE_AGENTS}))',
  ], { encoding: 'utf8', timeout: 25_000 });
  expect(Object.fromEntries(STAGE_HEADINGS)).toEqual(JSON.parse(output));
}, 30_000);

it('shows the actual destination and sync state for a linked document', async () => {
  vi.mocked(readFindingsSync).mockResolvedValue({
    page_id: shared.page_id, state: 'synced', common_version: 1, conflict_version: null, error: null,
    destination: null, document_url: 'https://linear.app/sample/document/findings', last_synced_at: shared.updated_at,
  });
  render(<WorkItemFindings page={shared} workItemId={ID} ticket="NW-128" agents={[]} onOpenFinding={vi.fn()} />);
  expect(await screen.findByText('Synced')).toBeVisible();
  expect(screen.getByText(/On Linear with NW-128/)).toBeVisible();
});

it.each<[string, Partial<FindingsSyncState>, string, string]>([
  ['a synced document', {}, 'Synced', 'Synced 2 min ago'],
  ['an open conflict', { state: 'conflict', conflict_version: 2 }, 'Synced', 'Synced 2 min ago'],
  ['a sync that is off', { state: 'stopped' }, 'Not synced', 'Sync is off'],
  ['a failed sync', NOT_CONNECTED, 'Sync failed', 'Linear isn’t connected. Click to retry.'],
])('says %s in one word, with the rest in a tooltip that hover and focus open', async (_, sync, word, tip) => {
  const user = userEvent.setup();
  render(linkedCard(sync).card);
  const state = await syncState(word);
  expect(state).toHaveAccessibleDescription(tip);
  /* The hidden description is the only copy until the tooltip opens. */
  expect(screen.getAllByText(tip)).toHaveLength(1);
  await user.hover(state);
  await waitFor(() => expect(screen.getAllByText(tip)).toHaveLength(2));
  await user.unhover(state);
  await waitFor(() => expect(screen.getAllByText(tip)).toHaveLength(1));
  /* The card's toggle and the document's title come first. */
  for (let stop = 0; stop < 3; stop++) await user.tab();
  expect(state).toHaveFocus();
  await waitFor(() => expect(screen.getAllByText(tip)).toHaveLength(2));
});

it('gives Syncing no tooltip and no tab stop', async () => {
  render(linkedCard({ state: 'pending' }).card);
  const state = await syncState('Syncing');
  expect(state).not.toHaveAccessibleDescription();
  expect(state).toHaveAttribute('tabindex', '-1');
});

it('shows no state before the first answer, or while the document syncs nowhere', async () => {
  let answer!: (state: FindingsSyncState) => void;
  const { card } = linkedCard({});
  vi.mocked(readFindingsSync).mockReturnValue(new Promise(resolve => { answer = resolve; }));
  render(card);
  expect(await screen.findByText('In the Library · NW-128')).toBeVisible();
  expect(document.querySelector('[data-sync]')).toBeNull();
  await act(async () => answer({ ...linked, state: 'local', destination: null, document_url: null, last_synced_at: null }));
  expect(screen.getByText('In the Library · NW-128')).toBeVisible();
  expect(document.querySelector('[data-sync]')).toBeNull();
});

it('retries on a click on Sync failed, and leaves the page closed', async () => {
  const user = userEvent.setup();
  const { card, open } = linkedCard(NOT_CONNECTED);
  let answer!: (state: FindingsSyncState) => void;
  vi.mocked(retryFindingsSync).mockReturnValue(new Promise(resolve => { answer = resolve; }));
  render(card);
  await user.click(await screen.findByRole('button', RETRY));
  expect(retryFindingsSync).toHaveBeenCalledExactlyOnceWith(ID);
  expect(await syncState('Syncing')).toBeVisible();
  vi.mocked(readFindingsSync).mockResolvedValue(linked);
  await act(async () => answer(linked));
  expect(await syncState('Synced')).toBeVisible();
  expect(open).not.toHaveBeenCalled();
});

it.each<[string, Partial<FindingsSyncState>]>([
  ['Synced', {}], ['Syncing', { state: 'pending' }], ['Not synced', { state: 'stopped' }],
])('opens the page on a click on %s or on the time', async (word, sync) => {
  const user = userEvent.setup();
  const { card, open } = linkedCard(sync);
  render(card);
  await user.click(await syncState(word));
  expect(open).toHaveBeenCalledExactlyOnceWith(shared);
  await user.click(document.querySelector('time')!);
  expect(open).toHaveBeenCalledTimes(2);
  expect(retryFindingsSync).not.toHaveBeenCalled();
});

it('keeps the work item open on the second press of a double click on Sync failed', async () => {
  const user = userEvent.setup();
  const { card, open } = linkedCard(NOT_CONNECTED);
  vi.mocked(retryFindingsSync).mockReturnValue(new Promise(() => {}));
  render(card);
  await user.dblClick(await screen.findByRole('button', RETRY));
  expect(await syncState('Syncing')).toBeVisible();
  expect(retryFindingsSync).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
});

it('gives the reason but no retry while the window has no connection to the sidecar', async () => {
  const user = userEvent.setup();
  const { card, open } = linkedCard(NOT_CONNECTED, { connected: false });
  render(card);
  const state = await syncState('Sync failed');
  expect(state).toHaveAccessibleDescription('Linear isn’t connected.');
  expect(screen.queryByRole('button', RETRY)).toBeNull();
  await user.click(state);
  expect(retryFindingsSync).not.toHaveBeenCalled();
  expect(open).toHaveBeenCalledExactlyOnceWith(shared);
});

it.each<[string, number, PageVersionDetail['actor'], string]>([
  ['reads Outdated while an open edit is behind the version Linear wrote', 2, { kind: 'external', id: null, provider: 'linear' }, 'Outdated'],
  ['reads Synced over an open edit when an agent wrote the newer version', 2, { kind: 'session', id: 'build' }, 'Synced'],
  ['reads Synced over an open edit when the newest version isn’t on Linear yet', 3, { kind: 'external', id: null, provider: 'linear' }, 'Synced'],
])('%s', async (_, head, actor, word) => {
  vi.mocked(readVersion).mockResolvedValue({ ...reviewVersion, version: head, base_version: head - 1, actor });
  vi.mocked(savePageVersion).mockResolvedValue({ page_id: shared.page_id, version: head + 1, concurrent_with: null });
  const { card } = linkedCard({ common_version: 2 }, { page: { ...shared, head_version: head } });
  /* A restored draft holds a change from the start, so the edit needs no typing. */
  movePageDraft({ pageId: shared.page_id, baseVersion: 1, text: 'My change.', separator: '\n', bom: false, savedAt: NOW });
  const view = render(<>{card}<PageEditSession page={{ ...shared, version: 1, body_markdown: markdown, file_state: 'ok' }}
    headVersion={1} agent={null} writerSessionId={null} connected={false} savesRestoredDraft onFinished={() => {}}>{() => null}</PageEditSession></>);
  await screen.findByText(/^Last changed by/);
  const state = await syncState(word);
  if (word === 'Outdated') {
    expect(state).toHaveAccessibleDescription('Linear has a newer version that isn’t in your draft yet.');
  }
  view.rerender(<>{card}</>);
  expect(await syncState('Synced')).toBeVisible();
  /* The edit saves its draft as it closes, which also clears the draft for the next test. */
  await waitFor(() => expect(savePageVersion).toHaveBeenCalledTimes(1));
});

it('replaces a stale success when the next status read fails', async () => {
  vi.mocked(readFindingsSync).mockResolvedValueOnce({
    page_id: shared.page_id, state: 'synced', common_version: 1, conflict_version: null, error: null,
    destination: null, document_url: 'https://linear.app/sample/document/findings', last_synced_at: shared.updated_at,
  }).mockRejectedValueOnce(new Error('offline'));
  const props = { page: shared, workItemId: ID, ticket: 'NW-128', agents: [], onOpenFinding: vi.fn() };
  const card = render(<WorkItemFindings {...props} refresh={1} />);
  expect(await screen.findByText('Synced')).toBeVisible();
  card.rerender(<WorkItemFindings {...props} refresh={2} />);
  expect(await screen.findByText('Sync failed')).toBeVisible();
  expect(screen.queryByText('Synced')).toBeNull();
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
  expect(screen.getByText('Synced')).toBeVisible();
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
