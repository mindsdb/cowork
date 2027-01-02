import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CHORD_PLATFORMS, runOn } from '../../../../../tests/helpers/chordPlatforms';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { ask, minutesAgo, snapshot, workItem } from '../inbox/inboxFixtures';
import { stepTimeLabel } from '../inbox/inboxLabels';
import { askRow, checksTab, closeDetails, namedBy, openDetails, openMore, pickMore } from './askRowsTesting';
import { isRowKey } from './AskRow';
import { FactoryAskCard } from './FactoryAskCard';
import { FactoryAskCards, type FactoryAskCardsProps } from './FactoryAskCards';
import { askProjectionKey, type FactoryAsk, type NextStagePick, type SignOffThen } from './types';
import { AskAnswerRefused } from './useFactoryAsks';
import { forgetSpawnChecks } from '../start/spawnChecks';
import { forgetStartRecords } from '../start/startRecord';
import * as signOffStarts from './signOffStarts';
import { forgetStopHereFailures } from './stopHereFailures';
import type { CloseHandoff } from '../../../../shared/factory-contract';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { WorkItemActionsProvider, type LifecycleActions } from '../keys/workItemActions';
import { saveOpenPageEdit } from '../library/PageEditor';
import { installShowSignInTab } from '../../terminal/showSignInTabForTests';

const project = vi.hoisted(() => vi.fn(async (): Promise<{ resources: unknown[] }> => ({ resources: [] })));
const openSettings = vi.hoisted(() => vi.fn());
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => openSettings, useOpenBackendSettings: () => vi.fn(),
  useOpenFactoryProjectKinds: () => null }));
vi.mock('../../code/api', () => ({
  codingApi: { project, models: async () => ({ items: [] }) },
  projectResources: (read: { resources: unknown[] }) => read.resources,
}));
const host = vi.hoisted(() => ({
  supportsHostedClaude: () => true, supportsEngine: () => true, readMemory: async () => null,
  preflight: vi.fn<() => Promise<readonly LaunchCheck[]>>(async () => []),
  readPermission: vi.fn(async () => null), agents: async () => [], heldSetup: async () => null,
  onOpened: vi.fn<(show: (agent: { sessionId: string }) => void) => () => void>(() => () => {}),
}));
vi.mock('../../../platform/host', async actual => ({ ...await actual<typeof import('../../../platform/host')>(), factoryLaunch: host }));

vi.mock('../library/PageEditor', () => ({ saveOpenPageEdit: vi.fn(async () => true) }));

beforeEach(() => {
  forgetStartRecords();
  project.mockReset().mockResolvedValue({ resources: [] });
  openSettings.mockReset();
});

const command = (id: string, text: string, fields: Partial<FactoryAsk> = {}) => ask(id, {
  harness: 'claude_code', session_id: 's1', summary: `Run ${text}?`,
  grant: { type: 'command', command: text, paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] }, ...fields,
});
const HANDOFF = [
  '## What changed',
  '',
  '- **Parser** keeps `line breaks`',
  '- Tests pass',
  '',
  'TLDR; The parser keeps **line breaks** in `summary`.',
].join('\n');
const handoff = (fields: Partial<FactoryAsk> = {}) => ask('handoff', {
  kind: 'next_agent', session_id: 's1', work_item_id: 'wi_1', opened_seq: 7, summary: HANDOFF,
  handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
  proposal: { flow_agent: 'answer', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
    start_line: 'Answer work item 1.', proposed_by_session_id: null, proposed_by_name: null },
  ...fields,
});
const rows = (asks: FactoryAsk[], onAnswer: FactoryAskCardsProps['onAnswer'] = vi.fn(async () => {}), revealedAsk?: FactoryAsk) =>
  <FactoryAskCards layout="rows" asks={asks} onAnswer={onAnswer} revealedAsk={revealedAsk} onOpenTerminal={vi.fn()} />;
const order = () => screen.getAllByRole('group').filter(group => group.classList.contains('factory-ask-row'))
  .map(group => group.querySelector('.factory-ask-row__text')!.textContent);

describe('open asks as rows', () => {
  it('counts what waits, lists errors first and then asks newest first, and leaves an answered ask to History', async () => {
    const older = command('older', 'touch older.txt', { opened_at: minutesAgo(10) });
    const newer = command('newer', 'touch newer.txt', { opened_at: minutesAgo(1) });
    const answered = command('answered', 'touch done.txt', { state: 'answered', decision: 'allow_once' });
    const onAnswer = vi.fn(async (id: string) => { if (id === 'older') throw new Error('offline'); });
    render(rows([older, answered, newer], onAnswer));
    const list = screen.getByRole('region', { name: '2 need you' });
    expect(within(list).getByText('· errors first, then asks, newest first')).toBeVisible();
    expect(order()).toEqual(['Run touch newer.txt?', 'Run touch older.txt?']);
    expect(screen.queryByText(/touch done\.txt/)).toBeNull();
    /* The answer that failed to send makes its row an error, which comes first. */
    await userEvent.click(within(askRow(/touch older\.txt/)).getByRole('button', { name: /Allow once/ }));
    const error = await screen.findByRole('group', { name: 'Error Cowork could not send your answer.' });
    expect(error).toHaveAttribute('data-tone', 'error');
    expect(order()).toEqual(['Cowork could not send your answer.', 'Run touch newer.txt?']);
    expect(screen.getByRole('region', { name: '2 need you' })).toBeVisible();
    /* Retry sends the same answer again. */
    onAnswer.mockResolvedValue(undefined);
    await userEvent.click(within(error).getByRole('button', { name: 'Retry' }));
    expect(onAnswer).toHaveBeenCalledTimes(2);
    expect(onAnswer).toHaveBeenLastCalledWith('older', { decision: 'allow_once' });
    expect(order()).toEqual(['Run touch newer.txt?', 'Run touch older.txt?']);
  });

  it.each([
    ['ask_closed', 'This question is already closed.'],
    ['page_file_unreadable', 'Cowork can’t write to this finding’s file. Open the finding to check it.'],
  ])("shows a page question's refused answer (%s) as an error with Details and no Retry, since sending it again can't work", async (reason, message) => {
    const question = ask('page', {
      kind: 'question', session_id: 'build-1', work_item_id: 'wi_1', answerable_in: ['inbox'], summary: 'Ship both together?',
      questions: [{ text: 'Ship both together?', options: [], multi_select: false, is_other: true }], page_id: 'pg_plan', line: 9, item_key: 'q1',
      page_title: 'Release plan',
    });
    const onAnswer = vi.fn(async () => { throw new AskAnswerRefused(409, null, null, reason); });
    render(rows([question], onAnswer));
    const details = await openDetails(/Ship both together\?$/);
    await userEvent.type(details.getByRole('textbox', { name: 'Your answer' }), 'Both together');
    await userEvent.click(details.getByRole('button', { name: 'Answer' }));
    expect(await details.findByRole('alert')).toHaveTextContent(message);
    await closeDetails();
    const error = askRow(/^Error /);
    expect(error).toHaveTextContent(message);
    expect(within(error).getAllByRole('button').map(button => button.textContent)).toEqual(['Details']);
    expect(onAnswer).toHaveBeenCalledOnce();
  });

  const planDraft = () => ask('draft', {
    kind: 'sign_off', session_id: 'start-1', work_item_id: 'wi_1', opened_seq: 16, agent_name: 'Start work',
    summary: '# Add retry to the sync job\n\nThe sync job fails on the first `503`.',
    handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: false },
  });

  /* Sign off makes Plan's whole draft the User story, and a
     row shows only the draft's one line. So the row's primary, Review and
     sign off, opens Details on the draft with Sign off focused, and only
     Sign off there sends. Build's sign-off leaves the User story as it is,
     and its row keeps Sign off. */
  it("opens Plan's draft from the row's Review and sign off with Sign off focused, and signs off only from Details", async () => {
    const build = ask('build', { kind: 'sign_off', session_id: 'build-1', work_item_id: 'wi_1', opened_seq: 17, agent_name: 'Build',
      summary: 'Review the parser change.', handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } });
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    render(rows([planDraft(), build], onAnswer));
    const row = askRow(/Add retry to the sync job$/);
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Review and sign offCtrl+↵', 'Details']);
    const review = within(row).getByRole('button', { name: 'Review and sign off' });
    expect(review).toHaveClass('primary');
    expect(within(row).getByRole('button', { name: /^Details / })).not.toHaveClass('primary');

    /* The click opens the draft and sends nothing. */
    fireEvent.click(review);
    const details = within(await screen.findByRole('dialog'));
    expect(screen.getByRole('dialog')).toHaveTextContent('The sync job fails on the first 503.');
    const signOff = details.getByRole('button', { name: 'Sign off' });
    await waitFor(() => expect(signOff).toHaveFocus());
    expect(onAnswer).not.toHaveBeenCalled();

    /* The chord on the focused Sign off sends one sign-off. */
    fireEvent.keyDown(signOff, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onAnswer).toHaveBeenCalledExactlyOnceWith('draft', { decision: 'sign_off', opened_seq: 16 }));
  });

  it("opens Plan's draft on Ctrl+Enter on its row and sends nothing, while Ctrl+Enter on Build's row still signs off", async () => {
    const build = ask('build', { kind: 'sign_off', session_id: 'build-1', work_item_id: 'wi_1', opened_seq: 17, agent_name: 'Build',
      summary: 'Review the parser change.', handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } });
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    render(rows([planDraft(), build], onAnswer));
    fireEvent.keyDown(askRow(/Add retry to the sync job$/), { key: 'Enter', ctrlKey: true });
    const details = within(await screen.findByRole('dialog'));
    await waitFor(() => expect(details.getByRole('button', { name: 'Sign off' })).toHaveFocus());
    expect(onAnswer).not.toHaveBeenCalled();
    await closeDetails();
    const buildRow = askRow(/Review the parser change\.$/);
    expect(within(buildRow).getByRole('button', { name: 'Sign off' })).toHaveClass('primary');
    fireEvent.keyDown(buildRow, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onAnswer).toHaveBeenCalledExactlyOnceWith('build', { decision: 'sign_off', opened_seq: 17 }));
  });

  /* Details opened from the row's own Details button keeps Modal's first
     focus, so only Review and sign off moves the focus to Sign off. */
  it("leaves Details' first focus alone when Plan's draft opens from Details", async () => {
    render(rows([planDraft()]));
    const details = await openDetails(/Add retry to the sync job$/);
    await waitFor(() => expect(screen.getByRole('dialog')).toContainElement(document.activeElement as HTMLElement));
    expect(details.getByRole('button', { name: 'Sign off' })).not.toHaveFocus();
  });

  /* A Factory agent's question and a page's question take their answer in
     Details alone, so their row's primary, Answer, opens it. */
  it.each([
    ['a Factory agent\'s question', ask('q', { kind: 'question', source: 'mcp', session_id: 'build-1', work_item_id: 'wi_1', summary: 'Which side?',
      questions: [{ text: 'Which side?', options: [], multi_select: false, is_other: true }] }), /Which side\?$/],
    ['a page question', ask('page', { kind: 'question', session_id: 'build-1', work_item_id: 'wi_1', answerable_in: ['inbox'],
      summary: 'Ship both together?', questions: [{ text: 'Ship both together?', options: [], multi_select: false, is_other: true }],
      page_id: 'pg_plan', line: 9, item_key: 'q1', page_title: 'Release plan' }), /Ship both together\?$/],
  ])('gives %s a primary Answer on its row that opens Details and sends nothing', async (_name, question, line) => {
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    render(rows([question], onAnswer));
    const row = askRow(line);
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Answer', 'Details']);
    const answer = within(row).getByRole('button', { name: 'Answer' });
    expect(answer).toHaveClass('primary');
    fireEvent.click(answer);
    expect(await screen.findByRole('dialog')).toHaveTextContent(question.summary);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  /* The sidecar refuses Plan's Sign off while the work item's User story
     can't take the draft. A resend gets the same refusal until the user
     fixes the page, so the row offers Details, whose Sign off stays
     on for the try after the fix. */
  it.each([
    ['page_file_link', 'The User story’s file is a link, so Cowork can’t save this text to it. Replace the link with the file, then try again.'],
    ['invalid_argument', 'With this text, the User story would be over 2 MB, so Cowork can’t save it. Shorten the text, or send the plan back for a shorter one, then try again.'],
  ])("shows Plan's refused Sign off (%s) as an error with Details and no Retry, and signs off again from Details", async (reason, message) => {
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {})
      .mockRejectedValueOnce(new AskAnswerRefused(409, null, null, reason));
    render(rows([planDraft()], onAnswer));
    const first = await openDetails(/Add retry to the sync job$/);
    fireEvent.click(first.getByRole('button', { name: 'Sign off' }));
    expect(await first.findByRole('alert')).toHaveTextContent(message);
    await closeDetails();
    const error = await screen.findByRole('group', { name: 'Error ' + message });
    expect(within(error).getAllByRole('button').map(button => button.textContent)).toEqual(['Details']);
    const details = await openDetails(/^Error /);
    expect(details.getByRole('alert').textContent).toBe(message);
    expect(onAnswer).toHaveBeenCalledOnce();
    fireEvent.click(details.getByRole('button', { name: 'Sign off' }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledTimes(2));
    expect(onAnswer).toHaveBeenLastCalledWith('draft', { decision: 'sign_off', opened_seq: 16 });
    await waitFor(() => expect(details.queryByRole('alert')).toBeNull());
  });

  it("puts the notification's ask first among the asks", () => {
    const older = command('older', 'touch older.txt', { opened_at: minutesAgo(10) });
    const newer = command('newer', 'touch newer.txt', { opened_at: minutesAgo(1) });
    render(rows([older, newer], undefined, older));
    expect(order()).toEqual(['Run touch older.txt?', 'Run touch newer.txt?']);
  });

  it('keeps a Start as a row while its saved go waits, and lets it go to History once the go started its agent', () => {
    const started = handoff({ state: 'answered', decision: 'start' });
    const record = { work_item_id: 'wi_1', ask_id: 'handoff', opened_seq: 7, original_opening: false, work_kind: 'small_fix',
      flow_agent: 'answer', pick: { model: null, effort: null, ultracode: false }, start_line: 'Answer work item 1.' } as const;
    const kept = (state: 'approved' | 'used', session_id: string | null) => <FactoryAskCards layout="rows" asks={[started]}
      onAnswer={vi.fn(async () => {})} onOpenTerminal={vi.fn()}
      recoveries={[{ record: { ...record, state, session_id }, held: null, refresh: vi.fn() }]} />;
    const { rerender } = render(kept('used', 'answer-1'));
    expect(screen.queryByRole('region', { name: /needs? you/ })).toBeNull();
    /* Claimed: the go named its agent's session, which desktop main then confirms. */
    rerender(kept('approved', 'answer-1'));
    expect(screen.queryByRole('region', { name: /needs? you/ })).toBeNull();
    rerender(kept('approved', null));
    expect(screen.getByRole('region', { name: '1 needs you' })).toBeVisible();
  });

  it('shows nothing when no ask is open', () => {
    render(rows([command('answered', 'touch done.txt', { state: 'answered', decision: 'deny' })]));
    expect(screen.queryByRole('region', { name: /needs? you/ })).toBeNull();
    expect(screen.queryByText(/touch done\.txt/)).toBeNull();
  });

  it.each(CHORD_PLATFORMS)("gives a permission's row Deny and Allow once, which $hint on the row presses on $name", async platform => {
    runOn(platform);
    const onAnswer = vi.fn(async () => {});
    render(rows([command('own', 'touch probe.txt')], onAnswer));
    const row = askRow(/touch probe\.txt/);
    /* Off the agent page, a Claude Code permission's ⋯ offers its Terminal too. */
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Deny', 'Allow once' + platform.hint, '']);
    expect(within(row).getByRole('button', { name: /Allow once/ })).toHaveAttribute('aria-keyshortcuts', platform.aria);
    /* Hover shows the whole command the row may cut, in the app's own hint
       beside the line, and no native title, which macOS may draw at the
       window's corner. */
    const line = row.querySelector<HTMLElement>('.factory-ask-row__text')!;
    expect(line).not.toHaveAttribute('title');
    await userEvent.hover(line);
    const hint = await screen.findByText(line.textContent!);
    expect(hint.textContent).toContain('touch probe.txt');
    expect(hint.closest('[data-side]')).not.toBeNull();
    await userEvent.unhover(line);
    fireEvent.keyDown(row, { key: 'Enter' });
    fireEvent.keyDown(row, { key: 'Enter', ...platform.otherChord });
    expect(onAnswer).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(row, { key: 'Enter', ...platform.chord }); });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('own', { decision: 'allow_once' });
  });
});

