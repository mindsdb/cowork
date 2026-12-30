/*
 * The Share dialog's model (ENG-5283): who something is shared with, as one
 * shape for an artifact, a project and a skill, and the saves each kind's
 * route takes from it. Pure: the dialog (components/share) renders it, and
 * each kind's hook reads it from, and writes it to, its own controller.
 *
 * A ShareState is
 *
 *   {
 *     general: GENERAL_ACCESS,  // Restricted, Anyone at ‹org›, Anyone with the link
 *     teamIds, userIds, emails, // the people with access, one row each
 *     roles,                    // each one's role by principal key, `org` included
 *     password,                 // an artifact's link only: '' for none
 *     website,                  // an artifact's link only: a public website
 *     alwaysOn,                 // a skill only
 *   }
 *
 * The org's default team is never a row: naming it means everyone at the
 * org, as cowork-server reads it, so it reads as Anyone at ‹org› with the
 * team's role.
 */

import { isEmailShaped } from './emailAddress';
import { AUDIENCE_CHOICE, canBeAlwaysOn, defaultTeamIds, namesDefaultTeam, withoutDefaultTeam } from './orgSharing';
import {
  DEFAULT_SHARE_ROLE,
  ORG_PRINCIPAL,
  SHARE_ROLES,
  desktopRestrictedAccessRequest,
  emailPrincipal,
  orgRestrictedAccessRequest,
  projectAccessRequest,
  readArtifactAudience,
  teamPrincipal,
  userPrincipal,
  withNotifyRequest,
} from './sharingContract';

/** Who can open it beyond the people listed. */
export const GENERAL_ACCESS = Object.freeze({
  RESTRICTED: 'restricted',
  ORG: 'org',
  LINK: 'link',
});

const NONE = Object.freeze([]);

/** A state shared with nobody. */
export function emptyShareState() {
  return { general: GENERAL_ACCESS.RESTRICTED, teamIds: [], userIds: [], emails: [], roles: {}, password: '', website: false, alwaysOn: false };
}

/** The principal key of one row, by its kind. */
export const rowKey = {
  team: teamPrincipal,
  user: userPrincipal,
  email: emailPrincipal,
};

/** Every principal key a state lists, `org` first when it is shared with everyone. */
export function statePrincipals(state) {
  return [
    ...(state.general === GENERAL_ACCESS.ORG ? [ORG_PRINCIPAL] : []),
    ...state.teamIds.map(teamPrincipal),
    ...state.userIds.map(userPrincipal),
    ...state.emails.map(emailPrincipal),
  ];
}

/** `key`'s role in `state`, the kind's default when it holds none. */
export function roleOf(state, key, kind) {
  const role = state.roles?.[key];
  return SHARE_ROLES[kind]?.includes(role) ? role : DEFAULT_SHARE_ROLE[kind];
}

/** `state` with the recipients `next` lists (RecipientField's value): any
    new one gets the kind's default role, any gone loses theirs. */
export function withRecipients(state, next, kind) {
  const teamIds = [...new Set(next.teamIds || NONE)];
  const userIds = [...new Set(next.userIds || NONE)];
  const emails = [...new Set((next.emails || NONE).map((e) => e.toLowerCase()))];
  const listed = { ...state, teamIds, userIds, emails };
  const keys = new Set(statePrincipals(listed));
  const roles = {};
  for (const key of keys) roles[key] = state.roles?.[key] ?? DEFAULT_SHARE_ROLE[kind];
  return { ...listed, roles };
}

/** `state` without the row `key`. */
export function withoutPrincipal(state, key) {
  const roles = { ...state.roles };
  delete roles[key];
  return {
    ...state,
    teamIds: state.teamIds.filter((id) => teamPrincipal(id) !== key),
    userIds: state.userIds.filter((id) => userPrincipal(id) !== key),
    emails: state.emails.filter((e) => emailPrincipal(e) !== key),
    roles,
  };
}

/** `state` with `key` given `role`. */
export function withRole(state, key, role) {
  return { ...state, roles: { ...state.roles, [key]: role } };
}

/** `state` with general access `general`. Everyone at the org starts at the
    kind's default role; a link drops its password and website when it goes. */
