// Projects as the voice call's operator hears and names them (ENG-5823).
//
// The operator used to get each project's slug. The org's General is
// `general` and a person's own built-in project is `_general-<id>`, so "start
// it in General" picked the org's, and a private question landed where the
// whole org could read it. The operator now hears the names people see
// (projectLabel), which is the person's default for new tasks, and who can
// see each one; a name said on the call resolves by label or slug.

import { projectLabel, projectNamed } from '../projectLabel';
import { findDefaultProject, isPersonalProject } from '../sharedResourceAccess';
import { AUDIENCE_CHOICE, moveRevealsTo, projectAudienceChoice } from '../orgSharing';

/** Who can see a project, in the operator's words, or null when the server
    doesn't say (desktop). */
function audienceWords(project, orgName) {
  const choice = projectAudienceChoice(project);
  if (choice === AUDIENCE_CHOICE.PRIVATE) return 'only you';
  if (choice === AUDIENCE_CHOICE.ORG) return orgName ? `everyone at ${orgName}` : 'everyone at the org';
  if (choice === AUDIENCE_CHOICE.SPECIFIC) return 'shared with some people';
  return null;
}

/**
 * What move_task adds when the move shows the task to more people: a task
 * leaving a private project for a shared one. The operator says it, so the
 * person hears who can now see their task. Null when nobody new can.
 */
export function describeMoveReveal(from, to, { orgName = null } = {}) {
  const reveal = moveRevealsTo(from, to, { orgName });
  if (!reveal) return null;
  const who = reveal.choice === AUDIENCE_CHOICE.ORG
    ? (orgName ? `Everyone at ${orgName}` : 'Everyone at the org')
    : 'The people this project is shared with';
  return `${who} can now see this task and its files; tell the user.`;
}

/**
 * One project for the snapshot: `"My workspace" (your default, only you)`,
 * `"General" (everyone at Acme)`.
 */
export function describeCallProject(project, { defaultProject = null, orgName = null } = {}) {
  const notes = [];
  if (defaultProject && project === defaultProject) notes.push('your default');
  const who = audienceWords(project, orgName);
  if (who) notes.push(who);
  const label = projectLabel(project) || 'Untitled';
  return notes.length ? `"${label}" (${notes.join(', ')})` : `"${label}"`;
}

/** The snapshot's projects line, the default first marked as such. */
export function describeCallProjects(projects, { orgName = null } = {}) {
  const list = (projects || []).filter(Boolean);
  if (!list.length) return 'Projects: none.';
  const defaultProject = findDefaultProject(list);
  return `Projects: ${list.map((p) => describeCallProject(p, { defaultProject, orgName })).join(', ')}. `
    + 'A new task goes to the default project unless the user names another.';
}

/** Whether only its owner can see a project, as far as the app knows. */
function isPrivate(project) {
  const choice = projectAudienceChoice(project);
  return choice ? choice === AUDIENCE_CHOICE.PRIVATE : isPersonalProject(project);
}

/**
 * The project a name said on the call means: its label or its slug, any
 * case. Two projects can share a label ("General" for the org's and a
 * person's own, on an older server), so several matches prefer the person's
 * default, then a private one, never the org's shared one ahead of either.
 */
export function findCallProject(projects, name) {
  const list = (projects || []).filter(Boolean);
  const matches = list.filter((p) => projectNamed(p, String(name ?? '')));
  if (matches.length <= 1) return matches[0] || null;
  const defaultProject = findDefaultProject(list);
  return matches.find((p) => p === defaultProject) || matches.find(isPrivate) || matches[0];
}

/**
 * Where a new task from the call goes: the project named, else the person's
 * default. Never the org's General while a default exists (ENG-5823); with
 * none at all (a fresh desktop), null, and the send path bootstraps one.
 */
export function newCallTaskProject(projects, named = null) {
  return named || findDefaultProject(projects) || null;
}
