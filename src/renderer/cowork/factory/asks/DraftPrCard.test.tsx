import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DRAFT_PR_MISSING, type DraftPrMissing } from '../../../../shared/factory-contract';
import { changeLocale } from '../../../lib/i18n';
import { FactoryAskCard } from './FactoryAskCard';
import { FactoryAskCards } from './FactoryAskCards';
import type { FactoryAsk } from './types';
import { askRow, openDetails } from './askRowsTesting';
import { ask, DRAFT_PR, DRAFT_PR_GRANT, draftPrAsk, minutesAgo } from '../inbox/inboxFixtures';

const onAnswer = vi.fn(async () => {});
const onOpenTerminal = vi.fn();
const list = (asks: FactoryAsk[], layout: 'cards' | 'rows' = 'cards', revealedAsk?: FactoryAsk) => <FactoryAskCards asks={asks} layout={layout}
  revealedAsk={revealedAsk} workItemTitle={() => 'Login flake'} onAnswer={onAnswer} onOpenTerminal={onOpenTerminal} />;
const QUESTION = 'Open a draft PR on mindsdb/cowork?';
const UNREPORTED = 'No test run was reported.';
const WAITS = 'Nothing reaches GitHub until you allow it.';
const OPEN_UNREPORTED = `${UNREPORTED} ${WAITS}`;
/* The Depends-On line the sidecar adds after a body, when the PR in merge_after is public. */
const TAIL = '\n\nDepends-On: https://github.com/mindsdb/cowork-server/pull/12';
/* An element whose whole text reads `text`, line breaks included. */
const whole = (tag: string, text: string) => (_: string, element: Element | null) => element?.tagName === tag && element.textContent === text;
/* The description's paragraphs, as its Markdown draws them. */
const paragraphsOf = (root: Element) => [...root.querySelectorAll('.factory-ask__pr-body p')].map(paragraph => {
  const drawn = paragraph.cloneNode(true) as Element;
  /* A link's words for a screen reader aren't drawn. */
  drawn.querySelectorAll('.sr-only').forEach(words => words.remove());
  return drawn.textContent;
});
const BODY_PARAGRAPHS = DRAFT_PR.body.split('\n\n');

/* jsdom lays nothing out, so each text node stands in for one drawn line of 18px. */
const LINE = 18;
function drawEachTextAsOneLine() {
  const lineOf = (node: Node) => {
    const root = node.parentElement!.closest('.factory-ask__pr-body')!;
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let line = 0;
    while (texts.nextNode() && texts.currentNode !== node) if (texts.currentNode.textContent!.trim()) line += 1;
    return line;
  };
  Range.prototype.getClientRects = function rects(this: Range) {
    const text = this.startContainer;
    if (!text.textContent?.trim()) return [] as unknown as DOMRectList;
    return [new DOMRect(0, lineOf(text) * LINE, 100, LINE)] as unknown as DOMRectList;
  };
}

afterEach(() => {
  vi.clearAllMocks();
  delete (Range.prototype as Partial<Range>).getClientRects;
});

