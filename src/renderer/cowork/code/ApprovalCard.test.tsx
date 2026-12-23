import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { ApprovalCard } from './ApprovalCard';


const approval = {
  id: 'approval-1',
  kind: 'command',
  title: 'Run command',
  detail: 'npm test',
  cwd: 'C:\\work\\repo',
  risk: 'This command may modify files.',
  scope: 'This task only',
  allow_session: true,
  session_rule: 'npm test',
  session_warning: null,
};


describe('ApprovalCard', () => {
  it('keeps deny, one-time approval, and narrow session approval distinct', () => {
    const onDecision = vi.fn();
    render(<ApprovalCard approval={approval} busy={false} onDecision={onDecision} />);
    screen.getByRole('button', { name: 'Deny' }).click();
    screen.getByRole('button', { name: 'Allow once' }).click();
    screen.getByRole('button', { name: 'Always allow' }).click();
    expect(onDecision.mock.calls.map((call) => call[0])).toEqual(['deny', 'approve_once', 'approve_session']);
    expect(screen.getByText('C:\\work\\repo')).toBeInTheDocument();
    expect(screen.getByText('Terminal')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Run this command?' })).toBeInTheDocument();
  });

  it("lists a file change's files and the folder it asks to write under", () => {
    render(<ApprovalCard
      approval={{ ...approval, kind: 'file_change', detail: 'Edit the docs', allow_session: false, session_rule: null,
        grant: { paths: [], network: false, write_root: '/w/docs', other: null, files: [
          { path: '/w/docs/new.md', kind: 'add' }, { path: '/w/docs/old.md', kind: 'delete' },
        ] } }}
      busy={false}
      onDecision={vi.fn()}
    />);
    expect(screen.getByText('Allow writes these files:')).toBeInTheDocument();
    expect(screen.getByText('/w/docs/new.md').closest('li')).toHaveTextContent('Create /w/docs/new.md');
    expect(screen.getByText('/w/docs/old.md').closest('li')).toHaveTextContent('Delete /w/docs/old.md');
    expect(screen.getByText('/w/docs').closest('p')).toHaveTextContent(
      'Codex also asks to write anywhere in this folder for the rest of the task: /w/docs',
    );
    expect(screen.queryByText('Codex didn’t name the files it wants to change.')).toBeNull();
  });

  /* Codex sends a patch's files only on the thread's first run, so a file
     change on a resumed thread, as after a plan's approval, names none. */
  it.each([
    ['no grant', null],
    ['a folder alone', { paths: [], network: false, write_root: '/w/docs', other: null, files: [] }],
  ])('says Codex named no files on a file change with %s', (_case, grant) => {
    render(<ApprovalCard
      approval={{ ...approval, kind: 'file_change', detail: 'Edit the docs', allow_session: false, session_rule: null, grant }}
      busy={false}
      onDecision={vi.fn()}
    />);
    expect(screen.getByText('Codex didn’t name the files it wants to change.')).toBeInTheDocument();
    expect(screen.queryByText('Allow writes these files:')).toBeNull();
  });

  it('asks about a site by name and offers it for the turn or the task', () => {
    const onDecision = vi.fn();
    render(<ApprovalCard
      approval={{ ...approval, kind: 'site', title: 'Connect to a site', detail: 'A command wants to connect to example.net.',
        cwd: null, session_rule: 'example.net' }}
      busy={false}
      onDecision={onDecision}
    />);
    expect(screen.getByRole('heading', { name: 'Connect to this site?' })).toBeInTheDocument();
    expect(screen.getByText('example.net')).toBeInTheDocument();
    expect(screen.queryByText(/every command that starts with/)).not.toBeInTheDocument();
    screen.getByRole('button', { name: 'Allow once' }).click();
    screen.getByRole('button', { name: 'Allow for this task' }).click();
    expect(onDecision.mock.calls.map((call) => call[0])).toEqual(['approve_once', 'approve_session']);
  });

  it('describes the access requested by a command without promising a grant', () => {
    render(<ApprovalCard
      approval={{ ...approval, allow_session: false, session_rule: null,
        grant: { network: true, write_root: null, other: null, files: [], paths: [] } }}
      busy={false}
      onDecision={vi.fn()}
    />);
    expect(screen.getByText('This command requests the following access:')).toBeInTheDocument();
    expect(screen.getByText('Network access')).toBeInTheDocument();
    expect(screen.queryByText('Allow gives the agent this access for this turn:')).not.toBeInTheDocument();
  });

  it('lists the network and each path an access request grants, and shows the rest as Codex sent it', () => {
    render(<ApprovalCard
      approval={{ ...approval, kind: 'network_or_permission', detail: 'Run the suite', allow_session: false, session_rule: null,
        grant: { network: true, write_root: null, other: '{"macos": {"automation": true}}', files: [], paths: [
          { path: '/etc/hosts', access: 'read' }, { path: '/w/out', access: 'write' }, { path: '/w/**/*.env', access: 'deny' },
        ] } }}
      busy={false}
      onDecision={vi.fn()}
    />);
    expect(screen.getByText('Allow gives the agent this access for this turn:')).toBeInTheDocument();
    expect(screen.getByText('Network access')).toBeInTheDocument();
    expect(screen.getByText('/etc/hosts').closest('li')).toHaveTextContent('Read /etc/hosts');
    expect(screen.getByText('/w/out').closest('li')).toHaveTextContent('Write /w/out');
    expect(screen.getByText('/w/**/*.env').closest('li')).toHaveTextContent('No access /w/**/*.env');
    expect(screen.getByText('It also grants this, as Codex sent it:')).toBeInTheDocument();
    expect(screen.getByText('{"macos": {"automation": true}}')).toBeInTheDocument();
  });

  it('shows no grant for a command, whose card shows the command itself', () => {
    render(<ApprovalCard approval={approval} busy={false} onDecision={vi.fn()} />);
    expect(screen.queryByText('Allow writes these files:')).toBeNull();
    expect(screen.queryByText('Codex didn’t name the files it wants to change.')).toBeNull();
    expect(screen.queryByText('Allow gives the agent this access for this turn:')).toBeNull();
  });

  it('does not offer a session-wide decision without an engine policy amendment', () => {
    render(<ApprovalCard approval={{ ...approval, allow_session: false, session_rule: null }} busy={false} onDecision={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
  });

  it('names the words Always allow keeps before the click', () => {
    render(<ApprovalCard approval={approval} busy={false} onDecision={vi.fn()} />);
    expect(screen.getByText(/Always allow allows every command that starts with:/)).toHaveTextContent(/with: npm test$/);
    expect(screen.getByText('npm test', { selector: 'code' })).toBeInTheDocument();
  });

  it('asks a second click to always allow an interpreter, and says why', () => {
    const onDecision = vi.fn();
    render(<ApprovalCard approval={{ ...approval, detail: 'python -m pytest', session_rule: 'python -m pytest', session_warning: 'any_code' }}
      busy={false} onDecision={onDecision} />);
    const always = screen.getByRole('button', { name: 'Always allow' });
    expect(always).toHaveAccessibleDescription('This lets the agent run any code, not only this command.');
    fireEvent.click(always);
    expect(onDecision).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Always allow · Click again to allow' }));
    expect(onDecision).toHaveBeenCalledExactlyOnceWith('approve_session');
  });

  it('offers no Always allow when the server allows one but sends no rule to show', () => {
    render(<ApprovalCard approval={{ ...approval, allow_session: true, session_rule: null }} busy={false} onDecision={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
    expect(screen.queryByText(/Always allow allows every command/)).toBeNull();
  });

  it('starts a new approval unarmed after the one before it was armed', () => {
    const onDecision = vi.fn();
    const python = { ...approval, detail: 'python -m pytest', session_rule: 'python -m pytest', session_warning: 'any_code' as const };
    const { rerender } = render(<ApprovalCard approval={python} busy={false} onDecision={onDecision} />);
    fireEvent.click(screen.getByRole('button', { name: 'Always allow' }));
    expect(screen.getByRole('button', { name: 'Always allow · Click again to allow' })).toBeInTheDocument();
    rerender(<ApprovalCard approval={{ ...python, id: 'approval-2' }} busy={false} onDecision={onDecision} />);
    fireEvent.click(screen.getByRole('button', { name: 'Always allow' }));
    expect(onDecision).not.toHaveBeenCalled();
  });

  it('takes focus when it appears so Enter allows once and Escape denies', () => {
    const onDecision = vi.fn();
    render(<ApprovalCard approval={approval} busy={false} onDecision={onDecision} />);
    const tray = screen.getByRole('region', { name: 'Approval required' });
    expect(tray).toHaveFocus();

    fireEvent.keyDown(tray, { key: 'Enter' });
    fireEvent.keyDown(tray, { key: 'Escape' });
    fireEvent.keyDown(tray, { key: 'Enter', metaKey: true });
    expect(onDecision.mock.calls.map((call) => call[0])).toEqual(['approve_once', 'deny']);
  });

  it('leaves focus with a draft being typed, so its Enter never becomes a decision', () => {
    const draft = document.createElement('textarea');
    document.body.append(draft);
    draft.focus();
    const onDecision = vi.fn();
    render(<ApprovalCard approval={approval} busy={false} onDecision={onDecision} />);

    expect(draft).toHaveFocus();
    fireEvent.keyDown(draft, { key: 'Enter' });
    expect(onDecision).not.toHaveBeenCalled();
    draft.remove();
  });

  it('ignores the shortcuts while a decision is being saved', () => {
    const onDecision = vi.fn();
    render(<ApprovalCard approval={approval} busy onDecision={onDecision} />);
    fireEvent.keyDown(screen.getByRole('region', { name: 'Approval required' }), { key: 'Enter' });
    expect(onDecision).not.toHaveBeenCalled();
  });

  it('disables every decision while an approval is being saved', () => {
    const onDecision = vi.fn();
    render(<ApprovalCard approval={approval} busy onDecision={onDecision} />);
    for (const button of screen.getAllByRole('button')) {
      expect(button).toBeDisabled();
      button.click();
    }
    expect(onDecision).not.toHaveBeenCalled();
  });

  it('does not add task/command scope jargon beneath the actions', () => {
    render(<ApprovalCard approval={approval} busy={false} onDecision={vi.fn()} />);
    expect(screen.queryByText('This task only')).not.toBeInTheDocument();
  });
});
