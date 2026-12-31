import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import { WORK_KINDS, type KindPickRow, type StartHarness } from '../../../../shared/factory-contract';
import type { ResolvedStartPrefill } from '../start/firstStart';
import * as modelMenu from '../start/modelMenuSync';
import { readStartPrefill } from '../start/startRequest';
import { FactoryKindsPane } from './FactoryKindsPane';
import { FactoryDefaultsPane } from './FactoryDefaultsPane';
import * as api from './api';

const host = vi.hoisted(() => ({ supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(), launch: vi.fn() }));
const codexModels = vi.hoisted(() => vi.fn());
const authFetch = vi.hoisted(() => vi.fn());
vi.mock('../../api', async actual => ({ ...await actual<typeof import('../../api')>(), authFetch }));
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  const absent = async () => ({ claude: { kind: 'not_installed' as const }, codex: { kind: 'not_installed' as const } });
  return { ...actual, factoryLaunch: host, host: { ...actual.host, factoryHealth: { cliVersions: absent, codexModels } } };
});
vi.mock('./api', async importOriginal => ({
  ...await importOriginal<typeof import('./api')>(),
  listKindPicks: vi.fn(), saveKindPick: vi.fn(), removeKindPick: vi.fn(), resetKindPick: vi.fn(),
  listDefaultPicks: vi.fn(), saveDefaultPick: vi.fn(),
}));
vi.mock('../../code/api', () => ({ codingApi: { models: async () => ({ items: ['gpt-sol-6-1'] }) } }));
vi.mock('../start/startRequest', async importOriginal => ({
  ...await importOriginal<typeof import('../start/startRequest')>(), readStartPrefill: vi.fn(),
}));
/* A sidecar without the kind-stages routes, so a page shows the kind's picks alone; FactoryKindsPane.test.tsx covers the stages. */
vi.mock('../useFactoryVersion', () => ({ useFactoryVersion: () => ({ result: { kind: 'version', version: 'a', markers: [] }, retry: () => {} }) }));
vi.mock('../skills/useSkillLayers', () => ({ useSkillLayers: () => ({ load: { status: 'unavailable' }, reload: () => {} }) }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({
  useOpenFactorySkill: () => () => {},
  useOpenFactoryProjectSettingsIfMounted: () => null,
}));

const projects = [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }];
const models = [{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }];
const shipped: KindPickRow = {
  id: 'row1', owner_user_id: 'owner', project_id: null, work_kind: 'refactor', harness: 'claude_code', launch_mode: 'own_login',
  model: 'claude-opus-5-5', effort: 'high', ultracode: false, mode: 'manual',
};
const override: KindPickRow = { ...shipped, id: 'project-row', project_id: 'alpha', mode: 'auto', model: 'claude-sonnet-5-5' };
const kindsProps = { projects, models };

/* The pick the sidecar recommends for each harness. */
const RECOMMENDED: Record<StartHarness, { model: string; effort: string }> = {
  claude_code: { model: 'claude-opus-5-5', effort: 'high' }, codex_engine: { model: 'gpt-sol-6-1', effort: 'medium' },
  codex_tab: { model: 'gpt-6.1-sol', effort: 'medium' }, anton: { model: 'claude-sonnet-5-5', effort: 'medium' },
};
/* The sidecar's opening for a harness with no project and no kind. */
function opening(harness: StartHarness, source: ResolvedStartPrefill['prefill_source'],
  fields: { model: string | null; effort: string | null } = { model: null, effort: null }): ResolvedStartPrefill {
  return { prefill_source: source, prefill: {
    harness, launch_mode: harness === 'claude_code' ? 'own_login' : null, ...fields, ultracode: false, mode: 'manual',
  } };
}
function recommends() {
  vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness = 'claude_code') => opening(harness, 'recommended', RECOMMENDED[harness]));
}

/* A kind's page, once it is open. */
function kindPage(label: string) {
  return within(screen.getByRole('region', { name: label }));
}

/* The kind's page, opened from the list. */
async function openKind(label: string) {
  const list = await screen.findByRole('list', { name: 'Kinds of work' });
  await userEvent.click(within(list).getByRole('button', { name: new RegExp('^' + label) }));
  return kindPage(label);
}

