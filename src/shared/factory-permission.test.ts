import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { FLOW_AGENTS } from './factory-contract';
import {
  claudeDefaultMode,
  claudeLacksAutoMode,
  claudeStartsInAutoMode,
  classifyPermission,
  codexConfigCopy,
  codexManagedSandbox,
  codexRecommendation,
  codexRulesCopy,
  codexSandboxUnderManaged,
  effectiveClaudeMode,
  permissionCopies,
  readingSkipsAsks,
  settingsStopStart,
  type ClaudeModeContext,
  type ClaudePermissionReading,
  type CodexPermissionReading,
  type PermissionAgent,
} from './factory-permission';

const CONFIG_FILE = '/Users/tester/.codex/config.toml';
const RULES_FILE = '/Users/tester/.codex/rules/default.rules';

function claude(fields: Partial<ClaudePermissionReading> = {}): ClaudePermissionReading {
  return { harness: 'claude_code', unreadable: null, autoModeDisabled: false, configDirFromEnv: false, ...fields };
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

/* Claude Code's permission-modes docs: auto mode runs on Opus 4.6 or later,
   Sonnet 4.6 or later, Haiku 5.5 or later, and any Fable model. */
describe('claudeLacksAutoMode', () => {
  it.each([
    'claude-opus-4-5', 'claude-opus-4-1', 'claude-opus-4', 'claude-opus-4-1-20250805', 'claude-sonnet-4-5', 'claude-sonnet-4.5',
    'claude-sonnet-4-5-20250929', 'claude-sonnet-4-20250514', 'claude-haiku-4-5', 'claude-haiku-4-5-20251001', 'claude-haiku-5', 'claude-haiku-5-4',
  ])('reads %s as lacking auto mode', (model) => {
    expect(claudeLacksAutoMode(model)).toBe(true);
  });

  it.each([
    'claude-opus-4-6', 'claude-opus-4-8', 'claude-opus-4-7[1m]', 'claude-opus-5-5', 'claude-opus-6', 'claude-sonnet-4-6', 'claude-sonnet-4-6-20260101',
    'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-haiku-6', 'claude-fable-5-2', 'claude-fable-1',
  ])('reads %s as running auto mode', (model) => {
    expect(claudeLacksAutoMode(model)).toBe(false);
  });

  it.each(['claude-3-7-sonnet-20250219', 'claude-3-5-haiku-20241022', 'claude-3-opus-20240229', 'claude-3-5-sonnet'])(
    'reads the older id %s, version first, as lacking auto mode', (model) => {
      expect(claudeLacksAutoMode(model)).toBe(true);
    },
  );

  it.each([null, undefined, '', 'sonnet', 'opus', 'haiku', 'fable', 'best', 'default', 'opus[1m]', 'us.anthropic.claude-sonnet-4-6-v1:0',
    'us.anthropic.claude-haiku-4-5-20251001-v1:0', 'claude-haiku-4-5@20251001', 'gpt-sol-6-1', 'claude-other-4-5'])(
    'counts %j, which names no version it reads, as running auto mode', (model) => {
      expect(claudeLacksAutoMode(model)).toBe(false);
    },
  );
});

describe('claudeStartsInAutoMode', () => {
  it('starts an agent in auto mode only in Auto, on a model that runs it, with auto mode left on', () => {
    expect(claudeStartsInAutoMode('auto', 'claude-opus-4-6', claude())).toBe(true);
    expect(claudeStartsInAutoMode('auto', null, claude())).toBe(true);
    expect(claudeStartsInAutoMode('manual', 'claude-opus-4-6', claude())).toBe(false);
    expect(claudeStartsInAutoMode('auto', 'claude-opus-4-5', claude())).toBe(false);
    expect(claudeStartsInAutoMode('auto', 'claude-opus-4-6', claude({ autoModeDisabled: true }))).toBe(false);
  });
});

describe('settingsStopStart', () => {
  it('stops a Claude Code Start on a settings file it couldn’t read, and never a Codex Start', () => {
    expect(settingsStopStart(claude({ unreadable: { scope: 'project', problem: 'not_json' } }))).toBe(true);
    expect(settingsStopStart(claude())).toBe(false);
    expect(settingsStopStart(codex({ unknown: 'unreadable' }))).toBe(false);
  });
});

describe('classifyPermission', () => {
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
  it('names a Codex recommendation for every flow agent and for Build’s parts', () => {
    for (const agent of AGENTS) expect(codexRecommendation(agent, codex())?.harness).toBe('codex_tab');
  });

  it('starts every Codex agent read-only on on-request, Build’s parts in workspace-write, and moves Build, Debug and Review at the go', () => {
    const readOnly = { kind: 'sandbox', sandboxMode: 'read-only', approvalPolicy: 'on-request' } as const;
    const workspace = { kind: 'sandbox', sandboxMode: 'workspace-write', approvalPolicy: 'on-request' } as const;
    for (const agent of AGENTS) {
      const expected = agent === 'build_part'
        ? { harness: 'codex_tab', start: workspace, afterPlanGo: null }
        : { harness: 'codex_tab', start: readOnly, afterPlanGo: PLAN_GO_AGENTS.includes(agent) ? workspace : null };
      expect(codexRecommendation(agent, codex())).toEqual(expected);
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
    const readings: CodexPermissionReading[] = [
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
    expect(scanned).toBe(AGENTS.length * 5 + GIT_AGENTS.length * 5);
  });
});
