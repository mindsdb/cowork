import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { copyText } from '../../lib/clipboard';
import { snapshot, workItem } from './inboxFixtures';
import { buildEntries, type InboxWorkItem } from './inboxModel';
import { WorkItemPage } from './WorkItemPage';

vi.mock('../../api', () => ({ authFetch: vi.fn(), submitAnswer: vi.fn(), BASE: 'http://localhost/api/v1' }));
vi.mock('../../lib/clipboard', () => ({ copyText: vi.fn() }));
afterEach(() => { vi.resetAllMocks(); });

const ID = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const BRANCH = 'alex/wi-3f9a1c2e-add-retry-to-the-sync-job';

function entry(fields: Partial<InboxWorkItem> = {}) {
  return buildEntries(snapshot({ work_items: [workItem(12, {
    id: ID, title: 'Add retry to the sync job', branch: BRANCH, ...fields,
  })] }))[0];
}

/* Opens Details and answers its panel. */
async function openDetails() {
  const toggle = screen.getByRole('button', { name: /^Details/ });
  await userEvent.click(toggle);
  return toggle.closest('[data-open]') as HTMLElement;
}

it('shows the full ID as the first row of Details, with no Number row, and copies it on a click', async () => {
  vi.mocked(copyText).mockResolvedValue(true);
  render(<WorkItemPage entry={entry()} titleOf={() => undefined} models={undefined} />);
  const details = await openDetails();
  const labels = Array.from(details.querySelectorAll('dt'), term => term.textContent);
  expect(labels[0]).toBe('ID');
  expect(labels).not.toContain('Number');
  const id = within(details).getByRole('button', { name: ID });
  expect(id).toHaveClass('select-text');
  expect(within(details).queryByRole('status')).toBeNull();
  await userEvent.click(id);
  expect(copyText).toHaveBeenCalledExactlyOnceWith(ID);
  expect(await within(details).findByRole('status')).toHaveTextContent('Copied');
});

it('copies the branch name from its row, and says so when the copy fails', async () => {
  vi.mocked(copyText).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<WorkItemPage entry={entry()} titleOf={() => undefined} models={undefined} />);
  const details = await openDetails();
  const branch = within(details).getByRole('button', { name: BRANCH });
  await userEvent.click(branch);
  expect(copyText).toHaveBeenLastCalledWith(BRANCH);
  expect(await within(details).findByRole('status')).toHaveTextContent('Could not copy. Try again.');
  await userEvent.click(branch);
  expect(copyText).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(within(details).getByRole('status')).toHaveTextContent('Copied'));
});

it('drops "Copied" when the branch it copied changes', async () => {
  vi.mocked(copyText).mockResolvedValue(true);
  const view = render(<WorkItemPage entry={entry()} titleOf={() => undefined} models={undefined} />);
  const details = await openDetails();
  await userEvent.click(within(details).getByRole('button', { name: BRANCH }));
  expect(await within(details).findByRole('status')).toHaveTextContent('Copied');
  const renamed = 'alex/wi-3f9a1c2e-retry-the-sync-job';
  view.rerender(<WorkItemPage entry={entry({ branch: renamed })} titleOf={() => undefined} models={undefined} />);
  expect(within(details).getByRole('button', { name: renamed })).toBeVisible();
  expect(within(details).queryByRole('status')).toBeNull();
});

it('names a combined work item by its title, or by its short ID when the Inbox has no title for it', async () => {
  const known = '8b2d4e6f-1a3c-4e5d-8f7a-9b0c1d2e3f4a';
  const gone = 'c4e8a2f6-3b1d-4f7e-a9c5-2d6b8e0f1a3c';
  render(<WorkItemPage entry={entry({ combined_from: [known, gone] })}
    titleOf={id => (id === known ? 'Fix the flaky login test' : undefined)} models={undefined} />);
  const details = await openDetails();
  expect(within(details).getByText('Fix the flaky login test')).toBeVisible();
  expect(within(details).getByText('c4e8a2f6')).toBeVisible();
  expect(within(details).queryByText(gone)).toBeNull();
});
