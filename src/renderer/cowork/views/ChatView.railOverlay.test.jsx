// In a narrow window the task panel floats over the chat, and the titlebar
// stacks above it. The panel's own top row carries the close control then,
// so the titlebar must not show a second one beside it.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../hooks/useBreakpoint', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useBreakpoint: () => ({ ...actual.useBreakpoint(), isNarrow: true, isMobile: false, paneFloats: true }),
  };
});

import ChatView from './ChatView';
import AppTitlebar from '../components/AppTitlebar';
import { AppHeaderProvider } from '../components/appHeader';

const task = {
  id: 'conv-a',
  title: 'Alpha task',
  status: 'active',
  messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }],
};

describe('floating task panel', () => {
  it('leaves one panel toggle on screen while it is open', async () => {
    const user = userEvent.setup();
    render(
      <AppHeaderProvider>
        <AppTitlebar />
        <ChatView task={task} />
      </AppHeaderProvider>,
    );
    const titlebar = screen.getByTestId('app-titlebar');
    await user.click(await screen.findByRole('button', { name: 'Expand panel' }));

    const closes = screen.getAllByRole('button', { name: 'Collapse panel' });
    expect(closes).toHaveLength(1);
    expect(titlebar).not.toContainElement(closes[0]);

    await user.click(closes[0]);
    expect(titlebar).toContainElement(screen.getByRole('button', { name: 'Expand panel' }));
  });
});
