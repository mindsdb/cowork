// The composer lip in chat: what stops the next message, then the queue.
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../platform/host', () => ({
  host: { isElectron: false, isMac: () => false, getApiOrigin: () => 'http://localhost:1', openPath: vi.fn(), openExternal: vi.fn() },
  getVersionInfo: vi.fn(async () => ({ app: '1.2.3', ui: null, source: 'bundled', buildKind: null })),
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));

import ChatView from './ChatView';

const user = (content) => ({ role: 'user', content });
const error = (code, extra) => ({ role: 'error', code, content: 'x', ...extra });
const chat = (messages, props) => (
  <ChatView task={{ id: 'conv-a', title: 'Alpha task', status: 'active', messages }} onSend={vi.fn()} {...props} />
);
const lip = () => document.querySelector('.composer-lip');

describe('the composer lip', () => {
  it('holds a stop that lasts, and leaves a line where the turn stopped', () => {
    render(chat([user('hi'), error('token_limit')]));
    expect(lip()).toHaveTextContent('Task stopped');
    expect(screen.getByText('Stopped here')).toBeInTheDocument();
  });

  it('drops the stop once a message goes out, keeping what happened in the transcript', () => {
    const { rerender } = render(chat([user('hi'), error('token_limit')]));
    rerender(chat([user('hi'), error('token_limit'), user('again'), { role: '_streaming', content: '', steps: [], streamStatus: 'in_progress' }]));
    expect(lip()).toBeNull();
    expect(screen.getByText('Task stopped')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add funds' })).toBeNull();
  });

  it('keeps a one-off failure in the transcript', () => {
    render(chat([user('hi'), error('turn_lost')]));
    expect(lip()).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('drops a stop about the model when the person picks another', () => {
    const messages = [user('hi'), error('model_not_found', { failedModel: 'gone' })];
    const { rerender } = render(chat(messages, { model: 'gone' }));
    expect(lip()).not.toBeNull();
    rerender(chat(messages, { model: 'other' }));
    expect(lip()).toBeNull();
  });

  it('drops a stop whose wait is over', () => {
    render(chat([user('hi'), error('included_allowance_exhausted', { resetAt: '2020-01-01T00:00:00Z' })]));
    expect(lip()).toBeNull();
  });

  it('shows the stop first and steps to the queue behind it and back', () => {
    render(chat([user('hi'), error('token_limit')], { queuedMessages: [{ id: 'q1', text: 'then this' }] }));
    expect(lip()).toBeVisible();
    expect(screen.queryByTestId('queued-chip')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more notice' }));
    expect(screen.getByTestId('queued-chip')).toHaveTextContent('then this');
    expect(lip()).not.toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show 1 more notice' }));
    expect(lip()).toBeVisible();
    expect(screen.queryByTestId('queued-chip')).toBeNull();
  });
});
