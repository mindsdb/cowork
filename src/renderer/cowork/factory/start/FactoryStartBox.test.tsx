import { START_HARNESSES, WORK_KINDS, type FactoryStartReceipt, type StartHarness, type UnlinkedTicket, type WorkItemMode } from '../../../../shared/factory-contract';
import { CHORD_PLATFORMS, runOn } from '../../../../../tests/helpers/chordPlatforms';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { writeFileSync } from 'node:fs';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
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
import type { ResolvedStartPrefill } from './firstStart';
import { createStartWorkItem, PrFixRefused, readStartPrefill, StartCreateRefused, StartModeChanged, StartTicketsUnlinked } from './startRequest';
import { useStartPrefill } from './useStartPrefill';
import { markWorkItemRead } from '../workItems';
import { prepareWithCoordinator } from '../coordinator/askCoordinator';
import { sharedTranslator } from '../../../lib/i18n';
import askFirstFile from './askFirstMatrix.json';
import askFirstBase from './askFirstMatrix.start_box.base-3b8ac1177.json';

const host = vi.hoisted(() => ({ supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(), launch: vi.fn() }));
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
vi.mock('../workItems', async actual => ({ ...await actual<typeof import('../workItems')>(), markWorkItemRead: vi.fn() }));
vi.mock('../coordinator/askCoordinator', () => ({ prepareWithCoordinator: vi.fn() }));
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
const projects = [alpha];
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
  sessionStorage.clear();
  localStorage.clear();
  host.supportsEngine.mockReturnValue(true);
  host.supportsHostedClaude.mockReturnValue(true);
  cliVersions.mockResolvedValue({ claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'not_installed' } });
  fetchProject.mockResolvedValue({ resources: [{ kind: 'repository', local_path: '/work/project' }] });
  vi.mocked(markWorkItemRead).mockResolvedValue();
  vi.mocked(prepareWithCoordinator).mockResolvedValue();
  vi.mocked(readStartPrefill).mockResolvedValue(harnessDefault);
  vi.mocked(createStartWorkItem).mockResolvedValue(receipt);
});

const description = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: /describe the work/i });
const create = () => screen.getByRole('button', { name: /^Create$/ });
const savedDraft = () => JSON.parse(sessionStorage.getItem('factory.startTab.' + props.storeKey) || 'null');
const kindGroup = () => screen.getByRole('group', { name: 'What kind of work?' });
const kindChip = (name: string) => within(kindGroup()).getByRole('button', { name });
const pressedChip = () => within(kindGroup()).getByRole('button', { pressed: true });
const moreKinds = () => within(kindGroup()).getByRole('combobox');
const noKindLead = 'With no kind picked, Plan proposes one as it hands off, and you can change it on the work item\u2019s page.';
const leadOverBox = () => screen.queryByText(noKindLead);
/* Why Create is off, which Create's tooltip says and the box names as its description. */
const offText = 'Describe the work to create it.';
const offProject = 'Pick a project to create the work item.';
/* A kind's row in the menu, whose name starts with the kind and goes on with its agents. */
const kindRow = (label: string) => screen.getByRole('option', { name: new RegExp('^' + label, 'i') });
async function choose(label: string) {
  const user = userEvent.setup();
  const button = within(kindGroup()).queryByRole('button', { name: label });
  if (button) return user.click(button);
  await user.click(moreKinds());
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
  await waitFor(() => expectTurnedOn(create()));
}

