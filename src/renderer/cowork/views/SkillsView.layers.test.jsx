import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LAYERS } from '../factory/skills/skillLayerFixtures';
import { resetFactoryVersionStoreForTests } from '../factory/useFactoryVersion';

const mocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
  reload: vi.fn(),
  saveSkillAndSync: vi.fn(),
  deleteSkillAndSync: vi.fn(),
  adaptSkillAndSync: vi.fn(),
  resetSkillAndSync: vi.fn(),
  setSkillEnabledForMeAndSync: vi.fn(),
  toast: vi.fn(),
  useSkillLayers: vi.fn(),
  reloadLayers: vi.fn(),
}));
const skillState = vi.hoisted(() => ({ skills: [] }));
/* The desktop by default; a test sets isWeb for the web build. */
const hostState = vi.hoisted(() => ({ isMac: () => false, isWeb: false }));
/* What the mocked skill layer read answers: useSkillLayers' `load`. */
const layerRead = vi.hoisted(() => ({ load: { status: 'unavailable' } }));

vi.mock('../api', () => ({
  BASE: 'http://localhost/api/v1',
  SHORT_REQUEST_TIMEOUT_MS: 5_000,
  authFetch: mocks.authFetch,
  fetchProjects: vi.fn(async () => []),
  uploadSkillFile: vi.fn(),
  fetchSkillSharingCapabilities: vi.fn(async () => ({ enabled: false })),
  fetchMindsHubTeams: vi.fn(async () => ({ reachable: true, teams: [] })),
}));

vi.mock('../lib/skillsStore', () => ({
  useSkills: () => ({ skills: skillState.skills, catalogueStatus: 'loaded', reload: mocks.reload }),
  useSkillNames: () => new Set(skillState.skills.map((skill) => skill.label)),
  saveSkillAndSync: (...args) => mocks.saveSkillAndSync(...args),
  deleteSkillAndSync: (...args) => mocks.deleteSkillAndSync(...args),
  adaptSkillAndSync: (...args) => mocks.adaptSkillAndSync(...args),
  resetSkillAndSync: (...args) => mocks.resetSkillAndSync(...args),
  setSkillEnabledForMeAndSync: (...args) => mocks.setSkillEnabledForMeAndSync(...args),
}));

/* The hook's own read, version gate and held answer are tested in
   useSkillLayers.test.tsx; here it answers what the test sets. */
vi.mock('../factory/skills/useSkillLayers', () => ({
  useSkillLayers: (options) => {
    mocks.useSkillLayers(options);
    return { load: layerRead.load, reload: mocks.reloadLayers };
  },
}));

vi.mock('../components/ui/Toast', () => ({
  useToastManager: () => ({ add: mocks.toast }),
}));

vi.mock('../../platform/host', () => ({ host: hostState }));

import SkillsView from './SkillsView';
import { requestSkillsLibrarySkill } from '../factory/skills/skillsLibraryRequest';

const OWN = { canEdit: true, canDelete: true, canDisable: true };
const READ_ONLY = { canEdit: false, canDelete: false, canDisable: false };
const HEADER = 'Follow `replaced/built-in.md`, with these changes:';

/* The Skills library as cowork-server lists it on the desktop for LAYERS:
   the user adapted feature, which a new Project gets, and keeps a copy of
   review-own-pr limited to auth and billing, so the packaged entry of each
   is listed under Factory's prefix; debug and start-work are still the
   seeded copies; security is the organization's managed skill, beside the
   packaged built-in it replaces; weekly-report and pdf are no Factory
   skills. */
