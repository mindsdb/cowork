import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ADDON_STATUSES, authorizationFromStatus, createNotificationAuthorizationReader } from './notification-authorization';

describe('the addon answer strings', () => {
  it('are the strings scripts/notification-settings.mm returns', () => {
    const source = readFileSync(join(__dirname, '../../../scripts/notification-settings.mm'), 'utf8');
    const returned = [...source.matchAll(/return "([^"]+)";/g)].map(match => match[1]);
    expect(new Set(returned)).toEqual(new Set(ADDON_STATUSES));
  });
});

describe('authorizationFromStatus', () => {
  it.each([
    ['denied', 'denied'],
    ['authorized', 'allowed'],
    ['provisional', 'allowed'],
    ['notDetermined', 'unknown'],
    ['unknown', 'unknown'],
    ['something new', 'unknown'],
  ])('maps %s to %s', (status, expected) => {
    expect(authorizationFromStatus(status)).toBe(expected);
  });
});

describe('createNotificationAuthorizationReader', () => {
  it('reads through the addon on macOS', async () => {
    const authorizationStatus = vi.fn(async () => 'denied' as const);
    const read = createNotificationAuthorizationReader('darwin', () => ({ authorizationStatus }));
    await expect(read()).resolves.toBe('denied');
    await expect(read()).resolves.toBe('denied');
    expect(authorizationStatus).toHaveBeenCalledTimes(2);
  });

  it('loads the addon once', async () => {
    const load = vi.fn(() => ({ authorizationStatus: async () => 'authorized' as const }));
    const read = createNotificationAuthorizationReader('darwin', load);
    await read();
    await read();
    expect(load).toHaveBeenCalledOnce();
  });

  it.each(['win32', 'linux'] as const)('answers unknown on %s without loading the addon', async (platform) => {
    const load = vi.fn();
    await expect(createNotificationAuthorizationReader(platform, load)()).resolves.toBe('unknown');
    expect(load).not.toHaveBeenCalled();
  });

  it('answers unknown when the addon is missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const read = createNotificationAuthorizationReader('darwin', () => { throw new Error('Cannot find module'); });
    await expect(read()).resolves.toBe('unknown');
    warn.mockRestore();
  });

  it('answers unknown when the read rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const read = createNotificationAuthorizationReader('darwin', () => ({
      authorizationStatus: async () => { throw new Error('read failed'); },
    }));
    await expect(read()).resolves.toBe('unknown');
    warn.mockRestore();
  });
});