describe('Factory Start', () => {
  /* Desktop main says whether Factory has an account (useFactoryAccount).
     Only its signed-out answer turns Create off and offers Sign in. */
  describe('while Factory is signed out', () => {
    const realRead = platformHost.getFactoryAccountState;
    const realFollow = platformHost.onFactoryAccountChanged;
    afterEach(() => {
      Object.assign(platformHost, { getFactoryAccountState: realRead, onFactoryAccountChanged: realFollow });
      act(() => setFactoryServiceAnswering(true));
    });
    const SIGN_IN_LINE = 'Sign in to Cowork to create a work item.';
    /* The line under the box; Create's tooltip says the same words. */
    const signInLine = () => document.querySelector<HTMLElement>('p[data-factory-signed-out]');

    it('turns Create off and offers Sign in under the box, until main says signed in', async () => {
      const account = fakeFactoryAccount('signed_out');
      Object.assign(platformHost, account.host);
      const signIn = vi.fn();
      render(<FactorySignInProvider signIn={signIn}><FactoryStartBox {...props} /></FactorySignInProvider>);
      fireEvent.change(description(), { target: { value: 'Fix the export' } });
      await choose('Small fix');
      await waitFor(() => expect(signInLine()).toHaveTextContent(SIGN_IN_LINE + ' Sign in'));
      expect(signInLine()).toBeVisible();
      expectTurnedOff(create());
      expect(description()).toHaveAccessibleDescription(SIGN_IN_LINE);
      await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      expect(signIn).toHaveBeenCalledOnce();
      expect(createStartWorkItem).not.toHaveBeenCalled();

      await act(async () => { account.push('signed_in'); });
      await waitFor(() => expectTurnedOn(create()));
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
      expectTurnedOff(create());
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
      await waitFor(() => expectTurnedOn(create()));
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
      await waitFor(() => expectTurnedOn(create()));
      expect(vi.mocked(readStartPrefill).mock.calls.length).toBe(reads + 1);
      expect(screen.queryByText(t('startBox.prefillUnavailable'), { exact: false })).toBeNull();
    });

    it("keeps the starting picks it holds when Cowork's service answers after a gap, and reads them no more", async () => {
      render(<FactoryStartBox {...props} />);
      await fill('Fix the export');
      await waitFor(() => expectTurnedOn(create()));
      const reads = vi.mocked(readStartPrefill).mock.calls.length;
      act(() => setFactoryServiceAnswering(false));
      act(() => setFactoryServiceAnswering(true));
      await act(async () => {});
      expect(vi.mocked(readStartPrefill).mock.calls.length).toBe(reads);
      expectTurnedOn(create());
    });

    it.each([['signed in', 'signed_in' as const], ['not known yet', null]])('offers no Sign in while the account is %s', async (_case, state) => {
      Object.assign(platformHost, fakeFactoryAccount(state).host);
      render(<FactorySignInProvider signIn={vi.fn()}><FactoryStartBox {...props} /></FactorySignInProvider>);
      await fill('Fix the export');
      await act(async () => {});
      expect(signInLine()).toBeNull();
      expect(screen.queryByText(SIGN_IN_LINE)).toBeNull();
      expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
      expectTurnedOn(create());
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
      expect(connect.compareDocumentPosition(create()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByText(/Linear isn’t connected/)).toHaveTextContent(/Connect Apps and Data.*team key/);
      expectTurnedOn(create());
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
      expectTurnedOn(create());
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
      expectTurnedOn(create());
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
      expectTurnedOn(create());
    });

    it('opens project connections for a project with more than one selected Linear account', async () => {
      vi.mocked(fetchFactoryProjectConnections).mockResolvedValue({
        ...selected, connections: [{ provider: 'linear', name: 'one' }, { provider: 'linear', name: 'two' }],
      });
      render(<FactoryStartBox {...props} {...setup} connectors={[{ engine: 'linear', name: 'one' }, { engine: 'linear', name: 'two' }]} />);
      await fill(ticket);
      expect(await screen.findByRole('button', { name: 'Open project connections' })).toBeVisible();
      expectTurnedOn(create());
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
      fireEvent.click(create());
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

  it('opens Skills from the kind menu and preserves the draft', async () => {
    const openSkills = vi.fn();
    const view = render(<FactoryStartBox {...props} onOpenSkills={openSkills} />);
    await fill('Finish the docs', 'Docs');
    await userEvent.click(moreKinds());
    const options = within(screen.getByRole('listbox')).getAllByRole('option');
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
    render(<FactoryStartBox {...props} onOpenSkills={openSkills} />);
    expect(description()).toHaveValue('Finish the docs');
    expect(moreKinds()).toHaveTextContent(/^Docs$/);
    expect(moreKinds()).toHaveAttribute('aria-current', 'true');
    expect(createStartWorkItem).not.toHaveBeenCalled();
  });

  it('keeps an unsent draft through a reload and creates only on the next explicit click', async () => {
    const onOpenItem = vi.fn();
    const title = " flaky login $(id) \"quoted\" 'single'  ";
    const first = render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    fireEvent.change(description(), { target: { value: title } });
    expectTurnedOff(create());
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Effort' })).toBeDisabled();
    await choose('Small fix');
    first.unmount();
    render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    expect(description()).toHaveValue(title);
    await waitFor(() => expectTurnedOn(create()));
    expect(createStartWorkItem).not.toHaveBeenCalled();
    fireEvent.keyDown(description(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledWith(WORK_ITEM_ID));
    expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith({
      request_id: expect.any(String), project_id: alpha.id, text: title, work_kind: 'small_fix',
      pick: { model: null, effort: null, ultracode: false }, opening: harnessDefault, memory_level: null, coordinator_prepares: true, shown_mode: 'manual', shown_ticket_refs: [],
    }, expect.any(AbortSignal), 'alpha');
    expect(description()).toHaveValue('');
    expect(pressedChip()).toHaveAccessibleName('Plan decides');
    expect(leadOverBox()).toBeNull();
    expectTurnedOff(create());
  });

  it("marks the new work item read through its create's last event, so its own opening shows no New", async () => {
    const onOpenItem = vi.fn();
    render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    await fill('Fix the flaky login test');
    fireEvent.click(create());
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledWith(WORK_ITEM_ID));
    expect(markWorkItemRead).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID, receipt.last_seq);
  });

  it('logs a read of the new work item that fails, and still opens it', async () => {
    const refused = new Error('read refused');
    vi.mocked(markWorkItemRead).mockRejectedValueOnce(refused);
    const onOpenItem = vi.fn();
    render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    await fill('Fix the flaky login test');
    fireEvent.click(create());
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledWith(WORK_ITEM_ID));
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
    await waitFor(() => expectTurnedOn(create()));
    expect(screen.getByRole('combobox', {name: 'Model'})).toHaveTextContent(/sonnet/i);
    await act(async () => finishAlpha(harnessDefault));
    expect(screen.getByRole('combobox', {name: 'Model'})).toHaveTextContent(/sonnet/i);
    await expectPickSource(t('startBox.prefillSource.kind_of_work_table'));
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
    expectTurnedOff(create());
    fireEvent.change(screen.getByRole('combobox', {name: 'Project'}), {target: {value: beta.id}});
    await waitFor(() => expectTurnedOn(create()));
    const model = () => screen.getByRole('combobox', {name: 'Model'});
    expect(model()).toHaveTextContent(/sonnet/i);
    expect(screen.getByRole('button', {name: 'Effort'})).toHaveTextContent(/low/i);
    await expectPickSource(t('startBox.prefillSource.kind_of_work_table'));
    await userEvent.click(model());
    await userEvent.click(await screen.findByRole('option', { name: /^opus$/i }));
    await act(async () => finishAlpha(harnessDefault));
    expect(model()).toHaveTextContent(/opus/i);
    view.unmount();
    vi.mocked(readStartPrefill).mockClear();
    render(<FactoryStartBox {...twoProjects} />);
    await waitFor(() => expectTurnedOn(create()));
    /* Create waits for the read, which gives the Mode pill the kind's mode, and the edited picks stay. */
    await waitFor(() => expect(readStartPrefill).toHaveBeenCalled());
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({
      project_id: beta.id, work_kind: 'docs', opening: docsRow, pick: {model: 'opus', effort: 'low', ultracode: false},
    });
  });

  it('holds Create on a failed lookup, then applies the result of Retry without creating anything', async () => {
    vi.mocked(readStartPrefill).mockResolvedValueOnce(harnessDefault).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(docsRow);
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), {target: {value: 'Docs'}});
    await choose('Docs');
    expect(await screen.findByRole('alert')).toHaveTextContent(t('startBox.prefillUnavailable'));
    expectTurnedOff(create());
    await userEvent.click(screen.getByRole('button', {name: t('startBox.retry')}));
    await waitFor(() => expectTurnedOn(create()));
    expect(screen.getByRole('combobox', {name: 'Model'})).toHaveTextContent(/sonnet/i);
    expect(createStartWorkItem).not.toHaveBeenCalled();
  });

  it('restores an unsent pick saved before drafts stored their opening', async () => {
    const pick = { model: 'claude-sonnet-5-5', effort: 'low', ultracode: false };
    sessionStorage.setItem('factory.startTab.' + props.storeKey,
      JSON.stringify({ projectId: alpha.id, text: 'Write the guide', kind: 'docs', pick, request: null }));
    vi.mocked(readStartPrefill).mockResolvedValue(docsRow);
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(create()));
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent(/sonnet/i);
    await expectPickSource(t('startBox.prefillSource.harness_default'));
    /* Create waits for the read, which gives the Mode pill the kind's mode, and the edited picks stay. */
    await waitFor(() => expect(readStartPrefill).toHaveBeenCalled());
    await userEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledWith(
      expect.objectContaining({ pick, opening: harnessDefault }), expect.any(AbortSignal), 'alpha'));
  });

  it('restores an engine model and effort edited before drafts stored their opening', async () => {
    host.supportsEngine.mockReturnValue(true);
    const pick = { harness: 'codex_engine', model: 'gpt-sol-6-1', effort: 'high', ultracode: false };
    sessionStorage.setItem('factory.startTab.' + props.storeKey, JSON.stringify({
      projectId: alpha.id, kind: 'tests', text: 'Add regression tests', pick, request: null,
    }));
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(create()));
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('High');
    /* Create waits for the read, which gives the Mode pill the kind's mode, and the edited picks stay. */
    await waitFor(() => expect(readStartPrefill).toHaveBeenCalled());
    await userEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({
      pick, opening: { ...harnessDefault, prefill: { ...harnessDefault.prefill, harness: 'codex_engine', launch_mode: null } },
    }), expect.any(AbortSignal), 'alpha');
  });

  it('clears unsupported effort from the submitted pick while retaining the Haiku opening', async () => {
    const model = 'claude-haiku-4-5';
    const opening: ResolvedStartPrefill = { ...docsRow, prefill: { ...docsRow.prefill, model, effort: 'high' } };
    vi.mocked(readStartPrefill).mockResolvedValue(opening);
    render(<FactoryStartBox {...props} />);
    await fill('Write the API guide', 'Docs');
    expect(screen.queryByRole('button', { name: 'Effort' })).toBeNull();
    await userEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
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
    await userEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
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
    await userEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({
      opening, pick: { harness: 'codex_engine', model: 'gpt-sol-6-1', effort: null, ultracode: false },
    }), expect.any(AbortSignal), 'alpha');
  });

  it('keeps an agent chosen before selecting a kind and waits for that harness’s opening', async () => {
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
    expectTurnedOff(create());
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    await act(async () => finish(testsRow));
    expectTurnedOn(create());
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('Medium');
  });

  it('opens the saved Max from Settings and creates on the engine at the selected Ultra', async () => {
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
    await userEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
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
    await userEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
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
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({
      opening: testsRow, pick: {harness: 'codex_engine', model: 'gpt-other', effort: null, ultracode: false},
    });
  });

  /* Plan writes no code, so its Start box reads no setting, even where
     the user's settings file is unusable or the Project runs on Full access. */
  it.each([
    ['Claude Code', harnessDefault, 'Small fix'],
    ['the engine', testsRow, 'Tests'],
  ] as const)('shows no permission line and no warning for Plan on %s', async (_, opening, kind) => {
    fetchProject.mockResolvedValue({ resources: [{ kind: 'repository', local_path: '/work/project' }], permission_mode: 'full_access' });
    vi.mocked(readStartPrefill).mockResolvedValue(opening);
    const { container } = render(<FactoryStartBox {...props} />);
    await fill('Test the renderer', kind);
    expect(container.querySelector('[data-factory-permission]')).toBeNull();
    expect(screen.queryByText(/Permissions:|Inbox gets no|runs without|can’t start until you fix it/)).toBeNull();
  });

  it.each([true, false])('creates General on its Anton row, including on a service-only desktop (terminal tabs: %s)', async hosted => {
    host.supportsHostedClaude.mockReturnValue(hosted);
    const opening: ResolvedStartPrefill = { ...testsRow,
      prefill: { ...testsRow.prefill, harness: 'anton', model: 'claude-sonnet-5-5' } };
    vi.mocked(readStartPrefill).mockResolvedValue(opening);
    const onOpenItem = vi.fn();
    render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    await fill('Check the General work item', 'General');
    expect(screen.getByRole('button', { name: /^Agents Anton/ })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('Medium');
    fireEvent.click(create());
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledOnce());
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
    await waitFor(() => expectTurnedOn(create()));
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Default effort' }));
    expect(screen.queryByRole('button', { name: 'Effort' })).toBeNull();
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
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

  it('keeps the model and effort over the new harness\u2019s saved default on a switch, through a reload and into the Create, and back again', async () => {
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
      await waitFor(() => expectTurnedOn(create()));
    };
    const expectPicks = () => {
      expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Opus 5.5');
      expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('High');
    };
    await selectHarness('Claude · MindsHub');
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
    await waitFor(() => expectTurnedOn(create()));
    expect(screen.getByRole('button', { name: 'Agents Codex · MindsHub' })).toBeVisible();
    expectPicks();
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({
      opening: saved, pick: { harness: 'codex_engine', model: 'opus-5-5', effort: 'high', ultracode: false },
    });
  });

  it('leaves a model kept for the engine out of a build without the engine', async () => {
    const draft = { projectId: alpha.id, text: 'Answer the question', kind: 'general', selectedHarness: 'codex_engine', request: null,
      pick: { harness: 'codex_engine', model: 'opus-5-5', effort: 'high', ultracode: false }, ownPicks: { model: true, effort: true } };
    sessionStorage.setItem('factory.startTab.' + props.storeKey, JSON.stringify(draft));
    host.supportsEngine.mockReturnValue(false);
    vi.mocked(readStartPrefill).mockResolvedValue(docsRow);
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(create()));
    expect(screen.getByRole('combobox', { name: 'Model' })).toHaveTextContent('Sonnet 5.5');
  });

  it('shows the common kinds and reserves More for the other kinds with their agents', async () => {
    const user = userEvent.setup();
    render(<FactoryStartBox {...props} />);
    expect(within(kindGroup()).getAllByRole('button').map(button => button.textContent)).toEqual([
      'Plan decides', 'Feature', 'Small fix', 'Debug', 'PR review', 'Security', 'General',
    ]);
    const build = 'Plan → Build → Review';
    expect(kindChip('Feature')).toHaveAttribute('title', build);
    expect(kindChip('Small fix')).toHaveAttribute('title', build);
    expect(kindChip('Security')).toHaveAttribute('title', build);
    expect(kindChip('Debug')).toHaveAttribute('title', 'Plan → Debug → Review');
    expect(kindChip('General')).toHaveAttribute('title', 'Plan → Answer');
    expect(kindChip('PR review')).toHaveAttribute('title', 'PR review');
    expect(moreKinds()).toHaveAccessibleName('More');
    expect(moreKinds()).toHaveTextContent(/^More$/);
    await user.click(moreKinds());
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map(option => option.textContent)).toEqual([
      'Fix my PR' + 'Review', 'Refactor' + build, 'Tests' + build, 'Docs' + build,
      'Dependency update' + build, 'Ops' + build, 'Architecture' + build,
    ]);
    await user.click(kindRow('Dependency update'));
    expect(savedDraft()).toMatchObject({ kind: 'dependency_update' });
    expect(moreKinds()).toHaveAccessibleName('Dependency update');
    expect(moreKinds()).toHaveTextContent(/^Dependency update$/);
    expect(moreKinds()).toHaveAttribute('aria-current', 'true');
    expect(within(kindGroup()).queryByRole('button', { pressed: true })).toBeNull();
    await user.click(moreKinds());
    expect(kindRow('Dependency update')).toHaveAttribute('aria-selected', 'true');
    await user.click(kindRow('Docs'));
    expect(moreKinds()).toHaveTextContent(/^Docs$/);
    await user.click(kindChip('Security'));
    expect(pressedChip()).toHaveAccessibleName('Security');
    expect(moreKinds()).toHaveTextContent(/^More$/);
    expect(moreKinds()).not.toHaveAttribute('aria-current', 'true');
    expect(screen.queryByText(/^Three agents/)).toBeNull();
  });

  it.each([
    ['Feature', 'feature'], ['Small fix', 'small_fix'], ['Debug', 'debug'],
    ['PR review', 'pr_review'], ['Security', 'security'], ['General', 'general'],
  ])('picks %s in one click and sends its kind on Create', async (label, kind) => {
    const user = userEvent.setup();
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Check the login change' } });
    await user.click(kindChip(label));
    expect(pressedChip()).toHaveAccessibleName(label);
    expect(savedDraft()).toMatchObject({ kind });
    await waitFor(() => expectTurnedOn(create()));
    await user.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ work_kind: kind }), expect.any(AbortSignal), 'alpha'));
  });

  it('moves the pick and focus together with the arrows and leaves the group with one Tab', async () => {
    const user = userEvent.setup();
    render(<FactoryStartBox {...props} />);
    await user.click(kindChip('PR review'));
    await user.keyboard('{Alt>}{ArrowRight}{/Alt}');
    expect(pressedChip()).toHaveAccessibleName('PR review');
    expect(pressedChip()).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(pressedChip()).toHaveAccessibleName('Security');
    expect(pressedChip()).toHaveFocus();
    expect(savedDraft()).toMatchObject({ kind: 'security' });
    await user.keyboard('{ArrowLeft}');
    expect(pressedChip()).toHaveAccessibleName('PR review');
    expect(pressedChip()).toHaveFocus();
    await user.tab();
    expect(description()).toHaveFocus();
    await user.tab({ shift: true });
    expect(pressedChip()).toHaveFocus();
  });

  describe('with a model picked before the kind', () => {
    const model = () => screen.getByRole('combobox', { name: 'Model' });
    async function pickOpus() {
      const user = userEvent.setup();
      render(<FactoryStartBox {...props} />);
      fireEvent.change(description(), { target: { value: 'Check the login' } });
      await waitFor(() => expect(model()).toBeEnabled());
      await user.click(model());
      await user.click(await screen.findByRole('option', { name: /^opus$/i }));
      expect(savedDraft()).toMatchObject({ kind: null, pick: { model: 'opus' } });
      return user;
    }

    it('keeps it on the kind the arrows stop on, as a click there does', async () => {
      const user = await pickOpus();
      await user.click(kindChip('Security'));
      const clicked = savedDraft();
      expect(clicked).toMatchObject({ kind: 'security', pick: { model: 'opus' } });
      cleanup();
      sessionStorage.clear();

      const keys = await pickOpus();
      act(() => kindChip('Plan decides').focus());
      await keys.keyboard('{ArrowRight>5/}');
      expect(pressedChip()).toHaveAccessibleName('Security');
      expect(savedDraft()).toEqual(clicked);
      expect(model()).toHaveTextContent(/opus/i);
    });

    it('keeps it on a step to another kind and back', async () => {
      const user = await pickOpus();
      const before = savedDraft();
      act(() => kindChip('Plan decides').focus());
      await user.keyboard('{ArrowRight}{ArrowLeft}');
      expect(savedDraft()).toEqual(before);
    });

    it('keeps it on a kind picked from More that the arrows reached', async () => {
      const user = await pickOpus();
      act(() => kindChip('Plan decides').focus());
      await user.keyboard('{ArrowRight>7/}');
      expect(moreKinds()).toHaveFocus();
      await user.keyboard('{Enter}');
      await user.click(await screen.findByRole('option', { name: /^Docs/ }));
      expect(savedDraft()).toMatchObject({ kind: 'docs', pick: { model: 'opus' } });
    });

    it('drops it on the next kind once focus has left the kinds', async () => {
      const user = await pickOpus();
      act(() => kindChip('Plan decides').focus());
      await user.keyboard('{ArrowRight}');
      expect(savedDraft()).toMatchObject({ kind: 'feature', pick: { model: 'opus' } });
      await user.tab();
      await user.tab({ shift: true });
      await user.keyboard('{ArrowRight}');
      expect(savedDraft()).toMatchObject({ kind: 'small_fix', pick: { model: null } });
    });

    it('keeps a change made between two steps', async () => {
      const user = await pickOpus();
      act(() => kindChip('Plan decides').focus());
      await user.keyboard('{ArrowRight}');
      fireEvent.change(description(), { target: { value: 'Check the login change' } });
      await user.keyboard('{ArrowRight}');
      expect(savedDraft()).toMatchObject({ kind: 'small_fix', text: 'Check the login change' });
    });
  });

  it('keeps the pick when focus reaches More and returns focus there on Escape', async () => {
    const user = userEvent.setup();
    render(<FactoryStartBox {...props} />);
    await user.click(kindChip('General'));
    await user.keyboard('{ArrowRight}');
    expect(moreKinds()).toHaveFocus();
    expect(pressedChip()).toHaveAccessibleName('General');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('listbox')).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(moreKinds()).toHaveFocus());
    expect(pressedChip()).toHaveAccessibleName('General');
    expect(savedDraft()).toMatchObject({ kind: 'general' });
    expect(createStartWorkItem).not.toHaveBeenCalled();
  });

  it('lists aliases on a personal sign-in and the catalog’s newest versions on MindsHub', async () => {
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
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map(option => option.textContent)).toEqual(['Default model', 'Fable', 'Opus', 'Sonnet', 'Haiku']);
    await user.click(screen.getByRole('option', { name: 'Sonnet' }));
    expect(model).toHaveTextContent(/^Sonnet$/);
    view.unmount();
    sessionStorage.clear();

    /* MindsHub's catalog names pinned models without the maker, beside their moving aliases. */
    const hub = [
      { id: 'opus', name: 'Claude Opus' }, { id: 'opus-5-5', name: 'Claude Opus 5.5' }, { id: 'opus-5', name: 'Claude Opus 5' },
      { id: 'sonnet', name: 'Claude Sonnet' }, { id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' },
      { id: 'fable', name: 'Claude Fable' }, { id: 'fable-5-1', name: 'Claude Fable 5.1' }, { id: 'fable-5-2', name: 'Claude Fable 5.2' },
      { id: 'haiku', name: 'Claude Haiku' }, { id: 'haiku-5-5', name: 'Claude Haiku 5.5' },
    ];
    vi.mocked(readStartPrefill).mockResolvedValue({ ...harnessDefault, prefill: { ...harnessDefault.prefill, launch_mode: 'mindshub' } });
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
    vi.mocked(readStartPrefill).mockResolvedValue(harnessDefault);

    render(<FactoryStartBox {...props} />);
    await choose('General');
    const fallback = await screen.findByRole('combobox', { name: 'Model' });
    await waitFor(() => expect(fallback).toBeEnabled());
    await user.click(fallback);
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map(option => option.textContent)).toEqual(['Default model', 'Fable', 'Opus', 'Sonnet', 'Haiku']);
  });

  it('shows the board\'s example as its placeholder, and names unset picks Model and Effort', async () => {
    render(<FactoryStartBox {...props} embedded />);
    expect(description()).toHaveAttribute('placeholder', 'Fix the flaky login test');
    expect(await screen.findByRole('combobox', { name: 'Model' })).toHaveTextContent(/^Model$/);
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^Effort$/);
  });

  it('leaves the heading to the page it sits in when embedded', () => {
    const view = render(<FactoryStartBox {...props} />);
    expect(screen.getByRole('heading', { level: 1, name: 'New work item' })).toBeInTheDocument();
    view.unmount();
    render(<FactoryStartBox {...props} embedded />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(description()).toBeInTheDocument();
  });

  it('takes the caret once for each focus request', () => {
    const first = {};
    const view = render(<><button>Tab strip</button><FactoryStartBox {...props} embedded focusRequest={first} /></>);
    expect(description()).toHaveFocus();
    screen.getByRole('button', { name: 'Tab strip' }).focus();
    view.rerender(<><button>Tab strip</button><FactoryStartBox {...props} embedded focusRequest={null} /></>);
    view.rerender(<><button>Tab strip</button><FactoryStartBox {...props} embedded focusRequest={first} /></>);
    expect(screen.getByRole('button', { name: 'Tab strip' })).toHaveFocus();
    view.rerender(<><button>Tab strip</button><FactoryStartBox {...props} embedded focusRequest={{}} /></>);
    expect(description()).toHaveFocus();
  });

  it('lists who can run PR review with each one’s help', async () => {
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
  });
});

