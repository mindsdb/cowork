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
  toast: vi.fn(),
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
  useToastManager: () => ({ add: mocks.toast }),
}));

vi.mock('../../platform/host', () => ({
  host: { isMac: () => false, isWeb: true },
}));

import SkillsView from './SkillsView';
import { requestSkillsLibrarySkill } from '../factory/skills/skillsLibraryRequest';

const HEADER = 'Follow `replaced/built-in.md`, with these changes:';
const BODY = 'Run the kickoff steps in order.';
const OWN = { canEdit: true, canDelete: true, canDisable: true };
const THIN_HINT = 'Write your changes under the first line. Name a step by its id, such as code.';
const NOTHING_AFTER = 'Write at least one change under the first line to save.';
const HEADER_MISSING = "The first line must stay as it was, so yours keeps getting the built-in's updates. Put it back to save.";

/* The desktop's unedited seeded copy of a Factory built-in, as cowork-server
   lists it: the caller's own entry under the bare name, a built-in while it
   is still as shipped, changed only through Adapt (a PUT on it is a 409), and
   the only entry it marks adaptable. */
const seeded = {
  label: 'kickoff-ticket',
  description: 'Build a planned work item in its own worktree.',
  declarative: BODY,
  enabled: true,
  isBuiltin: true,
  canEdit: false,
  projects: [],
  capabilities: { canEdit: false, canDelete: true, canDisable: false },
  canAdapt: true,
};
/* The packaged catalog entry under Factory's prefix: read only, and never
   adaptable itself. */
const packaged = {
  label: 'cowork-factory:kickoff-ticket',
  description: seeded.description,
  declarative: BODY,
  enabled: true,
  isBuiltin: true,
  factoryOnly: true,
  projects: [],
  capabilities: { canEdit: false, canDelete: false, canDisable: false },
};
/* The caller's thin version: no longer as shipped, so their own skill. */
const adapted = {
  label: 'kickoff-ticket',
  description: seeded.description,
  declarative: `${HEADER}\n\n- Skip the plan review.`,
  enabled: true,
  isBuiltin: false,
  canEdit: true,
  projects: [],
  capabilities: OWN,
  adaptation: { form: 'thin', state: 'up_to_date', adaptedFrom: 'v1', current: 'v1' },
};

/* An api.js refusal: the server's sentence, with the HTTP status beside it. */
function refused(status, message) {
  return Object.assign(new Error(message), { status });
}

/* Opens the skill the way Factory does: the page mounts with the request. */
function openSkill(label) {
  requestSkillsLibrarySkill(label);
  render(<SkillsView />);
}

async function openAdapt(user, name = 'kickoff-ticket') {
  await user.click(await screen.findByRole('button', { name: `Adapt ${name}` }));
  return screen.findByRole('dialog', { name: `Adapt ${name}` });
}

async function openEditor(user, form = 'thin') {
  const dialog = await openAdapt(user);
  if (form === 'copy') await user.click(within(dialog).getByRole('radio', { name: /Full copy/ }));
  await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
  return screen.findByRole('dialog', { name: 'Adapt kickoff-ticket' });
}

