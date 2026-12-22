import { describe, expect, it, vi } from 'vitest';

vi.mock('../../platform/host', () => ({ host: { isWeb: true } }));

import {
  AUDIENCE_CHOICE,
  ARTIFACT_AUDIENCE_ORDER,
  artifactAudienceChoice,
  artifactSection,
  groupArtifactsBySection,
  artifactShareState,
  audienceCountsPhrase,
  filterPeople,
  foldForSearch,
  skillShareState,
  ARTIFACT_SHARE_UNKNOWN,
  MINDSHUB_UNREACHABLE_HINT,
  ORG_ADMIN_ONLY_HINT,
  ORG_ARTIFACT_SHARE_WITHHELD_HINT,
  SHARED_KIND,
  SHARING_OFF,
  alwaysOnHelp,
  alwaysOnLockReason,
  isOwnerOnlyAccess,
  orgShareLockReason,
  skillAlwaysOnLock,
  canEditSkill,
  groupSkillsByOwner,
  isOwnSkill,
  skillAudienceChoice,
  isPrivateAccess,
  isSkillAlwaysOn,
  sameSkillAccessPayload,
  sameSkillAudience,
  skillAccess,
  skillAccessPayload,
  shareableTeams,
  namesDefaultTeam,
  withoutDefaultTeam,
  filterTeams,
  personInitials,
  recipientSummary,
  everyoneAtLabel,
  mindsHubFailureText,
  mindsHubRetryHelps,
  sharingOrgName,
  claimOrgName,
  MINDSHUB_THROTTLED,
  isOrgAudienceOn,
} from './orgSharing';
import { firstMindsHubFailure, readArtifactAudience, readMindsHubFailure } from './sharingContract';

const skill = (label, extra = {}) => ({ label, isBuiltin: false, ...extra });

/* ENG-5106: the Skills page groups by whose a skill is, as the Artifacts
   page does; who it reaches is its tag. */
describe('groupSkillsByOwner', () => {
  const own = (label, extra = {}) => skill(label, { owner: { id: 'me', isOwner: true }, ...extra });
  const theirs = (label, extra = {}) => skill(label, { owner: { id: 'ana', isOwner: false }, ...extra });

  it('lists Yours, Shared by others, then Built-in, whatever each reaches, empty ones left out', () => {
    const groups = groupSkillsByOwner([
      theirs('org-one', { section: 'org' }),
      own('mine-team', { section: 'team' }),
      own('mine-one', { section: 'mine' }),
      skill('creator', { isBuiltin: true }),
    ]);
    expect(groups.map((g) => [g.title, g.skills.map((s) => s.label)])).toEqual([
      ['Yours', ['mine-team', 'mine-one']],
      ['Shared by others', ['org-one']],
      ['Built-in', ['creator']],
    ]);
    expect(groupSkillsByOwner([own('a')]).map((g) => g.id)).toEqual(['mine']);
    expect(groupSkillsByOwner([])).toEqual([]);
  });

  it("reads ownership from the server's flag, else from the owner's email it sends only to the owner", () => {
    expect(isOwnSkill(skill('a', { owner: { id: 'me', email: 'me@x.com', isOwner: false } }))).toBe(false);
    expect(isOwnSkill(skill('a', { owner: { id: 'me', email: 'me@x.com' } }))).toBe(true);
    expect(isOwnSkill(skill('a', { owner: { id: 'ana' } }))).toBe(false);
    // A managed skill, nobody's, is someone else's to the caller.
    expect(isOwnSkill(skill('a', { owner: {} }))).toBe(false);
  });
});

describe('skillAudienceChoice', () => {
  const teams = [{ id: 't0', display_name: 'All members', is_default: true }, { id: 't1', display_name: 'Platform' }];
  const access = (over) => ({ orgAllowed: false, allowedTeamIds: [], allowedUserIds: [], ...over });
  const own = (a) => skill('s', { owner: { isOwner: true }, access: access(a) });

  it('tags a skill as its artifact would be: Only you, Restricted or Everyone', () => {
    expect(skillAudienceChoice(own({}), { teams })).toBe(AUDIENCE_CHOICE.PRIVATE);
    expect(skillAudienceChoice(own({ allowedTeamIds: ['t1'] }), { teams })).toBe(AUDIENCE_CHOICE.SPECIFIC);
    expect(skillAudienceChoice(own({ allowedUserIds: ['u1'] }), { teams })).toBe(AUDIENCE_CHOICE.SPECIFIC);
    expect(skillAudienceChoice(own({ orgAllowed: true }), { teams })).toBe(AUDIENCE_CHOICE.ORG);
    // The default team is everyone at the org.
    expect(skillAudienceChoice(own({ allowedTeamIds: ['t0'] }), { teams })).toBe(AUDIENCE_CHOICE.ORG);
  });

  it("never tags someone else's skill Only you: it reached the caller", () => {
    expect(skillAudienceChoice(skill('s', { owner: { isOwner: false }, access: access({}) }), { teams })).toBe(AUDIENCE_CHOICE.SPECIFIC);
  });
});

