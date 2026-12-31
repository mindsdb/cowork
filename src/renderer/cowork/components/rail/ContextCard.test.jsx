import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ContextCard } from './ContextCard';
import { setOrgMode } from '../../../lib/orgMode';
import { fetchAuthenticatedResponse, openAuthenticatedResource } from '../../lib/authenticatedResource';

// Regression coverage: disconnecting a Google Drive connection (from
// Connected Apps and Data, the in-chat "Modify connection" bubble, or the
// Utilities datasource list) must invalidate this card's own Google Drive
// file list — previously nothing told it the connection (and its
// _picked_files grant) was gone, so stale files kept showing.

const apiMock = vi.hoisted(() => ({
  fetchMemory: vi.fn().mockResolvedValue({}),
  listProjectFiles: vi.fn().mockResolvedValue({ files: [] }),
  deleteMemory: vi.fn(),
  deleteProjectFile: vi.fn(),
  readProjectFile: vi.fn().mockResolvedValue({ content: 'Project guidance.' }),
  writeProjectFile: vi.fn(),
  mountProjectFilePreview: vi.fn(),
  projectFileDownloadUrl: vi.fn(() => ''),
  BASE: '/api/v1',
  fetchAttachments: vi.fn(),
  findMemoryEntry: vi.fn(),
  labelCategory: vi.fn(),
  moveAttachmentToProject: vi.fn(),
  saveMemory: vi.fn(),
  uploadAttachments: vi.fn(),
  uploadProjectFiles: vi.fn(),
  deleteAttachment: vi.fn(),
  attachmentRawUrl: vi.fn(),
  listConversationFolders: vi.fn(),
  addConversationFolder: vi.fn(),
  removeConversationFolder: vi.fn(),
  listConversationFolderFiles: vi.fn(),
  fetchConnectionToolContext: vi.fn().mockResolvedValue(null),
  ANTON_PROJECT_INSTRUCTIONS_PATH: '.anton/anton.md',
}));
const hostState = vi.hoisted(() => ({ isWeb: true, isElectron: false, isMobileShell: false }));
vi.mock('../../api', () => apiMock);
vi.mock('../../lib/authenticatedResource', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchAuthenticatedResponse: vi.fn(),
  openAuthenticatedResource: vi.fn(async () => true),
}));
vi.mock('../../../platform/host', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    get isWeb() { return hostState.isWeb; },
    get isElectron() { return hostState.isElectron; },
    host: {
      ...actual.host,
      get isWeb() { return hostState.isWeb; },
      get isElectron() { return hostState.isElectron; },
      get isMobileShell() { return hostState.isMobileShell; },
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  hostState.isWeb = true;
  hostState.isElectron = false;
  hostState.isMobileShell = false;
  setOrgMode(false);
  apiMock.fetchAttachments.mockResolvedValue({ attachments: [] });
  apiMock.listConversationFolders.mockResolvedValue({ folders: [] });
  apiMock.fetchMemory.mockResolvedValue({});
  apiMock.listProjectFiles.mockResolvedValue({ files: [] });
  apiMock.readProjectFile.mockResolvedValue({ content: 'Project guidance.' });
  apiMock.writeProjectFile.mockResolvedValue({});
  apiMock.deleteProjectFile.mockResolvedValue({ status: 'deleted' });
  apiMock.labelCategory.mockImplementation((category) => (
    String(category || '').replace(/^./, (letter) => letter.toUpperCase())
  ));
  apiMock.findMemoryEntry.mockImplementation((sections, path) => (
    (sections || []).flatMap((section) => section.files || [])
      .find((entry) => entry.path === path) || null
  ));
});

describe('ContextCard — Google Drive file list invalidation', () => {
  it('refetches Google Drive files when a connection is disconnected elsewhere', async () => {
    const onFetchGoogleDriveFiles = vi.fn().mockResolvedValue({ files: [{ id: 'f1', name: 'doc.pdf' }] });

    await act(async () => {
      render(
        <ContextCard
          project={{ name: 'general' }}
          conversationId={null}
          onFetchGoogleDriveFiles={onFetchGoogleDriveFiles}
        />
      );
    });

    expect(onFetchGoogleDriveFiles).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new CustomEvent('anton:connections-changed'));
    });

    expect(onFetchGoogleDriveFiles).toHaveBeenCalledTimes(2);
  });

  it('stops listening after unmount', async () => {
    const onFetchGoogleDriveFiles = vi.fn().mockResolvedValue({ files: [] });

    const { unmount } = render(
      <ContextCard
        project={{ name: 'general' }}
        conversationId={null}
        onFetchGoogleDriveFiles={onFetchGoogleDriveFiles}
      />
    );
    await act(async () => {});
    unmount();

    await act(async () => {
      window.dispatchEvent(new CustomEvent('anton:connections-changed'));
    });

    expect(onFetchGoogleDriveFiles).toHaveBeenCalledTimes(1);
  });
});

