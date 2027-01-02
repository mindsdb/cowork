import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { firstAgentFor, WORK_KINDS, type FactorySkillPreview, type StartOwnPicks, type WorkItemMode, type WorkItemSuggestion, type WorkKind } from '../../../../shared/factory-contract';
import type { LaunchResult } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import type { ClaudePermissionReading, CodexPermissionReading } from '../../../../shared/factory-permission';
import type { ResolvedStartPrefill } from '../start/firstStart';
import type { StartCatalog } from '../start/StartPicks';

const host = vi.hoisted(() => ({
  supportsHostedClaude: () => true, supportsEngine: vi.fn(() => false), readMemory: async () => null,
  preflight: vi.fn<() => Promise<readonly LaunchCheck[]>>(), projectChecks: vi.fn<() => Promise<readonly LaunchCheck[]>>(),
  heldSetup: vi.fn(async () => null), launch: vi.fn(), onOpened: vi.fn(() => () => {}), agents: async () => [],
  readPermission: vi.fn<() => Promise<ClaudePermissionReading | CodexPermissionReading | null>>(), checkBranch: vi.fn(async () => ({ ok: false, error: 'unavailable' } as const)),
  mindshubNotices: vi.fn(async () => []),
}));
const codexModels = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  const absent = async () => ({ claude: { kind: 'not_installed' as const }, codex: { kind: 'not_installed' as const } });
  return { ...actual, factoryLaunch: host, host: { ...actual.host, factoryHealth: { cliVersions: absent, codexModels } } };
});
/* The Project's repositories, which the card's Start reads first. */
const fetchProject = vi.hoisted(() => vi.fn());
const engineModels = vi.hoisted(() => ({ items: [] as string[] }));
vi.mock('../../code/api', () => ({
  codingApi: { project: fetchProject, models: async () => engineModels }, projectResources: (project: { resources: unknown[] }) => project.resources,
}));
/* The sidecar's version and the agent's skill preview. */
vi.mock('../../api', async actual => ({ ...await actual<typeof import('../../api')>(), authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
const openSettings = vi.hoisted(() => vi.fn());
const openLibrary = vi.hoisted(() => vi.fn());
vi.mock('../projectSettings/FactoryProjectSettings', async actual => ({
  ...await actual<typeof import('../projectSettings/FactoryProjectSettings')>(),
  useOpenFactoryProjectSettings: () => openSettings, useOpenFactorySkillsLibrary: () => openLibrary,
}));
vi.mock('../start/startRequest', async actual => ({ ...await actual<typeof import('../start/startRequest')>(), readStartPrefill: vi.fn() }));
vi.mock('../start/firstStart', async actual => ({
  ...await actual<typeof import('../start/firstStart')>(), readFirstStart: vi.fn(async () => null), readLaunchOpening: vi.fn(async () => null),
}));
vi.mock('../workItems', async actual => ({ ...await actual<typeof import('../workItems')>(), patchWorkItem: vi.fn() }));
vi.mock('../coordinator/askCoordinator', () => ({ askCoordinator: vi.fn() }));

import { authFetch } from '../../api';
import { checksTab, openDetails } from '../asks/askRowsTesting';
import { clearPageDraft, movePageDraft } from '../library/pageDraft';
import { forgetSpawnChecks } from '../start/spawnChecks';
import { forgetStartRecords, startRecordOf, startSends } from '../start/startRecord';
import { askCoordinator } from '../coordinator/askCoordinator';
import { StartAnswerRefused } from '../asks/useFactoryAsks';
import { readFirstStart } from '../start/firstStart';
import { readStartPrefill, RepositoryNotCloned } from '../start/startRequest';
import { noteModePick } from '../start/useStartPrefill';
import { resetFactoryVersionStoreForTests } from '../useFactoryVersion';
import { WorkItemStartAsks } from '../start/WorkItemStartAsks';
import { patchWorkItem, WorkItemPatchError, type WorkItemRepository } from '../workItems';
import { ask } from './inboxFixtures';
import type { FactoryAsk } from '../asks/types';
import { isPreparedStart } from './PreparedStartCard';
import { REOPEN_WAIT_MS } from './startCardReopen';
import { forgetProjectRepositoriesForTests } from './useProjectRepositories';

const WORK_ITEM = '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c';
/* The sidecar's reason for the reopen a change of repositories makes, as
   the window reads it. */
const REPOSITORIES_CHANGED = 'repositories_changed' as string as FactoryAsk['launch_failure_reason'];
/* The work item's repository: the Project's one, checked out at /work/auth. */
const REPOSITORIES: WorkItemRepository[] = [{ resource_id: 'r1', repo: 'mindsdb/auth', base_branch: 'main', branch_created_at: null, tier_key: null }];
const ITEM = { id: WORK_ITEM, project_id: 'p1', title: 'Fix the flaky login test', notes_page_id: null, mode: 'manual' as const,
  item_type: 'work_item' as const, state: 'in_progress' as const };
const row = (model: string, effort: string, ultracode = false): ResolvedStartPrefill => ({
  prefill: { harness: 'claude_code', launch_mode: 'own_login', model, effort, ultracode, mode: 'manual' }, prefill_source: 'kind_of_work_table',
});
/* The shipped rows: Small fix on Sonnet 5.5 at Medium, Debug on Opus 5.5 at Xhigh, and the user's defaults with no kind. */
const ROWS: Record<string, ResolvedStartPrefill> = {
  small_fix: row('claude-sonnet-5-5', 'medium'), debug: row('claude-opus-5-5', 'xhigh'), none: row('claude-sonnet-5-5', 'high'),
};
const MODELS = [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }];
/* Plan's skills: its built-in role skill alone, which the card names in no line. */
const CLEAR: FactorySkillPreview = {
  roots: ['start-work'], skills: [{ name: 'start-work', layer: 'built_in', source_name: 'Built-in', version: '1', replaced: [], requires: [] }],
  warnings: [], refusal: null,
};
let preview: FactorySkillPreview = CLEAR;
/* The work_kind each skill preview read named. */
let previewKinds: (string | null)[] = [];
const VERSION = { factory_api_version: '0123456789ab', factory_api_markers: ['factory-api-110', 'skill-dependencies'] };
const suggestion = (fields: Partial<WorkItemSuggestion> = {}): WorkItemSuggestion => ({
  work_kind: 'small_fix', model: null, depth: 'lean', reason: 'One flaky test.', coordinator_name: 'coord-auth',
  stored_at: '2026-12-15T14:00:00Z', ...fields,
});

/* Plan's first start, open with no go, as Create leaves it. */
function firstStart(kind: WorkKind | null, fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask('start-1', {
    kind: 'next_agent', state: 'open', work_item_id: WORK_ITEM, opened_seq: 12, source: 'sidecar', handoff: null,
    proposal: { flow_agent: 'start_work', ...(kind && { work_kind: kind }), harness: 'claude_code', launch_mode: 'own_login', model: null,
      effort: null, ultracode: false, start_line: 'Start work on the work item.', proposed_by_session_id: null, proposed_by_name: null },
    ...fields,
  });
}

const answer = vi.fn();
function show(kind: WorkKind | null, held: WorkItemSuggestion | null, asks = [firstStart(kind)], modelMeta?: StartCatalog['modelMeta'],
  notes: string | null = null) {
  return render(<WorkItemStartAsks asks={asks} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS} modelMeta={modelMeta}
    workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: kind, suggestion: held, coordinator_notes: notes }} live />);
}
const card = () => screen.getByRole('region', { name: 'Plan' });
const startButton = () => within(card()).getByRole('button', { name: /^Start( anyway)?$/ });
/* What the go carries from the checks the card read: the context they ran with. */
const checked = expect.objectContaining({ checkContext: expect.objectContaining({ projectId: 'p1', flowAgent: 'start_work' }) });
const kindPill = () => within(card()).getByRole('combobox', { name: 'Kind of work' });
const model = () => within(card()).getByRole('combobox', { name: 'Model' });
const effort = () => within(card()).getByRole('button', { name: 'Effort' });
const tagged = (pill: HTMLElement) => pill.querySelector('.factory-start__suggested') !== null;
const line = () => within(card()).queryByText('Coordinator suggests these picks');

beforeEach(() => {
  resetFactoryVersionStoreForTests();
  forgetProjectRepositoriesForTests();
  forgetSpawnChecks();
  forgetStartRecords();
  openSettings.mockReset();
  openLibrary.mockReset();
  preview = CLEAR;
  previewKinds = [];
  engineModels.items = [];
  host.preflight.mockReset().mockResolvedValue([]);
  host.projectChecks.mockReset().mockResolvedValue([]);
  host.readPermission.mockReset().mockResolvedValue(null);
  host.supportsEngine.mockReset().mockReturnValue(false);
  fetchProject.mockReset().mockResolvedValue({ resources: [{ kind: 'repository', id: 'r1', local_path: '/work/auth' }] });
  vi.mocked(authFetch).mockReset().mockImplementation(async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/factory/version')) return Response.json(VERSION);
    if (url.pathname.endsWith('/factory/skill-dependencies')) {
      previewKinds.push(url.searchParams.get('work_kind'));
      return Response.json(preview);
    }
    return new Response(null, { status: 404 });
  });
  answer.mockReset().mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: WORK_ITEM } });
  vi.mocked(patchWorkItem).mockReset();
  vi.mocked(askCoordinator).mockReset();
  vi.mocked(readStartPrefill).mockReset().mockImplementation(async (_project, kind) => ROWS[kind ?? 'none']);
});

