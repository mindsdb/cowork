import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { FlowAgent, WorkItemMode } from '../../../../shared/factory-contract';
import type { ClaudePermissionReading, CodexPermissionReading } from '../../../../shared/factory-permission';
import { changeLocale } from '../../../lib/i18n';
import type { AskPermission } from '../asks/types';
import { PermissionLine, type PermissionView } from './PermissionLine';

function claude(fields: Partial<ClaudePermissionReading> = {}): ClaudePermissionReading {
  return { harness: 'claude_code', unreadable: null, autoModeDisabled: false, configDirFromEnv: false, ...fields };
}

function codex(fields: Partial<CodexPermissionReading> = {}): CodexPermissionReading {
  return { harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, unknown: null, adminFile: null,
    managed: null, configFile: '/Users/dev/.codex/config.toml', codexHomeFromEnv: false, ...fields };
}

interface Shown {
  flowAgent?: FlowAgent;
  agent?: string;
  workItemMode?: WorkItemMode | undefined;
  model?: string | null;
}

/* Build in Manual, unless the test names another agent or Mode. */
function show(view: PermissionView, shown: Shown = {}) {
  const { flowAgent, agent, workItemMode, model }: Shown = { flowAgent: 'build', agent: 'Build', workItemMode: 'manual', model: 'opus', ...shown };
  return render(<PermissionLine view={view} flowAgent={flowAgent ?? 'build'} agent={agent ?? 'Build'} workItemMode={workItemMode} model={model} />);
}

/* The row's whole text, inline code included. */
function row(text: string) {
  return screen.getByText((_, node) => node?.tagName === 'SPAN' && node.classList.contains('factory-permission__text') && node.textContent === text);
}

const engine = (permission: AskPermission | null): PermissionView => ({ kind: 'engine', permission });
const reading = (value: ClaudePermissionReading | CodexPermissionReading): PermissionView => ({ kind: 'reading', reading: value });

/* A Claude Code agent's line names the mode its work item's Mode starts it
   in, since the go's --permission-mode outranks the user's own files, so
   it offers no pick and shows no warning. */
describe('the Claude Code line', () => {
  const manualLine = (agent: string) => `${agent} starts in Claude Code’s default mode, so its permission asks come to the Inbox.`;
  const autoLine = (agent: string) =>
    `${agent} starts in Claude Code’s auto mode, which decides the asks it can. Writes to Linear and GitHub, and pushes, still ask in the Inbox.`;

  it('names default mode on Manual, with no pick and no warning', () => {
    show(reading(claude()));
    expect(row(manualLine('Build'))).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.querySelector('[data-level="warning"]')).toBeNull();
  });

  it('names auto mode on Auto, on a model that runs it or on Claude Code’s own model', () => {
    for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5[1m]', 'sonnet', null]) {
      const page = show(reading(claude()), { workItemMode: 'auto', model });
      expect(row(autoLine('Build'))).toBeVisible();
      expect(screen.queryByText(manualLine('Build'))).toBeNull();
      page.unmount();
    }
  });

  it.each([
    ['a model that runs no auto mode', claude(), 'claude-haiku-4-5'],
    ['settings that turn auto mode off', claude({ autoModeDisabled: true }), 'claude-opus-5-5'],
  ] as const)('names default mode on Auto for %s, as the go starts it', (_label, value, model) => {
    show(reading(value), { flowAgent: 'review', agent: 'Review', workItemMode: 'auto', model });
    expect(row(manualLine('Review'))).toBeVisible();
    expect(screen.queryByText(autoLine('Review'))).toBeNull();
  });

  it('names no mode while the card doesn’t know the work item’s Mode', () => {
    show(reading(claude()), { workItemMode: undefined });
    expect(screen.queryByText(/starts in Claude Code’s/)).toBeNull();
  });

  it.each([
    ['user', 'not_json', '~/.claude/settings.json', 'Permissions: unknown, since ~/.claude/settings.json isn’t valid JSON. Claude Code skips that file, so the agent can’t start until you fix it.'],
    ['project', 'bad_shape', '.claude/settings.json', 'Permissions: unknown, since .claude/settings.json doesn’t hold the settings Claude Code expects. Claude Code skips that file, so the agent can’t start until you fix it.'],
    ['local', 'unreadable', '.claude/settings.local.json', 'Permissions: unknown, since Cowork can’t read .claude/settings.local.json. The agent can’t start until you fix it.'],
  ] as const)('keeps a warning row for the %s file that reads as %s, which keeps Start off', (scope, problem, file, text) => {
    show(reading(claude({ unreadable: { scope, problem } })));
    expect(row(text).closest('li')).toHaveAttribute('data-level', 'warning');
    expect(row(text).querySelector('code')).toHaveTextContent(file);
    expect(row(manualLine('Build'))).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('names $CLAUDE_CONFIG_DIR/settings.json in the warning when the login shell sets CLAUDE_CONFIG_DIR', () => {
    show(reading(claude({ configDirFromEnv: true, unreadable: { scope: 'user', problem: 'not_json' } })));
    expect(row('Permissions: unknown, since $CLAUDE_CONFIG_DIR/settings.json isn’t valid JSON. Claude Code skips that file, so the agent can’t start until you fix it.')).toBeVisible();
  });
});