it('only unlocks the form on a definitive rejection of its first attempt', async () => {
  vi.mocked(createStartWorkItem).mockRejectedValueOnce(new StartCreateRefused('Choose a valid project'));
  render(<FactoryStartBox {...props} />);
  await fill('Review');
  fireEvent.click(create());
  expect(await screen.findByRole('alert')).toHaveTextContent('Choose a valid project');
  expect(description()).toBeEnabled();
  vi.mocked(createStartWorkItem).mockRejectedValueOnce(new Error('Lost response'))
    .mockRejectedValueOnce(new StartCreateRefused('Sign in'));
  // The rejection unlocks the draft before the new read of its start picks settles.
  await waitFor(() => expectTurnedOn(create()));
  fireEvent.click(create());
  /* Wait for the lost attempt to be sent and settled, so the next click
     isn't swallowed by a request still in flight on a slow runner. */
  await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(2));
  await waitFor(() => expectTurnedOn(create()));
  fireEvent.click(create());
  await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(3));
  await screen.findByRole('alert');
  await waitFor(() => expect(description()).toBeDisabled());
  const calls = vi.mocked(createStartWorkItem).mock.calls;
  expect(calls[2][0]).toEqual(calls[1][0]);
  await userEvent.click(screen.getByRole('button', {name:'Write another work item'}));
  expect(description()).toHaveValue('');
  await fill('Different item');
  fireEvent.click(create());
  await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(4));
  expect(vi.mocked(createStartWorkItem).mock.calls[3][0].request_id).not.toBe(calls[1][0].request_id);
});

