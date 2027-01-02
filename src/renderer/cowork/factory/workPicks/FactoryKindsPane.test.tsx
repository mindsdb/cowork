import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WORK_KINDS, isOneOf, type FlowAgent, type KindStageWrite } from '../../../../shared/factory-contract';
import { DESIGN_SPEC, factorySteps, KindSaveRefused, kindStagesScenario, type KindScene } from '../../../visual-fixtures/kind-stages-scenario';
import type { SkillLibraryItem } from '../../code/api';
import type { CoworkSkill } from '../../lib/skillsStore';
import type { SkillLayersOptions } from '../skills/useSkillLayers';

const host = vi.hoisted(() => ({ supportsHostedClaude: vi.fn(() => true), supportsEngine: vi.fn(() => true), launch: vi.fn() }));
const store = vi.hoisted(() => ({ skills: [] as CoworkSkill[] }));
const sidecar = vi.hoisted(() => ({ markers: [] as string[] }));
const { codingApi } = vi.hoisted(() => ({
  codingApi: { models: vi.fn(async () => ({ items: [] })), skillLibrary: vi.fn(), skillDocument: vi.fn() },
}));

vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('../../api', async importOriginal => ({ ...await importOriginal<typeof import('../../api')>(), authFetch: vi.fn() }));
vi.mock('./api', async importOriginal => ({
  ...await importOriginal<typeof import('./api')>(), listKindPicks: vi.fn(async () => []), saveKindPick: vi.fn(),
}));
vi.mock('../../code/api', () => ({ codingApi }));
vi.mock('../useFactoryVersion', () => ({
  useFactoryVersion: () => ({ result: { kind: 'version', version: 'a', markers: sidecar.markers }, refresh: () => {} }),
}));
vi.mock('../skills/useSkillLayers', () => ({
  useSkillLayers: ({ projectId }: SkillLayersOptions) => ({
    load: { status: 'ready', layers: projectId === null ? LAYERS : layersFor(projectId === AUTH_PROJECT_ID ? AUTH_ANSWER : BILLING_ANSWER) },
    reload: () => {},
  }),
}));
vi.mock('../../lib/skillsStore', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/skillsStore')>(),
  useSkills: () => ({ skills: store.skills, catalogueStatus: 'loaded', reload: vi.fn(), canShare: false }),
  reloadSkills: vi.fn(async () => ({ ok: true, skills: [] })),
}));

import { authFetch } from '../../api';
import { resetSkillLibraryCache } from '../../code/useSkillLibrary';
import { reloadSkills } from '../../lib/skillsStore';
import { FactoryProjectSettingsProvider, type FactoryProjectSettingsSources } from '../projectSettings/FactoryProjectSettings';
import {
  AGENT_SKILLS, AUTH_ANSWER, AUTH_PROJECT_ID, BILLING_ANSWER, BILLING_PROJECT_ID, LAYERS, layersFor,
} from '../skills/skillLayerFixtures';
import { FactoryKindsPane } from './FactoryKindsPane';
import { listKindPicks, saveKindPick, type KindPickRow } from './api';
import { STEPS_ERROR_CODES } from '../skills/skillDependencies';

const projects = [{ id: AUTH_PROJECT_ID, name: 'auth' }, { id: BILLING_PROJECT_ID, name: 'billing' }];
const sources: FactoryProjectSettingsSources = {
  connections: [],
  defaultEngineId: 'codex',
  defaultModel: 'gpt-5.6-sol',
  models: [],
  modelMeta: {},
  skillScopeKey: 'signed-out',
  onOpenConnectors: vi.fn(),
  onOpenSkills: vi.fn(),
};

interface Sent { method: string; path: string; projectId: string | null; body?: KindStageWrite }

/* The kind-stages routes of the scenario, which keeps what each save changed,
   and one skill preview. `refuse` answers the next write in its place, and
   `hold` keeps the next write's answer back. */
function serve(scene: KindScene = 'mine') {
  const scenario = kindStagesScenario(scene);
  const sent: Sent[] = [];
  const answers = { refuse: null as { status: number; detail: string } | null, hold: null as Promise<void> | null };
  const previews = { helper: 'writing-style' };
  vi.mocked(authFetch).mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.endsWith('/skill-dependencies')) {
      const agent = url.searchParams.get('flow_agent');
      const skill = (name: string) => ({ name, layer: 'built_in', source_name: 'Factory', version: '1', replaced: [], requires: [] });
      return Response.json({ roots: ['debug', 'start-work'], skills: agent === 'start_work'
        ? [skill('debug'), skill('start-work'), skill(previews.helper)] : [skill('debug'), skill('start-work')], warnings: [], refusal: null });
    }
    const [, rest] = url.pathname.split('/factory/kind-stages');
    if (rest === undefined) return Response.json({ detail: 'not_found' }, { status: 404 });
    const [kind, stage] = rest.split('/').filter(Boolean);
    const projectId = url.searchParams.get('project_id');
    const write: KindStageWrite | undefined = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (!isOneOf(WORK_KINDS, kind)) {
      sent.push({ method: 'GET', path: rest, projectId });
      return Response.json(scenario.read(projectId));
    }
    sent.push({ method: init?.method ?? 'GET', path: rest, projectId, ...(write && { body: write }) });
    if (answers.refuse) {
      const { status, detail } = answers.refuse;
      answers.refuse = null;
      return Response.json({ detail }, { status });
    }
    if (stage === 'reset') return Response.json(scenario.reset(projectId, kind));
    const held = answers.hold;
    answers.hold = null;
    try {
      const saved = scenario.save(projectId, kind, stage as FlowAgent, write!);
      await held;
      return Response.json(saved);
    } catch (cause) {
      if (!(cause instanceof KindSaveRefused)) throw cause;
      return Response.json({ detail: cause.message }, { status: 409 });
    }
  });
  const writes = () => sent.filter(call => call.method !== 'GET');
  return { sent, writes, answers, previews, scenario };
}