describe("one agent's several permission asks", () => {
  const SKILLS = '/Users/x/.claude/skills/';
  /* A Claude Code agent's Read prompt, as its PermissionRequest hook opens it. */
  const read = (id: string, path: string, fields: Partial<FactoryAsk> = {}) => ask(id, {
    harness: 'claude_code', source: 'hook', session_id: 'plan-1', summary: 'Read',
    grant: { type: 'other', tool_name: 'Read', command: null, paths: [path], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] },
    ...fields,
  });
  const alpha = read('alpha', SKILLS + 'alpha/SKILL.md', { opened_at: minutesAgo(3), opened_seq: 4 });
  const beta = read('beta', SKILLS + 'beta/SKILL.md', { opened_at: minutesAgo(2), opened_seq: 5 });

  it('answers each of two from its own row, in either order', async () => {
    for (const [name, id] of [[/beta\/ ?SKILL\.md/, 'beta'], [/alpha\/ ?SKILL\.md/, 'alpha']] as const) {
      const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
      const view = render(rows([alpha, beta], onAnswer));
      for (const row of [askRow(/alpha\/ ?SKILL\.md/), askRow(/beta\/ ?SKILL\.md/)]) {
        expect(within(row).getByRole('button', { name: /Allow once/ })).toBeEnabled();
        expect(within(row).getByRole('button', { name: 'Deny' })).toBeEnabled();
      }
      expect(screen.queryByText(/earlier ask first/)).toBeNull();
      await userEvent.click(within(askRow(name)).getByRole('button', { name: /Allow once/ }));
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith(id, { decision: 'allow_once' });
      view.unmount();
    }
  });

  it('keeps in view the end of each path that tells the two rows apart', async () => {
    render(rows([alpha, beta]));
    const lines = [askRow(/beta\/ ?SKILL\.md/), askRow(/alpha\/ ?SKILL\.md/)].map(row => row.querySelector<HTMLElement>('.factory-ask-row__text')!);
    expect(lines.map(line => line.textContent)).toEqual([`Use Read on ${SKILLS}beta/SKILL.md?`, `Use Read on ${SKILLS}alpha/SKILL.md?`]);
    expect(lines.map(line => line.querySelector('.factory-ask-path__head')?.textContent)).toEqual([SKILLS, SKILLS]);
    expect(lines.map(line => line.querySelector('.factory-ask-path__tail')?.textContent)).toEqual(['beta/SKILL.md', 'alpha/SKILL.md']);
    /* The hover and Details hold the whole path. */
    await userEvent.hover(lines[0]);
    await waitFor(() => expect(Array.from(document.querySelectorAll('[data-side]'), hint => hint.textContent)).toContain(lines[0].textContent));
    await userEvent.unhover(lines[0]);
    const details = await openDetails(/beta\/ ?SKILL\.md/);
    expect(details.getAllByText(SKILLS + 'beta/SKILL.md')[0]).toBeVisible();
  });

  /* Claude Code's Write and Edit name their file in a file_write grant, whose
     line has its own words, "Write to", where a Read's says "Use Read on". */
  it.each(['Write', 'Edit'])('keeps in view the end of each path on two %s rows too', tool => {
    const write = (id: string, minutes: number) => read(id, `${SKILLS}${id}/SKILL.md`, {
      summary: tool, opened_at: minutesAgo(minutes), grant: { ...alpha.grant!, type: 'file_write', tool_name: tool, paths: [`${SKILLS}${id}/SKILL.md`] } });
    render(rows([write('alpha', 3), write('beta', 2)]));
    const lines = Array.from(document.querySelectorAll<HTMLElement>('.factory-ask-row__text'));
    expect(lines.map(line => line.textContent)).toEqual([`Write to ${SKILLS}beta/SKILL.md?`, `Write to ${SKILLS}alpha/SKILL.md?`]);
    expect(lines.map(line => [line.querySelector('.factory-ask-path__head')?.textContent, line.querySelector('.factory-ask-path__tail')?.textContent]))
      .toEqual([[SKILLS, 'beta/SKILL.md'], [SKILLS, 'alpha/SKILL.md']]);
  });

  /* Chromium names an element from a line laid out in parts with a space at
     each part, "Use Read on /Users/x/.claude/skills/ alpha/SKILL.md ?"
     (measured in headless Chromium), where the line in one piece named it
     "…/skills/alpha/SKILL.md?". happy-dom lays nothing out, so this pins
     what carries the name: the line's words in one run, in an element nobody
     sees or hears, and never the line that draws the path. */
  it.each<[string, () => FactoryAsk[], string, string]>([
    ['a Read', () => [alpha, beta], 'alpha', `Use Read on ${SKILLS}alpha/SKILL.md?`],
    ['a Write', () => [read('write', SKILLS + 'alpha/SKILL.md', { summary: 'Write', grant: { ...alpha.grant!, type: 'file_write', tool_name: 'Write' } }), beta],
      'write', `Write to ${SKILLS}alpha/SKILL.md?`],
    ['a bare file name', () => [read('bare', 'README.md')], 'bare', 'Use Read on README.md?'],
    ['a Windows path', () => [read('win', 'C:\\skills\\alpha\\SKILL.md'), read('win2', 'C:\\skills\\beta\\SKILL.md')], 'win', 'Use Read on C:\\skills\\alpha\\SKILL.md?'],
    ["a twin's held", () => [alpha, read('twin', SKILLS + 'alpha/SKILL.md', { opened_at: minutesAgo(1), opened_seq: 6, queue_blocked: true, queue_blocked_by: 'alpha' })],
      'twin', `Use Read on ${SKILLS}alpha/SKILL.md?`],
  ])("names %s row and its Details by the line's words in one run", (_, asks, id, words) => {
    render(rows(asks()));
    const row = document.querySelector<HTMLElement>(`.factory-ask-row[data-factory-ask="${id}"]`)!;
    const line = row.querySelector<HTMLElement>('.factory-ask-row__text')!;
    /* The line draws the path in parts, and its own words, which the hover shows, are the same run. */
    expect(line.querySelector('.factory-ask-path__tail')).not.toBeNull();
    expect(line.textContent).toBe(words);
    /* Details is in the row's ⋯, which the same words name. */
    const more = within(row).getByRole('button', { name: /^More actions / });
    expect(namedBy(more)[0]).toBe(more);
    for (const parts of [namedBy(row), namedBy(more).slice(1)]) {
      expect(parts.map(part => part.textContent).join(' ')).toBe('Permission ' + words);
      expect(parts.filter(part => part.querySelector('.factory-ask-path') || part.contains(line))).toEqual([]);
    }
    /* The words are no content of the row: only the names read them, so a screen reader meets the path once. */
    const label = namedBy(row).at(-1)!;
    expect(label.hidden).toBe(true);
    expect(label.textContent).toBe(words);
    expect(Array.from(row.querySelectorAll('*')).filter(element => !element.closest('[hidden]') && element.textContent === words)).toEqual([line]);
  });

  it('names a row whose line is one piece by the line itself', () => {
    render(rows([command('own', 'touch own.txt'), read('two', SKILLS + 'alpha/SKILL.md', { grant: { ...alpha.grant!, paths: [SKILLS + 'alpha/SKILL.md', SKILLS + 'beta/SKILL.md'] } })]));
    for (const row of screen.getAllByRole('group').filter(group => group.classList.contains('factory-ask-row'))) {
      expect(namedBy(row).at(-1)).toBe(row.querySelector('.factory-ask-row__text'));
      expect(row.querySelector('[hidden][id$="-label"]')).toBeNull();
    }
  });

  /* The lone part draws both sides of the code's box (ask-cards.css). */
  it('draws a bare file name as a tail alone, with no head', () => {
    render(rows([read('bare', 'README.md')]));
    const path = askRow(/README\.md/).querySelector('.factory-ask-path')!;
    expect(Array.from(path.children, part => [part.className, part.textContent])).toEqual([['factory-ask-path__tail', 'README.md']]);
  });

  it("reads only the same agent's other open asks to place the cut", () => {
    const tail = () => askRow(/alpha\/? ?SKILL\.md/).querySelector('.factory-ask-path__tail')?.textContent;
    const view = render(rows([alpha, { ...beta, session_id: 'build-1' }, { ...beta, ask_id: 'closed', state: 'answered', decision: 'deny' }]));
    expect(tail()).toBe('SKILL.md');
    view.rerender(rows([alpha, beta]));
    expect(tail()).toBe('alpha/SKILL.md');
  });

  it('puts a held row right after the row that holds it, and every other row newest first', async () => {
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => { throw new Error('offline'); });
    const line = (name: string) => `Use Read on /repo/${name}.md?`;
    const at = (id: string, minutes: number, fields: Partial<FactoryAsk> = {}) => read(id, `/repo/${id}.md`, { opened_at: minutesAgo(minutes), ...fields });
    const behind = (holder: string) => ({ queue_blocked: true, queue_blocked_by: holder });
    const oldest = at('oldest', 9);
    const holder = at('holder', 7);
    const middle = at('middle', 5);
    const held = at('held', 3, behind('holder'));
    const behindHeld = at('behind-held', 2, behind('held'));
    const newest = at('newest', 1);
    const view = render(rows([oldest, holder, middle, held, behindHeld, newest], onAnswer));
    expect(order()).toEqual(['newest', 'middle', 'holder', 'held', 'behind-held', 'oldest'].map(line));
    /* Three rows held behind one follow it oldest first, the order their
       answers go in, while the rows around them stay newest first. */
    const second = at('second', 6, behind('holder'));
    const third = at('third', 4, behind('holder'));
    view.rerender(rows([oldest, holder, second, middle, third, held, newest], onAnswer));
    expect(order()).toEqual(['newest', 'middle', 'holder', 'second', 'third', 'held', 'oldest'].map(line));
    /* Two opened in the same second go by the sidecar's opening sequence. */
    const sameSecond = (id: string, seq: number) => at(id, 3, { ...behind('holder'), opened_at: held.opened_at, opened_seq: seq });
    view.rerender(rows([oldest, holder, sameSecond('later', 12), sameSecond('sooner', 11), newest], onAnswer));
    expect(order()).toEqual(['newest', 'holder', 'sooner', 'later', 'oldest'].map(line));
    /* With no holder in the list, a held row keeps its own place. */
    view.rerender(rows([oldest, middle, held, newest], onAnswer));
    expect(order()).toEqual(['newest', 'held', 'middle', 'oldest'].map(line));
    /* So does one that a sidecar from before queue_blocked_by marks held. */
    view.rerender(rows([oldest, holder, middle, { ...held, queue_blocked_by: undefined }, newest], onAnswer));
    expect(order()).toEqual(['newest', 'held', 'middle', 'holder', 'oldest'].map(line));
    /* The notification's ask stays first, held or not. */
    view.rerender(rows([oldest, holder, middle, held, newest], onAnswer, held));
    expect(order()).toEqual(['held', 'newest', 'middle', 'holder', 'oldest'].map(line));
    view.rerender(rows([oldest, holder, middle, held, newest], onAnswer, holder));
    expect(order()).toEqual(['holder', 'held', 'newest', 'middle', 'oldest'].map(line));
    /* An error stays first. */
    view.rerender(rows([oldest, holder, middle, held, newest], onAnswer));
    await userEvent.click(within(askRow(/oldest\.md/)).getByRole('button', { name: /Allow once/ }));
    await waitFor(() => expect(order()).toEqual(['Cowork could not send your answer.', ...['newest', 'middle', 'holder', 'held'].map(line)]));
  });

  /* A Start that waits for its saved go keeps its answered ask as a row. The
     sidecar's next snapshot names no holder that has closed, so until it
     comes the held row keeps its own place and links to no row. */
  it('gives a held row no link to a holder that is listed but answered, and no place after it', () => {
    const ids = () => screen.getAllByRole('group').filter(group => group.classList.contains('factory-ask-row')).map(group => group.getAttribute('data-factory-ask'));
    const started = handoff({ state: 'answered', decision: 'start', opened_at: minutesAgo(7) });
    const record = { work_item_id: 'wi_1', ask_id: 'handoff', opened_seq: 7, original_opening: false, work_kind: 'small_fix',
      flow_agent: 'answer', pick: { model: null, effort: null, ultracode: false }, start_line: 'Answer work item 1.', state: 'approved', session_id: null } as const;
    const middle = read('middle', '/repo/middle.md', { session_id: 's1', opened_at: minutesAgo(5) });
    const held = read('held', '/repo/held.md', { session_id: 's1', opened_at: minutesAgo(1), queue_blocked: true, queue_blocked_by: 'handoff' });
    const list = (holder: FactoryAsk) => <FactoryAskCards layout="rows" asks={[holder, middle, held]} onAnswer={vi.fn(async () => {})} onOpenTerminal={vi.fn()}
      recoveries={[{ record, held: null, refresh: vi.fn() }]} />;
    const view = render(list(started));
    expect(ids()).toEqual(['held', 'middle', 'handoff']);
    const line = document.querySelector<HTMLElement>('[data-factory-ask="held"] .factory-ask-row__held')!;
    expect(line).toHaveTextContent(/earlier ask first\.$/);
    expect(within(line).queryByRole('button')).toBeNull();
    /* The same holder, open: the row follows it and links to it. */
    view.rerender(list(handoff({ opened_at: minutesAgo(7) })));
    expect(ids()).toEqual(['middle', 'handoff', 'held']);
    expect(within(document.querySelector<HTMLElement>('[data-factory-ask="held"] .factory-ask-row__held')!).getByRole('button')).toBeVisible();
  });

  /* Before the held line had a line of its own, it showed beside the row's
     buttons, and why Auto held the start showed under the row. Both still
     show, the held line first. */
  it("says under a held hand-off's row both that it waits and why Auto held its start", () => {
    const older = command('older', 'touch older.txt', { opened_at: minutesAgo(9) });
    const proposal = { ...handoff().proposal!, work_kind: 'feature' as const };
    render(rows([older, handoff({ proposal, auto_start_hold: 'kind_own_login', queue_blocked: true, queue_blocked_by: 'older' })]));
    const supplement = document.querySelector<HTMLElement>('[data-factory-ask="handoff"] .factory-ask-row__supplement')!;
    expect(Array.from(supplement.children, part => part.tagName)).toEqual(['P', 'P']);
    const [heldLine, autoHold] = Array.from(supplement.children);
    expect(heldLine).toHaveClass('factory-ask-row__held');
    expect(heldLine).toHaveTextContent(/earlier ask first\.$/);
    expect(autoHold).toHaveTextContent(/^Auto waits to start /);
  });

  it("says on a line of its own that a held row waits, with a link to the ask the sidecar names", async () => {
    const other = read('other', '/repo/notes.md', { opened_at: minutesAgo(9), opened_seq: 2 });
    const twin = read('twin', SKILLS + 'alpha/SKILL.md', { opened_at: minutesAgo(1), opened_seq: 6, queue_blocked: true, queue_blocked_by: 'alpha' });
    const row = () => document.querySelector<HTMLElement>('[data-factory-ask="twin"]')!;
    const EARLIER = 'Answer Build’s earlier ask first.';
    const view = render(rows([other, alpha, twin]));
    const own = row().querySelector<HTMLElement>('.factory-ask-row__held')!;
    expect(own.textContent).toBe(EARLIER);
    /* The row's full-width line under its buttons, not the note beside them. */
    expect(own.parentElement).toHaveClass('factory-ask-row__supplement');
    expect(row().querySelector('.factory-ask-row__note')).toBeNull();
    for (const name of [/Allow once/, 'Deny']) {
      const button = within(row()).getByRole('button', { name });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(EARLIER);
    }
    await userEvent.click(within(own).getByRole('button', { name: EARLIER }));
    expect(document.querySelector('[data-factory-ask="alpha"]')).toHaveFocus();
    /* Where the list doesn't show the holder, the line has no link. */
    view.rerender(rows([other, twin]));
    expect(row().querySelector('.factory-ask-row__held')).toHaveTextContent(EARLIER);
    expect(screen.queryByRole('button', { name: EARLIER })).toBeNull();
  });

  /* askAnswerMatrix.test.tsx holds the same states on a card. */
  it.each<[string, Partial<FactoryAsk>]>([
    ['sent', { sent_at: minutesAgo(1) }],
    ['answered', { state: 'answered', decision: 'allow_once', answered_at: minutesAgo(1), answered_in: 'inbox' }],
    ['withdrawn', { state: 'withdrawn', withdrawal_reason: 'Agent ended' }],
    ['expired', { state: 'expired', expires_at: minutesAgo(1) }],
  ])('offers no Deny or Allow once on a row whose ask is %s, beside one that waits', (_, fields) => {
    render(rows([{ ...alpha, ...fields }, beta]));
    const live = screen.getAllByRole('button', { name: /^(Deny|Allow once)/ }).filter(button => !(button as HTMLButtonElement).disabled);
    expect(live.map(button => button.closest('[data-factory-ask]')?.getAttribute('data-factory-ask'))).toEqual(['beta', 'beta']);
  });
});

