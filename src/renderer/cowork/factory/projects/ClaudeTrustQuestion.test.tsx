import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, type Mock } from 'vitest';

vi.mock('../../../platform/host', async (original) => ({
  ...await original<typeof import('../../../platform/host')>(),
  host: { getApiOrigin: () => 'http://sidecar.test', isWeb: false, homeDir: '/Users/me' },
}));
/* A skill refusal's card opens the Skills page through App's provider. */
vi.mock('../projectSettings/FactoryProjectSettings', async (original) => ({
  ...await original<typeof import('../projectSettings/FactoryProjectSettings')>(),
  useOpenFactorySkillsLibrary: () => vi.fn(),
}));

import type { ClaudeTrustAnswer, ClaudeTrustTarget } from '../../../../shared/factory-contract';
import type { ResumeResult } from '../../../../shared/factory-launch';
import type { ResumeRefusal } from '../agent/useRelaunch';
import { SkillRefusal } from '../launch/LaunchChecks';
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
const INSIDE_API: ClaudeTrustState = { kind: 'per_session', refused: 'inside_repository', inside: '/Users/me/code/api' };

const ROWS = [
  row(API), row(WEB), row(AUTH, { kind: 'claude_trusts' }),
  row(NOTES), row(DOCS, INSIDE_API),
];

function show({ rows = ROWS, onSave = vi.fn(async () => undefined), opensItself }: {
  rows?: ClaudeTrustRow[]; onSave?: (answers: readonly ClaudeTrustAnswer[]) => Promise<void>; opensItself?: boolean;
} = {}) {
  const onClose = vi.fn();
  const onStale = vi.fn();
  render(<ClaudeTrustQuestion projectName="general" rows={rows} opensItself={opensItself} onSave={onSave} onStale={onStale} onClose={onClose} />);
  return { onSave, onClose, onStale, dialog: screen.getByRole('dialog', { name: 'Trust these folders for Claude Code?' }) };
}

const choices = (dialog: HTMLElement, name: string) => within(dialog).getByRole('group', { name });

