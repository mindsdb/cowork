// There's no in-page fallback left for "+ Connect" once onConnectNew is
// omitted — a caller that forgets to wire it up gets a CTA that silently
// does nothing. This pins the loud-failure behavior instead.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('../api', () => ({
  CONNECTIONS_VAULT_KEEP: '__KEEP__',
  deleteDatasource: vi.fn(),
  fetchConnector: vi.fn(() => Promise.resolve(null)),
  fetchDatasources: vi.fn(() => Promise.resolve({ connections: [] })),
  fetchSavedConnection: vi.fn(() => Promise.resolve(null)),
}));
vi.mock('../../platform/host', () => ({
  host: { isWeb: false, isMac: () => false, isElectron: true, openExternal: vi.fn(), keychainRevoke: vi.fn() },
}));

import CustomizeView from './CustomizeView';

const CONNECTIONS = [
  { engine: 'gmail', name: 'gmail-3ce87a', label: 'Gmail', user_label: null, display_name: null },
];

describe('CustomizeView without onConnectNew', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    console.error.mockRestore();
  });

  it('keeps Connect available across renders without a connectors list', () => {
    const { rerender } = render(<CustomizeView />);
    rerender(<CustomizeView />);
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
  });

  it('logs an error instead of silently doing nothing when the Connect CTA is clicked', () => {
    render(<CustomizeView connectors={CONNECTIONS} />);

    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));

    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('customizeview_rendered_without_onconnectnew'),
    );
  });
});
