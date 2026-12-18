import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { FLOW_AGENTS } from './factory-contract';
import {
  claudeConfigCommandCopy,
  claudeDefaultMode,
  claudeAllowCopy,
  claudeModeCopy,
  claudeRecommendation,
  classifyPermission,
  codexConfigCopy,
  codexManagedSandbox,
  codexRecommendation,
  codexRulesCopy,
  codexSandboxUnderManaged,
  effectiveClaudeMode,
  permissionCopies,
  permissionRecommendation,
  readingSkipsAsks,
  type ClaudeModeContext,
  type ClaudePermissionReading,
  type CodexPermissionReading,
  type PermissionAgent,
  type PermissionCopy,
  type PermissionReading,
} from './factory-permission';

const SETTINGS_FILE = '/Users/tester/.claude/settings.json';
const CONFIG_FILE = '/Users/tester/.codex/config.toml';
const RULES_FILE = '/Users/tester/.codex/rules/default.rules';
const GIT_RULES = ['Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git checkout -b:*)', 'Bash(git merge:*)'];

function claude(fields: Partial<ClaudePermissionReading> = {}): ClaudePermissionReading {
  return {
    harness: 'claude_code', defaultMode: null, source: 'builtin', refusedBypassFallback: false, notApplied: null, unreadable: null,
    sharedSettingsUnread: false, userAllowRules: false, claudeVersion: '2.1.337', settingsFile: SETTINGS_FILE, autoModeDisabled: false, configDirFromEnv: false, ...fields,
  };
}

function codex(fields: Partial<CodexPermissionReading> = {}): CodexPermissionReading {
  return {
    harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, fileKeys: [], unknown: null, adminFile: null,
    managed: null, configFile: CONFIG_FILE, rulesFile: RULES_FILE, codexHomeFromEnv: false, ...fields,
  };
}

const AGENTS: readonly PermissionAgent[] = [...FLOW_AGENTS, 'build_part'];
const GIT_AGENTS: readonly PermissionAgent[] = ['build', 'build_part', 'debug', 'review'];
const PLAN_GO_AGENTS: readonly PermissionAgent[] = ['build', 'debug', 'review'];

/* The current Claude Code, with auto mode on. */
const CURRENT: ClaudeModeContext = { version: '2.1.337', autoModeDisabled: false };

describe('claudeDefaultMode', () => {
  it('takes the six modes, and reads manual as default, as Claude Code’s schema does', () => {
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']) expect(claudeDefaultMode(mode)).toBe(mode);
    expect(claudeDefaultMode('manual')).toBe('default');
  });

  it.each([['a capitalized mode', 'Plan'], ['a misspelled mode', 'acceptedits'], ['a number', 5], ['null', null], ['a list', ['plan']]])(
    'rejects %s', (_case, value) => {
      expect(claudeDefaultMode(value)).toBeUndefined();
    },
  );
});

