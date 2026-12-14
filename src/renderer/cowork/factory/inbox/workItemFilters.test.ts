import { describe, expect, it } from 'vitest';
import { WORK_KINDS } from '../../../../shared/factory-contract';
import { NOW, snapshot, workItem } from './inboxFixtures';
import { buildEntries, type EntryStanding, type InboxEntry, type InboxWorkItem } from './inboxModel';
import {
  clearChips, DUE_WINDOWS, FILTER_PROPERTIES, KIND_VALUES, matchesChips, pillCounts, PRIORITY_VALUES, removeChip, setFlagChip, STEP_VALUES,
  showsProjectQuestions, toggleChipValue, valueCounts, workItemsList, type DueWindow, type FilterChip,
} from './workItemFilters';

/* Work item `n` standing in `standing`, built as the Inbox builds it. */
function entryOf(n: number, standing: EntryStanding, fields: Partial<InboxWorkItem> = {}): InboxEntry {
  return { ...buildEntries(snapshot({ work_items: [workItem(n, fields)] }))[0], standing };
}

const PR: InboxWorkItem['prs'][number] = {
  repo: 'mindsdb/cowork', number: 7, branch: 'feature-branch', session_id: 'build-1', linked_by: 'branch', merge_after: [], state: 'open', ci: 'passing',
};
const titles = (entries: readonly InboxEntry[]) => entries.map(entry => entry.item.title);
const matches = (entry: InboxEntry, chips: FilterChip[], now = NOW) => matchesChips(entry, chips, now);
/* The Due windows a due date falls in at `now`. */
const windowsOf = (due: string | null, now = NOW) =>
  DUE_WINDOWS.filter(window => matches(entryOf(1, 'in_progress', { due }), [{ property: 'due', values: [window] }], now));

describe('the filter menu', () => {
  it('lists the properties and each fixed property\'s values in menu order', () => {
    expect(FILTER_PROPERTIES).toEqual(['kind', 'step', 'project', 'priority', 'due', 'hasPr', 'rules']);
    expect(KIND_VALUES).toEqual(WORK_KINDS);
    expect(STEP_VALUES).toEqual(['start_work', 'build', 'review', 'debug', 'answer', 'pr_review']);
    expect(PRIORITY_VALUES).toEqual([1, 2, 3, 4, 0]);
    expect(DUE_WINDOWS).toEqual(['overdue', 'today', 'thisWeek', 'none']);
  });
});