const yourFeature = {
  label: 'feature', description: 'Deliver a new capability through Start work, Build and Review.',
  declarative: `${HEADER}\n\n- Ship behind a flag.`, enabled: true, isBuiltin: false, canEdit: true, factoryOnly: true,
  projects: [], capabilities: OWN, adaptation: { form: 'thin', state: 'up_to_date', adaptedFrom: 'v1', current: 'v1' },
};
const yourReview = {
  label: 'review-own-pr', description: 'Verify the Factory work item’s changes.', declarative: 'Mine.', enabled: true,
  isBuiltin: false, canEdit: true, factoryOnly: true, projects: ['auth', 'billing'], capabilities: OWN,
  adaptation: { form: 'copy', state: 'up_to_date', adaptedFrom: 'v1', current: 'v1' },
};
const weeklyReport = {
  label: 'weekly-report', description: 'Summarize the week’s merged PRs and open tickets for Monday’s sync.',
  declarative: 'Summarize.', enabled: true, isBuiltin: false, canEdit: true, projects: [], capabilities: OWN,
};
const packaged = (name, description) => ({
  label: `cowork-factory:${name}`, description, declarative: 'Shipped.', enabled: true, isBuiltin: true,
  factoryOnly: true, projects: [], capabilities: READ_ONLY,
});
const seeded = (name, description) => ({
  label: name, description, declarative: 'Shipped.', enabled: true, isBuiltin: true, canEdit: false,
  projects: [], capabilities: { canEdit: false, canDelete: true, canDisable: false }, canAdapt: true,
});
const SKILLS = [
  yourFeature, yourReview, weeklyReport,
  seeded('debug', 'Find the cause of a reported failure and verify the repair.'),
  packaged('feature', yourFeature.description),
  packaged('review-own-pr', yourReview.description),
  { ...packaged('security', 'Review a reported security concern.'), label: 'security', section: 'org' },
  packaged('security', 'Review a reported security concern.'),
  seeded('start-work', 'Turn a request into a planned work item.'),
  { label: 'pdf', description: 'Read PDFs.', declarative: 'Read them.', enabled: true, isBuiltin: true, projects: [], capabilities: READ_ONLY },
];

function builtInSection() {
  return screen.getByRole('region', { name: 'Built-in' });
}

/* The row of the user's own skill, outside the Built-in section. */
function ownRow(name) {
  return screen.getAllByRole('article', { name }).find((row) => !builtInSection().contains(row));
}

function builtInRow(name) {
  return within(builtInSection()).getByRole('article', { name });
}

/* The texts in a row's badges, in order, or null when the row draws none.
   A library row draws them after its name, in its title line; a team row
   draws them in its own line under the description. */
function badges(row) {
  const holder = within(row).queryByTestId('skill-badges');
  if (holder) return [...holder.children].map((child) => child.textContent);
  const texts = [];
  for (let node = row.querySelector('[data-item-activator]')?.nextElementSibling; node; node = node.nextElementSibling) {
    texts.push(node.textContent);
  }
  return texts.length ? texts : null;
}

/* Opens the Skills library with the Built-in section open. */
async function openLibrary(user) {
  render(<SkillsView />);
  await user.click(screen.getByRole('button', { name: /^Built-in/ }));
}

beforeEach(() => {
  vi.clearAllMocks();
  resetFactoryVersionStoreForTests();
  mocks.authFetch.mockImplementation(async () => Response.json({
    factory_api_version: '0123456789ab', factory_api_markers: ['factory-api-110', 'skill-dependencies', 'skill-stage-steps'],
  }));
  requestSkillsLibrarySkill(null);
  hostState.isWeb = false;
  layerRead.load = { status: 'ready', layers: LAYERS };
  skillState.skills = SKILLS;
  mocks.reload.mockResolvedValue({ ok: true, skills: skillState.skills });
  localStorage.removeItem('anton:skills-builtin-open');
});

