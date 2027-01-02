import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { baseBranchPicker, pickBaseBranch } from '../../code/baseBranchTestSupport';

const api = vi.hoisted(() => ({
  createProject: vi.fn(async () => ({ id: 'project-1', name: 'billing' })),
  uploadProjectFiles: vi.fn(),
  writeProjectFile: vi.fn(async () => ({})),
}));

const platform = vi.hoisted(() => ({
  pickCodeFolder: vi.fn(async () => ({ ok: true, path: '/Users/me/Documents/notes' })),
  isElectron: true,
  isWeb: false,
  isMobileShell: false,
  openExternal: vi.fn(),
}));

const orgMode = vi.hoisted(() => ({ value: false }));

/* The desktop's own check of a folder against the agent config folders the
   login shell names (checkExtraFolders in src/main/factory/session-settings.ts). */
const launch = vi.hoisted(() => ({
  checkExtraFolders: vi.fn(async () => [{ kind: 'clear' }]),
}));

/* With cloneRepositories, "Clone a repository" clones into <picked
   folder>/<name>; the sidecar answers the checkout's row, on the branch the
   fresh checkout is on. A folder's inspect answers its row. */
const coding = vi.hoisted(() => {
  const cloned = ({ id, source_url, parent_path }) => {
    const name = source_url.split('/').at(-1).replace(/\.git$/, '');
    return {
      kind: 'repository', id, name, source_url, local_path: `${parent_path}/${name}`,
      computer_id: null, default_branch: 'main', checkout_strategy: 'worktree', commands: [],
    };
  };
  return {
    cloned,
    cloneResource: vi.fn(async (body) => cloned(body)),
    resolveLocalResource: vi.fn(),
    githubRepositories: vi.fn(async () => ({ items: [{
      full_name: 'acme/private', clone_url: 'https://github.com/acme/private.git', private: true,
      default_branch: 'develop', archived: false, connection_name: 'work',
    }], next_page: null })),
  };
});

vi.mock('../../code/api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, codingApi: {
    ...actual.codingApi,
    cloneResource: coding.cloneResource,
    resolveLocalResource: coding.resolveLocalResource,
    githubRepositories: coding.githubRepositories,
    resourceBranches: async () => ({ items: [{ name: 'main', local: true, remote: 'origin' }] }),
  } };
});

vi.mock('../../api', () => ({
  ...api,
  ANTON_PROJECT_INSTRUCTIONS_PATH: '.anton/anton.md',
}));

vi.mock('../../../platform/host', () => ({
  host: platform,
  factoryLaunch: launch,
  isElectron: platform.isElectron,
  isWeb: platform.isWeb,
}));

vi.mock('../../../lib/orgMode', () => ({
  useOrgMode: () => orgMode.value,
}));

import NewProjectModal from './NewProjectModal';
import { ToastProvider } from '../ui/Toast';

const CHOOSE = 'Use an existing folder';

function open(props = {}) {
  const onClose = vi.fn();
  const onCreated = vi.fn();
  /* The dialog calls useToastManager(), which throws outside a provider. The
     real tree always has one (App wraps AppCore), so the test wraps it too. */
  render(
    <ToastProvider>
      <NewProjectModal open onClose={onClose} onCreated={onCreated} {...props} />
    </ToastProvider>,
  );
  fireEvent.change(screen.getByPlaceholderText('acme-engineering'), {
    target: { value: 'billing' },
  });
  return { onClose, onCreated };
}

