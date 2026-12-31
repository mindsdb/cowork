import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TraySendRow, TraySendRowNote, WorkItemComment, WorkItemEvent } from '../../../../shared/factory-contract';
import type { PageSummary, PageVersion } from '../library/pages';
import type { KeptShown } from '../asks/types';
import { agent, ask, keptAsk, minutesAgo, NOW, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxEntry } from './inboxModel';
import { ActivityList, ActivityView } from './WorkItemActivity';
import { activityEntries, addedBlocks, workItemFindings, type ActivityHistory, type DescriptionChange } from './workItemView';

const ID = workItemUuid(12);
const TITLE = 'Add retry to the sync job';

/* Build, which needs you. */
const build = agent('build', ID, { group: 'needs_you', state: 'needs_you', launched_at: minutesAgo(40), state_since: minutesAgo(2) });

function entryOf(agents: InboxAgent[] = [build]): InboxEntry {
  return buildEntries(snapshot({
    work_items: [workItem(12, { title: TITLE, work_kind: 'feature', flow_step: 'build', notes_page_id: 'note',
      session_ids: agents.map(row => row.session_id) })],
    sessions: agents, open_asks: [],
  }))[0];
}

it('keeps who chose No ticket and when, even with a ticket linked later', () => {
  const entry = entryOf([]);
  const at = minutesAgo(7);
  entry.item = { ...entry.item, no_ticket_at: at, no_ticket_by: 'account', sources: [
    { provider: 'linear', ref: 'NW-17', url: 'https://linear.app/northwind/issue/NW-17' },
  ] };
  const rows = activityEntries(entry, [], [], undefined, undefined, 'account', 'Alex Morgan');
  expect(rows[0]).toMatchObject({ type: 'noTicket', at, by: 'Alex Morgan' });
  const event = card(rows).querySelector('[data-type="noTicket"]');
  expect(event).toHaveTextContent(/Alex Morgan chose No ticket · .*:53/);
  expect(event?.querySelector('.factory-wi-event__avatar')).toHaveTextContent('AM');
  expect(activityEntries(entry, [], [], undefined, undefined, 'other', 'Chris')[0])
    .toMatchObject({ by: 'account', byYou: false });
});

function page(id: string, title: string): PageSummary {
  return { page_id: id, project_id: 'p1', project_name: 'general', kind: 'findings', title, path: id + '.md',
    writer_session_id: 'build', writer_flow_agent: 'build', work_item_id: ID, work_item_title: TITLE, head_version: 1,
    updated_at: minutesAgo(90), read_at: null, asked: null, trashed_at: null, file_missing: false };
}

const FINDING = page('f1', 'The sync job gives up after one timeout');

function note(id: string, quote: string, text: string | null): TraySendRowNote {
  return { note_id: id, line: 3, note: text,
    anchor: { page_id: 'f1', version: 1, block_line: 3, quote, end_quote: null, prefix: '', suffix: '' } };
}

/* A send as cowork-server's work-item sends read serves it: `agent_name` is
   the writer's session handle, never its title. */
function send(id: string, fields: Partial<TraySendRow> = {}): TraySendRow {
  const notes = [note('n1', 'a slow API call leaves the nightly import half done', 'Does this hold for the hourly job too?')];
  return {
    send_id: id, page_id: 'f1', project_id: 'p1', session_id: 'build', agent_name: 'build-3f9a1c2e', state: 'answered', reason: null,
    note_count: notes.length, created_at: minutesAgo(4), updated_at: minutesAgo(3), read_at: null, answered_at: minutesAgo(3),
    resolved_at: null, reply: 'Yes. Both jobs share the same sync call, so the fix covers both.', answered_version: 2, closed: false,
    notes: [], work_item_id: ID, sent_notes: notes, sent_message: null, ...fields,
  };
}

/* A `stopped` event, from the window for a Stop that took at once and from
   the sidecar for one it held until the turn ended, and the `stop.requested`
   event that names who asked for the Stop (claim_stop in cowork-server's
   stop_commands.py), both with the attempt's id. */