describe('Plan’s card on a prepared work item', () => {
  it('a. no kind picked: opens on the suggested kind’s row, tags the kind and the depth’s effort, and names the coordinator', async () => {
    show(null, suggestion());
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    expect(kindPill()).toHaveTextContent(/^Small fixSuggested$/);
    expect(model()).toHaveTextContent(/^Sonnet 5\.5$/);
    expect(tagged(model())).toBe(false);
    expect(line()).toBeVisible();
    /* The card stands in for the ask's row. */
    expect(screen.queryByRole('group', { name: /Start work on the work item/ })).toBeNull();
  });

  describe('on a row the sidecar recommends', () => {
    const recommended = (model: string): ResolvedStartPrefill => ({ ...row(model, 'high'), prefill_source: 'recommended' });

    it('shows the recommended model and effort the menu offers', async () => {
      vi.mocked(readStartPrefill).mockResolvedValue(recommended('claude-opus-5-5'));
      show(null, null);
      await waitFor(() => expect(model()).toHaveTextContent(/^Opus 5\.5$/));
      expect(effort()).toHaveTextContent(/^High$/);
    });

    it('shows the harness’s own default for a recommended model the menu has moved on from', async () => {
      vi.mocked(readStartPrefill).mockResolvedValue(recommended('claude-opus-5-4'));
      show(null, null);
      await waitFor(() => expect(model()).toHaveTextContent(/^Model$/));
      expect(effort()).toHaveTextContent(/^Effort$/);
      await waitFor(() => expect(startButton()).toBeEnabled());
    });

    it('shows the recommended model at its own default effort where the catalog’s model takes no such level', async () => {
      vi.mocked(readStartPrefill).mockResolvedValue(recommended('claude-opus-5-5'));
      show(null, null, undefined, { modelEfforts: { 'claude-opus-5-5': { efforts: ['low', 'medium'] } } });
      await waitFor(() => expect(model()).toHaveTextContent(/^Opus 5\.5$/));
      expect(effort()).toHaveTextContent(/^Effort$/);
    });

    it('shows a kind’s row as saved, a model outside the menu included', async () => {
      vi.mocked(readStartPrefill).mockResolvedValue(row('claude-opus-5-4', 'high'));
      show(null, null);
      await waitFor(() => expect(model()).toHaveTextContent(/^Opus 5\.4$/));
    });
  });

  it('b. Debug picked in the Start box: keeps Debug and its effort, and tags only the suggested model', async () => {
    show('debug', suggestion({ work_kind: 'small_fix', model: 'claude-sonnet-5-5', depth: null }));
    await waitFor(() => expect(model()).toHaveTextContent(/^Sonnet 5\.5Suggested$/));
    expect(kindPill()).toHaveTextContent(/^Debug$/);
    expect(effort()).toHaveTextContent(/^Xhigh$/);
    expect(line()).toBeVisible();
  });

  it.each([
    ['the coordinator suggested nothing', null],
    ['“Suggest each agent’s picks” is off, so the sidecar serves none', null],
  ])('c. %s: shows the row with no tag and no line', async (_label, held) => {
    show('small_fix', held);
    await waitFor(() => expect(effort()).toHaveTextContent(/^Medium$/));
    expect(kindPill()).toHaveTextContent(/^Small fix$/);
    expect(model()).toHaveTextContent(/^Sonnet 5\.5$/);
    expect(card().querySelectorAll('.factory-start__suggested')).toHaveLength(0);
    expect(line()).toBeNull();
  });

  it('keeps the line, the tag and Start on one center line in the foot', () => {
    const css = readFileSync(join(__dirname, 'prepared-start-card.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (selector: string) => new RegExp(`(?:^|\\n)\\.${selector} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';
    expect(rule('factory-wi-prepared__foot')).toMatch(/align-items:\s*center;/);
    expect(rule('factory-wi-prepared__line')).not.toMatch(/align-self/);
  });

  /* The sidecar gives a first start no answer for Auto, so in an Auto work
     item the card needs you, as the row it stands in for would say. */
  it('shows "Needs you" beside Start in the foot in an Auto work item, and shows no tag in a Manual one', async () => {
    const page = (mode: WorkItemMode) => <WorkItemStartAsks asks={[firstStart('small_fix')]} answer={answer} storeKey="store-a" workItemId={WORK_ITEM}
      projectId="p1" models={MODELS} workItemMode={mode} workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: 'small_fix', suggestion: null }} live />;
    const view = render(page('auto'));
    await waitFor(() => expect(effort()).toHaveTextContent(/^Medium$/));
    const tag = within(card()).getByText('Needs you');
    expect(tag).toHaveClass('factory-ask__auto-tag--you');
    expect(tag.nextElementSibling).toBe(startButton());
    view.rerender(page('manual'));
    expect(within(card()).queryByText('Needs you')).toBeNull();
    expect(card().querySelector('.factory-ask__auto-tag')).toBeNull();
  });

  /* A pick sent from a Start box changes the mode the project's next work
     item starts in, which this card doesn't show, so its picks and its
     Start stay as they are, with no read. */
  it('keeps its picks and its Start after a Start box of the project sends a Mode pick', async () => {
    show('small_fix', null);
    await waitFor(() => expect(startButton()).toBeEnabled());
    const reads = vi.mocked(readStartPrefill).mock.calls.length;
    act(() => noteModePick('p1'));
    expect(startButton()).toBeEnabled();
    expect(model()).toHaveTextContent(/^Sonnet 5\.5$/);
    await act(async () => {});
    expect(startButton()).toBeEnabled();
    expect(readStartPrefill).toHaveBeenCalledTimes(reads);
  });

  it('says so when its picks can’t be read, and turns Start on once a Retry reads them', async () => {
    vi.mocked(readStartPrefill).mockRejectedValueOnce(new Error('503'));
    show('small_fix', null);
    const failed = await within(card()).findByRole('alert');
    expect(failed).toHaveTextContent('Couldn’t load the starting picks.');
    expect(startButton()).toBeDisabled();
    await userEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(within(card()).queryByRole('alert')).toBeNull();
    expect(effort()).toHaveTextContent(/^Medium$/);
  });

  it("folds the coordinator's notes for Plan under its reason, and says whose reading they are once open", async () => {
    show('small_fix', suggestion(), undefined, undefined, '- The test waits on a **fixed port**.\n- Ask about the timeout.');
    const fold = within(card()).getByRole('button', { name: 'The coordinator’s notes' });
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Ask about the timeout.')).toBeNull();
    await userEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    expect(within(card()).getByText('fixed port').closest('li')).toHaveTextContent('The test waits on a fixed port.');
    expect(within(card()).getByText('Ask about the timeout.')).toBeVisible();
    expect(within(card()).getByText('This is the coordinator’s reading, not your words.')).toBeVisible();
    expect(within(card()).getByText('One flaky test.')).toBeVisible();
  });

  it('shows the notes where the work item carries no suggestion, as with "Suggest each agent’s picks" off', () => {
    show('small_fix', null, undefined, undefined, 'Ask about the timeout.');
    expect(within(card()).getByRole('button', { name: 'The coordinator’s notes' })).toBeVisible();
    expect(line()).toBeNull();
  });

  it("offers no notes where the coordinator left none, or on another agent's card, whose start line quotes none", () => {
    const view = show('small_fix', suggestion());
    expect(screen.queryByRole('button', { name: 'The coordinator’s notes' })).toBeNull();
    view.unmount();
    const pr = firstStart('pr_review');
    show('pr_review', suggestion({ work_kind: 'pr_review' }), [{ ...pr, proposal: { ...pr.proposal!, flow_agent: 'pr_review' } }],
      undefined, 'Read the tests first.');
    expect(screen.getByRole('region', { name: 'PR review' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'The coordinator’s notes' })).toBeNull();
  });

  it('marks only the model when the suggestion names only a model', async () => {
    show('small_fix', suggestion({ work_kind: null, model: 'claude-opus-5-5', depth: null }));
    await waitFor(() => expect(model()).toHaveTextContent(/^Opus 5\.5Suggested$/));
    expect(tagged(kindPill())).toBe(false);
    expect(effort()).toHaveTextContent(/^Medium$/);
    expect(tagged(effort())).toBe(false);
  });

  it('starts Plan only on the user’s Start, through the next-agent Start, on the picks it shows, once the checks are clear', async () => {
    show('debug', suggestion({ model: 'claude-sonnet-5-5', depth: null }));
    await waitFor(() => expect(model()).toHaveTextContent(/^Sonnet 5\.5Suggested$/));
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(startButton()).toHaveTextContent(/^Start⌘↵$/);
    expect(answer).not.toHaveBeenCalled();
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer).toHaveBeenCalledWith('start-1', { decision: 'start', opened_seq: 12, memory_level: null,
      pick: { model: 'claude-sonnet-5-5', effort: 'xhigh', ultracode: false } }, checked);
    /* The skill preview and the launch checks it read are those of the kind the card shows. */
    expect(previewKinds).toContain('debug');
    expect(fetchProject).toHaveBeenCalledWith('p1');
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  /* Opus stops at Xhigh and Sonnet at High here, so neither takes the row's effort. */
  it.each([
    ['Opus over the Small fix row at Max', 'small_fix', 'claude-opus-5-5', /^Opus 5\.5Suggested$/, /^Xhigh$/, 'xhigh'],
    ['Sonnet over the Debug row at Xhigh', 'debug', 'claude-sonnet-5-5', /^Sonnet 5\.5Suggested$/, /^High$/, 'high'],
  ] as const)('shows and sends the nearest lower level for %s, never the model’s default, with no tag on it', async (_label, kind, suggested, modelText, effortText, sent) => {
    vi.mocked(readStartPrefill).mockImplementation(async (_project, picked) => picked === 'small_fix' ? row('claude-sonnet-5-5', 'max') : ROWS[picked ?? 'none']);
    const meta = { modelEfforts: {
      'claude-opus-5-5': { efforts: ['low', 'medium', 'high', 'xhigh'] }, 'claude-sonnet-5-5': { efforts: ['low', 'medium', 'high'] },
    } };
    show(kind, suggestion({ work_kind: null, model: suggested, depth: null }), undefined, meta);
    await waitFor(() => expect(model()).toHaveTextContent(modelText));
    expect(effort()).toHaveTextContent(effortText);
    expect(tagged(effort())).toBe(false);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer).toHaveBeenCalledWith('start-1', { decision: 'start', opened_seq: 12, memory_level: null,
      pick: { model: suggested, effort: sent, ultracode: false } }, checked);
  });

  describe('the user’s own permission setting', () => {
    const reading = (fields: Partial<ClaudePermissionReading> = {}): ClaudePermissionReading => ({
      harness: 'claude_code', unreadable: null, autoModeDisabled: false, configDirFromEnv: false, ...fields,
    });
    const codexReading = (fields: Partial<CodexPermissionReading> = {}): CodexPermissionReading => ({
      harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, unknown: null, adminFile: null, managed: null,
      configFile: '/Users/dev/.codex/config.toml', codexHomeFromEnv: false, ...fields,
    });
    const codexRow = (harness: 'codex_tab' | 'codex_engine'): ResolvedStartPrefill => ({ prefill_source: 'kind_of_work_table',
      prefill: { harness, launch_mode: null, model: null, effort: null, ultracode: false, mode: 'manual' } });
    const permissionLine = () => card().querySelector('[data-factory-permission]');

    const page = (mode?: WorkItemMode) => <WorkItemStartAsks asks={[firstStart('small_fix')]} answer={answer} storeKey="store-a"
      workItemId={WORK_ITEM} projectId="p1" models={MODELS} workItemMode={mode}
      workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: 'small_fix', suggestion: null }} live />;
    const MANUAL_LINE = 'Plan starts in Claude Code’s default mode, so its permission asks come to the Inbox.';
    const AUTO_LINE = 'Plan starts in Claude Code’s auto mode, which decides the asks it can. Writes to Linear and GitHub, and pushes, still ask in the Inbox.';

    /* The go starts a Claude Code agent with the --permission-mode its work
       item's Mode sets, which outranks the user's own files, so the card
       names the Mode's line, as every Claude Code card does, offers no pick,
       and sends no ask_first. */
    it("names the work item's Mode for a Claude Code agent, offers no pick, and sends no ask_first", async () => {
      host.readPermission.mockResolvedValue(reading());
      const view = render(page('manual'));
      await waitFor(() => expect(permissionLine()).toHaveTextContent(MANUAL_LINE));
      expect(within(permissionLine() as HTMLElement).queryByRole('button')).toBeNull();
      view.rerender(page('auto'));
      expect(permissionLine()).toHaveTextContent(AUTO_LINE);
      expect(within(permissionLine() as HTMLElement).queryByRole('button')).toBeNull();
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await waitFor(() => expect(answer).toHaveBeenCalledOnce());
      expect(answer.mock.calls[0][1].pick).not.toHaveProperty('ask_first');
    });

    /* The go starts a Codex agent ask-first in both Modes, whatever the
       user's config.toml sets, so its line names that with no warning. */
    it("names the work item's Mode for a Codex tab, offers no pick, and sends no ask_first", async () => {
      host.readPermission.mockResolvedValue(codexReading({ approvalPolicy: 'never' }));
      vi.mocked(readStartPrefill).mockResolvedValue(codexRow('codex_tab'));
      const view = render(page('manual'));
      await waitFor(() => expect(permissionLine())
        .toHaveTextContent(/^Plan asks before it runs anything outside its sandbox, except what your own Codex rules allow\. Its asks come to the Inbox\.$/));
      view.rerender(page('auto'));
      expect(permissionLine())
        .toHaveTextContent(/^Plan starts as in Manual: it asks before it runs anything outside its sandbox, except what your own Codex rules allow\. Its asks come to the Inbox\.$/);
      expect(permissionLine()?.querySelector('[data-level="warning"]')).toBeNull();
      expect(within(permissionLine() as HTMLElement).queryByRole('button')).toBeNull();
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await waitFor(() => expect(answer).toHaveBeenCalledOnce());
      expect(answer.mock.calls[0][1].pick).toMatchObject({ harness: 'codex_tab' });
      expect(answer.mock.calls[0][1].pick).not.toHaveProperty('ask_first');
    });

    it.each(['manual', 'auto'] as const)('says Plan runs read only on the Codex engine, as it changes no code, on %s', async (mode) => {
      host.supportsEngine.mockReturnValue(true);
      vi.mocked(readStartPrefill).mockResolvedValue(codexRow('codex_engine'));
      render(page(mode));
      await waitFor(() => expect(permissionLine()).toHaveTextContent('Plan changes no code, so it runs read only. '
        + 'Cowork refuses its requests to run anything outside its sandbox, with no ask.'));
    });

    it('names no Mode for a Codex tab while the card does not know it, whatever the user’s own file sets', async () => {
      host.readPermission.mockResolvedValue(codexReading({ approvalPolicy: 'never' }));
      vi.mocked(readStartPrefill).mockResolvedValue(codexRow('codex_tab'));
      render(page());
      await waitFor(() => expect(host.readPermission).toHaveBeenCalledWith(expect.objectContaining({ harness: 'codex_tab' })));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await act(async () => { await Promise.resolve(); });
      expect(permissionLine()).toBeNull();
    });

    it('names no Mode while the card does not know it', async () => {
      host.readPermission.mockResolvedValue(reading());
      render(page());
      await waitFor(() => expect(host.readPermission).toHaveBeenCalled());
      await waitFor(() => expect(startButton()).toBeEnabled());
      await act(async () => { await Promise.resolve(); });
      expect(permissionLine()).toBeNull();
      expect(card().querySelector('.factory-wi-prepared__notes')).toBeEmptyDOMElement();
    });

    it('keeps Start off while a settings file reads as unknown, and turns it on once the file reads again', async () => {
      host.readPermission.mockResolvedValue(reading({ unreadable: { scope: 'user', problem: 'not_json' } }));
      show('small_fix', null);
      await waitFor(() => expect(permissionLine()).toHaveTextContent('Permissions: unknown, since ~/.claude/settings.json isn’t valid JSON. Claude Code skips that file, so the agent can’t start until you fix it.'));
      await waitFor(() => expect(effort()).toHaveTextContent(/^Medium$/));
      expect(startButton()).toBeDisabled();
      await userEvent.click(startButton());
      expect(answer).not.toHaveBeenCalled();
      host.readPermission.mockResolvedValue(reading());
      act(() => { window.dispatchEvent(new Event('focus')); });
      await waitFor(() => expect(startButton()).toBeEnabled());
      expect(permissionLine()).toBeNull();
    });

    it('sends the Code Project’s mode the ask carries with a Codex engine pick', async () => {
      host.supportsEngine.mockReturnValue(true);
      vi.mocked(readStartPrefill).mockResolvedValue({ prefill_source: 'kind_of_work_table',
        prefill: { harness: 'codex_engine', launch_mode: null, model: null, effort: null, ultracode: false, mode: 'manual' } });
      show('small_fix', null, [firstStart('small_fix', { permission: { engine_mode: 'workspace', skips_asks: false } })]);
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await waitFor(() => expect(answer).toHaveBeenCalledOnce());
      expect(answer.mock.calls[0][1].pick).toEqual(expect.objectContaining({ harness: 'codex_engine', engine_permission_mode: 'workspace' }));
      expect(answer.mock.calls[0][1].pick).not.toHaveProperty('ask_first');
    });

    it.each([
      ['says Auto can’t start it while the project’s settings may skip Inbox asks', undefined, true],
      ['says nothing once Cowork confirmed the settings allow Inbox asks', false, false],
    ] as const)('on a Claude · MindsHub pick, %s', async (_label, skips, noted) => {
      vi.mocked(readStartPrefill).mockResolvedValue({ ...ROWS.small_fix, prefill: { ...ROWS.small_fix.prefill, launch_mode: 'mindshub' } });
      show('small_fix', null, [firstStart('small_fix', { claude_mindshub_skips_asks: skips })]);
      await waitFor(() => expect(effort()).toHaveTextContent(/^Medium$/));
      await waitFor(() => expect(host.readPermission).toHaveBeenCalled());
      const note = within(card()).queryByText('Auto can’t start Claude on MindsHub until Cowork can confirm this project’s settings allow Inbox asks.');
      if (noted) expect(note).toBeVisible();
      else expect(note).toBeNull();
    });
  });

  it('keeps Start off and says so while a repository of the project needs a clone', async () => {
    fetchProject.mockResolvedValue({ resources: [{ kind: 'repository', id: 'r1', local_path: '' }] });
    show('debug', null);
    await waitFor(() => expect(effort()).toHaveTextContent(/^Xhigh$/));
    expect(await within(card()).findByText("Clone this project’s repository")).toBeVisible();
    expect(within(card()).getByText(/Plan works in a local copy, and this repository isn’t on this Mac yet/)).toBeVisible();
    expect(startButton()).toBeDisabled();
    await userEvent.click(within(card()).getByRole('button', { name: 'Project settings' }));
    expect(openSettings).toHaveBeenCalledExactlyOnceWith('p1');
    expect(answer).not.toHaveBeenCalled();
  });

  it.each([
    ['skill_missing', ['start-work', 'missing-skill'], 'A required skill is missing: missing-skill', /Plan’s skill requires missing-skill/],
    ['skill_cycle', ['start-work', 'helper', 'start-work'], 'A skill requires itself', /start-work → helper → start-work/],
  ] as const)('keeps Start off on a %s in the skills of the kind the card shows, and shows its dependency line', async (code, chain, title, body) => {
    preview = { ...CLEAR, refusal: { code, name: chain[chain.length - 1], chain } };
    show(null, suggestion());
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    expect(await within(card()).findByText(title)).toBeVisible();
    expect(within(card()).getByText(body)).toBeVisible();
    expect(startButton()).toBeDisabled();
    /* The preview read is the suggested kind's. */
    expect(previewKinds).toContain('small_fix');
    await userEvent.click(within(card()).getByRole('button', { name: 'Open the Skills library' }));
    expect(openLibrary).toHaveBeenCalledOnce();
    /* Once the skill is fixed, a read again on focus turns Start on. */
    preview = CLEAR;
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(within(card()).queryByText(title)).toBeNull();
    expect(answer).not.toHaveBeenCalled();
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  it('shows a launch check’s warning, and sends it with the go on Start anyway', async () => {
    const warning: LaunchCheck = { code: 'effort_env_exported', level: 'warning' };
    host.preflight.mockResolvedValue([warning]);
    show('small_fix', null);
    await waitFor(() => expect(startButton()).toHaveTextContent(/^Start anyway⌘↵$/));
    expect(within(card()).getByText(/Your shell sets CLAUDE_CODE_EFFORT_LEVEL, which overrides the effort picked for Plan/)).toBeVisible();
    expect(startButton()).toBeEnabled();
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer).toHaveBeenCalledWith('start-1', expect.objectContaining({ decision: 'start', opened_seq: 12 }),
      expect.objectContaining({ acknowledgedWarnings: [warning] }));
  });

  /* Create needs no CLI, so the card is the first to say that one is missing. */
  it('keeps Start off and says so while Claude Code is missing', async () => {
    host.preflight.mockResolvedValue([{ code: 'cli_missing', level: 'refusal' }]);
    show('small_fix', null);
    await waitFor(() => expect(within(card()).getByText("Claude Code isn't installed on this computer")).toBeVisible());
    expect(startButton()).toBeDisabled();
    expect(answer).not.toHaveBeenCalled();
  });

  it('lets the user change a pick before Start: the tag goes, and Start sends the change', async () => {
    const user = userEvent.setup();
    show(null, suggestion());
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    await user.click(effort());
    await user.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
    expect(effort()).toHaveTextContent(/^High$/);
    expect(line()).toBeVisible();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await user.click(startButton());
    /* The suggested kind is set first, which reopens the ask on Small fix, and the go waits for it. */
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { work_kind: 'small_fix' }));
    expect(answer).not.toHaveBeenCalled();
  });

  /* The main flow: a Start with no kind, the coordinator suggests Small fix,
     and the user's Start sets it. The sidecar reopens the ask on Small fix
     with `launch_failure_reason` "work_kind_changed", and the card stays to
     send the go it held. */
  it('sends the go on the suggested picks to the ask the sidecar reopened on the suggested kind', async () => {
    const view = show(null, suggestion());
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    expect(kindPill()).toHaveTextContent(/^Small fixSuggested$/);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { work_kind: 'small_fix' }));
    expect(answer).not.toHaveBeenCalled();
    const reopened = firstStart('small_fix', { opened_seq: 13, launch_failure_reason: 'work_kind_changed' });
    view.rerender(<WorkItemStartAsks asks={[reopened]} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS}
      workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: 'small_fix', suggestion: suggestion() }} live />);
    await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', { decision: 'start', opened_seq: 13, memory_level: null,
      pick: { model: 'claude-sonnet-5-5', effort: 'low', ultracode: false } }, checked));
    /* The reopened ask is still the card, never a row beside it. */
    expect(card()).toBeVisible();
    expect(screen.queryByRole('group', { name: /Start work on the work item/ })).toBeNull();
  });

  /* The sidecar closes the ask and opens it again in one write, as two
     events, and the window draws the close before it reads the new opening.
     The card, its picks and its Start stay through that. */
  describe('while the kind its Start saved closes and reopens the ask', () => {
    const page = (asks: FactoryAsk[], kind: WorkKind | null) => <WorkItemStartAsks asks={asks} answer={answer} storeKey="store-a"
      workItemId={WORK_ITEM} projectId="p1" models={MODELS} workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: kind, suggestion: suggestion() }} live />;
    const closed = (fields: Partial<FactoryAsk> = {}) => firstStart(null, { state: 'withdrawn', withdrawal_reason: 'work_kind_changed', ...fields });

    it.each([
      ['closed in the list', [closed()]],
      ['gone from the list', []],
    ])('sends one click’s go on the picks it showed, with the ask %s between its openings', async (_label, between) => {
      const view = render(page([firstStart(null)], null));
      await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
      await userEvent.click(effort());
      await userEvent.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { work_kind: 'small_fix' }));
      const shown = card();
      view.rerender(page(between, null));
      expect(card()).toBe(shown);
      expect(effort()).toHaveTextContent(/^High$/);
      expect(screen.queryByRole('group', { name: /Start work on the work item/ })).toBeNull();
      view.rerender(page([firstStart('small_fix', { opened_seq: 13, launch_failure_reason: 'work_kind_changed' })], 'small_fix'));
      await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', { decision: 'start', opened_seq: 13, memory_level: null,
        pick: { model: 'claude-sonnet-5-5', effort: 'high', ultracode: false } }, checked));
      expect(card()).toBe(shown);
    });

    it('names the new kind, shows it, and starts nothing when the ask reopens on another kind', async () => {
      const view = render(page([firstStart(null)], null));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(kindPill());
      await userEvent.click(await screen.findByRole('option', { name: 'Small fix' }));
      await userEvent.click(startButton());
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalled());
      view.rerender(page([closed()], null));
      view.rerender(page([firstStart('debug', { opened_seq: 14, launch_failure_reason: 'work_kind_changed' })], 'debug'));
      expect(await within(card()).findByRole('alert'))
        .toHaveTextContent('The kind of work changed to Debug, so nothing started. Check the picks, then click Start.');
      /* The kind the user picked gives way to the work item's, which the alert names. */
      expect(kindPill()).toHaveTextContent(/^Debug$/);
      expect(answer).not.toHaveBeenCalled();
      await waitFor(() => expect(startButton()).toBeEnabled());
    });

    it('waits on for its kind when the coordinator’s pick of repositories reopens the ask first', async () => {
      const view = render(page([firstStart(null)], null));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { work_kind: 'small_fix' }));
      view.rerender(page([firstStart(null, { opened_seq: 13, launch_failure_reason: REPOSITORIES_CHANGED })], null));
      await act(async () => {});
      expect(answer).not.toHaveBeenCalled();
      view.rerender(page([firstStart('small_fix', { opened_seq: 14, launch_failure_reason: 'work_kind_changed' })], 'small_fix'));
      await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', expect.objectContaining({ opened_seq: 14 }), checked));
      expect(within(card()).queryByRole('alert')).toBeNull();
    });

    it('stays, and says so, when the ask reopens for PR review, which starts its own agent', async () => {
      const view = render(page([firstStart(null)], null));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalled());
      const review = firstStart('pr_review', { opened_seq: 14, launch_failure_reason: 'work_kind_changed' });
      view.rerender(page([{ ...review, proposal: { ...review.proposal!, flow_agent: 'pr_review' } }], 'pr_review'));
      const region = await screen.findByRole('region', { name: 'PR review' });
      expect(await within(region).findByRole('alert'))
        .toHaveTextContent('The kind of work changed to PR review, so nothing started. Check the picks, then click Start.');
      expect(answer).not.toHaveBeenCalled();
    });

    it('ends a Start whose ask doesn’t reopen once the kind saved, and says so', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        render(page([firstStart(null)], null));
        await waitFor(() => expect(startButton()).toBeEnabled());
        await userEvent.click(startButton());
        await waitFor(() => expect(patchWorkItem).toHaveBeenCalled());
        await act(async () => { await vi.advanceTimersByTimeAsync(REOPEN_WAIT_MS); });
        expect(await within(card()).findByRole('alert'))
          .toHaveTextContent('The card didn’t reopen on the new kind of work, so nothing started. Try again.');
        await waitFor(() => expect(startButton()).toBeEnabled());
        expect(answer).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it('sends the go to the ask at once when it is already on the kind the user picked', async () => {
      /* Another window saved Debug, which reopened the ask, before this page's work item read again. */
      render(page([firstStart('debug', { opened_seq: 14, launch_failure_reason: 'work_kind_changed' })], 'small_fix'));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(kindPill());
      await userEvent.click(await screen.findByRole('option', { name: 'Debug' }));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', expect.objectContaining({ opened_seq: 14 }), checked));
      expect(patchWorkItem).not.toHaveBeenCalled();
    });

    it('leaves once its go is answered and the ask leaves the list', async () => {
      const view = render(page([firstStart(null)], null));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalled());
      view.rerender(page([firstStart('small_fix', { opened_seq: 13, launch_failure_reason: 'work_kind_changed' })], 'small_fix'));
      await waitFor(() => expect(answer).toHaveBeenCalledOnce());
      view.rerender(page([], 'small_fix'));
      expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull();
    });

    it('leaves when the ask closes for another reason, as when another window started it', async () => {
      const view = render(page([firstStart(null)], null));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalled());
      view.rerender(page([closed({ state: 'answered', withdrawal_reason: undefined })], 'small_fix'));
      expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull();
      expect(answer).not.toHaveBeenCalled();
    });
  });

  /* Each kind the card lists, suggested for a work item with none, on a page
     opened directly and from the ask's own notification. Start saves the kind,
     which reopens the ask, and the go must reach that opening every time. */
  describe.each([['directly', undefined], ['from its notification', { kind: 'work-item', askId: 'start-1', openedSeq: 12 }]] as const)('opened %s', (_entry, target) => {
    const notification = target && { ...target, workItemId: WORK_ITEM, projectId: 'p1' } as never;
    const page = (asks: FactoryAsk[], kind: WorkKind | null, held: WorkItemSuggestion) => <WorkItemStartAsks asks={asks} answer={answer} storeKey="store-a"
      workItemId={WORK_ITEM} projectId="p1" models={MODELS} notification={notification}
      workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: kind, suggestion: held }} live />;
    const reopenedOn = (kind: WorkKind) => {
      const opening = firstStart(kind, { opened_seq: 13, launch_failure_reason: 'work_kind_changed' });
      return { ...opening, proposal: { ...opening.proposal!, flow_agent: kind === 'pr_review' ? 'pr_review' as const : 'start_work' as const } };
    };

    it.each(WORK_KINDS.filter(kind => kind !== 'pr_fix'))('sends the go for a suggested %s to the ask its kind reopened', async kind => {
      vi.mocked(readStartPrefill).mockResolvedValue(row('claude-opus-5-5', 'high'));
      const held = suggestion({ work_kind: kind, depth: null });
      const view = render(page([firstStart(null)], null, held));
      const region = () => screen.getByRole('region', { name: kind === 'pr_review' ? 'PR review' : 'Plan' });
      const button = () => within(region()).getByRole('button', { name: 'Start' });
      await waitFor(() => expect(button()).toBeEnabled());
      await userEvent.click(button());
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { work_kind: kind }));
      view.rerender(page([reopenedOn(kind)], kind, held));
      await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', expect.objectContaining({ decision: 'start', opened_seq: 13 }), expect.anything()));
      expect(region()).toBeVisible();
    });

    it('keeps the card and says why when the reopened ask’s go is refused', async () => {
      vi.mocked(readStartPrefill).mockResolvedValue(row('claude-opus-5-5', 'high'));
      answer.mockRejectedValue(new Error('offline'));
      const held = suggestion({ work_kind: 'pr_review', depth: null });
      const view = render(page([firstStart(null)], null, held));
      const button = () => within(screen.getByRole('region', { name: 'PR review' })).getByRole('button', { name: 'Start' });
      await waitFor(() => expect(button()).toBeEnabled());
      await userEvent.click(button());
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalled());
      view.rerender(page([reopenedOn('pr_review')], 'pr_review', held));
      expect(await within(screen.getByRole('region', { name: 'PR review' })).findByRole('alert')).toBeVisible();
      await waitFor(() => expect(button()).toBeEnabled());
    });
  });

  it('scrolls to the card when the page opens from its notification', async () => {
    const scroll = vi.fn();
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      render(<WorkItemStartAsks asks={[firstStart('small_fix')]} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS}
        notification={{ kind: 'work-item', askId: 'start-1', openedSeq: 12, workItemId: WORK_ITEM, projectId: 'p1' } as never}
        workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: 'small_fix', suggestion: null }} live />);
      await waitFor(() => expect(scroll.mock.contexts).toContain(card()));
    } finally {
      Element.prototype.scrollIntoView = before;
    }
  });

  /* Plan picks the kind as it hands off, so "Plan decides" clears the kind
     the Start box set before the go, and the go waits for the ask the
     sidecar reopens with no kind. */
  it('clears the work item’s kind when the user picks no kind, and sends the go to the ask that reopened with none', async () => {
    const user = userEvent.setup();
    const view = show('debug', null);
    await waitFor(() => expect(effort()).toHaveTextContent(/^Xhigh$/));
    await user.click(kindPill());
    await user.click(await screen.findByRole('option', { name: 'Plan decides' }));
    await waitFor(() => expect(effort()).toHaveTextContent(/^High$/));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await user.click(startButton());
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { work_kind: null }));
    expect(answer).not.toHaveBeenCalled();
    view.rerender(<WorkItemStartAsks asks={[firstStart(null, { opened_seq: 13, launch_failure_reason: 'work_kind_changed' })]} answer={answer}
      storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS}
      workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: null, suggestion: null }} live />);
    await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', { decision: 'start', opened_seq: 13, memory_level: null,
      pick: { model: 'claude-sonnet-5-5', effort: 'high', ultracode: false } }, checked));
  });

  /* A Codex tab's spawn reads the config of the folder Codex starts in, after
     the go, and the checks before the go never read it. When the spawn
     refuses, the sidecar reopens the ask as `spawn_failed`, which shows as
     the ask's row, and the row shows the checks and holds Start until a Retry. */
  it('keeps the checks a Codex tab’s spawn refused after its go, for the reopened ask’s row', async () => {
    const codexRow: ResolvedStartPrefill = { prefill_source: 'kind_of_work_table',
      prefill: { harness: 'codex_tab', launch_mode: null, model: null, effort: null, ultracode: false, mode: 'manual' } };
    vi.mocked(readStartPrefill).mockResolvedValue(codexRow);
    const refused: LaunchResult = { ok: false, refusal: { code: 'spawn_checks',
      checks: [{ code: 'codex_server_name_reserved', level: 'refusal', detail: { name: 'cowork' } }] } };
    answer.mockResolvedValue(refused);
    const view = show('small_fix', null);
    await waitFor(() => expect(within(card()).getByRole('button', { name: 'Agents Codex · your sign-in' })).toBeVisible());
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1].pick).toMatchObject({ harness: 'codex_tab' });
    const reopened = firstStart('small_fix', { opened_seq: 13, launch_failure_reason: 'spawn_failed',
      proposal: { flow_agent: 'start_work', work_kind: 'small_fix', harness: 'codex_tab', launch_mode: null, model: null, effort: null,
        ultracode: false, start_line: 'Start work on the work item.', proposed_by_session_id: null, proposed_by_name: null } });
    view.rerender(<WorkItemStartAsks asks={[reopened]} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS}
      workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: 'small_fix', suggestion: null }} live />);
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull());
    const details = await openDetails();
    checksTab();
    expect(await details.findByText('Codex’s config.toml has its own server named cowork')).toBeVisible();
    await act(async () => { await Promise.resolve(); });
    expect(details.getByRole('button', { name: 'Start' })).toBeDisabled();
    expect(answer).toHaveBeenCalledOnce();
  });

  it('resolves a personal alias on MindsHub and restores the family on switching back', async () => {
    const user = userEvent.setup();
    vi.mocked(readStartPrefill).mockResolvedValue(row('sonnet', 'medium'));
    show('small_fix', null);
    await waitFor(() => expect(model()).toHaveTextContent(/^Sonnet$/));
    await user.click(within(card()).getByRole('button', { name: 'Agents Claude · your sign-in' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Claude · MindsHub' }));
    expect(model()).toHaveTextContent('Sonnet 5.5');
    await user.click(within(card()).getByRole('button', { name: 'Agents Claude · MindsHub' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Claude · your sign-in' }));
    expect(model()).toHaveTextContent(/^Sonnet$/);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await user.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1].pick).toEqual({ model: 'sonnet', effort: 'medium', ultracode: false });
  });

  it.each([true, false])('sends the original choice after a warm MindsHub opening (family %s)', async family => {
    const opening = row('claude-sonnet-5-5', 'medium');
    vi.mocked(readStartPrefill).mockResolvedValue({ ...opening, prefill: { ...opening.prefill, launch_mode: 'mindshub' },
      ...(family && { model_alias: 'sonnet' }) });
    show('small_fix', null);
    await waitFor(() => expect(model()).toHaveTextContent('Sonnet 5.5'));
    await userEvent.click(within(card()).getByRole('button', { name: 'Agents Claude · MindsHub' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude · your sign-in' }));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1].pick).toEqual({ model: family ? 'sonnet' : 'claude-sonnet-5-5', effort: 'medium', ultracode: false });
  });

  it('uses the original family on a personal sign-in when a cold MindsHub opening held an alias', async () => {
    const opening = row('sonnet', 'medium');
    vi.mocked(readStartPrefill).mockResolvedValue({ ...opening, prefill: { ...opening.prefill, launch_mode: 'mindshub' } });
    show('small_fix', null);
    await waitFor(() => expect(model()).toHaveTextContent('Sonnet 5.5'));
    await userEvent.click(within(card()).getByRole('button', { name: 'Agents Claude · MindsHub' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude · your sign-in' }));
    expect(model()).toHaveTextContent(/^Sonnet$/);
  });

  it('keeps a chosen family when the user changes only effort on MindsHub', async () => {
    const user = userEvent.setup();
    show('small_fix', null);
    await waitFor(() => expect(model()).toHaveTextContent('Sonnet 5.5'));
    await user.click(model());
    await user.click(await screen.findByRole('option', { name: 'Opus' }));
    await user.click(within(card()).getByRole('button', { name: 'Agents Claude · your sign-in' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Claude · MindsHub' }));
    expect(model()).toHaveTextContent('Opus 5.5');
    await user.click(effort());
    await user.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
    await user.click(within(card()).getByRole('button', { name: 'Agents Claude · MindsHub' }));
    await user.click(await screen.findByRole('menuitemradio', { name: 'Claude · your sign-in' }));
    expect(model()).toHaveTextContent(/^Opus$/);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await user.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1].pick).toEqual({ model: 'opus', effort: 'high', ultracode: false });
  });

  /* The user's own login or MindsHub wins over the row's, as in the Start box. */
  it.each([
    ['from the row’s own login to MindsHub', 'own_login', 'Claude · your sign-in', 'Claude · MindsHub', { launch_mode: 'mindshub' }],
    ['from the row’s MindsHub to the user’s own login', 'mindshub', 'Claude · MindsHub', 'Claude · your sign-in', {}],
  ] as const)('shows a switch %s and starts on the picked path', async (_label, rowMode, shown, picked, sent) => {
    const user = userEvent.setup();
    vi.mocked(readStartPrefill).mockResolvedValue({ ...ROWS.small_fix, prefill: { ...ROWS.small_fix.prefill, launch_mode: rowMode } });
    show('small_fix', null);
    await waitFor(() => expect(effort()).toHaveTextContent(/^Medium$/));
    await user.click(within(card()).getByRole('button', { name: `Agents ${shown}` }));
    await user.click(await screen.findByRole('menuitemradio', { name: picked }));
    expect(within(card()).getByRole('button', { name: `Agents ${picked}` })).toBeVisible();
    expect(model()).toHaveTextContent(/^Sonnet 5\.5$/);
    expect(effort()).toHaveTextContent(/^Medium$/);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await user.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1].pick).toEqual({ model: 'claude-sonnet-5-5', effort: 'medium', ultracode: false, ...sent });
  });

  it('says so when the kind change fails, turns Start on again, and leaves nothing waiting once the page closes', async () => {
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('offline'));
    const view = show(null, suggestion());
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    expect(await within(card()).findByRole('alert')).toHaveTextContent('Couldn’t start Plan. Try again.');
    await waitFor(() => expect(startButton()).toBeEnabled());
    /* The page closes, which ends the card's Start: the wait for a reopened ask that never came goes quietly. */
    view.unmount();
    await act(async () => { await Promise.resolve(); });
    expect(answer).not.toHaveBeenCalled();
  });

  it('types nothing into the coordinator when the page opens or reads again', async () => {
    const view = show(null, suggestion());
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    view.rerender(<WorkItemStartAsks asks={[firstStart(null)]} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS}
      workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: null, suggestion: suggestion() }} live />);
    view.unmount();
    show(null, suggestion());
    await act(async () => { await Promise.resolve(); });
    expect(askCoordinator).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  /* A reopened ask after a failed launch keeps its row, which says why. A
     kind change reopens the ask with no go, so it stays the card. */
  it.each([
    ['a failed launch', { launch_failure_reason: 'permission_changed' as const }, false],
    ['a spawn that failed', { launch_failure_reason: 'spawn_failed' as const }, false],
    ['a reopen for a reason this build doesn’t know', { launch_failure_reason: 'other' as const }, false],
    ['a hand-off', { handoff: { kind: 'next' as const } as FactoryAsk['handoff'] }, false],
    ['an answered ask', { state: 'answered' as const }, false],
    ['a new work item’s open first start', {}, true],
    ['an agent that isn’t the kind’s first', { proposal: { ...firstStart(null).proposal!, flow_agent: 'review' as const } }, false],
    ['a coordinator’s own proposal', { proposal: { ...firstStart(null).proposal!, proposed_by_session_id: 's9' } }, false],
    ['the first start reopened on a new kind', { launch_failure_reason: 'work_kind_changed' as const }, true],
    ['the first start reopened with new repositories', { launch_failure_reason: REPOSITORIES_CHANGED }, true],
  ])('takes %s as a prepared Start: %s', (_label, fields, prepared) => {
    expect(isPreparedStart(firstStart(null, fields))).toBe(prepared);
  });
});

describe('the first agent’s card', () => {
  const branchAnswer = { ok: true, check: { name: 'flaky-login', own: true, startable: true, refusal: null, repositories: [] } };
  /* Each kind's own first agent, as the sidecar opens its ask. */
  function opened(kind: WorkKind | null, held: WorkItemSuggestion | null = null) {
    const opening = firstStart(kind);
    return show(kind, held, [{ ...opening, proposal: { ...opening.proposal!, flow_agent: firstAgentFor(kind) } }]);
  }

  it('says what Plan will do, then Kind, Repositories and Runs on, then who suggested the picks beside Start', async () => {
    opened(null, suggestion({ repositories: ['r1'], repositories_from: 'ticket' }));
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    const text = card().textContent!;
    const order = ['Plan', 'One flaky test.', 'Kind', 'Repositories', 'Runs on', 'Coordinator suggests these picks', 'Start⌘↵'].map(part => text.indexOf(part));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(within(within(card()).getByRole('list', { name: 'Repositories for this work item' })).getByRole('listitem')).toHaveTextContent(/^authSuggested$/);
  });

  it.each([
    [null, 'Plan', 'Plan reads the work item and drafts a plan for your sign-off.'],
    ['pr_review', 'PR review', 'PR review reads the pull request and drafts a review for your sign-off.'],
    ['pr_fix', 'Review', 'Review reads your pull request and drafts a fix plan for your sign-off.'],
  ] as const)('on kind %s, names %s and says what it does with no reason from the coordinator', async (kind, agent, line) => {
    host.checkBranch.mockResolvedValue(branchAnswer as never);
    vi.mocked(readStartPrefill).mockResolvedValue(row('claude-opus-5-5', 'high'));
    opened(kind);
    const region = await screen.findByRole('region', { name: agent });
    expect(within(region).getByRole('heading', { name: agent })).toBeVisible();
    expect(within(region).getByText(line)).toBeVisible();
    expect(within(region).queryByText('Coordinator suggests these picks')).toBeNull();
  });

  it('shows Fix my PR’s kind and repository as fixed, and starts Review on the PR’s branch', async () => {
    host.checkBranch.mockResolvedValue(branchAnswer as never);
    vi.mocked(readStartPrefill).mockResolvedValue(row('claude-opus-5-5', 'high'));
    opened('pr_fix');
    const region = await screen.findByRole('region', { name: 'Review' });
    expect(within(region).getByText('Fix my PR')).toBeVisible();
    expect(within(region).queryByRole('combobox', { name: 'Kind of work' })).toBeNull();
    expect(within(region).getByRole('listitem')).toHaveTextContent(/^auth$/);
    expect(within(region).queryByRole('button', { name: 'Remove auth' })).toBeNull();
    expect(within(region).queryByRole('button', { name: 'Add' })).toBeNull();
    expect(await within(region).findByDisplayValue('flaky-login')).toHaveAttribute('readonly');
    const start = within(region).getByRole('button', { name: 'Start' });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', expect.objectContaining({ decision: 'start', opened_seq: 12 }),
      expect.anything(), { workItemId: WORK_ITEM, flowAgent: 'review', workKind: 'pr_fix', name: 'flaky-login' }));
  });

  /* The stage row reads the record, and the card says how the start ended. */
  it('records Review’s start while it makes the PR’s branch, and only then', async () => {
    host.checkBranch.mockResolvedValue(branchAnswer as never);
    vi.mocked(readStartPrefill).mockResolvedValue(row('claude-opus-5-5', 'high'));
    let finish!: (result: LaunchResult) => void;
    answer.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    opened('pr_fix');
    const region = await screen.findByRole('region', { name: 'Review' });
    const start = within(region).getByRole('button', { name: 'Start' });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    const opening = { ask_id: 'start-1', opened_seq: 12 };
    expect(startRecordOf(opening)).toMatchObject({ agent: 'review', work_item_id: WORK_ITEM, state: { kind: 'running', stage: 'checking' } });
    await waitFor(() => expect(startRecordOf(opening)?.state).toMatchObject({ stage: 'asked' }));
    expect(startSends('start-1', answer.mock.calls[0][1])).toBe(true);
    await act(async () => finish({ ok: false, refusal: { code: 'launch_running' } }));
    expect(startRecordOf(opening)).toBeNull();
    expect(await within(region).findByText('Review is already starting.')).toBeVisible();
  });

  it('records no start of an agent that makes no branch', async () => {
    show('small_fix', null);
    await waitFor(() => expect(startButton()).toBeEnabled());
    answer.mockImplementation(async () => { expect(startRecordOf({ ask_id: 'start-1', opened_seq: 12 })).toBeNull(); });
    fireEvent.click(startButton());
    expect(startRecordOf({ ask_id: 'start-1', opened_seq: 12 })).toBeNull();
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  });

  it.each([['with no warning', []], ['past a warning', [{ code: 'effort_env_exported', level: 'warning' }]]])('reads Retry once Git failed in its branch, as the failure’s words say, %s', async (_case, checks) => {
    host.preflight.mockResolvedValue(checks as never);
    host.checkBranch.mockResolvedValue(branchAnswer as never);
    vi.mocked(readStartPrefill).mockResolvedValue(row('claude-opus-5-5', 'high'));
    answer.mockResolvedValue({ ok: false, refusal: { code: 'branch_refused', refusal: { error: 'git_failed', failures: [
      { resource_id: 'r1', repo: 'mindsdb/auth', git: 'fatal: unable to access' }] } } });
    opened('pr_fix');
    const region = await screen.findByRole('region', { name: 'Review' });
    const start = within(region).getByRole('button', { name: /^Start/ });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    expect(await within(region).findByText('Review didn’t start. Fix what Git says, then try again.')).toBeVisible();
    await waitFor(() => expect(within(region).getByRole('button', { name: /^Retry/ })).toBeEnabled());
  });

  it('starts on ⌘↵ only while the focus is inside the card, and not for a key held since Create', async () => {
    show('small_fix', null);
    await waitFor(() => expect(startButton()).toBeEnabled());
    fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true });
    act(() => card().focus());
    expect(card()).toHaveFocus();
    fireEvent.keyDown(card(), { key: 'Enter', metaKey: true, repeat: true });
    fireEvent.keyDown(card(), { key: 'Enter' });
    await act(async () => {});
    expect(answer).not.toHaveBeenCalled();
    fireEvent.keyDown(card(), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  });

  it('starts nothing on ⌘↵ in a menu the card opened outside itself', async () => {
    show('small_fix', null);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(within(card()).getByRole('button', { name: 'Add' }));
    fireEvent.keyDown(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add repository…' }), { key: 'Enter', metaKey: true });
    await act(async () => {});
    expect(answer).not.toHaveBeenCalled();
  });

  /* A suggestion that arrives after the click changes the card, not the go. */
  it('keeps a Start on the picks it showed when a suggestion comes after the click', async () => {
    const view = show(null, null);
    await waitFor(() => expect(startButton()).toBeEnabled());
    let respond: () => void = () => {};
    vi.mocked(authFetch).mockImplementationOnce(() => new Promise(resolve => { respond = () => resolve(Response.json(preview)); }));
    await userEvent.click(startButton());
    view.rerender(<WorkItemStartAsks asks={[firstStart(null)]} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS}
      workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: null, suggestion: suggestion({ work_kind: 'debug' }) }} live />);
    await act(async () => { respond(); });
    await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', expect.objectContaining({ opened_seq: 12,
      pick: { model: 'claude-sonnet-5-5', effort: 'high', ultracode: false } }), checked));
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  describe('when the ask opened again before the answer landed', () => {
    const page = (asks: FactoryAsk[]) => <WorkItemStartAsks asks={asks} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS}
      workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: 'small_fix', suggestion: null }} live />;
    const again = (seq: number) => firstStart('small_fix', { opened_seq: seq, launch_failure_reason: REPOSITORIES_CHANGED });

    it('sends the same Start to the new opening once the card reads it', async () => {
      answer.mockRejectedValueOnce(new StartAnswerRefused(409, 'ask_reopened'));
      const view = render(page([firstStart('small_fix')]));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await waitFor(() => expect(answer).toHaveBeenCalledOnce());
      view.rerender(page([again(13)]));
      await waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
      expect(answer.mock.calls.map(([, body]) => body.opened_seq)).toEqual([12, 13]);
      expect(within(card()).queryByRole('alert')).toBeNull();
    });

    it('says so, and starts nothing, when it opened yet again', async () => {
      answer.mockRejectedValue(new StartAnswerRefused(409, 'ask_reopened'));
      const view = render(page([firstStart('small_fix')]));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await waitFor(() => expect(answer).toHaveBeenCalledOnce());
      view.rerender(page([again(13)]));
      expect(await within(card()).findByRole('alert')).toHaveTextContent('The launch request changed. Check the picks and click Start to try again.');
      expect(answer).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(startButton()).toBeEnabled());
    });
  });

  it('names the repositories a refused Start needs cloned, and offers Project settings', async () => {
    answer.mockRejectedValue(new RepositoryNotCloned(['auth', 'billing']));
    show('small_fix', null);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    expect(await within(card()).findByText(/this Mac has none yet of: auth, billing/)).toBeVisible();
    expect(within(card()).queryByRole('alert')).toBeNull();
    await userEvent.click(within(card()).getByRole('button', { name: 'Project settings' }));
    expect(openSettings).toHaveBeenCalledExactlyOnceWith('p1');
    await waitFor(() => expect(startButton()).toBeEnabled());
  });
});

