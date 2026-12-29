// ENG-5106 — back on Connectors after connecting one from outside a chat:
// the connection made glows for a moment, and the page does not reopen the
// picker as if there were none.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const OLD = { engine: 'github', name: 'github-1', label: 'GitHub' };
const NEW = { engine: 'gmail', name: 'gmail-2', label: 'Gmail' };
const listed = vi.hoisted(() => ({ connections: [] }));

vi.mock('../api', () => ({
  CONNECTIONS_VAULT_KEEP: '__KEEP__',
  deleteDatasource: vi.fn(),
  fetchConnector: vi.fn(() => Promise.resolve(null)),
  fetchDatasources: vi.fn(() => Promise.resolve({ connections: listed.connections })),
  fetchSavedConnection: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('../../platform/host', () => ({
  host: { isWeb: false, isMac: () => false, isElectron: true, openExternal: vi.fn(), keychainRevoke: vi.fn() },
}));

import CustomizeView, { connectionKey } from './CustomizeView';

const card = (name) => screen.getByText(name).closest('article');

afterEach(() => { vi.useRealTimers(); listed.connections = []; });

describe('Connectors after a connect', () => {
  it('tells Connect what is already here', async () => {
    listed.connections = [OLD];
    const onConnectNew = vi.fn();
    render(<CustomizeView connectors={[OLD]} onConnectNew={onConnectNew} />);
    await userEvent.click(screen.getByRole('button', { name: 'Connect', exact: true }));
    expect(onConnectNew).toHaveBeenCalledWith({ known: [connectionKey(OLD)] });
  });

  it('makes the new connection glow, then says it is done', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listed.connections = [OLD, NEW];
    const onHighlightDone = vi.fn();
    render(<CustomizeView connectors={[OLD, NEW]} highlight={{ known: [connectionKey(OLD)] }} onHighlightDone={onHighlightDone} />);
    expect(card('Gmail').hasAttribute('data-just-connected')).toBe(true);
    expect(card('GitHub').hasAttribute('data-just-connected')).toBe(false);
    await act(async () => { vi.advanceTimersByTime(3300); });
    expect(onHighlightDone).toHaveBeenCalledTimes(1);
  });

  it('makes a reconnected connection glow by its name', () => {
    listed.connections = [OLD, NEW];
    render(<CustomizeView connectors={[OLD, NEW]} highlight={{ name: 'github-1' }} />);
    expect(card('GitHub').hasAttribute('data-just-connected')).toBe(true);
    expect(card('Gmail').hasAttribute('data-just-connected')).toBe(false);
  });

  it('makes only the reconnected engine glow when two share a name', () => {
    const twin = { engine: 'gmail', name: 'github-1', label: 'Gmail' };
    listed.connections = [OLD, twin];
    render(<CustomizeView connectors={[OLD, twin]} highlight={{ name: 'github-1', engine: 'github' }} />);
    expect(card('GitHub').hasAttribute('data-just-connected')).toBe(true);
    expect(card('Gmail').hasAttribute('data-just-connected')).toBe(false);
  });

  it('opens no picker on the way back, even with nothing listed yet', async () => {
    const onConnectNew = vi.fn();
    render(<CustomizeView connectors={[]} onConnectNew={onConnectNew} highlight={{ known: [] }} />);
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    expect(onConnectNew).not.toHaveBeenCalled();
  });

  it('still opens the picker for a first visit with nothing connected', async () => {
    const onConnectNew = vi.fn();
    render(<CustomizeView connectors={[]} onConnectNew={onConnectNew} />);
    await waitFor(() => expect(onConnectNew).toHaveBeenCalledTimes(1));
  });
});

describe('connectionKey', () => {
  it('tells apart two databases colleagues shared under one name', () => {
    const a = { engine: 'postgres', name: 'Sales', datasourceId: 69, sharedWithYou: true };
    const b = { engine: 'postgres', name: 'Sales', datasourceId: 71, sharedWithYou: true };
    expect(connectionKey(a)).not.toBe(connectionKey(b));
  });
});