describe('a filter chip', () => {
  it('shows every work item when there are no chips', () => {
    expect(matches(entryOf(1, 'idle', { work_kind: null }), [])).toBe(true);
  });

  it('matches Kind on the work kind, and a work item with no kind matches no kind', () => {
    const chip: FilterChip = { property: 'kind', values: ['feature'] };
    expect(matches(entryOf(1, 'in_progress', { work_kind: 'feature' }), [chip])).toBe(true);
    expect(matches(entryOf(2, 'in_progress', { work_kind: 'small_fix' }), [chip])).toBe(false);
    expect(matches(entryOf(3, 'in_progress', { work_kind: null }), [{ property: 'kind', values: KIND_VALUES }])).toBe(false);
  });

  it('matches Step on the label\'s agent, and a draft on its kind\'s first agent', () => {
    const review = entryOf(1, 'in_progress', { flow_step: 'review' });
    expect(matches(review, [{ property: 'step', values: ['review'] }])).toBe(true);
    expect(matches(review, [{ property: 'step', values: ['build'] }])).toBe(false);
    const draft = entryOf(2, 'todos', { state: 'draft', flow_step: null, work_kind: 'pr_review' });
    expect(matches(draft, [{ property: 'step', values: ['pr_review'] }])).toBe(true);
    expect(matches(draft, [{ property: 'step', values: ['start_work'] }])).toBe(false);
  });

  it('matches no step on a to-do, a work item with no step, or one at the coordinator', () => {
    const every: FilterChip[] = [{ property: 'step', values: STEP_VALUES }];
    expect(matches(entryOf(1, 'todos', { item_type: 'todo', flow_step: 'build' }), every)).toBe(false);
    expect(matches(entryOf(2, 'idle', { flow_step: null }), every)).toBe(false);
    expect(matches(entryOf(3, 'in_progress', { flow_step: 'coordinator' }), every)).toBe(false);
  });

  it('matches Project on the project ID', () => {
    const chip: FilterChip = { property: 'project', values: ['p2'] };
    expect(matches(entryOf(1, 'idle', { project_id: 'p2' }), [chip])).toBe(true);
    expect(matches(entryOf(2, 'idle', { project_id: 'p1' }), [chip])).toBe(false);
  });

  it('matches Priority on the priority, No priority included', () => {
    const none = entryOf(1, 'idle', { priority: 0 });
    expect(matches(none, [{ property: 'priority', values: [0] }])).toBe(true);
    expect(matches(none, [{ property: 'priority', values: [1, 2, 3, 4] }])).toBe(false);
    expect(matches(entryOf(2, 'idle', { priority: 2 }), [{ property: 'priority', values: [2] }])).toBe(true);
  });

  it('matches Has PR on a work item with a pull request', () => {
    expect(matches(entryOf(1, 'in_progress', { prs: [PR] }), [{ property: 'hasPr' }])).toBe(true);
    expect(matches(entryOf(2, 'in_progress', { prs: [] }), [{ property: 'hasPr' }])).toBe(false);
  });

  it('matches Rules on a rule, lesson or repository fact to review, or an outside edit the work item shows', () => {
    const plain = entryOf(1, 'idle');
    expect(matches(plain, [{ property: 'rules' }])).toBe(false);
    for (const reviewCounts of [{ rules: 2, lessons: 0, facts: 0 }, { rules: 0, lessons: 1, facts: 0 }, { rules: 0, lessons: 0, facts: 1 }]) {
      expect(matches({ ...plain, reviewCounts }, [{ property: 'rules' }])).toBe(true);
    }
    expect(matches({ ...plain, hasOutsideEdit: true }, [{ property: 'rules' }])).toBe(true);
  });

  it('matches any of its values, and a work item shows only when it matches every chip', () => {
    const chips: FilterChip[] = [{ property: 'kind', values: ['feature', 'small_fix'] }, { property: 'priority', values: [1] }];
    expect(matches(entryOf(1, 'idle', { work_kind: 'feature', priority: 1 }), chips)).toBe(true);
    expect(matches(entryOf(2, 'idle', { work_kind: 'small_fix', priority: 1 }), chips)).toBe(true);
    expect(matches(entryOf(3, 'idle', { work_kind: 'feature', priority: 2 }), chips)).toBe(false);
    expect(matches(entryOf(4, 'idle', { work_kind: 'debug', priority: 1 }), chips)).toBe(false);
  });
});

describe("the coordinator's questions", () => {
  it('show under every chip but Rules, and a Project chip keeps only its own projects', () => {
    expect(showsProjectQuestions([], 'p1')).toBe(true);
    expect(showsProjectQuestions([{ property: 'kind', values: ['small_fix'] }, { property: 'hasPr' }], 'p1')).toBe(true);
    expect(showsProjectQuestions([{ property: 'project', values: ['p1', 'p2'] }], 'p1')).toBe(true);
    expect(showsProjectQuestions([{ property: 'project', values: ['p2'] }], 'p1')).toBe(false);
    expect(showsProjectQuestions([{ property: 'rules' }], 'p1')).toBe(false);
  });
});

