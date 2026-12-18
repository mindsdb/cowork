import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parse as parseToml } from 'smol-toml';
import { describe, expect, it, vi } from 'vitest';
import type { FlowAgent, WorkItemMode } from '../../../../shared/factory-contract';
import type { ClaudePermissionReading, CodexPermissionReading } from '../../../../shared/factory-permission';
import { changeLocale } from '../../../lib/i18n';
import type { AskPermission } from '../asks/types';
import { PermissionLine, type PermissionView } from './PermissionLine';

function claude(fields: Partial<ClaudePermissionReading> = {}): ClaudePermissionReading {
  return { harness: 'claude_code', defaultMode: null, source: 'builtin', refusedBypassFallback: false, notApplied: null, unreadable: null,
    sharedSettingsUnread: false, userAllowRules: false, claudeVersion: '2.1.337', settingsFile: '/Users/dev/.claude/settings.json',
    autoModeDisabled: false, configDirFromEnv: false, ...fields };
}

function codex(fields: Partial<CodexPermissionReading> = {}): CodexPermissionReading {
  return { harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, fileKeys: [], unknown: null, adminFile: null,
    managed: null, configFile: '/Users/dev/.codex/config.toml', rulesFile: '/Users/dev/.codex/rules/default.rules', codexHomeFromEnv: false,
    ...fields };
}

function show(view: PermissionView, flowAgent: FlowAgent = 'build', agent = 'Build', askFirst = false, disabled = false,
  mode: { workItemMode?: WorkItemMode; model?: string | null } = { workItemMode: 'manual', model: 'opus' }) {
  const onAskFirst = vi.fn();
  const page = render(<PermissionLine view={view} flowAgent={flowAgent} agent={agent} workItemMode={mode.workItemMode} model={mode.model}
    askFirst={askFirst} onAskFirst={onAskFirst} disabled={disabled} />);
  return { onAskFirst, page };
}

/* What a copy says to do with it, inline code included. */
function paste(text: string) {
  return screen.getByText((_, node) => node?.tagName === 'SPAN' && node.classList.contains('factory-permission__paste') && node.textContent === text);
}

/* The row's whole text, inline code included. */
function row(text: string) {
  return screen.getByText((_, node) => node?.tagName === 'SPAN' && node.classList.contains('factory-permission__text') && node.textContent === text);
}

const engine = (permission: AskPermission | null): PermissionView => ({ kind: 'engine', permission });
const reading = (value: ClaudePermissionReading | CodexPermissionReading, copies = true): PermissionView =>
  ({ kind: 'reading', reading: value, copies });

/* A Claude Code agent's line names the mode its work item's Mode starts it
   in, since the go's --permission-mode outranks the user's own files, so
   it offers no Ask in the Inbox, no warning and no Copy setting. */