describe('effectiveClaudeMode', () => {
  it('takes the local file, then the project file, then the user file', () => {
    expect(effectiveClaudeMode([
      { scope: 'user', defaultMode: 'default' },
      { scope: 'project', defaultMode: 'acceptEdits' },
      { scope: 'local', defaultMode: 'plan' },
    ], CURRENT)).toEqual({ defaultMode: 'plan', source: 'local', refusedBypassFallback: false, notApplied: null });
    expect(effectiveClaudeMode([
      { scope: 'user', defaultMode: 'default' },
      { scope: 'project', defaultMode: 'acceptEdits' },
      { scope: 'local', defaultMode: null },
    ], CURRENT)).toEqual({ defaultMode: 'acceptEdits', source: 'project', refusedBypassFallback: false, notApplied: null });
    expect(effectiveClaudeMode([{ scope: 'user', defaultMode: 'dontAsk' }], CURRENT))
      .toEqual({ defaultMode: 'dontAsk', source: 'user', refusedBypassFallback: false, notApplied: null });
  });

  it('takes the first of two files of one scope: the root’s local file over the starting folder’s', () => {
    expect(effectiveClaudeMode([{ scope: 'local', defaultMode: 'plan' }, { scope: 'local', defaultMode: 'dontAsk' }], CURRENT))
      .toMatchObject({ defaultMode: 'plan', source: 'local' });
    expect(effectiveClaudeMode([{ scope: 'local', defaultMode: null }, { scope: 'local', defaultMode: 'dontAsk' }], CURRENT))
      .toMatchObject({ defaultMode: 'dontAsk', source: 'local' });
  });

  it.each([
    ['project', 'auto'],
    ['project', 'bypassPermissions'],
    ['local', 'auto'],
    ['local', 'bypassPermissions'],
  ] as const)('records a %s %s default as not applied and lets the lower scopes decide', (scope, mode) => {
    expect(effectiveClaudeMode([{ scope, defaultMode: mode }, { scope: 'user', defaultMode: 'acceptEdits' }], CURRENT))
      .toEqual({ defaultMode: 'acceptEdits', source: 'user', refusedBypassFallback: false, notApplied: { mode, scope } });
  });

  it.each(['project', 'local'] as const)('starts in default from a lone %s bypassPermissions, and in the built-in mode from a lone auto', (scope) => {
    expect(effectiveClaudeMode([{ scope, defaultMode: 'bypassPermissions' }], CURRENT)).toEqual({
      defaultMode: 'default', source: scope, refusedBypassFallback: true, notApplied: { mode: 'bypassPermissions', scope },
    });
    expect(effectiveClaudeMode([{ scope, defaultMode: 'auto' }], CURRENT))
      .toEqual({ defaultMode: null, source: 'builtin', refusedBypassFallback: false, notApplied: { mode: 'auto', scope } });
  });

  it('starts in default when a refused bypassPermissions sits below a refused auto, and names the auto as not applied', () => {
    expect(effectiveClaudeMode([{ scope: 'local', defaultMode: 'auto' }, { scope: 'project', defaultMode: 'bypassPermissions' }], CURRENT)).toEqual({
      defaultMode: 'default', source: 'project', refusedBypassFallback: true, notApplied: { mode: 'auto', scope: 'local' },
    });
  });

  it('records the highest scope that is not applied, and applies auto or bypassPermissions from the user file', () => {
    expect(effectiveClaudeMode([
      { scope: 'project', defaultMode: 'bypassPermissions' },
      { scope: 'local', defaultMode: 'auto' },
      { scope: 'user', defaultMode: 'bypassPermissions' },
    ], CURRENT)).toEqual({ defaultMode: 'bypassPermissions', source: 'user', refusedBypassFallback: false, notApplied: { mode: 'auto', scope: 'local' } });
    expect(effectiveClaudeMode([{ scope: 'user', defaultMode: 'auto' }], CURRENT))
      .toEqual({ defaultMode: 'auto', source: 'user', refusedBypassFallback: false, notApplied: null });
  });

  it.each([
    ['2.1.256', 'bypassPermissions', 'project', null],
    ['an unread version', 'bypassPermissions', 'project', null],
    ['2.1.257', 'acceptEdits', 'user', { mode: 'bypassPermissions', scope: 'project' }],
  ] as const)('on %s, applies a project bypassPermissions only below 2.1.257', (version, defaultMode, source, notApplied) => {
    const files = [{ scope: 'project', defaultMode: 'bypassPermissions' }, { scope: 'user', defaultMode: 'acceptEdits' }] as const;
    expect(effectiveClaudeMode(files, { version: version === 'an unread version' ? null : version, autoModeDisabled: false }))
      .toEqual({ defaultMode, source, refusedBypassFallback: false, notApplied });
  });

  it('never applies a project auto, whatever the version', () => {
    expect(effectiveClaudeMode([{ scope: 'project', defaultMode: 'auto' }], { version: null, autoModeDisabled: false }))
      .toMatchObject({ source: 'builtin', notApplied: { mode: 'auto', scope: 'project' } });
  });

  it('is the built-in auto mode when no file sets a mode', () => {
    expect(effectiveClaudeMode([], CURRENT)).toEqual({ defaultMode: null, source: 'builtin', refusedBypassFallback: false, notApplied: null });
    expect(effectiveClaudeMode([{ scope: 'user', defaultMode: null }], CURRENT))
      .toEqual({ defaultMode: null, source: 'builtin', refusedBypassFallback: false, notApplied: null });
    expect(effectiveClaudeMode([], { version: null, autoModeDisabled: false })).toMatchObject({ defaultMode: null, source: 'builtin' });
  });

  it('starts in default where auto mode is off: by disableAutoMode, or on a Claude Code older than 2.1.283', () => {
    const off: ClaudeModeContext = { version: '2.1.337', autoModeDisabled: true };
    expect(effectiveClaudeMode([], off)).toEqual({ defaultMode: 'default', source: 'builtin', refusedBypassFallback: false, notApplied: null });
    expect(effectiveClaudeMode([{ scope: 'user', defaultMode: 'auto' }], off)).toMatchObject({ defaultMode: 'default', source: 'user' });
    expect(effectiveClaudeMode([{ scope: 'user', defaultMode: 'plan' }], off)).toMatchObject({ defaultMode: 'plan', source: 'user' });
    expect(effectiveClaudeMode([], { version: '2.1.282', autoModeDisabled: false })).toMatchObject({ defaultMode: 'default', source: 'builtin' });
    expect(effectiveClaudeMode([], { version: '2.1.283', autoModeDisabled: false })).toMatchObject({ defaultMode: null, source: 'builtin' });
  });

  it('puts managed settings above every user file, and applies any mode from them', () => {
    expect(effectiveClaudeMode([
      { scope: 'local', defaultMode: 'plan' },
      { scope: 'managed', defaultMode: 'bypassPermissions' },
    ], CURRENT)).toEqual({ defaultMode: 'bypassPermissions', source: 'managed', refusedBypassFallback: false, notApplied: null });
  });
});