const ANSWER = { flowAgent: 'answer', agent: 'Answer' } as const;
const asksLine = (agent: string) => `${agent} asks before it runs anything outside its sandbox, except what your own Codex rules allow. Its asks come to the Inbox.`;
const tabAutoLine = (agent: string) =>
  `${agent} starts as in Manual: it asks before it runs anything outside its sandbox, except what your own Codex rules allow. Its asks come to the Inbox.`;
const engineLine = (agent: string) => `${agent} runs read only until you approve its plan. `
  + 'Then it asks before it runs anything outside its sandbox, and its asks come to the Inbox.';
const engineAutoLine = (agent: string) =>
  `${agent} starts as in Manual: if Codex on MindsHub answered its own asks, it could also approve a push. `
  + 'It runs read only until its plan is approved, and then its asks come to the Inbox.';

const texts = () => [...document.querySelectorAll('.factory-permission__text')].map(node => node.textContent);

/* No Codex line warns that the asks skip the Inbox, and none offers a pick:
   the go starts the agent ask-first in both Modes. */
function expectNoPickOrWarning() {
  expect(screen.queryByRole('button')).toBeNull();
  expect(document.querySelector('[data-level="warning"]')).toBeNull();
}

const MANAGED_PATH = '/etc/codex/managed_config.toml';

