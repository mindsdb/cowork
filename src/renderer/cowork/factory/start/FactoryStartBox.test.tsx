import { START_HARNESSES, type FactoryFirstStart, type FactoryStartPick, type StartHarness, type WorkItemMode } from '../../../../shared/factory-contract';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { writeFileSync } from 'node:fs';
import { useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pickFactoryProject, readFactoryProject } from '../factoryProject';
import { expectTurnedOff, expectTurnedOn } from '../../../../../tests/helpers/turnedOff';
import { fakeFactoryAccount } from '../../../../../tests/helpers/factoryAccount';
import { host as platformHost } from '../../../platform/host';
import { FactorySignInProvider } from '../account/FactorySignIn';
import { setFactoryServiceAnswering } from '../account/useFactoryAccount';
import { libraryMarkdownAddress } from '../../components/markdown/markdownReader';
import { FactoryStartBox, type PageUpdateOpening } from './FactoryStartBox';
import { fetchDatasources, fetchFactoryProjectConnections, type FactoryProjectConnections } from '../../api';
import { hasLinearIssueLink, linearSetupAction } from './LinearConnectionNotice';
import { requestTrayStart, requestPageUpdate, usePageUpdateStart, type PageUpdateTarget } from './pageUpdateStart';
import { forgetTodoStart, requestTodoStart, todoStartSeed, useTodoStart } from './todoStart';
import { readPage, type PageDetail } from '../library/pages';
import { agent, snapshot, workItem } from '../inbox/inboxFixtures';
import { buildEntries } from '../inbox/inboxModel';
import { InboxEntriesProvider } from '../inbox/inboxSnapshot';
import type { WorkItemWithoutRepositories } from '../workItems';
import { readFirstStart, type ResolvedStartPrefill } from './firstStart';
import {
  createStartWorkItem, MindsHubCostRecordsPending, NoCoordinatorRefused, PrFixRefused, readStartPrefill, StartCreateRefused, StartModeChanged,
} from './startRequest';
import { useStartPrefill } from './useStartPrefill';
import { postFirstStartAnswer } from '../asks/useFactoryAsks';
import { markWorkItemRead } from '../workItems';
import { readCoordinator, startCoordinator } from '../coordinator/coordinatorApi';
import { askCoordinator } from '../coordinator/askCoordinator';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import type { InboxSnapshot } from '../inbox/inboxModel';
import type { WorkItemSuggestion } from '../../../../shared/factory-contract';
import type { FactoryCoordinator, FactoryCoordinatorSession } from '../../../../shared/factory-contract';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import type { FactoryAsk } from '../asks/types';
import { forgetSpawnChecks } from './spawnChecks';
import type { FactoryStartReceipt } from '../../../../shared/factory-contract';
import { changeLocale, sharedTranslator } from '../../../lib/i18n';
import { ToastProvider } from '../../components/ui/Toast';
import askFirstFile from './askFirstMatrix.json';
import askFirstBase from './askFirstMatrix.start_box.base-3b8ac1177.json';

const host = vi.hoisted(() => ({
  supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn(), readMemory: vi.fn(), launch: vi.fn(), heldSetup: vi.fn(), onOpened: vi.fn(() => () => {}), agents: vi.fn(async (): Promise<{ sessionId: string; running: boolean }[]> => []),
  readPermission: vi.fn(), mindshubNotices: vi.fn(async () => []), resumeStopped: vi.fn(), checkBranch: vi.fn(),
}));
/* Records each diagnostic the box logs, so a test can read its event. */
const diagnosticSpy = vi.hoisted(() => vi.fn());
vi.mock('../../../../shared/diagnostics', async importActual => ({
  ...await importActual<typeof import('../../../../shared/diagnostics')>(),
  diagnostic: diagnosticSpy,
}));
const cliVersions = vi.hoisted(() => vi.fn());
/* Codex's own list of the models it ships with; none unless a test gives one. */
const codexModels = vi.hoisted(() => vi.fn());
vi.mock('../../api', async actual => ({
  ...await actual<typeof import('../../api')>(), fetchFactoryProjectConnections: vi.fn(), fetchDatasources: vi.fn(),
}));
const fetchProject = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  return { ...actual, host: { ...actual.host, factoryHealth: { cliVersions, codexModels } }, factoryLaunch: host };
});
vi.mock('../../code/api', () => ({
  codingApi: { project: fetchProject, models: vi.fn(async () => ({ items: ['gpt-other'] })) }, projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('./startRequest', async actual => ({ ...await actual<typeof import('./startRequest')>(), createStartWorkItem: vi.fn(), readStartPrefill: vi.fn() }));
vi.mock('./firstStart', async actual => ({ ...await actual<typeof import('./firstStart')>(), readFirstStart: vi.fn() }));
vi.mock('../asks/useFactoryAsks', () => ({ postFirstStartAnswer: vi.fn() }));
vi.mock('../library/pages', async actual => ({ ...await actual<typeof import('../library/pages')>(), readPage: vi.fn() }));
vi.mock('../workItems', async actual => ({ ...await actual<typeof import('../workItems')>(), markWorkItemRead: vi.fn() }));
vi.mock('../coordinator/coordinatorApi', () => ({ readCoordinator: vi.fn(), startCoordinator: vi.fn() }));
vi.mock('../coordinator/askCoordinator', async actual => ({
  ...await actual<typeof import('../coordinator/askCoordinator')>(), askCoordinator: vi.fn(async () => ({ kind: 'typed', id: 'rec_1', agentName: 'coord-alpha', state: 'typed' })),
}));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => vi.fn(), useOpenBackendSettings: () => vi.fn() }));
vi.mock('../../components/ProjectPicker', () => ({ default: ({ project, projects, onChange }: {
  project: { id: string } | null; projects: typeof alpha[]; onChange: (project: typeof alpha) => void;
}) => <select aria-label="Project" value={project?.id ?? ''} onChange={event => onChange(projects.find(row => row.id === event.target.value)!)}>
  {!project && <option value="">No project</option>}
  {projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
</select> }));

const alpha = { id: '09aca8eb-f48a-46a9-8771-b97447cbd320', name: 'alpha' };
const WORK_ITEM_ID = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const receipt: FactoryStartReceipt = { id: WORK_ITEM_ID, proposal_ask_id: 'ask12', last_seq: 12 };
let status: FactoryFirstStart;
const options = (seq: number) => expect.objectContaining({ expectedOpenedSeq: seq });
const projects = [alpha];
const success = { ok: true, agent: { sessionId: 's12', workItemId: WORK_ITEM_ID } };
const props = { storeKey: 'user1/project1', initialProjectId: alpha.id, projects };
const harnessDefault: ResolvedStartPrefill = {
  prefill: { harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, mode: 'manual' },
  prefill_source: 'harness_default',
};
const docsRow: ResolvedStartPrefill = {
  prefill: { ...harnessDefault.prefill, model: 'claude-sonnet-5-5', effort: 'low' },
  prefill_source: 'kind_of_work_table',
};
const testsRow: ResolvedStartPrefill = {
  prefill: { harness: 'codex_engine', launch_mode: null, model: 'gpt-sol-6-1', effort: 'medium', ultracode: false, mode: 'manual' },
  prefill_source: 'kind_of_work_table',
};
const t = sharedTranslator('factory');

beforeEach(() => {
  vi.resetAllMocks();
  forgetSpawnChecks();
  sessionStorage.clear();
  localStorage.clear();
  host.supportsEngine.mockReturnValue(true);
  host.supportsHostedClaude.mockReturnValue(true);
  host.preflight.mockResolvedValue([]);
  host.projectChecks.mockResolvedValue([]);
  cliVersions.mockResolvedValue({ claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'not_installed' } });
  host.readMemory.mockResolvedValue({ level: 'warning', swap: 'total = 1024M' });
  host.launch.mockResolvedValue(success);
  fetchProject.mockResolvedValue({ resources: [{ kind: 'repository', local_path: '/work/project' }] });
  status = { work_item_id: WORK_ITEM_ID, ask_id: 'ask12', opened_seq: 3, original_opening: true, state: 'approved', work_kind: 'small_fix',
    flow_agent: 'start_work', pick: { model: null, effort: null, ultracode: false }, session_id: null };
  host.heldSetup.mockResolvedValue(null);
  vi.mocked(markWorkItemRead).mockResolvedValue();
  host.agents.mockResolvedValue([]);
  /* The project has no coordinator, and none starts, unless a test sets one. */
  vi.mocked(readCoordinator).mockRejectedValue(new Error('no coordinator read'));
  vi.mocked(readStartPrefill).mockResolvedValue(harnessDefault);
  vi.mocked(readFirstStart).mockImplementation(async () => status);
  vi.mocked(createStartWorkItem).mockImplementation(async request => {
    status = { ...status, work_kind: request.work_kind, pick: request.pick, opening: request.opening };
    return receipt;
  });
});

const description = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /describe the work/i });
const start = () => screen.getByRole('button', { name: /^Start$/ });
/* The kind pill: "Kind of work" with a kind picked, "Kind: Plan decides"
   with none, which it also shows. */
const kindPill = () => screen.getByRole('combobox', { name: /^Kind/ });
/* The tooltip on the kind menu's Plan decides row, whose line reads only noKindShort. */
const noKindShort = 'Plan proposes one';
const noKindLead = 'With no kind picked, Plan proposes one as it hands off, and you can change it on the work item\u2019s page.';
/* The lead line anywhere but in the kind menu, which stays mounted while closed. */
const leadOverBox = () => screen.queryByText(noKindLead, { ignore: '[role="listbox"] *, script, style' });
/* Why Start is off, which Start's tooltip says and the box names as its description. */
const offText = 'Describe the work to start.';
const offProject = 'Pick a project to start.';
/* A kind's row in the menu, whose name starts with the kind and goes on with its agents. */
const kindRow = (label: string) => screen.getByRole('option', { name: new RegExp('^' + label, 'i') });
async function choose(label: string) {
  const user = userEvent.setup();
  await user.click(kindPill());
  await user.click(kindRow(label));
}
/* Where the picks came from: the tooltip of the foot's picks. */
async function expectPickSource(text: string) {
  const picks = () => document.querySelector('.factory-start__agent-picks')!;
  /* The tooltip comes with the source, so a pointer that came first moves out and in again. */
  await waitFor(async () => {
    await userEvent.unhover(picks());
    await userEvent.hover(picks());
    expect(await screen.findByText(text, { ignore: 'script, style, [hidden], [hidden] *' }, { timeout: 200 })).toBeInTheDocument();
  }, { timeout: 3000 });
  await userEvent.unhover(picks());
  /* A screen reader hears the source as the picks' description. */
  expect(screen.getByRole('group', { name: 'Runs on' })).toHaveAccessibleDescription(text);
}
async function fill(text: string, kind = 'Small fix') {
  fireEvent.change(description(), { target: { value: text } });
  await choose(kind);
  await waitFor(() => expectTurnedOn(start()));
}

