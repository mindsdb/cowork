import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { codingApi, type CodingSession, type EngineCommand, type InputReference } from './api';
import { CodeComposer } from './CodeComposer';
import { resetComposerDrafts } from './composerDrafts';
import { resetSkillLibraryCache } from './useSkillLibrary';
import { host } from '../../platform/host';

/* The composer's frame as it is, counting its draws. It draws once for each draw of the composer. */
const { drawn } = vi.hoisted(() => ({ drawn: vi.fn() }));
vi.mock('../components/chat/ComposerFrame', async original => {
  const { ComposerFrame } = await original<typeof import('../components/chat/ComposerFrame')>();
  return { ComposerFrame: (props: ComponentProps<typeof ComposerFrame>) => { drawn(); return <ComposerFrame {...props} />; } };
});


const baseSession: CodingSession = {
  schema_version: 1,
  id: 'task-1',
  title: 'Build the feature',
  engine_id: 'codex',
  engine_adapter_version: '1',
  model: 'fable',
  permission_mode: 'workspace',
  status: 'running',
  source_path: '/work/repo',
  workspace_path: '/work/repo-task',
  workspace_kind: 'git_worktree',
  source_dirty: false,
  event_count: 1,
  created_at: '2026-08-22T10:00:00Z',
  updated_at: '2026-08-22T10:00:00Z',
};

const commands: EngineCommand[] = [
  { name: 'goal', label: 'Start a goal', description: 'Run persistently', argument_hint: '<objective>', action: 'goal' },
  { name: 'status', label: 'Task status', description: 'Show runtime status', action: 'status' },
  { name: 'permissions', label: 'Permissions', description: 'Change task access', action: 'client', client_action: 'controls' },
];

afterEach(() => {
  vi.restoreAllMocks();
  resetSkillLibraryCache();
  resetComposerDrafts();
});

function renderComposer(session: CodingSession = baseSession, history: string[] = [], referenceRequest: { id: number; item: InputReference } | null = null, supportsPlanning = false) {
  const onSend = vi.fn(async () => {});
  const onModeSend = vi.fn(async () => {});
  const onStop = vi.fn(async () => {});
  const onClientCommand = vi.fn();
  const onPermissionChange = vi.fn(async () => {});
  const element = (
    <CodeComposer
      session={session}
      busy={false}
      onSend={onSend}
      onModeSend={onModeSend}
      supportsPlanning={supportsPlanning}
      onStop={onStop}
      commands={commands}
      onClientCommand={onClientCommand}
      onPermissionChange={onPermissionChange}
      history={history}
      referenceRequest={referenceRequest}
    />
  );
  const { unmount, container, rerender } = render(element);
  return { onSend, onModeSend, onClientCommand, onPermissionChange, unmount, container,
    rerenderSession: (next: CodingSession, nextModeSend = onModeSend) => rerender(<CodeComposer {...element.props} session={next} onModeSend={nextModeSend} />),
    rerenderPlanning: (supported: boolean, loading: boolean) => rerender(<CodeComposer {...element.props} supportsPlanning={supported} planningLoading={loading} />),
  };
}