function stopped(seq: number, sessionId: string, minutes: number, source: 'window' | 'sidecar', attempt = 'a' + seq, wroteNote = false): WorkItemEvent {
  return { seq, kind: 'stopped', at: minutesAgo(minutes), session_id: sessionId, work_item_id: ID, harness: 'claude_code', source,
    data: { attempt_id: attempt, how: 'now', wrote_note: wroteNote } };
}
function stopRequested(seq: number, sessionId: string, minutes: number, attempt: string,
  source: 'window' | 'sidecar' = 'window'): WorkItemEvent {
  return { seq, kind: 'stop.requested', at: minutesAgo(minutes), session_id: sessionId, work_item_id: ID, harness: 'claude_code',
    source, data: { attempt_id: attempt, how: 'now', interrupt_pending: false } };
}

function entries(history: Partial<ActivityHistory>, description: DescriptionChange[] = [], agents?: InboxAgent[]) {
  const entry = entryOf(agents);
  return activityEntries(entry, workItemFindings(entry, [FINDING]), description, undefined, { events: [], sends: [], comments: [], ...history });
}

function view(rows: ReturnType<typeof entries>) {
  return render(<ActivityList entries={rows} models={undefined} onOpenFinding={vi.fn()} full userInitials="AM" />).container;
}

