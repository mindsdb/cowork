import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FactoryAskCards } from './FactoryAskCards';
import type { FactoryAsk } from './types';
import { DRAFT_PR, draftPrAsk } from '../inbox/inboxFixtures';

const onAnswer = vi.fn(async () => {});
const onOpenTerminal = vi.fn();
const list = (asks: FactoryAsk[], layout: 'cards' | 'rows' = 'cards') => <FactoryAskCards asks={asks} layout={layout}
  workItemTitle={() => 'Login flake'} onAnswer={onAnswer} onOpenTerminal={onOpenTerminal} />;
const QUESTION = 'Push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork into staging?';
const AGENT_LINE = 'Build finished its tasks, and the tests pass. Nothing reaches GitHub until you allow it.';
/* An element whose whole text reads `text`, line breaks included. */
const whole = (tag: string, text: string) => (_: string, element: Element | null) => element?.tagName === tag && element.textContent === text;

afterEach(() => { vi.clearAllMocks(); });

describe('a draft PR card', () => {
  it('asks to push the branch and open the PR, with its title, its whole body and the agent that asks', () => {
    render(list([draftPrAsk('draft')]));
    const card = screen.getByRole('article');
    const question = screen.getByText(whole('H3', QUESTION));
    expect(within(question).getByText(DRAFT_PR.head).tagName).toBe('CODE');
    expect(screen.getByText('Fix the flaky login test')).toBeVisible();
    expect(screen.getByText(whole('P', DRAFT_PR.body))).toBeVisible();
    expect(screen.getByText(AGENT_LINE)).toBeVisible();
    expect(screen.queryByText(/^Merges after/)).toBeNull();
    /* The open card draws no who-line, and nothing folds it. */
    expect(card.querySelector('.factory-ask__line')).toBeNull();
    const deny = screen.getByRole('button', { name: 'Deny' });
    const allow = screen.getByRole('button', { name: 'Allow once' });
    expect(deny.compareDocumentPosition(allow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(allow).toHaveTextContent('Allow once⌘↵');
    expect(allow).toHaveAttribute('aria-keyshortcuts', 'Meta+Enter');
    expect(card).toHaveClass('factory-ask--draft-pr');
  });

  it.each([['review', 'Review'], ['debug', 'Debug']] as const)("names %s as the agent that asks", (agent, name) => {
    render(list([draftPrAsk('draft', {}, { agent })]));
    expect(screen.getByText(`${name} finished its tasks, and the tests pass. Nothing reaches GitHub until you allow it.`)).toBeVisible();
  });

  it('names the PRs that merge first', () => {
    render(list([draftPrAsk('draft', {}, { merge_after: ['mindsdb/cowork-server#12', 'mindsdb/cowork-server#14'] })]));
    expect(screen.getByText('Merges after mindsdb/cowork-server#12 and mindsdb/cowork-server#14')).toBeVisible();
  });

  it('shows no body line for an empty body', () => {
    const { container } = render(list([draftPrAsk('draft', {}, { body: '' })]));
    expect(container.querySelector('.factory-ask__pr-body')).toBeNull();
    expect(screen.getByText(AGENT_LINE)).toBeVisible();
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
    render(list([draftPrAsk('draft')]));
    await userEvent.click(screen.getByRole('button', { name: button }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('draft', body);
  });

  it('allows once on ⌘↵, and Esc leaves the card and its PR showing', async () => {
    render(list([draftPrAsk('draft')]));
    screen.getByRole('article').focus();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByText(whole('P', DRAFT_PR.body))).toBeVisible();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeVisible();
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('draft', { decision: 'allow_once' });
  });

  it.each([
    ['answerable only in its tab', { answerable_in: ['tab'] as FactoryAsk['answerable_in'] }],
    ['secret', { secret: true }],
  ])('shows no buttons when it is %s', (_label, fields) => {
    render(list([draftPrAsk('draft', fields)]));
    expect(screen.getByText(whole('H3', QUESTION))).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it("offers the agent's Terminal when only its tab can answer", async () => {
    render(list([draftPrAsk('draft', { answerable_in: ['tab'], session_id: 'b1' })]));
    await userEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
    expect(onOpenTerminal).toHaveBeenCalledExactlyOnceWith('b1', 'p1');
  });

  it('stays a whole card where the other open asks are rows', () => {
    render(list([draftPrAsk('draft'), draftPrAsk('other', { kind: 'permission', draft_pr: undefined, summary: 'Run npm test?',
      grant: { type: 'command', command: 'npm test', paths: [], hosts: [], remember: null } })], 'rows'));
    expect(screen.getByText(whole('P', DRAFT_PR.body))).toBeVisible();
    expect(screen.getByText(AGENT_LINE)).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(2);
    /* The permission is the rows' one row; the draft PR card stands above them. */
    const rows = screen.getByRole('region', { name: '1 waiting on you' });
    expect(rows).toBeVisible();
    const [card] = screen.getAllByRole('article');
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(card.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('leaves the rows for the History once answered', () => {
    render(list([draftPrAsk('draft', { state: 'answered', decision: 'allow_once', answered_at: '2026-12-02T11:05:00Z' })], 'rows'));
    expect(screen.queryByText(AGENT_LINE)).toBeNull();
    expect(screen.queryAllByRole('article')).toHaveLength(0);
  });

  it.each([
    ['allow_once', 'Allowed once by you'],
    ['deny', 'Denied by you'],
  ])('reads %s once answered, with its PR still showing and no buttons', (decision, state) => {
    render(list([draftPrAsk('draft', { state: 'answered', decision, work_item_id: '12' })]));
    expect(screen.getByText(`Build · Login flake · ${state}`)).toBeVisible();
    expect(screen.getByText(whole('P', DRAFT_PR.body))).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  });
});
