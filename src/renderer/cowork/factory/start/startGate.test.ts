import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StartHarness } from '../../../../shared/factory-contract';
import type { ClaudePermissionReading } from '../../../../shared/factory-permission';
import type { WorktreePreview } from '../../../../shared/factory-worktree';
import { shellRunsHarness, shellRunsLaunchMode, startHold, type StartGateFacts } from './startGate';

/* The desktop's launcher: an older shell lacks supportsEngine and
   mindshubNotices. */
const host = vi.hoisted(() => ({
  supportsHostedClaude: vi.fn<() => boolean>(),
  supportsEngine: undefined as (() => boolean) | undefined,
  mindshubNotices: undefined as (() => Promise<readonly never[]>) | undefined,
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryLaunch: host,
}));

const FREE: WorktreePreview = {
  held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [], ports: {},
};
const HELD = { held_by: 'build-12', holder_session_id: 'build-session' } as const;
const READS: ClaudePermissionReading = { harness: 'claude_code', unreadable: null, autoModeDisabled: false, configDirFromEnv: false };
/* The same settings, with the user file reading as unknown. */
const UNKNOWN: ClaudePermissionReading = { ...READS, unreadable: { scope: 'user', problem: 'not_json' } };

/* A writer's Claude Code Start that nothing holds. */
const CLEAR: StartGateFacts = { pick: {}, writer: true, preview: FREE, reading: READS };

beforeEach(() => {
  host.supportsHostedClaude.mockReturnValue(true);
  host.supportsEngine = () => true;
  host.mindshubNotices = async () => [];
});

describe("the gate a next-agent ask's Start reads, on its card and for Auto", () => {
  it('holds nothing for a Start this desktop launches, into a folder no busy agent holds, with settings that read', () => {
    expect(startHold(CLEAR)).toBeNull();
    expect(startHold({ ...CLEAR, preview: { ...FREE, ...HELD } })).toBeNull();
    /* An idle holder's background tasks freeze with it at the Start. */
    expect(startHold({ ...CLEAR, preview: { ...FREE, ...HELD, holder_background: true } })).toBeNull();
    /* No reading: a terminal tab with no settings line, or a read that answered none. */
    expect(startHold({ ...CLEAR, reading: null })).toBeNull();
  });

  it("holds a writer's Start until its folder reads, and while the agent that holds the folder is busy", () => {
    expect(startHold({ ...CLEAR, preview: null })).toBe('folder_unread');
    expect(startHold({ ...CLEAR, preview: { ...FREE, ...HELD, holder_busy: true } })).toBe('holder_busy');
  });

  it("holds no Start that can queue behind the busy agent, but for a Codex tab that only End agent frees", () => {
    const busy = { ...FREE, ...HELD, holder_busy: true };
    expect(startHold({ ...CLEAR, preview: busy, queues: true })).toBeNull();
    expect(startHold({ ...CLEAR, preview: { ...busy, holder_reason: 'holder_codex_terminal' }, queues: true })).toBe('holder_busy');
    /* A shared folder names no one agent to queue behind. */
    expect(startHold({ ...CLEAR, preview: { ...busy, holder_session_id: null }, queues: true })).toBe('holder_busy');
    expect(startHold({ ...CLEAR, preview: null, queues: true })).toBe('folder_unread');
  });

  it('shows the settings file that the busy agent hid, where the Start can queue', () => {
    const busy = { ...FREE, ...HELD, holder_busy: true };
    expect(startHold({ ...CLEAR, preview: busy, reading: UNKNOWN })).toBe('holder_busy');
    expect(startHold({ ...CLEAR, preview: busy, reading: UNKNOWN, queues: true })).toBe('settings_unknown');
  });

  it('reads no folder for an agent that writes no code', () => {
    expect(startHold({ ...CLEAR, writer: false, preview: null })).toBeNull();
  });

  it("holds a Start while one of the user's own Claude Code settings files reads as unknown", () => {
    expect(startHold({ ...CLEAR, reading: UNKNOWN })).toBe('settings_unknown');
  });

  it.each<[string, StartHarness | undefined]>([
    ['Claude Code where hosted agents run', undefined],
    ['a Codex tab where hosted agents run', 'codex_tab'],
    ['the Codex engine on a shell that runs it', 'codex_engine'],
    ['Anton on a shell that runs the engine', 'anton'],
  ])('launches %s', (_case, harness) => {
    expect(shellRunsHarness(harness)).toBe(true);
    expect(startHold({ ...CLEAR, pick: { harness } })).toBeNull();
  });

  it.each<[string, StartHarness | undefined, () => void]>([
    ['Claude Code where hosted agents don’t run', undefined, () => { host.supportsHostedClaude.mockReturnValue(false); }],
    ['a Codex tab where hosted agents don’t run', 'codex_tab', () => { host.supportsHostedClaude.mockReturnValue(false); }],
    ['the Codex engine on a shell that has no engine', 'codex_engine', () => { host.supportsEngine = undefined; }],
    ['the Codex engine on a shell that says the engine is off', 'codex_engine', () => { host.supportsEngine = () => false; }],
    ['Anton on a shell that has no engine', 'anton', () => { host.supportsEngine = undefined; }],
  ])('holds a Start of %s', (_case, harness, shell) => {
    shell();
    expect(shellRunsHarness(harness)).toBe(false);
    expect(startHold({ ...CLEAR, pick: { harness } })).toBe('shell');
  });

  it('launches the engine and Anton where hosted agents don’t run', () => {
    host.supportsHostedClaude.mockReturnValue(false);
    expect(startHold({ ...CLEAR, pick: { harness: 'codex_engine' } })).toBeNull();
    expect(startHold({ ...CLEAR, pick: { harness: 'anton' } })).toBeNull();
  });

  it('launches a MindsHub pick only on a shell with the MindsHub launch, and any other pick on every shell', () => {
    expect(shellRunsLaunchMode('mindshub')).toBe(true);
    host.mindshubNotices = undefined;
    expect(shellRunsLaunchMode('mindshub')).toBe(false);
    for (const mode of ['own_login', null, undefined] as const) expect(shellRunsLaunchMode(mode)).toBe(true);
  });
});
