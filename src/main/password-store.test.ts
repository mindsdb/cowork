import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const keytar = { getPassword: vi.fn(), setPassword: vi.fn(), deletePassword: vi.fn(), findCredentials: vi.fn() };
const imports = { failuresLeft: 0 };
vi.mock('keytar', () => ({
  get default() {
    if (imports.failuresLeft > 0) {
      imports.failuresLeft -= 1;
      throw new Error('native binding failed to load');
    }
    return keytar;
  },
}));
vi.mock('./cowork-home', () => ({ buildKind: () => 'preview' }));
const fallback = {
  getFallbackPassword: vi.fn(), setFallbackPassword: vi.fn(), deleteFallbackPassword: vi.fn(), setFallbackDeleted: vi.fn(),
  waitingAccounts: vi.fn((): string[] => []), waitingChange: vi.fn(),
};
vi.mock('./keychain-fallback', () => fallback);

const CHECK = ['cowork-store-check-preview', 'open', 'yes'];
const realPlatform = process.platform;
const on = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform, configurable: true });
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
/* The store's answer to its first write, which is where it asks the user. */
let answer: { open: () => void; cancel: () => void };

async function freshRun() {
  vi.resetModules();
  const keychain = await import('./keychain-service');
  const customMcp = await import('./custom-mcp-keychain');
  return { keychain, customMcp };
}

beforeEach(() => {
  imports.failuresLeft = 0;
  vi.resetAllMocks();
  keytar.getPassword.mockResolvedValue(null);
  keytar.findCredentials.mockResolvedValue([]);
  keytar.deletePassword.mockResolvedValue(true);
  fallback.getFallbackPassword.mockReturnValue(null);
  fallback.waitingAccounts.mockReturnValue([]);
  keytar.setPassword.mockResolvedValue(undefined).mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
    answer = { open: resolve, cancel: () => reject(new Error('Cancelled')) };
  }));
});
afterEach(() => { on(realPlatform); });

describe('a Linux password store that asks the user', () => {
  it('is asked once, while every other read and write waits', async () => {
    on('linux');
    const { keychain, customMcp } = await freshRun();
    const calls = [keychain.setRefreshToken('gmail', 'a', 'token-a'), keychain.setRefreshToken('gmail', 'b', 'token-b'),
      keychain.getRefreshToken('gmail', 'c'), customMcp.listConnectionIds('/store')];
    await settled();
    expect(keytar.setPassword.mock.calls).toEqual([CHECK]);
    expect(keytar.getPassword).not.toHaveBeenCalled();
    expect(keytar.findCredentials).not.toHaveBeenCalled();

    answer.open();
    await Promise.all(calls);

    expect(keytar.setPassword.mock.calls.slice(1).map((call) => call[2])).toEqual(['token-a', 'token-b']);
    expect(keytar.getPassword).toHaveBeenCalledTimes(1);
    expect(fallback.setFallbackPassword).not.toHaveBeenCalled();
    await keychain.setRefreshToken('gmail', 'd', 'token-d');
    expect(keytar.setPassword.mock.calls.filter((call) => call[0] === CHECK[0])).toHaveLength(1);
  });

  it('is not asked again after a cancel: the run uses the fallback file', async () => {
    on('linux');
    const { keychain, customMcp } = await freshRun();
    fallback.getFallbackPassword.mockReturnValue('kept');
    const write = keychain.setRefreshToken('gmail', 'a', 'token-a');
    const read = keychain.getRefreshToken('gmail', 'b');
    await settled();
    answer.cancel();
    await write;
    await expect(read).resolves.toBe('kept');
    await keychain.setRefreshToken('gmail', 'c', 'token-c');

    expect(fallback.setFallbackPassword.mock.calls.map((call) => call[2])).toEqual(['token-a', 'token-c']);
    expect(keytar.setPassword.mock.calls).toEqual([CHECK]);
    expect(keytar.getPassword).not.toHaveBeenCalled();
    /* keytar's findCredentials ends the app on a locked item, and custom MCP never uses the file. */
    await expect(customMcp.listConnectionIds('/store')).rejects.toThrow('the keychain could not be opened');
    expect(keytar.findCredentials).not.toHaveBeenCalled();
  });

  it('asks again at the next start', async () => {
    on('linux');
    const first = await freshRun();
    const write = first.keychain.setRefreshToken('gmail', 'a', 'token-a');
    await settled();
    answer.cancel();
    await write;
    const next = await freshRun();
    await next.keychain.setRefreshToken('gmail', 'b', 'token-b');
    expect(keytar.setPassword.mock.calls.map((call) => call[2])).toEqual(['yes', 'yes', 'token-b']);
  });

  it('keeps a value that keytar refuses, such as an empty one, from closing the store', async () => {
    on('linux');
    const { keychain } = await freshRun();
    const first = keychain.getRefreshToken('gmail', 'a');
    await settled();
    answer.open();
    await first;
    keytar.setPassword.mockRejectedValueOnce(new Error('Password is required.'));
    await keychain.setRefreshToken('gmail', 'b', '');
    await keychain.setRefreshToken('gmail', 'c', 'token-c');
    expect(fallback.setFallbackPassword.mock.calls.map((call) => call[2])).toEqual(['']);
    expect(keytar.setPassword.mock.calls.at(-1)?.[2]).toBe('token-c');
  });
});

it('loads keytar again after it failed to load once', async () => {
  on('linux');
  imports.failuresLeft = 1;
  const { keychain } = await freshRun();
  await keychain.setRefreshToken('gmail', 'a', 'token-a');
  expect(fallback.setFallbackPassword).toHaveBeenCalledTimes(1);
  const later = keychain.setRefreshToken('gmail', 'b', 'token-b');
  await settled();
  answer.open();
  await later;
  expect(keytar.setPassword.mock.calls.at(-1)?.[2]).toBe('token-b');
});

it.each(['darwin', 'win32'] as const)('writes nothing of its own on %s', async (platform) => {
  on(platform);
  const { keychain } = await freshRun();
  const write = keychain.setRefreshToken('gmail', 'a', 'token-a');
  await keychain.setRefreshToken('gmail', 'b', 'token-b');
  answer.open();
  await write;
  expect(keytar.setPassword.mock.calls.map((call) => call[2])).toEqual(['token-a', 'token-b']);
});