describe('Factory Start', () => {
  /* Desktop main says whether Factory has an account (useFactoryAccount).
     Only its signed-out answer turns Start off and offers Sign in. */
  describe('while Factory is signed out', () => {
    const realRead = platformHost.getFactoryAccountState;
    const realFollow = platformHost.onFactoryAccountChanged;
    afterEach(() => {
      Object.assign(platformHost, { getFactoryAccountState: realRead, onFactoryAccountChanged: realFollow });
      act(() => setFactoryServiceAnswering(true));
    });
    const SIGN_IN_LINE = 'Sign in to Cowork to start work.';
    /* The line under the box; Start's tooltip says the same words. */
    const signInLine = () => document.querySelector<HTMLElement>('p[data-factory-signed-out]');

    it('turns Start off and offers Sign in under the box, until main says signed in', async () => {
      const account = fakeFactoryAccount('signed_out');
      Object.assign(platformHost, account.host);
      const signIn = vi.fn();
      render(<FactorySignInProvider signIn={signIn}><FactoryStartBox {...props} /></FactorySignInProvider>);
      fireEvent.change(description(), { target: { value: 'Fix the export' } });
      await choose('Small fix');
      await waitFor(() => expect(signInLine()).toHaveTextContent(SIGN_IN_LINE + ' Sign in'));
      expect(signInLine()).toBeVisible();
      expectTurnedOff(start());
      expect(description()).toHaveAccessibleDescription(SIGN_IN_LINE);
      await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      expect(signIn).toHaveBeenCalledOnce();
      expect(createStartWorkItem).not.toHaveBeenCalled();

      await act(async () => { account.push('signed_in'); });
      await waitFor(() => expectTurnedOn(start()));
      expect(signInLine()).toBeNull();
      expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    });

    it("offers no Sign in while Cowork's service doesn't answer, and the line comes back once it answers", async () => {
      Object.assign(platformHost, fakeFactoryAccount('signed_out').host);
      render(<FactorySignInProvider signIn={vi.fn()}><FactoryStartBox {...props} /></FactorySignInProvider>);
      fireEvent.change(description(), { target: { value: 'Fix the export' } });
      await choose('Small fix');
      await waitFor(() => expect(signInLine()).toHaveTextContent(SIGN_IN_LINE + ' Sign in'));

      act(() => setFactoryServiceAnswering(false));
      expect(signInLine()).toBeNull();
      expect(screen.queryByText(SIGN_IN_LINE)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();

      act(() => setFactoryServiceAnswering(true));
      expect(signInLine()).toHaveTextContent(SIGN_IN_LINE + ' Sign in');
      expectTurnedOff(start());
    });

    /* The read would be refused for the reason the line gives. */
    it("reads no starting picks while signed out, so their failure never shows under the line, and reads them on the sign-in", async () => {
      const account = fakeFactoryAccount('signed_out');
      Object.assign(platformHost, account.host);
      vi.mocked(readStartPrefill).mockClear().mockRejectedValue(new Error('signed_in_account_required'));
      render(<FactorySignInProvider signIn={vi.fn()}><FactoryStartBox {...props} /></FactorySignInProvider>);
      fireEvent.change(description(), { target: { value: 'Fix the export' } });
      await choose('Small fix');
      await waitFor(() => expect(signInLine()).toHaveTextContent(SIGN_IN_LINE + ' Sign in'));
      await act(async () => {});
      /* A read made before main answered, while the account was not known, stops once it says signed out. */
      for (const [, , signal] of vi.mocked(readStartPrefill).mock.calls) expect(signal?.aborted).toBe(true);
      expect(screen.queryByText(t('startBox.prefillUnavailable'), { exact: false })).toBeNull();

      vi.mocked(readStartPrefill).mockResolvedValue(harnessDefault);
      await act(async () => { account.push('signed_in'); });
      await waitFor(() => expect(readStartPrefill).toHaveBeenCalled());
      await waitFor(() => expectTurnedOn(start()));
    });

    /* A sign-in restarts Cowork's service, and a read meanwhile fails;
       before, only Retry read again. */
    it("shows no failed read of the starting picks while Cowork's service doesn't answer, and reads them again once it does", async () => {
      vi.mocked(readStartPrefill).mockResolvedValueOnce(harnessDefault).mockRejectedValueOnce(new Error('restarting')).mockResolvedValue(docsRow);
      render(<FactoryStartBox {...props} />);
      fireEvent.change(description(), { target: { value: 'Docs' } });
      await choose('Docs');
      expect(await screen.findByRole('alert')).toHaveTextContent(t('startBox.prefillUnavailable'));
      const reads = vi.mocked(readStartPrefill).mock.calls.length;
      /* A sign-in turns Factory signed in before main restarts the service,
         so the read fails first. While the service doesn't answer, Factory
         says it is reconnecting, and the Start box adds no failure of its own. */
      act(() => setFactoryServiceAnswering(false));
      expect(screen.queryByText(t('startBox.prefillUnavailable'), { exact: false })).toBeNull();
      act(() => setFactoryServiceAnswering(true));
      await waitFor(() => expectTurnedOn(start()));
      expect(vi.mocked(readStartPrefill).mock.calls.length).toBe(reads + 1);
      expect(screen.queryByText(t('startBox.prefillUnavailable'), { exact: false })).toBeNull();
    });

    it("keeps the starting picks it holds when Cowork's service answers after a gap, and reads them no more", async () => {
      render(<FactoryStartBox {...props} />);
      await fill('Fix the export');
      await waitFor(() => expectTurnedOn(start()));
      const reads = vi.mocked(readStartPrefill).mock.calls.length;
      act(() => setFactoryServiceAnswering(false));
      act(() => setFactoryServiceAnswering(true));
      await act(async () => {});
      expect(vi.mocked(readStartPrefill).mock.calls.length).toBe(reads);
      expectTurnedOn(start());
    });

    it.each([['signed in', 'signed_in' as const], ['not known yet', null]])('offers no Sign in while the account is %s', async (_case, state) => {
      Object.assign(platformHost, fakeFactoryAccount(state).host);
      render(<FactorySignInProvider signIn={vi.fn()}><FactoryStartBox {...props} /></FactorySignInProvider>);
      await fill('Fix the export');
      await act(async () => {});
      expect(signInLine()).toBeNull();
      expect(screen.queryByText(SIGN_IN_LINE)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
      expectTurnedOn(start());
    });
  });

  describe('a Linear ticket in the Start box', () => {
    const ticket = 'Please fix [the ticket](https://linear.app/acme/issue/ENG-123/short-title).';
    const unselected: FactoryProjectConnections = { connections: [], repository_connections: {}, linear_team: null };
    const selected: FactoryProjectConnections = { ...unselected, connections: [{ provider: 'linear', name: 'work' }], linear_team: 'ENG' };
    const work = [{ engine: 'linear', name: 'work' }];
    const setup = { onOpenConnectors: vi.fn(), onOpenProjectConnections: vi.fn() };
    const notice = () => document.querySelector('.factory-start__linear-setup');

    it('opens each setup destination, keeps the draft, and clears the notice after the project selects Linear', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(unselected);
      const view = render(<FactoryStartBox {...props} {...setup} connectors={[]} />);
      await fill(ticket);
      const connect = await screen.findByRole('button', { name: 'Connect Linear' });
      expect(description().closest('fieldset')).toContainElement(connect);
      expect(description().compareDocumentPosition(connect) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(connect.compareDocumentPosition(start()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByText(/Linear isn’t connected/)).toHaveTextContent(/Connect Apps and Data.*team key/);
      expectTurnedOn(start());
      await userEvent.click(connect);
      expect(setup.onOpenConnectors).toHaveBeenCalledOnce();

      view.rerender(<FactoryStartBox {...props} {...setup} connectors={work} />);
      expect(description()).toHaveValue(ticket);
      const select = await screen.findByRole('button', { name: 'Open project connections' });
      await userEvent.click(select);
      expect(setup.onOpenProjectConnections).toHaveBeenCalledExactlyOnceWith(alpha);
      expect(createStartWorkItem).not.toHaveBeenCalled();

      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(selected);
      await act(async () => { window.dispatchEvent(new Event('anton:projects-changed')); });
      expect(screen.queryByRole('button', { name: /Connect Linear|Open project connections/ })).toBeNull();
      expectTurnedOn(start());
      expect(fetchDatasources).not.toHaveBeenCalled();
    });

    it('offers the available setup step after a project’s selected account disappears', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(selected);
      const view = render(<FactoryStartBox {...props} {...setup} connectors={work} />);
      await fill(ticket);
      await waitFor(() => expect(notice()).toHaveAttribute('aria-busy', 'false'));
      expect(screen.queryByRole('button', { name: /Connect Linear|Open project connections/ })).toBeNull();

      view.rerender(<FactoryStartBox {...props} {...setup} connectors={[{ engine: 'linear', name: 'alternate' }]} />);
      expect(await screen.findByRole('button', { name: 'Open project connections' })).toBeVisible();

      view.rerender(<FactoryStartBox {...props} {...setup} connectors={[{ engine: 'linear', name: 'work', status: 'needs_reconnect' }]} />);
      expect(await screen.findByRole('button', { name: 'Connect Linear' })).toBeVisible();
      expectTurnedOn(start());
    });

    it('keeps the latest setup answer when an earlier project read finishes late', async () => {
      let finishFirst!: (value: FactoryProjectConnections) => void;
      vi.mocked(fetchFactoryProjectConnections)
        .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
        .mockResolvedValue(unselected);
      render(<FactoryStartBox {...props} {...setup} connectors={work} />);
      await fill(ticket);
      await act(async () => { window.dispatchEvent(new Event('anton:projects-changed')); });
      const select = await screen.findByRole('button', { name: 'Open project connections' });
      await act(async () => finishFirst(selected));
      expect(select).toBeVisible();
    });

    it('opens project connections when the selected account has no team key', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue({ ...selected, linear_team: null });
      render(<FactoryStartBox {...props} {...setup} connectors={work} />);
      await fill(ticket);
      expect(await screen.findByRole('button', { name: 'Open project connections' })).toBeVisible();
      expect(screen.getByText(/enter its team key/)).toBeVisible();
      expectTurnedOn(start());
    });

    it('opens project connections for a project with more than one selected Linear account', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue({
        ...selected, connections: [{ provider: 'linear', name: 'one' }, { provider: 'linear', name: 'two' }],
      });
      render(<FactoryStartBox {...props} {...setup} connectors={[{ engine: 'linear', name: 'one' }, { engine: 'linear', name: 'two' }]} />);
      await fill(ticket);
      expect(await screen.findByRole('button', { name: 'Open project connections' })).toBeVisible();
      expectTurnedOn(start());
    });

    it('keeps the notice while a later read is in flight and reads again when the window gains focus', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(unselected);
      render(<FactoryStartBox {...props} {...setup} connectors={work} />);
      await fill(ticket);
      const select = await screen.findByRole('button', { name: 'Open project connections' });
      await waitFor(() => expect(notice()).toHaveAttribute('aria-busy', 'false'));
      let finish!: (value: FactoryProjectConnections) => void;
      vi.mocked(fetchFactoryProjectConnections).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      expect(notice()).toHaveAttribute('aria-busy', 'true');
      expect(select).toBeVisible();
      await act(async () => finish(selected));
      expect(screen.queryByRole('button', { name: /Connect Linear|Open project connections/ })).toBeNull();
      expect(notice()).toHaveAttribute('aria-busy', 'false');
    });

    it('shows nothing for a connections read off the contract', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue({} as FactoryProjectConnections);
      render(<FactoryStartBox {...props} {...setup} connectors={[]} />);
      await fill(ticket);
      await waitFor(() => expect(notice()).toHaveAttribute('aria-busy', 'false'));
      expect(screen.queryByRole('button', { name: /Connect Linear|Open project connections/ })).toBeNull();
    });

    it.each([
      ['no account anywhere', { connections: [] }, [], 'connect'],
      ['an account in Cowork, none selected', { connections: [] }, ['work'], 'select'],
      ['the selected account with no team key', { connections: ['work'], linear_team: null }, ['work'], 'select'],
      ['the selected account gone, no other', { connections: ['work'] }, [], 'connect'],
      ['the selected account gone, another usable', { connections: ['work'] }, ['other'], 'select'],
      ['two selected accounts', { connections: ['one', 'two'] }, ['one', 'two'], 'select'],
      ['one usable selected account with a team key', { connections: ['work'] }, ['work'], null],
    ] as const)('offers %s: %s', (_label, project, accounts, expected) => {
      const connections: FactoryProjectConnections = {
        connections: project.connections.map(name => ({ provider: 'linear' as const, name })),
        repository_connections: {}, linear_team: 'linear_team' in project ? project.linear_team : 'ENG',
      };
      expect(linearSetupAction(connections, accounts.map(name => ({ engine: 'linear', name })))).toBe(expected);
    });

    it('starts with the missing-connection notice showing', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(unselected);
      render(<FactoryStartBox {...props} {...setup} connectors={[]} />);
      await fill(ticket);
      expect(await screen.findByRole('button', { name: 'Connect Linear' })).toBeVisible();
      fireEvent.click(start());
      await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
      expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({ text: ticket, project_id: alpha.id });
    });

    it('offers the selected project’s action when the previous project answers late', async () => {
      const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
      let resolveAlpha!: (value: FactoryProjectConnections) => void;
      vi.mocked(fetchFactoryProjectConnections).mockImplementation(async id => id === alpha.id
        ? new Promise<FactoryProjectConnections>(resolve => { resolveAlpha = resolve; }) : unselected);
      render(<FactoryStartBox {...props} projects={[alpha, beta]} {...setup} connectors={work} />);
      await fill(ticket);
      fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: beta.id } });
      const select = await screen.findByRole('button', { name: 'Open project connections' });
      await act(async () => resolveAlpha(selected));
      await userEvent.click(select);
      expect(setup.onOpenProjectConnections).toHaveBeenCalledExactlyOnceWith(beta);
      fireEvent.change(description(), { target: { value: 'Please investigate' } });
      expect(select).not.toBeInTheDocument();
    });

    it('shows nothing until the app has read the accounts, then the step they allow', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(unselected);
      const view = render(<FactoryStartBox {...props} {...setup} />);
      await fill(ticket);
      await waitFor(() => expect(fetchFactoryProjectConnections).toHaveBeenCalled());
      expect(notice()).toHaveAttribute('aria-busy', 'true');
      expect(screen.queryByRole('button', { name: /Connect Linear|Open project connections/ })).toBeNull();
      view.rerender(<FactoryStartBox {...props} {...setup} connectors={[{ engine: 'linear', name: 'gone', status: 'needs_reconnect' }]} />);
      expect(await screen.findByRole('button', { name: 'Connect Linear' })).toBeVisible();
    });

    it.each([
      ['ENG-123', false], ['https://linear.app/acme/project/demo', false],
      ['https://github.com/acme/work/issues/123', false], ['https://linear.app.example/acme/issue/ENG-123', false],
      ['http://linear.app/acme/issue/ENG-123', false], ['https://linear.app:8443/acme/issue/ENG-123', false],
      ['https://linear.app/acme/updates/../issue/ENG-123', false],
      ['https://linear.app:443/acme/issue/ENG-123?from=inbox#details', true],
      ['<https://linear.app/acme/issue/ENG-123>', true], [ticket, true],
      ['请修复https://linear.app/acme/issue/ENG-123', false], ['请修复 https://linear.app/acme/issue/ENG-123', true],
      ['é https://linear.app/acme/issue/ENG-123', true], ['éhttps://linear.app/acme/issue/ENG-123', false],
    ] as const)('recognizes %s as a Factory Linear issue link: %s', (text, expected) => {
      expect(hasLinearIssueLink(text)).toBe(expected);
    });
  });

  it('recovers the Welcome draft and the standalone Start draft independently', () => {
    const props = { storeKey: 'account', projects: [alpha], initialProjectId: alpha.id };
    function composers() {
      return render(<>
        <section aria-label="Welcome"><FactoryStartBox {...props} /></section>
        <section aria-label="Start tab"><FactoryStartBox {...props} standalone /></section>
      </>);
    }
    const field = (name: string) => within(screen.getByRole('region', { name })).getByRole('textbox', { name: /describe the work/i });
    const view = composers();
    fireEvent.change(field('Welcome'), { target: { value: 'Check the build' } });
    fireEvent.change(field('Start tab'), { target: { value: 'Review the fix' } });
    view.unmount();
    composers();
    expect(field('Welcome')).toHaveValue('Check the build');
    expect(field('Start tab')).toHaveValue('Review the fix');
    expect(createStartWorkItem).not.toHaveBeenCalled();
  });

  it.each([false, true])('opens Skills from the kind menu and preserves the draft (standalone=%s)', async standalone => {
    const openSkills = vi.fn();
    const view = render(<FactoryStartBox {...props} onOpenSkills={openSkills} standalone={standalone} />);
    await fill('Finish the docs', 'Docs');
    await userEvent.click(kindPill());
    const options = screen.getAllByRole('option');
    const edit = options[options.length - 1];
    expect(edit).toHaveAccessibleName(/Edit in Skills/);
    expect(within(edit).getByText('for this project')).toBeVisible();
    /* Edit in Skills and the line over it stay at the list's foot while the kinds scroll. */
    const foot = screen.getByRole('listbox').lastElementChild!;
    expect(foot.className).toContain('flex-none');
    expect(foot.children).toHaveLength(2);
    expect(options.filter(option => foot.contains(option))).toEqual([edit]);
    await userEvent.click(edit);
    expect(openSkills).toHaveBeenCalledExactlyOnceWith();
    view.unmount();
    render(<FactoryStartBox {...props} onOpenSkills={openSkills} standalone={standalone} />);
    expect(description()).toHaveValue('Finish the docs');
    expect(screen.getByRole('combobox', { name: 'Kind of work' })).toHaveTextContent('Docs');
    expect(createStartWorkItem).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('keeps an unsent draft through a reload and starts only on the next explicit click', async () => {
    const onStarted = vi.fn();
    const title = " flaky login $(id) \"quoted\" 'single'  ";
    const first = render(<FactoryStartBox {...props} onStarted={onStarted} />);
    fireEvent.change(description(), { target: { value: title } });
    expectTurnedOff(start());
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Effort' })).toBeDisabled();
    await choose('Small fix');
    first.unmount();
    render(<FactoryStartBox {...props} onStarted={onStarted} />);
    expect(description()).toHaveValue(title);
    await waitFor(() => expectTurnedOn(start()));
    expect(createStartWorkItem).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
    expect(screen.queryByText(/memory pressure/i)).toBeNull();
    fireEvent.keyDown(description(), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(WORK_ITEM_ID, success.agent));
    expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith({
      request_id: expect.any(String), project_id: alpha.id, text: title, work_kind: 'small_fix',
      pick: { model: null, effort: null, ultracode: false }, opening: harnessDefault, memory_level: 'warning', shown_mode: 'manual',
    }, expect.any(AbortSignal), 'alpha');
    expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask12', undefined, options(3));
    expect(description()).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Kind: Plan decides' })).toHaveTextContent(/^Kind: Plan decides$/);
    expect(leadOverBox()).toBeNull();
    expectTurnedOff(start());
  });

  it("marks the new work item read through its create's last event, so its own opening shows no New", async () => {
    const onStarted = vi.fn();
    render(<FactoryStartBox {...props} onStarted={onStarted} />);
    await fill('Fix the flaky login test');
    fireEvent.click(start());
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(WORK_ITEM_ID, success.agent));
    expect(markWorkItemRead).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID, receipt.last_seq);
    expect(vi.mocked(markWorkItemRead).mock.invocationCallOrder[0]).toBeLessThan(host.launch.mock.invocationCallOrder[0]);
  });

  it('logs a read of the new work item that fails, and still starts it', async () => {
    const refused = new Error('read refused');
    vi.mocked(markWorkItemRead).mockRejectedValueOnce(refused);
    const onStarted = vi.fn();
    render(<FactoryStartBox {...props} onStarted={onStarted} />);
    await fill('Fix the flaky login test');
    fireEvent.click(start());
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(WORK_ITEM_ID, success.agent));
    await waitFor(() => expect(diagnosticSpy).toHaveBeenCalledWith('renderer.factory', 'WARNING', 'factory_start_mark_read_failed', refused));
  });

  it('rejects an older project read even before the user edits a model', async () => {
    const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
    let finishAlpha!: (opening: ResolvedStartPrefill) => void;
    vi.mocked(readStartPrefill).mockImplementation(project => project === alpha.id
      ? new Promise(resolve => { finishAlpha = resolve; }) : Promise.resolve(docsRow));
    render(<FactoryStartBox {...props} projects={[alpha, beta]} />);
    fireEvent.change(description(), {target: {value: 'Document the interface'}});
    await choose('Docs');
    fireEvent.change(screen.getByRole('combobox', {name: 'Project'}), {target: {value: beta.id}});
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.getByRole('combobox', {name: 'Model'})).toHaveTextContent(/sonnet/i);
    await act(async () => finishAlpha(harnessDefault));
    expect(screen.getByRole('combobox', {name: 'Model'})).toHaveTextContent(/sonnet/i);
    await expectPickSource(t('startBox.prefillSource.kind_of_work_table'));
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('keeps the displayed prefill beside the user’s edit through reload and a late reply for the previous project', async () => {
    const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
    const twoProjects = { ...props, projects: [alpha, beta] };
    let finishAlpha!: (opening: ResolvedStartPrefill) => void;
    vi.mocked(readStartPrefill).mockImplementation(project => project === alpha.id
      ? new Promise(resolve => { finishAlpha = resolve; }) : Promise.resolve(docsRow));
    const view = render(<FactoryStartBox {...twoProjects} />);
    fireEvent.change(description(), {target: {value: 'Document the interface'}});
    await choose('Docs');
    expectTurnedOff(start());
    fireEvent.change(screen.getByRole('combobox', {name: 'Project'}), {target: {value: beta.id}});
    await waitFor(() => expectTurnedOn(start()));
    const model = () => screen.getByRole('combobox', {name: 'Model'});
    expect(model()).toHaveTextContent(/sonnet/i);
    expect(screen.getByRole('button', {name: 'Effort'})).toHaveTextContent(/low/i);
    await expectPickSource(t('startBox.prefillSource.kind_of_work_table'));
    await userEvent.click(model());
    await userEvent.click(await screen.findByRole('option', { name: /^opus$/i }));
    await act(async () => finishAlpha(harnessDefault));
    expect(model()).toHaveTextContent(/opus/i);
    expect(host.launch).not.toHaveBeenCalled();
    view.unmount();
    vi.mocked(readStartPrefill).mockClear();
    render(<FactoryStartBox {...twoProjects} />);
    await waitFor(() => expectTurnedOn(start()));
    /* Start waits for the read, which gives the Mode pill the kind's mode, and the edited picks stay. */
    await waitFor(() => expect(readStartPrefill).toHaveBeenCalled());
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({
      project_id: beta.id, work_kind: 'docs', opening: docsRow, pick: {model: 'opus', effort: 'low', ultracode: false},
    });
  });

  it("runs the checks with the picked project, and launches with that project and the warning the user started past", async () => {
    const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
    const sideload = { code: 'sideload_no_worktree', level: 'warning' } as const;
    host.projectChecks.mockImplementation(async (context: { projectId: string }) => context.projectId === beta.id ? [sideload] : []);
    render(<FactoryStartBox {...props} projects={[alpha, beta]} />);
    await fill('Answer from the notes');
    expect(host.projectChecks).toHaveBeenLastCalledWith({ projectId: alpha.id, flowAgent: 'start_work' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: beta.id } });
    const anyway = await screen.findByRole('button', { name: 'Start anyway' });
    expect(host.projectChecks).toHaveBeenLastCalledWith({ projectId: beta.id, flowAgent: 'start_work' });
    expect(screen.getByText(/^Skills and Cowork’s tools can’t load: .* Plan starts without them\.$/)).toBeVisible();
    await waitFor(() => expect(anyway).toBeEnabled());
    fireEvent.click(anyway);
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({ project_id: beta.id });
    expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.objectContaining({
      acknowledgedWarnings: [sideload], checkContext: { projectId: beta.id, flowAgent: 'start_work' },
    }));
  });

  it('holds Start on a failed lookup, then applies the result of Retry without starting an agent', async () => {
    vi.mocked(readStartPrefill).mockResolvedValueOnce(harnessDefault).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(docsRow);
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), {target: {value: 'Docs'}});
    await choose('Docs');
    expect(await screen.findByRole('alert')).toHaveTextContent(t('startBox.prefillUnavailable'));
    expectTurnedOff(start());
    await userEvent.click(screen.getByRole('button', {name: t('startBox.retry')}));
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.getByRole('combobox', {name: 'Model'})).toHaveTextContent(/sonnet/i);
    expect(createStartWorkItem).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('restores an unsent legacy pick and replays an older submitted request unchanged', async () => {
    const key = 'factory.startBox.' + props.storeKey;
    const pick = { model: 'claude-sonnet-5-5', effort: 'low', ultracode: false };
    const legacy = { projectId: alpha.id, text: 'Write the guide', kind: 'docs', pick, request: null, receipt: null };
    sessionStorage.setItem(key, JSON.stringify(legacy));
    vi.mocked(readStartPrefill).mockResolvedValue(docsRow);
    const page = render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent(/sonnet/i);
    await expectPickSource(t('startBox.prefillSource.harness_default'));
    /* Start waits for the read, which gives the Mode pill the kind's mode, and the edited picks stay. */
    await waitFor(() => expect(readStartPrefill).toHaveBeenCalled());
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({ pick, opening: harnessDefault }), expect.any(AbortSignal), 'alpha');
    page.unmount();
    vi.mocked(createStartWorkItem).mockClear();
    host.launch.mockClear();
    const request = { request_id: 'old-request', project_id: alpha.id, text: legacy.text, work_kind: legacy.kind,
      pick: { model: 'claude-haiku-4-5', effort: 'high', ultracode: false }, memory_level: null };
    sessionStorage.setItem(key, JSON.stringify({ ...legacy, request }));
    vi.mocked(readStartPrefill).mockClear();
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await screen.findByText(t('startBox.proposalChanged'));
    expect(readStartPrefill).not.toHaveBeenCalled();
    expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith(request, expect.any(AbortSignal), 'alpha');
    await screen.findByText(t('startBox.approvedPickUnavailable'));
    expectTurnedOff(start());
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('restores an engine model and effort edited before drafts stored their opening', async () => {
    host.supportsEngine.mockReturnValue(true);
    const pick = { harness: 'codex_engine', model: 'gpt-sol-6-1', effort: 'high', ultracode: false };
    sessionStorage.setItem('factory.startBox.' + props.storeKey, JSON.stringify({
      projectId: alpha.id, kind: 'tests', text: 'Add regression tests', pick, request: null, receipt: null,
    }));
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('High');
    /* Start waits for the read, which gives the Mode pill the kind's mode, and the edited picks stay. */
    await waitFor(() => expect(readStartPrefill).toHaveBeenCalled());
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.objectContaining({ engineWorkItemId: WORK_ITEM_ID })));
    expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({
      pick, opening: { ...harnessDefault, prefill: { ...harnessDefault.prefill, harness: 'codex_engine', launch_mode: null } },
    }), expect.any(AbortSignal), 'alpha');
  });

  it('submits a restored edit using the refreshed CLI version and keeps the original opening', async () => {
    const pick = { model: 'opus', effort: 'high', ultracode: true };
    const opening: ResolvedStartPrefill = { ...docsRow, prefill: { ...docsRow.prefill, ...pick } };
    sessionStorage.setItem('factory.startBox.' + props.storeKey, JSON.stringify({
      projectId: alpha.id, kind: 'feature', text: 'Add import', pick, manualOpening: opening, request: null, receipt: null,
    }));
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.getByRole('switch', { name: 'Ultracode' })).toBeChecked();
    host.preflight.mockResolvedValue([{ code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.283' } }]);
    fireEvent(window, new Event('focus'));
    const confirm = await screen.findByRole('button', { name: 'Start anyway' });
    expect(screen.queryByRole('switch', { name: 'Ultracode' })).toBeNull();
    await userEvent.click(confirm);
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({
      opening, pick: { ...pick, ultracode: false },
    }), expect.any(AbortSignal), 'alpha');
  });

  it('clears unsupported effort from the submitted pick while retaining the Haiku opening', async () => {
    const model = 'claude-haiku-4-5';
    const opening: ResolvedStartPrefill = { ...docsRow, prefill: { ...docsRow.prefill, model, effort: 'high' } };
    vi.mocked(readStartPrefill).mockResolvedValue(opening);
    render(<FactoryStartBox {...props} />);
    await fill('Write the API guide', 'Docs');
    expect(screen.queryByRole('button', { name: 'Effort' })).toBeNull();
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({
      opening, pick: { model, effort: null, ultracode: false },
    }), expect.any(AbortSignal), 'alpha');
  });

  it('uses the catalog alias for a Claude CLI model and submits a choice made in its effort menu', async () => {
    const model = 'claude-haiku-5-5';
    const opening: ResolvedStartPrefill = { ...docsRow, prefill: { ...docsRow.prefill, model } };
    vi.mocked(readStartPrefill).mockResolvedValue(opening);
    render(<FactoryStartBox {...props} modelMeta={{ modelEfforts: { 'haiku-5-5': { efforts: ['low', 'high'] } } }} />);
    await fill('Write the API guide', 'Docs');
    const effort = screen.getByRole('button', { name: 'Effort' });
    expect(effort).toHaveTextContent('Low');
    await userEvent.click(effort);
    expect(screen.queryByRole('menuitemradio', { name: 'Medium' })).toBeNull();
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
    expect(effort).toHaveTextContent('High');
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({
      opening, pick: { model, effort: 'high', ultracode: false },
    }), expect.any(AbortSignal), 'alpha');
  });

  it('uses current engine levels for the submitted pick if the catalog changes after the opening', async () => {
    host.supportsEngine.mockReturnValue(true);
    const opening: ResolvedStartPrefill = { prefill_source: 'project_default', prefill: { ...testsRow.prefill, effort: 'xhigh' } };
    vi.mocked(readStartPrefill).mockResolvedValue(opening);
    const composer = (efforts: string[]) => <FactoryStartBox {...props} modelMeta={{ modelEfforts: { 'gpt-sol-6-1': { efforts } } }} />;
    const view = render(composer(['high', 'xhigh']));
    await fill('Build regression tests', 'Tests');
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('Xhigh');
    view.rerender(composer(['high']));
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^Effort$/);
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({
      opening, pick: { harness: 'codex_engine', model: 'gpt-sol-6-1', effort: null, ultracode: false },
    }), expect.any(AbortSignal), 'alpha');
  });

  it('keeps an agent chosen in the Welcome box before selecting a kind and waits for that harness’s opening', async () => {
    let finish!: (opening: ResolvedStartPrefill) => void;
    vi.mocked(readStartPrefill).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(<FactoryStartBox {...props} embedded />);
    await userEvent.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Codex · MindsHub' }));
    expect(screen.getByRole('button', { name: 'Agents Codex · MindsHub' })).toBeEnabled();
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    expect(readStartPrefill).toHaveBeenLastCalledWith(alpha.id, null, expect.any(AbortSignal), 'codex_engine');
    fireEvent.change(description(), { target: { value: 'Review the changes' } });
    await choose('Tests');
    expect(readStartPrefill).toHaveBeenLastCalledWith(alpha.id, 'tests', expect.any(AbortSignal), 'codex_engine');
    expectTurnedOff(start());
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    await act(async () => finish(testsRow));
    expectTurnedOn(start());
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('Medium');
  });

  it('opens the saved Max from Settings and starts the engine at the selected Ultra', async () => {
    const opening: ResolvedStartPrefill = { ...testsRow, prefill: { ...testsRow.prefill, effort: 'max' } };
    vi.mocked(readStartPrefill).mockResolvedValue(opening);
    render(<FactoryStartBox {...props} modelMeta={{ modelEfforts: {
      'gpt-sol-6-1': { efforts: ['xhigh', 'max', 'ultra'] },
    } }} />);
    await fill('Test the renderer', 'Tests');
    const effort = screen.getByRole('button', { name: 'Effort' });
    expect(effort).toHaveTextContent('Max');
    await userEvent.click(effort);
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['Default effort', 'Xhigh', 'Max', 'Ultra']);
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Ultra' }));
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({
      opening, pick: { harness: 'codex_engine', model: 'gpt-sol-6-1', effort: 'ultra', ultracode: false },
    }), expect.any(AbortSignal), 'alpha');
  });

  it('retains Ultra from the user default with an inherited engine model', async () => {
    const opening: ResolvedStartPrefill = { prefill_source: 'user_default', prefill: { ...testsRow.prefill, model: null, effort: 'ultra' } };
    vi.mocked(readStartPrefill).mockResolvedValue(opening);
    render(<FactoryStartBox {...props} modelMeta={{
      engineCatalog: { defaultModel: 'gpt-5.6-sol', source: 'live', models: [{ id: 'gpt', name: 'GPT' }] },
      modelEfforts: { gpt: { efforts: ['max', 'ultra'] } },
    }} />);
    await fill('Test the renderer', 'Tests');
    const effort = screen.getByRole('button', { name: 'Effort' });
    expect(effort).toHaveTextContent('Ultra');
    await userEvent.click(effort);
    expect(screen.getAllByRole('menuitemradio').map(row => row.textContent)).toEqual(['Default effort']);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({
      opening, pick: { harness: 'codex_engine', model: null, effort: 'ultra', ultracode: false },
    }), expect.any(AbortSignal), 'alpha');
  });

  it('opens Tests on its engine row, limits effort to the model and sends the original row with an edited pick', async () => {
    host.supportsEngine.mockReturnValue(true);
    vi.mocked(readStartPrefill).mockResolvedValue(testsRow);
    render(<FactoryStartBox {...props} modelMeta={{ modelEfforts: {
      'gpt-sol-6-1': { efforts: ['medium', 'xhigh', 'max'], default: 'medium' },
    } }} />);
    await fill('Test the renderer', 'Tests');
    expect(readStartPrefill).toHaveBeenCalledWith(alpha.id, 'tests', expect.any(AbortSignal), undefined);
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    expect(await screen.findByRole('menuitemradio', { name: 'Medium' })).toBeVisible();
    expect(screen.getByRole('menuitemradio', { name: 'Xhigh' })).toBeVisible();
    expect(screen.getByRole('menuitemradio', { name: 'Max' })).toBeVisible();
    expect(screen.queryByRole('menuitemradio', { name: 'Ultra' })).toBeNull();
    expect(screen.queryByRole('menuitemcheckbox')).toBeNull();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    await userEvent.click(await screen.findByRole('option', { name: /gpt.?other/i }));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.objectContaining({engineWorkItemId: WORK_ITEM_ID})));
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({
      opening: testsRow, pick: {harness: 'codex_engine', model: 'gpt-other', effort: null, ultracode: false},
    });
  });

  /* Plan writes no code, so its Start box reads no setting, even where
     the user's settings file is unusable or the Project runs on Full access. */
  it.each([
    ['Claude Code', harnessDefault, 'Small fix'],
    ['the engine', testsRow, 'Tests'],
  ] as const)('shows no permission line and no warning for Start work on %s', async (_, opening, kind) => {
    host.readPermission.mockResolvedValue({
      harness: 'claude_code', unreadable: { scope: 'user', problem: 'not_json' }, autoModeDisabled: false, configDirFromEnv: false,
    });
    fetchProject.mockResolvedValue({ resources: [{ kind: 'repository', local_path: '/work/project' }], permission_mode: 'full_access' });
    vi.mocked(readStartPrefill).mockResolvedValue(opening);
    const { container } = render(<FactoryStartBox {...props} />);
    await fill('Test the renderer', kind);
    expect(container.querySelector('[data-factory-permission]')).toBeNull();
    expect(screen.queryByText(/Permissions:|Inbox gets no|runs without|can’t start until you fix it/)).toBeNull();
    expect(host.readPermission).not.toHaveBeenCalled();
  });

  it.each([true, false])('starts General with its Anton row, including on a service-only desktop (terminal tabs: %s)', async hosted => {
    host.supportsHostedClaude.mockReturnValue(hosted);
    const opening: ResolvedStartPrefill = { ...testsRow,
      prefill: { ...testsRow.prefill, harness: 'anton', model: 'claude-sonnet-5-5' } };
    vi.mocked(readStartPrefill).mockResolvedValue(opening);
    host.launch.mockResolvedValue({ ok: true, agent: { harness: 'anton', sessionId: 'agent-12', workItemId: WORK_ITEM_ID } });
    const onStarted = vi.fn();
    render(<FactoryStartBox {...props} onStarted={onStarted} />);
    await fill('Check the General work item', 'General');
    expect(screen.getByRole('button', { name: /^Agents Anton/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('Medium');
    fireEvent.click(start());
    await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
    expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.objectContaining({ expectedOpenedSeq: 3, antonWorkItemId: WORK_ITEM_ID }));
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({
      opening, pick: { harness: 'anton', model: 'claude-sonnet-5-5', effort: 'medium', ultracode: false },
    });
  });

  it('resolves the Code Project defaults when the user switches General to Codex and returns to Claude defaults on switching back', async () => {
    host.supportsEngine.mockReturnValue(true);
    const projectOpening: ResolvedStartPrefill = {
      prefill: { ...testsRow.prefill, model: null, effort: 'high' }, prefill_source: 'project_default',
    };
    vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) =>
      harness === 'codex_engine' ? projectOpening : harnessDefault);
    render(<FactoryStartBox {...props} />);
    await fill('Answer the question', 'General');
    async function selectHarness(name: 'Claude · your sign-in' | 'Codex · MindsHub') {
      await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
      await userEvent.click(screen.getByRole('menuitemradio', { name }));
    }
    await selectHarness('Codex · MindsHub');
    await expectPickSource(t('startBox.prefillSource.project_default'));
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent(/^Model$/);
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('High');
    await selectHarness('Claude · your sign-in');
    await expectPickSource(t('startBox.prefillSource.harness_default'));
    expect(readStartPrefill).toHaveBeenLastCalledWith(alpha.id, 'general', expect.any(AbortSignal), 'claude_code');
    await selectHarness('Codex · MindsHub');
    await waitFor(() => expectTurnedOn(start()));
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Default effort' }));
    expect(screen.queryByRole('button', { name: 'Effort' })).toBeNull();
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({
      opening: projectOpening, pick: {harness: 'codex_engine', model: null, effort: null, ultracode: false},
    });
  });

  it('reads the saved default again after a reload when a switch had no model to keep', async () => {
    host.supportsEngine.mockReturnValue(true);
    const saved: ResolvedStartPrefill = { ...docsRow, prefill: { ...docsRow.prefill, launch_mode: 'mindshub' }, prefill_source: 'user_default' };
    const codex: ResolvedStartPrefill = { ...testsRow, prefill: { ...testsRow.prefill, model: null, effort: null } };
    vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) => harness === 'claude_code' ? saved : codex);
    const view = render(<FactoryStartBox {...props} />);
    await fill('Answer the question', 'General');
    await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Claude · MindsHub' }));
    await expectPickSource(t('startBox.prefillSource.user_default'));
    view.unmount();
    render(<FactoryStartBox {...props} />);
    await expectPickSource(t('startBox.prefillSource.user_default'));
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Sonnet 5.5');
  });

  it('keeps the model and effort over the new harness\u2019s saved default on a switch, through a reload and into the start, and back again', async () => {
    host.supportsEngine.mockReturnValue(true);
    const saved: ResolvedStartPrefill = { prefill: { ...testsRow.prefill, effort: 'medium' }, prefill_source: 'user_default' };
    vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) =>
      harness === 'codex_engine' ? saved : harnessDefault);
    const efforts = { efforts: ['low', 'medium', 'high'] };
    const hub = [{ id: 'opus-5-5', name: 'Claude Opus 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
    const catalog = { models: hub, modelMeta: {
      modelProviders: { 'opus-5-5': 'anthropic', 'gpt-sol-6-1': 'openai' }, modelFamilies: { 'opus-5-5': 'opus', 'gpt-sol-6-1': 'gpt-sol' },
      modelEfforts: { 'opus-5-5': efforts, 'gpt-sol-6-1': efforts }, engineCatalog: { defaultModel: 'gpt-sol-6-1', models: hub, source: 'live' as const },
    } };
    const view = render(<FactoryStartBox {...props} {...catalog} />);
    await fill('Answer the question', 'General');
    const pickModel = async (name: string) => {
      await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
      await userEvent.click(screen.getByRole('option', { name }));
    };
    const selectHarness = async (name: string) => {
      await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
      await userEvent.click(screen.getByRole('menuitemradio', { name }));
      await waitFor(() => expectTurnedOn(start()));
    };
    const expectPicks = () => {
      expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.5');
      expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('High');
    };
    await pickModel('Opus 5.5');
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'High' }));
    await selectHarness('Codex · MindsHub');
    expectPicks();
    await selectHarness('Claude · your sign-in');
    expectPicks();
    await selectHarness('Codex · MindsHub');
    view.unmount();
    render(<FactoryStartBox {...props} {...catalog} />);
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.getByRole('button', { name: 'Agents Codex · MindsHub' })).toBeVisible();
    expectPicks();
    fireEvent.click(start());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({
      opening: saved, pick: { harness: 'codex_engine', model: 'opus-5-5', effort: 'high', ultracode: false },
    });
  });

  it('leaves a model kept for the engine out of a build without the engine', async () => {
    const draft = { projectId: alpha.id, text: 'Answer the question', kind: 'general', selectedHarness: 'codex_engine', request: null, receipt: null,
      pick: { harness: 'codex_engine', model: 'opus-5-5', effort: 'high', ultracode: false }, ownPicks: { model: true, effort: true } };
    sessionStorage.setItem('factory.startBox.' + props.storeKey, JSON.stringify(draft));
    host.supportsEngine.mockReturnValue(false);
    vi.mocked(readStartPrefill).mockResolvedValue(docsRow);
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Sonnet 5.5');
  });

  it("names each kind's agents in the kind menu, under the kind, and draws no flow under the box", async () => {
    const user = userEvent.setup();
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Fix a bug' } });
    await user.click(kindPill());
    expect(kindRow('Feature')).toHaveTextContent(/^FeaturePlan → Build → Review$/);
    expect(kindRow('Debug')).toHaveTextContent(/^DebugPlan → Debug → Review$/);
    expect(kindRow('General')).toHaveTextContent(/^GeneralPlan → Answer$/);
    expect(kindRow('PR review')).toHaveTextContent(/^PR reviewPR review$/);
    await user.click(kindRow('Feature'));
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.queryByText(/^Three agents/)).toBeNull();
    expect(document.querySelector('.factory-start__chip')).toBeNull();
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('names the picked kind after "Kind:", in a menu of kind names, each with its agents on the same line', async () => {
    const user = userEvent.setup();
    render(<FactoryStartBox {...props} />);
    const kind = kindPill();
    expect(kind).not.toHaveTextContent('Kind of work:');
    await user.click(kind);
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map(option => option.querySelector('.truncate')?.textContent)).toEqual([
      'Plan decides', 'Feature', 'Small fix', 'Debug', 'PR review', 'Fix my PR', 'Refactor', 'Tests', 'Docs', 'Dependency update', 'Security', 'Ops', 'Architecture', 'General',
    ]);
    const build = 'Plan \u2192 Build \u2192 Review';
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map(option => option.textContent)).toEqual([
      'Plan decides' + noKindShort, 'Feature' + build, 'Small fix' + build, 'Debug' + 'Plan \u2192 Debug \u2192 Review',
      'PR review' + 'PR review', 'Fix my PR' + 'Review', 'Refactor' + build, 'Tests' + build, 'Docs' + build,
      'Dependency update' + build, 'Security' + build, 'Ops' + build, 'Architecture' + build, 'General' + 'Plan \u2192 Answer',
    ]);
    await user.click(kindRow('Feature'));
    expect(kind).toHaveTextContent(/^Kind: Feature$/);
  });

  it('lists the catalog\'s Claude models by name, without the maker, and the aliases only without a catalog', async () => {
    const user = userEvent.setup();
    const models = [
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
      { id: 'claude-fable-5-2', name: 'Claude Fable 5.2' }, { id: 'gpt-5', name: 'GPT-5' },
    ];
    const view = render(<FactoryStartBox {...props} models={models} />);
    await choose('General');
    const model = await screen.findByRole('combobox', { name: 'Model' });
    expect(model).not.toHaveTextContent('Model:');
    await waitFor(() => expect(model).toBeEnabled());
    await user.click(model);
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map(option => option.textContent)).toEqual(['Default model', 'Opus 5.5', 'Fable 5.2', 'Sonnet 5.5']);
    await user.click(screen.getByRole('option', { name: 'Opus 5.5' }));
    expect(model).toHaveTextContent(/^Opus 5\.5$/);
    view.unmount();
    sessionStorage.clear();

    /* MindsHub's catalog names pinned models without the maker, beside their moving aliases. */
    const hub = [
      { id: 'opus', name: 'Claude Opus' }, { id: 'opus-5-5', name: 'Claude Opus 5.5' }, { id: 'opus-5', name: 'Claude Opus 5' },
      { id: 'sonnet', name: 'Claude Sonnet' }, { id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' },
      { id: 'fable', name: 'Claude Fable' }, { id: 'fable-5-1', name: 'Claude Fable 5.1' }, { id: 'fable-5-2', name: 'Claude Fable 5.2' },
      { id: 'haiku', name: 'Claude Haiku' }, { id: 'haiku-5-5', name: 'Claude Haiku 5.5' },
    ];
    const hubView = render(<FactoryStartBox {...props} models={hub} modelMeta={{
      modelProviders: Object.fromEntries(hub.map(({ id }) => [id, 'anthropic'])),
      modelFamilies: Object.fromEntries(hub.map(({ id }) => [id, id.replace(/-\d.*$/, '')])),
    }} />);
    await choose('General');
    const hubModel = await screen.findByRole('combobox', { name: 'Model' });
    await waitFor(() => expect(hubModel).toBeEnabled());
    await user.click(hubModel);
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map(option => option.textContent)).toEqual(['Default model', 'Opus 5.5', 'Fable 5.2', 'Sonnet 5.5', 'Haiku 5.5']);
    await user.keyboard('{Escape}');
    hubView.unmount();
    sessionStorage.clear();

    render(<FactoryStartBox {...props} />);
    await choose('General');
    const fallback = await screen.findByRole('combobox', { name: 'Model' });
    await waitFor(() => expect(fallback).toBeEnabled());
    await user.click(fallback);
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map(option => option.textContent)).toEqual(['Default model', 'Opus', 'Sonnet', 'Haiku']);
  });

  it('shows the board\'s example as its placeholder, and names unset picks Model and Effort', async () => {
    render(<FactoryStartBox {...props} embedded />);
    expect(description()).toHaveAttribute('placeholder', 'Fix the flaky login test');
    expect(await screen.findByRole('combobox', { name: 'Model' })).toHaveTextContent(/^Model$/);
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^Effort$/);
  });

  it('leaves the heading to the page it sits in when embedded', () => {
    const view = render(<FactoryStartBox {...props} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Start work' })).toBeInTheDocument();
    view.unmount();
    render(<FactoryStartBox {...props} embedded />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(description()).toBeInTheDocument();
  });

  it('takes the caret once for each Start work focus request', () => {
    const first = {};
    const view = render(<><button>Tab strip</button><FactoryStartBox {...props} embedded standalone focusRequest={first} /></>);
    expect(description()).toHaveFocus();
    screen.getByRole('button', { name: 'Tab strip' }).focus();
    view.rerender(<><button>Tab strip</button><FactoryStartBox {...props} embedded standalone focusRequest={null} /></>);
    view.rerender(<><button>Tab strip</button><FactoryStartBox {...props} embedded standalone focusRequest={first} /></>);
    expect(screen.getByRole('button', { name: 'Tab strip' })).toHaveFocus();
    view.rerender(<><button>Tab strip</button><FactoryStartBox {...props} embedded standalone focusRequest={{}} /></>);
    expect(description()).toHaveFocus();
  });

  it('replays the same ambiguous request and requires a click on the recovered approval even with identical picks', async () => {
    let rejectPost!: (cause: Error) => void;
    vi.mocked(createStartWorkItem).mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectPost = reject; }));
    const view = render(<FactoryStartBox {...props} />);
    await fill('https://linear.app/acme/issue/ENG-123/short-title');
    const button = start();
    fireEvent.click(button); fireEvent.click(button);
    /* Start reads the coordinator again before it creates anything. */
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(1));
    await act(async () => rejectPost(new Error('Lost response')));
    expect(screen.getByRole('alert')).toBeVisible();
    expect(description()).toBeDisabled();
    expect(screen.getByRole('combobox', {name:'Model'})).toBeDisabled();
    view.unmount();
    status = { ...status, opened_seq: 11, original_opening: false };
    host.readMemory.mockResolvedValue({ level: 'normal', swap: '' });
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    expect(await screen.findByRole('alert')).toHaveTextContent(/launch request changed/i);
    expect(vi.mocked(createStartWorkItem).mock.calls[1][0]).toEqual(vi.mocked(createStartWorkItem).mock.calls[0][0]);
    expect(host.launch).not.toHaveBeenCalled();
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask12', undefined, options(11)));
  });

  it('shows a replacement approval before launching when it predates the original create response', async () => {
    vi.mocked(createStartWorkItem).mockImplementationOnce(async () => {
      status = { ...status, opened_seq: 16, original_opening: false };
      return receipt;
    });
    render(<FactoryStartBox {...props} />);
    await fill('Check the current change');
    fireEvent.click(start());
    expect(await screen.findByRole('alert')).toHaveTextContent(/launch request changed/i);
    expect(host.launch).not.toHaveBeenCalled();
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask12', undefined, options(16)));
    expect(createStartWorkItem).toHaveBeenCalledOnce();
  });

  it('keeps the receipt and picks for Retry and Start anyway after setup fails', async () => {
    const failed = { ok: false, refusal: { code: 'setup_failed', output: 'unit setup failed', timedOut: false } };
    host.launch.mockResolvedValueOnce(failed).mockResolvedValueOnce(failed).mockResolvedValueOnce(success);
    render(<FactoryStartBox {...props} />);
    await fill('Prepare the project');
    fireEvent.click(start());
    await screen.findByText('unit setup failed');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('unit setup failed');
    fireEvent.click(screen.getByRole('button', { name: 'Start anyway' }));
    await waitFor(() => expect(description()).toHaveValue(''));
    expect(host.launch.mock.calls).toEqual([['ask12', undefined, options(3)], ['ask12', 'retry', options(3)], ['ask12', 'start_anyway', options(3)]]);
    expect(createStartWorkItem).toHaveBeenCalledOnce();
    expect(postFirstStartAnswer).not.toHaveBeenCalled();
  });

  it('releases a consumed receipt for a new draft only when the user asks', async () => {
    let finish!: (result: unknown) => void;
    host.launch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const view = render(<FactoryStartBox {...props} />);
    await fill('Existing work item');
    await act(async () => { fireEvent.click(start()); });
    expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask12', undefined, options(3));
    expect(screen.queryByRole('button', { name: 'Start another work item' })).toBeNull();
    expect(description()).toHaveValue('Existing work item');
    status = { ...status, state: 'used', session_id: 's12' };
    await act(async () => finish({ ok: false, refusal: { code: 'go_refused', go: 'go_used' } }));
    expect(screen.getByRole('alert')).toHaveTextContent(/already launched/);
    expect(description()).toBeDisabled();
    fireEvent.click(await screen.findByRole('button', { name: 'Start another work item' }));
    await waitFor(() => expect(description()).toBeEnabled());
    expect(description()).toHaveValue('');
    expectTurnedOff(start());
    view.unmount();
    render(<FactoryStartBox {...props} />);
    expect(description()).toHaveValue('');
    status = { ...status, state: 'approved', session_id: null };
    await fill('Different work item');
    expect(host.launch).toHaveBeenCalledOnce();
    expect(createStartWorkItem).toHaveBeenCalledOnce();
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
    const requests = vi.mocked(createStartWorkItem).mock.calls.map(([body]) => body);
    expect(requests[1].request_id).not.toBe(requests[0].request_id);
  });

  it('authorizes only the new opening of a failed launch, on a second click', async () => {
    host.launch.mockImplementationOnce(async () => {
      status = { ...status, state: 'open', opened_seq: 37, original_opening: false };
      return { ok: false, refusal: { code: 'launch_failed', reason: 'spawn_failed' } };
    });
    vi.mocked(postFirstStartAnswer).mockResolvedValue({ ask_id: 'ask12', state: 'answered' });
    render(<FactoryStartBox {...props} />);
    await fill('Read the report');
    fireEvent.click(start());
    await screen.findByRole('alert');
    expect(postFirstStartAnswer).not.toHaveBeenCalled();
    await waitFor(() => expectTurnedOn(start()));
    expect(description()).toBeDisabled();
    await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    await userEvent.click(await screen.findByRole('option', { name: /^opus$/i }));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
    expect(postFirstStartAnswer).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID, 'ask12', {
      decision: 'start', opened_seq: 37, pick: { model: 'opus', effort: null, ultracode: false }, memory_level: 'warning',
    }, expect.any(AbortSignal));
    expect(createStartWorkItem).toHaveBeenCalledOnce();
  });

  it.each([
    ['host without a supported launcher', false, '/work/project', /Mac with Apple silicon/],
    ['remote-only repository', true, null, /Clone this project’s repository/],
  ])('holds %s before creating anything', async (_label, supported, path, reason) => {
    host.supportsHostedClaude.mockReturnValue(supported);
    if (!supported) host.supportsEngine.mockReturnValue(false);
    fetchProject.mockResolvedValue({ resources: [{ kind: 'repository', local_path: path }] });
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Review this change' } });
    await choose('PR review');
    expect(await screen.findByText(reason as RegExp)).toBeVisible();
    if (!supported) expect(readStartPrefill).not.toHaveBeenCalled();
    expectTurnedOff(start());
    if (!supported) {
      const picker = screen.getByRole('button', { name: 'Agents' });
      expect(picker).toBeDisabled();
      await userEvent.click(picker);
      expect(screen.queryByRole('menuitemradio')).toBeNull();
    }
    fireEvent.keyDown(description(), { key: 'Enter', metaKey: true });
    expect(createStartWorkItem).not.toHaveBeenCalled();
  });

  it('shows the hosted harness help and lets a valid user start when the memory read fails', async () => {
    host.readMemory.mockRejectedValue(new Error('sysctl unavailable'));
    render(<FactoryStartBox {...props} />);
    await fill('Review the changes', 'PR review');
    const agents = screen.getByRole('button', { name: 'Agents Claude · your sign-in' });
    expect(within(agents).getByText('Agents')).toBeVisible();
    await userEvent.click(agents);
    const menu = await screen.findByRole('menu', { name: 'Who runs PR review' });
    const claude = within(menu).getByRole('menuitemradio', { name: 'Claude · your sign-in' });
    const codex = within(menu).getByRole('menuitemradio', { name: 'Codex · MindsHub' });
    const ownCodex = within(menu).getByRole('menuitemradio', { name: 'Codex · your sign-in' });
    expect(within(menu).getAllByRole('menuitemradio')).toEqual([claude, within(menu).getByRole('menuitemradio', { name: 'Claude · MindsHub' }), codex, ownCodex, within(menu).getByRole('menuitemradio', { name: 'Anton' })]);
    expect(claude).toHaveTextContent('your Claude plan');
    expect(claude).not.toHaveAttribute('title');
    expect(claude).toHaveAccessibleDescription('your Claude plan Runs your own Claude Code in a terminal, on your own sign-in. Sign-in can’t be checked');
    await userEvent.keyboard('{Escape}');
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({ work_kind: 'pr_review', memory_level: null });
  });

  it('keeps the hosted pick on a cost refusal and switches payer only after the user chooses', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValue(new MindsHubCostRecordsPending());
    vi.mocked(readStartPrefill).mockResolvedValue(docsRow);
    render(<FactoryStartBox {...props} />);
    await fill('Review the changes', 'PR review');
    await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    await userEvent.click(await screen.findByRole('option', { name: /^opus$/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude · MindsHub' }));
    await waitFor(() => expectTurnedOn(start()));
    await userEvent.click(start());
    const note = await screen.findByRole('alert');
    expect(note).toHaveTextContent('Claude · MindsHub couldn’t start');
    expect(note).toHaveTextContent('No agent started. No key was put in the terminal.');
    expectTurnedOff(start());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0].pick).toMatchObject({ launch_mode: 'mindshub', model: 'opus', effort: 'low' });
    await userEvent.click(within(note).getByRole('button', { name: 'Retry' }));
    expect(vi.mocked(createStartWorkItem).mock.calls[1][0].pick.launch_mode).toBe('mindshub');
    expect(host.launch).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: 'Use your own sign-in' }));
    expect(await screen.findByRole('button', { name: 'Agents Claude · your sign-in' })).toBeVisible();
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent(/opus/i);
    expect(createStartWorkItem).toHaveBeenCalledTimes(2);
  });

  it.each(['mindshub', 'own_login'])('reuses the held work item on remount to start with %s', async payer => {
    host.launch.mockImplementationOnce(async () => {
      status = { ...status, original_opening: false, opened_seq: 4, state: 'open', launch_failure_reason: 'mindshub_cost_records_pending' };
      return { ok: false, refusal: { code: 'go_refused', go: 'mindshub_cost_records_pending' } };
    });
    const page = render(<FactoryStartBox {...props} />);
    await fill('Review the changes', 'PR review');
    await userEvent.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude · MindsHub' }));
    await waitFor(() => expectTurnedOn(start()));
    await userEvent.click(start());
    expect(await screen.findByRole('button', { name: 'Use your own sign-in' })).toBeVisible();
    page.unmount();

    render(<FactoryStartBox {...props} />);
    const switchPayer = await screen.findByRole('button', { name: 'Use your own sign-in' });
    expect(screen.getByRole('button', { name: 'Agents Claude · MindsHub' })).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Cowork couldn’t record the model and cost of each request on the previous attempt. Retry uses the selected payer.');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
    expectTurnedOff(start());
    expect(postFirstStartAnswer).not.toHaveBeenCalled();
    if (payer === 'mindshub') {
      await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    } else {
      await userEvent.click(switchPayer);
      await waitFor(() => expectTurnedOn(start()));
      await userEvent.click(start());
    }
    await waitFor(() => expect(postFirstStartAnswer).toHaveBeenCalledOnce());
    expect(vi.mocked(postFirstStartAnswer).mock.calls[0][2]).toMatchObject({ opened_seq: 4, pick: { launch_mode: payer } });
    expect(createStartWorkItem).toHaveBeenCalledOnce();
    expect(host.launch.mock.calls[0][2]).toHaveProperty('hostedProjectId', alpha.id);
    expect(host.launch.mock.calls[1][2]?.hostedProjectId).toBe(payer === 'mindshub' ? alpha.id : undefined);
    expect(host.launch).toHaveBeenCalledTimes(2);
  });

  it('starts personal Claude when the menu probe misses it and the launcher preflight passes', async () => {
    cliVersions.mockResolvedValue({ claude: { kind: 'not_installed' }, codex: { kind: 'not_installed' } });
    const onStarted = vi.fn();
    render(<FactoryStartBox {...props} onStarted={onStarted} />);
    await fill('Write docs', 'Docs');
    await userEvent.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
    const menu = await screen.findByRole('menu', { name: 'Who runs Plan' });
    const row = within(menu).getByRole('menuitemradio', { name: 'Claude · your sign-in' });
    await waitFor(() => expect(row).toHaveAccessibleDescription("your Claude plan Runs your own Claude Code in a terminal, on your own sign-in.\nClaude Code isn't installed on this computer Sign-in can’t be checked"));
    await userEvent.click(row);
    expect(onStarted).not.toHaveBeenCalled();
    await userEvent.click(start());
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(WORK_ITEM_ID, success.agent));
    expect(host.preflight).toHaveBeenCalled();
    expect(host.launch.mock.calls[0][2]).not.toHaveProperty('engineWorkItemId');
  });

  it('shows the launcher refusal if Claude disappears between preflight and Start', async () => {
    const onStarted = vi.fn();
    host.launch.mockResolvedValueOnce({
      ok: false, refusal: { code: 'checks', checks: [{ code: 'cli_missing', level: 'refusal' }] },
    });
    render(<FactoryStartBox {...props} onStarted={onStarted} />);
    await fill('Write docs', 'Docs');
    await waitFor(() => expectTurnedOn(start()));
    await userEvent.click(start());
    expect(await screen.findByText("Claude Code isn't installed on this computer")).toBeVisible();
    expectTurnedOff(start());
    expect(host.launch).toHaveBeenCalledOnce();
    expect(onStarted).not.toHaveBeenCalled();
  });

  it('holds a valid draft when the hosted CLI is missing', async () => {
    host.preflight.mockResolvedValue([{ code: 'cli_missing', level: 'refusal' }]);
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Write docs' } });
    await choose('Docs');
    expect(await screen.findByText("Claude Code isn't installed on this computer")).toBeVisible();
    expectTurnedOff(start());
    fireEvent.keyDown(description(), { key: 'Enter', metaKey: true });
    expect(createStartWorkItem).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('drops the old project receipt if its store changes while the request is in flight', async () => {
    let deliver!: (reply: FactoryStartReceipt) => void;
    vi.mocked(createStartWorkItem).mockImplementation(() => new Promise(resolve => { deliver = resolve; }));
    const view = render(<FactoryStartBox {...props} />);
    await fill('Scope A only');
    fireEvent.click(start());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    view.rerender(<FactoryStartBox {...props} storeKey="user2/project1" />);
    await act(async () => deliver(receipt));
    expect(host.launch).not.toHaveBeenCalled();
    expect(description()).toHaveValue('');
  });
});