describe("a row's Details", () => {
  it("draws the hand-off's TLDR line on the row, and the whole hand-off as Markdown in Details", async () => {
    render(rows([handoff()]));
    /* The accessible name adds a space after inline code that the text doesn't have. */
    const row = askRow(/The parser keeps line breaks in summary ?\.$/);
    expect(row.querySelector('.factory-ask-row__text code')).toHaveTextContent(/^summary$/);
    expect(within(row).getByRole('button', { name: /^Start/ })).toBeVisible();
    const details = await openDetails(/The parser keeps line breaks/);
    expect(details.getByRole('heading', { name: 'Start Answer?' })).toBeVisible();
    expect(details.getByRole('tab', { name: 'Hand-off' })).toHaveAttribute('aria-selected', 'true');
    expect(details.getByRole('heading', { name: 'What changed' })).toBeVisible();
    expect(details.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Parser keeps line breaks', 'Tests pass']);
    expect(details.getByText('Parser').tagName).toBe('STRONG');
    expect(details.getByText('line breaks', { selector: 'code' })).toBeVisible();
    expect(screen.getByRole('dialog').textContent).not.toContain('**');
  });

  it('moves between its tabs by click and arrow keys, keeps its tab and picks when it closes, and closes with × and Esc', async () => {
    const user = userEvent.setup();
    render(rows([handoff()]));
    const details = await openDetails();
    const text = details.getByRole('tab', { name: 'Hand-off' });
    const before = details.getByRole('tab', { name: 'Before Answer starts' });
    /* One tab stop, and no panel named: both tabs share the content under them. */
    expect([text.tabIndex, before.tabIndex]).toEqual([0, -1]);
    for (const tab of [text, before]) {
      expect(tab).not.toHaveAttribute('aria-controls');
      /* The same view pill as every other row of views. */
      expect(tab).toHaveClass('h-[26px]', 'px-2.5', 'rounded-[7px]');
    }
    text.focus();
    await user.keyboard('{ArrowRight}');
    expect(before).toHaveAttribute('aria-selected', 'true');
    expect(before).toHaveFocus();
    expect(details.getByRole('textbox', { name: 'Start line' })).toBeVisible();
    expect(details.queryByRole('heading', { name: 'What changed' })).toBeNull();
    await user.keyboard('{ArrowLeft}');
    expect(text).toHaveAttribute('aria-selected', 'true');
    checksTab();
    const line = details.getByRole('textbox', { name: 'Start line' });
    await user.type(line, ' Then stop.');
    await closeDetails();
    expect(screen.queryByRole('textbox', { name: 'Start line' })).toBeNull();
    const again = await openDetails();
    expect(again.getByRole('tab', { name: 'Before Answer starts' })).toHaveAttribute('aria-selected', 'true');
    expect(again.getByRole('textbox', { name: 'Start line' })).toHaveValue('Answer work item 1. Then stop.');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it("puts the hand-off's actions at its foot: who runs on the picks, Not now and Start", async () => {
    const onAnswer = vi.fn(async () => {});
    render(rows([handoff()], onAnswer));
    const details = await openDetails();
    const foot = screen.getByRole('dialog').querySelector<HTMLElement>('.factory-ask-details__actions')!;
    expect(within(foot).getByText('Answer runs on')).toBeVisible();
    const notNow = within(foot).getByRole('button', { name: 'Not now' });
    const start = within(foot).getByRole('button', { name: 'Start' });
    expect([...foot.querySelectorAll('button')].slice(-2)).toEqual([notNow, start]);
    await waitFor(() => expect(notNow).toBeEnabled());
    await userEvent.click(notNow);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('handoff', { decision: 'not_now', opened_seq: 7, memory_level: null });
    expect(details.getByRole('tab', { name: 'Hand-off' })).toBeVisible();
  });

  it('says "Start is off" on the row while a check refuses, counts the refusal on the Before tab, and puts its fix at the foot', async () => {
    project.mockResolvedValue({ resources: [{ id: 'remote', kind: 'repository', local_path: null }] });
    const refused = handoff({ proposal: { ...handoff().proposal!, repositories: [{ resource_id: 'remote' }] } });
    render(rows([refused]));
    const row = askRow(/The parser keeps line breaks/);
    expect(await within(row).findByText('Start is off')).toBeVisible();
    expect(within(row).queryByRole('button', { name: /^Start/ })).toBeNull();
    const details = await openDetails();
    const before = details.getByRole('tab', { name: /^Before Answer starts/ });
    expect(within(before).getByText('1 refused')).toBeVisible();
    const foot = screen.getByRole('dialog').querySelector<HTMLElement>('.factory-ask-details__actions')!;
    const start = within(foot).getByRole('button', { name: 'Start' });
    expect(start).toBeDisabled();
    /* The foot holds two groups, the picks and then the buttons, so the buttons wrap
       together to the right and Start ends the foot's last line (WI-HandOff-FixRow). */
    const [picks, buttons] = [...foot.children];
    expect(foot.children).toHaveLength(2);
    expect(picks).toHaveClass('factory-start__agent-picks');
    expect(picks).toHaveTextContent(/^Answer runs on/);
    expect(buttons).toHaveClass('factory-ask-details__buttons');
    expect([...buttons.children].map(button => button.textContent)).toEqual(['Project settings', expect.stringMatching(/^Start/), '']);
    /* Not now is in ⋯, after Start. */
    expect(buttons.lastElementChild?.previousElementSibling).toBe(start);
    await userEvent.click(within(foot).getByRole('button', { name: 'Project settings' }));
    expect(openSettings).toHaveBeenCalledExactlyOnceWith('p1');
    checksTab();
    /* The refusal shows once, in the Before tab, with its fix only at the foot. */
    const card = details.getByRole('note');
    expect(card).toHaveTextContent(/Clone this project’s repository/);
    expect(within(card).queryByRole('button', { name: 'Project settings' })).toBeNull();
  });
});

describe('the notes above the Details panel', () => {
  const notes = () => screen.getByRole('dialog').querySelector<HTMLElement>('.factory-ask-details__notes')!;

  it('holds why Auto held the start, and nothing without a note', async () => {
    const proposal = { ...handoff().proposal!, work_kind: 'feature' as const };
    const view = render(rows([handoff({ proposal })]));
    await openDetails();
    expect(notes()).toBeEmptyDOMElement();
    view.rerender(rows([handoff({ proposal, auto_start_hold: 'kind_own_login' })]));
    expect(notes().querySelector('p')).not.toBeNull();
    expect(notes().nextElementSibling).toHaveClass('factory-ask-details__start');
  });

  it("holds a kept Start's failure", async () => {
    const onAnswer = vi.fn(async () => ({ ok: false, refusal: { code: 'go_unanswered' } }) as const);
    const kept = (ask: FactoryAsk) =>
      <FactoryAskCards layout="rows" retainStarts asks={[ask]} onAnswer={onAnswer} onOpenTerminal={vi.fn()} />;
    const view = render(kept(handoff()));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Start/ })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: /^Start/ }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    view.rerender(kept(handoff({ state: 'answered', decision: 'start' })));
    await openDetails(/^Error/);
    expect(notes().querySelector('.factory-launch-checks__card')).not.toBeNull();
  });
});

