import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/* The editor is a CodeMirror view, which its own tests cover. This one hands
   the dialog the exact text an edit would, line breaks included. */
vi.mock('../../components/markdown/LazyMarkdownEditor', () => ({
  default: ({ initialText, separator, onChange, onSave, ariaLabel }: {
    initialText: string; separator: string; onChange: (text: string) => void; onSave: () => void; ariaLabel: string;
  }) => (
    <div role="group" aria-label={ariaLabel} data-text={JSON.stringify(initialText)} data-separator={JSON.stringify(separator)}>
      <button type="button" onClick={() => onChange(initialText + 'Use full sentences.' + separator)}>Add a line</button>
      <button type="button" onClick={() => onChange(initialText)}>Undo</button>
      <button type="button" onClick={onSave}>Save shortcut</button>
    </div>
  ),
}));
vi.mock('../library/LibraryDiff', () => ({ LibraryDiff: () => <div data-testid="diff" /> }));

import { StandardDialog } from './StandardDialog';

/* A standard saved from Windows: a byte order mark, CRLF line breaks and a
   newline at the end. */
const STORED = '\uFEFF# Writing\r\n\r\nKeep articles.\r\n';

async function renderEdit(text = STORED, unreadableOnDisk = false) {
  const onSave = vi.fn(async () => null);
  render(<StandardDialog open={{ mode: 'edit', name: 'Writing register', text, unreadableOnDisk }} onSave={onSave} onClose={vi.fn()} />);
  const dialog = await screen.findByRole('dialog', { name: 'Edit Writing register' });
  return { onSave, dialog, editor: within(dialog).getByRole('group', { name: 'Writing register' }) };
}

describe('Edit on a standard', () => {
  it('opens the text without its byte order mark, with its own line break, under the standard’s name', async () => {
    const { editor } = await renderEdit();
    expect(JSON.parse(editor.dataset.text!)).toBe('# Writing\r\n\r\nKeep articles.\r\n');
    expect(JSON.parse(editor.dataset.separator!)).toBe('\r\n');
  });

  it('saves the stored text’s exact bytes around the edit: the byte order mark, each CRLF and the last newline', async () => {
    const { onSave, dialog, editor } = await renderEdit();
    fireEvent.click(within(editor).getByRole('button', { name: 'Add a line' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave).toHaveBeenCalledWith('\uFEFF# Writing\r\n\r\nKeep articles.\r\nUse full sentences.\r\n', null);
  });

  it('keeps Save off while the text is the stored text, so an unchanged edit writes no version', async () => {
    const { onSave, dialog, editor } = await renderEdit();
    const save = within(dialog).getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.click(within(editor).getByRole('button', { name: 'Save shortcut' }));

    fireEvent.click(within(editor).getByRole('button', { name: 'Add a line' }));
    expect(save).toBeEnabled();
    fireEvent.click(within(editor).getByRole('button', { name: 'Undo' }));
    expect(save).toBeDisabled();
    fireEvent.click(within(editor).getByRole('button', { name: 'Save shortcut' }));
    expect(onSave).not.toHaveBeenCalled();
  });

  /* The row says a save replaces a file on disk that is a link or not a
     regular file, so Save takes the stored text unchanged there. */
  it.each(['Save', 'Save shortcut'])('sends the unchanged text from %s when the file on disk is a link, with its exact bytes', async (button) => {
    const { onSave, dialog, editor } = await renderEdit(STORED, true);
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.click(within(editor).getByRole('button', { name: 'Add a line' }));
    fireEvent.click(within(editor).getByRole('button', { name: 'Undo' }));
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled();
    fireEvent.click(within(dialog).getByRole('button', { name: button }));
    await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith(STORED, null));
  });

  it('treats an empty standard’s Edit as a new text', async () => {
    const { onSave, dialog, editor } = await renderEdit('');
    expect(JSON.parse(editor.dataset.text!)).toBe('');
    expect(within(dialog).getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(within(editor).getByRole('button', { name: 'Add a line' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('Use full sentences.\n', null));
  });
});
