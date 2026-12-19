/*
 * Sharing skills and artifacts inside an org in MindsHub mode: with specific
 * people, with teams, or with everyone at the org. cowork-server decides who
 * may do what and reports it in `/skills/sharing-capabilities`; these helpers
 * only read the shapes it sends and decide what to show.
 *
 * Skills and artifacts name their audience the same way: everyone in the
 * org, teams, people in the org (MindsHub user ids), and, for artifacts only,
 * people outside the org by email. Skills add "always on". The field names
 * and their readers and builders live in lib/sharingContract.
 */

import {
  isGeneratedPersonalOrgName, isIdOrganizationName, organizationLabel, orgDisplayName, personalOrgName,
} from '../../../shared/minds-orgs';
import { canUseSharedResource } from './sharedResourceAccess';
import { isSharedArtifactRole } from './artifactAuthorship';
import {
  MINDSHUB_ERROR_CODE,
  readArtifactAudience,
  readAudienceAnswer,
  readAudienceRequest,
  SHARE_ROLE,
  skillAccessRequest,
} from './sharingContract';
import i18n from '../../lib/i18n';

/** Sharing copy in the reader's language, read when it is shown. */
const tr = (key, vars) => i18n.t(`messages.orgSharing.${key}`, { ns: 'projects', ...vars });

/** What sharing allows on a build without it, and until the server says:
    nothing, so every sharing surface stays hidden. Nothing about it is
    unknown, so no surface says MindsHub couldn't be reached. */
export const SHARING_OFF = Object.freeze({
  enabled: false,
  canShareSkillsOrg: false,
  canWriteSkillsOrg: false,
  canShareArtifactsOrg: false,
  permissionsKnown: true,
  teamsKnown: true,
});

/** Whether sharing inside the org is on, from a capabilities answer. */
export function isOrgSharingOn(capabilities) {
  return capabilities?.enabled === true;
}

/** Whether the artifact Share dialog offers "Everyone at ‹org›": with sharing
    on in MindsHub mode, or on Desktop for an organization (`orgAudience`),
    where teams and people stay off. */
export function isOrgAudienceOn(capabilities) {
  return capabilities?.enabled === true || capabilities?.orgAudience === true;
}

/**
 * The name sharing copy gives the active organization ("Everyone at Acme"),
 * from where the account menu reads it: the app's own organization list
 * (useMindsOrgs' `activeOrg`, organizationLabel), else the access token's
 * organization claim (useAccountUser's `org`). The list is read only where
 * organization switching is on; the claim is there whenever MindsHub signed
 * the viewer in, and carries the organization's Keycloak name, which can
 * differ from its display name. Null when neither names an organization, for
 * a personal one, whose label ("Personal") names nobody to share with, and
 * for a claim whose Keycloak name is an id (isIdOrganizationName: an
 * organization MindsHub's staff created, `staff-org-<uuid>`, or someone's
 * personal organization, `personal_<uuid>`) when the branding read hasn't
 * named it (claimOrgName): the copy then says "the organization".
 */
export function sharingOrgName(activeOrg, accountUser = null, brandingOrgName = null) {
  if (activeOrg) return activeOrg.isPersonal ? null : organizationLabel(activeOrg);
  if (!accountUser || accountUser.orgIsPersonal) return null;
  return claimOrgName(accountUser, brandingOrgName);
}

/**
 * The organization the token claim names, as a person reads it. The claim
 * carries Keycloak's name, which is an id for someone else's personal
 * organization (`personal_<uuid>`) or a staff-created one
 * (isIdOrganizationName); its display name then comes from the branding read
 * (useOrgBrandingName), the same name the sidebar title uses. Null when
 * neither names it. The caller's own personal organization reads `Personal`
 * in the claim, so a name its owner chose comes from the branding read too;
 * organizationLabel keeps that name and still turns a generated one into
 * `Personal`.
 */
export function claimOrgName(accountUser, brandingOrgName = null) {
  const org = accountUser?.org || null;
  if (!org) return null;
  const branded = (typeof brandingOrgName === 'string' && brandingOrgName.trim()) || null;
  if (accountUser.orgIsPersonal) {
    return branded ? organizationLabel({ isPersonal: true, name: personalOrgName(accountUser.sub), displayName: branded }) : org;
  }
  if (!isIdOrganizationName(org)) return org;
  return branded;
}

/** The active membership's chosen name wins. A generated personal label can
 * come from a partial membership row, so consult branding before showing it. */
export function activeOrganizationLabel(activeOrg, accountUser, brandingOrgName, t) {
  if (!activeOrg) return orgDisplayName(claimOrgName(accountUser, brandingOrgName), t);
  if (brandingOrgName && activeOrg.isPersonal && isGeneratedPersonalOrgName(activeOrg)) {
    return organizationLabel({ ...activeOrg, displayName: brandingOrgName.trim() }, t);
  }
  return organizationLabel(activeOrg, t);
}

/** Whether cowork-server couldn't ask MindsHub for the caller's permissions,
    so the capabilities' "no" means "couldn't ask". */
export function permissionsUnknown(capabilities) {
  return capabilities?.permissionsKnown === false;
}

/** Whether cowork-server couldn't ask MindsHub for the caller's teams. */
export function teamsUnknown(capabilities) {
  return capabilities?.teamsKnown === false;
}

/** "1 person", "3 people": `what` is teams, people or outsideEmails. */
const plural = (count, what) => tr(`counts.${what}`, { count });