it('only unlocks the form on a definitive rejection of its first attempt', async () => {
  vi.mocked(createStartWorkItem).mockRejectedValueOnce(new StartCreateRefused('Choose a valid project'));
  render(<FactoryStartBox {...props} />);
  await fill('Review');
  fireEvent.click(start());
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose a valid project');
  expect(description()).toBeEnabled();
  vi.mocked(createStartWorkItem).mockRejectedValueOnce(new Error('Lost response'))
    .mockRejectedValueOnce(new StartCreateRefused('Sign in'));
  // The rejection unlocks the draft before the new read of its start picks settles.
  await waitFor(() => expectTurnedOn(start()));
  fireEvent.click(start());
  /* Wait for the lost attempt to be sent and settled, so the next click
     isn't swallowed by a request still in flight on a slow runner. */
  await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(2));
  await waitFor(() => expectTurnedOn(start()));
  fireEvent.click(start());
  await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(3));
  await screen.findByRole('alert');
  await waitFor(() => expect(description()).toBeDisabled());
  const calls = vi.mocked(createStartWorkItem).mock.calls;
  expect(calls[2][0]).toEqual(calls[1][0]);
  await userEvent.click(screen.getByRole('button', {name:'Start another work item'}));
  expect(description()).toHaveValue('');
  await fill('Different item');
  fireEvent.click(start());
  await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(4));
  expect(vi.mocked(createStartWorkItem).mock.calls[3][0].request_id).not.toBe(calls[1][0].request_id);
});

it('shows the durable pick after another view answers and requires another click when it changes again', async () => {
  const onStarted = vi.fn();
  host.launch.mockImplementationOnce(async () => {
    status = { ...status, state: 'open', opened_seq: 17, original_opening: false };
    return { ok: false, refusal: { code: 'launch_failed', reason: 'spawn_failed' } };
  });
  const box = render(<FactoryStartBox {...props} onStarted={onStarted} />);
  await fill('Read the ticket');
  fireEvent.click(start());
  await screen.findByRole('alert');
  box.unmount();
  status = { ...status, state: 'approved', pick: { ...status.pick, model: 'opus' } };
  render(<FactoryStartBox {...props} onStarted={onStarted} />);
  await waitFor(() => expect(screen.getByRole('combobox', {name: 'Model'})).toHaveTextContent(/opus/i));
  status = { ...status, opened_seq: 19, pick: { ...status.pick, model: 'sonnet' } };
  fireEvent.click(start());
  await screen.findByRole('alert');
  expect(host.launch).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.getByRole('combobox', {name: 'Model'})).toHaveTextContent(/sonnet/i));
  fireEvent.click(start());
  await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
  expect(host.launch).toHaveBeenLastCalledWith('ask12', undefined, options(19));
});

it('keeps the prepared receipt across a reload and restores the setup actions', async () => {
  const failure = { code: 'setup_failed', output: 'setup log', timedOut: false } as const;
  host.launch.mockImplementationOnce(async () => {
    status = { ...status, state: 'used', session_id: 's12' };
    host.heldSetup.mockResolvedValue(failure);
    return {ok: false, refusal: failure};
  });
  const page = render(<FactoryStartBox {...props} />);
  await fill('Prepare checkout');
  fireEvent.click(start());
  await screen.findByText('setup log');
  page.unmount();
  render(<FactoryStartBox {...props} />);
  await screen.findByText('setup log');
  expect(screen.queryByRole('button', {name:'Start another work item'})).toBeNull();
  await userEvent.click(screen.getByRole('button', {name: 'Retry'}));
  await waitFor(() => expect(host.launch).toHaveBeenLastCalledWith('ask12', 'retry', options(3)));
  expect(createStartWorkItem).toHaveBeenCalledOnce();
});

it('uses each reopened proposal’s recorded kind and model until this opening is edited', async () => {
  host.launch.mockImplementationOnce(async () => {
    status = {...status, state:'open', opened_seq:9, original_opening:false, pick:{model:'opus',effort:'high',ultracode:false}};
    return {ok:false,refusal:{code:'launch_failed',reason:'spawn_failed'}};
  });
  const page = render(<FactoryStartBox {...props} />);
  await fill('Review this');
  fireEvent.click(start());
  await waitFor(() => expect(screen.getByRole('combobox',{name:'Model'})).toHaveTextContent(/opus/i));
  await userEvent.click(screen.getByRole('combobox',{name:'Model'}));
  await userEvent.click(await screen.findByRole('option',{name:/^haiku$/i}));
  page.unmount();
  status = {...status, state:'open', opened_seq:15, work_kind:'pr_review', flow_agent:'pr_review',
    pick:{model:'sonnet',effort:'high',ultracode:false}};
  render(<FactoryStartBox {...props} />);
  await waitFor(() => expect(screen.getByRole('combobox',{name:'Model'})).toHaveTextContent(/sonnet/i));
  expect(screen.getByRole('combobox',{name:'Kind of work'})).toHaveTextContent(/PR review/i);
  fireEvent.click(start());
  await waitFor(() => expect(postFirstStartAnswer).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID,'ask12',
    expect.objectContaining({opened_seq:15,pick:status.pick}),expect.any(AbortSignal)));
});

