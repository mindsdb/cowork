// Database connections other members share with the caller, on the
// connections page: their own section, the access pill, and a read-only
// panel with nothing to change and no connection details to see.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setOrgMode } from '../../lib/orgMode';

const api = vi.hoisted(() => ({
  listDatasourceConnections: vi.fn(),
  listSharedDatasourceConnections: vi.fn(),
  deleteDatasourceConnection: vi.fn(),
  retryDatasourceValidation: vi.fn(),
  deleteDatasource: vi.fn(),
  fetchDatasources: vi.fn(async () => ({ connections: [] })),
  fetchConnector: vi.fn(),
  fetchSavedConnection: vi.fn(),
}));
vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal()), ...api }));
vi.mock('../../platform/host', async (importOriginal) => ({
  ...(await importOriginal()),
  host: { isMac: () => false, isElectron: false, isWeb: true, getApiOrigin: () => 'http://x', getAccessToken: async () => null, openExternal: vi.fn() },
}));
vi.mock('../hooks/useOrgSharing', async (importOriginal) => ({
  ...(await importOriginal()),
  useSharingOrgName: (active) => (active ? 'Acme' : null),
}));

import CustomizeView from './CustomizeView';

// Opens a connection item's ⋮ menu and picks an entry; the menu is portaled, so the entry is found page-wide.
async function pickFromMenu(card, item) {
  await userEvent.click(within(card).getByRole('button', { name: /^More for / }));
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
}

const NOBODY = { org_allowed: false, allowed_team_ids: [], allowed_user_ids: [] };
const OWN_SALES = {
  id: 80, connector_id: 'postgres', method: 'host-port', name: 'Sales', status: 'verified',
  credential_version: 1, revision: 2, host_masked: 'db.***.example.com', port: 5432, database: 'sales',
  username: 'readonly', tls_mode: 'system', audience: NOBODY, editable: true, managed_by: 'person',
};
// The relay's shared shape. Extra fields here stand for what a careless server
// might add: the page must still show none of them.
const SHARED_SALES = {
  id: 69, connector_id: 'postgres', name: 'Sales', description: 'Orders and refunds',
  status: 'verified', audience: { ...NOBODY, org_allowed: true }, editable: false,
  host_masked: 'leak.***.example.com', username: 'leaked_user',
};

beforeEach(() => {
  setOrgMode(true);
  api.listDatasourceConnections.mockResolvedValue([OWN_SALES]);
  api.listSharedDatasourceConnections.mockResolvedValue({ sharedWithYou: [SHARED_SALES], sharing: null });
});

afterEach(() => {
  setOrgMode(false);
  vi.clearAllMocks();
});