/* The Repositories row: each change saves at once and reopens the ask with
   the new repositories, which the card and a Start clicked meanwhile wait
   for. */
describe('the Repositories row on Plan’s card', () => {
  const resource = (id: string, name: string) => ({
    kind: 'repository', id, name, repository: `mindsdb/${name}`, local_path: `/work/${name}`, commands: [], checkout_strategy: 'worktree',
  });
  const COWORK: WorkItemRepository = { resource_id: 'r2', repo: 'mindsdb/cowork', base_branch: 'main', branch_created_at: null, tier_key: null };
  const TWO = [...REPOSITORIES, COWORK];
  const NOTIFIED = { kind: 'work-item', askId: 'start-1', openedSeq: 12, workItemId: WORK_ITEM, projectId: 'p1' } as never;
  const page = (asks: FactoryAsk[], repositories: WorkItemRepository[], notification?: never) => <WorkItemStartAsks asks={asks} answer={answer}
    storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS} notification={notification}
    workItem={{ ...ITEM, repositories, work_kind: 'small_fix', suggestion: null }} live />;
  /* The first start, its proposal naming `ids`. */
  const opening = (ids: readonly string[], fields: Partial<FactoryAsk> = {}): FactoryAsk => {
    const base = firstStart('small_fix', fields);
    return { ...base, proposal: { ...base.proposal!, repositories: ids.map(id => ({ resource_id: id, base_branch: 'main' })) } };
  };
  const reopenedWith = (ids: readonly string[], seq = 13) => opening(ids, { opened_seq: seq, launch_failure_reason: REPOSITORIES_CHANGED });
  const closed = (ids: readonly string[]) => opening(ids, { state: 'withdrawn', withdrawal_reason: 'repositories_changed' });
  const addButton = () => within(card()).getByRole('button', { name: 'Add' });
  const list = () => screen.getByRole('dialog', { name: 'The project’s other repositories' });
  const fixed = () => new WorkItemPatchError(409, 'repositories_fixed', { error: 'repositories_fixed' }, 'repositories_fixed');
  /* Start reads the skill preview again before its go, so its go waits on
     the change only once that read answered. */
  async function startAndWait() {
    const reads = previewKinds.length;
    await userEvent.click(startButton());
    await waitFor(() => expect(previewKinds.length).toBeGreaterThan(reads));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  }

  beforeEach(() => {
    fetchProject.mockResolvedValue({ resources: [resource('r1', 'auth'), resource('r2', 'cowork'), resource('r3', 'anton')] });
    vi.mocked(patchWorkItem).mockResolvedValue({} as never);
  });

  it('adds a repository that Project settings gained while it was open, once it closes', async () => {
    render(page([opening(['r1'])], REPOSITORIES));
    await waitFor(() => expect(addButton()).toBeEnabled());
    await userEvent.click(addButton());
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add repository…' }));
    expect(openSettings).toHaveBeenCalledExactlyOnceWith('p1', { onClose: expect.any(Function) });
    expect(screen.queryByRole('dialog')).toBeNull();
    fetchProject.mockResolvedValue({ resources: [resource('r1', 'auth'), resource('r2', 'cowork'), resource('r3', 'anton'), resource('r4', 'billing'),
      { ...resource('r5', 'scratch'), repository: null }] });
    await act(async () => { openSettings.mock.calls[0][1].onClose(); });
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [
      { resource_id: 'r1', base_branch: 'main' }, { resource_id: 'r4', base_branch: null },
    ] }));
  });

  it('changes nothing when Project settings closes with no new repository', async () => {
    render(page([opening(['r1'])], REPOSITORIES));
    await waitFor(() => expect(addButton()).toBeEnabled());
    await userEvent.click(addButton());
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Add repository…' }));
    await act(async () => { openSettings.mock.calls[0][1].onClose(); });
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  /* Plan makes no branch, so its start needs no repository. */
  it('starts with no repository once the user took the last one off', async () => {
    const view = render(page([opening(['r1'])], REPOSITORIES));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await waitFor(() => expect(addButton()).toBeEnabled());
    await userEvent.click(within(card()).getByRole('button', { name: 'Remove auth' }));
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [] }));
    view.rerender(page([reopenedWith([])], []));
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(within(card()).queryByRole('note')).toBeNull();
    await startAndWait();
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  });

  /* A launch refuses a repository the Project no longer holds. */
  it('leaves out a repository the project no longer holds, saves the rest at Start, and starts the reopened ask', async () => {
    const GONE: WorkItemRepository = { ...COWORK, resource_id: 'r9', repo: 'mindsdb/gone' };
    const view = render(page([opening(['r1', 'r9'])], [...REPOSITORIES, GONE]));
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(within(card()).getAllByRole('button', { name: /^Remove / }).map(button => button.getAttribute('aria-label'))).toEqual(['Remove auth']);
    expect(patchWorkItem).not.toHaveBeenCalled();
    await startAndWait();
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [{ resource_id: 'r1', base_branch: 'main' }] }));
    expect(answer).not.toHaveBeenCalled();
    view.rerender(page([reopenedWith(['r1'])], REPOSITORIES));
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0].slice(0, 2)).toEqual(['start-1', expect.objectContaining({ decision: 'start', opened_seq: 13 })]);
  });

  it('leaves Start on with no repository in a Project that offers none', async () => {
    fetchProject.mockResolvedValue({ resources: [{ ...resource('r1', 'scratch'), repository: null }] });
    render(page([opening([])], []));
    await waitFor(() => expect(fetchProject).toHaveBeenCalled());
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(within(card()).queryByRole('note')).toBeNull();
  });

  it('sends a Start clicked while a change saves to the ask the change reopened', async () => {
    const view = render(page([opening(['r1', 'r2'])], TWO));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(within(card()).getByRole('button', { name: 'Remove cowork' }));
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [{ resource_id: 'r1', base_branch: 'main' }] }));
    await userEvent.click(startButton());
    const shown = card();
    view.rerender(page([closed(['r1', 'r2'])], TWO));
    expect(card()).toBe(shown);
    expect(answer).not.toHaveBeenCalled();
    view.rerender(page([reopenedWith(['r1'])], REPOSITORIES));
    await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', expect.objectContaining({ decision: 'start', opened_seq: 13 }), checked));
    expect(card()).toBe(shown);
  });

  /* The coordinator's own pick of repositories reopens the ask too, with no
     change of the user's for the card to wait on. */
  it('stays, with the user’s picks, while the coordinator’s pick of repositories closes and reopens the ask', async () => {
    const view = render(page([opening(['r1', 'r2'])], TWO));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(effort());
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
    const shown = card();
    view.rerender(page([closed(['r1', 'r2'])], TWO));
    expect(card()).toBe(shown);
    expect(effort()).toHaveTextContent(/^High$/);
    view.rerender(page([reopenedWith(['r1'])], REPOSITORIES));
    expect(card()).toBe(shown);
    expect(effort()).toHaveTextContent(/^High$/);
    expect(within(card()).queryByRole('button', { name: 'Remove cowork' })).toBeNull();
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  /* The Inbox keeps the opening the coordinator's pick closed as its own row
     beside every later opening of the ask. */
  describe('after the coordinator’s pick of repositories reopened the ask', () => {
    const first = closed(['r1', 'r2']);
    async function reopened() {
      const view = render(page([opening(['r1', 'r2'])], TWO));
      await waitFor(() => expect(startButton()).toBeEnabled());
      view.rerender(page([first], TWO));
      expect(card()).toBeVisible();
      view.rerender(page([reopenedWith(['r1']), first], REPOSITORIES));
      expect(card()).toBeVisible();
      return view;
    }

    it.each([
      ['its Start is answered', { state: 'answered' as const }],
      ['another agent’s Start withdraws it', { state: 'withdrawn' as const, withdrawal_reason: 'go_changed' }],
    ])('leaves once %s', async (_label, fields) => {
      const view = await reopened();
      view.rerender(page([first, opening(['r1'], { opened_seq: 13, ...fields })], REPOSITORIES));
      expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull();
    });

    it('stays while an edit closes that opening too', async () => {
      const view = await reopened();
      const shown = card();
      view.rerender(page([first, { ...closed(['r1']), opened_seq: 13 }], REPOSITORIES));
      expect(card()).toBe(shown);
    });

    it('leaves the failed launch’s row alone on the page', async () => {
      const view = await reopened();
      view.rerender(page([opening(['r1'], { opened_seq: 14, launch_failure_reason: 'launch_failed' as FactoryAsk['launch_failure_reason'] }),
        first, opening(['r1'], { opened_seq: 13, state: 'answered' })], REPOSITORIES));
      expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull();
      expect(screen.getAllByRole('button', { name: /^Start\b/ })).toHaveLength(1);
    });

    it('leaves when the ask was answered in an opening the page never drew', async () => {
      const view = render(page([opening(['r1', 'r2'])], TWO));
      await waitFor(() => expect(startButton()).toBeEnabled());
      view.rerender(page([first, opening(['r1'], { opened_seq: 13, state: 'answered' })], REPOSITORIES));
      expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull();
    });
  });

  it('starts on ⌘↵ after a chip is removed from the keyboard', async () => {
    const view = render(page([opening(['r1', 'r2'])], TWO));
    await waitFor(() => expect(startButton()).toBeEnabled());
    act(() => within(card()).getByRole('button', { name: 'Remove cowork' }).focus());
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledOnce());
    expect(within(card()).getByRole('button', { name: 'Remove auth' })).toHaveFocus();
    view.rerender(page([reopenedWith(['r1'])], REPOSITORIES));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', expect.objectContaining({ opened_seq: 13 }), checked));
  });

  it('sends a Start on the repositories it showed when the coordinator’s pick reopens the ask after the click', async () => {
    const view = render(page([opening(['r1', 'r2'])], TWO));
    await waitFor(() => expect(startButton()).toBeEnabled());
    let respond: () => void = () => {};
    vi.mocked(authFetch).mockImplementationOnce(() => new Promise(resolve => { respond = () => resolve(Response.json(preview)); }));
    await userEvent.click(startButton());
    view.rerender(page([closed(['r1', 'r2'])], TWO));
    view.rerender(page([reopenedWith(['r1'])], REPOSITORIES));
    await act(async () => { respond(); });
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [
      { resource_id: 'r1', base_branch: 'main' }, { resource_id: 'r2', base_branch: 'main' },
    ] }));
    expect(answer).not.toHaveBeenCalled();
    view.rerender(page([reopenedWith(['r1', 'r2'], 14)], TWO));
    await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', expect.objectContaining({ decision: 'start', opened_seq: 14 }), checked));
  });

  it('waits for the reopen of the last of two changes, not the first', async () => {
    const view = render(page([opening(['r1', 'r2'])], TWO));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await waitFor(() => expect(addButton()).toBeEnabled());
    await userEvent.click(within(card()).getByRole('button', { name: 'Remove cowork' }));
    await userEvent.click(addButton());
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('checkbox', { name: 'anton' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledTimes(2));
    expect(patchWorkItem).toHaveBeenLastCalledWith(WORK_ITEM, { repositories: [{ resource_id: 'r1', base_branch: 'main' }, { resource_id: 'r3', base_branch: null }] });
    await userEvent.click(startButton());
    view.rerender(page([reopenedWith(['r1'])], REPOSITORIES));
    await act(async () => {});
    expect(answer).not.toHaveBeenCalled();
    view.rerender(page([reopenedWith(['r1', 'r3'], 14)], REPOSITORIES));
    await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', expect.objectContaining({ opened_seq: 14 }), checked));
  });

  it.each([['directly', undefined], ['from its notification', NOTIFIED]] as const)(
    'keeps + Add’s list open, with the chip it checked, through the ask’s close and reopen, on a page opened %s', async (_entry, notification) => {
      const view = render(page([opening(['r1'])], REPOSITORIES, notification));
      await waitFor(() => expect(addButton()).toBeEnabled());
      await userEvent.click(addButton());
      const open = await screen.findByRole('dialog', { name: 'The project’s other repositories' });
      await userEvent.click(within(open).getByRole('checkbox', { name: 'cowork' }));
      const shown = card();
      view.rerender(page([closed(['r1'])], REPOSITORIES, notification));
      view.rerender(page([reopenedWith(['r1', 'r2'])], TWO, notification));
      expect(card()).toBe(shown);
      expect(list()).toBe(open);
      expect(within(list()).getByRole('checkbox', { name: 'cowork' })).toHaveAttribute('aria-checked', 'true');
      expect(within(card()).getByRole('button', { name: 'Remove cowork' })).toBeVisible();
      await userEvent.click(within(list()).getByRole('checkbox', { name: 'anton' }));
      expect(patchWorkItem).not.toHaveBeenCalled();
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [
        { resource_id: 'r1', base_branch: 'main' }, { resource_id: 'r2', base_branch: 'main' }, { resource_id: 'r3', base_branch: null },
      ] }));
    });

  it('puts the work item’s repositories back and says why when the sidecar refuses the change', async () => {
    vi.mocked(patchWorkItem).mockRejectedValue(fixed());
    render(page([opening(['r1', 'r2'])], TWO));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(within(card()).getByRole('button', { name: 'Remove cowork' }));
    expect(await within(card()).findByRole('alert')).toHaveTextContent('Plan is already preparing the folders of these repositories, so they can’t change now.');
    expect(within(card()).getByRole('button', { name: 'Remove cowork' })).toBeVisible();
    expect(answer).not.toHaveBeenCalled();
  });

  it('shows a refusal once, as the Start’s, when a Start waits on the refused change', async () => {
    let refuse: (cause: unknown) => void = () => {};
    vi.mocked(patchWorkItem).mockImplementation(() => new Promise((_resolve, reject) => { refuse = reject; }));
    render(page([opening(['r1', 'r2'])], TWO));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(within(card()).getByRole('button', { name: 'Remove cowork' }));
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalled());
    await startAndWait();
    await act(async () => { refuse(fixed()); });
    await waitFor(() => expect(within(card()).getAllByRole('alert')).toHaveLength(1));
    expect(within(card()).getByRole('alert')).toHaveTextContent('Plan is already preparing the folders of these repositories, so they can’t change now.');
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(answer).not.toHaveBeenCalled();
  });

  it('shows no refusal of a change a later change replaced', async () => {
    const answers: { resolve: () => void; reject: (cause: unknown) => void }[] = [];
    vi.mocked(patchWorkItem).mockImplementation(() => new Promise((resolve, reject) => { answers.push({ resolve: () => resolve({} as never), reject }); }));
    render(page([opening(['r1', 'r2'])], TWO));
    await waitFor(() => expect(addButton()).toBeEnabled());
    await userEvent.click(within(card()).getByRole('button', { name: 'Remove cowork' }));
    await userEvent.click(addButton());
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('checkbox', { name: 'anton' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => { answers[0].reject(fixed()); });
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => { answers[1].resolve(); });
    expect(within(card()).queryByRole('alert')).toBeNull();
    expect(within(card()).getByRole('button', { name: 'Remove anton' })).toBeVisible();
    expect(within(card()).queryByRole('button', { name: 'Remove cowork' })).toBeNull();
  });

  it('ends a Start whose ask doesn’t reopen once the change saved, and says so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      render(page([opening(['r1', 'r2'])], TWO));
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(within(card()).getByRole('button', { name: 'Remove cowork' }));
      await waitFor(() => expect(patchWorkItem).toHaveBeenCalled());
      await startAndWait();
      await act(async () => { await vi.advanceTimersByTimeAsync(REOPEN_WAIT_MS); });
      expect(await within(card()).findByRole('alert'))
        .toHaveTextContent('The card didn’t reopen with the new repositories, so nothing started. Try again.');
      expect(answer).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

/* The picks the user made in the Start box, which the sidecar keeps on the
   proposal (`own_picks`) beside the defaults the box filled in. */
describe('the Start box’s own picks on Plan’s card', () => {
  const codexRow = (fields = {}): ResolvedStartPrefill => ({ prefill_source: 'harness_default',
    prefill: { harness: 'codex_tab', launch_mode: null, model: null, effort: null, ultracode: false, mode: 'manual', ...fields } });
  const harnessPill = () => within(card()).getByRole('button', { name: /^Agents / });
  function opened(own_picks: StartOwnPicks | undefined, picks: Partial<NonNullable<FactoryAsk['proposal']>>, held: WorkItemSuggestion | null = suggestion(),
    kind: WorkKind | null = null, fields: Partial<FactoryAsk> = {}, modelMeta?: StartCatalog['modelMeta']) {
    const opening = firstStart(kind, fields);
    const ask = { ...opening, proposal: { ...opening.proposal!, ...picks, ...(own_picks && { own_picks }) } as FactoryAsk['proposal'] };
    return <WorkItemStartAsks asks={[ask]} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS}
      modelMeta={modelMeta} workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: kind, suggestion: held }} live />;
  }
  beforeEach(() => {
    vi.mocked(readStartPrefill).mockImplementation(async (_project, kind, _signal, harness) => harness === 'codex_tab' ? codexRow() : ROWS[kind ?? 'none']);
    host.supportsEngine.mockReturnValue(true);
    codexModels.mockResolvedValue({ kind: 'models', models: [] });
  });

  it('opens on Codex, tags the suggested kind and effort alone, and one click starts Codex', async () => {
    const picks = { harness: 'codex_tab' as const, launch_mode: null, effort: null };
    const own = { harness: true, model: false, effort: false };
    const view = render(opened(own, picks));
    await waitFor(() => expect(harnessPill()).toHaveTextContent('Codex · your sign-in'));
    expect(kindPill()).toHaveTextContent(/^Small fixSuggested$/);
    expect(effort()).toHaveTextContent(/^LowSuggested$/);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { work_kind: 'small_fix' }));
    view.rerender(opened(own, picks, suggestion(), 'small_fix', { opened_seq: 13, launch_failure_reason: 'work_kind_changed' }));
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1]).toMatchObject({ opened_seq: 13, pick: { harness: 'codex_tab', model: null, effort: 'low', ultracode: false } });
  });

  /* The suggestion is Small fix on Opus 5.5 at Lean, over a row of Sonnet 5.5 at Medium. */
  it.each([
    ['a model', { harness: true, model: true, effort: false }, { model: 'claude-sonnet-5-5', effort: 'high' }, /^Sonnet 5\.5$/, /^LowSuggested$/],
    ['an effort', { harness: false, model: false, effort: true }, { model: 'claude-sonnet-5-5', effort: 'xhigh' }, /^Opus 5\.5Suggested$/, /^Xhigh$/],
    ['a model and an effort', { harness: true, model: true, effort: true }, { model: 'claude-sonnet-5-5', effort: 'max' }, /^Sonnet 5\.5$/, /^Max$/],
    /* Negative: the box's defaults are no pick of the user's, so the suggestion fills the card. */
    ['nothing', undefined, { model: 'claude-sonnet-5-5', effort: 'high' }, /^Opus 5\.5Suggested$/, /^LowSuggested$/],
  ] as const)('keeps %s the user picked, and the suggestion fills the rest', async (_label, own, picks, modelText, effortText) => {
    render(opened(own, { harness: 'claude_code', launch_mode: 'own_login', ...picks }, suggestion({ model: 'claude-opus-5-5' })));
    await waitFor(() => expect(model()).toHaveTextContent(modelText));
    expect(effort()).toHaveTextContent(effortText);
  });

  it('keeps an effort the suggested model doesn’t take, on the kind’s own model', async () => {
    /* Haiku takes Medium and High alone, and Sonnet takes Max. */
    const every = { efforts: ['low', 'medium', 'high', 'xhigh', 'max'] };
    const modelEfforts = { 'claude-haiku-5-5': { efforts: ['medium', 'high'] }, 'claude-sonnet-5-5': every, 'claude-opus-5-5': every };
    render(opened({ harness: false, model: false, effort: true }, { effort: 'max' }, suggestion({ model: 'claude-haiku-5-5' }), null, {}, { modelEfforts }));
    await waitFor(() => expect(effort()).toHaveTextContent(/^Max$/));
    expect(model()).toHaveTextContent(/^Sonnet 5\.5$/);
  });

  it('tags no pick of the user’s that equals the suggestion', async () => {
    render(opened({ harness: true, model: true, effort: true }, { model: 'claude-opus-5-5', effort: 'low' }, suggestion({ model: 'claude-opus-5-5' })));
    await waitFor(() => expect(model()).toHaveTextContent(/^Opus 5\.5$/));
    expect(effort()).toHaveTextContent(/^Low$/);
    expect(tagged(kindPill())).toBe(true);
  });

  /* The kind's own sign-in or harness stays with an effort the user picked alone, where it offers that level. */
  it.each([
    ['moves to a Codex row that offers it', codexRow({ effort: 'medium' }), { effort: 'xhigh', ultracode: false }, 'Codex · your sign-in', /^Xhigh$/],
    ['moves without Ultracode, which Codex lacks', codexRow({ effort: 'medium' }), { effort: 'xhigh', ultracode: true }, 'Codex · your sign-in', /^Xhigh$/],
    ['keeps the row’s MindsHub', { ...ROWS.small_fix, prefill: { ...ROWS.small_fix.prefill, launch_mode: 'mindshub' as const } },
      { effort: 'max', ultracode: false }, 'Claude · MindsHub', /^Max$/],
  ] as const)('an effort picked alone %s', async (_label, kindRow, picks, harnessText, effortText) => {
    vi.mocked(readStartPrefill).mockResolvedValue(kindRow as ResolvedStartPrefill);
    render(opened({ harness: false, model: false, effort: true }, picks, null, 'small_fix'));
    await waitFor(() => expect(harnessPill()).toHaveTextContent(harnessText));
    expect(effort()).toHaveTextContent(effortText);
  });

  it('keeps them through a kind the user picks here, as the sidecar keeps them when the kind saves', async () => {
    render(opened({ harness: true, model: false, effort: false }, { harness: 'codex_tab', launch_mode: null }));
    await waitFor(() => expect(harnessPill()).toHaveTextContent('Codex · your sign-in'));
    await userEvent.click(kindPill());
    await userEvent.click(await screen.findByRole('option', { name: 'Debug' }));
    await waitFor(() => expect(kindPill()).toHaveTextContent(/^Debug$/));
    expect(harnessPill()).toHaveTextContent('Codex · your sign-in');
    /* The suggested depth still fills the effort the user left alone. */
    expect(effort()).toHaveTextContent(/^LowSuggested$/);
    expect(readStartPrefill).toHaveBeenLastCalledWith('p1', 'debug', expect.anything(), 'codex_tab');
  });

  it('opens on the new harness’s own row when the user switches the harness picked in the Start box', async () => {
    render(opened({ harness: true, model: false, effort: false }, { harness: 'codex_tab', launch_mode: null }));
    await waitFor(() => expect(harnessPill()).toHaveTextContent('Codex · your sign-in'));
    await userEvent.click(harnessPill());
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Claude · your sign-in' }));
    /* Small fix's row is Sonnet 5.5 at Medium, and the suggestion's Lean takes Low. */
    await waitFor(() => expect(model()).toHaveTextContent(/^Sonnet 5\.5$/));
    expect(effort()).toHaveTextContent(/^LowSuggested$/);
  });

  it('keeps the user’s picks and says why when the kind change fails', async () => {
    vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('offline'));
    render(opened({ harness: true, model: false, effort: false }, { harness: 'codex_tab', launch_mode: null }));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    expect(await within(card()).findByRole('alert')).toHaveTextContent('Couldn’t start Plan. Try again.');
    expect(harnessPill()).toHaveTextContent('Codex · your sign-in');
    await waitFor(() => expect(startButton()).toBeEnabled());
  });

  it('keeps the user’s picks and shows the refusal when the launch is refused', async () => {
    answer.mockResolvedValue({ ok: false, refusal: { code: 'launch_failed', reason: 'spawn_failed' } });
    render(opened({ harness: true, model: false, effort: false }, { harness: 'codex_tab', launch_mode: null }, suggestion(), 'small_fix'));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1].pick).toMatchObject({ harness: 'codex_tab' });
    expect((await within(card()).findAllByText(/didn.t start/))[0]).toBeVisible();
    expect(harnessPill()).toHaveTextContent('Codex · your sign-in');
  });
});