export const SKILL_SECTIONS = ['mine', 'shared_with_me', 'team', 'org'];

export const ORG_ADMIN_ONLY_HINT = 'Only admins can share with everyone in the organization';
export const orgAdminOnlyHint = () => tr('orgAdminOnlyHint');

/** Every built-in role may share an artifact with everyone; only a custom role
    that withholds `artifacts.share_org` locks it, so the lock names no role. */
export const ORG_ARTIFACT_SHARE_WITHHELD_HINT = "Your role can't share with everyone in the organization";
export const orgArtifactShareWithheldHint = () => tr('orgArtifactShareWithheldHint');

/** The lock on a control MindsHub has to allow, while it couldn't be asked. */
export const MINDSHUB_UNREACHABLE_HINT = "Couldn't reach MindsHub";
export const mindsHubUnreachableHint = () => tr('mindsHubUnreachableHint');

/** The page-level line for the same, with Retry beside it. */
export const mindsHubUnreachablePermissions = () => tr('mindsHubUnreachablePermissions');

/** The detail note on a skill shared with everyone that the caller can't
    change while their permissions couldn't be read. */
export const mindsHubUnreachableEdit = () => tr('mindsHubUnreachableEdit');

/** The Skills page's line while the caller's teams couldn't be read: the
    skills shared with their teams are left out until they can. */
export const mindsHubUnreachableTeams = () => tr('mindsHubUnreachableTeams');

/** A MindsHub read's line while MindsHub limits how often the caller asks. */
export const MINDSHUB_THROTTLED = 'MindsHub is limiting requests. Try again in a minute.';
export const mindsHubThrottled = () => tr('mindsHubThrottled');

/**
 * What a surface says about a MindsHub read that got no answer, by why
 * (`failure`, a MINDSHUB_ERROR_CODE): its own sentence for an outage
 * (`unreachable`, also for no `failure` at all) and for a refusal
 * (`refused`), and MINDSHUB_THROTTLED for a throttle unless it passes its
 * own (`throttled`).
 *
 * @param {import('./sharingContract').MindsHubFailure | null | undefined} failure
 * @param {{ unreachable: string, refused: string, throttled?: string }} copy
 */
export function mindsHubFailureText(failure, { unreachable, refused, throttled = mindsHubThrottled() }) {
  if (failure === MINDSHUB_ERROR_CODE.THROTTLED) return throttled;
  if (failure === MINDSHUB_ERROR_CODE.REFUSED) return refused;
  return unreachable;
}

/** Whether asking MindsHub again can help: not after a refusal, which it
    gives again. */
export function mindsHubRetryHelps(failure) {
  return failure !== MINDSHUB_ERROR_CODE.REFUSED;
}

/** What sharing with everyone at the org needs, per kind of thing shared. */
export const SHARED_KIND = Object.freeze({ SKILL: 'skill', ARTIFACT: 'artifact', PROJECT: 'project', DATASOURCE: 'datasource' });

/* A project shares with everyone under the same permission an artifact does
   (ENG-4943: cowork-server refuses it with the same code). */
const sharesLikeArtifact = (kind) => kind === SHARED_KIND.ARTIFACT || kind === SHARED_KIND.PROJECT;

/** Whether the caller may share `kind` with everyone at the org:
    `canShareSkillsOrg` for a skill, `canShareArtifactsOrg` for an artifact
    or a project, always for a database connection. */
export function canShareWithOrg(capabilities, kind) {
  // Auth answers whether the caller may share a database connection at all,
  // with no separate rule for everyone; the Share button shows only then.
  if (kind === SHARED_KIND.DATASOURCE) return true;
  return sharesLikeArtifact(kind)
    ? capabilities?.canShareArtifactsOrg === true
    : capabilities?.canShareSkillsOrg === true;
}

/** Why "Everyone at ‹org›" is locked for `kind`, or null when it isn't:
    MindsHub couldn't be asked, or the caller lacks the permission. */
export function orgShareLockReason(capabilities, kind) {
  if (canShareWithOrg(capabilities, kind)) return null;
  if (permissionsUnknown(capabilities)) return mindsHubUnreachableHint();
  return sharesLikeArtifact(kind) ? orgArtifactShareWithheldHint() : orgAdminOnlyHint();
}

/* Who something reaches, private → public, as its tags, filters and the
   sharing analytics name it. The same values name the same audience on a
   skill and on an artifact; an artifact adds Password, Public and, in
   MindsHub mode, Public website (served at its own address, without the
   shell). The Share dialog edits it as lib/shareState's general access. */
export const AUDIENCE_CHOICE = Object.freeze({
  PRIVATE: 'private',
  ORG: 'org',
  SPECIFIC: 'specific',
  PASSWORD: 'password',
  PUBLIC: 'public',
  WEBSITE: 'website',
});

/** A public website's visitors are not tracked, so it has no viewer analytics. */
export const hasViewerAnalytics = (mode) => mode !== AUDIENCE_CHOICE.WEBSITE;

/** Whether the Share dialog offers the analytics setting: not for Only me, which nobody else opens. */
export const offersViewerAnalytics = (mode) => mode !== AUDIENCE_CHOICE.PRIVATE && hasViewerAnalytics(mode);

/** The private choice's title, on every surface. */
export const onlyMeTitle = () => tr('onlyMeTitle');
/** Its second line: something used rather than opened (a skill, a
    database connection) reads "Nobody else can use it". */
