import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SkillLayerAnswer } from '../../../../shared/factory-contract';
import type { SkillLibraryItem } from '../../code/api';
import type { CoworkSkill } from '../../lib/skillsStore';
import type { SkillLayersLoad, SkillLayersOptions } from '../skills/useSkillLayers';

const host = vi.hoisted(() => ({ supportsHostedClaude: vi.fn(() => true), supportsEngine: vi.fn(() => true), launch: vi.fn() }));
/* The skill layer read, answered per Project by each test. */
const layerRead = vi.hoisted(() => ({
  answer: (() => ({ status: 'unavailable' })) as (projectId: string | null) => SkillLayersLoad,
  calls: [] as SkillLayersOptions[],
}));
const store = vi.hoisted(() => ({ skills: [] as CoworkSkill[] }));
const { codingApi } = vi.hoisted(() => ({
  codingApi: { models: vi.fn(async () => ({ items: [] })), skillLibrary: vi.fn(), skillDocument: vi.fn() },
}));

vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('./api', async importOriginal => ({
  ...await importOriginal<typeof import('./api')>(), listKindPicks: vi.fn(async () => []),
}));
vi.mock('../../code/api', () => ({ codingApi }));
vi.mock('../skills/useSkillLayers', () => ({
  useSkillLayers: (options: SkillLayersOptions) => {
    layerRead.calls.push(options);
    return { load: layerRead.answer(options.projectId), reload: () => {} };
  },
}));
vi.mock('../../lib/skillsStore', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/skillsStore')>(),
  useSkills: () => ({ skills: store.skills, catalogueStatus: 'loaded', reload: vi.fn(), canShare: false }),
}));

import { resetSkillLibraryCache } from '../../code/useSkillLibrary';
import { FactoryProjectSettingsProvider, type FactoryProjectSettingsSources } from '../projectSettings/FactoryProjectSettings';
import {
  AUTH_ANSWER, AUTH_PROJECT_ID, LAYERS, OPS_ANSWER, OPS_PROJECT_ID, TEAM, YOURS_UNAVAILABLE, layersFor,
} from '../skills/skillLayerFixtures';
import { FactoryKindsPane } from './FactoryKindsPane';
import { listKindPicks } from './api';

/* auth's answer with a team skill and one that can't be read on kinds of
   work: the team's debug and the user's own docs. */
const AUTH_KINDS: SkillLayerAnswer = { ...AUTH_ANSWER, skills: { ...AUTH_ANSWER.skills, debug: TEAM, docs: YOURS_UNAVAILABLE } };

function answerByProject(projectId: string | null): SkillLayersLoad {
  if (projectId === null) return { status: 'ready', layers: LAYERS };
  return { status: 'ready', layers: layersFor(projectId === AUTH_PROJECT_ID ? AUTH_KINDS : OPS_ANSWER) };
}

const projects = [{ id: AUTH_PROJECT_ID, name: 'auth' }, { id: OPS_PROJECT_ID, name: 'ops-tools' }];

function skillCell(kind: string) {
  return within(screen.getByRole('rowheader', { name: kind }).closest('tr')!.querySelectorAll('td')[0]);
}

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

/* The pane in App's provider, which supplies the skill opener. */
async function renderPane(initialProjectId: string | null = null) {
  render(<FactoryProjectSettingsProvider {...sources}>
    <FactoryKindsPane projects={projects} models={[]} initialProjectId={initialProjectId} onOpenSkills={vi.fn()} />
  </FactoryProjectSettingsProvider>);
  await screen.findByRole('table', { name: 'Kinds of work' });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listKindPicks).mockResolvedValue([]);
  layerRead.answer = answerByProject;
  layerRead.calls = [];
  store.skills = [];
  resetSkillLibraryCache();
});

/* The project's Mode pick in New work item comes before a kind's mode
   (project_modes in cowork-server), so the intro says so. */
it('says a kind’s row sets the mode a new work item starts in unless New work item kept a Mode pick for the project or the setting is Auto', async () => {
  await renderPane();
  expect(screen.getByText('Each kind is a skill. Its row sets Plan’s picks, with the same menus as New work item, and the mode a new work '
    + 'item starts in, unless New work item kept a Mode pick for the project or Mode for new work items is Auto.')).toBeVisible();
});