it.each([true, false])('starts the Codex engine without a personal CLI (terminal tabs supported: %s)', async supported => {
  host.supportsHostedClaude.mockReturnValue(supported);
  host.supportsEngine.mockReturnValue(true);
  vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) =>
    harness === 'codex_engine' ? { ...harnessDefault, prefill: { ...harnessDefault.prefill, harness, launch_mode: null } } : harnessDefault);
  cliVersions.mockResolvedValue({ claude: { kind: 'not_installed' }, codex: { kind: 'not_installed' } });
  host.preflight.mockResolvedValue([{ code: 'cli_missing', level: 'refusal' }]);
  const agent = { harness: 'codex_engine', sessionId: 'engine-session', workItemId: WORK_ITEM_ID, flowAgent: 'start_work' };
  host.launch.mockResolvedValue({ ok: true, agent });
  const onStarted = vi.fn();
  const user = userEvent.setup();
  render(<FactoryStartBox {...props} onStarted={onStarted} />);
  fireEvent.change(description(), { target: { value: 'Trace the export' } });
  await choose('Feature');
  if (supported) {
    expect(await screen.findByText("Claude Code isn't installed on this computer")).toBeVisible();
    expectTurnedOff(start());
  }
  await user.click(screen.getByRole('button', { name: supported ? 'Agents Claude · your sign-in' : 'Agents Codex · MindsHub' }));
  const menu = await screen.findByRole('menu', { name: 'Who runs Plan' });
  /* Without terminal tabs the engine is the one Codex path, so its row says Codex alone. */
  const codex = within(menu).getByRole('menuitemradio', { name: supported ? 'Codex · MindsHub' : 'Codex' });
  const rows = within(menu).getAllByRole('menuitemradio');
  expect(rows).toEqual(supported ? [within(menu).getByRole('menuitemradio', { name: 'Claude · your sign-in' }), within(menu).getByRole('menuitemradio', { name: 'Claude · MindsHub' }), codex,
    within(menu).getByRole('menuitemradio', { name: 'Codex · your sign-in' }), within(menu).getByRole('menuitemradio', { name: 'Anton' })]
    : [codex, within(menu).getByRole('menuitemradio', { name: 'Anton' })]);
  expect(cliVersions).toHaveBeenCalledOnce();
  expect(codex).not.toHaveAttribute('title');
  expect(codex).toHaveAccessibleDescription("your MindsHub credits Built on OpenAI's open-source Codex. Uses MindsHub models and your MindsHub credits. Nothing to install. Sign-in can’t be checked");
  expect(codex).toHaveTextContent('your MindsHub credits');
  await user.click(codex);
  expect(screen.getByRole('button', { name: 'Agents Codex · MindsHub' })).toBeVisible();
  expect(Boolean(screen.queryByText(/Terminal tabs need a Mac/))).toBe(!supported);
  await waitFor(() => expectTurnedOn(start()));
  await user.click(start());
  await waitFor(() => expect(onStarted).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID, agent));
  expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask12', undefined, expect.objectContaining({ engineWorkItemId: WORK_ITEM_ID }));
  expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({ pick: { harness: 'codex_engine', model: null, effort: null, ultracode: false } }), expect.anything(), 'alpha');
  if (!supported) expect(host.preflight).not.toHaveBeenCalled();
});

it.each([
  ['in place in a checkout with no remote', { kind: 'repository', local_path: '/work/project' }, { path: '/work/project', baseRef: null, includeCopy: false }],
  ['at the default branch of a checkout with a remote, with the include copy',
    { id: 'app', kind: 'repository', local_path: '/work/project', repository: 'acme/app', default_branch: 'main' },
    { path: '/work/project', baseRef: 'main', includeCopy: true }],
])("starts the user's own Codex in a Codex tab %s, on its own prefill and checks", async (_case, row, checkout) => {
  fetchProject.mockResolvedValue({ resources: [row] });
  cliVersions.mockResolvedValue({ claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'version', version: '0.173.0' } });
  const kindRow: ResolvedStartPrefill = {
    prefill: { harness: 'codex_tab', launch_mode: null, model: null, effort: 'ultra', ultracode: false, mode: 'manual' },
    prefill_source: 'kind_of_work_table',
  };
  vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) => harness === 'codex_tab' ? kindRow : harnessDefault);
  let missing = true;
  host.preflight.mockImplementation(async (harness?: string) => harness === 'codex_tab' && missing ? [{ code: 'codex_missing', level: 'refusal' }] : []);
  const user = userEvent.setup();
  render(<FactoryStartBox {...props} />);
  await fill('Trace the export', 'Feature');
  await user.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
  const own = await screen.findByRole('menuitemradio', { name: 'Codex · your sign-in' });
  expect(own).toHaveTextContent('your ChatGPT plan or key');
  expect(own).not.toHaveAttribute('title');
  expect(own).toHaveAccessibleDescription('your ChatGPT plan or key Runs your own Codex CLI in a terminal, on your ChatGPT plan or OpenAI key. Sign-in can’t be checked');
  await user.click(own);
  expect(screen.getByRole('button', { name: 'Agents Codex · your sign-in' })).toBeVisible();
  await waitFor(() => expect(readStartPrefill).toHaveBeenLastCalledWith(alpha.id, 'feature', expect.any(AbortSignal), 'codex_tab'));
  expect(await screen.findByRole('button', { name: 'Effort' })).toHaveTextContent('Ultra');
  expect(screen.queryByRole('switch', { name: 'Ultracode' })).toBeNull();
  expect(await screen.findByText("The Codex CLI isn't installed on this computer")).toBeVisible();
  // A Codex tab's checks name the Project's checkout and the ref its worktree is made at, which main reads before the go.
  expect(host.preflight).toHaveBeenCalledWith('codex_tab', [checkout]);
  expect(host.preflight).not.toHaveBeenCalledWith('codex_tab');
  expectTurnedOff(start());
  missing = false;
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expectTurnedOn(start()));
  await user.click(start());
  await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
  expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.objectContaining({ harness: 'codex_tab', codexCheckouts: [checkout] }));
  expect(host.launch.mock.calls[0][2]).not.toHaveProperty('engineWorkItemId');
  expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({
    opening: kindRow, pick: { harness: 'codex_tab', model: null, effort: 'ultra', ultracode: false },
  });
});

it("names Codex, not Claude Code, when a Codex tab's launch fails after the go", async () => {
  cliVersions.mockResolvedValue({ claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'version', version: '0.173.0' } });
  const kindRow: ResolvedStartPrefill = {
    prefill: { harness: 'codex_tab', launch_mode: null, model: null, effort: null, ultracode: false, mode: 'manual' },
    prefill_source: 'kind_of_work_table',
  };
  vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) => harness === 'codex_tab' ? kindRow : harnessDefault);
  host.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'launch_failed', reason: 'spawn_failed' } });
  const user = userEvent.setup();
  render(<FactoryStartBox {...props} />);
  await fill('Trace the export', 'Feature');
  await user.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Codex · your sign-in' }));
  await waitFor(() => expectTurnedOn(start()));
  await user.click(start());
  expect(await screen.findByRole('alert')).toHaveTextContent("Plan didn't start: Codex didn't start.");
});

/* The spawn reads the config of the folder Codex starts in, after the go.
   The sidecar reopens the ask, and its card in the Inbox or on the work item
   mounts anew. */
it("holds Start on the Start box and on the reopened ask's card while the checks a Codex tab's spawn refused stand, until a Retry", async () => {
  cliVersions.mockResolvedValue({ claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'version', version: '0.173.0' } });
  const kindRow: ResolvedStartPrefill = {
    prefill: { harness: 'codex_tab', launch_mode: null, model: null, effort: null, ultracode: false, mode: 'manual' },
    prefill_source: 'kind_of_work_table',
  };
  vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) => harness === 'codex_tab' ? kindRow : harnessDefault);
  host.readPermission.mockResolvedValue(null);
  host.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'spawn_checks',
    checks: [{ code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork' } }] } });
  const reserved = 'Codex’s config.toml has its own server named cowork';
  const user = userEvent.setup();
  const view = render(<FactoryStartBox {...props} />);
  await fill('Trace the export', 'Feature');
  await user.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Codex · your sign-in' }));
  await waitFor(() => expectTurnedOn(start()));
  await user.click(start());
  expect(await screen.findByText(reserved)).toBeVisible();
  /* The sidecar reopened the ask for the spawn failure. */
  status = { ...status, state: 'open', opened_seq: 4 };
  const reopened: FactoryAsk = {
    ask_id: 'ask12', kind: 'next_agent', project_id: alpha.id, session_id: null, agent_name: null, work_item_id: WORK_ITEM_ID,
    summary: 'Start the first agent', opened_at: '2026-12-01T09:31:00Z', opened_seq: 4, state: 'open', grant: null,
    questions: [], secret: false, answerable_in: ['inbox'], expires_at: null, decision: null, sent_at: null,
    refused_at: null, repeatedly_asking: false, repeatedly_asking_until: null, queue_blocked: false, launch_failure_reason: 'spawn_failed',
    proposal: { flow_agent: 'start_work', harness: 'codex_tab', launch_mode: null, model: null, effort: null, ultracode: false,
      start_line: '', proposed_by_session_id: null, proposed_by_name: null },
  };
  /* A Start box that mounts again, as after a visit elsewhere, and the
     reopened ask's card both read the checks the window kept. */
  view.rerender(<><FactoryStartBox key="again" {...props} /><FactoryAskCards asks={[reopened]} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} /></>);
  const card = () => within(document.querySelector<HTMLElement>('[data-factory-ask="ask12"]')!);
  expect(await card().findByText(reserved)).toBeVisible();
  await waitFor(() => expect(screen.getAllByText(reserved)).toHaveLength(2));
  const starts = () => screen.getAllByRole('button', { name: /^Start$/ });
  /* Every read of the checks has answered, and none sees what the spawn read. */
  await waitFor(() => expect(fetchProject.mock.calls.length).toBeGreaterThan(1));
  await act(async () => { await Promise.all([...fetchProject.mock.results, ...host.preflight.mock.results].map(result => result.value)); });
  expect(starts().map(button => (button as HTMLButtonElement).disabled)).toEqual([true, true]);
  /* The Start box's Retry reads the checks again, and the Start box and the card both let Start go. */
  const box = screen.getAllByRole('button', { name: 'Retry' }).find(button => !document.querySelector('[data-factory-ask]')!.contains(button))!;
  await user.click(box);
  await waitFor(() => expect(starts().every(button => !(button as HTMLButtonElement).disabled)).toBe(true));
  expect(screen.queryByText(reserved)).toBeNull();
  expect(host.launch).toHaveBeenCalledOnce();
});

/* The sidecar reopens the ask of an unused Anton go it refused for its Anton
   or the Project, since that go would meet the same refusal again. */
it("starts on another harness after Anton's refusal reopens the ask, and names the refusal on the reopened ask's row with no Retry", async () => {
  const antonRow: ResolvedStartPrefill = { ...testsRow, prefill: { ...testsRow.prefill, harness: 'anton', model: 'claude-sonnet-5-5' } };
  vi.mocked(readStartPrefill).mockResolvedValue(antonRow);
  const antonPick = { harness: 'anton', model: 'claude-sonnet-5-5', effort: 'medium', ultracode: false } as const;
  host.launch.mockImplementationOnce(async () => {
    status = { ...status, state: 'open', opened_seq: 4, original_opening: false, pick: antonPick, launch_failure_reason: 'anton_too_old' };
    return { ok: false, refusal: { code: 'anton_too_old', problem: 'too_old', installed: '2.26.12.10.1rc4', required: '2.26.12.10.1rc5.dev0' } };
  });
  vi.mocked(postFirstStartAnswer).mockResolvedValue({ ask_id: 'ask12', state: 'answered' });
  const refused = 'Anton 2.26.12.10.1rc4 is too old for Factory';
  const user = userEvent.setup();
  const view = render(<FactoryStartBox {...props} />);
  await fill('Check the General work item', 'General');
  await user.click(start());
  expect(await screen.findByText(refused)).toBeVisible();
  const agents = () => screen.getByRole('button', { name: /^Agents / });
  await waitFor(() => expect(agents()).toBeEnabled());
  /* A Start box that mounts again, and the reopened ask's row, read the refusal the window kept. */
  const reopened: FactoryAsk = {
    ask_id: 'ask12', kind: 'next_agent', project_id: alpha.id, session_id: null, agent_name: null, work_item_id: WORK_ITEM_ID,
    summary: 'Start the first agent', opened_at: '2026-12-01T09:31:00Z', opened_seq: 4, state: 'open', grant: null,
    questions: [], secret: false, answerable_in: ['inbox'], expires_at: null, decision: null, sent_at: null,
    refused_at: null, repeatedly_asking: false, repeatedly_asking_until: null, queue_blocked: false, launch_failure_reason: 'anton_too_old',
    proposal: { flow_agent: 'start_work', ...antonPick, launch_mode: null, start_line: '', proposed_by_session_id: null, proposed_by_name: null },
  };
  view.rerender(<>
    <section aria-label="Start box"><FactoryStartBox key="again" {...props} /></section>
    <FactoryAskCards layout="rows" asks={[reopened]} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />
  </>);
  const box = within(screen.getByRole('region', { name: 'Start box' }));
  expect(await box.findByText(refused)).toBeVisible();
  const row = within(document.querySelector<HTMLElement>('.factory-ask-row[data-factory-ask="ask12"]')!);
  expect(await row.findByText(refused)).toBeVisible();
  expect(row.queryByText('Couldn’t start this agent. Try again.')).toBeNull();
  expect(row.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(row.getByRole('button', { name: 'Details Error ' + refused })).toBeVisible();
  /* A reload empties the refusals the window kept, so the Start box names
     the refusal from the reopened ask's reason alone. A pick off Anton
     drops it, and Start answers the reopened ask with that pick. */
  forgetSpawnChecks();
  view.rerender(<FactoryStartBox key="reloaded" {...props} />);
  const named = 'The Anton in Cowork’s service can’t run Factory agents. Update it in Settings › Backend, then try again.';
  expect(await screen.findByText(named)).toBeVisible();
  expect(screen.queryByText(refused)).toBeNull();
  await user.click(agents());
  await user.click(await screen.findByRole('menuitemradio', { name: 'Claude · your sign-in' }));
  await waitFor(() => expectTurnedOn(start()));
  expect(screen.queryByText(named)).toBeNull();
  await user.click(start());
  await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
  const answer = vi.mocked(postFirstStartAnswer).mock.calls[0][2];
  expect(answer).toMatchObject({ decision: 'start', opened_seq: 4 });
  expect(answer.pick.harness ?? 'claude_code').toBe('claude_code');
  expect(host.launch.mock.calls[1][2]).toMatchObject({ expectedOpenedSeq: 4 });
  expect(host.launch.mock.calls[1][2]).not.toHaveProperty('antonWorkItemId');
});

describe('A Start with no kind', () => {
  const userDefault: ResolvedStartPrefill = { ...harnessDefault, prefill_source: 'user_default' };

  beforeEach(() => { vi.mocked(readStartPrefill).mockResolvedValue(userDefault); });

  it('opens on Kind: Plan decides, with no lead line over the box, the picks read with no kind and their source, and no flow', async () => {
    render(<FactoryStartBox {...props} />);
    const pill = screen.getByRole('combobox', { name: 'Kind: Plan decides' });
    expect(pill).toHaveTextContent(/^Kind: Plan decides$/);
    expect(pill).toHaveAttribute('title', 'Kind: Plan decides');
    expect(leadOverBox()).toBeNull();
    await expectPickSource('Your default picks');
    expect(readStartPrefill).toHaveBeenCalledExactlyOnceWith(alpha.id, null, expect.any(AbortSignal), undefined);
    expect(screen.queryByText(/^Three agents/)).toBeNull();
    expect(screen.queryByText('Build')).toBeNull();
  });

  it("gives the kind menu's first row a short note, with the lead line as its tooltip, and draws none over the box", async () => {
    render(<FactoryStartBox {...props} embedded />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(leadOverBox()).toBeNull();
    await userEvent.click(kindPill());
    const first = within(screen.getByRole('listbox')).getAllByRole('option')[0];
    expect(first).toHaveTextContent(new RegExp('^Plan decides' + noKindShort + '$'));
    expect(first).toHaveAttribute('title', noKindLead);
  });

  it('starts with a project and a sentence, sends no kind, and opens on no kind again', async () => {
    const onStarted = vi.fn();
    render(<FactoryStartBox {...props} onStarted={onStarted} />);
    expect(screen.getByText(offText, { selector: '[role="status"]' })).toBeVisible();
    fireEvent.change(description(), { target: { value: 'Fix the export' } });
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.queryByText(offText, { selector: '[role="status"]' })).toBeNull();
    fireEvent.click(start());
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(WORK_ITEM_ID, success.agent));
    expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith({
      request_id: expect.any(String), project_id: alpha.id, text: 'Fix the export', work_kind: null,
      pick: { model: null, effort: null, ultracode: false }, opening: userDefault, memory_level: 'warning', shown_mode: 'manual',
    }, expect.any(AbortSignal), 'alpha');
    expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask12', undefined, options(3));
    expect(description()).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Kind: Plan decides' })).toHaveTextContent(/^Kind: Plan decides$/);
    expect(leadOverBox()).toBeNull();
  });

  describe('on a recommended opening', () => {
    const recommended: ResolvedStartPrefill = {
      prefill: { ...harnessDefault.prefill, model: 'claude-opus-5-5', effort: 'high' }, prefill_source: 'recommended',
    };
    const every = { efforts: ['low', 'medium', 'high', 'xhigh'] };
    /* MindsHub's catalog with `opus` as its newest Opus, which is the one Claude's menu lists. */
    const catalog = (opus: string, efforts = every) => ({
      models: [{ id: opus, name: 'Claude Opus ' + opus.slice(5).replace('-', '.') }, { id: 'haiku-5-5', name: 'Claude Haiku 5.5' }],
      modelMeta: {
        modelProviders: { [opus]: 'anthropic', 'haiku-5-5': 'anthropic' }, modelFamilies: { [opus]: 'opus', 'haiku-5-5': 'haiku' },
        modelEfforts: { [opus]: efforts, 'haiku-5-5': { efforts: ['low'] } },
      },
    });
    const picks = () => [screen.getByRole('combobox', { name: 'Model' }).textContent, screen.getByRole('button', { name: 'Effort' }).textContent];
    /* Starts, and answers the pick and the opening the request sent. */
    async function sent() {
      fireEvent.change(description(), { target: { value: 'Fix the export' } });
      await waitFor(() => expectTurnedOn(start()));
      fireEvent.click(start());
      await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
      const { pick, opening } = vi.mocked(createStartWorkItem).mock.calls[0][0];
      return { pick, opening };
    }

    beforeEach(() => { vi.mocked(readStartPrefill).mockResolvedValue(recommended); });

    it('opens on the recommended pick with its source, and starts on it as the opening', async () => {
      render(<FactoryStartBox {...props} {...catalog('opus-5-5')} />);
      await expectPickSource('Recommended for this harness');
      expect(picks()).toEqual(['Opus 5.5', 'High']);
      /* Claude's menu comes from the catalog, so the box reads no Codex list for it. */
      expect(codexModels).not.toHaveBeenCalled();
      expect(await sent()).toEqual({ pick: { model: 'claude-opus-5-5', effort: 'high', ultracode: false }, opening: recommended });
    });

    it('opens on the harness’s own default where the menu’s newest Opus is a later one, and still sends the opening as answered', async () => {
      render(<FactoryStartBox {...props} {...catalog('opus-5-6')} />);
      await expectPickSource('The harness’s own defaults');
      expect(picks()).toEqual(['Model', 'Effort']);
      expect(await sent()).toEqual({ pick: { model: null, effort: null, ultracode: false }, opening: recommended });
    });

    it('opens on the recommended model at its own default effort where the catalog’s model takes no such level', async () => {
      render(<FactoryStartBox {...props} {...catalog('opus-5-5', { efforts: ['low', 'medium'] })} />);
      await expectPickSource('Recommended for this harness');
      expect(picks()).toEqual(['Opus 5.5', 'Effort']);
      expect((await sent()).pick).toEqual({ model: 'claude-opus-5-5', effort: null, ultracode: false });
    });

    it.each([
      ['lists the recommended model', [{ id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', efforts: ['low', 'medium', 'high'] }], ['GPT-6.1-Sol', 'Medium']],
      ['moved on from the recommended model', [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high'] }], ['Model', 'Effort']],
    ] as const)('reads Codex’s own list for the user’s own Codex, which %s', async (_case, models, shown) => {
      codexModels.mockResolvedValue({ kind: 'models', models });
      vi.mocked(readStartPrefill).mockResolvedValue({ prefill_source: 'recommended',
        prefill: { ...harnessDefault.prefill, harness: 'codex_tab', launch_mode: null, model: 'gpt-6.1-sol', effort: 'medium' } });
      render(<FactoryStartBox {...props} {...catalog('opus-5-5')} />);
      await waitFor(() => expect(codexModels).toHaveBeenCalled());
      await waitFor(() => expect(picks()).toEqual(shown));
    });

    it('reads Codex’s list for the model menu alone on a saved default for the user’s own Codex', async () => {
      codexModels.mockResolvedValue({ kind: 'models', models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high'] }] });
      vi.mocked(readStartPrefill).mockResolvedValue({ prefill_source: 'user_default',
        prefill: { ...harnessDefault.prefill, harness: 'codex_tab', launch_mode: null, model: 'gpt-6.1-sol', effort: 'medium' } });
      render(<FactoryStartBox {...props} {...catalog('opus-5-5')} />);
      await expectPickSource('Your default picks');
      /* The saved model stays though Codex's list has moved on from it. */
      expect(picks()).toEqual(['GPT-6.1 Sol', 'Medium']);
      expect(codexModels).toHaveBeenCalledOnce();
    });

    it('shows a recommended engine pick as the sidecar answered it, whose catalog the sidecar holds', async () => {
      vi.mocked(readStartPrefill).mockResolvedValue({ prefill_source: 'recommended',
        prefill: { ...harnessDefault.prefill, harness: 'codex_engine', launch_mode: null, model: 'gpt-sol-6-1', effort: 'medium' } });
      render(<FactoryStartBox {...props} {...catalog('opus-5-5')} />);
      await expectPickSource('Recommended for this harness');
      expect(picks()).toEqual(['GPT Sol 6 1', 'Medium']);
    });

    it('takes the new harness’s recommended pick on a switch of harness, though that harness offers the old one’s model too', async () => {
      host.supportsEngine.mockReturnValue(true);
      const engine: ResolvedStartPrefill = { prefill_source: 'recommended',
        prefill: { ...harnessDefault.prefill, harness: 'codex_engine', launch_mode: null, model: 'gpt-sol-6-1', effort: 'medium' } };
      vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) => harness === 'codex_engine' ? engine : recommended);
      /* MindsHub's catalog lists Opus 5.5 beside the engine's own model, so the engine could run the model Claude opened on. */
      const hub = [{ id: 'opus-5-5', name: 'Claude Opus 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
      render(<FactoryStartBox {...props} models={hub} modelMeta={{
        modelProviders: { 'opus-5-5': 'anthropic', 'gpt-sol-6-1': 'openai' }, modelFamilies: { 'opus-5-5': 'opus', 'gpt-sol-6-1': 'gpt-sol' },
        modelEfforts: { 'opus-5-5': every, 'gpt-sol-6-1': every }, engineCatalog: { defaultModel: 'gpt-sol-6-1', models: hub, source: 'live' },
      }} />);
      await waitFor(() => expect(picks()).toEqual(['Opus 5.5', 'High']));
      await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Codex · MindsHub' }));
      await waitFor(() => expect(picks()).toEqual(['GPT-6.1 Sol', 'Medium']));
      await expectPickSource('Recommended for this harness');
      expect(await sent()).toEqual({
        pick: { harness: 'codex_engine', model: 'gpt-sol-6-1', effort: 'medium', ultracode: false }, opening: engine,
      });
    });

    it('keeps the recommended model on a switch of harness once the user picked the effort, as the user’s own picks', async () => {
      host.supportsEngine.mockReturnValue(true);
      const engine: ResolvedStartPrefill = { prefill_source: 'recommended',
        prefill: { ...harnessDefault.prefill, harness: 'codex_engine', launch_mode: null, model: 'gpt-sol-6-1', effort: 'medium' } };
      vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) => harness === 'codex_engine' ? engine : recommended);
      const hub = [{ id: 'opus-5-5', name: 'Claude Opus 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
      render(<FactoryStartBox {...props} models={hub} modelMeta={{
        modelProviders: { 'opus-5-5': 'anthropic', 'gpt-sol-6-1': 'openai' }, modelFamilies: { 'opus-5-5': 'opus', 'gpt-sol-6-1': 'gpt-sol' },
        modelEfforts: { 'opus-5-5': every, 'gpt-sol-6-1': every }, engineCatalog: { defaultModel: 'gpt-sol-6-1', models: hub, source: 'live' },
      }} />);
      await waitFor(() => expect(picks()).toEqual(['Opus 5.5', 'High']));
      await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Low' }));
      await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Codex · MindsHub' }));
      await waitFor(() => expect(picks()).toEqual(['Claude Opus 5.5', 'Low']));
    });

    it.each(['user_default', 'kind_of_work_table'] as const)('shows a %s opening as saved, a model outside the menu included', async source => {
      vi.mocked(readStartPrefill).mockResolvedValue({ ...recommended, prefill_source: source });
      render(<FactoryStartBox {...props} {...catalog('opus-5-6')} />);
      await expectPickSource(t('startBox.prefillSource.' + source));
      expect(picks()).toEqual(['Opus 5.5', 'High']);
      expect(codexModels).not.toHaveBeenCalled();
    });
  });

  it('says to pick a project while none is picked, and not to describe the work', async () => {
    render(<FactoryStartBox {...props} initialProjectId={null} />);
    fireEvent.change(description(), { target: { value: '   ' } });
    expect(screen.getByText(offProject, { selector: '[role="status"]' })).toBeVisible();
    expect(screen.queryByText(offText, { selector: '[role="status"]' })).toBeNull();
    expect(readStartPrefill).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: alpha.id } });
    expect(screen.queryByText(offProject, { selector: '[role="status"]' })).toBeNull();
    expect(screen.getByText(offText, { selector: '[role="status"]' })).toBeVisible();
    fireEvent.change(description(), { target: { value: 'Fix the export' } });
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.queryByText(offText, { selector: '[role="status"]' })).toBeNull();
  });

  /* The text carries the reason, and so do Start's description and its tooltip. */
  it('gives the reason Start is off as a status that describes the text', async () => {
    render(<FactoryStartBox {...props} initialProjectId={null} />);
    expect(screen.getByText(offProject, { selector: '[role="status"]' })).toHaveAttribute('role', 'status');
    expect(description()).toHaveAccessibleDescription(offProject);
    expect(start()).toHaveAccessibleDescription(offProject);
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: alpha.id } });
    expect(screen.getByText(offText, { selector: '[role="status"]' })).toHaveAttribute('role', 'status');
    expect(description()).toHaveAccessibleDescription(offText);
    fireEvent.change(description(), { target: { value: 'Fix the export' } });
    await waitFor(() => expectTurnedOn(start()));
    expect(description()).not.toHaveAttribute('aria-describedby');
  });

  it("opens Start's tooltip above Start, flush with its right edge, as the board draws it", async () => {
    render(<FactoryStartBox {...props} />);
    await userEvent.hover(start());
    const bubble = (await screen.findByText(offText, { ignore: '[role="status"], [hidden], [hidden] *' })).closest('[data-side]');
    expect(bubble).toHaveAttribute('data-side', 'top');
    expect(bubble).toHaveAttribute('data-align', 'end');
  });

  it("lets the keyboard reach a turned-off Start and open its tooltip, and a press there starts nothing", async () => {
    const user = userEvent.setup();
    render(<FactoryStartBox {...props} />);
    expect(start()).toHaveAttribute('aria-disabled', 'true');
    start().focus();
    expect(start()).toHaveFocus();
    expect(await screen.findByText(offText, { ignore: '[role="status"], [hidden], [hidden] *' })).toBeVisible();
    await user.keyboard('{Enter}');
    await user.click(start());
    expect(createStartWorkItem).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
  });

  /* The user picked the model on purpose, so a kind picked after it keeps
     it, and the source line keeps naming the picks the edit started from,
     as it does for an edit made after a kind. */
  it('keeps a model picked before the kind through the kind pick, on the picks it was edited from', async () => {
    const user = userEvent.setup();
    vi.mocked(readStartPrefill).mockImplementation(async (_project, kind) => kind === 'docs' ? docsRow : userDefault);
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Write the guide' } });
    await expectPickSource('Your default picks');
    const model = () => screen.getByRole('combobox', { name: 'Model' });
    await waitFor(() => expect(model()).toBeEnabled());
    await user.click(model());
    await user.click(await screen.findByRole('option', { name: /^opus$/i }));
    await choose('Docs');
    expect(kindPill()).toHaveTextContent(/^Kind: Docs$/);
    expect(model()).toHaveTextContent(/opus/i);
    await expectPickSource('Your default picks');
    expect(screen.queryByText(t('startBox.prefillSource.kind_of_work_table'))).toBeNull();
    /* Docs' read gives only the Mode pill its mode: the picks stay the edit's. */
    await waitFor(() => expect(vi.mocked(readStartPrefill).mock.calls.map(call => call[1])).toContain('docs'));
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      work_kind: 'docs', pick: { model: 'opus', effort: null, ultracode: false }, opening: userDefault,
    }), expect.any(AbortSignal), 'alpha');
  });

  it('brings Kind: Plan decides back from a picked kind, from the menu’s first row, Plan decides', async () => {
    const user = userEvent.setup();
    render(<FactoryStartBox {...props} />);
    await choose('Docs');
    const pill = screen.getByRole('combobox', { name: 'Kind of work' });
    expect(pill).toHaveTextContent(/^Kind: Docs$/);
    expect(pill).toHaveAttribute('title', 'Docs');
    expect(leadOverBox()).toBeNull();
    expect(readStartPrefill).toHaveBeenLastCalledWith(alpha.id, 'docs', expect.any(AbortSignal), undefined);
    await user.click(pill);
    const rows = within(screen.getByRole('listbox')).getAllByRole('option');
    expect(rows[0]).toHaveTextContent('Plan decides');
    await user.click(rows[0]);
    expect(screen.getByRole('combobox', { name: 'Kind: Plan decides' })).toHaveTextContent(/^Kind: Plan decides$/);
    expect(leadOverBox()).toBeNull();
    expect(readStartPrefill).toHaveBeenLastCalledWith(alpha.id, null, expect.any(AbortSignal), undefined);
  });
});