describe('ContextCard — memory', () => {
  it('fetches memory on mount', async () => {
    await act(async () => {
      render(<ContextCard project={{ name: 'general' }} conversationId={null} />);
    });

    expect(apiMock.fetchMemory).toHaveBeenCalledTimes(1);
  });

  it('lists learned memory and leaves the deployment\'s rules to the Memories page', async () => {
    apiMock.fetchMemory.mockResolvedValue({
      sections: [
        { scope: 'Global', files: [{ path: 'Global:global:lessons', scope: 'Global', category: 'lessons', content: 'Ships on Fridays.' }] },
        { scope: 'Deployment', files: [{ path: 'Deployment:global:rules', scope: 'Deployment', category: 'rules', content: 'List package names only.' }] },
      ],
    });

    await act(async () => {
      render(<ContextCard project={{ name: 'general' }} conversationId={null} />);
    });

    expect(await screen.findByText('Global memory')).toBeInTheDocument();
    expect(screen.queryByText('Deployment')).toBeNull();
    expect(screen.queryByText('Rules')).toBeNull();
  });
});

describe('ContextCard — shared resource permissions', () => {
  it('starts a fresh memory read after a successful mutation', async () => {
    const project = { id: 'project-1', name: 'billing', path: '/projects/billing' };
    const entry = {
      path: 'Project:project-1:rules',
      scope: 'Project',
      projectId: project.id,
      projectName: project.name,
      category: 'rules',
      content: 'Original rules.',
      capabilities: { canEdit: true, canDelete: true },
    };
    const memory = { sections: [{ scope: 'Project', files: [entry] }] };
    apiMock.fetchMemory.mockResolvedValue(memory);
    apiMock.saveMemory.mockResolvedValue({ ...entry, content: 'Updated rules.' });

    await act(async () => {
      render(<ContextCard project={project} conversationId={null} />);
    });
    fireEvent.click(screen.getByText('Rules'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Updated rules.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMock.saveMemory).toHaveBeenCalled());
    await waitFor(() => expect(apiMock.fetchMemory).toHaveBeenCalledWith(
      project,
      { forceFresh: true },
    ));
  });

  it('keeps the historical no-delete instructions UI in desktop mode', async () => {
    hostState.isWeb = false;
    apiMock.listProjectFiles.mockResolvedValue({
      files: [{
        path: '.anton/anton.md',
        name: 'anton.md',
        capabilities: { canEdit: true, canDelete: true },
      }],
    });

    await act(async () => {
      render(
        <ContextCard
          project={{
            name: 'billing',
            path: '/projects/billing',
            capabilities: { canEditInstructions: true },
          }}
          conversationId={null}
        />,
      );
    });

    expect(screen.queryByRole('button', { name: 'Delete .anton/anton.md' }))
      .not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Instructions'));
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('passes project-instruction capabilities and attribution into the modal', async () => {
    apiMock.listProjectFiles.mockResolvedValue({
      files: [{
        path: '.anton/anton.md',
        name: 'anton.md',
        capabilities: { canEdit: false, canDelete: false },
        attribution: {
          createdBy: { userId: 'creator', email: 'creator@example.com' },
          lastModifiedBy: null,
          lastModifiedAt: '2026-08-29T10:00:00Z',
        },
      }],
    });

    await act(async () => {
      render(
        <ContextCard
          project={{
            name: 'billing',
            path: '/projects/billing',
            capabilities: { canEditInstructions: false },
          }}
          conversationId={null}
        />,
      );
    });

    fireEvent.click(screen.getByText('Instructions'));
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeDisabled();
    expect(screen.getByText(/Created by creator@example.com/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete .anton/anton.md' })).not.toBeInTheDocument();
  });

  it.each(['click', '{Enter}', ' '])('keeps authorized instructions visible until deletion is confirmed (%s)', async (key) => {
    const instructions = {
      path: '.anton/anton.md',
      name: 'anton.md',
      capabilities: { canEdit: true, canDelete: true },
      attribution: {
        createdBy: { userId: 'creator', email: 'creator@example.com' },
        lastModifiedBy: null,
        lastModifiedAt: '2026-08-29T10:00:00Z',
      },
    };
    apiMock.listProjectFiles
      .mockResolvedValueOnce({ files: [instructions] })
      .mockResolvedValueOnce({
        files: [{
          path: '.anton/anton.md',
          name: 'anton.md',
          synthetic: true,
          size: 0,
          modified: null,
          capabilities: { canEdit: true, canDelete: false },
          attribution: {
            createdBy: null,
            lastModifiedBy: null,
            lastModifiedAt: null,
          },
        }],
      });
    let resolveDelete;
    apiMock.deleteProjectFile.mockImplementation(() => new Promise((resolve) => {
      resolveDelete = resolve;
    }));

    await act(async () => {
      render(
        <ContextCard
          project={{
            name: 'billing',
            path: '/projects/billing',
            capabilities: { canEditInstructions: true },
          }}
          conversationId={null}
        />,
      );
    });

    const remove = screen.getByRole('button', { name: 'Delete .anton/anton.md' });
    if (key === 'click') fireEvent.click(remove);
    else {
      remove.focus();
      await userEvent.keyboard(key);
    }
    expect(apiMock.readProjectFile).not.toHaveBeenCalled();
    expect(apiMock.deleteProjectFile).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));

    expect(screen.getByText('Instructions')).toBeInTheDocument();
    expect(apiMock.deleteProjectFile).toHaveBeenCalledWith('billing', '.anton/anton.md');

    await act(async () => resolveDelete({ status: 'deleted' }));
    await waitFor(() => expect(apiMock.listProjectFiles).toHaveBeenCalledTimes(2));
    expect(apiMock.listProjectFiles).toHaveBeenLastCalledWith(
      'billing',
      { forceFresh: true },
    );
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Delete .anton/anton.md' }))
        .not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Instructions'));
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeEnabled();
    expect(screen.queryByText(/Created by creator@example.com/)).not.toBeInTheDocument();
  });

  it('replaces open instruction metadata with the fresh read response', async () => {
    apiMock.listProjectFiles.mockResolvedValue({
      files: [{
        path: '.anton/anton.md',
        name: 'anton.md',
        capabilities: { canEdit: true, canDelete: true },
        attribution: {
          createdBy: { userId: 'creator', email: 'creator@example.com' },
          lastModifiedBy: { userId: 'old-editor', email: 'old@example.com' },
          lastModifiedAt: '2026-08-29T10:00:00Z',
        },
      }],
    });
    apiMock.readProjectFile.mockResolvedValue({
      path: '.anton/anton.md',
      content: 'Project guidance.',
      capabilities: { canEdit: false, canDelete: false },
      attribution: {
        createdBy: { userId: 'creator', email: 'creator@example.com' },
        lastModifiedBy: { userId: 'current-editor', email: 'current@example.com' },
        lastModifiedAt: '2026-08-29T11:00:00Z',
      },
    });

    await act(async () => {
      render(
        <ContextCard
          project={{
            name: 'billing',
            path: '/projects/billing',
            capabilities: { canEditInstructions: true },
          }}
          conversationId={null}
        />,
      );
    });

    fireEvent.click(screen.getByText('Instructions'));

    expect(await screen.findByText(/Last modified by current@example.com/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeDisabled();
  });

  it('refreshes the open instruction attribution after a save', async () => {
    const original = {
      path: '.anton/anton.md',
      name: 'anton.md',
      capabilities: { canEdit: true, canDelete: true },
      attribution: {
        createdBy: { userId: 'creator', email: 'creator@example.com' },
        lastModifiedBy: { userId: 'old-editor', email: 'old@example.com' },
        lastModifiedAt: '2026-08-29T10:00:00Z',
      },
    };
    const refreshed = {
      ...original,
      attribution: {
        ...original.attribution,
        lastModifiedBy: { userId: 'current-editor', email: 'current@example.com' },
        lastModifiedAt: '2026-08-29T11:00:00Z',
      },
    };
    apiMock.listProjectFiles
      .mockResolvedValueOnce({ files: [original] })
      .mockResolvedValueOnce({ files: [refreshed] });
    apiMock.readProjectFile.mockResolvedValue({
      ...original,
      content: 'Project guidance.',
    });
    apiMock.writeProjectFile.mockResolvedValue({
      path: '.anton/anton.md',
      size: 17,
      modified: 1788030000,
    });

    await act(async () => {
      render(
        <ContextCard
          project={{
            name: 'billing',
            path: '/projects/billing',
            capabilities: { canEditInstructions: true },
          }}
          conversationId={null}
        />,
      );
    });

    fireEvent.click(screen.getByText('Instructions'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Updated guidance.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/Last modified by current@example.com/)).toBeInTheDocument();
    expect(apiMock.listProjectFiles).toHaveBeenCalledTimes(2);
    expect(apiMock.listProjectFiles).toHaveBeenLastCalledWith(
      'billing',
      { forceFresh: true },
    );
  });

  it('does not let an older list response replace newer write metadata', async () => {
    const original = {
      path: '.anton/anton.md',
      name: 'anton.md',
      size: 12,
      modified: 1788026400,
      capabilities: { canEdit: true, canDelete: true },
      attribution: {
        createdBy: { userId: 'creator', email: 'creator@example.com' },
        lastModifiedBy: { userId: 'old-editor', email: 'old@example.com' },
        lastModifiedAt: '2026-08-29T10:00:00Z',
      },
    };
    const written = {
      path: '.anton/anton.md',
      size: 17,
      modified: 1788030000,
      capabilities: { canEdit: true, canDelete: true },
      attribution: {
        createdBy: { userId: 'creator', email: 'creator@example.com' },
        lastModifiedBy: { userId: 'current-editor', email: 'current@example.com' },
        lastModifiedAt: '2026-08-29T11:00:00Z',
      },
    };
    apiMock.listProjectFiles
      .mockResolvedValueOnce({ files: [original] })
      .mockResolvedValueOnce({ files: [original] });
    apiMock.readProjectFile.mockResolvedValue({
      ...original,
      content: 'Project guidance.',
    });
    apiMock.writeProjectFile.mockResolvedValue(written);

    await act(async () => {
      render(
        <ContextCard
          project={{
            name: 'billing',
            path: '/projects/billing',
            capabilities: { canEditInstructions: true },
          }}
          conversationId={null}
        />,
      );
    });

    fireEvent.click(screen.getByText('Instructions'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Updated guidance.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/Last modified by current@example.com/))
      .toBeInTheDocument();
    await waitFor(() => expect(apiMock.listProjectFiles).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/Last modified by old@example.com/)).not.toBeInTheDocument();
  });

  // Regression: a listing entry with no attribution counted as older, so the
  // row kept the capabilities it had picked up and a revoked canDelete never
  // reached it again.
  it('accepts capabilities from a listing that carries no attribution timestamp', async () => {
    const original = {
      path: '.anton/anton.md',
      name: 'anton.md',
      size: 12,
      modified: 1788026400,
      capabilities: { canEdit: true, canDelete: true },
      attribution: {
        createdBy: { userId: 'creator', email: 'creator@example.com' },
        lastModifiedBy: { userId: 'old-editor', email: 'old@example.com' },
        lastModifiedAt: '2026-08-29T10:00:00Z',
      },
    };
    const revoked = {
      path: '.anton/anton.md',
      name: 'anton.md',
      size: 17,
      modified: 1788030000,
      capabilities: { canEdit: true, canDelete: false },
    };
    apiMock.listProjectFiles
      .mockResolvedValueOnce({ files: [original] })
      .mockResolvedValueOnce({ files: [revoked] });
    apiMock.readProjectFile.mockResolvedValue({
      ...original,
      content: 'Project guidance.',
    });
    apiMock.writeProjectFile.mockResolvedValue({
      path: '.anton/anton.md',
      size: 17,
      modified: 1788030000,
    });

    await act(async () => {
      render(
        <ContextCard
          project={{
            name: 'billing',
            path: '/projects/billing',
            capabilities: { canEditInstructions: true },
          }}
          conversationId={null}
        />,
      );
    });

    fireEvent.click(screen.getByText('Instructions'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Updated guidance.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(apiMock.listProjectFiles).toHaveBeenCalledTimes(2));
    // Deleting a project file is its row's flow; the viewer never offers it.
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete .anton/anton.md' }))
      .not.toBeInTheDocument();
  });
});

describe('ContextCard — memory rail capability gates', () => {
  const memoryProject = { id: 'project-1', name: 'billing', path: '/projects/billing' };

  const openRules = async (capabilities) => {
    const entry = {
      path: 'Project:project-1:rules',
      scope: 'Project',
      projectId: memoryProject.id,
      projectName: memoryProject.name,
      category: 'rules',
      content: 'Original rules.',
      ...(capabilities ? { capabilities } : {}),
    };
    apiMock.fetchMemory.mockResolvedValue({
      sections: [{ scope: 'Project', files: [entry] }],
    });

    await act(async () => {
      render(<ContextCard project={memoryProject} conversationId={null} />);
    });
    fireEvent.click(screen.getByText('Rules'));
    return screen.findByRole('button', { name: 'Edit' });
  };

  it('opens a granted memory entry with edit and delete live', async () => {
    const edit = await openRules({ canEdit: true, canDelete: true });

    expect(edit).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('opens a denied memory entry read only', async () => {
    const edit = await openRules({ canEdit: false, canDelete: false });

    expect(edit).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    expect(screen.getByRole('note')).toHaveTextContent('Read only');
  });

  it('fails closed on hosted Cowork when the entry carries no capabilities', async () => {
    const edit = await openRules(null);

    expect(edit).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    expect(screen.getByRole('note')).toHaveTextContent('Read only');
  });
});

describe('ContextCard — memory read ordering', () => {
  // Regression: a memory read started before a save still applied its result
  // when it landed after the save's forced refresh, reverting the saved text
  // and the refreshed capabilities on screen.
  it('drops a pre-mutation memory read that lands after the post-mutation refresh', async () => {
    const project = { id: 'project-1', name: 'billing', path: '/projects/billing' };
    const before = {
      path: 'Project:project-1:rules',
      scope: 'Project',
      projectId: project.id,
      projectName: project.name,
      category: 'rules',
      content: 'Original rules.',
      capabilities: { canEdit: true, canDelete: true },
    };
    const after = {
      ...before,
      content: 'Updated rules.',
      capabilities: { canEdit: true, canDelete: false },
    };
    const sectionsOf = (entry) => ({ sections: [{ scope: 'Project', files: [entry] }] });

    const pending = [];
    apiMock.fetchMemory.mockImplementation(() => new Promise((resolve) => {
      pending.push(resolve);
    }));
    apiMock.saveMemory.mockResolvedValue(after);

    const { rerender } = render(
      <ContextCard project={project} conversationId={null} refreshKey={0} />,
    );
    await act(async () => {});
    await act(async () => { pending[0](sectionsOf(before)); });

    fireEvent.click(screen.getByText('Rules'));
    await act(async () => { pending[1](sectionsOf(before)); });
    expect(await screen.findByRole('button', { name: 'Delete' })).toBeEnabled();

    // A finished turn bumps the refresh key, starting a read that has not
    // settled by the time the user saves.
    rerender(<ContextCard project={project} conversationId={null} refreshKey={1} />);
    await act(async () => {});
    expect(pending).toHaveLength(3);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Updated rules.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(pending).toHaveLength(4));

    await act(async () => { pending[3](sectionsOf(after)); });
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();

    await act(async () => { pending[2](sectionsOf(before)); });

    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
    expect(screen.getByText('Updated rules.')).toBeInTheDocument();
  });
});

// Regression coverage: a truncated listing is up to 2000 rows and the list
// becomes a 220px scroll box above ten of them, so the notice has to sit
// outside it to be read at all. It also must not outlive its listing.
describe('ContextCard — truncated project file listings', () => {
  const TRUNCATION = /more files than the list can show/;
  // The endpoint always emits this row, real or synthetic, so every fixture
  // here carries it: a listing without it is a response the server cannot
  // send, and it is what keeps the files section rendered at all.
  const INSTRUCTIONS = { path: '.anton/anton.md', name: 'anton.md' };

  it('keeps the truncation notice outside the scrolling list', async () => {
    apiMock.listProjectFiles.mockResolvedValue({
      truncated: true,
      files: [
        INSTRUCTIONS,
        ...Array.from({ length: 12 }, (_, i) => ({
          path: `file-${i}.md`,
          name: `file-${i}.md`,
        })),
      ],
    });

    await act(async () => {
      render(
        <ContextCard
          project={{ name: 'adopted', path: '/Users/me/repo' }}
          conversationId={null}
        />,
      );
    });

    const notice = screen.getByText(TRUNCATION);
    // Thirteen rows, so the list is scrolling. Nested, the notice would be
    // reachable only by scrolling past every row it is describing.
    expect(document.querySelector('.overflow-y-auto')).not.toBeNull();
    expect(notice.closest('.overflow-y-auto')).toBeNull();
  });

  // The notice belongs to one project's listing. Two transitions can outlive
  // it: the no-project effect returns before reloadFiles runs, and a switch
  // leaves the flag set for the whole of the next project's load.
  it('drops the notice on the way through no project to the next one', async () => {
    const pending = [];
    apiMock.listProjectFiles
      .mockResolvedValueOnce({
        truncated: true,
        files: [INSTRUCTIONS, { path: 'notes.md', name: 'notes.md' }],
      })
      .mockImplementation(() => new Promise((resolve) => { pending.push(resolve); }));

    const { rerender } = render(
      <ContextCard project={{ name: 'adopted', path: '/Users/me/repo' }} conversationId={null} />,
    );
    await act(async () => {});
    expect(screen.getByText(TRUNCATION)).toBeInTheDocument();

    rerender(<ContextCard project={null} conversationId={null} />);
    await act(async () => {});
    rerender(
      <ContextCard project={{ name: 'other', path: '/projects/other' }} conversationId={null} />,
    );
    await act(async () => {});

    // The second project's listing has not landed, so nothing here has
    // reported truncation.
    expect(pending).not.toHaveLength(0);
    expect(screen.queryByText(TRUNCATION)).not.toBeInTheDocument();
  });

  it('drops the notice while the next project is still loading', async () => {
    const pending = [];
    apiMock.listProjectFiles
      .mockResolvedValueOnce({
        truncated: true,
        files: [INSTRUCTIONS, { path: 'notes.md', name: 'notes.md' }],
      })
      .mockImplementation(() => new Promise((resolve) => { pending.push(resolve); }));

    const { rerender } = render(
      <ContextCard project={{ name: 'adopted', path: '/Users/me/repo' }} conversationId={null} />,
    );
    await act(async () => {});
    expect(screen.getByText(TRUNCATION)).toBeInTheDocument();

    rerender(
      <ContextCard project={{ name: 'other', path: '/projects/other' }} conversationId={null} />,
    );
    await act(async () => {});

    expect(pending).not.toHaveLength(0);
    expect(screen.queryByText(TRUNCATION)).not.toBeInTheDocument();
  });

  it('drops the notice when a later listing fails', async () => {
    apiMock.uploadProjectFiles.mockResolvedValue({});
    apiMock.listProjectFiles
      .mockResolvedValueOnce({
        truncated: true,
        files: [INSTRUCTIONS, { path: 'notes.md', name: 'notes.md' }],
      })
      .mockRejectedValueOnce(new Error('offline'));

    await act(async () => {
      render(
        <ContextCard
          project={{ name: 'adopted', path: '/Users/me/repo' }}
          conversationId={null}
        />,
      );
    });
    expect(screen.getByText(TRUNCATION)).toBeInTheDocument();

    const input = document.querySelector('input[type="file"]');
    await act(async () => {
      fireEvent.change(input, { target: { files: [new File(['x'], 'x.md')] } });
    });
    await waitFor(() => expect(apiMock.listProjectFiles).toHaveBeenCalledTimes(2));

    // The listing that reported truncation is gone; nothing describes one now.
    expect(screen.queryByText(TRUNCATION)).not.toBeInTheDocument();
  });
});

describe('ContextCard — project file uploads', () => {
  async function pick(results) {
    apiMock.uploadProjectFiles.mockResolvedValue({ results });
    await act(async () => {
      render(<ContextCard project={{ name: 'general', path: '/projects/general' }} conversationId={null} />);
    });
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]'), {
        target: { files: [new File(['x'], 'notes.md'), new File(['y'], '.env')] },
      });
    });
    await waitFor(() => expect(apiMock.listProjectFiles).toHaveBeenCalledTimes(2));
  }

  it('names a file the server refused inside a successful upload, and still reloads the list', async () => {
    await pick([
      { name: 'notes.md', ok: true, size: 1 },
      { name: '.env', ok: false, error: 'invalid filename' },
    ]);

    expect(screen.getByText('Files not uploaded: .env.')).toBeInTheDocument();
  });

  it('shows no upload error when the server saved every file', async () => {
    await pick([
      { name: 'notes.md', ok: true, size: 1 },
      { name: '.env', ok: true, size: 1 },
    ]);

    expect(screen.queryByText(/Files not uploaded/)).not.toBeInTheDocument();
  });
});

