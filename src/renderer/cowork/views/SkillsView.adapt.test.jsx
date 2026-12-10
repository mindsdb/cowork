import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const mocks = vi.hoisted(() => ({
  reload: vi.fn(),
  saveSkillAndSync: vi.fn(),
  deleteSkillAndSync: vi.fn(),
  adaptSkillAndSync: vi.fn(),
  resetSkillAndSync: vi.fn(),
  setSkillEnabledForMeAndSync: vi.fn(),
}));
const skillState = vi.hoisted(() => ({ skills: [] }));

vi.mock('../api', () => ({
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

vi.mock('../components/ui/Toast', () => ({
  useToastManager: () => ({ add: vi.fn() }),
}));

vi.mock('../../platform/host', () => ({
  host: { isWeb: true },
}));

import SkillsView from './SkillsView';
import { requestSkillsLibrarySkill } from '../factory/skills/skillsLibraryRequest';

const HEADER = 'Follow `replaced/built-in.md`, with these changes:';
const BODY = 'Run the kickoff steps in order.';
const OWN = { canEdit: true, canDelete: true, canDisable: true };

/* The desktop's unedited seeded copy of a Factory built-in: the caller's own
   row, editable today, which the server marks adaptable. */
const seeded = {
  label: 'kickoff-ticket',
  description: 'Build a planned work item in its own worktree.',
  declarative: BODY,
  enabled: true,
  isBuiltin: false,
  projects: [],
  capabilities: OWN,
  canAdapt: true,
};
/* The packaged built-in, read only, under Factory's prefix. */
const packaged = {
  ...seeded,
  label: 'cowork-factory:kickoff-ticket',
  isBuiltin: true,
  capabilities: { canEdit: false, canDelete: false, canDisable: false },
};
const adapted = {
  ...seeded,
  canAdapt: undefined,
  declarative: `${HEADER}\n\n- Skip the plan review.`,
  adaptation: { form: 'thin', state: 'up_to_date', adaptedFrom: 'v1', current: 'v1' },
};

/* Opens the skill the way Factory does: the page mounts with the request. */
function openSkill(label) {
  requestSkillsLibrarySkill(label);
  render(<SkillsView />);
}

async function openAdapt(user, name = 'kickoff-ticket') {
  await user.click(await screen.findByRole('button', { name: `Adapt ${name}` }));
  return screen.findByRole('dialog', { name: `Adapt ${name}` });
}

beforeEach(() => {
  vi.clearAllMocks();
  requestSkillsLibrarySkill(null);
  skillState.skills = [seeded];
  mocks.reload.mockResolvedValue({ ok: true, skills: skillState.skills });
  localStorage.removeItem('anton:skills-builtin-open');
});

describe('Adapting a Factory built-in in the Skills library', () => {
  it('offers Adapt where Edit would be, with no Edit in the header or the menu', async () => {
    const user = userEvent.setup();
    openSkill('kickoff-ticket');

    const actions = await screen.findByRole('group', { name: 'Skill actions' });
    expect(within(actions).getByRole('button', { name: 'Adapt kickoff-ticket' })).toHaveTextContent('Adapt');
    expect(within(actions).queryByRole('button', { name: /Edit/ })).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();

    await user.click(within(actions).getByRole('button', { name: 'More actions' }));
    expect(await screen.findByRole('menuitem', { name: /Adapt/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Edit/ })).toBeNull();
  });

  it('shows no read-only note on a read-only built-in it can adapt', async () => {
    skillState.skills = [packaged];
    openSkill(packaged.label);

    expect(await screen.findByRole('button', { name: 'Adapt kickoff-ticket' })).toBeInTheDocument();
    expect(screen.queryByText('Built-in skills are read only.')).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('keeps today\'s read-only note on a built-in it cannot adapt', async () => {
    skillState.skills = [{ ...packaged, canAdapt: undefined }];
    openSkill(packaged.label);

    expect(await screen.findByRole('note')).toHaveTextContent('Built-in skills are read only.');
    expect(screen.queryByRole('button', { name: /^Adapt/ })).toBeNull();
  });

  it('asks how yours starts, with the thin choice picked', async () => {
    const user = userEvent.setup();
    openSkill('kickoff-ticket');
    const dialog = await openAdapt(user);

    expect(within(dialog).getByText('Yours keeps the name kickoff-ticket, so every agent that loads it runs yours.')).toBeInTheDocument();
    const thin = within(dialog).getByRole('radio', { name: /Start from theirs \(gets their updates\)/ });
    const copy = within(dialog).getByRole('radio', { name: /Full copy/ });
    expect(thin).toBeChecked();
    expect(copy).not.toBeChecked();
    expect(thin).toHaveTextContent('Yours follows the built-in and lists only your changes, so later fixes still reach it.');
    expect(copy).toHaveTextContent('Yours holds the whole text. When the built-in changes, you see Update available and decide.');
    expect(within(dialog).getByRole('button', { name: 'Continue' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  it('opens the editor on the header line for the thin form, and Save sends it with the changes', async () => {
    const user = userEvent.setup();
    mocks.adaptSkillAndSync.mockImplementation(async () => {
      skillState.skills = [adapted];
      return adapted;
    });
    openSkill('kickoff-ticket');
    const dialog = await openAdapt(user);
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));

    const editor = await screen.findByRole('dialog', { name: 'Adapt kickoff-ticket' });
    expect(within(editor).getByRole('textbox', { name: 'Label' })).toHaveValue('kickoff-ticket');
    expect(within(editor).getByRole('textbox', { name: 'Label' })).toHaveAttribute('readonly');
    expect(within(editor).getByRole('textbox', { name: 'Description' })).toHaveValue(seeded.description);
    expect(within(editor).getByRole('textbox', { name: 'Description' })).toHaveAttribute('readonly');
    expect(within(editor).getByText('Write your changes under the first line. Name a step by its id, such as `code`.')).toBeInTheDocument();
    // The adapt route takes only the form and the body.
    expect(within(editor).queryByRole('complementary', { name: 'Skill settings' })).toBeNull();
    const body = within(editor).getByRole('textbox', { name: 'Instructions' });
    expect(body).toHaveValue(`${HEADER}\n\n`);

    await user.click(body);
    await user.keyboard('{Control>}{End}{/Control}- Skip the plan review.');
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    expect(mocks.adaptSkillAndSync).toHaveBeenCalledExactlyOnceWith('kickoff-ticket', {
      form: 'thin', declarative: `${HEADER}\n\n- Skip the plan review.`,
    });
    expect(mocks.saveSkillAndSync).not.toHaveBeenCalled();
    // Yours opens: an own skill again, edited as any other.
    expect(await screen.findByRole('button', { name: 'Edit kickoff-ticket' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Adapt kickoff-ticket' })).toBeNull();
  });

  it("opens the editor on the built-in's whole text for a full copy, and Save sends the copy", async () => {
    const user = userEvent.setup();
    mocks.adaptSkillAndSync.mockResolvedValue({ ...seeded, canAdapt: undefined });
    openSkill('kickoff-ticket');
    const dialog = await openAdapt(user);
    await user.click(within(dialog).getByRole('radio', { name: /Full copy/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));

    const editor = await screen.findByRole('dialog', { name: 'Adapt kickoff-ticket' });
    expect(within(editor).getByText("This is the built-in's whole text. Change what you need.")).toBeInTheDocument();
    expect(within(editor).getByRole('textbox', { name: 'Instructions' })).toHaveValue(BODY);
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    expect(mocks.adaptSkillAndSync).toHaveBeenCalledExactlyOnceWith('kickoff-ticket', { form: 'copy', declarative: BODY });
  });

  it("selects yours when it's named apart from the built-in it came from", async () => {
    const user = userEvent.setup();
    skillState.skills = [packaged];
    mocks.adaptSkillAndSync.mockImplementation(async () => {
      skillState.skills = [{ ...packaged, canAdapt: undefined }, adapted];
      return adapted;
    });
    openSkill(packaged.label);
    const dialog = await openAdapt(user);
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    const editor = await screen.findByRole('dialog', { name: 'Adapt kickoff-ticket' });
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    expect(mocks.adaptSkillAndSync).toHaveBeenCalledWith(packaged.label, { form: 'thin', declarative: `${HEADER}\n\n` });
    expect(await screen.findByRole('heading', { level: 1, name: 'kickoff-ticket' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit kickoff-ticket' })).toBeInTheDocument();
  });

  it('sends nothing when the Adapt dialog or the editor is cancelled', async () => {
    const user = userEvent.setup();
    openSkill('kickoff-ticket');
    let dialog = await openAdapt(user);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    dialog = await openAdapt(user);
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    const editor = await screen.findByRole('dialog', { name: 'Adapt kickoff-ticket' });
    await user.click(within(editor).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(mocks.adaptSkillAndSync).not.toHaveBeenCalled();
    expect(mocks.saveSkillAndSync).not.toHaveBeenCalled();
  });
});

describe("The user's adapted skill in the Skills library", () => {
  beforeEach(() => {
    skillState.skills = [adapted];
  });

  it('edits like any own skill, and its menu offers Reset to the built-in instead of Uninstall', async () => {
    const user = userEvent.setup();
    openSkill('kickoff-ticket');

    const actions = await screen.findByRole('group', { name: 'Skill actions' });
    expect(within(actions).getByRole('button', { name: 'Edit kickoff-ticket' })).toBeInTheDocument();
    expect(within(actions).queryByRole('button', { name: /^Adapt/ })).toBeNull();
    await user.click(within(actions).getByRole('button', { name: 'More actions' }));
    expect(await screen.findByRole('menuitem', { name: /Reset to the built-in/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /^Edit/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /Uninstall|Delete/ })).toBeNull();
  });

  it('asks before Reset, and Cancel keeps yours', async () => {
    const user = userEvent.setup();
    openSkill('kickoff-ticket');
    await user.click(await screen.findByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: /Reset to the built-in/ }));

    const confirm = await screen.findByRole('dialog', { name: 'Reset kickoff-ticket to the built-in?' });
    expect(within(confirm).getByText("Your changes to kickoff-ticket go, and the built-in's text comes back.")).toBeInTheDocument();
    expect(mocks.resetSkillAndSync).not.toHaveBeenCalled();
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mocks.resetSkillAndSync).not.toHaveBeenCalled();
    expect(mocks.deleteSkillAndSync).not.toHaveBeenCalled();
  });

  it('resets to the built-in once confirmed', async () => {
    const user = userEvent.setup();
    mocks.resetSkillAndSync.mockResolvedValue(seeded);
    openSkill('kickoff-ticket');
    await user.click(await screen.findByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: /Reset to the built-in/ }));
    const confirm = await screen.findByRole('dialog', { name: 'Reset kickoff-ticket to the built-in?' });
    await user.click(within(confirm).getByRole('button', { name: 'Reset' }));

    await waitFor(() => expect(mocks.resetSkillAndSync).toHaveBeenCalledExactlyOnceWith('kickoff-ticket'));
    expect(mocks.deleteSkillAndSync).not.toHaveBeenCalled();
  });
});
