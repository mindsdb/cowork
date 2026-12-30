// In a narrow window the task panel floats over the chat. It hangs below the
// titlebar, as the docked panel does, so the titlebar's toggle both opens and
// closes it and the panel needs no close button of its own (which the
// titlebar, stacked above it, would cover).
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

    const close = screen.getByRole('button', { name: 'Collapse panel' });
    expect(screen.getAllByRole('button', { name: 'Collapse panel' })).toHaveLength(1);
    expect(titlebar).toContainElement(close);
    // The shared floating frame starts under the titlebar (SidePanel's is-floating).
    expect(document.querySelector('.chat-rail-aside')).toHaveClass('side-panel', 'is-floating');

    await user.click(close);
    expect(titlebar).toContainElement(screen.getByRole('button', { name: 'Expand panel' }));
  });
});
