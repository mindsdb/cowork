// ENG-5283: the Share dialog's one model for artifacts, projects and skills,
// and the save each kind's route takes from it.
import { describe, expect, it } from 'vitest';
import {
  GENERAL_ACCESS,
  addedIndividuals,
  artifactAccessPayload,
  emptyShareState,
  projectSharingPayload,
  roleOf,
  sameShareState,
  shareStateFromArtifact,
  shareStateFromProject,
  shareStateFromSkill,
  skillAccessFromShareState,
  withGeneral,
  withRecipients,
  withRole,
  withoutPrincipal,
} from './shareState';
import { rolesRequest } from './sharingContract';

const TEAMS = [{ id: 't-all', display_name: 'All members', is_default: true }, { id: 'T1', display_name: 'Design' }];

describe('editing a share', () => {
  it("gives each newly added principal the kind's default role, and keeps everyone else's", () => {
    const start = withRole(withRecipients(emptyShareState(), { userIds: ['u1'] }, 'artifact'), 'user:u1', 'viewer');
    const next = withRecipients(start, { userIds: ['u1'], teamIds: ['T1'], emails: ['Ana@Partner.com'] }, 'artifact');
    expect(next.emails).toEqual(['ana@partner.com']);
    expect(next.roles).toEqual({ 'user:u1': 'viewer', 'team:t1': 'commenter', 'email:ana@partner.com': 'commenter' });
    expect(withRecipients(emptyShareState(), { userIds: ['u1'] }, 'project').roles).toEqual({ 'user:u1': 'editor' });
    expect(withRecipients(emptyShareState(), { userIds: ['u1'] }, 'skill').roles).toEqual({ 'user:u1': 'viewer' });
  });

  it('removes a row and its role', () => {
    const state = withRecipients(emptyShareState(), { userIds: ['u1', 'u2'] }, 'project');
    expect(withoutPrincipal(state, 'user:u1')).toMatchObject({ userIds: ['u2'], roles: { 'user:u2': 'editor' } });
  });

  it("gives everyone at the org the default role, and drops a link's password once it isn't a link", () => {
    const org = withGeneral(emptyShareState(), GENERAL_ACCESS.ORG, 'project');
    expect(roleOf(org, 'org', 'project')).toBe('editor');
    const link = { ...withGeneral(org, GENERAL_ACCESS.LINK, 'artifact'), password: 'pw' };
    expect(link.roles).toEqual({});
    expect(withGeneral(link, GENERAL_ACCESS.RESTRICTED, 'artifact').password).toBe('');
  });

  it('names the people one by one a change adds, never teams', () => {
    const saved = { ...emptyShareState(), userIds: ['u1'], emails: ['a@x.io'] };
    const next = { ...saved, userIds: ['u1', 'u2'], teamIds: ['t1'], emails: ['a@x.io', 'b@x.io'] };
    expect(addedIndividuals(next, saved)).toEqual({ userIds: ['u2'], emails: ['b@x.io'] });
  });

  it('compares roles too', () => {
    const a = withRecipients(emptyShareState(), { userIds: ['u1'] }, 'artifact');
    expect(sameShareState(a, { ...a })).toBe(true);
    expect(sameShareState(a, withRole(a, 'user:u1', 'viewer'))).toBe(false);
  });
});