describe('ContextCard — unsupported file types', () => {
  const REFUSED = 'data.dat is not a supported file type.';

  it("shows the server's sentence when it refuses a project file's type", async () => {
    apiMock.uploadProjectFiles.mockRejectedValue(Object.assign(new Error(REFUSED), { status: 415 }));
    await act(async () => {
      render(<ContextCard project={{ name: 'general', path: '/projects/general' }} conversationId={null} />);
    });
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]'), { target: { files: [new File(['x'], 'data.dat')] } });
    });

    expect(await screen.findByText(REFUSED)).toBeInTheDocument();
  });

  it("shows the server's reason for a project file it refused in a 200 answer", async () => {
    const refusal = "evil.pdf can't be uploaded: it isn't a valid .pdf file.";
    apiMock.uploadProjectFiles.mockResolvedValue({
      results: [{ name: 'notes.md', ok: true, size: 1 }, { name: 'evil.pdf', ok: false, error: refusal }],
    });
    await act(async () => {
      render(<ContextCard project={{ name: 'general', path: '/projects/general' }} conversationId={null} />);
    });
    await act(async () => {
      fireEvent.change(document.querySelector('input[type="file"]'), {
        target: { files: [new File(['x'], 'notes.md'), new File(['y'], 'evil.pdf')] },
      });
    });

    expect(await screen.findByText(refusal)).toBeInTheDocument();
  });

  it('uploads a task file and names the archive it kept back', async () => {
    apiMock.uploadAttachments.mockResolvedValue([]);
    await act(async () => {
      render(<ContextCard project={{ name: 'general', path: '/projects/general' }} conversationId="conv-1" />);
    });
    const taskInput = Array.from(document.querySelectorAll('input[type="file"]')).at(-1);
    await act(async () => {
      fireEvent.change(taskInput, { target: { files: [new File(['x'], 'notes.md'), new File(['y'], 'backup.zip')] } });
    });

    await waitFor(() => expect(apiMock.uploadAttachments).toHaveBeenCalledTimes(1));
    expect(apiMock.uploadAttachments.mock.calls[0][0].map((f) => f.name)).toEqual(['notes.md']);
    expect(screen.getByText('Files not uploaded: backup.zip. Archives, executables and SVG images aren’t supported.')).toBeInTheDocument();
  });
});