describe('the Due windows', () => {
  /* NOW is 2026-12-04 at noon, and the tests run in UTC. */
  it.each<[string, string | null, DueWindow[]]>([
    ['yesterday', '2026-12-03', ['overdue']],
    ['a month ago', '2026-11-04', ['overdue']],
    ['today', '2026-12-04', ['today', 'thisWeek']],
    ['tomorrow', '2026-12-05', ['thisWeek']],
    ['the 6th day ahead', '2026-12-10', ['thisWeek']],
    ['the 7th day ahead', '2026-12-11', []],
    ['no due date', null, ['none']],
  ])('puts a work item due %s in %j', (_, due, windows) => {
    expect(windowsOf(due)).toEqual(windows);
  });

  it('counts whole calendar days, so late in the day the 6th day ahead is still this week', () => {
    const lateToday = Date.parse('2026-12-04T23:59:00Z');
    expect(windowsOf('2026-12-04', lateToday)).toEqual(['today', 'thisWeek']);
    expect(windowsOf('2026-12-10', lateToday)).toEqual(['thisWeek']);
    expect(windowsOf('2026-12-11', lateToday)).toEqual([]);
  });

  it('matches a chip with two windows on either', () => {
    const chips: FilterChip[] = [{ property: 'due', values: ['overdue', 'none'] }];
    expect(matches(entryOf(1, 'idle', { due: '2026-12-01' }), chips)).toBe(true);
    expect(matches(entryOf(2, 'idle', { due: null }), chips)).toBe(true);
    expect(matches(entryOf(3, 'idle', { due: '2026-12-04' }), chips)).toBe(false);
  });
});

describe('the chip edits', () => {
  it('adds a new property\'s chip at the end and keeps an edited chip in its place', () => {
    let chips = toggleChipValue([], { property: 'kind', value: 'small_fix' });
    chips = toggleChipValue(chips, { property: 'priority', value: 2 });
    chips = toggleChipValue(chips, { property: 'kind', value: 'feature' });
    expect(chips).toEqual([
      { property: 'kind', values: ['feature', 'small_fix'] },
      { property: 'priority', values: [2] },
    ]);
  });

  it('keeps a chip\'s values in the value list\'s order, not the order they were clicked', () => {
    let chips = toggleChipValue([], { property: 'priority', value: 0 });
    chips = toggleChipValue(chips, { property: 'priority', value: 1 });
    chips = toggleChipValue(chips, { property: 'step', value: 'review' });
    chips = toggleChipValue(chips, { property: 'step', value: 'start_work' });
    chips = toggleChipValue(chips, { property: 'due', value: 'none' });
    chips = toggleChipValue(chips, { property: 'due', value: 'overdue' });
    expect(chips).toEqual([
      { property: 'priority', values: [1, 0] },
      { property: 'step', values: ['start_work', 'review'] },
      { property: 'due', values: ['overdue', 'none'] },
    ]);
  });

  it('keeps a Project chip\'s values in the order they were added', () => {
    let chips = toggleChipValue([], { property: 'project', value: 'p2' });
    chips = toggleChipValue(chips, { property: 'project', value: 'p1' });
    expect(chips).toEqual([{ property: 'project', values: ['p2', 'p1'] }]);
  });

  it('takes a value off, and removes the chip when its last value goes', () => {
    const start: FilterChip[] = [{ property: 'kind', values: ['feature', 'small_fix'] }, { property: 'hasPr' }];
    const fewer = toggleChipValue(start, { property: 'kind', value: 'feature' });
    expect(fewer).toEqual([{ property: 'kind', values: ['small_fix'] }, { property: 'hasPr' }]);
    expect(toggleChipValue(fewer, { property: 'kind', value: 'small_fix' })).toEqual([{ property: 'hasPr' }]);
    expect(start).toEqual([{ property: 'kind', values: ['feature', 'small_fix'] }, { property: 'hasPr' }]);
  });

  it('appends a flag chip once', () => {
    const once = setFlagChip([{ property: 'kind', values: ['docs'] }], 'hasPr');
    expect(setFlagChip(once, 'hasPr')).toEqual([{ property: 'kind', values: ['docs'] }, { property: 'hasPr' }]);
    expect(setFlagChip(once, 'rules')).toEqual([{ property: 'kind', values: ['docs'] }, { property: 'hasPr' }, { property: 'rules' }]);
  });

  it('removes a chip by property and clears them all', () => {
    const chips: FilterChip[] = [{ property: 'rules' }, { property: 'due', values: ['today'] }, { property: 'hasPr' }];
    expect(removeChip(chips, 'due')).toEqual([{ property: 'rules' }, { property: 'hasPr' }]);
    expect(removeChip(chips, 'rules')).toEqual([{ property: 'due', values: ['today'] }, { property: 'hasPr' }]);
    expect(clearChips()).toEqual([]);
  });
});

