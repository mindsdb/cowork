// Project sharing in MindsHub mode (ENG-4943): reading `access`, the
// "Yours" / "Shared by others" grouping, the access tag and Share state, and
// the PUT body.
import { describe, expect, it } from 'vitest';
import {
  AUDIENCE_CHOICE,
  SHARED_KIND,
  canRemoveFromProject,
  canShareWithOrg,
  groupProjectsBySection,
  isProjectSharingOn,
  orgShareLockReason,
  projectAudienceChoice,
  projectSection,
  projectShareState,
  readProjectAccess,
} from './orgSharing';
import { projectAccessRequest } from './sharingContract';
import { projectEditableName, projectLabel } from './projectLabel';

const access = (over = {}) => ({
  mode: 'private', owner_user_id: 'u-me', is_owner: true, org_allowed: false,
  allowed_team_ids: [], allowed_user_ids: [], shared_notice: false, ...over,
});
const project = (id, over = {}, extra = {}) => ({ id, name: id, access: access(over), ...extra });

describe('readProjectAccess', () => {
  it('reads the snake_case access block every project payload carries', () => {
    expect(readProjectAccess(project('p', { mode: 'specific', allowed_team_ids: ['t1'], allowed_user_ids: ['u2'], shared_notice: true })))
      .toEqual({
        mode: 'specific', ownerUserId: 'u-me', isOwner: true, orgAllowed: false,
        allowedTeamIds: ['t1'], allowedUserIds: ['u2'], sharedNotice: true, role: null, roles: null,
      });
  });

  it("reads the caller's role and, for the owner, each one's role (ENG-5283)", () => {
    expect(readProjectAccess(project('p', { role: 'viewer' })).role).toBe('viewer');
    expect(readProjectAccess(project('p', { role: 'commenter' })).role).toBeNull();
    expect(readProjectAccess(project('p', { allowed_user_ids: ['u2'], roles: { 'user:u2': 'viewer' } })).roles)
      .toEqual({ 'user:u2': 'viewer' });
  });

  it('falls back to camelCase and derives a missing mode', () => {
    expect(readProjectAccess({ access: { isOwner: false, orgAllowed: true, ownerUserId: 'u-x' } }))
      .toMatchObject({ mode: 'org', isOwner: false, ownerUserId: 'u-x' });
  });

  it('is null without access, and never takes a missing is_owner for the owner', () => {
    expect(readProjectAccess({ id: 'p' })).toBeNull();
    expect(readProjectAccess({ access: { mode: 'org' } }).isOwner).toBe(false);
  });
});

describe('sections', () => {
  const mine = project('mine');
  const theirs = project('theirs', { is_owner: false, mode: 'org', owner_user_id: 'u-ana' });
  const granted = { id: 'grant', name: 'grant', shared: true };

  it('puts the caller\'s own under Yours and anyone else\'s under Shared by others', () => {
    expect(projectSection(mine)).toBe('mine');
    expect(projectSection(theirs)).toBe('shared_with_me');
    expect(projectSection(granted)).toBe('shared_with_me');
    expect(projectSection({ id: 'desktop' })).toBe('mine');
  });

  it('groups like the Artifacts page, keeping each group\'s order and leaving empty ones out', () => {
    const other = project('mine-2');
    expect(groupProjectsBySection([theirs, mine, other]).map((g) => [g.title, g.projects.map((p) => p.id)]))
      .toEqual([['Yours', ['mine', 'mine-2']], ['Shared by others', ['theirs']]]);
    expect(groupProjectsBySection([mine]).map((g) => g.title)).toEqual(['Yours']);
  });

  it('shows only with sharing on and projects that say who can see them', () => {
    expect(isProjectSharingOn({ enabled: true }, [mine])).toBe(true);
    expect(isProjectSharingOn({ enabled: false }, [mine])).toBe(false);
    expect(isProjectSharingOn({ enabled: true }, [{ id: 'old' }])).toBe(false);
  });
});