describe("a caller's picks", () => {
  const show = (session: CodingSession, picks?: ReactNode) =>
    <CodeComposer session={session} busy={false} onSend={async () => {}} onStop={async () => {}} commands={commands} onClientCommand={() => {}} picks={picks} />;

  it('sit in the toolbar before Stop and Send, and Code mode, which gives none, keeps its toolbar as it is', () => {
    const { rerender } = render(show(baseSession, <button type="button">Model</button>));
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up instruction' }), { target: { value: 'Next' } });
    const pick = screen.getByRole('button', { name: 'Model' });
    const toolbar = pick.closest('.code-composer__actions')!;
    expect(toolbar).toHaveClass('code-composer__actions--picks');
    for (const name of ['Stop coding agent', 'Queue instruction']) {
      expect(pick.compareDocumentPosition(screen.getByRole('button', { name })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    rerender(show(baseSession));
    expect(toolbar).toHaveClass('code-composer__actions', { exact: true });
    expect(document.querySelector('.code-composer__picks')).toBeNull();
  });

  it('draw again with a new node, and a streamed event draws nothing', () => {
    const picks = <button type="button">Model one</button>;
    const { rerender } = render(show(baseSession, picks));
    drawn.mockClear();
    rerender(show({ ...baseSession, event_count: 2, updated_at: '2026-08-22T10:00:05Z' }, picks));
    expect(drawn).not.toHaveBeenCalled();
    rerender(show({ ...baseSession, event_count: 2 }, <button type="button">Model two</button>));
    expect(screen.getByRole('button', { name: 'Model two' })).toBeVisible();
    expect(drawn).toHaveBeenCalled();
  });
});

describe('CodeComposer', () => {
  it('shares an unsent draft, attachments and mode between two views and clears both on send', async () => {
    const idle = { ...baseSession, status: 'completed' as const };
    const attachment: InputReference = { kind: 'mention', name: 'notes.md', path: '/repo/notes.md' };
    renderComposer(idle, [], { id: 1, item: attachment }, true);
    const other = renderComposer(idle, [], null, true);
    const [first, second] = screen.getAllByRole('textbox', { name: 'Follow-up instruction' });
    fireEvent.change(first, { target: { value: '/plan' } });
    fireEvent.keyDown(first, { key: 'Enter' });
    fireEvent.change(first, { target: { value: 'Compare the notes' } });
    expect(second).toHaveValue('Compare the notes');
    expect(screen.getAllByText('notes.md')).toHaveLength(2);
    fireEvent.change(second, { target: { value: 'Compare the notes today' } });
    expect(first).toHaveValue('Compare the notes today');
    fireEvent.keyDown(second, { key: 'Enter' });
    await waitFor(() => expect(other.onModeSend).toHaveBeenCalledExactlyOnceWith('Compare the notes today', 'plan', [attachment]));
    expect(first).toHaveValue('');
    expect(second).toHaveValue('');
    expect(screen.queryByText('notes.md')).toBeNull();
  });

  it('keeps a Plan draft and attachments while capabilities reload or become unavailable', async () => {
    const user = userEvent.setup();
    const attachment: InputReference = { kind: 'mention', name: 'notes.md', path: '/repo/notes.md' };
    const view = renderComposer({ ...baseSession, status: 'completed' }, [], { id: 1, item: attachment }, true);
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    await user.type(input, '/plan{Enter}Review the design');
    view.rerenderPlanning(false, true);
    expect(screen.getByRole('button', { name: 'Turn plan mode off' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send follow-up' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(view.onSend).not.toHaveBeenCalled();
    expect(view.onModeSend).not.toHaveBeenCalled();
    expect(input).toHaveValue('Review the design');
    expect(screen.getByText('notes.md')).toBeInTheDocument();

    view.rerenderPlanning(false, false);
    expect(screen.getByRole('status')).toHaveTextContent('This task mode is unavailable');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(view.onSend).not.toHaveBeenCalled();
    view.rerenderPlanning(true, false);
    fireEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));
    await waitFor(() => expect(view.onModeSend).toHaveBeenCalledWith('Review the design', 'plan', [attachment]));
  });

  it('requires an explicit choice to leave an unavailable Plan draft', async () => {
    const user = userEvent.setup();
    const view = renderComposer({ ...baseSession, status: 'completed' }, [], null, true);
    await user.type(screen.getByRole('textbox', { name: 'Follow-up instruction' }), '/plan{Enter}Keep the draft');
    view.unmount();
    const restored = renderComposer({ ...baseSession, status: 'completed' });
    expect(screen.getByRole('button', { name: 'Turn plan mode off' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send follow-up' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Turn plan mode off' }));
    await user.click(screen.getByRole('button', { name: 'Send follow-up' }));
    expect(restored.onSend).toHaveBeenCalledWith('Keep the draft', 'turn', []);
  });

  it('uses the latest idle revision callback without losing the draft during a poll', async () => {
    const user = userEvent.setup();
    const idle = { ...baseSession, status: 'completed' as const };
    const view = renderComposer(idle, [], null, true);
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    await user.type(input, '/plan{Enter}Keep the layout');
    const latest = vi.fn(async () => {});
    view.rerenderSession({ ...idle, event_count: 25 }, latest);
    expect(input).toHaveValue('Keep the layout');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(latest).toHaveBeenCalledWith('Keep the layout', 'plan', []));
    expect(view.onModeSend).not.toHaveBeenCalled();
  });

  it('clears a draft mode change if another window starts a turn', async () => {
    const user = userEvent.setup();
    const view = renderComposer({ ...baseSession, status: 'completed' }, [], null, true);
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    await user.type(input, '/plan{Enter}Keep the layout');
    view.rerenderSession(baseSession);
    expect(screen.queryByRole('button', { name: 'Turn plan mode off' })).not.toBeInTheDocument();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(view.onSend).toHaveBeenCalledWith('Keep the layout', 'queue', []));
    expect(view.onModeSend).not.toHaveBeenCalled();
  });

  it('uses /plan as a local toggle, then sends the chosen mode and attachments atomically', async () => {
    const user = userEvent.setup();
    const attachment: InputReference = { kind: 'mention', name: 'notes.md', path: '/repo/notes.md' };
    const { onSend, onModeSend } = renderComposer({ ...baseSession, status: 'completed' }, [], { id: 1, item: attachment }, true);
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    await user.type(input, '/plan');
    await user.keyboard('{Enter}');
    expect(input).toHaveValue('');
    expect(onSend).not.toHaveBeenCalled();
    expect(onModeSend).not.toHaveBeenCalled();
    await user.type(input, 'Plan the change');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(onModeSend).toHaveBeenCalledWith('Plan the change', 'plan', [attachment]));
    expect(onSend).not.toHaveBeenCalled();
  });

  it('retains mode, draft and references if a mode turn fails', async () => {
    const user = userEvent.setup();
    const attachment: InputReference = { kind: 'mention', name: 'notes.md', path: '/repo/notes.md' };
    const { onModeSend } = renderComposer({ ...baseSession, status: 'completed' }, [], { id: 1, item: attachment }, true);
    onModeSend.mockRejectedValue(new Error('Task changed'));
    await user.click(screen.getByRole('button', { name: 'Add to prompt' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Plan mode' }));
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    await user.type(input, 'Plan the change');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(input).toHaveValue('Plan the change'));
    expect(screen.getByRole('button', { name: 'Turn plan mode off' })).toBeInTheDocument();
    expect(screen.getByText('notes.md')).toBeInTheDocument();
  });

  it('preserves an unsent mode choice when returning to a task', async () => {
    const user = userEvent.setup();
    const first = renderComposer({ ...baseSession, status: 'completed' }, [], null, true);
    await user.type(screen.getByRole('textbox', { name: 'Follow-up instruction' }), '/plan{Enter}');
    first.unmount();
    renderComposer({ ...baseSession, status: 'completed' }, [], null, true);
    expect(screen.getByRole('button', { name: 'Turn plan mode off' })).toBeInTheDocument();
  });

  it('keeps Files and folders wired to the file input', async () => {
    const user = userEvent.setup();
    const { container } = renderComposer();
    const input = container.querySelector('input[type=file]') as HTMLInputElement;
    const click = vi.spyOn(input, 'click');
    await user.click(screen.getByRole('button', { name: 'Add to prompt' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Files and folders' }));
    expect(click).toHaveBeenCalledOnce();
  });

  it('returns focus to the text box when the file dialog closes', async () => {
    const user = userEvent.setup();
    const { container } = renderComposer();
    const input = container.querySelector('input[type=file]') as HTMLInputElement;
    const textbox = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    await user.click(screen.getByRole('button', { name: 'Add to prompt' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Files and folders' }));
    fireEvent.change(input, { target: { files: [new File(['x'], 'notes.md', { type: 'text/markdown' })] } });
    expect(textbox).toHaveFocus();

    screen.getByRole('button', { name: 'Add to prompt' }).focus();
    input.dispatchEvent(new Event('cancel'));
    expect(textbox).toHaveFocus();
  });

  it('keeps the text box usable while a follow-up is being sent', async () => {
    const user = userEvent.setup();
    let fail: (error: Error) => void = () => {};
    const onSend = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
    const props = {
      session: baseSession, busy: false, onSend, onStop: vi.fn(async () => {}), commands,
      onClientCommand: vi.fn(), onPermissionChange: vi.fn(async () => {}),
    };
    const { rerender } = render(<CodeComposer {...props} />);
    const textbox = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    await user.type(textbox, 'first{Enter}');
    rerender(<CodeComposer {...props} busy />);
    expect(textbox).toBeEnabled();
    expect(textbox).toHaveFocus();
    await user.keyboard('second');
    expect(textbox).toHaveValue('second');
    await user.keyboard('{Enter}');
    expect(onSend).toHaveBeenCalledOnce();

    // A failed send puts its text back without dropping what was typed since.
    fail(new Error('offline'));
    rerender(<CodeComposer {...props} />);
    await waitFor(() => expect(textbox).toHaveValue('first\nsecond'));
  });

  it('puts searchable MindsHub skills ahead of agent commands', async () => {
    vi.spyOn(codingApi, 'skillLibrary').mockResolvedValue({
      sources: [],
      items: [{ id: 'personal:verify-release', kind: 'skill', name: 'Verify release', description: 'Run the release verification workflow', origin: 'personal', source_name: 'Yours', path: 'verify-release', enabled: true, enabled_project_ids: [] }],
    });
    renderComposer({ ...baseSession, status: 'completed' });
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });

    fireEvent.change(input, { target: { value: '/' } });
    expect(await screen.findByText('$verify-release')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Search skills and commands' })).toBeInTheDocument();
    const options = screen.getAllByRole('option');
    expect(options[0]).toHaveTextContent('$verify-release');
    expect(screen.getByText('MindsHub skills')).toBeInTheDocument();
    expect(screen.getByText('Codex commands')).toBeInTheDocument();

    fireEvent.click(options[0]);
    expect(input).toHaveValue('$verify-release ');
  });

  it('only offers skills resolved for the task project', async () => {
    vi.spyOn(codingApi, 'skillLibrary').mockResolvedValue({
      sources: [],
      items: [
        { id: 'team:minds-release', kind: 'skill', name: 'Minds release', description: 'Release MindsHub', origin: 'team', source_id: 'team', source_name: 'Engineering', path: 'minds-release/SKILL.md', enabled: false, enabled_project_ids: ['minds'] },
        { id: 'personal:shared-review', kind: 'skill', name: 'Shared review', description: 'Review any project', origin: 'personal', source_name: 'Yours', path: 'shared-review', enabled: true, enabled_project_ids: [] },
      ],
    });
    renderComposer({ ...baseSession, status: 'completed', project_id: 'other', project_name: 'Other project' });
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });

    fireEvent.change(input, { target: { value: '/' } });

    await screen.findByText('$shared-review');
    expect(screen.queryByText('$minds-release')).not.toBeInTheDocument();
    expect(screen.getByText('$shared-review')).toBeInTheDocument();
  });

  it('says which skill a project-scoped team skill replaces', async () => {
    const personal = { id: 'personal:review', kind: 'skill' as const, name: 'Review', description: 'Use the personal standard', origin: 'personal' as const, source_name: 'Yours', path: 'review', enabled: true, enabled_project_ids: [] };
    vi.spyOn(codingApi, 'skillLibrary').mockResolvedValue({
      sources: [],
      items: [{ id: 'team:review', kind: 'skill', name: 'Review', description: 'Use the team standard', origin: 'team', source_id: 'team', source_name: 'Engineering', path: 'skills/review/SKILL.md', enabled: true, enabled_project_ids: ['minds'], supersedes: [personal] }],
    });
    renderComposer({ ...baseSession, status: 'completed', project_id: 'minds', project_name: 'MindsHub' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up instruction' }), { target: { value: '/' } });

    expect(await screen.findByText('Engineering · replaces Yours/Review')).toBeInTheDocument();
  });

  it('shows one deterministic command when team and personal skills share a slug', async () => {
    vi.spyOn(codingApi, 'skillLibrary').mockResolvedValue({
      sources: [],
      items: [
        { id: 'team:review', kind: 'skill', name: 'Team review', description: 'Use the team standard', origin: 'team', source_id: 'team', source_name: 'Engineering', path: 'skills/review/SKILL.md', enabled: true, enabled_project_ids: ['minds'] },
        { id: 'personal:review', kind: 'skill', name: 'Review', description: 'Use the personal standard', origin: 'personal', source_name: 'Yours', path: 'review', enabled: true, enabled_project_ids: [] },
      ],
    });
    renderComposer({ ...baseSession, status: 'completed', project_id: 'minds', project_name: 'MindsHub' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up instruction' }), { target: { value: '/' } });

    expect(await screen.findAllByText('$review')).toHaveLength(1);
    expect(screen.getByText('Use the team standard')).toBeInTheDocument();
    expect(screen.queryByText('Use the personal standard')).not.toBeInTheDocument();
  });

  it('supports keyboard slash discovery and preserves a command argument slot', () => {
    const { onSend } = renderComposer({ ...baseSession, status: 'completed' });
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });

    fireEvent.change(input, { target: { value: '/go' } });
    expect(screen.getByRole('option', { name: /Start a goal/ })).toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(input).toHaveValue('/goal ');
    expect(onSend).not.toHaveBeenCalled();
  });

  it('chooses a slash command with Tab, and keeps the cursor when its search is dismissed', async () => {
    renderComposer({ ...baseSession, status: 'completed' });
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });

    fireEvent.change(input, { target: { value: '/go' } });
    fireEvent.keyDown(input, { key: 'Tab' });
    expect(input).toHaveValue('/goal ');

    fireEvent.change(input, { target: { value: '/' } });
    const search = screen.getByRole('textbox', { name: 'Search skills and commands' });
    search.focus();
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(input).toHaveValue('');
    await waitFor(() => expect(input).toHaveFocus());
  });

  it('routes client commands to their native controls', () => {
    const { onClientCommand, onSend } = renderComposer();
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });

    fireEvent.change(input, { target: { value: '/permissions' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onClientCommand).toHaveBeenCalledWith(commands[2]);
    expect(onSend).not.toHaveBeenCalled();
  });

  it('changes task permissions from the composer', async () => {
    const user = userEvent.setup();
    const { onPermissionChange } = renderComposer({ ...baseSession, status: 'completed' });
    const permissionPicker = screen.getByRole('combobox', { name: 'Coding permissions' });

    expect(permissionPicker).toHaveClass('meta-pill', 'code-composer-picker', 'code-permission-picker');

    await user.click(permissionPicker);
    await user.click(screen.getByRole('option', { name: 'Full access' }));

    expect(onPermissionChange).toHaveBeenCalledWith('full_access');
  });

  it('changes task permissions while a turn is active and shows the choice waiting for the next one', async () => {
    const user = userEvent.setup();
    const { onPermissionChange, rerenderSession } = renderComposer();
    const permissionPicker = screen.getByRole('combobox', { name: 'Coding permissions' });

    await user.click(permissionPicker);
    await user.click(screen.getByRole('option', { name: 'Full access' }));
    expect(onPermissionChange).toHaveBeenCalledWith('full_access');

    rerenderSession({ ...baseSession, next_permission_mode: 'full_access' });
    expect(permissionPicker).toHaveTextContent('Full access');
    expect(screen.getByText('This turn: Approve for me · Next turn: Full access')).toBeInTheDocument();

    rerenderSession({ ...baseSession, permission_mode: 'full_access', next_permission_mode: 'supervised' });
    expect(screen.getByText('This turn: Full access · Next turn: Ask for approval')).toBeInTheDocument();
    rerenderSession({ ...baseSession, permission_mode: 'supervised' });
    expect(screen.queryByText(/Next turn:/)).not.toBeInTheDocument();
  });

  it('locks task permissions while a turn is active on another computer', async () => {
    const user = userEvent.setup();
    const remote = { ...baseSession, computer_is_local: false };
    const { rerenderSession } = renderComposer(remote);
    const permissionPicker = screen.getByRole('combobox', { name: 'Coding permissions' });

    expect(permissionPicker).toBeDisabled();
    // A disabled trigger takes no hover, so the reason hangs off its wrapper.
    await user.hover(permissionPicker.parentElement!);
    expect(await screen.findByText('Permissions can be changed after the current turn finishes')).toBeInTheDocument();
    await user.unhover(permissionPicker.parentElement!);

    rerenderSession({ ...remote, status: 'awaiting_approval' });
    expect(screen.getByRole('combobox', { name: 'Coding permissions' })).toBeDisabled();

    rerenderSession({ ...remote, status: 'completed' });
    expect(screen.getByRole('combobox', { name: 'Coding permissions' })).toBeEnabled();
    expect(screen.queryByText('Permissions can be changed after the current turn finishes')).not.toBeInTheDocument();
  });

  it('restores an immediate slash command when submission fails', async () => {
    const onSend = vi.fn(async () => { throw new Error('temporarily unavailable'); });
    render(
      <CodeComposer
        session={{ ...baseSession, status: 'completed' }}
        busy={false}
        onSend={onSend}
        onStop={vi.fn(async () => {})}
        commands={commands}
        onClientCommand={vi.fn()}
        onPermissionChange={vi.fn(async () => {})}
      />,
    );
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });

    fireEvent.change(input, { target: { value: '/status' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(input).toHaveValue('/status'));
    expect(onSend).toHaveBeenCalledWith('/status', 'turn', []);
  });

  it('keeps text typed while a slash command is pending when the command fails', async () => {
    let fail: (error: Error) => void = () => {};
    const onSend = vi.fn(() => new Promise<void>((_, reject) => { fail = reject; }));
    const props = {
      session: { ...baseSession, status: 'completed' as const }, busy: false, onSend, onStop: vi.fn(async () => {}), commands,
      onClientCommand: vi.fn(), onPermissionChange: vi.fn(async () => {}),
    };
    const { rerender } = render(<CodeComposer {...props} />);
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });

    fireEvent.change(input, { target: { value: '/status' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith('/status', 'turn', []);
    rerender(<CodeComposer {...props} busy />);
    fireEvent.change(input, { target: { value: 'keep this draft' } });

    fail(new Error('temporarily unavailable'));
    rerender(<CodeComposer {...props} />);
    await waitFor(() => expect(input).toHaveValue('/status\nkeep this draft'));
  });

  it('queues messages by default while the agent is working', async () => {
    const { onSend } = renderComposer();
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up instruction' }), {
      target: { value: 'Run the integration suite after this refactor' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Queue instruction' }));

    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Run the integration suite after this refactor', 'queue', []));
    expect(screen.queryByText('Queue next')).not.toBeInTheDocument();
  });

  it('keeps Stop available while a follow-up is being composed', () => {
    renderComposer();
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });

    expect(screen.getByRole('button', { name: 'Stop coding agent' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Queue instruction' })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'Check the Windows build next' } });
    expect(screen.getByRole('button', { name: 'Stop coding agent' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Queue instruction' })).toBeInTheDocument();

    fireEvent.change(input, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Stop coding agent' })).toBeInTheDocument();
  });

  it('lets the user explicitly steer the current turn', async () => {
    const user = userEvent.setup();
    const { onSend } = renderComposer();
    await user.type(screen.getByRole('textbox', { name: 'Follow-up instruction' }), 'Keep the UI compact');
    await user.click(screen.getByRole('combobox', { name: 'Instruction delivery' }));
    await user.click(screen.getByRole('option', { name: 'Steer' }));
    expect(screen.getByRole('button', { name: 'Steer current turn' })).toHaveTextContent('Steer');
    expect(screen.queryByText(/Guide now|Guide the active turn/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Steer current turn' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Keep the UI compact', 'steer', []));
  });

  it('queues follow-ups during a question instead of treating them as an answer', async () => {
    const { onSend } = renderComposer({ ...baseSession, status: 'awaiting_approval', pending_question: { id: 'question-1', questions: [] } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up instruction' }), { target: { value: 'Add a README afterwards' } });
    expect(screen.getByRole('combobox', { name: 'Instruction delivery' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Queue instruction' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Add a README afterwards', 'queue', []));
    expect(screen.getByRole('button', { name: 'Stop coding agent' })).toBeEnabled();
  });

  it.each(['approval', 'question'] as const)('queues a new follow-up during a pending %s', async kind => {
    const pending = kind === 'approval'
      ? { pending_approval: { id: 'a1', kind: 'command', title: 'Run tests', detail: 'npm test', risk: '', scope: '', allow_session: false, session_rule: null, session_warning: null } }
      : { pending_question: { id: 'q1', questions: [] } };
    const view = renderComposer({ ...baseSession, status: 'awaiting_approval', ...pending });
    expect(screen.getByRole('button', { name: 'Stop coding agent' })).toBeEnabled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up instruction' }), { target: { value: 'Then document it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Queue instruction' }));
    await waitFor(() => expect(view.onSend).toHaveBeenCalledWith('Then document it', 'queue', []));
  });

  it('resolves @ mentions to native workspace file references', async () => {
    vi.spyOn(codingApi, 'workspaceFiles').mockResolvedValue({
      items: [{ name: 'src/feature.ts', path: '/work/repo-task/src/feature.ts', kind: 'mention' }],
    });
    const { onSend } = renderComposer({ ...baseSession, status: 'completed' });
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });

    fireEvent.change(input, { target: { value: 'Update @feat' } });
    const option = await screen.findByRole('option', { name: /src\/feature\.ts/ });
    fireEvent.click(option);
    expect(input).toHaveValue('Update @src/feature.ts ');
    fireEvent.change(input, { target: { value: 'Update @src/feature.ts safely' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(onSend).toHaveBeenCalledWith(
      'Update @src/feature.ts safely',
      'turn',
      [{ name: 'src/feature.ts', path: '/work/repo-task/src/feature.ts', kind: 'mention' }],
    ));
  });

  it('recalls persisted prompt history without losing the current draft', () => {
    renderComposer(
      { ...baseSession, status: 'completed' },
      ['Most recent request', 'Earlier request'],
    );
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    fireEvent.change(input, { target: { value: 'Current draft' } });

    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input).toHaveValue('Most recent request');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(input).toHaveValue('Earlier request');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(input).toHaveValue('Current draft');
  });

  it('attaches an image pasted into the follow-up composer', async () => {
    vi.spyOn(host, 'getPathForFile').mockReturnValue('/tmp/screenshot.png');
    const { onSend } = renderComposer({ ...baseSession, status: 'completed' });
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    const image = new File(['image'], 'screenshot.png', { type: 'image/png' });

    fireEvent.paste(input, { clipboardData: { files: [image] } });
    expect(screen.getByText('screenshot.png')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'Match this design' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => expect(onSend).toHaveBeenCalledWith(
      'Match this design',
      'turn',
      [{ name: 'screenshot.png', path: '/tmp/screenshot.png', kind: 'local_image' }],
    ));
  });
});


describe('CodeComposer drafts', () => {
  const completed: CodingSession = { ...baseSession, status: 'completed' };
  const attachment: InputReference = { kind: 'mention', name: 'notes.md', path: '/work/repo/notes.md' };

  it('restores the unsent draft and attachments when the user returns to the task', () => {
    const first = renderComposer(completed, [], { id: 1, item: attachment });
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up instruction' }), { target: { value: 'half-written instruction' } });
    expect(screen.getByText('notes.md')).toBeInTheDocument();
    first.unmount();

    const other = renderComposer({ ...completed, id: 'task-2' });
    expect(screen.getByRole('textbox', { name: 'Follow-up instruction' })).toHaveValue('');
    expect(screen.queryByText('notes.md')).not.toBeInTheDocument();
    other.unmount();

    renderComposer(completed);
    expect(screen.getByRole('textbox', { name: 'Follow-up instruction' })).toHaveValue('half-written instruction');
    expect(screen.getByText('notes.md')).toBeInTheDocument();
  });

  it('keeps the unsent text and attachments across a reload', async () => {
    const first = renderComposer(completed, [], { id: 1, item: attachment });
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up instruction' }), { target: { value: 'survive a reload' } });
    first.unmount();
    window.dispatchEvent(new Event('pagehide'));

    // A reload starts with fresh module state and only localStorage left.
    vi.resetModules();
    const { CodeComposer: Reloaded } = await import('./CodeComposer');
    render(<Reloaded session={completed} busy={false} onSend={vi.fn(async () => {})} onStop={vi.fn(async () => {})}
      commands={commands} onClientCommand={vi.fn()} onPermissionChange={vi.fn(async () => {})} />);
    expect(screen.getByRole('textbox', { name: 'Follow-up instruction' })).toHaveValue('survive a reload');
    expect(screen.getByText('notes.md')).toBeInTheDocument();
  });

  it('forgets the draft once it has been sent', async () => {
    const first = renderComposer(completed);
    fireEvent.change(screen.getByRole('textbox', { name: 'Follow-up instruction' }), { target: { value: 'ship it' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send follow-up' }));
    await waitFor(() => expect(first.onSend).toHaveBeenCalledOnce());
    first.unmount();

    renderComposer(completed);
    expect(screen.getByRole('textbox', { name: 'Follow-up instruction' })).toHaveValue('');
  });

  it.each(['failed', 'interrupted'] as const)('blocks follow-ups when local workspace preparation ends as %s', (status) => {
    const view = renderComposer({ ...baseSession, status, run_status: status, workspace_path: '' });
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    expect(input).toBeDisabled();
    expect(input).toHaveAttribute('placeholder', 'Start a new task to continue');
    expect(screen.getByRole('button', { name: 'Send follow-up' })).toBeDisabled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(view.onSend).not.toHaveBeenCalled();
  });

  it.each(['failed', 'interrupted'] as const)('keeps the reopen instruction when a task with a workspace is %s', (status) => {
    renderComposer({ ...baseSession, status, run_status: status });
    const input = screen.getByRole('textbox', { name: 'Follow-up instruction' });
    expect(input).toBeEnabled();
    expect(input).toHaveAttribute('placeholder', 'Reopen the task, then say how to continue…');
  });
});

describe('CodeComposer prompt height', () => {
  it('grows with a long prompt, like the chat composer', () => {
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
      configurable: true,
      get(this: HTMLTextAreaElement) { return this.value.split('\n').length * 20; },
    });
    try {
      renderComposer();
      const box = screen.getByRole('textbox', { name: /message|prompt|follow/i }) as HTMLTextAreaElement;
      fireEvent.change(box, { target: { value: 'one\ntwo\nthree\nfour\nfive\nsix' } });
      expect(box.style.height).toBe('120px');
    } finally {
      delete (HTMLTextAreaElement.prototype as { scrollHeight?: number }).scrollHeight;
    }
  });
});
