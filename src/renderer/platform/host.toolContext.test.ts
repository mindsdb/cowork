// The side panel's MCP tool listing on the desktop goes to main over the bridge,
// which holds the app secret. On the web, and from a shell without the bridge,
// the wrapper answers null so the caller asks the route itself.

import { afterEach, describe, expect, it, vi } from 'vitest';

const OFF = [{ engine: 'gmail', name: 'Work mail' }];

/** host.ts as loaded under `bridge`, the preload's window.antontron. */
async function loadHost(bridge: unknown) {
  vi.resetModules();
  (window as unknown as { antontron?: unknown }).antontron = bridge;
  return (await import('./host')).host;
}

afterEach(() => {
  delete (window as unknown as { antontron?: unknown }).antontron;
  vi.resetModules();
});

describe('host.connectionToolContext', () => {
  it("asks main through the bridge on the desktop, with the chat's turned-off list", async () => {
    const answer = { ok: true, data: { connections: [] } };
    const call = vi.fn(async () => answer);
    const host = await loadHost({ connectionToolContext: call });

    await expect(host.connectionToolContext(OFF)).resolves.toBe(answer);
    expect(call).toHaveBeenCalledWith({ disabledConnections: OFF });
  });

  it('answers null from a desktop shell that predates the bridge', async () => {
    const host = await loadHost({});

    await expect(host.connectionToolContext(OFF)).resolves.toBeNull();
  });

  it('answers null on the web', async () => {
    const host = await loadHost(undefined);

    await expect(host.connectionToolContext(OFF)).resolves.toBeNull();
  });
});
