import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { CodingSession } from './api';
import { ReviewPanel } from './ReviewPanel';


const directSession: CodingSession = {
  schema_version: 1,
  id: 'direct-task',
  title: 'Update a plain folder',
  engine_id: 'codex',
  engine_adapter_version: '1',
  model: 'fable',
  permission_mode: 'supervised',
  status: 'completed',
  source_path: 'C:\\work\\plain-folder',
  workspace_path: 'C:\\work\\plain-folder',
  workspace_kind: 'direct_folder',
  source_dirty: false,
  event_count: 0,
  created_at: '2026-08-21T09:00:00Z',
  updated_at: '2026-08-21T09:05:00Z',
};

const projectSession: CodingSession = {
  ...directSession,
  id: 'project-task',
  project_id: 'project-1',
  project_name: 'Project Atlas',
  workspace_kind: 'git_worktree',
  source_path: '/source/frontend',
  workspace_path: '/tasks/project-task/frontend',
  workspaces: [{
    folder_id: 'frontend',
    folder_name: 'frontend',
    source_path: '/source/frontend',
    workspace_path: '/tasks/project-task/frontend',
    workspace_kind: 'git_worktree',
    source_dirty: false,
    base_revision: 'abc123',
    base_branch: 'staging',
    task_branch: 'cowork/project/project-task',
  }],
};


