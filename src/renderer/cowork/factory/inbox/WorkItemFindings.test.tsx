import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PageSummary } from '../library/pages';
import { agent, minutesAgo, NOW, workItemUuid } from './inboxFixtures';
import { dateTitle, dayLabel } from './inboxLabels';
import { WorkItemFindings } from './WorkItemFindings';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const ID = workItemUuid(12);
const clock = (at: string) => new Date(at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });

function finding(id: string, title: string, fields: Partial<PageSummary> = {}): PageSummary {
  return { page_id: id, project_id: 'p1', project_name: 'general', kind: 'findings', title, path: id + '.md',
    writer_session_id: null, writer_flow_agent: null, work_item_id: ID, work_item_title: null, head_version: 1,
    updated_at: minutesAgo(30), read_at: null, asked: null, trashed_at: null, file_missing: false, ...fields };
}

const review = agent('review', ID, { name: 'review-3f9a', flow_agent: 'review' });
const PAGES = [
  finding('f3', 'PR #812: the backoff had no upper wait', { writer_session_id: 'review', updated_at: minutesAgo(3) }),
  /* Its writer left the work item's list, so the page's own writer names it. */
  finding('f2', 'Where the sync job calls the API', { writer_session_id: 'gone', writer_flow_agent: 'build', updated_at: minutesAgo(40) }),
  finding('f1', 'A note with no writer', { updated_at: minutesAgo(90) }),
];

describe("the work item page's Findings card", () => {
  it('draws no card for a work item with no findings', () => {
    const { container } = render(<WorkItemFindings pages={[]} agents={[review]} onOpenFinding={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('counts the pages on its head and lists each in the order given, with the agent that wrote it and its date', () => {
    render(<WorkItemFindings pages={PAGES} agents={[review]} onOpenFinding={vi.fn()} />);
    const card = screen.getByRole('group', { name: 'Findings' });
    expect(card.querySelector('.factory-panel-card__count')).toHaveTextContent(/^3$/);
    /* A screen reader hears what the count counts, not "Findings3". */
    expect(within(card).getByRole('button', { expanded: true })).toHaveAccessibleName('Findings 3 pages');
    const rows = within(card).getAllByRole('button').filter(button => button.classList.contains('factory-wi-findings__row'));
    expect(rows.map(row => [row.querySelector('.factory-wi-findings__title')?.textContent, row.querySelector('.factory-wi-findings__meta')?.textContent]))
      .toEqual([
        ['PR #812: the backoff had no upper wait', `Review·today, ${clock(minutesAgo(3))}`],
        ['Where the sync job calls the API', `Build·today, ${clock(minutesAgo(40))}`],
        ['A note with no writer', `today, ${clock(minutesAgo(90))}`],
      ]);
    /* A row's name says no kind, since a work item's pages are plans and
       answers as well as findings. */
    expect(rows[0]).toHaveAccessibleName(`PR #812: the backoff had no upper wait, by Review, today, ${clock(minutesAgo(3))}`);
    expect(rows[2]).toHaveAccessibleName(`A note with no writer, today, ${clock(minutesAgo(90))}`);
    expect(within(card).getByRole('list')).toHaveAccessibleName('Pages, newest first');
    const time = rows[0].querySelector('time');
    expect(time).toHaveAttribute('datetime', minutesAgo(3));
    expect(time).toHaveAttribute('title', new Date(minutesAgo(3)).toLocaleString('en', { dateStyle: 'full', timeStyle: 'short' }));
  });

  it('opens a finding in this pane, and in the other pane with ⌘ or Ctrl', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onOpenFinding = vi.fn();
    render(<WorkItemFindings pages={PAGES} agents={[review]} onOpenFinding={onOpenFinding} />);
    await user.click(screen.getByRole('button', { name: /^Where the sync job calls the API,/ }));
    expect(onOpenFinding).toHaveBeenLastCalledWith(PAGES[1], false);
    await user.keyboard('{Meta>}');
    await user.click(screen.getByRole('button', { name: /^PR #812/ }));
    await user.keyboard('{/Meta}');
    expect(onOpenFinding).toHaveBeenLastCalledWith(PAGES[0], true);
    await user.keyboard('{Control>}');
    await user.click(screen.getByRole('button', { name: /^A note with no writer/ }));
    await user.keyboard('{/Control}');
    expect(onOpenFinding).toHaveBeenLastCalledWith(PAGES[2], true);
  });
});

describe("a finding's date", () => {
  const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

  it('reads as every Factory date does, the weekday within the week and the year before this one, with the full date and time on hover', () => {
    const older = [finding('f4', 'Three days back', { updated_at: daysAgo(3) }), finding('f5', 'A year back', { updated_at: daysAgo(400) })];
    render(<WorkItemFindings pages={older} agents={[]} onOpenFinding={vi.fn()} />);
    for (const page of older) {
      const time = screen.getByText(dayLabel(page.updated_at, NOW, 'en'), { selector: 'time' });
      expect(time).toHaveAttribute('title', dateTitle(page.updated_at, 'en'));
    }
    expect(screen.getByText(dayLabel(daysAgo(3), NOW, 'en'), { selector: 'time' }).textContent).toMatch(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}$/);
    expect(screen.getByText(dayLabel(daysAgo(400), NOW, 'en'), { selector: 'time' }).textContent).toMatch(/, \d{4}$/);
  });
});
