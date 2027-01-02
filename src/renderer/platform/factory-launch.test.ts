import { describe, expect, it, vi } from 'vitest';
import type { FactoryLaunchBridge } from '../../shared/factory-launch';
import { factoryLaunchHost, launchesInLanguage, launchesWithFailuresListed } from './factory-launch';

describe('factoryLaunchHost', () => {
  it('uses the preload bridge when the shell has one', () => {
    const bridge = { launch: vi.fn(), stopNow: vi.fn(), stopAllNow: vi.fn(), stop: vi.fn(), stopAll: vi.fn(), heldSetup: vi.fn(), readMemory: vi.fn(), readPermission: vi.fn(), previewWorktree: vi.fn(), worktreeAuthority: vi.fn(), reacquireWorktree: vi.fn(), checkBranch: vi.fn(), supportsHostedClaude: () => true } as unknown as FactoryLaunchBridge;
    expect(factoryLaunchHost(bridge)).toBe(bridge);
  });

  it('answers the permission read with null on a shell that predates it, and keeps the rest', async () => {
    const older = { launch: vi.fn(), stopNow: vi.fn(), stopAllNow: vi.fn(), heldSetup: vi.fn(), readMemory: vi.fn(), checkBranch: vi.fn(), supportsHostedClaude: () => true } as unknown as FactoryLaunchBridge;
    const host = factoryLaunchHost(older);
    expect(host.launch).toBe(older.launch);
    expect(host.checkBranch).toBe(older.checkBranch);
    expect(host.supportsHostedClaude()).toBe(true);
    await expect(host.readPermission({ harness: 'claude_code', workingFolder: '/w/repo' })).resolves.toBeNull();
  });

  it('answers the branch check as unavailable on a shell that predates it, and keeps the rest', async () => {
    const older = { launch: vi.fn(), stopNow: vi.fn(), stopAllNow: vi.fn(), heldSetup: vi.fn(), readMemory: vi.fn(), supportsHostedClaude: () => true } as unknown as FactoryLaunchBridge;
    const host = factoryLaunchHost(older);
    expect(host.launch).toBe(older.launch);
    expect(host.supportsHostedClaude()).toBe(true);
    await expect(host.checkBranch({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: null })).resolves.toEqual({ ok: false, error: 'unavailable' });
  });

  it('keeps existing launcher operations on an older shell and declines unsupported stops', async () => {
    const older = { launch: vi.fn() } as unknown as FactoryLaunchBridge;
    const host = factoryLaunchHost(older);
    expect(host.launch).toBe(older.launch);
    await expect(host.stopNow('s1')).resolves.toBe(false);
    await expect(host.stopAllNow()).resolves.toBe(false);
    await expect(host.stop('s1')).resolves.toBe(false);
    await expect(host.stopAll()).resolves.toBe(false);
  });

  it("exposes the shell's Pause and Stop calls, and answers Pause with false on a shell that predates it while keeping Stop", async () => {
    const members = { launch: vi.fn(), stopNow: vi.fn(), stopAllNow: vi.fn(), heldSetup: vi.fn(), readMemory: vi.fn(), readPermission: vi.fn(), previewWorktree: vi.fn(), worktreeAuthority: vi.fn(), reacquireWorktree: vi.fn(), checkBranch: vi.fn(), supportsHostedClaude: () => true };
    const full = { ...members, stop: vi.fn(), stopAll: vi.fn() } as unknown as FactoryLaunchBridge;
    expect(factoryLaunchHost(full)).toBe(full);
    const older = members as unknown as FactoryLaunchBridge;
    const host = factoryLaunchHost(older);
    expect(host.stopNow).toBe(older.stopNow);
    expect(host.stopAllNow).toBe(older.stopAllNow);
    expect(host.supportsHostedClaude()).toBe(true);
    await expect(host.stop('s1')).resolves.toBe(false);
    await expect(host.stopAll()).resolves.toBe(false);
  });

  it('keeps earlier shells’ launch calls and supplies the missing Start box capabilities', async () => {
    const launch = vi.fn();
    const host = factoryLaunchHost({ launch } as unknown as FactoryLaunchBridge);
    expect(host.launch).toBe(launch);
    expect(host.supportsHostedClaude()).toBe(false);
    await expect(host.readMemory()).resolves.toBeNull();
  });

  it('keeps hosted Start available on a shell that predates stops', async () => {
    const start = { heldSetup: vi.fn(), readMemory: vi.fn(), supportsHostedClaude: () => true } as unknown as FactoryLaunchBridge;
    const host = factoryLaunchHost(start);
    expect(host.supportsHostedClaude()).toBe(true);
    expect(host.heldSetup).toBe(start.heldSetup);
    await expect(host.stopNow('s1')).resolves.toBe(false);
  });

  it('requires a shell that can bind a Start click to its approval and displayed warnings', () => {
    const older = { stopNow: vi.fn(), stopAllNow: vi.fn(), readMemory: vi.fn(), supportsHostedClaude: () => true, supportsEngine: () => true } as unknown as FactoryLaunchBridge;
    const host = factoryLaunchHost(older);
    expect(host.supportsHostedClaude()).toBe(false);
    expect(host.supportsEngine?.()).toBeFalsy();
    expect(host.stopNow).toBe(older.stopNow);
    expect(host.stopAllNow).toBe(older.stopAllNow);
  });

  it('launches nothing on a shell without the launcher, and says why', async () => {
    const host = factoryLaunchHost(undefined);
    const checks = [{ code: 'cli_missing', level: 'refusal' }];

    await expect(host.preflight()).resolves.toEqual(checks);
    expect(host.projectChecks).toBeUndefined();
    expect(host.supportsHostedClaude()).toBe(false);
    await expect(host.readMemory()).resolves.toBeNull();
    await expect(host.readPermission({ harness: 'codex_tab', workingFolder: '/w/repo' })).resolves.toBeNull();
    await expect(host.launch('ask_1')).resolves.toEqual({ ok: false, refusal: { code: 'checks', checks } });
    await expect(host.stopNow('s1')).resolves.toBe(false);
    await expect(host.stopAllNow()).resolves.toBe(false);
    await expect(host.stop('s1')).resolves.toBe(false);
    await expect(host.stopAll()).resolves.toBe(false);
    await expect(host.heldSetup('ask_1')).resolves.toBeNull();
    await expect(host.checkBranch({ workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build', name: 'jdoe/wi-12' })).resolves.toEqual({ ok: false, error: 'unavailable' });
    await expect(host.endAgent('s1', ['ask_1'])).resolves.toEqual({ ok: false, reason: 'failed' });
    await expect(host.endAgent('s1', null)).resolves.toEqual({ ok: false, reason: 'failed' });
    await expect(host.agents()).resolves.toEqual([]);
    await expect(host.page('s1', 0)).resolves.toBeNull();
    const callback = vi.fn();
    host.onData(callback)();
    host.onOpened(callback)();
    host.onExit(callback)();
    expect(callback).not.toHaveBeenCalled();
  });

  it('resumes nothing, shows no restore card, never asks before a quit and pushes no relaunch on a shell without the launcher', async () => {
    const host = factoryLaunchHost(undefined);
    const callback = vi.fn();

    await expect(host.resumeAgent?.('s1')).resolves.toEqual({ ok: false, reason: 'unavailable' });
    await expect(host.restoreCard?.()).resolves.toBeNull();
    await expect(host.dismissRestoreCard?.()).resolves.toBeUndefined();
    await expect(host.quitAskShown?.('quit-1')).resolves.toBeUndefined();
    await expect(host.answerQuit?.('quit-1', true)).resolves.toBeUndefined();
    const unsubscribe = [host.onRestoreCard?.(callback), host.onQuitAsk?.(callback), host.onQuitAskClosed?.(callback), host.onRelaunched?.(callback)];
    expect(unsubscribe).toHaveLength(4);
    expect(unsubscribe.every(stop => typeof stop === 'function')).toBe(true);
    for (const stop of unsubscribe) stop?.();
    expect(callback).not.toHaveBeenCalled();
  });

  it('supplies the restore members to an older shell that the stub fills in', async () => {
    const host = factoryLaunchHost({ launch: vi.fn() } as unknown as FactoryLaunchBridge);
    await expect(host.restoreCard?.()).resolves.toBeNull();
    await expect(host.resumeAgent?.('s1')).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });

  it("offers Claude Code's trust read only where the shell has its own, so a shell that writes no trust asks nothing", () => {
    const members = { launch: vi.fn(), stopNow: vi.fn(), stopAllNow: vi.fn(), stop: vi.fn(), stopAll: vi.fn(), heldSetup: vi.fn(), readMemory: vi.fn(), readPermission: vi.fn(), previewWorktree: vi.fn(), worktreeAuthority: vi.fn(), reacquireWorktree: vi.fn(), checkBranch: vi.fn(), supportsHostedClaude: () => true };
    expect(factoryLaunchHost(members as unknown as FactoryLaunchBridge).readClaudeTrust).toBeUndefined();
    expect(factoryLaunchHost({ launch: vi.fn() } as unknown as FactoryLaunchBridge).readClaudeTrust).toBeUndefined();
    expect(factoryLaunchHost(undefined).readClaudeTrust).toBeUndefined();
    const readClaudeTrust = vi.fn();
    expect(factoryLaunchHost({ ...members, readClaudeTrust } as unknown as FactoryLaunchBridge).readClaudeTrust).toBe(readClaudeTrust);
    expect(factoryLaunchHost({ launch: vi.fn(), readClaudeTrust } as unknown as FactoryLaunchBridge).readClaudeTrust).toBe(readClaudeTrust);
  });

  it('leaves the restore members absent on a shell whose launcher predates them, so the window calls them with ?.', () => {
    const bridge = { launch: vi.fn(), stopNow: vi.fn(), stopAllNow: vi.fn(), stop: vi.fn(), stopAll: vi.fn(), heldSetup: vi.fn(), readMemory: vi.fn(), readPermission: vi.fn(), previewWorktree: vi.fn(), worktreeAuthority: vi.fn(), reacquireWorktree: vi.fn(), checkBranch: vi.fn(), supportsHostedClaude: () => true } as unknown as FactoryLaunchBridge;
    const host = factoryLaunchHost(bridge);
    expect(host).toBe(bridge);
    expect(host.resumeAgent).toBeUndefined();
    expect(host.restoreCard).toBeUndefined();
    expect(host.onQuitAsk).toBeUndefined();
    expect(host.onQuitAskClosed).toBeUndefined();
    expect(host.quitAskShown).toBeUndefined();
    expect(host.onRelaunched).toBeUndefined();
  });
});

describe('launchesWithFailuresListed', () => {
  const GIT = { resource_id: 'res-1', repo: 'mindsdb/docs', git: 'fatal: Could not read from remote repository.' };
  const refused = (refusal: object) => ({ code: 'branch_refused', refusal, openedSeq: 3 });

  /* An update can replace the page and leave the desktop main that names one repository, with no list. */
  it.each([
    ['one repository with no list', { error: 'git_failed', ...GIT }, { error: 'git_failed', failures: [GIT] }],
    ['a list', { error: 'git_failed', failures: [GIT, { ...GIT, resource_id: 'res-2' }] }, { error: 'git_failed', failures: [GIT, { ...GIT, resource_id: 'res-2' }] }],
    ['no repository', { error: 'git_failed', resource_id: null, repo: null, git: GIT.git }, { error: 'unavailable' }],
    ['another refusal', { error: 'branch_taken', repositories: [] }, { error: 'branch_taken', repositories: [] }],
  ])('reads a branch refusal that names %s, from a launch and from a held go', async (_case, answered, read) => {
    const host = launchesWithFailuresListed({
      launch: async () => ({ ok: false, refusal: refused(answered) }), heldSetup: async () => refused(answered),
    } as unknown as FactoryLaunchBridge);
    expect(await host.launch('ask_1')).toEqual({ ok: false, refusal: refused(read) });
    expect(await host.heldSetup('ask_1')).toEqual(refused(read));
  });

  it('passes on every other answer', async () => {
    const setup = { code: 'setup_failed', output: 'npm ERR!', timedOut: false };
    const started = { ok: true, agent: { sessionId: 'build-1' } };
    const launch = vi.fn(async (): Promise<unknown> => started);
    const heldSetup = vi.fn(async (): Promise<unknown> => setup);
    const host = launchesWithFailuresListed({ launch, heldSetup } as unknown as FactoryLaunchBridge);
    expect(await host.launch('ask_1', 'retry', { expectedOpenedSeq: 3 })).toBe(started);
    expect(launch).toHaveBeenCalledExactlyOnceWith('ask_1', 'retry', { expectedOpenedSeq: 3 });
    expect(await host.heldSetup('ask_1')).toBe(setup);
    heldSetup.mockResolvedValue(null);
    expect(await host.heldSetup('ask_1')).toBeNull();
  });
});

describe('launchesInLanguage', () => {
  it("names the app's language at each launch's click, and keeps the rest of the launcher", async () => {
    const launch = vi.fn(async () => ({ ok: true }));
    const stop = vi.fn();
    let language: string | null = 'pt-BR';
    const host = launchesInLanguage({ launch, stop } as unknown as FactoryLaunchBridge, () => language);
    expect(host.stop).toBe(stop);
    await host.launch('ask_1', undefined, { expectedOpenedSeq: 3 });
    await host.launch('ask_2', 'retry');
    language = null;
    await host.launch('ask_3', undefined, { expectedOpenedSeq: 4 });
    expect(launch.mock.calls).toEqual([
      ['ask_1', undefined, { expectedOpenedSeq: 3, uiLocale: 'pt-BR' }],
      ['ask_2', 'retry', { uiLocale: 'pt-BR' }],
      ['ask_3', undefined, { expectedOpenedSeq: 4 }],
    ]);
  });
});
