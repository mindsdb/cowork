import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMemo, useState } from 'react';
import type { RepositoryResource } from '../../code/api';
import { FactoryKeysHost } from '../keys/FactoryKeysHost';
import { WorkItemActionsProvider, type WorkItemActions } from '../keys/workItemActions';
import { patchWorkItem, WorkItemPatchError } from '../workItems';
import { agent, answeredWorkItem, NOW, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxWorkItem } from './inboxModel';
import { forgetProjectRepositoriesForTests } from './useProjectRepositories';
import { WorkItemProperties, type PropertyRequest } from './WorkItemProperties';

const fetchProject = vi.hoisted(() => vi.fn());
vi.mock('../../code/api', async importActual => ({
  ...await importActual<typeof import('../../code/api')>(), codingApi: { project: fetchProject },
}));
vi.mock('../workItems', async importActual => ({
  ...await importActual<typeof import('../workItems')>(), patchWorkItem: vi.fn(),
}));
const openProjectSettings = vi.hoisted(() => vi.fn());
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => openProjectSettings }));
beforeEach(() => {
  forgetProjectRepositoriesForTests();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

/* The Due row's popover. */
const calendar = () => screen.getByRole('dialog', { name: 'Due date' });
const calendarDay = (name: string) => within(calendar()).getByRole('button', { name });
const closed = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

function propertyLines(label: string) {
  const value = screen.getByText(label, { selector: 'dt' }).nextElementSibling!;
  return Array.from(value.querySelectorAll('.factory-wi-props__line'), line => line.textContent);
}

describe("the work item page's Properties card", () => {
  it('shows its rows in order, with the priority mark, the due day, the kind and project, and None yet for what is missing', () => {
    const { container } = render(<WorkItemProperties item={workItem(4, { priority: 1, due: '2026-12-11', work_kind: 'feature',
      branch: 'feat/add-retry-sync-job', sources: [{ provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' }] })}
      projectName="general" />);
    expect(Array.from(container.querySelectorAll('dt'), term => term.textContent))
      .toEqual(['Priority', 'Due', 'Kind', 'Mode', 'Branch', 'PR', 'Ticket', 'Created']);
    const priority = screen.getByRole('button', { name: 'Priority: Urgent' });
    expect(priority.querySelector('.factory-work-priority')).toHaveAttribute('data-priority', '1');
    expect(screen.getByRole('button', { name: 'Due: Dec 11' })).toBeVisible();
    expect(screen.getByText('Feature · general')).toBeVisible();
    expect(screen.getByText('Manual')).toBeVisible();
    expect(screen.getByText('feat/add-retry-sync-job').tagName).toBe('CODE');
    expect(screen.getByText('None yet')).toBeVisible();
    expect(screen.getByRole('link', { name: 'NW-128' })).toBeVisible();
  });

  it('shows each repository in work item order, switching from its base to the work branch only where created', () => {
    const item = workItem(4, { branch: 'feature/batch', repositories: null });
    const { rerender } = render(<WorkItemProperties item={item} />);
    expect(screen.queryByText('Repositories')).toBeNull();
    const queue = { resource_id: 'q', repo: 'orchard/queue', base_branch: 'stable', branch_created_at: null, tier_key: null };
    const api = { resource_id: 'a', repo: 'orchard/api', base_branch: 'main', branch_created_at: null, tier_key: null };
    rerender(<WorkItemProperties item={{ ...item, repositories: [queue, api] }} />);
    expect(propertyLines('Repositories')).toEqual(['queue from stable', 'api from main']);
    rerender(<WorkItemProperties item={{ ...item, repositories: [queue, { ...api, branch_created_at: new Date(NOW).toISOString() }] }} />);
    expect(propertyLines('Repositories')).toEqual(['queue from stable', 'api on feature/batch']);
    expect(screen.getByText('Branch').nextElementSibling).toHaveTextContent(/^feature\/batch$/);
    expect(screen.getByText('PR').nextElementSibling).toHaveTextContent(/^None yet$/);
    expect(fetchProject).not.toHaveBeenCalled();
  });

  it('keeps the owner for matching names and lists each part branch only under the repositories it uses', () => {
    const part = (label: string, repository_ids: string[], branch: string | null): InboxWorkItem['parts'][number] => ({
      label, repository_ids, branch, behavior: label, low_hours: 1, high_hours: 2, session_id: null,
      ticket_ref: null, state: branch ? 'running' : 'proposed', agent_step: null, failure: null,
    });
    const base = { base_branch: 'main', branch_created_at: new Date(NOW).toISOString(), tier_key: null };
    render(<WorkItemProperties item={workItem(4, {
      branch: 'feature/batch', repositories: [
        { ...base, resource_id: 'a', repo: 'orchard/api' },
        { ...base, resource_id: 'b', repo: 'brook/api' },
      ],
      parts: [part('B', ['b'], 'batch/b'), part('C', ['a', 'b'], 'batch/c'), part('D', ['a'], null), part('E', ['other'], 'batch/e')],
    })} />);
    expect(propertyLines('Repositories')).toEqual([
      'orchard/api on feature/batch', 'Part C on batch/c',
      'brook/api on feature/batch', 'Part B on batch/b', 'Part C on batch/c',
    ]);
  });

  it('links each PR with its own state and CI, shortening only names unique in the project', async () => {
    const resource = (id: string, repository: string): RepositoryResource => ({
      kind: 'repository', id, repository, name: id, checkout_strategy: 'worktree', commands: [],
    });
    fetchProject.mockResolvedValue({ resources: [
      resource('a', 'orchard/api'), resource('b', 'brook/api'), resource('q', 'Orchard/Queue'),
    ] });
    const pr = { branch: 'feature/batch', session_id: 'build', linked_by: 'branch' as const, merge_after: [] };
    render(<WorkItemProperties item={workItem(4, {
      project_id: 'orchard',
      repositories: [{ resource_id: 'm', repo: 'maple/tools', base_branch: 'main', branch_created_at: null, tier_key: null }],
      prs: [
        { ...pr, repo: 'orchard/queue', number: 37, state: 'open', ci: 'passing' },
        { ...pr, repo: 'brook/api', number: 37, state: 'draft', ci: 'pending' },
        { ...pr, repo: 'maple/tools', number: 9, state: 'closed', ci: 'failing' },
      ],
    })} />);
    expect(await screen.findByRole('link', { name: 'queue#37' })).toHaveAttribute('href', 'https://github.com/orchard/queue/pull/37');
    expect(fetchProject).toHaveBeenCalledWith('orchard');
    expect(screen.getByRole('link', { name: 'brook/api#37' })).toHaveAttribute('href', 'https://github.com/brook/api/pull/37');
    expect(screen.getByRole('link', { name: 'maple/tools#9' })).toHaveAttribute('href', 'https://github.com/maple/tools/pull/9');
    expect(propertyLines('PR')).toEqual([
      'queue#37 · open · CI passing', 'brook/api#37 · draft · CI pending', 'maple/tools#9 · closed · CI failing',
    ]);
    expect(propertyLines('Repositories')).toEqual(['tools from main']);
  });

  describe('the PR row beside a repository with no GitHub connection', () => {
    const created = new Date(NOW).toISOString();
    const repository = (id: string, branch_created_at: string | null = created) =>
      ({ resource_id: id, repo: `orchard/${id}`, base_branch: 'main', branch_created_at, tier_key: null });
    const line = (id: string) => `orchard/${id} has no GitHub connection. Pick one in Project settings`;
    const queuePr = { repo: 'orchard/queue', number: 41, branch: 'feature/batch', session_id: 'build',
      linked_by: 'branch' as const, state: 'draft' as const, ci: 'passing' as const, merge_after: [] };
    const card = (unconnected: ReturnType<typeof repository>[], fields: Partial<InboxWorkItem>) =>
      <WorkItemProperties unconnected={unconnected} item={workItem(4, { project_id: 'orchard', branch: 'feature/batch', ...fields })} />;
    beforeEach(() => { fetchProject.mockReturnValue(new Promise(() => {})); });

    it('names the repository once its branch exists, and opens Project settings on its picker', async () => {
      const [queue, sync] = [repository('queue'), repository('sync')];
      render(card([sync], { repositories: [queue, sync] }));
      expect(propertyLines('PR')).toEqual([line('sync')]);
      await userEvent.click(screen.getByRole('button', { name: 'Pick one in Project settings' }));
      expect(openProjectSettings).toHaveBeenCalledExactlyOnceWith('orchard', { repositoryId: 'sync' });
    });

    it.each([
      ['every repository has a connection', [], [repository('queue')], 'feature/batch'],
      ['the unconnected repository has no branch yet', [repository('sync', null)], [repository('queue'), repository('sync', null)], 'feature/batch'],
      ['the work item has no branch', [repository('sync', null)], [repository('sync', null)], null],
    ])('says None yet when %s', (_, unconnected, repositories, branch) => {
      render(card(unconnected, { repositories, branch }));
      expect(screen.getByText('PR', { selector: 'dt' }).nextElementSibling).toHaveTextContent(/^None yet$/);
      expect(screen.queryByRole('button', { name: 'Pick one in Project settings' })).toBeNull();
    });

    it('keeps the PRs Factory read above one line for each repository it can’t read', () => {
      const unconnected = [repository('sync'), repository('docs', null), repository('api')];
      render(card(unconnected, { repositories: [repository('queue'), ...unconnected], prs: [queuePr] }));
      expect(propertyLines('PR')).toEqual(['orchard/queue#41 · draft · CI passing', line('sync'), line('api')]);
    });
  });

  it('keeps the full PR link when the project read fails and leaves invalid repository paths as text', async () => {
    fetchProject.mockRejectedValue(new Error('Project unavailable'));
    const pr: InboxWorkItem['prs'][number] = {
      repo: 'orchard/queue', number: 37, branch: 'feature/batch', session_id: 'build', linked_by: 'user', merge_after: [], state: 'merged', ci: 'none',
    };
    await act(async () => {
      render(<WorkItemProperties item={workItem(4, { repositories: null, prs: [pr, { ...pr, repo: 'orchard/..' }] })} />);
    });
    expect(fetchProject).toHaveBeenCalled();
    expect(screen.getByRole('link')).toHaveAttribute('href', 'https://github.com/orchard/queue/pull/37');
    expect(propertyLines('PR')).toEqual(['orchard/queue#37 · merged · CI none', 'orchard/..#37 · merged · CI none']);
    expect(screen.queryByText('Repositories')).toBeNull();
  });

  it('keeps Priority and Due as editors with their empty words, and Kind as Change before the project with no kind of work', () => {
    render(<WorkItemProperties item={workItem(4, { priority: 0, due: null, flow_step: 'start_work', work_kind: null, work_kind_fixed: false })} projectName="general" />);
    const priority = screen.getByRole('button', { name: 'Priority: No priority' });
    expect(priority.querySelector('.factory-work-priority')).toHaveAttribute('data-priority', '0');
    expect(screen.getByRole('button', { name: 'Due: Set due date' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Kind: Change' })).toBeVisible();
    expect(screen.getByText('· general')).toBeVisible();
  });

  it("shows Plan's pick of kind as Kind's editor, with the project after it", () => {
    render(<WorkItemProperties item={workItem(4, { flow_step: 'start_work', work_kind: 'feature', work_kind_fixed: false })} projectName="general" />);
    expect(screen.getByRole('button', { name: 'Kind: Feature, picked by Plan' })).toBeVisible();
    expect(screen.getByText('· general')).toBeVisible();
  });

  it("takes a Linear ticket over a GitHub issue, and never shows a pull request as the ticket", () => {
    const pr = { provider: 'github' as const, ref: 'northwind/app#2', url: 'https://github.com/northwind/app/pull/2' };
    const issue = { provider: 'github' as const, ref: 'northwind/app#7', url: 'https://github.com/northwind/app/issues/7' };
    const { container, rerender } = render(<WorkItemProperties item={workItem(4, { sources: [pr] })} />);
    const ticketRow = () => Array.from(container.querySelectorAll('dt')).find(term => term.textContent === 'Ticket')?.nextElementSibling;
    expect(ticketRow()).toHaveTextContent('None yet');
    rerender(<WorkItemProperties item={workItem(4, { sources: [pr, issue] })} />);
    expect(screen.getByRole('link', { name: 'northwind/app#7' })).toBeVisible();
  });

  it('says who created the work item, you or the agent that captured it, and when, with the full date on hover', () => {
    const start = agent('start', workItemUuid(4), { name: 'Start work', flow_agent: 'start_work' });
    const { rerender } = render(<WorkItemProperties item={workItem(4, { created_at: new Date(NOW).toISOString() })} />);
    const created = screen.getByText(/, by you$/);
    expect(created).toBeVisible();
    expect(created).toHaveTextContent(/^today, 12:00\sPM, by you$/);
    expect(created.getAttribute('title')).toMatch(/^Friday, December 4, 2026(?:,| at) 12:00\sPM$/);
    rerender(<WorkItemProperties item={workItem(4, { created_at: new Date(NOW).toISOString() })} creator={start} />);
    expect(screen.getByText(/, by Plan$/)).toBeVisible();
  });

  it('opens the editor the page asks for, once', async () => {
    const handled = vi.fn();
    const { rerender } = render(<WorkItemProperties item={workItem(4, { due: null })} request="due" onRequestHandled={handled} />);
    await waitFor(() => expect(calendarDay('Friday, December 4, 2026')).toHaveFocus());
    expect(calendar()).toBeVisible();
    expect(handled).toHaveBeenCalledOnce();
    rerender(<WorkItemProperties item={workItem(4, { due: null })} request="priority" onRequestHandled={handled} />);
    expect(await screen.findAllByRole('menuitemradio')).toHaveLength(5);
  });

  it("sets this work item's priority from its menu, and retries a failed write", async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('Failed to save'));
    render(<WorkItemProperties item={workItem(4, { title: 'Fix login', priority: 1 })} />);
    await user.click(screen.getByRole('button', { name: 'Priority: Urgent' }));
    const items = await screen.findAllByRole('menuitemradio');
    expect(items.map(item => item.textContent)).toEqual(['!Urgent1', 'High2', 'Medium3', 'Low4', '···No priority0']);
    expect(items.map(item => item.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false', 'false']);
    await user.click(screen.getByRole('menuitemradio', { name: /^High/ }));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { priority: 2 });
    expect(await screen.findByRole('alert')).toHaveTextContent('Priority · Couldn’t update Fix login.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { priority: 2 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('offers no Retry for a write the sidecar refuses, which a later try would meet the same way', async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new WorkItemPatchError(409, 'invalid_transition', null, 'invalid_transition'));
    render(<WorkItemProperties item={workItem(4, { title: 'Fix login', priority: 1 })} />);
    await user.click(screen.getByRole('button', { name: 'Priority: Urgent' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Priority · Couldn’t update Fix login.');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it("picks a level with its digit while the Priority menu is open, and only then", async () => {
    const user = userEvent.setup();
    render(<WorkItemProperties item={workItem(4, { priority: 1 })} />);
    await user.keyboard('3');
    expect(patchWorkItem).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Priority: Urgent' }));
    await screen.findAllByRole('menuitemradio');
    await user.keyboard('{Meta>}1{/Meta}');
    expect(patchWorkItem).not.toHaveBeenCalled();
    await user.keyboard('0');
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { priority: 0 });
    expect(screen.queryByRole('menuitemradio')).toBeNull();
    await user.keyboard('2');
    expect(patchWorkItem).toHaveBeenCalledOnce();
  });
});

/* The card on a page whose D asks for the Due editor, as WorkItemPage's
   `edit` does, with the Factory's key host listening. */
function OnPage({ item }: { item: InboxWorkItem }) {
  const [request, setRequest] = useState<PropertyRequest | null>(null);
  const actions = useMemo<WorkItemActions>(() => ({ due: () => setRequest('due') }), []);
  const state = snapshot({ work_items: [item] });
  const inbox = { view: { kind: 'item' as const, id: item.id }, latest: buildEntries(state), load: { snapshot: state } };
  return <WorkItemActionsProvider value={actions}>
    <div data-factory-key-view="">
      <WorkItemProperties item={item} request={request} onRequestHandled={() => setRequest(null)} />
    </div>
    <FactoryKeysHost pageVisible inbox={inbox} />
  </WorkItemActionsProvider>;
}

/* The system locale the calendar reads its region from (systemLocale). */
const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
function onSystem(locale: string) {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...resolvedOptions.call(this), locale };
  });
}

/* NOW is Friday 4 December 2026. */
describe("the Due row's calendar", () => {
  beforeEach(() => onSystem('en-US'));
  afterEach(() => vi.restoreAllMocks());

  it('opens under the row on a click, pressed, on the due date\'s month with focus on the due date', async () => {
    const user = userEvent.setup();
    render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    const due = screen.getByRole('button', { name: 'Due: Dec 18' });
    expect(due).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.click(due);
    expect(within(calendar()).getByRole('grid')).toHaveAccessibleName('December 2026');
    expect(due).toHaveAttribute('aria-expanded', 'true');
    expect(due).toHaveAttribute('data-popup-open');
    expect(due).toHaveClass('factory-wi-props__edit', 'data-[popup-open]:!bg-surface-2');
    await waitFor(() => expect(calendarDay('Friday, December 18, 2026')).toHaveFocus());
    expect(calendarDay('Friday, December 18, 2026').closest('[role="gridcell"]')).toHaveAttribute('aria-selected', 'true');
    expect(calendarDay('Friday, December 4, 2026')).toHaveAttribute('aria-current', 'date');
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  it('opens from D, on today with no due date set, and leaves a D inside it alone', async () => {
    const user = userEvent.setup();
    render(<OnPage item={workItem(4, { due: null })} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.keyboard('d');
    expect(screen.getByRole('button', { name: 'Due: Set due date' })).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(calendarDay('Friday, December 4, 2026')).toHaveFocus());
    expect(within(calendar()).queryAllByRole('gridcell').some(cell => cell.getAttribute('aria-selected') === 'true')).toBe(false);
    await user.keyboard('d');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(calendarDay('Friday, December 4, 2026')).toHaveFocus();
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  it.each([['Today', '2026-12-04'], ['Tomorrow', '2026-12-05'], ['In a week', '2026-12-11']])(
    'saves %s as %s and closes', async (name, day) => {
      const user = userEvent.setup();
      render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
      await user.click(screen.getByRole('button', { name: 'Due: Dec 18' }));
      await user.click(within(calendar()).getByRole('button', { name }));
      expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { due: day });
      await closed();
    });

  it("saves a picked day as the work item's due date, by a click or with Enter, and retries a failed save", async () => {
    const user = userEvent.setup();
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('Failed to save'));
    render(<WorkItemProperties item={workItem(4, { title: 'Fix login', due: null })} />);
    const due = screen.getByRole('button', { name: 'Due: Set due date' });
    await user.click(due);
    await user.click(calendarDay('Wednesday, December 23, 2026'));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { due: '2026-12-23' });
    await closed();
    expect(await screen.findByRole('alert')).toHaveTextContent('Due · Couldn’t update Fix login.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { due: '2026-12-23' });
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await user.click(due);
    await waitFor(() => expect(calendarDay('Friday, December 4, 2026')).toHaveFocus());
    await user.keyboard('{ArrowRight}{ArrowDown}{Enter}');
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { due: '2026-12-12' });
    await closed();
    await user.click(due);
    await user.click(calendarDay('Saturday, January 2, 2027'));
    expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(4), { due: '2027-01-02' });
    expect(patchWorkItem).toHaveBeenCalledTimes(4);
  });

  it('clears the due date with No due date, and holds the row while the save runs', async () => {
    const user = userEvent.setup();
    let finish = () => {};
    vi.mocked(patchWorkItem).mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(answeredWorkItem(4, { due: null })); }));
    render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    const due = screen.getByRole('button', { name: 'Due: Dec 18' });
    await user.click(due);
    await user.click(within(calendar()).getByRole('button', { name: 'No due date' }));
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(4), { due: null });
    await closed();
    expect(due).toBeDisabled();
    await act(async () => finish());
    expect(due).toBeEnabled();
  });

  it('closes on Escape with nothing saved, and gives focus back to the Due row', async () => {
    const user = userEvent.setup();
    render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    const due = screen.getByRole('button', { name: 'Due: Dec 18' });
    await user.click(due);
    await waitFor(() => expect(calendarDay('Friday, December 18, 2026')).toHaveFocus());
    await user.keyboard('{ArrowRight}{PageDown}{Escape}');
    await closed();
    expect(due).toHaveFocus();
    expect(due).toHaveAttribute('aria-expanded', 'false');
    expect(patchWorkItem).not.toHaveBeenCalled();
    await user.click(due);
    expect(within(calendar()).getByRole('grid')).toHaveAccessibleName('December 2026');
  });

  it('closes on a press anywhere outside it with nothing saved', async () => {
    const user = userEvent.setup();
    render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    await user.click(screen.getByRole('button', { name: 'Due: Dec 18' }));
    await user.pointer({ keys: '[MouseLeft]', target: screen.getByTestId('factory-due-outside') });
    await closed();
    expect(screen.queryByTestId('factory-due-outside')).toBeNull();
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  it("starts the week on the system region's first day: Sunday in the US, Monday in the UK", async () => {
    const user = userEvent.setup();
    const weekdays = () => within(calendar()).getAllByRole('columnheader').map(header => header.getAttribute('aria-label'));
    const { unmount } = render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    await user.click(screen.getByRole('button', { name: 'Due: Dec 18' }));
    expect(weekdays()).toEqual(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
    unmount();
    onSystem('en-GB');
    render(<WorkItemProperties item={workItem(4, { due: '2026-12-18' })} />);
    await user.click(screen.getByRole('button', { name: 'Due: Dec 18' }));
    expect(weekdays()).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
    expect(within(within(calendar()).getByRole('grid')).getAllByRole('button')[0]).toHaveAccessibleName('Monday, November 30, 2026');
  });
});