describe('access tag and Share state', () => {
  const ALL = { id: 't-all', is_default: true };

  it('tags Only you, Restricted and Everyone at the org', () => {
    expect(projectAudienceChoice(project('a'))).toBe(AUDIENCE_CHOICE.PRIVATE);
    expect(projectAudienceChoice(project('b', { mode: 'specific', allowed_user_ids: ['u2'] }))).toBe(AUDIENCE_CHOICE.SPECIFIC);
    expect(projectAudienceChoice(project('c', { mode: 'org', org_allowed: true }))).toBe(AUDIENCE_CHOICE.ORG);
    // The org's default team is everyone.
    expect(projectAudienceChoice(project('d', { mode: 'specific', allowed_team_ids: ['t-all'] }), { teams: [ALL] }))
      .toBe(AUDIENCE_CHOICE.ORG);
    expect(projectAudienceChoice({ id: 'none' })).toBeNull();
  });

  it('reads Share for a private project and Shared, with who, once anyone else can open it', () => {
    expect(projectShareState(project('a'))).toMatchObject({ shared: false, kind: 'private' });
    expect(projectShareState(project('b', { mode: 'org', org_allowed: true }), { orgName: 'Acme' }))
      .toEqual({ shared: true, kind: 'org', hint: 'Shared with everyone at Acme' });
    expect(projectShareState(project('c', { mode: 'specific', allowed_team_ids: ['t1'], allowed_user_ids: ['u1', 'u2'] })))
      .toEqual({ shared: true, kind: 'specific', hint: 'Shared with 1 team and 2 people' });
  });

  it('locks Everyone at the org behind the artifact permission', () => {
    expect(canShareWithOrg({ canShareArtifactsOrg: true, canShareSkillsOrg: false }, SHARED_KIND.PROJECT)).toBe(true);
    expect(canShareWithOrg({ canShareArtifactsOrg: false, canShareSkillsOrg: true }, SHARED_KIND.PROJECT)).toBe(false);
    expect(orgShareLockReason({ canShareArtifactsOrg: false }, SHARED_KIND.PROJECT))
      .toBe("Your role can't share with everyone in the organization");
  });
});

describe('removing someone else\'s artifact', () => {
  const owned = project('p1');
  const reviewer = { projectId: 'p1', capabilities: { role: 'commenter', ownerUserId: 'u-ana' } };

  it('is the project owner\'s choice, for an artifact someone else made in that project', () => {
    expect(canRemoveFromProject(reviewer, owned)).toBe(true);
    expect(canRemoveFromProject({ ...reviewer, capabilities: { role: 'owner' } }, owned)).toBe(false);
    expect(canRemoveFromProject({ ...reviewer, capabilities: { role: 'commenter', ownerUnknown: true } }, owned)).toBe(false);
    expect(canRemoveFromProject({ ...reviewer, projectId: 'p2' }, owned)).toBe(false);
    expect(canRemoveFromProject(reviewer, project('p1', { is_owner: false }))).toBe(false);
    expect(canRemoveFromProject(reviewer, { id: 'p1' })).toBe(false);
  });
});

describe('PUT /projects/{id}/sharing body', () => {
  it('names the audience, and notify only when asked', () => {
    expect(projectAccessRequest({ orgAllowed: false, teamIds: ['t1'], userIds: ['u1', 'u1'] }))
      .toEqual({ org_allowed: false, allowed_team_ids: ['t1'], allowed_user_ids: ['u1'] });
    expect(projectAccessRequest({ orgAllowed: true }, { notify: false }))
      .toEqual({ org_allowed: true, allowed_team_ids: [], allowed_user_ids: [], notify: false });
  });
});

describe('display_label', () => {
  it('is what people read, while a rename edits the name they typed', () => {
    const own = { name: '_general-abc', display_name: 'Scratch', display_label: 'General' };
    expect(projectLabel(own)).toBe('General');
    expect(projectEditableName(own)).toBe('Scratch');
    expect(projectLabel({ name: 'general', display_label: 'general' })).toBe('general');
    expect(projectLabel({ name: 'x', display_name: 'X' })).toBe('X');
  });
});