describe('connections shared with you', () => {
  it('lists them under "Shared with you", apart from your own of the same name', async () => {
    render(<CustomizeView connectors={[]} />);

    const shared = await screen.findByRole('region', { name: 'Shared with you' });
    const yours = screen.getByRole('region', { name: 'Yours' });
    expect(within(shared).getByRole('button', { name: /View Postgres: Sales/i })).toBeInTheDocument();
    expect(within(yours).getByRole('button', { name: /Manage Postgres: Sales/i })).toBeInTheDocument();
  });

  it('wears who may use it: everyone at the org on the shared one, only you on yours', async () => {
    render(<CustomizeView connectors={[]} />);

    const shared = await screen.findByRole('region', { name: 'Shared with you' });
    const yours = screen.getByRole('region', { name: 'Yours' });
    expect(within(shared).getByTestId('connection-access')).toHaveAttribute('data-access', 'org');
    expect(within(yours).getByTestId('connection-access')).toHaveAttribute('data-access', 'private');
  });

  it('offers no Disconnect on a shared card', async () => {
    render(<CustomizeView connectors={[]} />);

    const shared = await screen.findByRole('region', { name: 'Shared with you' });
    const yours = screen.getByRole('region', { name: 'Yours' });
    expect(within(shared).queryByRole('button', { name: /^More for / })).toBeNull();
    await pickFromMenu(yours, 'Disconnect');
    expect(await screen.findByRole('dialog', { name: /^Disconnect/ })).toBeInTheDocument();
  });

  it('opens read-only: name, description, type and status, and nothing to change or see behind it', async () => {
    render(<CustomizeView connectors={[]} />);
    const shared = await screen.findByRole('region', { name: 'Shared with you' });
    await userEvent.click(within(shared).getByRole('button', { name: /View Postgres: Sales/i }));

    const panel = screen.getByRole('dialog', { name: /Sales/ });
    expect(within(panel).getByText('Orders and refunds')).toBeInTheDocument();
    expect(within(panel).getByText(/you can't see its connection details or change it/i)).toBeInTheDocument();
    expect(within(panel).getByTestId('datasource-access')).toHaveAttribute('data-access', 'org');
    for (const name of [/Edit/i, /Remove/i, /Try again/i]) {
      expect(within(panel).queryByRole('button', { name })).toBeNull();
    }
    expect(panel.textContent).not.toMatch(/leak|leaked_user|Host|Username|password/i);
  });

  it('is one grid as before when nothing is shared with you', async () => {
    api.listSharedDatasourceConnections.mockResolvedValue({ sharedWithYou: [], sharing: null });
    render(<CustomizeView connectors={[]} />);

    expect(await screen.findByRole('button', { name: /Manage Postgres: Sales/i })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Yours' })).toBeNull();
  });

  it('shows no pill while sharing is off and the list carries no audience', async () => {
    const { audience, editable, managed_by, ...plain } = OWN_SALES;
    void audience; void editable; void managed_by;
    api.listDatasourceConnections.mockResolvedValue([plain]);
    api.listSharedDatasourceConnections.mockResolvedValue({ sharedWithYou: [], sharing: null });
    render(<CustomizeView connectors={[]} />);

    expect(await screen.findByRole('button', { name: /Manage Postgres: Sales/i })).toBeInTheDocument();
    expect(screen.queryByTestId('connection-access')).toBeNull();
  });

  it('still lists what is shared with you when your own list fails', async () => {
    api.listDatasourceConnections.mockRejectedValue(new Error('down'));
    render(<CustomizeView connectors={[]} />);

    const shared = await screen.findByRole('region', { name: 'Shared with you' });
    expect(within(shared).getByRole('button', { name: /View Postgres: Sales/i })).toBeInTheDocument();
  });

  it('never glows a shared card as just connected by you', async () => {
    // Back from connecting one, with nothing known before: every own card is new.
    render(<CustomizeView connectors={[]} highlight={{ known: [] }} onHighlightDone={() => {}} />);

    const shared = await screen.findByRole('region', { name: 'Shared with you' });
    const yours = screen.getByRole('region', { name: 'Yours' });
    expect(within(shared).getByRole('article')).not.toHaveAttribute('data-just-connected');
    expect(within(yours).getByRole('article')).toHaveAttribute('data-just-connected');
  });
});

const MEMBER = { can_share: true };

describe('the Share button', () => {
  it('is on your own card when auth says you may share, and opens the share dialog', async () => {
    api.listSharedDatasourceConnections.mockResolvedValue({ sharedWithYou: [SHARED_SALES], sharing: MEMBER });
    render(<CustomizeView connectors={[]} />);

    const yours = await screen.findByRole('region', { name: 'Yours' });
    const shared = screen.getByRole('region', { name: 'Shared with you' });
    expect(within(shared).queryByRole('button', { name: /^More for / })).toBeNull();
    await pickFromMenu(yours, 'Share');
    expect(await screen.findByRole('dialog', { name: 'Share Sales' })).toBeInTheDocument();
  });

  it.each([
    ['auth says you may not', { ...MEMBER, can_share: false }],
    ['auth could not say, or sharing is off', null],
  ])('is not there when %s', async (_, sharing) => {
    api.listSharedDatasourceConnections.mockResolvedValue({ sharedWithYou: [], sharing });
    render(<CustomizeView connectors={[]} />);

    const card = (await screen.findByRole('button', { name: /Manage Postgres: Sales/i })).closest('article');
    await userEvent.click(within(card).getByRole('button', { name: /^More for / }));
    expect(await screen.findByRole('menuitem', { name: 'Disconnect' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Share' })).toBeNull();
  });
});

describe('an owner who may no longer share', () => {
  it('keeps Share on what they already share, to take it back', async () => {
    api.listDatasourceConnections.mockResolvedValue([{ ...OWN_SALES, audience: { ...NOBODY, org_allowed: true } }]);
    api.listSharedDatasourceConnections.mockResolvedValue({ sharedWithYou: [], sharing: { can_share: false } });
    render(<CustomizeView connectors={[]} />);

    await pickFromMenu((await screen.findByRole('button', { name: /Manage Postgres: Sales/i })).closest('article'), 'Share');
    const dialog = await screen.findByRole('dialog', { name: 'Share Sales' });
    expect(within(dialog).getByRole('button', { name: 'Stop sharing' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('radio')).toBeNull();
  });

  it('gets no Share on a connection they do not share', async () => {
    api.listSharedDatasourceConnections.mockResolvedValue({ sharedWithYou: [], sharing: { can_share: false } });
    render(<CustomizeView connectors={[]} />);

    const card = (await screen.findByRole('button', { name: /Manage Postgres: Sales/i })).closest('article');
    await userEvent.click(within(card).getByRole('button', { name: /^More for / }));
    expect(await screen.findByRole('menuitem', { name: 'Disconnect' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Share' })).toBeNull();
  });
});

describe('a shared connection of your own', () => {
  it('carries no note about sharing being off, whatever an older server answers', async () => {
    api.listDatasourceConnections.mockResolvedValue([{ ...OWN_SALES, audience: { ...NOBODY, org_allowed: true } }]);
    api.listSharedDatasourceConnections.mockResolvedValue({
      sharedWithYou: [], sharing: { can_share: false, shares_to_admins: false, members_can_share: false },
    });
    render(<CustomizeView connectors={[]} />);

    expect(await screen.findByRole('button', { name: /Manage Postgres: Sales/i })).toBeInTheDocument();
    expect(screen.queryByText(/Sharing is off/)).toBeNull();
  });
});
