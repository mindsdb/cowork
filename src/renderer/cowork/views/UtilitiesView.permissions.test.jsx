import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  fetchMemory: vi.fn(),
  fetchMemoryCapabilities: vi.fn(),
  resetMemory: vi.fn(),
  saveMemory: vi.fn(),
  deleteMemory: vi.fn(),
}));

vi.mock('../api', () => ({
  deleteDatasource: vi.fn(),
  deleteMemory: (...args) => api.deleteMemory(...args),
  fetchDatasources: vi.fn(async () => ({})),
  fetchMemory: (...args) => api.fetchMemory(...args),
  fetchMemoryCapabilities: (...args) => api.fetchMemoryCapabilities(...args),
  fetchPublishable: vi.fn(async () => ({})),
  findMemoryEntry: (sections, path) => (
    (sections || []).flatMap((section) => section.files || [])
      .find((entry) => entry.path === path) || null
  ),
  labelCategory: (category) => (
    String(category || '').replace(/^./, (letter) => letter.toUpperCase())
  ),
  publishArtifact: vi.fn(),
  resetMemory: (...args) => api.resetMemory(...args),
  saveDatasource: vi.fn(),
  saveMemory: (...args) => api.saveMemory(...args),
  validateDatasource: vi.fn(),
}));
vi.mock('../lib/analytics', () => ({ trackArtifactPublished: vi.fn() }));
vi.mock('../lib/clipboard', () => ({ copyText: vi.fn() }));
vi.mock('../../platform/host', () => ({ host: { isWeb: true } }));

import UtilitiesView from './UtilitiesView';
import { groupMemoryItems } from '../lib/memoryTransform';

const entry = {
  path: 'Project:project-1:rules',
  scope: 'Project',
  projectId: 'project-1',
  projectName: 'billing',
  category: 'rules',
  content: 'Original rules.',
  capabilities: { canEdit: true, canDelete: true },
};

// A second slot in the same project owned by somebody else. The sidebar lists
// both, so the editor and the selection can point at different members' rows.
const otherMemberEntry = {
  path: 'Project:project-1:lessons',
  scope: 'Project',
  projectId: 'project-1',
  projectName: 'billing',
  category: 'lessons',
  content: 'Lessons from a teammate.',
  capabilities: { canEdit: false, canDelete: false },
};

function memoryWith(...files) {
  return {
    sections: [{
      scope: 'Project',
      projectName: 'billing',
      projectId: 'project-1',
      files,
    }],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.fetchMemory.mockResolvedValue(memoryWith(entry, otherMemberEntry));
  api.saveMemory.mockResolvedValue({ ...entry, content: 'Updated rules.' });
  api.deleteMemory.mockResolvedValue({ status: 'deleted' });
  api.fetchMemoryCapabilities.mockResolvedValue({ canReset: false });
  api.resetMemory.mockResolvedValue({ removed: true });
});

afterEach(() => {
  Reflect.deleteProperty(window, 'confirm');
});