describe('ContextCard — working folders section', () => {
  async function renderCard(conversationId = 'chat-1') {
    await act(async () => {
      render(<ContextCard project={{ name: 'general' }} conversationId={conversationId} />);
    });
  }

  it('is offered for a saved chat on desktop', async () => {
    hostState.isElectron = true;
    hostState.isWeb = false;

    await renderCard();

    expect(screen.getByRole('button', { name: 'Add a folder to this chat' })).toBeTruthy();
    expect(apiMock.listConversationFolders).toHaveBeenCalledWith('chat-1');
  });

  it('shows the same section on web, where adding a folder offers the desktop app', async () => {
    setOrgMode(true);
    await renderCard();

    expect(screen.getByText('Working folders')).toBeInTheDocument();
    expect(apiMock.listConversationFolders).not.toHaveBeenCalled();
    const row = screen.getByRole('button', { name: /^Add a folder(?! to)/ });
    expect(row).toHaveTextContent('Desktop');

    fireEvent.click(row);
    expect(await screen.findByRole('dialog', { name: 'Working folders are in the Desktop app' })).toBeInTheDocument();
  });

  it('opens the same offer from the section\'s add button on web', async () => {
    await renderCard();
    fireEvent.click(screen.getByRole('button', { name: 'Add a folder to this chat' }));
    expect(await screen.findByRole('dialog', { name: 'Working folders are in the Desktop app' })).toBeInTheDocument();
  });

  it('shows nothing on web before the chat is saved', async () => {
    await renderCard('tmp-123');
    expect(screen.queryByText(/Working folders/)).toBeNull();
  });

  it('shows nothing inside the mobile app', async () => {
    hostState.isMobileShell = true;
    await renderCard();
    expect(screen.queryByText(/Working folders/)).toBeNull();
    expect(apiMock.listConversationFolders).not.toHaveBeenCalled();
  });

  it('is hidden in org mode, even on desktop', async () => {
    hostState.isElectron = true;
    hostState.isWeb = false;
    setOrgMode(true);

    await renderCard();

    expect(screen.queryByText(/Working folders/)).toBeNull();
    setOrgMode(false);
  });

  it('is hidden before the first message', async () => {
    hostState.isElectron = true;
    hostState.isWeb = false;

    await renderCard('tmp-123');

    expect(screen.queryByText(/Working folders/)).toBeNull();
  });

  it("never paints one chat's folders into the next after a switch mid-add", async () => {
    hostState.isElectron = true;
    hostState.isWeb = false;
    let finishAdd;
    apiMock.addConversationFolder.mockImplementation(() => new Promise((resolve) => { finishAdd = resolve; }));
    apiMock.listConversationFolders.mockImplementation(async (chat) => ({
      folders: chat === 'chat-a'
        ? [{ id: 'a1', path: '/Users/me/a-docs', name: 'a-docs', available: true }]
        : [{ id: 'b1', path: '/Users/me/b-docs', name: 'b-docs', available: true }],
    }));
    const pick = vi.spyOn((await import('../../../platform/host')).host, 'pickCodeFolder')
      .mockResolvedValue({ ok: true, path: '/Users/me/a-new' });
    let view;
    await act(async () => {
      view = render(<ContextCard project={{ name: 'general' }} conversationId="chat-a" />);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add a folder to this chat' }));
    });
    await act(async () => {
      view.rerender(<ContextCard project={{ name: 'general' }} conversationId="chat-b" />);
    });
    await act(async () => {
      finishAdd({ id: 'a2' });
    });

    expect(screen.getByText('b-docs')).toBeTruthy();
    expect(screen.queryByText('a-docs')).toBeNull();
    pick.mockRestore();
  });
});