/* The account menu and Settings name the active organization from the token
   claim until the listing lands, and keep that name when it never does. */
describe('the organization the token claim names', () => {
  const own = { org: 'Personal', orgId: 'o2', orgIsPersonal: true };

  it("keeps the name the owner gave their personal organization", () => {
    expect(claimOrgName(own, 'TosterORG')).toBe('TosterORG');
  });

  it('shows Personal when branding returns the generated personal slug', () => {
    expect(claimOrgName({ ...own, sub: 'user-1' }, 'personal_user-1')).toBe('Personal');
  });

  it('reads Personal for a personal organization with a generated name, or none yet', () => {
    expect(claimOrgName(own)).toBe('Personal');
    expect(claimOrgName(own, '  ')).toBe('Personal');
    expect(claimOrgName(own, 'Personal Organization')).toBe('Personal');
    expect(claimOrgName(own, "dana@example.com's organization")).toBe('Personal');
  });
});

describe('the org name sharing copy uses', () => {
  const org = (over = {}) => ({ id: 'o1', name: 'acme', displayName: 'Acme Inc', isPersonal: false, ...over });

  it('names the active organization as the account menu does', () => {
    expect(sharingOrgName(org())).toBe('Acme Inc');
    // Keycloak's raw name when the organization has no display name.
    expect(sharingOrgName(org({ displayName: '' }))).toBe('acme');
  });

  it('names no organization when none is known, or for a personal one', () => {
    expect(sharingOrgName(null)).toBeNull();
    expect(sharingOrgName(org({ isPersonal: true, name: 'personal_u1', displayName: 'Personal Organization' }))).toBeNull();
  });

  /* The organization list is read only where organization switching is on;
     the token's claim (useAccountUser) names the organization without it. */
  it('falls back to the token claim when the list names no organization', () => {
    const claim = { org: 'acme', orgId: 'o1', orgIsPersonal: false };
    expect(sharingOrgName(null, claim)).toBe('acme');
    expect(sharingOrgName(org(), claim)).toBe('Acme Inc');
    expect(sharingOrgName(null, { org: 'Personal', orgId: 'o2', orgIsPersonal: true })).toBeNull();
    expect(sharingOrgName(null, { org: null, orgId: null, orgIsPersonal: false })).toBeNull();
    // A personal organization on the list names none, whatever the claim says.
    expect(sharingOrgName(org({ isPersonal: true, name: 'personal_u1' }), claim)).toBeNull();
  });

  /* Someone else's personal organization: its claim name is an id, so the
     branding read's name stands in, and nothing does without it. */
  it('names an id-named claim from the branding read', () => {
    const claim = { org: 'personal_d9d4f981-d02a-453e-81e6-3a52e3f1d7eb', orgId: 'o3', orgIsPersonal: false };
    expect(sharingOrgName(null, claim, 'Acme')).toBe('Acme');
    expect(sharingOrgName(null, claim)).toBeNull();
    expect(sharingOrgName(null, claim, '  ')).toBeNull();
    expect(sharingOrgName(null, { org: 'acme', orgId: 'o1', orgIsPersonal: false }, 'Branded')).toBe('acme');
  });

  /* The claim's personal rule is its own flag, not the label: a company
     organization can be named Personal. */
  it('names a company organization the claim calls Personal', () => {
    expect(sharingOrgName(null, { org: 'Personal', orgId: 'o3', orgIsPersonal: false })).toBe('Personal');
  });

  /* An organization MindsHub's staff created carries `staff-org-<uuid>` as
     its Keycloak name, which is all the claim has: an id, not a name. */
  it('names none for a claim whose Keycloak name is a staff-created id', () => {
    const staffOrg = 'staff-org-6f1e2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b';
    expect(sharingOrgName(null, { org: staffOrg, orgId: 'o4', orgIsPersonal: false })).toBeNull();
    // The list's display name still names it.
    expect(sharingOrgName(org({ name: staffOrg, displayName: 'Acme Inc' }), { org: staffOrg, orgId: 'o4', orgIsPersonal: false })).toBe('Acme Inc');
  });

  /* A member of someone else's personal organization gets that
     organization's Keycloak name, `personal_<their id>`, in the claim: an id
     too, so the copy says "the organization" until the list names it. */
  it("names none for a claim naming someone else's personal organization by its id", () => {
    const theirs = 'personal_f9de0faf-98cf-4d15-8ef3-18fdd6b5e66c';
    expect(sharingOrgName(null, { org: theirs, orgId: 'o5', orgIsPersonal: false })).toBeNull();
    expect(sharingOrgName(org({ name: theirs, displayName: 'Northwind Traders' }), { org: theirs, orgId: 'o5', orgIsPersonal: false })).toBe('Northwind Traders');
  });

  it('says Everyone at ‹org› with a name, and Everyone in the organization without', () => {
    expect(everyoneAtLabel('Acme Inc')).toBe('Everyone at Acme Inc');
    expect(everyoneAtLabel(null)).toBe('Everyone in the organization');
  });
});