it.each([true, false])('creates on the Codex engine without a personal CLI (terminal tabs supported: %s)', async supported => {
  host.supportsHostedClaude.mockReturnValue(supported);
  host.supportsEngine.mockReturnValue(true);
  vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) =>
    harness === 'codex_engine' ? { ...harnessDefault, prefill: { ...harnessDefault.prefill, harness, launch_mode: null } } : harnessDefault);
  cliVersions.mockResolvedValue({ claude: { kind: 'not_installed' }, codex: { kind: 'not_installed' } });
  const onOpenItem = vi.fn();
  const user = userEvent.setup();
  render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
  fireEvent.change(description(), { target: { value: 'Trace the export' } });
  await choose('Feature');
  await user.click(screen.getByRole('button', { name: supported ? 'Agents Claude · your sign-in' : 'Agents Codex · MindsHub' }));
  const menu = await screen.findByRole('menu', { name: 'Who runs Plan' });
  /* Its row says how it is paid for, also where it is the one Codex path shown. */
  const codex = within(menu).getByRole('menuitemradio', { name: 'Codex · MindsHub' });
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
  await waitFor(() => expectTurnedOn(create()));
  await user.click(create());
  await waitFor(() => expect(onOpenItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID));
  expect(createStartWorkItem).toHaveBeenCalledWith(expect.objectContaining({ pick: { harness: 'codex_engine', model: null, effort: null, ultracode: false } }), expect.anything(), 'alpha');
});

describe('A Create with no kind', () => {
  const userDefault: ResolvedStartPrefill = { ...harnessDefault, prefill_source: 'user_default' };

  beforeEach(() => { vi.mocked(readStartPrefill).mockResolvedValue(userDefault); });

  it('opens on Plan decides, with the default picks and their source, and no flow', async () => {
    render(<FactoryStartBox {...props} />);
    expect(pressedChip()).toHaveAccessibleName('Plan decides');
    expect(leadOverBox()).toBeNull();
    await expectPickSource('Your default picks');
    expect(readStartPrefill).toHaveBeenCalledExactlyOnceWith(alpha.id, null, expect.any(AbortSignal), undefined);
    expect(screen.queryByText(/^Three agents/)).toBeNull();
    expect(screen.queryByText('Build')).toBeNull();
  });

  it('keeps the explanation of Plan decides on the chip in an embedded box', () => {
    render(<FactoryStartBox {...props} embedded />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(leadOverBox()).toBeNull();
    expect(kindChip('Plan decides')).toHaveAttribute('title', noKindLead);
  });

  it('creates with a project and a sentence, sends no kind, and opens on no kind again', async () => {
    const onOpenItem = vi.fn();
    render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    expect(screen.getByText(offText, { selector: '[role="status"]' })).toBeVisible();
    fireEvent.change(description(), { target: { value: 'Fix the export' } });
    await waitFor(() => expectTurnedOn(create()));
    expect(screen.queryByText(offText, { selector: '[role="status"]' })).toBeNull();
    fireEvent.click(create());
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledWith(WORK_ITEM_ID));
    expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith({
      request_id: expect.any(String), project_id: alpha.id, text: 'Fix the export', work_kind: null,
      pick: { model: null, effort: null, ultracode: false }, opening: userDefault, memory_level: null, coordinator_prepares: true, shown_mode: 'manual', shown_ticket_refs: [],
    }, expect.any(AbortSignal), 'alpha');
    expect(description()).toHaveValue('');
    expect(pressedChip()).toHaveAccessibleName('Plan decides');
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
    /* Creates, and answers the pick and the opening the request sent. */
    async function sent() {
      fireEvent.change(description(), { target: { value: 'Fix the export' } });
      await waitFor(() => expectTurnedOn(create()));
      fireEvent.click(create());
      await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
      const { pick, opening } = vi.mocked(createStartWorkItem).mock.calls[0][0];
      return { pick, opening };
    }

    beforeEach(() => { vi.mocked(readStartPrefill).mockResolvedValue(recommended); });

    it.each([true, false])('switches a loaded MindsHub release to personal Claude only for a family (family %s)', async family => {
      const opening: ResolvedStartPrefill = {
        prefill: { ...recommended.prefill, launch_mode: 'mindshub' }, prefill_source: 'kind_of_work_table',
        ...(family && { model_alias: 'opus' }),
      };
      vi.mocked(readStartPrefill).mockResolvedValue(opening);
      render(<FactoryStartBox {...props} {...catalog('opus-5-5')} />);
      await waitFor(() => expect(picks()).toEqual(['Opus 5.5', 'High']));
      await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Claude · your sign-in' }));
      expect(await sent()).toEqual({ pick: { model: family ? 'opus' : 'claude-opus-5-5', effort: 'high', ultracode: false }, opening });
    });

    it('follows a new MindsHub release after an effort edit on a resolved row', async () => {
      const opening: ResolvedStartPrefill = { prefill: { ...recommended.prefill, launch_mode: 'mindshub' },
        prefill_source: 'kind_of_work_table', model_alias: 'opus' };
      vi.mocked(readStartPrefill).mockResolvedValue(opening);
      const view = render(<FactoryStartBox {...props} {...catalog('opus-5-5')} />);
      await waitFor(() => expect(picks()).toEqual(['Opus 5.5', 'High']));
      await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Low' }));
      view.rerender(<FactoryStartBox {...props} {...catalog('opus-5-7')} />);
      await waitFor(() => expect(picks()).toEqual(['Opus 5.7', 'Low']));
      expect((await sent()).pick).toMatchObject({ model: 'claude-opus-5-7', effort: 'low', launch_mode: 'mindshub' });
    });

    it('keeps the recommended family at High without a kind and sends a personally chosen family as an alias', async () => {
      const opening = { ...recommended, prefill: { ...recommended.prefill, model: 'opus' } };
      vi.mocked(readStartPrefill).mockResolvedValue(opening);
      render(<FactoryStartBox {...props} {...catalog('opus-5-6')} />);
      await expectPickSource('Recommended for this harness');
      expect(picks()).toEqual(['Opus', 'High']);
      await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
      await userEvent.click(screen.getByRole('option', { name: 'Sonnet' }));
      expect(await sent()).toEqual({ pick: { model: 'sonnet', effort: 'high', ultracode: false }, opening });
    });

    it('resolves a recommended alias on switching to MindsHub without replacing the original opening', async () => {
      const opening = { ...recommended, prefill: { ...recommended.prefill, model: 'opus' } };
      vi.mocked(readStartPrefill).mockResolvedValue(opening);
      render(<FactoryStartBox {...props} {...catalog('opus-5-7')} />);
      await expectPickSource('Recommended for this harness');
      await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Claude · MindsHub' }));
      await expectPickSource('Recommended for this harness');
      expect(picks()).toEqual(['Opus 5.7', 'High']);
      expect(await sent()).toEqual({ pick: { launch_mode: 'mindshub', model: 'claude-opus-5-7', effort: 'high', ultracode: false }, opening });
    });

    it('keeps the recommended family after editing effort on MindsHub and returning to a personal sign-in', async () => {
      const opening = { ...recommended, prefill: { ...recommended.prefill, model: 'opus' } };
      vi.mocked(readStartPrefill).mockResolvedValue(opening);
      render(<FactoryStartBox {...props} {...catalog('opus-5-7')} />);
      await expectPickSource('Recommended for this harness');
      await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Claude · MindsHub' }));
      await waitFor(() => expect(picks()).toEqual(['Opus 5.7', 'High']));
      await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Low' }));
      expect(picks()).toEqual(['Opus 5.7', 'Low']);
      await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Claude · your sign-in' }));
      expect(picks()).toEqual(['Opus', 'Low']);
      expect(await sent()).toEqual({ pick: { model: 'opus', effort: 'low', ultracode: false }, opening });
    });

    it('resolves a chosen family on MindsHub after changing projects', async () => {
      const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
      render(<FactoryStartBox {...props} projects={[alpha, beta]} {...catalog('opus-5-5')} />);
      await waitFor(() => expect(picks()).toEqual(['Opus 5.5', 'High']));
      await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
      await userEvent.click(screen.getByRole('option', { name: 'Opus' }));
      expect(picks()).toEqual(['Opus', 'High']);
      await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
      await userEvent.click(screen.getByRole('menuitemradio', { name: 'Claude · MindsHub' }));
      fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: beta.id } });
      await waitFor(() => expect(picks()).toEqual(['Opus 5.5', 'High']));
      expect((await sent()).pick).toEqual({ launch_mode: 'mindshub', model: 'claude-opus-5-5', effort: 'high', ultracode: false });
    });

    it('opens on the recommended pick with its source, and creates on it as the opening', async () => {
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
    await waitFor(() => expectTurnedOn(create()));
    expect(screen.queryByText(offText, { selector: '[role="status"]' })).toBeNull();
  });

  /* The text carries the reason, and so do Create's description and its tooltip. */
  it('gives the reason Create is off as a status that describes the text', async () => {
    render(<FactoryStartBox {...props} initialProjectId={null} />);
    expect(screen.getByText(offProject, { selector: '[role="status"]' })).toHaveAttribute('role', 'status');
    expect(description()).toHaveAccessibleDescription(offProject);
    expect(create()).toHaveAccessibleDescription(offProject);
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: alpha.id } });
    expect(screen.getByText(offText, { selector: '[role="status"]' })).toHaveAttribute('role', 'status');
    expect(description()).toHaveAccessibleDescription(offText);
    fireEvent.change(description(), { target: { value: 'Fix the export' } });
    await waitFor(() => expectTurnedOn(create()));
    expect(description()).not.toHaveAttribute('aria-describedby');
  });

  it("opens Create's tooltip above Create, flush with its right edge, as the board draws it", async () => {
    render(<FactoryStartBox {...props} />);
    await userEvent.hover(create());
    const bubble = (await screen.findByText(offText, { ignore: '[role="status"], [hidden], [hidden] *' })).closest('[data-side]');
    expect(bubble).toHaveAttribute('data-side', 'top');
    expect(bubble).toHaveAttribute('data-align', 'end');
  });

  it("lets the keyboard reach a turned-off Create and open its tooltip, and a press there creates nothing", async () => {
    const user = userEvent.setup();
    render(<FactoryStartBox {...props} />);
    expect(create()).toHaveAttribute('aria-disabled', 'true');
    create().focus();
    expect(create()).toHaveFocus();
    expect(await screen.findByText(offText, { ignore: '[role="status"], [hidden], [hidden] *' })).toBeVisible();
    await user.keyboard('{Enter}');
    await user.click(create());
    expect(createStartWorkItem).not.toHaveBeenCalled();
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
    expect(moreKinds()).toHaveTextContent(/^Docs$/);
    expect(model()).toHaveTextContent(/opus/i);
    await expectPickSource('Your default picks');
    expect(screen.queryByText(t('startBox.prefillSource.kind_of_work_table'))).toBeNull();
    /* Docs' read gives only the Mode pill its mode: the picks stay the edit's. */
    await waitFor(() => expect(vi.mocked(readStartPrefill).mock.calls.map(call => call[1])).toContain('docs'));
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      work_kind: 'docs', pick: { model: 'opus', effort: null, ultracode: false }, opening: userDefault,
    }), expect.any(AbortSignal), 'alpha');
  });

  it('clears a kind from More with the Plan decides chip', async () => {
    const user = userEvent.setup();
    render(<FactoryStartBox {...props} />);
    await choose('Docs');
    expect(moreKinds()).toHaveTextContent(/^Docs$/);
    expect(readStartPrefill).toHaveBeenLastCalledWith(alpha.id, 'docs', expect.any(AbortSignal), undefined);
    await user.click(kindChip('Plan decides'));
    expect(moreKinds()).toHaveTextContent(/^More$/);
    expect(pressedChip()).toHaveAccessibleName('Plan decides');
    expect(leadOverBox()).toBeNull();
    expect(readStartPrefill).toHaveBeenLastCalledWith(alpha.id, null, expect.any(AbortSignal), undefined);
  });
});

