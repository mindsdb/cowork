import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FactoryProjectConnections, FactoryProjectConnectionsPatch } from '../../api';
import type { ProjectResource } from '../../code/resourceModels';
import { ProjectConnections } from './ProjectConnections';

vi.mock('../../../platform/host', async (original) => ({
  ...await original<typeof import('../../../platform/host')>(),
  host: { getApiOrigin: () => 'http://sidecar.test', isWeb: false },
}));

const inventory = [
  { engine: 'github', name: 'personal-gh', display_name: 'Personal' },
  { engine: 'github', name: 'work-gh', display_name: 'Work' },
  { engine: 'linear', name: 'work-linear', display_name: 'Engineering' },
  { engine: 'slack', name: 'slack', display_name: 'Team Slack' },
];
const resources: ProjectResource[] = [
  { kind: 'repository', id: 'repo-1', name: 'api', provider: 'github', repository: 'example/api', commands: [], checkout_strategy: 'clone' },
  { kind: 'local_folder', id: 'notes', name: 'My notes', commands: [], path: '/notes', computer_id: 'local' },
];

function sidecar(initial: FactoryProjectConnections, refuse = false) {
  let stored = initial;
  const writes: FactoryProjectConnectionsPatch[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    expect(String(url)).toBe('http://sidecar.test/api/v1/factory/projects/alpha/connections');
    if (init?.method === 'PATCH') {
      const patch = JSON.parse(String(init.body));
      writes.push(patch);
      if (refuse) {
        return Response.json({ detail: { code: 'window_proof_required', message: 'Open this project in the Cowork window.' } }, { status: 403 });
      }
      stored = { ...stored, ...patch, repository_connections: { ...stored.repository_connections, ...patch.repository_connections } };
    }
    return Response.json(stored);
  });
  return writes;
}

const props = { projectId: 'alpha', inventory, resources, revision: 0, conditionalWrites: true, onOpenApps: vi.fn() };
const selected: FactoryProjectConnections = {
  connections: [{ provider: 'github', name: 'work-gh' }, { provider: 'linear', name: 'work-linear' }],
  repository_connections: { 'repo-1': null }, linear_team: 'ENG',
};

function openSettings(onOpenApps = vi.fn()) {
  return render(<ProjectConnections {...props} onOpenApps={onOpenApps} />);
}

async function choose(user: ReturnType<typeof userEvent.setup>, field: string, option: string) {
  await user.click(await screen.findByRole('combobox', { name: field }));
  await user.click(await screen.findByRole('option', { name: option }));
}

afterEach(() => vi.restoreAllMocks());

