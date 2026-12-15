import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PageSummary } from '../library/pages';
import { agent, minutesAgo, NOW, workItemUuid } from './inboxFixtures';
import { dayLabel, findingDate } from './inboxLabels';
import { WorkItemFindings } from './WorkItemFindings';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const ID = workItemUuid(12);
const t = (key: string, vars?: Record<string, unknown>) => (key === 'workItemPage.findings.today' ? `today, ${vars?.time}` : key);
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

  it('reads "today" with the time for a page from today', () => {
    expect(findingDate(t, minutesAgo(5), NOW, 'en')).toBe(`today, ${clock(minutesAgo(5))}`);
  });

  it('names the weekday and the date within the past week, the date this year, and the year before it', () => {
    expect(findingDate(t, daysAgo(3), NOW, 'en')).toBe(new Date(daysAgo(3)).toLocaleDateString('en', { weekday: 'short', month: 'short', day: 'numeric' }));
    expect(findingDate(t, daysAgo(10), NOW, 'en')).toBe(new Date(daysAgo(10)).toLocaleDateString('en', { month: 'short', day: 'numeric' }));
    expect(findingDate(t, daysAgo(400), NOW, 'en')).toBe(new Date(daysAgo(400)).toLocaleDateString('en', { month: 'short', day: 'numeric', year: 'numeric' }));
  });

  it('falls in the same days as the label an agent row reads: the clock today, the weekday within the past week, else the date', () => {
    expect(dayLabel(minutesAgo(5), NOW, 'en')).toBe(clock(minutesAgo(5)));
    expect(dayLabel(daysAgo(3), NOW, 'en')).toBe(new Date(daysAgo(3)).toLocaleDateString('en', { weekday: 'short' }));
    expect(dayLabel(daysAgo(10), NOW, 'en')).toBe(new Date(daysAgo(10)).toLocaleDateString('en', { month: 'short', day: 'numeric' }));
    expect(dayLabel(daysAgo(400), NOW, 'en')).toBe(new Date(daysAgo(400)).toLocaleDateString('en', { month: 'short', day: 'numeric' }));
  });
});