describe('the value counts', () => {
  const entries = [
    entryOf(1, 'in_progress', { work_kind: 'feature', priority: 1, project_id: 'p1' }),
    entryOf(2, 'idle', { work_kind: 'small_fix', priority: 1, project_id: 'p2' }),
    entryOf(3, 'needs_you', { work_kind: 'feature', priority: 2, project_id: 'p1' }),
    entryOf(4, 'todos', { work_kind: 'debug', priority: 1, project_id: 'p3', item_type: 'todo' }),
    /* Outside the Open pill, so it counts nowhere below. */
    entryOf(5, 'done', { work_kind: 'feature', priority: 1, project_id: 'p4', state: 'done' }),
  ];
  const chips: FilterChip[] = [{ property: 'kind', values: ['feature'] }, { property: 'priority', values: [1] }];

  it('counts each value under every other chip, leaving out the property\'s own chip', () => {
    const kinds = valueCounts(entries, 'open', chips, 'kind', NOW);
    expect(kinds.map(line => line.pick.value)).toEqual(WORK_KINDS);
    expect(kinds.filter(line => line.count > 0)).toEqual([
      { pick: { property: 'kind', value: 'feature' }, count: 1 },
      { pick: { property: 'kind', value: 'small_fix' }, count: 1 },
      { pick: { property: 'kind', value: 'debug' }, count: 1 },
    ]);
    expect(valueCounts(entries, 'open', chips, 'priority', NOW).map(line => [line.pick.value, line.count])).toEqual([[1, 1], [2, 1], [3, 0], [4, 0], [0, 0]]);
  });

  it('counts a to-do under no step', () => {
    const steps = valueCounts(entries, 'open', [], 'step', NOW);
    expect(steps.map(line => [line.pick.value, line.count])).toEqual([
      ['start_work', 0], ['build', 3], ['review', 0], ['debug', 0], ['answer', 0], ['pr_review', 0],
    ]);
  });

  it('counts each project the pill\'s work items belong to, and a project the chip holds that none does', () => {
    const projects = valueCounts(entries, 'open', [...chips, { property: 'project', values: ['p9'] }], 'project', NOW);
    expect(projects.map(line => [line.pick.value, line.count])).toEqual([['p1', 1], ['p2', 0], ['p3', 0], ['p9', 0]]);
  });

  it('counts each Due window at now', () => {
    const due = [
      entryOf(1, 'idle', { due: '2026-12-03' }), entryOf(2, 'idle', { due: '2026-12-04' }),
      entryOf(3, 'idle', { due: '2026-12-09' }), entryOf(4, 'idle', { due: null }),
    ];
    expect(valueCounts(due, 'open', [], 'due', NOW).map(line => [line.pick.value, line.count]))
      .toEqual([['overdue', 1], ['today', 1], ['thisWeek', 2], ['none', 1]]);
  });
});

