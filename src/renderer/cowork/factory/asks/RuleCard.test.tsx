import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { ask, minutesAgo } from '../inbox/inboxFixtures';
import { RuleCard } from './RuleCard';
import type { AskAnswer, RuleItem } from './types';
import { postFactoryAnswer } from './useFactoryAsks';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
afterEach(() => { vi.resetAllMocks(); });

const rule: RuleItem = {
  slot: 'rules', text: 'Use a retry limit.', rule_kind: 'always', scope: 'project',
  quote: 'cap retries at three', quote_turn_id: 'turn-5', quote_at: minutesAgo(12),
  replaces: 'Retry indefinitely.', learned_by_anton: false,
};
const card = ask('rule/1', { kind: 'rule_proposal', agent_name: 'Build', messages_unchecked: true,
  rules: [rule, { ...rule, scope: 'global', text: 'Skip retries for writes.', replaces: null, rule_kind: 'never' }] });
const props = () => ({ ask: card, agentName: 'Build', agentEnded: true, onAnswer: vi.fn(), onUndo: vi.fn(), onOpenMemories: vi.fn() });

it('edits one rule and drops the deselected one while preserving the original quote', async () => {
  const view = props();
  const user = userEvent.setup();
  render(<RuleCard {...view} />);
  expect(screen.getByRole('heading', { name: 'Build wants to remember 2 rules' })).toBeVisible();
  expect(screen.getByText('from what you typed · blocks nothing')).toBeVisible();
  expect(screen.getByText('Build has ended. You can still review these rules.')).toBeVisible();
  expect(screen.getByText('Messages from your other agents arrive unchecked here.')).toBeVisible();
  expect(screen.getByText('Retry indefinitely', { selector: 'del' })).toBeVisible();
  expect(screen.getByText('Use a retry limit', { selector: 'ins' })).toBeVisible();
  expect(screen.getAllByText('New Claude, Codex and Anton agents will follow this.')).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: 'Edit rules in Memories' }));
  expect(view.onOpenMemories).toHaveBeenCalledOnce();
  await user.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
  await user.clear(screen.getByRole('textbox', { name: 'Rule text' }));
  await user.type(screen.getByRole('textbox', { name: 'Rule text' }), 'Limit retries to three.');
  expect(screen.getByRole('checkbox', { name: 'Limit retries to three.' })).toBeChecked();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Rule kind' }), 'when');
  expect(screen.getAllByText(rule.quote!)).toHaveLength(2);
  await user.click(screen.getByRole('checkbox', { name: 'Skip retries for writes.' }));
  await user.click(screen.getByRole('button', { name: 'Save selected' }));
  expect(view.onAnswer).toHaveBeenCalledWith(card.ask_id, { items: [
    { index: 0, decision: 'save', text: 'Limit retries to three.', rule_kind: 'when' },
    { index: 1, decision: 'drop' },
  ] });
});

