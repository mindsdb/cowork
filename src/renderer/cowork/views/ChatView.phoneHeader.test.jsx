import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';

vi.mock('../../platform/host', () => ({
  host: {
    isElectron: false,
    isMac: () => false,
    getApiOrigin: () => 'http://localhost:1',
    openPath: vi.fn(),
    openExternal: vi.fn(),
  },
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));

import ChatView from './ChatView';
import { OPEN_TASK_MENU_EVENT } from '../components/MobileShell';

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

// On a phone the top bar (MobileShell) names the task and opens its menu, so
// the chat drops its own breadcrumb header and starts with the conversation.
describe('ChatView on a phone', () => {
  it('has no breadcrumb header, and the top bar title opens the task menu', () => {
    setWidth(390);
    render(<ChatView task={task} onSend={vi.fn()} onDeleteTask={vi.fn()} />);
    expect(screen.getByText('Here they are.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Projects' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /delete/i })).toBeNull();

    act(() => {
      window.dispatchEvent(new CustomEvent(OPEN_TASK_MENU_EVENT, { detail: { rect: { top: 0, left: 0, bottom: 40, right: 200, width: 200, height: 40 } } }));
    });
    expect(screen.getByRole('menuitem', { name: /delete/i })).toBeTruthy();
  });

  it('keeps the breadcrumb header on a wider screen, where the top bar event does nothing', () => {
    setWidth(1280);
    render(<ChatView task={task} onSend={vi.fn()} onDeleteTask={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Projects' })).toBeTruthy();
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_TASK_MENU_EVENT, { detail: {} })); });
    expect(screen.queryByRole('menuitem', { name: /delete/i })).toBeNull();
  });
});