describe('the Codex tab line', () => {
  it.each([
    ['manual', asksLine('Build')],
    ['auto', tabAutoLine('Build')],
  ] as const)('names how the go starts it on %s, in one line', (workItemMode, line) => {
    show(reading(codex()), { workItemMode });
    expect(texts()).toEqual([line]);
    expectNoPickOrWarning();
  });

  it('names no Mode while the card doesn’t know it', () => {
    show(reading(codex()), { workItemMode: undefined });
    expect(texts()).toEqual([]);
  });

  /* The launch's flags outrank each of these files, so the line stays true
     and names none of them. */
  it.each([
    ['never', { approvalPolicy: 'never' }],
    ['full access', { sandboxMode: 'danger-full-access' }],
    ['never with full access', { approvalPolicy: 'never', sandboxMode: 'danger-full-access' }],
    ['a granular approval table', { approvalPolicy: 'granular' }],
    ['a custom profile', { approvalPolicy: 'never', defaultPermissions: 'team' }],
    ['the system file’s never', { approvalPolicy: 'never', adminFile: { layer: 'system', path: '/etc/codex/config.toml' } }],
  ] as const)('keeps the Mode’s line over the user’s %s, with no warning', (_case, fields) => {
    show(reading(codex(fields)));
    expect(texts()).toEqual([asksLine('Build')]);
    expectNoPickOrWarning();
  });

  it.each(['manual', 'auto', undefined] as const)('never says the asks come to the Inbox under a managed approval_policy of never, on %s', (workItemMode) => {
    show(reading(codex({
      approvalPolicy: 'never', adminFile: { layer: 'managed', path: MANAGED_PATH },
      managed: { path: MANAGED_PATH, keys: ['approval_policy', 'default_permissions'] }, defaultPermissions: ':read-only',
    })), { ...ANSWER, workItemMode });
    expect(texts()).toEqual([
      'Answer runs without Codex’s asks, so the Inbox gets none from it. An administrator sets approval_policy = "never".',
      `${MANAGED_PATH}, which an administrator sets, outranks ~/.codex/config.toml for approval_policy, default_permissions. `
        + 'Its approval_policy also outranks the one Cowork starts the agent with.',
    ]);
    expectNoPickOrWarning();
  });

  it.each(['granular', 'on-failure'] as const)('makes no claim about the asks under a managed %s policy, which it can’t read the meaning of', (approvalPolicy) => {
    show(reading(codex({ approvalPolicy, adminFile: { layer: 'managed', path: MANAGED_PATH }, managed: { path: MANAGED_PATH, keys: ['approval_policy'] } })));
    expect(screen.queryByText(/come to the Inbox/)).toBeNull();
    expect(row('Cowork can’t tell what this setting allows.')).toBeVisible();
  });

  it('keeps the Mode’s line under a managed on-request', () => {
    show(reading(codex({ approvalPolicy: 'on-request', managed: { path: MANAGED_PATH, keys: ['approval_policy'] } })));
    expect(row(asksLine('Build'))).toBeVisible();
    expect(screen.queryByText(/can’t tell/)).toBeNull();
  });

  it('names the keys the managed file sets, which outrank config.toml', () => {
    show(reading(codex({ sandboxMode: 'read-only', managed: { path: MANAGED_PATH, keys: ['sandbox_mode'] } })), ANSWER);
    expect(texts()).toEqual([
      asksLine('Answer'), `${MANAGED_PATH}, which an administrator sets, outranks ~/.codex/config.toml for sandbox_mode.`,
    ]);
  });

  it('says a managed custom profile outranks the sandbox the launch passes, and that Cowork can’t tell what it allows', () => {
    show(reading(codex({ defaultPermissions: 'corp', managed: { path: MANAGED_PATH, keys: ['default_permissions'] } })), ANSWER);
    expect(row(asksLine('Answer'))).toBeVisible();
    expect(row(`Codex runs Answer with default_permissions = "corp". ${MANAGED_PATH}, which an administrator sets, `
      + 'outranks the sandbox Cowork passes.')).toBeVisible();
    expect(row('Cowork can’t tell what this setting allows.')).toBeVisible();
  });

  /* The note about the step after the plan's go needs no other row, and
     shows whatever the user's own approval_policy is. */
  it.each([null, 'on-request', 'never'] as const)('says what Codex runs Build with after the go under a managed profile, on an approval_policy of %s', (approvalPolicy) => {
    show(reading(codex({ approvalPolicy, defaultPermissions: ':read-only', managed: { path: MANAGED_PATH, keys: ['default_permissions'] } })));
    expect(texts()).toEqual([
      asksLine('Build'),
      `${MANAGED_PATH}, which an administrator sets, outranks ~/.codex/config.toml for default_permissions.`,
      'After you approve the plan, Codex still runs Build with default_permissions = ":read-only". '
        + `${MANAGED_PATH}, which an administrator sets, outranks -c default_permissions=":workspace".`,
    ]);
  });

  it('says Codex runs Build read-only after the go under a managed sandbox_mode it holds to read-only', () => {
    show(reading(codex({ sandboxMode: 'danger-full-access', managed: { path: MANAGED_PATH, keys: ['sandbox_mode'] } })));
    expect(row(`After you approve the plan, Codex still runs Build read-only. An administrator sets sandbox_mode = "danger-full-access" in ${MANAGED_PATH}, `
      + 'and Codex then runs any other sandbox as read-only.')).toBeVisible();
    expect(screen.queryByText(/^Codex runs Build/)).toBeNull();
  });

  it.each([
    ['a managed workspace-write, which lets Build’s step after the go apply', 'build', { sandboxMode: 'workspace-write' }, 'sandbox_mode'],
    ['a managed built-in profile the launch’s read-only sandbox outranks', 'answer', { defaultPermissions: ':danger-full-access' }, 'default_permissions'],
  ] as const)('notes nothing more on %s', (_case, flowAgent, fields, key) => {
    show(reading(codex({ ...fields, managed: { path: MANAGED_PATH, keys: [key] } })), { flowAgent });
    expect(texts()).toHaveLength(2);
    expect(screen.queryByText(/After you approve the plan|Codex runs/)).toBeNull();
  });

  it.each([
    ['~/.codex/config.toml', {}, 'Codex no longer supports approval_policy = "untrusted" and won’t start with it. Remove it from ~/.codex/config.toml.'],
    ['config.toml under $CODEX_HOME', { codexHomeFromEnv: true },
      'Codex no longer supports approval_policy = "untrusted" and won’t start with it. Remove it from $CODEX_HOME/config.toml.'],
    ['Codex’s system file', { adminFile: { layer: 'system', path: '/etc/codex/config.toml' } },
      'Codex no longer supports approval_policy = "untrusted", which /etc/codex/config.toml sets, and won’t start with it. '
        + 'Set approval_policy in ~/.codex/config.toml, which outranks that file.'],
    ['the managed file', { adminFile: { layer: 'managed', path: MANAGED_PATH }, managed: { path: MANAGED_PATH, keys: ['approval_policy'] } },
      `Codex no longer supports approval_policy = "untrusted", which ${MANAGED_PATH} sets, and won’t start with it. `
        + 'Only an administrator can change that file.'],
  ] as const)('warns in place of the Mode’s line on the retired untrusted policy from %s, which Codex won’t start with', (_case, fields, notice) => {
    show(reading(codex({ approvalPolicy: 'untrusted', ...fields })), ANSWER);
    expect(texts()).toEqual([notice]);
    expect(row(notice).closest('li')).toHaveAttribute('data-level', 'warning');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    ['couldn’t read the system file', 'unreadable', { layer: 'system', path: '/etc/codex/config.toml' },
      'Permissions: unknown, since Cowork couldn’t read /etc/codex/config.toml.'],
    ['couldn’t read config.toml', 'unreadable', null, 'Permissions: unknown, since Cowork couldn’t read ~/.codex/config.toml.'],
    ['found a top-level profile in config.toml', 'legacy_profile', null,
      'Permissions: unknown, since Codex no longer supports profile in ~/.codex/config.toml and won’t start with it.'],
    ['found a top-level profile in the managed file', 'legacy_profile', { layer: 'managed', path: MANAGED_PATH },
      `Permissions: unknown, since Codex no longer supports profile in ${MANAGED_PATH} and won’t start with it.`],
  ] as const)('warns in place of the Mode’s line when Cowork %s', (_case, unknown, adminFile, line) => {
    show(reading(codex({ unknown, adminFile })), ANSWER);
    expect(texts()).toEqual([line]);
    expect(row(line).closest('li')).toHaveAttribute('data-level', 'warning');
  });
});