it('focuses the requested project’s kind harness when its settings load', async () => {
  vi.mocked(listKindPicks).mockResolvedValue([
    { id: 'user-feature', owner_user_id: 'owner', project_id: null, work_kind: 'feature',
      harness: 'claude_code', launch_mode: 'mindshub', model: null, effort: null, ultracode: false, mode: 'manual' },
    { id: 'project-feature', owner_user_id: 'owner', project_id: AUTH_PROJECT_ID, work_kind: 'feature',
      harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, mode: 'manual' },
  ]);
  render(<FactoryProjectSettingsProvider {...sources}>
    <FactoryKindsPane projects={projects} models={[]} initialProjectId={AUTH_PROJECT_ID}
      initialFocusKind="feature" onOpenSkills={vi.fn()} />
  </FactoryProjectSettingsProvider>);
  const row = await screen.findByRole('rowheader', { name: 'Feature' });
  const picker = within(row.closest('tr')!).getByRole('button', { name: 'Claude · your sign-in' });
  expect(listKindPicks).toHaveBeenCalledWith(AUTH_PROJECT_ID, expect.any(AbortSignal));
  await waitFor(() => expect(picker).toHaveFocus());
});

it('focuses actions when the requested kind no longer has a harness row', async () => {
  render(<FactoryProjectSettingsProvider {...sources}>
    <FactoryKindsPane projects={projects} models={[]} initialProjectId={AUTH_PROJECT_ID}
      initialFocusKind="feature" onOpenSkills={vi.fn()} />
  </FactoryProjectSettingsProvider>);
  const actions = await screen.findByRole('button', { name: 'Actions for Feature' });
  await waitFor(() => expect(actions).toHaveFocus());
  await userEvent.keyboard('{Enter}');
  expect(await screen.findByRole('menuitem', { name: /Reset to the shipped picks/ })).toBeVisible();
});

