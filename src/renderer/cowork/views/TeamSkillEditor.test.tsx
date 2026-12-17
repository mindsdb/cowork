import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorView } from '@codemirror/view';
import { useState } from 'react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { CodingRequestError, SkillLibraryItem, TeamSkillFolderDocument, TeamSkillFolderWrite } from '../code/api';
import type { SkillFolderRefusal } from '../code/skillFolderContract';

const { codingApi } = vi.hoisted(() => ({
  codingApi: {
    teamSkillFolder: vi.fn(),
    writeTeamSkillFolder: vi.fn(),
    skillDocument: vi.fn(),
  },
}));

/* The home folder, which the editor's sub-line shows as "~". */
vi.mock('../../platform/host', async (original) => {
  const actual = await original<typeof import('../../platform/host')>();
  return { ...actual, host: { ...actual.host, homeDir: '/Users/me' } };
});

/* The folder read and write answer what each test sets; codingErrorCode stays real. */
vi.mock('../code/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../code/api')>(),
  codingApi,
}));

import { TeamSkillEditor } from './TeamSkillEditor';
import { onTeamSkillFolderWritten } from './teamSkillFolder';

const SOURCE_ID = 'src_platform';
const ITEM: SkillLibraryItem = {
  id: `${SOURCE_ID}:deploy-check/SKILL.md`, kind: 'skill', name: 'deploy-check', description: 'Check a deploy.',
  origin: 'team', source_id: SOURCE_ID, source_name: 'platform-skills', path: 'deploy-check/SKILL.md',
  version: '5b7e0c94a1d2', enabled: true, enabled_project_ids: [],
};
const SOURCE = { name: 'platform-skills', repository: '/Users/me/code/platform-skills', current_revision: '5b7e0c94a1d2' };
const SHA = { read: 'a'.repeat(64), saved: 'b'.repeat(64), disk: 'c'.repeat(64), checks: 'd'.repeat(64) };
const FILES = [
  { path: 'SKILL.md', size: 34, sha256: SHA.read },
  { path: 'references/checks.md', size: 12, sha256: SHA.checks },
];
/* SKILL.md breaks its lines with CRLF in the working tree. */
const SKILL_TEXT = '# Deploy check\r\n\r\nRun the checks.\r\n';

function folderDocument(fields: Partial<TeamSkillFolderDocument> = {}): TeamSkillFolderDocument {
  return {
    item_id: ITEM.id, source_id: SOURCE_ID, skill_path: 'deploy-check', files: FILES,
    selected_path: 'SKILL.md', content: SKILL_TEXT, sha256: SHA.read, ...fields,
  };
}
const CHECKS = folderDocument({ selected_path: 'references/checks.md', content: '- health\n', sha256: SHA.checks });

function refusal(code: SkillFolderRefusal | null, message: string, status = 409): CodingRequestError {
  const error = new Error(message) as CodingRequestError;
  error.status = status;
  if (code) error.code = code;
  return error;
}

/* A promise the test settles by hand, for a write still on its way. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/* The page as it holds the editor: open until the editor closes. */
interface PageProps {
  onClose: () => void;
  onLostSave: (message: string) => void;
  onOpenProjectSettings: (() => void) | null;
}

function Page({ onClose, onLostSave, onOpenProjectSettings }: PageProps) {
  const [open, setOpen] = useState(true);
  return open ? (
    <TeamSkillEditor item={ITEM} source={SOURCE} onLostSave={onLostSave} onOpenProjectSettings={onOpenProjectSettings}
      onClose={() => { onClose(); setOpen(false); }} />
  ) : null;
}

function renderEditor({ settings = true }: { settings?: boolean } = {}) {
  const onClose = vi.fn();
  const onLostSave = vi.fn();
  const onOpenProjectSettings = vi.fn();
  render(<Page onClose={onClose} onLostSave={onLostSave} onOpenProjectSettings={settings ? onOpenProjectSettings : null} />);
  return { onClose, onLostSave, onOpenProjectSettings };
}

