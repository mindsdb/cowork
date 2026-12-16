import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { WORK_KINDS, type KindPickRow } from '../../../../shared/factory-contract';
import { FactoryKindsPane } from './FactoryKindsPane';
import { FactoryDefaultsPane } from './FactoryDefaultsPane';
import * as api from './api';

const host = vi.hoisted(() => ({ supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(), launch: vi.fn() }));
const codexModels = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  const absent = async () => ({ claude: { kind: 'not_installed' as const }, codex: { kind: 'not_installed' as const } });
  return { ...actual, factoryLaunch: host, host: { ...actual.host, factoryHealth: { cliVersions: absent, codexModels } } };
});
vi.mock('./api', async importOriginal => ({
  ...await importOriginal<typeof import('./api')>(),
  listKindPicks: vi.fn(), saveKindPick: vi.fn(), removeKindPick: vi.fn(), resetKindPick: vi.fn(),
  listDefaultPicks: vi.fn(), saveDefaultPick: vi.fn(), removeDefaultPick: vi.fn(),
}));
vi.mock('../../code/api', () => ({ codingApi: { models: async () => ({ items: ['gpt-sol-6-1'] }) } }));
/* Without the skill layer read the Skill column keeps its plain slugs; FactoryKindsPane.test.tsx covers the read. */
vi.mock('../skills/useSkillLayers', () => ({ useSkillLayers: () => ({ load: { status: 'unavailable' }, reload: () => {} }) }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactorySkill: () => () => {} }));

const projects = [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }];
const models = [{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }];
const shipped: KindPickRow = {
  id: 'row1', owner_user_id: 'owner', project_id: null, work_kind: 'refactor', harness: 'claude_code', launch_mode: 'own_login',
  model: 'claude-opus-5-5', effort: 'high', ultracode: false, mode: 'manual',
};
const override: KindPickRow = { ...shipped, id: 'project-row', project_id: 'alpha', mode: 'auto', model: 'claude-sonnet-5-5' };
const kindsProps = { projects, models, onOpenSkills: vi.fn() };

function kindRow(label: string) {
  return within(screen.getByRole('rowheader', { name: label }).closest('tr')!);
}

beforeEach(() => {
  vi.resetAllMocks();
  codexModels.mockResolvedValue({ kind: 'failed' });
  host.supportsHostedClaude.mockReturnValue(true);
  host.supportsEngine.mockReturnValue(true);
  vi.mocked(api.listKindPicks).mockResolvedValue([shipped]);
  vi.mocked(api.listDefaultPicks).mockResolvedValue([]);
  vi.mocked(api.resetKindPick).mockResolvedValue(shipped);
  vi.mocked(api.removeKindPick).mockResolvedValue(undefined);
  vi.mocked(api.saveDefaultPick).mockImplementation(async (harness, pick) => ({ ...pick, harness }));
  vi.mocked(api.saveKindPick).mockImplementation(async (kind, projectId, fields) => ({
    ...shipped, ...fields, work_kind: kind, project_id: projectId,
  }));
});

