import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { CoworkSkill, SkillCatalogueStatus } from '../../lib/skillsStore';

const store = vi.hoisted(() => ({
  skills: null as CoworkSkill[] | null,
  catalogueStatus: 'idle' as SkillCatalogueStatus,
  reload: vi.fn(),
}));

vi.mock('../../lib/skillsStore', () => ({
  useSkills: () => ({ skills: store.skills, catalogueStatus: store.catalogueStatus, reload: store.reload, canShare: false }),
  useSkillNames: () => new Set<string>(),
}));
vi.mock('../library/mermaid/bundle', () => ({ loadMermaidBundle: vi.fn(() => new Promise(() => {})) }));

const { codingApi } = vi.hoisted(() => ({
  codingApi: {
    projects: vi.fn(),
    project: vi.fn(),
    legacyProject: vi.fn(),
    updateProject: vi.fn(),
    engines: vi.fn(async () => [{ id: 'codex', label: 'Codex', adapter_version: '1', available: true }]),
    models: vi.fn(async () => ({ items: ['gpt-5.6-sol'] })),
    computers: vi.fn(async () => ({ items: [] })),
    workspaceModes: vi.fn(async () => ({ supported: ['worktree'], default: 'worktree' })),
    projectResources: vi.fn(async () => ({ items: [] })),
    skillLibrary: vi.fn(async () => ({ sources: [], items: [] })),
    githubRepositories: vi.fn(async () => ({ items: [], next_page: null })),
    resolveLocalResource: vi.fn(),
    playbook: vi.fn(),
  },
}));
vi.mock('../../code/api', () => ({ codingApi }));
vi.mock('../../../platform/host', () => ({
  getAccessToken: () => Promise.resolve(null),
  onMindsHubCredentialChanged: () => () => {},
  host: { getApiOrigin: () => 'http://localhost', openExternal: vi.fn(), openPath: vi.fn(), pickCodeFolder: vi.fn() },
}));

import type { CodeProject } from '../../code/api';
import { resetSkillLibraryCache } from '../../code/useSkillLibrary';
import {
  FactoryProjectSettingsProvider,
  useOpenFactoryProjectSettings,
  useOpenFactorySkill,
  type FactoryProjectSettingsSources,
} from '../projectSettings/FactoryProjectSettings';
import { FactorySkillView } from './FactorySkillView';

const READ_ONLY = "Read only here. Edit it in Cowork's Skills library, where its versions live.";

const kickoff: CoworkSkill = {
  label: 'kickoff-ticket',
  description: 'Build a planned work item in its own worktree.',
  declarative: [
    '## Steps',
    '',
    'Picks, Plan, Code, Your sign-off.',
    '',
    '```mermaid',
    'flowchart TD',
    '  A[Plan] --> B[Build]',
    '```',
  ].join('\n'),
  enabled: true,
};

/* The desktop's unedited seeded copy of the built-in, as cowork-server lists
   it: the caller's own entry under the bare name, a built-in while it is still
   as shipped, changed only through Adapt, and the only entry it marks
   adaptable. */
const seededKickoff: CoworkSkill = {
  ...kickoff, isBuiltin: true, canEdit: false, capabilities: { canEdit: false, canDelete: true, canDisable: false }, canAdapt: true,
};

function showList(skills: CoworkSkill[] | null, status: SkillCatalogueStatus = 'loaded') {
  store.skills = skills;
  store.catalogueStatus = status;
}

beforeEach(() => {
  vi.clearAllMocks();
  showList([kickoff]);
});

function renderView(label = 'kickoff-ticket') {
  const onBack = vi.fn();
  const onEditInSkillsLibrary = vi.fn();
  render(<FactorySkillView label={label} onBack={onBack} onEditInSkillsLibrary={onEditInSkillsLibrary} />);
  return { onBack, onEditInSkillsLibrary };
}

