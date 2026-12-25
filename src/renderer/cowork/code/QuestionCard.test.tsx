import userEvent from '@testing-library/user-event';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { QuestionCard } from './QuestionCard';

const question = (id: string, over = {}) => ({
  id, header: id, question: `Which ${id}?`, isOther: false, isSecret: false,
  options: [{ label: 'Tabs', description: 'One at a time' }, { label: 'List', description: '' }], ...over,
});

function show(questions: ReturnType<typeof question>[]) {
  const onAnswer = vi.fn(async () => {});
  render(<QuestionCard pending={{ id: 'p1', questions }} busy={false} onAnswer={onAnswer} />);
  return onAnswer;
}

describe('QuestionCard', () => {
  it('sends a single question on the click that picks its option', async () => {
    const onAnswer = show([question('layout')]);
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Tabs One at a time' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ layout: ['Tabs'] });
  });

  it('waits for Continue when there are several questions', async () => {
    const onAnswer = show([question('layout'), question('theme')]);
    const [layout] = screen.getAllByRole('button', { name: 'List' });
    await userEvent.click(layout);
    expect(layout).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await userEvent.click(screen.getAllByRole('button', { name: /Tabs/ })[1]);
    expect(onAnswer).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ layout: ['List'], theme: ['Tabs'] });
  });

  it('takes a typed answer, and keeps a private one hidden with no options', async () => {
    const onAnswer = show([question('token', { isSecret: true })]);
    expect(screen.queryByRole('button', { name: /Tabs/ })).toBeNull();
    const field = screen.getByLabelText('Private answer');
    expect(field).toHaveAttribute('type', 'password');
    await userEvent.type(field, 'abc{Enter}');
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith({ token: ['abc'] });
  });
});