it('keeps all twelve kinds after removing a user row and offers only its shipped reset', async () => {
  const user = userEvent.setup();
  render(<FactoryKindsPane {...kindsProps} />);
  await screen.findByRole('rowheader', { name: 'Refactor' });
  expect(screen.getByRole('combobox', { name: 'For' })).toHaveTextContent('all your projects');
  expect(screen.getAllByRole('rowheader')).toHaveLength(WORK_KINDS.length);
  const refactor = kindRow('Refactor');
  await user.click(refactor.getByRole('button', { name: 'Actions for Refactor' }));
  await user.click(await screen.findByRole('menuitem', { name: /Remove Refactor/ }));
  expect(await refactor.findByText('Your defaults')).toBeVisible();
  expect(api.removeKindPick).toHaveBeenCalledWith('refactor', null);
  await user.click(refactor.getByRole('button', { name: 'Actions for Refactor' }));
  expect(screen.queryByRole('menuitem', { name: /Remove/ })).toBeNull();
  await user.click(await screen.findByRole('menuitem', { name: /Reset to the shipped picks/ }));
  expect(await refactor.findByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.5');
  await user.click(screen.getByRole('button', { name: 'Edit in Skills' }));
  expect(kindsProps.onOpenSkills).toHaveBeenCalledOnce();
  expect(screen.queryByRole('button', { name: /Add a kind/ })).toBeNull();
  expect(host.launch).not.toHaveBeenCalled();
});

it('removes only the project override and creates one again by editing the inherited row', async () => {
  const user = userEvent.setup();
  vi.mocked(api.listKindPicks).mockResolvedValue([shipped, override]);
  render(<FactoryKindsPane {...kindsProps} initialProjectId="alpha" />);
  await screen.findByRole('rowheader', { name: 'Refactor' });
  const refactor = kindRow('Refactor');
  expect(refactor.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Sonnet 5.5');
  await user.click(refactor.getByRole('button', { name: 'Actions for Refactor' }));
  await user.click(await screen.findByRole('menuitem', { name: /Remove project override/ }));
  expect(api.removeKindPick).toHaveBeenCalledWith('refactor', 'alpha');
  expect(refactor.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.5');
  await user.click(refactor.getByRole('combobox', { name: 'Starts in' }));
  await user.click(await screen.findByRole('option', { name: 'Auto' }));
  expect(api.saveKindPick).toHaveBeenCalledWith('refactor', 'alpha', {
    harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false, mode: 'auto',
  });
  expect(refactor.getByRole('combobox', { name: 'Starts in' })).toHaveTextContent('Auto');
});

it('ignores a late project read and lets General switch from Anton to the Codex engine', async () => {
  const user = userEvent.setup();
  let finish!: (rows: KindPickRow[]) => void;
  vi.mocked(api.listKindPicks).mockImplementation(async project => project === 'alpha'
    ? new Promise<KindPickRow[]>(resolve => { finish = resolve; })
    : [{ ...shipped, work_kind: 'general', harness: 'anton', launch_mode: null }]);
  const view = render(<FactoryKindsPane {...kindsProps} initialProjectId="alpha" />);
  view.rerender(<FactoryKindsPane {...kindsProps} initialProjectId="beta" />);
  expect(await screen.findByRole('button', { name: 'Anton' })).toBeVisible();
  await act(() => finish([override]));
  expect(kindRow('Refactor').getByText('Your defaults')).toBeVisible();
  const general = kindRow('General');
  await user.click(general.getByRole('button', { name: 'Anton' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Codex · MindsHub' }));
  expect(api.saveKindPick).toHaveBeenCalledWith('general', 'beta', expect.objectContaining({
    harness: 'codex_engine', launch_mode: null, model: null, effort: null, ultracode: false,
  }));
  await waitFor(() => expect(general.queryByText('Skipped on this build')).toBeNull());
});

it('keeps a kind\u2019s model and effort on a harness that offers them, under that harness\u2019s id', async () => {
  const user = userEvent.setup();
  render(<FactoryKindsPane {...kindsProps} modelMeta={{ modelEfforts: { 'opus-5-5': { efforts: ['low', 'high'] } },
    engineCatalog: { defaultModel: 'gpt-sol-6-1', models: [{ id: 'opus-5-5', name: 'Claude Opus 5.5' }], source: 'live' } }} />);
  await screen.findByRole('rowheader', { name: 'Refactor' });
  await user.click(kindRow('Refactor').getByRole('button', { name: /^Claude/ }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Codex · MindsHub' }));
  await waitFor(() => expect(api.saveKindPick).toHaveBeenCalledExactlyOnceWith('refactor', null, {
    harness: 'codex_engine', launch_mode: null, model: 'opus-5-5', effort: 'high', ultracode: false, mode: 'manual',
  }));
});

it("switches a kind to the user's own Codex, which takes Codex's efforts and no Ultracode", async () => {
  const user = userEvent.setup();
  render(<FactoryKindsPane {...kindsProps} />);
  await screen.findByRole('rowheader', { name: 'Refactor' });
  const refactor = kindRow('Refactor');
  await user.click(refactor.getByRole('button', { name: 'Claude · your sign-in' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Codex · your sign-in' }));
  expect(api.saveKindPick).toHaveBeenCalledExactlyOnceWith('refactor', null, {
    harness: 'codex_tab', launch_mode: null, model: null, effort: null, ultracode: false, mode: 'manual',
  });
  expect(await refactor.findByRole('button', { name: 'Codex · your sign-in' })).toBeVisible();
  await user.click(refactor.getByRole('button', { name: 'Effort' }));
  expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
    .toEqual(['Default effort', 'Low', 'Medium', 'High', 'Xhigh', 'Max', 'Ultra']);
  expect(screen.queryByRole('menuitemcheckbox', { name: 'Ultracode' })).toBeNull();
  await user.click(screen.getByRole('menuitemradio', { name: 'Ultra' }));
  expect(api.saveKindPick).toHaveBeenLastCalledWith('refactor', null, expect.objectContaining({ harness: 'codex_tab', effort: 'ultra' }));
});

it("shows only the own Codex's default line on a build without the engine", async () => {
  host.supportsEngine.mockReturnValue(false);
  render(<FactoryDefaultsPane models={models} />);
  await screen.findByRole('group', { name: 'Claude Code' });
  expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['Claude Code', 'Codex · your sign-in']);
});

/* The user's own Codex reads its own default at Start, never the engine's,
   whose MindsHub ids it can't run, so Settings edits it on its own line,
   with Codex's efforts. */
it("edits the own Codex's default on its own line, with Codex's efforts, apart from the engine's", async () => {
  const user = userEvent.setup();
  vi.mocked(api.listDefaultPicks).mockResolvedValue([{ harness: 'codex', model: 'gpt', effort: 'minimal', ultracode: false }]);
  render(<FactoryDefaultsPane models={models} />);
  await screen.findByRole('group', { name: 'Claude Code' });
  expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-label')))
    .toEqual(['Claude Code', 'Codex · MindsHub', 'Codex · your sign-in', 'Anton']);
  const engine = within(screen.getByRole('group', { name: 'Codex · MindsHub' }));
  expect(engine.getByRole('combobox', { name: 'Model' })).toHaveTextContent('gpt');
  const own = within(screen.getByRole('group', { name: 'Codex · your sign-in' }));
  expect(own.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Model');
  expect(own.getByRole('button', { name: 'Effort' })).toHaveTextContent('Effort');
  expect(own.queryByRole('switch')).toBeNull();
  await user.click(own.getByRole('button', { name: 'Effort' }));
  expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
    .toEqual(['Default effort', 'Low', 'Medium', 'High', 'Xhigh', 'Max', 'Ultra']);
  await user.click(screen.getByRole('menuitemradio', { name: 'Ultra' }));
  expect(api.saveDefaultPick).toHaveBeenCalledExactlyOnceWith('codex_tab', { model: null, effort: 'ultra', ultracode: false });
  expect(own.getByRole('button', { name: 'Effort' })).toHaveTextContent('Ultra');
  expect(engine.getByRole('combobox', { name: 'Model' })).toHaveTextContent('gpt');
});

it('keeps the saved value on an invalid model or refused write; settings never launch an agent', async () => {
  const user = userEvent.setup();
  vi.mocked(api.saveKindPick).mockRejectedValue(new Error('403'));
  render(<FactoryKindsPane {...kindsProps} />);
  await screen.findByRole('rowheader', { name: 'Refactor' });
  const refactor = kindRow('Refactor');
  await user.click(refactor.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Other model…' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Model ID' }), { target: { value: '--invalid' } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Start with a letter');
  expect(api.saveKindPick).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(refactor.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Sonnet 5.5' }));
  expect(await refactor.findByRole('alert')).toHaveTextContent('signed-in Cowork window');
  expect(refactor.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.5');
  expect(host.launch).not.toHaveBeenCalled();
});

it('labels the first available harness, saves one line per family, and deletes the line when the last pick clears', async () => {
  const user = userEvent.setup();
  render(<FactoryDefaultsPane models={models} />);
  const claude = within(await screen.findByRole('group', { name: 'Claude Code' }));
  expect(claude.getByText('When a kind of work sets no picks.')).toBeVisible();
  expect(claude.getByRole('switch', { name: 'Ultracode' })).toBeEnabled();
  /* Each Codex path keeps its own default, and neither takes Ultracode. */
  for (const name of ['Codex · MindsHub', 'Codex · your sign-in']) {
    expect(within(screen.getByRole('group', { name })).queryByRole('switch')).toBeNull();
  }
  await user.click(claude.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Sonnet 5.5' }));
  expect(api.saveDefaultPick).toHaveBeenCalledWith('claude_code', { model: 'claude-sonnet-5-5', effort: null, ultracode: false });
  const ultracode = claude.getByRole('switch', { name: 'Ultracode' });
  await user.click(ultracode);
  expect(ultracode).toBeChecked();
  expect(api.saveDefaultPick).toHaveBeenCalledWith('claude_code', { model: 'claude-sonnet-5-5', effort: null, ultracode: true });
  await user.click(ultracode);
  expect(ultracode).not.toBeChecked();
  await user.click(claude.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Default model' }));
  expect(api.removeDefaultPick).toHaveBeenCalledWith('claude_code');
  expect(host.launch).not.toHaveBeenCalled();
});

it('saves Ultra for a kind and the Codex default when its model advertises it', async () => {
  const user = userEvent.setup();
  const model = 'gpt-example';
  const meta = { engineCatalog: { defaultModel: model, models: [{ id: model, name: 'Example' }] },
    modelEfforts: { [model]: { efforts: ['max', 'ultra'] } } };
  vi.mocked(api.listKindPicks).mockResolvedValue([{ ...shipped, harness: 'codex_engine', launch_mode: null, model, effort: 'max' }]);
  const table = render(<FactoryKindsPane {...kindsProps} modelMeta={meta} />);
  await screen.findByRole('rowheader', { name: 'Refactor' });
  const row = kindRow('Refactor');
  await user.click(row.getByRole('button', { name: 'Effort' }));
  await user.click(screen.getByRole('menuitemradio', { name: 'Ultra' }));
  expect(api.saveKindPick).toHaveBeenCalledExactlyOnceWith('refactor', null, expect.objectContaining({ harness: 'codex_engine', model, effort: 'ultra' }));
  expect(row.getByRole('button', { name: 'Effort' })).toHaveTextContent('Ultra');
  table.unmount();

  render(<FactoryDefaultsPane modelMeta={meta} />);
  const defaults = within(await screen.findByRole('group', { name: 'Codex · MindsHub' }));
  await user.click(defaults.getByRole('button', { name: 'Effort' }));
  await user.click(screen.getByRole('menuitemradio', { name: 'Ultra' }));
  expect(api.saveDefaultPick).toHaveBeenCalledExactlyOnceWith('codex', { model: null, effort: 'ultra', ultracode: false });
  expect(defaults.getByRole('button', { name: 'Effort' })).toHaveTextContent('Ultra');
});

it('lets engine-only builds save an effort with the harness default model', async () => {
  const user = userEvent.setup();
  host.supportsHostedClaude.mockReturnValue(false);
  render(<FactoryDefaultsPane />);
  const codex = within(await screen.findByRole('group', { name: 'Codex · MindsHub' }));
  expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['Codex · MindsHub', 'Anton']);
  expect(codex.getByText('When a kind of work sets no picks.')).toBeVisible();
  await user.click(codex.getByRole('button', { name: 'Effort' }));
  expect(screen.queryByRole('menuitemradio', { name: 'Max' })).toBeNull();
  expect(screen.queryByRole('menuitemradio', { name: 'Ultra' })).toBeNull();
  await user.click(await screen.findByRole('menuitemradio', { name: 'Low' }));
  expect(api.saveDefaultPick).toHaveBeenCalledWith('codex', { model: null, effort: 'low', ultracode: false });
});

it.each([
  ['claude_code', 'Claude Code', 'claude-opus-5-5'],
  ['codex', 'Codex · MindsHub', 'gpt-sol-6-1'],
  ['codex_tab', 'Codex · your sign-in', 'gpt-6-astra'],
] as const)('clears the %s model while retaining its saved effort, then clears the line', async (family, name, model) => {
  const user = userEvent.setup();
  vi.mocked(api.listDefaultPicks).mockResolvedValue([{ harness: family, model, effort: 'high', ultracode: false }]);
  render(<FactoryDefaultsPane models={models} />);
  const line = within(await screen.findByRole('group', { name }));
  await user.click(line.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Default model' }));
  expect(api.saveDefaultPick).toHaveBeenCalledWith(family, { model: null, effort: 'high', ultracode: false });
  expect(api.removeDefaultPick).not.toHaveBeenCalled();
  expect(line.getByRole('button', { name: 'Effort' })).toHaveTextContent('High');
  await user.click(line.getByRole('button', { name: 'Effort' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Default effort' }));
  expect(api.removeDefaultPick).toHaveBeenCalledWith(family);
});

it('waits for an outstanding project save before opening that scope again', async () => {
  const user = userEvent.setup();
  let committed = { ...shipped, project_id: 'alpha' };
  let finish!: () => void;
  vi.mocked(api.listKindPicks).mockImplementation(async (project) => project === 'alpha' ? [{ ...committed }] : [shipped]);
  vi.mocked(api.saveKindPick).mockImplementationOnce(async (_kind, _project, pick) => {
    await new Promise<void>(resolve => { finish = resolve; });
    committed = { ...committed, ...pick };
    return committed;
  });
  const view = render(<FactoryKindsPane {...kindsProps} initialProjectId="alpha" />);
  await screen.findByRole('rowheader', { name: 'Refactor' });
  await user.click(kindRow('Refactor').getByRole('button', { name: 'Effort' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Low' }));
  view.rerender(<FactoryKindsPane {...kindsProps} initialProjectId="beta" />);
  await screen.findByRole('rowheader', { name: 'Refactor' });
  view.rerender(<FactoryKindsPane {...kindsProps} initialProjectId="alpha" />);
  expect(screen.queryByRole('rowheader', { name: 'Refactor' })).toBeNull();
  await act(async () => finish());
  await screen.findByRole('rowheader', { name: 'Refactor' });
  expect(committed.effort).toBe('low');
  expect(kindRow('Refactor').getByRole('button', { name: 'Effort' })).toHaveTextContent('Low');
  await user.click(kindRow('Refactor').getByRole('combobox', { name: 'Starts in' }));
  await user.click(await screen.findByRole('option', { name: 'Auto' }));
  expect(api.saveKindPick).toHaveBeenLastCalledWith('refactor', 'alpha', expect.objectContaining({ mode: 'auto', effort: 'low' }));
});

it('reopens personal defaults with the model from an outstanding save', async () => {
  const user = userEvent.setup();
  let finish!: () => void;
  vi.mocked(api.saveDefaultPick).mockImplementationOnce(async (harness, pick) => {
    await new Promise<void>(resolve => { finish = resolve; });
    const row = { ...pick, harness };
    vi.mocked(api.listDefaultPicks).mockResolvedValue([row]);
    return row;
  });
  const view = render(<FactoryDefaultsPane models={models} />);
  const claude = within(await screen.findByRole('group', { name: 'Claude Code' }));
  await user.click(claude.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Sonnet 5.5' }));
  view.unmount();
  render(<FactoryDefaultsPane models={models} />);
  expect(screen.queryByRole('group', { name: 'Claude Code' })).toBeNull();
  await act(async () => finish());
  const reopened = within(await screen.findByRole('group', { name: 'Claude Code' }));
  expect(reopened.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Sonnet 5.5');
  await user.click(reopened.getByRole('switch', { name: 'Ultracode' }));
  expect(api.saveDefaultPick).toHaveBeenLastCalledWith('claude_code',
    expect.objectContaining({ model: 'claude-sonnet-5-5', ultracode: true }));
});

it('holds the row while a switch to the user’s own Codex waits for its models', async () => {
  let read!: (models: unknown) => void;
  codexModels.mockReturnValue(new Promise(resolve => { read = resolve; }));
  const user = userEvent.setup();
  render(<FactoryKindsPane {...kindsProps} />);
  await screen.findByRole('rowheader', { name: 'Refactor' });
  const startsIn = () => kindRow('Refactor').getByRole('combobox', { name: 'Starts in' });
  await user.click(kindRow('Refactor').getByRole('button', { name: /^Claude/ }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Codex · your sign-in' }));
  expect(startsIn()).toBeDisabled();
  expect(api.saveKindPick).not.toHaveBeenCalled();
  await act(async () => { read({ kind: 'models', models: [] }); });
  await waitFor(() => expect(startsIn()).toBeEnabled());
  expect(api.saveKindPick).toHaveBeenCalledExactlyOnceWith('refactor', null, expect.objectContaining({ harness: 'codex_tab', mode: 'manual' }));
});