describe('the Claude Code line', () => {
  const manualLine = (agent: string) => `${agent} starts in Claude Code’s default mode, so its permission asks come to the Inbox.`;
  const autoLine = (agent: string) =>
    `${agent} starts in Claude Code’s auto mode, which decides the asks it can. Linear, GitHub and push still ask in the Inbox.`;

  it.each([
    ['builtin', claude()],
    ['bypassPermissions', claude({ defaultMode: 'bypassPermissions', source: 'user' })],
    ['dontAsk', claude({ defaultMode: 'dontAsk', source: 'project' })],
    ['auto', claude({ defaultMode: 'auto', source: 'user' })],
    ['acceptEdits', claude({ defaultMode: 'acceptEdits', source: 'local' })],
  ] as const)('names default mode on Manual whatever the user’s own setting says (%s), with no pick, warning or copy', (_label, value) => {
    const { onAskFirst } = show(reading(value), 'build', 'Build', false);
    expect(row(manualLine('Build'))).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/runs without Claude Code’s asks|classifier decides|^Recommended for|Permissions:/)).toBeNull();
    expect(document.querySelector('[data-level="warning"]')).toBeNull();
    expect(onAskFirst).not.toHaveBeenCalled();
  });

  it('names auto mode on Auto, on a model that runs it or on Claude Code’s own model', () => {
    for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5[1m]', 'sonnet', null]) {
      const { page } = show(reading(claude({ defaultMode: 'default', source: 'user' })), 'build', 'Build', false, false, { workItemMode: 'auto', model });
      expect(row(autoLine('Build'))).toBeVisible();
      expect(screen.queryByText(manualLine('Build'))).toBeNull();
      page.unmount();
    }
  });

  it.each([
    ['a model that runs no auto mode', claude(), 'claude-haiku-4-5'],
    ['settings that turn auto mode off', claude({ autoModeDisabled: true }), 'claude-opus-5-5'],
  ] as const)('names default mode on Auto for %s, as the go starts it', (_label, value, model) => {
    show(reading(value), 'review', 'Review', false, false, { workItemMode: 'auto', model });
    expect(row(manualLine('Review'))).toBeVisible();
    expect(screen.queryByText(autoLine('Review'))).toBeNull();
  });

  it('names no mode while the card doesn’t know the work item’s Mode', () => {
    show(reading(claude()), 'build', 'Build', false, false, { workItemMode: undefined, model: 'opus' });
    expect(screen.queryByText(/starts in Claude Code’s/)).toBeNull();
  });

  it.each([
    ['user', 'not_json', 'Cowork couldn’t use ~/.claude/settings.json, so the agent can’t start until you fix it.'],
    ['project', 'bad_shape', 'Cowork couldn’t use .claude/settings.json, so the agent can’t start until you fix it.'],
    ['local', 'unreadable', 'Cowork couldn’t use .claude/settings.local.json, so the agent can’t start until you fix it.'],
  ] as const)('keeps a warning row for the %s file that reads as %s, which keeps Start off', (scope, problem, text) => {
    show(reading(claude({ unreadable: { scope, problem }, defaultMode: 'bypassPermissions', source: 'user' })));
    expect(row(text).closest('li')).toHaveAttribute('data-level', 'warning');
    expect(row(manualLine('Build'))).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('names $CLAUDE_CONFIG_DIR/settings.json in the warning when the login shell sets CLAUDE_CONFIG_DIR', () => {
    show(reading(claude({ configDirFromEnv: true, settingsFile: '/Users/dev/claude-config/settings.json', unreadable: { scope: 'user', problem: 'not_json' } })));
    expect(row('Cowork couldn’t use $CLAUDE_CONFIG_DIR/settings.json, so the agent can’t start until you fix it.')).toBeVisible();
  });
});