describe('UtilitiesView shared-memory mutation refresh', () => {
  it('starts a fresh memory read after a successful save', async () => {
    render(<UtilitiesView kind="memory" />);

    fireEvent.click(await screen.findByRole('button', { name: /Rules/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Updated rules.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.saveMemory).toHaveBeenCalled());
    await waitFor(() => expect(api.fetchMemory).toHaveBeenCalledWith(
      undefined,
      { forceFresh: true },
    ));
  });
});

describe('UtilitiesView memory editor targeting', () => {
  it('writes the slot the draft was seeded from', async () => {
    render(<UtilitiesView kind="memory" />);

    fireEvent.click(await screen.findByRole('button', { name: /Rules/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Updated rules.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.saveMemory).toHaveBeenCalledWith({
      scope: 'Project',
      category: 'rules',
      content: 'Updated rules.',
      projectId: 'project-1',
    }));
  });

  // Regression: the editor stayed open when the sidebar moved, so the save
  // guard read another member's capability and refused a member's edit to
  // their own slot.
  it('leaves the editor when the sidebar moves to another members slot', async () => {
    render(<UtilitiesView kind="memory" />);

    fireEvent.click(await screen.findByRole('button', { name: /Rules/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Updated rules.' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Lessons/ }));

    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent('Read only');
    expect(api.saveMemory).not.toHaveBeenCalled();
  });

  it('keeps the editor open while the sidebar stays on the edited slot', async () => {
    render(<UtilitiesView kind="memory" />);

    fireEvent.click(await screen.findByRole('button', { name: /Rules/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Updated rules.' },
    });

    fireEvent.click(screen.getByRole('button', { name: /Rules/ }));

    expect(screen.getByRole('textbox')).toHaveValue('Updated rules.');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});

describe('UtilitiesView memory capability gates', () => {
  it('offers edit and delete on a memory the server says is writable', async () => {
    render(<UtilitiesView kind="memory" />);

    fireEvent.click(await screen.findByRole('button', { name: /Rules/ }));

    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(api.deleteMemory).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog', { name: 'Delete "Rules" memory?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(api.deleteMemory).toHaveBeenCalledWith({
      scope: 'Project',
      category: 'rules',
      projectId: 'project-1',
    }));
  });

  it('withholds edit and delete on a memory the server marked read only', async () => {
    render(<UtilitiesView kind="memory" />);

    fireEvent.click(await screen.findByRole('button', { name: /Lessons/ }));

    expect(screen.getByRole('note')).toHaveTextContent('Read only');
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });

  it('fails closed on hosted Cowork when the entry carries no capabilities', async () => {
    const undecided = { ...entry };
    delete undecided.capabilities;
    api.fetchMemory.mockResolvedValue(memoryWith(undecided));
    render(<UtilitiesView kind="memory" />);

    fireEvent.click(await screen.findByRole('button', { name: /Rules/ }));

    expect(screen.getByRole('note')).toHaveTextContent('Read only');
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });
});

describe('UtilitiesView unnamed project memory labels', () => {
  const raw = {
    scope: 'project',
    project_id: 'project-1',
    category: 'rules',
    content: 'Original rules.',
    capabilities: { canEdit: true, canDelete: true },
  };

  it('labels a project tier with no visible name in the list, selected entry and editor', async () => {
    api.fetchMemory.mockResolvedValue(groupMemoryItems([raw], []));
    render(<UtilitiesView kind="memory" />);

    expect(await screen.findByText('Project memory')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Rules/ }));
    expect(screen.getAllByText('Project memory')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getAllByText('Project memory')).toHaveLength(2);
    expect(screen.getByRole('textbox')).toHaveValue(raw.content);
    expect(document.body.textContent).not.toContain('null');
    expect(document.body.textContent).not.toContain(raw.project_id);
  });

  it('keeps a known project\'s display name', async () => {
    const projects = [{ id: raw.project_id, name: 'billing', display_name: 'Billing team' }];
    api.fetchMemory.mockResolvedValue(groupMemoryItems([raw], projects));
    render(<UtilitiesView kind="memory" projects={projects} />);

    expect(await screen.findByText('Project · Billing team')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Rules/ }));
    expect(screen.getAllByText('Project · Billing team')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getAllByText('Project · Billing team')).toHaveLength(2);
    expect(screen.queryByText('Project memory')).toBeNull();
  });

  it('edits the selected tier when two unnamed projects share the label', async () => {
    api.fetchMemory.mockResolvedValue(groupMemoryItems([
      raw,
      { ...raw, project_id: 'project-2', content: 'Answer in pallets.' },
    ], []));
    render(<UtilitiesView kind="memory" />);

    const buttons = await screen.findAllByRole('button', { name: /Rules/ });
    expect(screen.getAllByText('Project memory')).toHaveLength(2);
    fireEvent.click(buttons[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByRole('textbox')).toHaveValue('Answer in pallets.');
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Answer in crates.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(api.saveMemory).toHaveBeenCalledWith({
      scope: 'Project',
      category: 'rules',
      content: 'Answer in crates.',
      projectId: 'project-2',
    }));
  });
});

describe('UtilitiesView own memory on a deployment that saves it on its own', () => {
  const own = {
    path: 'Global:global:profile',
    scope: 'Global',
    projectId: null,
    projectName: null,
    category: 'profile',
    content: 'Favorite part P-1111.',
    capabilities: { canEdit: false, canDelete: true },
  };
  const deploymentRule = {
    path: 'Deployment:global:rules',
    scope: 'Deployment',
    projectId: null,
    projectName: null,
    category: 'rules',
    content: 'List package names only.',
    capabilities: { canEdit: false, canDelete: false },
  };
  const ownMemory = () => ({
    sections: [
      { scope: 'Global', projectName: null, projectId: null, files: [own] },
      { scope: 'Deployment', projectName: null, projectId: null, files: [deploymentRule] },
    ],
  });

  beforeEach(() => {
    api.fetchMemory.mockResolvedValue(ownMemory());
  });

  it('says the memory is the person\'s own, keeps Edit closed and lets them delete it', async () => {
    render(<UtilitiesView kind="memory" />);

    fireEvent.click(await screen.findByRole('button', { name: /Profile/ }));

    expect(screen.getByRole('note')).toHaveTextContent('Yours alone. Cowork saves this on its own');
    expect(screen.getByRole('note')).not.toHaveTextContent('organization admin');
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
    await userEvent.hover(screen.getByRole('button', { name: 'Edit' }).parentElement);
    expect(await screen.findByText('Cowork saves this memory on its own, so it can\'t be edited.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirm = await screen.findByRole('dialog', { name: /^Delete .* memory\?$/ });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(api.deleteMemory).toHaveBeenCalledWith({
      scope: 'Global',
      category: 'profile',
      projectId: null,
    }));
  });

  it('shows the deployment\'s rules read only, with no Edit or Delete', async () => {
    render(<UtilitiesView kind="memory" />);

    expect(await screen.findByText('Deployment')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Rules/ }));

    expect(screen.getByRole('note')).toHaveTextContent('Your operator sets these rules for everyone');
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('resets the whole memory only after the person confirms', async () => {
    api.fetchMemoryCapabilities.mockResolvedValue({ canReset: true });
    render(<UtilitiesView kind="memory" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Reset my memory' }));
    expect(await screen.findByText('Reset your memory?')).toBeInTheDocument();
    expect(api.resetMemory).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Reset my memory' }));

    await waitFor(() => expect(api.resetMemory).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.fetchMemory).toHaveBeenCalledWith(undefined, { forceFresh: true }));
    expect(await screen.findByText('Your memory is reset. Nothing learned is left.')).toBeInTheDocument();
  });

  it('leaves the memory alone when the person cancels the reset', async () => {
    api.fetchMemoryCapabilities.mockResolvedValue({ canReset: true });
    render(<UtilitiesView kind="memory" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Reset my memory' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.resetMemory).not.toHaveBeenCalled();
  });

  it('offers no reset where the server carries none out, or the check fails', async () => {
    const { unmount } = render(<UtilitiesView kind="memory" />);
    await screen.findByRole('button', { name: /Profile/ });
    await waitFor(() => expect(api.fetchMemoryCapabilities).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Reset my memory' })).toBeNull();
    unmount();

    api.fetchMemoryCapabilities.mockRejectedValue(new Error('API /memory/capabilities returned 500'));
    render(<UtilitiesView kind="memory" />);
    await screen.findByRole('button', { name: /Profile/ });
    await waitFor(() => expect(api.fetchMemoryCapabilities).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('button', { name: 'Reset my memory' })).toBeNull();
    expect(screen.queryByText(/returned 500/)).toBeNull();
  });
});

describe('UtilitiesView with nothing remembered (ENG-5106)', () => {
  it('explains what memories are and how to add one, instead of asking to pick one', async () => {
    api.fetchMemory.mockResolvedValue({ sections: [] });
    render(<UtilitiesView kind="memory" />);
    expect(await screen.findByText('Nothing remembered yet')).toBeTruthy();
    expect(screen.getByText(/Rules: things to always do, or never do/)).toBeTruthy();
    expect(screen.getByText(/Remember that our weeks start on Monday/)).toBeTruthy();
    expect(screen.queryByText('Pick an item on the left to read it.')).toBeNull();
  });
});
