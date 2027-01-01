import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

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


async function pickFromMenu(name: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'More actions' }));
  await user.click(await screen.findByRole('menuitem', { name }));
}


describe('ApprovalCard', () => {
  it('answers with Deny or Allow once, and keeps Always allow in the menu', () => {
    const onDecision = vi.fn();
    render(<ApprovalCard approval={approval} busy={false} onDecision={onDecision} />);
    screen.getByRole('button', { name: 'Deny' }).click();
    screen.getByRole('button', { name: 'Allow once' }).click();
    expect(onDecision.mock.calls.map((call) => call[0])).toEqual(['deny', 'approve_once']);
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
    expect(screen.getByText('C:\\work\\repo')).toBeInTheDocument();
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
  });

  it('asks about a site by name and offers it for the turn or the task', async () => {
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
    await pickFromMenu('Allow for this task');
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
    expect(screen.queryByText('Allow gives the agent this access for this turn:')).toBeNull();
  });

  it('does not offer a session-wide decision without an engine policy amendment', () => {
    render(<ApprovalCard approval={{ ...approval, allow_session: false, session_rule: null }} busy={false} onDecision={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
  });

  it('names what Always allow covers, and its risk, before it takes effect', async () => {
    const onDecision = vi.fn();
    render(<ApprovalCard approval={{ ...approval, detail: 'python -m pytest', session_rule: 'python -m pytest', session_warning: 'any_code' }}
      busy={false} onDecision={onDecision} />);
    await pickFromMenu('Always allow…');
    expect(onDecision).not.toHaveBeenCalled();
    expect(screen.getByText(/Always allow allows every command that starts with:/)).toHaveTextContent(/with: python -m pytest$/);
    expect(screen.getByText('This lets the agent run any code, not only this command.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Always allow' }));
    expect(onDecision).toHaveBeenCalledExactlyOnceWith('approve_session');
  });

  it('confirms Always allow by click alone, and Escape goes back instead of denying', async () => {
    const onDecision = vi.fn();
    render(<ApprovalCard approval={approval} busy={false} onDecision={onDecision} />);
    await pickFromMenu('Always allow…');
    const card = screen.getByRole('region', { name: 'Approval required' });
    fireEvent.keyDown(card, { key: 'Enter' });
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(onDecision).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeInTheDocument();
  });

  it('never answers from a key pressed in its menu', async () => {
    const onDecision = vi.fn();
    const user = userEvent.setup();
    render(<ApprovalCard approval={approval} busy={false} onDecision={onDecision} />);
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await screen.findByRole('menuitem', { name: 'Always allow…' });
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Always allow…' }), { key: 'Enter' });
    expect(onDecision).not.toHaveBeenCalled();
  });

  it('offers no Always allow when the server allows one but sends no rule to show', () => {
    render(<ApprovalCard approval={{ ...approval, allow_session: true, session_rule: null }} busy={false} onDecision={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    expect(screen.queryByText(/Always allow allows every command/)).toBeNull();
  });

  it('starts a new approval at its first step after the one before it was confirming', async () => {
    const { rerender } = render(<ApprovalCard approval={approval} busy={false} onDecision={vi.fn()} />);
    await pickFromMenu('Always allow…');
    rerender(<ApprovalCard approval={{ ...approval, id: 'approval-2' }} busy={false} onDecision={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeInTheDocument();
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
    for (const name of ['Deny', 'Allow once']) {
      const button = screen.getByRole('button', { name });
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
