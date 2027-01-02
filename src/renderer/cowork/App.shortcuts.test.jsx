/* App's global shortcuts give way to a control that already took the key:
   in a doc, Cmd+B bolds and Cmd+K adds a link; neither may also fold the
   sidebar or open search (found in QA, 2026-10-26). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const streams = vi.hoisted(() => ({ capture: () => () => ({ abort: () => {} }) }));

vi.mock('./api');

vi.mock('./views/ChatView', () => ({
  default: ({ task, onSend }) => (
    <div>
      <div>{`Chat task: ${task?.title || 'none'}`}</div>
      <button type="button" onClick={() => onSend?.('How many units?')}>Send</button>
    </div>
  ),
}));

vi.mock('./views/HomeView', () => ({
  default: ({ onSend }) => (
    <button type="button" onClick={() => onSend?.('Build a stock page')}>Send from home</button>
  ),
}));

vi.mock('./views/ProjectsView', () => ({
  default: ({ tasks, onSelectTask }) => (
    <div>
      {(tasks || []).map((t) => (
        <button key={t.id} type="button" onClick={() => onSelectTask(t.id)}>
          {`Open task ${t.title}`}
        </button>
      ))}
    </div>
  ),
}));

vi.mock('../platform/host');

import App from './App';
import { host } from '../platform/host';
import { fetchSessions, fetchSession, fetchSessionResult, fetchOlderMessages, fetchProjects, streamMessage, streamNewSession } from './api';

fetchSessions.mockImplementation(async () => [
  { id: 'conv-a', title: 'Stock task', messages: [], status: 'idle' },
  { id: 'conv-b', title: 'Sales task', messages: [], status: 'idle' },
]);
fetchSession.mockImplementation(async (id) => ({ id, messages: [] }));
fetchSessionResult.mockImplementation(async (id) => ({ status: 'ok', task: { id, messages: [] } }));
fetchOlderMessages.mockImplementation(async () => null);
fetchProjects.mockImplementation(async () => [{ id: 'proj-general', name: 'general', path: '/tmp/general' }]);
streamMessage.mockImplementation(streams.capture());
streamNewSession.mockImplementation(streams.capture());

const press = (key, prevented) => act(() => {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const ev = new KeyboardEvent('keydown', { key, metaKey: true, bubbles: true, cancelable: true });
  if (prevented) target.addEventListener('keydown', (e) => e.preventDefault());
  target.dispatchEvent(ev);
  target.remove();
});

describe('global shortcuts', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
    localStorage.clear();
  });

  it('opens search on Cmd+K, unless the focused control already took the key', async () => {
    render(<App />);
    await screen.findByRole('button', { name: 'Send from home' });
    press('k', true);
    expect(screen.queryByRole('dialog', { name: /search/i })).toBeNull();
    press('k', false);
    expect(await screen.findByRole('dialog', { name: /search/i })).toBeInTheDocument();
  });

  it.each([
    ['off a Mac takes Ctrl+Shift chords from a focused terminal and leaves it the plain ones', false, { ctrlKey: true, shiftKey: true }, { ctrlKey: true }],
    ['on a Mac takes Cmd chords from a focused terminal and leaves it Ctrl+Shift', true, { metaKey: true }, { ctrlKey: true, shiftKey: true }],
  ])('%s', async (_, mac, own, others) => {
    const platform = vi.spyOn(host, 'isMac').mockReturnValue(mac);
    const terminal = document.createElement('div');
    terminal.className = 'xterm';
    const shell = document.createElement('textarea');
    terminal.append(shell);
    document.body.append(terminal);
    const chord = (key, code, held) => fireEvent.keyDown(shell, { key: held.shiftKey ? key.toUpperCase() : key, code, ...held });
    const sidebar = () => screen.queryByRole('button', { name: 'Collapse sidebar' });
    try {
      render(<App />);
      await screen.findByRole('button', { name: 'Send from home' });
      expect(sidebar()).not.toBeNull();
      chord('b', 'KeyB', others);
      chord('k', 'KeyK', others);
      expect(sidebar()).not.toBeNull();
      expect(screen.queryByRole('dialog', { name: /search/i })).toBeNull();

      expect(chord('b', 'KeyB', own)).toBe(false);
      expect(sidebar()).toBeNull();
      expect(chord('n', 'KeyN', own)).toBe(false);
      /* On a Russian keyboard off a Mac, B's key types И. */
      if (!mac) {
        expect(chord('и', 'KeyB', own)).toBe(false);
        expect(sidebar()).not.toBeNull();
      }
      expect(chord('k', 'KeyK', own)).toBe(false);
      expect(await screen.findByRole('dialog', { name: /search/i })).toBeInTheDocument();
      /* Outside a terminal off a Mac, Shift still makes another chord. */
      if (!mac) expect(fireEvent.keyDown(document.body, { key: 'B', code: 'KeyB', ctrlKey: true, shiftKey: true })).toBe(true);
    } finally {
      terminal.remove();
      platform.mockRestore();
    }
  });

  it('reads the letter from the key off a Mac, so a Russian keyboard opens search on Ctrl+K', async () => {
    const platform = vi.spyOn(host, 'isMac').mockReturnValue(false);
    try {
      render(<App />);
      await screen.findByRole('button', { name: 'Send from home' });
      expect(fireEvent.keyDown(document.body, { key: 'л', code: 'KeyK', keyCode: 75, ctrlKey: true })).toBe(false);
      expect(await screen.findByRole('dialog', { name: /search/i })).toBeInTheDocument();
    } finally { platform.mockRestore(); }
  });
});