describe('a MindsHub read that got no answer', () => {
  const copy = { unreachable: "Couldn't load it", refused: 'MindsHub refused it' };

  it('reads why from the code cowork-server answers, anything else as an outage', () => {
    expect(readMindsHubFailure({ status: 403, code: 'mindshub_refused' })).toBe('mindshub_refused');
    expect(readMindsHubFailure({ status: 400, code: 'mindshub_refused' })).toBe('mindshub_refused');
    expect(readMindsHubFailure({ status: 429, code: 'mindshub_throttled' })).toBe('mindshub_throttled');
    expect(readMindsHubFailure({ status: 503, code: 'mindshub_unreachable' })).toBe('mindshub_unreachable');
    // A 429 cowork-server answers for itself is not MindsHub's throttle.
    expect(readMindsHubFailure({ status: 429, code: 'server_busy' })).toBe('mindshub_unreachable');
    expect(readMindsHubFailure(new TypeError('Failed to fetch'))).toBe('mindshub_unreachable');
    expect(readMindsHubFailure(null)).toBe('mindshub_unreachable');
  });

  it('says each reason in its own words, and offers Retry unless MindsHub refused', () => {
    expect(mindsHubFailureText('mindshub_unreachable', copy)).toBe("Couldn't load it");
    expect(mindsHubFailureText(null, copy)).toBe("Couldn't load it");
    expect(mindsHubFailureText('mindshub_refused', copy)).toBe('MindsHub refused it');
    expect(mindsHubFailureText('mindshub_throttled', copy)).toBe(MINDSHUB_THROTTLED);
    expect(MINDSHUB_THROTTLED).toBe('MindsHub is limiting requests. Try again in a minute.');
    expect(mindsHubFailureText('mindshub_throttled', { ...copy, throttled: 'slow down' })).toBe('slow down');
    expect(mindsHubRetryHelps('mindshub_unreachable')).toBe(true);
    expect(mindsHubRetryHelps('mindshub_throttled')).toBe(true);
    expect(mindsHubRetryHelps('mindshub_refused')).toBe(false);
  });

  it('reports a throttle first, then an outage, then a refusal', () => {
    expect(firstMindsHubFailure(['mindshub_refused', 'mindshub_unreachable'])).toBe('mindshub_unreachable');
    expect(firstMindsHubFailure(['mindshub_refused', 'mindshub_throttled', 'mindshub_unreachable'])).toBe('mindshub_throttled');
    expect(firstMindsHubFailure(['mindshub_refused', null])).toBe('mindshub_refused');
    expect(firstMindsHubFailure([null, undefined])).toBeNull();
    expect(firstMindsHubFailure([])).toBeNull();
  });
});

describe('default team', () => {
  const teams = [
    { id: 't0', display_name: 'All members', is_default: true },
    { id: 't1', display_name: 'Platform', is_default: false },
  ];
  it('is left out of the teams to share with', () => {
    expect(shareableTeams(teams).map((t) => t.id)).toEqual(['t1']);
  });
  it('is spotted in, and dropped from, a list of team ids', () => {
    expect(namesDefaultTeam(['t1', 't0'], teams)).toBe(true);
    expect(namesDefaultTeam(['t1'], teams)).toBe(false);
    expect(withoutDefaultTeam(['t1', 't0'], teams)).toEqual(['t1']);
  });
});