describe('ReviewPanel', () => {
  it('does not claim a direct folder is unchanged when no Git baseline exists', () => {
    render(
      <ReviewPanel
        open
        session={directSession}
        git={null}
        files={[]}
        busy={false}
        error=""
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByText('Change tracking unavailable')).toBeInTheDocument();
    expect(screen.getByText('Open the folder to review changes')).toBeInTheDocument();
    expect(screen.queryByText('Working tree unchanged')).toBeNull();
  });

  it('explains when a project has no validation commands instead of silently doing nothing', async () => {
    render(
      <ReviewPanel
        open
        session={projectSession}
        git={null}
        files={[]}
        busy={false}
        error=""
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={vi.fn(async () => {})}
        onValidate={vi.fn(async () => [])}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Deliver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run checks' }));

    await waitFor(() => expect(screen.getByText(/This task has no project checks/)).toBeInTheDocument());
    // Commands are copied into a task when it starts, so the guidance must not
    // promise that editing Project settings fixes this task or its forks.
    expect(screen.getByText(/Tasks started from this project use the commands saved in Project settings/)).toBeInTheDocument();
  });

  it('lets an older task adopt the project commands and runs the checks right after', async () => {
    // Regression (ENG-2895): the empty state used to send users to Project
    // settings, which never reaches an existing task. The recovery has to be
    // an action on this task that leaves it with runnable checks.
    let adopted = false;
    const onValidate = vi.fn(async () => (adopted
      ? [{ command_id: 'late-check', label: 'Late check', folder_id: 'frontend', phase: 'validate' as const, return_code: 0, output: 'ok' }]
      : []));
    const onAdoptProjectCommands = vi.fn(async () => {
      adopted = true;
      return { validate_count: 1, run_count: 0 };
    });
    render(
      <ReviewPanel
        open
        session={projectSession}
        git={null}
        files={[]}
        busy={false}
        error=""
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={vi.fn(async () => {})}
        onValidate={onValidate}
        onAdoptProjectCommands={onAdoptProjectCommands}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Deliver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run checks' }));
    const adopt = await screen.findByRole('button', { name: 'Use latest project commands' });
    fireEvent.click(adopt);

    await waitFor(() => expect(screen.getByText('1 project check passed.')).toBeInTheDocument());
    expect(onAdoptProjectCommands).toHaveBeenCalledTimes(1);
    expect(onValidate).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Use latest project commands' })).toBeNull();
  });

  it('says when Project settings still hold no checks for this task after adopting them', async () => {
    const onAdoptProjectCommands = vi.fn(async () => ({ validate_count: 0, run_count: 0 }));
    render(
      <ReviewPanel
        open
        session={projectSession}
        git={null}
        files={[]}
        busy={false}
        error=""
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={vi.fn(async () => {})}
        onValidate={vi.fn(async () => [])}
        onAdoptProjectCommands={onAdoptProjectCommands}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Deliver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run checks' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Use latest project commands' }));

    await waitFor(() => expect(screen.getByText(/Project settings have no commands for this task's folders yet/)).toBeInTheDocument());
    // The offer stays, so the user can add commands and come straight back.
    expect(screen.getByRole('button', { name: 'Use latest project commands' })).toBeInTheDocument();
  });

  it('dismisses the confirmation when a new review replaces the displayed version', async () => {
    const onApply = vi.fn(async () => {});
    const panel = (version: string) => <ReviewPanel open session={projectSession} git={null}
      files={[{ folder_id: 'frontend', path: 'a.bin', status: 'M', review_version: version,
        additions: 0, deletions: 0, patch: 'Binary file', binary: true }]}
      busy={false} error="" onClose={vi.fn()} onBranch={vi.fn()} onCommit={vi.fn()} onApply={onApply} />;
    const view = render(panel('before'));
    fireEvent.click(screen.getByRole('tab', { name: 'Deliver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply locally' }));
    expect(await screen.findByRole('button', { name: 'Apply changes' })).toBeInTheDocument();
    view.rerender(panel('after'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Apply changes' })).toBeNull());
    expect(onApply).not.toHaveBeenCalled();
  });

  it('acknowledges an applied diff and prevents an accidental duplicate handoff', async () => {
    const onApply = vi.fn(async () => {});
    render(
      <ReviewPanel
        open
        session={projectSession}
        git={null}
        files={[{
          folder_id: 'frontend',
          folder_name: 'frontend',
          review_version: 'reviewed',
          path: 'release.json',
          status: 'M',
          additions: 1,
          deletions: 1,
          patch: '+"verified": true\n',
          binary: false,
        }]}
        busy={false}
        error=""
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={onApply}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Deliver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply locally' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply changes' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Applied' })).toBeDisabled());
    expect(onApply).toHaveBeenCalledWith({ frontend: 'reviewed' });
    expect(screen.getByText(/reviewed changes were applied/)).toBeInTheDocument();
  });

  it.each([
    {
      reason: new Error('Handoff stopped before changing the source; these files changed outside the task: qa-scope.txt'),
      message: 'Handoff stopped before changing the source; these files changed outside the task: qa-scope.txt',
    },
    { reason: null, message: 'Could not apply changes. Please try again.' },
  ])('shows apply failures inside the dialog and clears them on reopen and retry: $message', async ({ reason, message }) => {
    const user = userEvent.setup();
    let finishApply: (() => void) | undefined;
    const onApply = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(reason)
      .mockRejectedValueOnce(reason)
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finishApply = resolve; }));
    render(
      <ReviewPanel
        open
        session={projectSession}
        git={null}
        files={[{
          path: 'qa-scope.txt', status: 'M', additions: 1, deletions: 1,
          patch: '+AGENT_QA_EDIT\n', binary: false,
        }]}
        busy={false}
        error="An unrelated review error"
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={onApply}
      />,
    );

    await user.click(screen.getByRole('tab', { name: 'Deliver' }));
    await user.click(screen.getByRole('button', { name: 'Apply locally' }));
    let dialog = await screen.findByRole('dialog', { name: 'Apply changes to the source folder?' });
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    within(dialog).getByRole('button', { name: 'Apply changes' }).focus();
    await user.keyboard(' ');

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message);
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(within(dialog).getByRole('button', { name: 'Apply changes' })).toBeEnabled();
    expect(onApply).toHaveBeenCalledTimes(1);

    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'Apply locally' }));
    dialog = await screen.findByRole('dialog', { name: 'Apply changes to the source folder?' });
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Apply changes' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(message);

    await user.click(within(dialog).getByRole('button', { name: 'Apply changes' }));
    expect(onApply).toHaveBeenCalledTimes(3);
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    finishApply!();

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Applied' })).toBeDisabled();
  });

  it('offers agent-assisted recovery after a handoff conflict', async () => {
    const onResolveConflicts = vi.fn(async () => {});
    render(
      <ReviewPanel
        open
        session={projectSession}
        git={null}
        files={[]}
        busy={false}
        error="Handoff stopped before changing the source: patch conflict"
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={vi.fn(async () => {})}
        onResolveConflicts={onResolveConflicts}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Deliver' }));
    fireEvent.click(screen.getByRole('button', { name: 'Resolve with agent' }));

    expect(onResolveConflicts).toHaveBeenCalledOnce();
  });

  it('stages an individual file without applying unrelated changes', async () => {
    const onFileAction = vi.fn(async () => {});
    render(
      <ReviewPanel
        open
        session={projectSession}
        git={null}
        files={[{
          folder_id: 'frontend', folder_name: 'frontend', path: 'src/cart.ts', status: ' M',
          additions: 1, deletions: 1, patch: '@@ -10,1 +10,1 @@\n-old\n+new', binary: false,
          staged: false, unstaged: true,
        }]}
        busy={false}
        error=""
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={vi.fn(async () => {})}
        onFileAction={onFileAction}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Stage' }));

    await waitFor(() => expect(onFileAction).toHaveBeenCalledWith(
      expect.objectContaining({ path: 'src/cart.ts' }),
      'stage',
    ));
  });

  it('sends an exact selected line range to Codex', async () => {
    const user = userEvent.setup();
    const onAgentAction = vi.fn(async () => {});
    render(
      <ReviewPanel
        open
        session={projectSession}
        git={null}
        files={[{
          folder_id: 'frontend', folder_name: 'frontend', path: 'src/cart.ts', status: 'M',
          additions: 2, deletions: 0,
          patch: '@@ -10,1 +10,2 @@\n context\n+const first = true;\n+const second = true;',
          binary: false, staged: false, unstaged: true,
        }]}
        busy={false}
        error=""
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={vi.fn(async () => {})}
        onAgentAction={onAgentAction}
      />,
    );

    const lineEleven = screen.getByRole('button', { name: 'Select 11' });
    const lineTwelve = screen.getByRole('button', { name: 'Select 12' });
    await user.click(lineEleven);
    fireEvent.click(lineTwelve, { shiftKey: true });
    await user.click(screen.getByRole('button', { name: 'Ask Codex' }));
    await user.type(screen.getByRole('textbox', { name: 'Review note for src/cart.ts' }), 'Keep this branch-free.');
    await user.click(screen.getByRole('button', { name: 'Send to Codex' }));

    await waitFor(() => expect(onAgentAction).toHaveBeenCalledWith(expect.stringMatching(
      /frontend\/src\/cart\.ts at lines 11–12[\s\S]*Keep this branch-free/,
    )));
  });

  it('publishes an explicitly selected progress update to linked work', async () => {
    const user = userEvent.setup();
    const onPublish = vi.fn(async () => {});
    const linkedSession: CodingSession = {
      ...projectSession,
      source_contexts: [{
        provider: 'github',
        kind: 'issue',
        url: 'https://github.com/mindsdb/cowork/issues/42',
        title: 'Issue 42',
        external_id: 'mindsdb/cowork#42',
        body: '',
      }],
    };
    render(
      <ReviewPanel
        open
        session={linkedSession}
        git={null}
        files={[]}
        busy={false}
        error=""
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={vi.fn(async () => {})}
        onPublish={onPublish}
      />,
    );

    await user.click(screen.getByRole('tab', { name: 'Deliver' }));
    await user.click(screen.getByRole('button', { name: 'Post update' }));
    await user.type(screen.getByPlaceholderText('Write an update for mindsdb/cowork#42…'), 'Tests are running.');
    await user.click(screen.getByRole('combobox', { name: 'Update type' }));
    await user.click(screen.getByRole('option', { name: 'Progress' }));
    await user.click(screen.getByRole('button', { name: 'Post to GitHub' }));

    await waitFor(() => expect(onPublish).toHaveBeenCalledWith(
      linkedSession.source_contexts![0],
      'Tests are running.',
      'progress',
    ));
  });

  it('keeps a durable, destination-specific receipt after an external update', async () => {
    const linkedSession: CodingSession = {
      ...projectSession,
      source_contexts: [{
        provider: 'linear', kind: 'issue', url: 'https://linear.app/mindsdb/issue/ENG-421',
        title: 'Checkout recovery', external_id: 'ENG-421', body: '',
      }],
      deliveries: [{
        provider: 'linear', action: 'result', target_url: 'https://linear.app/mindsdb/issue/ENG-421',
        status: 'published', external_url: 'https://linear.app/mindsdb/issue/ENG-421#comment-1',
        detail: 'Published with Linear work', created_at: '2026-08-24T10:30:00Z',
      }],
    };
    render(
      <ReviewPanel
        open
        session={linkedSession}
        git={null}
        files={[]}
        busy={false}
        error=""
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={vi.fn(async () => {})}
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: 'Deliver' }));
    expect(screen.getByText('Posted')).toBeInTheDocument();
    expect(screen.getByText(/Published with Linear work/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Post another' })).toBeInTheDocument();
  });

  it('completes linked work only after the final update and explicit confirmation', async () => {
    const user = userEvent.setup();
    const onCompleteSource = vi.fn(async () => {});
    const context = {
      provider: 'linear' as const, kind: 'issue' as const, url: 'https://linear.app/mindsdb/issue/ENG-421',
      title: 'Checkout recovery', external_id: 'ENG-421', body: '',
    };
    const linkedSession: CodingSession = {
      ...projectSession,
      source_contexts: [context],
      deliveries: [{
        provider: 'linear', action: 'result', target_url: context.url, status: 'published',
        external_url: `${context.url}#comment-1`, detail: 'Final result posted', created_at: '2026-08-24T10:30:00Z',
      }],
    };
    render(
      <ReviewPanel
        open
        session={linkedSession}
        git={null}
        files={[]}
        busy={false}
        error=""
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={vi.fn(async () => {})}
        onCompleteSource={onCompleteSource}
      />,
    );

    await user.click(screen.getByRole('tab', { name: 'Deliver' }));
    await user.click(screen.getByRole('button', { name: 'Complete issue' }));
    await user.click(screen.getAllByRole('button', { name: 'Complete issue' }).at(-1)!);

    await waitFor(() => expect(onCompleteSource).toHaveBeenCalledWith(context));
  });

  it('asks for a Git identity on Deliver when a commit stopped for lack of one', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(async () => {});
    render(
      <ReviewPanel
        open
        session={directSession}
        git={null}
        files={[]}
        busy={false}
        error=""
        onClose={vi.fn()}
        onBranch={vi.fn(async () => {})}
        onCommit={vi.fn(async () => {})}
        onApply={vi.fn(async () => {})}
        gitIdentitySetup={{ name: 'Ian Unsworth', email: 'ian@example.com', onSubmit }}
      />,
    );

    await user.click(screen.getByRole('tab', { name: 'Deliver' }));
    expect(screen.getByRole('region', { name: 'Git needs to know who you are' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save and commit' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('Ian Unsworth', 'ian@example.com'));
  });

});