/* The Start box sends no `ask_first` on any harness, since the work item's
   Mode sets the agent's permission at the go, and a request sent before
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
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(sentPick()).toStrictEqual({ model: null, effort: null, ultracode: false });
  });

  it("sends the kind's model and effort with no ask_first", async () => {
    vi.mocked(readStartPrefill).mockResolvedValue(docsRow);
    render(<FactoryStartBox {...props} />);
    await fill('Write the API guide', 'Docs');
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0].opening).toEqual(docsRow);
    expect(sentPick()).toStrictEqual({ model: 'claude-sonnet-5-5', effort: 'low', ultracode: false });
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
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(sentPick()).toStrictEqual({ harness, model: null, effort: null, ultracode: false });
    await waitFor(() => expect(description()).toHaveValue(''));
    await fill('Trace the import', 'Feature');
    await selectHarness(name);
    await waitFor(() => expectTurnedOn(create()));
    await selectHarness('Claude · your sign-in');
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(2));
    expect(sentPick(1)).toStrictEqual({ model: null, effort: null, ultracode: false });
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
  it('sends no ask_first on a Claude Code Create, and moves no Codex tab, engine or Anton cell from the base', async () => {
    type AskFirstView = { shown: 'pressed' | 'unpressed' | 'none'; detail: boolean; sent: boolean };
    const cells = askFirstFile.cells.filter(cell => cell.surface === 'start_box');
    const labels = { anton: 'Anton', codex_engine: 'Codex · MindsHub', codex_tab: 'Codex · your sign-in' } as const;
    cliVersions.mockResolvedValue({ claude: { kind: 'version', version: '2.1.322' }, codex: { kind: 'version', version: '0.173.0' } });
    const seen: Record<string, AskFirstView> = {};
    for (const cell of cells) {
      if (!START_HARNESSES.includes(cell.harness as StartHarness) || cell.action !== 'none') throw new Error('Bad ask-first cell ' + cell.id);
      const harness = cell.harness as StartHarness;
      sessionStorage.clear();
      vi.mocked(createStartWorkItem).mockClear();
      const opening: ResolvedStartPrefill = harness === 'claude_code' ? harnessDefault
        : { ...harnessDefault, prefill: { ...harnessDefault.prefill, harness, launch_mode: null } };
      vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, picked) => (picked ?? 'claude_code') === harness ? opening
        : harnessDefault);
      render(<FactoryStartBox {...props} />);
      await fill('Trace the export', 'Feature');
      if (harness !== 'claude_code') await selectHarness(labels[harness]);
      await waitFor(() => expectTurnedOn(create()));
      const button = screen.queryByRole('button', { name: 'Ask in the Inbox for this agent' });
      const shown = !button ? 'none' : button.getAttribute('aria-pressed') === 'true' ? 'pressed' : 'unpressed';
      const detail = screen.queryAllByText(/for this agent only\./).length > 0;
      fireEvent.click(create());
      await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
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
  const sentBody = (call = 0) => vi.mocked(createStartWorkItem).mock.calls[call][0];

  /* The window's part, as App.jsx and FactoryViewContent wire it: the request
     opens New work item on the page's project, whose box is keyed by
     that project, and only that box gets the opening. */
  function FactoryWindow({ startTab = null }: { startTab?: { projectId?: string } | null }) {
    const [tab, setTab] = useState(startTab);
    const [opening, setOpening] = useState<PageUpdateOpening | null>(null);
    usePageUpdateStart(props.storeKey, (projectId, next) => {
      setOpening(next);
      setTab({ projectId });
    });
    return tab
      ? <FactoryStartBox key={tab.projectId} {...props} projects={[alpha, beta]}
        initialProjectId={tab.projectId ?? alpha.id} pageUpdate={opening} />
      : <p>library</p>;
  }

  /* Picks the page's "Update it with an agent", which opens the Start box once
     the window's hook has seeded its draft. */
  async function requestUpdate() {
    await act(async () => { requestPageUpdate(target); });
  }

  async function createDocs() {
    await choose('Docs');
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalled());
  }

  it('opens an answered tray start line on its project and waits for Create', async () => {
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
    await createDocs();
    expect(sentBody()).toMatchObject({ project_id: beta.id, text: 'Document the login race' });
    expect(sentBody()).not.toHaveProperty('update_page_id');
    expect(sentBody()).not.toHaveProperty('work_item_id');
  });

  it('opens New work item with the page’s address typed in on its project, and sends nothing until Create', async () => {
    render(<FactoryWindow />);
    await requestUpdate();
    expect(description()).toHaveValue(target.address);
    expect(target.address).toBe('[Clock drift](library:' + pageId + ')');
    expect(project()).toHaveValue(beta.id);
    await choose('Docs');
    await waitFor(() => expectTurnedOn(create()));
    expect(createStartWorkItem).not.toHaveBeenCalled();
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith({
      request_id: expect.any(String), project_id: beta.id, text: target.address, work_kind: 'docs',
      pick: { model: null, effort: null, ultracode: false }, opening: harnessDefault, memory_level: null, coordinator_prepares: true,
      update_page_id: pageId, shown_mode: 'manual', shown_ticket_refs: [],
    }, expect.any(AbortSignal), 'beta');
  });

  it('moves focus to the description, with the caret after the page’s address', async () => {
    render(<FactoryWindow />);
    await requestUpdate();
    expect(description()).toHaveFocus();
    expect([(description() as HTMLTextAreaElement).selectionStart, (description() as HTMLTextAreaElement).selectionEnd])
      .toEqual([target.address.length, target.address.length]);
  });

  it('replaces New work item’s draft, even one that holds a sent request, with a fresh draft', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(new Error('Lost response'));
    render(<FactoryWindow startTab={{}} />);
    await fill('Fix the export');
    fireEvent.click(create());
    await screen.findByRole('button', { name: 'Write another work item' });
    expect(description()).toBeDisabled();
    await requestUpdate();
    expect(description()).toBeEnabled();
    expect(description()).toHaveValue(target.address);
    expect(project()).toHaveValue(beta.id);
    await createDocs();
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
    expect(moreKinds()).toHaveAccessibleName(keepsKind ? 'Docs' : 'More');
    await createDocs();
    expect(sentBody()).toMatchObject({
      project_id: beta.id, text: target.address + '\n\nMeasure the drift again', work_kind: 'docs', update_page_id: pageId,
    });
  });

  it('opens a new form in a New work item already on the page’s project, on each request', async () => {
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
    await createDocs();
    expect(sentBody()).toMatchObject({ project_id: beta.id, text: target.address + '\n\nSomething else', update_page_id: pageId });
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
      await createDocs();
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
      await createDocs();
      expect(sentBody()).toMatchObject({ project_id: beta.id, update_page_id: pageId });
    } finally {
      setItem.mockRestore();
    }
  });

  it('leaves the focus alone when New work item shows the same box again', async () => {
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
          ? <FactoryStartBox key={projectId} {...props} projects={[alpha, beta]}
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
    await createDocs();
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
    await createDocs();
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
    await createDocs();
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
    await createDocs();
    expect(sentBody()).toMatchObject({ project_id: beta.id, text: 'Re-measure ' + target.address });
    expect(sentBody()).not.toHaveProperty('update_page_id');
  });

  it('keeps the page through a kind change and a reload', async () => {
    const view = render(<FactoryWindow />);
    await requestUpdate();
    await choose('Feature');
    view.unmount();
    render(<FactoryStartBox {...props} projects={[alpha, beta]} />);
    expect(description()).toHaveValue(target.address);
    await createDocs();
    expect(sentBody()).toMatchObject({ project_id: beta.id, work_kind: 'docs', update_page_id: pageId });
  });

  it('drops the page with Write another work item', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(new Error('Lost response'));
    render(<FactoryWindow />);
    await requestUpdate();
    await choose('Docs');
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await userEvent.click(await screen.findByRole('button', { name: 'Write another work item' }));
    expect(description()).toHaveValue('');
    fireEvent.change(description(), { target: { value: target.address } });
    await createDocs();
    expect(sentBody(0)).toMatchObject({ update_page_id: pageId });
    expect(sentBody(1)).toMatchObject({ text: target.address });
    expect(sentBody(1)).not.toHaveProperty('update_page_id');
  });

  it('says why the sidecar refused a page that left the Library, and creates without the page on the next click', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(
      new StartCreateRefused(t('startBox.errors.updatePageNotFound'), 'update_page_not_found'));
    render(<FactoryWindow />);
    await requestUpdate();
    await choose('Docs');
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    expect(await screen.findByRole('alert'))
      .toHaveTextContent('This page is no longer in the Library. Remove its address to create the work item without it.');
    expect(description()).toBeEnabled();
    expect(savedDraft()).not.toHaveProperty('updatePageId');
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(2));
    expect(sentBody(0)).toMatchObject({ update_page_id: pageId });
    expect(sentBody(1)).toMatchObject({ project_id: beta.id, text: target.address });
    expect(sentBody(1)).not.toHaveProperty('update_page_id');
  });

  it.each([
    ['a well-formed page the text names', pageId, target.address, true],
    ['a page the text no longer names', pageId, 'Measure the drift again', false],
    ['an id that is not a page id', 'pg_NOT-A-PAGE', '[Clock drift](library:pg_NOT-A-PAGE)', false],
  ])('restores a saved draft’s page only when it validates: %s', async (_, updatePageId, text, kept) => {
    sessionStorage.setItem('factory.startTab.' + props.storeKey, JSON.stringify({
      projectId: alpha.id, text, kind: 'docs', pick: { model: null, effort: null, ultracode: false },
      request: null, updatePageId,
    }));
    render(<FactoryStartBox {...props} />);
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    if (kept) expect(sentBody()).toMatchObject({ update_page_id: updatePageId });
    else expect(sentBody()).not.toHaveProperty('update_page_id');
  });
});