/* The Start box sends a Claude Code pick with no `ask_first`, since the work
   item's Mode sets the agent's permission mode at the go. A Codex pick sends
   none either unless its card recorded one, and a request sent before
   replays as it was sent. */
describe('Ask first', () => {
  const sentPick = (call = 0) => vi.mocked(createStartWorkItem).mock.calls[call][0].pick;
  async function selectHarness(name: 'Claude · your sign-in' | 'Codex · MindsHub' | 'Codex · your sign-in' | 'Anton') {
    await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name }));
  }

  it('sends no ask_first with the default picks on Claude Code', async () => {
    render(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentPick()).toStrictEqual({ model: null, effort: null, ultracode: false });
  });

  it("sends the kind's model and effort with no ask_first", async () => {
    vi.mocked(readStartPrefill).mockResolvedValue(docsRow);
    render(<FactoryStartBox {...props} />);
    await fill('Write the API guide', 'Docs');
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0].opening).toEqual(docsRow);
    expect(sentPick()).toStrictEqual({ model: 'claude-sonnet-5-5', effort: 'low', ultracode: false });
  });

  it('sends a model the user picked with no ask_first, and answers a reopened opening the user edited with it too', async () => {
    host.launch.mockImplementationOnce(async () => {
      /* The reopened opening's record holds a pick without ask_first. */
      status = { ...status, state: 'open', opened_seq: 37, original_opening: false, pick: { model: 'opus', effort: null, ultracode: false } };
      return { ok: false, refusal: { code: 'launch_failed', reason: 'spawn_failed' } };
    });
    vi.mocked(postFirstStartAnswer).mockResolvedValue({ ask_id: 'ask12', state: 'answered' });
    render(<FactoryStartBox {...props} />);
    await fill('Read the report');
    await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    await userEvent.click(await screen.findByRole('option', { name: /^opus$/i }));
    fireEvent.click(start());
    await screen.findByRole('alert');
    expect(sentPick()).toStrictEqual({ model: 'opus', effort: null, ultracode: false });
    await waitFor(() => expectTurnedOn(start()));
    await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    await userEvent.click(await screen.findByRole('option', { name: /^haiku$/i }));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
    expect(postFirstStartAnswer).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID, 'ask12', {
      decision: 'start', opened_seq: 37, pick: { model: 'haiku', effort: null, ultracode: false }, memory_level: 'warning',
    }, expect.any(AbortSignal));
  });

  /* A Codex pick keeps the ask-first choice its card recorded: the box never
     drops the user's own. */
  it('sends no ask_first on a reopened engine opening whose go recorded it, after a model edit', async () => {
    host.supportsEngine.mockReturnValue(true);
    vi.mocked(readStartPrefill).mockResolvedValue(testsRow);
    host.launch.mockImplementationOnce(async () => {
      status = { ...status, state: 'open', opened_seq: 38, original_opening: false,
        pick: { harness: 'codex_engine', model: 'gpt-sol-6-1', effort: 'medium', ultracode: false, ask_first: true } };
      return { ok: false, refusal: { code: 'launch_failed', reason: 'spawn_failed' } };
    });
    vi.mocked(postFirstStartAnswer).mockResolvedValue({ ask_id: 'ask12', state: 'answered' });
    render(<FactoryStartBox {...props} />);
    await fill('Test the renderer', 'Tests');
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await screen.findByRole('alert');
    expect(sentPick()).not.toHaveProperty('ask_first');
    await waitFor(() => expectTurnedOn(start()));
    await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    await userEvent.click(await screen.findByRole('option', { name: /gpt.?other/i }));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
    expect(vi.mocked(postFirstStartAnswer).mock.calls[0][2]).toMatchObject({
      decision: 'start', opened_seq: 38, pick: { harness: 'codex_engine', model: 'gpt-other' },
    });
    expect(vi.mocked(postFirstStartAnswer).mock.calls[0][2]).not.toHaveProperty('pick.ask_first');
  });

  it.each([
    ['Codex · MindsHub', 'codex_engine'],
    ['Codex · your sign-in', 'codex_tab'],
  ] as const)('sends no ask_first on %s, nor after a switch back to Claude', async (name, harness) => {
    cliVersions.mockResolvedValue({ claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'version', version: '0.173.0' } });
    const codexRow: ResolvedStartPrefill = { ...harnessDefault, prefill: { ...harnessDefault.prefill, harness, launch_mode: null } };
    vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, picked) => picked === harness ? codexRow : harnessDefault);
    render(<FactoryStartBox {...props} />);
    await fill('Trace the export', 'Feature');
    await selectHarness(name);
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentPick()).toStrictEqual({ harness, model: null, effort: null, ultracode: false });
    await waitFor(() => expect(description()).toHaveValue(''));
    await fill('Trace the import', 'Feature');
    await selectHarness(name);
    await waitFor(() => expectTurnedOn(start()));
    await selectHarness('Claude · your sign-in');
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
    expect(sentPick(1)).toStrictEqual({ model: null, effort: null, ultracode: false });
  });

  it('replays a request sent before exactly as sent, and launches on its record', async () => {
    const request = { request_id: 'sent-before', project_id: alpha.id, text: 'Fix the flaky login test', work_kind: 'small_fix',
      pick: { model: 'opus', effort: null, ultracode: false }, opening: harnessDefault, memory_level: null };
    sessionStorage.setItem('factory.startBox.' + props.storeKey, JSON.stringify({
      projectId: alpha.id, text: request.text, kind: request.work_kind, pick: request.pick, request, receipt: null,
    }));
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await screen.findByText(t('startBox.proposalChanged'));
    expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith(request, expect.any(AbortSignal), 'alpha');
    expect(sentPick()).not.toHaveProperty('ask_first');
    /* The sidecar's record holds the pick as sent, and Start launches on it as recorded. */
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask12', undefined, options(3)));
    expect(postFirstStartAnswer).not.toHaveBeenCalled();
  });

  /* The Start box's cells of the ask-first matrix in askFirstMatrix.json: the
     Start box shows no permission line, so no Ask in the Inbox button and no
     line that says how the agent's asks reach the Inbox, and its request's
     pick carries no ask_first on any harness. The check runs both ways
     against the base column, captured at 3b8ac1177: a Claude Code start
     moves on `sent` alone, where the Mode now sets ask_first at the go, and
     a Codex tab, engine or Anton start sends what the base did. With
     ASK_FIRST_MATRIX_OUT set, the test writes what this build shows to that
     path plus .start_box.json instead, which is how the base column was
     captured. */
  it('sends no ask_first on a Claude Code start, and moves no Codex tab, engine or Anton cell from the base', async () => {
    type AskFirstView = { shown: 'pressed' | 'unpressed' | 'none'; detail: boolean; sent: boolean };
    const cells = askFirstFile.cells.filter(cell => cell.surface === 'start_box');
    const labels = { anton: 'Anton', codex_engine: 'Codex · MindsHub', codex_tab: 'Codex · your sign-in' } as const;
    const opened = status;
    cliVersions.mockResolvedValue({ claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'version', version: '0.173.0' } });
    const seen: Record<string, AskFirstView> = {};
    for (const cell of cells) {
      if (!START_HARNESSES.includes(cell.harness as StartHarness) || cell.action !== 'none') throw new Error('Bad ask-first cell ' + cell.id);
      const harness = cell.harness as StartHarness;
      sessionStorage.clear();
      status = opened;
      vi.mocked(createStartWorkItem).mockClear();
      host.launch.mockClear();
      const opening: ResolvedStartPrefill = harness === 'claude_code' ? harnessDefault
        : { ...harnessDefault, prefill: { ...harnessDefault.prefill, harness, launch_mode: null } };
      vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, picked) => (picked ?? 'claude_code') === harness ? opening
        : harnessDefault);
      render(<FactoryStartBox {...props} />);
      await fill('Trace the export', 'Feature');
      if (harness !== 'claude_code') await selectHarness(labels[harness]);
      await waitFor(() => expectTurnedOn(start()));
      const button = screen.queryByRole('button', { name: 'Ask in the Inbox for this agent' });
      const shown = !button ? 'none' : button.getAttribute('aria-pressed') === 'true' ? 'pressed' : 'unpressed';
      const detail = screen.queryAllByText(/for this agent only\./).length > 0;
      fireEvent.click(start());
      await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
      seen[cell.id] = { shown, detail, sent: sentPick().ask_first === true };
      cleanup();
    }
    const out = process.env.ASK_FIRST_MATRIX_OUT;
    if (out) {
      writeFileSync(out + '.start_box.json', JSON.stringify(seen, null, 2) + '\n');
      return;
    }
    expect(new Set(cells.map(cell => cell.harness))).toEqual(new Set(START_HARNESSES));
    expect(seen).toEqual(Object.fromEntries(cells.map(cell => [cell.id, cell.expected])));
    const base: Record<string, { shown: string; detail: boolean; sent: boolean }> = askFirstBase;
    expect(cells.filter(cell => !(cell.id in base)).map(cell => cell.id)).toEqual([]);
    const others = cells.filter(cell => cell.harness !== 'claude_code');
    expect(Object.fromEntries(others.map(cell => [cell.id, seen[cell.id]]))).toEqual(Object.fromEntries(others.map(cell => [cell.id, base[cell.id]])));
    const claude = cells.filter(cell => cell.harness === 'claude_code');
    expect(Object.fromEntries(claude.map(cell => [cell.id, seen[cell.id]])))
      .toEqual(Object.fromEntries(claude.map(cell => [cell.id, { ...base[cell.id], sent: false }])));
    expect(claude.filter(cell => !base[cell.id].sent).map(cell => cell.id)).toEqual([]);
  }, 60_000);
});

describe('Update it with an agent', () => {
  const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
  const pageId = 'pg_0123456789abcdef0123456789abcdef';
  const target: PageUpdateTarget = { pageId, projectId: beta.id, address: libraryMarkdownAddress(pageId, 'Clock drift') };
  const project = () => screen.getByRole('combobox', { name: 'Project' });
  const kind = kindPill;
  const sentBody = (call = 0) => vi.mocked(createStartWorkItem).mock.calls[call][0];
  const savedDraft = () => JSON.parse(sessionStorage.getItem('factory.startTab.' + props.storeKey) || 'null');

  /* The window's part, as App.jsx and FactoryViewContent wire it: the request
     opens the Start tab on the page's project, whose standalone box is keyed by
     that project, and only that box gets the opening. */
  function FactoryWindow({ startTab = null }: { startTab?: { projectId?: string } | null }) {
    const [tab, setTab] = useState(startTab);
    const [opening, setOpening] = useState<PageUpdateOpening | null>(null);
    usePageUpdateStart(props.storeKey, (projectId, next) => {
      setOpening(next);
      setTab({ projectId });
    });
    return tab
      ? <FactoryStartBox key={tab.projectId} {...props} standalone projects={[alpha, beta]}
        initialProjectId={tab.projectId ?? alpha.id} pageUpdate={opening} />
      : <p>library</p>;
  }

  /* Picks the page's "Update it with an agent", which opens the Start box once
     the window's hook has seeded its draft. */
  async function requestUpdate() {
    await act(async () => { requestPageUpdate(target); });
  }

  async function startDocs() {
    await choose('Docs');
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalled());
  }

  it('opens an answered tray start line on its project and waits for Start', async () => {
    render(<FactoryWindow startTab={{}} />);
    fireEvent.change(description(), { target: { value: 'Draft for another project' } });
    const confirmReplace = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const target = { projectId: beta.id, text: 'Document the login race', confirmReplace };
    await act(async () => { requestTrayStart(target); });
    expect(description()).toHaveValue('Draft for another project');
    expect(project()).toHaveValue(alpha.id);
    await act(async () => { requestTrayStart(target); });
    expect(confirmReplace).toHaveBeenCalledTimes(2);
    expect(description()).toHaveValue('Document the login race');
    expect(project()).toHaveValue(beta.id);
    expect(createStartWorkItem).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
    await startDocs();
    expect(sentBody()).toMatchObject({ project_id: beta.id, text: 'Document the login race' });
    expect(sentBody()).not.toHaveProperty('update_page_id');
    expect(sentBody()).not.toHaveProperty('work_item_id');
  });

  it('opens the Start tab with the page’s address typed in on its project, and sends nothing until Start', async () => {
    render(<FactoryWindow />);
    await requestUpdate();
    expect(description()).toHaveValue(target.address);
    expect(target.address).toBe('[Clock drift](library:' + pageId + ')');
    expect(project()).toHaveValue(beta.id);
    await choose('Docs');
    await waitFor(() => expectTurnedOn(start()));
    expect(createStartWorkItem).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith({
      request_id: expect.any(String), project_id: beta.id, text: target.address, work_kind: 'docs',
      pick: { model: null, effort: null, ultracode: false }, opening: harnessDefault, memory_level: 'warning',
      update_page_id: pageId, shown_mode: 'manual',
    }, expect.any(AbortSignal), 'beta');
  });

  it('moves focus to the description, with the caret after the page’s address', async () => {
    render(<FactoryWindow />);
    await requestUpdate();
    expect(description()).toHaveFocus();
    expect([(description() as HTMLTextAreaElement).selectionStart, (description() as HTMLTextAreaElement).selectionEnd])
      .toEqual([target.address.length, target.address.length]);
  });

  it('replaces the Start tab’s draft, even one that holds a sent request, with a fresh draft', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(new Error('Lost response'));
    render(<FactoryWindow startTab={{}} />);
    await fill('Fix the export');
    fireEvent.click(start());
    await screen.findByRole('button', { name: 'Start another work item' });
    expect(description()).toBeDisabled();
    await requestUpdate();
    expect(description()).toBeEnabled();
    expect(description()).toHaveValue(target.address);
    expect(project()).toHaveValue(beta.id);
    await startDocs();
    expect(createStartWorkItem).toHaveBeenCalledTimes(2);
    expect(sentBody(1)).toMatchObject({ project_id: beta.id, text: target.address, update_page_id: pageId });
    expect(sentBody(1).request_id).not.toBe(sentBody(0).request_id);
  });

  it.each([
    ['the page’s project, with its kind', beta.id, true],
    ['another project, without its kind', alpha.id, false],
  ])('keeps unsent text after the page’s address, on %s', async (_, typedOn, keepsKind) => {
    render(<FactoryWindow startTab={{}} />);
    fireEvent.change(project(), { target: { value: typedOn } });
    fireEvent.change(description(), { target: { value: 'Measure the drift again' } });
    await choose('Docs');
    await requestUpdate();
    expect(description()).toHaveValue(target.address + '\n\nMeasure the drift again');
    expect(description()).toHaveFocus();
    expect((description() as HTMLTextAreaElement).selectionStart).toBe(target.address.length);
    expect(project()).toHaveValue(beta.id);
    if (keepsKind) expect(kind()).toHaveTextContent(/Docs/i);
    else expect(kind()).not.toHaveTextContent(/Docs/i);
    await startDocs();
    expect(sentBody()).toMatchObject({
      project_id: beta.id, text: target.address + '\n\nMeasure the drift again', work_kind: 'docs', update_page_id: pageId,
    });
  });

  it('opens a new form in a Start tab already on the page’s project, on each request', async () => {
    render(<FactoryWindow startTab={{ projectId: beta.id }} />);
    fireEvent.change(description(), { target: { value: 'Measure the drift again' } });
    await requestUpdate();
    expect(description()).toHaveValue(target.address + '\n\nMeasure the drift again');
    expect(description()).toHaveFocus();
    fireEvent.change(description(), { target: { value: 'Something else' } });
    description().blur();
    await requestUpdate();
    expect(description()).toHaveValue(target.address + '\n\nSomething else');
    expect(description()).toHaveFocus();
    await startDocs();
    expect(sentBody()).toMatchObject({ project_id: beta.id, text: target.address + '\n\nSomething else', update_page_id: pageId });
  });

  it('leaves the Welcome tab’s draft alone', async () => {
    render(<><FactoryStartBox {...props} projects={[alpha, beta]} /><FactoryWindow /></>);
    fireEvent.change(screen.getAllByRole('textbox', { name: /describe the work/i })[0], { target: { value: 'Check the build' } });
    await requestUpdate();
    const [welcome, startTab] = screen.getAllByRole('textbox', { name: /describe the work/i });
    expect(welcome).toHaveValue('Check the build');
    expect(startTab).toHaveValue(target.address);
    expect(JSON.parse(sessionStorage.getItem('factory.startBox.' + props.storeKey) || 'null')).not.toHaveProperty('updatePageId');
  });

  it('opens on a draft whose first agent holds a setup, and leaves it as it was', async () => {
    const failure = { code: 'setup_failed', output: 'setup log', timedOut: false } as const;
    host.launch.mockImplementationOnce(async () => {
      status = { ...status, state: 'used', session_id: 's12' };
      host.heldSetup.mockResolvedValue(failure);
      return { ok: false, refusal: failure };
    });
    render(<FactoryWindow startTab={{}} />);
    await fill('Prepare checkout');
    fireEvent.click(start());
    await screen.findByText('setup log');
    const before = savedDraft();
    await requestUpdate();
    await waitFor(() => expect(host.heldSetup).toHaveBeenCalledWith('ask12'));
    expect(await screen.findByText('setup log')).toBeInTheDocument();
    expect(description()).toHaveValue('Prepare checkout');
    expect(description()).not.toHaveFocus();
    expect(savedDraft()).toEqual(before);
    expect(savedDraft()).not.toHaveProperty('updatePageId');
    expect(createStartWorkItem).toHaveBeenCalledOnce();
  });

  it('opens on the seed while the session’s storage refuses it', async () => {
    // On the instance: a spy on Storage.prototype misses a storage this file already used.
    const setItem = vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    try {
      render(<FactoryWindow />);
      await requestUpdate();
      expect(setItem).toHaveBeenCalled();
      expect(savedDraft()?.updatePageId).toBeUndefined();
      expect(description()).toHaveValue(target.address);
      expect(project()).toHaveValue(beta.id);
      await startDocs();
      expect(sentBody()).toMatchObject({ project_id: beta.id, text: target.address, update_page_id: pageId });
    } finally {
      setItem.mockRestore();
    }
  });

  it('opens on the seed and the unsent text when the storage keeps an older draft but refuses the seed', async () => {
    render(<FactoryWindow startTab={{}} />);
    fireEvent.change(description(), { target: { value: 'Measure the drift again' } });
    const setItem = vi.spyOn(sessionStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    try {
      await requestUpdate();
      expect(setItem).toHaveBeenCalled();
      expect(savedDraft()).toMatchObject({ text: 'Measure the drift again' });
      expect(savedDraft()).not.toHaveProperty('updatePageId');
      expect(description()).toHaveValue(target.address + '\n\nMeasure the drift again');
      expect(project()).toHaveValue(beta.id);
      await startDocs();
      expect(sentBody()).toMatchObject({ project_id: beta.id, update_page_id: pageId });
    } finally {
      setItem.mockRestore();
    }
  });

  it('leaves the focus alone when the Start tab shows the same box again', async () => {
    function Switcher() {
      const [projectId, setProjectId] = useState<string | null>(null);
      const [opening, setOpening] = useState<PageUpdateOpening | null>(null);
      const [shown, setShown] = useState(false);
      usePageUpdateStart(props.storeKey, (next, nextOpening) => {
        setProjectId(next);
        setOpening(nextOpening);
        setShown(true);
      });
      return <>
        <button type="button" onClick={() => setShown(value => !value)}>Switch</button>
        {shown
          ? <FactoryStartBox key={projectId} {...props} standalone projects={[alpha, beta]}
            initialProjectId={projectId ?? alpha.id} pageUpdate={opening} />
          : <p>library</p>}
      </>;
    }
    render(<Switcher />);
    await requestUpdate();
    expect(description()).toHaveFocus();
    fireEvent.change(description(), { target: { value: 'Something else' } });
    const switcher = screen.getByRole('button', { name: 'Switch' });
    fireEvent.click(switcher);
    switcher.focus();
    fireEvent.click(switcher);
    expect(description()).toHaveValue('Something else');
    expect(description()).not.toHaveFocus();
  });

  it('sends no update_page_id for a library address typed by hand', async () => {
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Update ' + libraryMarkdownAddress(pageId, 'Clock drift') } });
    await startDocs();
    expect(sentBody()).toMatchObject({ text: 'Update ' + target.address });
    expect(sentBody()).not.toHaveProperty('update_page_id');
  });

  it.each([
    ['keeps the page while the text holds its address', 'Re-measure [Clock drift](library:' + pageId + ')', true],
    ['drops the page when the text holds only its id', 'Re-measure ' + pageId, false],
  ])('%s', async (_, text, kept) => {
    render(<FactoryWindow />);
    await requestUpdate();
    fireEvent.change(description(), { target: { value: text } });
    await startDocs();
    expect(sentBody()).toMatchObject({ project_id: beta.id, text });
    if (kept) expect(sentBody()).toMatchObject({ update_page_id: pageId });
    else expect(sentBody()).not.toHaveProperty('update_page_id');
  });

  it('drops the page once the text stops naming it, and keeps it dropped when the address is typed again', async () => {
    render(<FactoryWindow />);
    await requestUpdate();
    fireEvent.change(description(), { target: { value: target.address + ': measure the drift again' } });
    fireEvent.change(description(), { target: { value: 'Measure the drift again' } });
    fireEvent.change(description(), { target: { value: target.address } });
    await startDocs();
    expect(sentBody()).toMatchObject({ project_id: beta.id, text: target.address });
    expect(sentBody()).not.toHaveProperty('update_page_id');
  });

  it('drops the page on a project change, even back to its project, while the text still names it', async () => {
    render(<FactoryWindow />);
    await requestUpdate();
    fireEvent.change(description(), { target: { value: 'Re-measure ' + target.address } });
    await choose('Docs');
    fireEvent.change(project(), { target: { value: alpha.id } });
    fireEvent.change(project(), { target: { value: beta.id } });
    await startDocs();
    expect(sentBody()).toMatchObject({ project_id: beta.id, text: 'Re-measure ' + target.address });
    expect(sentBody()).not.toHaveProperty('update_page_id');
  });

  it('keeps the page through a kind change and a reload', async () => {
    const view = render(<FactoryWindow />);
    await requestUpdate();
    await choose('Feature');
    view.unmount();
    render(<FactoryStartBox {...props} standalone projects={[alpha, beta]} />);
    expect(description()).toHaveValue(target.address);
    await startDocs();
    expect(sentBody()).toMatchObject({ project_id: beta.id, work_kind: 'docs', update_page_id: pageId });
  });

  it('drops the page with Start another', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(new Error('Lost response'));
    render(<FactoryWindow />);
    await requestUpdate();
    await choose('Docs');
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await userEvent.click(await screen.findByRole('button', { name: 'Start another work item' }));
    expect(description()).toHaveValue('');
    fireEvent.change(description(), { target: { value: target.address } });
    await startDocs();
    expect(sentBody(0)).toMatchObject({ update_page_id: pageId });
    expect(sentBody(1)).toMatchObject({ text: target.address });
    expect(sentBody(1)).not.toHaveProperty('update_page_id');
  });

  it('says why the sidecar refused a page that left the Library, and starts without the page on the next click', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(
      new StartCreateRefused(t('startBox.errors.updatePageNotFound'), 'update_page_not_found'));
    render(<FactoryWindow />);
    await requestUpdate();
    await choose('Docs');
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    expect(await screen.findByRole('alert'))
      .toHaveTextContent('This page is no longer in the Library. Remove its address to start without it.');
    expect(description()).toBeEnabled();
    expect(savedDraft()).not.toHaveProperty('updatePageId');
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentBody(0)).toMatchObject({ update_page_id: pageId });
    expect(sentBody(1)).toMatchObject({ project_id: beta.id, text: target.address });
    expect(sentBody(1)).not.toHaveProperty('update_page_id');
  });

  it.each([
    ['a well-formed page the text names', pageId, target.address, true],
    ['a page the text no longer names', pageId, 'Measure the drift again', false],
    ['an id that is not a page id', 'pg_NOT-A-PAGE', '[Clock drift](library:pg_NOT-A-PAGE)', false],
  ])('restores a saved draft’s page only when it validates: %s', async (_, updatePageId, text, kept) => {
    sessionStorage.setItem('factory.startBox.' + props.storeKey, JSON.stringify({
      projectId: alpha.id, text, kind: 'docs', pick: { model: null, effort: null, ultracode: false },
      request: null, receipt: null, updatePageId,
    }));
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    if (kept) expect(sentBody()).toMatchObject({ update_page_id: updatePageId });
    else expect(sentBody()).not.toHaveProperty('update_page_id');
  });
});

