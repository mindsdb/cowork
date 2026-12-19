// ENG-5823: the voice call named projects by slug, so "start it in General"
// resolved to the org's shared `general` and a private question landed where
// the whole org could read it. These pin the names it hears, the project a
// name resolves to, and where a new task goes.
import { describe, expect, it } from 'vitest';
import { describeCallProject, describeCallProjects, describeMoveReveal, findCallProject, newCallTaskProject } from './callProjects';

const access = (over = {}) => ({
  mode: 'private', owner_user_id: 'u-me', is_owner: true, org_allowed: false,
  allowed_team_ids: [], allowed_user_ids: [], ...over,
});
const orgGeneral = {
  id: 'p-general', name: 'general', display_label: 'General', is_default: false, is_personal: false,
  access: access({ mode: 'org', org_allowed: true, is_owner: false, owner_user_id: null }),
};
const workspace = {
  id: 'p-own', name: '_general-3f2a', display_label: 'My workspace', is_default: true, is_personal: true, access: access(),
};
const research = { id: 'p-r', name: 'research', display_label: 'Research', is_default: false, access: access() };
const sales = {
  id: 'p-s', name: 'sales', display_label: 'Sales', is_default: false,
  access: access({ mode: 'specific', allowed_user_ids: ['u2'] }),
};
const PROJECTS = [orgGeneral, workspace, research, sales];

describe('the projects the voice call hears', () => {
  it('lists projects by label, marking the default and who can see each', () => {
    const line = describeCallProjects(PROJECTS, { orgName: 'Acme' });
    expect(line).toContain('"My workspace" (your default, only you)');
    expect(line).toContain('"General" (everyone at Acme)');
    expect(line).toContain('"Research" (only you)');
    expect(line).toContain('"Sales" (shared with some people)');
    expect(line).toContain('A new task goes to the default project');
    // Never a slug.
    expect(line).not.toContain('_general-');
    expect(line).not.toContain('"general"');
  });

  it('says "the org" without its name, and nothing about access on desktop', () => {
    expect(describeCallProject(orgGeneral)).toBe('"General" (everyone at the org)');
    expect(describeCallProject({ name: 'general' }, { defaultProject: null })).toBe('"general"');
    expect(describeCallProjects([])).toBe('Projects: none.');
  });
});

describe('the project a name on the call means', () => {
  it('matches the label or the slug, in any case', () => {
    expect(findCallProject(PROJECTS, 'my workspace')).toBe(workspace);
    expect(findCallProject(PROJECTS, ' RESEARCH ')).toBe(research);
    expect(findCallProject(PROJECTS, '_general-3f2a')).toBe(workspace);
    expect(findCallProject(PROJECTS, 'general')).toBe(orgGeneral);
    expect(findCallProject(PROJECTS, 'nope')).toBeNull();
    expect(findCallProject(PROJECTS, '')).toBeNull();
  });

  /* An older server labels both "General": the person's own wins over the
     org's, which is never picked ahead of the default or a private one. */
  it('prefers the default, then a private project, when several match', () => {
    const ownGeneral = { ...workspace, display_label: 'General' };
    expect(findCallProject([orgGeneral, ownGeneral], 'General')).toBe(ownGeneral);
    const privateGeneral = { id: 'p-x', name: 'general-2', display_label: 'General', access: access() };
    expect(findCallProject([orgGeneral, privateGeneral, workspace], 'general')).toBe(privateGeneral);
    // Legacy payload with no access: the built-in slug still reads private.
    expect(findCallProject([{ name: 'general' }, { name: '_general-1', display_label: 'general' }], 'general'))
      .toEqual({ name: '_general-1', display_label: 'general' });
  });
});

describe('where a new task from the call goes', () => {
  it('goes to the default, never the org General while a default exists', () => {
    expect(newCallTaskProject(PROJECTS)).toBe(workspace);
    expect(newCallTaskProject([orgGeneral, workspace])).toBe(workspace);
    // A private project the person picked as default.
    const picked = { ...research, is_default: true };
    expect(newCallTaskProject([orgGeneral, { ...workspace, is_default: false }, picked])).toBe(picked);
    // An older server: no is_default, the built-in slug still wins over general.
    expect(newCallTaskProject([{ name: 'general' }, { name: '_general-9' }])).toEqual({ name: '_general-9' });
  });

  it('goes to the project named', () => {
    expect(newCallTaskProject(PROJECTS, sales)).toBe(sales);
    expect(newCallTaskProject(PROJECTS, orgGeneral)).toBe(orgGeneral);
  });

  it('falls back to general only on desktop, where it is the default', () => {
    expect(newCallTaskProject([{ name: 'general' }, { name: 'reports' }])).toEqual({ name: 'general' });
    expect(newCallTaskProject([])).toBeNull();
  });
});

/* move_task's result tells the operator who can now see a task that left a
   private project for a shared one, so the person hears it on the call. */
describe('what moving a task tells the call', () => {
  it('says who can now see it when it leaves a private project for a shared one', () => {
    expect(describeMoveReveal(workspace, orgGeneral, { orgName: 'Acme' }))
      .toBe('Everyone at Acme can now see this task and its files; tell the user.');
    expect(describeMoveReveal(workspace, orgGeneral)).toBe('Everyone at the org can now see this task and its files; tell the user.');
    expect(describeMoveReveal(research, sales)).toBe('The people this project is shared with can now see this task and its files; tell the user.');
  });

  it('says nothing when nobody new can see it', () => {
    expect(describeMoveReveal(workspace, research)).toBeNull();
    expect(describeMoveReveal(orgGeneral, sales)).toBeNull();
    expect(describeMoveReveal(undefined, sales)).toBeNull();
    expect(describeMoveReveal({ name: 'general' }, { name: 'reports' })).toBeNull();
  });
});