async function renderPane(props: Partial<Parameters<typeof FactoryKindsPane>[0]> = {}) {
  render(<FactoryProjectSettingsProvider {...sources}>
    <FactoryKindsPane projects={projects} models={[]} initialProjectId={AUTH_PROJECT_ID} {...props} />
  </FactoryProjectSettingsProvider>);
  if (!props.initialFocusKind) await screen.findByRole('list', { name: 'Kinds of work' });
}

function kindRow(name: string) {
  return within(screen.getByRole('list', { name: 'Kinds of work' })).getByRole('button', { name: new RegExp('^' + name) });
}

/* Opens the kind's page from the list, or from another kind's page. */
async function openKind(user: ReturnType<typeof userEvent.setup>, name: string) {
  const back = screen.queryByRole('button', { name: 'Kinds of work' });
  if (back) await user.click(back);
  await user.click(kindRow(name));
  await screen.findByRole('heading', { name, level: 2 });
}

/* A stage's card on the open page. */
async function card(stage: string) {
  const heading = await screen.findByRole('heading', { name: stage, level: 3 });
  return within(heading.closest('section')!);
}

type Card = Awaited<ReturnType<typeof card>>;

async function openActions(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('button', { name: 'Actions for ' + name }));
  return screen.findByRole('menuitem', { name: new RegExp(`Reset ${name} to Factory’s`) });
}

async function pickFor(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole('combobox', { name: 'For' }));
  await user.click(await screen.findByRole('option', { name }));
}

/* Types a new step ahead of `before` and saves it. */
async function addStep(user: ReturnType<typeof userEvent.setup>, stage: Card, before: string, label: string) {
  await user.click(stage.getByRole('button', { name: 'Add a step before ' + before }));
  await user.type(stage.getByRole('textbox', { name: 'Label' }), label + '{Enter}');
}

const pickRow = (fields: Partial<KindPickRow> = {}): KindPickRow => ({
  id: 'mine', owner_user_id: 'owner', project_id: null, work_kind: 'debug',
  harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, mode: 'auto', ...fields,
});

const STALE = 'This kind changed somewhere else. Cowork loaded it again, so check it and save once more.';
const LOCKED = 'This changed somewhere else and can’t be changed here any more, so nothing was saved.';

/* The stage's steps as the page numbers them. */
function stepNames(stage: Card): string[] {
  return within(stage.getByRole('list', { name: /steps$/ })).getAllByRole('listitem')
    .flatMap(item => item.querySelector('.kind-step__text > span')?.textContent ?? []);
}

/* Debug's Plan as the page first shows it, which each save sends back. */
const PLAN = [DESIGN_SPEC, ...factorySteps('start_work', 'debug')];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listKindPicks).mockResolvedValue([]);
  codingApi.skillLibrary.mockResolvedValue({ sources: [], items: [] });
  sidecar.markers = ['kind-stages', 'skill-dependencies'];
  store.skills = [];
  resetSkillLibraryCache();
});