it('drops every item and never marks engine cards unchecked', async () => {
  const view = props();
  render(<RuleCard {...view} ask={{ ...card, harness: 'codex_engine', messages_unchecked: false }} />);
  expect(screen.queryByText(/arrive unchecked/)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Drop all' }));
  expect(view.onAnswer).toHaveBeenCalledWith(card.ask_id, { items: [{ index: 0, decision: 'drop' }, { index: 1, decision: 'drop' }] });
});

it('opens the exact quoted turn from the sidecar, including after the agent ends', async () => {
  vi.mocked(authFetch).mockResolvedValue(new Response(JSON.stringify({
    turn_id: 'turn-5', prompt: '🍎 cap retries at three; cap retries at three.', at: rule.quote_at,
    quote_start: 24, quote_end: 44,
  })));
  render(<RuleCard {...props()} />);
  await userEvent.click(screen.getAllByRole('button', { name: /You, to Build/ })[0]);
  const source = await screen.findByRole('dialog', { name: 'You, to Build' });
  expect(await within(source).findByText(rule.quote!, { selector: 'mark' })).toBeVisible();
  expect(source.querySelector('mark')?.previousSibling?.textContent).toBe('🍎 cap retries at three; ');
  expect(authFetch).toHaveBeenCalledWith('http://localhost/api/v1/factory/asks/~cnVsZS8x/rules/0/source?id_encoding=base64url',
    expect.objectContaining({ signal: expect.any(AbortSignal) }));
});

it('offers Undo for an authoritative save today and removes it after success or a previous calendar day', async () => {
  const view = props();
  const saved = { ...card, rules: [{ ...rule, text: 'Stop after three tries.', decision: 'edit' as const }], state: 'answered' as const, answered_at: new Date().toISOString(), undoAvailable: true };
  const tree = render(<RuleCard {...view} ask={saved} />);
  await userEvent.click(screen.getByRole('button', { name: 'Undo · Stop after three tries. (This project)' }));
  expect(view.onUndo).toHaveBeenCalledWith(card.ask_id);
  expect(screen.queryByRole('button', { name: 'Undo · Stop after three tries. (This project)' })).toBeNull();
  tree.unmount();
  render(<RuleCard {...view} ask={{ ...saved, answered_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() }} />);
  expect(screen.queryByRole('button', { name: 'Undo · Stop after three tries. (This project)' })).toBeNull();
});

it('holds duplicate clicks until a decision settles and keeps a refused card reviewable', async () => {
  let refuse!: () => void;
  const view = props();
  view.onAnswer.mockReturnValue(new Promise((_resolve, reject) => { refuse = () => reject(new Error('409')); }));
  render(<RuleCard {...view} />);
  const save = screen.getByRole('button', { name: 'Save selected' });
  await userEvent.click(save);
  expect(save).toBeDisabled();
  await act(async () => refuse());
  expect(screen.getByRole('alert')).toBeVisible();
  expect(save).toBeEnabled();
});

it('keeps an oversized edit visible and explains why Memory must be on before saving', async () => {
  const view = props();
  view.onAnswer.mockRejectedValue(new Error('memory_off'));
  render(<RuleCard {...view} />);
  await userEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
  const input = screen.getByRole('textbox', { name: 'Rule text' });
  fireEvent.change(input, { target: { value: '🍎'.repeat(2049) } });
  const save = screen.getByRole('button', { name: 'Save selected' });
  expect(input).toBeInvalid();
  expect(save).toBeDisabled();
  fireEvent.change(input, { target: { value: '🍎'.repeat(2048) } });
  await userEvent.click(save);
  expect(screen.getByRole('alert')).toHaveTextContent('Memory is off.');
  expect(input).toHaveValue('🍎'.repeat(2048));
});

it('retries the staged decision without resubmitting editable choices', async () => {
  const view = props();
  render(<RuleCard {...view} ask={{ ...card, rule_publication_pending: true,
    rules: [{ ...rule, decision: 'edit', text: 'Stop after three tries.' }] }} />);
  expect(screen.getByText('Stop after three tries. (This project)')).toBeVisible();
  expect(screen.queryByRole('checkbox')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(view.onAnswer).toHaveBeenCalledWith(card.ask_id, { retry: true });
});

it('marks the old and new kinds when a replacement keeps the same wording', () => {
  render(<RuleCard {...props()} ask={{ ...card, rules: [{ ...rule, rule_kind: 'never', replaces: rule.text, replaces_kind: 'always' }] }} />);
  expect(screen.getByText('Never', { selector: 'ins' })).toBeVisible();
  expect(screen.getByText('Always', { selector: 'del' })).toBeVisible();
});

const fact: RuleItem = {
  slot: 'lessons', text: 'Run the server tests with uv run pytest -x.', rule_kind: null, scope: 'repository',
  repo: 'github.com/mindsdb/cowork-server', repo_name: 'cowork-server', command: 'uv run pytest -x tests/factory', evidence_seq: 41,
  quote: null, quote_turn_id: null, quote_at: null, replaces: null, learned_by_anton: false,
};

it('shows a repository fact with the command it came from, and saves an edit of it', async () => {
  const view = props();
  const user = userEvent.setup();
  const { container } = render(<RuleCard {...view} ask={{ ...card, rules: [fact, rule] }} />);
  expect(screen.getByText('Repository · cowork-server')).toBeVisible();
  // A fact has no rule kind, so it shows no "Lesson" chip; its repository heads the row.
  expect(screen.queryByText('Lesson')).toBeNull();
  expect(screen.getAllByText('New Claude, Codex and Anton agents will follow this.')).toHaveLength(1);
  // The command sits in its chip after the label, as R12-Rules draws it.
  const command = screen.getByText('uv run pytest -x tests/factory', { selector: 'code' });
  expect(command).toHaveClass('inline-code-chip');
  expect(command.previousElementSibling).toHaveTextContent('From a command it ran:');
  expect(container.querySelectorAll('blockquote')).toHaveLength(1);
  expect(screen.queryByText('Command not recorded')).toBeNull();
  await user.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
  expect(screen.queryByRole('combobox', { name: 'Rule kind' })).toBeNull();
  await user.clear(screen.getByRole('textbox', { name: 'Fact text' }));
  await user.type(screen.getByRole('textbox', { name: 'Fact text' }), 'Run uv run pytest -x first.');
  await user.click(screen.getByRole('checkbox', { name: 'Use a retry limit.' }));
  await user.click(screen.getByRole('button', { name: 'Save selected' }));
  expect(view.onAnswer).toHaveBeenCalledWith(card.ask_id, { items: [
    { index: 0, decision: 'save', text: 'Run uv run pytest -x first.' },
    { index: 1, decision: 'drop' },
  ] });
});

/* The sidecar refuses a Save whose facts would run past what memory_read returns, so a fact would hide from
   every agent. */
it('explains a Save the sidecar refuses because the facts no longer fit, and keeps the edit', async () => {
  vi.mocked(authFetch).mockResolvedValue(new Response('{"detail":"repository_facts_full"}', { status: 409 }));
  const view = { ...props(), onAnswer: vi.fn(async (askId: string, body: AskAnswer) => {
    if (!('items' in body)) throw new Error('A rule card answers with its items.');
    await postFactoryAnswer(askId, body, new AbortController().signal);
  }) };
  const user = userEvent.setup();
  render(<RuleCard {...view} ask={{ ...card, rules: [fact] }} />);
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  await user.type(screen.getByRole('textbox', { name: 'Fact text' }), ' Then run make lint.');
  await user.click(screen.getByRole('button', { name: 'Save selected' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'These facts no longer fit in what agents read. Remove a fact in Memories, or shorten your edit.');
  expect(screen.getByRole('textbox', { name: 'Fact text' })).toHaveValue(`${fact.text} Then run make lint.`);
  expect(screen.getByRole('button', { name: 'Save selected' })).toBeEnabled();
});

it('names the owner of a fact\'s repository when another shares its name, and titles it with the full key', () => {
  const fork: RuleItem = { ...fact, repo: 'github.com/alice/cowork-server', text: 'Lint with make lint.' };
  const view = render(<RuleCard {...props()} ask={{ ...card, rules: [fact, fork] }} />);
  expect(screen.getByText('Repository · mindsdb/cowork-server')).toHaveAttribute('title', 'github.com/mindsdb/cowork-server');
  expect(screen.getByText('Repository · alice/cowork-server')).toHaveAttribute('title', 'github.com/alice/cowork-server');
  view.unmount();
  const alone = render(<RuleCard {...props()} ask={{ ...card, rules: [fork] }} />);
  expect(screen.getByText('Repository · cowork-server')).toHaveAttribute('title', 'github.com/alice/cowork-server');
  alone.unmount();
  // A repository the page lists beside the card counts too.
  render(<RuleCard {...props()} ask={{ ...card, rules: [fork] }} repositoryKeys={['github.com/mindsdb/cowork-server']} />);
  expect(screen.getByText('Repository · alice/cowork-server')).toBeVisible();
});

it('draws the code spans in a fact as chips, and edits the text as written', async () => {
  const user = userEvent.setup();
  render(<RuleCard {...props()} ask={{ ...card, rules: [{ ...fact, text: 'Run `make test`; the suite needs `docker` up.' }] }} />);
  expect(screen.getByText('make test', { selector: 'code.inline-code-chip' })).toBeVisible();
  expect(screen.getByText('docker', { selector: 'code.inline-code-chip' })).toBeVisible();
  expect(screen.queryByText(/`/)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByRole('textbox', { name: 'Fact text' })).toHaveValue('Run `make test`; the suite needs `docker` up.');
});

it('draws a replacing fact with chips, and strikes the fact it replaces whole', () => {
  const { container } = render(<RuleCard {...props()} ask={{ ...card, rules: [{ ...fact,
    text: 'Run `make test-fast` first.', replaces: 'Run `make test` first.' }] }} />);
  expect(screen.getByText('make test-fast', { selector: 'code.inline-code-chip' })).toBeVisible();
  const replaces = container.querySelector<HTMLElement>('.factory-rule-item__replaces')!;
  expect(replaces).toHaveTextContent('Replaces: Run make test first.');
  expect(within(replaces).getByText('make test', { selector: 'del code.inline-code-chip' })).toBeVisible();
  expect(container.querySelector('ins')).toBeNull();
  expect(screen.queryByText(/`/)).toBeNull();
});

it('keeps backticks in a rule as typed', () => {
  render(<RuleCard {...props()} ask={{ ...card, rules: [{ ...rule, text: 'Never run `rm -rf` here.', replaces: null }] }} />);
  expect(screen.getByText('Never run `rm -rf` here.')).toBeVisible();
  expect(document.querySelector('code.inline-code-chip')).toBeNull();
});

it('says so when a fact has no recorded command, and names its repository on the receipt', async () => {
  const view = props();
  render(<RuleCard {...view} ask={{ ...card, rules: [{ ...fact, command: null }] }} />);
  expect(screen.getByText('Command not recorded')).toBeVisible();
  expect(screen.queryByText(/From a command it ran/)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Drop all' }));
  expect(view.onAnswer).toHaveBeenCalledWith(card.ask_id, { items: [{ index: 0, decision: 'drop' }] });
  render(<RuleCard {...view} ask={{ ...card, rules: [{ ...fact, decision: 'save' }], state: 'answered',
    answered_at: new Date().toISOString(), undoAvailable: true }} />);
  expect(screen.getByRole('status')).toHaveTextContent('Fact saved. Run the server tests with uv run pytest -x. (Repository · cowork-server)');
});

it('counts the rules and the facts a receipt names', () => {
  const answered = { state: 'answered' as const, answered_at: new Date().toISOString(), undoAvailable: true };
  const { unmount } = render(<RuleCard {...props()} ask={{ ...card, ...answered,
    rules: [{ ...rule, decision: 'save' }, { ...fact, decision: 'save' }, { ...fact, text: 'Lint with make lint.', decision: 'edit' }] }} />);
  expect(screen.getByRole('status')).toHaveTextContent(/^1 rule and 2 facts saved\./);
  unmount();
  render(<RuleCard {...props()} ask={{ ...card, ...answered, rules: [{ ...rule, decision: 'save' }, { ...fact, decision: 'drop' }] }} />);
  expect(screen.getByRole('status')).toHaveTextContent(/^Rule saved\./);
});

it('draws the code spans of a saved fact as chips on the receipt, and keeps a rule as typed', () => {
  render(<RuleCard {...props()} ask={{ ...card, state: 'answered', answered_at: new Date().toISOString(), undoAvailable: true,
    rules: [{ ...rule, text: 'Never run `rm -rf` here.', decision: 'save' }, { ...fact, text: 'Run `make test` first.', decision: 'save' }] }} />);
  const receipt = screen.getByRole('status');
  expect(within(receipt).getByText('make test', { selector: 'code' })).toHaveClass('inline-code-chip');
  expect(receipt).toHaveTextContent('Never run `rm -rf` here. (This project) · Run make test first. (Repository · cowork-server)');
});

it('keeps a rule row as it was: quote, kind and scope, with no command line', () => {
  const { container } = render(<RuleCard {...props()} ask={{ ...card, rules: [rule] }} />);
  expect(container.querySelector('blockquote')).toHaveTextContent(rule.quote!);
  expect(container.querySelector('code')).toBeNull();
  expect(screen.getByText('This project')).toBeVisible();
  expect(screen.queryByText('Command not recorded')).toBeNull();
  expect(screen.queryByText(/Repository/)).toBeNull();
});

it('counts rules and facts apart in the heading, and names the commands in the context line', () => {
  const view = render(<RuleCard {...props()} ask={{ ...card, rules: [rule, { ...rule, text: 'Skip retries for writes.' }, fact] }} />);
  expect(screen.getByRole('heading', { name: 'Build wants to remember 2 rules and 1 fact' })).toBeVisible();
  expect(screen.getByText('from what you typed and the commands it ran · blocks nothing')).toBeVisible();
  view.unmount();
  render(<RuleCard {...props()} ask={{ ...card, rules: [fact] }} />);
  expect(screen.getByRole('heading', { name: 'Build wants to remember 1 fact' })).toBeVisible();
  // Nothing was typed for a fact-only card: its context names only the commands.
  expect(screen.getByText('from the commands it ran · blocks nothing')).toBeVisible();
});

it('names a card with facts by what it holds: Open Memories, what it wants to remember, and Fact text', async () => {
  const view = props();
  const user = userEvent.setup();
  render(<RuleCard {...view} ask={{ ...card, rules: [fact, rule] }} />);
  expect(screen.queryByRole('button', { name: 'Edit rules in Memories' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Open Memories' }));
  expect(view.onOpenMemories).toHaveBeenCalledOnce();
  expect(screen.getByText('Build has ended. You can still review what it wants to remember.')).toBeVisible();
  expect(screen.queryByText(/these rules/)).toBeNull();
  await user.click(screen.getAllByRole('button', { name: 'Edit' })[0]);
  const input = screen.getByRole('textbox', { name: 'Fact text' });
  fireEvent.change(input, { target: { value: '' } });
  expect(screen.getByRole('checkbox', { name: 'Fact text' })).toBeChecked();
  fireEvent.change(input, { target: { value: 'x'.repeat(2049) } });
  expect(screen.getByRole('alert')).toHaveTextContent('Shorten the fact to 2,048 characters or fewer.');
  // The rule beside the fact keeps its own label.
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByRole('textbox', { name: 'Rule text' })).toBeVisible();
});

it('counts lessons apart from rules on the heading and the receipt', () => {
  const lesson: RuleItem = { ...rule, slot: 'lessons', text: 'The suite needs Docker running.', rule_kind: null, replaces: null };
  const view = render(<RuleCard {...props()} ask={{ ...card, rules: [lesson] }} />);
  expect(screen.getByRole('heading', { name: 'Build wants to remember 1 lesson' })).toBeVisible();
  view.unmount();
  const mixed = render(<RuleCard {...props()} ask={{ ...card, rules: [rule, lesson, fact] }} />);
  expect(screen.getByRole('heading', { name: 'Build wants to remember 1 rule, 1 lesson, and 1 fact' })).toBeVisible();
  mixed.unmount();
  const answered = { state: 'answered' as const, answered_at: new Date().toISOString(), undoAvailable: true };
  const saved = render(<RuleCard {...props()} ask={{ ...card, ...answered, rules: [{ ...lesson, decision: 'save' }] }} />);
  expect(screen.getByRole('status')).toHaveTextContent(/^Lesson saved\./);
  saved.unmount();
  render(<RuleCard {...props()} ask={{ ...card, ...answered, rules: [{ ...lesson, decision: 'save' }, { ...fact, decision: 'save' }] }} />);
  expect(screen.getByRole('status')).toHaveTextContent(/^1 lesson and 1 fact saved\./);
});

it('keeps a rules-only heading and context line as they were', () => {
  render(<RuleCard {...props()} ask={{ ...card, rules: [rule] }} />);
  expect(screen.getByRole('heading', { name: 'Build wants to remember 1 rule' })).toBeVisible();
  expect(screen.getByText('from what you typed · blocks nothing')).toBeVisible();
  expect(screen.queryByText(/fact|commands it ran/)).toBeNull();
});

it('says that an answer from outside the window was refused, while the card still waits', () => {
  const view = render(<RuleCard {...props()} ask={{ ...card, refused_at: minutesAgo(1) }} />);
  expect(screen.getByRole('note')).toHaveTextContent(/came from outside/);
  view.rerender(<RuleCard {...props()} ask={card} />);
  expect(screen.queryByRole('note')).toBeNull();
});
