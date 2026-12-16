import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { parse as parseToml } from 'smol-toml';
import { describe, expect, it, vi } from 'vitest';
import type { FlowAgent } from '../../../../shared/factory-contract';
import type { ClaudePermissionReading, CodexPermissionReading } from '../../../../shared/factory-permission';
import { changeLocale } from '../../../lib/i18n';
import type { AskPermission } from '../asks/types';
import { PermissionLine, type PermissionView } from './PermissionLine';
import { resetRememberedAskFirstForTests, saveRememberedAskFirst } from './rememberedAskFirst';

function claude(fields: Partial<ClaudePermissionReading> = {}): ClaudePermissionReading {
  return { harness: 'claude_code', defaultMode: null, source: 'builtin', refusedBypassFallback: false, notApplied: null, unreadable: null,
    sharedSettingsUnread: false, userAllowRules: false, claudeVersion: '2.1.337', settingsFile: '/Users/dev/.claude/settings.json',
    configDirFromEnv: false, ...fields };
}

function codex(fields: Partial<CodexPermissionReading> = {}): CodexPermissionReading {
  return { harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, fileKeys: [], unknown: null, adminFile: null,
    managed: null, configFile: '/Users/dev/.codex/config.toml', rulesFile: '/Users/dev/.codex/rules/default.rules', codexHomeFromEnv: false,
    ...fields };
}