function card(rows: ReturnType<typeof entries>) {
  return render(<ActivityList entries={rows} models={undefined} onOpenFinding={vi.fn()} userInitials="AM" />).container;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('a Stop in Activity', () => {
  it('reads "You stopped Build" for a Stop the window asked for, taken at once or held until the turn ended, and "Build stopped" for one it didn\'t', () => {
    const root = view(entries({ events: [
      stopRequested(1, 'build', 21, 'now'), stopped(2, 'build', 20, 'window', 'now'),
      stopRequested(3, 'build', 12, 'held'), stopped(4, 'build', 10, 'sidecar', 'held'),
      stopped(5, 'build', 5, 'sidecar'),
    ] }));
    const stops = Array.from(root.querySelectorAll('[data-type="stop"]'));
    expect(stops.map(row => row.querySelector('.factory-wi-event__text')?.textContent))
      .toEqual(['Build stopped', 'You stopped Build', 'You stopped Build']);
    /* Only the agent is in the strong ink. */
    expect(stops.map(row => Array.from(row.querySelectorAll('b'), bold => bold.textContent))).toEqual([['Build'], ['Build'], ['Build']]);
  });

  it('reads a stop whose agent wrote its note as a pause, with the two bars in place of the stop square', () => {
    const root = view(entries({ events: [
      stopRequested(1, 'build', 21, 'a1'), stopped(2, 'build', 20, 'sidecar', 'a1', true),
      stopRequested(3, 'gone', 16, 'a2'), stopped(4, 'gone', 15, 'sidecar', 'a2', true),
      stopped(5, 'build', 10, 'sidecar', 'a3', true), stopped(6, 'build', 5, 'sidecar'),
    ] }));
    const stops = Array.from(root.querySelectorAll('[data-type="stop"]'));
    expect(stops.map(row => [row.querySelector('.factory-wi-event__text')?.textContent,
      row.querySelector('.factory-wi-event__icon svg')?.classList.contains('lucide-factory-pause')])).toEqual([
      ['Build stopped', false], ['Build paused', true], ['You paused an agent', true], ['You paused Build', true],
    ]);
  });

  /* Another agent's go took an idle Build's branch folders, so the sidecar
     asked for the Stop (_stop_and_transfer in cowork-server's
     branch_worktrees.py), which took at once. */
  it('reads "Build stopped" for a Stop the sidecar asked for, though it took at once', () => {
    const root = view(entries({ events: [stopRequested(1, 'build', 21, 'transfer', 'sidecar'), stopped(2, 'build', 21, 'window', 'transfer')] }));
    expect(Array.from(root.querySelectorAll('[data-type="stop"] .factory-wi-event__text'), row => row.textContent)).toEqual(['Build stopped']);
  });

  it('reads "You stopped an agent" as a whole sentence for an agent the work item no longer lists', () => {
    const root = view(entries({ events: [stopRequested(1, 'gone', 21, 'a1'), stopped(2, 'gone', 20, 'sidecar', 'a1'),
      stopped(3, 'gone', 10, 'sidecar')] }));
    expect(Array.from(root.querySelectorAll('[data-type="stop"] .factory-wi-event__text'), text => text.textContent))
      .toEqual(['An agent stopped', 'You stopped an agent']);
  });
});

describe('a kept card in Activity', () => {
  function keptEntry(shown?: KeptShown) {
    const ask = keptAsk('kept-1', shown ? { shown } : {}, { session_id: build.session_id, work_item_id: ID, opened_at: minutesAgo(5) });
    const entry = buildEntries(snapshot({
      work_items: [workItem(12, { title: TITLE, work_kind: 'feature', flow_step: 'build', notes_page_id: 'note', session_ids: [build.session_id] })],
      sessions: [build], open_asks: [ask],
    }))[0];
    return activityEntries(entry, workItemFindings(entry, [FINDING]), [], undefined, { events: [], sends: [], comments: [] });
  }

  it('reads as the ask it copies: a question, a plan, or a draft PR with its branch and repository', () => {
    expect(view(keptEntry()).textContent).toContain('Build asks you a question');
    cleanup();
    expect(view(keptEntry({ shows: 'plan', plan: '1. Add the CSV export', plan_truncated: false })).textContent)
      .toContain('Build asks you to approve its plan');
    cleanup();
    expect(view(keptEntry({ shows: 'draft_pr', draft_pr: { repo: 'mindsdb/cowork', head: 'jdoe/export', base: 'staging', title: 'Add the CSV export' } }))
      .textContent).toContain('Build asks to push jdoe/export and open a draft PR on mindsdb/cowork');
  });
});

describe('a declared stop in Activity', () => {
  it('says that the agent asks for the approval of a step', () => {
    const stop = ask('stop-1', { kind: 'skill_stop', skill_step_id: 'ux', session_id: build.session_id, work_item_id: ID, opened_at: minutesAgo(5),
      summary: 'Approve the design?' });
    const entry = buildEntries(snapshot({
      work_items: [workItem(12, { title: TITLE, work_kind: 'feature', flow_step: 'build', notes_page_id: 'note', session_ids: [build.session_id] })],
      sessions: [build], open_asks: [stop],
    }))[0];
    expect(view(activityEntries(entry, workItemFindings(entry, [FINDING]), [], undefined, { events: [], sends: [], comments: [] })).textContent)
      .toContain('Build asks you to approve a step');
  });
});

describe('an ask to add a repository in Activity', () => {
  it('names the repository the agent asks to add', () => {
    const asked = ask('add-1', {
      kind: 'repository_add', session_id: build.session_id, work_item_id: ID, opened_at: minutesAgo(5),
      repository_add: { resource_id: 'r-web', name: 'cowork', repo: 'mindsdb/cowork', reason: 'The plan changes the Start card.' },
    });
    const entry = buildEntries(snapshot({
      work_items: [workItem(12, { title: TITLE, work_kind: 'feature', flow_step: 'build', notes_page_id: 'note', session_ids: [build.session_id] })],
      sessions: [build], open_asks: [asked],
    }))[0];
    const root = view(activityEntries(entry, workItemFindings(entry, [FINDING]), [], undefined, { events: [], sends: [], comments: [] }));
    expect(root.textContent).toContain('Build asks to add cowork');
  });
});

describe('a comment in Activity', () => {
  it('heads a comment with the page it was made on, the title in the strong ink, or the description, or a page the work item no longer lists', () => {
    const root = view(entries({ sends: [
      send('s1'), send('s2', { page_id: 'note', created_at: minutesAgo(5) }), send('s3', { page_id: 'trashed', created_at: minutesAgo(6) }),
    ] }));
    const comments = Array.from(root.querySelectorAll('[data-type="comment"]'));
    expect(comments.map(row => row.querySelector('.factory-wi-event__text')?.textContent)).toEqual([
      'You commented on The sync job gives up after one timeout', 'You commented on the description', 'You commented on a page',
    ]);
    expect(Array.from(comments[0].querySelectorAll('b'), bold => bold.textContent)).toEqual(['The sync job gives up after one timeout']);
  });

  it("draws its thread in the Library's thread card: the passage, the note, then the reply under the agent's title", () => {
    const root = view(entries({ sends: [send('s1')] }));
    const comment = root.querySelector('[data-type="comment"]') as HTMLElement;
    const thread = within(comment).getByRole('article', { name: 'a slow API call leaves the nightly import half done' });
    expect(thread).toHaveClass('library-send-thread');
    expect(comment.querySelector('.factory-wi-comment')).toBeNull();
    expect(Array.from(thread.children, child => [child.tagName, child.textContent])).toEqual([
      ['BLOCKQUOTE', 'a slow API call leaves the nightly import half done'],
      ['P', 'Does this hold for the hourly job too?'],
      ['DIV', 'BuildYes. Both jobs share the same sync call, so the fix covers both.'],
    ]);
    expect(within(thread).getByText('Build', { selector: '.library-thread-answer > strong' })).toBeVisible();
    expect(comment.textContent).not.toContain('build-3f9a1c2e');
  });

  it('names a writer the work item no longer lists "An agent", never by its session handle', () => {
    const root = view(entries({ sends: [send('s1', { session_id: 'gone' })] }));
    const thread = within(root.querySelector('[data-type="comment"]') as HTMLElement).getByRole('article');
    expect(thread.querySelector('.library-thread-answer > strong')?.textContent).toBe('An agent');
    expect(root.textContent).not.toContain('build-3f9a1c2e');
  });

  /* WI-Linear-a-Activity draws the user's initials on a disc in the view's
     ring, and every a5 board draws the same disc at the card's 14px. */
  it("marks a comment with the user's initials, hidden from screen readers, in the view and in the card", () => {
    for (const root of [view(entries({ sends: [send('s1')] })), card(entries({ sends: [send('s1')] }))]) {
      const mark = root.querySelector('[data-type="comment"] .factory-wi-event__icon') as HTMLElement;
      expect(Array.from(mark.children, child => [child.className, child.getAttribute('aria-hidden'), child.textContent]))
        .toEqual([['factory-wi-event__avatar', 'true', 'AM']]);
      expect(mark.querySelector('svg')).toBeNull();
    }
  });

  it("sizes the avatar to the card's 14px mark and fills the view's 24px ring, on the board's disc", () => {
    const css = readFileSync(join(__dirname, 'work-item-page.css'), 'utf8');
    const rule = (selector: string) => {
      const start = css.indexOf(`\n${selector} {`);
      if (start < 0) throw new Error(`no ${selector} rule`);
      return css.slice(start, css.indexOf('\n}', start));
    };
    const card = rule('.factory-wi-event__avatar');
    for (const declaration of ['width: 14px;', 'height: 14px;', 'border-radius: 50%;', 'background: var(--surface-3);', 'color: var(--ink-2);',
      'font-size: 5.54px;', 'font-weight: 600;']) expect(card).toContain(declaration);
    const full = rule('.factory-wi-events--full .factory-wi-event__avatar');
    for (const declaration of ['width: 24px;', 'height: 24px;', 'font-size: 9.5px;']) expect(full).toContain(declaration);
  });

  it("is one line in the panel's card, its heading and its time, with the thread only in the view", () => {
    const root = card(entries({ sends: [send('s1')] }));
    const comment = root.querySelector('[data-type="comment"]') as HTMLElement;
    expect(comment.querySelector('.factory-wi-event__text')?.textContent).toBe('You commented on The sync job gives up after one timeout · 4 min ago');
    expect(comment.querySelector('.factory-wi-event__more')).toBeNull();
    expect(within(comment).queryByRole('article')).toBeNull();
  });
});

/* A comment the user wrote on the work item while it was a to-do, as the
   comments route serves it: no page and no writer. */
function todoComment(id: string, body: string, minutes: number): WorkItemComment {
  return { id, work_item_id: ID, body, created_at: minutesAgo(minutes) };
}

describe("a to-do's comment in Activity", () => {
  const comments = [todoComment('c1', 'Check the CI secret too', 30), todoComment('c2', 'Line one\nline two', 8)];

  it('reads "You commented" over its words, each at its own time, with the user\'s initials as its mark', () => {
    const root = view(entries({ comments, sends: [send('s1')] }));
    const rows = Array.from(root.querySelectorAll('[data-type="todoComment"]'));
    expect(rows.map(row => row.querySelector('.factory-wi-event__text')?.textContent)).toEqual(['You commented', 'You commented']);
    expect(rows.map(row => row.querySelector('.factory-wi-event__body')?.textContent)).toEqual(['Line one\nline two', 'Check the CI secret too']);
    expect(rows.map(row => row.querySelector('.factory-wi-event__avatar')?.textContent)).toEqual(['AM', 'AM']);
    expect(rows[0].querySelector('b')).toBeNull();
    /* The timeline is newest first: the send's comment, 4 min ago, then the to-do's. */
    expect(Array.from(root.querySelectorAll('[data-type="comment"], [data-type="todoComment"]'), row => row.getAttribute('data-type')))
      .toEqual(['comment', 'todoComment', 'todoComment']);
  });

  it("is one line in the panel's card, its heading and its time, with its words only in the view", () => {
    const row = card(entries({ comments: [comments[1]] })).querySelector('[data-type="todoComment"]') as HTMLElement;
    expect(row.querySelector('.factory-wi-event__text')?.textContent).toBe('You commented · 8 min ago');
    expect(row.querySelector('.factory-wi-event__more')).toBeNull();
  });

  it('shows under the Comments chip with the comments sent from pages, and under no other but All', () => {
    const rows = entries({ comments, sends: [send('s1')], events: [stopped(1, 'build', 5, 'window')] });
    const shown = (filter: 'all' | 'comments' | 'agents') => {
      const { container, unmount } = render(<ActivityView entries={rows} filter={filter} onFilter={vi.fn()} models={undefined}
        onOpenFinding={vi.fn()} userInitials="AM" />);
      const types = Array.from(container.querySelectorAll('.factory-wi-event'), row => row.getAttribute('data-type'));
      unmount();
      return types;
    };
    expect(shown('comments')).toEqual(['comment', 'todoComment', 'todoComment']);
    expect(shown('agents')).not.toContain('todoComment');
    expect(shown('all')).toContain('todoComment');
  });
});

describe("a description note in the panel's card", () => {
  const version: PageVersion = { page_id: 'note', version: 2, sha256: 'v2', base_version: 1, actor: { kind: 'session', id: 'build' },
    summary: null, restored_from: null, created_at: minutesAgo(12) };
  const added = 'The API client already has a timeout setting, so the retry wraps the call and keeps that timeout.';

  it('puts the quote in its own row under the words, as the view does', () => {
    const root = card(entries({}, [{ version, blocks: [added] }]));
    const row = root.querySelector('[data-type="description"]') as HTMLElement;
    expect(Array.from(row.children, child => child.className)).toEqual(['factory-wi-event__icon', 'factory-wi-event__text', 'factory-wi-event__more']);
    expect(row.querySelector('.factory-wi-event__more > q')?.textContent).toBe(added);
  });

  /* Activity quotes a block by its words: a task's line without its box,
     and a code block by its first line of code, not its fence. */
  it.each([
    ['a checklist', '- [ ] Check it\n- Keep the timeout.', 'Check it'],
    ['a code block', '```ts\nretry(3);\n```', 'retry(3);'],
  ])("quotes %s by its words", (_what, appended, quote) => {
    const before = 'Para.';
    const root = card(entries({}, [{ version, blocks: addedBlocks(before, before + '\n\n' + appended) }]));
    expect(root.querySelector('[data-type="description"] q')?.textContent).toBe(quote);
  });

  /* The card and the view draw an entry with the same grid, so what an
     entry shows under its words takes the words' column on a row of its own.
     As a flex row, the card would set the quote beside the words. */
  it("lays out the card's entry as a grid whose second row holds the quote under the words", () => {
    const css = readFileSync(join(__dirname, 'work-item-page.css'), 'utf8');
    const rule = (selector: string) => {
      const start = css.indexOf(`\n${selector} {`);
      if (start < 0) throw new Error(`no ${selector} rule`);
      return css.slice(start, css.indexOf('\n}', start));
    };
    expect(rule('.factory-wi-event')).toMatch(/display: grid;/);
    expect(rule('.factory-wi-event')).toMatch(/grid-template-columns: 14px minmax\(0, 1fr\);/);
    expect(rule('.factory-wi-event__more')).toMatch(/grid-column: 2;/);
    expect(rule('.factory-wi-events--full .factory-wi-event__more')).toMatch(/grid-column: 2 \/ span 2;/);
  });
});

describe("Activity's times and filters", () => {
  /* NOW is Friday 4 December 2026 at noon, so 26 h back is Thursday at 10:00 AM. */
  it("shows an earlier day's clock time under its day's heading in the view, and the day in the card, each with the full date on hover", () => {
    const rows = entries({ events: [stopped(1, 'build', 26 * 60, 'window')] });
    const stop = view(rows).querySelector('[data-type="stop"]')!;
    const heading = stop.closest('section')?.querySelector('.factory-wi-day');
    expect(heading).toHaveTextContent(/^Thu, Dec 3$/);
    expect(heading).toHaveAttribute('title', 'Thursday, December 3, 2026');
    const time = stop.querySelector('.factory-wi-event__time');
    expect(time).toHaveTextContent(/^10:00\sAM$/);
    expect(time?.getAttribute('title')).toMatch(/^Thursday, December 3, 2026(?:,| at) 10:00\sAM$/);
    const ago = card(rows).querySelector('[data-type="stop"] .factory-wi-event__ago');
    expect(ago).toHaveTextContent(/^· Thu, Dec 3$/);
    expect(ago?.getAttribute('title')).toMatch(/^Thursday, December 3, 2026(?:,| at) 10:00\sAM$/);
  });

  /* WI-Linear-a-Activity: a started event's chip names the sign-in, as the
     agent rows' chips do, from the Claude path its launch event records. */
  it("names the Claude path in a launch's chip in the view", () => {
    const launch: WorkItemEvent = { seq: 1, kind: 'session.launching', at: minutesAgo(30), session_id: 'build', work_item_id: ID,
      harness: 'claude_code', source: 'launcher',
      data: { name: 'Build', flow_agent: 'build', mode: 'manual', model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' } };
    const row = view(entries({ events: [launch] })).querySelector('[data-type="launch"]')!;
    expect(row.querySelector('.factory-wi-event__text')).toHaveTextContent(/Claude · your sign-in · Opus 5\.5 · High$/);
  });

  /* WI-Linear-a-Activity: 10 days back is Tuesday, November 24. The card's
     day reads as other dates do, with no weekday past six days. */
  it("names the weekday in an older day's heading in the view, however far back it is", () => {
    const rows = entries({ events: [stopped(1, 'build', 10 * 24 * 60, 'window')] });
    const heading = view(rows).querySelector('[data-type="stop"]')!.closest('section')?.querySelector('.factory-wi-day');
    expect(heading).toHaveTextContent(/^Tue, Nov 24$/);
    expect(heading?.closest('section')).toHaveAttribute('aria-label', 'Tue, Nov 24');
    expect(heading).toHaveAttribute('title', 'Tuesday, November 24, 2026');
    expect(card(rows).querySelector('[data-type="stop"] .factory-wi-event__ago')).toHaveTextContent(/^· Nov 24$/);
  });

  it('reads an entry from earlier today as "today" and its clock time in the card, and its clock time under Today in the view', () => {
    const rows = entries({ events: [stopped(1, 'build', 3 * 60, 'window')] });
    const stop = view(rows).querySelector('[data-type="stop"]')!;
    const heading = stop.closest('section')?.querySelector('.factory-wi-day');
    expect(heading).toHaveTextContent(/^Today$/);
    expect(heading).toHaveAttribute('title', 'Friday, December 4, 2026');
    expect(stop.querySelector('.factory-wi-event__time')).toHaveTextContent(/^9:00\sAM$/);
    const ago = card(rows).querySelector('[data-type="stop"] .factory-wi-event__ago');
    expect(ago).toHaveTextContent(/^· today, 9:00\sAM$/);
    expect(ago?.getAttribute('title')).toMatch(/^Friday, December 4, 2026(?:,| at) 9:00\sAM$/);
  });

  it('offers the filter chips with Description before Comments', () => {
    render(<ActivityView entries={entries({})} filter="all" onFilter={vi.fn()} models={undefined} onOpenFinding={vi.fn()} userInitials="AM" />);
    expect(Array.from(within(screen.getByRole('group', { name: 'Show' })).getAllByRole('button'), chip => chip.textContent))
      .toEqual(['All', 'Asks', 'Agents', 'Findings', 'Description', 'Comments']);
  });

  /* Each class the filter replaces is dropped, so its box holds in either order of the CSS. */
  it("draws each filter as Badge's chip, 24px high in the muted ink", () => {
    render(<ActivityView entries={entries({})} filter="all" onFilter={vi.fn()} models={undefined} onOpenFinding={vi.fn()} userInitials="AM" />);
    for (const chip of within(screen.getByRole('group', { name: 'Show' })).getAllByRole('button')) {
      expect(chip).toHaveClass('h-[24px]', 'px-[10px]', 'text-ink-3', 'rounded-[6px]', 'border-solid', 'border-line-2', 'text-[12px]');
      for (const name of ['h-[22px]', 'px-[8px]', 'text-ink-2']) expect(chip).not.toHaveClass(name);
    }
  });
});
