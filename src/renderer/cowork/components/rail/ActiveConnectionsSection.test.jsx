// The side panel's connection switches: they show the chat's turned-off list
// and hand each click to the chat's mute handler.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const api = vi.hoisted(() => ({ fetchConnectionToolContext: vi.fn() }));
vi.mock('../../api', () => api);

import { ActiveConnectionsSection } from './ActiveConnectionsSection';

const GMAIL = { engine: 'gmail', name: 'Work mail', display_name: 'Gmail' };
const SLACK = { engine: 'slack', name: 'Team', display_name: 'Slack' };
const CUSTOM = { engine: 'custom_mcp', name: 'cm-0123456789abcdef0123456789abcdef', user_label: 'Acme Tracker' };
const HUBSPOT = { engine: 'hubspot', name: 'crm', display_name: 'HubSpot', method: 'mcp' };
const HUBSPOT_ROW = {
  engine: 'hubspot', name: 'crm', error: null, est_tokens: 1234,
  tools: [
    { name: 'hubspot__search', description: 'Find CRM records.', est_tokens: 700 },
    { name: 'hubspot__add', description: 'Add a contact.', est_tokens: 534 },
  ],
};

/** A fetch the test settles by hand, to see what the panel shows meanwhile. */
function pending() {
  let settle;
  const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  return { promise, ...settle };
}

