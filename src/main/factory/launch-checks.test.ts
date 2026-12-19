import { describe, expect, it, vi } from 'vitest';
import { LAUNCH_CHECK_CODES, type LaunchCheck } from '../../shared/factory-launch-checks';
import type { TabCliVersionRead } from './claude-cli';
import { projectLaunchChecks, runLaunchPreflight, shellStartupFile, type LaunchPreflightDeps } from './launch-checks';
import type { LoginShellRead } from './login-shell-env';
import type { SideloadAnswer } from '../../shared/factory-contract';

const HOME = '/Users/me/.cowork-factory/accounts/acct';
const USER_KEY = 'sk-ant-api03-users-own-export';

function goodRead(env: Record<string, string> = {}): LoginShellRead {
  return { ok: true, shell: '/bin/zsh', env: { PATH: '/Users/me/.local/bin:/usr/bin', ANTHROPIC_API_KEY: USER_KEY, ...env } };
}

interface Harness {
  readonly deps: LaunchPreflightDeps;
  readonly readShell: ReturnType<typeof vi.fn>;
  readonly readVersion: ReturnType<typeof vi.fn>;
  readonly reinstall: ReturnType<typeof vi.fn>;
}

function harness(options: {
  reads?: LoginShellRead[];
  /* PATH values that hold `claude`. */
  claudeOn?: string[];
  version?: TabCliVersionRead;
  healthy?: boolean;
  installed?: string[];
  reinstall?: () => void;
  sideload?: SideloadAnswer | null;
} = {}): Harness {
  const reads = [...(options.reads ?? [goodRead()])];
  const readShell = vi.fn(async () => reads.length > 1 ? reads.shift()! : reads[0]);
  const claudeOn = options.claudeOn ?? ['/Users/me/.local/bin:/usr/bin'];
  const current: TabCliVersionRead = { ok: true, version: '2.1.337' };
  const readVersion = vi.fn(async (): Promise<TabCliVersionRead> => options.version ?? current);
  const installed = new Set(options.installed ?? ['cowork-hook', 'cowork-mcp', 'cowork-mail']);
  const reinstall = vi.fn(options.reinstall ?? (() => { installed.add('cowork-hook'); }));
  return {
    readShell,
    readVersion,
    reinstall,
    deps: {
      coworkHome: HOME,
      sidecarHealthy: () => options.healthy ?? true,
      readShell,
      envOptions: { parentEnv: { PATH: '/usr/bin', ANTHROPIC_BASE_URL: 'http://127.0.0.1:26866/api/v1/factory/inference' }, localBin: '/Users/me/.local/bin' },
      findClaude: (env) => claudeOn.includes(env.PATH) ? `${env.PATH.split(':')[0]}/claude` : null,
      readVersion,
      helperInstalled: (file) => installed.has(file.slice(`${HOME}/bin/`.length)),
      repairMcpShim: async (helper) => installed.has(helper),
      reinstallHookShim: reinstall,
      sideload: async () => options.sideload ?? null,
    },
  };
}

function codes(checks: readonly LaunchCheck[]): string[] {
  return checks.map((check) => check.code);
}

describe('skill delivery previews', () => {
  it.each([['build', 'refusal'], ['answer', 'warning']] as const)('reports a missing repository for %s', async (flowAgent, level) => {
    const context = { harness: 'codex_tab', flowAgent, projectId: 'p', checkouts: [], skillDependencies: true } as const;
    expect(await projectLaunchChecks({}, context)).toEqual([{ code: 'codex_skills_no_repository', level }]);
    const plain = { ...context, checkouts: [{ path: '/plain', baseRef: null, includeCopy: false }], hasSkillRepository: false };
    expect(await projectLaunchChecks({}, plain)).toEqual([{ code: 'codex_skills_no_repository', level }]);
    const repo = { ...context, checkouts: [{ path: '/repo', baseRef: null, includeCopy: false }], hasSkillRepository: true };
    expect(await projectLaunchChecks({}, repo)).toEqual([]);
  });

  it.each([false, true])('honors the server-managed plugin setting %s ahead of local settings', async enabled => {
    const context = { harness: 'claude_code', projectId: 'p', flowAgent: 'build', skillDependencies: true } as const;
    const pluginDisabled = vi.fn(async () => enabled);
    const sideload = async () => ({ sideload_locked: false, project_folder: false, factory_plugin_enabled: enabled });
    expect(await projectLaunchChecks({ sideload, pluginDisabled }, context))
      .toEqual(enabled ? [] : [{ code: 'factory_plugin_disabled', level: 'warning' }]);
    expect(pluginDisabled).not.toHaveBeenCalled();
  });

  it('warns on a disabled inline plugin and rereads it before the next go', async () => {
    const context = { harness: 'claude_code', projectId: 'p', flowAgent: 'build', skillDependencies: true } as const;
    const pluginDisabled = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await projectLaunchChecks({ pluginDisabled }, context)).toEqual([{ code: 'factory_plugin_disabled', level: 'warning' }]);
    expect(await projectLaunchChecks({ pluginDisabled }, context)).toEqual([]);
  });
});

