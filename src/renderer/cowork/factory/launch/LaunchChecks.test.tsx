import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { GO_REFUSALS, LAUNCH_FAILED_REASONS } from '../../../../shared/factory-contract';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import { LaunchChecks, LaunchRefusalNote, launchGate, RefusalCard } from './LaunchChecks';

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
  it('shows setup output and gives the caller the selected action', async () => {
    const retry = vi.fn();
    const proceed = vi.fn();
    render(<LaunchRefusalNote agent="Build" refusal={{ code: 'setup_failed', timedOut: true, output: 'setup step 2' }}
      onRetry={retry} onStartAnyway={proceed} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Repository setup timed out.');
    expect(screen.getByText('setup step 2')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await userEvent.click(screen.getByRole('button', { name: 'Start anyway' }));
    expect(retry).toHaveBeenCalledOnce();
    expect(proceed).toHaveBeenCalledOnce();
  });

  it.each([...GO_REFUSALS])('says why a %s go launched nothing', (go) => {
    render(<LaunchRefusalNote agent="Build" refusal={{ code: 'go_refused', go }} />);
    expect(screen.getByRole('alert').textContent).not.toMatch(/launch\.(checks|refusals|failed)\.|\{\w+\}/);
  });

  /* Desktop main once read these as a service that didn't answer. */
  it.each([
    ['coordinator_running', 'Coordinator is already running for this project.'],
    ['project_not_found', "This Cowork project no longer exists, so Coordinator didn't start."],
  ] as const)("says the coordinator's own %s refusal in its words", (go, text) => {
    render(<LaunchRefusalNote agent="Coordinator" refusal={{ code: 'go_refused', go }} />);
    expect(screen.getByRole('alert')).toHaveTextContent(text);
  });

  it.each([...LAUNCH_FAILED_REASONS])('says why a launch failed with %s', (reason) => {
    render(<LaunchRefusalNote agent="Build" refusal={{ code: 'launch_failed', reason }} />);
    expect(screen.getByRole('alert')).toHaveTextContent(/^RefusedBuild didn't start/);
    expect(bodyOf(screen.getByRole('alert'))).toMatch(/^Build didn't start: [^{]+\.$/);
  });

  it('says a start without the sideload warning stopped, and to start again to see it', () => {
    render(<LaunchRefusalNote agent="Build" refusal={{ code: 'launch_failed', reason: 'sideload_unconfirmed' }} />);
    expect(bodyOf(screen.getByRole('alert'))).toBe("Build didn't start: it would start without skills and Cowork’s tools, "
      + 'and this start didn’t show why. Start again to see the warning.');
  });

  it('names the step that failed', () => {
    render(<LaunchRefusalNote agent="Build" refusal={{ code: 'launch_failed', reason: 'worktree_failed' }} />);
    expect(bodyOf(screen.getByRole('alert'))).toBe("Build didn't start: Cowork couldn't prepare its worktree.");
  });

  it.each([
    [{ code: 'go_unanswered' }, "Cowork's service didn't answer, so Build didn't start."],
    [{ code: 'launch_failed', reason: 'spawn_failed' }, "Build didn't start: Claude Code didn't start."],
  ] as const)('shows a launch refusal as a card titled "didn\'t start", with Retry where the caller has one', async (refusal, body) => {
    const onRetry = vi.fn();
    const view = render(<LaunchRefusalNote agent="Build" refusal={refusal} onRetry={onRetry} />);
    const card = screen.getByRole('alert');
    expect(card.querySelector('.factory-launch-checks__kicker')).toHaveTextContent('Refused');
    expect(card.querySelector('.factory-launch-checks__title')).toHaveTextContent("Build didn't start");
    expect(bodyOf(card)).toBe(body);
    await userEvent.click(within(card).getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledOnce();
    view.rerender(<LaunchRefusalNote agent="Build" refusal={refusal} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each(['not_main_frame', 'launch_running', 'go_unanswered'] as const)('says why a launch with %s started nothing', (code) => {
    render(<LaunchRefusalNote agent="Build" refusal={{ code }} />);
    expect(screen.getByRole('alert').textContent).not.toMatch(/launch\.(checks|refusals|failed)\.|\{\w+\}/);
  });

  it('shows the checks that refused', () => {
    render(<LaunchRefusalNote agent="Build" refusal={{ code: 'checks', checks: [{ code: 'cli_missing', level: 'refusal' }] }} />);
    expect(screen.getByText("Claude Code isn't installed on this computer")).toBeVisible();
  });
});