beforeEach(() => {
  api.fetchConnectionToolContext.mockReset().mockResolvedValue([]);
});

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
    expect(screen.getByText('MCP server')).toBeInTheDocument();
    expect(screen.queryByText(CUSTOM.name)).not.toBeInTheDocument();
    expect(screen.queryByText(CUSTOM.engine)).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Disable Acme Tracker for this chat' })).toBeInTheDocument();
  });

  it('shows nothing when the chat has no connections', () => {
    const { container } = render(<ActiveConnectionsSection connections={[]} onToggleConnection={() => {}} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('marks a revoked connection as needing a reconnect, with no switch, beside a working one', () => {
    const revoked = { ...SLACK, status: 'needs_reconnect' };
    render(<ActiveConnectionsSection connections={[GMAIL, revoked]} onToggleConnection={() => {}} />);

    expect(screen.getByText('Team')).toBeInTheDocument();
    expect(screen.getByText('Reconnect needed')).toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: /Team/ })).not.toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Disable Work mail for this chat' })).toHaveAttribute('aria-checked', 'true');
  });

  it('asks for no tool sizes when the only MCP connection is revoked', () => {
    api.fetchConnectionToolContext.mockResolvedValue([HUBSPOT_ROW]);
    render(<ActiveConnectionsSection connections={[GMAIL, { ...HUBSPOT, status: 'needs_reconnect' }]} onToggleConnection={() => {}} />);

    expect(screen.getByText('Reconnect needed')).toBeInTheDocument();
    expect(screen.queryByText('Listing tools…')).not.toBeInTheDocument();
    expect(api.fetchConnectionToolContext).not.toHaveBeenCalled();
  });

  it('shows no tool size on a revoked MCP connection beside a working one', async () => {
    const revoked = { ...CUSTOM, status: 'needs_reconnect' };
    const revokedRow = { ...HUBSPOT_ROW, engine: CUSTOM.engine, name: CUSTOM.name };
    api.fetchConnectionToolContext.mockResolvedValue([HUBSPOT_ROW, revokedRow]);
    render(<ActiveConnectionsSection connections={[HUBSPOT, revoked]} onToggleConnection={() => {}} />);

    expect(await screen.findByRole('button', { name: 'Show the tools crm sends' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Show the tools Acme Tracker sends' })).not.toBeInTheDocument();
  });

  it('leaves the switches unusable without a handler', () => {
    render(<ActiveConnectionsSection connections={[GMAIL]} />);

    expect(screen.getByRole('switch', { name: 'Disable Work mail for this chat' })).toBeDisabled();
  });
});

describe("an MCP connection's tool context", () => {
  it('shows the tools on and their size, and opens a popup with each tool as sent', async () => {
    api.fetchConnectionToolContext.mockResolvedValue([HUBSPOT_ROW]);
    const user = userEvent.setup();
    render(<ActiveConnectionsSection connections={[HUBSPOT, GMAIL]} onToggleConnection={() => {}} />);

    const summary = await screen.findByRole('button', { name: 'Show the tools crm sends' });
    expect(summary).toHaveTextContent('2 tools on · about 1,234 tokens per message');
    expect(screen.queryByText('hubspot__search')).not.toBeInTheDocument();

    await user.click(summary);
    const dialog = await screen.findByRole('dialog', { name: 'crm' });
    expect(within(dialog).getByText('2 tools on · about 1,234 tokens per message')).toBeInTheDocument();
    expect(within(dialog).getByText('hubspot__search')).toBeInTheDocument();
    expect(within(dialog).getByText('Find CRM records.')).toBeInTheDocument();
    expect(within(dialog).getByText('hubspot__add')).toBeInTheDocument();
    expect(within(dialog).getByText('Add a contact.')).toBeInTheDocument();
    expect(api.fetchConnectionToolContext).toHaveBeenCalledWith([]);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('offers Manage tools in the popup, which closes it and hands the connection to the chat handler', async () => {
    api.fetchConnectionToolContext.mockResolvedValue([HUBSPOT_ROW]);
    const onManageTools = vi.fn();
    const user = userEvent.setup();
    render(<ActiveConnectionsSection connections={[HUBSPOT]} onToggleConnection={() => {}} onManageTools={onManageTools} />);

    await user.click(await screen.findByRole('button', { name: 'Show the tools crm sends' }));
    const dialog = await screen.findByRole('dialog', { name: 'crm' });
    await user.click(within(dialog).getByRole('button', { name: 'Manage tools' }));
    expect(onManageTools).toHaveBeenCalledTimes(1);
    expect(onManageTools).toHaveBeenCalledWith(HUBSPOT);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('offers no Manage tools without a handler', async () => {
    api.fetchConnectionToolContext.mockResolvedValue([HUBSPOT_ROW]);
    const user = userEvent.setup();
    render(<ActiveConnectionsSection connections={[HUBSPOT]} onToggleConnection={() => {}} />);

    await user.click(await screen.findByRole('button', { name: 'Show the tools crm sends' }));
    const dialog = await screen.findByRole('dialog', { name: 'crm' });
    expect(within(dialog).getByText('hubspot__search')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Manage tools' })).not.toBeInTheDocument();
  });

  it('says it is listing until the answer comes', async () => {
    const answer = pending();
    api.fetchConnectionToolContext.mockReturnValue(answer.promise);
    render(<ActiveConnectionsSection connections={[HUBSPOT]} onToggleConnection={() => {}} />);

    expect(screen.getByText('Listing tools…')).toBeInTheDocument();
    await act(async () => { answer.resolve([HUBSPOT_ROW]); });
    expect(screen.queryByText('Listing tools…')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show the tools crm sends' })).toBeInTheDocument();
  });

  it('says when a server could not be listed', async () => {
    api.fetchConnectionToolContext.mockResolvedValue([{ ...HUBSPOT_ROW, tools: [], est_tokens: 0, error: 'unavailable' }]);
    render(<ActiveConnectionsSection connections={[HUBSPOT]} onToggleConnection={() => {}} />);

    expect(await screen.findByText("Couldn't list tools")).toBeInTheDocument();
  });

  it.each([
    ['a refused or missing route', () => Promise.reject(new Error('API /connectors/connections/tool-context returned 404'))],
    ['an older server, which lists none', () => Promise.resolve([])],
  ])('shows no size and no error for %s', async (_name, answer) => {
    api.fetchConnectionToolContext.mockImplementation(answer);
    render(<ActiveConnectionsSection connections={[HUBSPOT]} onToggleConnection={() => {}} />);

    await waitFor(() => expect(screen.queryByText('Listing tools…')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /tools crm sends/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Couldn't list tools")).not.toBeInTheDocument();
  });

  it('asks nothing when the chat has no MCP connection', () => {
    render(<ActiveConnectionsSection connections={[GMAIL, SLACK]} onToggleConnection={() => {}} />);

    expect(api.fetchConnectionToolContext).not.toHaveBeenCalled();
  });

  it("asks again with the chat's new turned-off list, and shows no size on a switched-off connection", async () => {
    api.fetchConnectionToolContext.mockResolvedValue([HUBSPOT_ROW]);
    const { rerender } = render(<ActiveConnectionsSection connections={[HUBSPOT]} onToggleConnection={() => {}} />);
    await screen.findByRole('button', { name: 'Show the tools crm sends' });

    // The new answer is still on its way: the last one still lists the switched-off connection.
    const next = pending();
    api.fetchConnectionToolContext.mockReturnValue(next.promise);
    rerender(<ActiveConnectionsSection connections={[HUBSPOT]} disabledConnections={[{ engine: 'hubspot', name: 'crm' }]} onToggleConnection={() => {}} />);

    expect(api.fetchConnectionToolContext).toHaveBeenLastCalledWith([{ engine: 'hubspot', name: 'crm' }]);
    expect(screen.queryByRole('button', { name: /tools crm sends/ })).not.toBeInTheDocument();
    await act(async () => { next.resolve([]); });
    expect(screen.queryByRole('button', { name: /tools crm sends/ })).not.toBeInTheDocument();
  });

  it('runs one request at a time and shows only the newest answer', async () => {
    const first = pending();
    const second = pending();
    api.fetchConnectionToolContext.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { rerender } = render(<ActiveConnectionsSection connections={[HUBSPOT]} onToggleConnection={() => {}} />);

    rerender(<ActiveConnectionsSection connections={[HUBSPOT]} disabledConnections={[{ engine: 'gmail', name: 'Work mail' }]} onToggleConnection={() => {}} />);
    expect(api.fetchConnectionToolContext).toHaveBeenCalledTimes(1);

    await act(async () => { first.resolve([{ ...HUBSPOT_ROW, est_tokens: 1 }]); });
    expect(api.fetchConnectionToolContext).toHaveBeenCalledTimes(2);
    expect(api.fetchConnectionToolContext).toHaveBeenLastCalledWith([{ engine: 'gmail', name: 'Work mail' }]);
    expect(screen.queryByText(/about 1 tokens/)).not.toBeInTheDocument();

    await act(async () => { second.resolve([HUBSPOT_ROW]); });
    expect(screen.getByRole('button', { name: 'Show the tools crm sends' })).toHaveTextContent('about 1,234 tokens');
  });

  it('asks again when connections change elsewhere', async () => {
    api.fetchConnectionToolContext.mockResolvedValue([HUBSPOT_ROW]);
    render(<ActiveConnectionsSection connections={[HUBSPOT]} onToggleConnection={() => {}} />);
    await screen.findByRole('button', { name: 'Show the tools crm sends' });

    api.fetchConnectionToolContext.mockResolvedValue([{ ...HUBSPOT_ROW, tools: HUBSPOT_ROW.tools.slice(0, 1), est_tokens: 700 }]);
    await act(async () => { window.dispatchEvent(new CustomEvent('anton:connections-changed')); });

    await waitFor(() => expect(screen.getByRole('button', { name: 'Show the tools crm sends' })).toHaveTextContent('1 tool on · about 700 tokens per message'));
  });

  it('asks nothing more once the chat closes, even with a change queued', async () => {
    const late = pending();
    api.fetchConnectionToolContext.mockReturnValue(late.promise);
    const { rerender, unmount } = render(<ActiveConnectionsSection connections={[HUBSPOT]} onToggleConnection={() => {}} />);
    rerender(<ActiveConnectionsSection connections={[HUBSPOT]} disabledConnections={[{ engine: 'gmail', name: 'Work mail' }]} onToggleConnection={() => {}} />);
    unmount();

    await act(async () => { late.resolve([HUBSPOT_ROW]); });

    expect(api.fetchConnectionToolContext).toHaveBeenCalledTimes(1);
  });
});