describe('classifyPermission', () => {
  describe('Claude Code', () => {
    it.each([
      ['bypassPermissions', { kind: 'skips_asks' }],
      ['dontAsk', { kind: 'dont_ask' }],
      ['auto', { kind: 'auto' }],
      ['acceptEdits', { kind: 'mode', mode: 'acceptEdits' }],
      ['plan', { kind: 'mode', mode: 'plan' }],
      ['default', { kind: 'mode', mode: 'default' }],
    ] as const)('classifies %s', (mode, setting) => {
      expect(classifyPermission(claude({ defaultMode: mode, source: 'user' })))
        .toEqual({ harness: 'claude_code', setting, notApplied: null, unreadable: null, outranksUserFile: null });
    });

    it('reads no mode as the built-in default, and a built-in default with auto off as default', () => {
      expect(classifyPermission(claude()).setting).toEqual({ kind: 'builtin' });
      expect(classifyPermission(claude({ defaultMode: 'default' })).setting).toEqual({ kind: 'mode', mode: 'default' });
    });

    it('reads an unreadable file as unknown, names it beside a warning, and never hides a warning from a file it read', () => {
      const unreadable = { scope: 'project', problem: 'not_json' } as const;
      expect(classifyPermission(claude({ unreadable }))).toMatchObject({ setting: { kind: 'unknown' }, unreadable });
      expect(classifyPermission(claude({ unreadable, defaultMode: 'acceptEdits', source: 'user' })).setting).toEqual({ kind: 'unknown' });
      expect(classifyPermission(claude({ unreadable, defaultMode: 'auto', source: 'user' })).setting).toEqual({ kind: 'unknown' });
      expect(classifyPermission(claude({ unreadable, defaultMode: 'bypassPermissions', source: 'user' })))
        .toMatchObject({ setting: { kind: 'skips_asks' }, unreadable });
      expect(classifyPermission(claude({ unreadable, defaultMode: 'dontAsk', source: 'user' }))).toMatchObject({ setting: { kind: 'dont_ask' }, unreadable });
    });

    it('carries the default Claude Code does not apply beside the mode it does', () => {
      const notApplied = { mode: 'auto', scope: 'project' } as const;
      expect(classifyPermission(claude({ notApplied }))).toMatchObject({ harness: 'claude_code', setting: { kind: 'builtin' }, notApplied });
      expect(classifyPermission(claude({ notApplied, defaultMode: 'bypassPermissions', source: 'user' })))
        .toMatchObject({ harness: 'claude_code', setting: { kind: 'skips_asks' }, notApplied });
    });

    it('names a repository file whose own mode outranks the user file, but not a refused bypassPermissions’s default', () => {
      expect(classifyPermission(claude({ defaultMode: 'dontAsk', source: 'local' })).outranksUserFile).toBe('local');
      expect(classifyPermission(claude({ defaultMode: 'acceptEdits', source: 'project' })).outranksUserFile).toBe('project');
      expect(classifyPermission(claude({ defaultMode: 'acceptEdits', source: 'user' })).outranksUserFile).toBeNull();
      expect(classifyPermission(claude({ defaultMode: null, source: 'builtin' })).outranksUserFile).toBeNull();
      expect(classifyPermission(claude({
        defaultMode: 'default', source: 'project', refusedBypassFallback: true, notApplied: { mode: 'bypassPermissions', scope: 'project' },
      })).outranksUserFile).toBeNull();
    });
  });

  describe('Codex', () => {
    it.each([
      ['untrusted', { approvalPolicy: 'untrusted' }, 'setting', true],
      ['untrusted beside a full-access sandbox', { approvalPolicy: 'untrusted', sandboxMode: 'danger-full-access' }, 'skips_asks', true],
      ['never with danger-full-access', { approvalPolicy: 'never', sandboxMode: 'danger-full-access' }, 'skips_asks_full_access', false],
      ['never with the :danger-full-access profile', { approvalPolicy: 'never', defaultPermissions: ':danger-full-access' }, 'skips_asks_full_access', false],
      ['never alone', { approvalPolicy: 'never' }, 'skips_asks_refuses', false],
      ['never with a read-only sandbox', { approvalPolicy: 'never', sandboxMode: 'read-only' }, 'skips_asks_refuses', false],
      ['never with the :workspace profile', { approvalPolicy: 'never', defaultPermissions: ':workspace' }, 'skips_asks_refuses', false],
      ['never with a custom profile', { approvalPolicy: 'never', defaultPermissions: 'wide' }, 'skips_asks_unclear', false],
      ['danger-full-access alone', { sandboxMode: 'danger-full-access' }, 'skips_asks', false],
      ['danger-full-access with on-request', { approvalPolicy: 'on-request', sandboxMode: 'danger-full-access' }, 'skips_asks', false],
      ['the :danger-full-access profile alone', { defaultPermissions: ':danger-full-access' }, 'skips_asks', false],
      ['on-request with workspace-write', { approvalPolicy: 'on-request', sandboxMode: 'workspace-write' }, 'setting', false],
      ['the :workspace profile', { approvalPolicy: 'on-request', defaultPermissions: ':workspace' }, 'setting', false],
      ['a granular table', { approvalPolicy: 'granular' }, 'unclear', false],
      ['a custom profile with on-request', { approvalPolicy: 'on-request', defaultPermissions: 'wide' }, 'unclear', false],
      ['nothing set', {}, 'setting', false],
      ['an unreadable file', { unknown: 'unreadable' }, 'unknown', false],
      ['a top-level profile', { unknown: 'legacy_profile' }, 'unknown', false],
    ] as const)('classifies %s', (_case, fields, kind, retiredPolicy) => {
      expect(classifyPermission(codex(fields))).toEqual({ harness: 'codex_tab', setting: { kind }, retiredPolicy });
    });

    it('warns on every never and every full access, and on nothing else', () => {
      expect([
        codex({ approvalPolicy: 'never' }),
        codex({ approvalPolicy: 'never', defaultPermissions: 'wide' }),
        codex({ approvalPolicy: 'never', sandboxMode: 'danger-full-access' }),
        codex({ approvalPolicy: 'untrusted', sandboxMode: 'danger-full-access' }),
      ].map(readingSkipsAsks)).toEqual([true, true, true, true]);
      expect([
        codex({ approvalPolicy: 'granular' }),
        codex({ defaultPermissions: 'wide' }),
        codex({ approvalPolicy: 'untrusted' }),
        codex({ unknown: 'unreadable' }),
      ].map(readingSkipsAsks)).toEqual([false, false, false, false]);
    });
  });
});