describe('always on', () => {
  it('reads alwaysOn only for skills shared with everyone or a team', () => {
    expect(isSkillAlwaysOn(skill('s', { access: { orgAllowed: true, alwaysOn: true } }))).toBe(true);
    expect(isSkillAlwaysOn(skill('s', { access: { allowedTeamIds: ['t1'], alwaysOn: true } }))).toBe(true);
    expect(isSkillAlwaysOn(skill('s', { access: { orgAllowed: true } }))).toBe(false);
    expect(isSkillAlwaysOn(skill('s', { access: { allowedUserIds: ['u1'], alwaysOn: true } }))).toBe(false);
    expect(isSkillAlwaysOn(skill('s'))).toBe(false);
    // Always on is read from `access.alwaysOn` only, never from a `sharing` field.
    expect(isSkillAlwaysOn(skill('s', { sharing: { org: true, alwaysOn: true } }))).toBe(false);
  });

  it('sends always_on only when the org or a team is picked', () => {
    const base = { orgAllowed: false, allowedTeamIds: [], allowedUserIds: [], alwaysOn: true };
    expect(skillAccessPayload({ ...base, allowedTeamIds: ['t1'] }))
      .toEqual({ org_allowed: false, allowed_team_ids: ['t1'], allowed_user_ids: [], always_on: true });
    expect(skillAccessPayload({ ...base, allowedUserIds: ['u1'] }))
      .toEqual({ org_allowed: false, allowed_team_ids: [], allowed_user_ids: ['u1'], always_on: false });
    expect(skillAccessPayload({ ...base, orgAllowed: true }))
      .toEqual({ org_allowed: true, allowed_team_ids: [], allowed_user_ids: [], always_on: true });
    expect(skillAccessPayload(skillAccess(skill('s'))))
      .toEqual({ org_allowed: false, allowed_team_ids: [], allowed_user_ids: [], always_on: false });
  });

  it('tells an always_on change apart from an audience change, whatever order the ids come in', () => {
    const before = { org_allowed: false, allowed_team_ids: ['t1', 't2'], allowed_user_ids: ['u1'], always_on: false };
    const onlyAlwaysOn = { ...before, allowed_team_ids: ['t2', 't1'], always_on: true };
    expect(sameSkillAudience(onlyAlwaysOn, before)).toBe(true);
    expect(sameSkillAccessPayload(onlyAlwaysOn, before)).toBe(false);
    expect(sameSkillAudience({ ...before, allowed_user_ids: [] }, before)).toBe(false);
    expect(sameSkillAudience({ ...before, org_allowed: true }, before)).toBe(false);
  });

  it('says what always on does, for this skill or one by name', () => {
    expect(alwaysOnHelp(true)).toBe('Anton will include this skill in every task.');
    expect(alwaysOnHelp(false)).toBe("Anton will use this skill only when it's relevant.");
    expect(alwaysOnHelp(true, 'brand-voice')).toBe('Anton will include brand-voice in every task.');
  });

  it('locks it for a skill shared with everyone without canShareSkillsOrg and a team skill without can_edit', () => {
    const org = { orgAllowed: true, allowedTeamIds: ['t1'], allowedUserIds: [] };
    const team = { orgAllowed: false, allowedTeamIds: ['t1'], allowedUserIds: [] };
    const member = { ...SHARING_OFF, enabled: true };
    const admin = { ...member, canShareSkillsOrg: true };
    expect(alwaysOnLockReason(org, { capabilities: member, canEdit: true })).toBe('Only admins can make a skill shared with everyone always on');
    expect(alwaysOnLockReason(org, { capabilities: admin, canEdit: false })).toBeNull();
    // The artifact capability says nothing about skills.
    expect(alwaysOnLockReason(org, { capabilities: { ...member, canShareArtifactsOrg: true }, canEdit: true })).not.toBeNull();
    expect(alwaysOnLockReason(team, { capabilities: member, canEdit: false })).toBe('Only people who can edit this skill can change this');
    expect(alwaysOnLockReason(team, { capabilities: member, canEdit: true })).toBeNull();
  });

  it("says MindsHub couldn't be reached, not that only admins may, while it couldn't be asked", () => {
    const org = { orgAllowed: true, allowedTeamIds: [], allowedUserIds: [] };
    const unknown = { ...SHARING_OFF, enabled: true, permissionsKnown: false };
    expect(alwaysOnLockReason(org, { capabilities: unknown, canEdit: true })).toBe(MINDSHUB_UNREACHABLE_HINT);
  });

  it('decides the Share button and the switch with one lock', () => {
    const caps = { ...SHARING_OFF, enabled: true };
    const teamSkill = (extra) => skill('s', { canEdit: true, access: { allowedTeamIds: ['t1'], alwaysOn: false }, ...extra });
    expect(skillAlwaysOnLock(teamSkill(), caps)).toEqual({ allowed: true, reason: null });
    expect(skillAlwaysOnLock(teamSkill({ canEdit: false }), caps))
      .toEqual({ allowed: false, reason: 'Only people who can edit this skill can change this' });
    const orgSkill = skill('s', { canEdit: true, access: { orgAllowed: true } });
    expect(skillAlwaysOnLock(orgSkill, caps).allowed).toBe(false);
    expect(skillAlwaysOnLock(orgSkill, { ...caps, canShareSkillsOrg: true })).toEqual({ allowed: true, reason: null });
    expect(skillAlwaysOnLock(skill('s', { canEdit: true, access: { allowedUserIds: ['u1'] } }), caps))
      .toEqual({ allowed: false, reason: null });
    expect(skillAlwaysOnLock({ ...orgSkill, isBuiltin: true }, { ...caps, canShareSkillsOrg: true }).allowed).toBe(false);
  });
});

describe('Everyone at the org', () => {
  const caps = { ...SHARING_OFF, enabled: true };
  it('reads the capability of the kind being shared', () => {
    expect(orgShareLockReason({ ...caps, canShareSkillsOrg: true }, SHARED_KIND.SKILL)).toBeNull();
    expect(orgShareLockReason({ ...caps, canShareSkillsOrg: true }, SHARED_KIND.ARTIFACT)).toBe(ORG_ARTIFACT_SHARE_WITHHELD_HINT);
    expect(orgShareLockReason({ ...caps, canShareArtifactsOrg: true }, SHARED_KIND.ARTIFACT)).toBeNull();
    expect(orgShareLockReason({ ...caps, canShareArtifactsOrg: true }, SHARED_KIND.SKILL)).toBe(ORG_ADMIN_ONLY_HINT);
  });

  it("is locked as MindsHub couldn't be reached, not as admin only, while it couldn't be asked", () => {
    expect(orgShareLockReason({ ...caps, permissionsKnown: false }, SHARED_KIND.ARTIFACT)).toBe(MINDSHUB_UNREACHABLE_HINT);
    expect(orgShareLockReason({ ...caps, permissionsKnown: false }, SHARED_KIND.SKILL)).toBe(MINDSHUB_UNREACHABLE_HINT);
  });
});

