import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { GO_REFUSALS, isWorktreesFolderUnavailable, LAUNCH_FAILED_REASONS } from '../../../../shared/factory-contract';
import { ASK_REOPEN_REASONS } from '../asks/types';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';

const { openBackendSettings, openProjectSettings, openSkillsLibrary } = vi.hoisted(() => ({
  openBackendSettings: vi.fn<() => void>(),
  openProjectSettings: vi.fn<(projectId: string) => void>(),
  openSkillsLibrary: vi.fn<() => void>(),
}));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({
  useOpenBackendSettings: () => openBackendSettings,
  useOpenFactoryProjectSettings: () => openProjectSettings,
  useOpenFactorySkillsLibrary: () => openSkillsLibrary,
}));

import type { LaunchRefusal } from '../../../../shared/factory-launch';
import { LaunchChecks, LaunchRefusalNote, launchGate, RefusalCard, refusalFailsStart } from './LaunchChecks';

function bodyOf(card: HTMLElement): string | null | undefined {
  return card.querySelector('.factory-launch-checks__body')?.textContent;
}

const SHELL: LaunchCheck = {
  code: 'shell_read_failed',
  level: 'warning',
  detail: { reason: 'shell_failed', shell: '/bin/zsh', shellFile: '~/.zshrc', exit: '1', stderr: '~/.zshrc:12' },
};