describe('NewProjectModal folder selection', () => {
  beforeEach(() => {
    api.createProject.mockClear();
    // The adopted-folder response a current server sends. An older one has no
    // such capability, which is its own test below.
    api.createProject.mockResolvedValue({
      id: 'project-1',
      name: 'billing',
      capabilities: { directoryIsExternal: true },
    });
    api.writeProjectFile.mockClear();
    coding.cloneResource.mockClear();
    coding.resolveLocalResource.mockReset();
    platform.pickCodeFolder.mockClear();
    platform.pickCodeFolder.mockResolvedValue({
      ok: true,
      path: '/Users/me/Documents/notes',
    });
    platform.isElectron = true;
    platform.isWeb = false;
    platform.isMobileShell = false;
    orgMode.value = false;
    launch.checkExtraFolders.mockReset();
    launch.checkExtraFolders.mockResolvedValue([{ kind: 'clear' }]);
  });

  it('says the working folder is fixed only once a folder is picked, and Clear takes the line away', async () => {
    const FIXED = /You can’t change or clear the working folder after you create the project\. To use another folder, make a new project and move this project’s chats to it with Move to project\./;
    open();
    expect(screen.queryByText(FIXED)).toBeNull();
    expect(screen.getByText('By default Cowork creates a new folder for the project.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
    const help = screen.getByText(FIXED);
    expect(help.textContent).toMatch(/^This project’s chats and agents work on the files in this folder, where they are\./);

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByText(FIXED)).toBeNull();
  });

  it('keeps the picked path left to right inside the box that cuts it at its start', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    const path = await screen.findByText('/Users/me/Documents/notes');
    expect(path.tagName).toBe('BDI');
    expect(path).toHaveAttribute('dir', 'ltr');
    expect(path.parentElement.className).toContain('[direction:rtl]');
    expect(path.parentElement).toHaveAttribute('title', '/Users/me/Documents/notes');
  });

  it('sends the chosen folder with the create request', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => {
      expect(api.createProject).toHaveBeenCalledWith(
        'billing',
        '/Users/me/Documents/notes',
      );
    });
  });

  it('sends the name alone when no folder was chosen', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(api.createProject).toHaveBeenCalledWith('billing'));
  });

  it('creates the project and its optional repositories in one request, cloning none, as Code mode has it', async () => {
    open({ unified: true });
    fireEvent.click(screen.getByRole('button', { name: /Clone a repository/ }));
    const url = screen.getByRole('textbox', { name: 'Git repository URL' });
    fireEvent.change(url, { target: { value: 'https://github.com/example/first.git' } });
    fireEvent.keyDown(url, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('button', { name: /Add repository/ }));
    const second = screen.getByRole('textbox', { name: 'Git repository URL' });
    fireEvent.change(second, { target: { value: 'https://github.com/example/second.git' } });
    fireEvent.keyDown(second, { key: 'Enter' });
    await waitFor(() => expect(screen.getByRole('button', { name: /^second\b/ })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.createProject).toHaveBeenCalledWith('billing', undefined, [
      expect.objectContaining({ name: 'first', kind: 'repository', source_url: 'https://github.com/example/first.git', local_path: null, checkout_strategy: 'clone' }),
      expect.objectContaining({ name: 'second', kind: 'repository', source_url: 'https://github.com/example/second.git', local_path: null, checkout_strategy: 'clone' }),
    ]));
    expect(api.createProject).toHaveBeenCalledTimes(1);
    expect(coding.cloneResource).not.toHaveBeenCalled();
    expect(platform.pickCodeFolder).not.toHaveBeenCalled();
  });

  it('creates the project with its cloned repositories in one request', async () => {
    platform.pickCodeFolder.mockResolvedValue({ ok: true, path: '/Users/me/Projects' });
    open({ unified: true, cloneRepositories: true });
    fireEvent.click(screen.getByRole('button', { name: /Clone a repository/ }));
    const url = screen.getByRole('textbox', { name: 'Git repository URL' });
    fireEvent.change(url, { target: { value: 'https://github.com/example/first.git' } });
    fireEvent.keyDown(url, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('button', { name: /Add repository/ }));
    const second = screen.getByRole('textbox', { name: 'Git repository URL' });
    fireEvent.change(second, { target: { value: 'https://github.com/example/second.git' } });
    fireEvent.keyDown(second, { key: 'Enter' });
    await waitFor(() => expect(coding.cloneResource).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.createProject).toHaveBeenCalledWith('billing', undefined, [
      expect.objectContaining({ name: 'first', kind: 'repository', local_path: '/Users/me/Projects/first' }),
      expect.objectContaining({ name: 'second', kind: 'repository', local_path: '/Users/me/Projects/second' }),
    ]));
    expect(api.createProject).toHaveBeenCalledTimes(1);
  });

  it('clones a GitHub pick through its account, with no project', async () => {
    platform.pickCodeFolder.mockResolvedValue({ ok: true, path: '/Users/me/Projects' });
    open({ unified: true, cloneRepositories: true, connections: [{ engine: 'github', name: 'work', display_name: 'Work', status: 'connected' }] });
    fireEvent.click(screen.getByRole('button', { name: /Clone a repository/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'acme/private Private Add' }));
    await waitFor(() => expect(coding.cloneResource).toHaveBeenCalledTimes(1));
    expect(coding.cloneResource).toHaveBeenCalledWith({
      id: expect.stringMatching(/^private-/), source_url: 'https://github.com/acme/private.git', parent_path: '/Users/me/Projects', connector_name: 'work',
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.createProject).toHaveBeenCalledWith('billing', undefined, [
      expect.objectContaining({
        name: 'private', local_path: '/Users/me/Projects/private', default_branch: 'main',
        provider: 'github', repository: 'acme/private', connector_name: 'work', use_connector_for_clone: true,
      }),
    ]));
  });

  it('holds Create, Cancel and Escape while a clone runs', async () => {
    platform.pickCodeFolder.mockResolvedValue({ ok: true, path: '/Users/me/Projects' });
    let finish;
    coding.cloneResource.mockImplementationOnce((body) => new Promise((resolve) => { finish = () => resolve(coding.cloned(body)); }));
    const { onClose } = open({ unified: true, cloneRepositories: true });
    fireEvent.click(screen.getByRole('button', { name: /Clone a repository/ }));
    const url = screen.getByRole('textbox', { name: 'Git repository URL' });
    fireEvent.change(url, { target: { value: 'https://github.com/example/first.git' } });
    fireEvent.keyDown(url, { key: 'Enter' });

    expect(await screen.findByText('Cloning first…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.keyDown(screen.getByPlaceholderText('acme-engineering'), { key: 'Enter' });
    expect(onClose).not.toHaveBeenCalled();
    expect(api.createProject).not.toHaveBeenCalled();

    await act(async () => finish());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('holds Create while a picked checkout has no base branch, and names it', async () => {
    coding.resolveLocalResource.mockImplementation(async (folder) => ({
      kind: 'repository', id: folder.id, name: folder.name, source_url: 'https://github.com/example/notes.git',
      local_path: folder.path, computer_id: null, default_branch: null, checkout_strategy: 'worktree', commands: [],
    }));
    open({ unified: true, cloneRepositories: true });
    fireEvent.click(screen.getByRole('button', { name: /^Choose a folder/ }));

    expect(await screen.findByText('Set a base branch for notes before you save.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    fireEvent.keyDown(screen.getByPlaceholderText('acme-engineering'), { key: 'Enter' });
    expect(api.createProject).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /^notes\b/ }));
    expect(baseBranchPicker(document.body)).toHaveTextContent('Branch, such as main');
    await pickBaseBranch(userEvent.setup(), document.body, 'main');
    expect(screen.queryByText(/Set a base branch/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.createProject).toHaveBeenCalledWith('billing', undefined, [
      expect.objectContaining({ name: 'notes', local_path: '/Users/me/Documents/notes', default_branch: 'main', default_branch_remote: 'origin' }),
    ]));
  });

  it('clearing the folder goes back to a server-allocated one', async () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(api.createProject).toHaveBeenCalledWith('billing'));
  });

  it('a cancelled picker leaves the form alone', async () => {
    platform.pickCodeFolder.mockResolvedValue({ ok: false, cancelled: true });
    open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));

    await waitFor(() => expect(platform.pickCodeFolder).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: CHOOSE })).toBeTruthy();
  });

  it('a refused picker says why instead of failing silently', async () => {
    platform.pickCodeFolder.mockResolvedValue({
      ok: false,
      reason: 'window unavailable',
    });
    open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));

    await waitFor(() => screen.getByText('window unavailable'));
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it('a thrown picker is reported instead of doing nothing', async () => {
    platform.pickCodeFolder.mockRejectedValue(new Error('ipc channel closed'));
    open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));

    await waitFor(() => screen.getByText('ipc channel closed'));
    expect(api.createProject).not.toHaveBeenCalled();
  });

  it('completes when the server confirms it adopted the folder', async () => {
    const { onClose, onCreated } = open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(onClose).toHaveBeenCalled();
  });

  it('refuses to report success when the server ignored the folder', async () => {
    // A server that predates the `path` field drops it and creates a managed
    // project, answering 200. Without the capability in the response there is
    // nothing to distinguish that from an adopted folder.
    api.createProject.mockResolvedValue({ id: 'project-1', name: 'billing' });
    const { onClose, onCreated } = open();
    fireEvent.change(screen.getByPlaceholderText(/Tell the agent how to work/), {
      target: { value: 'Keep billing changes backwards compatible.' },
    });
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => screen.getByText(/does not support pointing a project at a folder/));
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    // Stopped before the instructions write, so nothing was put in a
    // directory the user did not choose.
    expect(api.writeProjectFile).not.toHaveBeenCalled();
  });

  it('drops the folder selection so the retry cannot repeat the request', async () => {
    api.createProject.mockResolvedValue({ id: 'project-1', name: 'billing' });
    open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => screen.getByText(/does not support pointing a project at a folder/));

    // Back to offering the picker, with the ignored path gone.
    expect(screen.getByRole('button', { name: CHOOSE })).toBeTruthy();
    expect(screen.queryByText('/Users/me/Documents/notes')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    // The obvious retry sends no path, so it cannot strand a second managed
    // project for a folder this server ignores anyway.
    await waitFor(() => expect(api.createProject).toHaveBeenCalledTimes(2));
    expect(api.createProject).toHaveBeenLastCalledWith('billing');
  });

  it('asks the app to refetch, so the project it names is on screen', async () => {
    api.createProject.mockResolvedValue({ id: 'project-1', name: 'billing' });
    const changed = vi.fn();
    window.addEventListener('anton:projects-changed', changed);
    try {
      open();
      fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
      await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
      fireEvent.click(screen.getByRole('button', { name: 'Create' }));

      // The message names a project to delete, and onCreated (the only other
      // refresh signal) is deliberately skipped on this path.
      await waitFor(() => expect(changed).toHaveBeenCalled());
    } finally {
      window.removeEventListener('anton:projects-changed', changed);
    }
  });

  it('does not check the capability when no folder was chosen', async () => {
    api.createProject.mockResolvedValue({ id: 'project-1', name: 'billing' });
    const { onClose, onCreated } = open();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(onClose).toHaveBeenCalled();
  });

  /* The server refuses a working folder with a 400 that names why in
     X-MindsHub-Error-Code and the resolved folder in X-MindsHub-Error-Folder;
     api.js puts both on the error it throws. */
  const refused = (code, folder, detail = 'Refused in English.') => Object.assign(new Error(detail), {
    status: 400, code: null, header_code: code, header_folder: folder,
  });

  it.each([
    ['location_agent_config', '/Users/me', 'Cowork can’t use /Users/me as this project’s working folder. It is, holds or sits inside a folder with your agents’ settings or keys, such as ~/.ssh or ~/.claude, and a project’s agents edit files in its working folder without asking. Choose another folder.'],
    ['location_cowork_data', '/Users/me/.anton', 'Cowork can’t use /Users/me/.anton as this project’s working folder. It is, holds or sits inside a folder where Cowork keeps its own data and keys, such as ~/.anton. Choose another folder.'],
    ['location_project_folder', '/Users/me/Projects/billing', 'Cowork can’t use /Users/me/Projects/billing as this project’s working folder. It is, holds or sits inside another project’s folder or extra folder, and two projects’ agents would edit the same files. Choose another folder.'],
  ])('names the refused folder and says why for %s', async (code, folder, message) => {
    api.createProject.mockRejectedValue(refused(code, folder));
    const { onClose, onCreated } = open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByText('Refused in English.')).toBeNull();
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('names the picked folder when a working folder refusal carries no folder', async () => {
    api.createProject.mockRejectedValue(refused('location_cowork_data', null));
    open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText(/^Cowork can’t use \/Users\/me\/Documents\/notes as this project’s working folder\./)).toBeInTheDocument();
  });

  it('shows the server’s text for any other 400', async () => {
    api.createProject.mockRejectedValue(refused('some_future_reason', '/Users/me', 'A reason this dialog predates.'));
    open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('A reason this dialog predates.')).toBeInTheDocument();
    expect(screen.queryByText(/as this project’s working folder/)).toBeNull();
  });

  it('keeps the folder picked after a working folder refusal, so the next Create sends it again', async () => {
    api.createProject.mockRejectedValueOnce(refused('location_agent_config', '/Users/me/Documents/notes'));
    const { onCreated } = open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await screen.findByText(/^Cowork can’t use \/Users\/me\/Documents\/notes as this project’s working folder\./);

    expect(screen.getByTitle('/Users/me/Documents/notes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change folder' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: CHOOSE })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(api.createProject).toHaveBeenCalledTimes(2);
    expect(api.createProject).toHaveBeenLastCalledWith('billing', '/Users/me/Documents/notes');
  });

  it('offers the desktop app in the browser instead of a folder picker', async () => {
    platform.isElectron = false;
    platform.isWeb = true;
    orgMode.value = true;
    open();
    const choose = screen.getByRole('button', { name: /^Use an existing folder/ });
    expect(choose).toHaveTextContent('Desktop');

    fireEvent.click(choose);

    expect(await screen.findByRole('dialog', { name: 'Use a folder on your computer in the Desktop app' })).toBeInTheDocument();
    expect(platform.pickCodeFolder).not.toHaveBeenCalled();

    // Not now returns to the form as it was, with no folder chosen.
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Desktop app/ })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(api.createProject).toHaveBeenCalledWith('billing'));
  });

  it('offers nothing inside the mobile app', () => {
    platform.isElectron = false;
    platform.isWeb = true;
    platform.isMobileShell = true;
    open();
    expect(screen.queryByRole('button', { name: /^Use an existing folder/ })).toBeNull();
  });

  it('is not offered in org mode, where the server refuses a path', () => {
    orgMode.value = true;
    open();
    expect(screen.queryByRole('button', { name: CHOOSE })).toBeNull();
  });

  it('refuses a folder the desktop finds is an agent config folder, before any create', async () => {
    launch.checkExtraFolders.mockResolvedValueOnce([{ kind: 'config_folder' }]);
    platform.pickCodeFolder.mockResolvedValueOnce({ ok: true, path: '/Users/me/claude-home' });
    open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/claude-home'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() => screen.getByText(/Cowork can’t use \/Users\/me\/claude-home as this project’s working folder\. It is, holds or sits inside a folder with your agents’ settings or keys/));
    expect(launch.checkExtraFolders).toHaveBeenCalledWith(['/Users/me/claude-home']);
    expect(api.createProject).not.toHaveBeenCalled();
    expect(screen.getByText('/Users/me/claude-home')).toBeTruthy();
  });

  it.each([
    ['a folder a config folder only links to', () => launch.checkExtraFolders.mockResolvedValueOnce([{ kind: 'links', links: [] }])],
    ['a desktop check that fails', () => launch.checkExtraFolders.mockRejectedValueOnce(new Error('no shell'))],
  ])('still creates with %s, leaving the refusal to the sidecar', async (_case, arrange) => {
    arrange();
    const first = open();
    fireEvent.click(screen.getByRole('button', { name: CHOOSE }));
    await waitFor(() => screen.getByText('/Users/me/Documents/notes'));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(first.onCreated).toHaveBeenCalled());
    expect(api.createProject).toHaveBeenCalledWith('billing', '/Users/me/Documents/notes');
  });
});
