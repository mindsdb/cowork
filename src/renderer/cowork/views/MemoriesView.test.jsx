import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  fetchMemory: vi.fn(),
  fetchMemoryCapabilities: vi.fn(),
  resetMemory: vi.fn(),
  saveMemory: vi.fn(),
  deleteMemory: vi.fn(),
}));
vi.mock('../api', async (importOriginal) => ({ ...(await importOriginal()), ...api }));
// Hosted: an entry with no capability from the server is read only.
vi.mock('../../platform/host', async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, host: { ...real.host, isWeb: true } };
});

import { ToastProvider } from '../components/ui/Toast';
import MemoriesView from './MemoriesView';
import { groupMemoryItems } from '../lib/memoryTransform';

const WRITABLE = { canEdit: true, canDelete: true };
const READ_ONLY = { canEdit: false, canDelete: false };
const PROJECTS = [{ id: 'project-1', name: 'billing', display_name: 'Billing team' }];
const rules = {
  scope: 'project', project_id: 'project-1', category: 'rules', content: 'Original rules.', capabilities: WRITABLE,
};
// Another member's memory in the same project.
const lessons = { ...rules, category: 'lessons', content: 'Lessons from a teammate.', capabilities: READ_ONLY };

const serve = (items, projects = PROJECTS) => api.fetchMemory.mockResolvedValue(groupMemoryItems(items, projects));
const show = (projects = PROJECTS) => render(<ToastProvider><MemoriesView projects={projects} /></ToastProvider>);
const openMenu = async (label, item) => {
  fireEvent.click(await screen.findByRole('button', { name: label }));
  return screen.findByRole('menuitem', { name: item });
};

beforeEach(() => {
  vi.clearAllMocks();
  serve([rules, lessons]);
  api.saveMemory.mockResolvedValue({});
  api.deleteMemory.mockResolvedValue({ status: 'deleted' });
  api.fetchMemoryCapabilities.mockResolvedValue({ canReset: false });
  api.resetMemory.mockResolvedValue({ removed: true });
});