/* The Inbox list draws a hand-off as a card. One that proposes its next
   agent asks its summary's one line alone, so a summary of any length leaves
   the Start box right under the question. A Hand-off fold under the Start
   box holds the rest of the summary, without the line the question says,
   and starts open, as the boards draw a next-agent card's summary. The
   row's Details holds the whole summary (a row's Details, above). */
/* A Send back's redo that waits on the user, as after a launch check held
   the window's start, says what it is: the draft or work is sent back, and
   its Start starts the agent again. */
describe("a Send back's redo", () => {
  const redo = (flowAgent: 'start_work' | 'answer') => handoff({
    handoff: { kind: 'next', flow_agent: flowAgent, report_written: true, redo_of: 'sign-1', sent_back: 'waits' },
    proposal: { ...handoff().proposal!, flow_agent: flowAgent, start_line: 'Revise work item 1.' },
  });

  it.each([
    ['start_work', "Plan’s draft is sent back", 'Start Plan again'],
    ['answer', "Answer’s work is sent back", 'Start Answer again'],
  ] as const)("names %s's redo by what was sent back, with its Start in the redo's words", (flowAgent, head, start) => {
    const view = render(rows([redo(flowAgent)]));
    expect(screen.getByRole('button', { name: new RegExp('^' + start) })).toBeInTheDocument();
    /* The row's narrow kind column says "Sent back"; the card says it whole. */
    expect(screen.getAllByRole('group').find(group => group.classList.contains('factory-ask-row'))!
      .querySelector('.factory-ask-row__kind')!.textContent).toBe('Sent back');
    expect(screen.queryByText(/Start (Plan|Answer)\?/)).toBeNull();
    view.unmount();
    render(<FactoryAskCards asks={[redo(flowAgent)]} onAnswer={vi.fn(async () => {})} onOpenTerminal={vi.fn()} />);
    expect(screen.getByRole('article').textContent).toContain(head);
  });

  /* WI-SentBack-Strip: the row says in Cowork's words that the agent starts
     again on the user's note, never the hand-off's summary or a page id, and
     shows no state while its Start waits, though the sign-off it answered
     closed. The note reads as the user typed it, trimmed. */
  const SUMMARY = 'Build fixed the timeout (pg_075d1c2e) and wrote the report.';
  const keptRedo = (note: string | null, fields: Partial<FactoryAsk> = {}) => handoff({
    summary: SUMMARY,
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true, redo_of: 'sign-1', sent_back: 'waits', note },
    proposal: { ...handoff().proposal!, flow_agent: 'build', start_line: 'Revise work item 1.' },
    ...fields,
  });
  const redoRow = () => screen.getAllByRole('group').find(group => group.classList.contains('factory-ask-row'))!;

  /* Closed, it stays a row while its saved go waits, as a launch check holds it. */
  const savedGo = { work_item_id: 'wi_1', ask_id: 'handoff', opened_seq: 7, original_opening: false, work_kind: 'small_fix',
    flow_agent: 'build', pick: { model: null, effort: null, ultracode: false }, start_line: 'Revise work item 1.',
    state: 'approved', session_id: null } as const;

  it.each([
    ['open', {}],
    ['kept while its saved go waits, after its sign-off closed', { state: 'answered', decision: 'start' }],
  ] as const)("reads in Cowork's words from the note, with no summary, page id or state, %s", (_, fields) => {
    render(<FactoryAskCards layout="rows" asks={[keptRedo('  Make the row write safe to repeat.  ', fields)]}
      onAnswer={vi.fn(async () => {})} onOpenTerminal={vi.fn()} recoveries={[{ record: savedGo, held: null, refresh: vi.fn() }]} />);
    const row = redoRow();
    expect(row.querySelector('.factory-ask-row__text')!.textContent).toBe('Build starts again on your note: “Make the row write safe to repeat.”');
    expect(row).toHaveAccessibleName('Sent back Build starts again on your note: “Make the row write safe to repeat.”');
    expect(row).not.toHaveTextContent(/pg_|fixed the timeout/);
    expect(row).not.toHaveTextContent('Answered');
    expect(row.querySelector('.factory-ask-row__state')).toBeNull();
    /* The send-back glyph, and the kind in the waiting color (ask-cards.css keys it on data-sent-back). */
    expect(row).toHaveAttribute('data-sent-back');
    expect(row.querySelector('.factory-ask-row__icon')).toHaveClass('lucide-undo-2');
    expect(within(row).getByRole('button', { name: /^Start Build again/ })).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
    expect(within(row).getByRole('button', { name: /^Details / })).toBeInTheDocument();
  });

  it('reads "starts again on the same picks" with no note', () => {
    render(rows([keptRedo(null)]));
    expect(redoRow().querySelector('.factory-ask-row__text')!.textContent).toBe('Build starts again on the same picks.');
  });

  it("keeps the summary's line and icon for a next agent that wasn't sent back", () => {
    render(rows([handoff({ summary: SUMMARY })]));
    const row = redoRow();
    expect(row).not.toHaveAttribute('data-sent-back');
    expect(row.querySelector('.factory-ask-row__text')!.textContent).toContain('fixed the timeout');
    expect(row.querySelector('.factory-ask-row__icon')).not.toHaveClass('lucide-undo-2');
  });
});