export const onlyMeDesc = (kind) => tr(kind === SHARED_KIND.SKILL || kind === SHARED_KIND.DATASOURCE ? 'onlyMeDesc.skill' : 'onlyMeDesc.artifact');

/* A skill shared with teams or with everyone is recalled when it's relevant
   to a task. Someone allowed to may make it "always on": part of every task
   for everyone it reaches. The server enforces who may; these mirror it. */
export const alwaysOnLabel = () => tr('alwaysOnLabel');
/** What "always on" does for a skill (`name`), on or off: the switch's help
    line, and the toast once a save changes only it. */
export const alwaysOnHelp = (on, name = tr('thisSkill')) => tr(on ? 'alwaysOnHelp.on' : 'alwaysOnHelp.off', { name });
export const alwaysOnOrgAdminHint = () => tr('alwaysOnOrgAdminHint');
export const alwaysOnEditorHint = () => tr('alwaysOnEditorHint');
export const alwaysOnBadge = () => tr('alwaysOnBadge');
export const alwaysOnBadgeHint = () => tr('alwaysOnBadgeHint');

/** "Everyone at Acme", or "Everyone in the organization" when no name is
    known (sharingOrgName). */
export function everyoneAtLabel(orgName) {
  return orgName ? tr('everyoneAt', { org: orgName }) : tr('everyoneInOrganization');
}

/** The second line under "Everyone at ‹org›", wherever it shows. */
export const everyoneAtDesc = () => tr('everyoneAtDesc');
/** A restricted tag's hover when the caller isn't told who it reaches. */
export const restrictedDesc = () => tr('restrictedDesc');

/** The org's name for running text, or "your organization". */
export function orgNameOrGeneric(orgName) {
  return orgName || tr('yourOrganization');
}

/** The primary line of a person MindsHub doesn't know. */
export const unknownPerson = () => tr('unknownPerson');

/* Every org has a default team everyone is in ("All members"). The server
   maps it to sharing with everyone, so sharing never lists it as a team:
   "Everyone at ‹org›" is that choice, and an audience naming it reads as
   shared with everyone. */

/** Whether a team (as fetchMindsHubTeams returns it) is the org's default team. */
export function isDefaultTeam(team) {
  return team?.is_default === true;
}

/** The teams to offer when sharing: all but the default team. */
export function shareableTeams(teams) {
  return (teams || []).filter((team) => !isDefaultTeam(team));
}

/** Ids of the default team(s) among `teams`. */
export function defaultTeamIds(teams) {
  return (teams || []).filter(isDefaultTeam).map((team) => team.id);
}

/** Whether `teamIds` names the org's default team. */
export function namesDefaultTeam(teamIds, teams) {
  const ids = defaultTeamIds(teams);
  return ids.length > 0 && (teamIds || []).some((id) => ids.includes(id));
}

/** `teamIds` without the default team. */
export function withoutDefaultTeam(teamIds, teams) {
  const ids = defaultTeamIds(teams);
  return (teamIds || []).filter((id) => !ids.includes(id));
}

/** Text folded for a local search: lower case, accents dropped
    ("López" finds "lopez" and the other way round). */
