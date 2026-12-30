import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { BranchFailures } from '../../../../shared/factory-branch';
import type { FactoryAsk } from '../asks/types';
import { ask, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { REOPEN_WAIT_MS } from '../inbox/startCardReopen';
import { forgetRepositoryRemovals } from '../inbox/workItemRepositories';
import { patchWorkItem, type WorkItemRepository } from '../workItems';
import { FailedRepositories } from './FailedRepositories';
import { beginStart, forgetStartRecords } from './startRecord';
import { useRepositoryRemoval } from './useRepositoryRemoval';

const branchRunServed = vi.hoisted(() => vi.fn(() => true));
vi.mock('./branchRun', async importActual => ({ ...await importActual<typeof import('./branchRun')>(), useBranchRunServed: branchRunServed }));
vi.mock('../workItems', async importActual => ({
  ...await importActual<typeof import('../workItems')>(), patchWorkItem: vi.fn(),
}));

const FAILURES: BranchFailures = [
  { resource_id: 'server', repo: 'mindsdb/server', git: 'The remote did not answer in time' },
  { resource_id: 'docs', repo: 'mindsdb/docs', git: 'ERROR: Repository not found.' },
];
const pick = { launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false } as const;
const rows = ['server', 'docs', 'app'].map((name): WorkItemRepository => ({ ...workItem(1).repositories?.[0], resource_id: name, repo: 'mindsdb/' + name,
  base_branch: 'main', branch_created_at: null } as WorkItemRepository));
const next = (repositories?: WorkItemRepository[]): FactoryAsk => ask('next', { kind: 'next_agent', work_item_id: workItemUuid(12), opened_seq: 12,
  handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
  proposal: { flow_agent: 'build', harness: 'claude_code', ...pick, start_line: '', repositories, proposed_by_session_id: null, proposed_by_name: null } });

function Shown({ row, failures = FAILURES, card = null }: { row: FactoryAsk; failures?: BranchFailures; card?: HTMLElement | null }) {
  return <FailedRepositories failures={failures} removal={useRepositoryRemoval(row, () => card)} />;
}
const show = (row = next(), repositories: WorkItemRepository[] | undefined = rows) =>
  render(<InboxSnapshotProvider value={snapshot({ work_items: [workItem(12, { repositories })] })}><Shown row={row} /></InboxSnapshotProvider>);
const remove = (name: string) => screen.queryByRole('button', { name: `Remove ${name} from this work item` });

beforeEach(() => {
  vi.mocked(patchWorkItem).mockReset().mockResolvedValue({} as never);
  branchRunServed.mockReturnValue(true);
  forgetStartRecords();
  forgetRepositoryRemovals();
});

it("turns Remove off while a start of the ask runs, with its reason, and sends nothing", () => {
  show();
  expect(remove('server')).toBeEnabled();
  act(() => { beginStart({ ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: workItemUuid(12), agent: 'build', pick, own_pick: false }); });
  expect(remove('server')).toBeDisabled();
  expect(remove('server')).toHaveAttribute('title', 'This is off while Build starts.');
});

/* A save that waits, and what ends it. */
function holdSave() {
  let answer!: () => void;
  let refuse!: () => void;
  vi.mocked(patchWorkItem).mockReturnValueOnce(new Promise((resolve, reject) => {
    answer = () => resolve({} as never);
    refuse = () => reject(new Error('down'));
  }));
  return { answer: () => act(async () => answer()), refuse: () => act(async () => refuse()) };
}
const saved = () => vi.mocked(patchWorkItem).mock.calls.map(([, patch]) => patch.repositories?.map(row => row.resource_id));
const busy = (name: string) => remove(name)?.getAttribute('aria-busy') === 'true';

it('saves one removal at a time, each without the ones before it, and keeps both on their way off until the window reads the list', async () => {
  const save = holdSave();
  show();
  fireEvent.click(remove('server')!);
  fireEvent.click(remove('docs')!);
  fireEvent.click(remove('docs')!);
  expect([busy('server'), busy('docs')]).toEqual([true, true]);
  await waitFor(() => expect(saved()).toEqual([['docs', 'app']]));
  await save.answer();
  expect(saved()).toEqual([['docs', 'app'], ['app']]);
  expect([busy('server'), busy('docs')]).toEqual([true, true]);
});

it('offers no Remove for the one repository left once the others are on their way off', () => {
  show(next(), rows.slice(0, 2));
  fireEvent.click(remove('server')!);
  expect(remove('docs')).toBeNull();
});

it('puts a repository whose save was refused back, and says why on each copy, aloud on the one with the click', async () => {
  const save = holdSave();
  const { container } = render(<InboxSnapshotProvider value={snapshot({ work_items: [workItem(12, { repositories: rows })] })}>
    <section aria-label="page"><Shown row={next()} /></section><section aria-label="chat"><Shown row={next()} /></section>
  </InboxSnapshotProvider>);
  const page = within(screen.getByRole('region', { name: 'page' }));
  fireEvent.click(page.getByRole('button', { name: 'Remove server from this work item' }));
  fireEvent.click(page.getByRole('button', { name: 'Remove docs from this work item' }));
  await save.refuse();
  expect(saved()).toEqual([['docs', 'app'], ['server', 'app']]);
  expect(container.querySelectorAll('.factory-failed-repositories > p')).toHaveLength(2);
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  expect(page.getByRole('alert')).toHaveTextContent('Cowork couldn’t');
  expect(page.getByRole('button', { name: 'Remove server from this work item' })).not.toHaveAttribute('aria-busy');
  /* The next start is another one. */
  act(() => { beginStart({ ask_id: 'next', opened_seq: 12, store_epoch: undefined, work_item_id: workItemUuid(12), agent: 'build', pick, own_pick: false })?.held({ by: 'not_sent' }); });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('offers Remove again where the window still lists the repository some time after its save', async () => {
  vi.useFakeTimers();
  try {
    show();
    fireEvent.click(remove('server')!);
    await act(async () => { await vi.advanceTimersByTimeAsync(REOPEN_WAIT_MS - 1); });
    expect(busy('server')).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(busy('server')).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('holds nothing on a repository that left the list and came back', async () => {
  const draw = (repositories: WorkItemRepository[]) => <InboxSnapshotProvider value={snapshot({ work_items: [workItem(12, { repositories })] })}><Shown row={next()} /></InboxSnapshotProvider>;
  const view = render(draw(rows));
  await act(async () => { fireEvent.click(remove('server')!); });
  expect(busy('server')).toBe(true);
  view.rerender(draw(rows.slice(1)));
  view.rerender(draw(rows));
  expect(busy('server')).toBe(false);
});

it('leaves the focus alone as a repository leaves while the person is elsewhere', () => {
  const card = document.createElement('div');
  card.tabIndex = -1;
  document.body.append(card);
  const draw = (failures: BranchFailures) => <InboxSnapshotProvider value={snapshot({ work_items: [workItem(12, { repositories: rows })] })}>
    <input aria-label="Note" /><Shown row={next()} failures={failures} card={card} />
  </InboxSnapshotProvider>;
  const view = render(draw(FAILURES));
  screen.getByRole('textbox', { name: 'Note' }).focus();
  view.rerender(draw([FAILURES[1]!]));
  expect(screen.getByRole('textbox', { name: 'Note' })).toHaveFocus();
  remove('docs')!.focus();
  view.rerender(draw([FAILURES[0]]));
  expect(card).toHaveFocus();
  card.remove();
});

it('offers no Remove until the store sends the work item’s repositories, which say what has a branch', () => {
  const { unmount } = show(next(rows), null as never);
  expect(remove('server')).toBeNull();
  unmount();
  show(next(rows), [{ ...rows[0], branch_created_at: '2026-12-01T10:00:00Z' }, rows[1], rows[2]]);
  expect(remove('server')).toBeNull();
  expect(remove('docs')).toBeVisible();
});

it('offers no Remove after a branch exists on a sidecar that refuses it', () => {
  branchRunServed.mockReturnValue(false);
  const { unmount } = show(next(rows), [{ ...rows[0], branch_created_at: '2026-12-01T10:00:00Z' }, rows[1], rows[2]]);
  expect(remove('docs')).toBeNull();
  unmount();
  show(next(rows), rows);
  expect(remove('docs')).toBeVisible();
});

it('offers no Remove for a repository the work item no longer holds', () => {
  show(next(), [rows[1], rows[2]]);
  expect(remove('server')).toBeNull();
  expect(remove('docs')).toBeVisible();
});