describe('runLaunchPreflight', () => {
  it('passes with no line on a current Claude Code, a healthy sidecar and both helpers, and keeps the version for harness_version', async () => {
    const { deps, readVersion } = harness();
    const preflight = await runLaunchPreflight(deps);
    expect(preflight.checks).toEqual([]);
    expect(preflight.harnessVersion).toBe('2.1.337');
    expect(preflight.launch?.cliPath).toBe('/Users/me/.local/bin/claude');
    expect(preflight.launch?.tabEnv.env.CLAUDE_CODE_DISABLE_AGENT_VIEW).toBe('1');
    expect(readVersion).toHaveBeenCalledWith('/Users/me/.local/bin/claude', preflight.launch?.tabEnv.env);
  });

  it('reads the shell again, fresh, when a good read has no claude, and launches on the fresh PATH', async () => {
    const { deps, readShell } = harness({
      reads: [goodRead({ PATH: '/usr/bin' }), goodRead({ PATH: '/opt/claude/bin:/usr/bin' })],
      claudeOn: ['/opt/claude/bin:/usr/bin'],
    });
    const preflight = await runLaunchPreflight(deps);
    expect(readShell.mock.calls).toEqual([[{}], [{ fresh: true }]]);
    expect(codes(preflight.checks)).toEqual([]);
    expect(preflight.launch?.cliPath).toBe('/opt/claude/bin/claude');
  });

  /* The launcher asks for a fresh read after its Library folder check
     stopped a launch, since the user moves the config folder in the shell's
     startup file. */
  it('reads the shell fresh from the start when the caller asks, and builds the tab from that read', async () => {
    const { deps, readShell } = harness({ reads: [goodRead({ CLAUDE_CONFIG_DIR: '/Users/me/claude-config' })] });
    const preflight = await runLaunchPreflight(deps, 'claude_code', undefined, { fresh: true });
    expect(readShell.mock.calls).toEqual([[{ fresh: true }]]);
    expect(preflight.launch?.tabEnv.env.CLAUDE_CONFIG_DIR).toBe('/Users/me/claude-config');
  });

  it("refuses with cli_missing when the fresh read has no claude either, and runs no version read", async () => {
    const { deps, readVersion } = harness({ claudeOn: [] });
    const preflight = await runLaunchPreflight(deps);
    expect(preflight.checks).toContainEqual({ code: 'cli_missing', level: 'refusal' });
    expect(preflight.launch).toBeNull();
    expect(preflight.harnessVersion).toBeNull();
    expect(readVersion).not.toHaveBeenCalled();
  });

  it("doesn't read again after a failed read, which was already fresh, and warns with the shell file, exit code and stderr", async () => {
    const failed: LoginShellRead = { ok: false, reason: 'shell_failed', shell: '/bin/zsh', detail: '1', stderr: '/Users/me/.zshrc:12: command not found: nvm_use\n' };
    const { deps, readShell } = harness({ reads: [failed], claudeOn: ['/Users/me/.local/bin:/usr/bin'] });
    const preflight = await runLaunchPreflight(deps);
    expect(readShell).toHaveBeenCalledTimes(1);
    expect(preflight.checks).toEqual([{
      code: 'shell_read_failed',
      level: 'warning',
      detail: { reason: 'shell_failed', shell: '/bin/zsh', shellFile: '~/.zshrc', exit: '1', stderr: '~/.zshrc:12' },
    }]);
    expect(preflight.launch?.tabEnv.env.PATH).toBe('/Users/me/.local/bin:/usr/bin');
    expect(preflight.launch?.tabEnv.env.ANTHROPIC_BASE_URL).toBeUndefined();
  });

  it('warns below 2.1.337 that asks are answered in the terminal, and below 2.1.310 too', async () => {
    const below310 = await runLaunchPreflight(harness({ version: { ok: true, version: '2.1.300' } }).deps);
    expect(below310.checks).toEqual([
      { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.300' } },
      { code: 'claude_below_2_1_310', level: 'warning', detail: { version: '2.1.300' } },
    ]);
    const below337 = await runLaunchPreflight(harness({ version: { ok: true, version: '2.1.336' } }).deps);
    expect(codes(below337.checks)).toEqual(['claude_below_2_1_337']);
    const current = await runLaunchPreflight(harness({ version: { ok: true, version: '2.1.337' } }).deps);
    expect(current.checks).toEqual([]);
  });

  it('says it could not read the version, rather than calling the CLI old, and records no version', async () => {
    const preflight = await runLaunchPreflight(harness({ version: { ok: false, reason: 'timed_out', detail: 'SIGKILL' } }).deps);
    expect(preflight.checks).toEqual([{ code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } }]);
    expect(preflight.harnessVersion).toBeNull();
    expect(preflight.launch).not.toBeNull();
  });

  it('waits for an unhealthy sidecar', async () => {
    const preflight = await runLaunchPreflight(harness({ healthy: false }).deps);
    expect(preflight.checks).toEqual([{ code: 'sidecar_waiting', level: 'wait' }]);
  });

  it('warns when the login shell exports CLAUDE_CODE_EFFORT_LEVEL, and not for an empty value or another spelling', async () => {
    const exported = await runLaunchPreflight(harness({ reads: [goodRead({ CLAUDE_CODE_EFFORT_LEVEL: 'high' })] }).deps);
    expect(exported.checks).toEqual([{ code: 'effort_env_exported', level: 'warning' }]);
    const empty = await runLaunchPreflight(harness({ reads: [goodRead({ CLAUDE_CODE_EFFORT_LEVEL: ' ' })] }).deps);
    expect(empty.checks).toEqual([]);
    const lowercase = await runLaunchPreflight(harness({ reads: [goodRead({ claude_code_effort_level: 'high' })] }).deps);
    expect(lowercase.checks).toEqual([]);
  });

  describe('the helpers in <cowork home>/bin', () => {
    it('reinstalls a missing cowork-hook in the account home and shows no line once it is back', async () => {
      const { deps, reinstall } = harness({ installed: ['cowork-mcp', 'cowork-mail'] });
      const preflight = await runLaunchPreflight(deps);
      expect(reinstall).toHaveBeenCalledWith(HOME);
      expect(preflight.checks).toEqual([]);
    });

    it("warns when cowork-hook can't be reinstalled", async () => {
      const { deps } = harness({ installed: ['cowork-mcp', 'cowork-mail'], reinstall: () => { throw new Error('Factory helper directory must be owned by the current user'); } });
      const preflight = await runLaunchPreflight(deps);
      expect(preflight.checks).toEqual([{ code: 'shim_missing', level: 'warning', detail: { helpers: ['cowork-hook'] } }]);
    });

    it('uses the result of a successful sidecar repair before showing the helpers warning', async () => {
      const { deps } = harness({ installed: ['cowork-hook'] });
      const repairMcpShim = vi.fn(async () => true);
      expect((await runLaunchPreflight({ ...deps, repairMcpShim })).checks).toEqual([]);
      expect(repairMcpShim.mock.calls).toEqual([['cowork-mcp'], ['cowork-mail']]);
    });

    it('reports a missing cowork-mail if the sidecar cannot restore it', async () => {
      const { deps } = harness({ installed: ['cowork-hook', 'cowork-mcp'] });
      const preflight = await runLaunchPreflight(deps);
      const codex = await runLaunchPreflight(deps, 'codex_tab');
      expect(codex.checks.map(check => check.code)).not.toContain('shim_missing');
      expect(preflight.checks).toEqual([{ code: 'shim_missing', level: 'warning', detail: { helpers: ['cowork-mail'] } }]);
    });

    it("reports cowork-mcp when the sidecar could not repair it", async () => {
      const { deps, reinstall } = harness({ installed: ['cowork-hook', 'cowork-mail'] });
      const preflight = await runLaunchPreflight(deps);
      expect(reinstall).not.toHaveBeenCalled();
      expect(preflight.checks).toEqual([{ code: 'shim_missing', level: 'warning', detail: { helpers: ['cowork-mcp'] } }]);
    });
  });

  it("sends the window no value from the tab's environment, only a recognized shell diagnostic", async () => {
    const failed: LoginShellRead = { ok: false, reason: 'timed_out', shell: '/bin/zsh', detail: 'SIGKILL', stderr: 'private startup fixture output\n' };
    const parentEnv = { PATH: '/usr/bin', MY_TOKEN: 'ghp_fixture_parent_secret', CLAUDE_CODE_EFFORT_LEVEL: 'max' };
    const { deps } = harness({ reads: [failed], claudeOn: ['/Users/me/.local/bin:/usr/bin'], healthy: false, installed: [], version: { ok: true, version: '2.1.300' } });
    const preflight = await runLaunchPreflight({ ...deps, envOptions: { parentEnv, localBin: '/Users/me/.local/bin' } });
    expect(preflight.launch?.tabEnv.env.MY_TOKEN).toBe('ghp_fixture_parent_secret');
    const sent = JSON.stringify(preflight.checks);
    expect(sent).not.toContain('ghp_fixture_parent_secret');
    expect(sent).not.toContain('max');
    expect(sent).not.toContain('private startup fixture output');
  });

  it('emits only listed codes, with each code at its one level', async () => {
    const failed: LoginShellRead = { ok: false, reason: 'shell_failed', shell: '/bin/zsh', detail: '1', stderr: null };
    const everything = await runLaunchPreflight(harness({
      reads: [failed], claudeOn: [], healthy: false, installed: [], reinstall: () => { throw new Error('no'); },
    }).deps);
    const levels = new Map(everything.checks.map((check) => [check.code, check.level]));
    expect([...levels.keys()].every((code) => (LAUNCH_CHECK_CODES as readonly string[]).includes(code))).toBe(true);
    expect(Object.fromEntries(levels)).toEqual({
      cli_missing: 'refusal', sidecar_waiting: 'wait', shell_read_failed: 'warning', shim_missing: 'warning',
    });
  });
});