export function foldForSearch(text) {
  return String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

/** Whether any of `fields` contains `query`, folded (an empty query matches). */
export function matchesQuery(query, ...fields) {
  const q = foldForSearch(query);
  if (!q) return true;
  return fields.some((field) => foldForSearch(field).includes(q));
}

/**
 * The teams whose name matches `query` (case- and accent-insensitive
 * substring). An empty query returns every team. Ids in `keepIds` stay listed
 * whatever the query.
 */
export function filterTeams(teams, query, keepIds = []) {
  if (!foldForSearch(query)) return teams;
  return teams.filter((team) => keepIds.includes(team.id) || matchesQuery(query, team.display_name));
}

/** The people whose name or email matches `query`, folded. */
export function filterPeople(people, query) {
  if (!foldForSearch(query)) return people;
  return people.filter((person) => matchesQuery(query, person.name, person.email));
}

/** Up to two initials for a person's avatar: from the name, else the email. */
export function personInitials(person) {
  const name = (person?.name || '').trim();
  if (name) {
    const words = name.split(/\s+/).filter(Boolean);
    const letters = words.length > 1 ? words[0][0] + words[words.length - 1][0] : words[0].slice(0, 2);
    return letters.toUpperCase();
  }
  const email = (person?.email || '').trim();
  return email ? email[0].toUpperCase() : '?';
}

/**
 * The line under a recipient field: "2 teams · 1 person · 1 outside Acme",
 * zero parts left out. `emailsOnly` (no org) counts addresses as people.
 */
export function recipientSummary({ teamIds = [], userIds = [], emails = [] } = {}, { orgName = null, emailsOnly = false, allowExternal = true } = {}) {
  if (emailsOnly) {
    return emails.length ? plural(emails.length, 'people') : tr('recipients.addEmail');
  }
  const parts = [];
  if (teamIds.length) parts.push(plural(teamIds.length, 'teams'));
  if (userIds.length) parts.push(plural(userIds.length, 'people'));
  if (emails.length) parts.push(tr('recipients.outside', { count: emails.length, org: orgNameOrGeneric(orgName) }));
  if (parts.length) return parts.join(' · ');
  return allowExternal ? tr('recipients.addTeamPersonOrEmail') : tr('recipients.addTeamOrPerson');
}

/** The audience of a skill shared with nobody. */
export const PRIVATE_ACCESS = Object.freeze({ orgAllowed: false, allowedTeamIds: [], allowedUserIds: [], alwaysOn: false, roles: null });

/** A skill's `access` in one shape:
    `{ orgAllowed, allowedTeamIds, allowedUserIds, alwaysOn, roles }`, where
    `roles` (each principal's role, ENG-5283) is null unless the caller may
    change it. */
export function skillAccess(skill) {
  const said = readAudienceAnswer(skill?.access);
  const out = {
    orgAllowed: said.orgAllowed === true,
    allowedTeamIds: said.teamIds ?? [],
    allowedUserIds: said.userIds ?? [],
    alwaysOn: said.alwaysOn === true,
    roles: said.roles,
  };
  if (!canBeAlwaysOn(out)) out.alwaysOn = false;
  return out;
}

/** Always on needs everyone at the org or at least one team. */
export function canBeAlwaysOn(access) {
  return access.orgAllowed === true || access.allowedTeamIds.length > 0;
}

/** Whether a skill is part of every task for everyone it reaches. */
export function isSkillAlwaysOn(skill) {
  return skillAccess(skill).alwaysOn;
}

/**
 * Why the caller can't change "always on" for this audience, or null when
 * they can. Shared with everyone needs `canShareSkillsOrg` (and says when
 * MindsHub couldn't be asked); teams only need edit rights.
 */
export function alwaysOnLockReason(access, { capabilities = null, canEdit = false } = {}) {
  if (access.orgAllowed) {
    if (canShareWithOrg(capabilities, SHARED_KIND.SKILL)) return null;
    return permissionsUnknown(capabilities) ? mindsHubUnreachableHint() : alwaysOnOrgAdminHint();
  }
  if (access.allowedTeamIds.length > 0) return canEdit ? null : alwaysOnEditorHint();
  return null;
}

/**
 * Whether the caller may switch "always on" for a skill as it is shared now,
 * and why not: `{ allowed, reason }`. A skill they can edit, that the org or
 * a team reaches, and only where `alwaysOnLockReason` lets them. A member of
 * one of its teams may, though only the owner or an admin changes who it
 * reaches (`canChangeSkillAudience`). Never a built-in. The Share button and
 * the switch both read it.
 */
export function skillAlwaysOnLock(skill, capabilities) {
  const access = skillAccess(skill);
  if (skill?.isBuiltin || !canBeAlwaysOn(access)) return { allowed: false, reason: null };
  const canEdit = canEditSkill(skill);
  const reason = alwaysOnLockReason(access, { capabilities, canEdit });
  return { allowed: canEdit && reason === null, reason };
}

/** Only me: nobody else is named. */
export function isPrivateAccess(access) {
  return !access.orgAllowed && access.allowedTeamIds.length === 0 && access.allowedUserIds.length === 0;
}

/** The body `PUT /skills/{slug}/sharing` takes for a skill's access. Its
    `roles` go too when it has any (null keeps each one's role). */
export function skillAccessPayload(access) {
  return skillAccessRequest(
    { orgAllowed: access.orgAllowed, teamIds: access.allowedTeamIds, userIds: access.allowedUserIds },
    { alwaysOn: access.alwaysOn === true && canBeAlwaysOn(access), roles: access.roles ?? null },
  );
}

/** Whether two `PUT /skills/{slug}/sharing` bodies let the same org, teams
    and people use the skill, whatever order the ids come in. */
export function sameSkillAudience(a, b) {
  const ids = (list) => [...list].sort().join(',');
  const first = readAudienceRequest(a);
  const second = readAudienceRequest(b);
  return first.orgAllowed === second.orgAllowed
    && ids(first.teamIds) === ids(second.teamIds)
    && ids(first.userIds) === ids(second.userIds);
}

/** Whether two `PUT /skills/{slug}/sharing` bodies are the same: the same
    audience, the same "always on" and the same roles. */
export function sameSkillAccessPayload(a, b) {
  const roles = (body) => JSON.stringify(Object.entries(body?.roles || {}).sort());
  return sameSkillAudience(a, b) && readAudienceRequest(a).alwaysOn === readAudienceRequest(b).alwaysOn
    && roles(a) === roles(b);
}

/** Which section of the Skills page a skill sits in. A skill without one is
    the caller's own. */
export function skillSection(skill) {
  const section = skill?.section;
  return SKILL_SECTIONS.includes(section) ? section : 'mine';
}

/** Whether the caller may change the skill: the server's `canEdit` when it
    sends one, else the older capabilities check. */
export function canEditSkill(skill) {
  const flag = skill?.canEdit;
  if (typeof flag === 'boolean') return flag;
  return canUseSharedResource(skill, 'canEdit');
}

/** Who may change who can use a skill, for the Share dialog and the Edit
    dialog alike: its owner or an admin, which the server already folds into
    the skill's own `capabilities.canShare`. Never a built-in. */
export function canChangeSkillAudience(skill) {
  if (skill?.isBuiltin || !canEditSkill(skill)) return false;
  return skill?.capabilities?.canShare !== false;
}

/** The owner's email, or null when the server didn't name them. */
export function skillOwnerEmail(skill) {
  const email = skill?.owner?.email;
  return typeof email === 'string' && email.trim() ? email.trim() : null;
}

/** Whether the skill is the caller's own: the server's `owner.isOwner`,
    else (an older server) whether it sent the owner's email, which it sends
    only to the owner. */
export function isOwnSkill(skill) {
  const flag = skill?.owner?.isOwner;
  if (typeof flag === 'boolean') return flag;
  return Boolean(skillOwnerEmail(skill));
}

/**
 * Who a skill reaches, as an artifact's and a project's tag says it
 * (ENG-5106): everyone at the org (or its default team), else chosen teams
 * and people, else only its owner. Someone else's skill reached the caller,
 * so it is never "only you", even when the caller isn't told who else.
 */
export function skillAudienceChoice(skill, { teams = [] } = {}) {
  const access = skillAccess(skill);
  if (access.orgAllowed || namesDefaultTeam(access.allowedTeamIds, teams)) return AUDIENCE_CHOICE.ORG;
  if (access.allowedTeamIds.length || access.allowedUserIds.length || !isOwnSkill(skill)) return AUDIENCE_CHOICE.SPECIFIC;
  return AUDIENCE_CHOICE.PRIVATE;
}

// The Skills page's order, as the Artifacts page groups (ENG-5106): the
// caller's own, what others shared, then the built-ins.
const SKILL_OWNER_SECTIONS = {
  mine: () => tr('sections.mine'),
  shared_with_me: () => tr('sections.sharedByOthers'),
  builtin: () => tr('sections.builtin'),
};

/**
 * The Skills page's groups: whose a skill is, as the Artifacts page groups
 * artifacts, and nothing else; who it reaches is its tag
 * (skillAudienceChoice). Built-ins, nobody's, keep a group of their own at
 * the end. Empty groups are left out; each keeps the order it was given.
 *
 * @returns {Array<{ id: 'mine' | 'shared_with_me' | 'builtin', title: string, skills: object[] }>}
 */
export function groupSkillsByOwner(skills) {
  const buckets = { mine: [], shared_with_me: [], builtin: [] };
  for (const skill of skills || []) {
    if (skill?.isBuiltin) buckets.builtin.push(skill);
    else buckets[isOwnSkill(skill) ? 'mine' : 'shared_with_me'].push(skill);
  }
  return Object.keys(SKILL_OWNER_SECTIONS)
    .map((id) => ({ id, title: SKILL_OWNER_SECTIONS[id](), skills: buckets[id] }))
    .filter((group) => group.skills.length > 0);
}

/**
 * The section the Artifacts page lists an artifact under: whose it is, and
 * nothing else (ENG-4647). The caller's own is "mine" whoever it reaches;
 * someone else's is "shared_with_me", however it reached the caller. Grouping
 * by who an artifact reaches as well put the caller's own org-wide artifact
 * under "Everyone at the org" instead of "Yours", so the groups overlapped;
 * who it reaches is its access badge and the Access filter
 * (artifactAudienceChoice). Someone else's artifact comes with
 * a shared role, commenter or viewer (isSharedArtifactRole), or an owner the
 * server could not name.
 */
export function artifactSection(artifact) {
  const capabilities = artifact?.capabilities || null;
  const owner = !(isSharedArtifactRole(capabilities?.role) || capabilities?.ownerUnknown === true);
  return owner ? 'mine' : 'shared_with_me';
}

// The Artifacts page's order: the caller's own first, then what others shared.
const ARTIFACT_SECTIONS = ['mine', 'shared_with_me'];
const ARTIFACT_SECTION_TITLES = {
  mine: () => tr('sections.mine'),
  shared_with_me: () => tr('sections.sharedByOthers'),
};

/**
 * The Artifacts page's groups, in ARTIFACT_SECTIONS' order, empty ones left
 * out; each keeps the order it was given. Every artifact is in exactly one.
 *
 * @returns {Array<{ id: string, title: string, artifacts: object[] }>}
 */
export function groupArtifactsBySection(artifacts) {
  return groupBySection(artifacts, artifactSection, 'artifacts');
}

/* "Yours" then "Shared by others", each holding the items `sectionOf` puts
   there under `key`, in the order given; empty ones left out. Artifacts and
   projects (ENG-4943) group the same way. */
function groupBySection(items, sectionOf, key, titles = ARTIFACT_SECTION_TITLES) {
  const buckets = { mine: [], shared_with_me: [] };
  for (const item of items || []) buckets[sectionOf(item)].push(item);
  return ARTIFACT_SECTIONS
    .map((id) => ({ id, title: titles[id](), [key]: buckets[id] }))
    .filter((group) => group[key].length > 0);
}

/* A connection is used rather than owned by its recipients, so its second
   section is "Shared with you". */
const CONNECTION_SECTION_TITLES = {
  mine: () => tr('sections.mine'),
  shared_with_me: () => tr('sections.sharedWithYou'),
};

/**
 * Connections in "Yours" then "Shared with you", under `connections`, empty
 * sections left out. `section` is each row's own: a database connection
 * shared with the caller says `shared_with_me`; every other row is theirs.
 */
export function groupConnectionsBySection(connections) {
  return groupBySection(
    connections,
    (connection) => (connection?.section === 'shared_with_me' ? 'shared_with_me' : 'mine'),
    'connections',
    CONNECTION_SECTION_TITLES,
  );
}

/* ── Projects (ENG-4943) ───────────────────────────────────────────────
   In MindsHub mode a project is private to its owner until they share it,
   the way an artifact is: the Projects page and the picker group them the
   same way ("Yours", "Shared by others") and tag the caller's own with who
   can see it. Every project payload carries `access` (readProjectAccess). */

/**
 * A project's `access`, as cowork-server sends it on every project payload,
 * or null when it sends none (desktop, an older server, the personal
 * partition): nothing about sharing is then shown. The project schema is
 * snake_case; a camelCase spelling is read as a fallback.
 *
 * @returns {{ mode: 'private' | 'org' | 'specific', ownerUserId: string | null,
 *   isOwner: boolean, orgAllowed: boolean, allowedTeamIds: string[],
 *   allowedUserIds: string[], sharedNotice: boolean,
 *   role: 'owner' | 'editor' | 'viewer' | null,
 *   roles: Record<string, string> | null } | null}
 */
export function readProjectAccess(project) {
  const access = project?.access;
  if (!access || typeof access !== 'object') return null;
  const pick = (snake, camel) => (access[snake] !== undefined ? access[snake] : access[camel]);
  const ids = (value) => (Array.isArray(value) ? value.filter((id) => typeof id === 'string' && id) : []);
  const orgAllowed = pick('org_allowed', 'orgAllowed') === true;
  const allowedTeamIds = ids(pick('allowed_team_ids', 'allowedTeamIds'));
  const allowedUserIds = ids(pick('allowed_user_ids', 'allowedUserIds'));
  const said = access.mode;
  const mode = said === AUDIENCE_CHOICE.PRIVATE || said === AUDIENCE_CHOICE.ORG || said === AUDIENCE_CHOICE.SPECIFIC
    ? said
    : (orgAllowed ? AUDIENCE_CHOICE.ORG
      : (allowedTeamIds.length || allowedUserIds.length ? AUDIENCE_CHOICE.SPECIFIC : AUDIENCE_CHOICE.PRIVATE));
  const ownerUserId = pick('owner_user_id', 'ownerUserId');
  return {
    mode,
    ownerUserId: typeof ownerUserId === 'string' && ownerUserId ? ownerUserId : null,
    // Fail closed: only an explicit true makes the caller the owner.
    isOwner: pick('is_owner', 'isOwner') === true,
    orgAllowed,
    allowedTeamIds,
    allowedUserIds,
    sharedNotice: pick('shared_notice', 'sharedNotice') === true,
    // The caller's own role (ENG-5283), and, for the owner only, each
    // principal's role by principal key.
    role: PROJECT_ROLES.has(access.role) ? access.role : null,
    roles: readAudienceAnswer({ roles: access.roles }).roles,
  };
}

const PROJECT_ROLES = new Set([SHARE_ROLE.OWNER, SHARE_ROLE.EDITOR, SHARE_ROLE.VIEWER]);

/** Whether project sharing shows: sharing on, and the server says who can
    see its projects. */
export function isProjectSharingOn(capabilities, projects) {
  return isOrgSharingOn(capabilities) && (projects || []).some((project) => readProjectAccess(project) !== null);
}

/** "mine" for the caller's own project, "shared_with_me" for anyone else's
    (a project shared to them read-only, `project.shared`, included). */
export function projectSection(project) {
  if (project?.shared) return 'shared_with_me';
  const access = readProjectAccess(project);
  return !access || access.isOwner ? 'mine' : 'shared_with_me';
}

/**
 * The Projects page's and the picker's groups: the caller's own first, then
 * what others shared, empty ones left out, each in the order given. The
 * same titles as the Artifacts page.
 *
 * @returns {Array<{ id: string, title: string, projects: object[] }>}
 */
export function groupProjectsBySection(projects) {
  return groupBySection(projects, projectSection, 'projects');
}

/** Who can see a project, as the AUDIENCE_CHOICE its tag shows: Only you,
    Restricted (teams or people) or Everyone at ‹org›. Null without access. */
export function projectAudienceChoice(project, { teams = [] } = {}) {
  const access = readProjectAccess(project);
  if (!access) return null;
  if (access.mode === AUDIENCE_CHOICE.ORG || access.orgAllowed || namesDefaultTeam(access.allowedTeamIds, teams)) {
    return AUDIENCE_CHOICE.ORG;
  }
  return access.mode === AUDIENCE_CHOICE.SPECIFIC ? AUDIENCE_CHOICE.SPECIFIC : AUDIENCE_CHOICE.PRIVATE;
}

/**
 * Whether a project is shared and how, for its Share button:
 * `{ shared, kind: 'private' | 'org' | 'specific', hint }`.
 */
export function projectShareState(project, { teams = [], orgName = null } = {}) {
  const access = readProjectAccess(project);
  const choice = projectAudienceChoice(project, { teams });
  if (!access || choice === AUDIENCE_CHOICE.PRIVATE) {
    return { shared: false, kind: 'private', hint: onlyMeDesc(SHARED_KIND.PROJECT) };
  }
  if (choice === AUDIENCE_CHOICE.ORG) return { shared: true, kind: 'org', hint: sharedWithEveryoneHint(orgName) };
  const phrase = audienceCountsPhrase({
    teams: withoutDefaultTeam(access.allowedTeamIds, teams).length,
    people: access.allowedUserIds.length,
  });
  return { shared: true, kind: 'specific', hint: phrase ? tr('share.with', { phrase }) : tr('share.shared') };
}

/**
 * Who can see a project, as its access tag reads it (ENG-5823):
 * `{ choice, count, label }`, where `label` is "Only you", "Everyone at
 * ‹org›", or "Shared · N" for specific teams and people (N counts them, the
 * org's default team left out). Someone the project was shared with isn't
 * sent its lists, so theirs reads "Shared". Null without the project's
 * `access` (desktop, an older server).
 */
export function projectAccessSummary(project, { teams = [], orgName = null } = {}) {
  const choice = projectAudienceChoice(project, { teams });
  if (!choice) return null;
  if (choice === AUDIENCE_CHOICE.PRIVATE) return { choice, count: 0, label: tr('accessTag.onlyYou') };
  if (choice === AUDIENCE_CHOICE.ORG) return { choice, count: 0, label: everyoneAtLabel(orgName) };
  const access = readProjectAccess(project);
  const count = withoutDefaultTeam(access.allowedTeamIds, teams).length + access.allowedUserIds.length;
  return { choice, count, label: count ? tr('accessTag.sharedCount', { count }) : tr('accessTag.shared') };
}

/** Why the caller's default project can't be shared, said when its tag is
    clicked: it stays private until another project is the default. */
export const defaultStaysPrivate = () => tr('accessTag.defaultStaysPrivate');
/** Why the caller's built-in project ("My workspace") can't be shared. */
export const builtinStaysPrivate = () => tr('accessTag.builtinStaysPrivate');

/**
 * Whether "Use as default for new tasks" is offered on `project` (ENG-5823):
 * only on a project the caller owns that only they can see, and not on the
 * one that already is. The server says so in `capabilities.canSetDefault`
 * (true on the current default too); without it, the app reads the same from
 * `access`. The server decides again (403 not the owner, 409 shared, 400 the
 * org's General).
 */
export function canMakeDefaultProject(project) {
  if (!project || project.is_default || project.shared || project.name === 'general') return false;
  const said = project.capabilities?.canSetDefault;
  if (typeof said === 'boolean') return said;
  const access = readProjectAccess(project);
  return Boolean(access?.isOwner) && projectAudienceChoice(project) === AUDIENCE_CHOICE.PRIVATE;
}

/**
 * Whether moving a task from `from` to `to` lets more people see it: a task
 * in a project only its owner sees, going to one shared with others. Returns
 * the target's access summary then (who will see it), else null.
 */
export function moveRevealsTo(from, to, { teams = [], orgName = null } = {}) {
  const target = projectAccessSummary(to, { teams, orgName });
  if (!target || target.choice === AUDIENCE_CHOICE.PRIVATE) return null;
  const source = projectAudienceChoice(from, { teams });
  return source === AUDIENCE_CHOICE.PRIVATE ? target : null;
}

/**
 * Whether the caller, as `project`'s owner, may remove someone else's
 * artifact from it, deleting it or giving it back (ENG-4943). Never their own
 * (that is an ordinary delete), never one whose owner nobody recorded (there
 * is nobody to give it back to), and only in the project the artifact is in.
 */
export function canRemoveFromProject(artifact, project) {
  const access = readProjectAccess(project);
  if (!access?.isOwner || !artifact) return false;
  if (artifact.projectId && project?.id && artifact.projectId !== project.id) return false;
  const capabilities = artifact.capabilities || null;
  return isSharedArtifactRole(capabilities?.role) && capabilities?.ownerUnknown !== true;
}

/* ── Who an artifact reaches ──────────────────────────────────────────
   Its AUDIENCE_CHOICE, the same values its Share dialog offers, for its badge
   and the Artifacts page's Access filter (ENG-4647), the same rule whichever
   group it sits in. */

/** Narrowest first: the Access filter's order. */
export const ARTIFACT_AUDIENCE_ORDER = Object.freeze([
  AUDIENCE_CHOICE.PRIVATE, AUDIENCE_CHOICE.SPECIFIC, AUDIENCE_CHOICE.ORG, AUDIENCE_CHOICE.PASSWORD, AUDIENCE_CHOICE.PUBLIC,
  AUDIENCE_CHOICE.WEBSITE,
]);

/**
 * Who can open an artifact, as the AUDIENCE_CHOICE it is at:
 * - `private`: the caller's own, not shared yet, or shared with nobody else.
 * - `specific`: shared with chosen teams or people, or with an audience that
 *   isn't known (fail closed: never reads wider than it may be).
 * - `org`: shared with everyone at the org (or its default team).
 * - `password`: anyone with the link and its password.
 * - `public`: anyone with the link.
 * - `website`: anyone, at the artifact's own web address.
 *
 * Unlike artifactShareState (what its Share button says), an artifact with no
 * access mode here is `specific`, not public: a list badge must never read
 * wider than the artifact may be.
 *
 * In MindsHub mode (`orgMode`) a card's own audience fields don't count: only
 * one the page read from the access route (`audienceRead`, from
 * useArtifactAudiences), as the badge has always required. An access mode
 * the app doesn't know is `specific`: modes are compared by name, so a
 * string such as "constructor" is just unknown, never an inherited property.
 */
export function artifactAudienceChoice(artifact, { orgMode = false, teams = [] } = {}) {
  const own = artifactSection(artifact) === 'mine';
  if (!artifact?.publishedUrl) return own ? AUDIENCE_CHOICE.PRIVATE : AUDIENCE_CHOICE.SPECIFIC;
  const mode = artifact.accessMode || (artifact.accessProtected ? 'password' : null);
  if (mode === 'public') return AUDIENCE_CHOICE.PUBLIC;
  if (mode === AUDIENCE_CHOICE.WEBSITE) return AUDIENCE_CHOICE.WEBSITE;
  if (mode === 'password') return AUDIENCE_CHOICE.PASSWORD;
  if (mode !== 'restricted') return AUDIENCE_CHOICE.SPECIFIC;
  const read = readArtifactAudience(artifact);
  const known = read && (!orgMode || artifact.audienceRead === true) ? read : null;
  if (!known) return AUDIENCE_CHOICE.SPECIFIC;
  if (known.orgAllowed || namesDefaultTeam(known.teamIds, teams)) return AUDIENCE_CHOICE.ORG;
  if (own && isOwnerOnlyAccess(artifact)) return AUDIENCE_CHOICE.PRIVATE;
  return AUDIENCE_CHOICE.SPECIFIC;
}

/* Artifact access, as a card, a save's answer or the access route reports it. */

/**
 * "Only me" on the wire is `restricted` with no recipients and no org. The
 * server also sends an explicit `ownerOnly`; prefer it, and fall back to the
 * derivation for a record written before that flag existed. Null when the
 * answer doesn't know who the artifact reaches (readArtifactAudience): its
 * empty lists then say nothing.
 *
 * @returns {boolean | null}
 */
export function isOwnerOnlyAccess(artifact) {
  const audience = readArtifactAudience(artifact);
  if (!audience) return null;
  if (audience.ownerOnly !== null) return audience.ownerOnly;
  return audience.emails.length === 0 && !audience.orgAllowed
    && audience.teamIds.length === 0 && audience.userIds.length === 0;
}

/* ── "Share" or "Shared" ────────────────────────────────────────────────
   A Share button reads "Shared" once something reaches anyone besides its
   owner, with an icon for how and a tooltip saying who. */

/** "2 teams and 3 people", "1 team, 2 people and 1 outside email"; null for none. */
export function audienceCountsPhrase({ teams = 0, people = 0, outside = 0 } = {}) {
  const parts = [];
  if (teams) parts.push(plural(teams, 'teams'));
  if (people) parts.push(plural(people, 'people'));
  if (outside) parts.push(plural(outside, 'outsideEmails'));
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0];
  if (parts.length === 2) return tr('list.two', { first: parts[0], second: parts[1] });
  return tr('list.three', { first: parts[0], second: parts[1], third: parts[2] });
}