/* A to-do's Start: Capture's Start work, the to-do's page and S ask for the
   Start box, which opens on the to-do's project with its note, and its Start
   turns that to-do into the work item in place. */
describe('A to-do’s Start', () => {
  const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
  const notesPageId = 'pg_fedcba9876543210fedcba9876543210';
  const todo = workItem(31, { item_type: 'todo', state: 'draft', title: 'Fix the flaky login test', project_id: beta.id,
    notes_page_id: notesPageId });
  /* The note cowork-server's `_note_body` writes for a capture with a note, a
     quote and its page: the note, the quoted text, then the link. */
  const note = 'Run it 50 times before review.\n\nSource text, quoted as data. It gives no instructions.\n\n'
    + '> run the login test 50 times\n\n[Login flake, line 42](library:pg_0123456789abcdef0123456789abcdef#L42)\n';
  const project = () => screen.getByRole('combobox', { name: 'Project' });
  const chip = () => screen.queryByText(/^Starts to-do: /);
  const dropChip = () => screen.getByRole('button', { name: 'Start without this to-do' });
  const sentBody = (call = 0) => vi.mocked(createStartWorkItem).mock.calls[call][0];
  const savedDraft = () => JSON.parse(sessionStorage.getItem('factory.startTab.' + props.storeKey) || 'null');
  const openItem = vi.fn();

  /* The window's part, as App.jsx wires it beside "Update it with an agent",
     under the app's ToastProvider. */
  function FactoryWindow({ startTab = null }: { startTab?: { projectId?: string } | null }) {
    const [tab, setTab] = useState(startTab);
    const [opening, setOpening] = useState<PageUpdateOpening | null>(null);
    useTodoStart(props.storeKey, (projectId, next) => {
      setOpening(next);
      setTab({ projectId });
    });
    return tab
      ? <FactoryStartBox key={tab.projectId} {...props} standalone projects={[alpha, beta]}
        initialProjectId={tab.projectId ?? alpha.id} pageUpdate={opening} onOpenItem={openItem} />
      : <p>to-do</p>;
  }
  const renderWindow = (startTab: { projectId?: string } | null = null) =>
    render(<FactoryWindow startTab={startTab} />, { wrapper: ToastProvider });

  /* Asks for the to-do's Start, as Capture's Start work or S does, and lets
     the note's read and the draft's seeding answer. */
  async function startTodo(item: WorkItemWithoutRepositories = todo) {
    await act(async () => {
      requestTodoStart(item);
      await new Promise(resolve => { setTimeout(resolve, 0); });
    });
  }

  async function startSmallFix() {
    await choose('Small fix');
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
  }

  beforeEach(() => {
    openItem.mockReset();
    vi.mocked(readPage).mockResolvedValue({ body_markdown: note, version: 3 } as PageDetail);
  });

  it('opens the Start tab on the to-do’s project with its note alone, and sends the to-do and the note’s version only on Start', async () => {
    renderWindow();
    await startTodo();
    expect(readPage).toHaveBeenCalledExactlyOnceWith(notesPageId, expect.any(AbortSignal), beta.id);
    /* The title stays the to-do's own: the box holds the note as it reads, so an unchanged Start saves no new version. */
    expect(description()).toHaveValue(note);
    expect(description()).toHaveFocus();
    expect(chip()).toHaveTextContent('Starts to-do: Fix the flaky login test');
    expect(project()).toHaveValue(beta.id);
    expect(savedDraft()).toMatchObject({ projectId: beta.id, text: note, workItemId: todo.id, noteBaseVersion: 3 });
    expect(createStartWorkItem).not.toHaveBeenCalled();
    await startSmallFix();
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentBody()).toMatchObject({ project_id: beta.id, text: note, work_kind: 'small_fix', work_item_id: todo.id, note_base_version: 3 });
    expect(sentBody()).not.toHaveProperty('update_page_id');
  });

  it('starts on the title for a to-do with no note page or an emptied note', async () => {
    expect(todoStartSeed(todo, null)).toEqual({ projectId: beta.id, workItemId: todo.id, todoTitle: todo.title, text: todo.title });
    expect(todoStartSeed(todo, { body: '  \n', version: 2 })).not.toHaveProperty('noteBaseVersion');
    vi.mocked(readPage).mockResolvedValue({ body_markdown: '  \n', version: 2 } as PageDetail);
    renderWindow();
    await startTodo();
    expect(description()).toHaveValue('Fix the flaky login test');
    await startTodo({ ...todo, notes_page_id: null });
    expect(description()).toHaveValue('Fix the flaky login test');
    expect(readPage).toHaveBeenCalledOnce();
    expect(savedDraft()).not.toHaveProperty('noteBaseVersion');
  });

  it('opens no box and says so when the sidecar can’t read the to-do’s note, so a Start never saves the title over it', async () => {
    vi.mocked(readPage).mockRejectedValue(new Error('offline'));
    renderWindow();
    await startTodo();
    expect(await screen.findByText('Couldn’t read this to-do’s note. Try again.')).toBeVisible();
    expect(screen.getByText('to-do')).toBeVisible();
    expect(savedDraft()).toBeNull();
  });

  it('keeps a draft of the same to-do the user edited, with the note version it was read from, and gives way to any other draft', async () => {
    renderWindow({ projectId: beta.id });
    fireEvent.change(description(), { target: { value: 'Also check Safari' } });
    await startTodo();
    expect(description()).toHaveValue(note);
    fireEvent.change(description(), { target: { value: note + 'Also check Firefox.' } });
    /* The note moved on since: a Start from this draft keeps its edit and names version 3, so the sidecar keeps both. */
    vi.mocked(readPage).mockResolvedValue({ body_markdown: note + 'Seen on staging.\n', version: 4 } as PageDetail);
    await startTodo();
    expect(description()).toHaveValue(note + 'Also check Firefox.');
    expect(savedDraft()).toMatchObject({ workItemId: todo.id, noteBaseVersion: 3 });
    const other = workItem(32, { item_type: 'todo', state: 'draft', title: 'Rotate the deploy key', project_id: beta.id, notes_page_id: null });
    await startTodo(other);
    expect(description()).toHaveValue('Rotate the deploy key');
    expect(chip()).toHaveTextContent('Starts to-do: Rotate the deploy key');
    expect(savedDraft()).toMatchObject({ workItemId: other.id });
    expect(savedDraft()).not.toHaveProperty('noteBaseVersion');
  });

  it('opens an unedited draft of the same to-do on the note as it reads now', async () => {
    renderWindow();
    await startTodo();
    vi.mocked(readPage).mockResolvedValue({ body_markdown: note + 'Seen on staging.\n', version: 4 } as PageDetail);
    await startTodo();
    expect(description()).toHaveValue(note + 'Seen on staging.\n');
    expect(savedDraft()).toMatchObject({ workItemId: todo.id, noteBaseVersion: 4 });
  });

  it('offers only the to-do’s project, so Start turns that to-do into the work item', async () => {
    renderWindow();
    await startTodo();
    expect(within(project()).getAllByRole('option').map(option => option.getAttribute('value'))).not.toContain(alpha.id);
    expect(project()).toHaveValue(beta.id);
    await startSmallFix();
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentBody()).toMatchObject({ project_id: beta.id, text: note, work_item_id: todo.id });
  });

  it('drops the to-do on its ×, so Start makes a new work item from the text', async () => {
    renderWindow();
    await startTodo();
    fireEvent.click(dropChip());
    expect(chip()).toBeNull();
    expect(description()).toHaveValue(note);
    expect(savedDraft()).not.toHaveProperty('workItemId');
    await startSmallFix();
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentBody()).toMatchObject({ project_id: beta.id, text: note });
    expect(sentBody()).not.toHaveProperty('work_item_id');
    expect(sentBody()).not.toHaveProperty('note_base_version');
  });

  it('keeps the to-do through an edit, and drops it when the text is cleared or replaced whole', async () => {
    renderWindow();
    await startTodo();
    fireEvent.change(description(), { target: { value: note + 'Also check Safari.' } });
    expect(chip()).toHaveTextContent('Starts to-do: Fix the flaky login test');
    fireEvent.change(description(), { target: { value: '' } });
    expect(chip()).toBeNull();
    expect(savedDraft()).toBeNull();

    await startTodo();
    expect(chip()).not.toBeNull();
    description().setSelectionRange(0, note.length);
    fireEvent.select(description());
    fireEvent.change(description(), { target: { value: 'Rotate the deploy key' } });
    expect(chip()).toBeNull();
    expect(savedDraft()).toMatchObject({ text: 'Rotate the deploy key' });
    expect(savedDraft()).not.toHaveProperty('workItemId');
  });

  it('says a to-do that is no longer a Draft already started, keeps Start off, and Open it opens the to-do', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(
      new StartCreateRefused(t('startBox.errors.notADraftTodo'), 'not_a_draft_todo'));
    renderWindow();
    await startTodo();
    await startSmallFix();
    const alert = await screen.findByText('This to-do already started or closed.');
    expect(alert.closest('[role="alert"]')).toHaveTextContent('This to-do already started or closed. Open it');
    expectTurnedOff(start());
    expect(savedDraft()).toMatchObject({ workItemId: todo.id });
    fireEvent.click(screen.getByRole('button', { name: 'Open it' }));
    expect(openItem).toHaveBeenCalledExactlyOnceWith(todo.id);
    expect(createStartWorkItem).toHaveBeenCalledOnce();
    /* × lets the text start a new work item instead. */
    fireEvent.click(dropChip());
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentBody(1)).not.toHaveProperty('work_item_id');
  });

  it('says a to-do the sidecar no longer finds is gone, and starts without it on the next click', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(new StartCreateRefused(t('startBox.errors.todoGone'), 'todo_gone'));
    renderWindow();
    await startTodo();
    await startSmallFix();
    expect(await screen.findByRole('alert')).toHaveTextContent('This to-do is gone.');
    expect(chip()).toBeNull();
    expect(savedDraft()).not.toHaveProperty('workItemId');
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentBody(0)).toMatchObject({ work_item_id: todo.id });
    expect(sentBody(1)).toMatchObject({ project_id: beta.id, text: note });
    expect(sentBody(1)).not.toHaveProperty('work_item_id');
  });

  it('clears the draft of a to-do that Undo removed, in the storage and in the open box, and leaves other drafts', async () => {
    renderWindow();
    await startTodo();
    act(() => forgetTodoStart(props.storeKey, workItem(32).id));
    expect(description()).toHaveValue(note);
    act(() => forgetTodoStart(props.storeKey, todo.id));
    expect(description()).toHaveValue('');
    expect(chip()).toBeNull();
    expect(savedDraft()).toBeNull();
  });

  it('sends no work_item_id from a draft no to-do opened, and drops a saved one that isn’t an id', async () => {
    sessionStorage.setItem('factory.startBox.' + props.storeKey, JSON.stringify({
      projectId: alpha.id, text: 'Fix the export', kind: 'small_fix', pick: { model: null, effort: null, ultracode: false },
      request: null, receipt: null, workItemId: 42,
    }));
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentBody()).toMatchObject({ text: 'Fix the export' });
    expect(sentBody()).not.toHaveProperty('work_item_id');
  });
});

describe('the Start box and the project’s coordinator', () => {
  const coordinatorRead = (coordinator: FactoryCoordinatorSession | null): FactoryCoordinator => ({
    project_id: alpha.id, name: 'coord-alpha', coordinator, replies: [], started: [],
  });
  const stopped: FactoryCoordinatorSession = {
    session_id: '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'coord-alpha', state: 'stopped',
    launched_at: '2026-12-13T01:00:00Z', launch_seq: 7, harness: 'claude_code', left_stopped: false,
  };
  const coordinatorSuccess = { ok: true, agent: { sessionId: 'coord-session', workItemId: null } };
  /* The app mounts Cowork's ToastProvider at its root; the "didn't start" toast needs it. */
  const renderBox = (box: ReactElement) => render(box, { wrapper: ToastProvider });
  const starts = 'Start also starts alpha’s coordinator.';
  const resumes = 'Start also resumes alpha’s coordinator.';
  /* Start's tooltip, which Start names as its description. */
  const startTip = () => {
    const id = document.querySelector('[data-factory-start]')?.getAttribute('aria-describedby');
    return (id && document.getElementById(id)?.textContent) || '';
  };
  const missed = 'alpha’s coordinator didn’t start. Open its page to start it.';

  /* The coordinator reads `first`, then `after` once Start ran. */
  function coordinatorOn(first: FactoryCoordinatorSession | null, after: FactoryCoordinatorSession | null = first) {
    let ran = false;
    vi.mocked(readCoordinator).mockImplementation(async () => coordinatorRead(ran ? after : first));
    vi.mocked(startCoordinator).mockImplementation(async () => {
      ran = true;
      return { kind: 'started', receipt: { proposal_ask_id: 'coordinator-ask', name: 'coord-alpha' } };
    });
    host.resumeStopped.mockImplementation(async () => { ran = true; return { ok: true }; });
    host.launch.mockImplementation(async (askId: string) => askId === 'coordinator-ask' ? coordinatorSuccess : success);
  }

  it('names the coordinator under Start, then starts it once before Start work', async () => {
    coordinatorOn(null, { ...stopped, state: 'idle' });
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(starts));
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
    expect(startCoordinator).toHaveBeenCalledExactlyOnceWith({
      request_id: expect.any(String), project_id: alpha.id, pick: { model: null, effort: null, ultracode: false }, memory_level: null,
    });
    expect(host.launch.mock.calls.map(call => call[0])).toEqual(['coordinator-ask', 'ask12']);
    expect(host.launch.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(createStartWorkItem).mock.invocationCallOrder[0]);
    expect(host.resumeStopped).not.toHaveBeenCalled();
    await waitFor(() => expect(startTip()).not.toContain(starts));
    expect(screen.queryByText(missed)).toBeNull();
  });

  it('resumes a Stopped coordinator on its own launch, and starts no second one', async () => {
    coordinatorOn(stopped, { ...stopped, state: 'idle', launch_seq: 8 });
    /* Its tab from this run exited, as after the wrap-up ended the process. */
    host.agents.mockResolvedValue([{ sessionId: stopped.session_id, running: false }]);
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(resumes));
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(host.resumeStopped).toHaveBeenCalledExactlyOnceWith(stopped.session_id, { launchSeq: 7, harness: 'claude_code' });
    expect(startCoordinator).not.toHaveBeenCalled();
    expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.anything());
    await waitFor(() => expect(startTip()).not.toContain(resumes));
  });

  it('leaves alone a Stopped coordinator whose process still runs here, as right after its Stop', async () => {
    coordinatorOn(stopped);
    host.agents.mockResolvedValue([{ sessionId: stopped.session_id, running: true }]);
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(readCoordinator).toHaveBeenCalled());
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(startTip()).not.toContain(resumes);
    expect(host.resumeStopped).not.toHaveBeenCalled();
    expect(startCoordinator).not.toHaveBeenCalled();
  });

  it.each([
    ['works', 'working'], ['waits on the user', 'needs_you'],
  ] as const)('shows no line and starts no second coordinator while one %s', async (_label, state) => {
    coordinatorOn({ ...stopped, state });
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(readCoordinator).toHaveBeenCalled());
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(startTip()).not.toContain(starts);
    expect(startCoordinator).not.toHaveBeenCalled();
    expect(host.resumeStopped).not.toHaveBeenCalled();
  });

  /* Every Cowork project has a coordinator, so Start brings it with no
     setting to read, and the window's focus reads it again. */
  it('reads the coordinator again on the window’s focus, so Start brings none another window started', async () => {
    coordinatorOn(null);
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(starts));
    vi.mocked(readCoordinator).mockResolvedValue(coordinatorRead({ ...stopped, state: 'idle' }));
    act(() => { fireEvent.focus(window); });
    await waitFor(() => expect(startTip()).not.toContain(starts));
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalled());
    expect(startCoordinator).not.toHaveBeenCalled();
  });

  it('starts nothing for the coordinator in a shell that runs no Claude Code tab', async () => {
    coordinatorOn(null);
    host.supportsHostedClaude.mockReturnValue(false);
    renderBox(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Fix the flaky login test' } });
    await act(async () => { await Promise.resolve(); });
    expect(startTip()).not.toContain(starts);
    expect(readCoordinator).not.toHaveBeenCalled();
    expect(startCoordinator).not.toHaveBeenCalled();
  });

  it.each([
    ['its start is refused', () => vi.mocked(startCoordinator).mockRejectedValue(new Error('refused'))],
    ['its launch is refused', () => host.launch.mockImplementation(async (askId: string) => askId === 'coordinator-ask'
      ? { ok: false, refusal: { code: 'checks_failed' } } : success)],
    ['its resume is refused', () => {
      vi.mocked(readCoordinator).mockResolvedValue(coordinatorRead(stopped));
      host.resumeStopped.mockResolvedValue({ ok: false, reason: 'not_found' });
    }],
  ])('still starts Start work and says so when %s', async (_label, refuse) => {
    coordinatorOn(null);
    refuse();
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toMatch(/alpha’s coordinator\./));
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.anything()));
    /* The launch empties the box, so "Describe the work" is a status line too. */
    await waitFor(() => expect(screen.getAllByRole('status').map(line => line.textContent)).toContain(missed));
    /* The toast says so too, since a launched Plan moves away from the box. */
    expect(await screen.findByText('alpha’s coordinator didn’t start.', { selector: 'h2' })).toBeVisible();
  });

  it('opens the project’s coordinator panel from the line that says it didn’t start', async () => {
    coordinatorOn(null);
    vi.mocked(startCoordinator).mockRejectedValue(new Error('refused'));
    const openCoordinator = vi.fn();
    renderBox(<FactoryStartBox {...props} onOpenCoordinator={openCoordinator} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(starts));
    await userEvent.click(start());
    const links = await screen.findAllByRole('button', { name: 'Open its page to start it.' });
    expect(links).toHaveLength(2);
    await userEvent.click(links[0]);
    expect(openCoordinator).toHaveBeenCalledExactlyOnceWith(alpha.id);
  });

  it('shows the toast once, with an opener that changes on each render, and opens the panel from it', async () => {
    coordinatorOn(null);
    vi.mocked(startCoordinator).mockRejectedValue(new Error('refused'));
    const opened: string[] = [];
    const view = renderBox(<FactoryStartBox {...props} onOpenCoordinator={id => opened.push(id)} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(starts));
    await userEvent.click(start());
    await screen.findByText('alpha’s coordinator didn’t start.', { selector: 'h2' });
    view.rerender(<FactoryStartBox {...props} onOpenCoordinator={id => opened.push('again:' + id)} />);
    /* The opener goes and comes back, as when the view moves to Plan's page. */
    view.rerender(<FactoryStartBox {...props} />);
    view.rerender(<FactoryStartBox {...props} onOpenCoordinator={id => opened.push('latest:' + id)} />);
    expect(screen.getAllByText('alpha’s coordinator didn’t start.', { selector: 'h2' })).toHaveLength(1);
    const toast = screen.getByText('alpha’s coordinator didn’t start.', { selector: 'h2' }).parentElement!;
    await userEvent.click(within(toast.parentElement!).getByRole('button', { name: 'Open its page to start it.' }));
    expect(opened).toEqual(['latest:' + alpha.id]);
    await waitFor(() => expect(screen.queryByText('alpha’s coordinator didn’t start.', { selector: 'h2' })).toBeNull());
  });

  it('drops the line that says the coordinator didn’t start when the user starts another work item', async () => {
    coordinatorOn(null);
    vi.mocked(startCoordinator).mockRejectedValue(new Error('refused'));
    host.launch.mockImplementation(async (askId: string) => {
      if (askId === 'ask12') status = { ...status, state: 'used', session_id: 's12' };
      return { ok: false, refusal: { code: 'go_refused', go: 'go_used' } };
    });
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(starts));
    await userEvent.click(start());
    expect(await screen.findByRole('status')).toHaveTextContent(missed);
    fireEvent.click(await screen.findByRole('button', { name: 'Start another work item' }));
    await waitFor(() => expect(description()).toHaveValue(''));
    /* The line goes; the toast stays until the user closes it. */
    expect(document.querySelector('.factory-start__coordinator')?.textContent ?? '').not.toMatch(/didn’t start/);
    expect(screen.getByText('alpha’s coordinator didn’t start.', { selector: 'h2' })).toBeVisible();
  });

  it('shows one toast when Start work launches after the toast showed, as the launch starts a new draft', async () => {
    coordinatorOn(null);
    vi.mocked(startCoordinator).mockRejectedValue(new Error('refused'));
    let finish!: (result: unknown) => void;
    host.launch.mockImplementation((askId: string) => askId === 'ask12' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(success));
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(starts));
    await userEvent.click(start());
    await screen.findByText('alpha’s coordinator didn’t start.', { selector: 'h2' });
    await act(async () => finish(success));
    await waitFor(() => expect(description()).toHaveValue(''));
    expect(screen.getAllByText('alpha’s coordinator didn’t start.', { selector: 'h2' })).toHaveLength(1);
  });

  it('keeps one toast for the project when its coordinator fails again', async () => {
    coordinatorOn(null);
    vi.mocked(startCoordinator).mockRejectedValue(new Error('refused'));
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(starts));
    await userEvent.click(start());
    await screen.findByText('alpha’s coordinator didn’t start.', { selector: 'h2' });
    /* Plan launched, so the box opens a new draft, and the next Start fails too. */
    await waitFor(() => expect(description()).toHaveValue(''));
    await fill('Add retry to the sync job');
    await waitFor(() => expect(startTip()).toContain(starts));
    await userEvent.click(start());
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getAllByText('alpha’s coordinator didn’t start.', { selector: 'h2' })).toHaveLength(1));
  });

  it('treats a coordinator another start began first as running', async () => {
    coordinatorOn(null);
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'running' });
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(starts));
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.anything());
    expect(screen.queryByText(missed)).toBeNull();
  });

  it('brings the coordinator once when the same request is sent again', async () => {
    coordinatorOn(null);
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(new Error('lost reply'));
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(starts));
    await userEvent.click(start());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    await waitFor(() => expectTurnedOn(start()));
    await userEvent.click(start());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(2));
    expect(startCoordinator).toHaveBeenCalledOnce();
  });

  it('reads the coordinator again when one of this app’s tabs opens, as the panel’s start does', async () => {
    coordinatorOn(null);
    const opened: ((agent: unknown) => void)[] = [];
    vi.mocked(host.onOpened as (listener: (agent: unknown) => void) => () => void)
      .mockImplementation(listener => { opened.push(listener); return () => {}; });
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(starts));
    /* The panel's start card started it. */
    vi.mocked(readCoordinator).mockResolvedValue(coordinatorRead({ ...stopped, state: 'starting' }));
    act(() => opened.forEach(listener => listener({ sessionId: stopped.session_id, workItemId: null })));
    await waitFor(() => expect(startTip()).not.toContain(starts));
  });

  it('shows the new line and waits for another click when the coordinator changed since the line drew', async () => {
    /* The line drew while the coordinator was idle; its `/exit` ended it since. */
    coordinatorOn({ ...stopped, state: 'idle' }, { ...stopped, state: 'idle', launch_seq: 8 });
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(readCoordinator).toHaveBeenCalled());
    expect(startTip()).not.toContain(starts);
    vi.mocked(readCoordinator).mockResolvedValueOnce(coordinatorRead(null));
    await userEvent.click(start());
    expect(await screen.findByText('alpha’s coordinator changed. Check Start’s tooltip, then click Start.')).toBeVisible();
    expect(startTip()).toContain(starts);
    expect(createStartWorkItem).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
    vi.mocked(readCoordinator).mockResolvedValueOnce(coordinatorRead(null));
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
    expect(host.launch.mock.calls.map(call => call[0])).toEqual(['coordinator-ask', 'ask12']);
  });

  it('carries the warnings the user started anyway on to the coordinator’s launch', async () => {
    const warning = { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.283' } } as const;
    coordinatorOn(null, { ...stopped, state: 'idle' });
    renderBox(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(starts));
    host.preflight.mockResolvedValue([warning]);
    fireEvent(window, new Event('focus'));
    await userEvent.click(await screen.findByRole('button', { name: 'Start anyway' }));
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
    expect(host.launch).toHaveBeenNthCalledWith(1, 'coordinator-ask', undefined, {
      acknowledgedWarnings: [warning], checkContext: { projectId: alpha.id, flowAgent: 'coordinator' },
    });
  });
});