/* Fix my PR runs one agent, Review, on the head branch of a PR the user
   opened. Create checks the PR before it makes anything. */
describe('Fix my PR in the Start box', () => {
  const PR = 'https://github.com/example/alpha/pull/7';

  it("shows the Create's PR refusal under the box, with Create off until the draft changes", async () => {
    const line = t('startBox.prFixRefusals.pr_not_yours', { project: alpha.name });
    expect(line).toBe('This PR is someone else’s: use PR review.');
    vi.mocked(createStartWorkItem).mockRejectedValue(new PrFixRefused(line, 'pr_not_yours'));
    render(<FactoryStartBox {...props} />);
    await fill(PR, 'Fix my PR');
    fireEvent.click(create());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(line);
    expect(alert).toHaveClass('factory-start__refusal');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(vi.mocked(createStartWorkItem).mock.calls[0][2]).toBe('alpha');
    expectTurnedOff(create());
    /* The refusal releases the draft for editing, and a new link turns Create on again. */
    expect(description()).not.toHaveAttribute('readonly');
    await userEvent.clear(description());
    await userEvent.type(description(), 'https://github.com/example/alpha/pull/8');
    await waitFor(() => expectTurnedOn(create()));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps any other refusal on the box\'s shared line, with Create on', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValue(new StartCreateRefused('Couldn’t start this work item. Try again.'));
    render(<FactoryStartBox {...props} />);
    await fill(PR, 'Fix my PR');
    fireEvent.click(create());
    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveClass('factory-start__refusal');
    await waitFor(() => expectTurnedOn(create()));
  });

});

/* A bare ticket id that links nothing refuses the first Create, and the
   second click makes the work item without it. */
describe('ticket ids Create can’t link', () => {
  const beta = { id: '37dbff03-92f1-47bb-a60f-d159f230efc9', name: 'beta' };
  const missing: UnlinkedTicket = { ref: 'ENG-99999', result: 'not_found' };
  const unchecked: UnlinkedTicket = { ref: 'ENG-1234', result: 'could_not_check' };
  const TEXT = 'Fix ENG-99999 before the release';
  const block = () => document.querySelector<HTMLElement>('.factory-start__refusal');
  const lines = () => [...block()!.querySelectorAll('span')].map(line => line.textContent);
  const sent = (call: number) => vi.mocked(createStartWorkItem).mock.calls[call][0];
  /* A browser blurs a control that turns off, which happy-dom doesn't. */
  const refuseOnce = (...tickets: UnlinkedTicket[]) => vi.mocked(createStartWorkItem).mockImplementationOnce(async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    throw new StartTicketsUnlinked(tickets);
  });
  async function refused(...tickets: UnlinkedTicket[]) {
    refuseOnce(...tickets);
    await fill(TEXT);
    fireEvent.click(create());
    await waitFor(() => expect(block()).not.toBeNull());
    await waitFor(() => expectTurnedOn(create()));
  }

  it.each([
    { name: 'one not found', tickets: [missing],
      shown: ['ENG-99999 wasn’t found in this project’s Linear team.', 'Click Create again to continue without linking it.'] },
    { name: 'one it could not check', tickets: [unchecked],
      shown: ['Cowork couldn’t check ENG-1234.', 'Click Create again to continue without linking it.'] },
    { name: 'both, the one not found first', tickets: [unchecked, missing],
      shown: ['ENG-99999 wasn’t found in this project’s Linear team.', 'Cowork couldn’t check ENG-1234.', 'Click Create again to continue without linking them.'] },
  ])('names $name in one alert, which describes the text, and creates on the second click', async ({ tickets, shown }) => {
    const onOpenItem = vi.fn();
    render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    await refused(...tickets);
    expect(sent(0)).toMatchObject({ text: TEXT, shown_ticket_refs: [] });
    expect(lines()).toEqual(shown);
    expect(screen.getAllByRole('alert')).toEqual([block()]);
    expect(block()!.querySelectorAll('svg')).toHaveLength(1);
    expect(description().getAttribute('aria-describedby')).toBe(block()!.id);
    expect(description()).toHaveValue(TEXT);
    expect(description()).toBeEnabled();

    fireEvent.click(create());
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID));
    expect(sent(1)).toMatchObject({ text: TEXT, shown_ticket_refs: tickets.map(ticket => ticket.ref) });
    expect(sent(1).request_id).not.toBe(sent(0).request_id);
    /* The next draft starts with no ids, even on the same text. */
    fireEvent.change(description(), { target: { value: TEXT } });
    expect(block()).toBeNull();
  });

  it.each([
    { name: 'an edit of the text', change: () => fireEvent.change(description(), { target: { value: 'Fix ENG-99998' } }) },
    { name: 'a switch of project', change: () => fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: beta.id } }) },
  ])('forgets the ids on $name', async ({ change }) => {
    render(<FactoryStartBox {...props} projects={[alpha, beta]} />);
    await refused(missing);
    change();
    expect(block()).toBeNull();
    expect(description()).not.toHaveAttribute('aria-describedby');
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(2));
    expect(sent(1)).toMatchObject({ shown_ticket_refs: [] });
  });

  it('opens the box for editing when the refusal answers a click that sends a lost request again', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(new Error('Lost response'));
    render(<FactoryStartBox {...props} />);
    await fill(TEXT);
    fireEvent.click(create());
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t create this work item. Try again.');
    expect(description()).toBeDisabled();
    refuseOnce(missing);
    fireEvent.click(create());
    await waitFor(() => expect(block()).not.toBeNull());
    expect(sent(1)).toEqual(sent(0));
    expect(description()).toBeEnabled();
    expect(screen.queryByRole('button', { name: t('startBox.newDraft') })).toBeNull();
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(3));
    expect(sent(2)).toMatchObject({ shown_ticket_refs: ['ENG-99999'] });
  });

  it.each([
    { name: 'the text', control: () => description() },
    { name: 'Create', control: () => create() },
  ])('gives $name its focus back, so its chord twice creates with no pointer', async ({ control }) => {
    refuseOnce(missing);
    render(<FactoryStartBox {...props} />);
    await fill(TEXT);
    act(() => control().focus());
    fireEvent.keyDown(document.activeElement!, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(block()).not.toBeNull());
    await waitFor(() => expect(control()).toHaveFocus());
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.keyDown(document.activeElement!, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(2));
    expect(sent(1)).toMatchObject({ shown_ticket_refs: ['ENG-99999'] });
  });

  it('leaves focus where the user moved it while Create ran', async () => {
    let refuse!: () => void;
    vi.mocked(createStartWorkItem).mockReturnValueOnce(new Promise((_resolve, reject) => { refuse = () => reject(new StartTicketsUnlinked([missing])); }));
    render(<><FactoryStartBox {...props} /><button type="button">Elsewhere</button></>);
    await fill(TEXT);
    description().focus();
    fireEvent.keyDown(description(), { key: 'Enter', ctrlKey: true });
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    act(() => elsewhere.focus());
    await act(async () => refuse());
    await waitFor(() => expectTurnedOn(create()));
    expect(elsewhere).toHaveFocus();
  });

  it('keeps the ids through a changed mode on the second click', async () => {
    render(<FactoryStartBox {...props} />);
    await refused(missing);
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(new StartModeChanged());
    fireEvent.click(create());
    expect(await screen.findByText(t('startBox.errors.modeChanged'))).toBeVisible();
    expect(block()).not.toBeNull();
    expect(description()).toBeEnabled();
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(3));
    expect(sent(2)).toMatchObject({ shown_ticket_refs: ['ENG-99999'] });
  });

  /* The notice hides itself where Linear is set up (LinearConnectionNotice). */
  it.each([
    { name: 'an id it could not check', text: TEXT, tickets: [unchecked], notices: 1 },
    { name: 'an id it could not check beside a Linear link', text: 'Fix https://linear.app/acme/issue/ENG-1 and ENG-1234', tickets: [unchecked], notices: 1 },
    { name: 'an id Linear does not have', text: TEXT, tickets: [missing], notices: 0 },
  ])('offers Connect Linear $notices time(s) for $name', async ({ text, tickets, notices }) => {
    vi.mocked(fetchFactoryProjectConnections).mockResolvedValue({ connections: [], repository_connections: {}, linear_team: null });
    refuseOnce(...tickets);
    render(<FactoryStartBox {...props} connectors={[]} onOpenConnectors={vi.fn()} onOpenProjectConnections={vi.fn()} />);
    await fill(text);
    fireEvent.click(create());
    await waitFor(() => expect(block()).not.toBeNull());
    await waitFor(() => expectTurnedOn(create()));
    await waitFor(() => expect(screen.queryAllByRole('button', { name: 'Connect Linear' })).toHaveLength(notices));
    expect(document.querySelectorAll('.factory-start__linear-setup')).toHaveLength(notices);
  });
});

