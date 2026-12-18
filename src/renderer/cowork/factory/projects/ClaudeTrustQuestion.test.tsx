import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('../../../platform/host', async (original) => ({
  ...await original<typeof import('../../../platform/host')>(),
  host: { getApiOrigin: () => 'http://sidecar.test', isWeb: false, homeDir: '/Users/me' },
}));

import type { ClaudeTrustAnswer, ClaudeTrustTarget } from '../../../../shared/factory-contract';
import type { ResumeResult } from '../../../../shared/factory-launch';
import { ClaudeTrustError, type ClaudeTrustRow, type ClaudeTrustState } from './claudeTrust';
import { ClaudeTrustQuestion } from './ClaudeTrustQuestion';

const target = (kind: ClaudeTrustTarget['kind'], name: string, folder: string): ClaudeTrustTarget => ({
  kind, target: kind === 'repository' ? `${name}-1` : folder, name, folder, library: false,
});
const row = (of: ClaudeTrustTarget, state: ClaudeTrustState = { kind: 'ask' }): ClaudeTrustRow => ({ target: of, state });

const API = target('repository', 'api', '/Users/me/code/api');
const WEB = target('repository', 'web', '/Users/me/code/web');
const AUTH = target('repository', 'auth', '/Users/me/code/auth');
const NOTES = target('extra_folder', 'notes', '/Users/me/notes');
const DOCS = target('extra_folder', 'docs', '/Users/me/code/api/docs');

const ROWS = [
  row(API), row(WEB), row(AUTH, { kind: 'claude_trusts' }),
  row(NOTES), row(DOCS, { kind: 'per_session', refused: 'inside_repository' }),
];

function show({ rows = ROWS, onSave = vi.fn(async () => undefined) }: {
  rows?: ClaudeTrustRow[]; onSave?: (answers: readonly ClaudeTrustAnswer[]) => Promise<void>;
} = {}) {
  const onClose = vi.fn();
  const onStale = vi.fn();
  render(<ClaudeTrustQuestion projectName="general" rows={rows} onSave={onSave} onStale={onStale} onClose={onClose} />);
  return { onSave, onClose, onStale, dialog: screen.getByRole('dialog', { name: 'Trust these folders for Claude Code?' }) };
}

const choices = (dialog: HTMLElement, name: string) => within(dialog).getByRole('group', { name });