describe('a kept Start whose agent started before its tab row', () => {
  it('leaves once that agent opens, so no answered row keeps a live Start', async () => {
    let show: ((agent: { sessionId: string }) => void) | undefined;
    host.onOpened.mockImplementation(listener => { show = listener; return () => {}; });
    const onAnswer = vi.fn(async () => ({ ok: false, refusal: { code: 'row_pending', sessionId: 's-new' } }) as const);
    const kept = (asks: FactoryAsk[]) =>
      <FactoryAskCards layout="rows" retainStarts asks={asks} onAnswer={onAnswer} onOpenTerminal={vi.fn()} />;
    const view = render(kept([handoff()]));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Start/ })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: /^Start/ }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    /* The snapshot holds open asks only, so the answered ask leaves it. */
    view.rerender(kept([]));
    expect(screen.getAllByRole('group').filter(group => group.classList.contains('factory-ask-row'))).toHaveLength(1);
    expect(screen.getByRole('button', { name: /^Start/ })).toBeEnabled();
    await waitFor(() => expect(show).toBeDefined());
    act(() => show!({ sessionId: 'other' }));
    expect(screen.queryAllByRole('group').filter(group => group.classList.contains('factory-ask-row'))).toHaveLength(1);
    act(() => show!({ sessionId: 's-new' }));
    expect(screen.queryAllByRole('group').filter(group => group.classList.contains('factory-ask-row'))).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /^Start/ })).toBeNull();
    host.onOpened.mockReset().mockImplementation(() => () => {});
  });

  it("tells Auto's sender its kept Start's agent opened", async () => {
    let show: ((agent: { sessionId: string }) => void) | undefined;
    host.onOpened.mockImplementation(listener => { show = listener; return () => {}; });
    /* Auto's kept Start reads its saved go, which stays unanswered here. */
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const kept = handoff();
    const started = vi.fn();
    render(<FactoryAskCards layout="rows" retainStarts asks={[]} onAnswer={vi.fn(async () => {})} onOpenTerminal={vi.fn()}
      autoStarts={{ kept: new Map([[askProjectionKey(kept), { ask: kept, refusal: { code: 'row_pending', sessionId: 's-new' } }]]),
        answered: vi.fn(), started }} />);
    await waitFor(() => expect(show).toBeDefined());
    act(() => show!({ sessionId: 's-new' }));
    expect(started).toHaveBeenCalledExactlyOnceWith({ ...kept, state: 'answered' });
    vi.unstubAllGlobals();
    host.onOpened.mockReset().mockImplementation(() => () => {});
  });
});