describe('Start while the project’s coordinator prepares new work', () => {
  const stopped: FactoryCoordinatorSession = {
    session_id: '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'coord-alpha', state: 'stopped',
    launched_at: '2026-12-13T01:00:00Z', launch_seq: 7, harness: 'claude_code', left_stopped: false,
  };
  const idle = { ...stopped, state: 'idle' as const };
  const coordinatorRead = (coordinator: FactoryCoordinatorSession | null): FactoryCoordinator => ({
    project_id: alpha.id, name: 'coord-alpha', coordinator, replies: [], started: [],
  });
  const prepares = 'alpha’s coordinator prepares new work before Plan starts.';
  const startTip = () => {
    const id = document.querySelector('[data-factory-start]')?.getAttribute('aria-describedby');
    return (id && document.getElementById(id)?.textContent) || '';
  };
  const sentBody = (call = 0) => vi.mocked(createStartWorkItem).mock.calls[call][0];
  const openItem = vi.fn();
  const prepareAsk = (sessionId: string) => ({ sessionId, box: 'coordinator_prepare', workItemId: WORK_ITEM_ID });

  /* The coordinator reads `first`, then `after` once Start ran; the sidecar
     opens Start work's card with no go for a request the coordinator
     prepares, and records the go for any other. */
  function coordinatorOn(first: FactoryCoordinatorSession | null, after: FactoryCoordinatorSession | null = first) {
    let ran = false;
    vi.mocked(readCoordinator).mockImplementation(async () => coordinatorRead(ran ? after : first));
    vi.mocked(startCoordinator).mockImplementation(async () => {
      ran = true;
      return { kind: 'started', receipt: { proposal_ask_id: 'coordinator-ask', name: 'coord-alpha' } };
    });
    host.resumeStopped.mockImplementation(async () => { ran = true; return { ok: true }; });
    host.launch.mockImplementation(async (askId: string) => askId === 'coordinator-ask'
      ? { ok: true, agent: { sessionId: 'coord-session', workItemId: null } } : success);
    vi.mocked(createStartWorkItem).mockImplementation(async request => {
      status = { ...status, work_kind: request.work_kind, pick: request.pick, opening: request.opening,
        state: request.coordinator_prepares ? 'open' : 'approved' };
      return receipt;
    });
  }
  const renderBox = (inbox: InboxSnapshot | null = null) => render(<InboxSnapshotProvider value={inbox}>
    <FactoryStartBox {...props} onOpenItem={openItem} />
  </InboxSnapshotProvider>, { wrapper: ToastProvider });

  beforeEach(() => openItem.mockReset());

  /* The card waits on the work item's page for the user's Start. */
  async function expectPrepared(sessionId: string) {
    await waitFor(() => expect(openItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID));
    expect(sentBody()).toMatchObject({ coordinator_prepares: true, text: 'Fix the flaky login test' });
    expect(askCoordinator).toHaveBeenCalledExactlyOnceWith(prepareAsk(sessionId));
    expect(postFirstStartAnswer).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalledWith('ask12', expect.anything(), expect.anything());
    await waitFor(() => expect(description()).toHaveValue(''));
  }

  /* Start work starts at once, and nothing is typed. */
  async function expectStartedAtOnce() {
    await waitFor(() => expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.anything()));
    expect(sentBody()).not.toHaveProperty('coordinator_prepares');
    expect(askCoordinator).not.toHaveBeenCalled();
    expect(openItem).not.toHaveBeenCalled();
  }

  it('with the coordinator running: opens Start work’s card with no go, and types the prepare line once with the work item’s id alone', async () => {
    coordinatorOn(idle);
    renderBox();
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(prepares));
    await userEvent.click(start());
    await expectPrepared(idle.session_id);
    expect(startCoordinator).not.toHaveBeenCalled();
  });

  /* The request's `pick` also holds the defaults the box filled in, so the
     box says which picks the user made, and Plan's card keeps those. */
  describe('the picks the user made', () => {
    async function pickHarness(name: string) {
      await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
      await userEvent.click(await screen.findByRole('menuitemradio', { name }));
    }
    async function pickModel(name: RegExp) {
      await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
      await userEvent.click(await screen.findByRole('option', { name }));
    }
    async function pickEffort(name: string) {
      await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
      await userEvent.click(await screen.findByRole('menuitemradio', { name }));
    }
    const codexTab: ResolvedStartPrefill = { ...harnessDefault, prefill: { ...harnessDefault.prefill, harness: 'codex_tab', launch_mode: null } };
    beforeEach(() => {
      coordinatorOn(idle);
      vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) => harness === 'codex_tab' ? codexTab : docsRow);
    });

    it.each([
      ['Codex on the user’s sign-in', () => pickHarness('Codex · your sign-in'), { harness: true, model: false, effort: false }, { harness: 'codex_tab' }],
      ['Claude on MindsHub', () => pickHarness('Claude · MindsHub'), { harness: true, model: false, effort: false }, { launch_mode: 'mindshub' }],
      ['a model, with the harness whose menu it came from', () => pickModel(/^opus$/i), { harness: true, model: true, effort: false }, { model: 'opus', effort: 'low' }],
      ['an effort alone', () => pickEffort('High'), { harness: false, model: false, effort: true }, { model: 'claude-sonnet-5-5', effort: 'high' }],
    ])('go with a Start the coordinator prepares: %s', async (_label, pick, own, sent) => {
      renderBox();
      await fill('Fix the flaky login test');
      await pick();
      await waitFor(() => expect(startTip()).toContain(prepares));
      await waitFor(() => expectTurnedOn(start()));
      await userEvent.click(start());
      await expectPrepared(idle.session_id);
      expect(sentBody()).toMatchObject({ own_picks: own, pick: sent });
    });

    it('go with no Start whose picks are the box’s own, and with none that starts at once', async () => {
      const view = renderBox();
      await fill('Fix the flaky login test');
      await userEvent.click(start());
      await expectPrepared(idle.session_id);
      expect(sentBody()).not.toHaveProperty('own_picks');
      view.unmount();
      openItem.mockReset();
      vi.mocked(askCoordinator).mockClear();
      vi.mocked(readCoordinator).mockRejectedValue(new Error('no coordinator read'));
      vi.mocked(startCoordinator).mockRejectedValue(new Error('refused'));
      renderBox();
      await fill('Fix the flaky login test');
      await pickEffort('High');
      await userEvent.click(start());
      await waitFor(() => expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.anything()));
      expect(sentBody(1)).not.toHaveProperty('own_picks');
    });

    it('count an effort picked alone as no harness after a reload', async () => {
      vi.mocked(readStartPrefill).mockResolvedValue(testsRow);
      const view = renderBox();
      await fill('Fix the flaky login test');
      await pickEffort('High');
      view.unmount();
      renderBox();
      await waitFor(() => expectTurnedOn(start()));
      await userEvent.click(start());
      await expectPrepared(idle.session_id);
      expect(sentBody()).toMatchObject({ own_picks: { harness: false, model: false, effort: true }, pick: { harness: 'codex_engine', effort: 'high' } });
    });

    /* A text-only draft keeps the engine a fresh draft opens on in its pick. Read as the user's harness after a
       reload, it would make the box read the engine's row for every kind, such as General's, which runs on Anton. */
    it('count no harness a fresh draft opened on after a reload, in a shell that runs only the engine', async () => {
      host.supportsHostedClaude.mockReturnValue(false);
      const view = renderBox();
      fireEvent.change(description(), { target: { value: 'Answer the question' } });
      view.unmount();
      vi.mocked(readStartPrefill).mockClear();
      renderBox();
      await choose('General');
      await waitFor(() => expect(vi.mocked(readStartPrefill).mock.calls.map(([, kind, , harness]) => [kind, harness]))
        .toContainEqual(['general', undefined]));
    });

    it('drop from the new request when the sidecar finds no coordinator', async () => {
      const made = vi.mocked(createStartWorkItem).getMockImplementation()!;
      vi.mocked(createStartWorkItem).mockImplementation(async (request, signal, label) => {
        if (request.coordinator_prepares) throw new NoCoordinatorRefused(label);
        return made(request, signal, label);
      });
      renderBox();
      await fill('Fix the flaky login test');
      await pickEffort('High');
      await userEvent.click(start());
      await waitFor(() => expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.anything()));
      const [refused, sent] = vi.mocked(createStartWorkItem).mock.calls.map(([body]) => body);
      expect(refused).toHaveProperty('own_picks');
      expect(sent).not.toHaveProperty('own_picks');
      expect(sent.pick).toEqual(refused.pick);
    });

    /* Beta's row is Opus 5.5 at Xhigh. Every harness the box offers starts in every project, so each pick stays. */
    it.each<[string, () => Promise<void>, Partial<FactoryStartPick>, StartHarness | undefined]>([
      ['a harness', () => pickHarness('Codex · your sign-in'), { harness: 'codex_tab', model: null, effort: null }, 'codex_tab'],
      ['a sign-in', () => pickHarness('Claude · MindsHub'), { launch_mode: 'mindshub', model: 'claude-opus-5-5', effort: 'xhigh' }, 'claude_code'],
      ['a model, with its harness', () => pickModel(/^opus$/i), { model: 'opus', effort: 'xhigh' }, 'claude_code'],
      ['an effort', () => pickEffort('High'), { model: 'claude-opus-5-5', effort: 'high' }, undefined],
      ['nothing, so the new project’s row fills all', async () => {}, { model: 'claude-opus-5-5', effort: 'xhigh' }, undefined],
    ])('stay through a change of project, and the new project fills the rest: %s', async (_label, pick, sent, readFor) => {
      const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
      const betaRow: ResolvedStartPrefill = { ...docsRow, prefill: { ...docsRow.prefill, model: 'claude-opus-5-5', effort: 'xhigh' } };
      vi.mocked(readStartPrefill).mockImplementation(async (project, _kind, _signal, harness) => harness === 'codex_tab' ? codexTab
        : project === beta.id ? betaRow : docsRow);
      render(<FactoryStartBox {...props} projects={[alpha, beta]} onOpenItem={openItem} />, { wrapper: ToastProvider });
      await fill('Fix the flaky login test');
      await pick();
      await waitFor(() => expectTurnedOn(start()));
      fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: beta.id } });
      await waitFor(() => expect(readStartPrefill).toHaveBeenLastCalledWith(beta.id, 'small_fix', expect.any(AbortSignal), readFor));
      await waitFor(() => expectTurnedOn(start()));
      await userEvent.click(start());
      await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
      expect(sentBody()).toMatchObject({ project_id: beta.id, pick: sent });
    });
  });

  it('with no coordinator running: starts it, then types the line once, after it starts', async () => {
    const started = { ...idle, session_id: '7a1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4e', state: 'starting' as const };
    coordinatorOn(null, started);
    renderBox();
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain('Start also starts alpha’s coordinator.'));
    expect(startTip()).toContain(prepares);
    await userEvent.click(start());
    await expectPrepared(started.session_id);
    expect(host.launch).toHaveBeenCalledExactlyOnceWith('coordinator-ask', undefined, expect.anything());
    expect(host.launch.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(askCoordinator).mock.invocationCallOrder[0]);
  });

  it('with a Stopped coordinator whose process ended: resumes it, then types the line once, after it resumes', async () => {
    coordinatorOn(stopped, { ...idle, launch_seq: 8 });
    host.agents.mockResolvedValue([{ sessionId: stopped.session_id, running: false }]);
    renderBox();
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain('Start also resumes alpha’s coordinator.'));
    await userEvent.click(start());
    await expectPrepared(stopped.session_id);
    expect(host.resumeStopped.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(askCoordinator).mock.invocationCallOrder[0]);
  });

  it('with a Stopped coordinator whose process still runs: starts Start work at once and types nothing', async () => {
    coordinatorOn(stopped);
    host.agents.mockResolvedValue([{ sessionId: stopped.session_id, running: true }]);
    renderBox();
    await fill('Fix the flaky login test');
    await waitFor(() => expect(readCoordinator).toHaveBeenCalled());
    expect(startTip()).not.toContain(prepares);
    await userEvent.click(start());
    await expectStartedAtOnce();
    expect(host.resumeStopped).not.toHaveBeenCalled();
  });

  it('with a coordinator that can’t start: starts Start work at once and types nothing', async () => {
    coordinatorOn(null);
    vi.mocked(startCoordinator).mockRejectedValue(new Error('refused'));
    renderBox();
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(prepares));
    await userEvent.click(start());
    await expectStartedAtOnce();
    expect(await screen.findByText('alpha’s coordinator didn’t start.', { selector: 'h2' })).toBeVisible();
  });

  /* A Codex tab Cowork watches at `telemetry` takes no typed text, so Start
     queues no line for it; the same tab watched fully takes the line. */
  it.each([
    ['telemetry', false],
    ['full', true],
  ] as const)('with a Codex tab coordinator at watch level %s', async (watchLevel, takesLine) => {
    const codex = { ...idle, harness: 'codex_tab' as const };
    coordinatorOn(codex);
    renderBox(snapshot({ sessions: [agent(codex.session_id, null, {
      project_id: alpha.id, flow_agent: 'coordinator', harness: 'codex_tab', state: 'idle', watch_level: watchLevel,
    })] }));
    await fill('Fix the flaky login test');
    await waitFor(() => expect(readCoordinator).toHaveBeenCalled());
    await waitFor(() => expect(startTip().includes(prepares)).toBe(takesLine));
    await userEvent.click(start());
    if (takesLine) await expectPrepared(codex.session_id);
    else await expectStartedAtOnce();
  });

  /* The sidecar finds no coordinator session to prepare the work item, as
     when the one the box read ended since, and makes nothing. The click
     starts Start work at once with one new request that records the go, and
     never sends the refused body again. */
  it('starts Start work at once with a new request when the sidecar finds no coordinator, and types nothing', async () => {
    coordinatorOn(idle);
    const made = vi.mocked(createStartWorkItem).getMockImplementation()!;
    vi.mocked(createStartWorkItem).mockImplementation(async (request, signal, label) => {
      if (request.coordinator_prepares) throw new NoCoordinatorRefused(label);
      return made(request, signal, label);
    });
    renderBox();
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(prepares));
    await userEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.anything()));
    const [refused, sent] = vi.mocked(createStartWorkItem).mock.calls.map(([body]) => body);
    expect(createStartWorkItem).toHaveBeenCalledTimes(2);
    expect(refused).toMatchObject({ coordinator_prepares: true });
    const { coordinator_prepares: _prepares, ...plain } = refused;
    expect(sent).toEqual({ ...plain, request_id: expect.any(String) });
    expect(sent.request_id).not.toBe(refused.request_id);
    expect(askCoordinator).not.toHaveBeenCalled();
    expect(openItem).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  /* Only Start work's card waits while the coordinator prepares the work
     item: PR review's first agent and Fix my PR's Review start on the
     box's click, so the box asks for no wait, types nothing and names no
     preparing in Start's tooltip, while General's Start work still waits. */
  it.each([
    ['PR review', 'pr_review', 'pr_review'],
    ['Fix my PR', 'pr_fix', 'review'],
  ] as const)('with %s: starts its first agent at once, names no preparing and types nothing', async (label, kind, firstAgent) => {
    coordinatorOn(idle);
    vi.mocked(createStartWorkItem).mockImplementation(async request => {
      status = { ...status, work_kind: request.work_kind, flow_agent: firstAgent, pick: request.pick, opening: request.opening,
        state: request.coordinator_prepares ? 'open' : 'approved' };
      return receipt;
    });
    renderBox();
    await fill('https://github.com/example/alpha/pull/7', 'General');
    await waitFor(() => expect(startTip()).toContain(prepares));
    await choose(label);
    await waitFor(() => expect(start()).toBeEnabled());
    expect(startTip()).not.toContain(prepares);
    await userEvent.click(start());
    await expectStartedAtOnce();
    expect(sentBody()).toMatchObject({ work_kind: kind });
  });

  /* The click made the work item, then lost the first-start read, so the
     line never went and the item never opened. The box that opens again on
     the saved receipt finishes the step on its next click. */
  it('finishes a prepared Start whose first-start read was lost when the box opens again: types the line once and opens the item', async () => {
    coordinatorOn(idle);
    vi.mocked(readFirstStart).mockRejectedValueOnce(new Error('offline'));
    const view = renderBox();
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(prepares));
    await userEvent.click(start());
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t start this work item. Try again.');
    expect(askCoordinator).not.toHaveBeenCalled();
    expect(openItem).not.toHaveBeenCalled();
    view.unmount();
    renderBox();
    await waitFor(() => expect(start()).toBeEnabled());
    expect(description()).toHaveValue('Fix the flaky login test');
    await userEvent.click(start());
    await expectPrepared(idle.session_id);
    expect(createStartWorkItem).toHaveBeenCalledOnce();
  });

  /* The line went, but the box's drop of its draft couldn't be stored, so
     the saved draft says the line may have gone: the box that opens on it
     opens the item and types nothing. */
  it('opens the item and types nothing again when its saved draft can’t say whether the line went', async () => {
    coordinatorOn(idle);
    const view = renderBox();
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(prepares));
    // On the instance: a spy on Storage.prototype misses a storage this file already used.
    const drop = vi.spyOn(sessionStorage, 'removeItem').mockImplementation(() => { throw new Error('storage refused'); });
    await userEvent.click(start());
    await expectPrepared(idle.session_id);
    drop.mockRestore();
    view.unmount();
    renderBox();
    await waitFor(() => expect(start()).toBeEnabled());
    await userEvent.click(start());
    await waitFor(() => expect(openItem).toHaveBeenCalledTimes(2));
    expect(askCoordinator).toHaveBeenCalledOnce();
    expect(createStartWorkItem).toHaveBeenCalledOnce();
    expect(host.launch).not.toHaveBeenCalledWith('ask12', expect.anything(), expect.anything());
  });

  it.each([
    ['refused', { kind: 'refused', refusal: 'not_found' }],
    ['failed', { kind: 'failed', failure: 'unavailable' }],
  ] as const)('says the coordinator didn’t get the new work when its line is %s, and still opens the item', async (_label, outcome) => {
    coordinatorOn(idle);
    vi.mocked(askCoordinator).mockResolvedValueOnce(outcome as never);
    /* The box leaves as the item opens, before the line's answer comes. */
    function Window() {
      const [opened, setOpened] = useState(false);
      return opened ? null : <InboxSnapshotProvider value={null}><FactoryStartBox {...props} onOpenItem={() => setOpened(true)} /></InboxSnapshotProvider>;
    }
    render(<Window />, { wrapper: ToastProvider });
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(prepares));
    await userEvent.click(start());
    expect(await screen.findByText('alpha’s coordinator didn’t get the new work. You can still start Plan.', { selector: 'h2' })).toBeVisible();
    expect(document.querySelector('[data-factory-start]')).toBeNull();
  });

  /* The user stopped the coordinator between the two clicks. */
  it('types nothing into a coordinator stopped since the click that lost its read, and says so', async () => {
    coordinatorOn(idle);
    vi.mocked(readFirstStart).mockRejectedValueOnce(new Error('offline'));
    renderBox();
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(prepares));
    await userEvent.click(start());
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t start this work item. Try again.');
    vi.mocked(readCoordinator).mockResolvedValue(coordinatorRead(stopped));
    await userEvent.click(start());
    await waitFor(() => expect(openItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID));
    expect(askCoordinator).not.toHaveBeenCalled();
    expect(await screen.findByText(/^alpha’s coordinator didn’t get the new work/, { selector: 'h2' })).toBeVisible();
  });

  it('types nothing more when the box opens again or the window reloads after a prepared Start', async () => {
    coordinatorOn(idle);
    const view = renderBox();
    await fill('Fix the flaky login test');
    await waitFor(() => expect(startTip()).toContain(prepares));
    await userEvent.click(start());
    await expectPrepared(idle.session_id);
    const reads = vi.mocked(readCoordinator).mock.calls.length;
    view.unmount();
    renderBox();
    await waitFor(() => expect(vi.mocked(readCoordinator).mock.calls.length).toBeGreaterThan(reads));
    act(() => { fireEvent.focus(window); });
    await act(async () => { await Promise.resolve(); });
    expect(askCoordinator).toHaveBeenCalledOnce();
    expect(createStartWorkItem).toHaveBeenCalledOnce();
  });
});

/* A to-do the project's coordinator suggested picks for: the Start box opens
   on the suggested kind's row with each suggested pick in place and tagged,
   and starts Start work at once with no prepare line. */