describe("the sideload lock's check", () => {
  const CONTEXT = { projectId: 'proj_alpha', flowAgent: 'start_work' } as const;

  it("warns when the lock is on and the project's agent runs in its own folder", async () => {
    const { deps } = harness({ sideload: { sideload_locked: true, project_folder: true } });
    expect((await runLaunchPreflight(deps, 'claude_code', CONTEXT)).checks).toEqual([{ code: 'sideload_no_worktree', level: 'warning' }]);
  });

  it.each([
    ['the lock is off', { sideload_locked: false, project_folder: true }],
    ['the project has a repository', { sideload_locked: true, project_folder: false }],
    ['the sidecar gives no answer', null],
  ] as const)('stays quiet when %s', async (_case, sideload) => {
    const { deps } = harness({ sideload });
    expect((await runLaunchPreflight(deps, 'claude_code', CONTEXT)).checks).toEqual([]);
  });

  it('asks nothing without a project to check', async () => {
    const sideload = vi.fn(async () => ({ sideload_locked: true, project_folder: true }));
    const { deps } = harness();
    expect((await runLaunchPreflight({ ...deps, sideload })).checks).toEqual([]);
    expect(sideload).not.toHaveBeenCalled();
  });

  it('skips a writer, which the sidecar refuses a Project with no repository', async () => {
    const sideload = vi.fn(async () => ({ sideload_locked: true, project_folder: true }));
    for (const flowAgent of ['build', 'debug', 'review'] as const) {
      expect(await projectLaunchChecks({ sideload }, { projectId: 'proj_alpha', flowAgent })).toEqual([]);
    }
    expect(sideload).not.toHaveBeenCalled();
    expect(await projectLaunchChecks({ sideload }, { projectId: 'proj_alpha', flowAgent: 'coordinator' }))
      .toEqual([{ code: 'sideload_no_worktree', level: 'warning' }]);
  });

  it('reads the project checks alone, without the rest of the preflight', async () => {
    const sideload = vi.fn(async () => ({ sideload_locked: true, project_folder: true }));
    expect(await projectLaunchChecks({ sideload }, CONTEXT)).toEqual([{ code: 'sideload_no_worktree', level: 'warning' }]);
    expect(sideload).toHaveBeenCalledExactlyOnceWith('proj_alpha');
    expect(await projectLaunchChecks({}, CONTEXT)).toEqual([]);
    expect(await projectLaunchChecks({ sideload: async () => { throw new Error('down'); } }, CONTEXT)).toEqual([]);
  });
});