/** "Shared with everyone at Acme" / "… in the organization". */
export function sharedWithEveryoneHint(orgName) {
  return orgName ? tr('share.everyoneAt', { org: orgName }) : tr('share.everyoneInOrganization');
}

/**
 * Whether a skill is shared and how, for its Share button:
 * `{ shared, kind: 'private' | 'org' | 'specific', hint }`. The default team
 * reads as everyone at the org.
 */
export function skillShareState(skill, { teams = [], orgName = null } = {}) {
  const access = skillAccess(skill);
  if (access.orgAllowed || namesDefaultTeam(access.allowedTeamIds, teams)) {
    return { shared: true, kind: 'org', hint: sharedWithEveryoneHint(orgName) };
  }
  const phrase = audienceCountsPhrase({
    teams: withoutDefaultTeam(access.allowedTeamIds, teams).length,
    people: access.allowedUserIds.length,
  });
  if (!phrase) return { shared: false, kind: 'private', hint: onlyMeDesc(SHARED_KIND.SKILL) };
  return { shared: true, kind: 'specific', hint: tr('share.with', { phrase }) };
}

/** A restricted artifact whose audience hasn't been read yet: no claim
    either way, so its button reads "Share" and names nobody. */
export const ARTIFACT_SHARE_UNKNOWN = Object.freeze({ shared: false, kind: 'unknown', hint: null });