export function withGeneral(state, general, kind) {
  const roles = { ...state.roles };
  if (general === GENERAL_ACCESS.ORG) roles[ORG_PRINCIPAL] = roles[ORG_PRINCIPAL] ?? DEFAULT_SHARE_ROLE[kind];
  else delete roles[ORG_PRINCIPAL];
  const link = general === GENERAL_ACCESS.LINK;
  return { ...state, general, roles, password: link ? state.password : '', website: link ? state.website : false };
}

/** The people one by one (not teams, not everyone) `next` lists that `saved`
    doesn't: whom a save may email. */
export function addedIndividuals(next, saved) {
  const users = new Set(saved?.userIds || NONE);
  const emails = new Set(saved?.emails || NONE);
  return {
    userIds: next.userIds.filter((id) => !users.has(id)),
    emails: next.emails.filter((e) => !emails.has(e)),
  };
}

/** Whether two states share with the same people, the same way. */
export function sameShareState(a, b) {
  if (!a || !b) return a === b;
  const ids = (list) => [...list].sort().join(',');
  const roles = (s) => JSON.stringify(Object.entries(s.roles || {}).sort());
  return a.general === b.general && ids(a.teamIds) === ids(b.teamIds) && ids(a.userIds) === ids(b.userIds)
    && ids(a.emails) === ids(b.emails) && roles(a) === roles(b) && (a.password || '') === (b.password || '')
    && !!a.website === !!b.website && !!a.alwaysOn === !!b.alwaysOn;
}

/* An audience with the org's default team folded into everyone, as
   cowork-server reads it: its role becomes the org's. */
function foldDefaultTeam({ orgAllowed, teamIds, userIds, emails = NONE, roles }, teams) {
  const named = namesDefaultTeam(teamIds, teams);
  const next = { ...(roles || {}) };
  if (named) {
    const defaults = new Set(defaultTeamIds(teams));
    for (const id of teamIds) {
      if (!defaults.has(id)) continue;
      const key = teamPrincipal(id);
      if (next[ORG_PRINCIPAL] === undefined && next[key] !== undefined) next[ORG_PRINCIPAL] = next[key];
      delete next[key];
    }
  }
  return {
    general: orgAllowed || named ? GENERAL_ACCESS.ORG : GENERAL_ACCESS.RESTRICTED,
    teamIds: withoutDefaultTeam(teamIds, teams),
    userIds: [...userIds],
    emails: emails.map((e) => e.toLowerCase()),
    roles: next,
  };
}

// ── Artifacts ──────────────────────────────────────────────────────────

/** Loose email-list parse: splits on whitespace, commas and semicolons,
    lowercases, de-dupes, and keeps the valid apart from the rest. */
export function parseEmailList(raw) {
  const parts = (raw || '').split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const seen = new Set();
  const valid = [];
  const invalid = [];
  for (const p of parts) {
    if (seen.has(p)) continue;
    seen.add(p);
    (isEmailShaped(p) ? valid : invalid).push(p);
  }
  return { valid, invalid };
}

/**
 * An artifact's sharing as the dialog shows it, from its publish controller
 * (usePublish) or a card. Null when it doesn't know who a restricted
 * artifact reaches (readArtifactAudience): nothing is shown or saved from
 * that. Nothing is live on an unpublished Desktop artifact, so it starts
 * shared with nobody.
 *
 * @param {object} artifact
 * @param {{ orgMode?: boolean, teams?: Array<{ id: string, is_default?: boolean }> }} [options]
 */
export function shareStateFromArtifact(artifact, { orgMode = false, teams = NONE } = {}) {
  if (!artifact?.publishedUrl && !orgMode) return emptyShareState();
  const mode = artifact?.accessMode || (artifact?.accessProtected ? 'password' : 'public');
  if (mode !== 'restricted') {
    return {
      ...emptyShareState(),
      general: GENERAL_ACCESS.LINK,
      password: mode === AUDIENCE_CHOICE.PASSWORD ? (artifact?.accessPassword || '') : '',
      website: mode === AUDIENCE_CHOICE.WEBSITE,
    };
  }
  const audience = readArtifactAudience(artifact);
  if (!audience) return null;
  return {
    ...emptyShareState(),
    ...foldDefaultTeam(audience, teams),
  };
}