describe('ContextCard — Notion pages in Project files', () => {
  const PAGE = { id: 'p1', name: 'ML Research', url: 'https://www.notion.so/p1', projects: ['general'], _connectionName: 'mindsdb-ws' };

  async function renderWithPages(props = {}) {
    const onFetchNotionPages = vi.fn().mockResolvedValue({ files: [PAGE] });
    await act(async () => {
      render(
        <ContextCard
          project={{ name: 'general' }}
          conversationId={null}
          onFetchNotionPages={onFetchNotionPages}
          {...props}
        />,
      );
    });
    return onFetchNotionPages;
  }

  it("lists the project's Notion pages alongside its files", async () => {
    apiMock.listProjectFiles.mockResolvedValue({ files: [{ path: 'notes.md', name: 'notes.md' }] });
    const onFetchNotionPages = await renderWithPages();

    expect(onFetchNotionPages).toHaveBeenCalledWith('general');
    expect(screen.getByTitle('Open "ML Research" in Notion')).toBeTruthy();
    expect(screen.getByText(/Project files · 2/)).toBeTruthy();
  });

  it('removing a page asks first, then untags it from the project', async () => {
    const onRemoveNotionPage = vi.fn().mockResolvedValue({ ok: true });
    await renderWithPages({ onRemoveNotionPage });

    fireEvent.click(screen.getByRole('button', { name: 'Remove ML Research from project files' }));
    expect(onRemoveNotionPage).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove' })); });

    expect(onRemoveNotionPage).toHaveBeenCalledWith('p1', 'mindsdb-ws', 'general');
    expect(screen.queryByTitle('Open "ML Research" in Notion')).toBeNull();
  });

  it('"Add pages from Notion" adds to this project and reloads the list', async () => {
    const onAddNotionPages = vi.fn().mockResolvedValue(undefined);
    const onFetchNotionPages = await renderWithPages({ onAddNotionPages });

    fireEvent.click(screen.getByRole('button', { name: 'Add files to this project' }));
    await act(async () => { fireEvent.click(screen.getByText('Add pages from Notion')); });

    expect(onAddNotionPages).toHaveBeenCalledWith('general');
    await waitFor(() => expect(onFetchNotionPages).toHaveBeenCalledTimes(2));
  });
});