describe('the Work items list', () => {
  /* Open: 2 Needs you, 3 In progress, 1 Idle and 2 To-dos. Then 14 done and
     3 dropped or combined. */
  function board(): InboxEntry[] {
    const open = [
      entryOf(1, 'needs_you', { title: 'needs feature', work_kind: 'feature' }),
      entryOf(2, 'needs_you', { title: 'needs small fix', work_kind: 'small_fix' }),
      entryOf(3, 'in_progress', { title: 'runs feature', work_kind: 'feature' }),
      entryOf(4, 'in_progress', { title: 'runs debug', work_kind: 'debug' }),
      entryOf(5, 'in_progress', { title: 'runs refactor', work_kind: 'refactor' }),
      entryOf(6, 'idle', { title: 'idle docs', work_kind: 'docs' }),
      entryOf(7, 'todos', { title: 'to-do tests', work_kind: 'tests', item_type: 'todo' }),
      entryOf(8, 'todos', { title: 'to-do general', work_kind: 'general', item_type: 'todo' }),
    ];
    const done = Array.from({ length: 14 }, (_, at) => entryOf(20 + at, 'done', { state: 'done', work_kind: 'feature' }));
    const closed = [
      entryOf(40, 'dropped', { state: 'dropped' }), entryOf(41, 'dropped', { state: 'dropped' }), entryOf(42, 'combined', { state: 'combined' }),
    ];
    return [...open, ...done, ...closed];
  }
  const smallFixAndFeature: FilterChip[] = [{ property: 'kind', values: ['feature', 'small_fix'] }];
  const shape = (entries: InboxEntry[], chips: FilterChip[]) => {
    const list = workItemsList(entries, 'open', chips, NOW);
    return { groups: list.groups.map(group => [group.key, group.rows.length, group.total]), hidden: list.hidden, pillTotal: list.pillTotal };
  };

  it('counts each pill\'s work items before any chip', () => {
    expect(pillCounts(board())).toEqual({ open: 8, done: 14, dropped: 3, all: 25 });
  });

  it('shows the Open groups in order with no chips, hiding nothing', () => {
    expect(shape(board(), [])).toEqual({
      groups: [['needs_you', 2, 2], ['in_progress', 3, 3], ['idle', 1, 1], ['todos', 2, 2]], hidden: 0, pillTotal: 8,
    });
  });

  it('leaves out a group with no matching row and counts the rows the chips hide', () => {
    expect(shape(board(), smallFixAndFeature)).toEqual({ groups: [['needs_you', 2, 2], ['in_progress', 1, 3]], hidden: 5, pillTotal: 8 });
  });

  it('moves a group\'s counts with a row that changes group while filtered', () => {
    const moved = board().map((entry): InboxEntry => (entry.item.title === 'needs feature' ? { ...entry, standing: 'in_progress' } : entry));
    expect(shape(moved, smallFixAndFeature)).toEqual({ groups: [['needs_you', 1, 1], ['in_progress', 2, 4]], hidden: 5, pillTotal: 8 });
    expect(pillCounts(moved).open).toBe(8);
  });

  it('shows each pill\'s own groups, a group with no work items left out', () => {
    const keys = (tab: 'done' | 'dropped' | 'all') => workItemsList(board(), tab, [], NOW).groups.map(group => group.key);
    expect(keys('done')).toEqual(['done']);
    expect(keys('dropped')).toEqual(['dropped', 'combined']);
    expect(keys('all')).toEqual(['needs_you', 'in_progress', 'idle', 'todos', 'done', 'dropped', 'combined']);
    expect(workItemsList([], 'open', [], NOW)).toEqual({ groups: [], hidden: 0, pillTotal: 0 });
  });

  it('orders a group\'s rows by priority, then due', () => {
    const entries = [
      entryOf(1, 'idle', { title: 'no priority', priority: 0 }),
      entryOf(2, 'idle', { title: 'low, due later', priority: 4, due: '2026-12-20' }),
      entryOf(3, 'idle', { title: 'urgent', priority: 1 }),
      entryOf(4, 'idle', { title: 'low, due sooner', priority: 4, due: '2026-12-08' }),
    ];
    expect(titles(workItemsList(entries, 'open', [], NOW).groups[0].rows)).toEqual(['urgent', 'low, due sooner', 'low, due later', 'no priority']);
  });
});