describe('artifacts', () => {
  it('reads a restricted artifact, the default team as everyone with its role', () => {
    const state = shareStateFromArtifact({
      publishedUrl: 'u', accessMode: 'restricted', orgAllowed: false, ownerOnly: false,
      allowedTeamIds: ['t-all', 'T1'], allowedUserIds: ['u1'], accessEmails: ['a@x.io'],
      roles: { 'team:t-all': 'viewer', 'team:t1': 'commenter' },
    }, { orgMode: true, teams: TEAMS });
    expect(state).toMatchObject({ general: 'org', teamIds: ['T1'], userIds: ['u1'], emails: ['a@x.io'] });
    expect(state.roles).toEqual({ org: 'viewer', 'team:t1': 'commenter' });
  });

  it('reads a link, its password and a website, and knows nothing of an unknown audience', () => {
    expect(shareStateFromArtifact({ publishedUrl: 'u', accessMode: 'password', accessPassword: 'pw' }))
      .toMatchObject({ general: 'link', password: 'pw', website: false });
    expect(shareStateFromArtifact({ publishedUrl: 'u', accessMode: 'website' }, { orgMode: true })).toMatchObject({ general: 'link', website: true });
    expect(shareStateFromArtifact({ publishedUrl: 'u', accessMode: 'restricted', orgAllowed: null }, { orgMode: true })).toBeNull();
    // Nothing is live on an unpublished Desktop artifact.
    expect(shareStateFromArtifact({ accessMode: 'public' })).toEqual(emptyShareState());
  });

  it("sends each one's role in MindsHub mode, and none on Desktop", () => {
    const state = withRole(withRecipients(withGeneral(emptyShareState(), 'org', 'artifact'), { userIds: ['u1'], emails: ['a@x.io'] }, 'artifact'), 'org', 'viewer');
    expect(artifactAccessPayload(state, { orgMode: true, rolesOn: true })).toEqual({
      mode: 'restricted', org_allowed: true, allowed_team_ids: [], allowed_user_ids: ['u1'], allowed_emails: ['a@x.io'],
      owner_only: false, roles: { org: 'viewer', 'user:u1': 'commenter', 'email:a@x.io': 'commenter' },
    });
    expect(artifactAccessPayload(state, { orgMode: true })).not.toHaveProperty('roles');
    expect(artifactAccessPayload(state, { orgAudience: true })).toEqual({
      mode: 'restricted', emails: ['a@x.io'], org_allowed: true, owner_only: false,
    });
    // Desktop never opens it to an organization the dialog doesn't offer.
    expect(artifactAccessPayload(state, {})).toMatchObject({ org_allowed: false, owner_only: false });
  });

  it('restricts to its owner with nobody listed, and asks to email who a save adds', () => {
    expect(artifactAccessPayload(emptyShareState(), { orgMode: true, rolesOn: true })).toMatchObject({ owner_only: true, roles: {} });
    expect(artifactAccessPayload(emptyShareState(), {})).toEqual({ mode: 'restricted', emails: [], org_allowed: false, owner_only: true });
    const added = { ...emptyShareState(), userIds: ['u1'] };
    expect(artifactAccessPayload(added, { orgMode: true, notify: { userIds: ['u1'], emails: [] } }).notify)
      .toEqual({ user_ids: ['u1'], emails: [] });
  });

  it('sends a link as public, password protected, or a website with its mode alone', () => {
    const link = withGeneral(emptyShareState(), 'link', 'artifact');
    expect(artifactAccessPayload(link, { orgMode: true, rolesOn: true })).toEqual({ mode: 'public' });
    expect(artifactAccessPayload({ ...link, password: ' pw ' })).toEqual({ mode: 'password', password: 'pw' });
    expect(artifactAccessPayload({ ...link, website: true }, { orgMode: true })).toEqual({ mode: 'website' });
    expect(artifactAccessPayload({ ...link, website: true }, {})).toEqual({ mode: 'public' });
  });
});

describe('projects and skills', () => {
  it("reads a project's access and sends its roles and notify flag", () => {
    const state = shareStateFromProject({ orgAllowed: true, allowedTeamIds: [], allowedUserIds: ['u1'], roles: { org: 'viewer', 'user:u1': 'editor' } });
    expect(state).toMatchObject({ general: 'org', userIds: ['u1'] });
    expect(projectSharingPayload(state, { rolesOn: true, notify: true })).toEqual({
      org_allowed: true, allowed_team_ids: [], allowed_user_ids: ['u1'], roles: { org: 'viewer', 'user:u1': 'editor' }, notify: true,
    });
    expect(shareStateFromProject(null)).toBeNull();
  });

  it('turns a skill back into its access, always on only where it applies', () => {
    const state = shareStateFromSkill({ orgAllowed: false, allowedTeamIds: ['t1'], allowedUserIds: [], alwaysOn: true, roles: null });
    expect(skillAccessFromShareState(state, { rolesOn: true })).toEqual({
      orgAllowed: false, allowedTeamIds: ['t1'], allowedUserIds: [], alwaysOn: true, roles: {},
    });
    expect(skillAccessFromShareState(withoutPrincipal(state, 'team:t1')).alwaysOn).toBe(false);
  });

  it('sends a role for exactly the principals an audience names', () => {
    expect(rolesRequest('skill', { orgAllowed: true, userIds: ['U1'] }, { org: 'editor', 'user:u1': 'admin', 'user:gone': 'editor' }))
      .toEqual({ org: 'editor', 'user:u1': 'viewer' });
  });
});