beforeEach(() => {
  vi.resetAllMocks();
  codexModels.mockResolvedValue({ kind: 'failed' });
  host.supportsHostedClaude.mockReturnValue(true);
  host.supportsEngine.mockReturnValue(true);
  vi.mocked(api.listKindPicks).mockResolvedValue([shipped]);
  vi.mocked(api.listDefaultPicks).mockResolvedValue([]);
  /* The sidecar recommends no pick unless a test says so. */
  vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness = 'claude_code') => opening(harness, 'harness_default'));
  vi.mocked(api.resetKindPick).mockResolvedValue(shipped);
  vi.mocked(api.removeKindPick).mockResolvedValue(undefined);
  vi.mocked(api.saveDefaultPick).mockImplementation(async (harness, pick) => ({ ...pick, harness }));
  vi.mocked(api.saveKindPick).mockImplementation(async (kind, projectId, fields) => ({
    ...shipped, ...fields, work_kind: kind, project_id: projectId,
  }));
});

it('keeps every kind after a user row goes, and then offers only its reset, which asks first', async () => {
  const user = userEvent.setup();
  render(<FactoryKindsPane {...kindsProps} />);
  const list = await screen.findByRole('list', { name: 'Kinds of work' });
  expect(within(list).getAllByRole('button')).toHaveLength(WORK_KINDS.length);
  expect(screen.getByRole('combobox', { name: 'For' })).toHaveTextContent('all your projects');
  const refactor = await openKind('Refactor');
  await user.click(refactor.getByRole('button', { name: 'Actions for Refactor' }));
  await user.click(await screen.findByRole('menuitem', { name: /Remove Refactor/ }));
  expect(await refactor.findByText('Your defaults')).toBeVisible();
  expect(api.removeKindPick).toHaveBeenCalledWith('refactor', null);
  await user.click(refactor.getByRole('button', { name: 'Actions for Refactor' }));
  expect(screen.queryByRole('menuitem', { name: /Remove/ })).toBeNull();
  await user.click(await screen.findByRole('menuitem', { name: /Reset Refactor to Factory’s/ }));
  const confirm = within(await screen.findByRole('dialog', { name: 'Reset Refactor to Factory’s?' }));
  expect(confirm.getByText('Plan’s picks go back to Factory’s.')).toBeVisible();
  expect(api.resetKindPick).not.toHaveBeenCalled();
  await user.click(confirm.getByRole('button', { name: 'Reset' }));
  expect(await refactor.findByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.5');
  expect(api.resetKindPick).toHaveBeenCalledExactlyOnceWith('refactor', null);
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Reset Refactor to Factory’s?' })).toBeNull());
  expect(host.launch).not.toHaveBeenCalled();
});

it('saves the family unchanged on an effort edit and keeps a version the user pins by id', async () => {
  const user = userEvent.setup();
  vi.mocked(api.listKindPicks).mockResolvedValue([{ ...shipped, model: 'opus' }]);
  render(<FactoryKindsPane {...kindsProps} models={[{ id: 'claude-opus-5-6', name: 'Claude Opus 5.6' }]} />);
  const row = await openKind('Refactor');
  const model = row.getByRole('combobox', { name: 'Model' });
  expect(model).toHaveTextContent(/^Opus$/);
  await user.click(row.getByRole('button', { name: 'Effort' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Medium' }));
  expect(api.saveKindPick).toHaveBeenCalledWith('refactor', null, expect.objectContaining({ model: 'opus', effort: 'medium' }));
  await user.click(model);
  await user.click(await screen.findByRole('option', { name: 'Other model…' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Model ID' }), { target: { value: 'claude-opus-5-5' } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(api.saveKindPick).toHaveBeenLastCalledWith('refactor', null, expect.objectContaining({ model: 'claude-opus-5-5', effort: 'medium' }));
  expect(model).toHaveTextContent('Opus 5.5');
});

it('keeps one menu subscription across row changes and refreshes once per notification', async () => {
  const subscribe = vi.spyOn(modelMenu, 'subscribeStoredModelMenu');
  try {
    const view = render(<FactoryKindsPane {...kindsProps} />);
    await openKind('Refactor');
    view.rerender(<FactoryKindsPane {...kindsProps} models={[...models]} />);
    authFetch.mockResolvedValue({ ok: true, status: 204 });
    const sync = renderHook((streamOpens: number) => modelMenu.useModelMenuSync({ enabled: true, models, streamOpens }), { initialProps: 1 });
    await waitFor(() => expect(api.listKindPicks).toHaveBeenCalledTimes(2));
    sync.rerender(2);
    await waitFor(() => expect(api.listKindPicks).toHaveBeenCalledTimes(3));
    expect(subscribe).toHaveBeenCalledOnce();
  } finally {
    subscribe.mockRestore();
  }
});

it('refreshes a mounted kind after a new menu and keeps an edit that finishes during a refresh', async () => {
  const user = userEvent.setup();
  const hub = { ...shipped, launch_mode: 'mindshub' as const };
  const updated = { ...hub, model: 'claude-opus-5-7' };
  const catalog = [{ id: updated.model, name: 'Claude Opus 5.7' }];
  vi.mocked(api.listKindPicks).mockResolvedValueOnce([hub]).mockResolvedValue([updated]);
  render(<FactoryKindsPane {...kindsProps} models={catalog} />);
  const row = await openKind('Refactor');
  const model = row.getByRole('combobox', { name: 'Model' });
  expect(model).toHaveTextContent('Opus 5.5');
  authFetch.mockResolvedValue({ ok: true, status: 204 });
  const sync = renderHook((streamOpens: number) => modelMenu.useModelMenuSync({ enabled: true, models: catalog, streamOpens }), { initialProps: 1 });
  await waitFor(() => expect(model).toHaveTextContent('Opus 5.7'));
  let finish!: (rows: KindPickRow[]) => void;
  vi.mocked(api.listKindPicks).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  sync.rerender(2);
  await waitFor(() => expect(api.listKindPicks).toHaveBeenCalledTimes(3));
  await user.click(row.getByRole('button', { name: 'Effort' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Medium' }));
  expect(api.saveKindPick).toHaveBeenCalledWith('refactor', null, expect.objectContaining({ model: updated.model, effort: 'medium' }));
  vi.mocked(api.listKindPicks).mockResolvedValue([{ ...updated, effort: 'medium' }]);
  await act(async () => finish([updated]));
  expect(row.getByRole('button', { name: 'Effort' })).toHaveTextContent('Medium');
});

it('sends the stored family when an effort edit beats the refresh for a newer MindsHub release', async () => {
  const user = userEvent.setup();
  const hub = { ...shipped, launch_mode: 'mindshub' as const, model_alias: 'opus' };
  const updated = { ...hub, model: 'claude-opus-5-7' };
  const edited = { ...updated, effort: 'medium' };
  const catalog = [{ id: updated.model, name: 'Claude Opus 5.7' }];
  let finish!: (rows: KindPickRow[]) => void;
  vi.mocked(api.listKindPicks).mockResolvedValueOnce([hub])
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue([edited]);
  vi.mocked(api.saveKindPick).mockResolvedValueOnce(edited);
  render(<FactoryKindsPane {...kindsProps} models={catalog} />);
  const row = await openKind('Refactor');
  const model = row.getByRole('combobox', { name: 'Model' });
  authFetch.mockResolvedValue({ ok: true, status: 204 });
  renderHook(() => modelMenu.useModelMenuSync({ enabled: true, models: catalog, streamOpens: 1 }));
  await waitFor(() => expect(api.listKindPicks).toHaveBeenCalledTimes(2));
  expect(model).toHaveTextContent('Opus 5.5');
  await user.click(row.getByRole('button', { name: 'Effort' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Medium' }));
  expect(api.saveKindPick).toHaveBeenCalledExactlyOnceWith('refactor', null, {
    harness: 'claude_code', launch_mode: 'mindshub', model: 'opus', effort: 'medium', ultracode: false, mode: 'manual',
  });
  await act(async () => finish([updated]));
  await waitFor(() => expect(api.listKindPicks).toHaveBeenCalledTimes(3));
  expect(model).toHaveTextContent('Opus 5.7');
  expect(row.getByRole('button', { name: 'Effort' })).toHaveTextContent('Medium');
});

it('keeps the family on a switch of Claude sign-in and saves an explicit MindsHub model change', async () => {
  const user = userEvent.setup();
  const family = { ...shipped, model: 'opus' };
  vi.mocked(api.listKindPicks).mockResolvedValue([family]);
  vi.mocked(api.saveKindPick).mockResolvedValueOnce({ ...shipped, launch_mode: 'mindshub', model_alias: 'opus' });
  render(<FactoryKindsPane {...kindsProps} />);
  const row = await openKind('Refactor');
  await user.click(row.getByRole('button', { name: 'Claude · your sign-in' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Claude · MindsHub' }));
  expect(api.saveKindPick).toHaveBeenCalledWith('refactor', null, expect.objectContaining({ launch_mode: 'mindshub', model: 'opus' }));
  await user.click(row.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Sonnet 5.5' }));
  expect(api.saveKindPick).toHaveBeenLastCalledWith('refactor', null, expect.objectContaining({ model: 'claude-sonnet-5-5' }));
});

it('removes only the project override and creates one again by editing the inherited row', async () => {
  const user = userEvent.setup();
  vi.mocked(api.listKindPicks).mockResolvedValue([shipped, override]);
  render(<FactoryKindsPane {...kindsProps} initialProjectId="alpha" />);
  const refactor = await openKind('Refactor');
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
  const refactor = await openKind('Refactor');
  await act(() => finish([override]));
  expect(refactor.getByText('Your defaults')).toBeVisible();
  await user.click(refactor.getByRole('button', { name: 'Kinds of work' }));
  const general = await openKind('General');
  await user.click(general.getByRole('button', { name: 'Anton' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Codex · MindsHub' }));
  expect(api.saveKindPick).toHaveBeenCalledWith('general', 'beta', expect.objectContaining({
    harness: 'codex_engine', launch_mode: null, model: null, effort: null, ultracode: false,
  }));
  await waitFor(() => expect(general.queryByText('Skipped on this build')).toBeNull());
});

it('keeps a kind\u2019s model and effort on a harness that offers them, under that harness\u2019s id', async () => {
  const user = userEvent.setup();
  vi.mocked(api.listKindPicks).mockResolvedValue([{ ...shipped, launch_mode: 'mindshub', model_alias: 'opus' }]);
  render(<FactoryKindsPane {...kindsProps} modelMeta={{ modelEfforts: { 'opus-5-5': { efforts: ['low', 'high'] } },
    engineCatalog: { defaultModel: 'gpt-sol-6-1', models: [{ id: 'opus-5-5', name: 'Claude Opus 5.5' }], source: 'live' } }} />);
  await openKind('Refactor');
  await user.click(kindPage('Refactor').getByRole('button', { name: /^Claude/ }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Codex · MindsHub' }));
  await waitFor(() => expect(api.saveKindPick).toHaveBeenCalledExactlyOnceWith('refactor', null, {
    harness: 'codex_engine', launch_mode: null, model: 'opus-5-5', effort: 'high', ultracode: false, mode: 'manual',
  }));
});

it("switches a kind to the user's own Codex, which takes Codex's efforts and no Ultracode", async () => {
  const user = userEvent.setup();
  render(<FactoryKindsPane {...kindsProps} />);
  const refactor = await openKind('Refactor');
  await user.click(refactor.getByRole('button', { name: 'Claude · your sign-in' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Codex · your sign-in' }));
  expect(api.saveKindPick).toHaveBeenCalledExactlyOnceWith('refactor', null, {
    harness: 'codex_tab', launch_mode: null, model: null, effort: null, ultracode: false, mode: 'manual',
  });
  expect(await refactor.findByRole('button', { name: 'Codex · your sign-in' })).toBeVisible();
  await user.click(refactor.getByRole('button', { name: 'Effort' }));
  expect(screen.getAllByRole('menuitemradio').map(item => item.textContent))
    .toEqual(['Default effort', 'Low', 'Medium', 'High', 'Xhigh', 'Max', 'Ultra']);
  expect(refactor.queryByRole('switch', { name: 'Ultracode' })).toBeNull();
  await user.click(screen.getByRole('menuitemradio', { name: 'Ultra' }));
  expect(api.saveKindPick).toHaveBeenLastCalledWith('refactor', null, expect.objectContaining({ harness: 'codex_tab', effort: 'ultra' }));
});

it("shows only the own Codex's default line on a build without the engine", async () => {
  host.supportsEngine.mockReturnValue(false);
  render(<FactoryDefaultsPane models={models} />);
  await screen.findByRole('group', { name: 'Claude' });
  expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-label'))).toEqual(['Claude', 'Codex · your sign-in']);
});

/* The user's own Codex reads its own default at Start, never the engine's,
   whose MindsHub ids it can't run, so Settings edits it on its own line,
   with Codex's efforts. */
it("edits the own Codex's default on its own line, with Codex's efforts, apart from the engine's", async () => {
  const user = userEvent.setup();
  vi.mocked(api.listDefaultPicks).mockResolvedValue([{ harness: 'codex', model: 'gpt', effort: 'minimal', ultracode: false }]);
  render(<FactoryDefaultsPane models={models} />);
  await screen.findByRole('group', { name: 'Claude' });
  expect(screen.getAllByRole('group').map(group => group.getAttribute('aria-label')))
    .toEqual(['Claude', 'Codex · MindsHub', 'Codex · your sign-in', 'Anton']);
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
  const refactor = await openKind('Refactor');
  await user.click(refactor.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Other model…' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Model ID' }), { target: { value: '--invalid' } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Start with a letter');
  expect(api.saveKindPick).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(refactor.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Sonnet' }));
  expect(await refactor.findByRole('alert')).toHaveTextContent('signed-in Cowork window');
  expect(refactor.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.5');
  expect(host.launch).not.toHaveBeenCalled();
});

it('labels the first available harness, saves one line per family, and saves the line with nothing picked when the last pick clears', async () => {
  const user = userEvent.setup();
  render(<FactoryDefaultsPane models={models} />);
  const claude = within(await screen.findByRole('group', { name: 'Claude' }));
  expect(claude.getByText('When a kind of work sets no picks.')).toBeVisible();
  expect(claude.getByRole('switch', { name: 'Ultracode' })).toBeEnabled();
  /* Each Codex path keeps its own default, and neither takes Ultracode. */
  for (const name of ['Codex · MindsHub', 'Codex · your sign-in']) {
    expect(within(screen.getByRole('group', { name })).queryByRole('switch')).toBeNull();
  }
  await user.click(claude.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Sonnet' }));
  expect(api.saveDefaultPick).toHaveBeenCalledWith('claude_code', { model: 'sonnet', effort: null, ultracode: false });
  const ultracode = claude.getByRole('switch', { name: 'Ultracode' });
  await user.click(ultracode);
  expect(ultracode).toBeChecked();
  expect(api.saveDefaultPick).toHaveBeenCalledWith('claude_code', { model: 'sonnet', effort: null, ultracode: true });
  await user.click(ultracode);
  expect(ultracode).not.toBeChecked();
  await user.click(claude.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Default model' }));
  expect(api.saveDefaultPick).toHaveBeenLastCalledWith('claude_code', { model: null, effort: null, ultracode: false });
  expect(host.launch).not.toHaveBeenCalled();
});

it('saves Ultra for a kind and the Codex default when its model advertises it', async () => {
  const user = userEvent.setup();
  const model = 'gpt-example';
  const meta = { engineCatalog: { defaultModel: model, models: [{ id: model, name: 'Example' }] },
    modelEfforts: { [model]: { efforts: ['max', 'ultra'] } } };
  vi.mocked(api.listKindPicks).mockResolvedValue([{ ...shipped, harness: 'codex_engine', launch_mode: null, model, effort: 'max' }]);
  const table = render(<FactoryKindsPane {...kindsProps} modelMeta={meta} />);
  const row = await openKind('Refactor');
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
  ['claude_code', 'Claude', 'claude-opus-5-5'],
  ['codex', 'Codex · MindsHub', 'gpt-sol-6-1'],
  ['codex_tab', 'Codex · your sign-in', 'gpt-6-astra'],
] as const)('clears the %s model while retaining its saved effort, then saves the line with nothing picked', async (family, name, model) => {
  const user = userEvent.setup();
  vi.mocked(api.listDefaultPicks).mockResolvedValue([{ harness: family, model, effort: 'high', ultracode: false }]);
  render(<FactoryDefaultsPane models={models} />);
  const line = within(await screen.findByRole('group', { name }));
  await user.click(line.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Default model' }));
  expect(api.saveDefaultPick).toHaveBeenCalledExactlyOnceWith(family, { model: null, effort: 'high', ultracode: false });
  expect(line.getByRole('button', { name: 'Effort' })).toHaveTextContent('High');
  await user.click(line.getByRole('button', { name: 'Effort' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Default effort' }));
  expect(api.saveDefaultPick).toHaveBeenLastCalledWith(family, { model: null, effort: null, ultracode: false });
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
  await openKind('Refactor');
  await user.click(kindPage('Refactor').getByRole('button', { name: 'Effort' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Low' }));
  view.rerender(<FactoryKindsPane {...kindsProps} initialProjectId="beta" />);
  await screen.findByRole('list', { name: 'Kinds of work' });
  view.rerender(<FactoryKindsPane {...kindsProps} initialProjectId="alpha" />);
  expect(screen.queryByRole('list', { name: 'Kinds of work' })).toBeNull();
  await act(async () => finish());
  await openKind('Refactor');
  expect(committed.effort).toBe('low');
  expect(kindPage('Refactor').getByRole('button', { name: 'Effort' })).toHaveTextContent('Low');
  await user.click(kindPage('Refactor').getByRole('combobox', { name: 'Starts in' }));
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
  const claude = within(await screen.findByRole('group', { name: 'Claude' }));
  await user.click(claude.getByRole('combobox', { name: 'Model' }));
  await user.click(await screen.findByRole('option', { name: 'Sonnet' }));
  view.unmount();
  render(<FactoryDefaultsPane models={models} />);
  expect(screen.queryByRole('group', { name: 'Claude' })).toBeNull();
  await act(async () => finish());
  const reopened = within(await screen.findByRole('group', { name: 'Claude' }));
  expect(reopened.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Sonnet');
  await user.click(reopened.getByRole('switch', { name: 'Ultracode' }));
  expect(api.saveDefaultPick).toHaveBeenLastCalledWith('claude_code',
    expect.objectContaining({ model: 'sonnet', ultracode: true }));
});

it('holds the picks and Reset while a switch to the user’s own Codex waits for its models', async () => {
  let read!: (models: unknown) => void;
  codexModels.mockReturnValue(new Promise(resolve => { read = resolve; }));
  const user = userEvent.setup();
  render(<FactoryKindsPane {...kindsProps} />);
  await openKind('Refactor');
  const startsIn = () => kindPage('Refactor').getByRole('combobox', { name: 'Starts in' });
  await user.click(kindPage('Refactor').getByRole('button', { name: /^Claude/ }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Codex · your sign-in' }));
  expect(startsIn()).toBeDisabled();
  const actions = kindPage('Refactor').getByRole('button', { name: 'Actions for Refactor' });
  expect(actions).toBeDisabled();
  expect(api.saveKindPick).not.toHaveBeenCalled();
  await act(async () => { read({ kind: 'models', models: [] }); });
  await waitFor(() => expect(startsIn()).toBeEnabled());
  expect(actions).toBeEnabled();
  expect(api.saveKindPick).toHaveBeenCalledExactlyOnceWith('refactor', null, expect.objectContaining({ harness: 'codex_tab', mode: 'manual' }));
});

it('shows the recommended pick, marked Recommended, on a default line with no saved default, and saves nothing until a change', async () => {
  const user = userEvent.setup();
  recommends();
  vi.mocked(api.listDefaultPicks).mockResolvedValue([{ harness: 'codex', model: 'gpt', effort: 'low', ultracode: false }]);
  render(<FactoryDefaultsPane models={models} />);
  const claude = within(await screen.findByRole('group', { name: 'Claude' }));
  expect(await claude.findByText('Recommended')).toBeVisible();
  expect(claude.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.5');
  expect(claude.getByRole('button', { name: 'Effort' })).toHaveTextContent('High');
  const own = within(screen.getByRole('group', { name: 'Codex · your sign-in' }));
  expect(await own.findByText('Recommended')).toBeVisible();
  expect(own.getByRole('combobox', { name: 'Model' })).toHaveTextContent('GPT-6.1 Sol');
  expect(own.getByRole('button', { name: 'Effort' })).toHaveTextContent('Medium');
  expect(await within(screen.getByRole('group', { name: 'Anton' })).findByText('Recommended')).toBeVisible();
  /* A line with a saved default shows it, with no tag, and reads no recommendation. */
  const engine = within(screen.getByRole('group', { name: 'Codex · MindsHub' }));
  expect(engine.getByRole('combobox', { name: 'Model' })).toHaveTextContent('gpt');
  expect(engine.getByRole('button', { name: 'Effort' })).toHaveTextContent('Low');
  expect(engine.queryByText('Recommended')).toBeNull();
  expect(vi.mocked(readStartPrefill).mock.calls.map(call => [call[0], call[1], call[3]]).sort())
    .toEqual([[null, null, 'anton'], [null, null, 'claude_code'], [null, null, 'codex_tab']]);
  expect(api.saveDefaultPick).not.toHaveBeenCalled();

  /* The user's change saves the line as it then reads, and the tag leaves. */
  await user.click(claude.getByRole('button', { name: 'Effort' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Low' }));
  expect(api.saveDefaultPick).toHaveBeenCalledExactlyOnceWith('claude_code', { model: 'claude-opus-5-5', effort: 'low', ultracode: false });
  await waitFor(() => expect(claude.queryByText('Recommended')).toBeNull());
  expect(claude.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.5');
  expect(claude.getByRole('button', { name: 'Effort' })).toHaveTextContent('Low');
});

it("keeps a cleared default line on the harness's own defaults, saved with nothing picked, in place of the recommended pick", async () => {
  const user = userEvent.setup();
  recommends();
  vi.mocked(api.listDefaultPicks).mockResolvedValue([{ harness: 'claude_code', model: null, effort: 'low', ultracode: false }]);
  render(<FactoryDefaultsPane models={models} />);
  const claude = within(await screen.findByRole('group', { name: 'Claude' }));
  await user.click(claude.getByRole('button', { name: 'Effort' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Default effort' }));
  expect(api.saveDefaultPick).toHaveBeenCalledExactlyOnceWith('claude_code', { model: null, effort: null, ultracode: false });
  await waitFor(() => expect(claude.getByRole('button', { name: 'Effort' })).toHaveTextContent('Effort'));
  expect(claude.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Model');
  expect(claude.queryByText('Recommended')).toBeNull();
  expect(vi.mocked(readStartPrefill).mock.calls.some(call => call[3] === 'claude_code')).toBe(false);
});

it('shows a default saved with nothing picked as the harness default, untagged, and reads no recommendation for it', async () => {
  recommends();
  vi.mocked(api.listDefaultPicks).mockResolvedValue([{ harness: 'claude_code', model: null, effort: null, ultracode: false }]);
  render(<FactoryDefaultsPane models={models} />);
  const claude = within(await screen.findByRole('group', { name: 'Claude' }));
  /* The other lines have no saved default, and show theirs. */
  expect(await within(screen.getByRole('group', { name: 'Anton' })).findByText('Recommended')).toBeVisible();
  expect(claude.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Model');
  expect(claude.getByRole('button', { name: 'Effort' })).toHaveTextContent('Effort');
  expect(claude.queryByText('Recommended')).toBeNull();
  expect(vi.mocked(readStartPrefill).mock.calls.some(call => call[3] === 'claude_code')).toBe(false);
});

it.each([
  ['the sidecar recommends none for the harness', async () => opening('claude_code', 'harness_default')],
  ['the sidecar answers a default saved since', async () => opening('claude_code', 'user_default', { model: 'claude-sonnet-5-5', effort: 'low' })],
  ['the read fails', async () => { throw new Error('offline'); }],
])('shows a default line with no saved default as the harness default, untagged, when %s', async (_case, answer) => {
  vi.mocked(readStartPrefill).mockImplementation(answer);
  render(<FactoryDefaultsPane models={models} />);
  const claude = within(await screen.findByRole('group', { name: 'Claude' }));
  await waitFor(() => expect(readStartPrefill).toHaveBeenCalledWith(null, null, expect.any(AbortSignal), 'claude_code'));
  await act(async () => {});
  expect(claude.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Model');
  expect(claude.getByRole('button', { name: 'Effort' })).toHaveTextContent('Effort');
  expect(claude.queryByText('Recommended')).toBeNull();
});
