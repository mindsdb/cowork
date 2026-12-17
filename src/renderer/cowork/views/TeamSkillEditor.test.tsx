import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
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
function Page({ onClose, onLostSave }: { onClose: () => void; onLostSave: (message: string) => void }) {
  const [open, setOpen] = useState(true);
  return open ? <TeamSkillEditor item={ITEM} onLostSave={onLostSave} onClose={() => { onClose(); setOpen(false); }} /> : null;
}

function renderEditor() {
  const onClose = vi.fn();
  const onLostSave = vi.fn();
  render(<Page onClose={onClose} onLostSave={onLostSave} />);
  return { onClose, onLostSave };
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
  return screen.getByRole('dialog', { name: 'deploy-check' });
}

function saveButton() {
  return within(dialog()).getByRole('button', { name: 'Save' });
}

/* The footer's Close; the header's X has the same name. */
function closeButton() {
  return within(dialog()).getAllByRole('button', { name: 'Close' }).at(-1)!;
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
    expect(within(dialog()).getByText('platform-skills · deploy-check')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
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
    expect(notice).toHaveTextContent('Changed on disk');
    expect(notice).toHaveTextContent('SKILL.md changed in the folder since you opened it.');
    expect(view.state.doc.toString()).toBe('# Deploy check\n\nRun the checks. Twice.\n');
    expect(within(dialog()).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(written).not.toHaveBeenCalled();

    codingApi.teamSkillFolder.mockResolvedValueOnce(folderDocument({ content: 'Changed by hand.\n', sha256: SHA.disk }));
    await user.click(within(notice).getByRole('button', { name: 'Reload' }));
    await waitFor(async () => expect((await editorView()).state.doc.toString()).toBe('Changed by hand.\n'));
    expect(codingApi.teamSkillFolder).toHaveBeenLastCalledWith(ITEM.id, 'SKILL.md');
    expect(within(dialog()).queryByText('Changed on disk')).toBeNull();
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

    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('Changed on disk');
    expect(within(dialog()).queryByText('Saved')).toBeNull();
    expect(view.state.doc.toString()).toBe('# Deploy check\n\nRun the checks. Twice.\n');
    // The next save sends the hash the editor read, so the sidecar refuses it over the other writer's text.
    await user.click(saveButton());
    expect(codingApi.writeTeamSkillFolder).toHaveBeenLastCalledWith(expect.objectContaining({ base_sha256: SHA.read }));
  });

  /* skill_file_changed has its own notice, above. */
  it.each([
    ['skill_source_not_found', 404, 'This skill’s source is no longer in the Skills Library.', false],
    ['skill_item_not_found', 404, 'This skill is no longer in its source.', false],
    ['skill_source_not_folder', 409, 'This source comes from a Git URL, whose files can’t be edited here.', false],
    ['skill_folder_unavailable', 409, 'The source’s folder can’t be read: it moved, isn’t a Git working tree, or its history lacks the applied commit.', true],
    ['skill_file_not_listed', 404, 'This file isn’t one of the skill folder’s editable files.', false],
    ['skill_file_invalid', 422, 'The text can’t be saved: it holds a NUL character or passes 512,000 bytes.', false],
    [null, 500, 'The local service stopped.', true],
  ] as const)('says why a save refused with %s, and offers Retry only where a later try can land', async (code, status, message, retries) => {
    const user = userEvent.setup();
    codingApi.writeTeamSkillFolder.mockRejectedValueOnce(refusal(code, code ?? 'The local service stopped.', status));
    renderEditor();
    typeAtLineEnd(await editorView(), 3, ' Twice.');
    await user.click(saveButton());

    expect(await within(dialog()).findByText(`Not saved: ${message}`)).toBeInTheDocument();
    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledTimes(1);
    const retry = within(dialog()).queryByRole('button', { name: 'Retry' });
    if (!retries) {
      expect(retry).toBeNull();
      return;
    }
    await user.click(retry!);
    expect(await within(dialog()).findByText('Saved')).toBeInTheDocument();
    expect(codingApi.writeTeamSkillFolder).toHaveBeenCalledTimes(2);
  });

  it('says why the folder read refused, with Retry only for a folder that can come back', async () => {
    codingApi.teamSkillFolder.mockRejectedValueOnce(refusal('skill_item_not_found', 'skill_item_not_found', 404));
    renderEditor();
    expect(await within(dialog()).findByText('This skill is no longer in its source.')).toBeInTheDocument();
    expect(within(dialog()).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(saveButton()).toBeDisabled();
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
    expect(screen.queryByRole('dialog', { name: 'deploy-check' })).toBeNull();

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
      'SKILL.md in deploy-check wasn’t saved: The text can’t be saved: it holds a NUL character or passes 512,000 bytes.',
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