describe('The Kinds of work Skill column', () => {
  it("shows each kind's winning skill and its layer for all projects, from the answer a new Project gets", async () => {
    await renderPane();

    expect(skillCell('Feature').getByRole('button', { name: 'feature' })).toBeInTheDocument();
    expect(skillCell('Feature').getByText('Yours')).toBeInTheDocument();
    expect(skillCell('Security').getByText('Managed')).toBeInTheDocument();
    expect(skillCell('Small fix').getByRole('button', { name: 'small-fix' })).toBeInTheDocument();
    expect(skillCell('Small fix').getByText('Built-in')).toBeInTheDocument();
    expect(skillCell('Dependency update').getByRole('button', { name: 'dependency-update' })).toBeInTheDocument();
    expect(layerRead.calls).toContainEqual({ projectId: null, enabled: true });
    // The layer is Cowork's muted Badge at size sm, as the board draws it.
    expect(skillCell('Security').getByText('Managed')).toHaveClass('bg-surface-2', 'text-ink-3', 'h-5');
  });

  it("shows the For project's winners, with each layer's label", async () => {
    const user = userEvent.setup();
    await renderPane(AUTH_PROJECT_ID);

    expect(screen.getByText('A row for this project wins over your own row here.')).toBeVisible();
    expect(skillCell('Debug').getByText('Team · factory-skills')).toBeInTheDocument();
    expect(skillCell('Docs').getByText('Yours · can’t be read')).toBeInTheDocument();
    expect(skillCell('Feature').getByText('Yours')).toBeInTheDocument();
    expect(skillCell('Security').getByText('Managed')).toBeInTheDocument();
    expect(skillCell('Ops').getByText('Built-in')).toBeInTheDocument();
    expect(layerRead.calls).toContainEqual({ projectId: AUTH_PROJECT_ID, enabled: true });

    await user.click(screen.getByRole('combobox', { name: 'For' }));
    await user.click(await screen.findByRole('option', { name: 'all your projects' }));
    expect(await skillCell('Debug').findByText('Built-in')).toBeInTheDocument();
    expect(layerRead.calls.at(-1)).toEqual({ projectId: null, enabled: true });
  });

  it.each([
    ['while the read loads', (): SkillLayersLoad => ({ status: 'loading' })],
    ["when the read can't answer", (): SkillLayersLoad => ({ status: 'unavailable' })],
    ["for a Project whose team sources can't be read", answerByProject],
  ])("keeps today's plain slug %s", async (_case, answer) => {
    layerRead.answer = answer;
    await renderPane(OPS_PROJECT_ID);

    expect(skillCell('Small fix').getByText('small-fix').tagName).toBe('CODE');
    expect(skillCell('Small fix').queryByRole('button')).toBeNull();
    expect(skillCell('Feature').queryByText(/Yours|Built-in/)).toBeNull();
  });

  it('no longer offers + Add a kind, and keeps Edit in Skills', async () => {
    await renderPane();
    expect(screen.queryByRole('button', { name: /Add a kind/ })).toBeNull();
    expect(screen.queryByText(/Add a kind/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit in Skills' })).toBeInTheDocument();
  });
});

/* App's arrangement: Settings shows the pane, and the skill view waits while
   Settings is open; onShowFactory closes Settings, as App's does. */
function SettingsOverFactory({ initialProjectId }: { initialProjectId: string | null }) {
  const [settingsOpen, setSettingsOpen] = useState(true);
  return <FactoryProjectSettingsProvider {...sources} suspended={settingsOpen} onShowFactory={() => setSettingsOpen(false)}>
    {settingsOpen && <section aria-label="Settings">
      <FactoryKindsPane projects={projects} models={[]} initialProjectId={initialProjectId} onOpenSkills={vi.fn()} />
    </section>}
  </FactoryProjectSettingsProvider>;
}

const teamDebug: SkillLibraryItem = {
  id: 'src_3f9a1c2e:debug/SKILL.md', kind: 'skill', name: 'debug', description: 'Find the cause the team way.',
  origin: 'team', source_id: 'src_3f9a1c2e', source_name: 'factory-skills', path: 'debug/SKILL.md', version: '9f1c2ab4d7e0',
  enabled: true, enabled_project_ids: [AUTH_PROJECT_ID],
};

describe("A Skill cell's click", { timeout: 20_000 }, () => {
  it("closes Settings and opens the skill in Factory's reader for the For project", async () => {
    const user = userEvent.setup({ delay: null });
    codingApi.skillLibrary.mockResolvedValue({ sources: [], items: [teamDebug] });
    codingApi.skillDocument.mockResolvedValue({
      item: teamDebug, files: ['SKILL.md'], selected_path: 'SKILL.md', content: '---\nname: debug\n---\n\nReproduce it first.',
    });
    render(<SettingsOverFactory initialProjectId={AUTH_PROJECT_ID} />);
    await screen.findByRole('table', { name: 'Kinds of work' });

    await user.click(skillCell('Debug').getByRole('button', { name: 'debug' }));
    expect(screen.queryByRole('region', { name: 'Settings' })).toBeNull();
    const dialog = await screen.findByRole('dialog', { name: 'debug' });
    expect(within(dialog).getByText('debug · Team · factory-skills · replaces the built-in')).toBeInTheDocument();
    expect(within(dialog).getByText('Read only here. Your team edits it in the factory-skills repository.')).toBeInTheDocument();
    expect(await within(dialog).findByText('Reproduce it first.')).toBeInTheDocument();
    expect(codingApi.skillLibrary).toHaveBeenCalledWith(AUTH_PROJECT_ID);
    // It was opened from Settings, so no Project settings sit behind it.
    expect(within(dialog).queryByRole('button', { name: 'Project settings' })).toBeNull();
  });

  it('opens the skill a new Project gets when For is all your projects, with no back link', async () => {
    const user = userEvent.setup({ delay: null });
    store.skills = [{ label: 'feature', description: 'My feature.', declarative: 'My feature steps.', isBuiltin: false }];
    render(<SettingsOverFactory initialProjectId={null} />);
    await screen.findByRole('table', { name: 'Kinds of work' });

    await user.click(skillCell('Feature').getByRole('button', { name: 'feature' }));
    expect(screen.queryByRole('region', { name: 'Settings' })).toBeNull();
    const dialog = await screen.findByRole('dialog', { name: 'feature' });
    expect(within(dialog).getByText('feature · Yours · replaces the built-in')).toBeInTheDocument();
    expect(within(dialog).getByText('My feature steps.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Project settings' })).toBeNull();
  });
});