async function editorView(file = 'SKILL.md'): Promise<EditorView> {
  await screen.findByRole('textbox', { name: `Text of ${file}` }, { timeout: 3000 });
  const dom = document.querySelector<HTMLElement>('.cm-editor');
  const view = dom ? EditorView.findFromDOM(dom) : null;
  if (!view) throw new Error('No editor view is mounted.');
  return view;
}

/* Types `text` at the end of line `line`, as a keystroke would. */
function typeAtLineEnd(view: EditorView, line: number, text: string) {
  act(() => view.dispatch({ changes: { from: view.state.doc.line(line).to, insert: text }, userEvent: 'input.type' }));
}

function dialog() {
  return screen.getByRole('dialog', { name: 'Edit deploy-check' });
}

function saveButton() {
  return within(dialog()).getByRole('button', { name: 'Save' });
}

/* The footer's Cancel, which closes the editor as the header's X does. */
function closeButton() {
  return within(dialog()).getByRole('button', { name: 'Cancel' });
}

beforeEach(() => {
  vi.clearAllMocks();
  codingApi.teamSkillFolder.mockImplementation(async (_itemId: string, path?: string) => (
    path === 'references/checks.md' ? CHECKS : folderDocument()));
  codingApi.writeTeamSkillFolder.mockImplementation(async (write: TeamSkillFolderWrite) => (
    folderDocument({ selected_path: write.path, content: write.content, sha256: SHA.saved })));
});