describe('the Codex tab line', () => {
  it('shows the untrusted notice, with no recommendation and nothing to copy', () => {
    show(reading(codex({ approvalPolicy: 'untrusted' })), 'answer', 'Answer');
    expect(row('Codex no longer supports approval_policy = "untrusted" and won’t start with it. Remove it from ~/.codex/config.toml.')).toBeVisible();
    expect(screen.queryByText(/^Recommended for/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy setting' })).toBeNull();
  });

  it('names the file under $CODEX_HOME in the untrusted notice', () => {
    show(reading(codex({ approvalPolicy: 'untrusted', codexHomeFromEnv: true })), 'answer', 'Answer');
    expect(row('Codex no longer supports approval_policy = "untrusted" and won’t start with it. Remove it from $CODEX_HOME/config.toml.')).toBeVisible();
  });

  it('names Codex’s system file in the untrusted notice when the policy comes from it, and sends the user to config.toml, which outranks it', async () => {
    const user = userEvent.setup();
    show(reading(codex({ approvalPolicy: 'untrusted', adminFile: { layer: 'system', path: '/etc/codex/config.toml' } })), 'answer', 'Answer');
    expect(row('Codex no longer supports approval_policy = "untrusted", which /etc/codex/config.toml sets, and won’t start with it. '
      + 'Set approval_policy in ~/.codex/config.toml, which outranks that file.')).toBeVisible();
    expect(row('Recommended for Answer: --sandbox read-only --ask-for-approval on-request.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Copy setting' }));
    expect(parseToml(await navigator.clipboard.readText())).toEqual({ approval_policy: 'on-request', sandbox_mode: 'read-only' });
    expect(paste('Paste this at the top of ~/.codex/config.toml to make it your default for every agent.')).toBeVisible();
  });

  it('names Codex’s managed file in the untrusted notice when the policy comes from it, with nothing to copy', () => {
    const managed = { path: '/etc/codex/managed_config.toml', keys: ['approval_policy'] } as const;
    show(reading(codex({ approvalPolicy: 'untrusted', adminFile: { layer: 'managed', path: managed.path }, managed })), 'answer', 'Answer');
    expect(row('Codex no longer supports approval_policy = "untrusted", which /etc/codex/managed_config.toml sets, and won’t start with it. '
      + 'Only an administrator can change that file.')).toBeVisible();
    expect(screen.queryByText(/^Recommended for/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy setting' })).toBeNull();
  });

  it('names Codex’s system file when that is the file it couldn’t read, as a line that keeps Start off', () => {
    show(reading(codex({ unknown: 'unreadable', adminFile: { layer: 'system', path: '/etc/codex/config.toml' } })), 'answer', 'Answer');
    expect(row('Permissions: unknown, since Cowork couldn’t read /etc/codex/config.toml.').closest('li')).toHaveAttribute('data-level', 'warning');
  });

  it.each([
    ['config.toml', null, '~/.codex/config.toml'],
    ['the managed file', { layer: 'managed', path: '/etc/codex/managed_config.toml' } as const, '/etc/codex/managed_config.toml'],
  ])('says Codex won’t start on a top-level profile in %s, by the file, with nothing to copy', (_case, adminFile, file) => {
    show(reading(codex({ unknown: 'legacy_profile', adminFile })), 'answer', 'Answer');
    expect(row(`Permissions: unknown, since Codex no longer supports profile in ${file} and won’t start with it.`).closest('li'))
      .toHaveAttribute('data-level', 'warning');
    expect(screen.queryByRole('button', { name: 'Copy setting' })).toBeNull();
  });

  it('names the keys the managed file sets, which a copy into config.toml can’t change', () => {
    show(reading(codex({ sandboxMode: 'read-only', managed: { path: '/etc/codex/managed_config.toml', keys: ['sandbox_mode'] } })), 'answer', 'Answer');
    expect(row('/etc/codex/managed_config.toml, which an administrator sets, outranks ~/.codex/config.toml for sandbox_mode.')).toBeVisible();
  });

  it('says a managed custom profile outranks the sandbox Ask in the Inbox passes, which keeps that profile', () => {
    show(reading(codex({
      approvalPolicy: 'never', defaultPermissions: 'corp', managed: { path: '/etc/codex/managed_config.toml', keys: ['default_permissions'] },
    })), 'answer', 'Answer');
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' })).toBeVisible();
    expect(row('With “Ask in the Inbox for this agent”, Codex still runs Answer with default_permissions = "corp". '
      + '/etc/codex/managed_config.toml, which an administrator sets, outranks the sandbox Cowork passes.')).toBeVisible();
  });

  it('says what Codex runs Build with after the go under a managed profile, and drops the step it outranks from the recommendation', () => {
    show(reading(codex({
      approvalPolicy: 'never', defaultPermissions: ':read-only', managed: { path: '/etc/codex/managed_config.toml', keys: ['default_permissions'] },
    })), 'build', 'Build');
    expect(row('Recommended for Build: -c default_permissions=":read-only" --ask-for-approval on-request.')).toBeVisible();
    expect(screen.queryByText(/once you approve the plan\./)).toBeNull();
    expect(row('After you approve the plan, Codex still runs Build with default_permissions = ":read-only". '
      + '/etc/codex/managed_config.toml, which an administrator sets, outranks -c default_permissions=":workspace".')).toBeVisible();
    expect(screen.queryByText(/With “Ask in the Inbox for this agent”/)).toBeNull();
  });

  it('says Codex runs Build read-only after the go under a managed sandbox_mode it holds to read-only', () => {
    show(reading(codex({
      approvalPolicy: 'never', sandboxMode: 'danger-full-access', managed: { path: '/etc/codex/managed_config.toml', keys: ['sandbox_mode'] },
    })), 'build', 'Build');
    expect(row('Recommended for Build: --sandbox read-only --ask-for-approval on-request.')).toBeVisible();
    expect(row('After you approve the plan, Codex still runs Build read-only. An administrator sets sandbox_mode = "danger-full-access" in '
      + '/etc/codex/managed_config.toml, and Codex then runs any other sandbox as read-only.')).toBeVisible();
  });

  it('keeps Build’s step after the go where a managed sandbox_mode lets it apply', () => {
    show(reading(codex({
      approvalPolicy: 'never', sandboxMode: 'workspace-write', managed: { path: '/etc/codex/managed_config.toml', keys: ['sandbox_mode'] },
    })), 'build', 'Build');
    expect(row('Recommended for Build: --sandbox read-only --ask-for-approval on-request, then --sandbox workspace-write --ask-for-approval on-request '
      + 'once you approve the plan.')).toBeVisible();
    expect(screen.queryByText(/^After you approve the plan/)).toBeNull();
  });

  it('notes nothing more where Ask in the Inbox’s read-only sandbox outranks a managed built-in profile', () => {
    show(reading(codex({
      approvalPolicy: 'never', defaultPermissions: ':danger-full-access', managed: { path: '/etc/codex/managed_config.toml', keys: ['default_permissions'] },
    })), 'answer', 'Answer');
    expect(row('Recommended for Answer: --sandbox read-only --ask-for-approval on-request.')).toBeVisible();
    expect(screen.queryByText(/With “Ask in the Inbox for this agent”/)).toBeNull();
  });

  it('says a managed approval_policy outranks the ask-first choice too', () => {
    show(reading(codex({
      approvalPolicy: 'never', adminFile: { layer: 'managed', path: '/etc/codex/managed_config.toml' },
      managed: { path: '/etc/codex/managed_config.toml', keys: ['approval_policy', 'default_permissions'] },
    })), 'answer', 'Answer');
    expect(row('/etc/codex/managed_config.toml, which an administrator sets, outranks ~/.codex/config.toml for approval_policy, default_permissions. '
      + 'Its approval_policy also outranks “Ask in the Inbox for this agent”.')).toBeVisible();
  });

  it('keeps the full-access warning beside the untrusted notice', () => {
    show(reading(codex({ approvalPolicy: 'untrusted', sandboxMode: 'danger-full-access' })));
    expect(row('This agent runs without Codex’s asks, so the Inbox gets none from it, apart from its Linear and GitHub tools and git push, '
      + 'which still ask first.')).toBeVisible();
    expect(row('Codex no longer supports approval_policy = "untrusted" and won’t start with it. Remove it from ~/.codex/config.toml.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' })).toBeVisible();
  });

  it('warns on danger-full-access with the Linear and GitHub tools and git push still asking', () => {
    show(reading(codex({ sandboxMode: 'danger-full-access' })));
    expect(row('This agent runs without Codex’s asks, so the Inbox gets none from it, apart from its Linear and GitHub tools and git push, '
      + 'which still ask first.')).toBeVisible();
    expect(screen.getByText('That runs Build with ask-first permissions for this agent only. Your Codex settings stay as you set them.')).toBeVisible();
  });

  it.each([
    ['Codex’s own sandbox', {}],
    ['workspace-write', { sandboxMode: 'workspace-write' }],
    ['the :read-only profile', { defaultPermissions: ':read-only' }],
  ])('warns that never with %s makes Codex refuse the Linear and GitHub tools, git push and gh’s writes', (_, fields) => {
    show(reading(codex({ approvalPolicy: 'never', ...fields })));
    expect(row('This agent runs without Codex’s asks, so the Inbox gets none from it. Codex refuses its Linear and GitHub tools, '
      + 'git push and gh’s writes.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' })).toBeVisible();
  });

  it('warns that never with danger-full-access runs the Linear and GitHub tools with no ask', () => {
    show(reading(codex({ approvalPolicy: 'never', sandboxMode: 'danger-full-access' })));
    expect(row('This agent runs without Codex’s asks, so the Inbox gets none from it. Its Linear and GitHub tools run with no ask, '
      + 'and Codex refuses git push and gh’s writes.')).toBeVisible();
  });

  it('warns on never with a custom profile, and says Cowork can’t tell what the profile allows', () => {
    show(reading(codex({ approvalPolicy: 'never', defaultPermissions: 'team' })));
    expect(row('This agent runs without Codex’s asks, so the Inbox gets none from it.')).toBeVisible();
    expect(row('Cowork can’t tell what this setting allows.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' })).toBeVisible();
  });

  it.each([
    ['a granular approval table', { approvalPolicy: 'granular' }],
    ['a custom profile', { defaultPermissions: 'team' }],
  ])('shows %s with the neutral row and no warning', (_, fields) => {
    show(reading(codex(fields)));
    expect(row('Cowork can’t tell what this setting allows.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /in the Inbox/ })).toBeNull();
  });

  it('shows a :workspace profile, and a recommendation that names a profile', () => {
    show(reading(codex({ defaultPermissions: ':workspace' })), 'answer', 'Answer');
    expect(row('Permissions: default_permissions = ":workspace", from your Codex settings.')).toBeVisible();
    expect(row('Recommended for Answer: -c default_permissions=":read-only" --ask-for-approval on-request.')).toBeVisible();
  });

  it('copies the read-only recommendation for Answer as TOML that replaces the keys the file sets', async () => {
    const user = userEvent.setup();
    show(reading(codex({ approvalPolicy: 'on-request', sandboxMode: 'workspace-write', fileKeys: ['approval_policy', 'sandbox_mode'] })), 'answer', 'Answer');
    expect(row('Recommended for Answer: --sandbox read-only --ask-for-approval on-request.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Copy setting' }));
    expect(parseToml(await navigator.clipboard.readText())).toEqual({ approval_policy: 'on-request', sandbox_mode: 'read-only' });
    expect(paste('Replace approval_policy, sandbox_mode in ~/.codex/config.toml with these lines.')).toBeVisible();
    expect(screen.queryByText(/rules\/default\.rules/)).toBeNull();
  });

  it('copies default_permissions in place of sandbox_mode, and names the file under $CODEX_HOME', async () => {
    const user = userEvent.setup();
    show(reading(codex({ defaultPermissions: ':workspace', fileKeys: ['default_permissions'], codexHomeFromEnv: true, configFile: '/opt/codex/config.toml',
      rulesFile: '/opt/codex/rules/default.rules' })), 'answer', 'Answer');
    await user.click(screen.getByRole('button', { name: 'Copy setting' }));
    expect(parseToml(await navigator.clipboard.readText())).toEqual({ approval_policy: 'on-request', default_permissions: ':read-only' });
    expect(paste('Replace default_permissions in $CODEX_HOME/config.toml with these lines.')).toBeVisible();
  });

  it('adds one prefix rule per Git verb for Build, for rules/default.rules, and none for git push', async () => {
    const user = userEvent.setup();
    show(reading(codex()));
    expect(row('Permissions: Codex’s defaults, since your Codex settings set none of its permission keys.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Copy setting' }));
    expect(paste('Paste this at the top of ~/.codex/config.toml to make it your default for every agent.')).toBeVisible();
    expect(paste('Paste this into ~/.codex/rules/default.rules so Codex stops asking before these Git commands.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    const rules = await navigator.clipboard.readText();
    expect(rules.split('\n')).toEqual([
      'prefix_rule(pattern = ["git", "add"], decision = "allow")',
      'prefix_rule(pattern = ["git", "commit"], decision = "allow")',
      'prefix_rule(pattern = ["git", "checkout", "-b"], decision = "allow")',
      'prefix_rule(pattern = ["git", "merge"], decision = "allow")',
    ]);
    expect(rules).not.toContain('push');
  });
});

describe('the Codex · MindsHub line', () => {
  it.each(['build', 'review'] as const)('warns for a %s on Full access that its gh and git push run with no ask', (flowAgent) => {
    show(engine({ engine_mode: 'full_access', skips_asks: true }), flowAgent, flowAgent === 'build' ? 'Build' : 'Review');
    expect(row('Permissions: Read only (plan task mode) until you approve the plan, then Full access, from the Code Project’s settings.')).toBeVisible();
    const warning = row('This agent runs without Codex’s asks, so the Inbox gets none from it. Its gh and git push run with no ask.');
    expect(warning.textContent).not.toContain('Linear');
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Copy setting' })).toBeNull();
    expect(screen.queryByText(/reviewer agent/)).toBeNull();
  });

  it('adds the reviewer agent as its own row on Approve for me', () => {
    show(engine({ engine_mode: 'workspace', skips_asks: true }));
    expect(row('This agent runs without Codex’s asks, so the Inbox gets none from it. Its gh and git push run with no ask.')).toBeVisible();
    expect(row('Codex’s reviewer agent allows or denies each request instead.')).toBeVisible();
    expect(screen.getByText('That runs Build on “Ask for approval” for this agent only. The Code Project’s mode stays as you set it.')).toBeVisible();
  });

  it('shows Ask for approval with no warning', () => {
    show(engine({ engine_mode: 'supervised', skips_asks: false }));
    expect(row('Permissions: Read only (plan task mode) until you approve the plan, then Ask for approval, from the Code Project’s settings.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /in the Inbox/ })).toBeNull();
  });

  it('warns for a Debug on Full access, the third agent that writes code', () => {
    show(engine({ engine_mode: 'full_access', skips_asks: true }), 'debug', 'Debug');
    expect(row('Permissions: Read only (plan task mode) until you approve the plan, then Full access, from the Code Project’s settings.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' })).toBeVisible();
  });

  it.each([
    ['start_work', 'Plan'],
    ['pr_review', 'PR review'],
    ['answer', 'Answer'],
  ] as const)('shows %s as read only with no warning', (flowAgent, agent) => {
    show(engine({ engine_mode: 'read_only', skips_asks: false }), flowAgent, agent);
    expect(row(`Permissions: Read only, since ${agent} changes no code.`)).toBeVisible();
    expect(screen.queryByText(/plan task mode/)).toBeNull();
    expect(screen.queryByRole('button', { name: /in the Inbox/ })).toBeNull();
  });

  it('shows an agent that writes no code as read only, whatever the Project allows', () => {
    show(engine({ engine_mode: 'read_only', skips_asks: false }), 'answer', 'Answer');
    expect(row('Permissions: Read only, since Answer changes no code.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /in the Inbox/ })).toBeNull();
  });
});

describe('the Codex · MindsHub line with no setting on the ask', () => {
  it('shows Ask for approval, the mode an engine start with no shown mode runs in', () => {
    show(engine(null));
    expect(row('Permissions: Read only (plan task mode) until you approve the plan, then Ask for approval, from the Code Project’s settings.')).toBeVisible();
    expect(screen.queryByRole('button', { name: /in the Inbox/ })).toBeNull();
  });
});

/* A Codex tab's and the engine's pick follows the warning, as a Claude Code
   agent's does not. */
describe('Ask in the Inbox on a Codex tab or engine line with no warning', () => {
  it.each([
    ['a Codex tab', reading(codex())],
    ['Codex · MindsHub', engine({ engine_mode: 'supervised', skips_asks: false })],
  ] as const)('drops ask-first on %s once the setting no longer skips asks, and offers no pick', (_label, view) => {
    const { onAskFirst } = show(view, 'build', 'Build', true);
    expect(onAskFirst).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('button', { name: /in the Inbox/ })).toBeNull();
    expect(screen.queryByText(/for this agent only/)).toBeNull();
  });

  it('keeps a frozen ask-first pick when the setting stops skipping asks, so a held go’s Retry still matches', () => {
    const { onAskFirst } = show(reading(codex()), 'build', 'Build', true, true);
    expect(onAskFirst).not.toHaveBeenCalled();
  });
});

describe('Copy setting', () => {
  it('describes each Copy by its paste text, and says Copied again for a second copy', async () => {
    const user = userEvent.setup();
    show(reading(codex()));
    const copySetting = screen.getByRole('button', { name: 'Copy setting' });
    expect(copySetting).not.toHaveAttribute('aria-expanded');
    await user.click(copySetting);
    /* The accessible description joins inline code with a space each side. */
    expect(copySetting).toHaveAccessibleDescription(/^Paste this at the top of ~\/\.codex\/config\.toml ?to make it your default for every agent\.$/);
    const rules = screen.getByRole('button', { name: 'Copy' });
    expect(rules).toHaveAccessibleDescription(/^Paste this into ~\/\.codex\/rules\/default\.rules ?so Codex stops asking before these Git commands\.$/);
    const status = screen.getByRole('status');
    expect(status.closest('ul')).toBeNull();
    await waitFor(() => expect(status).toHaveTextContent('Copied'));
    const first = status.firstElementChild;
    await user.click(rules);
    await waitFor(() => expect(status.firstElementChild).not.toBe(first));
    expect(status).toHaveTextContent('Copied');
  });

  it('says the setting, not the start line, couldn’t be copied when both clipboard paths fail', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('not focused'));
    const had = document.execCommand;
    const execCommand = vi.fn(() => false);
    document.execCommand = execCommand;
    try {
      show(reading(codex()));
      await user.click(screen.getByRole('button', { name: 'Copy setting' }));
      const alert = await screen.findByRole('alert');
      expect(execCommand).toHaveBeenCalledWith('copy');
      expect(alert).toHaveTextContent('Couldn’t copy the setting. Select the lines above and copy them yourself.');
      expect(alert.closest('ul')).toBeNull();
    } finally {
      document.execCommand = had;
      writeText.mockRestore();
    }
  });

  it('offers no /config command for a Codex tab', async () => {
    show(reading(codex()));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Copy setting' }));
    expect(screen.queryByText(/permissionMode/)).toBeNull();
  });
});

describe('the line in the pseudo-locale', () => {
  it('keeps each inline code value, which the pseudo-locale would accent as a marker name', async () => {
    await changeLocale('en-XA');
    try {
      show(reading(codex({ sandboxMode: 'danger-full-access', fileKeys: ['sandbox_mode'] })));
      const codes = [...document.querySelectorAll('[data-factory-permission] code')].map(node => node.textContent);
      expect(codes).toEqual(expect.arrayContaining(['sandbox_mode = "danger-full-access"', 'git push']));
    } finally {
      await changeLocale('en');
    }
  });
});