const EVERY_CHECK: LaunchCheck[] = [
  { code: 'cli_missing', level: 'refusal' },
  { code: 'sidecar_waiting', level: 'wait' },
  SHELL,
  { code: 'claude_version_unread', level: 'warning', detail: { reason: 'timed_out' } },
  { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.300' } },
  { code: 'claude_below_2_1_310', level: 'warning', detail: { version: '2.1.300' } },
  { code: 'effort_env_exported', level: 'warning' },
  { code: 'shim_missing', level: 'warning', detail: { helpers: ['cowork-mcp'] } },
  { code: 'sideload_no_worktree', level: 'warning' },
];

describe('launchGate', () => {
  it('keeps Start off on a refusal or a wait, and labels it Start anyway on a warning', () => {
    expect(launchGate([])).toBe('clear');
    expect(launchGate([SHELL])).toBe('warned');
    expect(launchGate([SHELL, { code: 'sidecar_waiting', level: 'wait' }])).toBe('waiting');
    expect(launchGate([SHELL, { code: 'cli_missing', level: 'refusal' }])).toBe('refused');
  });
});

describe('LaunchChecks', () => {
  it('shows nothing before a launch that passed every check', () => {
    const { container } = render(<LaunchChecks agent="Build" checks={[]} />);
    expect(container).toBeEmptyDOMElement();
    expect(launchGate([])).toBe('clear');
  });

  it('shows only the heading on the ask when no check applies', () => {
    const { container } = render(<LaunchChecks heading agent="Build" checks={[]} />);
    expect(container).toHaveTextContent(/^Before Build starts$/);
    expect(screen.queryByText(/permission prompts in Terminal|needs an update before/)).toBeNull();
  });

  it("shows the design's lines for the agent, under Before <agent> starts", () => {
    render(<LaunchChecks heading agent="Build" checks={EVERY_CHECK} />);
    expect(screen.getByText('Before Build starts')).toBeVisible();
    expect(screen.getByText("Claude Code isn't installed on this computer")).toBeVisible();
    expect(screen.getByText('Claude Code needs an update before you can answer Build’s asks from the Inbox.')).toBeVisible();
    expect(screen.getByText('Cowork couldn’t read your shell setup')).toBeVisible();
    expect(screen.getByText('~/.zshrc exited with code 1, so Build starts with a plain environment and the PATH from launch.', { exact: false })).toBeVisible();
    expect(screen.getByText('Update Claude Code to record subagents and cache writes in full')).toBeVisible();
    for (const item of screen.getAllByRole('listitem')) expect(item.textContent).not.toMatch(/launch\.(checks|refusals|failed)\.|\{\w+\}/);
  });

  it("warns that the agent starts without skills and Cowork's tools, which leaves Start as Start anyway", () => {
    const sideload: LaunchCheck = { code: 'sideload_no_worktree', level: 'warning' };
    render(<LaunchChecks heading agent="Build" checks={[sideload]} />);
    const line = screen.getByRole('listitem');
    expect(line).toHaveAttribute('data-level', 'warning');
    expect(line).toHaveTextContent(/^Skills and Cowork’s tools can’t load: your organization turns off Claude Code’s sideload flags, and this project has no repository to load them from\. Build starts without them\.$/);
    expect(launchGate([sideload])).toBe('warned');
  });

  it('shows the shell error on request', async () => {
    render(<LaunchChecks agent="Build" checks={[SHELL]} />);
    expect(screen.queryByText('~/.zshrc:12')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show the error' }));
    expect(screen.getByText('~/.zshrc:12')).toBeVisible();
  });

  it('names the shell when Cowork knows no startup file for it', () => {
    const fish = { ...SHELL, detail: { ...SHELL.detail, reason: 'timed_out', shell: '/opt/bin/xonsh', shellFile: null, exit: null } } as LaunchCheck;
    render(<LaunchChecks agent="Build" checks={[fish]} />);
    expect(screen.getByText(/\/opt\/bin\/xonsh took more than 10 seconds/)).toBeVisible();
  });

  it('shows a missing Claude Code as a Refused card above the other lines, with Retry', async () => {
    const onRetry = vi.fn();
    render(<LaunchChecks agent="Build" checks={EVERY_CHECK} onRetry={onRetry} />);
    const card = screen.getByRole('alert');
    expect(card).toHaveAttribute('data-level', 'refusal');
    expect(card).toHaveTextContent(/^RefusedClaude Code isn't installed on this computerInstall Claude Code, then retry\./);
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).not.toContain("Claude Code isn't installed on this computer");
    await userEvent.click(within(card).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("shows a missing Codex CLI as a Refused card under Before <agent> starts, and an old Codex as a warning", async () => {
    const onRetry = vi.fn();
    const checks: LaunchCheck[] = [{ code: 'codex_missing', level: 'refusal' }, { code: 'codex_below_minimum', level: 'warning', detail: { version: '0.150.0' } }];
    render(<LaunchChecks heading agent="Build" checks={checks} onRetry={onRetry} />);
    expect(screen.getByText('Before Build starts')).toBeVisible();
    const card = screen.getByRole('alert');
    expect(card).toHaveAttribute('data-level', 'refusal');
    expect(card).toHaveTextContent(/^RefusedThe Codex CLI isn't installed on this computerInstall the Codex CLI, then retry\./);
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(['Update Codex to record this tab in full']);
    expect(launchGate(checks)).toBe('refused');
    expect(launchGate(checks.slice(1))).toBe('warned');
    await userEvent.click(within(card).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows each Codex config refusal as a card naming its fix, with one Retry', async () => {
    const onRetry = vi.fn();
    render(<LaunchChecks agent="Build" onRetry={onRetry} checks={[
      { code: 'codex_folder_untrusted', level: 'refusal' },
      { code: 'codex_server_name_unaddressable', level: 'refusal', detail: { name: 'linear.app' } },
      { code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork_hooks' } },
      { code: 'codex_project_config_untrusted', level: 'refusal', detail: { file: '/Users/me/src/repo/.codex/config.toml', name: 'github' } },
      { code: 'codex_project_server_url_private', level: 'refusal', detail: { file: 'refs/heads/wi-12:.codex/config.toml', name: 'linear' } },
      { code: 'codex_managed_config_skips_asks', level: 'refusal',
        detail: { file: '/etc/codex/managed_config.toml', setting: 'apps._default.default_tools_approval_mode' } },
    ]} />);
    const [untrusted, unaddressable, reserved, project, privateUrl, managed] = screen.getAllByRole('alert');
    expect(untrusted).toHaveTextContent(/^RefusedCodex doesn’t trust this repository.*Trust the repository in Codex, then retry\.$/);
    expect(unaddressable).toHaveTextContent(/^RefusedCowork can’t make linear\.app ask first in Codex.*config\.toml, then retry\.$/);
    expect(reserved).toHaveTextContent(/^RefusedCodex’s config\.toml has its own server named cowork_hooks.*then retry\.$/);
    expect(project).toHaveTextContent(
      '/Users/me/src/repo/.codex/config.toml adds github, and Codex doesn’t trust this repository yet'
      + 'Codex loads that server only in a repository it trusts, and Cowork can’t make it ask first before then. '
      + 'Open the repository in Codex, pick “Trust and continue”, then retry.',
    );
    expect(privateUrl).toHaveTextContent(
      'refs/heads/wi-12:.codex/config.toml adds linear at a URL that may hold a secret'
      + 'To make that server ask first, Cowork would have to pass its URL to Codex on the command line, where other programs on this Mac can read it. '
      + 'The URL has a user name, a query, a fragment or a path part that looks like a key. '
      + 'Any of these can hold a secret, so Cowork won’t pass it. '
      + 'Define the server in your own Codex config.toml, then retry.',
    );
    expect(managed).toHaveTextContent(
      '/etc/codex/managed_config.toml sets apps._default.default_tools_approval_mode, which outranks Cowork’s asks'
      + 'An administrator sets that file, and Codex takes it over the settings Cowork passes when it starts Build. '
      + 'With it, a Linear, GitHub or ChatGPT app tool could run, or an ask could go to Codex’s reviewer agent, with no ask to you. '
      + 'Ask your administrator to change it, then retry.Retry',
    );
    expect(screen.queryAllByRole('listitem')).toEqual([]);
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    await userEvent.click(within(managed).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['remove', '~/.codex/config.toml', 'profile', 'profile', 'Codex won’t start with it. Remove that line from the file, then retry.'],
    ['outrank', '/etc/codex/config.toml', 'approval_policy', 'approval_policy = "untrusted"',
      'Codex won’t start with it. Set approval_policy in your own Codex config.toml, which outranks that file, then retry.'],
    ['administrator', '/etc/codex/managed_config.toml', 'profile', 'profile',
      'Codex won’t start with it. An administrator sets that file, so ask them to remove the line, then retry.'],
  ] as const)('shows a setting Codex no longer supports as a card whose fix is to %s', (fix, file, key, setting, body) => {
    const check = { code: 'codex_config_retired_setting', level: 'refusal', detail: { file, key, setting, fix } } as const;
    render(<LaunchChecks agent="Build" checks={[check]} />);
    const card = screen.getByRole('alert');
    expect(card.querySelector('.factory-launch-checks__title')?.textContent).toBe(`${file} sets ${setting}, which Codex no longer supports`);
    expect(bodyOf(card)).toBe(body);
    expect(launchGate([check])).toBe('refused');
  });

  it.each([
    ['remove', '~/.codex/config.toml', 'approval_policy', '[approval_policy.granular]', 'Codex won’t start with it. Remove that line from the file, then retry.'],
    ['outrank', '/etc/codex/config.toml', 'sandbox_mode', 'sandbox_mode = "bogus"',
      'Codex won’t start with it. Set sandbox_mode in your own Codex config.toml, which outranks that file, then retry.'],
    ['administrator', '/etc/codex/managed_config.toml', 'default_permissions', 'default_permissions = "corp"',
      'Codex won’t start with it. An administrator sets that file, so ask them to remove the line, then retry.'],
  ] as const)('shows a value Codex never took as a card of its own title whose fix is to %s', (fix, file, key, setting, body) => {
    const check = { code: 'codex_config_invalid_setting', level: 'refusal', detail: { file, key, setting, fix } } as const;
    render(<LaunchChecks agent="Build" checks={[check]} />);
    const card = screen.getByRole('alert');
    expect(card.querySelector('.factory-launch-checks__title')?.textContent).toBe(`${file} sets ${setting}, which Codex doesn’t accept`);
    expect(bodyOf(card)).toBe(body);
    expect(launchGate([check])).toBe('refused');
  });

  it('shows a repository with no Codex trust entry as a warning line about “Trust and continue”, which leaves Start on', () => {
    const checks: LaunchCheck[] = [{ code: 'codex_folder_trust_unknown', level: 'warning' }];
    render(<LaunchChecks heading agent="Build" checks={checks} />);
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual([
      'Codex will ask whether to trust this folder as the tab opens. Pick “Trust and continue”: Codex loads Cowork’s asks before git push and gh’s writes only in a folder it trusts.',
    ]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(launchGate(checks)).toBe('warned');
  });

  it('says Cowork couldn’t read the Codex version, rather than asking for an update, when the version is null', () => {
    render(<LaunchChecks agent="Build" checks={[{ code: 'codex_below_minimum', level: 'warning', detail: { version: null } }]} />);
    expect(screen.getAllByRole('listitem').map(item => item.textContent))
      .toEqual(["Cowork couldn't read your Codex version, so it may not record this tab in full."]);
  });

  it("retries the wait on Cowork's service", async () => {
    const onRetry = vi.fn();
    render(<LaunchChecks agent="Build" checks={[{ code: 'sidecar_waiting', level: 'wait' }]} onRetry={onRetry} />);
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('RefusalCard', () => {
  it("draws D-Refusals' card: the Refused kicker, the title, the body and the fix", async () => {
    const onClick = vi.fn();
    render(<RefusalCard title="Add a repository" body="Start stays off." action={{ label: 'Project settings', onClick }} />);
    const card = screen.getByRole('alert');
    expect(card).toHaveClass('factory-launch-checks__card');
    expect([...card.querySelectorAll('p')].map(line => [line.className, line.textContent])).toEqual([
      ['factory-launch-checks__kicker', 'Refused'],
      ['factory-launch-checks__title', 'Add a repository'],
      ['factory-launch-checks__body', 'Start stays off.'],
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'Project settings' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('has no button when the refusal has no fix, and stays quiet as a note', () => {
    render(<RefusalCard role="note" title="Terminal tabs need a Mac with Apple silicon" body="Start stays off on this Mac." />);
    expect(screen.getByRole('note')).toHaveTextContent('Terminal tabs need a Mac with Apple silicon');
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('LaunchRefusalNote', () => {
  it.each<{ refusal: LaunchRefusal & { code: 'anton_too_old' }; title: string; body: string }>([
    { refusal: { code: 'anton_too_old', problem: 'too_old', installed: '2.1', required: '2.2' },
      title: 'Anton 2.1 is too old for Factory', body: 'Factory needs Anton 2.2 or newer. Update it in Settings › Backend, then try again.' },
    { refusal: { code: 'anton_too_old', problem: 'not_installed', required: '2.2' },
      title: 'Anton isn’t installed in Cowork’s service', body: 'Factory needs Anton 2.2 or newer. Update it in Settings › Backend, then try again.' },
    /* At or above the required version, without what Factory needs, such as
       asking before each write outside Cowork. */
    { refusal: { code: 'anton_too_old', problem: 'missing_support', installed: '2.3', required: '2.2' },
      title: 'Anton 2.3 is too old for Factory',
      body: 'The Anton in Cowork’s service can’t run Factory agents. Update it in Settings › Backend, then try again.' },
  ])('says what is wrong for $refusal.problem and opens Backend settings from the refusal', async ({ refusal, title, body }) => {
    openBackendSettings.mockClear();
    render(<LaunchRefusalNote agent="Build" harness="anton" refusal={refusal} />);
    const card = screen.getByRole('alert');
    expect(card.querySelector('.factory-launch-checks__title')).toHaveTextContent(title);
    expect(bodyOf(card)).toBe(body);
    await userEvent.click(screen.getByRole('button', { name: 'Open Settings' }));
    expect(openBackendSettings).toHaveBeenCalledOnce();
  });

  it.each(['Build', 'Review'])('tells %s how to stage changes in the repository when its source is outside the Project', agent => {
    render(<LaunchRefusalNote agent={agent} harness="anton" refusal={{ code: 'go_refused', go: 'anton_git_source_unwritable' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Open that repository as the Project folder, then try again.');
  });

  it('names the refused Anton port and tells the user where to change it', () => {
    render(<LaunchRefusalNote agent="Build" harness="anton" refusal={{ code: 'anton_port_name_not_supported', port: 'PYTHON_APP_PORT' }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('PYTHON_APP_PORT');
    expect(screen.getByRole('alert')).toHaveTextContent('Rename it in Project settings, then try again.');
  });

  /* Retry would meet Anton's standing refusals again, so their cards offer
     none, while a refusal a retry can clear keeps its Retry. */
  it.each([
    { code: 'go_refused', go: 'anton_git_source_unwritable' },
    { code: 'anton_port_name_not_supported', port: 'PYTHON_APP_PORT' },
  ] as const)('offers no Retry on $code', refusal => {
    render(<LaunchRefusalNote agent="Build" harness="anton" refusal={refusal} onRetry={vi.fn()} />);
    expect(screen.getByRole('alert')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('keeps Retry on a refusal that a retry can clear', () => {
    render(<LaunchRefusalNote agent="Build" harness="anton" refusal={{ code: 'go_refused', go: 'anton_worktree_not_ready' }} onRetry={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  /* D-Refusals v2's card: the folder in its title, Retry, and Project
     settings beside it. */
  it('names a missing extra folder, with Retry and Project settings', async () => {
    openProjectSettings.mockClear();
    const onRetry = vi.fn();
    render(<LaunchRefusalNote agent="Build" harness="claude_code" projectId="p-auth" onRetry={onRetry}
      refusal={{ code: 'extra_folder_unavailable', folder: '/Volumes/Team/factory-notes' }} />);
    const card = screen.getByRole('alert');
    expect(within(card).getByText('An extra folder isn’t available: /Volumes/Team/factory-notes')).toBeVisible();
    expect(bodyOf(card)).toBe('Build can’t start while this folder is missing or can’t be used. '
      + 'Put it back, or remove it from the list in Project settings.');
    expect(within(card).getAllByRole('button').map(button => button.textContent)).toEqual(['Retry', 'Project settings']);
    await userEvent.click(within(card).getByRole('button', { name: 'Project settings' }));
    expect(openProjectSettings).toHaveBeenCalledExactlyOnceWith('p-auth');
    await userEvent.click(within(card).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("offers Project settings alone where the refusal has no Retry, as on an answered ask", () => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code" projectId="p-auth"
      refusal={{ code: 'extra_folder_unavailable', folder: '/Volumes/Team/factory-notes' }} />);
    expect(within(screen.getByRole('alert')).getAllByRole('button').map(button => button.textContent)).toEqual(['Project settings']);
  });

  /* The sidecar's reopened ask holds the reason but never the folder. */
  it("adds Project settings to a reopened ask's missing-folder reason", async () => {
    openProjectSettings.mockClear();
    render(<LaunchRefusalNote agent="Build" harness="claude_code" projectId="p-auth"
      refusal={{ code: 'launch_failed', reason: 'extra_folder_unavailable' }} />);
    const card = screen.getByRole('alert');
    expect(within(card).getByText('Build didn’t start')).toBeVisible();
    expect(bodyOf(card)).toBe('Build didn\'t start: one of the project’s extra folders is missing, moved or can’t be read.');
    await userEvent.click(within(card).getByRole('button', { name: 'Project settings' }));
    expect(openProjectSettings).toHaveBeenCalledExactlyOnceWith('p-auth');
  });

  it('shows setup output and gives the caller the selected action', async () => {
    const retry = vi.fn();
    const proceed = vi.fn();
    render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={{ code: 'setup_failed', timedOut: true, output: 'setup step 2' }}
      onRetry={retry} onStartAnyway={proceed} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Repository setup timed out.');
    expect(screen.getByText('setup step 2')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await userEvent.click(screen.getByRole('button', { name: 'Start anyway' }));
    expect(retry).toHaveBeenCalledOnce();
    expect(proceed).toHaveBeenCalledOnce();
  });

  it.each(GO_REFUSALS.filter(go => go !== 'anton_too_old'))('says why a %s go launched nothing', (go) => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={{ code: 'go_refused', go }} />);
    expect(screen.getByRole('alert').textContent).not.toMatch(/launch\.(checks|refusals|failed)\.|\{\w+\}/);
  });

  /* Auto's two refusals of a go name Anton on an Anton go: an Anton
     that may not ask before a write outside Cowork, and Anton on the
     person's own provider key. Any other go keeps Claude's words. */
  it.each([
    ['go_auto_skips_asks', 'anton', 'Auto can’t start Build on Anton until Anton asks before each write outside Cowork.'],
    ['go_auto_skips_asks', 'claude_code', 'Auto can’t start Claude on MindsHub until Cowork can confirm this project’s settings allow Inbox asks.'],
    ['go_auto_own_login', 'anton', "Anton currently runs outside MindsHub. Click Start to launch Build."],
    ['go_auto_own_login', 'claude_code', "Auto doesn't start an agent on your own Claude sign-in. Click Start to launch Build."],
  ] as const)('words a %s go on %s by its harness', (go, harness, text) => {
    render(<LaunchRefusalNote agent="Build" harness={harness} refusal={{ code: 'go_refused', go }} />);
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });

  it('keeps the words of every other go refusal on an Anton go', () => {
    render(<LaunchRefusalNote agent="Build" harness="anton" refusal={{ code: 'go_refused', go: 'go_used' }} />);
    expect(screen.getByRole('alert').textContent).not.toMatch(/until Anton asks|provider key/);
  });

  it('opens the Skills library from a dependency cycle and shows the chain to fix', async () => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code"
      refusal={{ code: 'go_refused', go: 'skill_cycle', slug: 'build', chain: ['build', 'helper', 'build'] }} />);
    const card = screen.getByRole('alert');
    expect(card).toHaveTextContent('build → helper → build');
    await userEvent.click(within(card).getByRole('button', { name: 'Open the Skills library' }));
    expect(openSkillsLibrary).toHaveBeenCalledOnce();
  });

  /* Desktop main once read these as a service that didn't answer. */
  it.each([
    ['coordinator_running', 'Coordinator is already running for this project.'],
    ['project_not_found', "This Cowork project no longer exists, so Coordinator didn't start."],
  ] as const)("says the coordinator's own %s refusal in its words", (go, text) => {
    render(<LaunchRefusalNote agent="Coordinator" harness="claude_code" refusal={{ code: 'go_refused', go }} />);
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });

  it.each([
    ['worktrees_folder_default_unavailable', 'Your worktrees folder is missing or can’t hold worktrees. Choose another in Settings › Factory › Work.'],
    ['worktrees_folder_project_unavailable', 'This project’s worktrees folder is missing or can’t hold worktrees. Choose another in Project settings.'],
  ] as const)('directs the user to the setting that refused a start for %s', (reason, expected) => {
    render(<LaunchRefusalNote agent="Build" harness="codex_engine" refusal={{ code: 'launch_failed', reason }} />);
    expect(bodyOf(screen.getByRole('alert'))).toBe(expected);
  });

  it('names every place a refused skill can come from when the refusal named no skill', () => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={{ code: 'go_refused', go: 'skill_unavailable' }} />);
    expect(bodyOf(screen.getByRole('alert'))).toBe("Build can't start: a skill it uses from your Skills library, a team skill source in Code's Skills Library,"
      + " or your organization's managed skills is over 8 MB or can't be read. Fix or turn off that skill, then try again.");
  });

  it.each([
    [{ name: 'kickoff-ticket', layer: 'yours' }, "Build can't start: kickoff-ticket, a skill in your Skills library, is over 8 MB or can't be read."
      + ' Fix it or turn it off in the Skills library, then try again.'],
    [{ name: 'kickoff-ticket', layer: 'team', source: 'Équipe plateforme' }, "Build can't start: kickoff-ticket, a skill from the team skill source"
      + " Équipe plateforme, is over 8 MB or can't be read. Fix it in that source, or take it off this project in Code's Skills Library, then try again."],
    [{ name: 'start-work', layer: 'managed' }, "Build can't start: start-work, one of your organization's managed skills, is over 8 MB or can't be read,"
      + " or the managed skills folder can't be read. Ask your administrator to fix it, or turn the skill off for yourself in the Skills library, then try again."],
  ] as const)('names the refused skill %j and where to fix it', (skill, body) => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={{ code: 'skill_unavailable', skill }} />);
    const card = screen.getByRole('alert');
    expect(within(card).getByText("Build didn’t start")).toBeVisible();
    expect(bodyOf(card)).toBe(body);
  });

  it("points to Code's Skills Library when the team skill sources can't be read", () => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={{ code: 'go_refused', go: 'team_sources_unreadable' }} />);
    expect(bodyOf(screen.getByRole('alert'))).toBe("Build can't start: Cowork can't read the list of team skill sources."
      + " Open Code's Skills Library to check them, then try again.");
  });

  it.each(LAUNCH_FAILED_REASONS.filter(reason => !isWorktreesFolderUnavailable(reason)))('says why a launch failed with %s', (reason) => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={{ code: 'launch_failed', reason }} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/^RefusedBuild didn’t start/);
    expect(bodyOf(screen.getByRole('alert'))).toMatch(/^Build didn't start: [^{]+\.$/);
  });

  it.each(ASK_REOPEN_REASONS.filter(reason => !isWorktreesFolderUnavailable(reason) && reason !== 'mindshub_cost_records_pending'))('never names Claude Code when a Codex launch failed with %s', (reason) => {
    render(<LaunchRefusalNote agent="Build" harness="codex_tab" refusal={{ code: 'launch_failed', reason }} />);
    expect(bodyOf(screen.getByRole('alert'))).toMatch(/^Build didn't start: [^{]+\.$/);
    expect(bodyOf(screen.getByRole('alert'))).not.toMatch(/Claude/);
  });

  it.each([
    ['codex_tab', 'spawn_failed', "Build didn't start: Codex didn't start."],
    ['codex_tab', 'model_refused', "Build didn't start: Codex can't take this model name."],
    ['codex_tab', 'effort_refused', "Build didn't start: Codex can't take this effort."],
    ['codex_tab', 'start_line_refused', "Build didn't start: its start line is blank or holds a character Codex can't take."],
    ['claude_code', 'spawn_failed', "Build didn't start: Claude Code didn't start."],
    ['claude_code', 'start_line_refused', "Build didn't start: its start line is the name of a Claude Code command."],
    [undefined, 'model_refused', "Build didn't start: Claude Code can't take this model name."],
    /* The sidecar reopens a failed Anton first turn or engine start as spawn_failed. */
    ['anton', 'spawn_failed', "Build didn't start: Anton didn't start."],
    ['codex_engine', 'spawn_failed', "Build didn't start: Codex didn't start."],
  ] as const)('names the %s CLI that refused with %s', (harness, reason, body) => {
    render(<LaunchRefusalNote agent="Build" harness={harness} refusal={{ code: 'launch_failed', reason }} />);
    expect(bodyOf(screen.getByRole('alert'))).toBe(body);
  });

  it('says a start without the sideload warning stopped, and to click Start to see it', () => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={{ code: 'launch_failed', reason: 'sideload_unconfirmed' }} />);
    expect(bodyOf(screen.getByRole('alert'))).toBe("Build didn't start: it would start without skills and Cowork’s tools, "
      + 'and this start didn’t show why. Click Start to see the warning.');
  });

  it('names the step that failed', () => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={{ code: 'launch_failed', reason: 'worktree_failed' }} />);
    expect(bodyOf(screen.getByRole('alert'))).toBe("Build didn't start: Cowork couldn't prepare its worktree.");
  });

  it.each([
    [{ code: 'go_unanswered' }, "Cowork's service didn't answer, so Build didn't start."],
    /* A go check that a sidecar older than this desktop answered. */
    [{ code: 'sidecar_outdated' },
      'Cowork’s service is older than this app. Quit Cowork and open it again to update it, then start the agent again.'],
    [{ code: 'launch_failed', reason: 'spawn_failed' }, "Build didn't start: Claude Code didn't start."],
    /* Desktop main's check of the tab's agent config folders against every
       Project's Library folder, which only the window hears: it names both
       folders, the shell variables that move a config folder, and the
       Project's deletion, since a saved Library folder can't be changed. */
    [{ code: 'library_folder_overlaps_config', overlap: { libraryFolder: '/Users/me/notes', configFolder: '/Users/me/notes/claude' } },
      'An agent keeps its settings in /Users/me/notes/claude, which is, holds or sits inside /Users/me/notes, a Project’s Library folder, '
      + 'so the agent would write its own files there. If your shell sets CLAUDE_CONFIG_DIR, CLAUDE_CODE_PLUGIN_CACHE_DIR or CODEX_HOME to '
      + '/Users/me/notes/claude, set it to a folder outside /Users/me/notes that doesn’t hold it either, then try again. Otherwise, delete the '
      + 'Project whose Library folder is /Users/me/notes.'],
  ] as const)('shows a launch refusal as a card titled "didn\'t start", with Retry where the caller has one', async (refusal, body) => {
    const onRetry = vi.fn();
    const view = render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={refusal} onRetry={onRetry} />);
    const card = screen.getByRole('alert');
    expect(card.querySelector('.factory-launch-checks__kicker')).toHaveTextContent('Refused');
    expect(card.querySelector('.factory-launch-checks__title')).toHaveTextContent("Build didn’t start");
    expect(bodyOf(card)).toBe(body);
    await userEvent.click(within(card).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
    view.rerender(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={refusal} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says that the agent already starts as a plain line, since nothing failed', () => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={{ code: 'launch_running' }} onRetry={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Build is already starting.');
    expect(screen.queryByText('Build didn’t start')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each(['not_main_frame', 'go_unanswered', 'sidecar_outdated'] as const)('says why a launch with %s started nothing', (code) => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={{ code }} />);
    expect(screen.getByRole('alert').textContent).not.toMatch(/launch\.(checks|refusals|failed)\.|\{\w+\}/);
  });

  it('shows the checks that refused', () => {
    render(<LaunchRefusalNote agent="Build" harness="claude_code" refusal={{ code: 'checks', checks: [{ code: 'cli_missing', level: 'refusal' }] }} />);
    expect(screen.getByText("Claude Code isn't installed on this computer")).toBeVisible();
  });

  it('shows the checks the spawn refused after the go', () => {
    render(<LaunchRefusalNote agent="Build" harness="codex_tab" refusal={{ code: 'spawn_checks', checks: [{ code: 'codex_folder_untrusted', level: 'refusal' }] }} />);
    expect(screen.getByText('Codex doesn’t trust this repository')).toBeVisible();
  });
});

describe('refusalFailsStart', () => {
  it('fails a Start on a failed setup or a refusal for good, and holds it on a refused check, branch or worktree', () => {
    const fails: LaunchRefusal[] = [
      { code: 'setup_failed', output: 'log', timedOut: false }, { code: 'launch_failed', reason: 'config_unreadable' },
      { code: 'go_unanswered' }, { code: 'extra_folder_unavailable', folder: '/tmp/docs' },
    ];
    const holds: LaunchRefusal[] = [
      { code: 'checks', checks: [] }, { code: 'spawn_checks', checks: [] }, { code: 'row_pending', sessionId: 's1' },
      { code: 'branch_refused', refusal: { error: 'ask_changed' } }, { code: 'worktree_busy' }, { code: 'launch_running' },
    ];
    expect(fails.map(refusalFailsStart)).toEqual(fails.map(() => true));
    expect(holds.map(refusalFailsStart)).toEqual(holds.map(() => false));
  });
});