async function menuItems(user) {
  await user.click(within(await screen.findByRole('group', { name: 'Skill actions' })).getByRole('button', { name: 'More actions' }));
  return (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
}

beforeEach(() => {
  vi.clearAllMocks();
  requestSkillsLibrarySkill(null);
  skillState.skills = [seeded, packaged];
  mocks.reload.mockResolvedValue({ ok: true, skills: skillState.skills });
  localStorage.removeItem('anton:skills-builtin-open');
});

describe('Adapting a Factory built-in in the Skills library', () => {
  it('offers Adapt on the seeded copy as the server lists it, where Edit would be', async () => {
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

  it("keeps today's read-only note and offers no Adapt on the packaged entry", async () => {
    openSkill(packaged.label);

    expect(await screen.findByRole('note')).toHaveTextContent('Built-in skills are read only.');
    expect(screen.queryByRole('button', { name: /^Adapt/ })).toBeNull();
  });

  it('asks how yours starts, with the thin choice picked', async () => {
    const user = userEvent.setup();
    openSkill('kickoff-ticket');
    const dialog = await openAdapt(user);

    expect(within(dialog).getByText('Yours keeps the name kickoff-ticket, so every agent that loads it runs yours.')).toBeInTheDocument();
    const group = within(dialog).getByRole('radiogroup', { name: 'How yours starts' });
    const thin = within(group).getByRole('radio', { name: /Start from theirs \(gets their updates\)/ });
    const copy = within(group).getByRole('radio', { name: /Full copy/ });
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
      skillState.skills = [adapted, packaged];
      return adapted;
    });
    openSkill('kickoff-ticket');
    const editor = await openEditor(user);

    expect(within(editor).getByRole('textbox', { name: 'Label' })).toHaveValue('kickoff-ticket');
    expect(within(editor).getByRole('textbox', { name: 'Label' })).toHaveAttribute('readonly');
    expect(within(editor).getByRole('textbox', { name: 'Description' })).toHaveValue(seeded.description);
    expect(within(editor).getByRole('textbox', { name: 'Description' })).toHaveAttribute('readonly');
    // The step id shows as code, not between literal backticks.
    const hint = within(editor).getByRole('note');
    expect(hint).toHaveTextContent(THIN_HINT);
    expect(within(hint).getByText('code').tagName).toBe('CODE');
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
    // Yours opens: an own skill again, edited as any other, and its Edit takes the focus Adapt held.
    const edit = await screen.findByRole('button', { name: 'Edit kickoff-ticket' });
    expect(screen.queryByRole('button', { name: 'Adapt kickoff-ticket' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(edit));
  });

  it("opens the editor on the built-in's whole text for a full copy, and Save sends the copy", async () => {
    const user = userEvent.setup();
    mocks.adaptSkillAndSync.mockResolvedValue({ ...adapted, declarative: BODY, adaptation: { ...adapted.adaptation, form: 'copy' } });
    openSkill('kickoff-ticket');
    const editor = await openEditor(user, 'copy');

    expect(within(editor).getByRole('note')).toHaveTextContent("This is the built-in's whole text. Change what you need.");
    expect(within(editor).getByRole('textbox', { name: 'Instructions' })).toHaveValue(BODY);
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    expect(mocks.adaptSkillAndSync).toHaveBeenCalledExactlyOnceWith('kickoff-ticket', { form: 'copy', declarative: BODY });
  });

  it("holds Save in the thin editor until the body keeps the server's rule, and says why", async () => {
    const user = userEvent.setup();
    openSkill('kickoff-ticket');
    const editor = await openEditor(user);
    const body = within(editor).getByRole('textbox', { name: 'Instructions' });
    const save = within(editor).getByRole('button', { name: 'Save' });

    // The header alone: nothing under it yet.
    expect(save).toBeDisabled();
    expect(within(editor).getByText(NOTHING_AFTER)).toBeInTheDocument();
    // The hint, then the reason; the hint's inline code may add spaces around `code`.
    expect(body).toHaveAccessibleDescription(/^Write your changes under the first line\..* Write at least one change under the first line to save\.$/);

    // A plain Edit-style change that drops the first line.
    await user.clear(body);
    await user.type(body, '- Skip the plan review.');
    expect(save).toBeDisabled();
    expect(within(editor).getByText(HEADER_MISSING)).toBeInTheDocument();
    expect(within(editor).queryByText(NOTHING_AFTER)).toBeNull();

    await user.clear(body);
    await user.paste(`${HEADER}\n- Skip the plan review.`);
    expect(save).toBeEnabled();
    expect(within(editor).queryByText(HEADER_MISSING)).toBeNull();
    expect(within(editor).queryByText(NOTHING_AFTER)).toBeNull();
    expect(mocks.adaptSkillAndSync).not.toHaveBeenCalled();
  });

  it('puts no thin rule on a full copy', async () => {
    const user = userEvent.setup();
    openSkill('kickoff-ticket');
    const editor = await openEditor(user, 'copy');
    const body = within(editor).getByRole('textbox', { name: 'Instructions' });
    await user.clear(body);
    await user.type(body, 'All mine.');

    expect(within(editor).getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(within(editor).queryByText(HEADER_MISSING)).toBeNull();
  });

  it.each([
    [403, "You can't adapt this skill."],
    [409, 'Your kickoff-ticket already replaces the built-in. Reset it to adapt it again.'],
    [422, `A version that gets the built-in's updates starts with the line: ${HEADER}`],
  ])('keeps the editor open with the body when the server refuses with %i', async (status, message) => {
    const user = userEvent.setup();
    mocks.adaptSkillAndSync.mockRejectedValue(refused(status, message));
    openSkill('kickoff-ticket');
    const editor = await openEditor(user);
    const body = within(editor).getByRole('textbox', { name: 'Instructions' });
    await user.click(body);
    await user.keyboard('{Control>}{End}{/Control}- Skip the plan review.');
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ title: message, type: 'danger' }));
    expect(screen.getByRole('dialog', { name: 'Adapt kickoff-ticket' })).toBe(editor);
    expect(body).toHaveValue(`${HEADER}\n\n- Skip the plan review.`);
    expect(within(editor).getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it("keeps the server's sentence for a built-in's name-taken refusal, which shares its code with a team skill's", async () => {
    const user = userEvent.setup();
    const message = 'A skill named kickoff-ticket already exists.';
    mocks.adaptSkillAndSync.mockRejectedValue(Object.assign(refused(409, message), { code: 'skill_name_taken' }));
    openSkill('kickoff-ticket');
    const editor = await openEditor(user);
    await user.click(within(editor).getByRole('textbox', { name: 'Instructions' }));
    await user.keyboard('{Control>}{End}{/Control}- Skip the plan review.');
    await user.click(within(editor).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ title: message, type: 'danger' }));
  });

  it('sends nothing when the Adapt dialog or the editor is cancelled', async () => {
    const user = userEvent.setup();
    openSkill('kickoff-ticket');
    const dialog = await openAdapt(user);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const editor = await openEditor(user);
    await user.click(within(editor).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    expect(mocks.adaptSkillAndSync).not.toHaveBeenCalled();
    expect(mocks.saveSkillAndSync).not.toHaveBeenCalled();
  });
});

describe('Skills the adapt change leaves as they were', () => {
  it('keeps a built-in that is no Factory skill without Adapt, Edit or Remove, as today', async () => {
    const user = userEvent.setup();
    skillState.skills = [{
      label: 'pdf', description: 'Read PDFs.', declarative: 'Read them.', enabled: true, isBuiltin: true, canEdit: true, projects: [], capabilities: OWN,
    }];
    openSkill('pdf');

    const actions = await screen.findByRole('group', { name: 'Skill actions' });
    expect(within(actions).queryByRole('button', { name: /^Adapt|^Edit/ })).toBeNull();
    expect(await menuItems(user)).toEqual(['Try in chat']);
  });

  it('keeps Edit and Remove on an own skill the server does not mark adaptable', async () => {
    const user = userEvent.setup();
    skillState.skills = [{
      label: 'kickoff-ticket', description: seeded.description, declarative: BODY, enabled: true, isBuiltin: false, canEdit: true, projects: [], capabilities: OWN,
    }];
    openSkill('kickoff-ticket');

    expect(await screen.findByRole('button', { name: 'Edit kickoff-ticket' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Adapt/ })).toBeNull();
    const items = await menuItems(user);
    expect(items).toContain('Edit');
    expect(items).toContain('Remove');
    expect(items.some((item) => /Adapt|Reset/.test(item))).toBe(false);
  });
});

describe("The user's adapted skill in the Skills library", () => {
  beforeEach(() => {
    skillState.skills = [adapted, packaged];
  });

  it('edits like any own skill, and its menu offers Reset to the built-in instead of Remove', async () => {
    const user = userEvent.setup();
    openSkill('kickoff-ticket');

    const actions = await screen.findByRole('group', { name: 'Skill actions' });
    expect(within(actions).getByRole('button', { name: 'Edit kickoff-ticket' })).toBeInTheDocument();
    expect(within(actions).queryByRole('button', { name: /^Adapt/ })).toBeNull();
    await user.click(within(actions).getByRole('button', { name: 'More actions' }));
    expect(await screen.findByRole('menuitem', { name: /Reset to the built-in/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /^Edit/ })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /^Remove$|Delete/ })).toBeNull();
  });

  it('says why Reset is disabled where the caller may not drop the skill', async () => {
    const user = userEvent.setup();
    skillState.skills = [{ ...adapted, capabilities: { ...OWN, canDelete: false } }];
    openSkill('kickoff-ticket');
    await menuItems(user);

    const reset = screen.getByRole('menuitem', { name: /Reset to the built-in/ });
    expect(reset).toHaveAttribute('data-disabled');
    expect(reset).toHaveTextContent('Admin or creator');
  });

  it("keeps the thin rule when yours is edited, so an Edit can't drop the first line", async () => {
    const user = userEvent.setup();
    openSkill('kickoff-ticket');
    await user.click(await screen.findByRole('button', { name: 'Edit kickoff-ticket' }));
    const editor = await screen.findByRole('dialog', { name: 'Edit Skill' });
    const body = within(editor).getByRole('textbox', { name: 'Instructions' });
    const save = within(editor).getByRole('button', { name: 'Save' });

    expect(within(editor).getByRole('note')).toHaveTextContent(THIN_HINT);
    expect(save).toBeEnabled();

    await user.clear(body);
    await user.type(body, '- Skip the plan review.');
    expect(save).toBeDisabled();
    expect(within(editor).getByText(HEADER_MISSING)).toBeInTheDocument();

    await user.clear(body);
    await user.paste(HEADER);
    expect(save).toBeDisabled();
    expect(within(editor).getByText(NOTHING_AFTER)).toBeInTheDocument();

    await user.keyboard('{Enter}- Skip the plan review.');
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() => expect(mocks.saveSkillAndSync).toHaveBeenCalledTimes(1));
    expect(mocks.saveSkillAndSync.mock.calls[0][0].declarative).toBe(`${HEADER}\n- Skip the plan review.`);
  });

  it('puts no thin rule on an edit of a full copy', async () => {
    const user = userEvent.setup();
    skillState.skills = [{ ...adapted, declarative: BODY, adaptation: { ...adapted.adaptation, form: 'copy' } }];
    openSkill('kickoff-ticket');
    await user.click(await screen.findByRole('button', { name: 'Edit kickoff-ticket' }));
    const editor = await screen.findByRole('dialog', { name: 'Edit Skill' });
    const body = within(editor).getByRole('textbox', { name: 'Instructions' });
    await user.clear(body);
    await user.type(body, 'All mine.');

    expect(within(editor).getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(within(editor).queryByText(HEADER_MISSING)).toBeNull();
    expect(within(editor).queryByRole('note')).toBeNull();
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
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ title: 'Reset kickoff-ticket to the built-in.', type: 'success' }));
  });

  it.each([
    ['the server sentence', new Error('The built-in skill could not be read.'), 'The built-in skill could not be read.'],
    ['its own sentence when none came', new Error(''), 'Could not reset skill.'],
  ])('shows a failed Reset in a toast with %s', async (_, failure, title) => {
    const user = userEvent.setup();
    mocks.resetSkillAndSync.mockRejectedValue(failure);
    openSkill('kickoff-ticket');
    await user.click(await screen.findByRole('button', { name: 'More actions' }));
    await user.click(await screen.findByRole('menuitem', { name: /Reset to the built-in/ }));
    const confirm = await screen.findByRole('dialog', { name: 'Reset kickoff-ticket to the built-in?' });
    await user.click(within(confirm).getByRole('button', { name: 'Reset' }));

    await waitFor(() => expect(mocks.toast).toHaveBeenCalledExactlyOnceWith({ title, type: 'danger' }));
    expect(screen.getByRole('button', { name: 'Edit kickoff-ticket' })).toBeInTheDocument();
  });
});
