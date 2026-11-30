// The side panel's connection switches: they show the chat's turned-off list
// and hand each click to the chat's mute handler.

import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ActiveConnectionsSection } from './ActiveConnectionsSection';

const GMAIL = { engine: 'gmail', name: 'Work mail', display_name: 'Gmail' };
const SLACK = { engine: 'slack', name: 'Team', display_name: 'Slack' };
const CUSTOM = { engine: 'custom_mcp', name: 'cm-0123456789abcdef0123456789abcdef', user_label: 'Acme Tracker' };

describe('ActiveConnectionsSection', () => {
  it('lists every connection with a switch showing whether this chat uses it', () => {
    render(<ActiveConnectionsSection connections={[GMAIL, SLACK]} disabledConnections={[{ engine: 'GMAIL', name: 'Work mail' }]} onToggleConnection={() => {}} />);

    const section = screen.getByRole('region', { name: 'Active connections' });
    expect(within(section).getByText('Active connections · 2')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Enable Work mail for this chat' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('switch', { name: 'Disable Team for this chat' })).toHaveAttribute('aria-checked', 'true');
  });

  it('turns a connection off, or back on, through the chat handler', async () => {
    const onToggle = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<ActiveConnectionsSection connections={[GMAIL, SLACK]} onToggleConnection={onToggle} />);

    await user.click(screen.getByRole('switch', { name: 'Disable Work mail for this chat' }));
    expect(onToggle).toHaveBeenLastCalledWith(GMAIL, false);

    rerender(<ActiveConnectionsSection connections={[GMAIL, SLACK]} disabledConnections={[{ engine: 'gmail', name: 'Work mail' }]} onToggleConnection={onToggle} />);
    await user.click(screen.getByRole('switch', { name: 'Enable Work mail for this chat' }));
    expect(onToggle).toHaveBeenLastCalledWith(GMAIL, true);
    expect(onToggle).toHaveBeenCalledTimes(2);
  });

  it("names a custom MCP server by its label, not its generated id", () => {
    render(<ActiveConnectionsSection connections={[CUSTOM]} onToggleConnection={() => {}} />);

    expect(screen.getByText('Acme Tracker')).toBeInTheDocument();
    expect(screen.queryByText(CUSTOM.name)).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Disable Acme Tracker for this chat' })).toBeInTheDocument();
  });

  it('shows nothing when the chat has no connections', () => {
    const { container } = render(<ActiveConnectionsSection connections={[]} onToggleConnection={() => {}} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('leaves the switches unusable without a handler', () => {
    render(<ActiveConnectionsSection connections={[GMAIL]} />);

    expect(screen.getByRole('switch', { name: 'Disable Work mail for this chat' })).toBeDisabled();
  });
});