describe('the recommendation', () => {
  it('names a recommendation for every flow agent and for Build’s parts', () => {
    for (const agent of AGENTS) {
      expect(claudeRecommendation(agent).harness).toBe('claude_code');
      expect(codexRecommendation(agent, codex())?.harness).toBe('codex_tab');
    }
  });

  it.each([
    ['start_work', 'plan', 'default'],
    ['answer', 'plan', 'default'],
    ['pr_review', 'default', null],
    ['coordinator', 'default', null],
    ['build', 'plan', 'default'],
    ['debug', 'plan', 'default'],
    ['review', 'plan', 'default'],
    ['build_part', 'acceptEdits', null],
  ] as const)('starts Claude Code’s %s in %s, then %s after the go on its plan', (agent, start, afterPlanGo) => {
    expect(claudeRecommendation(agent)).toEqual({ harness: 'claude_code', start, afterPlanGo });
    expect(permissionRecommendation(agent, claude())).toEqual({ harness: 'claude_code', start, afterPlanGo });
  });

  it('starts every Codex agent read-only on on-request, Build’s parts in workspace-write, and moves Build, Debug and Review at the go', () => {
    const readOnly = { kind: 'sandbox', sandboxMode: 'read-only', approvalPolicy: 'on-request' } as const;
    const workspace = { kind: 'sandbox', sandboxMode: 'workspace-write', approvalPolicy: 'on-request' } as const;
    for (const agent of AGENTS) {
      const expected = agent === 'build_part'
        ? { harness: 'codex_tab', start: workspace, afterPlanGo: null }
        : { harness: 'codex_tab', start: readOnly, afterPlanGo: PLAN_GO_AGENTS.includes(agent) ? workspace : null };
      expect(codexRecommendation(agent, codex())).toEqual(expected);
      expect(permissionRecommendation(agent, codex())).toEqual(expected);
    }
  });

  it('names the matching profile when the user’s config sets default_permissions', () => {
    const reading = codex({ defaultPermissions: ':workspace' });
    expect(codexRecommendation('build', reading)).toEqual({
      harness: 'codex_tab',
      start: { kind: 'profile', defaultPermissions: ':read-only', approvalPolicy: 'on-request' },
      afterPlanGo: { kind: 'profile', defaultPermissions: ':workspace', approvalPolicy: 'on-request' },
    });
    expect(codexRecommendation('build_part', reading)?.start).toEqual({ kind: 'profile', defaultPermissions: ':workspace', approvalPolicy: 'on-request' });
  });

  /* Codex 0.175.0 takes a managed default_permissions over the launch's
     `-c default_permissions` and takes --sandbox over it: under a managed
     :danger-full-access it ran workspace-write given --sandbox
     workspace-write, and full access given `-c default_permissions=":workspace"`.
     So --sandbox goes only where it tightens the managed profile: a built-in
     profile that writes more than the sandbox. */
  it.each([
    ['read-only over a managed :workspace', ':workspace', 'build', { kind: 'sandbox', sandboxMode: 'read-only' }, { kind: 'profile', defaultPermissions: ':workspace' }],
    ['read-only over a managed :danger-full-access', ':danger-full-access', 'answer', { kind: 'sandbox', sandboxMode: 'read-only' }, null],
    ['read-only, then workspace-write, over a managed :danger-full-access', ':danger-full-access', 'build',
      { kind: 'sandbox', sandboxMode: 'read-only' }, { kind: 'sandbox', sandboxMode: 'workspace-write' }],
    ['workspace-write for a Build part over a managed :danger-full-access', ':danger-full-access', 'build_part',
      { kind: 'sandbox', sandboxMode: 'workspace-write' }, null],
    ['the profile under a managed :read-only, which read-only doesn’t tighten', ':read-only', 'answer', { kind: 'profile', defaultPermissions: ':read-only' }, null],
    ['the profile for a Build part under a managed :read-only, never --sandbox workspace-write', ':read-only', 'build_part',
      { kind: 'profile', defaultPermissions: ':workspace' }, null],
    ['the profile for a Build part under a managed :workspace', ':workspace', 'build_part', { kind: 'profile', defaultPermissions: ':workspace' }, null],
    ['the profile under a managed custom profile, which can limit reads', 'corp', 'answer', { kind: 'profile', defaultPermissions: ':read-only' }, null],
  ] as const)('names %s', (_case, profile, agent, start, afterPlanGo) => {
    const reading = codex({ defaultPermissions: profile, managed: { path: '/etc/codex/managed_config.toml', keys: ['default_permissions'] } });
    const setting = (form: typeof start | typeof afterPlanGo) => form && { ...form, approvalPolicy: 'on-request' };
    expect(codexRecommendation(agent, reading)).toEqual({ harness: 'codex_tab', start: setting(start), afterPlanGo: setting(afterPlanGo) });
  });

  it('names the profile when a managed file sets other keys, beneath a user’s default_permissions', () => {
    expect(codexRecommendation('build', codex({ defaultPermissions: ':workspace', managed: { path: '/etc/codex/managed_config.toml', keys: ['approval_policy'] } }))
      ?.start).toEqual({ kind: 'profile', defaultPermissions: ':read-only', approvalPolicy: 'on-request' });
  });

  it('recommends and copies nothing on approval_policy = "untrusted" from config.toml or the managed file, or on a reading it couldn’t make', () => {
    const managed = { layer: 'managed', path: '/etc/codex/managed_config.toml' } as const;
    for (const agent of AGENTS) {
      for (const reading of [
        codex({ approvalPolicy: 'untrusted' }), codex({ approvalPolicy: 'untrusted', adminFile: managed }),
        codex({ unknown: 'unreadable' }), codex({ unknown: 'legacy_profile' }),
      ]) {
        expect(codexRecommendation(agent, reading)).toBeNull();
        expect(permissionCopies(agent, reading)).toEqual([]);
      }
    }
  });

  it('recommends and copies to the top of config.toml on approval_policy = "untrusted" from the system file, which config.toml outranks', () => {
    const reading = codex({ approvalPolicy: 'untrusted', adminFile: { layer: 'system', path: '/etc/codex/config.toml' } });
    expect(codexRecommendation('answer', reading)?.start).toEqual({ kind: 'sandbox', sandboxMode: 'read-only', approvalPolicy: 'on-request' });
    expect(codexConfigCopy('answer', reading)).toMatchObject({ kind: 'codex_top', file: CONFIG_FILE });
  });
});