describe('The list of kinds', () => {
  it('shows every kind with its stages and starting mode, and Changed where a version of mine changes it', async () => {
    serve();
    vi.mocked(listKindPicks).mockResolvedValue([
      { id: 'mine', owner_user_id: 'owner', project_id: null, work_kind: 'docs',
        harness: 'claude_code', launch_mode: 'mindshub', model: null, effort: null, ultracode: false, mode: 'auto' },
    ]);
    await renderPane();
    const rows = within(screen.getByRole('list', { name: 'Kinds of work' })).getAllByRole('button');
    expect(rows).toHaveLength(WORK_KINDS.length);
    const text = (name: string) => kindRow(name).textContent;
    await waitFor(() => expect(text('Debug')).toBe('DebugPlanDebugReviewChanged'));
    expect(text('General')).toBe('GeneralPlanAnswer');
    expect(text('PR review')).toBe('PR reviewPR review');
    expect(text('Docs')).toBe('DocsPlanBuildReviewStarts in Auto');
    expect(rows.filter(row => row.textContent?.includes('Changed')).map(row => row.querySelector('b')?.textContent)).toEqual(['Feature', 'Debug']);
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit in Skills' })).toBeNull();
  });

  it("opens a kind's page at its title, and comes back to its row", async () => {
    const user = userEvent.setup();
    serve();
    await renderPane();
    await openKind(user, 'Debug');
    expect(screen.getByRole('heading', { name: 'Debug', level: 2 })).toHaveFocus();
    expect(screen.queryByRole('region', { name: 'Your copies' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Kinds of work' }));
    expect(kindRow('Debug')).toHaveFocus();
  });

  it('opens the kind a caller asked for, on its harness', async () => {
    serve();
    vi.mocked(listKindPicks).mockResolvedValue([
      { id: 'user-feature', owner_user_id: 'owner', project_id: null, work_kind: 'feature',
        harness: 'claude_code', launch_mode: 'mindshub', model: null, effort: null, ultracode: false, mode: 'manual' },
      { id: 'project-feature', owner_user_id: 'owner', project_id: AUTH_PROJECT_ID, work_kind: 'feature',
        harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, mode: 'manual' },
    ]);
    await renderPane({ initialFocusKind: 'feature' });
    const picker = await screen.findByRole('button', { name: 'Claude · your sign-in' });
    expect(listKindPicks).toHaveBeenCalledWith(AUTH_PROJECT_ID, expect.any(AbortSignal));
    await waitFor(() => expect(picker).toHaveFocus());
  });

  it('opens it on its first stage for a caller that names the stages', async () => {
    serve();
    vi.mocked(listKindPicks).mockResolvedValue([pickRow()]);
    await renderPane({ initialFocusKind: 'debug', initialFocusPart: 'stages' });
    const plan = await card('Plan');
    await waitFor(() => expect(plan.getByRole('heading', { name: 'Plan' })).toHaveFocus());
    await screen.findByRole('combobox', { name: 'Starts in' });
    expect(plan.getByRole('heading', { name: 'Plan' })).toHaveFocus();
  });

  it('opens it on its actions when the kind has no row', async () => {
    serve();
    await renderPane({ initialFocusKind: 'feature' });
    const actions = await screen.findByRole('button', { name: 'Actions for Feature' });
    await waitFor(() => expect(actions).toHaveFocus());
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('menuitem', { name: /Reset Feature to Factory’s/ })).toBeVisible();
  });
});

describe("A kind's page", { timeout: 20_000 }, () => {
  it('shows each stage in order with its skill, its steps, who each waits for, and what Send back runs', async () => {
    const user = userEvent.setup();
    serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    expect(screen.getAllByRole('heading', { level: 3 }).map(item => item.textContent)).toEqual(['Plan runs on', 'Plan', 'Debug', 'Review']);
    expect(plan.getByRole('button', { name: 'start-work' })).toBeVisible();
    expect(plan.getByText('Built-in')).toBeVisible();
    expect(plan.getByText('Debug’s own steps')).toBeVisible();
    expect(stepNames(plan)).toEqual(['Design spec', 'Research', 'Write the plan', 'Sign-off', 'Create the ticket']);
    expect(plan.getAllByText('Needs your approval')).toHaveLength(3);
    expect(plan.getByText('Only with Linear, and no ticket yet')).toBeVisible();
    expect(plan.getAllByRole('img', { name: 'Factory’s step' })).toHaveLength(4);
    expect(plan.getByText('Send back runs Plan again.')).toBeVisible();

    const debug = await card('Debug');
    expect(debug.getByText('Factory sets Debug’s steps.')).toBeVisible();
    expect(debug.queryByRole('button', { name: /^(Edit|Add a step)/ })).toBeNull();
    expect(debug.getByRole('combobox', { name: 'Change Debug’s skill' })).toBeEnabled();

    const review = await card('Review');
    expect(stepNames(review)).toEqual(['Verify', 'Fix plan', 'Push fixes', 'Sign-off']);
    expect(review.getAllByText('Needs your approval, or Auto’s')).toHaveLength(2);
    expect(review.getByText('Send back runs Debug again.')).toBeVisible();
    expect(screen.queryByText('Ask for reviews')).toBeNull();
    expect(screen.getByText('Saved in your version of debug, which still gets Factory’s updates. It applies in every project. The picks above are for auth.')).toBeVisible();
  });

  it('offers a step only where one can go: never before the build plan and never after a sign-off', async () => {
    const user = userEvent.setup();
    serve();
    await renderPane();
    await openKind(user, 'Small fix');
    const places = (stage: Card) => stage.queryAllByRole('button', { name: /^Add a step/ })
      .map(item => item.getAttribute('aria-label'));
    expect(places(await card('Plan'))).toEqual(['Add a step before Research', 'Add a step before Write the plan', 'Add a step before Sign-off']);
    expect(places(await card('Build'))).toEqual(['Add a step before Code', 'Add a step before Sign-off']);
    expect(places(await card('Review'))).toEqual(['Add a step before Fix plan', 'Add a step before Push fixes', 'Add a step before Sign-off']);
    await openKind(user, 'General');
    expect(places(await card('Answer'))).toEqual([]);
    await openKind(user, 'PR review');
    expect(places(await card('PR review'))).toEqual([]);
    expect((await card('PR review')).queryByText(/^Send back/)).toBeNull();
  });

  it("adds a step to Debug's Plan alone, and leaves every other kind's Plan and start-work as they were", async () => {
    const user = userEvent.setup();
    const { writes } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    let plan = await card('Plan');
    await user.click(plan.getByRole('button', { name: 'Add a step before Write the plan' }));
    const editor = within(plan.getByRole('group', { name: 'Step' }));
    expect(editor.getByRole('textbox', { name: 'Label' })).toHaveFocus();
    expect(editor.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(editor.queryByRole('button', { name: 'Remove' })).toBeNull();
    await user.type(editor.getByRole('textbox', { name: 'Label' }), '  Check the logs ');
    await user.click(editor.getByRole('switch', { name: 'Needs your approval, also in Auto' }));
    await user.click(editor.getByRole('button', { name: 'Save' }));
    plan = await card('Plan');
    await waitFor(() => expect(stepNames(plan)).toEqual(['Design spec', 'Research', 'Check the logs', 'Write the plan', 'Sign-off', 'Create the ticket']));
    expect(writes()).toEqual([{ method: 'PUT', path: '/debug/start_work', projectId: AUTH_PROJECT_ID, body: { steps: [
      { id: 'design-spec', label: 'Design spec', waits: true }, { id: 'draft' }, { label: 'Check the logs', waits: true },
      { id: 'ticket_draft' }, { id: 'sign_off' }, { id: 'create_ticket' },
    ], shown: PLAN } }]);
    for (const kind of ['Feature', 'Small fix']) {
      await openKind(user, kind);
      const other = await card('Plan');
      expect(stepNames(other)).toEqual(['Research', 'Write the plan', 'Sign-off', 'Create the ticket']);
      expect(other.getByText(/^From start-work, on \d+ kinds$/)).toBeVisible();
      expect(other.getByText('Built-in')).toBeVisible();
    }
  });

  it("keeps a step's id when its label changes, and shows no id and no declaration", async () => {
    const user = userEvent.setup();
    const { writes } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    await user.click(plan.getByRole('button', { name: 'Edit Design spec' }));
    const label = plan.getByRole('textbox', { name: 'Label' });
    expect(label).toHaveValue('Design spec');
    expect(document.querySelector('.work-picks-pane')?.textContent).not.toMatch(/design-spec|ticket_draft|sign_off|\(stop\)/);
    await user.clear(label);
    await user.type(label, 'Design{Enter}');
    expect(await plan.findByRole('button', { name: 'Edit Design' })).toBeVisible();
    expect(writes()[0].body).toEqual({ steps: [
      { id: 'design-spec', label: 'Design', waits: true }, { id: 'draft' }, { id: 'ticket_draft' }, { id: 'sign_off' }, { id: 'create_ticket' },
    ], shown: PLAN });
  });

  it("removes a step, leaves the editor on Escape, and goes back to the skill's steps", async () => {
    const user = userEvent.setup();
    const { writes } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    await user.click(plan.getByRole('button', { name: 'Edit Design spec' }));
    await user.keyboard('{Escape}');
    expect(plan.queryByRole('group', { name: 'Step' })).toBeNull();
    expect(writes()).toEqual([]);
    await user.click(plan.getByRole('button', { name: 'Use start-work’s steps' }));
    expect(await plan.findByText(/^From start-work, on/)).toBeVisible();
    expect(writes().at(-1)?.body).toEqual({ steps: null, shown: PLAN });
    expect(stepNames(plan)).not.toContain('Design spec');

    await user.click(plan.getByRole('button', { name: 'Add a step before Research' }));
    await user.type(plan.getByRole('textbox', { name: 'Label' }), 'Risks{Enter}');
    await user.click(await plan.findByRole('button', { name: 'Edit Risks' }));
    await user.click(plan.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(stepNames(plan)).not.toContain('Risks'));
    expect(writes().at(-1)?.body).toEqual({
      steps: [{ id: 'draft' }, { id: 'ticket_draft' }, { id: 'sign_off' }, { id: 'create_ticket' }],
      shown: [{ id: 'risks', label: 'Risks', kind: 'work' }, ...factorySteps('start_work', 'debug')],
    });
  });

  it('keeps the draft and says why when a save is refused, and reads the stages again when they changed elsewhere', async () => {
    const user = userEvent.setup();
    const { sent, answers } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    await user.click(plan.getByRole('button', { name: 'Add a step before Research' }));
    await user.type(plan.getByRole('textbox', { name: 'Label' }), 'One, two');
    answers.refuse = { status: 422, detail: 'stage_steps_comma' };
    await user.click(plan.getByRole('button', { name: 'Save' }));
    expect(await plan.findByText('Leave commas out of the label.')).toBeVisible();
    expect(plan.getByRole('textbox', { name: 'Label' })).toHaveValue('One, two');
    const reads = () => sent.filter(call => call.method === 'GET').length;
    const before = reads();
    answers.refuse = { status: 409, detail: 'stage_changed' };
    await user.click(plan.getByRole('button', { name: 'Save' }));
    expect(await plan.findByText(STALE)).toBeVisible();
    await waitFor(() => expect(reads()).toBe(before + 1));
  });

  it("changes a stage's skill from one menu, for that kind alone", async () => {
    const user = userEvent.setup();
    store.skills = [
      { label: 'release-notes', isBuiltin: false, projects: [] }, { label: 'billing-only', isBuiltin: false, projects: ['billing'] },
      { label: 'switched-off', isBuiltin: false, enabled: false }, { label: 'debug', isBuiltin: false },
    ];
    codingApi.skillLibrary.mockResolvedValue({ sources: [], items: [
      { ...teamDebug, id: 'a', name: 'migration-check' }, { ...teamDebug, id: 'b', name: 'elsewhere', enabled_project_ids: [BILLING_PROJECT_ID] },
    ] });
    const { writes } = serve();
    await renderPane();
    await openKind(user, 'Feature');
    const review = await card('Review');
    await user.click(review.getByRole('combobox', { name: 'Change Review’s skill' }));
    const options = await screen.findAllByRole('option');
    expect(options.map(option => option.textContent)).toEqual([
      expect.stringContaining('review-own-pr'), expect.stringContaining('team-review-checklist'), 'release-notes',
      expect.stringContaining('migration-check'),
    ]);
    await user.type(screen.getByRole('combobox', { name: 'Search skills' }), 'release');
    await user.click(await screen.findByRole('option', { name: /release-notes/ }));
    expect(await review.findByRole('button', { name: 'release-notes' })).toBeVisible();
    expect(writes()).toEqual([{ method: 'PUT', path: '/feature/review', projectId: AUTH_PROJECT_ID, body: { skill: 'release-notes' } }]);
    await openKind(user, 'Refactor');
    expect((await card('Review')).getByRole('button', { name: AGENT_SKILLS.review })).toBeVisible();
  });

  it('says that my steps replace the team’s, and offers the team’s back', async () => {
    const user = userEvent.setup();
    serve('layers');
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    expect(plan.getByText('Replaces the team’s')).toBeVisible();
    expect(plan.getByRole('button', { name: 'Use the team’s steps' })).toBeVisible();
  });

  it("turns a managed kind's edits off, and keeps its picks open", async () => {
    const user = userEvent.setup();
    serve('managed');
    vi.mocked(listKindPicks).mockResolvedValue([
      { id: 'mine', owner_user_id: 'owner', project_id: null, work_kind: 'debug',
        harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, mode: 'manual' },
    ]);
    await renderPane();
    await openKind(user, 'Debug');
    expect(await screen.findByText('Your organization manages debug.')).toBeVisible();
    const plan = await card('Plan');
    expect(stepNames(plan)[0]).toBe('Risk check');
    expect(plan.getByRole('img', { name: 'This step can’t be changed here' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^(Edit|Add a step|Use )/ })).toBeNull();
    expect(screen.queryByRole('combobox', { name: /^Change/ })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Starts in' })).toBeEnabled();
  });

  it("lets me rename and remove Factory's steps where the stage runs my own copy, but not its stops", async () => {
    const user = userEvent.setup();
    const { writes } = serve('own-copy');
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    expect(stepNames(plan).slice(0, 3)).toEqual(['Design spec', 'Read the logs', 'Write the plan']);
    expect(plan.queryByRole('button', { name: 'Edit Sign-off' })).toBeNull();
    await user.click(plan.getByRole('button', { name: 'Edit Read the logs' }));
    /* Its own switch would let a work step of Factory's stop the agent. */
    expect(plan.queryByRole('switch')).toBeNull();
    const label = plan.getByRole('textbox', { name: 'Label' });
    await user.clear(label);
    await user.type(label, 'Research{Enter}');
    await waitFor(() => expect(writes().at(-1)?.body).toMatchObject({ steps: [
      { id: 'design-spec', label: 'Design spec', waits: true }, { id: 'draft' }, { id: 'ticket_draft' }, { id: 'sign_off' }, { id: 'create_ticket' },
    ] }));
    await user.click(await plan.findByRole('button', { name: 'Edit Write the plan' }));
    await user.click(plan.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(stepNames(plan)).toEqual(['Design spec', 'Research', 'Sign-off', 'Create the ticket']));
  });

  it('reads my copies again after a change to a stage and after a reset', async () => {
    const user = userEvent.setup();
    serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    expect(reloadSkills).not.toHaveBeenCalled();
    await user.click(plan.getByRole('button', { name: /^Edit/ }));
    await user.click(plan.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(reloadSkills).toHaveBeenCalledExactlyOnceWith({ afterCurrent: true }));
    await user.click(screen.getByRole('button', { name: 'Actions for Debug' }));
    await user.click(await screen.findByRole('menuitem', { name: /Reset Debug to Factory’s/ }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Reset Debug to Factory’s?' })).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(reloadSkills).toHaveBeenCalledTimes(2));
  });

  it('resets a kind after a confirm that names what goes, and shows Factory’s picks', async () => {
    const user = userEvent.setup();
    const { writes } = serve();
    vi.mocked(listKindPicks).mockResolvedValueOnce([pickRow()]).mockResolvedValue([pickRow({ mode: 'manual' })]);
    await renderPane();
    await openKind(user, 'Debug');
    await card('Plan');
    await user.click(screen.getByRole('button', { name: 'Actions for Debug' }));
    await user.click(await screen.findByRole('menuitem', { name: /Reset Debug to Factory’s/ }));
    const confirm = within(await screen.findByRole('dialog', { name: 'Reset Debug to Factory’s?' }));
    expect(confirm.getByText('Plan’s picks for auth go back to Factory’s.')).toBeVisible();
    expect(confirm.getByText('Your version of debug is deleted in every project, with its steps and skills.')).toBeVisible();
    expect(writes()).toEqual([]);
    await user.click(confirm.getByRole('button', { name: 'Reset' }));
    const plan = await card('Plan');
    await waitFor(() => expect(stepNames(plan)).not.toContain('Design spec'));
    expect(writes()).toEqual([{ method: 'POST', path: '/debug/reset', projectId: AUTH_PROJECT_ID }]);
    expect(screen.getByText(/^What you change below is saved in your version of debug/)).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Starts in' })).toHaveTextContent('Manual');
    expect(listKindPicks).toHaveBeenCalledTimes(2);
  });

  it('keeps Reset off until the stages are read, since its confirm couldn’t say what goes', async () => {
    const user = userEvent.setup();
    vi.mocked(authFetch).mockResolvedValue(Response.json({ kinds: 'nope' }));
    await renderPane();
    await openKind(user, 'Debug');
    expect(await screen.findByText('Couldn’t load the stages.')).toBeVisible();
    expect(await openActions(user, 'Debug')).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');
    serve();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await card('Plan');
    expect(await openActions(user, 'Debug')).not.toHaveAttribute('aria-disabled', 'true');
  });

  it.each([
    ['one that can’t be read', 'unreadable', 'Your version of debug is deleted in every project, with its steps, its skills and the text you wrote.'],
    ['one that is switched off', 'version-off', 'Your version of debug is deleted in every project, with its steps and skills.'],
    ['none, under the organization’s', 'managed', null],
  ] as const)('names my version in the reset’s confirm exactly when it goes: %s', async (_name, scene, line) => {
    const user = userEvent.setup();
    serve(scene);
    await renderPane();
    await openKind(user, 'Debug');
    await card('Plan');
    await user.click(await openActions(user, 'Debug'));
    const confirm = within(await screen.findByRole('dialog', { name: 'Reset Debug to Factory’s?' }));
    expect(confirm.getByText('Plan’s picks for auth go back to Factory’s.')).toBeVisible();
    if (line) expect(confirm.getByText(line)).toBeVisible();
    else expect(confirm.queryByText(/is deleted in every project/)).toBeNull();
  });

  it('lists the skills that load with a stage, past the kind’s and its own', async () => {
    const user = userEvent.setup();
    serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    await user.click(plan.getByRole('button', { name: 'Loads with it' }));
    const list = await plan.findByRole('list', { name: 'Loads with it' });
    expect(within(list).getAllByRole('listitem').map(item => item.textContent)).toEqual(['writing-styleBuilt-in']);
    const review = await card('Review');
    await user.click(review.getByRole('button', { name: 'Loads with it' }));
    expect(await review.findByText('No other skills.')).toBeVisible();
  });

  it('reads the skills that load again after a change to the stages', async () => {
    const user = userEvent.setup();
    store.skills = [{ label: 'release-notes', isBuiltin: false }];
    const { previews } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    await user.click(plan.getByRole('button', { name: 'Loads with it' }));
    expect(await plan.findByText('writing-style')).toBeVisible();
    previews.helper = 'changelog';
    await user.click(plan.getByRole('combobox', { name: 'Change Plan’s skill' }));
    await user.click(await screen.findByRole('option', { name: /release-notes/ }));
    expect(await plan.findByText('changelog')).toBeVisible();
    expect(plan.queryByText('writing-style')).toBeNull();
  });

  it('keeps the page and the keyboard on For while another project’s picks load', async () => {
    const user = userEvent.setup();
    serve();
    vi.mocked(listKindPicks).mockResolvedValue([pickRow()]);
    await renderPane({ initialFocusKind: 'debug' });
    await card('Plan');
    let answer: (rows: KindPickRow[]) => void = () => {};
    vi.mocked(listKindPicks).mockReturnValue(new Promise(resolve => { answer = resolve; }));
    await pickFor(user, 'billing');
    expect(await screen.findByText(/The picks above are for billing/)).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Debug', level: 2 })).toBeVisible();
    expect(screen.queryByRole('list', { name: 'Kinds of work' })).toBeNull();
    expect(screen.queryByText('Your defaults')).toBeNull();
    expect(screen.getByRole('combobox', { name: 'For' })).toHaveFocus();
    answer([pickRow({ project_id: BILLING_PROJECT_ID, mode: 'manual' })]);
    expect(await screen.findByRole('combobox', { name: 'Starts in' })).toHaveTextContent('Manual');
    expect(screen.getByRole('combobox', { name: 'For' })).toHaveFocus();
  });

  it('reads the picked project’s stages, and stays on the page when For changes', async () => {
    const user = userEvent.setup();
    const { sent } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    await card('Plan');
    await user.click(screen.getByRole('combobox', { name: 'For' }));
    await user.click(await screen.findByRole('option', { name: 'all your projects' }));
    expect(await screen.findByText('Saved in your version of debug, which still gets Factory’s updates.')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Debug', level: 2 })).toBeVisible();
    expect(sent.map(call => call.projectId)).toEqual([AUTH_PROJECT_ID, null]);
  });

  it('says so when the stages can’t be read, and tries again', async () => {
    const user = userEvent.setup();
    vi.mocked(authFetch).mockResolvedValue(Response.json({ kinds: 'nope' }));
    await renderPane();
    await openKind(user, 'Debug');
    expect(await screen.findByText('Couldn’t load the stages.')).toBeVisible();
    serve();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await card('Plan')).toBeTruthy();
  });

  it('shows the picks alone on a sidecar without the kind-stages routes', async () => {
    const user = userEvent.setup();
    const { sent } = serve();
    sidecar.markers = [];
    await renderPane();
    await openKind(user, 'Debug');
    expect(screen.getByRole('region', { name: 'Picks' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Plan' })).toBeNull();
    expect(sent).toEqual([]);
  });
});

describe('A save beside another change', { timeout: 20_000 }, () => {
  it('waits for a save in flight when I close the kind and open it again, and keeps both steps', async () => {
    const user = userEvent.setup();
    const { answers } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    let land = () => {};
    answers.hold = new Promise(resolve => { land = resolve; });
    await addStep(user, await card('Plan'), 'Research', 'Risks');
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    expect(stepNames(plan)).not.toContain('Risks');
    expect(plan.getByRole('button', { name: 'Add a step before Sign-off' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Actions for Debug' })).toBeDisabled();
    land();
    await plan.findByRole('button', { name: 'Edit Risks' });
    await addStep(user, plan, 'Sign-off', 'Rollout');
    await plan.findByRole('button', { name: 'Edit Rollout' });
    expect(stepNames(plan)).toEqual(['Design spec', 'Risks', 'Research', 'Write the plan', 'Rollout', 'Sign-off', 'Create the ticket']);
  });

  it('reads the stages again when a save made for another project lands', async () => {
    const user = userEvent.setup();
    const { answers, sent } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    let land = () => {};
    answers.hold = new Promise(resolve => { land = resolve; });
    /* The other project's read answers what was there before the save. */
    const before = kindStagesScenario().read(BILLING_PROJECT_ID);
    await addStep(user, await card('Plan'), 'Research', 'Risks');
    const routes = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementationOnce(async () => Response.json(before));
    await pickFor(user, 'billing');
    const plan = await card('Plan');
    expect(stepNames(plan)).not.toContain('Risks');
    vi.mocked(authFetch).mockImplementation(routes);
    land();
    await waitFor(() => expect(stepNames(plan)).toContain('Risks'));
    expect(sent.at(-1)).toEqual({ method: 'GET', path: '', projectId: BILLING_PROJECT_ID });
  });

  it('refuses a save made from an older view, keeps what I typed in its place, and saves it over the steps as they are', async () => {
    const user = userEvent.setup();
    const { scenario } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    await user.click(plan.getByRole('button', { name: 'Add a step before Sign-off' }));
    await user.type(plan.getByRole('textbox', { name: 'Label' }), 'Rollout');
    /* Another window adds a step ahead of the one open here. */
    scenario.save(null, 'debug', 'start_work', { shown: PLAN, steps: [
      { label: 'Risks', waits: true }, { id: 'design-spec', label: 'Design spec', waits: true },
      { id: 'draft' }, { id: 'ticket_draft' }, { id: 'sign_off' }, { id: 'create_ticket' },
    ] });
    await user.click(plan.getByRole('button', { name: 'Save' }));
    expect(await plan.findByText(STALE)).toBeVisible();
    await waitFor(() => expect(stepNames(plan)[0]).toBe('Risks'));
    expect(plan.getByRole('textbox', { name: 'Label' })).toHaveValue('Rollout');
    await user.click(plan.getByRole('button', { name: 'Save' }));
    await plan.findByRole('button', { name: 'Edit Rollout' });
    expect(stepNames(plan)).toEqual(['Risks', 'Design spec', 'Research', 'Write the plan', 'Rollout', 'Sign-off', 'Create the ticket']);
  });

  it('holds the stages and Reset while a pick saves', async () => {
    const user = userEvent.setup();
    serve();
    vi.mocked(listKindPicks).mockResolvedValue([pickRow()]);
    let land: (row: KindPickRow) => void = () => {};
    vi.mocked(saveKindPick).mockReturnValue(new Promise(resolve => { land = resolve; }));
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    await user.click(screen.getByRole('combobox', { name: 'Starts in' }));
    await user.click(await screen.findByRole('option', { name: 'Manual' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for Debug' })).toBeDisabled());
    expect(plan.getByRole('button', { name: 'Edit Design spec' })).toBeDisabled();
    expect(plan.getByRole('combobox', { name: 'Change Plan’s skill' })).toBeDisabled();
    land(pickRow({ project_id: AUTH_PROJECT_ID, mode: 'manual' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Actions for Debug' })).toBeEnabled());
    expect(plan.getByRole('button', { name: 'Edit Design spec' })).toBeEnabled();
  });
});

describe('The step editor', { timeout: 20_000 }, () => {
  it('turns the card’s other changes off while it is open', async () => {
    const user = userEvent.setup();
    serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    const others = () => [
      plan.getByRole('button', { name: 'Add a step before Research' }), plan.getByRole('button', { name: 'Use start-work’s steps' }),
      plan.getByRole('combobox', { name: 'Change Plan’s skill' }),
    ];
    await user.click(plan.getByRole('button', { name: 'Edit Design spec' }));
    others().forEach(control => expect(control).toBeDisabled());
    await user.click(plan.getByRole('button', { name: 'Cancel' }));
    others().forEach(control => expect(control).toBeEnabled());
    await user.click(plan.getByRole('button', { name: 'Add a step before Research' }));
    expect(plan.getByRole('button', { name: 'Edit Design spec' })).toBeDisabled();
  });

  it('gives the keyboard back to where it was, each way it closes', async () => {
    const user = userEvent.setup();
    serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    const button = (name: string) => plan.getByRole('button', { name });
    await user.click(button('Edit Design spec'));
    await user.click(button('Cancel'));
    expect(button('Edit Design spec')).toHaveFocus();
    await user.click(button('Add a step before Write the plan'));
    await user.keyboard('{Escape}');
    expect(button('Add a step before Write the plan')).toHaveFocus();
    await addStep(user, plan, 'Write the plan', 'Risks');
    await waitFor(() => expect(button('Edit Risks')).toHaveFocus());
    await user.click(button('Edit Risks'));
    await user.type(plan.getByRole('textbox', { name: 'Label' }), ' first{Enter}');
    await waitFor(() => expect(button('Edit Risks first')).toHaveFocus());
    await user.click(button('Edit Risks first'));
    await user.click(button('Remove'));
    await waitFor(() => expect(button('Add a step before Write the plan')).toHaveFocus());
    await user.click(button('Use start-work’s steps'));
    await waitFor(() => expect(plan.getByRole('heading', { name: 'Plan' })).toHaveFocus());
  });

  it('goes back to the label after a refused save', async () => {
    const user = userEvent.setup();
    const { answers } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    await user.click(plan.getByRole('button', { name: 'Edit Design spec' }));
    answers.refuse = { status: 422, detail: 'stage_steps_reserved' };
    await user.click(plan.getByRole('button', { name: 'Save' }));
    await plan.findByText(/^Factory keeps this name/);
    expect(plan.getByRole('textbox', { name: 'Label' })).toHaveFocus();
  });

  it.each(STEPS_ERROR_CODES)('explains a label refused for %s in the page’s own words', async (code) => {
    const user = userEvent.setup();
    const { answers } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    await user.click(plan.getByRole('button', { name: 'Edit Design spec' }));
    answers.refuse = { status: 422, detail: 'stage_steps_' + code };
    await user.click(plan.getByRole('button', { name: 'Save' }));
    const message = await plan.findByRole('alert');
    expect(message.textContent).toMatch(/[a-z]\.$/);
    expect(message.textContent).not.toMatch(/marker|\bids?\b|declaration|\((?:stop|work)\)|stepErrors|Couldn’t save/i);
  });

  it.each([
    ['the organization takes the kind over', 'managed'],
    ['my version is switched off', 'version-off'],
  ] as const)('closes when %s, and says that nothing was saved', async (_name, scene) => {
    const user = userEvent.setup();
    const { scenario } = serve();
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    await user.click(plan.getByRole('button', { name: 'Edit Design spec' }));
    await user.type(plan.getByRole('textbox', { name: 'Label' }), ' two');
    scenario.become(scene);
    await user.click(plan.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(plan.queryByRole('group', { name: 'Step' })).toBeNull());
    expect(plan.getByRole('alert')).toHaveTextContent(LOCKED);
    expect(plan.getByRole('heading', { name: 'Plan' })).toHaveFocus();
    expect(screen.queryByRole('button', { name: /^(Edit|Add a step|Use )/ })).toBeNull();
  });
});

describe('What the page locks', { timeout: 20_000 }, () => {
  it.each([
    ['switched off', 'version-off', 'Your version of debug is switched off, so the stages below run without it.'],
    ['limited to other projects', 'version-elsewhere', 'Your version of debug is limited to other projects, so the stages below run without it.'],
  ] as const)('turns the stages’ edits off while my version is %s', async (_name, scene, line) => {
    const user = userEvent.setup();
    serve(scene);
    await renderPane();
    await openKind(user, 'Debug');
    const plan = await card('Plan');
    expect(screen.getByText(line)).toBeVisible();
    expect(stepNames(plan)).toEqual(['Research', 'Write the plan', 'Sign-off', 'Create the ticket']);
    expect(screen.queryByRole('button', { name: /^(Edit|Add a step|Use )/ })).toBeNull();
    expect(screen.queryByRole('combobox', { name: /^Change/ })).toBeNull();
    await openKind(user, 'Feature');
    expect((await card('Plan')).getByRole('button', { name: 'Add a step before Research' })).toBeEnabled();
  });

  it('offers no other skill where a team’s kind runs one of the organization’s that sets the steps', async () => {
    const user = userEvent.setup();
    serve('managed-pick');
    await renderPane();
    await openKind(user, 'Feature');
    const build = await card('Build');
    expect(build.getByRole('button', { name: 'acme-build' })).toBeVisible();
    expect(build.getByText('Your organization sets Build’s steps.')).toBeVisible();
    expect(build.queryByRole('combobox', { name: /^Change/ })).toBeNull();
    expect((await card('Plan')).getByRole('combobox', { name: 'Change Plan’s skill' })).toBeEnabled();
  });
});

describe('A team’s version under mine', { timeout: 20_000 }, () => {
  it('says that mine replaces it when I changed only a skill', async () => {
    const user = userEvent.setup();
    serve('team-version');
    await renderPane();
    await openKind(user, 'Feature');
    await card('Review');
    expect(screen.getAllByText('Replaces the team’s')).toHaveLength(1);
    expect(screen.getByText(/^Saved in your version of feature/)).toHaveTextContent(/Replaces the team’s$/);
  });

  it('names the source of the team skill a stage runs in its menu', async () => {
    const user = userEvent.setup();
    serve('team-version');
    await renderPane();
    await openKind(user, 'Feature');
    await user.click((await card('Build')).getByRole('combobox', { name: 'Change Build’s skill' }));
    expect(await screen.findByRole('option', { name: /team-build/ })).toHaveTextContent('factory-skills');
  });
});

/* App's arrangement: Settings shows the pane, and the skill view waits while
   Settings is open; onShowFactory closes Settings, as App's does. */
function SettingsOverFactory({ initialProjectId }: { initialProjectId: string | null }) {
  const [settingsOpen, setSettingsOpen] = useState(true);
  return <FactoryProjectSettingsProvider {...sources} suspended={settingsOpen} onShowFactory={() => setSettingsOpen(false)}>
    {settingsOpen && <section aria-label="Settings">
      <FactoryKindsPane projects={projects} models={[]} initialProjectId={initialProjectId} />
    </section>}
  </FactoryProjectSettingsProvider>;
}

const teamDebug: SkillLibraryItem = {
  id: 'src_3f9a1c2e:debug/SKILL.md', kind: 'skill', name: 'debug', description: 'Find the cause the team way.',
  origin: 'team', source_id: 'src_3f9a1c2e', source_name: 'factory-skills', path: 'debug/SKILL.md', version: '9f1c2ab4d7e0',
  enabled: true, enabled_project_ids: [AUTH_PROJECT_ID],
};

describe("A stage's skill", { timeout: 20_000 }, () => {
  it("closes Settings and opens in Factory's reader for the For project", async () => {
    const user = userEvent.setup({ delay: null });
    serve();
    codingApi.skillLibrary.mockResolvedValue({ sources: [], items: [] });
    store.skills = [{ label: 'team-review-checklist', description: 'My checks.', declarative: 'Run each check.', isBuiltin: false }];
    render(<SettingsOverFactory initialProjectId={AUTH_PROJECT_ID} />);
    await screen.findByRole('list', { name: 'Kinds of work' });
    await openKind(user, 'Feature');
    await user.click((await card('Review')).getByRole('button', { name: 'team-review-checklist' }));
    expect(screen.queryByRole('region', { name: 'Settings' })).toBeNull();
    const dialog = await screen.findByRole('dialog', { name: 'team-review-checklist' });
    expect(within(dialog).getByText('Run each check.')).toBeInTheDocument();
    // It was opened from Settings, so no Project settings sit behind it.
    expect(within(dialog).queryByRole('button', { name: 'Project settings' })).toBeNull();
  });
});