describe('Factory project connections', () => {
  it('holds the originally observed workspace across refresh, then reloads and requires a new selection on conflict', async () => {
    sidecar(selected);
    const user = userEvent.setup({ delay: null });
    const opened = openSettings();
    const team = await screen.findByRole('textbox', { name: 'Linear team key' });
    await user.clear(team);
    await user.type(team, 'OPS');
    const current = { ...selected, connections: [{ provider: 'linear', name: 'other' }], linear_team: 'ABC' };
    vi.mocked(fetch).mockResolvedValueOnce(Response.json(current));
    opened.rerender(<ProjectConnections {...props} revision={1} />);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Linear' })).toHaveTextContent('other'));
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ detail: 'workspace_changed' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json(current));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    const body = vi.mocked(fetch).mock.calls.find(([, options]) => options?.method === 'PATCH')?.[1]?.body;
    expect(JSON.parse(String(body))).toEqual({ expected_linear_connection: 'work-linear', linear_team: 'OPS' });
    expect(await screen.findByRole('alert')).toHaveTextContent('The Linear connection changed');
    await waitFor(() => expect(team).toHaveValue('ABC'));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('omits removed repository edits and retains the pending team after a failed refresh and retry', async () => {
    const writes = sidecar(selected);
    const user = userEvent.setup({ delay: null });
    const opened = openSettings();
    await choose(user, 'example/api', 'Work');
    const team = screen.getByRole('textbox', { name: 'Linear team key' });
    await user.clear(team);
    await user.type(team, 'OPS');
    vi.mocked(fetch).mockRejectedValueOnce(new Error('Sidecar unavailable'));
    opened.rerender(<ProjectConnections {...props} revision={1} resources={[]} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Sidecar unavailable');
    expect(team).toHaveValue('OPS');
    vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...selected, repository_connections: {} }));
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(writes).toEqual([{ linear_team: 'OPS', expected_linear_connection: 'work-linear' }]);
  });

  it('keeps v2 GitHub assignments usable and gates Linear workspace and team edits', async () => {
    const writes = sidecar(selected);
    const user = userEvent.setup({ delay: null });
    render(<ProjectConnections {...props} conditionalWrites={false} />);
    expect(await screen.findByRole('textbox', { name: 'Linear team key' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Linear' })).toBeDisabled();
    expect(screen.getByText(/Update the Factory sidecar/)).toBeVisible();
    await choose(user, 'example/api', 'Work');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(writes).toEqual([{ repository_connections: { 'repo-1': 'work-gh' } }]);
    await user.click(screen.getByRole('checkbox', { name: 'Personal' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(writes[1]).toEqual({ connections: [...selected.connections, { provider: 'github', name: 'personal-gh' }] });
  });

  it('conditions a GitHub-only connection list replacement on the saved workspace, and scopes a team key to a new workspace', async () => {
    const writes = sidecar(selected);
    const user = userEvent.setup({ delay: null });
    const other = { engine: 'linear', name: 'other-linear', display_name: 'Other workspace' };
    render(<ProjectConnections {...props} inventory={[...inventory, other]} />);
    await user.click(await screen.findByRole('checkbox', { name: 'Personal' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(writes[0]).toEqual({
      connections: [...selected.connections, { provider: 'github', name: 'personal-gh' }],
      expected_linear_connection: 'work-linear',
    });
    const team = screen.getByRole('textbox', { name: 'Linear team key' });
    await choose(user, 'Linear', 'Other workspace');
    expect(team).toHaveValue('');
    await choose(user, 'Linear', 'Engineering');
    expect(team).toHaveValue('ENG');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await choose(user, 'Linear', 'Other workspace');
    await user.type(team, 'eng');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(writes[1]).toMatchObject({ expected_linear_connection: 'work-linear', linear_team: 'ENG' });
  });

  it('distinguishes repository hosts and explains a disconnected effective account', async () => {
    sidecar({ ...selected, repository_connections: { public: null, enterprise: 'work-gh' } });
    const duplicate = (id: string, source_url: string): ProjectResource => ({
      kind: 'repository', id, name: 'api', repository: 'example/api', source_url,
      commands: [], checkout_strategy: 'clone',
    });
    render(<ProjectConnections {...props}
      inventory={inventory.map((item) => item.name === 'work-gh' ? { ...item, status: 'needs_reconnect' } : item)}
      resources={[duplicate('public', 'https://github.com/example/api'), duplicate('enterprise', 'git@git.example.com:example/api.git')]} />);
    for (const host of ['github.com', 'git.example.com']) {
      const picker = await screen.findByRole('combobox', { name: host + '/example/api' });
      expect(picker).toHaveAccessibleDescription(/Work: Reconnect needed. Open Connect Apps and Data/);
      expect(picker).not.toHaveTextContent('Use Work');
    }
  });

  it('asks before discarding edits for Connect Apps, and disables Save when normalized settings match', async () => {
    const writes = sidecar(selected);
    const user = userEvent.setup({ delay: null });
    const navigate = vi.fn();
    openSettings(navigate);
    const team = await screen.findByRole('textbox', { name: 'Linear team key' });
    expect(team).toHaveAccessibleDescription(/For ENG-123, enter ENG/);
    await user.clear(team);
    await user.type(team, 'OPS');
    const openApps = screen.getByRole('button', { name: 'Open Connect Apps and Data' });
    await user.click(openApps);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(navigate).not.toHaveBeenCalled();
    expect(team).toHaveValue('OPS');
    await user.clear(team);
    await user.type(team, ' eng ');
    await user.click(screen.getByRole('checkbox', { name: 'Work' }));
    await user.click(screen.getByRole('checkbox', { name: 'Work' }));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await choose(user, 'example/api', 'Work');
    await user.click(openApps);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard changes' }));
    expect(navigate).toHaveBeenCalledOnce();
    expect(writes).toEqual([]);
  });

  it('saves the named accounts, binding and team together, reads them on reopen, and sends explicit clears', async () => {
    const writes = sidecar({ connections: [], repository_connections: { 'repo-1': null }, linear_team: null });
    const user = userEvent.setup({ delay: null });
    const openApps = vi.fn();
    const first = openSettings(openApps);
    await user.click(await screen.findByRole('button', { name: 'Open Connect Apps and Data' }));
    expect(openApps).toHaveBeenCalledOnce();
    expect(screen.queryByText('Team Slack')).toBeNull();
    expect(screen.queryByText('My notes')).toBeNull();

    await user.click(screen.getByRole('checkbox', { name: 'Personal' }));
    expect(screen.getByRole('combobox', { name: 'example/api' })).toHaveTextContent('Use Personal');
    await user.click(screen.getByRole('checkbox', { name: 'Work' }));
    expect(screen.getByRole('combobox', { name: 'example/api' })).toHaveTextContent('Pick a GitHub connection');
    await choose(user, 'example/api', 'Work');
    await choose(user, 'Linear', 'Engineering');
    await user.type(screen.getByRole('textbox', { name: 'Linear team key' }), 'ENG');
    expect(writes).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled());
    expect(writes).toEqual([{
      connections: [
        { provider: 'github', name: 'personal-gh' }, { provider: 'github', name: 'work-gh' },
        { provider: 'linear', name: 'work-linear' },
      ],
      repository_connections: { 'repo-1': 'work-gh' }, linear_team: 'ENG', expected_linear_connection: null,
    }]);
    first.unmount();

    openSettings();
    expect(await screen.findByRole('textbox', { name: 'Linear team key' })).toHaveValue('ENG');
    expect(screen.getByRole('combobox', { name: 'example/api' })).toHaveTextContent('Work');
    await choose(user, 'example/api', 'Pick a GitHub connection');
    await user.clear(screen.getByRole('textbox', { name: 'Linear team key' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(writes[1]).toEqual({ repository_connections: { 'repo-1': null }, linear_team: null, expected_linear_connection: 'work-linear' }));
  }, 15_000);

  it('retains the saved settings on a proof refusal and lets the user cancel the draft', async () => {
    const saved: FactoryProjectConnections = {
      connections: [{ provider: 'github', name: 'work-gh' }, { provider: 'linear', name: 'work-linear' }],
      repository_connections: { 'repo-1': 'work-gh' }, linear_team: 'ENG',
    };
    const writes = sidecar(saved, true);
    const user = userEvent.setup({ delay: null });
    openSettings();
    const team = await screen.findByRole('textbox', { name: 'Linear team key' });
    await user.clear(team);
    await user.type(team, 'OPS');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Open this project in the Cowork window.');
    expect(writes).toEqual([{ linear_team: 'OPS', expected_linear_connection: 'work-linear' }]);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(team).toHaveValue('ENG');
  });
});
