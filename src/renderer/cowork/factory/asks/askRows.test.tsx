import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { ask, minutesAgo } from '../inbox/inboxFixtures';
import { askRow, checksTab, closeDetails, openDetails } from './askRowsTesting';
import { isRowKey } from './AskRow';
import { FactoryAskCards, type FactoryAskCardsProps } from './FactoryAskCards';
import { askProjectionKey, type FactoryAsk } from './types';
import { AskAnswerRefused } from './useFactoryAsks';
import { forgetSpawnChecks } from '../start/spawnChecks';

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
  readPermission: vi.fn(async () => null), agents: async () => [],
  onOpened: vi.fn<(show: (agent: { sessionId: string }) => void) => () => void>(() => () => {}),
}));
vi.mock('../../../platform/host', async actual => ({ ...await actual<typeof import('../../../platform/host')>(), factoryLaunch: host }));

beforeEach(() => {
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
    const list = screen.getByRole('region', { name: '2 waiting on you' });
    expect(within(list).getByText('· errors first, then asks, newest first')).toBeVisible();
    expect(order()).toEqual(['Run touch newer.txt?', 'Run touch older.txt?']);
    expect(screen.queryByText(/touch done\.txt/)).toBeNull();
    /* The answer that failed to send makes its row an error, which comes first. */
    await userEvent.click(within(askRow(/touch older\.txt/)).getByRole('button', { name: /Allow once/ }));
    const error = await screen.findByRole('group', { name: 'Error Cowork could not send your answer.' });
    expect(error).toHaveAttribute('data-tone', 'error');
    expect(order()).toEqual(['Cowork could not send your answer.', 'Run touch newer.txt?']);
    expect(screen.getByRole('region', { name: '2 waiting on you' })).toBeVisible();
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

  /* Sign off adds Plan's whole draft to the work item's description, and
     a row shows only the draft's one line, so the row offers Details alone,
     where the draft shows and Sign off waits. Build's sign-off adds nothing
     to the description, and its row keeps Sign off. */
  it("offers no Sign off on the row of Plan's draft, so the user signs off in Details, and keeps it on Build's", async () => {
    const build = ask('build', { kind: 'sign_off', session_id: 'build-1', work_item_id: 'wi_1', opened_seq: 17, agent_name: 'Build',
      summary: 'Review the parser change.', handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } });
    const onAnswer = vi.fn<FactoryAskCardsProps['onAnswer']>(async () => {});
    render(rows([planDraft(), build], onAnswer));
    const row = askRow(/Add retry to the sync job$/);
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Details']);
    /* ⌘↵ on the row signs nothing off either. */
    fireEvent.keyDown(row, { key: 'Enter', metaKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
    expect(within(askRow(/Review the parser change\.$/)).getByRole('button', { name: 'Sign off' })).toBeEnabled();
    const details = await openDetails(/Add retry to the sync job$/);
    expect(screen.getByRole('dialog')).toHaveTextContent('The sync job fails on the first 503.');
    fireEvent.click(details.getByRole('button', { name: 'Sign off' }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledExactlyOnceWith('draft', { decision: 'sign_off', opened_seq: 16 }));
  });

  /* The sidecar refuses Plan's Sign off while the work item's description
     can't take the draft. A resend gets the same refusal until the user
     fixes the description, so the row offers Details, whose Sign off stays
     on for the try after the fix. */
  it.each([
    ['page_file_link', 'The work item’s description file is a link, so Sign off can’t add the draft to it. Replace the link with the file, then sign off again.'],
    ['invalid_argument', 'The work item’s description would be over 2 MB with the draft added, so Sign off can’t add the draft to it. Shorten the description and sign off again, or send the draft back for a shorter one.'],
  ])("shows Start work's refused Sign off (%s) as an error with Details and no Retry, and signs off again from Details", async (reason, message) => {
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
    expect(screen.queryByRole('region', { name: /waiting on you/ })).toBeNull();
    /* Claimed: the go named its agent's session, which desktop main then confirms. */
    rerender(kept('approved', 'answer-1'));
    expect(screen.queryByRole('region', { name: /waiting on you/ })).toBeNull();
    rerender(kept('approved', null));
    expect(screen.getByRole('region', { name: '1 waiting on you' })).toBeVisible();
  });

  it('shows nothing when no ask is open', () => {
    render(rows([command('answered', 'touch done.txt', { state: 'answered', decision: 'deny' })]));
    expect(screen.queryByRole('region', { name: /waiting on you/ })).toBeNull();
    expect(screen.queryByText(/touch done\.txt/)).toBeNull();
  });

  it("gives a permission's row Deny and Allow once ⌘↵, which ⌘↵ on the row presses", async () => {
    const onAnswer = vi.fn(async () => {});
    render(rows([command('own', 'touch probe.txt')], onAnswer));
    const row = askRow(/touch probe\.txt/);
    /* Off the agent page, a Claude Code permission's row offers its Terminal too. */
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Deny', 'Allow once⌘↵', 'Open Terminal', 'Details']);
    expect(within(row).getByRole('button', { name: /Allow once/ })).toHaveAttribute('aria-keyshortcuts', 'Meta+Enter');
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
    expect(onAnswer).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(row, { key: 'Enter', metaKey: true }); });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('own', { decision: 'allow_once' });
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
    expect(within(foot).getByRole('button', { name: 'Start' })).toBeDisabled();
    await userEvent.click(within(foot).getByRole('button', { name: 'Project settings' }));
    expect(openSettings).toHaveBeenCalledExactlyOnceWith('p1');
    checksTab();
    /* The refusal shows once, in the Before tab, with its fix only at the foot. */
    const card = details.getByRole('note');
    expect(card).toHaveTextContent(/Clone this project's repository/);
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
    ['Start work hands off to Answer, named by its TLDR line', {}, 'Start Answer?', /^The parser keeps line breaks in summary\.$/, ['What changed', 'Tests pass']],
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
    [{ code: 'go_refused', go: 'anton_start_failed' }, 'Couldn’t start this agent. Try again.', true],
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