describe('canEditSkill', () => {
  it('follows canEdit when the server sends it, else the capabilities', () => {
    expect(canEditSkill({ canEdit: false, capabilities: { canEdit: true } })).toBe(false);
    expect(canEditSkill({ canEdit: true })).toBe(true);
    expect(canEditSkill({ capabilities: { canEdit: true } })).toBe(true);
    expect(canEditSkill({})).toBe(false); // web fails closed
  });
});

describe('artifact access fields', () => {
  it('reads the camelCase names the server answers, and no other spelling', () => {
    expect(readArtifactAudience({ allowedTeamIds: ['t2'], allowedUserIds: ['u2', 7], orgAllowed: true, accessEmails: ['a@x.io'] }))
      .toEqual({ orgAllowed: true, teamIds: ['t2'], userIds: ['u2'], emails: ['a@x.io'], ownerOnly: null, roles: null });
    expect(readArtifactAudience({
      allowed_team_ids: ['t1'], allowed_user_ids: ['u1'], org_allowed: true, allowed_emails: ['b@x.io'], owner_only: true,
    })).toEqual({ orgAllowed: false, teamIds: [], userIds: [], emails: [], ownerOnly: null, roles: null });
    expect(readArtifactAudience({ org_wide: true, orgWide: true }).orgAllowed).toBe(false);
    expect(readArtifactAudience({})).toEqual({ orgAllowed: false, teamIds: [], userIds: [], emails: [], ownerOnly: null, roles: null });
  });

  it('reads owner-only from the flag, else from an audience naming nobody', () => {
    expect(isOwnerOnlyAccess({ ownerOnly: true, accessEmails: ['a@x.io'] })).toBe(true);
    expect(isOwnerOnlyAccess({ ownerOnly: false })).toBe(false);
    expect(isOwnerOnlyAccess({})).toBe(true);
    expect(isOwnerOnlyAccess({ allowedTeamIds: ['t1'] })).toBe(false);
  });

  /* cowork-server's MindsHub mode card of a restricted artifact
     (cowork.schemas.artifact_access.ArtifactAccessView.audience_unknown, as
     the artifact list answers it, less the owner-only accessEmails). */
  const UNKNOWN_CARD = {
    publishedUrl: 'u', accessMode: 'restricted', accessProtected: false,
    orgAllowed: null, ownerOnly: null, allowedTeamIds: null, allowedUserIds: null,
  };

  it('reads an audience answered null as unknown, never as an empty one', () => {
    expect(readArtifactAudience(UNKNOWN_CARD)).toBeNull();
    // One field answered null is enough.
    expect(readArtifactAudience({ orgAllowed: false, allowedTeamIds: null })).toBeNull();
    expect(readArtifactAudience({ orgAllowed: false, accessEmails: null })).toBeNull();
    // A field left out still reads as empty.
    expect(readArtifactAudience({ orgAllowed: false }))
      .toEqual({ orgAllowed: false, teamIds: [], userIds: [], emails: [], ownerOnly: null, roles: null });
  });

  it('derives no "Only me" from an audience it does not know', () => {
    expect(isOwnerOnlyAccess(UNKNOWN_CARD)).toBeNull();
    expect(artifactShareState(UNKNOWN_CARD, { orgSharing: true })).toBe(ARTIFACT_SHARE_UNKNOWN);
    expect(artifactShareState(UNKNOWN_CARD)).toBe(ARTIFACT_SHARE_UNKNOWN);
    // A public or password card's own mode is still its to say.
    expect(artifactShareState({ ...UNKNOWN_CARD, accessMode: 'public' }).kind).toBe('public');
  });
});

describe('skillAccess', () => {
  it('reads the camelCase access the server sends and treats a skill without it as private', () => {
    expect(skillAccess(skill('s', { access: { orgAllowed: true, allowedTeamIds: ['t1'], allowedUserIds: ['u1'], alwaysOn: true } })))
      .toEqual({ orgAllowed: true, allowedTeamIds: ['t1'], allowedUserIds: ['u1'], alwaysOn: true, roles: null });
    // Each one's role, ENG-5283, keys lowercased, anything not a role left out.
    expect(skillAccess(skill('s', { access: { allowedUserIds: ['U1'], roles: { 'user:U1': 'editor', 'team:t9': 'boss' } } })).roles)
      .toEqual({ 'user:u1': 'editor' });
    expect(isPrivateAccess(skillAccess(skill('s')))).toBe(true);
    expect(isPrivateAccess(skillAccess(skill('s', { access: { allowedUserIds: ['u1'] } })))).toBe(false);
  });
});

