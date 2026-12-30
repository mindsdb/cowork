import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../platform/host', () => ({
  host: {
    isElectron: false,
    isMac: () => false,
    hasWindowButtonOverlay: () => false,
    getApiOrigin: () => 'http://localhost:1',
    openPath: vi.fn(),
    openExternal: vi.fn(),
  },
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));

import ChatView from './ChatView';
import MobileShell from '../components/MobileShell';

const task = {
  id: 'conv-a',
  title: 'What are the type of questions',
  status: 'idle',
  messages: [
    { role: 'user', content: 'What are the type of questions?' },
    { role: 'assistant', content: 'Here they are.' },
  ],
};

const setWidth = (width) => act(() => {
  window.innerWidth = width;
  window.dispatchEvent(new Event('resize'));
});

let wide;
beforeEach(() => { wide = window.innerWidth; });
afterEach(() => setWidth(wide));

describe('ChatView on a phone', () => {
  it('opens the task menu from the single mobile header and keeps the call in the corner', () => {
    setWidth(390);
    const { container } = render(
      <MobileShell route="task" currentTask={task} tasks={[task]} projects={[]} artifacts={[]} scheduled={[]}
        callShortcut={{ label: 'Call Anton', onClick: vi.fn() }} onShowBrowser={vi.fn()}>
        <ChatView task={task} onSend={vi.fn()} onDeleteTask={vi.fn()} />
      </MobileShell>,
    );
    expect(screen.getByText('Here they are.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Projects' })).toBeNull();
    expect(screen.queryByRole('button', { name: /switch to (light|dark) mode/i })).toBeNull();
    const top = container.querySelector('.mshell__top');
    expect([...top.querySelectorAll('button')].slice(-2).map(b => b.getAttribute('aria-label')))
      .toEqual(['Show browser', 'Call Anton']);
    expect(screen.queryByRole('menuitem', { name: /delete/i })).toBeNull();
    fireEvent.click(within(top).getByRole('button', { name: 'Task menu' }));
    expect(screen.getByRole('menuitem', { name: /delete/i })).toBeTruthy();
  });

  it('keeps the breadcrumb header on a wider screen', () => {
    setWidth(1280);
    render(<ChatView task={task} onSend={vi.fn()} onDeleteTask={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Projects' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /delete/i })).toBeNull();
  });
});
