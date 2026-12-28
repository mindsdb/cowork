import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

const customMcpConnect = vi.hoisted(() => vi.fn());
const oauthCancel = vi.hoisted(() => vi.fn());
const customMcpRedirectUri = vi.hoisted(() => vi.fn());
const shell = vi.hoisted(() => ({ isWeb: false }));
vi.mock('../../../platform/host', () => ({
  host: { customMcpConnect, oauthCancel, customMcpRedirectUri, get isWeb() { return shell.isWeb; } },
}));

import CustomMcpConnectModal, { CUSTOM_MCP_REDIRECT_URI } from './CustomMcpConnectModal';

const URL = 'https://mcp.example.com/mcp';

function renderModal(props = {}) {
  const onClose = vi.fn();
  const onConnected = vi.fn();
  render(<CustomMcpConnectModal open onClose={onClose} onConnected={onConnected} {...props} />);
  return { onClose, onConnected };
}

async function fill(user, { label = 'Tracker', url = URL } = {}) {
  await user.type(screen.getByLabelText(/^Name/), label);
  await user.type(screen.getByLabelText(/^Server URL/), url);
}

afterEach(() => {
  customMcpConnect.mockReset();
  customMcpRedirectUri.mockReset();
  shell.isWeb = false;
});

describe('CustomMcpConnectModal', () => {
  it('connects a server with no login and says how many tools are on', async () => {
    const user = userEvent.setup();
    customMcpConnect.mockResolvedValue({ ok: true, id: 'cm-1', label: 'Tracker', serverUrl: URL, toolsOn: 2, toolsUnavailable: false });
    const { onConnected } = renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));

    expect(customMcpConnect).toHaveBeenCalledWith({ label: 'Tracker', url: URL });
    expect(await screen.findByText('Connected. 2 read-only tools are on.')).toBeTruthy();
    expect(onConnected).toHaveBeenCalledWith({ id: 'cm-1', label: 'Tracker' });
  });

  it('shows every login host before the browser opens, and sends them back on Continue', async () => {
    const user = userEvent.setup();
    customMcpConnect
      .mockResolvedValueOnce({ ok: false, code: 'confirm_login_hosts', loginHosts: ['auth.example.com', 'token.example.net'] })
      .mockResolvedValueOnce({ ok: true, id: 'cm-1', label: 'Tracker', serverUrl: URL, toolsOn: 1, toolsUnavailable: false });
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));

    const hosts = await screen.findByRole('group', { name: 'Your login and its code will go to:' });
    expect(hosts.textContent).toContain('auth.example.com');
    expect(hosts.textContent).toContain('token.example.net');
    expect(customMcpConnect).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Continue' }));

    expect(customMcpConnect).toHaveBeenLastCalledWith({
      label: 'Tracker', url: URL, confirmedLoginHosts: ['auth.example.com', 'token.example.net'],
    });
    expect(await screen.findByText('Connected. 1 read-only tool is on.')).toBeTruthy();
  });

  it('goes back to the fields from the host list without connecting', async () => {
    const user = userEvent.setup();
    customMcpConnect.mockResolvedValue({ ok: false, code: 'confirm_login_hosts', loginHosts: ['auth.example.com'] });
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await user.click(await screen.findByRole('button', { name: 'Back' }));

    expect(screen.getByLabelText(/^Server URL/)).toBeTruthy();
    expect(customMcpConnect).toHaveBeenCalledTimes(1);
  });

  it('sends a client ID and secret given under Advanced and shows the redirect URI', async () => {
    const user = userEvent.setup();
    customMcpConnect.mockResolvedValue({ ok: false, code: 'confirm_login_hosts', loginHosts: ['auth.example.com'] });
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: /Advanced/ }));
    expect(screen.getByText(CUSTOM_MCP_REDIRECT_URI)).toBeTruthy();
    await user.type(screen.getByLabelText(/^Client ID/), 'my-client');
    await user.type(screen.getByLabelText(/^Client secret/), 'shh');
    await user.click(screen.getByRole('button', { name: 'Connect' }));

    expect(customMcpConnect).toHaveBeenCalledWith({ label: 'Tracker', url: URL, clientId: 'my-client', clientSecret: 'shh' });
  });

  it('keeps Connect off until a name and URL are given, and for a secret with no client ID', async () => {
    const user = userEvent.setup();
    renderModal();

    expect(screen.getByRole('button', { name: 'Connect' }).disabled).toBe(true);
    await fill(user);
    expect(screen.getByRole('button', { name: 'Connect' }).disabled).toBe(false);
    await user.click(screen.getByRole('button', { name: /Advanced/ }));
    await user.type(screen.getByLabelText(/^Client secret/), 'shh');
    expect(screen.getByRole('button', { name: 'Connect' }).disabled).toBe(true);
  });

  it.each([
    [{ code: 'not_public', reason: 'x' }, "This address isn't on the public internet, so Anton won't connect to it."],
    [{ code: 'proxy_network', reason: 'x' }, "This network only allows connections through a proxy, which MCP servers added by URL can't use."],
    [{ code: 'needs_client_id', reason: 'x' }, 'This server needs a client ID. Add one under Advanced.'],
    // An over-the-air renderer can run on an older shell that still reports a cancel this way.
    [{ code: 'login_failed', reason: 'cancelled' }, "The login didn't finish: cancelled"],
    [{ code: 'login_cancelled', reason: 'The connection was cancelled.' }, 'The login was cancelled.'],
    [{ code: 'login_timed_out', reason: 'x' }, "The browser login didn't come back in time. Try again."],
    [{ code: 'login_refused', reason: 'The login server refused the login: invalid_scope' }, "The login server refused the login. Try again, or check the server's settings with its owner."],
    [{ code: 'login_denied', reason: 'The login was declined.' }, "The login was declined. If you didn't decline it, ask the server's owner whether your account may use this app."],
    [{ code: 'login_unavailable', reason: 'The login server had a problem: server_error' }, 'The login server had a problem. Try again later.'],
    [{ code: 'client_refused', reason: 'x' }, `The login server refused this client ID or its redirect URI. Check the client ID, and that ${CUSTOM_MCP_REDIRECT_URI} is registered for it.`],
    [{ code: 'grant_refused', reason: 'the token endpoint answered 400: invalid_grant' }, "The login didn't finish: the token endpoint answered 400: invalid_grant"],
    [{ code: 'keychain_unavailable', reason: 'x' }, "The system keychain isn't available, so the connection can't be stored safely."],
    [{ code: 'not_mcp', reason: 'x' }, "This address didn't answer as an MCP server. Check that it's the server's MCP address."],
    [{ code: 'something_else', reason: 'it broke' }, "Couldn't connect the server: it broke"],
    [{ code: 'port', reason: 'x' }, "Anton's cloud connects only on the standard https port. Remove the port from the URL."],
    [{ code: 'listing_too_large', reason: 'x' }, "This server's tool list is too large to read."],
  ])('shows its own message for %j, with the form usable again', async (refusal, message) => {
    const user = userEvent.setup();
    customMcpConnect.mockResolvedValue({ ok: false, ...refusal });
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));

    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByLabelText(/^Server URL/).disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Connect' }).disabled).toBe(false);
  });

  it('says to use Cancel while the browser login runs, and not before', async () => {
    const user = userEvent.setup();
    let findLogin = () => {};
    let finish = () => {};
    customMcpConnect
      .mockImplementationOnce(() => new Promise((resolve) => {
        findLogin = () => resolve({ ok: false, code: 'confirm_login_hosts', loginHosts: ['auth.example.com'] });
      }))
      .mockImplementationOnce(() => new Promise((resolve) => {
        finish = () => resolve({ ok: false, code: 'login_cancelled', reason: 'The connection was cancelled.' });
      }));
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    // Busy finding the server: no browser can open yet.
    expect(await screen.findByRole('button', { name: 'Connecting…' })).toBeTruthy();
    expect(screen.queryByText(/^Signing in\. If your browser/)).toBeNull();
    findLogin();

    await user.click(await screen.findByRole('button', { name: 'Continue' }));

    expect(await screen.findByText('Signing in. If your browser shows an error, select Cancel.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    finish();
    expect(await screen.findByText('The login was cancelled.')).toBeTruthy();
    expect(screen.queryByText(/^Signing in\. If your browser/)).toBeNull();
  });

  it('opens the browser anyway after a refused client, with the confirmed hosts and the skip', async () => {
    const user = userEvent.setup();
    let finish = () => {};
    customMcpConnect
      .mockResolvedValueOnce({ ok: false, code: 'confirm_login_hosts', loginHosts: ['auth.example.com'] })
      .mockResolvedValueOnce({ ok: false, code: 'client_refused', reason: 'x' })
      .mockImplementationOnce(() => new Promise((resolve) => {
        finish = () => resolve({ ok: true, id: 'cm-1', label: 'Tracker', serverUrl: URL, toolsOn: 1, toolsUnavailable: false });
      }));
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: /Advanced/ }));
    await user.type(screen.getByLabelText(/^Client ID/), 'my-client');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    const anyway = await screen.findByRole('button', { name: 'Open the browser anyway' });
    // Bordered, not the borderless ghost style that read as plain text in the app.
    expect(anyway.className.split(' ')).toContain('default');
    await user.click(anyway);

    expect(customMcpConnect).toHaveBeenCalledTimes(3);
    expect(customMcpConnect).toHaveBeenLastCalledWith({
      label: 'Tracker', url: URL, clientId: 'my-client', confirmedLoginHosts: ['auth.example.com'], skipClientCheck: true,
    });
    expect(await screen.findByText('Signing in. If your browser shows an error, select Cancel.')).toBeTruthy();
    finish();
    expect(await screen.findByText('Connected. 1 read-only tool is on.')).toBeTruthy();
  });

  it('drops "Open the browser anyway" once the fields change', async () => {
    const user = userEvent.setup();
    customMcpConnect
      .mockResolvedValueOnce({ ok: false, code: 'confirm_login_hosts', loginHosts: ['auth.example.com'] })
      .mockResolvedValueOnce({ ok: false, code: 'client_refused', reason: 'x' });
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: /Advanced/ }));
    await user.type(screen.getByLabelText(/^Client ID/), 'typo');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    await screen.findByRole('button', { name: 'Open the browser anyway' });

    await user.click(screen.getByRole('button', { name: /Advanced/ }));
    await user.type(screen.getByLabelText(/^Client ID/), '-fixed');

    expect(screen.queryByRole('button', { name: 'Open the browser anyway' })).toBeNull();
  });

  it('cancels a login in progress', async () => {
    const user = userEvent.setup();
    let finish = () => {};
    customMcpConnect.mockImplementation(() => new Promise((resolve) => {
      finish = () => resolve({ ok: false, code: 'login_cancelled', reason: 'The connection was cancelled.' });
    }));
    oauthCancel.mockImplementation(async () => finish());
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(oauthCancel).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('The login was cancelled.')).toBeTruthy();
  });

  it('says Cancel only stopped the wait, not that the sign-in failed', async () => {
    const user = userEvent.setup();
    customMcpConnect.mockResolvedValue({ ok: false, code: 'stopped_waiting', reason: '' });
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));

    expect(await screen.findByText(/^Stopped waiting for the sign-in\. If you already finished it/)).toBeTruthy();
    expect(screen.queryByText(/didn't finish/)).toBeNull();
  });

  it('on the web offers Cancel only once the login hosts are confirmed, and no browser hint', async () => {
    const user = userEvent.setup();
    shell.isWeb = true;
    customMcpRedirectUri.mockResolvedValue(null);
    let finish = () => {};
    customMcpConnect
      .mockImplementationOnce(() => new Promise((resolve) => {
        finish = () => resolve({ ok: false, code: 'confirm_login_hosts', loginHosts: ['auth.example.com'] });
      }))
      .mockImplementationOnce(() => new Promise(() => {}));
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(screen.getByRole('button', { name: 'Connecting…' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    finish();
    await screen.findByRole('group', { name: 'Your login and its code will go to:' });

    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('button', { name: 'Cancel' })).toBeTruthy();
    expect(screen.queryByText(/^Signing in\. If your browser/)).toBeNull();
  });

  it('says an unreadable answer could not be read, without the parser\'s text', async () => {
    const user = userEvent.setup();
    customMcpConnect.mockResolvedValue({ ok: false, code: 'unreadable_response', reason: '' });
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));

    expect(await screen.findByText("The server sent an answer Anton couldn't read. Try again.")).toBeTruthy();
  });

  it('keeps the reason a refused login metadata carries', async () => {
    const user = userEvent.setup();
    customMcpConnect.mockResolvedValue({ ok: false, code: 'invalid_response', reason: 'the authorization server metadata is missing an endpoint' });
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));

    expect(await screen.findByText("Couldn't connect the server: the authorization server metadata is missing an endpoint")).toBeTruthy();
  });

  it('warns when the server could not list its tools', async () => {
    const user = userEvent.setup();
    customMcpConnect.mockResolvedValue({ ok: true, id: 'cm-1', label: 'Tracker', serverUrl: URL, toolsOn: 0, toolsUnavailable: true });
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));

    expect(await screen.findByText(/the server's tools could not be listed/)).toBeTruthy();
  });

  it('shows the redirect address the web app reads from the server', async () => {
    const user = userEvent.setup();
    shell.isWeb = true;
    customMcpRedirectUri.mockResolvedValue('https://auth.example.com/v1/oauth/custom-mcp/callback');
    renderModal();

    await user.click(screen.getByRole('button', { name: /Advanced/ }));

    expect(await screen.findByText('https://auth.example.com/v1/oauth/custom-mcp/callback')).toBeTruthy();
    expect(screen.queryByText(CUSTOM_MCP_REDIRECT_URI)).toBeNull();
  });

  it('drops a typed secret once closed and opened again', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<CustomMcpConnectModal open onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /Advanced/ }));
    await user.type(screen.getByLabelText(/^Client secret/), 'shh');

    rerender(<CustomMcpConnectModal open={false} onClose={vi.fn()} />);
    rerender(<CustomMcpConnectModal open onClose={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: /Advanced/ }));

    await waitFor(() => expect(screen.getByLabelText(/^Client secret/).value).toBe(''));
  });

  it.each([
    ['moved', 'The server answered from another address. Check the URL, including whether it should end with a slash.'],
  ])('says plainly why the server was not added when the answer is %s', async (code, message) => {
    const user = userEvent.setup();
    shell.isWeb = true;
    customMcpRedirectUri.mockResolvedValue(null);
    customMcpConnect.mockResolvedValue({ ok: false, code, reason: 'auth text' });
    renderModal();

    await fill(user);
    await user.click(screen.getByRole('button', { name: 'Connect' }));

    expect(await screen.findByText(message)).toBeTruthy();
  });
});
