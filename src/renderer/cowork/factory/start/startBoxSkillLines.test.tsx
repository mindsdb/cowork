/*
 * The Start box's skill lines: under the box, before Start, one line for each
 * of the first agent's skills that isn't the built-in in the picked project.
 * The skill layer read stands in through its hook, so each test sets the
 * answer the box sees.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SkillLayerAnswer, SkillLayerState, StartHarness } from '../../../../shared/factory-contract';
import {
  AUTH_ANSWER, AUTH_PROJECT_ID, BUILT_IN, FACTORY_SKILL_SLUGS, MANAGED, TEAM, YOURS, layersFor,
} from '../skills/skillLayerFixtures';
import type { SkillLayersLoad, SkillLayersOptions } from '../skills/useSkillLayers';
import { FactoryStartBox } from './FactoryStartBox';
import { createStartWorkItem, readStartPrefill } from './startRequest';
import type { ResolvedStartPrefill } from './firstStart';
import { expectTurnedOn } from '../../../../../tests/helpers/turnedOff';

const host = vi.hoisted(() => ({
  supportsHostedClaude: vi.fn(), supportsEngine: vi.fn(), preflight: vi.fn(), readMemory: vi.fn(), launch: vi.fn(),
  heldSetup: vi.fn(), onOpened: vi.fn(() => () => {}), agents: vi.fn(async () => []), readPermission: vi.fn(),
  mindshubNotices: vi.fn(async () => []),
}));
/* The answer the box's skill layer read gives, and each read it asks for. */
const skillLayers = vi.hoisted(() => ({ dependencies: false, load: { status: 'unavailable' } as SkillLayersLoad, reads: [] as SkillLayersOptions[] }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('../../code/api', () => ({
  codingApi: { project: async () => ({ resources: [] }), models: async () => ({ items: [] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('./startRequest', async actual => ({ ...await actual<typeof import('./startRequest')>(), createStartWorkItem: vi.fn(), readStartPrefill: vi.fn() }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => vi.fn() }));
vi.mock('../skills/skillDependencies', async actual => ({
  ...await actual<typeof import('../skills/skillDependencies')>(),
  useSkillDependenciesSupported: () => skillLayers.dependencies,
}));
vi.mock('../skills/useSkillLayers', () => ({
  useSkillLayers: (options: SkillLayersOptions) => {
    skillLayers.reads.push(options);
    return { load: skillLayers.load, reload: () => {} };
  },
}));
vi.mock('../../components/ProjectPicker', () => ({ default: ({ project, projects, onChange }: {
  project: { id: string } | null; projects: { id: string; name: string }[]; onChange: (project: { id: string; name: string } | null) => void;
}) => <select aria-label="Project" value={project?.id ?? ''} onChange={event => onChange(projects.find(row => row.id === event.target.value) ?? null)}>
  <option value="">No project</option>
  {projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
</select> }));

const auth = { id: AUTH_PROJECT_ID, name: 'auth' };
const props = { storeKey: 'user1/auth', initialProjectId: auth.id, projects: [auth] };

/* The start prefill for the harness the box reads it for. */
function prefill(harness: StartHarness = 'claude_code'): ResolvedStartPrefill {
  return {
    prefill: { harness, launch_mode: harness === 'claude_code' ? 'own_login' : null, model: null, effort: null, ultracode: false, mode: 'manual' },
    prefill_source: 'harness_default',
  };
}

/* auth's answer with `winners` in place of its own skills. */
function authWith(winners: Readonly<Record<string, SkillLayerState>>): SkillLayerAnswer {
  return { ...AUTH_ANSWER, skills: { ...AUTH_ANSWER.skills, ...winners } };
}

function answer(project: SkillLayerAnswer): void {
  skillLayers.load = { status: 'ready', layers: layersFor(project) };
}

const lines = () => [...document.querySelectorAll('.factory-start__skill-line')].map(line => line.textContent);
const start = () => screen.getByRole('button', { name: /^Start$/ });

async function fill(text: string, kind: string) {
  fireEvent.change(screen.getByRole('textbox', { name: /describe the work/i }), { target: { value: text } });
  await userEvent.click(screen.getByRole('combobox', { name: /^Kind/ }));
  await userEvent.click(screen.getByRole('option', { name: new RegExp(kind, 'i') }));
  await waitFor(() => expectTurnedOn(start()));
}

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  skillLayers.load = { status: 'unavailable' };
  skillLayers.reads = [];
  skillLayers.dependencies = false;
  host.supportsHostedClaude.mockReturnValue(true);
  host.supportsEngine.mockReturnValue(true);
  host.preflight.mockResolvedValue([]);
  host.readMemory.mockResolvedValue(null);
  host.readPermission.mockResolvedValue(null);
  host.heldSetup.mockResolvedValue(null);
  host.onOpened.mockReturnValue(() => {});
  host.agents.mockResolvedValue([]);
  vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) => prefill(harness));
});

describe("the Start box's skill lines", () => {
  it('skips the legacy layer read when the sidecar serves dependency previews', async () => {
    skillLayers.dependencies = true;
    render(<FactoryStartBox {...props} />);
    await screen.findByRole('textbox', { name: /describe the work/i });
    expect(skillLayers.reads.length).toBeGreaterThan(0);
    expect(skillLayers.reads.every(read => !read.enabled)).toBe(true);
  });

  it.each([
    ['your own', YOURS, 'Start work runs your feature (replaces the built-in).'],
    ["the team's", TEAM, 'Start work runs the team’s feature (replaces the built-in).'],
    ["the organization's", MANAGED, 'Start work runs your organization’s feature (replaces the built-in).'],
  ])('names the kind’s skill when it is %s, read for the picked project', async (_layer, state, line) => {
    answer(authWith({ feature: state }));
    render(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test', 'Feature');
    expect(lines()).toEqual([line]);
    expect(skillLayers.reads.at(-1)).toEqual({ projectId: auth.id, enabled: true });
  });

  it("names the kind's skill and then Start work's own, each that isn't the built-in", async () => {
    answer(authWith({ feature: YOURS, 'start-work': TEAM }));
    render(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test', 'Feature');
    expect(lines()).toEqual([
      'Start work runs your feature (replaces the built-in).',
      'Start work runs the team’s start-work (replaces the built-in).',
    ]);
  });

  it('shows no line when every skill Start work runs is the built-in', async () => {
    answer({ ...AUTH_ANSWER, skills: Object.fromEntries(FACTORY_SKILL_SLUGS.map(slug => [slug, BUILT_IN])) });
    render(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test', 'Feature');
    expect(lines()).toEqual([]);
    expect(screen.queryByText(/replaces the built-in/)).toBeNull();
  });

  it('drops the line when the user picks a Codex tab, and shows it again back on Claude Code', async () => {
    answer(authWith({ feature: YOURS }));
    render(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test', 'Feature');
    expect(lines()).toEqual(['Start work runs your feature (replaces the built-in).']);
    await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Codex · your sign-in' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Agents Codex · your sign-in' })).toBeVisible());
    expect(lines()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
    await userEvent.click(screen.getByRole('menuitemradio', { name: 'Claude · your sign-in' }));
    await waitFor(() => expect(lines()).toEqual(['Start work runs your feature (replaces the built-in).']));
  });

  it.each([
    ['while the read runs', { status: 'loading' }],
    ['when the read is unavailable', { status: 'unavailable' }],
  ] as const)('shows no line %s', async (_when, load) => {
    skillLayers.load = load;
    render(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test', 'Feature');
    expect(lines()).toEqual([]);
  });

  it('reads nothing and shows no line before a project is picked', async () => {
    answer(authWith({ feature: YOURS }));
    render(<FactoryStartBox {...props} initialProjectId={null} />);
    fireEvent.change(screen.getByRole('textbox', { name: /describe the work/i }), { target: { value: 'Fix the flaky login test' } });
    await userEvent.click(screen.getByRole('combobox', { name: /^Kind/ }));
    await userEvent.click(screen.getByRole('option', { name: /Feature/i }));
    expect(lines()).toEqual([]);
    expect(skillLayers.reads.at(-1)).toEqual({ projectId: null, enabled: false });
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: auth.id } });
    await waitFor(() => expect(lines()).toEqual(['Start work runs your feature (replaces the built-in).']));
  });

  it('drops the line once Start sends the work', async () => {
    answer(authWith({ feature: YOURS }));
    vi.mocked(createStartWorkItem).mockReturnValue(new Promise(() => {}));
    render(<FactoryStartBox {...props} />);
    await fill('Fix the flaky login test', 'Feature');
    expect(lines()).toEqual(['Start work runs your feature (replaces the built-in).']);
    await userEvent.click(start());
    await waitFor(() => expect(createStartWorkItem).toHaveBeenCalledOnce());
    expect(lines()).toEqual([]);
  });
});
