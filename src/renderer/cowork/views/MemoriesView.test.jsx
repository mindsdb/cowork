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
const open = async (name) => fireEvent.click(await screen.findByRole('button', { name }));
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
  it('groups memories by where they apply and previews what each holds', async () => {
    serve([rules, { scope: 'global', category: 'profile', content: '# Profile\n- Works in **marketing**.\n- Likes tables.', capabilities: WRITABLE }]);
    show();
    expect(await screen.findByText('Works in marketing. Likes tables.')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Global', 'Billing team']);
  });

  it('opens a memory on its own page and goes back', async () => {
    show();
    await open('Rules');
    expect(screen.getByRole('heading', { level: 1, name: 'Rules' })).toBeInTheDocument();
    expect(screen.getByTestId('prompt-text')).toHaveTextContent('Original rules.');
    await open('Memories');
    expect(await screen.findByText('Lessons from a teammate.')).toBeInTheDocument();
  });

  it('names a project the caller cannot see without its id', async () => {
    serve([rules], []);
    show([]);
    expect(await screen.findByText('Project memory')).toBeInTheDocument();
    await open('Rules');
    expect(screen.getByText('Project memory')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/null|project-1/);
  });

  it('keeps a supplied legacy slug while inventory lacks its project ID', async () => {
    api.fetchMemory.mockResolvedValue({ sections: [{
      scope: 'Project', projectName: 'billing', projectId: 'project-1',
      files: [{ path: 'Project:project-1:rules', scope: 'Project', projectId: 'project-1', projectName: 'billing',
        category: 'rules', content: 'Original rules.', capabilities: WRITABLE }],
    }] });
    show([{ id: 'different-id', name: 'billing', display_name: 'Another team' }]);
    expect(await screen.findByRole('heading', { level: 2, name: 'billing' })).toBeInTheDocument();
    expect(screen.queryByText('Another team')).toBeNull();
  });

  it('offers search only on a long list, and stops filtering once the list is short', async () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ ...rules, category: `topic${i}`, content: `Note ${i}` }));
    serve(many);
    show();
    fireEvent.change(await screen.findByPlaceholderText('Search memories'), { target: { value: 'note 3' } });
    expect(screen.getByText('Note 3')).toBeInTheDocument();
    expect(screen.queryByText('Note 4')).toBeNull();

    serve(many.filter((m) => m.category !== 'topic3'));
    fireEvent.click(await openMenu('More actions for Topic3', 'Delete'));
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
  const edit = async (from, to) => {
    const box = await screen.findByDisplayValue(from);
    fireEvent.change(box, { target: { value: to } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  };

  it('saves to the opened memory, says so, and reads the list afresh', async () => {
    show();
    await open('Rules');
    await open('Edit');
    serve([{ ...rules, content: 'Updated rules.' }, lessons]);
    await edit('Original rules.', 'Updated rules.');

    await waitFor(() => expect(api.saveMemory).toHaveBeenCalledWith({
      scope: 'Project', category: 'rules', content: 'Updated rules.', projectId: 'project-1',
    }));
    // Regression: a save used to report itself in the red error banner.
    expect(await screen.findByText('Saved Rules memory.')).toBeInTheDocument();
    expect(document.querySelector('[data-type="danger"]')).toBeNull();
    expect(api.fetchMemory).toHaveBeenLastCalledWith(undefined, { forceFresh: true });
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    expect(await screen.findByTestId('prompt-text')).toHaveTextContent('Updated rules.');
  });

  it('writes the right project when two unnamed ones share a label', async () => {
    serve([rules, { ...rules, project_id: 'project-2', content: 'Answer in pallets.' }], []);
    show([]);
    fireEvent.click((await screen.findAllByRole('button', { name: 'More actions for Rules' }))[1]);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    await edit('Answer in pallets.', 'Answer in crates.');
    await waitFor(() => expect(api.saveMemory).toHaveBeenCalledWith(expect.objectContaining({
      content: 'Answer in crates.', projectId: 'project-2',
    })));
  });

  it('closes on Cancel without saving', async () => {
    show();
    await open('Rules');
    await open('Edit');
    await screen.findByDisplayValue('Original rules.');
    await open('Cancel');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.saveMemory).not.toHaveBeenCalled();
  });

  it('keeps the draft open when the save fails', async () => {
    api.saveMemory.mockRejectedValue(new Error('No room left'));
    show();
    await open('Rules');
    await open('Edit');
    await edit('Original rules.', 'Updated rules.');
    expect(await screen.findByText('No room left')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Updated rules.')).toBeInTheDocument();
  });

  it('deletes only after the person confirms, then returns to the list', async () => {
    show();
    await open('Rules');
    fireEvent.click(await openMenu('More actions', 'Delete'));
    const dialog = await screen.findByRole('dialog', { name: 'Delete "Rules" memory?' });
    expect(api.deleteMemory).not.toHaveBeenCalled();
    serve([lessons]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(api.deleteMemory).toHaveBeenCalledWith({
      scope: 'Project', category: 'rules', projectId: 'project-1',
    }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Memories' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Original rules.')).toBeNull());
  });
});

describe('MemoriesView permissions', () => {
  const own = { scope: 'global', category: 'profile', content: 'Favorite part P-1111.', capabilities: { canEdit: false, canDelete: true } };
  const undecided = { ...rules };
  delete undecided.capabilities;

  it.each([
    ['one marked read only', lessons, 'Lessons', 'Read only. Only the memory author'],
    ['one with no decision from the server', undecided, 'Rules', 'Read only. Only the memory author'],
    ['the deployment\'s rules', { ...rules, scope: 'managed', project_id: null, capabilities: WRITABLE }, 'Rules', 'Your operator sets these rules for everyone'],
  ])('offers no action on %s and says why', async (_, item, name, note) => {
    serve([item]);
    show();
    await screen.findByRole('button', { name });
    expect(screen.queryByRole('button', { name: /More actions/ })).toBeNull();
    await open(name);
    expect(screen.getByRole('note')).toHaveTextContent(note);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: /More actions/ })).toBeNull();
  });

  it('lets a person delete, not edit, memory saved for them automatically', async () => {
    serve([own]);
    show();
    await open('Profile');
    expect(screen.getByRole('note')).toHaveTextContent('Yours alone. Cowork saves this on its own');
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(await openMenu('More actions', 'Delete')).toBeInTheDocument();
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