describe('shellStartupFile', () => {
  it('names the file each shell reads, and none for a shell it does not know', () => {
    expect(shellStartupFile('/bin/zsh')).toBe('~/.zshrc');
    expect(shellStartupFile('/opt/homebrew/bin/bash')).toBe('~/.bash_profile');
    expect(shellStartupFile('/opt/homebrew/bin/fish')).toBe('~/.config/fish/config.fish');
    expect(shellStartupFile('/bin/sh')).toBe('~/.profile');
    expect(shellStartupFile('/opt/homebrew/bin/nu')).toBeNull();
  });
});

describe('runLaunchPreflight for a Codex tab', () => {
  function codex(version: TabCliVersionRead | null) {
    const base = harness();
    const readCodexVersion = vi.fn(async (): Promise<TabCliVersionRead> => version ?? { ok: true, version: '0.174.0' });
    const deps: LaunchPreflightDeps = {
      ...base.deps,
      findClaude: () => null,
      findCodex: (env) => version === null ? null : `${env.PATH.split(':')[0]}/codex`,
      readCodexVersion,
    };
    return { deps, readCodexVersion, readVersion: base.readVersion };
  }

  it('reads codex on the tab PATH and starts with no check', async () => {
    const { deps, readCodexVersion, readVersion } = codex({ ok: true, version: '0.174.0' });
    const preflight = await runLaunchPreflight(deps, 'codex_tab');
    expect(preflight.checks).toEqual([]);
    expect(preflight.harnessVersion).toBe('0.174.0');
    expect(preflight.launch?.cliPath).toBe('/Users/me/.local/bin/codex');
    expect(readCodexVersion).toHaveBeenCalledWith('/Users/me/.local/bin/codex', expect.objectContaining({ PATH: '/Users/me/.local/bin:/usr/bin' }));
    expect(readVersion).not.toHaveBeenCalled();
  });

  it('refuses when codex isn’t on the tab PATH, and needs no claude', async () => {
    const preflight = await runLaunchPreflight(codex(null).deps, 'codex_tab');
    expect(codes(preflight.checks)).toEqual(['codex_missing']);
    expect(preflight.checks[0].level).toBe('refusal');
  });

  it('warns below the recorded minimum and when the version can’t be read', async () => {
    const old = await runLaunchPreflight(codex({ ok: true, version: '0.130.0' }).deps, 'codex_tab');
    expect(old.checks).toEqual([{ code: 'codex_below_minimum', level: 'warning', detail: { version: '0.130.0' } }]);
    const unread = await runLaunchPreflight(codex({ ok: false, reason: 'timed_out', detail: 'SIGKILL' }).deps, 'codex_tab');
    expect(unread.checks).toEqual([{ code: 'codex_below_minimum', level: 'warning', detail: { version: null } }]);
  });

  it.each([
    ['0.173.0', []],
    ['0.172.99', [{ code: 'codex_below_minimum', level: 'warning', detail: { version: '0.172.99' } }]],
    ['0.173.0-alpha.1', [{ code: 'codex_below_minimum', level: 'warning', detail: { version: '0.173.0-alpha.1' } }]],
    ['0.173.1-alpha.1', []],
  ] as const)('warns on %s only when it predates the recorded minimum', async (version, checks) => {
    const preflight = await runLaunchPreflight(codex({ ok: true, version }).deps, 'codex_tab');
    expect(preflight.checks).toEqual(checks);
    expect(preflight.harnessVersion).toBe(version);
  });

  it('reads the login shell again, fresh, when codex isn’t on the first read’s PATH', async () => {
    const base = harness({ reads: [goodRead({ PATH: '/usr/bin' }), goodRead({ PATH: '/opt/codex/bin:/usr/bin' })] });
    const deps: LaunchPreflightDeps = {
      ...base.deps,
      findClaude: () => null,
      findCodex: (env) => env.PATH === '/opt/codex/bin:/usr/bin' ? '/opt/codex/bin/codex' : null,
      readCodexVersion: async () => ({ ok: true, version: '0.175.0' }),
    };
    const preflight = await runLaunchPreflight(deps, 'codex_tab');
    expect(base.readShell.mock.calls).toEqual([[{}], [{ fresh: true }]]);
    expect(preflight.checks).toEqual([]);
    expect(preflight.launch?.cliPath).toBe('/opt/codex/bin/codex');
  });

  it('skips the Claude effort export check', async () => {
    const { deps } = codex({ ok: true, version: '0.174.0' });
    const exported = await runLaunchPreflight({ ...deps, readShell: async () => goodRead({ CLAUDE_CODE_EFFORT_LEVEL: 'high' }) }, 'codex_tab');
    expect(codes(exported.checks)).toEqual([]);
  });
});