describe('filterTeams', () => {
  const teams = [
    { id: 't1', display_name: 'Platform' },
    { id: 't2', display_name: 'Finance' },
    { id: 't3', display_name: 'Data Platform' },
  ];
  it('returns every team for an empty query', () => {
    expect(filterTeams(teams, '  ')).toEqual(teams);
  });
  it('matches names case-insensitively', () => {
    expect(filterTeams(teams, 'PLATFORM').map((t) => t.id)).toEqual(['t1', 't3']);
  });
  it('keeps the given ids listed', () => {
    expect(filterTeams(teams, 'platform', ['t2']).map((t) => t.id)).toEqual(['t1', 't2', 't3']);
  });
});

describe('recipient field helpers', () => {
  it('takes initials from the name, else the email', () => {
    expect(personInitials({ name: 'Ana Maria Ruiz' })).toBe('AR');
    expect(personInitials({ name: 'bo' })).toBe('BO');
    expect(personInitials({ email: 'zed@x.io' })).toBe('Z');
    expect(personInitials(null)).toBe('?');
  });

  it('summarizes what was added, leaving out empty parts', () => {
    expect(recipientSummary({ teamIds: ['a', 'b'], userIds: ['u'], emails: ['z@x.io'] }, { orgName: 'Acme' }))
      .toBe('2 teams · 1 person · 1 outside Acme');
    expect(recipientSummary({ userIds: ['u', 'v'] }, {})).toBe('2 people');
    expect(recipientSummary({ emails: ['z@x.io'] }, {})).toBe('1 outside your organization');
    expect(recipientSummary({}, {})).toBe('Add at least one team, person or email.');
    expect(recipientSummary({}, { allowExternal: false })).toBe('Add at least one team or person.');
    expect(recipientSummary({ emails: ['a@x.io', 'b@x.io'] }, { emailsOnly: true })).toBe('2 people');
    expect(recipientSummary({}, { emailsOnly: true })).toBe('Add at least one email.');
  });
});

describe('local search', () => {
  it('folds case and accents', () => {
    expect(foldForSearch('  José LÓPEZ ')).toBe('jose lopez');
  });

  it('filters people by name or email and teams by name, accents ignored', () => {
    const people = [{ id: '1', name: 'José López', email: 'jose@k.com' }, { id: '2', name: 'Ana', email: 'ana@k.com' }];
    expect(filterPeople(people, 'lopez').map((p) => p.id)).toEqual(['1']);
    expect(filterPeople(people, 'ANA@').map((p) => p.id)).toEqual(['2']);
    expect(filterPeople(people, '')).toBe(people);
    expect(filterTeams([{ id: 't', display_name: 'Logística' }], 'logist').map((t) => t.id)).toEqual(['t']);
  });
});

describe('Share or Shared', () => {
  it('phrases audience counts', () => {
    expect(audienceCountsPhrase({})).toBeNull();
    expect(audienceCountsPhrase({ teams: 1 })).toBe('1 team');
    expect(audienceCountsPhrase({ teams: 2, people: 3 })).toBe('2 teams and 3 people');
    expect(audienceCountsPhrase({ teams: 1, people: 1, outside: 2 })).toBe('1 team, 1 person and 2 outside emails');
  });

  it('reads a skill', () => {
    const skill = (access) => ({ access });
    const teams = [{ id: 't0', is_default: true }, { id: 't1' }];
    expect(skillShareState(skill({ orgAllowed: false, allowedTeamIds: [], allowedUserIds: [] }), { teams }))
      .toEqual({ shared: false, kind: 'private', hint: 'Nobody else can use it' });
    expect(skillShareState(skill({ orgAllowed: true }), { teams, orgName: 'Acme' }))
      .toEqual({ shared: true, kind: 'org', hint: 'Shared with everyone at Acme' });
    expect(skillShareState(skill({ allowedTeamIds: ['t0'] }), { teams }).hint).toBe('Shared with everyone in the organization');
    expect(skillShareState(skill({ allowedTeamIds: ['t1'], allowedUserIds: ['u1', 'u2'] }), { teams }))
      .toEqual({ shared: true, kind: 'specific', hint: 'Shared with 1 team and 2 people' });
  });

  it('reads an artifact', () => {
    expect(artifactShareState({}).shared).toBe(false);
    expect(artifactShareState({ publishedUrl: 'u', accessMode: 'public' }).kind).toBe('public');
    expect(artifactShareState({ publishedUrl: 'u', accessProtected: true }).kind).toBe('password');
    expect(artifactShareState({ publishedUrl: 'u', accessMode: 'restricted', ownerOnly: true }))
      .toEqual({ shared: false, kind: 'private', hint: 'Nobody else can open this' });
    expect(artifactShareState({ publishedUrl: 'u', accessMode: 'restricted', orgAllowed: true }, { orgSharing: true, orgName: 'Acme' }).hint)
      .toBe('Shared with everyone at Acme');
    expect(artifactShareState({ publishedUrl: 'u', accessMode: 'restricted', allowedUserIds: ['u1'], accessEmails: ['a@x.io'] }, { orgSharing: true }).hint)
      .toBe('Shared with 1 person and 1 outside email');
    expect(artifactShareState({ publishedUrl: 'u', accessMode: 'restricted', accessEmails: ['a@x.io', 'b@x.io'] }).hint)
      .toBe('Shared with 2 people');
  });

  // A MindsHub mode card carries no audience: until the access route
  // answers, a restricted artifact is claimed neither shared nor private.
  it('claims nothing for a restricted artifact whose audience is not known yet', () => {
    const card = { publishedUrl: 'u', accessMode: 'restricted', ownerOnly: false };
    expect(artifactShareState(card, { orgSharing: true, audienceKnown: false })).toBe(ARTIFACT_SHARE_UNKNOWN);
    expect(artifactShareState({ ...card, accessMode: 'public' }, { audienceKnown: false }).kind).toBe('public');
  });
});