describe('the managed file and Ask in the Inbox’s sandbox', () => {
  const MANAGED_FILE = '/etc/codex/managed_config.toml';
  /* What the managed file does to the agent's recommended setting at the
     start or after the go on its plan, or null where Cowork recommends none. */
  const managedNote = (agent: PermissionAgent, reading: CodexPermissionReading, when: 'start' | 'afterPlanGo' = 'start') => {
    const setting = codexRecommendation(agent, reading)?.[when];
    return setting ? codexManagedSandbox(setting, reading) : null;
  };

  /* The sandbox Codex 0.175.0 ran with a managed sandbox_mode and the
     launch's --sandbox, each pair run once. */
  it.each([
    ['a managed full access, with --sandbox workspace-write', 'danger-full-access', 'workspace-write', 'read-only'],
    ['a managed read-only, with --sandbox workspace-write', 'read-only', 'workspace-write', 'read-only'],
    ['a managed workspace-write, with --sandbox danger-full-access', 'workspace-write', 'danger-full-access', 'read-only'],
    ['a managed workspace-write, with the same --sandbox', 'workspace-write', 'workspace-write', 'workspace-write'],
    ['a managed full access, with the same --sandbox', 'danger-full-access', 'danger-full-access', 'danger-full-access'],
    ['a managed full access, with --sandbox read-only', 'danger-full-access', 'read-only', 'read-only'],
    ['a managed workspace-write, with --sandbox read-only', 'workspace-write', 'read-only', 'read-only'],
  ])('runs the sandbox Codex ran under %s', (_case, managed, flag, ran) => {
    expect(codexSandboxUnderManaged(managed, flag)).toBe(ran);
  });

  it.each([
    ['a Build part under a managed sandbox_mode = "danger-full-access"', 'build_part', codex({
      sandboxMode: 'danger-full-access', managed: { path: MANAGED_FILE, keys: ['sandbox_mode'] },
    }), { kind: 'read_only', sandboxMode: 'danger-full-access' }],
    ['a Build part under a managed sandbox_mode = "read-only"', 'build_part', codex({
      sandboxMode: 'read-only', managed: { path: MANAGED_FILE, keys: ['sandbox_mode'] },
    }), { kind: 'read_only', sandboxMode: 'read-only' }],
    ['a Build part under a managed :read-only profile', 'build_part', codex({
      defaultPermissions: ':read-only', managed: { path: MANAGED_FILE, keys: ['default_permissions'] },
    }), { kind: 'profile', profile: ':read-only' }],
    ['an Answer under a managed custom profile', 'answer', codex({
      defaultPermissions: 'corp', managed: { path: MANAGED_FILE, keys: ['default_permissions'] },
    }), { kind: 'profile', profile: 'corp' }],
  ] as const)('notes what the managed file does to %s', (_case, agent, reading, note) => {
    expect(managedNote(agent, reading)).toEqual(note);
  });

  it.each([
    ['a Build part under a managed sandbox_mode = "workspace-write"', 'build_part', codex({
      sandboxMode: 'workspace-write', managed: { path: MANAGED_FILE, keys: ['sandbox_mode'] },
    })],
    ['an Answer under a managed sandbox_mode = "danger-full-access", as read-only holds', 'answer', codex({
      sandboxMode: 'danger-full-access', managed: { path: MANAGED_FILE, keys: ['sandbox_mode'] },
    })],
    ['an Answer under a managed :workspace, which --sandbox read-only outranks', 'answer', codex({
      defaultPermissions: ':workspace', managed: { path: MANAGED_FILE, keys: ['default_permissions'] },
    })],
    ['an Answer under a managed :read-only, the profile it asks for', 'answer', codex({
      defaultPermissions: ':read-only', managed: { path: MANAGED_FILE, keys: ['default_permissions'] },
    })],
    ['a Build part under a managed :danger-full-access, which --sandbox workspace-write outranks', 'build_part', codex({
      defaultPermissions: ':danger-full-access', managed: { path: MANAGED_FILE, keys: ['default_permissions'] },
    })],
    ['a Build part beneath a managed file that sets approval_policy alone', 'build_part', codex({
      approvalPolicy: 'never', sandboxMode: 'danger-full-access', managed: { path: MANAGED_FILE, keys: ['approval_policy'] },
    })],
    ['a Build part with no managed file', 'build_part', codex({ approvalPolicy: 'never', sandboxMode: 'danger-full-access' })],
    ['a reading it couldn’t make', 'build_part', codex({ unknown: 'unreadable', managed: null })],
  ] as const)('notes nothing for %s', (_case, agent, reading) => {
    expect(managedNote(agent, reading)).toBeNull();
  });

  /* Build's setting after the go on its plan: a managed default_permissions
     outranks `-c default_permissions=":workspace"`, and a managed
     sandbox_mode holds --sandbox workspace-write to read-only unless it is
     workspace-write itself. */
  it.each([
    ['a managed :read-only profile', { defaultPermissions: ':read-only', managed: { path: MANAGED_FILE, keys: ['default_permissions'] } },
      { kind: 'profile', profile: ':read-only' }],
    ['a managed custom profile', { defaultPermissions: 'corp', managed: { path: MANAGED_FILE, keys: ['default_permissions'] } },
      { kind: 'profile', profile: 'corp' }],
    ['a managed sandbox_mode = "read-only"', { sandboxMode: 'read-only', managed: { path: MANAGED_FILE, keys: ['sandbox_mode'] } },
      { kind: 'read_only', sandboxMode: 'read-only' }],
    ['a managed sandbox_mode = "danger-full-access"', { sandboxMode: 'danger-full-access', managed: { path: MANAGED_FILE, keys: ['sandbox_mode'] } },
      { kind: 'read_only', sandboxMode: 'danger-full-access' }],
  ] as const)('notes what %s does to Build’s setting after the go', (_case, fields, note) => {
    expect(managedNote('build', codex(fields), 'afterPlanGo')).toEqual(note);
  });

  it.each([
    ['a managed :workspace, the profile it names', { defaultPermissions: ':workspace', managed: { path: MANAGED_FILE, keys: ['default_permissions'] } }],
    ['a managed :danger-full-access, which --sandbox workspace-write outranks',
      { defaultPermissions: ':danger-full-access', managed: { path: MANAGED_FILE, keys: ['default_permissions'] } }],
    ['a managed sandbox_mode = "workspace-write"', { sandboxMode: 'workspace-write', managed: { path: MANAGED_FILE, keys: ['sandbox_mode'] } }],
    ['no managed file', { approvalPolicy: 'never', defaultPermissions: ':read-only' }],
  ] as const)('notes nothing for Build’s setting after the go under %s', (_case, fields) => {
    expect(managedNote('build', codex(fields), 'afterPlanGo')).toBeNull();
  });
});