describe('a draft PR card', () => {
  it('never claims the tests pass when the requesting agent reports two failures', () => {
    const report = { ...DRAFT_PR, test_result: { status: 'failed', failed_count: 2 } as const };
    render(list([draftPrAsk('draft', {}, report)]));
    expect(screen.getByRole('article')).not.toHaveTextContent(/the tests pass/i);
    expect(screen.getByRole('article')).toHaveTextContent('Build reports that 2 tests failed.');
  });

  it('shows the whole PR and leaves the outcome unknown when only the body says a test passed', () => {
    render(list([draftPrAsk('draft')]));
    const card = screen.getByRole('article');
    /* The question comes first, then the branch and its base, with the whole branch on hover. */
    expect(card.querySelector('.factory-ask__body')!.firstElementChild).toBe(screen.getByText(whole('H3', QUESTION)));
    const branch = card.querySelector('.factory-ask__pr-branch')!;
    expect(card.querySelector('.factory-ask__rest')!.firstElementChild).toBe(branch);
    expect(branch).toHaveTextContent('jdoe/ENG-123-login-flake → staging');
    expect(branch).toHaveAttribute('title', DRAFT_PR.head);
    expect(screen.getByText('Fix the flaky login test')).toBeVisible();
    expect(card.querySelector('.factory-ask__pr-body')).toBeVisible();
    expect(paragraphsOf(card)).toEqual(BODY_PARAGRAPHS);
    expect(screen.getByText(OPEN_UNREPORTED)).toBeVisible();
    expect(screen.queryByText(/^Merges after/)).toBeNull();
    /* The report stands at the foot, beside the buttons, and nowhere else. */
    expect(screen.getAllByText(OPEN_UNREPORTED)).toHaveLength(1);
    expect(screen.getByText(OPEN_UNREPORTED).closest('.code-decision-tray__actions')).toContainElement(screen.getByRole('button', { name: 'Deny' }));
    /* The open card draws no who-line, and nothing folds it. */
    expect(card.querySelector('.factory-ask__line')).toBeNull();
    const deny = screen.getByRole('button', { name: 'Deny' });
    const allow = screen.getByRole('button', { name: 'Allow once' });
    expect(deny.compareDocumentPosition(allow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(allow).toHaveTextContent('Allow once⌘↵');
    expect(allow).toHaveAttribute('aria-keyshortcuts', 'Meta+Enter');
    expect(card).toHaveClass('factory-ask--draft-pr');
  });

  it.each([
    ['review', 'passed', 'Review reports that the tests passed.'],
    ['debug', 'not_run', 'Debug reports that no tests ran.'],
  ] as const)('attributes the %s report to the requesting agent', (agent, status, report) => {
    render(list([draftPrAsk('draft', {}, { agent, test_result: { status } })]));
    const line = screen.getByText(`${report} ${WAITS}`);
    expect(line).toBeVisible();
    expect(line.querySelector('strong')).toBeNull();
    expect(line).not.toHaveTextContent(UNREPORTED);
  });

  it('highlights just the failure report and keeps results separate for each repository', () => {
    const server = draftPrAsk('server', {}, { repo: 'mindsdb/cowork-server', test_result: { status: 'failed', failed_count: 1 } });
    render(list([server, draftPrAsk('desktop')]));
    const report = screen.getByText('Build reports that 1 test failed.');
    expect(report).toHaveClass('factory-ask__test-failure');
    expect(report.closest('article')).toHaveTextContent('Open a draft PR on mindsdb/cowork-server?');
    expect(report.parentElement).toHaveTextContent(`Build reports that 1 test failed. ${WAITS}`);
    expect(screen.getByText(OPEN_UNREPORTED).closest('article')).toHaveTextContent(QUESTION);
  });

  it('uses the window language for the agent, failure count and approval reminder', async () => {
    await act(() => changeLocale('de'));
    try {
      render(list([draftPrAsk('draft', {}, { agent: 'review', test_result: { status: 'failed', failed_count: 2 } })]));
      expect(screen.getByRole('article')).toHaveTextContent(
        'Laut „Prüfung“ sind 2 Tests fehlgeschlagen. Nichts erreicht GitHub, bevor Sie es erlauben.',
      );
    } finally {
      await act(() => changeLocale('en'));
    }
  });

  it('names the PRs that merge first', () => {
    render(list([draftPrAsk('draft', {}, { merge_after: ['mindsdb/cowork-server#12', 'mindsdb/cowork-server#14'] })]));
    expect(screen.getByText('Merges after mindsdb/cowork-server#12 and mindsdb/cowork-server#14')).toBeVisible();
  });

  it('shows no body line for an empty body', () => {
    const { container } = render(list([draftPrAsk('draft', {}, { body: '' })]));
    expect(container.querySelector('.factory-ask__pr-body')).toBeNull();
    expect(screen.getByText(OPEN_UNREPORTED)).toBeVisible();
  });

  it('shows the body as GitHub gets it, with the Depends-On lines the sidecar adds under it', () => {
    const { container } = render(list([draftPrAsk('draft', {}, { merge_after: ['mindsdb/cowork-server#12'], published_body_tail: TAIL })]));
    expect(container.querySelectorAll('.factory-ask__pr-body')).toHaveLength(1);
    expect(paragraphsOf(container)).toEqual([...BODY_PARAGRAPHS, 'Depends-On: https://github.com/mindsdb/cowork-server/pull/12']);
  });

  it('draws the description as Markdown, with its line breaks and a link that opens in the browser', () => {
    const body = '## What changes\nFirst **bold** line\nsecond line\n\n- one item\n\nSee [the docs](https://example.com/docs).';
    const { container } = render(list([draftPrAsk('draft', {}, { body })]));
    const description = container.querySelector('.factory-ask__pr-body') as HTMLElement;
    expect(within(description).getByRole('heading', { name: 'What changes', level: 5 })).toBeVisible();
    expect(within(description).getByText('bold').tagName).toBe('STRONG');
    expect(within(description).getByRole('listitem')).toHaveTextContent('one item');
    expect(description.querySelector('p br')).not.toBeNull();
    const link = within(description).getByRole('link', { name: /^the docs/ });
    expect(link).toHaveAttribute('href', 'https://example.com/docs');
    expect(link).toHaveAttribute('target', '_blank');
    expect(description.textContent).not.toMatch(/##|\*\*/);
  });

  it('shows the words that Markdown would hide, since GitHub gets them too', () => {
    const body = 'Safe change.\n\n<!-- also drops the audit table -->\n\n![shot](https://example.com/a.png)';
    const { container } = render(list([draftPrAsk('draft', {}, { body })]));
    const description = container.querySelector('.factory-ask__pr-body')!;
    expect(description).toHaveTextContent('<!-- also drops the audit table -->');
    expect(description).toHaveTextContent('https://example.com/a.png');
    expect(description.querySelector('img')).toBeNull();
  });

  const lines = (count: number) => Array.from({ length: count }, (_, index) => `- item ${index + 1}`).join('\n');

  it('folds a description after its tenth line, and opens and folds it again from the button', async () => {
    drawEachTextAsOneLine();
    const { container } = render(list([draftPrAsk('draft', {}, { body: lines(11) })]));
    const description = container.querySelector<HTMLElement>('.factory-ask__pr-body')!;
    expect(description.style.maxHeight).toBe(`${10 * LINE}px`);
    /* The fold only clips, so a screen reader still gets every line. */
    expect(description).toHaveTextContent('item 11');
    const show = screen.getByRole('button', { name: 'Show the whole description' });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    expect(show).toHaveAttribute('aria-controls', description.id);
    await userEvent.click(show);
    expect(description.style.maxHeight).toBe('');
    const less = screen.getByRole('button', { name: 'Show less' });
    expect(less).toBe(show);
    expect(less).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(less);
    expect(description.style.maxHeight).toBe(`${10 * LINE}px`);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('shows a description of ten lines whole, with no button', () => {
    drawEachTextAsOneLine();
    const { container } = render(list([draftPrAsk('draft', {}, { body: lines(10) })]));
    expect(container.querySelector<HTMLElement>('.factory-ask__pr-body')!.style.maxHeight).toBe('');
    expect(screen.queryByRole('button', { name: 'Show the whole description' })).toBeNull();
  });

  it('keeps an opened description open when the ask is read again, and folds a new one', async () => {
    drawEachTextAsOneLine();
    const { rerender } = render(list([draftPrAsk('draft', {}, { body: lines(11) })]));
    await userEvent.click(screen.getByRole('button', { name: 'Show the whole description' }));
    rerender(list([draftPrAsk('draft', {}, { body: lines(11) })]));
    expect(screen.getByRole('button', { name: 'Show less' })).toBeVisible();
    rerender(list([draftPrAsk('draft', {}, { body: lines(12) })]));
    expect(screen.getByRole('button', { name: 'Show the whole description' })).toBeVisible();
  });

  it('asks to push when the branch already has an open PR, and leaves out the title and description it keeps', async () => {
    const { container } = render(list([draftPrAsk('draft', {}, { agent: 'review', open_pr: 455 })]));
    expect(screen.getByText(whole('H3', 'Push to mindsdb/cowork#455?'))).toBeVisible();
    expect(container.querySelector('.factory-ask__pr-branch')).toHaveTextContent('jdoe/ENG-123-login-flake → staging');
    expect(screen.getByText('The PR is already open, so it keeps its own title and description.')).toBeVisible();
    expect(screen.queryByText(DRAFT_PR.title)).toBeNull();
    expect(container.querySelector('.factory-ask__pr-body')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('draft', { decision: 'allow_once' });
  });

  it("never names the work item, whose title can be the message its first agent started with", () => {
    render(list([draftPrAsk('draft', { work_item_id: '12' })]));
    expect(screen.getByRole('article')).not.toHaveTextContent('Login flake');
  });

  it('shows only the Depends-On lines as the body when the agent wrote none', () => {
    const lines = 'Depends-On: https://github.com/mindsdb/cowork-server/pull/12';
    const { container } = render(list([draftPrAsk('draft', {}, { body: '', merge_after: ['mindsdb/cowork-server#12'], published_body_tail: lines })]));
    expect(paragraphsOf(container)).toEqual([lines]);
  });

  /* The tool's own ask carries the same tool grant on every harness. */
  it.each(['hook', 'mcp'] as const)('draws no box for the tool grant on an ask from %s', source => {
    const { container } = render(list([draftPrAsk('draft', { source, grant: DRAFT_PR_GRANT })]));
    expect(screen.getByText(whole('H3', QUESTION))).toBeVisible();
    expect(paragraphsOf(container)).toEqual(BODY_PARAGRAPHS);
    expect(screen.getByText(OPEN_UNREPORTED)).toBeVisible();
    expect(container.querySelector('.code-decision-tray__detail')).toBeNull();
    expect(screen.queryByText('mcp__cowork__pr_create_draft')).toBeNull();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeVisible();
  });

  it("shows the tool call's deadline and what happens when it runs out", () => {
    render(list([draftPrAsk('draft', { expires_at: new Date(Date.now() + 8 * 60_000).toISOString(), expiry_effect: 'no_answer' })]));
    expect(screen.getByText(/^Time left: \d+ min$/)).toBeVisible();
    expect(screen.getByText('When time runs out, the waiting tool receives no answer.')).toBeVisible();
  });

  it.each([
    ['Allow once', { decision: 'allow_once' }],
    ['Deny', { decision: 'deny' }],
  ] as const)('sends only the decision from %s, with no rule and no note', async (button, body) => {
    render(list([draftPrAsk('draft', {}, { test_result: { status: 'failed', failed_count: 3 } })]));
    await userEvent.click(screen.getByRole('button', { name: button }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('draft', body);
  });

  it('allows once on ⌘↵, and Esc leaves the card and its PR showing', async () => {
    render(list([draftPrAsk('draft')]));
    screen.getByRole('article').focus();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('article').querySelector('.factory-ask__pr-body')).toBeVisible();
    expect(paragraphsOf(screen.getByRole('article'))).toEqual(BODY_PARAGRAPHS);
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeVisible();
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('draft', { decision: 'allow_once' });
  });

  it.each([
    /* The Terminal's allow only lets the call reach the tool, which then
       takes the ask over and waits for Allow once on this card. */
    ['answerable only in its tab', { answerable_in: ['tab'] as FactoryAsk['answerable_in'] },
      'Build · Let the call through in its Terminal; nothing reaches GitHub until you Allow once here.'],
    ['secret', { secret: true }, 'Build · Answer in its terminal'],
  ])('shows no buttons when it is %s', (_label, fields, line) => {
    render(list([draftPrAsk('draft', fields)]));
    expect(screen.getByText(whole('H3', QUESTION))).toBeVisible();
    expect(screen.getByText(line)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it("offers the agent's Terminal when only its tab can answer", async () => {
    render(list([draftPrAsk('draft', { answerable_in: ['tab'], session_id: 'b1' })]));
    await userEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
    expect(onOpenTerminal).toHaveBeenCalledExactlyOnceWith('b1', 'p1');
  });

  it('stays a whole card where the other open asks are rows', () => {
    const { container } = render(list([draftPrAsk('draft'), draftPrAsk('other', { kind: 'permission', draft_pr: undefined, summary: 'Run npm test?',
      grant: { type: 'command', command: 'npm test', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } })], 'rows'));
    expect(container.querySelector('.factory-ask__pr-body')).toBeVisible();
    expect(paragraphsOf(container)).toEqual(BODY_PARAGRAPHS);
    expect(screen.getByText(OPEN_UNREPORTED)).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(2);
    /* The permission is the rows' one row; the draft PR card stands above them. */
    const rows = screen.getByRole('region', { name: '1 needs you' });
    expect(rows).toBeVisible();
    const [card] = screen.getAllByRole('article');
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(card.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  /* The sidecar holds the draft PR ask's answers behind its agent's earlier
     ask, so the card's buttons point at the line that says why, and the line
     links to that ask as a card or as a row. */
  it("links to its agent's earlier ask while that ask holds it, and its buttons point at that line", async () => {
    const EARLIER = 'Answer Build’s earlier ask first.';
    const permission = ask('permission', { session_id: 'b1', opened_at: minutesAgo(3),
      grant: { type: 'command', command: 'npm test', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } });
    const queued = draftPrAsk('draft', { session_id: 'b1', opened_at: minutesAgo(1), queue_blocked: true, queue_blocked_by: 'permission' });
    const holder = () => document.querySelector('[data-factory-ask="permission"]');
    const draftCard = () => document.querySelector<HTMLElement>('[data-factory-ask="draft"]')!;
    const { rerender } = render(list([permission, queued]));
    for (const name of ['Allow once', 'Deny']) {
      const button = within(draftCard()).getByRole('button', { name });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription(EARLIER);
    }
    await userEvent.click(within(draftCard()).getByRole('button', { name: EARLIER }));
    expect(holder()).toHaveFocus();
    rerender(list([permission, queued], 'rows'));
    await userEvent.click(within(draftCard()).getByRole('button', { name: EARLIER }));
    expect(holder()).toHaveFocus();
    expect(holder()).toBe(askRow(/npm test/));
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("puts the notification's draft PR card first, ahead of the rows, though it is the older one", () => {
    const older = draftPrAsk('older', { opened_at: minutesAgo(10) }, { repo: 'mindsdb/cowork-server', head: 'jdoe/ENG-123-server' });
    const newer = draftPrAsk('newer', { opened_at: minutesAgo(1) });
    const permission = ask('permission', { grant: { type: 'command', command: 'npm test', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } });
    const questions = () => screen.getAllByRole('article').map(card => card.querySelector('h3')?.textContent);
    const olderQuestion = 'Open a draft PR on mindsdb/cowork-server?';
    const { rerender } = render(list([older, permission, newer], 'rows'));
    expect(questions()).toEqual([QUESTION, olderQuestion]);
    rerender(list([older, permission, newer], 'rows', older));
    expect(questions()).toEqual([olderQuestion, QUESTION]);
    const rows = screen.getByRole('region', { name: '1 needs you' });
    for (const card of screen.getAllByRole('article')) {
      expect(card.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it("keeps a row's open Details and its typed answer while a draft PR card comes and goes", async () => {
    const question = ask('page', {
      kind: 'question', session_id: 'build-1', work_item_id: 'wi_1', answerable_in: ['inbox'], summary: 'Ship both together?',
      questions: [{ text: 'Ship both together?', options: [], multi_select: false, is_other: true }], page_id: 'pg_plan', line: 9, item_key: 'q1',
      page_title: 'Release plan',
    });
    const { rerender } = render(list([question], 'rows'));
    const details = await openDetails(/Ship both together\?$/);
    const answer = details.getByRole('textbox', { name: 'Your answer' });
    await userEvent.type(answer, 'Both together');
    rerender(list([question, draftPrAsk('draft')], 'rows'));
    expect(screen.getByText(OPEN_UNREPORTED)).toBeVisible();
    expect(within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Your answer' })).toBe(answer);
    expect(answer).toHaveValue('Both together');
    rerender(list([question], 'rows'));
    expect(screen.queryByText(OPEN_UNREPORTED)).toBeNull();
    expect(within(screen.getByRole('dialog')).getByRole('textbox', { name: 'Your answer' })).toBe(answer);
    expect(answer).toHaveValue('Both together');
  });

  it('leaves the rows for the History once answered', () => {
    render(list([draftPrAsk('draft', { state: 'answered', decision: 'allow_once', answered_at: '2026-12-02T11:05:00Z' })], 'rows'));
    expect(screen.queryByText(OPEN_UNREPORTED)).toBeNull();
    expect(screen.queryAllByRole('article')).toHaveLength(0);
  });

  it.each([
    ['allow_once', 'Allowed once by you'],
    ['deny', 'Denied by you'],
  ])('reads %s once answered, with its PR still showing and no buttons', (decision, state) => {
    const { container } = render(list([draftPrAsk('draft', { state: 'answered', decision, work_item_id: '12' },
      { test_result: { status: 'passed' } })]));
    expect(screen.getByText('Build reports that the tests passed.')).toBeVisible();
    expect(container).not.toHaveTextContent(WAITS);
    expect(screen.getByText(`Build · ${state}`)).toBeVisible();
    expect(container.querySelector('.factory-ask__pr-body')).toBeVisible();
    expect(paragraphsOf(container)).toEqual(BODY_PARAGRAPHS);
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  });
});

describe('an allowed draft PR that opened no PR', () => {
  /* What the sidecar stores when it knows nothing the user can fix: one
     sentence for the user, which can say that the push landed or that a PR
     is open. */
  const REASON = 'The push landed and mindsdb/cowork#7 is open, but Cowork couldn\u2019t link it to this work item.';
  /* Each missing value's own sentence, which leaves the sidecar's reason out. */
  const SENTENCES: Record<DraftPrMissing, string> = {
    connection: 'No PR opened: mindsdb/cowork has no GitHub connection. Pick one in Project settings.',
    sign_in: 'No PR opened: GitHub no longer accepts this project\u2019s GitHub connection. Reconnect GitHub in Connect Apps and Data.',
    contents: 'Not pushed: this project\u2019s GitHub connection can\u2019t push to mindsdb/cowork. Its account needs write access to the'
      + ' repository, and its token needs Contents: Read and write, or the repo scope.',
    workflow: 'Not pushed: this project\u2019s GitHub connection can\u2019t change GitHub Actions workflow files in mindsdb/cowork. Its token'
      + ' needs Workflows: Read and write, or the workflow scope.',
    pull_requests: 'Pushed, but no PR opened: this project\u2019s GitHub connection can\u2019t open a PR on mindsdb/cowork. Its token needs'
      + ' Pull requests: Read and write, or the repo scope.',
    organization: 'No PR opened: the mindsdb organization on GitHub hasn\u2019t let this project\u2019s GitHub connection in. An owner of'
      + ' mindsdb can approve it on GitHub. If mindsdb requires single sign-on, you can also authorize the connection\u2019s token for'
      + ' mindsdb yourself.',
  };
  const failed = (missing: DraftPrMissing | null, reason = REASON) => draftPrAsk('draft', { state: 'answered', decision: 'allow_once',
    answered_at: '2026-12-02T11:05:00Z', closed_at: '2026-12-02T11:05:00Z', grant: DRAFT_PR_GRANT },
    { test_result: { status: 'failed', failed_count: 2 }, failure: { missing, reason } });
  const historyRow = (shown: FactoryAsk) => render(<div role="list"><FactoryAskCard layout="history" ask={shown} onAnswer={onAnswer}
    onOpenTerminal={onOpenTerminal} announce={false} /></div>);
  const noteOf = () => screen.getByRole('listitem').querySelector('.factory-answer__note');

  it.each(DRAFT_PR_MISSING)('says what %s lacks in its History row, in its own sentence', missing => {
    historyRow(failed(missing));
    expect(noteOf()?.textContent).toBe(SENTENCES[missing]);
  });

  it("shows the sidecar's sentence alone for any other failure, with no claim that no PR opened", () => {
    historyRow(failed(null));
    expect(noteOf()?.textContent).toBe(REASON);
  });

  it('keeps the GitHub failure separate from the reported test failures in Details', async () => {
    const reason = 'GitHub refused the push of jdoe/ENG-123-login-flake.\nremote: error: GH013: Repository rule violations found.'
      + '\nremote: - Changes must be made through a pull request.';
    historyRow(failed(null, reason));
    const note = noteOf()!;
    expect(note).toHaveClass('factory-answer__note--reason');
    expect(note.textContent).toBe(reason);
    await userEvent.click(within(screen.getByRole('listitem')).getByRole('button', { name: /^Details / }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('note')).toHaveClass('factory-ask__pr-failure');
    expect(within(dialog).getByRole('note').textContent).toBe(reason);
    expect(within(dialog).getByText('Build reports that 2 tests failed.')).toBeVisible();
    expect(dialog).not.toHaveTextContent(WAITS);
    expect(dialog.querySelector('.factory-answer__note')).toBeNull();
  });
});

describe('a draft PR ask in the History', () => {
  const answered = draftPrAsk('draft', { state: 'answered', decision: 'allow_once', answered_at: '2026-12-02T11:05:00Z',
    closed_at: '2026-12-02T11:05:00Z', grant: DRAFT_PR_GRANT });
  const row = () => render(<div role="list"><FactoryAskCard layout="history" ask={answered} onAnswer={onAnswer} onOpenTerminal={onOpenTerminal}
    announce={false} /></div>);

  it("asks the card's question, with the branch and its base on hover, and no note while nothing failed", () => {
    row();
    expect(screen.getByRole('listitem').querySelector('.factory-answer__note')).toBeNull();
    const question = screen.getByRole('listitem').querySelector('.factory-answer__question')!;
    expect(question.textContent).toBe(QUESTION);
    expect(question).toHaveAttribute('title', `${QUESTION} · jdoe/ENG-123-login-flake → staging`);
  });

  /* D-DraftPR-Answered: Details opens the answered request's read-only
     card, with the PR's title, its whole body, the test results and the
     answer's chip, though nothing failed. */
  it("opens the request's read-only card from Details, with its whole body and the answer's chip", async () => {
    drawEachTextAsOneLine();
    const body = Array.from({ length: 12 }, (_, index) => `Paragraph ${index + 1}.`).join('\n\n');
    render(<div role="list"><FactoryAskCard layout="history" ask={{ ...answered, draft_pr: { ...DRAFT_PR, body } }} onAnswer={onAnswer}
      onOpenTerminal={onOpenTerminal} announce={false} /></div>);
    const listItem = screen.getByRole('listitem');
    const chip = listItem.querySelector('.factory-answer__chip')!.textContent;
    expect(chip).toBeTruthy();
    await userEvent.click(within(listItem).getByRole('button', { name: /^Details / }));
    const dialog = await screen.findByRole('dialog');
    const card = dialog.querySelector('.factory-ask--history')!;
    expect(within(card as HTMLElement).getByText(DRAFT_PR.title)).toHaveClass('factory-ask__pr-title');
    expect(paragraphsOf(card)).toEqual(body.split('\n\n'));
    expect(card.querySelector<HTMLElement>('.factory-ask__pr-body')!.style.maxHeight).toBe('');
    expect(within(dialog).queryByRole('button', { name: 'Show the whole description' })).toBeNull();
    expect(within(card as HTMLElement).getByText(UNREPORTED)).toBeVisible();
    expect(card).not.toHaveTextContent(WAITS);
    expect(card.querySelector('.factory-answer__footer .factory-answer__chip')).toHaveTextContent(chip!);
    /* It is read only: nothing in it answers the request again. */
    for (const name of ['Deny', 'Allow once']) expect(within(dialog).queryByRole('button', { name })).toBeNull();
  });

  /* A retry's newer hook ask answers the call, and the call withdraws the
     older one with this reason, so an allow on the older card reads as
     replaced, not lost. */
  it('reads that a newer request replaced an ask that a retry superseded', () => {
    const superseded = draftPrAsk('draft', { state: 'withdrawn', withdrawal_reason: 'Superseded by a newer request',
      closed_at: '2026-12-02T11:05:00Z', grant: DRAFT_PR_GRANT });
    render(<div role="list"><FactoryAskCard layout="history" ask={superseded} onAnswer={onAnswer} onOpenTerminal={onOpenTerminal}
      announce={false} /></div>);
    expect(screen.getByRole('listitem').querySelector('.factory-answer__chip')).toHaveTextContent('A newer request replaced it');
  });

  it("asks it in the window's language, not in the sidecar's English summary", async () => {
    await act(() => changeLocale('de'));
    try {
      row();
      const german = 'PR-Entwurf auf mindsdb/cowork öffnen?';
      const question = screen.getByRole('listitem').querySelector('.factory-answer__question')!;
      expect(question.textContent).toBe(german);
      expect(question).toHaveAttribute('title', `${german} · jdoe/ENG-123-login-flake → staging`);
      expect(screen.queryByText(/open a draft PR/)).toBeNull();
    } finally {
      await act(() => changeLocale('en'));
    }
  });
});