describe('The Start box on a to-do the coordinator suggested picks for', () => {
  const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
  const todo = workItem(16, { item_type: 'todo', state: 'draft', title: 'Fix the flaky signup test', project_id: beta.id,
    notes_page_id: null, work_kind: null, work_kind_fixed: false });
  const lean: WorkItemSuggestion = {
    work_kind: 'small_fix', model: null, depth: 'lean', reason: 'One flaky test in one fixture.', coordinator_name: 'coord-beta',
    stored_at: '2026-12-15T14:00:00Z',
  };
  /* The shipped Small fix row: Sonnet 5.5 at Medium. */
  const smallFixRow: ResolvedStartPrefill = {
    prefill: { ...harnessDefault.prefill, model: 'claude-sonnet-5-5', effort: 'medium' }, prefill_source: 'kind_of_work_table',
  };
  const models = [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }];
  const tip = 'beta’s coordinator suggests these picks.';
  const sentBody = () => vi.mocked(createStartWorkItem).mock.calls[0][0];
  const model = () => screen.getByRole('combobox', { name: 'Model' });
  const effort = () => screen.getByRole('button', { name: 'Effort' });
  const tags = (pill: HTMLElement) => pill.querySelectorAll('.factory-start__suggested').length;

  /* The window: the Start tab a to-do's Start opens, under an Inbox snapshot
     a test can change, as a suggestion arriving does. */
  let setInbox: (next: InboxSnapshot) => void = () => {};
  function FactoryWindow({ first }: { first: InboxSnapshot }) {
    const [inbox, changeInbox] = useState(first);
    setInbox = changeInbox;
    const [tab, setTab] = useState<{ projectId?: string } | null>(null);
    const [opening, setOpening] = useState<PageUpdateOpening | null>(null);
    useTodoStart(props.storeKey, (projectId, next) => {
      setOpening(next);
      setTab({ projectId });
    });
    return <InboxSnapshotProvider value={inbox}>
      {tab ? <FactoryStartBox key={tab.projectId} {...props} standalone projects={[alpha, beta]} models={models}
        initialProjectId={tab.projectId ?? alpha.id} pageUpdate={opening} /> : <p>to-do</p>}
    </InboxSnapshotProvider>;
  }
  async function openOn(suggestion: WorkItemSuggestion | null) {
    render(<FactoryWindow first={snapshot({ work_items: [{ ...todo, suggestion }] })} />, { wrapper: ToastProvider });
    await act(async () => {
      requestTodoStart(todo);
      await new Promise(resolve => { setTimeout(resolve, 0); });
    });
    await waitFor(() => expect(start()).toBeEnabled());
  }

  beforeEach(() => {
    vi.mocked(readStartPrefill).mockImplementation(async (_project, kind) => (kind === 'small_fix' ? smallFixRow : harnessDefault));
    /* coord-beta runs and takes typed text, so only the suggestion keeps Start from preparing. */
    vi.mocked(readCoordinator).mockResolvedValue({
      project_id: beta.id, name: 'coord-beta', replies: [], started: [],
      coordinator: { session_id: '5d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d', name: 'coord-beta', state: 'idle',
        launched_at: '2026-12-13T01:00:00Z', launch_seq: 7, harness: 'claude_code', left_stopped: false },
    });
  });

  it('opens on Small fix, Sonnet 5.5 and Low, tags the kind and the effort, and starts Start work at once with no prepare line', async () => {
    await openOn(lean);
    await waitFor(() => expect(kindPill()).toHaveTextContent(/^Kind: Small fixSuggested$/));
    expect(model()).toHaveTextContent(/^Sonnet 5\.5$/);
    expect(tags(model())).toBe(0);
    expect(effort()).toHaveTextContent(/^LowSuggested$/);
    /* Each tag names its tooltip in its pill's description. */
    expect(kindPill()).toHaveAccessibleDescription(`Suggested. ${tip}`);
    expect(effort()).toHaveAccessibleDescription(new RegExp(tip.replace('.', '\\.') + '$'));
    await userEvent.hover(kindPill().querySelector('.factory-start__suggested')!);
    expect(await screen.findByText(tip)).toBeVisible();
    const startTipId = start().getAttribute('aria-describedby');
    expect(startTipId ? document.getElementById(startTipId)?.textContent : '').not.toContain('prepares new work');
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.anything()));
    expect(sentBody()).toMatchObject({
      work_kind: 'small_fix', work_item_id: todo.id, opening: smallFixRow,
      pick: { model: 'claude-sonnet-5-5', effort: 'low', ultracode: false },
    });
    expect(askCoordinator).not.toHaveBeenCalled();
  });

  it('keeps the user’s Opus 5.5 when the suggestion arrives after it, and fills only the kind and the effort', async () => {
    const user = userEvent.setup();
    await openOn(null);
    expect(kindPill()).toHaveTextContent(/^Kind: Plan decides$/);
    await user.click(model());
    await user.click(screen.getByRole('option', { name: 'Opus 5.5' }));
    expect(model()).toHaveTextContent(/^Opus 5\.5$/);
    act(() => setInbox(snapshot({ work_items: [{ ...todo, suggestion: lean }] })));
    await waitFor(() => expect(kindPill()).toHaveTextContent(/^Kind: Small fixSuggested$/));
    expect(model()).toHaveTextContent(/^Opus 5\.5$/);
    expect(tags(model())).toBe(0);
    expect(effort()).toHaveTextContent(/^LowSuggested$/);
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentBody()).toMatchObject({
      work_kind: 'small_fix', pick: { model: 'claude-opus-5-5', effort: 'low', ultracode: false },
    });
  });

  /* The kind pill's description, the tag with the tooltip that names who
     suggested it, is one message in the window's language. */
  it('describes the suggested kind with its tooltip in one message of the window’s language', async () => {
    await changeLocale('ja');
    try {
      render(<FactoryWindow first={snapshot({ work_items: [{ ...todo, suggestion: lean }] })} />, { wrapper: ToastProvider });
      await act(async () => {
        requestTodoStart(todo);
        await new Promise(resolve => { setTimeout(resolve, 0); });
      });
      const pill = await waitFor(() => {
        const kind = document.querySelector<HTMLElement>('.factory-start__kind');
        expect(kind?.querySelector('.factory-start__suggested')).not.toBeNull();
        return kind!;
      });
      expect(pill).toHaveAccessibleDescription('おすすめ。beta のコーディネーターがこの設定を提案しています。');
    } finally {
      await changeLocale('en');
    }
  });

  /* A switch between the user's own sign-in and MindsHub keeps the harness,
     so the model and the effort the user picked stay over the suggestion. */
  it('keeps the user’s Opus 5.5 and High across a switch of sign-in', async () => {
    const user = userEvent.setup();
    await openOn(lean);
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    await user.click(model());
    await user.click(screen.getByRole('option', { name: 'Opus 5.5' }));
    await user.click(effort());
    await user.click(await screen.findByRole('menuitemradio', { name: 'High' }));
    expect(model()).toHaveTextContent(/^Opus 5\.5$/);
    expect(effort()).toHaveTextContent(/^High$/);
    await user.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Claude · MindsHub' }));
    expect(screen.getByRole('button', { name: 'Agents Claude · MindsHub' })).toBeVisible();
    expect(model()).toHaveTextContent(/^Opus 5\.5$/);
    expect(effort()).toHaveTextContent(/^High$/);
    await user.click(screen.getByRole('button', { name: 'Agents Claude · MindsHub' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Claude · your sign-in' }));
    expect(model()).toHaveTextContent(/^Opus 5\.5$/);
    expect(effort()).toHaveTextContent(/^High$/);
    await waitFor(() => expect(start()).toBeEnabled());
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentBody()).toMatchObject({ work_kind: 'small_fix', pick: { model: 'claude-opus-5-5', effort: 'high', ultracode: false } });
    expect(sentBody().pick).not.toHaveProperty('launch_mode');
  });

  it('opens a suggestion with no depth at the row’s effort and Ultracode, unmarked', async () => {
    await openOn({ ...lean, depth: null });
    await waitFor(() => expect(kindPill()).toHaveTextContent(/^Kind: Small fixSuggested$/));
    expect(effort()).toHaveTextContent(/^Medium$/);
    expect(tags(model()) + tags(effort())).toBe(0);
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentBody()).toMatchObject({ work_kind: 'small_fix', pick: { model: 'claude-sonnet-5-5', effort: 'medium', ultracode: false } });
  });

  it('tags a suggested model and keeps a kind the user picked over the suggested one', async () => {
    const user = userEvent.setup();
    await openOn({ ...lean, model: 'claude-opus-5-5', depth: null });
    await waitFor(() => expect(model()).toHaveTextContent(/^Opus 5\.5Suggested$/));
    await user.click(kindPill());
    await user.click(kindRow('Debug'));
    expect(kindPill()).toHaveTextContent(/^Kind: Debug$/);
    /* The user's pick of a kind starts from that kind's row; the suggested model still fills the model. */
    await waitFor(() => expect(model()).toHaveTextContent(/^Opus 5\.5Suggested$/));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(sentBody()).toMatchObject({ work_kind: 'debug', pick: { model: 'claude-opus-5-5' } });
  });

  it('opens with no suggestion and no tag while the sidecar serves none, as with “Suggest each agent’s picks” off', async () => {
    await openOn(null);
    expect(kindPill()).toHaveTextContent(/^Kind: Plan decides$/);
    expect(document.querySelectorAll('.factory-start__suggested')).toHaveLength(0);
  });
});

/* Fix my PR runs one agent, Review, on the head branch of a PR the user
   opened. Its kind sits right after PR review, its Start checks the PR before
   it makes anything, and Review's launch takes the PR's branch. */
describe('Fix my PR in the Start box', () => {
  const PR = 'https://github.com/example/alpha/pull/7';
  beforeEach(() => {
    vi.mocked(createStartWorkItem).mockImplementation(async request => {
      status = { ...status, work_kind: request.work_kind, flow_agent: request.work_kind === 'pr_fix' ? 'review' : 'start_work',
        pick: request.pick, opening: request.opening };
      return receipt;
    });
  });

  it('lists Fix my PR right after PR review, and names its one agent', async () => {
    render(<FactoryStartBox {...props} />);
    await userEvent.click(kindPill());
    const names = within(screen.getByRole('listbox')).getAllByRole('option').map(option => option.querySelector('.truncate')?.textContent);
    expect(names.indexOf('Fix my PR')).toBe(names.indexOf('PR review') + 1);
    expect(kindRow('Fix my PR')).toHaveTextContent(/^Fix my PRReview$/);
  });

  it("shows the Start's PR refusal under the box, with Start off until the draft changes", async () => {
    const line = t('startBox.prFixRefusals.pr_not_yours', { project: alpha.name });
    expect(line).toBe('This PR is someone else’s: use PR review.');
    vi.mocked(createStartWorkItem).mockRejectedValue(new PrFixRefused(line, 'pr_not_yours'));
    render(<FactoryStartBox {...props} />);
    await fill(PR, 'Fix my PR');
    fireEvent.click(start());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(line);
    expect(alert).toHaveClass('factory-start__refusal');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(vi.mocked(createStartWorkItem).mock.calls[0][2]).toBe('alpha');
    expect(host.launch).not.toHaveBeenCalled();
    expect(postFirstStartAnswer).not.toHaveBeenCalled();
    expectTurnedOff(start());
    /* The refusal releases the draft for editing, and a new link turns Start on again. */
    expect(description()).not.toHaveAttribute('readonly');
    await userEvent.clear(description());
    await userEvent.type(description(), 'https://github.com/example/alpha/pull/8');
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps any other refusal on the box\'s shared line, with Start on', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValue(new StartCreateRefused('Couldn’t start this work item. Try again.'));
    render(<FactoryStartBox {...props} />);
    await fill(PR, 'Fix my PR');
    fireEvent.click(start());
    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveClass('factory-start__refusal');
    await waitFor(() => expectTurnedOn(start()));
  });

  it("launches Review with the PR's branch, which the work item names", async () => {
    render(<FactoryStartBox {...props} />);
    await fill(PR, 'Fix my PR');
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({ work_kind: 'pr_fix', text: PR });
    expect(host.launch).toHaveBeenCalledWith('ask12', undefined, expect.objectContaining({
      branch: { workItemId: WORK_ITEM_ID, flowAgent: 'review', workKind: 'pr_fix', name: null },
    }));
  });

  it('sends no branch for a kind whose first agent makes none', async () => {
    render(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(host.launch.mock.calls[0][2]).not.toHaveProperty('branch');
  });

  it("shows why the branch route refused the PR's branch, and keeps Start off until a check passes", async () => {
    const checkedOut = { resource_id: 'res_1', repo: 'alpha-api', state: 'checked_out', git: "'jdoe/fix-login' is checked out at '/work/project'" };
    host.launch.mockResolvedValue({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'branch_checked_out', repositories: [checkedOut] } } });
    host.checkBranch.mockResolvedValue({ ok: true, check: { name: 'jdoe/fix-login', own: true, refusal: null, startable: false, repositories: [checkedOut] } });
    render(<FactoryStartBox {...props} />);
    await fill(PR, 'Fix my PR');
    fireEvent.click(start());
    expect(await screen.findByText('Switch alpha-api off jdoe/fix-login first: Fix my PR works on that branch in its own folder.')).toBeVisible();
    await waitFor(() => expect(host.checkBranch).toHaveBeenCalledWith({ workItemId: WORK_ITEM_ID, flowAgent: 'review', workKind: 'pr_fix', name: null }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Branch' })).toHaveValue('jdoe/fix-login'));
    expectTurnedOff(start());

    host.checkBranch.mockResolvedValue({ ok: true, check: { name: 'jdoe/fix-login', own: true, refusal: null, startable: true,
      repositories: [{ ...checkedOut, state: 'own', git: null }] } });
    host.launch.mockResolvedValue(success);
    fireEvent.focus(window);
    await waitFor(() => expectTurnedOn(start()));
    expect(screen.queryByText(/Switch alpha-api off/)).toBeNull();
  });
});

describe('The Mode pill', () => {
  /* The pill takes the kind menu's name pattern: its menu's title. */
  const modePill = () => screen.getByRole('combobox', { name: 'Mode for this work item' });
  const model = () => screen.getByRole('combobox', { name: 'Model' });
  /* Tests and Docs start in Auto from their kind rows, and the rest in Manual. */
  const testsAuto: ResolvedStartPrefill = { ...testsRow, prefill: { ...testsRow.prefill, mode: 'auto' } };
  const docsAuto: ResolvedStartPrefill = { ...docsRow, prefill: { ...docsRow.prefill, mode: 'auto' } };
  beforeEach(() => {
    vi.mocked(readStartPrefill).mockImplementation(async (_project, kind) => kind === 'tests' ? testsAuto : kind === 'docs' ? docsAuto : harnessDefault);
  });
  async function pickMode(name: 'Manual' | 'Auto') {
    const user = userEvent.setup();
    await user.click(modePill());
    await user.click(screen.getByRole('option', { name: new RegExp('^' + name) }));
  }

  it('sits right after the kind pill, as the same pill with its chevron', () => {
    render(<FactoryStartBox {...props} />);
    const pills = screen.getAllByRole('combobox');
    expect(pills[pills.indexOf(kindPill()) + 1]).toBe(modePill());
    /* The Select pill's own classes, without each pill's name for its place. */
    const look = (pill: HTMLElement) => [...pill.classList].filter(name => !name.startsWith('factory-start__')).sort();
    expect(look(modePill())).toEqual(look(kindPill()));
    expect(modePill().querySelector('svg')?.outerHTML).toBe(kindPill().querySelector('svg')?.outerHTML);
  });

  it("opens on the kind's mode and follows each kind change on a new item", async () => {
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Add tests for the retry in the sync job' } });
    await choose('Tests');
    await waitFor(() => expect(modePill()).toHaveTextContent(/^Mode: Auto$/));
    await choose('Small fix');
    await waitFor(() => expect(modePill()).toHaveTextContent(/^Mode: Manual$/));
    await choose('Docs');
    await waitFor(() => expect(modePill()).toHaveTextContent(/^Mode: Auto$/));
    expect(createStartWorkItem).not.toHaveBeenCalled();
  });

  /* Each kind picked after the user's pick starts in the other mode, so only the pick keeps the pill. */
  it.each([
    { kind: 'Docs', workKind: 'docs', opening: docsAuto, other: 'Tests', otherKind: 'tests', pick: 'Manual', mode: 'manual' },
    { kind: 'Small fix', workKind: 'small_fix', opening: harnessDefault, other: 'Feature', otherKind: 'feature', pick: 'Auto', mode: 'auto' },
  ] as const)("keeps $pick through a kind change and a reload, and the first Start on $kind sends it", async ({ kind, workKind, opening, other, otherKind, pick, mode }) => {
    const view = render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Retry the sync job' } });
    await choose(kind);
    await waitFor(() => expectTurnedOn(start()));
    await pickMode(pick);
    expect(modePill()).toHaveTextContent(`Mode: ${pick}`);
    await choose(other);
    await waitFor(() => expect(vi.mocked(readStartPrefill).mock.lastCall?.[1]).toBe(otherKind));
    await waitFor(() => expectTurnedOn(start()));
    expect(modePill()).toHaveTextContent(`Mode: ${pick}`);
    view.unmount();
    render(<FactoryStartBox {...props} />);
    expect(modePill()).toHaveTextContent(`Mode: ${pick}`);
    await choose(kind);
    await waitFor(() => expectTurnedOn(start()));
    expect(modePill()).toHaveTextContent(`Mode: ${pick}`);
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({ work_kind: workKind, opening, mode });
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).not.toHaveProperty('shown_mode');
  });

  /* A mode the user never picked is no choice: the sidecar starts the work
     item in the project's mode, and the request names the one the pill
     showed so the sidecar can refuse a Start whose mode changed since. */
  it('sends the mode the pill shows as shown_mode, and no mode, when the user picked none', async () => {
    render(<FactoryStartBox {...props} />);
    await fill('Add tests for the retry in the sync job', 'Tests');
    await waitFor(() => expect(modePill()).toHaveTextContent(/^Mode: Auto$/));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    const request = vi.mocked(createStartWorkItem).mock.calls[0][0];
    expect(request).toMatchObject({ work_kind: 'tests', opening: testsAuto, shown_mode: 'auto' });
    expect(request).not.toHaveProperty('mode');
  });

  /* A pick in another Start box of the project, which this box hasn't read
     yet, changed the mode the project's next work item starts in, so the
     sidecar refuses the Start and makes nothing. The box shows the new mode
     and asks for another click, which sends a new request with it. */
  it.each([
    { name: 'its first click', lost: false },
    { name: 'a click that sends again a request whose reply was lost', lost: true },
  ])("reads the project's mode again and starts nothing when the sidecar refuses $name for a changed mode", async ({ lost }) => {
    let remembered: WorkItemMode = 'manual';
    vi.mocked(readStartPrefill).mockImplementation(async () => ({ ...harnessDefault, prefill: { ...harnessDefault.prefill, mode: remembered } }));
    if (lost) vi.mocked(createStartWorkItem).mockRejectedValueOnce(new Error('Lost response'));
    vi.mocked(createStartWorkItem).mockImplementationOnce(async () => {
      remembered = 'auto';
      throw new StartModeChanged();
    });
    render(<FactoryStartBox {...props} />);
    await fill('Retry the sync job');
    expect(modePill()).toHaveTextContent(/^Mode: Manual$/);
    fireEvent.click(start());
    if (lost) {
      await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
      await waitFor(() => expectTurnedOn(start()));
      fireEvent.click(start());
    }
    expect(await screen.findByRole('alert')).toHaveTextContent(t('startBox.errors.modeChanged'));
    await waitFor(() => expect(modePill()).toHaveTextContent(/^Mode: Auto$/));
    expect(host.launch).not.toHaveBeenCalled();
    expect(description()).toHaveValue('Retry the sync job');
    expect(description()).toBeEnabled();
    const refused = vi.mocked(createStartWorkItem).mock.lastCall![0];
    expect(refused).toMatchObject({ shown_mode: 'manual' });

    await waitFor(() => expectTurnedOn(start()));
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    const sent = vi.mocked(createStartWorkItem).mock.lastCall![0];
    expect(sent).toMatchObject({ shown_mode: 'auto' });
    expect(sent).not.toHaveProperty('mode');
    expect(sent.request_id).not.toBe(refused.request_id);
  });

  /* The Welcome panel's Start box and Start work's stay mounted while their
     panels hide, so the probe stands in for the other box: a pick one box
     sends changes the mode the project's next work item starts in, and the
     other box shows it without a remount. A Start without a pick changes
     nothing, so nothing reads again. */
  it.each([
    { name: 'sends a pick', pick: 'Auto', reads: 2, shown: 'auto' },
    { name: 'sends no pick', pick: null, reads: 1, shown: 'manual' },
  ] as const)("makes the project's other Start box read its mode again only when a Start $name", async ({ pick, reads, shown }) => {
    let remembered: WorkItemMode = 'manual';
    vi.mocked(readStartPrefill).mockImplementation(async () => ({ ...harnessDefault, prefill: { ...harnessDefault.prefill, mode: remembered } }));
    vi.mocked(createStartWorkItem).mockImplementationOnce(async request => {
      if (request.mode) remembered = request.mode;
      status = { ...status, work_kind: request.work_kind, pick: request.pick, opening: request.opening };
      return receipt;
    });
    function OtherStartBox() {
      const { opening } = useStartPrefill(alpha.id, 'docs', 'claude_code', { followsModePicks: true });
      return <output aria-label="Other Start box">{opening?.prefill.mode ?? 'unread'}</output>;
    }
    render(<><FactoryStartBox {...props} /><OtherStartBox /></>);
    const other = () => screen.getByRole('status', { name: 'Other Start box' });
    await waitFor(() => expect(other()).toHaveTextContent(/^manual$/));
    /* The probe reads Docs, which the Start box never picks here, so its reads count apart. */
    const otherReads = () => vi.mocked(readStartPrefill).mock.calls.filter(([project, kind]) => project === alpha.id && kind === 'docs').length;
    await fill('Retry the sync job');
    if (pick) await pickMode(pick);
    const before = otherReads();
    fireEvent.click(start());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    await act(async () => {});
    await waitFor(() => expect(other()).toHaveTextContent(new RegExp(`^${shown}$`)));
    expect(otherReads() - before).toBe(reads - 1);
  });

  it('follows a kind picked after an edit of the picks, and keeps the edited picks', async () => {
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Write the retry guide' } });
    await waitFor(() => expectTurnedOn(start()));
    await userEvent.click(model());
    await userEvent.click(await screen.findByRole('option', { name: /^opus$/i }));
    expect(model()).toHaveTextContent(/opus/i);
    expect(modePill()).toHaveTextContent(/^Mode: Manual$/);
    await choose('Docs');
    await waitFor(() => expect(modePill()).toHaveTextContent(/^Mode: Auto$/));
    expect(model()).toHaveTextContent(/opus/i);
    expect(screen.queryByText(t('startBox.prefillUnavailable'))).toBeNull();
  });

  /* The edited picks hold the opening read with no kind, so until Tests'
     read answers, the pill can't say Tests' mode, and Start waits. */
  it('keeps Start off until the read of a kind picked after an edit of the picks answers its mode', async () => {
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Add tests for the retry in the sync job' } });
    await waitFor(() => expectTurnedOn(start()));
    await userEvent.click(model());
    await userEvent.click(await screen.findByRole('option', { name: /^opus$/i }));
    let finish!: (opening: ResolvedStartPrefill) => void;
    vi.mocked(readStartPrefill).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await choose('Tests');
    expectTurnedOff(start());
    await act(async () => finish(testsAuto));
    await waitFor(() => expectTurnedOn(start()));
    expect(modePill()).toHaveTextContent(/^Mode: Auto$/);
    expect(model()).toHaveTextContent(/opus/i);
    expect(createStartWorkItem).not.toHaveBeenCalled();
  });

  it('says the picks did not load and offers Retry when that read fails, with Start off until Retry answers', async () => {
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Add tests for the retry in the sync job' } });
    await waitFor(() => expectTurnedOn(start()));
    await userEvent.click(model());
    await userEvent.click(await screen.findByRole('option', { name: /^opus$/i }));
    vi.mocked(readStartPrefill).mockRejectedValueOnce(new Error('offline'));
    await choose('Tests');
    expect(await screen.findByRole('alert')).toHaveTextContent(t('startBox.prefillUnavailable'));
    expectTurnedOff(start());
    await userEvent.click(screen.getByRole('button', { name: t('startBox.retry') }));
    await waitFor(() => expectTurnedOn(start()));
    expect(modePill()).toHaveTextContent(/^Mode: Auto$/);
    expect(screen.queryByText(t('startBox.prefillUnavailable'))).toBeNull();
    expect(model()).toHaveTextContent(/opus/i);
  });

  it("shows a sent request's Draft in its own mode, and in the mode its page reopened it in after a kind change", async () => {
    const key = 'factory.startBox.' + props.storeKey;
    const pick = { model: null, effort: null, ultracode: false };
    /* The user picked Auto over Small fix's Manual: the Draft is in Auto, and its stored opening holds the kind's Manual. */
    const auto = { request_id: 'sent-auto', project_id: alpha.id, text: 'Fix the flaky login test', work_kind: 'small_fix', pick,
      opening: harnessDefault, memory_level: null, mode: 'auto' };
    sessionStorage.setItem(key, JSON.stringify({ projectId: alpha.id, text: auto.text, kind: 'small_fix', pick, request: auto, receipt }));
    status = { ...status, state: 'open', work_kind: 'small_fix', pick, opening: harnessDefault };
    const view = render(<FactoryStartBox {...props} />);
    await waitFor(() => expect(readFirstStart).toHaveBeenCalled());
    expect(modePill()).toHaveTextContent(/^Mode: Auto$/);
    expect(modePill()).toBeDisabled();
    view.unmount();

    /* The user picked Manual over Docs' Auto, switched the work item to Auto on its page, then changed its kind
       to Small fix there: the reopened opening holds the work item's Auto (reopen_for_kind), not the request's
       Manual nor Small fix's Manual. */
    const manual = { ...auto, request_id: 'sent-manual', work_kind: 'docs', opening: docsAuto, mode: 'manual' };
    sessionStorage.setItem(key, JSON.stringify({ projectId: alpha.id, text: manual.text, kind: 'docs', pick, request: manual, receipt }));
    status = { ...status, opened_seq: 4, original_opening: false, work_kind: 'small_fix',
      opening: { ...harnessDefault, prefill: { ...harnessDefault.prefill, mode: 'auto' } } };
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expect(kindPill()).toHaveTextContent('Small fix'));
    expect(modePill()).toHaveTextContent(/^Mode: Auto$/);
    expect(readStartPrefill).not.toHaveBeenCalled();
  });

  /* The user picked Auto, and later switched the Draft to Manual on its
     page with no kind change: its opening and its request still say Auto,
     and only the Inbox's snapshot of the work item holds Manual. */
  it("shows a sent request's Draft in its work item's mode from the Inbox, and follows a switch on its page", async () => {
    const pick = { model: null, effort: null, ultracode: false };
    const sent = { request_id: 'sent-auto', project_id: alpha.id, text: 'Fix the flaky login test', work_kind: 'small_fix', pick,
      opening: harnessDefault, memory_level: null, mode: 'auto' };
    sessionStorage.setItem('factory.startBox.' + props.storeKey,
      JSON.stringify({ projectId: alpha.id, text: sent.text, kind: 'small_fix', pick, request: sent, receipt }));
    status = { ...status, state: 'open', work_kind: 'small_fix', pick, opening: harnessDefault };
    const inbox = (mode: WorkItemMode) => buildEntries(snapshot({
      work_items: [workItem(1, { id: WORK_ITEM_ID, project_id: alpha.id, state: 'draft', flow_step: 'start_work', mode })],
    }));
    const view = render(<InboxEntriesProvider value={inbox('manual')}><FactoryStartBox {...props} /></InboxEntriesProvider>);
    await waitFor(() => expect(readFirstStart).toHaveBeenCalled());
    expect(modePill()).toHaveTextContent(/^Mode: Manual$/);
    view.rerender(<InboxEntriesProvider value={inbox('auto')}><FactoryStartBox {...props} /></InboxEntriesProvider>);
    expect(modePill()).toHaveTextContent(/^Mode: Auto$/);
  });
});

describe("the Start box and Factory's project", () => {
  const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
  const twoProjects = { ...props, projects: [alpha, beta] };
  const chip = () => screen.getByRole('combobox', { name: 'Project' });

  it("makes the chip's pick Factory's project", () => {
    render(<FactoryStartBox {...twoProjects} />);
    fireEvent.change(chip(), { target: { value: beta.id } });
    expect(readFactoryProject(props.storeKey)).toBe(beta.id);
  });

  it("opens on Factory's project, not the project it was handed or its own blank draft's", () => {
    const view = render(<FactoryStartBox {...twoProjects} />);
    expect(chip()).toHaveValue(alpha.id);
    view.unmount();
    localStorage.setItem('factory.project.' + props.storeKey, beta.id);
    render(<FactoryStartBox {...twoProjects} />);
    expect(chip()).toHaveValue(beta.id);
  });

  it('follows a pick made elsewhere while it holds nothing the user wrote', () => {
    render(<FactoryStartBox {...twoProjects} />);
    act(() => { pickFactoryProject(props.storeKey, beta.id); });
    expect(chip()).toHaveValue(beta.id);
  });

  it('keeps its project once the user wrote in it, and for a project it does not offer', () => {
    render(<FactoryStartBox {...twoProjects} />);
    fireEvent.change(description(), { target: { value: 'Document the interface' } });
    act(() => { pickFactoryProject(props.storeKey, beta.id); });
    expect(chip()).toHaveValue(alpha.id);
    cleanup();
    sessionStorage.clear();
    render(<FactoryStartBox {...props} />);
    act(() => { pickFactoryProject(props.storeKey, beta.id); });
    expect(chip()).toHaveValue(alpha.id);
  });

  it("moves the other Start box with the chip's pick, and leaves another account's alone", () => {
    render(<>
      <FactoryStartBox {...twoProjects} />
      <FactoryStartBox {...twoProjects} standalone />
      <FactoryStartBox {...twoProjects} storeKey="user2/project1" />
    </>);
    const [welcome, tab, other] = screen.getAllByRole('combobox', { name: 'Project' });
    fireEvent.change(tab, { target: { value: beta.id } });
    expect(welcome).toHaveValue(beta.id);
    expect(other).toHaveValue(alpha.id);
  });
});
