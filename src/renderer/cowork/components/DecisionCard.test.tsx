import userEvent from '@testing-library/user-event';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import DecisionCard from './DecisionCard';


afterEach(() => vi.restoreAllMocks());

const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 0, width: 0, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });

describe('DecisionCard', () => {
  it('asks on the strip while it waits, and is one line that opens once settled', () => {
    const { rerender } = render(<DecisionCard question="Run this?" actions={{ primary: { label: 'Allow' } }}>npm test</DecisionCard>);
    expect(screen.getByText('Run this?')).toBeInTheDocument();
    rerender(<DecisionCard question="Run this?" state="answered" summary="Run npm" receipt="Allowed" actions={{ primary: { label: 'Allow' } }}>npm test</DecisionCard>);
    const line = screen.getByRole('button', { name: 'Run npm Allowed' });
    expect(screen.queryByText('Run this?')).toBeNull();
    expect(screen.queryByText('npm test')).toBeNull();
    fireEvent.click(line);
    expect(screen.getByText('npm test')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  });

  it('ignores its shortcuts while the strip is scrolled out of view or behind the composer', () => {
    const allow = vi.fn();
    render(
      <div className="chat-scroller__box" style={{ '--chat-dock-height': '100px' } as React.CSSProperties}>
        <DecisionCard label="Approval" takesFocus question="Run this?" onEnter={allow} />
      </div>,
    );
    let strip = rect(520, 560);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measure(this: Element) {
      return this.classList.contains('chat-scroller__box') ? rect(0, 600) : strip;
    });
    const card = screen.getByRole('region', { name: 'Approval' });
    fireEvent.keyDown(card, { key: 'Enter' });
    strip = rect(-60, -20);
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(allow).not.toHaveBeenCalled();
    strip = rect(400, 440);
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(allow).toHaveBeenCalledOnce();
  });

  it('submits from its action and from Enter in a field, once each', async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    render(
      <DecisionCard label="Questions" onSubmit={submit} actions={{ primary: { label: 'Continue', type: 'submit' } }}>
        <input aria-label="Answer" />
      </DecisionCard>,
    );
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(screen.getByRole('textbox', { name: 'Answer' }), 'yes{Enter}');
    expect(submit).toHaveBeenCalledTimes(2);
  });
});