describe('ClaudeTrustQuestion', () => {
  it('lists each folder Claude Code would ask about, with a choice only where one is needed', () => {
    const { dialog } = show();
    expect(within(dialog).getByText(/work in general’s repositories and extra folders/)).toBeVisible();
    const repositories = within(dialog).getByRole('region', { name: 'Repositories' });
    expect(within(repositories).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['api', 'web', 'auth']);
    const folders = within(dialog).getByRole('region', { name: 'Extra folders' });
    expect(within(folders).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['~/notes']);
    expect(within(folders).getByText('Asks each session')).toBeVisible();
    expect(within(folders).getByText(
      'Inside api. Claude Code trusts a whole repository or nothing, so it asks about this folder until api is trusted.',
    )).toBeVisible();
  });

  it("asks about a folder the Claude Code config already trusts, with Trust picked, since a tab's own config may not", () => {
    const { dialog } = show();
    const auth = choices(dialog, 'auth');
    expect(within(auth).getByRole('button', { name: 'Trust' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(auth).getByRole('button', { name: 'Don’t trust' })).toHaveAttribute('aria-pressed', 'false');
    expect(within(dialog).getByText('Your own Claude Code already trusts it')).toBeVisible();
  });

  it('saves Trust for every folder the Claude Code config already trusts with one Save', async () => {
    const user = userEvent.setup();
    const { dialog, onSave } = show({ rows: [row(API, { kind: 'claude_trusts' }), row(WEB, { kind: 'claude_trusts' })] });
    await user.click(within(dialog).getByRole('button', { name: 'Save answers' }));
    expect(onSave).toHaveBeenCalledWith([
      { kind: 'repository', target: 'api-1', trusted: true }, { kind: 'repository', target: 'web-1', trusted: true },
    ]);
  });

  it('says a Trust stays in Claude Code’s config file and where a declined folder gets its Trust', () => {
    const { dialog } = show();
    expect(within(dialog).queryByText(/Change an answer later/)).toBeNull();
    expect(within(dialog).getByText(
      'Cowork records a Trust in Claude Code’s config file when the next Claude Code agent starts, and it stays there. '
      + 'To trust a folder you declined, use Trust on the Repositories card or the Extra folders row.',
    )).toBeVisible();
    expect(within(dialog).getByText(/Cowork records your answer in the Claude Code config file Factory’s agents use\./)).toHaveTextContent(
      'so the answer holds in every session there, not only Factory’s.',
    );
  });

  it('keeps Save answers off until every folder has an answer, then saves each pick', async () => {
    const user = userEvent.setup();
    const { dialog, onSave, onClose } = show();
    const save = within(dialog).getByRole('button', { name: 'Save answers' });
    await user.click(within(choices(dialog, 'api')).getByRole('button', { name: 'Trust' }));
    await user.click(within(choices(dialog, 'web')).getByRole('button', { name: 'Don’t trust' }));
    expect(save).toBeDisabled();
    await user.click(within(choices(dialog, '~/notes')).getByRole('button', { name: 'Trust' }));
    expect(within(choices(dialog, 'web')).getByRole('button', { name: 'Don’t trust' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(save);

    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave).toHaveBeenCalledWith([
      { kind: 'repository', target: 'api-1', trusted: true },
      { kind: 'repository', target: 'web-1', trusted: false },
      { kind: 'repository', target: 'auth-1', trusted: true },
      { kind: 'extra_folder', target: '/Users/me/notes', trusted: true },
    ]);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('picks Trust on every folder with Trust all, and saves nothing until Save answers', async () => {
    const user = userEvent.setup();
    const { dialog, onSave } = show();
    await user.click(within(dialog).getByRole('button', { name: 'Trust all' }));
    expect(onSave).not.toHaveBeenCalled();
    for (const name of ['api', 'web', 'auth', '~/notes']) {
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

  it("names the checkout desktop main read the folder inside: by its last part when it isn't one of the project's repositories", () => {
    const outside = target('extra_folder', 'scratch', '/Volumes/disk/repo/scratch');
    const nested = target('extra_folder', 'docs', '/Users/me/code/api/vendor/lib/docs');
    const { dialog } = show({ rows: [
      row(API),
      row(outside, { kind: 'per_session', refused: 'inside_repository', inside: '/Volumes/disk/repo' }),
      row(nested, { kind: 'per_session', refused: 'inside_repository', inside: '/Users/me/code/api/vendor/lib' }),
    ] });
    expect(within(dialog).getByText(
      'Inside repo. Claude Code trusts a whole repository or nothing, so it asks about this folder until repo is trusted.',
    )).toBeVisible();
    /* A submodule inside api is its own checkout, which trusting api doesn't cover. */
    expect(within(dialog).getByText(
      'Inside lib. Claude Code trusts a whole repository or nothing, so it asks about this folder until lib is trusted.',
    )).toBeVisible();
  });

  it('names the repository a Trust records when it is not the folder itself, as a linked worktree’s main checkout', () => {
    const worktree = target('extra_folder', 'feature', '/Users/me/wt/feature');
    const { dialog } = show({ rows: [{ target: worktree, state: { kind: 'ask' }, root: '/Users/me/code/main' }] });
    expect(within(dialog).getByText((_text, element) => element?.tagName === 'SPAN'
      && element.textContent === 'Trusts the repository at ~/code/main.')).toBeVisible();
  });

  it('lists the Library folder under its own heading with its path', () => {
    const library = { ...target('extra_folder', 'pages', '/Users/me/Factory/pages'), library: true };
    const { dialog } = show({ rows: [row(API), row(NOTES), row(library)] });
    const section = within(dialog).getByRole('region', { name: 'Library folder' });
    expect(within(section).getByText('Library folder', { selector: 'strong' })).toBeVisible();
    expect(within(section).getByText('~/Factory/pages')).toBeVisible();
    expect(within(section).getByRole('group', { name: '~/Factory/pages' })).toBeVisible();
    const folders = within(dialog).getByRole('region', { name: 'Extra folders' });
    expect(within(folders).queryByText('~/Factory/pages')).toBeNull();
  });

  it('gives two extra folders with the same last part choices named by their paths', () => {
    const work = target('extra_folder', 'docs', '/Users/me/work/docs');
    const notes = target('extra_folder', 'docs', '/Users/me/notes/docs');
    const { dialog } = show({ rows: [row(work), row(notes)] });
    expect(within(dialog).getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['~/work/docs', '~/notes/docs']);
  });

  it('starts focus on its lead when it opens by itself, so a key meant for another field presses nothing', async () => {
    const user = userEvent.setup();
    render(<textarea aria-label="Composer" />);
    screen.getByRole('textbox', { name: 'Composer' }).focus();
    const { dialog, onClose } = show({ opensItself: true });
    const lead = within(dialog).getByText(/work in general’s repositories and extra folders/);
    await waitFor(() => expect(lead).toHaveFocus());
    await user.keyboard(' ');
    await user.keyboard('{Enter}');
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Trust these folders for Claude Code?' })).toBeVisible();
  });

  it("says only the signed-in window can save, and turns Save off once the project is gone", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn()
      .mockRejectedValueOnce(new ClaudeTrustError('access'))
      .mockRejectedValueOnce(new ClaudeTrustError('gone'));
    const { dialog } = show({ onSave });
    await user.click(within(dialog).getByRole('button', { name: 'Trust all' }));
    const save = within(dialog).getByRole('button', { name: 'Save answers' });
    await user.click(save);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Only the Cowork window you’re signed in to can read and save these answers. Try again there.',
    );
    expect(save).toBeEnabled();
    await user.click(save);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This project no longer exists.');
    expect(save).toBeDisabled();
    /* No pick brings the Project back, so Save stays off and the line stays. */
    await user.click(within(choices(dialog, 'api')).getByRole('button', { name: 'Don’t trust' }));
    await user.click(within(dialog).getByRole('button', { name: 'Trust all' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('This project no longer exists.');
    expect(save).toBeDisabled();
    expect(onSave).toHaveBeenCalledTimes(2);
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
    const skillRefusal = (dependency: NonNullable<ResumeRefusal['dependency']>) => <SkillRefusal {...dependency} agent="Build" />;
    render(<ClaudeTrustQuestion wait={{ agent: 'Build', startAgain, skillRefusal }} rows={rows} readFailure={readFailure}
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
      'Build waits for Claude Code to trust these folders. Save your answers, and Cowork starts Build again in its Terminal. '
      + 'Build starts without each folder you don’t trust, except the folder it works in.',
    )).toBeVisible();
    expect(within(dialog).getByRole('button', { name: SAVE })).toBeDisabled();
    expect(within(dialog).queryByText(/Cowork records a Trust in Claude Code’s config file/)).toBeNull();
  });

  it('offers only Trust for the folder the agent works in, which Claude Code asks about whatever the project answers', async () => {
    const user = userEvent.setup();
    const startAgain = vi.fn(async (): Promise<ResumeResult> => ({ ok: true }));
    const { dialog, onSave, onClose } = showWait({ rows: [row({ ...API, working: true }), row(WEB)], startAgain });
    const working = choices(dialog, 'api');
    expect(within(working).queryByRole('button', { name: 'Don’t trust' })).toBeNull();
    expect(within(dialog).getByText('Claude Code always asks about the folder Build works in.')).toBeVisible();
    expect(within(choices(dialog, 'web')).getByRole('button', { name: 'Don’t trust' })).toBeVisible();
    await user.click(within(choices(dialog, 'web')).getByRole('button', { name: 'Don’t trust' }));
    expect(within(dialog).getByRole('button', { name: SAVE })).toBeDisabled();
    await user.click(within(working).getByRole('button', { name: 'Trust' }));
    await user.click(within(dialog).getByRole('button', { name: SAVE }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onSave).toHaveBeenCalledWith([
      { kind: 'repository', target: 'api-1', trusted: true }, { kind: 'repository', target: 'web-1', trusted: false },
    ]);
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

  it('says the agent no longer waits when it got past the prompt, keeps the answers saved, and starts nothing more', async () => {
    const user = userEvent.setup();
    const startAgain = vi.fn(async (): Promise<ResumeResult> => ({ ok: false, reason: 'not_found' }));
    const { dialog, onSave, onClose } = showWait({ startAgain });
    await answerAll(user, dialog);
    expect(await within(dialog).findByRole('status')).toHaveTextContent(
      'Build no longer waits on this prompt. Your answers apply from its next start.',
    );
    expect(within(dialog).queryByText('Couldn’t start this agent.')).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: SAVE })).toBeDisabled();
    expect([onSave.mock.calls.length, startAgain.mock.calls.length, onClose.mock.calls.length]).toEqual([1, 1, 0]);
  });

  it('offers no Retry for a relaunch that failed after desktop main stopped the waiting tab', async () => {
    const user = userEvent.setup();
    const startAgain = vi.fn(async () => ({ ok: false, reason: 'unavailable_after_stop' }) as unknown as ResumeResult);
    const { dialog } = showWait({ startAgain });
    await answerAll(user, dialog);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t start this agent.');
    expect(within(dialog).queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it("draws the Skills page's card for a Start again a missing skill stopped", async () => {
    const user = userEvent.setup();
    const { dialog } = showWait({ startAgain: async () => ({ ok: false, reason: 'skill_missing', slug: 'review-notes', chain: [] }) });
    await answerAll(user, dialog);
    expect(await within(dialog).findByText('A required skill is missing: review-notes')).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Open the Skills library' })).toBeVisible();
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