/* A task upload opens in the shared file viewer by its raw URL. It shows as
   text when it is text, and offers no Edit: an upload has no project path to
   save to. */
describe('ContextCard — a task upload in the file viewer', () => {
  const RAW = '/api/v1/attachments/billing/task-1/a1/raw';

  afterEach(() => {
    apiMock.fetchAttachments.mockReset();
    apiMock.attachmentRawUrl.mockReset();
  });

  it('shows an uploaded CSV as text, read from its raw URL, with no Edit', async () => {
    apiMock.fetchAttachments.mockResolvedValue({ attachments: [{ id: 'a1', name: 'stock.csv', mime: 'text/csv' }] });
    apiMock.attachmentRawUrl.mockReturnValue(RAW);
    vi.mocked(fetchAuthenticatedResponse).mockResolvedValue(new Response('sku,qty\nmug,250\n'));

    await act(async () => {
      render(<ContextCard project={{ name: 'billing', path: '/projects/billing' }} conversationId="task-1" />);
    });
    fireEvent.click(await screen.findByText('stock.csv'));

    expect(await screen.findByText(/mug,250/)).toBeInTheDocument();
    expect(fetchAuthenticatedResponse).toHaveBeenCalledWith(RAW);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(apiMock.writeProjectFile).not.toHaveBeenCalled();
  });

  /* Desktop has nowhere to open an upload: the OS browser carries no token for
     the local server. openAuthenticatedResource saves it there instead, so the
     row's menu says Download. */
  it.each([
    ['web', 'Open', true],
    ['desktop', 'Download', false],
  ])('on %s, offers the upload from its menu as %s, by its raw URL', async (_name, label, isWeb) => {
    hostState.isWeb = isWeb;
    const user = userEvent.setup();
    apiMock.fetchAttachments.mockResolvedValue({ attachments: [{ id: 'a1', name: 'plan.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }] });
    apiMock.attachmentRawUrl.mockReturnValue(RAW);

    await act(async () => {
      render(<ContextCard project={{ name: 'billing', path: '/projects/billing' }} conversationId="task-1" />);
    });
    const row = (await screen.findByText('plan.xlsx')).closest('[role="button"]');
    await user.click(within(row).getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: label === 'Open' ? 'Download' : 'Open' })).toBeNull();
    await user.click(await screen.findByRole('menuitem', { name: label }));

    expect(openAuthenticatedResource).toHaveBeenCalledWith(RAW, { filename: 'plan.xlsx' });
  });
});

describe('ContextCard — connection switches', () => {
  const GMAIL = { engine: 'gmail', name: 'Work mail', display_name: 'Gmail' };

  it("shows a chat's connections with switches that reach its handler", async () => {
    const onToggleConnection = vi.fn();
    const user = userEvent.setup();
    render(
      <ContextCard
        project={{ name: 'general' }}
        conversationId="conv-a"
        connections={[GMAIL]}
        disabledConnections={[]}
        onToggleConnection={onToggleConnection}
      />,
    );

    const section = await screen.findByRole('region', { name: 'Active connections' });
    await user.click(within(section).getByRole('switch', { name: 'Disable Work mail for this chat' }));
    expect(onToggleConnection).toHaveBeenCalledWith(GMAIL, false);
  });

  it('shows no connection switches on a project page, which passes no connections', async () => {
    render(<ContextCard project={{ name: 'general' }} />);

    expect(await screen.findByText(/Project files/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Active connections' })).not.toBeInTheDocument();
    expect(screen.queryByRole('switch', { name: /for this chat/ })).not.toBeInTheDocument();
  });
});

// A viewer of a shared project reads its files and instructions and changes
// none of them (ENG-5283): the server answers `canWriteFiles: false` and
// `canEditInstructions: false`, and refuses each write too.
describe('ContextCard — a viewer of a shared project', () => {
  const VIEWER_CAPS = { canRun: false, canWriteFiles: false, canEditInstructions: false };
  const FILES = [
    { path: '.anton/anton.md', name: 'anton.md', capabilities: { canEdit: true, canDelete: true } },
    { path: 'notes.md', name: 'notes.md', size: 10 },
  ];

  async function renderCard(capabilities, files = FILES) {
    apiMock.listProjectFiles.mockResolvedValue({ files });
    await act(async () => {
      render(
        <ContextCard
          project={{ name: 'billing', path: '/projects/billing', capabilities }}
          conversationId={null}
        />,
      );
    });
  }

  it('offers no way to add files', async () => {
    await renderCard(VIEWER_CAPS, []);
    expect(screen.queryByRole('button', { name: 'Add files to this project' })).not.toBeInTheDocument();
    expect(screen.queryByText('Add files to give the agent context.')).not.toBeInTheDocument();
  });

  it('offers no delete on a project file, and opens it read only', async () => {
    await renderCard(VIEWER_CAPS);
    expect(await screen.findByText('notes.md')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete notes.md' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText('notes.md'));
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeDisabled();
  });

  it('opens the instructions read only', async () => {
    await renderCard(VIEWER_CAPS);
    expect(screen.queryByRole('button', { name: 'Delete .anton/anton.md' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Instructions'));
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeDisabled();
  });

  it.each([
    ['an editor', { canRun: true, canWriteFiles: true, canEditInstructions: true }],
    ['an older server that sends no canWriteFiles', { canEditInstructions: true }],
  ])('keeps adding and deleting files for %s', async (_name, capabilities) => {
    await renderCard(capabilities);
    expect(await screen.findByText('notes.md')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add files to this project' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete notes.md' })).toBeInTheDocument();
  });
});

describe('ContextCard — rows carry no age', () => {
  it('shows a project file and a task upload without when they changed', async () => {
    const twoHoursAgo = Date.now() - 2 * 3600 * 1000;
    apiMock.listProjectFiles.mockResolvedValue({ files: [{ path: 'notes.md', name: 'notes.md', modified: twoHoursAgo / 1000 }] });
    apiMock.fetchAttachments.mockResolvedValue({ attachments: [{ id: 'a1', name: 'stock.csv', mime: 'text/csv', created_at: new Date(twoHoursAgo).toISOString() }] });
    render(<ContextCard project={{ name: 'general' }} conversationId="c1" />);
    await screen.findByText('notes.md');
    await screen.findByText('stock.csv');
    expect(screen.queryByText(/^\d+[smhdw]$/)).toBeNull();
  });
});