describe('The team skill editor', () => {
  it("opens SKILL.md's working tree text through the folder read, never the library's content read", async () => {
    renderEditor();
    const view = await editorView();
    expect(view.state.doc.toString()).toBe('# Deploy check\n\nRun the checks.\n');
    expect(codingApi.teamSkillFolder).toHaveBeenCalledExactlyOnceWith(ITEM.id, undefined);
    expect(codingApi.skillDocument).not.toHaveBeenCalled();
    expect(within(dialog()).getByText('platform-skills · ~/code/platform-skills/deploy-check')).toBeInTheDocument();
    expect(within(dialog()).getByText('Agents keep running 5b7e0c9 until you commit this folder and click Apply.')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it("names the source's folder itself for a skill at the folder's root", async () => {
    codingApi.teamSkillFolder.mockResolvedValue(folderDocument({ skill_path: '.' }));
    renderEditor();
    await editorView();
    expect(within(dialog()).getByText('platform-skills · ~/code/platform-skills')).toBeInTheDocument();
  });

  it('keeps the shared Markdown toolbar above the text', async () => {
    renderEditor();
    await editorView();
    const toolbar = within(dialog()).getByRole('toolbar', { name: 'Format' });
    expect(within(toolbar).getByRole('button', { name: 'Bold' })).toBeInTheDocument();
  });

  it("reads SKILL.md's leading frontmatter as plain text, not as a heading", async () => {
    codingApi.teamSkillFolder.mockResolvedValue(folderDocument({ content: '---\nname: deploy-check\n---\n# Deploy check\n' }));
    renderEditor();
    const { state } = await editorView();
    const tree = ensureSyntaxTree(state, state.doc.length, 5_000);
    expect(tree?.topNode.firstChild?.name).toBe('Frontmatter');
    expect(tree?.topNode.firstChild?.to).toBe('---\nname: deploy-check\n---'.length);
  });

  it("saves the whole file with the hash it read, keeps its CRLF line endings, and saves next on the write's hash", async () => {
    const user = userEvent.setup();
    const written = vi.fn();
    onTestFinished(onTeamSkillFolderWritten(written));
    renderEditor();
    const view = await editorView();
    typeAtLineEnd(view, 3, ' Twice.');
    expect(within(dialog()).getByText('Unsaved changes')).toBeInTheDocument();
    await user.click(saveButton());

    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledExactlyOnceWith({
      item_id: ITEM.id, path: 'SKILL.md', content: '# Deploy check\r\n\r\nRun the checks. Twice.\r\n', base_sha256: SHA.read,
    });
    expect(await within(dialog()).findByText('Saved')).toBeInTheDocument();
    expect(written).toHaveBeenCalledExactlyOnceWith(SOURCE_ID);
    expect(saveButton()).toBeDisabled();

    typeAtLineEnd(view, 1, '!');
    await user.click(saveButton());
    expect(codingApi.writeTeamSkillFolder).toHaveBeenLastCalledWith(expect.objectContaining({
      content: '# Deploy check!\r\n\r\nRun the checks. Twice.\r\n', base_sha256: SHA.saved,
    }));
  });

  it("shows Changed on disk on a stale hash, keeps the person's text, and Reload opens the text on disk", async () => {
    const user = userEvent.setup();
    const written = vi.fn();
    onTestFinished(onTeamSkillFolderWritten(written));
    codingApi.writeTeamSkillFolder.mockRejectedValueOnce(refusal('skill_file_changed', 'skill_file_changed'));
    renderEditor();
    const view = await editorView();
    typeAtLineEnd(view, 3, ' Twice.');
    await user.click(saveButton());

    const notice = await within(dialog()).findByRole('alert');
    expect(notice).toHaveTextContent('This file changed on disk since you opened it.');
    expect(view.state.doc.toString()).toBe('# Deploy check\n\nRun the checks. Twice.\n');
    expect(within(dialog()).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(written).not.toHaveBeenCalled();

    codingApi.teamSkillFolder.mockResolvedValueOnce(folderDocument({ content: 'Changed by hand.\n', sha256: SHA.disk }));
    await user.click(within(notice).getByRole('button', { name: 'Reload' }));
    await waitFor(async () => expect((await editorView()).state.doc.toString()).toBe('Changed by hand.\n'));
    expect(codingApi.teamSkillFolder).toHaveBeenLastCalledWith(ITEM.id, 'SKILL.md');
    expect(within(dialog()).queryByRole('alert')).toBeNull();
    expect(saveButton()).toBeDisabled();

    typeAtLineEnd(await editorView(), 1, ' Again.');
    await user.click(saveButton());
    expect(codingApi.writeTeamSkillFolder).toHaveBeenLastCalledWith(expect.objectContaining({
      content: 'Changed by hand. Again.\n', base_sha256: SHA.disk,
    }));
  });

  it('shows Changed on disk when the write answers text another writer put there after the save, and saves next on the hash it read', async () => {
    const user = userEvent.setup();
    codingApi.writeTeamSkillFolder.mockResolvedValueOnce(folderDocument({ content: 'Changed by hand.\r\n', sha256: SHA.disk }));
    renderEditor();
    const view = await editorView();
    typeAtLineEnd(view, 3, ' Twice.');
    await user.click(saveButton());

    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('This file changed on disk since you opened it.');
    expect(within(dialog()).queryByText('Saved')).toBeNull();
    expect(view.state.doc.toString()).toBe('# Deploy check\n\nRun the checks. Twice.\n');
    // The next save sends the hash the editor read, so the sidecar refuses it over the other writer's text.
    await user.click(saveButton());
    expect(codingApi.writeTeamSkillFolder).toHaveBeenLastCalledWith(expect.objectContaining({ base_sha256: SHA.read }));
  });

  /* skill_file_changed has its own notice, above. */
  it.each([
    ['skill_source_not_found', 404, 'This skill’s source is no longer in the Skills Library.', false],
    ['skill_source_unavailable', 409, 'Cowork can’t read this source’s copy. Reconnect it in Project settings.', false],
    ['skill_item_not_found', 404, 'This skill is no longer in its source.', false],
    ['skill_source_not_folder', 409, 'This source comes from a Git URL, whose files can’t be edited here.', false],
    ['skill_folder_unavailable', 409, 'The source’s folder can’t be read: it moved, isn’t a Git working tree, or its history lacks the applied commit.', true],
    ['skill_folder_unreadable', 409, 'Cowork can’t read this folder. Check that you can open it, then save again.', false],
    ['skill_folder_git_unreadable', 503, 'Cowork couldn’t read this folder’s Git state.', true],
    ['skill_file_not_listed', 404, 'This file isn’t one of the skill folder’s editable files.', false],
    ['skill_file_invalid', 422, 'The text can’t be saved: a skill file holds UTF-8 text with no NUL character, up to 512,000 bytes.', false],
    ['skill_file_unwritable', 409, 'Cowork couldn’t write the file in the folder. Check that you can write there and that the disk has room, then try again.', true],
    [null, 500, 'The local service stopped.', true],
  ] as const)('says why a save refused with %s, and offers Retry only where a later try can land', async (code, status, message, retries) => {
    const user = userEvent.setup();
    codingApi.writeTeamSkillFolder.mockRejectedValueOnce(refusal(code, code ?? 'The local service stopped.', status));
    renderEditor();
    typeAtLineEnd(await editorView(), 3, ' Twice.');
    await user.click(saveButton());

    expect(await within(dialog()).findByText(`Not saved: ${message}`)).toBeInTheDocument();
    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledTimes(1);
    // Only a source whose clone is gone sends the person to Project settings.
    expect(within(dialog()).queryByRole('button', { name: 'Open Project settings' }) !== null)
      .toBe(code === 'skill_source_unavailable');
    const retry = within(dialog()).queryByRole('button', { name: 'Retry' });
    if (!retries) {
      expect(retry).toBeNull();
      return;
    }
    // Retry reads the file first; it still holds the text the editor read, so the save goes again.
    await user.click(retry!);
    expect(await within(dialog()).findByText('Saved')).toBeInTheDocument();
    expect(codingApi.teamSkillFolder).toHaveBeenLastCalledWith(ITEM.id, 'SKILL.md');
    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledTimes(2);
    expect(codingApi.writeTeamSkillFolder).toHaveBeenLastCalledWith(expect.objectContaining({ base_sha256: SHA.read }));
  });

  it('keeps the text and Save on when the folder refuses a save it can no longer read, so Save sends again', async () => {
    const user = userEvent.setup();
    codingApi.writeTeamSkillFolder.mockRejectedValueOnce(refusal('skill_folder_unreadable', 'skill_folder_unreadable', 409));
    renderEditor();
    const view = await editorView();
    typeAtLineEnd(view, 3, ' Twice.');
    await user.click(saveButton());

    expect(await within(dialog()).findByText(
      'Not saved: Cowork can’t read this folder. Check that you can open it, then save again.',
    )).toBeInTheDocument();
    expect(view.state.doc.toString()).toBe('# Deploy check\n\nRun the checks. Twice.\n');
    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());
    expect(await within(dialog()).findByText('Saved')).toBeInTheDocument();
    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledTimes(2);
  });

  it('counts a save as saved when Retry finds its text on disk, after the answer was lost', async () => {
    const user = userEvent.setup();
    const written = vi.fn();
    onTestFinished(onTeamSkillFolderWritten(written));
    const sent = '# Deploy check\r\n\r\nRun the checks. Twice.\r\n';
    codingApi.writeTeamSkillFolder.mockRejectedValueOnce(refusal(null, 'The connection closed.', 500));
    renderEditor();
    typeAtLineEnd(await editorView(), 3, ' Twice.');
    await user.click(saveButton());
    await within(dialog()).findByText('Not saved: The connection closed.');

    codingApi.teamSkillFolder.mockResolvedValueOnce(folderDocument({ content: sent, sha256: SHA.saved }));
    await user.click(within(dialog()).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog()).findByText('Saved')).toBeInTheDocument();
    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledTimes(1);
    expect(written).toHaveBeenCalledExactlyOnceWith(SOURCE_ID);
    expect(saveButton()).toBeDisabled();

    // The next save builds on the hash of the text found on disk.
    typeAtLineEnd(await editorView(), 1, '!');
    await user.click(saveButton());
    expect(codingApi.writeTeamSkillFolder).toHaveBeenLastCalledWith(expect.objectContaining({ base_sha256: SHA.saved }));
  });

  it('shows Changed on disk when Retry finds text another writer put there, and writes nothing', async () => {
    const user = userEvent.setup();
    codingApi.writeTeamSkillFolder.mockRejectedValueOnce(refusal(null, 'The connection closed.', 500));
    renderEditor();
    typeAtLineEnd(await editorView(), 3, ' Twice.');
    await user.click(saveButton());
    await within(dialog()).findByText('Not saved: The connection closed.');

    codingApi.teamSkillFolder.mockResolvedValueOnce(folderDocument({ content: 'Changed by hand.\r\n', sha256: SHA.disk }));
    await user.click(within(dialog()).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('This file changed on disk since you opened it.');
    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledTimes(1);
  });

  it("says why Retry's read failed, in the read's words, and writes nothing", async () => {
    const user = userEvent.setup();
    codingApi.writeTeamSkillFolder.mockRejectedValueOnce(refusal(null, 'The connection closed.', 500));
    renderEditor();
    typeAtLineEnd(await editorView(), 3, ' Twice.');
    await user.click(saveButton());
    await within(dialog()).findByText('Not saved: The connection closed.');

    codingApi.teamSkillFolder.mockRejectedValueOnce(refusal('skill_file_invalid', 'skill_file_invalid', 422));
    await user.click(within(dialog()).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog()).findByText(
      'Not saved: This file can’t be opened here: it isn’t UTF-8 text, holds a NUL character or passes 512,000 bytes.',
    )).toBeInTheDocument();
    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledTimes(1);
  });

  it('shows Changed on disk when Retry\'s read finds the folder swapped under it, and writes nothing', async () => {
    const user = userEvent.setup();
    codingApi.writeTeamSkillFolder.mockRejectedValueOnce(refusal(null, 'The connection closed.', 500));
    renderEditor();
    typeAtLineEnd(await editorView(), 3, ' Twice.');
    await user.click(saveButton());
    await within(dialog()).findByText('Not saved: The connection closed.');

    codingApi.teamSkillFolder.mockRejectedValueOnce(refusal('skill_file_changed', 'skill_file_changed', 409));
    await user.click(within(dialog()).getByRole('button', { name: 'Retry' }));
    expect(await within(dialog()).findByText('This file changed on disk since you opened it.')).toBeInTheDocument();
    expect(within(dialog()).getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledTimes(1);
  });

  it('offers Reload when the folder read finds the folder swapped under it, and Reload reads again', async () => {
    const user = userEvent.setup();
    codingApi.teamSkillFolder.mockRejectedValueOnce(refusal('skill_file_changed', 'skill_file_changed', 409));
    renderEditor();
    await within(dialog()).findByText('The file changed on disk since you opened it.');
    await user.click(within(dialog()).getByRole('button', { name: 'Reload' }));
    expect((await editorView()).state.doc.toString()).toBe('# Deploy check\n\nRun the checks.\n');
    expect(codingApi.teamSkillFolder).toHaveBeenCalledTimes(2);
  });

  it('says why the folder read refused, with Retry only for a folder that can come back', async () => {
    codingApi.teamSkillFolder.mockRejectedValueOnce(refusal('skill_item_not_found', 'skill_item_not_found', 404));
    renderEditor();
    expect(await within(dialog()).findByText('This skill is no longer in its source.')).toBeInTheDocument();
    expect(within(dialog()).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(saveButton()).toBeDisabled();
  });

  it("sends the person to Project settings when the read finds the source's clone gone, with no Retry", async () => {
    const user = userEvent.setup();
    codingApi.teamSkillFolder.mockRejectedValueOnce(refusal('skill_source_unavailable', 'The clone is gone.', 409));
    const { onClose, onOpenProjectSettings } = renderEditor();
    expect(await within(dialog()).findByText('Cowork can’t read this source’s copy. Reconnect it in Project settings.'))
      .toBeInTheDocument();
    expect(within(dialog()).queryByRole('button', { name: 'Retry' })).toBeNull();
    await user.click(within(dialog()).getByRole('button', { name: 'Open Project settings' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenProjectSettings).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Edit deploy-check' })).toBeNull();
  });

  it('offers no Open Project settings where the page can open none', async () => {
    codingApi.teamSkillFolder.mockRejectedValueOnce(refusal('skill_source_unavailable', 'The clone is gone.', 409));
    renderEditor({ settings: false });
    await within(dialog()).findByText('Cowork can’t read this source’s copy. Reconnect it in Project settings.');
    expect(within(dialog()).queryByRole('button', { name: 'Open Project settings' })).toBeNull();
  });

  it('asks before Open Project settings drops text a save to a gone clone could not write', async () => {
    const user = userEvent.setup();
    codingApi.writeTeamSkillFolder.mockRejectedValueOnce(refusal('skill_source_unavailable', 'The clone is gone.', 409));
    const { onClose, onOpenProjectSettings } = renderEditor();
    typeAtLineEnd(await editorView(), 3, ' Twice.');
    await user.click(saveButton());
    await user.click(await within(dialog()).findByRole('button', { name: 'Open Project settings' }));

    const ask = await screen.findByRole('dialog', { name: 'Discard your changes to SKILL.md?' });
    expect(onOpenProjectSettings).not.toHaveBeenCalled();
    await user.click(within(ask).getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onOpenProjectSettings).toHaveBeenCalledTimes(1);
  });

  it("says a folder the read can't open needs its access fixed, then a reopen, with no Retry", async () => {
    codingApi.teamSkillFolder.mockRejectedValueOnce(refusal('skill_folder_unreadable', 'skill_folder_unreadable', 409));
    renderEditor();
    expect(await within(dialog()).findByText(
      'Cowork can’t read this folder. Check that you can open it, then reopen the editor.',
    )).toBeInTheDocument();
    expect(within(dialog()).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(dialog()).queryByRole('button', { name: 'Reload' })).toBeNull();
    expect(saveButton()).toBeDisabled();
  });

  it("says a file the read can't open isn't UTF-8, in the read's own words", async () => {
    codingApi.teamSkillFolder.mockRejectedValueOnce(refusal('skill_file_invalid', 'skill_file_invalid', 422));
    renderEditor();
    expect(await within(dialog()).findByText(
      'This file can’t be opened here: it isn’t UTF-8 text, holds a NUL character or passes 512,000 bytes.',
    )).toBeInTheDocument();
  });

  it('reads again on Retry after the folder was unavailable', async () => {
    const user = userEvent.setup();
    codingApi.teamSkillFolder.mockRejectedValueOnce(refusal('skill_folder_unavailable', 'skill_folder_unavailable'));
    renderEditor();
    await within(dialog()).findByText(/The source’s folder can’t be read/);
    await user.click(within(dialog()).getByRole('button', { name: 'Retry' }));
    expect((await editorView()).state.doc.toString()).toBe('# Deploy check\n\nRun the checks.\n');
    expect(codingApi.teamSkillFolder).toHaveBeenCalledTimes(2);
  });

  it('asks before closing over unsaved text, and closes at once when nothing is unsaved', async () => {
    const user = userEvent.setup();
    const { onClose } = renderEditor();
    const view = await editorView();
    typeAtLineEnd(view, 3, ' Twice.');
    await user.click(closeButton());

    const ask = await screen.findByRole('dialog', { name: 'Discard your changes to SKILL.md?' });
    await user.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Discard your changes to SKILL.md?' })).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(view.state.doc.toString()).toContain('Twice.');

    await user.click(closeButton());
    await user.click(within(await screen.findByRole('dialog', { name: 'Discard your changes to SKILL.md?' })).getByRole('button', { name: 'Discard' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(codingApi.writeTeamSkillFolder).not.toHaveBeenCalled();
  });

  it('closes a clean editor with no question', async () => {
    const user = userEvent.setup();
    const { onClose } = renderEditor();
    await editorView();
    await user.click(closeButton());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: /Discard/ })).toBeNull();
  });

  it('asks before another file replaces unsaved text', async () => {
    const user = userEvent.setup();
    renderEditor();
    typeAtLineEnd(await editorView(), 3, ' Twice.');
    await user.click(within(dialog()).getByRole('combobox', { name: 'File' }));
    await user.click(screen.getByRole('option', { name: 'references/checks.md' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Discard your changes to SKILL.md?' })).getByRole('button', { name: 'Discard' }));
    expect((await editorView('references/checks.md')).state.doc.toString()).toBe('- health\n');
    expect(codingApi.teamSkillFolder).toHaveBeenLastCalledWith(ITEM.id, 'references/checks.md');
  });
});

describe('A save still on its way', () => {
  it('lands after the editor closes, and the folder readers hear of it', async () => {
    const user = userEvent.setup();
    const written = vi.fn();
    onTestFinished(onTeamSkillFolderWritten(written));
    const write = deferred<TeamSkillFolderDocument>();
    codingApi.writeTeamSkillFolder.mockReturnValueOnce(write.promise);
    const { onClose, onLostSave } = renderEditor();
    typeAtLineEnd(await editorView(), 3, ' Twice.');
    await user.click(saveButton());
    expect(within(dialog()).getByText('Saving…')).toBeInTheDocument();
    // The text on its way is the text shown, so Close asks nothing.
    await user.click(closeButton());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: 'Edit deploy-check' })).toBeNull();

    await act(async () => { write.resolve(folderDocument({ content: 'saved', sha256: SHA.saved })); });
    expect(written).toHaveBeenCalledExactlyOnceWith(SOURCE_ID);
    expect(onLostSave).not.toHaveBeenCalled();
    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledTimes(1);
  });

  it('that fails after the editor closes reaches the page as a lost save', async () => {
    const user = userEvent.setup();
    const write = deferred<TeamSkillFolderDocument>();
    codingApi.writeTeamSkillFolder.mockReturnValueOnce(write.promise);
    const { onLostSave } = renderEditor();
    typeAtLineEnd(await editorView(), 3, ' Twice.');
    await user.click(saveButton());
    await user.click(closeButton());

    await act(async () => { write.reject(refusal('skill_file_invalid', 'skill_file_invalid', 422)); });
    expect(onLostSave).toHaveBeenCalledExactlyOnceWith(
      'SKILL.md in deploy-check wasn’t saved: The text can’t be saved: a skill file holds UTF-8 text with no NUL character, up to 512,000 bytes.',
    );
  });

  it('writes its own file when another file opens meanwhile, and leaves the new file as read', async () => {
    const user = userEvent.setup();
    const write = deferred<TeamSkillFolderDocument>();
    codingApi.writeTeamSkillFolder.mockReturnValueOnce(write.promise);
    renderEditor();
    typeAtLineEnd(await editorView(), 3, ' Twice.');
    await user.click(saveButton());
    // The text on its way is the text shown, so another file opens with no question.
    await user.click(within(dialog()).getByRole('combobox', { name: 'File' }));
    await user.click(screen.getByRole('option', { name: 'references/checks.md' }));
    const checks = await editorView('references/checks.md');
    expect(screen.queryByRole('dialog', { name: /Discard/ })).toBeNull();

    await act(async () => { write.resolve(folderDocument({ content: 'saved', sha256: SHA.saved })); });
    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      path: 'SKILL.md', base_sha256: SHA.read, content: '# Deploy check\r\n\r\nRun the checks. Twice.\r\n',
    }));
    // The first save's answer changes nothing in the file now open.
    expect(checks.state.doc.toString()).toBe('- health\n');
    expect(within(dialog()).queryByText('Saved')).toBeNull();
    expect(saveButton()).toBeDisabled();

    typeAtLineEnd(checks, 1, ' and alerts');
    await user.click(saveButton());
    expect(codingApi.writeTeamSkillFolder).toHaveBeenLastCalledWith({
      item_id: ITEM.id, path: 'references/checks.md', content: '- health and alerts\n', base_sha256: SHA.checks,
    });
  });
});
