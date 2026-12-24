import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ConnectionCard, { ConnectionRow } from './ConnectionCard';

const connection = { engine: 'github', label: 'GitHub', name: 'ianu82', display_name: 'ianu82' };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const MENU = 'More for GitHub: ianu82';

// Opens the item's ⋮ menu and picks an entry.
async function pickFromMenu(item, menu = MENU) {
  await userEvent.click(screen.getByRole('button', { name: menu }));
  await userEvent.click(await screen.findByRole('menuitem', { name: item }));
}

// Clicks a button in the in-app confirm dialog.
async function answerConfirm(button) {
  const dialog = await screen.findByRole('dialog');
  await userEvent.click(within(dialog).getByRole('button', { name: button }));
}

describe('ConnectionCard', () => {
  it('uses a bundled app logo and says nothing about a healthy connection', () => {
    const { container } = render(<ConnectionCard connection={connection} />);
    expect(container.querySelector('img')).toHaveAttribute('src', '/logos/github.svg');
    expect(container.querySelector('img')).toHaveAttribute('alt', '');
    expect(screen.getByText('GitHub')).toBeInTheDocument();
    expect(screen.getByText('ianu82')).toBeInTheDocument();
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('shows a reconnect state in place of the logo, and a Reconnect button that opens the details', async () => {
    const onModify = vi.fn();
    const needs = { ...connection, status: 'needs_reconnect' };
    const { container } = render(<ConnectionCard connection={needs} onModify={onModify} />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('img', { name: 'Reconnect needed' })).toBeInTheDocument();
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect GitHub: ianu82' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(onModify).toHaveBeenCalledExactlyOnceWith(needs);
  });

  it.each([
    ['card', ConnectionCard],
    ['row', ConnectionRow],
  ])('never names a managed %s that needs reconnecting Reconnect', async (_, Item) => {
    // How a connection someone else shares reaches the caller once its access expires.
    const managed = { ...connection, managed: true, shared: true, status: 'needs_reconnect' };
    const onModify = vi.fn();
    render(<Item connection={managed} onModify={onModify} />);
    expect(screen.getByRole('img', { name: 'Reconnect needed' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Reconnect/ })).not.toBeInTheDocument();
    // Its details open read-only, with no Reconnect of their own.
    await userEvent.click(screen.getByRole('button', { name: 'View GitHub: ianu82' }));
    expect(onModify).toHaveBeenCalledExactlyOnceWith(managed);
  });

  it("names the creator's own shared connection that needs reconnecting Reconnect", () => {
    render(<ConnectionCard connection={{ ...connection, shared: true, status: 'needs_reconnect' }} onModify={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Reconnect GitHub: ianu82' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
  });

  it('does not present unfamiliar explicit statuses as healthy', () => {
    const { container } = render(<ConnectionCard connection={{ ...connection, status: 'unavailable' }} />);
    expect(screen.getByRole('img', { name: 'Unavailable' })).toBeInTheDocument();
    expect(container.querySelector('[class*="bg-[var(--success)]"]')).toBeNull();
  });

  it('does not present a blank-but-present status as healthy', () => {
    const { container } = render(<ConnectionCard connection={{ ...connection, status: '' }} />);
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
    expect(container.querySelector('[class*="bg-[var(--success)]"]')).toBeNull();
  });

  it.each(['../private', '..\\private', '/github', 'https://example.com/icon', 'github?x=1', 'github#icon', '%2e%2e%2fprivate'])('does not construct a logo URL from an unsafe engine: %s', (engine) => {
    const { container } = render(<ConnectionCard connection={{ engine, label: 'Private connector', name: 'one' }} />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('P')).toBeInTheDocument();
  });

  it('falls back to an initial when a safe connector ID has no public logo', () => {
    const { container } = render(<ConnectionCard connection={{ engine: 'private_connector_2', label: 'Private connector', name: 'one' }} />);
    expect(container.querySelector('img')).toHaveAttribute('src', '/logos/private_connector_2.svg');
    fireEvent.error(container.querySelector('img'));
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('P')).toBeInTheDocument();
  });

  it('recovers from a failed image and retries when the connector changes', () => {
    const { container, rerender } = render(<ConnectionCard connection={connection} />);
    fireEvent.error(container.querySelector('img'));
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByText('G')).toBeInTheDocument();
    rerender(<ConnectionCard connection={{engine:'linear',label:'Linear',name:'work'}} />);
    expect(container.querySelector('img').getAttribute('src')).toContain('linear.svg');
  });

  it.each(['{Enter}', ' '])('opens details using native keyboard activation: %s', async (key) => {
    const onModify = vi.fn();
    render(<ConnectionCard connection={connection} onModify={onModify} />);
    const button = screen.getByRole('button', {name:'Manage GitHub: ianu82'});
    button.focus();
    await userEvent.keyboard(key);
    expect(onModify).toHaveBeenCalledExactlyOnceWith(connection);
  });

  it.each([
    ['card', ConnectionCard],
    ['row', ConnectionRow],
  ])('opens details once from the %s itself, with no separate settings button', async (_, Item) => {
    const onModify = vi.fn();
    render(<Item connection={connection} onModify={onModify} />);
    expect(screen.queryByRole('button', { name: /^Settings for/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Manage GitHub: ianu82' }));
    expect(onModify).toHaveBeenCalledExactlyOnceWith(connection);
  });

  it('offers no Reconnect button for a healthy connection', () => {
    render(<ConnectionCard connection={connection} onModify={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
  });

  it.each([
    ['read', 'Read only'],
    ['write', 'Read and write'],
    ['none', 'No tool access'],
    [undefined, 'Read only'],
  ])('labels an MCP connection with access mode %s as %s', (accessMode, label) => {
    const mcp = { engine: 'hubspot', label: 'HubSpot', name: 'acme', display_name: 'acme', method: 'mcp', access_mode: accessMode };
    render(<ConnectionCard connection={mcp} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  it('labels the access the server reports for a non-MCP sign-in, such as Slack over REST', () => {
    const slack = { engine: 'slack', label: 'Slack', name: 'acme', display_name: 'acme', method: 'browser_oauth_builtin', access_mode: 'write' };
    render(<ConnectionCard connection={slack} />);
    expect(screen.getByText('Read and write')).toBeInTheDocument();
  });

  it('shows no access label for a connection the server gives no access mode', () => {
    const { container } = render(<ConnectionCard connection={{ ...connection, method: 'browser_oauth_builtin', access_mode: null }} />);
    expect(container.querySelector('[title^="Tool access"]')).toBeNull();
    expect(screen.queryByText(/Read only|Read and write|^Off$/)).not.toBeInTheDocument();
  });

  it('shows no access label for a custom MCP connection, whose picked tools decide what runs', () => {
    const custom = { engine: 'custom_mcp', label: 'Acme Tracker', name: 'cm-1', display_name: 'Acme Tracker', method: 'mcp' };
    const { container } = render(<ConnectionCard connection={custom} />);
    expect(container.querySelector('[title^="Tool access"]')).toBeNull();
    expect(screen.queryByText(/Read only|Read and write|No tool access/)).not.toBeInTheDocument();
  });

  it('disconnects only the selected connection, without opening its details', async () => {
    let resolve;
    const onDelete = vi.fn(() => new Promise(r => { resolve = r; }));
    const onModify = vi.fn();
    render(<ConnectionCard connection={connection} onModify={onModify} onDelete={onDelete} />);
    await pickFromMenu('Disconnect');
    expect(onDelete).not.toHaveBeenCalled();
    expect(await screen.findByRole('dialog')).toHaveAccessibleName('Disconnect GitHub?');
    await answerConfirm('Disconnect');
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(connection);
    expect(onModify).not.toHaveBeenCalled();
    expect(screen.getByRole('button', {name: MENU})).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', {name:'Manage GitHub: ianu82'})).toBeDisabled();
    resolve();
    await waitFor(() => expect(screen.getByRole('button', {name: MENU})).not.toHaveAttribute('aria-disabled', 'true'));
  });

  it('asks in an in-app dialog, never the native window.confirm', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    const onDelete = vi.fn();
    render(<ConnectionCard connection={connection} onDelete={onDelete} />);
    await pickFromMenu('Disconnect');
    await answerConfirm('Disconnect');
    expect(window.confirm).not.toHaveBeenCalled();
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(connection);
  });

  it('leaves the connection untouched when the user cancels', async () => {
    const onDelete = vi.fn();
    render(<ConnectionCard connection={connection} onDelete={onDelete} />);
    await pickFromMenu('Disconnect');
    await answerConfirm('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(onDelete).not.toHaveBeenCalled();
    expect(screen.getByRole('button', {name: MENU})).not.toHaveAttribute('aria-disabled', 'true');
  });

  it.each([
    // The operator's own connection, which no person created.
    ['card', ConnectionCard, { ...connection, managed: true }, 'Managed', 'Shared'],
    ['row', ConnectionRow, { ...connection, managed: true }, 'Managed', 'Shared'],
    // How a connection someone else shares reaches the caller.
    ['card shared with the caller', ConnectionCard, { ...connection, managed: true, shared: true }, 'Shared', 'Managed'],
    ['row shared with the caller', ConnectionRow, { ...connection, managed: true, shared: true }, 'Shared', 'Managed'],
  ])('shows a managed connection as a read-only %s with its badge and no menu', async (_, Item, managed, badge, otherBadge) => {
    const onModify = vi.fn();
    render(<Item connection={managed} onModify={onModify} onDelete={vi.fn()} />);
    expect(screen.getByText(badge)).toBeInTheDocument();
    expect(screen.queryByText(otherBadge)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: MENU })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
    // The details still open, read-only, from the item itself, named View.
    expect(screen.queryByRole('button', { name: /^Manage/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'View GitHub: ianu82' }));
    expect(onModify).toHaveBeenCalledExactlyOnceWith(managed);
  });

  it.each([
    ['card', ConnectionCard, { ...connection, shared: true }],
    ['row', ConnectionRow, { ...connection, shared: true }],
    ['card with managed false', ConnectionCard, { ...connection, shared: true, managed: false }],
  ])("shows the creator's own shared connection as a %s with a Shared badge and Disconnect", async (_, Item, shared) => {
    const onDelete = vi.fn();
    render(<Item connection={shared} onModify={vi.fn()} onDelete={onDelete} />);
    expect(screen.getByText('Shared')).toBeInTheDocument();
    expect(screen.queryByText('Managed')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Manage GitHub: ianu82' })).toBeInTheDocument();
    await pickFromMenu('Disconnect');
    await answerConfirm('Disconnect');
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(shared);
  });

  it.each([
    ['card', ConnectionCard],
    ['row', ConnectionRow],
  ])("says before a %s disconnects the creator's own shared connection that everyone loses it and its name stays taken", async (_, Item) => {
    const onDelete = vi.fn();
    render(<Item connection={{ ...connection, shared: true }} onDelete={onDelete} />);
    await pickFromMenu('Disconnect');
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAccessibleName('Disconnect GitHub?');
    expect(dialog).toHaveTextContent(
      "It's shared, so everyone it's shared with loses it too. A new connection can't use its name until your operator stops sharing it.",
    );
    expect(onDelete).not.toHaveBeenCalled();
  });

  it.each([
    ['with shared false', { ...connection, shared: false }],
    ['with a non-boolean shared value', { ...connection, shared: 'true' }],
  ])('says what is lost before disconnecting a connection %s', async (_, conn) => {
    render(<ConnectionCard connection={conn} onDelete={vi.fn()} />);
    await pickFromMenu('Disconnect');
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAccessibleName('Disconnect GitHub?');
    expect(dialog).toHaveTextContent(
      'The stored credentials are deleted and conversations that use this connection lose access. You can add it again later.',
    );
    expect(dialog).toHaveTextContent('ianu82');
    expect(dialog).not.toHaveTextContent("It's shared");
  });

  it.each([
    ['without either field', connection],
    ['with managed false', { ...connection, managed: false }],
    ['with a non-boolean managed value', { ...connection, managed: 'true' }],
    ['with shared false', { ...connection, shared: false }],
    ['with a non-boolean shared value', { ...connection, shared: 'true' }],
  ])('keeps Disconnect and no badge for a connection %s', async (_, conn) => {
    render(<ConnectionCard connection={conn} onDelete={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: MENU }));
    expect(await screen.findByRole('menuitem', { name: 'Disconnect' })).toBeInTheDocument();
    expect(screen.queryByText('Managed')).not.toBeInTheDocument();
    expect(screen.queryByText('Shared')).not.toBeInTheDocument();
  });

  it('renders the same content and actions as a list row', async () => {
    const onModify = vi.fn();
    render(<ConnectionRow connection={connection} onModify={onModify} />);
    expect(screen.getByText('ianu82')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: MENU })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Manage GitHub: ianu82' }));
    expect(onModify).toHaveBeenCalledExactlyOnceWith(connection);
  });

  it('names a database connection by what removing it costs', async () => {
    const datasource = { ...connection, __datasource__: true, engine: 'postgres', name: 'Analytics' };
    render(<ConnectionCard connection={datasource} onDelete={vi.fn()} />);
    await pickFromMenu('Disconnect');

    const confirm = await screen.findByRole('dialog');
    expect(within(confirm).getByText(/stored credentials deleted/i)).toBeInTheDocument();
  });
});

describe('ConnectionCard for custom and legacy connectors', () => {
  it('shows a custom connector by its own name, initials in its color and a Custom badge', () => {
    const { container } = render(<ConnectionCard connection={{
      engine: 'aminta', name: 'aminta-1a2b3c4d', label: 'Aminta Planner', custom: true, logo_color: '#3a7',
    }} />);
    expect(screen.getByText('Aminta Planner')).toBeInTheDocument();
    expect(screen.getByText('Custom')).toBeInTheDocument();
    const initials = screen.getByText('AP');
    expect(initials).toHaveStyle({ color: '#3a7' });
    expect(container.querySelector('img')).toBeNull();
  });

  it('names a legacy generated-id connection plainly and says how to repair it', () => {
    render(<ConnectionCard connection={{ engine: 'fm_ec163d25cf', name: 'fm_ec163d25cf-2cf3a6' }} />);
    expect(screen.getByText('Unrecognized connector')).toBeInTheDocument();
    expect(screen.getByText('Saved by an older version. Disconnect it and connect again.')).toBeInTheDocument();
    expect(screen.queryByText('Custom')).not.toBeInTheDocument();
  });

  it('tells a screen reader the card is custom, or how to repair a legacy one', () => {
    const { unmount } = render(<ConnectionCard
      connection={{ engine: 'aminta', name: 'aminta-1a2b3c4d', label: 'Aminta', custom: true }}
      onModify={vi.fn()}
    />);
    expect(screen.getByRole('button', { name: 'Manage Aminta (custom connector): aminta-1a2b3c4d' })).toBeInTheDocument();
    unmount();

    render(<ConnectionCard connection={{ engine: 'fm_ec163d25cf', name: 'fm_ec163d25cf-2cf3a6' }} onModify={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Disconnect it and connect again/ })).toBeInTheDocument();
  });

  it('adds neither to a built-in connection', () => {
    render(<ConnectionCard connection={connection} />);
    expect(screen.queryByText('Custom')).not.toBeInTheDocument();
    expect(screen.queryByText(/Saved by an older version/)).not.toBeInTheDocument();
  });
});