describe('a second pick on Plan’s card', () => {
  const all = { efforts: ['low', 'medium', 'high', 'xhigh'] };
  const hub = [{ id: 'opus-5-5', name: 'Claude Opus 5.5' }, { id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
  const meta = {
    modelProviders: { 'opus-5-5': 'anthropic', 'sonnet-5-5': 'anthropic', 'gpt-sol-6-1': 'openai' },
    modelFamilies: { 'opus-5-5': 'opus', 'sonnet-5-5': 'sonnet', 'gpt-sol-6-1': 'gpt-sol' },
    modelEfforts: { 'opus-5-5': all, 'sonnet-5-5': all, 'gpt-sol-6-1': all },
    engineCatalog: { defaultModel: 'gpt-sol-6-1', models: hub, source: 'live' as const },
  };
  const harnessPill = () => within(card()).getByRole('button', { name: /^Agents / });

  async function open() {
    host.supportsEngine.mockReturnValue(true);
    engineModels.items = hub.map(({ id }) => id);
    render(<WorkItemStartAsks asks={[firstStart('small_fix')]} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1"
      models={hub} modelMeta={meta} workItem={{ ...ITEM, repositories: REPOSITORIES, work_kind: 'small_fix', suggestion: null }} live />);
    await waitFor(() => expect(model()).toHaveTextContent('Sonnet 5.5'));
  }
  async function pickHarness(name: string) {
    await userEvent.click(harnessPill());
    await userEvent.click(await screen.findByRole('menuitemradio', { name }));
  }
  async function pickModel(name: string) {
    await userEvent.click(model());
    await userEvent.click(await screen.findByRole('option', { name }));
  }
  async function pickEffort(name: string) {
    await userEvent.click(effort());
    await userEvent.click(await screen.findByRole('menuitemradio', { name }));
  }

  it('shows the last of two effort picks, and Start sends it', async () => {
    await open();
    await pickEffort('High');
    expect(effort()).toHaveTextContent(/^High$/);
    await pickEffort('Low');
    expect(effort()).toHaveTextContent(/^Low$/);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer.mock.calls[0][1].pick).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low' });
  });

  it('keeps the model and the effort through a switch of harness and back', async () => {
    await open();
    await pickHarness('Claude · MindsHub');
    await pickModel('Opus 5.5');
    await pickEffort('High');
    await pickHarness('Codex · MindsHub');
    await waitFor(() => expect(harnessPill()).toHaveTextContent('Codex · MindsHub'));
    expect(model()).toHaveTextContent('Claude Opus 5.5');
    await pickHarness('Claude · your sign-in');
    await waitFor(() => expect(harnessPill()).toHaveTextContent('Claude · your sign-in'));
    expect(model()).toHaveTextContent(/^Opus 5\.5$/);
    expect(effort()).toHaveTextContent(/^High$/);
  });

  it('opens on the kind’s row again when the harness doesn’t offer the model', async () => {
    await open();
    await pickHarness('Codex · MindsHub');
    await waitFor(() => expect(startButton()).toBeEnabled());
    await pickModel('GPT-6.1 Sol');
    await pickEffort('High');
    await pickHarness('Claude · your sign-in');
    await waitFor(() => expect(harnessPill()).toHaveTextContent('Claude · your sign-in'));
    expect(model()).toHaveTextContent(/^Sonnet 5\.5$/);
    expect(effort()).toHaveTextContent(/^Medium$/);
  });

  it('holds Start while a switch to the user’s own Codex waits for its models', async () => {
    let read!: (models: unknown) => void;
    codexModels.mockReturnValue(new Promise(resolve => { read = resolve; }));
    await open();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await pickHarness('Codex · your sign-in');
    expect(startButton()).toBeDisabled();
    await act(async () => { read({ kind: 'models', models: [] }); });
    expect(harnessPill()).toHaveTextContent('Codex · your sign-in');
    await waitFor(() => expect(startButton()).toBeEnabled());
  });
});

/* A Draft to-do shows the card before it has an ask. Its Start opens the ask
   with a Create and then answers it (../start/todoStart.ts). */
describe('the first agent’s card on a to-do', () => {
  const TODO = { ...ITEM, item_type: 'todo' as const, state: 'draft' as const, work_kind: null };
  const SECOND = { ...REPOSITORIES[0], resource_id: 'r2', repo: 'mindsdb/cowork' };
  let creates: Record<string, unknown>[];
  /* The repositories of the ask the Create opened. */
  let held: readonly string[];
  const page = (fields: Partial<Parameters<typeof WorkItemStartAsks>[0]['workItem'] & object> = {}, asks: FactoryAsk[] = [], source?: string) =>
    <WorkItemStartAsks asks={asks} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS} todoSource={source}
      workItem={{ ...TODO, repositories: REPOSITORIES, suggestion: null, ...fields }} workItemMode="auto" live />;

  beforeEach(() => {
    creates = [];
    held = ['r1'];
    const others = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (new URL(String(url)).pathname.endsWith('/factory/work-items') && init?.method === 'POST') {
        creates.push(JSON.parse(String(init.body)));
        return Response.json({ id: WORK_ITEM, proposal_ask_id: 'start-1', last_seq: 12, started: null });
      }
      if (new URL(String(url)).pathname.endsWith('/factory/state')) {
        const opened = firstStart(creates[0].work_kind as WorkKind | null);
        return Response.json({ epoch: 1, as_of_seq: 12, open_asks: [{ ...opened, proposal: { ...opened.proposal!,
          repositories: held.map(id => ({ resource_id: id, repo: 'mindsdb/' + id, base_branch: 'main', branch_created_at: null, tier_key: null })) } }] });
      }
      return others(url, init);
    });
    vi.mocked(readFirstStart).mockImplementation(async () => (creates.length === 0 ? null : {
      work_item_id: WORK_ITEM, ask_id: 'start-1', opened_seq: 12, original_opening: false, work_kind: creates[0].work_kind as WorkKind | null,
      flow_agent: 'start_work', state: 'open', pick: { model: null, effort: null, ultracode: false }, session_id: null }));
    fetchProject.mockResolvedValue({ resources: [
      { kind: 'repository', id: 'r1', name: 'auth', repository: 'mindsdb/auth', source_url: 'https://github.com/mindsdb/auth.git', local_path: '/work/auth' },
      { kind: 'repository', id: 'r2', name: 'cowork', repository: 'mindsdb/cowork', source_url: 'https://github.com/mindsdb/cowork.git', local_path: '/work/cowork' },
    ] });
  });
  /* The other cards' tests read no first start. */
  afterEach(() => { vi.mocked(readFirstStart).mockReset().mockResolvedValue(null); });

  it('draws the coordinator’s suggestion, where the to-do came from, and that it waits on the user, with nothing sent', async () => {
    render(page({ suggestion: suggestion() }, [], 'Captured with C'));
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    expect(kindPill()).toHaveTextContent(/^Small fixSuggested$/);
    expect(line()).toBeVisible();
    expect(within(card()).getByText('Captured with C')).toBeVisible();
    expect(within(card()).getByText('Needs you')).toBeVisible();
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(creates).toEqual([]);
    expect(answer).not.toHaveBeenCalled();
  });

  it('starts on the kind and picks it shows, saving no repositories the user left alone', async () => {
    render(page({ suggestion: suggestion() }));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(creates).toEqual([expect.objectContaining({ work_item_id: WORK_ITEM, work_kind: 'small_fix', coordinator_prepares: true, shown_mode: 'manual',
      text: 'Fix the flaky login test', pick: { model: 'claude-sonnet-5-5', effort: 'low', ultracode: false } })]);
    expect(answer).toHaveBeenCalledWith('start-1', { decision: 'start', opened_seq: 12, memory_level: null,
      pick: { model: 'claude-sonnet-5-5', effort: 'low', ultracode: false } }, checked, undefined, undefined, undefined, { workItemId: WORK_ITEM });
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  it('keeps a change of its repositories on the card, and Start saves it first', async () => {
    render(page({ repositories: [REPOSITORIES[0], SECOND] }));
    await userEvent.click(await within(card()).findByRole('button', { name: 'Remove cowork' }));
    expect(patchWorkItem).not.toHaveBeenCalled();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [{ resource_id: 'r1', base_branch: 'main' }] });
    expect(creates).toHaveLength(1);
  });

  /* The sidecar gives a to-do with none every repository of the project, which the card doesn't show. */
  it('turns Start off and says so once no repository is left, and starts on the one the user picks', async () => {
    render(page());
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(await within(card()).findByRole('button', { name: 'Remove auth' }));
    await waitFor(() => expect(startButton()).toBeDisabled());
    expect(within(card()).getByRole('note')).toHaveTextContent('Select a repository for this work item first.');
    fireEvent.keyDown(card(), { key: 'Enter', metaKey: true });
    await act(async () => {});
    expect(creates).toEqual([]);
    held = ['r2'];
    await userEvent.click(within(card()).getByRole('button', { name: 'Add' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'cowork' }));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [{ resource_id: 'r2', base_branch: null }] });
  });

  it('starts a to-do with no repository in a project that offers none', async () => {
    fetchProject.mockResolvedValue({ resources: [] });
    render(page({ repositories: [] }));
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(within(card()).queryByRole('note')).toBeNull();
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  /* cowork-server's Create leaves such a repository out of the work item. */
  it('leaves out a repository the project no longer holds, and starts on the rest with nothing to save', async () => {
    const gone = { ...REPOSITORIES[0], resource_id: 'r9', repo: 'mindsdb/gone' };
    const view = render(page({ repositories: [REPOSITORIES[0], gone] }));
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(within(card()).getAllByRole('button', { name: /^Remove / }).map(button => button.getAttribute('aria-label'))).toEqual(['Remove auth']);
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(patchWorkItem).not.toHaveBeenCalled();
    view.unmount();

    render(page({ repositories: [gone] }));
    expect(await within(card()).findByRole('note')).toHaveTextContent('Select a repository for this work item first.');
    expect(startButton()).toBeDisabled();
  });

  it('starts on the repositories it showed when the work item took a pick that came after the click', async () => {
    held = ['r2'];
    vi.mocked(patchWorkItem).mockImplementation(async (_id, patch) => { held = patch.repositories!.map(repository => repository.resource_id); return {} as never; });
    render(page());
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { repositories: [{ resource_id: 'r1', base_branch: 'main' }] });
    expect(creates).toHaveLength(1);
  });

  it('keeps its repositories, with Start on, once its ask opened and its answer failed', async () => {
    answer.mockRejectedValueOnce(new Error('offline'));
    const view = render(page({ repositories: [REPOSITORIES[0], SECOND] }));
    await userEvent.click(await within(card()).findByRole('button', { name: 'Remove cowork' }));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    expect(await within(card()).findByRole('alert')).toBeVisible();
    const opened = firstStart(null);
    view.rerender(page({ item_type: 'work_item' }, [{ ...opened, proposal: { ...opened.proposal!, repositories: REPOSITORIES } }]));
    expect(within(card()).getByRole('button', { name: 'Remove auth' })).toBeVisible();
    expect(within(card()).queryByRole('button', { name: 'Remove cowork' })).toBeNull();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledTimes(2));
    expect(creates).toHaveLength(1);
  });

  it('says why a Start stopped and starts on the next click', async () => {
    render(page());
    await waitFor(() => expect(startButton()).toBeEnabled());
    vi.mocked(readFirstStart).mockRejectedValueOnce(new Error('503'));
    await userEvent.click(startButton());
    expect(await within(card()).findByRole('alert')).toBeVisible();
    expect(answer).not.toHaveBeenCalled();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
  });

  it('says that the user’s edit of the note clashes with a newer version, starts nothing, and starts once it no longer does', async () => {
    const others = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => (new URL(String(url)).pathname.endsWith('/library/pages/note-31')
      ? Response.json({ page_id: 'note-31', project_id: 'p1', version: 2, head_version: 2, body_markdown: 'Build’s note.\n', file_state: 'ok' })
      : others(url, init)));
    movePageDraft({ pageId: 'note-31', baseVersion: 2, text: 'My note.\n', separator: '\n', bom: false, savedAt: Date.now(),
      clash: { version: 2, parts: [{ theirs: { from: 1, to: 1 }, base: 'The note.\n' }] } });
    onTestFinished(() => clearPageDraft('note-31'));
    render(page({ notes_page_id: 'note-31' }));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    expect(await within(card()).findByRole('alert')).toHaveTextContent(
      'A newer version of this to-do’s note clashes with your edit, so nothing started. Choose which text stays, then click Start.');
    expect(creates).toEqual([]);
    expect(answer).not.toHaveBeenCalled();
    clearPageDraft('note-31');
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(creates).toEqual([expect.objectContaining({ text: 'Build’s note.\n', note_base_version: 2 })]);
    expect(within(card()).queryByRole('alert')).toBeNull();
  });

  it('stays the same card once its ask opens, which Start then answers with no Create', async () => {
    const view = render(page());
    await waitFor(() => expect(startButton()).toBeEnabled());
    const drawn = card();
    view.rerender(page({ item_type: 'work_item' }, [firstStart(null)]));
    expect(card()).toBe(drawn);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(creates).toEqual([]);
  });

  it('shows no card on a to-do that ended', () => {
    render(page({ state: 'done' }));
    expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull();
  });
});