describe('Editing Factory skill references in the Skills library', () => {
  async function editFeature(user, options = {}, skill = {}) {
    skillState.skills = [{ ...yourFeature, factoryAgents: 'start-work: start-work, build: kickoff-ticket, review: review-own-pr',
      factoryRequires: 'findings-format', ...skill }];
    requestSkillsLibrarySkill('feature');
    render(<SkillsView factoryEnabled {...options} />);
    await user.click(await screen.findByRole('button', { name: 'Edit feature' }));
    return within(await screen.findByRole('dialog', { name: 'Edit Skill' }));
  }

  it('saves an agent mapping, a blank row for the built-in role, and an explicitly empty helper list', async () => {
    const ui = await editFeature(userEvent.setup());
    const build = await ui.findByRole('textbox', { name: 'Build' });
    expect(build).toHaveValue('kickoff-ticket');
    expect(ui.getByRole('textbox', { name: 'Plan' })).toHaveValue('start-work');
    const save = ui.getByRole('button', { name: 'Save' });
    fireEvent.change(build, { target: { value: '../bad' } });
    expect(build).toHaveAttribute('aria-invalid', 'true');
    expect(save).toBeDisabled();
    fireEvent.change(build, { target: { value: 'build-lite' } });
    fireEvent.change(ui.getByRole('textbox', { name: 'Review' }), { target: { value: '' } });
    fireEvent.change(ui.getByRole('textbox', { name: 'Loads with it' }), { target: { value: '' } });
    fireEvent.click(save);
    await waitFor(() => expect(mocks.saveSkillAndSync).toHaveBeenCalledWith(expect.objectContaining({
      factoryAgents: 'start-work: start-work, build: build-lite', factoryRequires: '',
    }), true));
  });

  it('keeps both project assignments on a dependency-only edit', async () => {
    const ui = await editFeature(userEvent.setup(), {}, { projects: ['auth', 'billing'] });
    fireEvent.change(await ui.findByRole('textbox', { name: 'Loads with it' }), { target: { value: 'test-first' } });
    fireEvent.click(ui.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.saveSkillAndSync).toHaveBeenCalledOnce());
    const [payload] = mocks.saveSkillAndSync.mock.calls[0];
    expect(payload.factoryRequires).toBe('test-first');
    expect(payload).not.toHaveProperty('projects');
  });

  it('shows the first nonempty legacy mapping and saves one mapping per role on a role edit', async () => {
    const ui = await editFeature(userEvent.setup(), {}, { factoryAgents: 'build: , build: build-one, build: build-two' });
    expect(await ui.findByRole('textbox', { name: 'Build' })).toHaveValue('build-one');
    fireEvent.change(ui.getByRole('textbox', { name: 'Review' }), { target: { value: 'new-review' } });
    fireEvent.click(ui.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.saveSkillAndSync).toHaveBeenCalledWith(expect.objectContaining({
      factoryAgents: 'build: build-one, review: new-review',
    }), true));
  });

  it.each(['git-hygiene-', 'qa--gate', 'a'.repeat(65)])('reports an uncreatable slug on its edited field: %s', async value => {
    const ui = await editFeature(userEvent.setup());
    const build = await ui.findByRole('textbox', { name: 'Build' });
    const requires = ui.getByRole('textbox', { name: 'Loads with it' });
    const save = ui.getByRole('button', { name: 'Save' });
    fireEvent.change(build, { target: { value } });
    expect(build).toHaveAttribute('aria-invalid', 'true');
    expect(save).toBeDisabled();
    fireEvent.change(build, { target: { value: 'future-helper' } });
    fireEvent.change(requires, { target: { value: 'other, ' + value } });
    expect(requires).toHaveAttribute('aria-invalid', 'true');
    expect(save).toBeDisabled();
    expect(mocks.saveSkillAndSync).not.toHaveBeenCalled();
  });

  it('keeps metadata untouched when the user changes the instructions alone', async () => {
    const ui = await editFeature(userEvent.setup());
    await ui.findByRole('textbox', { name: 'Loads with it' });
    fireEvent.change(ui.getByRole('textbox', { name: 'Instructions' }), { target: { value: HEADER + '\n\n- Updated body.' } });
    fireEvent.click(ui.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.saveSkillAndSync).toHaveBeenCalledOnce());
    const [payload] = mocks.saveSkillAndSync.mock.calls[0];
    expect(payload).not.toHaveProperty('factoryAgents');
    expect(payload).not.toHaveProperty('factoryRequires');
  });

  it('creates a helper with comma-separated requirements and reports a refused field on that input', async () => {
    const user = userEvent.setup();
    render(<SkillsView factoryEnabled />);
    await user.click(screen.getByRole('button', { name: /Create skill/i }));
    await user.click(await screen.findByRole('menuitem', { name: /Write Skill Instructions/i }));
    const ui = within(await screen.findByRole('dialog'));
    fireEvent.change(ui.getByRole('textbox', { name: 'Label' }), { target: { value: 'build-lite' } });
    fireEvent.change(ui.getByRole('textbox', { name: 'Instructions' }), { target: { value: 'Build the change.' } });
    expect(ui.queryByRole('textbox', { name: 'Build' })).toBeNull();
    const requires = await ui.findByRole('textbox', { name: 'Loads with it' });
    const create = ui.getByRole('button', { name: 'Create' });
    fireEvent.change(requires, { target: { value: 'git-hygiene,,test-first' } });
    expect(requires).toHaveAttribute('aria-invalid', 'true');
    expect(create).toBeDisabled();
    fireEvent.change(requires, { target: { value: 'git-hygiene, test-first' } });
    mocks.saveSkillAndSync.mockRejectedValueOnce(Object.assign(new Error('Invalid input'), {
      status: 422, body: { detail: [{ loc: ['body', 'factoryRequires'] }] },
    }));
    fireEvent.click(create);
    await waitFor(() => expect(requires).toHaveAttribute('aria-invalid', 'true'));
    expect(create).toBeDisabled();
    expect(mocks.saveSkillAndSync).toHaveBeenCalledWith({ label: 'build-lite', description: '', declarative: 'Build the change.',
      projects: [], factoryRequires: 'git-hygiene, test-first' }, false);
    fireEvent.change(requires, { target: { value: 'git-hygiene' } });
    expect(create).toBeEnabled();
  });

  it.each(['ordinary', 'older sidecar', 'web'])('keeps the %s editor free of Factory controls', async environment => {
    if (environment === 'older sidecar') mocks.authFetch.mockImplementation(async () => Response.json({ factory_api_version: 110 }));
    hostState.isWeb = environment === 'web';
    const ui = await editFeature(userEvent.setup(), { factoryEnabled: environment !== 'ordinary' });
    expect(ui.queryByRole('textbox', { name: 'Loads with it' })).toBeNull();
  });

  it('saves a Design stop on a personal copy and restores inheritance on a later edit', async () => {
    const user = userEvent.setup();
    skillState.skills = [seeded('start-work', 'Plan the work.')];
    requestSkillsLibrarySkill('start-work');
    const view = render(<SkillsView factoryEnabled />);
    await user.click(await screen.findByRole('button', { name: 'Adapt start-work' }));
    const choice = within(await screen.findByRole('dialog'));
    await user.click(choice.getByRole('radio', { name: /Full copy/ }));
    await user.click(choice.getByRole('button', { name: 'Continue' }));
    const editor = within(await screen.findByRole('dialog', { name: 'Adapt start-work' }));
    await user.click(editor.getByRole('checkbox', { name: 'Use inherited steps' }));
    fireEvent.change(editor.getByRole('textbox', { name: 'Steps' }), { target: { value: 'design: Design (stop)' } });
    await user.click(editor.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.adaptSkillAndSync).toHaveBeenCalledWith('start-work', {
      form: 'copy', declarative: 'Shipped.', factorySteps: 'design: Design (stop)',
    }));
    view.unmount();

    skillState.skills = [{ ...yourReview, label: 'start-work', factorySteps: 'design: Design (stop)' }];
    requestSkillsLibrarySkill('start-work');
    render(<SkillsView factoryEnabled />);
    await user.click(await screen.findByRole('button', { name: 'Edit start-work' }));
    const editing = within(await screen.findByRole('dialog', { name: 'Edit Skill' }));
    expect(await editing.findByRole('textbox', { name: 'Steps' })).toHaveValue('design: Design (stop)');
    await user.click(editing.getByRole('checkbox', { name: 'Use inherited steps' }));
    await user.click(editing.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.saveSkillAndSync.mock.calls[0][0].factorySteps).toBeNull());
  });

  /* Opens Edit on the user's own copy of the skill `label`, with `fields` on its row. */
  async function editOwn(user, label, fields = {}) {
    skillState.skills = [{ ...yourReview, label, ...fields }];
    requestSkillsLibrarySkill(label);
    render(<SkillsView factoryEnabled />);
    await user.click(await screen.findByRole('button', { name: `Edit ${label}` }));
    const ui = within(await screen.findByRole('dialog', { name: 'Edit Skill' }));
    /* The version read has answered once a Factory field shows. */
    await ui.findByRole('textbox', { name: 'Loads with it' });
    return ui;
  }
  const refusal = type => Object.assign(new Error('Invalid input'), {
    status: 422, body: { detail: [{ loc: ['body', 'factorySteps'], msg: 'Refused.', type }] },
  });

  it.each(['start-work', 'kickoff-ticket', 'review-own-pr', 'build-lite'])('offers Steps on %s, and says which skills use them', async label => {
    const ui = await editOwn(userEvent.setup(), label);
    expect(ui.getByRole('textbox', { name: 'Steps' })).toHaveAccessibleDescription(
      'The skill that Plan, Build or Review runs uses steps, unless the kind of work has steps of its own in Settings. Separate steps with commas. Add (stop) to wait for an answer.');
  });

  it('shows a stored declaration on a skill whose steps no agent reads, so the user can clear it', async () => {
    const user = userEvent.setup();
    const ui = await editOwn(user, 'pr-review', { factorySteps: 'design: Design (stop)' });
    expect(ui.getByRole('textbox', { name: 'Steps' })).toHaveValue('design: Design (stop)');
    await user.click(ui.getByRole('checkbox', { name: 'Use inherited steps' }));
    await user.click(ui.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.saveSkillAndSync).toHaveBeenCalledOnce());
    expect(mocks.saveSkillAndSync.mock.calls[0][0].factorySteps).toBeNull();
  });

  it.each(['feature', 'pr-review', 'find-and-fix', 'answer-question'])('keeps Steps off %s, whose steps no agent reads', async label => {
    const ui = await editOwn(userEvent.setup(), label);
    expect(ui.queryByRole('textbox', { name: 'Steps' })).toBeNull();
    expect(ui.queryByRole('checkbox', { name: 'Use inherited steps' })).toBeNull();
    fireEvent.change(ui.getByRole('textbox', { name: 'Instructions' }), { target: { value: 'Changed.' } });
    fireEvent.click(ui.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.saveSkillAndSync).toHaveBeenCalledOnce());
    expect(mocks.saveSkillAndSync.mock.calls[0][0]).not.toHaveProperty('factorySteps');
  });

  it('keeps Steps hidden on a sidecar that serves the other Factory fields but not steps', async () => {
    mocks.authFetch.mockImplementation(async () => Response.json({
      factory_api_version: '0123456789ab', factory_api_markers: ['factory-api-110', 'skill-dependencies'],
    }));
    const ui = await editOwn(userEvent.setup(), 'start-work', { factorySteps: 'design: Design (stop)' });
    expect(ui.queryByRole('textbox', { name: 'Steps' })).toBeNull();
    expect(ui.queryByRole('checkbox', { name: 'Use inherited steps' })).toBeNull();
  });

  it.each([
    ['stage_steps_repeated', 'Two steps have the same id.'],
    ['stage_steps_reserved', 'Factory keeps one of these ids for its own steps. Give your step another id.'],
    ['stage_steps_new_rule', 'Enter each step as id: Label, or use a built-in work step’s id to set its position.'],
    ['value_error', 'Enter each step as id: Label, or use a built-in work step’s id to set its position.'],
  ])('says why the sidecar refused the steps on an edit: %s', async (type, words) => {
    const ui = await editOwn(userEvent.setup(), 'start-work', { factorySteps: 'design: Design (stop)' });
    const steps = ui.getByRole('textbox', { name: 'Steps' });
    mocks.saveSkillAndSync.mockRejectedValueOnce(refusal(type));
    fireEvent.change(steps, { target: { value: 'review: Review, review: Again' } });
    fireEvent.click(ui.getByRole('button', { name: 'Save' }));
    expect(await ui.findByRole('alert')).toHaveTextContent(words);
    expect(steps).toHaveAttribute('aria-invalid', 'true');
    expect(ui.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(mocks.toast).not.toHaveBeenCalled();
    fireEvent.change(steps, { target: { value: 'design: Design (stop)' } });
    expect(ui.queryByRole('alert')).toBeNull();
    expect(ui.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('forgets a refusal of the steps when a new skill takes a name that has none', async () => {
    const user = userEvent.setup();
    render(<SkillsView factoryEnabled />);
    await user.click(screen.getByRole('button', { name: /Create skill/i }));
    await user.click(await screen.findByRole('menuitem', { name: /Write Skill Instructions/i }));
    const ui = within(await screen.findByRole('dialog'));
    fireEvent.change(ui.getByRole('textbox', { name: 'Label' }), { target: { value: 'build-lite' } });
    fireEvent.change(ui.getByRole('textbox', { name: 'Instructions' }), { target: { value: 'Build the change.' } });
    await ui.findByRole('textbox', { name: 'Steps' });
    await user.click(ui.getByRole('checkbox', { name: 'Use inherited steps' }));
    fireEvent.change(ui.getByRole('textbox', { name: 'Steps' }), { target: { value: 'Design' } });
    mocks.saveSkillAndSync.mockRejectedValueOnce(refusal('stage_steps_id'));
    fireEvent.click(ui.getByRole('button', { name: 'Create' }));
    expect(await ui.findByRole('alert')).toBeVisible();
    expect(ui.getByRole('button', { name: 'Create' })).toBeDisabled();
    fireEvent.change(ui.getByRole('textbox', { name: 'Label' }), { target: { value: 'docs' } });
    expect(ui.queryByRole('textbox', { name: 'Steps' })).toBeNull();
    fireEvent.click(ui.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(mocks.saveSkillAndSync).toHaveBeenCalledTimes(2));
    expect(mocks.saveSkillAndSync.mock.calls[1][0]).not.toHaveProperty('factorySteps');
  });

  it('says that an empty box drops the inherited steps, where this form does not hold them', async () => {
    const user = userEvent.setup();
    const ui = await editOwn(user, 'start-work', { adaptation: { form: 'thin', state: 'up_to_date', adaptedFrom: 'v1', current: 'v1' },
      declarative: `${HEADER}\n\n- Ask first.` });
    const steps = ui.getByRole('textbox', { name: 'Steps' });
    const dropped = 'If this box is empty, the agent uses Factory’s steps and drops any inherited ones.';
    expect(steps).toBeDisabled();
    expect(ui.queryByText(dropped, { exact: false })).toBeNull();
    await user.click(ui.getByRole('checkbox', { name: 'Use inherited steps' }));
    expect(steps).toBeEnabled();
    expect(steps).toHaveAccessibleDescription(expect.stringContaining(dropped));
    fireEvent.change(steps, { target: { value: 'risks: Risks' } });
    expect(ui.queryByText(dropped, { exact: false })).toBeNull();
  });

  it('shows the steps a thin version inherits from the built-in once the user clears Use inherited steps', async () => {
    const user = userEvent.setup();
    skillState.skills = [{ ...seeded('start-work', 'Plan the work.'), factorySteps: 'design: Design (stop)' }];
    requestSkillsLibrarySkill('start-work');
    render(<SkillsView factoryEnabled />);
    await user.click(await screen.findByRole('button', { name: 'Adapt start-work' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Continue' }));
    const editor = within(await screen.findByRole('dialog', { name: 'Adapt start-work' }));
    const steps = await editor.findByRole('textbox', { name: 'Steps' });
    const inherit = editor.getByRole('checkbox', { name: 'Use inherited steps' });
    fireEvent.change(editor.getByRole('textbox', { name: 'Instructions' }), { target: { value: `${HEADER}\n\n- Ask first.` } });
    expect(inherit).toBeChecked();
    await user.click(inherit);
    expect(steps).toHaveValue('design: Design (stop)');
    /* Checked again, the box inherits, so the save names no steps. */
    await user.click(inherit);
    await user.click(editor.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.adaptSkillAndSync).toHaveBeenCalledWith('start-work', {
      form: 'thin', declarative: `${HEADER}\n\n- Ask first.`,
    }));
  });

  it('adapts a built-in through its body alone even when the sidecar supports references', async () => {
    const user = userEvent.setup();
    skillState.skills = [seeded('feature', 'Plan and build a feature.')];
    requestSkillsLibrarySkill('feature');
    render(<SkillsView factoryEnabled />);
    await user.click(await screen.findByRole('button', { name: 'Adapt feature' }));
    const choice = within(await screen.findByRole('dialog'));
    await user.click(choice.getByRole('radio', { name: /Full copy/ }));
    await user.click(choice.getByRole('button', { name: 'Continue' }));
    const editor = within(await screen.findByRole('dialog', { name: 'Adapt feature' }));
    expect(editor.queryByRole('textbox', { name: 'Loads with it' })).toBeNull();
    fireEvent.click(editor.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.adaptSkillAndSync).toHaveBeenCalledWith('feature', { form: 'copy', declarative: 'Shipped.' }));
  });
});

describe('The Skills library labels each Factory skill with its layer', () => {
  it('reads the layers of every Project at once, and only on the desktop', () => {
    render(<SkillsView />);
    expect(mocks.useSkillLayers).toHaveBeenLastCalledWith({ projectId: null, enabled: true });
  });

  it('reads nothing on the web build, which never shows the Factory', () => {
    hostState.isWeb = true;
    render(<SkillsView />);
    expect(mocks.useSkillLayers).toHaveBeenLastCalledWith({ projectId: null, enabled: false });
  });

  it("labels the user's own copies, and leaves a skill that is no Factory skill as it was", async () => {
    const user = userEvent.setup();
    await openLibrary(user);

    expect(badges(ownRow('feature'))).toEqual(['Yours · replaces the built-in']);
    expect(badges(ownRow('review-own-pr'))).toEqual(['Yours · auth and billing']);
    expect(badges(ownRow('weekly-report'))).toBeNull();
  });

  it('shows Built-in on the built-ins, each by its bare name, and a replaced one by its line too', async () => {
    const user = userEvent.setup();
    await openLibrary(user);

    const names = within(builtInSection()).getAllByRole('article').map((row) => row.getAttribute('aria-label'));
    expect(names).toEqual([
      'debug', 'feature, Replaced by yours', 'pdf', 'review-own-pr', 'security', 'security, Replaced by your organization’s', 'start-work',
    ]);
    expect(within(builtInSection()).queryByText(/cowork-factory:/)).toBeNull();
    expect(badges(builtInRow('debug'))).toEqual(['Built-in']);
    expect(badges(builtInRow('start-work'))).toEqual(['Built-in']);
    expect(badges(builtInRow('pdf'))).toEqual(['Built-in']);
  });

  it("shows Managed on the organization's skill, and mutes the packaged built-in it replaces with no link", async () => {
    const user = userEvent.setup();
    await openLibrary(user);

    /* Each row has a name of its own, which a screen reader can tell apart. */
    const managed = builtInRow('security');
    const shipped = builtInRow('security, Replaced by your organization’s');
    expect(badges(managed)).toEqual(['Managed']);
    expect(within(managed).getByText('security')).not.toHaveClass('text-ink-3');
    expect(badges(shipped)).toEqual(['Replaced by your organization’s']);
    expect(within(shipped).getByText('security')).toHaveClass('text-ink-3');
    expect(within(shipped).queryByRole('button', { name: 'Open yours' })).toBeNull();

    /* The muted row is the packaged entry: its detail names its full label. */
    await user.click(within(shipped).getByText('security'));
    expect((await screen.findAllByText('cowork-factory:security')).length).toBeGreaterThan(0);
  });

  it("mutes the built-in the user's copy replaces everywhere, and Open yours opens the copy", async () => {
    const user = userEvent.setup();
    await openLibrary(user);

    const replaced = builtInRow('feature, Replaced by yours');
    expect(badges(replaced)).toEqual(['Replaced by yours', 'Open yours']);
    expect(within(replaced).getByText('feature')).toHaveClass('text-ink-3');
    /* Its description keeps every row's --ink-3, above 4.5:1 contrast. The
       row's description line sets the color, and the description inherits it. */
    const description = within(replaced).getByText(yourFeature.description);
    expect(description.closest('[class*="text-ink-"]')).toHaveClass('text-ink-3');
    expect(description.closest('.text-ink-4')).toBeNull();
    expect(description.className).toBe(within(builtInRow('debug')).getByText(/^Find the cause/).className);
    expect(within(builtInRow('debug')).getByText('debug')).not.toHaveClass('text-ink-3');
    /* The packaged row has no actions, so it keeps the menu's space and
       its switch lines up with a row that has a menu. */
    expect(within(replaced).queryByRole('button', { name: /^More actions/ })).toBeNull();
    expect(within(replaced).getByTestId('skill-row-menu-space')).toHaveClass('size-[22px]');
    expect(within(builtInRow('debug')).queryByTestId('skill-row-menu-space')).toBeNull();

    await user.click(within(replaced).getByRole('button', { name: 'Open yours' }));
    /* The detail of the user's copy, which edits; the packaged built-in's is read only. */
    expect(await screen.findByRole('button', { name: 'Edit feature' })).toBeInTheDocument();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('keeps Built-in, not muted, on the built-in whose copy is limited to some Projects', async () => {
    const user = userEvent.setup();
    await openLibrary(user);

    const kept = builtInRow('review-own-pr');
    expect(badges(kept)).toEqual(['Built-in']);
    expect(within(kept).queryByRole('button', { name: 'Open yours' })).toBeNull();
    expect(within(kept).getByText('review-own-pr')).not.toHaveClass('text-ink-3');
  });

  it.each([
    ['loading', { status: 'loading' }],
    ['unavailable', { status: 'unavailable' }],
  ])('looks as it did before the read while the read is %s', async (_, load) => {
    layerRead.load = load;
    const user = userEvent.setup();
    await openLibrary(user);

    expect(screen.getAllByRole('article', { name: 'feature' })).toHaveLength(1);
    expect(badges(ownRow('feature'))).toBeNull();
    expect(badges(ownRow('review-own-pr'))).toBeNull();
    const packagedFeature = builtInRow('cowork-factory:feature');
    expect(badges(packagedFeature)).toEqual(['Built-in']);
    expect(within(packagedFeature).getByText('cowork-factory:feature')).not.toHaveClass('text-ink-3');
    expect(badges(builtInRow('security'))).toEqual(['Built-in']);
    const packagedSecurity = builtInRow('cowork-factory:security');
    expect(badges(packagedSecurity)).toEqual(['Built-in']);
    expect(within(packagedSecurity).getByText('cowork-factory:security')).not.toHaveClass('text-ink-3');
    expect(screen.queryByText(/Yours ·|Managed|Replaced by|Open yours/)).toBeNull();
  });
});

describe('The Skills library reads the layers again after a change', () => {
  it('after a removed skill', async () => {
    const user = userEvent.setup();
    mocks.deleteSkillAndSync.mockResolvedValue(undefined);
    render(<SkillsView />);
    await user.click(within(ownRow('weekly-report')).getByRole('button', { name: 'More actions for weekly-report' }));
    await user.click(await screen.findByRole('menuitem', { name: /^Remove$/ }));
    const confirm = await screen.findByRole('dialog', { name: 'Remove skill "weekly-report"?' });
    expect(mocks.reloadLayers).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(mocks.reloadLayers).toHaveBeenCalledTimes(1));
    expect(mocks.deleteSkillAndSync).toHaveBeenCalledExactlyOnceWith('weekly-report');
  });

  it('after a reset to the built-in', async () => {
    const user = userEvent.setup();
    mocks.resetSkillAndSync.mockResolvedValue(undefined);
    render(<SkillsView />);
    await user.click(within(ownRow('feature')).getByRole('button', { name: 'More actions for feature' }));
    await user.click(await screen.findByRole('menuitem', { name: /Reset to the built-in/ }));
    const confirm = await screen.findByRole('dialog', { name: 'Reset feature to the built-in?' });
    expect(mocks.reloadLayers).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Reset' }));

    await waitFor(() => expect(mocks.reloadLayers).toHaveBeenCalledTimes(1));
  });

  it('after a skill is turned off, since a copy wins its name only while it is on', async () => {
    const user = userEvent.setup();
    mocks.saveSkillAndSync.mockResolvedValue({ ...weeklyReport, enabled: false });
    render(<SkillsView />);
    await user.click(within(ownRow('weekly-report')).getByRole('switch', { name: /^Turn off:/ }));

    await waitFor(() => expect(mocks.reloadLayers).toHaveBeenCalledTimes(1));
    expect(mocks.saveSkillAndSync).toHaveBeenCalledExactlyOnceWith({ label: 'weekly-report', enabled: false }, true);
  });

  it("after the organization's managed skill is turned off just for the user, which gives its name to the layers below", async () => {
    const user = userEvent.setup();
    mocks.setSkillEnabledForMeAndSync.mockResolvedValue(undefined);
    await openLibrary(user);
    const managed = builtInRow('security');
    await user.click(within(managed).getByRole('switch', { name: /^Turn off for me:/ }));

    await waitFor(() => expect(mocks.reloadLayers).toHaveBeenCalledTimes(1));
    expect(mocks.setSkillEnabledForMeAndSync).toHaveBeenCalledExactlyOnceWith('security', false);
  });

  it('after an adapt is saved', async () => {
    const user = userEvent.setup();
    mocks.adaptSkillAndSync.mockResolvedValue({ ...seeded('debug', ''), isBuiltin: false, canAdapt: undefined });
    requestSkillsLibrarySkill('debug', { adapt: true });
    render(<SkillsView />);
    const dialog = await screen.findByRole('dialog', { name: 'Adapt debug' });
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    const editor = await screen.findByRole('dialog', { name: 'Adapt debug' });
    await user.type(within(editor).getByRole('textbox', { name: 'Instructions' }), '- Log the cause.');
    expect(mocks.reloadLayers).not.toHaveBeenCalled();
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.reloadLayers).toHaveBeenCalledTimes(1));
    expect(mocks.adaptSkillAndSync).toHaveBeenCalledTimes(1);
  });

  it('after an edit, such as the Projects a copy reaches, is saved', async () => {
    const user = userEvent.setup();
    mocks.saveSkillAndSync.mockResolvedValue(yourReview);
    requestSkillsLibrarySkill('review-own-pr');
    render(<SkillsView />);
    await user.click(await screen.findByRole('button', { name: 'Edit review-own-pr' }));
    const editor = await screen.findByRole('dialog', { name: 'Edit Skill' });
    await user.type(within(editor).getByRole('textbox', { name: 'Instructions' }), ' More.');
    expect(mocks.reloadLayers).not.toHaveBeenCalled();
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.reloadLayers).toHaveBeenCalledTimes(1));
    expect(mocks.saveSkillAndSync).toHaveBeenCalledTimes(1);
  });
});