// Artifacts are grouped as skills are, by the server's skill rule (ENG-4455).
describe('artifactSection and groupArtifactsBySection (ENG-4647)', () => {
  const art = (id, extra = {}) => ({ id, title: id, capabilities: { role: 'owner' }, ...extra });
  const theirs = { capabilities: { role: 'commenter' } };

  it('groups by whose an artifact is, whoever it reaches', () => {
    // The caller's own, whoever it reaches: Yours.
    expect(artifactSection(art('a', { orgAllowed: true }))).toBe('mine');
    expect(artifactSection(art('b', { allowedTeamIds: ['t-all'] }))).toBe('mine');
    expect(artifactSection(art('c', { allowedTeamIds: ['t-1'] }))).toBe('mine');
    expect(artifactSection(art('d', { accessEmails: ['x@example.com'] }))).toBe('mine');
    expect(artifactSection(art('e', { publishedUrl: 'https://x', accessMode: 'public' }))).toBe('mine');
    // Someone else's, however it reached the caller: Shared by others.
    expect(artifactSection(art('f', { ...theirs, accessEmails: ['me@example.com'] }))).toBe('shared_with_me');
    expect(artifactSection(art('g', { capabilities: { role: 'commenter', ownerUnknown: true } }))).toBe('shared_with_me');
    expect(artifactSection(art('h', { ...theirs, orgAllowed: true }))).toBe('shared_with_me');
  });

  it('puts every artifact in exactly one of two groups, the caller\'s own first', () => {
    const groups = groupArtifactsBySection([
      art('theirs-1', theirs),
      art('org-1', { orgAllowed: true }),
      art('mine-1'),
      art('team-1', { allowedTeamIds: ['t-1'] }),
      art('public-1', { publishedUrl: 'https://x', accessMode: 'public' }),
    ]);

    expect(groups.map((g) => [g.id, g.title, g.artifacts.map((a) => a.id)])).toEqual([
      ['mine', 'Yours', ['org-1', 'mine-1', 'team-1', 'public-1']],
      ['shared_with_me', 'Shared by others', ['theirs-1']],
    ]);
  });

  it('leaves out an empty group', () => {
    expect(groupArtifactsBySection([art('mine-1')]).map((g) => g.id)).toEqual(['mine']);
    expect(groupArtifactsBySection([])).toEqual([]);
  });
});


describe('a public website', () => {
  const site = {
    publishedUrl: 'https://k3x9-staging.mindshub.co/', accessMode: 'website', accessProtected: false,
    accessEmails: [], orgAllowed: false, ownerOnly: false, allowedTeamIds: [], allowedUserIds: [],
  };

  it('reads as shared publicly, whatever its empty audience says', () => {
    expect(artifactShareState(site)).toEqual({
      shared: true, kind: 'public', hint: 'Public link: anyone with the URL can open it',
    });
  });

  it('needs no audience read to say so', () => {
    expect(artifactShareState(site, { orgSharing: true, audienceKnown: false })).toMatchObject({ shared: true, kind: 'public' });
  });
});