describe('the Codex · MindsHub line', () => {
  /* Null is an ask whose Project the sidecar couldn't read. The go starts the
     agent on "Ask for approval" over each of these Project modes, once its
     plan is approved. */
  it.each([
    ['Ask for approval', { engine_mode: 'supervised', skips_asks: false }],
    ['Approve for me', { engine_mode: 'workspace', skips_asks: true }],
    ['Full access', { engine_mode: 'full_access', skips_asks: true }],
    ['a mode the ask doesn’t carry', null],
  ] as const)('names how the go starts it in each Mode over a Project on %s, in one line', (_case, permission) => {
    for (const [flowAgent, agent] of [['build', 'Build'], ['debug', 'Debug'], ['review', 'Review']] as const) {
      for (const [workItemMode, line] of [['manual', engineLine(agent)], ['auto', engineAutoLine(agent)]] as const) {
        const page = show(engine(permission), { flowAgent, agent, workItemMode });
        expect(texts()).toEqual([line]);
        expectNoPickOrWarning();
        page.unmount();
      }
    }
  });

  it('names no Mode while the card doesn’t know it', () => {
    show(engine({ engine_mode: 'supervised', skips_asks: false }), { workItemMode: undefined });
    expect(texts()).toEqual([]);
  });

  it.each(['manual', 'auto', undefined] as const)('says Cowork refuses the requests with no ask on a Read only Project, on %s', (workItemMode) => {
    show(engine({ engine_mode: 'read_only', skips_asks: false }), { workItemMode });
    expect(texts()).toEqual(['The Code Project is read only, so Build runs read only. '
      + 'Cowork refuses its requests to run anything outside its sandbox, with no ask.']);
    expectNoPickOrWarning();
  });

  it.each([
    ['start_work', 'Plan'],
    ['pr_review', 'PR review'],
    ['answer', 'Answer'],
  ] as const)('says the same of %s, which changes no code, in either Mode', (flowAgent, agent) => {
    for (const workItemMode of ['manual', 'auto'] as const) {
      const page = show(engine({ engine_mode: 'read_only', skips_asks: false }), { flowAgent, agent, workItemMode });
      expect(texts()).toEqual([`${agent} changes no code, so it runs read only. `
        + 'Cowork refuses its requests to run anything outside its sandbox, with no ask.']);
      page.unmount();
    }
  });
});

describe('the line in the pseudo-locale', () => {
  it('keeps each inline code value, which the pseudo-locale would accent as a marker name', async () => {
    await changeLocale('en-XA');
    try {
      show(reading(codex({ sandboxMode: 'danger-full-access', managed: { path: MANAGED_PATH, keys: ['sandbox_mode'] } })));
      const codes = [...document.querySelectorAll('[data-factory-permission] code')].map(node => node.textContent);
      expect(codes).toEqual(expect.arrayContaining(['sandbox_mode = "danger-full-access"', MANAGED_PATH]));
    } finally {
      await changeLocale('en');
    }
  });
});