describe("Factory's read-only skill view", () => {
  const packagedKickoff = {
    ...kickoff, label: 'cowork-factory:kickoff-ticket', isBuiltin: true, declarative: 'Shipped instructions.',
  };

  it('opens the selected packaged resource when a custom skill has the same name', async () => {
    const user = userEvent.setup();
    showList([
      { ...kickoff, declarative: 'Private local directions.' },
      packagedKickoff,
    ]);
    const { onEditInSkillsLibrary } = renderView(packagedKickoff.label);
    expect(screen.getByRole('heading', { name: 'kickoff-ticket' })).toBeInTheDocument();
    expect(screen.getByText('Shipped instructions.')).toBeInTheDocument();
    expect(screen.queryByText('Private local directions.')).toBeNull();
    expect(screen.getByText('Built-in skills are read only.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open Skills' }));
    expect(onEditInSkillsLibrary).toHaveBeenCalledWith('cowork-factory:kickoff-ticket');
  });

  it('keeps the selected custom resource when a namespaced starter also exists', async () => {
    const user = userEvent.setup();
    showList([packagedKickoff, { ...kickoff, declarative: 'Private local directions.' }]);
    const { onEditInSkillsLibrary } = renderView(kickoff.label);
    expect(screen.getByText('Private local directions.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit in the Skills library' }));
    expect(onEditInSkillsLibrary).toHaveBeenCalledWith(kickoff.label);
  });

  it('resolves an older bare link when only the packaged resource exists', () => {
    showList([packagedKickoff]);
    renderView(kickoff.label);
    expect(screen.getByText('Shipped instructions.')).toBeInTheDocument();
  });

  it('shows a missing packaged resource even if a custom skill has the old bare label', () => {
    renderView(packagedKickoff.label);
    expect(screen.getByText(`The Skills library has no skill named ${packagedKickoff.label}.`)).toBeInTheDocument();
  });

  it('shows the skill read only, with its kind, its source, the read-only line and the way to edit it', () => {
    renderView();

    const article = screen.getByRole('article', { name: 'kickoff-ticket' });
    expect(within(article).getByRole('heading', { level: 1, name: 'kickoff-ticket' })).toBeInTheDocument();
    expect(within(article).getByText('Skill')).toBeInTheDocument();
    expect(within(article).getByText('kickoff-ticket · from the Skills library')).toBeInTheDocument();
    expect(within(article).getByText(READ_ONLY)).toBeInTheDocument();
    expect(within(article).getByRole('button', { name: 'Edit in the Skills library' })).toBeInTheDocument();
    expect(within(article).getByRole('button', { name: 'Project settings' })).toBeInTheDocument();
    // The board's "What it does" section holds the skill's description.
    const whatItDoes = within(article).getByRole('heading', { level: 2, name: 'What it does' });
    expect(whatItDoes.nextElementSibling).toHaveTextContent('Build a planned work item in its own worktree.');
    expect(whatItDoes).not.toHaveAttribute('id');
    // Nothing here edits the skill: Cowork's Skills library does.
    expect(within(article).queryByRole('button', { name: /^Edit$/ })).toBeNull();
    expect(within(article).queryByRole('textbox')).toBeNull();
  });

  it('shows the instructions in the reader: heading ids, the diagram in the sandboxed frame, and no Copy address', async () => {
    renderView();

    const instructions = screen.getByTestId('skill-instructions');
    expect(within(instructions).getByRole('heading', { name: 'Steps' })).toHaveAttribute('id', 'doc-steps');
    // A skill has no `library:` address, so the reader offers none to copy.
    expect(instructions.querySelector('[data-copy-line], [data-copy-heading]')).toBeNull();
    await waitFor(() => expect(instructions.querySelector('[data-mermaid-source]')).not.toBeNull());
    expect(instructions.querySelector('svg[id^="mermaid"]')).toBeNull();
  });

  /* The tray attaches only to a Library page's reader, which marks itself
     with data-reader-tray and its tray's aside with data-tray. This view
     shows a skill, which has no page id, so neither may appear. */
  it('carries no tray: h, n, Shift+C and ] change nothing on the page', async () => {
    const user = userEvent.setup();
    renderView();
    const instructions = screen.getByTestId('skill-instructions');
    const paragraph = within(instructions).getByText('Picks, Plan, Code, Your sign-off.');
    const before = document.body.innerHTML;

    await user.click(paragraph);
    window.getSelection()?.selectAllChildren(paragraph);
    await user.keyboard('h');
    await user.keyboard('n');
    await user.keyboard('{Shift>}C{/Shift}');
    await user.keyboard(']');

    expect(document.querySelector('mark, [data-tray], [data-reader-tray], .library-tray, .library-tray-pending')).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.body.innerHTML).toBe(before);
  });

  it('hands the skill to the Skills library and goes back to Project settings', async () => {
    const user = userEvent.setup();
    const { onBack, onEditInSkillsLibrary } = renderView();

    await user.click(screen.getByRole('button', { name: 'Edit in the Skills library' }));
    expect(onEditInSkillsLibrary).toHaveBeenCalledWith('kickoff-ticket');
    await user.click(screen.getByRole('button', { name: 'Project settings' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('offers Adapt in place of the read-only note on a built-in the user can adapt', async () => {
    const user = userEvent.setup();
    showList([seededKickoff]);
    const { onEditInSkillsLibrary } = renderView();

    const box = screen.getByTestId('skill-read-only');
    expect(box).toHaveTextContent('Built-in. Adapt it to make your own version under the same name.');
    expect(screen.queryByText(READ_ONLY)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit in the Skills library' })).toBeNull();
    await user.click(within(box).getByRole('button', { name: 'Adapt' }));
    expect(onEditInSkillsLibrary).toHaveBeenCalledExactlyOnceWith('kickoff-ticket', { adapt: true });
  });

  it('adapts the seeded copy by its bare label, and keeps the packaged entry read only', async () => {
    const user = userEvent.setup();
    showList([{ ...packagedKickoff, factoryOnly: true, capabilities: { canEdit: false } }, seededKickoff]);
    const { onEditInSkillsLibrary } = renderView(kickoff.label);

    await user.click(screen.getByRole('button', { name: 'Adapt' }));
    expect(onEditInSkillsLibrary).toHaveBeenCalledExactlyOnceWith('kickoff-ticket', { adapt: true });
  });

  it('offers no Adapt on the packaged entry, which the server never marks adaptable', () => {
    showList([{ ...packagedKickoff, factoryOnly: true, capabilities: { canEdit: false } }, seededKickoff]);
    renderView(packagedKickoff.label);

    expect(screen.getByText('Built-in skills are read only.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Adapt' })).toBeNull();
  });

  it('leaves out "What it does" when a skill has no description', () => {
    showList([{ ...kickoff, description: '' }]);
    renderView();
    expect(screen.queryByRole('heading', { name: 'What it does' })).toBeNull();
    expect(screen.getByTestId('skill-instructions')).toBeInTheDocument();
  });

  it('says when a skill has no instructions', () => {
    showList([{ ...kickoff, declarative: '  \n' }]);
    renderView();
    expect(screen.getByText('This skill has no instructions.')).toBeInTheDocument();
    expect(screen.queryByTestId('skill-instructions')).toBeNull();
  });

  it('waits for the list, then says when the Skills library has no such skill', () => {
    showList(null, 'loading');
    const { rerender } = render(<FactorySkillView label="gone" onBack={vi.fn()} onEditInSkillsLibrary={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading the skill…');

    showList([kickoff]);
    rerender(<FactorySkillView label="gone" onBack={vi.fn()} onEditInSkillsLibrary={vi.fn()} />);
    expect(screen.getByText('The Skills library has no skill named gone.')).toBeInTheDocument();
    expect(screen.queryByText(READ_ONLY)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit in the Skills library' })).toBeNull();
  });

  it('offers Retry when the list fails, and keeps showing a skill the last good list still holds', async () => {
    const user = userEvent.setup();
    showList([], 'error');
    const { unmount } = render(<FactorySkillView label="kickoff-ticket" onBack={vi.fn()} onEditInSkillsLibrary={vi.fn()} />);
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load the Skills library.");
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(store.reload).toHaveBeenCalledTimes(1);
    unmount();

    showList([kickoff], 'error');
    renderView();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText(READ_ONLY)).toBeInTheDocument();
  });
});

const alpha: CodeProject = {
  schema_version: 2,
  id: 'alpha-id',
  name: 'alpha',
  resources: [],
  folders: [],
  connections: [],
  environment: { variables: {}, port_names: [] },
  default_engine_id: 'codex',
  default_model: 'gpt-5.6-sol',
  permission_mode: 'supervised',
  created_at: '2026-11-01T09:00:00Z',
  updated_at: '2026-11-01T09:00:00Z',
};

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

/* Project settings' Skills list as its own ticket adds it: one click on a slug. */
function StubSkillsList() {
  const openSkill = useOpenFactorySkill();
  return <button type="button" onClick={() => openSkill('kickoff-ticket', 'alpha-id')}>kickoff-ticket</button>;
}

describe('Opening a skill from Factory', { timeout: 20_000 }, () => {
  beforeEach(() => {
    localStorage.clear();
    resetSkillLibraryCache();
    codingApi.projects.mockImplementation(async () => ({ items: [alpha], unified_projects: true }));
    codingApi.project.mockImplementation(async () => alpha);
  });

  it('opens the skill in a dialog of its own, and "Project settings" brings that project back', async () => {
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectSettingsProvider {...sources}><StubSkillsList /></FactoryProjectSettingsProvider>);

    await user.click(screen.getByRole('button', { name: 'kickoff-ticket' }));
    const dialog = await screen.findByRole('dialog', { name: 'kickoff-ticket' });
    expect(within(dialog).getByText(READ_ONLY)).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Project settings' }));
    const settings = await screen.findByRole('dialog');
    expect(await within(settings).findByRole('textbox', { name: 'Project name' })).toHaveValue('alpha');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.queryByText(READ_ONLY)).toBeNull();
  });

  it('keeps unsaved Project settings while the skill shows, and "Project settings" brings them back', async () => {
    const user = userEvent.setup({ delay: null });
    const open: { settings?: (projectId: string) => void; skill?: (label: string, projectId: string) => void } = {};
    function Openers() {
      const settings = useOpenFactoryProjectSettings();
      const skill = useOpenFactorySkill();
      useEffect(() => {
        open.settings = settings;
        open.skill = skill;
      });
      return null;
    }
    render(<FactoryProjectSettingsProvider {...sources}><Openers /></FactoryProjectSettingsProvider>);

    act(() => open.settings?.('alpha-id'));
    const name = await screen.findByRole('textbox', { name: 'Project name' });
    await user.clear(name);
    await user.type(name, 'alpha renamed');

    act(() => open.skill?.('kickoff-ticket', 'alpha-id'));
    const dialog = await screen.findByRole('dialog', { name: 'kickoff-ticket' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Project name' })).toBeNull());

    await user.click(within(dialog).getByRole('button', { name: 'Project settings' }));
    expect(await screen.findByRole('textbox', { name: 'Project name' })).toHaveValue('alpha renamed');
    expect(screen.queryByText(READ_ONLY)).toBeNull();
  });

  it("closes the skill and opens Cowork's Skills library on it with the Adapt dialog", async () => {
    const user = userEvent.setup({ delay: null });
    showList([seededKickoff]);
    render(<FactoryProjectSettingsProvider {...sources}><StubSkillsList /></FactoryProjectSettingsProvider>);

    await user.click(screen.getByRole('button', { name: 'kickoff-ticket' }));
    const dialog = await screen.findByRole('dialog', { name: 'kickoff-ticket' });
    await user.click(within(dialog).getByRole('button', { name: 'Adapt' }));

    expect(sources.onOpenSkills).toHaveBeenCalledExactlyOnceWith('kickoff-ticket', { adapt: true });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('closes the skill and opens it in Cowork\'s Skills library by its label', async () => {
    const user = userEvent.setup({ delay: null });
    render(<FactoryProjectSettingsProvider {...sources}><StubSkillsList /></FactoryProjectSettingsProvider>);

    await user.click(screen.getByRole('button', { name: 'kickoff-ticket' }));
    const dialog = await screen.findByRole('dialog', { name: 'kickoff-ticket' });
    await user.click(within(dialog).getByRole('button', { name: 'Edit in the Skills library' }));

    // The provider forwards the label and the options, none for a plain open.
    expect(sources.onOpenSkills).toHaveBeenCalledExactlyOnceWith('kickoff-ticket', undefined);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