describe('ClaudeTrustQuestion', () => {
  it('lists each folder Claude Code would ask about, with a choice only where one is needed', () => {
    const { dialog } = show();
    expect(within(dialog).getByText(/work in general’s repositories and extra folders/)).toBeVisible();
    const repositories = within(dialog).getByRole('region', { name: 'Repositories' });
    expect(within(repositories).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['api', 'web']);
    expect(within(repositories).getByText('Claude Code already trusts it')).toBeVisible();
    const folders = within(dialog).getByRole('region', { name: 'Extra folders' });
    expect(within(folders).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['notes']);
    expect(within(folders).getByText('Asks each session')).toBeVisible();
    expect(within(folders).getByText(
      'Inside api. Claude Code trusts a whole repository or nothing, so it asks about this folder in each session.',
    )).toBeVisible();
  });

  it('keeps Save answers off until every folder has an answer, then saves each pick', async () => {
    const user = userEvent.setup();
    const { dialog, onSave, onClose } = show();
    const save = within(dialog).getByRole('button', { name: 'Save answers' });
    await user.click(within(choices(dialog, 'api')).getByRole('button', { name: 'Trust' }));
    await user.click(within(choices(dialog, 'web')).getByRole('button', { name: 'Don’t trust' }));
    expect(save).toBeDisabled();
    await user.click(within(choices(dialog, 'notes')).getByRole('button', { name: 'Trust' }));
    expect(within(choices(dialog, 'web')).getByRole('button', { name: 'Don’t trust' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(save);

    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave).toHaveBeenCalledWith([
      { kind: 'repository', target: 'api-1', trusted: true },
      { kind: 'repository', target: 'web-1', trusted: false },
      { kind: 'extra_folder', target: '/Users/me/notes', trusted: true },
      { kind: 'repository', target: 'auth-1', trusted: true },
    ]);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('picks Trust on every folder with Trust all, and saves nothing until Save answers', async () => {
    const user = userEvent.setup();
    const { dialog, onSave } = show();
    await user.click(within(dialog).getByRole('button', { name: 'Trust all' }));
    expect(onSave).not.toHaveBeenCalled();
    for (const name of ['api', 'web', 'notes']) {
      expect(within(choices(dialog, name)).getByRole('button', { name: 'Trust' })).toHaveAttribute('aria-pressed', 'true');
    }
    /* A folder can still be changed after Trust all. */
    await user.click(within(choices(dialog, 'web')).getByRole('button', { name: 'Don’t trust' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save answers' }));
    expect(onSave).toHaveBeenCalledWith(expect.arrayContaining([{ kind: 'repository', target: 'web-1', trusted: false }]));
  });

  it('saves nothing on Not now or the close button', async () => {
    const user = userEvent.setup();
    const first = show();
    await user.click(within(first.dialog).getByRole('button', { name: 'Trust all' }));
    await user.click(within(first.dialog).getByRole('button', { name: 'Not now' }));
    expect(first.onClose).toHaveBeenCalledOnce();
    expect(first.onSave).not.toHaveBeenCalled();
  });

  it('keeps the dialog and the picks when a save fails, and reads the list again when a folder left the project', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn()
      .mockRejectedValueOnce(new ClaudeTrustError('failed'))
      .mockRejectedValueOnce(new ClaudeTrustError('refused'))
      .mockResolvedValueOnce(undefined);
    const { dialog, onClose, onStale } = show({ onSave });
    await user.click(within(dialog).getByRole('button', { name: 'Trust all' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save answers' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t save your answers. Try again.');
    expect(onStale).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Save answers' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'A folder here is no longer in this project, so Cowork read the list again. Check your answers, then save them.',
    );
    expect(onStale).toHaveBeenCalledOnce();
    expect(onClose).not.toHaveBeenCalled();
    expect(within(choices(dialog, 'api')).getByRole('button', { name: 'Trust' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('names no repository when none of the project holds the folder', () => {
    const outside = target('extra_folder', 'scratch', '/Volumes/disk/repo/scratch');
    const { dialog } = show({ rows: [row(API), row(outside, { kind: 'per_session', refused: 'inside_repository' })] });
    expect(within(dialog).getByText(
      'Inside a repository. Claude Code trusts a whole repository or nothing, so it asks about this folder in each session.',
    )).toBeVisible();
  });
});

/* Opened from Build's row while Build waits on Claude Code's folder-trust prompt. */
describe("ClaudeTrustQuestion's wait form", () => {
  const SAVE = 'Save and start Build again';

  function showWait({ rows = [row(API), row(WEB)], readFailure = null, onSave = vi.fn<(answers: readonly ClaudeTrustAnswer[]) => Promise<void>>(async () => undefined), startAgain }: {
    rows?: ClaudeTrustRow[];
    readFailure?: 'failed' | 'gone' | null;
    onSave?: Mock<(answers: readonly ClaudeTrustAnswer[]) => Promise<void>>;
    startAgain: () => Promise<ResumeResult>;
  }) {
    const onClose = vi.fn();
    const onStale = vi.fn();
    render(<ClaudeTrustQuestion wait={{ agent: 'Build', startAgain }} rows={rows} readFailure={readFailure}
      onSave={onSave} onStale={onStale} onClose={onClose} />);
    return { onSave, onClose, onStale, dialog: screen.getByRole('dialog', { name: 'Trust these folders for Claude Code?' }) };
  }

  const answerAll = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) => {
    await user.click(within(dialog).getByRole('button', { name: 'Trust all' }));
    await user.click(within(dialog).getByRole('button', { name: SAVE }));
  };

  it('says the agent waits, names it on Save, and leaves out the footer the Project form shows', () => {
    const { dialog } = showWait({ startAgain: vi.fn() });
    expect(within(dialog).getByText(
      'Build waits for Claude Code to trust these folders. Save your answers, and Cowork starts Build again in its Terminal: '
      + 'with the folders you trust, and without the ones you don’t.',
    )).toBeVisible();
    expect(within(dialog).getByRole('button', { name: SAVE })).toBeDisabled();
    expect(within(dialog).queryByText(/Cowork writes a Trust into Claude Code’s settings/)).toBeNull();
  });

  it('saves the answers, then starts the agent again once, and closes once it started', async () => {
    const user = userEvent.setup();
    const order: string[] = [];
    const onSave = vi.fn(async () => { order.push('save'); });
    const startAgain = vi.fn(async (): Promise<ResumeResult> => { order.push('start'); return { ok: true }; });
    const { dialog, onClose } = showWait({ onSave, startAgain });
    await answerAll(user, dialog);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(order).toEqual(['save', 'start']);
    expect(onSave).toHaveBeenCalledWith([
      { kind: 'repository', target: 'api-1', trusted: true }, { kind: 'repository', target: 'web-1', trusted: true },
    ]);
  });

  it('starts nothing after a refused save, and reads the list again', async () => {
    const user = userEvent.setup();
    const startAgain = vi.fn(async (): Promise<ResumeResult> => ({ ok: true }));
    const { dialog, onClose, onStale } = showWait({ onSave: vi.fn().mockRejectedValue(new ClaudeTrustError('refused')), startAgain });
    await answerAll(user, dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('A folder here is no longer in this project');
    expect(onStale).toHaveBeenCalledOnce();
    expect(startAgain).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows a refused Start again with no Retry, keeps the answers saved, and starts nothing more', async () => {
    const user = userEvent.setup();
    const startAgain = vi.fn(async (): Promise<ResumeResult> => ({ ok: false, reason: 'not_found' }));
    const { dialog, onSave, onClose } = showWait({ startAgain });
    await answerAll(user, dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t start this agent.');
    expect(within(dialog).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: SAVE })).toBeDisabled();
    expect([onSave.mock.calls.length, startAgain.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1, 0]);
  });

  it('names both folders of a Start again that a Library folder over a config folder stopped', async () => {
    const user = userEvent.setup();
    const overlap = { libraryFolder: '/Users/me/pages', configFolder: '/Users/me/pages/.claude' };
    const { dialog } = showWait({ startAgain: async () => ({ ok: false, reason: 'library_folder_overlaps_config', overlap }) });
    await answerAll(user, dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('~/pages/.claude');
  });

  it("offers Retry when desktop main couldn't read the agent, which starts it again without saving again", async () => {
    const user = userEvent.setup();
    const startAgain = vi.fn<() => Promise<ResumeResult>>()
      .mockResolvedValueOnce({ ok: false, reason: 'unavailable' }).mockResolvedValueOnce({ ok: true });
    const { dialog, onSave, onClose } = showWait({ startAgain });
    await answerAll(user, dialog);
    await user.click(await within(dialog).findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect([onSave.mock.calls.length, startAgain.mock.calls.length]).toEqual([1, 2]);
  });

  it('says a Start again that threw failed, with no Retry', async () => {
    const user = userEvent.setup();
    const { dialog, onClose } = showWait({ startAgain: async () => { throw new Error('IPC gone'); } });
    await answerAll(user, dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t start this agent.');
    expect(within(dialog).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('starts the agent again with no save when every folder already has an answer', async () => {
    const user = userEvent.setup();
    const startAgain = vi.fn(async (): Promise<ResumeResult> => ({ ok: true }));
    const { dialog, onSave, onClose } = showWait({ rows: [row(API, { kind: 'trusted' })], startAgain });
    await user.click(within(dialog).getByRole('button', { name: SAVE }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSave).not.toHaveBeenCalled();
    expect(startAgain).toHaveBeenCalledOnce();
  });

  it("says the Project's folders couldn't be read, and keeps Save off", () => {
    const startAgain = vi.fn();
    const { dialog } = showWait({ rows: [], readFailure: 'failed', startAgain });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Couldn’t read this project’s folders. Close this, then try Answer again.');
    expect(within(dialog).getByRole('button', { name: SAVE })).toBeDisabled();
  });
});
