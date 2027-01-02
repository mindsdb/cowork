import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FactoryAskCards } from './FactoryAskCards';
import { AskCardCompact } from './askCardCompact';
import type { AskOption, FactoryAsk } from './types';

/* The compact look a host asks for (AskCardCompact): a lone one-pick
   question draws "Build asks" with its wait, its options as boxes, and a
   one-line typed answer that sends on Enter, with no Send answer. Every other
   question keeps the full card, and so does every host that doesn't ask. */

const base: FactoryAsk = {
  ask_id: 'first', kind: 'question', project_id: 'demo', session_id: 'build-2', agent_name: 'build-2', source: 'mcp',
  expiry_effect: 'no_answer', work_item_id: '12', summary: 'Which side?', opened_at: '2026-12-01T09:30:00Z',
  state: 'open', grant: null, questions: [{ text: 'Which side?', options: [], multi_select: false, is_other: true }],
  secret: false, answerable_in: ['inbox', 'tab'], expires_at: null, decision: null,
  sent_at: null, refused_at: null, repeatedly_asking: false, repeatedly_asking_until: null, queue_blocked: false,
};
/* Options as a Factory MCP question carries them: labels with no description. */
const choices = (...labels: string[]): AskOption[] => labels.map(label => ({ label, description: null }));
const agentQuestion: FactoryAsk = {
  ...base, questions: [{ text: 'Which side?', options: [{ label: 'left', description: 'Keep our edit' }, ...choices('right')],
    multi_select: false, is_other: true }],
};
const antonQuestion: FactoryAsk = {
  ...base, source: 'anton_stream', harness: 'anton', session_id: 'conv-1', agent_name: 'Anton', conversation_id: 'conv-1',
  question_id: 'ask:1', summary: 'Which database?', expiry_effect: 'model_told', expires_at: new Date(Date.now() + 4 * 60_000).toISOString(),
  questions: [{ text: 'Which database?', multi_select: false, is_other: true, options: [
    { label: 'Postgres', description: null, value: 'pg' }, { label: 'MySQL', description: null, value: 'my' }] }],
};
const onAnswer = vi.fn(async () => {});
const onOpenTerminal = vi.fn();
const cards = (asks: FactoryAsk[]) => <FactoryAskCards asks={asks} agentName={() => 'Build'} workItemTitle={() => 'Add retry to sync job'}
  onAnswer={onAnswer} onOpenTerminal={onOpenTerminal} />;
const compactCards = (asks: FactoryAsk[]) => <AskCardCompact.Provider value>{cards(asks)}</AskCardCompact.Provider>;

afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

describe('Compact ask card', () => {
  it('draws a lone one-pick question with who asks, its wait, option boxes and a typed answer, and no Send answer', () => {
    const { container } = render(compactCards([agentQuestion]));
    const card = container.querySelector('article')!;
    expect(card).toHaveClass('factory-ask', 'factory-ask--compact');
    const head = container.querySelector('.factory-ask__compact-head')!;
    expect(head).toHaveTextContent(/^Build asks/);
    expect(head.querySelector('.factory-ask__wait')).not.toBeNull();
    /* The line that folds the card gives way to the compact heading. */
    expect(screen.queryByRole('button', { name: 'Build · Add retry to sync job' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Which side?' })).toBeVisible();
    expect(screen.getAllByText('Which side?')).toHaveLength(1);
    const group = screen.getByRole('group', { name: 'Which side?' });
    const options = within(group).getAllByRole('button');
    expect(options).toHaveLength(2);
    expect(options.every(option => option.classList.contains('factory-ask__compact-option'))).toBe(true);
    expect(options[0].parentElement).toHaveClass('factory-ask__compact-options');
    /* The option keeps its label as its name and its description as its description. */
    expect(within(group).getByRole('button', { name: 'left' })).toHaveAccessibleDescription('Keep our edit');
    expect(within(group).getByRole('button', { name: 'right' })).toBeVisible();
    const input = within(group).getByRole('textbox', { name: 'Your answer' });
    expect(input.tagName).toBe('INPUT');
    expect(input).toHaveAttribute('placeholder', 'Type something');
    expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();
  });

  it('sends a picked option once', async () => {
    render(compactCards([agentQuestion]));
    await userEvent.click(screen.getByRole('button', { name: 'right' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(agentQuestion.ask_id, { answers: [{ index: 0, values: ['right'], text: null }] });
  });

  it('sends the typed answer once on Enter, and not on Shift+Enter, an empty field or a composing Enter', async () => {
    render(compactCards([agentQuestion]));
    const input = screen.getByRole('textbox', { name: 'Your answer' });
    await userEvent.click(input);
    await userEvent.keyboard('{Enter}');
    await userEvent.type(input, '   ');
    await userEvent.keyboard('{Enter}');
    expect(onAnswer).not.toHaveBeenCalled();
    await userEvent.clear(input);
    await userEvent.type(input, 'Both, merged');
    await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onAnswer).not.toHaveBeenCalled();
    await userEvent.keyboard('{Enter}');
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(agentQuestion.ask_id, { answers: [{ index: 0, values: [], text: 'Both, merged' }] });
  });

  it('keeps More time on a compact Anton question, and a pick sends its value', async () => {
    render(compactCards([antonQuestion]));
    expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();
    expect(screen.getByRole('button', { name: 'More time' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toHaveAttribute('placeholder', 'Type something');
    await userEvent.click(screen.getByRole('button', { name: 'Postgres' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(antonQuestion.ask_id, { answers: [{ index: 0, values: ['pg'], text: null }] });
  });

  it('keeps the full card and its Send answer for a set of questions and a several-pick question', () => {
    const set: FactoryAsk = { ...agentQuestion, summary: 'Two choices', questions: [
      { text: 'Which side?', options: choices('left', 'right'), multi_select: false, is_other: false },
      { text: 'Which branch?', options: choices('main', 'release'), multi_select: false, is_other: false }] };
    const several: FactoryAsk = { ...agentQuestion, ask_id: 'second', summary: 'Which branches?',
      questions: [{ text: 'Which branches?', options: choices('main', 'release'), multi_select: true, is_other: true }] };
    const { container } = render(compactCards([set, several]));
    expect(container.querySelector('.factory-ask--compact')).toBeNull();
    expect(container.querySelector('.factory-ask__compact-head')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Send answer' })).toHaveLength(2);
    expect(screen.queryByPlaceholderText('Type something')).toBeNull();
  });

  it('leaves the card as it was outside a host that asks for the compact look', () => {
    const { container } = render(cards([agentQuestion]));
    expect(container.querySelector('.factory-ask--compact')).toBeNull();
    expect(screen.queryByText(/Build asks/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Build · Add retry to sync job' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Send answer' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'left' })).toHaveClass('btn');
    expect(screen.getByRole('textbox', { name: 'Your answer' }).tagName).toBe('TEXTAREA');
    expect(screen.queryByPlaceholderText('Type something')).toBeNull();
  });
});