/**
 * The `access` an artifact save sends for `state` (lib/sharingContract's
 * ArtifactAccessPayload).
 *
 * MindsHub mode (`orgMode`) names a restricted audience as skills do, and
 * sends each one's role with `rolesOn` (sharing on: cowork-server refuses
 * roles on Desktop). Desktop's `/publish` names people by email, with
 * everyone at the organization only where the dialog offers it
 * (`orgAudience`): a stale state must not open the artifact to an
 * organization the person can't see. A link is public, password protected,
 * or (MindsHub mode) a public website, which carries its mode alone.
 * `notify` (`{ userIds, emails }`) names the people this save adds whom the
 * person chose to tell.
 */
export function artifactAccessPayload(state, { orgMode = false, orgAudience = false, rolesOn = false, notify = null } = {}) {
  if (state.general === GENERAL_ACCESS.LINK) {
    if (orgMode && state.website) return { mode: AUDIENCE_CHOICE.WEBSITE };
    const password = (state.password || '').trim();
    return password ? { mode: AUDIENCE_CHOICE.PASSWORD, password } : { mode: AUDIENCE_CHOICE.PUBLIC };
  }
  const everyone = state.general === GENERAL_ACCESS.ORG;
  const emails = [...new Set(state.emails)];
  let payload;
  if (orgMode) {
    const teamIds = [...state.teamIds];
    const userIds = [...new Set(state.userIds)];
    payload = orgRestrictedAccessRequest({
      orgAllowed: everyone,
      teamIds,
      userIds,
      emails,
      ownerOnly: !everyone && teamIds.length + userIds.length + emails.length === 0,
      roles: rolesOn ? state.roles : null,
    });
  } else {
    const org = everyone && orgAudience;
    // `owner_only` is load-bearing: restricted with neither emails nor the
    // org would otherwise read as an empty selection and degrade to public.
    payload = desktopRestrictedAccessRequest({ emails, orgAllowed: org, ownerOnly: emails.length === 0 && !org });
  }
  return withNotifyRequest(payload, notify);
}

// ── Projects ───────────────────────────────────────────────────────────

/** A project's sharing (readProjectAccess) as the dialog shows it. */
export function shareStateFromProject(access, { teams = NONE } = {}) {
  if (!access) return null;
  return {
    ...emptyShareState(),
    ...foldDefaultTeam({
      orgAllowed: access.orgAllowed,
      teamIds: access.allowedTeamIds,
      userIds: access.allowedUserIds,
      roles: access.roles,
    }, teams),
  };
}

/** `PUT /projects/{id}/sharing`'s body for `state`. */
export function projectSharingPayload(state, { rolesOn = false, notify = null } = {}) {
  return projectAccessRequest(
    { orgAllowed: state.general === GENERAL_ACCESS.ORG, teamIds: state.teamIds, userIds: state.userIds },
    { notify, roles: rolesOn ? state.roles : null },
  );
}

// ── Skills ─────────────────────────────────────────────────────────────

/** A skill's access (orgSharing's skillAccess) as the dialog shows it. */
export function shareStateFromSkill(access, { teams = NONE } = {}) {
  return {
    ...emptyShareState(),
    ...foldDefaultTeam({
      orgAllowed: access.orgAllowed,
      teamIds: access.allowedTeamIds,
      userIds: access.allowedUserIds,
      roles: access.roles,
    }, teams),
    alwaysOn: access.alwaysOn === true,
  };
}

/** The skill access (orgSharing's skillAccess shape) `state` stands for;
    `roles` only with `rolesOn`. Always on goes once neither everyone nor a
    team is left. */
export function skillAccessFromShareState(state, { rolesOn = false } = {}) {
  const access = {
    orgAllowed: state.general === GENERAL_ACCESS.ORG,
    allowedTeamIds: [...state.teamIds],
    allowedUserIds: [...state.userIds],
    alwaysOn: state.alwaysOn === true,
    roles: rolesOn ? { ...state.roles } : null,
  };
  if (!canBeAlwaysOn(access)) access.alwaysOn = false;
  return access;
}
