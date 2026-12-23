import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const api = vi.hoisted(() => ({
  fetchMemory: vi.fn(),
  fetchMemoryCapabilities: vi.fn(),
  resetMemory: vi.fn(),
  saveMemory: vi.fn(),
  deleteMemory: vi.fn(),
  fetchRepositoryMemory: vi.fn(),
  removeRepositoryFact: vi.fn(),
  authFetch: vi.fn(),
  removeProjectLesson: vi.fn(),
}));

/* The facts read's whole answer: each repository's facts, and each project's lessons that Cowork saved, on a card or
   by Autopilot. */
const learned = (repositories, projects = []) => ({ kind: 'read', repositories, projects });

vi.mock('../api', () => ({
  // The sidecar's facts read, for the tests that run the real fetchRepositoryMemory.
  authFetch: (...args) => api.authFetch(...args),
  BASE: 'http://localhost/api/v1',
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
vi.mock('../lib/repositoryMemory', () => ({
  fetchRepositoryMemory: (...args) => api.fetchRepositoryMemory(...args),
  removeRepositoryFact: (...args) => api.removeRepositoryFact(...args),
  removeProjectLesson: (...args) => api.removeProjectLesson(...args),
}));
vi.mock('../lib/analytics', () => ({ trackArtifactPublished: vi.fn() }));
vi.mock('../lib/clipboard', () => ({ copyText: vi.fn() }));
/* Main's word on Factory's account, not known unless a test says. */
const account = vi.hoisted(() => ({ current: null }));
vi.mock('../../platform/host', () => ({ host: {
  isWeb: true,
  getFactoryAccountState: () => account.current.host.getFactoryAccountState(),
  onFactoryAccountChanged: (cb) => account.current.host.onFactoryAccountChanged(cb),
} }));

import UtilitiesView from './UtilitiesView';
import { fakeFactoryAccount } from '../../../../tests/helpers/factoryAccount';
import i18n from '../../lib/i18n';
import { groupMemoryItems } from '../lib/memoryTransform';
import { dayAndTime } from '../lib/formatTime';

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

// The facts read's answer with these repositories.
const readFacts = (...repositories) => learned(repositories);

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
  account.current = fakeFactoryAccount(null);
  vi.clearAllMocks();
  api.fetchMemory.mockResolvedValue(memoryWith(entry, otherMemberEntry));
  api.saveMemory.mockResolvedValue({ ...entry, content: 'Updated rules.' });
  api.deleteMemory.mockResolvedValue({ status: 'deleted' });
  api.fetchMemoryCapabilities.mockResolvedValue({ canReset: false });
  api.resetMemory.mockResolvedValue({ removed: true });
  api.fetchRepositoryMemory.mockResolvedValue(readFacts());
  api.removeRepositoryFact.mockResolvedValue(4);
  api.removeProjectLesson.mockResolvedValue(5);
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

  it('keeps a supplied legacy slug while inventory lacks its project ID', async () => {
    api.fetchMemory.mockResolvedValue(memoryWith(entry));
    const unrelated = [{ id: 'different-id', name: 'billing', display_name: 'Another team' }];
    render(<UtilitiesView kind="memory" projects={unrelated} />);
    expect(await screen.findByText('Project · billing')).toBeVisible();
    expect(screen.queryByText('Project · Another team')).toBeNull();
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

it('answers an outside edit in its own Memories slot with no work item, and keeps the user selection', async () => {
  const change = { ask_id: 'outside-1', kind: 'memory_change', project_id: entry.projectId, work_item_id: null,
    session_id: null, state: 'open', storeEpoch: 1, opened_at: new Date().toISOString(), answerable_in: ['inbox'],
    memory_change: { scope: 'project', slot: 'rules', external_version_id: '2', initial_snapshot: false, diff: '' } };
  const inbox = { asks: [{ ...change, ask_id: 'other', project_id: 'another-project' }, change],
    answer: vi.fn(), load: { snapshot: { epoch: 1, work_items: [] }, retry: vi.fn() } };
  const view = render(<UtilitiesView kind="memory" factoryInbox={inbox} />);
  expect(await screen.findByRole('heading', { name: 'Your rules changed outside Cowork' })).toBeVisible();
  expect(screen.getAllByRole('button', { name: 'Keep' })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: /Lessons/ }));
  // The slot switch renders after the click, not inside it; on a loaded CI
  // runner the Rules card can still be on screen for the next assertion.
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull());
  fireEvent.click(screen.getAllByRole('button', { name: /Rules/ })[0]);
  fireEvent.click(await screen.findByRole('button', { name: 'Keep' }));
  expect(inbox.answer).toHaveBeenCalledWith('outside-1', { decision: 'keep', external_version_id: '2' });
  view.rerender(<UtilitiesView kind="memory" factoryInbox={{ ...inbox, asks: [] }} />);
  expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
  await waitFor(() => expect(api.fetchMemory).toHaveBeenCalledWith(undefined, { forceFresh: true }));
});

it.each([
  ['global', 'profile', 'Global'],
  ['managed', 'rules', 'Deployment'],
  ['project', 'lessons', 'Project · Billing team'],
])('keeps an unlisted %s slot reachable with no work items until answered', async (scope, slot, label) => {
  api.fetchMemory.mockResolvedValue({ sections: [] });
  const projects = [{ id: 'project-1', name: 'billing', display_name: 'Billing team' }];
  const change = { ask_id: 'deleted', kind: 'memory_change', project_id: 'project-1', state: 'open',
    storeEpoch: 1, opened_at: new Date().toISOString(), answerable_in: ['inbox'],
    memory_change: { scope, slot, external_version_id: '3', initial_snapshot: false, diff: '' } };
  const inbox = { asks: [change], answer: vi.fn(), load: { snapshot: { epoch: 1, work_items: [] }, retry: vi.fn() } };
  const view = render(<UtilitiesView kind="memory" projects={projects} factoryInbox={inbox} />);
  expect(await screen.findByRole('button', { name: 'Keep' })).toBeEnabled();
  expect(screen.getByText(label)).toBeVisible();
  expect(screen.getByRole('button', { name: new RegExp(slot, 'i') })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  if (scope === 'managed') expect(screen.queryByRole('button', { name: 'Revert' })).toBeNull();
  else expect(screen.getByRole('button', { name: 'Revert' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
  expect(inbox.answer).toHaveBeenCalledWith('deleted', { decision: 'keep', external_version_id: '3' });
  view.rerender(<UtilitiesView kind="memory" projects={projects} factoryInbox={{ ...inbox, asks: [] }} />);
  expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
  expect(screen.getByText('Nothing remembered yet')).toBeVisible();
});

it('lists no slot for an outside edit of a standard', async () => {
  api.fetchMemory.mockResolvedValue({ sections: [] });
  const change = { ask_id: 'standard', kind: 'memory_change', project_id: 'project-1', state: 'open',
    storeEpoch: 1, opened_at: new Date().toISOString(), answerable_in: ['inbox'],
    memory_change: { scope: 'standards', slot: 'coding', external_version_id: '3', initial_snapshot: false, diff: '' } };
  const inbox = { asks: [change], answer: vi.fn(), load: { snapshot: { epoch: 1, work_items: [] }, retry: vi.fn() } };
  render(<UtilitiesView kind="memory" factoryInbox={inbox} />);
  expect(await screen.findByText('Nothing remembered yet')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Keep' })).toBeNull();
  expect(screen.queryByRole('button', { name: /coding/i })).toBeNull();
});

it('shows a pending decision once on an existing, empty project slot', async () => {
  api.fetchMemory.mockResolvedValue(memoryWith({ ...entry, content: '' }));
  const change = { ask_id: 'empty', kind: 'memory_change', project_id: entry.projectId, state: 'open',
    storeEpoch: 1, opened_at: new Date().toISOString(), answerable_in: ['inbox'],
    memory_change: { scope: 'project', slot: 'rules', external_version_id: '4', initial_snapshot: true, diff: '' } };
  const inbox = { asks: [change], answer: vi.fn(), load: { snapshot: { epoch: 1, work_items: [] }, retry: vi.fn() } };
  render(<UtilitiesView kind="memory" factoryInbox={inbox} />);
  expect(await screen.findByRole('button', { name: 'Keep' })).toBeEnabled();
  expect(screen.getAllByRole('button', { name: 'Rules' })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Edit' })).toBeEnabled();
});

it('targets identical pending slots by project ID and hides unavailable project slugs', async () => {
  const projects = [
    { id: 'one', name: 'first-slug', display_label: 'Shared name' },
    { id: 'two', name: 'second-slug', display_label: 'Shared name' },
  ];
  api.fetchMemory.mockResolvedValue({ sections: [
    { scope: 'Project', projectId: 'unavailable', projectName: 'hidden-slug', files: [] },
  ] });
  const askFor = projectId => ({ ask_id: 'outside-' + projectId, kind: 'memory_change', project_id: projectId,
    state: 'open', storeEpoch: 1, opened_at: new Date().toISOString(), answerable_in: ['inbox'],
    memory_change: { scope: 'project', slot: 'rules', external_version_id: '3', initial_snapshot: false, diff: '' } });
  const inbox = { asks: ['one', 'two', 'unavailable'].map(askFor), answer: vi.fn(),
    load: { snapshot: { epoch: 1, work_items: [] }, retry: vi.fn() } };
  render(<UtilitiesView kind="memory" projects={projects} factoryInbox={inbox} />);
  const named = await screen.findAllByText('Project · Shared name');
  expect(named).toHaveLength(2);
  const unknown = screen.getByText('Project memory');
  expect(document.body).not.toHaveTextContent(/first-slug|second-slug|hidden-slug/);
  for (const [heading, id] of [[named[0], 'one'], [named[1], 'two'], [unknown, 'unavailable']]) {
    const rules = within(heading.parentElement.parentElement).getByRole('button', { name: 'Rules' });
    fireEvent.click(rules);
    // The slot switch renders after the click: on a loaded runner, Keep can still be the last slot's card.
    await waitFor(() => expect(rules).toHaveClass('active'));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep' }));
    expect(inbox.answer).toHaveBeenLastCalledWith('outside-' + id, { decision: 'keep', external_version_id: '3' });
  }
});

const outsideRules = {
  ask_id: 'outside-rules', kind: 'memory_change', project_id: entry.projectId, state: 'open',
  opened_at: '2026-12-07T12:00:00Z', storeEpoch: 1, answerable_in: ['inbox'],
  memory_change: { scope: 'project', slot: 'rules', external_version_id: '2', initial_snapshot: true, diff: '' },
};

function outsideInbox(asks = [outsideRules]) {
  return { asks, answer: vi.fn(), load: { retry: vi.fn(), snapshot: { epoch: 1, work_items: [] } } };
}

it.each(['here', 'another view'])('preserves typing and requires review of the restored text after Revert from %s', async source => {
  const inbox = outsideInbox();
  const tree = render(<UtilitiesView kind="memory" factoryInbox={inbox} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Original rules. My draft.' } });

  if (source === 'here') {
    fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
    expect(inbox.answer).toHaveBeenCalledWith(outsideRules.ask_id, { decision: 'revert', external_version_id: '2' });
  }
  api.fetchMemory.mockResolvedValue(memoryWith({ ...entry, content: 'Restored rules.' }));
  tree.rerender(<UtilitiesView kind="memory" factoryInbox={{ ...inbox, asks: [] }} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Restored rules.');
  expect(screen.getByRole('textbox')).toHaveValue('Original rules. My draft.');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Restored rules. My draft.' } });
  fireEvent.click(screen.getByRole('button', { name: 'I reviewed the current file' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.saveMemory).toHaveBeenCalledWith(expect.objectContaining({ content: 'Restored rules. My draft.' })));
});

it('moves an untouched draft to the file a decision restored, so Save cannot write the discarded line', async () => {
  const inbox = outsideInbox();
  const tree = render(<UtilitiesView kind="memory" factoryInbox={inbox} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  expect(screen.getByRole('textbox')).toHaveValue('Original rules.');
  api.fetchMemory.mockResolvedValue(memoryWith({ ...entry, content: 'Restored rules.' }));
  tree.rerender(<UtilitiesView kind="memory" factoryInbox={{ ...inbox, asks: [] }} />);
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('Restored rules.'));
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Restored rules. Added now.' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(api.saveMemory).toHaveBeenCalledWith(expect.objectContaining({ content: 'Restored rules. Added now.' })));
});

it('serves the pending slot after the listing times out', async () => {
  api.fetchMemory.mockRejectedValueOnce(new DOMException('signal is aborted without reason', 'AbortError'));
  const inbox = outsideInbox();
  render(<UtilitiesView kind="memory" factoryInbox={inbox} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Memories took too long to load.');
  fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
  expect(inbox.answer).toHaveBeenCalledWith(outsideRules.ask_id, { decision: 'keep', external_version_id: '2' });
});

it('serves the pending slot while listing fails, retries, and keeps the slot selected through its answer', async () => {
  api.fetchMemory.mockRejectedValueOnce(new Error('Listing unavailable'));
  const inbox = outsideInbox();
  const tree = render(<UtilitiesView kind="memory" factoryInbox={inbox} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Listing unavailable');
  expect(screen.getByRole('button', { name: 'Keep' })).toBeEnabled();
  tree.rerender(<UtilitiesView kind="memory" factoryInbox={{
    ...inbox, asks: [{ ...outsideRules, refused_at: outsideRules.opened_at }],
  }} />);
  expect(screen.getByRole('note')).toHaveTextContent('An answer came from outside this window.');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('button', { name: 'Edit' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
  tree.rerender(<UtilitiesView kind="memory" factoryInbox={{ ...inbox, asks: [] }} />);
  expect(await screen.findByText('Original rules.')).toBeVisible();
  expect(screen.queryByText('Pick an item on the left to read it.')).toBeNull();
});

it('keeps a selected pending project when a retry supplies a differently ordered listing', async () => {
  let finishListing;
  api.fetchMemory.mockRejectedValueOnce(new Error('Listing unavailable'))
    .mockImplementationOnce(() => new Promise(resolve => { finishListing = resolve; }));
  const secondAsk = { ...outsideRules, ask_id: 'second', project_id: 'project-2' };
  const projects = [{ id: entry.projectId, name: 'first' }, { id: 'project-2', name: 'second' }];
  const inbox = outsideInbox([outsideRules, secondAsk]);
  render(<UtilitiesView kind="memory" factoryInbox={inbox} projects={projects} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  const secondSection = screen.getByText('Project · second').parentElement.parentElement;
  const selectedButton = within(secondSection).getByRole('button', { name: 'Rules' });
  fireEvent.click(selectedButton);
  finishListing(groupMemoryItems([
    { scope: 'project', project_id: 'project-2', category: 'rules', content: 'Second project rules.' },
  ], projects));
  expect(await screen.findByText('Second project rules.')).toBeVisible();
  expect(within(secondSection).getByRole('button', { name: 'Rules' })).toBe(selectedButton);
  fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
  expect(inbox.answer).toHaveBeenCalledWith('second', { decision: 'keep', external_version_id: '2' });
});

describe('UtilitiesView repository facts', () => {
  const source = {
    agent: 'build-12', work_item_id: '00000012-0000-4000-8000-000000000012', work_item_title: 'Fix the export', session_id: 's-1',
    at: new Date(Date.now() - 12 * 60_000).toISOString(), command: 'uv run pytest -x', saved_by: 'card',
  };
  const server = {
    key: 'github.com/mindsdb/cowork-server', name: 'cowork-server', version: 3, facts: [
      { id: 'a'.repeat(64), text: 'Run the tests with uv run pytest -x.', source },
      { id: 'b'.repeat(64), text: 'Migrations live in alembic/.', source: { ...source, work_item_title: null, command: null, saved_by: 'automatically' } },
      /* The sidecar sends a line added outside Cowork with the time of the first version in the newest unbroken
         run of versions that reached the file and hold the line, and no time while the newest such version
         lacks it. */
      { id: 'c'.repeat(64), text: 'Release from the staging branch.', source: {
        agent: null, work_item_id: null, work_item_title: null, session_id: null,
        at: new Date(Date.now() - 3 * 60 * 60_000).toISOString(), command: null, saved_by: 'outside' } },
    ],
  };
  const empty = { key: 'github.com/mindsdb/anton', name: 'anton', version: null, facts: [] };
  const factItem = (text) => screen.getByText(text).closest('li');
  const removeButton = (text) => within(factItem(text)).getByRole('button', { name: `Remove fact: ${text}` });
  const section = (name) => screen.getByText(`Repository · ${name}`).closest('.section-label').parentElement;
  // A repository's facts open in the main panel from its one Facts entry.
  const openFacts = async (name) => {
    await screen.findByText(`Repository · ${name}`);
    fireEvent.click(within(section(name)).getByRole('button', { name: 'Facts' }));
  };
  /* Repository facts live in the Factory's store, so Memories reads them only with the Factory's inbox. */
  const storeAt = ({ fileRead = 1, saved = [], asks = [] } = {}) => ({
    asks, answer: vi.fn(),
    load: { snapshot: { epoch: 1, work_items: [], recent_rule_saves: saved.map(ask_id => ({ ask_id })) }, fileRead, retry: vi.fn() },
  });
  // An open outside edit of a repository's facts.
  const repositoryChange = (repo, ask_id) => ({ ask_id, kind: 'memory_change', project_id: 'project-1', state: 'open',
    storeEpoch: 1, opened_at: new Date().toISOString(), answerable_in: ['inbox'],
    memory_change: { scope: 'repository', repo, slot: 'lessons', external_version_id: '5', initial_snapshot: false, diff: '' } });

  it('lists one section per repository after the project sections, and opens its facts with where each came from', async () => {
    api.fetchMemory.mockResolvedValue({ sections: [
      { scope: 'Global', projectName: null, projectId: null, files: [{ ...entry, scope: 'Global', projectId: null, path: 'Global:global:profile', category: 'profile' }] },
      ...memoryWith(entry).sections,
    ] });
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server, empty));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    expect(await screen.findByText('Repository · cowork-server')).toBeTruthy();
    const headings = Array.from(document.querySelectorAll('.section-label > span:first-child'), node => node.textContent);
    expect(headings).toEqual(['Global', 'Project · billing', 'Repository · cowork-server', 'Repository · anton']);
    // The count sits in the section header; the facts stay out of the left column.
    expect(within(section('cowork-server')).getByText('3')).toBeTruthy();
    expect(within(section('anton')).getByText('0')).toBeTruthy();
    expect(screen.getByText('Repository · cowork-server')).toHaveAttribute('title', server.key);
    // Each Facts entry says whose facts it opens.
    expect(within(section('cowork-server')).getByRole('button', { name: 'Facts' }))
      .toHaveAccessibleDescription('Repository · cowork-server');
    expect(within(section('anton')).getByRole('button', { name: 'Facts' })).toHaveAccessibleDescription('Repository · anton');
    expect(screen.queryByText('Run the tests with uv run pytest -x.')).toBeNull();

    await openFacts('cowork-server');
    expect(within(section('cowork-server')).getByRole('button', { name: 'Facts' })).toHaveAttribute('aria-current', 'page');
    expect(document.querySelectorAll('.recent-item.active')).toHaveLength(1);
    const at = dayAndTime(source.at);
    const first = factItem('Run the tests with uv run pytest -x.');
    expect(first.closest('ul')).toHaveClass('memory-lines');
    expect(first.querySelector('.memory-line__source').textContent)
      .toBe(`build-12 on Fix the export · ${at} · from uv run pytest -x`);
    // The row truncates only the agent and work item; the time and the command sit apart and stay whole, and
    // the title keeps the whole text.
    expect(first.querySelector('.memory-line__lead').textContent).toBe('build-12 on Fix the export');
    expect(first.querySelector('.memory-line__rest').textContent).toBe(` · ${at} · from uv run pytest -x`);
    expect(first.querySelector('.memory-line__source'))
      .toHaveAttribute('title', `build-12 on Fix the export · ${at} · from uv run pytest -x`);
    expect(within(first).getByText('uv run pytest -x', { selector: 'code' })).toHaveClass('inline-code-chip');
    const second = factItem('Migrations live in alembic/.');
    expect(second.querySelector('.memory-line__source').textContent).toBe(`build-12 on 00000012 · ${at}`);
    const outside = factItem('Release from the staging branch.');
    const added = `Added outside Cowork · ${dayAndTime(server.facts[2].source.at)}`;
    expect(outside.querySelector('.memory-line__source').textContent).toBe(added);
    expect(outside.querySelector('.memory-line__source')).toHaveAttribute('title', added);
    // Each Remove names the fact it removes.
    for (const fact of server.facts) expect(removeButton(fact.text)).toHaveTextContent('Remove');
    expect(screen.getAllByRole('button', { name: /^Remove fact: / })).toHaveLength(3);
    expect(screen.queryAllByRole('textbox')).toHaveLength(0);

    await openFacts('anton');
    expect(screen.getByText('No facts yet.')).toBeTruthy();
    expect(screen.queryByText('Run the tests with uv run pytest -x.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Rules/ }));
    expect(screen.queryByText('No facts yet.')).toBeNull();
  });

  it('draws the command in the order the locale\'s message puts it, in the row and in its title', async () => {
    const english = i18n.getResource('en', 'library', 'memory.repository.fromCommand');
    i18n.addResource('en', 'library', 'memory.repository.fromCommand', '{command} (ran)');
    onTestFinished(() => i18n.addResource('en', 'library', 'memory.repository.fromCommand', english));
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await openFacts('cowork-server');
    const at = dayAndTime(source.at);
    const first = factItem('Run the tests with uv run pytest -x.');
    expect(first.querySelector('.memory-line__rest').textContent).toBe(` · ${at} · uv run pytest -x (ran)`);
    expect(first.querySelector('.memory-line__rest > code.inline-code-chip')).toHaveTextContent('uv run pytest -x');
    expect(first.querySelector('.memory-line__source'))
      .toHaveAttribute('title', `build-12 on Fix the export · ${at} · uv run pytest -x (ran)`);
  });

  it('names the owner when two repositories share a name, and keeps each key as the title', async () => {
    const upstream = { ...empty, key: 'github.com/mindsdb/cowork', name: 'cowork',
      facts: [{ ...server.facts[0], text: 'Build with npm run build.' }] };
    const fork = { ...empty, key: 'github.com/alice/cowork', name: 'cowork' };
    api.fetchMemory.mockResolvedValue({ sections: [] });
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(upstream, fork, server));
    const inbox = storeAt({ asks: [repositoryChange(fork.key, 'outside-fork')] });
    render(<UtilitiesView kind="memory" factoryInbox={inbox} />);
    expect(await screen.findByText('Repository · mindsdb/cowork')).toHaveAttribute('title', upstream.key);
    expect(screen.getByText('Repository · alice/cowork')).toHaveAttribute('title', fork.key);
    // A name no other repository has stays short.
    expect(screen.getByText('Repository · cowork-server')).toHaveAttribute('title', server.key);
    expect(within(section('alice/cowork')).getByRole('button', { name: 'Facts' }))
      .toHaveAccessibleDescription('Repository · alice/cowork');
    // The outside edit's card names the fork as its section does.
    await openFacts('alice/cowork');
    expect(screen.getByRole('heading', { name: 'Facts about alice/cowork changed outside Cowork' })).toBeVisible();
    await openFacts('mindsdb/cowork');
    expect(screen.getByRole('list', { name: 'Repository · mindsdb/cowork' })).toHaveTextContent('Build with npm run build.');
    expect(screen.queryByRole('heading', { name: /changed outside Cowork/ })).toBeNull();
  });

  it('draws the code spans in a fact as chips', async () => {
    api.fetchRepositoryMemory.mockResolvedValue(readFacts({ ...server, facts: [
      { ...server.facts[0], text: 'Lint with `ruff check .` before a push.' }] }));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await openFacts('cowork-server');
    expect(screen.getByText('ruff check .', { selector: 'code.inline-code-chip' })).toBeTruthy();
    expect(screen.queryByText(/`/)).toBeNull();
  });

  /* happy-dom applies a stylesheet but lays nothing out, so these pin the rules
     themselves. It keeps an element's computed style, so each look renders anew. */
  const withStyles = () => {
    const style = document.createElement('style');
    style.textContent = ['memory-lines.css', '../components/inline-code.css']
      .map(file => readFileSync(join(__dirname, file), 'utf8')).join('\n');
    document.head.append(style);
    onTestFinished(() => style.remove());
  };

  it('wraps a long command in its chip, short of the row, rather than running it under Remove', async () => {
    withStyles();
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await openFacts('cowork-server');
    const item = factItem('Run the tests with uv run pytest -x.');
    const chip = getComputedStyle(within(item).getByText('uv run pytest -x', { selector: 'code' }));
    expect([chip.whiteSpace, chip.overflowWrap]).toEqual(['normal', 'anywhere']);
    const rest = getComputedStyle(item.querySelector('.memory-line__rest'));
    expect(rest.whiteSpace).toBe('pre-wrap');
    expect(rest.maxWidth).toMatch(/^calc\(100% - /);
  });

  it.each([
    ['normal', '#67E8F9'],
    ['custom', 'rgb(234, 88, 12)'],
    ['8bit', 'rgb(234, 88, 12)'],
  ])('draws Remove and the Saved automatically tag in the %s look in Dark as %s, the board\'s cyan only in Normal', async (skin, color) => {
    withStyles();
    document.body.setAttribute('data-skin', skin);
    document.body.setAttribute('data-theme', 'dark');
    document.body.style.setProperty('--accent', 'rgb(234, 88, 12)');
    onTestFinished(() => {
      document.body.removeAttribute('data-skin');
      document.body.removeAttribute('data-theme');
      document.body.style.removeProperty('--accent');
    });
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await openFacts('cowork-server');
    expect(getComputedStyle(removeButton('Run the tests with uv run pytest -x.')).color).toBe(color);
    expect(getComputedStyle(within(factItem('Migrations live in alembic/.')).getByText('Saved automatically')).color).toBe(color);
  });

  it('removes a fact with one call, holds the button while it runs, and reads the list again', async () => {
    let finish;
    api.removeRepositoryFact.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await openFacts('cowork-server');
    const reads = api.fetchRepositoryMemory.mock.calls.length;
    api.fetchRepositoryMemory.mockResolvedValue(readFacts({ ...server, facts: server.facts.slice(1) }));
    const remove = removeButton('Run the tests with uv run pytest -x.');
    fireEvent.click(remove);
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(remove);
    finish(4);
    await waitFor(() => expect(screen.queryByText('Run the tests with uv run pytest -x.')).toBeNull());
    expect(api.removeRepositoryFact).toHaveBeenCalledOnce();
    expect(api.removeRepositoryFact).toHaveBeenCalledWith(server.key, 'a'.repeat(64));
    expect(api.fetchRepositoryMemory.mock.calls.length).toBe(reads + 1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('moves focus to the next Remove after a Remove, and to the empty list once no fact is left', async () => {
    const [first, second, third] = server.facts;
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await openFacts('cowork-server');
    api.fetchRepositoryMemory.mockResolvedValue(readFacts({ ...server, facts: [second, third] }));
    removeButton(first.text).focus();
    fireEvent.click(removeButton(first.text));
    await waitFor(() => expect(screen.queryByText(first.text)).toBeNull());
    expect(removeButton(second.text)).toHaveFocus();
    // The last fact in the list hands focus to the one before it.
    api.fetchRepositoryMemory.mockResolvedValue(readFacts({ ...server, facts: [second] }));
    removeButton(third.text).focus();
    fireEvent.click(removeButton(third.text));
    await waitFor(() => expect(screen.queryByText(third.text)).toBeNull());
    expect(removeButton(second.text)).toHaveFocus();
    api.fetchRepositoryMemory.mockResolvedValue(readFacts({ ...server, facts: [] }));
    fireEvent.click(removeButton(second.text));
    expect(await screen.findByText('No facts yet.')).toHaveFocus();
  });

  it('shows a failed removal beside the fact, keeps focus on its Remove and lets the person try again', async () => {
    let refuse;
    api.removeRepositoryFact.mockReturnValueOnce(new Promise((_resolve, reject) => { refuse = reject; }))
      .mockResolvedValue(4);
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await openFacts('cowork-server');
    const reads = api.fetchRepositoryMemory.mock.calls.length;
    const item = within(factItem('Run the tests with uv run pytest -x.'));
    const remove = removeButton('Run the tests with uv run pytest -x.');
    remove.focus();
    fireEvent.click(remove);
    // Held with aria-disabled, not disabled: Chromium moves focus off a disabled button and never returns it.
    expect(remove).toHaveAttribute('aria-disabled', 'true');
    expect(remove).not.toBeDisabled();
    expect(document.activeElement).toBe(remove);
    await act(async () => refuse(new Error('409')));
    expect(await item.findByRole('alert')).toHaveTextContent('Could not remove this fact. Try again.');
    expect(remove).not.toHaveAttribute('aria-disabled');
    expect(document.activeElement).toBe(remove);
    expect(screen.getByText('Run the tests with uv run pytest -x.')).toBeTruthy();
    expect(api.fetchRepositoryMemory.mock.calls.length).toBe(reads);
    fireEvent.click(remove);
    expect(api.removeRepositoryFact).toHaveBeenCalledTimes(2);
  });

  it("keeps a failed Remove's alert and held button in its own repository when another holds the same fact", async () => {
    const [shared] = server.facts;
    const other = { key: 'gitlab.com/mindsdb/cowork-server', name: 'cowork-server', version: 1, facts: [shared] };
    api.removeRepositoryFact.mockRejectedValue(new Error('409'));
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server, other));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await openFacts(server.key);
    fireEvent.click(removeButton(shared.text));
    expect(await within(factItem(shared.text)).findByRole('alert')).toBeTruthy();
    expect(api.removeRepositoryFact).toHaveBeenCalledWith(server.key, shared.id);
    await openFacts(other.key);
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(removeButton(shared.text)).not.toHaveAttribute('aria-disabled');
  });

  it('takes a Remove that finds the fact gone already as done: the list is read again, focus moves on, and no alert shows', async () => {
    const [first, second] = server.facts;
    api.removeRepositoryFact.mockRejectedValue(new Error('404'));
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await openFacts('cowork-server');
    const reads = api.fetchRepositoryMemory.mock.calls.length;
    // A change to the file this page never heard about took the fact out already.
    api.fetchRepositoryMemory.mockResolvedValue(readFacts({ ...server, facts: server.facts.slice(1) }));
    removeButton(first.text).focus();
    fireEvent.click(removeButton(first.text));
    await waitFor(() => expect(screen.queryByText(first.text)).toBeNull());
    expect(document.activeElement).toBe(removeButton(second.text));
    expect(api.fetchRepositoryMemory.mock.calls.length).toBe(reads + 1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('opens a repository edited outside Cowork with its card above the facts, listed or not, and adds no Global slot', async () => {
    api.fetchMemory.mockResolvedValue({ sections: [] });
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    const inbox = { asks: [repositoryChange(server.key, 'outside-server'), repositoryChange('github.com/mindsdb/anton', 'outside-anton')],
      answer: vi.fn(), load: { snapshot: { epoch: 1, work_items: [] }, retry: vi.fn() } };
    render(<UtilitiesView kind="memory" factoryInbox={inbox} />);
    const card = await screen.findByRole('heading', { name: 'Facts about cowork-server changed outside Cowork' });
    expect(card).toBeVisible();
    expect(card.compareDocumentPosition(await screen.findByText('Run the tests with uv run pytest -x.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Facts about anton changed outside Cowork' })).toBeNull();
    const headings = Array.from(document.querySelectorAll('.section-label > span:first-child'), node => node.textContent);
    expect(headings).toEqual(['Repository · cowork-server', 'Repository · anton']);
    fireEvent.click(screen.getByRole('button', { name: 'Revert' }));
    expect(inbox.answer).toHaveBeenCalledWith('outside-server', { decision: 'revert', external_version_id: '5' });
    await openFacts('anton');
    expect(screen.getByRole('heading', { name: 'Facts about anton changed outside Cowork' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Facts about cowork-server changed outside Cowork' })).toBeNull();
  });

  it('reads the memory listing and the repository facts again when the Factory store reports a change on disk', async () => {
    api.fetchMemory.mockResolvedValue({ sections: [] });
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(empty));
    const { rerender } = render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    expect(await screen.findByText('Repository · anton')).toBeTruthy();
    // An Autopilot save changes a project's lessons file and a repository's facts.
    api.fetchMemory.mockResolvedValue(memoryWith({ ...entry, content: 'A lesson Autopilot saved.' }));
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    rerender(<UtilitiesView kind="memory" factoryInbox={storeAt({ fileRead: 2 })} />);
    await openFacts('cowork-server');
    expect(await screen.findByText('Run the tests with uv run pytest -x.')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: /Rules/ }));
    expect(await screen.findByText('A lesson Autopilot saved.')).toBeTruthy();
  });

  it('reads the memory listing and the repository facts again after a card is saved and after its Undo', async () => {
    // Each read answers a new listing, as the route does.
    api.fetchMemory.mockImplementation(async () => ({ sections: [] }));
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(empty));
    const { rerender } = render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    expect(await screen.findByText('Repository · anton')).toBeTruthy();
    const listings = api.fetchMemory.mock.calls.length;
    // A card's Save sends no factory-state-changed; the card joins the recent saves.
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    rerender(<UtilitiesView kind="memory" factoryInbox={storeAt({ saved: ['rule-1'] })} />);
    await openFacts('cowork-server');
    expect(await screen.findByText('Run the tests with uv run pytest -x.')).toBeTruthy();
    expect(api.fetchMemory.mock.calls.length).toBe(listings + 1);
    // Undo takes the card out of the recent saves.
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(empty));
    rerender(<UtilitiesView kind="memory" factoryInbox={storeAt({ saved: [] })} />);
    await waitFor(() => expect(screen.queryByText('Run the tests with uv run pytest -x.')).toBeNull());
    expect(api.fetchMemory.mock.calls.length).toBe(listings + 2);
  });

  it('marks a fact an agent saved on its own under Autopilot', async () => {
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await openFacts('cowork-server');
    expect(within(factItem('Migrations live in alembic/.')).getByText('Saved automatically')).toBeTruthy();
    expect(within(factItem('Run the tests with uv run pytest -x.')).queryByText('Saved automatically')).toBeNull();
  });

  // A project's lessons as the facts read gives them, and a Lessons file the person can change holding these lines.
  const projectLessons = (version, ...lessons) => learned([], [{ project_id: 'project-1', version, lessons }]);
  const lessonsFile = (...texts) => ({ ...otherMemberEntry, capabilities: { canEdit: true, canDelete: true },
    content: texts.map(text => `- ${text}\n`).join('') });
  const removeLessonButton = (file, text) => within(within(file).getByText(text).closest('li'))
    .getByRole('button', { name: `Remove lesson: ${text}` });
  const savedLesson = { id: 'd'.repeat(64), text: 'Use the fake clock.', source: { ...source, command: null, saved_by: 'automatically' } };

  it("marks each of a project's lessons inline in its Lessons file, and removes one by its project", async () => {
    const lessons = { ...lessonsFile(),
      content: '# Lessons\n- The retry tests need the fake clock.\n- The staging API allows 10 calls a second.\n- Keep it small.\n' };
    api.fetchMemory.mockResolvedValue(memoryWith(entry, lessons));
    const automatic = { id: 'd'.repeat(64), text: 'The retry tests need the fake clock.',
      source: { ...source, command: null, saved_by: 'automatically' } };
    const fromCard = { id: 'e'.repeat(64), text: 'The staging API allows 10 calls a second.',
      source: { ...source, work_item_title: null, command: null, saved_by: 'card' } };
    api.fetchRepositoryMemory.mockResolvedValue(projectLessons(7, automatic, fromCard));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Lessons/ }));
    const file = await screen.findByRole('list', { name: 'Lessons' });
    expect(file).toHaveClass('memory-lines');
    const line = (text) => within(file).getByText(text).closest('li');
    const at = dayAndTime(source.at);

    // Autopilot's lesson: the tag, then its source, then Remove, on one row under the line.
    const saved = line('The retry tests need the fake clock.');
    expect([...saved.querySelector('.memory-line__meta').children].map(node => node.textContent))
      .toEqual(['Saved automatically', `build-12 on Fix the export · ${at}`, 'Remove']);
    // A card's lesson: its source and Remove, with no tag. A work item with no title reads as its short id.
    const carded = line('The staging API allows 10 calls a second.');
    expect(within(carded).queryByText('Saved automatically')).toBeNull();
    expect(carded.querySelector('.memory-line__source').textContent).toBe(`build-12 on 00000012 · ${at}`);
    // A lesson with no recorded source, and the file's heading, stay as written.
    expect(line('Keep it small.').querySelector('.memory-line__meta')).toBeNull();
    expect(line('# Lessons')).toHaveClass('memory-line--plain');
    expect(screen.queryByRole('region', { name: /saved automatically/i })).toBeNull();

    const reads = api.fetchRepositoryMemory.mock.calls.length;
    const listings = api.fetchMemory.mock.calls.length;
    api.fetchRepositoryMemory.mockResolvedValue(projectLessons(8, fromCard));
    // Each Remove names the lesson it removes (removeLessonButton finds it by that name).
    removeLessonButton(file, automatic.text).focus();
    fireEvent.click(removeLessonButton(file, automatic.text));
    await waitFor(() => expect(api.fetchRepositoryMemory.mock.calls.length).toBeGreaterThan(reads));
    expect(api.removeProjectLesson).toHaveBeenCalledWith('project-1', 'd'.repeat(64));
    expect(api.removeRepositoryFact).not.toHaveBeenCalled();
    expect(api.fetchMemory.mock.calls.length).toBeGreaterThan(listings);
    // Focus moves to the nearest other Remove, past any line without one.
    expect(removeLessonButton(file, fromCard.text)).toHaveFocus();
  });

  it("keeps the next lesson's Remove usable after a removal moves it up, and hands focus to the file after the last", async () => {
    const first = { id: 'd'.repeat(64), text: 'The retry tests need the fake clock.',
      source: { ...source, command: null, saved_by: 'automatically' } };
    const next = { id: 'e'.repeat(64), text: 'The staging API allows 10 calls a second.',
      source: { ...source, command: null, saved_by: 'card' } };
    api.fetchMemory.mockResolvedValue(memoryWith(entry, lessonsFile(first.text, next.text, 'Keep it small.')));
    api.fetchRepositoryMemory.mockResolvedValue(projectLessons(7, first, next));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Lessons/ }));
    const file = await screen.findByRole('list', { name: 'Lessons' });
    api.fetchMemory.mockResolvedValue(memoryWith(entry, lessonsFile(next.text, 'Keep it small.')));
    api.fetchRepositoryMemory.mockResolvedValue(projectLessons(8, next));
    fireEvent.click(removeLessonButton(file, first.text));
    await waitFor(() => expect(within(file).queryByText(first.text)).toBeNull());
    expect(removeLessonButton(file, next.text)).not.toHaveAttribute('aria-disabled');
    // The read after the last lesson with a source leaves out the project's row, as the sidecar does, so the file
    // draws as Markdown again, and focus moves from its list to the viewer that takes its place.
    api.fetchMemory.mockResolvedValue(memoryWith(entry, lessonsFile('Keep it small.')));
    api.fetchRepositoryMemory.mockResolvedValue(learned([], []));
    removeLessonButton(file, next.text).focus();
    fireEvent.click(removeLessonButton(file, next.text));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Lessons' })).toBeNull());
    await waitFor(() => expect(screen.queryByText(next.text)).toBeNull());
    const viewer = screen.getByText('Keep it small.').closest('[tabindex="-1"]');
    expect(viewer).not.toBe(document.body);
    expect(viewer).toHaveFocus();
  });

  it('shows a failed lesson removal beside the lesson', async () => {
    api.removeProjectLesson.mockRejectedValue(new Error('409'));
    api.fetchMemory.mockResolvedValue(memoryWith(entry, lessonsFile(savedLesson.text)));
    api.fetchRepositoryMemory.mockResolvedValue(projectLessons(1, savedLesson));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Lessons/ }));
    const file = await screen.findByRole('list', { name: 'Lessons' });
    const line = within(within(file).getByText(savedLesson.text).closest('li'));
    fireEvent.click(removeLessonButton(file, savedLesson.text));
    expect(await line.findByRole('alert')).toHaveTextContent('Could not remove this lesson. Try again.');
    expect(removeLessonButton(file, savedLesson.text)).not.toHaveAttribute('aria-disabled');
  });

  it("shows a failed lesson removal under its own project only, not on the same line of another project's Lessons", async () => {
    api.removeProjectLesson.mockRejectedValue(new Error('409'));
    const other = { ...lessonsFile(savedLesson.text), path: 'Project:project-2:lessons', projectId: 'project-2', projectName: 'payments' };
    api.fetchMemory.mockResolvedValue({ sections: [
      ...memoryWith(entry, lessonsFile(savedLesson.text)).sections,
      { scope: 'Project', projectName: 'payments', projectId: 'project-2', files: [other] },
    ] });
    api.fetchRepositoryMemory.mockResolvedValue(learned([], [
      { project_id: 'project-1', version: 1, lessons: [savedLesson] },
      { project_id: 'project-2', version: 1, lessons: [{ ...savedLesson, id: 'e'.repeat(64) }] },
    ]));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    const [first, second] = await screen.findAllByRole('button', { name: 'Lessons' });
    fireEvent.click(first);
    const file = await screen.findByRole('list', { name: 'Lessons' });
    fireEvent.click(removeLessonButton(file, savedLesson.text));
    expect(await within(file).findByRole('alert')).toHaveTextContent('Could not remove this lesson. Try again.');
    fireEvent.click(second);
    // The header names the project whose Lessons file is open.
    expect(screen.getAllByText('Project · payments')).toHaveLength(2);
    const shown = screen.getByRole('list', { name: 'Lessons' });
    expect(within(shown).queryByRole('alert')).toBeNull();
    fireEvent.click(removeLessonButton(shown, savedLesson.text));
    await waitFor(() => expect(api.removeProjectLesson).toHaveBeenLastCalledWith('project-2', 'e'.repeat(64)));
  });

  it('keeps the slot the person opened while a lesson’s Remove ran', async () => {
    let finish;
    api.removeProjectLesson.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    api.fetchMemory.mockResolvedValue(memoryWith(entry, lessonsFile(savedLesson.text)));
    api.fetchRepositoryMemory.mockResolvedValue(projectLessons(1, savedLesson));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Lessons' }));
    fireEvent.click(removeLessonButton(await screen.findByRole('list', { name: 'Lessons' }), savedLesson.text));
    fireEvent.click(screen.getByRole('button', { name: 'Rules' }));
    expect(screen.getByText('Original rules.')).toBeVisible();
    // The Remove ends, and the listing it reads again comes back, only after the person opened Rules.
    let listed;
    api.fetchMemory.mockReturnValueOnce(new Promise((resolve) => { listed = resolve; }));
    await act(async () => finish(5));
    await act(async () => listed(memoryWith(entry, lessonsFile())));
    expect(screen.getByText('Original rules.')).toBeVisible();
    expect(screen.queryByRole('list', { name: 'Lessons' })).toBeNull();
  });

  it('says so when the listing read after a lesson’s Remove fails', async () => {
    api.fetchMemory.mockResolvedValue(memoryWith(entry, lessonsFile(savedLesson.text)));
    api.fetchRepositoryMemory.mockResolvedValue(projectLessons(1, savedLesson));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Lessons' }));
    const file = await screen.findByRole('list', { name: 'Lessons' });
    api.fetchMemory.mockRejectedValue(new Error('API /memory returned 500'));
    fireEvent.click(removeLessonButton(file, savedLesson.text));
    expect(await screen.findByRole('status')).toHaveTextContent('Could not load your memories again. This page may be out of date.');
  });

  it('shows the sources in a Lessons file the person may not change, with no Remove', async () => {
    api.fetchMemory.mockResolvedValue(memoryWith(entry, { ...otherMemberEntry, content: `- ${savedLesson.text}\n` }));
    api.fetchRepositoryMemory.mockResolvedValue(projectLessons(1, savedLesson));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Lessons' }));
    const file = await screen.findByRole('list', { name: 'Lessons' });
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    const line = within(file).getByText(savedLesson.text).closest('li');
    expect(within(line).getByText('Saved automatically')).toBeTruthy();
    expect(line.querySelector('.memory-line__source').textContent).toBe(`build-12 on Fix the export · ${dayAndTime(source.at)}`);
    expect(within(file).queryByRole('button', { name: /^Remove lesson: / })).toBeNull();
  });

  it("shows no saved lesson's source under another project's Lessons or under Rules", async () => {
    const lesson = { id: 'd'.repeat(64), text: 'Only in project two.', source: { ...source, command: null, saved_by: 'automatically' } };
    api.fetchRepositoryMemory.mockResolvedValue(learned([], [{ project_id: 'project-2', version: 1, lessons: [lesson] }]));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    fireEvent.click(await screen.findByRole('button', { name: /Lessons/ }));
    await screen.findByText('Lessons from a teammate.');
    expect(screen.queryByText('Only in project two.')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove lesson: / })).toBeNull();
  });

  it.each([
    ['without the Factory', false],
    ['in a Factory project with no lesson Cowork saved', true],
  ])("draws a project's Lessons file as Markdown, with its heading and links, %s", async (_case, factory) => {
    api.fetchMemory.mockResolvedValue(memoryWith(entry, { ...lessonsFile(),
      content: '# Lessons\n- Runbook: https://wiki.example.com/runbook\n' }));
    // The facts read lists only another project's lessons.
    api.fetchRepositoryMemory.mockResolvedValue(learned([], [{ project_id: 'project-2', version: 1, lessons: [savedLesson] }]));
    render(<UtilitiesView kind="memory" factoryInbox={factory ? storeAt() : undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Lessons' }));
    if (factory) {
      await waitFor(() => expect(api.fetchRepositoryMemory).toHaveBeenCalled());
      await act(async () => { await api.fetchRepositoryMemory.mock.results.at(-1).value; });
    } else {
      expect(api.fetchRepositoryMemory).not.toHaveBeenCalled();
    }
    expect(await screen.findByRole('heading', { name: 'Lessons' })).toBeVisible();
    expect(screen.getByRole('link', { name: /^https:\/\/wiki\.example\.com\/runbook/ }))
      .toHaveAttribute('href', 'https://wiki.example.com/runbook');
    expect(screen.queryByRole('list', { name: 'Lessons' })).toBeNull();
  });

  it('reads no repository facts without the Factory, so a refused read shows no alert', async () => {
    // The Factory's routes refuse a desktop with nobody signed in with a 401, and the web build with a 403.
    api.fetchRepositoryMemory.mockRejectedValue(new Error('401'));
    render(<UtilitiesView kind="memory" />);
    expect(await screen.findByRole('button', { name: /Rules/ })).toBeTruthy();
    expect(api.fetchRepositoryMemory).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelector('.section-label > span[title]')).toBeNull();
  });

  /* The Factory stays offered after a sign-out, and desktop main, not the sidecar's 401, says whether Factory has
     an account. */
  it('draws no alert and no repository, and reads nothing, while main says Factory is signed out', async () => {
    account.current = fakeFactoryAccount('signed_out');
    const actual = await vi.importActual('../lib/repositoryMemory');
    api.fetchRepositoryMemory.mockImplementation(actual.fetchRepositoryMemory);
    api.authFetch.mockImplementation(async () => new Response('{"detail":"signed_in_account_required"}', { status: 401 }));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    expect(await screen.findByRole('button', { name: /Rules/ })).toBeTruthy();
    await waitFor(() => expect(api.fetchRepositoryMemory).toHaveBeenLastCalledWith(expect.any(AbortSignal), 'signed_out'));
    await act(async () => { await api.fetchRepositoryMemory.mock.results.at(-1).value; });
    /* Only the reads from before main answered, as a signed-in window reads, reached the sidecar. */
    const requests = api.authFetch.mock.calls.filter(([url]) => url === 'http://localhost/api/v1/factory/memory/repositories').length;
    expect(requests).toBe(api.fetchRepositoryMemory.mock.calls.filter(([, state]) => state !== 'signed_out').length);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.querySelector('.section-label > span[title]')).toBeNull();
  });

  it('draws the alert when the sidecar answers the read with 401 signed_in_account_required while main names the account', async () => {
    account.current = fakeFactoryAccount('signed_in');
    const actual = await vi.importActual('../lib/repositoryMemory');
    api.fetchRepositoryMemory.mockImplementation(actual.fetchRepositoryMemory);
    api.authFetch.mockResolvedValue(new Response('{"detail":"signed_in_account_required"}', { status: 401 }));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await waitFor(() => expect(api.fetchRepositoryMemory).toHaveBeenLastCalledWith(expect.any(AbortSignal), 'signed_in'));
    expect(await screen.findByText('Could not load what agents learned about your repositories and projects.')).toBeVisible();
  });

  /* An offline start can leave the desktop with no access token while the sidecar still holds the account, so
     Memories reads the facts then too. Until a read gives them, a repository listed only through its outside
     edit claims no count and no "No facts yet.". */
  it('opens an offline start\'s repository edit with its card, and draws its count and facts only once read', async () => {
    let finish;
    api.fetchMemory.mockResolvedValue({ sections: [] });
    api.fetchRepositoryMemory.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt({ asks: [repositoryChange(server.key, 'outside-server')] })} />);
    expect(await screen.findByRole('heading', { name: 'Facts about cowork-server changed outside Cowork' })).toBeVisible();
    expect(api.fetchRepositoryMemory).toHaveBeenCalled();
    expect(section('cowork-server').querySelector('.tabular-nums')).toBeNull();
    expect(screen.queryByText('No facts yet.')).toBeNull();
    await act(async () => finish(readFacts(server)));
    expect(within(section('cowork-server')).getByText('3')).toBeTruthy();
    expect(screen.getByText('Run the tests with uv run pytest -x.')).toBeTruthy();
  });

  it.each([
    ['nobody is signed in to the sidecar', () => api.fetchRepositoryMemory.mockResolvedValue({ kind: 'signedOut' }), false],
    ['the read failed', () => api.fetchRepositoryMemory.mockRejectedValue(new Error('500')), true],
  ])('claims no count and no "No facts yet." for a repository listed only through its edit while %s', async (_case, answer, alert) => {
    answer();
    api.fetchMemory.mockResolvedValue({ sections: [] });
    render(<UtilitiesView kind="memory" factoryInbox={storeAt({ asks: [repositoryChange(server.key, 'outside-server')] })} />);
    expect(await screen.findByRole('heading', { name: 'Facts about cowork-server changed outside Cowork' })).toBeVisible();
    await waitFor(() => expect(api.fetchRepositoryMemory).toHaveBeenCalled());
    await act(async () => { await api.fetchRepositoryMemory.mock.results[0].value.catch(() => {}); });
    expect(Boolean(screen.queryByText('Could not load what agents learned about your repositories and projects.'))).toBe(alert);
    expect(section('cowork-server').querySelector('.tabular-nums')).toBeNull();
    expect(screen.queryByText('No facts yet.')).toBeNull();
    // The repository is listed, so the page doesn't say it holds no memory either.
    expect(screen.queryByText('No memory entries found.')).toBeNull();
  });

  it('claims no count for a repository whose edit opens after the last read, and reads the facts again for it', async () => {
    api.fetchMemory.mockResolvedValue({ sections: [] });
    api.fetchRepositoryMemory.mockResolvedValueOnce(readFacts(server));
    const view = render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await screen.findByText('Repository · cowork-server');
    let finish;
    api.fetchRepositoryMemory.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    // The facts read again with no new memory listing, which may fail to arrive.
    api.fetchMemory.mockRejectedValue(new Error('Listing unavailable'));
    view.rerender(<UtilitiesView kind="memory" factoryInbox={storeAt({ asks: [repositoryChange(empty.key, 'outside-anton')] })} />);
    expect(await screen.findByRole('heading', { name: 'Facts about anton changed outside Cowork' })).toBeVisible();
    await waitFor(() => expect(api.fetchRepositoryMemory).toHaveBeenCalledTimes(2));
    expect(section('anton').querySelector('.tabular-nums')).toBeNull();
    expect(screen.queryByText('No facts yet.')).toBeNull();
    await act(async () => finish(readFacts(server)));
    expect(within(section('anton')).getByText('0')).toBeTruthy();
    expect(screen.getByText('No facts yet.')).toBeTruthy();
  });

  it('asks the person to pick an entry, not that nothing is remembered, when only repository facts are saved', async () => {
    api.fetchMemory.mockResolvedValue({ sections: [] });
    api.fetchRepositoryMemory.mockResolvedValue(readFacts(server));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await screen.findByText('Repository · cowork-server');
    expect(screen.getByText('Pick an item on the left to read it.')).toBeVisible();
    expect(screen.queryByText('Nothing remembered yet')).toBeNull();
    expect(screen.queryByText('No memory entries found.')).toBeNull();
  });

  it('says Cowork can\'t read a repository\'s facts file, with no count and no "No facts yet."', async () => {
    api.fetchMemory.mockResolvedValue({ sections: [] });
    api.fetchRepositoryMemory.mockResolvedValue(readFacts({ ...empty, unreadable: true }));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    await openFacts('anton');
    expect(await screen.findByRole('status')).toHaveTextContent("Cowork can't read this repository's facts file.");
    expect(section('anton').querySelector('.tabular-nums')).toBeNull();
    expect(screen.queryByText('No facts yet.')).toBeNull();
  });

  it('says a repository listed only through its edit has no facts once a read leaves it out', async () => {
    api.fetchMemory.mockResolvedValue({ sections: [] });
    render(<UtilitiesView kind="memory" factoryInbox={storeAt({ asks: [repositoryChange(server.key, 'outside-server')] })} />);
    expect(await screen.findByText('No facts yet.')).toBeTruthy();
    expect(within(section('cowork-server')).getByText('0')).toBeTruthy();
  });

  it('says when a Factory user\'s repository facts could not be read, and reads them again on Retry', async () => {
    api.fetchRepositoryMemory.mockRejectedValueOnce(new Error('500')).mockResolvedValue(readFacts(server));
    render(<UtilitiesView kind="memory" factoryInbox={storeAt()} />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load what agents learned about your repositories and projects.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Repository · cowork-server')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