describe('The Mode pill', () => {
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
  ] as const)("keeps $pick through a kind change and a reload, and Create on $kind sends it", async ({ kind, workKind, opening, other, otherKind, pick, mode }) => {
    const view = render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Retry the sync job' } });
    await choose(kind);
    await waitFor(() => expectTurnedOn(create()));
    await pickMode(pick);
    expect(modePill()).toHaveTextContent(`Mode: ${pick}`);
    await choose(other);
    await waitFor(() => expect(vi.mocked(readStartPrefill).mock.lastCall?.[1]).toBe(otherKind));
    await waitFor(() => expectTurnedOn(create()));
    expect(modePill()).toHaveTextContent(`Mode: ${pick}`);
    view.unmount();
    render(<FactoryStartBox {...props} />);
    expect(modePill()).toHaveTextContent(`Mode: ${pick}`);
    await choose(kind);
    await waitFor(() => expectTurnedOn(create()));
    expect(modePill()).toHaveTextContent(`Mode: ${pick}`);
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).toMatchObject({ work_kind: workKind, opening, mode });
    expect(vi.mocked(createStartWorkItem).mock.calls[0][0]).not.toHaveProperty('shown_mode');
  });

  /* A mode the user never picked is no choice: the sidecar starts the work
     item in the project's mode, and the request names the one the pill
     showed so the sidecar can refuse a Create whose mode changed since. */
  it('sends the mode the pill shows as shown_mode, and no mode, when the user picked none', async () => {
    render(<FactoryStartBox {...props} />);
    await fill('Add tests for the retry in the sync job', 'Tests');
    await waitFor(() => expect(modePill()).toHaveTextContent(/^Mode: Auto$/));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    const request = vi.mocked(createStartWorkItem).mock.calls[0][0];
    expect(request).toMatchObject({ work_kind: 'tests', opening: testsAuto, shown_mode: 'auto' });
    expect(request).not.toHaveProperty('mode');
  });

  /* A pick in another Start box of the project, which this box hasn't read
     yet, changed the mode the project's next work item starts in, so the
     sidecar refuses the Create and makes nothing. The box shows the new mode
     and asks for another click, which sends a new request with it. */
  it.each([
    { name: 'its first click', lost: false },
    { name: 'a click that sends again a request whose reply was lost', lost: true },
  ])("reads the project's mode again and creates nothing when the sidecar refuses $name for a changed mode", async ({ lost }) => {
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
    fireEvent.click(create());
    if (lost) {
      await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
      await waitFor(() => expectTurnedOn(create()));
      fireEvent.click(create());
    }
    expect(await screen.findByRole('alert')).toHaveTextContent(t('startBox.errors.modeChanged'));
    await waitFor(() => expect(modePill()).toHaveTextContent(/^Mode: Auto$/));
    expect(description()).toHaveValue('Retry the sync job');
    expect(description()).toBeEnabled();
    const refused = vi.mocked(createStartWorkItem).mock.lastCall![0];
    expect(refused).toMatchObject({ shown_mode: 'manual' });

    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledTimes(lost ? 3 : 2));
    const sent = vi.mocked(createStartWorkItem).mock.lastCall![0];
    expect(sent).toMatchObject({ shown_mode: 'auto' });
    expect(sent).not.toHaveProperty('mode');
    expect(sent.request_id).not.toBe(refused.request_id);
  });

  /* The probe stands in for another Start box of the project: a pick one box
     sends changes the mode the project's next work item starts in, and the
     other box shows it without a remount. A Create without a pick changes
     nothing, so nothing reads again. */
  it.each([
    { name: 'sends a pick', pick: 'Auto', reads: 2, shown: 'auto' },
    { name: 'sends no pick', pick: null, reads: 1, shown: 'manual' },
  ] as const)("makes the project's other Start box read its mode again only when a Create $name", async ({ pick, reads, shown }) => {
    let remembered: WorkItemMode = 'manual';
    vi.mocked(readStartPrefill).mockImplementation(async () => ({ ...harnessDefault, prefill: { ...harnessDefault.prefill, mode: remembered } }));
    vi.mocked(createStartWorkItem).mockImplementationOnce(async request => {
      if (request.mode) remembered = request.mode;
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
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    await act(async () => {});
    await waitFor(() => expect(other()).toHaveTextContent(new RegExp(`^${shown}$`)));
    expect(otherReads() - before).toBe(reads - 1);
  });

  it('follows a kind picked after an edit of the picks, and keeps the edited picks', async () => {
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Write the retry guide' } });
    await waitFor(() => expectTurnedOn(create()));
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
     read answers, the pill can't say Tests' mode, and Create waits. */
  it('keeps Create off until the read of a kind picked after an edit of the picks answers its mode', async () => {
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Add tests for the retry in the sync job' } });
    await waitFor(() => expectTurnedOn(create()));
    await userEvent.click(model());
    await userEvent.click(await screen.findByRole('option', { name: /^opus$/i }));
    let finish!: (opening: ResolvedStartPrefill) => void;
    vi.mocked(readStartPrefill).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    await choose('Tests');
    expectTurnedOff(create());
    await act(async () => finish(testsAuto));
    await waitFor(() => expectTurnedOn(create()));
    expect(modePill()).toHaveTextContent(/^Mode: Auto$/);
    expect(model()).toHaveTextContent(/opus/i);
    expect(createStartWorkItem).not.toHaveBeenCalled();
  });

  it('says the picks did not load and offers Retry when that read fails, with Create off until Retry answers', async () => {
    render(<FactoryStartBox {...props} />);
    fireEvent.change(description(), { target: { value: 'Add tests for the retry in the sync job' } });
    await waitFor(() => expectTurnedOn(create()));
    await userEvent.click(model());
    await userEvent.click(await screen.findByRole('option', { name: /^opus$/i }));
    vi.mocked(readStartPrefill).mockRejectedValueOnce(new Error('offline'));
    await choose('Tests');
    expect(await screen.findByRole('alert')).toHaveTextContent(t('startBox.prefillUnavailable'));
    expectTurnedOff(create());
    await userEvent.click(screen.getByRole('button', { name: t('startBox.retry') }));
    await waitFor(() => expectTurnedOn(create()));
    expect(modePill()).toHaveTextContent(/^Mode: Auto$/);
    expect(screen.queryByText(t('startBox.prefillUnavailable'))).toBeNull();
    expect(model()).toHaveTextContent(/opus/i);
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

  it("moves another Start box with the chip's pick, and leaves another account's alone", () => {
    render(<>
      <FactoryStartBox {...twoProjects} />
      <FactoryStartBox {...twoProjects} />
      <FactoryStartBox {...twoProjects} storeKey="user2/project1" />
    </>);
    const [first, second, other] = screen.getAllByRole('combobox', { name: 'Project' });
    fireEvent.change(second, { target: { value: beta.id } });
    expect(first).toHaveValue(beta.id);
    expect(other).toHaveValue(alpha.id);
  });
});

describe('Create', () => {
  const KEY = 'factory.startTab.' + props.storeKey;
  const card = (askId = receipt.proposal_ask_id) => <section aria-label="Plan" tabIndex={-1} data-factory-ask={askId} data-factory-ask-state="open">
    <button type="button">Start</button>
  </section>;

  /* The window's part: Create opens the work item's page, whose card shows
     once the page has read its ask. */
  function Window({ onOpenItem }: { onOpenItem: (id: string) => void }) {
    const [opened, setOpened] = useState<string | null>(null);
    const [read, setRead] = useState(false);
    return opened
      ? <main><button type="button" onClick={() => setRead(true)}>Read the ask</button>{read && card()}</main>
      : <FactoryStartBox {...props} onOpenItem={id => { onOpenItem(id); setOpened(id); }} />;
  }

  it('is the box’s one button, named Create, under the title New work item', () => {
    render(<FactoryStartBox {...props} />);
    expect(screen.getByRole('heading', { level: 1, name: 'New work item' })).toBeVisible();
    expect(create()).toHaveTextContent(/^CreateCtrl\+↵$/);
    expect(create()).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
    expect(screen.queryByRole('button', { name: /^Start/ })).toBeNull();
  });

  it("draws a body with the context picks and a foot with Runs on, the first agent's picks and Create", () => {
    const { container } = render(<FactoryStartBox {...props} />);
    const follows = (first: Element, second: Element) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    const frame = container.querySelector<HTMLElement>('.composer-frame')!;
    const body = frame.querySelector<HTMLElement>('.factory-start__context')!;
    const foot = frame.querySelector<HTMLElement>('.factory-start__foot')!;
    expect(frame).toHaveClass('factory-start__frame', 'factory-start__frame--box');
    expect(follows(kindGroup(), frame)).toBe(true);
    expect(follows(description(), body)).toBe(true);
    expect(body.nextElementSibling).toBe(foot);
    expect(foot.nextElementSibling).toBeNull();
    expect(within(body).getAllByRole('combobox').map(pick => pick.getAttribute('aria-label')))
      .toEqual(['Project', 'Mode for this work item']);
    expect(within(body).getByRole('combobox', { name: 'Mode for this work item' }).querySelector('svg')).toBeInTheDocument();
    const parts = [within(foot).getByText('Runs on'), within(foot).getByRole('button', { name: /^Agents / }),
      within(foot).getByRole('combobox', { name: 'Model' }), within(foot).getByRole('button', { name: 'Effort' }), create()];
    parts.slice(1).forEach((part, index) => expect(follows(parts[index], part)).toBe(true));
    expect(create()).toHaveClass('factory-start__go');
  });

  it.each([null, ...WORK_KINDS])('asks for no start on kind %s, and opens the work item', async kind => {
    sessionStorage.setItem(KEY, JSON.stringify({ projectId: alpha.id, text: 'Retry the sync job', kind,
      pick: { model: null, effort: null, ultracode: false }, request: null }));
    const onOpenItem = vi.fn();
    render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID));
    expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ work_kind: kind, coordinator_prepares: true }), expect.any(AbortSignal), 'alpha');
    expect(host.launch).not.toHaveBeenCalled();
    /* The coordinator prepares Plan's card alone. */
    const planFirst = kind !== 'pr_review' && kind !== 'pr_fix';
    expect(vi.mocked(prepareWithCoordinator).mock.calls.map(([asked]) => [asked.projectId, asked.workItemId]))
      .toEqual(planFirst ? [[alpha.id, WORK_ITEM_ID]] : []);
  });

  it('opens the work item before the coordinator comes, and shows no error when it never does', async () => {
    let settle!: () => void;
    vi.mocked(prepareWithCoordinator).mockReturnValue(new Promise(resolve => { settle = resolve; }));
    const onOpenItem = vi.fn();
    render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    await fill('Fix the flaky login test');
    fireEvent.click(create());
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledOnce());
    expect(description()).toHaveValue('');
    expect(description()).toBeEnabled();
    await act(async () => settle());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['a repository with no clone', () => fetchProject.mockResolvedValue({ resources: [{ kind: 'repository', local_path: null }] })],
    ['a project the window can’t read', () => fetchProject.mockRejectedValue(new Error('offline'))],
    ['no Claude Code on the computer', () => cliVersions.mockResolvedValue({ claude: { kind: 'not_installed' }, codex: { kind: 'not_installed' } })],
    ['a shell that runs no terminal tabs', () => host.supportsHostedClaude.mockReturnValue(false)],
  ])('works with %s', async (_case, arrange) => {
    arrange();
    const onOpenItem = vi.fn();
    render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    await fill('Fix the flaky login test');
    fireEvent.click(create());
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('makes one work item when a lost answer is sent again, after a reload too', async () => {
    vi.mocked(createStartWorkItem).mockRejectedValueOnce(new Error('Lost response'));
    const onOpenItem = vi.fn();
    const view = render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    await fill('Fix the flaky login test');
    fireEvent.click(create());
    fireEvent.click(create());
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t create this work item. Try again.');
    expect(createStartWorkItem).toHaveBeenCalledOnce();
    expect(description()).toHaveValue('Fix the flaky login test');
    expect(description()).toBeDisabled();
    for (const button of within(kindGroup()).getAllByRole('button')) expect(button).toBeDisabled();
    expect(moreKinds()).toBeDisabled();
    view.unmount();
    render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    expect(description()).toHaveValue('Fix the flaky login test');
    expect(pressedChip()).toHaveAccessibleName('Small fix');
    expect(kindChip('Security')).toBeDisabled();
    expect(moreKinds()).toBeDisabled();
    fireEvent.click(create());
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM_ID));
    const [[first], [second]] = vi.mocked(createStartWorkItem).mock.calls;
    expect(second).toEqual(first);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('opens nothing from an answer that comes after its box left', async () => {
    let deliver!: (reply: FactoryStartReceipt) => void;
    vi.mocked(createStartWorkItem).mockReturnValue(new Promise(resolve => { deliver = resolve; }));
    const onOpenItem = vi.fn();
    const view = render(<FactoryStartBox {...props} onOpenItem={onOpenItem} />);
    await fill('Scope A only');
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    view.rerender(<FactoryStartBox {...props} storeKey="user2/project1" onOpenItem={onOpenItem} />);
    await act(async () => deliver(receipt));
    expect(onOpenItem).not.toHaveBeenCalled();
    expect(prepareWithCoordinator).not.toHaveBeenCalled();
    expect(description()).toHaveValue('');
  });

  /* A request that names no `coordinator_prepares` would start an agent. */
  const sent = { request_id: 'sent-before', project_id: alpha.id, text: 'Fix the flaky login test', work_kind: 'small_fix',
    pick: { model: null, effort: null, ultracode: false }, opening: harnessDefault, memory_level: null, shown_mode: 'manual' };
  const saved = { projectId: alpha.id, text: sent.text, kind: 'small_fix', pick: sent.pick };
  it.each([
    ['a request that starts an agent', { ...saved, request: sent }],
    ['a request the sidecar answered', { ...saved, request: { ...sent, coordinator_prepares: true }, receipt }],
    ['a to-do’s request', { ...saved, request: { ...sent, coordinator_prepares: true, work_item_id: WORK_ITEM_ID }, workItemId: WORK_ITEM_ID }],
  ])('drops %s from a saved draft and keeps its text', async (_case, stored) => {
    sessionStorage.setItem(KEY, JSON.stringify(stored));
    render(<FactoryStartBox {...props} />);
    expect(description()).toHaveValue(sent.text);
    expect(description()).toBeEnabled();
    expect(createStartWorkItem).not.toHaveBeenCalled();
    await waitFor(() => expectTurnedOn(create()));
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    const [request] = vi.mocked(createStartWorkItem).mock.calls[0];
    expect(request).toMatchObject({ text: sent.text, coordinator_prepares: true });
    expect(request.request_id).not.toBe(sent.request_id);
    expect(request).not.toHaveProperty('work_item_id');
  });

  it('sends again a saved request that starts no agent, as it was sent', async () => {
    const request = { ...sent, coordinator_prepares: true };
    sessionStorage.setItem(KEY, JSON.stringify({ ...saved, request }));
    render(<FactoryStartBox {...props} />);
    expect(description()).toBeDisabled();
    fireEvent.click(create());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledExactlyOnceWith(request, expect.any(AbortSignal), 'alpha'));
  });

  it('gives the first agent’s card the focus, and not its Start, and a held chord presses nothing there', async () => {
    const onOpenItem = vi.fn();
    render(<Window onOpenItem={onOpenItem} />);
    await fill('Fix the flaky login test');
    description().focus();
    fireEvent.keyDown(description(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(onOpenItem).toHaveBeenCalledOnce());
    /* The key is still down as the page mounts. */
    fireEvent.keyDown(document.activeElement!, { key: 'Enter', ctrlKey: true, repeat: true });
    fireEvent.click(screen.getByRole('button', { name: 'Read the ask' }));
    const plan = screen.getByRole('region', { name: 'Plan' });
    await waitFor(() => expect(plan).toHaveFocus());
    expect(createStartWorkItem).toHaveBeenCalledOnce();
  });

  it.each(CHORD_PLATFORMS)('leaves out its key hint only off a Mac, and only while the hint wraps the foot, on $name', platform => {
    runOn(platform);
    let narrow = true;
    const height = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return narrow && this.querySelector('.factory-start__go kbd')?.textContent === 'Ctrl+↵' ? 85 : 49;
    });
    onTestFinished(() => { height.mockRestore(); });
    const view = render(<FactoryStartBox {...props} />);
    const foot = view.container.querySelector('.factory-start__foot');
    expect(foot?.hasAttribute('data-keys-out')).toBe(platform.name === 'Linux');
    expect(create()).toHaveAttribute('aria-keyshortcuts', platform.aria);
    narrow = false;
    view.rerender(<FactoryStartBox {...props} />);
    expect(foot).not.toHaveAttribute('data-keys-out');
  });

  it.each(CHORD_PLATFORMS)('counts a held $hint once on $name, and creates from any control in the box', async platform => {
    runOn(platform);
    render(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test');
    expect(create()).toHaveTextContent('Create' + platform.hint);
    expect(create()).toHaveAttribute('aria-keyshortcuts', platform.aria);
    fireEvent.keyDown(pressedChip(), { key: 'Enter', ...platform.chord, repeat: true });
    fireEvent.keyDown(pressedChip(), { key: 'Enter', ...platform.otherChord });
    expect(createStartWorkItem).not.toHaveBeenCalled();
    fireEvent.keyDown(pressedChip(), { key: 'Enter', ...platform.chord });
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
  });
});