describe('MemoriesView list', () => {
  it('shows each memory on its own row, grouped by where it applies', async () => {
    serve([rules, {
      scope: 'global', category: 'rules', capabilities: WRITABLE,
      content: '# Rules\n\n## Always\n- Use **tables**. <!-- source:user ts:2025-03-01 -->\n- Be brief. <!-- source:user ts:2025-03-09 -->\n\n## Never\n- Send an email.\n- Never call.',
    }]);
    show();
    expect(await screen.findByText('Use tables.')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Global', 'Billing team']);
    expect(screen.getByText('Mar 9, 2025')).toBeInTheDocument();
    // Newest first, and a rule under "Never" says so once.
    expect([...document.querySelectorAll('[data-memory] [data-item-activator]')].map((b) => b.textContent))
      .toEqual(['Be brief.', 'Use tables.', 'Never: Send an email.', 'Never call.', 'Original rules.']);
  });

  it('leaves out a file, and a project, with nothing in it', async () => {
    serve([{ ...rules, scope: 'global', project_id: null }, { ...rules, content: '# Rules\n\n## Always\n' }]);
    show();
    await screen.findByText('Original rules.');
    expect(screen.queryByText('Billing team')).toBeNull();
  });

  it('names a project the caller cannot see without its id', async () => {
    serve([rules], []);
    show([]);
    expect(await screen.findByText('Project memory')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/null|project-1/);
  });

  it('offers search and a filter only on a long list, and drops them once it is short', async () => {
    const notes = Array.from({ length: 8 }, (_, i) => `- Note ${i}`);
    serve([{ ...rules, content: notes.join('\n') }, lessons]);
    show();
    fireEvent.change(await screen.findByPlaceholderText('Search memories'), { target: { value: 'note 3' } });
    expect(screen.getByText('Note 3')).toBeInTheDocument();
    expect(screen.queryByText('Note 4')).toBeNull();

    api.deleteMemory.mockResolvedValue({});
    fireEvent.click(await openMenu('More actions for Note 3', 'Delete'));
    const short = [{ ...rules, content: notes.filter((_, i) => i !== 3).join('\n') }, lessons];
    api.saveMemory.mockImplementation(async () => { serve(short); });
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Note 4')).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('Search memories')).toBeNull();
  });

  it('explains what memories are when nothing is remembered', async () => {
    serve([]);
    show();
    expect(await screen.findByText('Nothing remembered yet')).toBeInTheDocument();
    expect(screen.getByText(/Remember that our weeks start on Monday/)).toBeInTheDocument();
  });

  it('says a failed load failed, and loads again on Retry', async () => {
    api.fetchMemory.mockRejectedValueOnce(new Error('Server is down'));
    show();
    expect(await screen.findByText('Server is down')).toBeInTheDocument();
    expect(screen.queryByText('Nothing remembered yet')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByText('Original rules.')).toBeInTheDocument();
    expect(screen.queryByText('Server is down')).toBeNull();
  });
});

describe('MemoriesView editing', () => {
  const two = { ...rules, content: '- Original rules. <!-- ts:2025-03-01 -->\n- Keep me.' };
  const startEdit = async (text) => {
    const row = await screen.findByRole('button', { name: text });
    row.focus();
    fireEvent.click(row);
    return screen.findByRole('textbox', { name: 'Memory' });
  };
  const type = (box, value) => fireEvent.change(box, { target: { value } });
  const saved = (content, projectId = 'project-1') => ({ scope: 'Project', category: 'rules', content, projectId });

  it('changes one memory in a modal and keeps the rest of the file', async () => {
    serve([two, lessons]);
    show();
    const box = await startEdit('Original rules.');
    expect(screen.getByRole('dialog', { name: 'Edit memory' })).toHaveTextContent('Billing team · Rule');
    await waitFor(() => expect(box).toHaveFocus());
    type(box, 'Updated rules.');
    const content = two.content.replace('Original', 'Updated');
    api.saveMemory.mockImplementation(async () => { serve([{ ...two, content }, lessons]); });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    const row = await screen.findByRole('button', { name: 'Updated rules.' });
    expect(api.saveMemory).toHaveBeenCalledWith(saved(content));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(row).toHaveFocus());
  });

  it('saves into the file as it is now, not as it was when the page loaded', async () => {
    serve([two]);
    show();
    type(await startEdit('Original rules.'), 'Updated rules.');
    const grown = `- Learned meanwhile.\n${two.content}`;
    serve([{ ...two, content: grown }]);
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    await waitFor(() => expect(api.saveMemory).toHaveBeenCalledWith(saved(grown.replace('Original', 'Updated'))));
    expect(api.fetchMemory).toHaveBeenLastCalledWith(undefined, { forceFresh: true });
  });

  it('does not save over a memory the agent changed meanwhile', async () => {
    show();
    type(await startEdit('Original rules.'), 'Updated rules.');
    serve([{ ...rules, content: 'Rewritten by the agent.' }]);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('This memory has changed'));
    expect(api.saveMemory).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('Updated rules.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Rewritten by the agent.')).toBeInTheDocument();
  });

  it('writes the right project when two unnamed ones share a label', async () => {
    serve([rules, { ...rules, project_id: 'project-2', content: 'Answer in pallets.' }], []);
    show([]);
    type(await startEdit('Answer in pallets.'), 'Answer in crates.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveMemory).toHaveBeenCalledWith(saved('Answer in crates.', 'project-2')));
  });

  it('closes on Cancel or Escape without saving', async () => {
    show();
    type(await startEdit('Original rules.'), 'Draft');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const box = await startEdit('Original rules.');
    expect(box).toHaveValue('Original rules.');
    fireEvent.keyDown(box, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(api.saveMemory).not.toHaveBeenCalled();
  });

  it('keeps the draft open when the save fails', async () => {
    api.saveMemory.mockRejectedValue(new Error('No room left'));
    show();
    type(await startEdit('Original rules.'), 'Updated rules.');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('No room left')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Updated rules.')).toBeInTheDocument();
  });

  it('deletes one memory only after the person confirms', async () => {
    serve([two]);
    show();
    fireEvent.click(await openMenu('More actions for Original rules.', 'Delete'));
    const dialog = await screen.findByRole('dialog', { name: 'Delete this memory?' });
    expect(dialog).toHaveTextContent('Original rules.');
    expect(api.saveMemory).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.saveMemory).toHaveBeenCalledWith(saved('- Keep me.')));
    expect(api.deleteMemory).not.toHaveBeenCalled();
  });

  it('clears the file with its last memory', async () => {
    serve([{ ...rules, content: '# Rules\n\n## Always\n- Original rules.' }]);
    show();
    fireEvent.click(await openMenu('More actions for Original rules.', 'Delete'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteMemory).toHaveBeenCalledWith({
      scope: 'Project', category: 'rules', projectId: 'project-1',
    }));
    expect(api.saveMemory).not.toHaveBeenCalled();
  });
});