function show(view: PermissionView, flowAgent: FlowAgent = 'build', agent = 'Build', askFirst = false, disabled = false) {
  const onAskFirst = vi.fn();
  const page = render(<PermissionLine view={view} flowAgent={flowAgent} agent={agent} askFirst={askFirst} onAskFirst={onAskFirst} disabled={disabled} />);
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

/* Every copy block's text, in the order the line shows them. */
function copyBlocks() {
  return [...document.querySelectorAll('.factory-permission__copy pre')].map(node => node.textContent);
}

const engine = (permission: AskPermission | null): PermissionView => ({ kind: 'engine', permission });
const reading = (value: ClaudePermissionReading | CodexPermissionReading, copies = true, folderUnknown = false): PermissionView =>
  ({ kind: 'reading', reading: value, copies, folderUnknown });
const unknownTail = 'Claude Code skips that file, so the agent can’t start until you fix it.';
const claudeDetail = (agent: string) =>
  `${agent} starts in Claude Code’s default mode, so its permission asks come to the Inbox. New Claude Code agents start this way until you turn it off, and your Claude Code settings stay as you set them.`;

describe('the Claude Code line', () => {
  /* The card holds a Claude Code agent's pick on unless the user turns it off. */
  it('names bypassPermissions with the warning that the Linear and GitHub tools and git push still ask first', () => {
    show(reading(claude({ defaultMode: 'bypassPermissions', source: 'user' })), 'build', 'Build', true);
    expect(row('Permissions: bypassPermissions, from your Claude Code settings.')).toBeVisible();
    expect(row('This agent runs without Claude Code’s asks, so the Inbox gets none from it, apart from its Linear and GitHub tools and git push, '
      + 'which still ask first.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(claudeDetail('Build'))).toBeVisible();
  });

  it('says what Ask in the Inbox does under a Claude Code warning only while the pick is on', () => {
    const { page } = show(reading(claude({ defaultMode: 'dontAsk', source: 'user' })), 'build', 'Build', false);
    const toggle = screen.getByRole('button', { name: 'Ask in the Inbox for this agent' });
    expect(toggle.closest('li')).toHaveAttribute('data-level', 'warning');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(claudeDetail('Build'))).toBeNull();
    page.unmount();
    show(reading(claude({ defaultMode: 'dontAsk', source: 'user' })), 'build', 'Build', true);
    expect(screen.getByText(claudeDetail('Build'))).toBeVisible();
  });

  it('shows the dontAsk warning, and Ask in the Inbox picks ask-first for this agent', async () => {
    const { onAskFirst } = show(reading(claude({ defaultMode: 'dontAsk', source: 'user' })));
    expect(row('Your Claude Code is in dontAsk mode, so it denies whatever would ask. The Inbox gets no permission asks from Build.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' }));
    expect(onAskFirst).toHaveBeenCalledWith(true);
  });

  it('keeps one label on Ask in the Inbox, and lets aria-pressed carry the pick', () => {
    show(reading(claude({ defaultMode: 'dontAsk', source: 'user' })), 'build', 'Build', true);
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' })).toHaveAttribute('aria-pressed', 'true');
  });

  /* With no warning, Ask in the Inbox takes a row of its own. */
  it('shows auto mode as a note, word for word, with no warning', () => {
    show(reading(claude({ defaultMode: 'auto', source: 'user' })));
    expect(row('In Claude Code’s auto permission mode, a classifier decides instead of asking you, so the Inbox shows few or no permission asks '
      + 'from this agent.').closest('li')).not.toHaveAttribute('data-level');
    expect(document.querySelector('[data-factory-permission] [data-level="warning"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' }).closest('li')).toHaveClass('factory-permission__pick');
  });

  it('shows the built-in default with the auto note, and a folder’s auto that Claude Code does not apply', () => {
    show(reading(claude({ notApplied: { mode: 'auto', scope: 'project' } })));
    expect(row('Permissions: Claude Code’s built-in default (auto mode on v2.1.283 or later).')).toBeVisible();
    expect(row('This folder’s .claude/settings.json sets auto, which is not applied by Claude Code.')).toBeVisible();
    expect(row('In Claude Code’s auto permission mode, a classifier decides instead of asking you, so the Inbox shows few or no permission asks '
      + 'from this agent.')).toBeVisible();
  });

  it('shows default, with no auto note, where no file sets a mode Claude Code applies and its built-in mode is default', () => {
    show(reading(claude({ defaultMode: 'default', source: 'builtin' })), 'pr_review', 'PR review');
    expect(row('Permissions: default, since none of your Claude Code settings files sets a mode that Claude Code applies.')).toBeVisible();
    expect(screen.queryByText(/auto permission mode/)).toBeNull();
  });

  it('shows the default a refused folder bypassPermissions leaves, with no warning', async () => {
    show(reading(claude({ defaultMode: 'default', source: 'project', refusedBypassFallback: true,
      notApplied: { mode: 'bypassPermissions', scope: 'project' } })));
    expect(row('Permissions: default, since none of your Claude Code settings files sets a mode that Claude Code applies.')).toBeVisible();
    expect(row('This folder’s .claude/settings.json sets bypassPermissions, which is not applied by Claude Code.')).toBeVisible();
    expect(document.querySelector('[data-factory-permission] [data-level="warning"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' }).closest('li')).toHaveClass('factory-permission__pick');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Copy setting' }));
    expect(screen.queryByText(/outranks/)).toBeNull();
  });

  it.each([
    ['user', 'not_json', `Permissions: unknown, since ~/.claude/settings.json isn’t valid JSON. ${unknownTail}`],
    ['project', 'bad_shape', `Permissions: unknown, since Claude Code’s settings check rejects .claude/settings.json. ${unknownTail}`],
    ['local', 'unreadable', 'Permissions: unknown, since Cowork couldn’t read .claude/settings.local.json. The agent can’t start until Cowork can read it.'],
  ] as const)('names the %s file that reads as %s, and why', (scope, problem, text) => {
    show(reading(claude({ unreadable: { scope, problem }, defaultMode: 'acceptEdits', source: 'user' })));
    expect(row(text)).toBeVisible();
    expect(screen.queryByText(/^Recommended for/)).toBeNull();
  });

  it('keeps the warning beside a file that reads as unknown, and says the agent can’t start', () => {
    show(reading(claude({ defaultMode: 'bypassPermissions', source: 'user', unreadable: { scope: 'project', problem: 'bad_shape' } })));
    expect(row('Permissions: bypassPermissions, from your Claude Code settings.')).toBeVisible();
    expect(row('Cowork couldn’t use .claude/settings.json, so the agent can’t start until you fix it.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' })).toBeVisible();
  });

  /* A row that names a file keeping Start off draws as a warning, with the
     triangle; every other row of the line only informs. */
  it.each([
    ['the unknown line', claude({ unreadable: { scope: 'user', problem: 'not_json' } }),
      `Permissions: unknown, since ~/.claude/settings.json isn’t valid JSON. ${unknownTail}`],
    ['the row beside a bypassPermissions warning', claude({ defaultMode: 'bypassPermissions', source: 'user', unreadable: { scope: 'local', problem: 'not_json' } }),
      'Cowork couldn’t use .claude/settings.local.json, so the agent can’t start until you fix it.'],
  ] as const)('draws %s as a warning', (_label, value, text) => {
    show(reading(value));
    const line = row(text).closest('li')!;
    expect(line).toHaveAttribute('data-level', 'warning');
    expect(line.querySelector('svg.lucide-triangle-alert')).not.toBeNull();
  });

  it('offers no Copy setting on the unknown line, which keeps Start off', () => {
    show(reading(claude({ unreadable: { scope: 'local', problem: 'not_json' } })));
    expect(screen.queryByRole('button', { name: 'Copy setting' })).toBeNull();
  });

  it('keeps Copy setting on a bypassPermissions warning beside a file that reads as unknown', () => {
    show(reading(claude({ defaultMode: 'bypassPermissions', source: 'user', unreadable: { scope: 'local', problem: 'not_json' } })));
    expect(screen.getByRole('button', { name: 'Copy setting' })).toBeInTheDocument();
  });

  it.each([
    ['a mode', claude({ defaultMode: 'acceptEdits', source: 'user' }), 'Permissions: acceptEdits, from your Claude Code settings.', false],
    ['the built-in default', claude(), 'Permissions: Claude Code’s built-in default (auto mode on v2.1.283 or later).', false],
    ['the auto note', claude({ defaultMode: 'auto', source: 'user' }), 'In Claude Code’s auto permission mode, a classifier decides instead of asking you, '
      + 'so the Inbox shows few or no permission asks from this agent.', false],
    ['the recommendation', claude({ defaultMode: 'acceptEdits', source: 'user' }), 'Recommended for Build: plan, then default once you approve the plan.', false],
    ['the folder row where the ask names no folder', claude({ defaultMode: 'plan', source: 'user' }),
      'Folder settings: unknown, since Cowork can’t tell which folder Build will start in.', true],
    ['the folder row where git couldn’t read the shared file', claude({ defaultMode: 'plan', source: 'user', sharedSettingsUnread: true }),
      'Folder settings: unknown, since Cowork couldn’t read .claude/settings.json on the branch Build will start from.', false],
  ] as const)('keeps %s a muted info row', (_label, value, text, folderUnknown) => {
    show(reading(value, true, folderUnknown));
    const line = row(text).closest('li')!;
    expect(line).not.toHaveAttribute('data-level');
    expect(line.querySelector('svg.lucide-info')).not.toBeNull();
  });

  it('says the folder’s settings are unknown where the ask names no folder', () => {
    show(reading(claude({ defaultMode: 'dontAsk', source: 'user' }), true, true));
    expect(row('Folder settings: unknown, since Cowork can’t tell which folder Build will start in.')).toBeVisible();
    expect(row('Your Claude Code is in dontAsk mode, so it denies whatever would ask. The Inbox gets no permission asks from Build.')).toBeVisible();
  });

  it('says the folder’s settings are unknown where git couldn’t read the shared file at the base ref, and that Start goes on', () => {
    show(reading(claude({ defaultMode: 'dontAsk', source: 'user', sharedSettingsUnread: true })));
    expect(row('Folder settings: unknown, since Cowork couldn’t read .claude/settings.json on the branch Build will start from.')).toBeVisible();
    expect(row('Your Claude Code is in dontAsk mode, so it denies whatever would ask. The Inbox gets no permission asks from Build.')).toBeVisible();
    expect(screen.queryByText(/can’t start/)).toBeNull();
  });

  it.each([
    ['Build', 'build'],
    ['Plan', 'start_work'],
    ['Answer', 'answer'],
  ] as const)('says plan holds until the go on %s’s plan, and recommends plan where the user set another mode', (agent, flowAgent) => {
    const { page } = show(reading(claude({ defaultMode: 'plan', source: 'user' })), flowAgent, agent);
    expect(row('Permissions: plan until you approve the plan, from your Claude Code settings.')).toBeVisible();
    expect(screen.queryByText(/^Recommended for/)).toBeNull();
    page.unmount();
    show(reading(claude({ defaultMode: 'acceptEdits', source: 'user' })), flowAgent, agent);
    expect(row(`Recommended for ${agent}: plan, then default once you approve the plan.`)).toBeVisible();
  });

  it('leads with the /config command, then the mode and the whole allow list for a file with no allow rules', async () => {
    const user = userEvent.setup();
    show(reading(claude()));
    await user.click(screen.getByRole('button', { name: 'Copy setting' }));
    expect(await navigator.clipboard.readText()).toBe('/config permissionMode=plan');
    expect(paste('Run this in Claude Code to set only the default mode.')).toBeVisible();
    expect(paste('In the "permissions" object of ~/.claude/settings.json, set "defaultMode" to this value, in place of any value there.')).toBeVisible();
    expect(paste('Set "allow" in the "permissions" object of ~/.claude/settings.json to this list.')).toBeVisible();
    expect(copyBlocks().slice(0, 2)).toEqual(['/config permissionMode=plan', '"plan"']);
    const [mode, allow] = screen.getAllByRole('button', { name: 'Copy' });
    await user.click(mode);
    expect(JSON.parse(await navigator.clipboard.readText())).toBe('plan');
    await user.click(allow);
    const list = await navigator.clipboard.readText();
    expect(JSON.parse(list)).toEqual(['Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git checkout -b:*)', 'Bash(git merge:*)']);
    expect(list).not.toContain('git push');
  });

  it('gives the Git rules to put before the user’s own where the user’s file has allow rules', async () => {
    const user = userEvent.setup();
    show(reading(claude({ userAllowRules: true })));
    await user.click(screen.getByRole('button', { name: 'Copy setting' }));
    expect(paste('Add these at the start of the "allow" list in the "permissions" object of ~/.claude/settings.json, before your own rules.'))
      .toBeVisible();
    await user.click(screen.getAllByRole('button', { name: 'Copy' })[1]);
    expect(JSON.parse(`[${await navigator.clipboard.readText()}"Read"]`))
      .toEqual(['Bash(git add:*)', 'Bash(git commit:*)', 'Bash(git checkout -b:*)', 'Bash(git merge:*)', 'Read']);
  });

  it.each([['2.1.335'], [null]])('offers no /config command on Claude Code %s, so Copy setting copies the mode', async (claudeVersion) => {
    const user = userEvent.setup();
    show(reading(claude({ claudeVersion })), 'answer', 'Answer');
    await user.click(screen.getByRole('button', { name: 'Copy setting' }));
    expect(screen.queryByText(/permissionMode/)).toBeNull();
    expect(JSON.parse(await navigator.clipboard.readText())).toBe('plan');
    expect(copyBlocks()).toEqual(['"plan"']);
  });

  it('names $CLAUDE_CONFIG_DIR/settings.json when the login shell sets CLAUDE_CONFIG_DIR', async () => {
    const user = userEvent.setup();
    show(reading(claude({ configDirFromEnv: true, settingsFile: '/Users/dev/claude-config/settings.json' })), 'answer', 'Answer');
    await user.click(screen.getByRole('button', { name: 'Copy setting' }));
    expect(paste('In the "permissions" object of $CLAUDE_CONFIG_DIR/settings.json, set "defaultMode" to this value, in place of any value there.'))
      .toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(JSON.parse(await navigator.clipboard.readText())).toBe('plan');
  });

  it('says beside the copies that a folder’s own mode outranks the user file', async () => {
    show(reading(claude({ defaultMode: 'acceptEdits', source: 'local' })));
    expect(screen.queryByText(/outranks/)).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Copy setting' }));
    expect(row('This folder’s .claude/settings.local.json sets acceptEdits, which outranks ~/.claude/settings.json.')).toBeVisible();
  });

  it('shows a Claude · MindsHub agent its line with no Copy setting', () => {
    show(reading(claude({ defaultMode: 'plan', source: 'user' }), false));
    expect(row('Permissions: plan until you approve the plan, from your Claude Code settings.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Copy setting' })).toBeNull();
  });

  it.each([
    ['plan', claude({ defaultMode: 'plan', source: 'user' })],
    ['a settings file that reads as unknown', claude({ unreadable: { scope: 'user', problem: 'not_json' } })],
  ] as const)('keeps the ask-first pick on %s, which skips no asks, since a Claude Code agent asks first by default', (_label, value) => {
    const { onAskFirst } = show(reading(value), 'build', 'Build', true);
    expect(onAskFirst).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' })).toHaveAttribute('aria-pressed', 'true');
  });

  it.each([
    ['Claude Code’s built-in default', claude()],
    ['plan for Build', claude({ defaultMode: 'plan', source: 'user' })],
  ] as const)('offers Ask in the Inbox in a row of its own on %s, last in the line, and says what it does only while it is on', async (_label, value) => {
    const user = userEvent.setup();
    const { onAskFirst, page } = show(reading(value), 'build', 'Build', true);
    const toggle = screen.getByRole('button', { name: 'Ask in the Inbox for this agent' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toBeEnabled();
    const pickRow = toggle.closest('li')!;
    expect(pickRow).toHaveClass('factory-permission__pick');
    expect(pickRow).not.toHaveAttribute('data-level');
    expect(pickRow.querySelector('svg')).toBeNull();
    /* The pick and what it does close the list, after any note. */
    const rows = [...document.querySelectorAll('[data-factory-permission] > li')];
    expect(rows[rows.length - 2]).toBe(pickRow);
    expect(rows[rows.length - 1]).toBe(screen.getByText(claudeDetail('Build')));
    expect(onAskFirst).not.toHaveBeenCalled();
    await user.click(toggle);
    expect(onAskFirst).toHaveBeenCalledExactlyOnceWith(false);
    page.unmount();
    show(reading(value), 'build', 'Build', false);
    expect(screen.getByRole('button', { name: 'Ask in the Inbox for this agent' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByText(claudeDetail('Build'))).toBeNull();
  });
});

/* The line names the mode the agent starts in: Claude Code's default mode
   while the pick is on, and otherwise the user's own setting, which no flag
   overrides. */
describe('the mode a Claude Code agent starts in', () => {
  /* The detail row's whole text, inline code included. */
  const detail = (text: string) => screen.getByText((_, node) => node?.tagName === 'LI'
    && node.classList.contains('factory-permission__detail') && node.textContent === text);

  it('names the user’s own mode with the pick off, and the default mode with it on', () => {
    const { page } = show(reading(claude({ defaultMode: 'acceptEdits', source: 'user' })), 'build', 'Build', false);
    expect(detail('Build starts in acceptEdits mode, from your Claude Code settings. New Claude Code agents start this way until you turn '
      + '“Ask in the Inbox for this agent” back on.')).toBeVisible();
    expect(screen.queryByText(claudeDetail('Build'))).toBeNull();
    page.unmount();
    show(reading(claude({ defaultMode: 'acceptEdits', source: 'user' })), 'build', 'Build', true);
    expect(screen.getByText(claudeDetail('Build'))).toBeVisible();
    expect(screen.queryByText(/from your Claude Code settings\. New Claude Code agents/)).toBeNull();
  });

  it('names auto mode, Claude Code’s built-in default, when no file sets a mode and the pick is off', () => {
    show(reading(claude({ defaultMode: null, source: 'builtin' })), 'answer', 'Answer', false);
    expect(detail('Answer starts in Claude Code’s built-in default, auto mode on v2.1.283 or later. New Claude Code agents start this way '
      + 'until you turn “Ask in the Inbox for this agent” back on.')).toBeVisible();
  });

  it('says when a click wasn’t kept for new agents, until a later click is', async () => {
    resetRememberedAskFirstForTests();
    /* The line's own first read answers nothing; the first save fails, and
       the second is kept. */
    let saves = 0;
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (init?.method !== 'PUT') return new Response('', { status: 404 });
      saves += 1;
      if (saves === 1) throw new Error('offline');
      return new Response(String(init.body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    try {
      show(reading(claude({ defaultMode: 'auto', source: 'user' })), 'build', 'Build', false);
      const failed = 'Cowork couldn’t keep this choice for new agents. Build still starts as this card shows.';
      expect(screen.queryByText(failed)).toBeNull();
      expect(await saveRememberedAskFirst(false)).toBe(false);
      expect(await screen.findByText(failed)).toBeVisible();
      expect(await saveRememberedAskFirst(false)).toBe(true);
      await waitFor(() => expect(screen.queryByText(failed)).toBeNull());
    } finally {
      fetch.mockRestore();
      resetRememberedAskFirstForTests();
    }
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
    show(reading(claude()));
    const copySetting = screen.getByRole('button', { name: 'Copy setting' });
    expect(copySetting).not.toHaveAttribute('aria-expanded');
    await user.click(copySetting);
    expect(copySetting).toHaveAccessibleDescription('Run this in Claude Code to set only the default mode.');
    /* The accessible description joins inline code with a space each side. */
    const [mode, allow] = screen.getAllByRole('button', { name: 'Copy' });
    expect(mode).toHaveAccessibleDescription(/^In the "permissions" object of ~\/\.claude\/settings\.json ?, set "defaultMode" to this value, in place of any value there\.$/);
    expect(allow).toHaveAccessibleDescription(/^Set "allow" in the "permissions" object of ~\/\.claude\/settings\.json to this list\.$/);
    const status = screen.getByRole('status');
    expect(status.closest('ul')).toBeNull();
    await waitFor(() => expect(status).toHaveTextContent('Copied'));
    const first = status.firstElementChild;
    await user.click(mode);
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
      show(reading(claude()));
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
      show(reading(claude({ defaultMode: 'bypassPermissions', source: 'user' })));
      const codes = [...document.querySelectorAll('[data-factory-permission] code')].map(node => node.textContent);
      expect(codes).toEqual(expect.arrayContaining(['bypassPermissions', 'git push']));
    } finally {
      await changeLocale('en');
    }
  });
});