describe("a next-agent hand-off's card", () => {
  const card = (fields: Partial<FactoryAsk>) => {
    render(<FactoryAskCards asks={[handoff(fields)]} onAnswer={vi.fn(async () => {})} onOpenTerminal={vi.fn()} />);
    return screen.getByRole('article');
  };
  const DRAFT = '# Add retry to the sync job\n\nThe sync job fails on the first `503`.\n\n## Acceptance\n\n- The job retries three times.';

  it.each([
    ['Plan hands off to Answer, named by its TLDR line', {}, 'Start Answer?', /^The parser keeps line breaks in summary\.$/, ['What changed', 'Tests pass']],
    ['Build hands off to Review, named by its heading', { summary: DRAFT, handoff: { kind: 'next', flow_agent: 'build', report_written: true },
      proposal: { ...handoff().proposal!, flow_agent: 'review', start_line: 'Review work item 1.' } },
    'Start Review?', /^Add retry to the sync job$/, ['The sync job fails', 'Acceptance', 'retries three times']],
  ] as const)('asks the one line alone when %s, and puts Start under it', async (_who, fields, next, line, rest) => {
    const article = card(fields as Partial<FactoryAsk>);
    expect([...article.querySelectorAll('h3')].map(heading => heading.textContent)).toEqual([next, expect.stringMatching(line)]);
    const question = article.querySelector<HTMLElement>('h3[id$="-summary"]')!;
    expect(question).toHaveTextContent(line);
    /* Start follows the question, and the rest of the summary shows only in the fold under Start. */
    const start = await within(article).findByRole('button', { name: /^Start/ });
    expect(question.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const box = article.querySelector<HTMLElement>('.factory-ask__summary')!;
    expect(box.closest('.factory-ask__fold')).not.toBeNull();
    expect(start.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const words of rest) expect(box).toHaveTextContent(words);
  });

  const fold = (article: HTMLElement, expanded: boolean) => within(article).getByRole('button', { name: 'Hand-off', expanded });
  const follows = (first: Node, second: Node) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

  /* No board folds a next-agent card's summary: R13-Launch and C-Details
     draw it open under the card's heading. */
  it('shows the summary in a fold under Start, open until the user closes it', async () => {
    const article = card({});
    const start = await within(article).findByRole('button', { name: /^Start/ });
    const toggle = fold(article, true);
    expect(follows(start, toggle)).toBe(true);
    expect(toggle).toHaveAttribute('aria-controls', article.querySelector<HTMLElement>('.factory-ask__summary')!.id);
    expect(article).toHaveTextContent('What changed');
    await userEvent.click(toggle);
    expect(fold(article, false)).toBe(toggle);
    expect(toggle).not.toHaveAttribute('aria-controls');
    expect(article.querySelector('.factory-ask__summary')).toBeNull();
    expect(article).not.toHaveTextContent('What changed');
  });

  it('shows the summary as Markdown in the box a sign-off card scrolls its text in, under Start', async () => {
    const article = card({});
    const start = await within(article).findByRole('button', { name: /^Start/ });
    const toggle = fold(article, true);
    const box = article.querySelector<HTMLElement>('.factory-ask__summary')!;
    expect(box).toHaveClass('factory-ask-details__text');
    expect(within(article).getByRole('region', { name: 'Hand-off' })).toBe(box);
    expect(toggle).toHaveAttribute('aria-controls', box.id);
    expect(follows(start, box)).toBe(true);
    /* The box sits under the Start box, not in the card's body, so the tray keeps its cap (ask-cards.css). */
    const body = article.querySelector<HTMLElement>('.code-decision-tray > .factory-ask__body')!;
    expect([...body.children].some(child => child.classList.contains('factory-ask__summary-frame'))).toBe(false);
    /* The summary as Markdown. Its TLDR line, which names it last, stays in it, as on a sign-off's card. */
    const text = within(box);
    expect(text.getByRole('heading', { name: 'What changed' })).toBeVisible();
    expect(text.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Parser keeps line breaks', 'Tests pass']);
    expect(text.getByText('Parser').tagName).toBe('STRONG');
    expect(text.getAllByText('line breaks').map(node => node.tagName)).toEqual(['CODE', 'STRONG']);
    expect(box).toHaveTextContent(/TLDR; The parser keeps line breaks in summary\.$/);
    expect(box).not.toHaveTextContent('**');
    /* Start stays in the card, still enabled, and the fold closes. */
    expect(within(article).getByRole('button', { name: /^Start/ })).toBe(start);
    await userEvent.click(toggle);
    expect(fold(article, false)).toBe(toggle);
    expect(article.querySelector('.factory-ask__summary')).toBeNull();
  });

  it('shows every character of the summary in the fold, raw HTML as written', async () => {
    const article = card({ summary: '# Add retry\n\nIt retries three times.\n\n<!-- Delete the old table first. -->' });
    await within(article).findByRole('button', { name: /^Start/ });
    expect(article.querySelector('.factory-ask__summary')).toHaveTextContent('<!-- Delete the old table first. -->');
  });

  /* The box is about 96 px tall in the window's smallest size, so a box
     that cuts the summary offers Details, which shows all of it. */
  it('offers Details under a fold whose box cuts the summary, which shows the whole summary', async () => {
    const article = card({});
    await within(article).findByRole('button', { name: /^Start/ });
    const box = within(article).getByRole('region', { name: 'Hand-off' });
    expect(within(article).queryByRole('button', { name: /^Details/ })).toBeNull();
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 96 });
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 400 });
    fireEvent.scroll(box);
    expect(box).toHaveClass('is-cut-end');
    /* Details is named after the card's question, so two cards' links read apart. */
    await userEvent.click(within(article).getByRole('button', { name: /^Details The parser keeps line breaks in summary/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('TLDR; The parser keeps line breaks in summary.');
    expect(within(dialog).queryByRole('button', { name: /^Start/ })).toBeNull();
    await closeDetails();
    expect(within(article).getByRole('button', { name: /^Start/ })).toBeVisible();
  });

  /* As a sign-off's card does under its question, the card says the line once. */
  it('leaves the line the question says out of the summary it opens', async () => {
    const article = card({ summary: DRAFT, handoff: { kind: 'next', flow_agent: 'build', report_written: true },
      proposal: { ...handoff().proposal!, flow_agent: 'review', start_line: 'Review work item 1.' } });
    await within(article).findByRole('button', { name: /^Start/ });
    const box = article.querySelector<HTMLElement>('.factory-ask__summary')!;
    const question = article.querySelector<HTMLElement>('h3[id$="-summary"]')!;
    expect(question).toHaveTextContent(/^Add retry to the sync job$/);
    expect(within(article).getAllByText('Add retry to the sync job')).toEqual([question]);
    expect(box.querySelector('.markdown-content')!.firstElementChild).toHaveTextContent(/^The sync job fails on the first 503\.$/);
    expect(within(box).getAllByRole('heading').map(heading => heading.textContent)).toEqual(['Acceptance']);
    expect(box).not.toHaveTextContent('#');
  });

  it.each([
    ['a one-line summary', 'The parser keeps line breaks.'],
    ['a one-line summary with a line end', 'The parser keeps line breaks.\n'],
  ])('draws no fold for %s', async (_what, summary) => {
    const article = card({ summary });
    await within(article).findByRole('button', { name: /^Start/ });
    expect(within(article).queryByRole('button', { name: 'Hand-off' })).toBeNull();
  });
});

/* Starting again on Anton meets Anton's refusal again, so the row names the
   refusal, as the Start box does, where any other failure asks for a Retry. */
describe("a kept Start's failure on its row", () => {
  it.each([
    [{ code: 'anton_too_old', problem: 'too_old', installed: '2.26.12.10.1rc4', required: '2.26.12.10.1rc5.dev0' },
      'Anton 2.26.12.10.1rc4 is too old for Factory', false],
    [{ code: 'go_refused', go: 'anton_git_source_unwritable' },
      'Anton can’t stage changes in a repository outside this Project. Open that repository as the Project folder, then try again.', false],
    [{ code: 'anton_port_name_not_supported', port: 'web-ui' },
      'Anton can’t pass the port web-ui to its cells. Rename it in Project settings, then try again.', false],
    [{ code: 'go_refused', go: 'anton_port_name_not_supported' },
      'Anton can’t pass a configured port to its cells. Rename the port in Project settings, then try again.', false],
    [{ code: 'go_refused', go: 'anton_start_failed' }, 'Answer didn’t start', true],
  ] as const)('shows %o as "%s", with Retry: %s', async (refusal, text, retry) => {
    const anton = handoff({ proposal: { ...handoff().proposal!, harness: 'anton', launch_mode: null } });
    const onAnswer = vi.fn(async () => ({ ok: false, refusal }) as const);
    const kept = (ask: FactoryAsk) =>
      <FactoryAskCards layout="rows" retainStarts asks={[ask]} onAnswer={onAnswer} onOpenTerminal={vi.fn()} />;
    const view = render(kept(anton));
    const row = () => within(document.querySelector<HTMLElement>('.factory-ask-row[data-factory-ask="handoff"]')!);
    await waitFor(() => expect(row().getByRole('button', { name: /^Start/ })).toBeEnabled());
    await userEvent.click(row().getByRole('button', { name: /^Start/ }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledOnce());
    /* The go closed the ask. */
    view.rerender(kept({ ...anton, state: 'answered', decision: 'start' }));
    expect(await row().findByText(text)).toBeVisible();
    expect(row().queryByRole('button', { name: 'Retry' }) !== null).toBe(retry);
    if (retry) expect(row().getByText('Anton couldn’t start. Try again.')).toBeVisible();
    expect(row().getByRole('button', { name: 'Details Error ' + text })).toBeVisible();
  });

  /* A reload empties the refusals the window kept: the row of the ask the
     sidecar reopened for Anton's refusal names it from the reason alone. */
  it.each([
    ['anton_too_old', 'The Anton in Cowork’s service can’t run Factory agents. Update it in Settings › Backend, then try again.'],
    ['anton_git_source_unwritable',
      'Anton can’t stage changes in a repository outside this Project. Open that repository as the Project folder, then try again.'],
    ['anton_port_name_not_supported',
      'Anton can’t pass a configured port to its cells. Rename the port in Project settings, then try again.'],
  ] as const)('names a reopened ask\'s %s after a reload, with no Retry', async (reason, text) => {
    forgetSpawnChecks();
    render(rows([handoff({
      opened_seq: 8, launch_failure_reason: reason, proposal: { ...handoff().proposal!, harness: 'anton', launch_mode: null },
    })]));
    const row = () => within(document.querySelector<HTMLElement>('.factory-ask-row[data-factory-ask="handoff"]')!);
    expect(await row().findByText(text)).toBeVisible();
    expect(row().queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(row().getByRole('button', { name: 'Details Error ' + text })).toBeVisible();
  });
});

describe("a row's chord", () => {
  it.each([
    [true, { metaKey: true }, true],
    [true, { ctrlKey: true }, false],
    [true, { metaKey: true, ctrlKey: true }, false],
    [false, { ctrlKey: true }, true],
    [false, { metaKey: true }, false],
    [false, { ctrlKey: true, shiftKey: true }, false],
    [false, { ctrlKey: true, altKey: true }, false],
    [false, { ctrlKey: true, repeat: true }, false],
  ])('takes Enter on macOS (%s) with %o: %s', (mac, keys, taken) => {
    const seen: boolean[] = [];
    /* A row's wrapper takes its keys, as AskRow's does. */
    render(<div role="presentation" data-testid="row" onKeyDown={event => { seen.push(isRowKey(event, mac)); }} />);
    fireEvent.keyDown(screen.getByTestId('row'), { key: 'Enter', ...keys });
    fireEvent.keyDown(screen.getByTestId('row'), { key: 'a', ...keys });
    expect(seen).toEqual([taken, false]);
  });
});

/* Plan's sign-off row in a work item that runs Build and Review, as the
   hand-off board draws it: the next stage's picks pill, Stop here, Send
   back to Plan and Start build ⌘↵, whose one click signs Plan off and starts Build. */
describe("a sign-off's row that says what it leads to", () => {
  /* The pick the sidecar says Build's ask would propose. */
  const NEXT_PICK: NextStagePick = { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false };
  const planSignOff = (then: Partial<SignOffThen> = {}) => ask('plan', {
    kind: 'sign_off', session_id: 'start-1', work_item_id: 'wi_1', opened_seq: 16, agent_name: 'Start work',
    summary: '# Add retry to the sync job\n\nThe sync job fails on the first `503`.',
    handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true,
      then: { next_agent: 'build', goes_on: null, send_back_to: 'start_work', next_pick: NEXT_PICK, ...then } },
  });
  const close = vi.fn<LifecycleActions['close']>();
  /* The rows as the work item's page lists them, with its Stop here
     failures, and the close the work item offers, if any. */
  const page = (asks: FactoryAsk[], onAnswer: FactoryAskCardsProps['onAnswer'] = vi.fn(async () => {}), offer: CloseHandoff | null = null) =>
    <InboxSnapshotProvider value={snapshot({ work_items: [workItem(1, { id: 'wi_1', work_kind: 'small_fix', close_handoff: offer })] })}>
      <WorkItemActionsProvider value={{ close }}>
        <FactoryAskCards layout="rows" asks={asks} onAnswer={onAnswer} onOpenTerminal={vi.fn()} stopHereFailures={{ work_item_id: 'wi_1' }} />
      </WorkItemActionsProvider>
    </InboxSnapshotProvider>;
  /* The close Stop here asks for at Plan's hand-off, and what its confirm covers. */
  const AT_HANDOFF: CloseHandoff = { session_id: 'start-1', sign_off_seq: 16, next_agent: 'build', handoff_seq: null };
  const CONFIRMED = { ask_id: 'plan', session_ids: ['start-1'] };
  const NOT_CLOSED = 'Plan is signed off, but the work item didn’t close. Close it from its page.';
  beforeEach(() => { close.mockReset().mockReturnValue(true); });
  afterEach(() => { vi.restoreAllMocks(); signOffStarts.forgetSignOffStarts(); forgetStopHereFailures(); });

  /* Off a Mac, a harness row's Sign in opens a tab in the Terminal panel,
     which a dialog left open would cover and keep the focus from. */
  it.each(['row', 'Details'])("closes Build's picks as a sign-in tab shows, from the %s, and gives no button the focus", async place => {
    const terminal = installShowSignInTab();
    try {
      render(page([planSignOff()]));
      if (place === 'Details') await openDetails();
      const scope = place === 'Details' ? await screen.findByRole('dialog') : askRow(/Add retry to the sync job$/);
      const pill = await within(scope).findByRole('button', { name: /’s picks: / });
      await userEvent.click(pill);
      await screen.findByRole('dialog', { name: 'Build’s picks' });
      const focused = vi.fn();
      document.addEventListener('focusin', focused);
      terminal.show();
      await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).toBeNull());
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
      document.removeEventListener('focusin', focused);
      expect(focused).not.toHaveBeenCalled();
    } finally {
      terminal.restore();
    }
  });

  /* The board's Button row: Send back to Plan, Build's picks joined to Start build,
     then ⋯ with Stop here. */
  it('lists Send back to Plan, the picks joined to Start build ⌘↵, then ⋯, on the row and in Details, and signs off and starts Build in one click', async () => {
    const request = vi.spyOn(signOffStarts, 'requestSignOffStart');
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    render(page([planSignOff()], onAnswer));
    const row = askRow(/Add retry to the sync job$/);
    const pill = await within(row).findByRole('button', { name: /’s picks: / });
    expect(pill).toHaveTextContent('Claude · Opus 5.5 · High');
    expect(pill).toHaveAccessibleName('Build’s picks: Claude · Opus 5.5 · High');
    const order = ['Send back to Plan', 'Claude · Opus 5.5 · High', 'Start buildCtrl+↵', ''];
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(order);
    const handOff = row.querySelector('.factory-ask__buttons')!;
    expect([...handOff.querySelector('.factory-ask__way-forward')!.children]).toEqual([pill, within(row).getByRole('button', { name: 'Start build' })]);
    const sendBack = within(row).getByRole('button', { name: 'Send back to Plan' });
    expect(sendBack).toHaveClass('subtle');
    expect(sendBack).toHaveAttribute('title', 'Plan starts a new run and revises this draft with your note.');
    expect((await openMore(row)).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Stop here', 'Details']);
    expect(within(row).queryByRole('button', { name: 'Review and sign off' })).toBeNull();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Details' }));
    const footer = (await screen.findByRole('dialog')).querySelector('.factory-ask-details__actions.factory-ask__buttons')!;
    expect(within(footer as HTMLElement).getAllByRole('button').map(button => button.textContent)).toEqual(order);
    /* A sign-off's foot holds no picks, so it keeps its own layout. */
    expect(footer.querySelector('.factory-ask-details__buttons, .factory-start__agent-picks')).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const primary = within(row).getByRole('button', { name: 'Start build' });
    expect(primary).toHaveClass('primary');
    expect(primary).toHaveAttribute('title', 'Sign off Plan and start Build');
    expect(primary).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
    await userEvent.click(primary);
    expect(request).toHaveBeenCalledExactlyOnceWith({ ask_id: 'plan', project_id: 'p1', work_item_id: 'wi_1', session_id: 'start-1',
      next_agent: 'build', pick: NEXT_PICK, shown: { checks: [], skills: null }, list: expect.any(String) });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan', { decision: 'sign_off', opened_seq: 16 });
    expect(request.mock.invocationCallOrder[0]).toBeLessThan(onAnswer.mock.invocationCallOrder[0]);
  });

  it("says under the row, in its Details and on the stage line that the User story changed while Plan worked", async () => {
    const REPLACES = 'The User story changed while Plan worked. Signing off replaces it with the plan, and that version stays in Versions.';
    const replacing = planSignOff({ replaces_edit: 4 });
    const view = render(page([replacing]));
    expect(within(askRow(/Add retry to the sync job$/)).getByRole('note')).toHaveTextContent(REPLACES);
    await pickMore('Details', askRow(/Add retry to the sync job$/));
    expect(within(await screen.findByRole('dialog')).getByRole('note')).toHaveTextContent(REPLACES);
    view.unmount();
    render(<FactoryAskCard ask={replacing} layout="line" onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />);
    expect(screen.getByRole('note')).toHaveTextContent(REPLACES);
  });

  it("sends nothing while the user's edit of the User story can't save, and Retry saves it, then signs off", async () => {
    vi.mocked(saveOpenPageEdit).mockResolvedValueOnce(false);
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    render(<InboxSnapshotProvider value={snapshot({ work_items: [workItem(1, { id: 'wi_1', work_kind: 'small_fix', notes_page_id: 'story-1' })] })}>
      <FactoryAskCards layout="rows" asks={[planSignOff()]} onAnswer={onAnswer} onOpenTerminal={vi.fn()} />
    </InboxSnapshotProvider>);
    await userEvent.click(within(askRow(/Add retry to the sync job$/)).getByRole('button', { name: 'Start build' }));
    const error = await screen.findByRole('group', { name: /^Error Your edit of the User story isn’t saved, so Cowork sent nothing\./ });
    expect(onAnswer).not.toHaveBeenCalled();
    await userEvent.click(within(error).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan', { decision: 'sign_off', opened_seq: 16 }));
    expect(vi.mocked(saveOpenPageEdit).mock.calls).toEqual([['story-1', { overNewer: true }], ['story-1', { overNewer: true }]]);
  });

  /* WI-SendBack-Plan: Send back opens its note in a popover under it, not
     Details, and the row keeps its buttons, Start build its primary. */
  it("opens Send back to Plan's note in a popover, focused, whose Run Plan again stays off until the note has words and sends it back", async () => {
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    render(page([planSignOff()], onAnswer));
    const row = askRow(/Add retry to the sync job$/);
    await userEvent.click(within(row).getByRole('button', { name: 'Send back to Plan' }));
    const popover = await screen.findByRole('dialog', { name: 'Note for Plan’s new run' });
    expect(popover).toHaveClass('factory-ask__send-back-popup');
    /* Its left edge meets Send back to Plan's, and it opens rightward over the pill and the page. */
    expect(popover).toHaveAttribute('data-align', 'start');
    expect(screen.getAllByRole('dialog')).toEqual([popover]);
    const note = within(popover).getByRole('textbox', { name: 'Note for Plan’s new run' });
    await waitFor(() => expect(note).toHaveFocus());
    expect(note).toHaveAttribute('placeholder', 'What should Plan change?');
    expect(note).toHaveAttribute('rows', '4');
    expect(within(popover).getAllByRole('button').map(button => button.textContent)).toEqual(['Open report', 'Run Plan again']);
    const send = within(popover).getByRole('button', { name: 'Run Plan again' });
    expect(send).toHaveClass('primary');
    expect(send).toBeDisabled();
    await userEvent.type(note, '   ');
    expect(send).toBeDisabled();
    /* The row keeps its buttons while the note is open, and Start build stays its primary. */
    expect(within(row).getByRole('button', { name: 'Start build' })).toHaveClass('primary');
    expect(within(row).getByRole('button', { name: 'Send back to Plan' })).toHaveAttribute('data-popup-open');
    await userEvent.clear(note);
    await userEvent.type(note, 'Name the audience.');
    expect(send).toBeEnabled();
    await userEvent.click(send);
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan', { decision: 'send_back', opened_seq: 16, note: 'Name the audience.' });
  });

  /* happy-dom lays nothing out, so the widths come from here: once the picks
     pill gives all of its room, the other buttons leave Send back to Plan's
     words exactly enough of a 372px `line`. */
  describe('in a row too narrow for Send back to Plan', () => {
    const [MAC, LINUX] = CHORD_PLATFORMS;
    /* The control that Start build joins is as wide as the key hint it shows makes it. */
    const forwardWidth = (forward: Element) => {
      if (forward.closest('[data-keys-out]')) return 394;
      return forward.querySelector('kbd')?.textContent === MAC.hint ? 420 : 440;
    };
    let line = 0;
    /* The words of the row that its width cuts. */
    let cut: string | null = null;
    beforeEach(() => {
      cut = null;
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => line);
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const width = this.matches('.factory-ask__way-forward') ? forwardWidth(this)
          : this.matches('.factory-ask__next-picks') ? 200 : this.matches('.factory-ask__send-back') ? 124 : this.matches('.btn.icon') ? 28 : 0;
        return new DOMRect(0, 0, width, 28);
      });
      vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
        return cut !== null && this.matches(cut) ? line + 1 : line;
      });
    });

    it.each(CHORD_PLATFORMS)('keeps Send back to Plan in the row where it has room, at the same width on $name', async platform => {
      runOn(platform);
      line = 372;
      render(page([planSignOff()]));
      const row = askRow(/Add retry to the sync job$/);
      await within(row).findByRole('button', { name: /’s picks: / });
      expect(within(row).getByRole('button', { name: 'Send back to Plan' })).toBeVisible();
      expect((await openMore(row)).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Stop here', 'Details']);
    });

    it.each(CHORD_PLATFORMS)('leaves out the key hint only off a Mac, and only while the row cuts a word, on $name', async platform => {
      runOn(platform);
      line = 400;
      const view = render(page([planSignOff()]));
      const buttons = () => askRow(/Add retry to the sync job$/).querySelector('.factory-ask__buttons');
      await within(askRow(/Add retry to the sync job$/)).findByRole('button', { name: /’s picks: / });
      expect(buttons()).not.toHaveAttribute('data-keys-out');
      cut = '.factory-ask__next-picks-text';
      view.rerender(page([planSignOff()]));
      if (platform === MAC) expect(buttons()).not.toHaveAttribute('data-keys-out');
      else expect(buttons()).toHaveAttribute('data-keys-out');
      expect(within(askRow(/Add retry to the sync job$/)).getByRole('button', { name: 'Start build' })).toHaveAttribute('aria-keyshortcuts', platform.aria);
      cut = null;
      view.rerender(page([planSignOff()]));
      expect(buttons()).not.toHaveAttribute('data-keys-out');
    });

    it.each(CHORD_PLATFORMS)('leaves out the key hint only off a Mac where the hint wraps the line around it, on $name', async platform => {
      runOn(platform);
      line = 400;
      /* The line is one row high with a Mac's hint, and two with a wider one. */
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
        const keys = this.querySelector<HTMLElement>('.factory-ask__buttons:not([data-keys-out]) kbd');
        return keys?.textContent === LINUX.hint ? 66 : 44;
      });
      render(page([planSignOff()]));
      const row = askRow(/Add retry to the sync job$/);
      await within(row).findByRole('button', { name: /’s picks: / });
      const buttons = row.querySelector('.factory-ask__buttons');
      if (platform === MAC) expect(buttons).not.toHaveAttribute('data-keys-out');
      else expect(buttons).toHaveAttribute('data-keys-out');
      expect(row.querySelector('kbd')).toHaveTextContent(platform.hint);
    });

    it.each(CHORD_PLATFORMS)('puts Send back to Plan first in ⋯ on $name, where it opens Details on its note, and there too', async platform => {
      runOn(platform);
      line = 371;
      const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
      render(page([planSignOff()], onAnswer));
      const row = askRow(/Add retry to the sync job$/);
      await within(row).findByRole('button', { name: /’s picks: / });
      await waitFor(() => expect(within(row).queryByRole('button', { name: 'Send back to Plan' })).toBeNull());
      expect((await openMore(row)).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Send back to Plan', 'Stop here', 'Details']);
      await userEvent.click(screen.getByRole('menuitem', { name: 'Send back to Plan' }));
      const details = await screen.findByRole('dialog');
      const note = within(details).getByRole('textbox', { name: 'Note for Plan’s new run' });
      await waitFor(() => expect(note).toHaveFocus());
      /* The popup's own row is as narrow, and its item says what the note needs. */
      const foot = details.querySelector<HTMLElement>('.factory-ask-details__actions')!;
      expect(within(foot).queryByRole('button', { name: /^(Send back|Run Plan again)/ })).toBeNull();
      const send = (await openMore(foot)).getByRole('menuitem', { name: /^Run Plan again/ });
      expect(send).toHaveAttribute('aria-disabled', 'true');
      expect(send).toHaveTextContent('Run Plan againWrite a note first.');
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
      await userEvent.type(note, 'Name the audience.');
      await pickMore('Run Plan again', foot);
      expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan', { decision: 'send_back', opened_seq: 16, note: 'Name the audience.' });
    });

    it('still names the ⋯ item Send back to Plan once the note box has been open, since it only opens the note', async () => {
      line = 371;
      render(page([planSignOff()]));
      const row = askRow(/Add retry to the sync job$/);
      await within(row).findByRole('button', { name: /’s picks: / });
      await pickMore('Send back to Plan', row);
      await waitFor(() => expect(screen.getByRole('textbox', { name: 'Note for Plan’s new run' })).toHaveFocus());
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect((await openMore(row)).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Send back to Plan', 'Stop here', 'Details']);
    });
  });

  it("closes Send back to Plan's popover on Escape and on a press outside, and keeps the note it held", async () => {
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    render(page([planSignOff()], onAnswer));
    const opener = within(askRow(/Add retry to the sync job$/)).getByRole('button', { name: 'Send back to Plan' });
    await userEvent.click(opener);
    const note = await screen.findByRole('textbox', { name: 'Note for Plan’s new run' });
    await waitFor(() => expect(note).toHaveFocus());
    await userEvent.type(note, 'Name the audience.');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Note for Plan’s new run' })).toBeNull());
    await userEvent.click(opener);
    expect(await screen.findByRole('textbox', { name: 'Note for Plan’s new run' })).toHaveValue('Name the audience.');
    await userEvent.click(document.body);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Note for Plan’s new run' })).toBeNull());
    await userEvent.click(opener);
    expect(await screen.findByRole('textbox', { name: 'Note for Plan’s new run' })).toHaveValue('Name the audience.');
    expect(onAnswer).not.toHaveBeenCalled();
  });

  /* Build's sign-off on the same work item, whose Send back runs Build again. */
  const buildSignOff = (fields: Partial<FactoryAsk> = {}) => ask('build', {
    kind: 'sign_off', session_id: 'build-1', work_item_id: 'wi_1', opened_seq: 21, agent_name: 'Build',
    summary: 'The retry wraps the sync call.\n\n- Three tries\n- One new test',
    handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true,
      then: { next_agent: 'review', goes_on: null, send_back_to: 'build', next_pick: NEXT_PICK } }, ...fields });
  const onOpenPage = vi.fn<NonNullable<FactoryAskCardsProps['onOpenPage']>>();
  /* A row's Send back popover, on a work item whose findings are on the page `findings`. */
  async function sendBackPopover(signOff: FactoryAsk, findings: string | null = null) {
    onOpenPage.mockReset();
    render(<InboxSnapshotProvider value={snapshot({ work_items: [workItem(1, { id: 'wi_1', work_kind: 'small_fix', findings_page_id: findings })] })}>
      <FactoryAskCards layout="rows" asks={[signOff]} onAnswer={vi.fn(async () => {})} onOpenTerminal={vi.fn()} onOpenPage={onOpenPage} />
    </InboxSnapshotProvider>);
    await userEvent.click(await screen.findByRole('button', { name: /^Send back to / }));
    return screen.findByRole('dialog', { name: /^Note for / });
  }

  it("shows what goes back over the note, under the signed-off agent's name and the time it came, and says what the run keeps", async () => {
    const signOff = buildSignOff();
    const popover = await sendBackPopover(signOff);
    expect(popover.querySelector('.factory-ask__send-back-head')).toHaveTextContent(`Build’s report · ${stepTimeLabel(signOff.opened_at, Date.now(), 'en')}`);
    const report = popover.querySelector<HTMLElement>('.factory-ask__send-back-report')!;
    expect(within(report).getByText('The retry wraps the sync call.')).toBeVisible();
    expect(within(report).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Three tries', 'One new test']);
    const note = within(popover).getByRole('textbox', { name: 'Note for Build’s new run' });
    expect(report.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note).toHaveAccessibleDescription('Build starts a new run on this branch. It keeps the commits and plans again before it codes.');
  });

  it('gives the day of a report that has waited since yesterday', async () => {
    const popover = await sendBackPopover(buildSignOff({ opened_at: new Date(Date.now() - 24 * 60 * 60_000).toISOString() }));
    expect(popover.querySelector('.factory-ask__send-back-head')).toHaveTextContent(/^Build’s report · [A-Z][a-z]{2}, [A-Z][a-z]{2} \d+/);
  });

  it("heads Review's report with Review, and names the note and the line for Build, which runs again", async () => {
    const popover = await sendBackPopover(buildSignOff({ session_id: 'review-1', agent_name: 'Review', summary: 'One gap is left in the fix.',
      handoff: { kind: 'sign_off', flow_agent: 'review', report_written: true,
        then: { next_agent: null, goes_on: 'own_work', send_back_to: 'build', next_pick: null } } }));
    expect(popover.querySelector('.factory-ask__send-back-head')).toHaveTextContent(/^Review’s report · /);
    expect(within(popover).getByText('One gap is left in the fix.')).toBeVisible();
    expect(within(popover).getByRole('textbox', { name: 'Note for Build’s new run' })).toHaveAccessibleDescription(
      'Build starts a new run on this branch. It keeps the commits and plans again before it codes. Review runs again after you sign off Build.');
    expect(within(popover).getByRole('button', { name: 'Run Build again' })).toBeVisible();
  });

  it('shows the note alone for a sign-off that came with no summary', async () => {
    const popover = await sendBackPopover(buildSignOff({ summary: '' }));
    expect(within(popover).getAllByRole('button').map(button => button.textContent)).toEqual(['Run Build again']);
    expect(popover.querySelector('.factory-ask__send-back-head, .factory-ask__send-back-report')).toBeNull();
  });

  it("opens the work item's findings page from Open report, and keeps the note", async () => {
    const popover = await sendBackPopover(buildSignOff(), 'pg_findings');
    await userEvent.type(within(popover).getByRole('textbox'), 'Cover the empty export.');
    await userEvent.click(within(popover).getByRole('button', { name: 'Open report' }));
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith({ id: 'pg_findings', projectId: 'p1', workItemId: 'wi_1' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: 'Send back to Build' }));
    expect(await screen.findByRole('textbox', { name: 'Note for Build’s new run' })).toHaveValue('Cover the empty export.');
  });

  it.each<[string, () => FactoryAsk, string | null, string]>([
    ["Plan's draft, which no page holds yet", planSignOff, 'pg_findings', 'The sync job fails on the first'],
    ['a report whose work item has no findings page', buildSignOff, null, 'The retry wraps the sync call.'],
    ['an agent that wrote no report', () => buildSignOff({ handoff: { ...buildSignOff().handoff!, report_written: false } }), 'pg_findings', 'The retry wraps the sync call.'],
  ])('opens Details on the whole text from Open report for %s, and keeps the note', async (_label, signOff, findings, text) => {
    const popover = await sendBackPopover(signOff(), findings);
    await userEvent.type(within(popover).getByRole('textbox'), 'Name the audience.');
    await userEvent.click(within(popover).getByRole('button', { name: 'Open report' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Note for / })).toBeNull());
    const details = await screen.findByRole('dialog');
    expect(details).toHaveTextContent(text);
    expect(details).toContainElement(document.activeElement as HTMLElement);
    expect(onOpenPage).not.toHaveBeenCalled();
    /* The note stays: Details' own Send back opens it with its words. */
    await userEvent.click(within(details).getByRole('button', { name: /^Send back to / }));
    expect(within(details).getByRole('textbox', { name: /^Note for / })).toHaveValue('Name the audience.');
  });

  /* Send back starts a new run, so no control of it says Revise, and the
     button that sends the note never repeats the one that opened it. */
  it.each<[string, () => FactoryAsk]>([['Plan', planSignOff], ['Build', buildSignOff]])(
    "names no control of %s's Send back Revise, and sends with other words than it opens with", async (_label, signOff) => {
      render(page([signOff()]));
      const names = () => [...document.querySelectorAll('button, [role="menuitem"], [role="dialog"], label')]
        .map(control => (control.getAttribute('aria-label') ?? '') + ' ' + control.textContent + ' ' + (control.getAttribute('title') ?? ''));
      const row = document.querySelector<HTMLElement>('.factory-ask-row')!;
      const opener = within(row).getAllByRole('button')[0];
      const opens = opener.textContent;
      const seen = names();
      await userEvent.click(opener);
      const popover = await screen.findByRole('dialog');
      seen.push(...names());
      expect(popover.querySelector('.btn.primary')!.textContent).not.toBe(opens);
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await openMore(row);
      seen.push(...names());
      await userEvent.click(screen.getByRole('menuitem', { name: 'Details' }));
      const details = await screen.findByRole('dialog');
      const foot = within(details.querySelector<HTMLElement>('.factory-ask-details__actions')!);
      seen.push(...names());
      expect(foot.getAllByRole('button')[0].textContent).toBe(opens);
      await userEvent.click(foot.getAllByRole('button')[0]);
      seen.push(...names());
      expect(foot.getAllByRole('button')[0].textContent).not.toBe(opens);
      expect(seen.filter(name => /\brevise\b/i.test(name))).toEqual([]);
    });

  /* ⌘↵ in the note stays in the note: the row's chord would sign off. */
  it("signs nothing off when ⌘↵ is typed in Send back to Plan's note", async () => {
    const request = vi.spyOn(signOffStarts, 'requestSignOffStart');
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    render(page([planSignOff()], onAnswer));
    await userEvent.click(within(askRow(/Add retry to the sync job$/)).getByRole('button', { name: 'Send back to Plan' }));
    const note = await screen.findByRole('textbox', { name: 'Note for Plan’s new run' });
    await userEvent.type(note, 'Name the audience.');
    fireEvent.keyDown(note, { key: 'Enter', metaKey: true });
    fireEvent.keyDown(note, { key: 'Enter', ctrlKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it("confirms the row's Stop here, stops Plan here with no start, and closes the work item at the hand-off at once", async () => {
    const request = vi.spyOn(signOffStarts, 'requestSignOffStart');
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    render(page([planSignOff()], onAnswer));
    await pickMore('Stop here', askRow(/Add retry to the sync job$/));
    let dialog = within(await screen.findByRole('dialog', { name: 'Stop here?' }));
    expect(dialog.getByText('Build and Review won’t run.')).toBeVisible();
    expect(dialog.getByText('The work item closes, and its page keeps Plan’s plan.')).toBeVisible();
    await userEvent.click(dialog.getByRole('button', { name: 'Keep working' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop here?' })).toBeNull());
    expect(close).not.toHaveBeenCalled();
    await pickMore('Stop here', askRow(/Add retry to the sync job$/));
    dialog = within(await screen.findByRole('dialog', { name: 'Stop here?' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Stop here' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('plan', { decision: 'stop_here', opened_seq: 16 });
    expect(request).not.toHaveBeenCalled();
    /* Stop here's confirm asked for the close, so its checks pass over Plan's sign-off and Plan. */
    await waitFor(() => expect(close).toHaveBeenCalledExactlyOnceWith(['wi_1'], AT_HANDOFF, CONFIRMED));
    expect(onAnswer.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
    expect(screen.queryByText(NOT_CLOSED)).toBeNull();
  });

  it('stops here again, with no start, when Retry sends a failed Stop here again, and then closes', async () => {
    const request = vi.spyOn(signOffStarts, 'requestSignOffStart');
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => { throw new TypeError('offline'); });
    render(page([planSignOff()], onAnswer));
    await pickMore('Stop here', askRow(/Add retry to the sync job$/));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Stop here?' })).getByRole('button', { name: 'Stop here' }));
    const error = await screen.findByRole('group', { name: 'Error Cowork could not send your answer.' });
    expect(close).not.toHaveBeenCalled();
    /* The list still holds the sign-off open, so its own row says what failed. */
    expect(screen.queryByText(NOT_CLOSED)).toBeNull();
    onAnswer.mockResolvedValue(undefined);
    await userEvent.click(within(error).getByRole('button', { name: 'Retry' }));
    expect(onAnswer).toHaveBeenCalledTimes(2);
    expect(onAnswer).toHaveBeenLastCalledWith('plan', { decision: 'stop_here', opened_seq: 16 });
    expect(request).not.toHaveBeenCalled();
    await waitFor(() => expect(close).toHaveBeenCalledExactlyOnceWith(['wi_1'], AT_HANDOFF, CONFIRMED));
    expect(screen.queryByText(NOT_CLOSED)).toBeNull();
  });

  /* The answer reached the sidecar, which closed the sign-off, but its
     response was lost, so no close went. */
  it('says the work item didn’t close once the sign-off of a failed Stop here leaves the list', async () => {
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => { throw new TypeError('offline'); });
    const view = render(page([planSignOff()], onAnswer));
    await pickMore('Stop here', askRow(/Add retry to the sync job$/));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Stop here?' })).getByRole('button', { name: 'Stop here' }));
    await screen.findByRole('group', { name: 'Error Cowork could not send your answer.' });
    /* The sidecar took the Stop here: the work item offers its close at the sign-off, with no next agent's ask. */
    view.rerender(page([], onAnswer, AT_HANDOFF));
    expect(within(askRow('Error ' + NOT_CLOSED)).getByRole('button', { name: 'Dismiss' })).toBeVisible();
    expect(close).not.toHaveBeenCalled();
    /* The work item closed from its page, so it offers no close, and the row goes. */
    view.rerender(page([], onAnswer));
    expect(screen.queryByText(NOT_CLOSED)).toBeNull();
  });

  /* The answer never reached the sidecar, and another window then signed
     Plan off, which opened Build's ask, or sent it back: the work item
     offers no close at this sign-off with no next agent's ask. */
  it('says nothing of a failed Stop here whose sign-off another window answered otherwise', async () => {
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => { throw new TypeError('offline'); });
    const view = render(page([planSignOff()], onAnswer));
    await pickMore('Stop here', askRow(/Add retry to the sync job$/));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Stop here?' })).getByRole('button', { name: 'Stop here' }));
    await screen.findByRole('group', { name: 'Error Cowork could not send your answer.' });
    view.rerender(page([], onAnswer, { ...AT_HANDOFF, handoff_seq: 18 }));
    expect(screen.queryByText(NOT_CLOSED)).toBeNull();
    view.rerender(page([], onAnswer));
    expect(screen.queryByText(NOT_CLOSED)).toBeNull();
    expect(close).not.toHaveBeenCalled();
  });

  it('says nothing more of a Stop here the sidecar refused, which left the sign-off open', async () => {
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => { throw new AskAnswerRefused(422, null); });
    const view = render(page([planSignOff()], onAnswer));
    await pickMore('Stop here', askRow(/Add retry to the sync job$/));
    await userEvent.click(within(await screen.findByRole('dialog', { name: 'Stop here?' })).getByRole('button', { name: 'Stop here' }));
    await screen.findByRole('group', { name: /^Error / });
    view.rerender(page([], onAnswer));
    expect(screen.queryByText(NOT_CLOSED)).toBeNull();
  });

  it('signs off again with the start when Retry sends a failed Sign off again', async () => {
    const request = vi.spyOn(signOffStarts, 'requestSignOffStart');
    const drop = vi.spyOn(signOffStarts, 'dropSignOffStart');
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => { throw new Error('offline'); });
    render(page([planSignOff()], onAnswer));
    await userEvent.click(within(askRow(/Add retry to the sync job$/)).getByRole('button', { name: 'Start build' }));
    const error = await screen.findByRole('group', { name: 'Error Cowork could not send your answer.' });
    expect(drop).toHaveBeenCalledExactlyOnceWith('plan');
    onAnswer.mockResolvedValue(undefined);
    await userEvent.click(within(error).getByRole('button', { name: 'Retry' }));
    expect(request).toHaveBeenCalledTimes(2);
    expect(onAnswer).toHaveBeenLastCalledWith('plan', { decision: 'sign_off', opened_seq: 16 });
    expect(drop).toHaveBeenCalledOnce();
  });
});