describe('Copy setting', () => {
  /* A user's settings file as a person writes it, with its own mode and
     rules. */
  const OWN_FILE = [
    '{',
    '  "model": "opus",',
    '  "permissions": {',
    '    "defaultMode": "dontAsk",',
    '    "allow": [',
    '      "Read",',
    '      "Bash(npm test:*)"',
    '    ],',
    '    "deny": [',
    '      "Read(./.env)"',
    '    ]',
    '  }',
    '}',
  ].join('\n');

  /* The edit each copy's text asks for, done literally on the file's text:
     the mode copy in place of the "defaultMode" value, rules at the start of
     the "allow" list, and a list as the "allow" value, added as the first
     member where the file has none. */
  function applyCopy(file: string, copy: PermissionCopy): string {
    const edited = (() => {
      switch (copy.kind) {
        case 'claude_mode': return file.replace(/("defaultMode": )"[^"]*"/, (_match, key: string) => `${key}${copy.text}`);
        case 'claude_allow_rules': return file.replace('"allow": [', `"allow": [\n${copy.text}`);
        case 'claude_allow_list': return file.includes('"allow": []')
          ? file.replace('"allow": []', `"allow": ${copy.text}`)
          : file.replace('"permissions": {', `"permissions": {\n"allow": ${copy.text},`);
        default: throw new Error(`no file edit for ${copy.kind}`);
      }
    })();
    expect(edited).not.toBe(file);
    return edited;
  }

  it('copies each agent’s starting mode as the "defaultMode" value, for the user’s settings file', () => {
    for (const agent of AGENTS) {
      const copy = claudeModeCopy(agent, claude({ settingsFile: '/cfg/settings.json', configDirFromEnv: true }));
      expect(copy).toEqual({ kind: 'claude_mode', text: JSON.stringify(claudeRecommendation(agent).start), file: '/cfg/settings.json' });
    }
  });

  it('copies the Git rules for the agents that commit, as rules to put before the user’s own or as the whole list, and none for the others', () => {
    for (const agent of AGENTS) {
      const rules = claudeAllowCopy(agent, claude({ userAllowRules: true }));
      const list = claudeAllowCopy(agent, claude({ userAllowRules: false }));
      if (!GIT_AGENTS.includes(agent)) {
        expect([rules, list]).toEqual([null, null]);
        continue;
      }
      expect(rules).toMatchObject({ kind: 'claude_allow_rules', file: SETTINGS_FILE });
      expect(JSON.parse(`[${rules?.text}"own"]`)).toEqual([...GIT_RULES, 'own']);
      expect(list).toMatchObject({ kind: 'claude_allow_list', file: SETTINGS_FILE });
      expect(JSON.parse(list?.text ?? '')).toEqual(GIT_RULES);
    }
  });

  it('keeps the user’s own allow and deny rules and sets the new mode when each copy is applied as its text says', () => {
    const reading = claude({ defaultMode: 'dontAsk', source: 'user', userAllowRules: true, claudeVersion: '2.1.310' });
    const copies = permissionCopies('build', reading);
    expect(copies.map((copy) => copy.kind)).toEqual(['claude_mode', 'claude_allow_rules']);
    const edited = copies.reduce(applyCopy, OWN_FILE);
    expect(JSON.parse(edited)).toEqual({
      model: 'opus',
      permissions: { defaultMode: 'plan', allow: [...GIT_RULES, 'Read', 'Bash(npm test:*)'], deny: ['Read(./.env)'] },
    });
  });

  it('gives the whole allow list to a file with no allow rules, and the file still parses with its deny rules', () => {
    const reading = claude({ defaultMode: 'bypassPermissions', source: 'user', userAllowRules: false, claudeVersion: '2.1.310' });
    const withoutAllow = '{\n  "permissions": {\n    "defaultMode": "bypassPermissions",\n    "deny": ["Read(./.env)"]\n  }\n}';
    const emptyAllow = '{\n  "permissions": {\n    "defaultMode": "bypassPermissions",\n    "allow": [],\n    "deny": ["Read(./.env)"]\n  }\n}';
    for (const file of [withoutAllow, emptyAllow]) {
      const copies = permissionCopies('debug', reading);
      expect(copies.map((copy) => copy.kind)).toEqual(['claude_mode', 'claude_allow_list']);
      expect(JSON.parse(copies.reduce(applyCopy, file))).toEqual({
        permissions: { defaultMode: 'plan', allow: GIT_RULES, deny: ['Read(./.env)'] },
      });
    }
    expect(JSON.parse(permissionCopies('answer', reading).reduce(applyCopy, withoutAllow))).toEqual({
      permissions: { defaultMode: 'plan', deny: ['Read(./.env)'] },
    });
  });

  it('offers Claude Code’s /config command first on a version checked to write the user’s settings file, and never on an older or unread one', () => {
    for (const agent of AGENTS) {
      const copy = claudeConfigCommandCopy(agent, claude({ settingsFile: '/cfg/settings.json', configDirFromEnv: true }));
      expect(copy).toEqual({ kind: 'claude_command', text: `/config permissionMode=${claudeRecommendation(agent).start}`, file: '/cfg/settings.json' });
    }
    expect(claudeConfigCommandCopy('build', claude({ claudeVersion: '2.1.336' }))?.text).toBe('/config permissionMode=plan');
    expect(claudeConfigCommandCopy('build', claude({ claudeVersion: '2.1.335' }))).toBeNull();
    expect(claudeConfigCommandCopy('build', claude({ claudeVersion: null }))).toBeNull();
    expect(permissionCopies('build', claude()).map((copy) => [copy.kind, copy.file]))
      .toEqual([['claude_command', SETTINGS_FILE], ['claude_mode', SETTINGS_FILE], ['claude_allow_list', SETTINGS_FILE]]);
    expect(permissionCopies('build', claude({ claudeVersion: '2.1.310' })).map((copy) => copy.kind)).toEqual(['claude_mode', 'claude_allow_list']);
  });

  it('copies the Codex config lines for the top of a file that sets none of the keys', () => {
    const copy = codexConfigCopy('build', codex());
    expect(copy).toMatchObject({ kind: 'codex_top', file: CONFIG_FILE });
    expect(parseToml(copy?.text ?? '')).toEqual({ approval_policy: 'on-request', sandbox_mode: 'read-only' });
    expect(parseToml(codexConfigCopy('build_part', codex())?.text ?? '')).toEqual({ approval_policy: 'on-request', sandbox_mode: 'workspace-write' });
  });

  it('copies default_permissions in place of sandbox_mode when the user’s config sets it', () => {
    const reading = codex({ defaultPermissions: ':workspace' });
    expect(parseToml(codexConfigCopy('answer', reading)?.text ?? '')).toEqual({ approval_policy: 'on-request', default_permissions: ':read-only' });
    expect(parseToml(codexConfigCopy('build_part', reading)?.text ?? '')).toEqual({ approval_policy: 'on-request', default_permissions: ':workspace' });
  });

  it('names the keys a file sets, so the copy replaces them and the file still parses', () => {
    const file = 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\nmodel = "o5"\n';
    const copy = codexConfigCopy('build', codex({ approvalPolicy: 'never', sandboxMode: 'danger-full-access', fileKeys: ['approval_policy', 'sandbox_mode'] }));
    expect(copy).toMatchObject({ kind: 'codex_replace', keys: ['approval_policy', 'sandbox_mode'] });
    if (copy?.kind !== 'codex_replace') throw new Error('expected a replace copy');
    expect(() => parseToml(copy.text + file)).toThrow();
    const kept = file.split('\n').filter((line) => !copy.keys.some((key) => line.startsWith(`${key} =`)));
    expect(parseToml(copy.text + kept.join('\n'))).toEqual({ approval_policy: 'on-request', sandbox_mode: 'read-only', model: 'o5' });
    expect(codexConfigCopy('build', codex({ defaultPermissions: ':workspace', fileKeys: ['default_permissions'] })))
      .toMatchObject({ kind: 'codex_replace', keys: ['default_permissions'] });
  });

  it('replaces only the keys the user’s file sets, and puts the rest at its top, which outranks the system file', () => {
    const system = codex({ approvalPolicy: 'never', sandboxMode: 'danger-full-access', adminFile: { layer: 'system', path: '/etc/codex/config.toml' } });
    expect(codexConfigCopy('build', system)).toMatchObject({ kind: 'codex_top', file: CONFIG_FILE });
    const file = 'sandbox_mode = "danger-full-access"\nmodel = "o5"\n';
    const copy = codexConfigCopy('build', codex({ approvalPolicy: 'never', sandboxMode: 'danger-full-access', fileKeys: ['sandbox_mode'] }));
    expect(copy).toMatchObject({ kind: 'codex_replace', file: CONFIG_FILE, keys: ['sandbox_mode'] });
    if (copy?.kind !== 'codex_replace') throw new Error('expected a replace copy');
    const kept = file.split('\n').filter((line) => !copy.keys.some((key) => line.startsWith(`${key} =`)));
    expect(parseToml(copy.text + kept.join('\n'))).toEqual({ approval_policy: 'on-request', sandbox_mode: 'read-only', model: 'o5' });
  });

  it('copies one prefix rule per Git command for an agent that commits, into the rules file', () => {
    for (const agent of AGENTS) {
      const copy = codexRulesCopy(agent, codex({ rulesFile: '/codex/rules/default.rules' }));
      if (!GIT_AGENTS.includes(agent)) {
        expect(copy).toBeNull();
        continue;
      }
      expect(copy).toEqual({
        kind: 'codex_rules',
        file: '/codex/rules/default.rules',
        text: [
          'prefix_rule(pattern = ["git", "add"], decision = "allow")',
          'prefix_rule(pattern = ["git", "commit"], decision = "allow")',
          'prefix_rule(pattern = ["git", "checkout", "-b"], decision = "allow")',
          'prefix_rule(pattern = ["git", "merge"], decision = "allow")',
        ].join('\n'),
      });
    }
  });

  it('lists the Codex config lines, then the rules', () => {
    expect(permissionCopies('build', codex()).map((copy) => [copy.kind, copy.file])).toEqual([['codex_top', CONFIG_FILE], ['codex_rules', RULES_FILE]]);
    expect(permissionCopies('answer', codex()).map((copy) => copy.file)).toEqual([CONFIG_FILE]);
  });

  it('never names git push, a mode that skips the asks, or a dangerous flag, whatever the user set', () => {
    const forbidden = ['git push', 'bypassPermissions', 'danger-full-access', 'never', '--dangerously-'];
    const readings: PermissionReading[] = [
      claude(),
      claude({ defaultMode: 'bypassPermissions', source: 'user' }),
      claude({ unreadable: { scope: 'user', problem: 'not_json' }, notApplied: { mode: 'bypassPermissions', scope: 'project' } }),
      codex(),
      codex({ approvalPolicy: 'never', sandboxMode: 'danger-full-access' }),
      codex({ approvalPolicy: 'never', defaultPermissions: ':danger-full-access' }),
      codex({ defaultPermissions: ':workspace' }),
      codex({ approvalPolicy: 'untrusted', sandboxMode: 'danger-full-access', adminFile: { layer: 'system', path: '/etc/codex/config.toml' } }),
      codex({ unknown: 'unreadable' }),
    ];
    let scanned = 0;
    for (const agent of AGENTS) {
      for (const reading of readings) {
        for (const copy of permissionCopies(agent, reading)) {
          scanned += 1;
          for (const word of forbidden) expect(copy.text, `${agent} ${reading.harness}`).not.toContain(word);
        }
      }
    }
    expect(scanned).toBe(AGENTS.length * 3 * 2 + GIT_AGENTS.length * 3 + AGENTS.length * 5 + GIT_AGENTS.length * 5);
  });
});
