import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// A field's description is its only guidance. As a placeholder it was clipped
// once it outgrew the input and vanished on the first keystroke, so it shows as
// help text under the field instead.
const SLACK = {
  channel_type: 'slack', display_name: 'Slack', webhook_paths: ['/events'],
  credentials: [
    { name: 'bot_token', label: 'Bot token', secret: true, required: true },
    { name: 'signing_secret', label: 'Signing secret', secret: true, required: false,
      description: 'Verifies inbound Events API webhook requests (not needed for Socket Mode)' },
  ],
  capabilities: {}, org_ready: true,
};
const TELEGRAM = {
  channel_type: 'telegram', display_name: 'Telegram', webhook_paths: ['/webhook'],
  credentials: [{ name: 'bot_token', label: 'Bot token', secret: true, required: true }],
  capabilities: { supports_webhook_setup: true }, org_ready: true,
};

const api = vi.hoisted(() => ({
  fetchChannelStatus: vi.fn(),
  fetchChannelConfig: vi.fn(),
  saveChannelConfig: vi.fn(),
  reloadChannel: vi.fn(),
  setupChannel: vi.fn(),
}));

vi.mock('../api', () => ({
  fetchChannelPlugins: vi.fn(async () => [SLACK, TELEGRAM]),
  fetchChannelStatus: api.fetchChannelStatus,
  fetchChannelConfig: api.fetchChannelConfig,
  saveChannelConfig: api.saveChannelConfig,
  deleteChannelConfig: vi.fn(),
  reloadChannel: api.reloadChannel,
  setupChannel: api.setupChannel,
  teardownChannel: vi.fn(),
  testChannelConnection: vi.fn(),
  fetchChannelAgent: vi.fn(async () => ({ harness: 'anton', options: [] })),
  setChannelAgent: vi.fn(),
  fetchChannelBindings: vi.fn(async () => []),
  createChannelBinding: vi.fn(),
  updateChannelBinding: vi.fn(),
  deleteChannelBinding: vi.fn(),
  fetchProjects: vi.fn(async () => []),
}));

import ChannelsView from './ChannelsView';

function statusFor(channel_type, patch) {
  return { channels: [{ channel_type, display_name: channel_type, enabled: true, status: 'disconnected', configured: false, ...patch }] };
}

async function slackCard() {
  return (await screen.findByRole('heading', { name: 'Slack' })).closest('section');
}

describe('ChannelsView — credential field descriptions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.fetchChannelStatus.mockResolvedValue(statusFor('slack'));
    api.fetchChannelConfig.mockResolvedValue({ fields: {} });
  });

  it('shows the description as help text tied to the input, not as its placeholder', async () => {
    render(<ChannelsView />);
    const card = await slackCard();
    const input = within(card).getByLabelText('Signing secret');

    expect(input).toHaveAccessibleDescription('Verifies inbound Events API webhook requests (not needed for Socket Mode)');
    expect(input).not.toHaveAttribute('placeholder');
  });

  it('keeps the help text once the field is typed into', async () => {
    const user = userEvent.setup();
    render(<ChannelsView />);
    const card = await slackCard();

    await user.type(within(card).getByLabelText('Signing secret'), 'abc');
    expect(within(card).getByText(/Verifies inbound Events API webhook requests/)).toBeInTheDocument();
  });
});