describe('MemoriesView permissions', () => {
  const own = { scope: 'global', category: 'profile', content: 'Favorite part P-1111.', capabilities: { canEdit: false, canDelete: true } };
  const undecided = { ...rules };
  delete undecided.capabilities;

  it.each([
    ['one marked read only', lessons, 'Read only. Only the memory author'],
    ['one with no decision from the server', undecided, 'Read only. Only the memory author'],
    ['the deployment\'s rules', { ...rules, scope: 'managed', project_id: null, capabilities: WRITABLE }, 'Your operator sets these rules for everyone'],
  ])('offers no action on %s and says why', async (_, item, note) => {
    serve([item]);
    show();
    const text = await screen.findByText(item.content);
    expect(text.closest('button')).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent(note);
    expect(screen.queryByRole('button', { name: /More actions/ })).toBeNull();
  });

  it('says which memories are read only when only some are', async () => {
    show();
    expect(await screen.findByRole('note')).toHaveTextContent('Lessons: Read only.');
  });

  it('lets a person delete, not edit, memory saved for them automatically', async () => {
    serve([own]);
    show();
    expect(await screen.findByRole('note')).toHaveTextContent('Yours alone. Cowork saves this on its own');
    expect(screen.queryByRole('button', { name: 'Favorite part P-1111.' })).toBeNull();
    fireEvent.click(await openMenu('More actions for Global', 'Delete Profile'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteMemory).toHaveBeenCalledWith({ scope: 'Global', category: 'profile', projectId: null }));
  });
});

describe('MemoriesView reset', () => {
  const askReset = async () => {
    api.fetchMemoryCapabilities.mockResolvedValue({ canReset: true });
    show();
    fireEvent.click(await openMenu('More actions', 'Reset my memory'));
    return screen.findByRole('dialog');
  };

  it('resets only after the person confirms', async () => {
    const dialog = await askReset();
    expect(api.resetMemory).not.toHaveBeenCalled();
    serve([]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset my memory' }));
    expect(await screen.findByText('Your memory is reset. Nothing learned is left.')).toBeInTheDocument();
    expect(await screen.findByText('Nothing remembered yet')).toBeInTheDocument();
  });

  it('leaves the memory alone on Cancel', async () => {
    fireEvent.click(within(await askReset()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.resetMemory).not.toHaveBeenCalled();
  });

  it.each([
    ['the server carries none out', () => {}],
    ['the check fails', () => api.fetchMemoryCapabilities.mockRejectedValue(new Error('returned 500'))],
  ])('is not offered where %s', async (_, arrange) => {
    arrange();
    show();
    await screen.findByText('Original rules.');
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    expect(screen.queryByText(/returned 500/)).toBeNull();
  });
});
