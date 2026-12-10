// "Local or Cloud?" on the add-connector form (ENG-4938, Part 2b).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const api = vi.hoisted(() => ({
  createDatasourceConnection: vi.fn(),
  cloudApi: { createDatasourceConnection: vi.fn(), editDatasourceConnection: vi.fn() },
  submitDataVaultForm: vi.fn(),
  fetchDatasources: vi.fn(async () => []),
}));
vi.mock('../../api', async (importOriginal) => ({ ...(await importOriginal()), ...api }));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...(await importOriginal()),
  host: { openExternal: vi.fn(), isWeb: false, isElectron: true, getApiOrigin: () => 'http://x', getAccessToken: async () => null },
}));
vi.mock('../../lib/analytics', () => ({ trackDataSourceConnected: vi.fn() }));

import { DataVaultFormPanel } from './DataVaultFormPanel';
import { clearForm, getForm, setForm } from './formStore';
import { cloudTargetSpec, specForLocation } from '../../lib/connectorLocation';

const CID = 'conv-location';
const HELP = "The cloud connects from MindsHub's servers, not from your computer. The service must be reachable from the internet: no localhost, home or office network addresses, or VPN-only hosts. If your database only allows certain IP addresses, add MindsHub's outbound addresses.";

const LOCAL = {
  form_id: 'pg', title: 'Connect PostgreSQL', engine: 'postgres', _connector_id: 'postgres',
  selected_method: 'host-port',
  methods: [{
    id: 'host-port', label: 'Host and port',
    fields: [{ name: 'host', label: 'Host', type: 'text', required: true, default: 'localhost' }],
    cloud: {
      available: true,
      fields: [
        { name: 'host', label: 'Public host', type: 'text', required: true, default: '10.0.0.5' },
        { name: 'database', label: 'Database', type: 'text', required: true, default: 'analytics' },
        { name: 'username', label: 'Username', type: 'text', required: true, default: 'ro' },
        { name: 'password', label: 'Password', type: 'password', secret: true, required: true, default: 'pw' },
      ],
    },
    actions: [{ id: 'submit', label: 'Connect', kind: 'primary' }],
  }],
};

function choice(overrides = {}) {
  return { local: LOCAL, cloud: { ...cloudTargetSpec(LOCAL), selected_method: 'host-port' }, disabledReasonKey: '', ...overrides };
}

beforeEach(() => {
  clearForm(CID);
  vi.clearAllMocks();
});

describe('the connector form asks where to save it', () => {
  it('offers This computer and Cloud, with the help tooltip next to Cloud', async () => {
    setForm(CID, specForLocation(choice(), 'local'));
    render(<DataVaultFormPanel conversationId={CID} onSubmit={vi.fn()} />);
    expect(screen.getByText('Local or Cloud?')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /This computer/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: /^Cloud/ })).not.toHaveAttribute('aria-disabled', 'true');
    await userEvent.hover(screen.getByTestId('cloud-help'));
    expect(await screen.findByText(HELP)).toBeInTheDocument();
  });

  it('shows Cloud disabled for a type the cloud does not run yet', () => {
    setForm(CID, specForLocation(choice({ cloud: null, disabledReasonKey: 'notInCloud' }), 'local'));
    render(<DataVaultFormPanel conversationId={CID} onSubmit={vi.fn()} />);
    expect(screen.getByRole('radio', { name: /^Cloud/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('Not available in the cloud yet')).toBeInTheDocument();
  });

  it('asks nothing for an OAuth connector', () => {
    setForm(CID, { form_id: 'lin', title: 'Connect Linear', engine: 'linear', methods: [{ id: 'browser_oauth_builtin', oauth: { service_id: 'linear' }, fields: [] }] });
    render(<DataVaultFormPanel conversationId={CID} onSubmit={vi.fn()} />);
    expect(screen.queryByText('Local or Cloud?')).toBeNull();
  });

  it('switches to the cloud form when Cloud is picked', async () => {
    setForm(CID, specForLocation(choice(), 'local'));
    render(<DataVaultFormPanel conversationId={CID} onSubmit={vi.fn()} />);
    await userEvent.click(screen.getByRole('radio', { name: /^Cloud/ }));
    expect(getForm(CID)._cloud_target).toBe(true);
    expect(await screen.findByText('Public host')).toBeInTheDocument();
  });

  it("puts the cloud's address refusal in plain words and suggests This computer", async () => {
    api.cloudApi.createDatasourceConnection.mockResolvedValue({
      id: 9, connector_id: 'postgres', name: 'Office', status: 'failed', validation_code: 'destination_forbidden', revision: 1,
    });
    setForm(CID, specForLocation(choice(), 'cloud'));
    render(<DataVaultFormPanel conversationId={CID} onSubmit={vi.fn()} />);
    await userEvent.type(await screen.findByLabelText(/^Label$/i), 'Office');
    await userEvent.click(screen.getByRole('button', { name: /^connect$/i }));
    await waitFor(() => expect(api.cloudApi.createDatasourceConnection).toHaveBeenCalledTimes(1));
    expect(api.createDatasourceConnection).not.toHaveBeenCalled();
    expect(await screen.findByText(/The cloud couldn't reach that address/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Use This computer' }));
    expect(getForm(CID)._cloud_target).toBeUndefined();
    expect(getForm(CID)._location_choice.location).toBe('local');
  });
});