describe('artifactAudienceChoice (ENG-4647)', () => {
  const TEAMS = [{ id: 't-all', display_name: 'All members', is_default: true }, { id: 't-1', display_name: 'Platform' }];
  const live = { publishedUrl: 'https://x.test/a' };
  const mine = (extra = {}) => ({ capabilities: { role: 'owner' }, ...extra });
  const theirs = (extra = {}) => ({ capabilities: { role: 'commenter' }, ...extra });
  const restricted = (extra = {}) => ({
    ...live, accessMode: 'restricted', ownerOnly: false, orgAllowed: false, allowedTeamIds: [], allowedUserIds: [], accessEmails: [], ...extra,
  });

  it('counts the caller\'s own artifact not shared yet as only theirs, whatever its kind', () => {
    expect(artifactAudienceChoice(mine({ kind: 'html' }))).toBe(AUDIENCE_CHOICE.PRIVATE);
    expect(artifactAudienceChoice(mine({ kind: 'xlsx' }))).toBe(AUDIENCE_CHOICE.PRIVATE);
  });

  it('reads public and password-protected links from their mode', () => {
    expect(artifactAudienceChoice(mine({ ...live, accessMode: 'public' }))).toBe(AUDIENCE_CHOICE.PUBLIC);
    expect(artifactAudienceChoice(mine({ ...live, accessMode: 'password' }))).toBe(AUDIENCE_CHOICE.PASSWORD);
    expect(artifactAudienceChoice(mine({ ...live, accessProtected: true }))).toBe(AUDIENCE_CHOICE.PASSWORD);
    expect(artifactAudienceChoice(mine({ ...live, accessMode: 'website' }))).toBe(AUDIENCE_CHOICE.WEBSITE);
    expect(artifactAudienceChoice(theirs({ ...live, accessMode: 'website' }), { orgMode: true })).toBe(AUDIENCE_CHOICE.WEBSITE);
  });

  it('tells a restricted link apart by who it reaches', () => {
    expect(artifactAudienceChoice(mine(restricted({ ownerOnly: true })))).toBe(AUDIENCE_CHOICE.PRIVATE);
    expect(artifactAudienceChoice(mine(restricted({ orgAllowed: true })))).toBe(AUDIENCE_CHOICE.ORG);
    expect(artifactAudienceChoice(mine(restricted({ allowedTeamIds: ['t-all'] })), { teams: TEAMS })).toBe(AUDIENCE_CHOICE.ORG);
    expect(artifactAudienceChoice(mine(restricted({ allowedTeamIds: ['t-1'] })), { teams: TEAMS })).toBe(AUDIENCE_CHOICE.SPECIFIC);
    expect(artifactAudienceChoice(mine(restricted({ accessEmails: ['a@b.com'] })))).toBe(AUDIENCE_CHOICE.SPECIFIC);
  });

  it('uses the same rule for someone else\'s artifact, which is never "only you"', () => {
    expect(artifactAudienceChoice(theirs({ ...live, accessMode: 'public' }))).toBe(AUDIENCE_CHOICE.PUBLIC);
    expect(artifactAudienceChoice(theirs(restricted({ orgAllowed: true })))).toBe(AUDIENCE_CHOICE.ORG);
    expect(artifactAudienceChoice(theirs(restricted({ ownerOnly: true })))).toBe(AUDIENCE_CHOICE.SPECIFIC);
    expect(artifactAudienceChoice(theirs())).toBe(AUDIENCE_CHOICE.SPECIFIC);
  });

  it('fails closed: an unknown mode or audience is restricted, never wider', () => {
    expect(artifactAudienceChoice(mine({ ...live }))).toBe(AUDIENCE_CHOICE.SPECIFIC);
    expect(artifactAudienceChoice(mine({ ...live, accessMode: 'org' }))).toBe(AUDIENCE_CHOICE.SPECIFIC);
    expect(artifactAudienceChoice(mine({ ...live, accessMode: 'restricted', ownerOnly: null, orgAllowed: null, allowedTeamIds: null, allowedUserIds: null })))
      .toBe(AUDIENCE_CHOICE.SPECIFIC);
  });

  it('in MindsHub mode, trusts only an audience the page read from the access route', () => {
    const card = mine(restricted({ ownerOnly: true }));
    expect(artifactAudienceChoice(card, { orgMode: true })).toBe(AUDIENCE_CHOICE.SPECIFIC);
    expect(artifactAudienceChoice({ ...card, audienceRead: true }, { orgMode: true })).toBe(AUDIENCE_CHOICE.PRIVATE);
  });

  it('lists the levels narrowest first', () => {
    expect(ARTIFACT_AUDIENCE_ORDER).toEqual(['private', 'specific', 'org', 'password', 'public', 'website']);
  });
});

describe('isOrgAudienceOn', () => {
  it('is on with sharing in MindsHub mode', () => {
    expect(isOrgAudienceOn({ enabled: true })).toBe(true);
  });
  it('is on for a desktop organization audience without org sharing', () => {
    expect(isOrgAudienceOn({ enabled: false, orgAudience: true })).toBe(true);
  });
  it('is off otherwise', () => {
    expect(isOrgAudienceOn({ enabled: false })).toBe(false);
    expect(isOrgAudienceOn(null)).toBe(false);
  });
});

describe('artifactShareState with a desktop organization audience', () => {
  const ORG_ONLY = {
    publishedUrl: 'https://share/abc', accessMode: 'restricted',
    accessEmails: [], orgAllowed: true, ownerOnly: false,
  };
  it('names everyone at the organization', () => {
    expect(artifactShareState(ORG_ONLY, { orgAudience: true, orgName: 'Acme' })).toMatchObject({
      shared: true, kind: 'org',
    });
  });
  it('stays a list without the audience, as before', () => {
    expect(artifactShareState(ORG_ONLY, {})).toMatchObject({ shared: true, kind: 'specific' });
  });
});