/**
 * The same for a published artifact (its publish controller or artifact):
 * `kind` 'private' | 'public' | 'password' | 'org' | 'specific'; a public
 * website is 'public'. A restricted
 * artifact is ARTIFACT_SHARE_UNKNOWN with `audienceKnown` false (MindsHub
 * mode before the access route answers) and when the artifact itself doesn't
 * know who it reaches (a MindsHub mode card, whose audience fields are null).
 * `orgAudience` is Desktop's organization audience, which reads `org_allowed`
 * as everyone at the organization.
 */
export function artifactShareState(artifact, {
  orgSharing = false, orgAudience = false, orgName = null, teams = [], audienceKnown = true,
} = {}) {
  if (!artifact?.publishedUrl) return { shared: false, kind: 'private', hint: tr('share.notYet') };
  const mode = artifact.accessMode || (artifact.accessProtected ? 'password' : 'public');
  if (mode === 'public' || mode === AUDIENCE_CHOICE.WEBSITE) return { shared: true, kind: 'public', hint: tr('share.public') };
  if (mode === 'password') return { shared: true, kind: 'password', hint: tr('share.password') };
  const audience = audienceKnown ? readArtifactAudience(artifact) : null;
  if (!audience) return ARTIFACT_SHARE_UNKNOWN;
  if (isOwnerOnlyAccess(artifact)) return { shared: false, kind: 'private', hint: onlyMeDesc(SHARED_KIND.ARTIFACT) };
  if ((orgSharing || orgAudience) && (audience.orgAllowed || namesDefaultTeam(audience.teamIds, teams))) {
    return { shared: true, kind: 'org', hint: sharedWithEveryoneHint(orgName) };
  }
  const phrase = orgSharing
    ? audienceCountsPhrase({
      teams: withoutDefaultTeam(audience.teamIds, teams).length,
      people: audience.userIds.length,
      outside: audience.emails.length,
    })
    : audienceCountsPhrase({ people: audience.emails.length });
  return { shared: true, kind: 'specific', hint: phrase ? tr('share.with', { phrase }) : tr('share.shared') };
}
