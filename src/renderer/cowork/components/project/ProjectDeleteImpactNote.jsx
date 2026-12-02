// The line in the delete-project dialog that says whose work is given back
// instead of deleted (ENG-4943). Deleting a project its owner shared moves
// other members' conversations and artifacts to their own private
// `personal-<project>`; `GET /projects/{id}/delete-impact` lists them as
// `{ returned: [{ user_id, conversations, artifacts }] }`. Nothing shows
// while it loads, when it fails (an older server has no such route), or when
// nobody else's work is in the project.

import { useEffect, useState } from 'react';
import { fetchProjectDeleteImpact } from '../../api';
import { useKnownPeople } from '../../hooks/useOrgSharing';
import { readProjectAccess } from '../../lib/orgSharing';
import { ownerDisplayName } from './ProjectShareMenu';
import { useTranslation } from '../../../lib/i18n';

const NONE = Object.freeze([]);
const NAMES_SHOWN = 3;

/** The members whose work a delete gives back, with anything in it. */
export function returnedMembers(answer) {
  const list = Array.isArray(answer?.returned) ? answer.returned : [];
  return list.filter((entry) => typeof entry?.user_id === 'string' && entry.user_id);
}

/** Whether to ask what a delete gives back: the owner's project in
    MindsHub mode. A private one is asked too: someone it stopped being
    shared with may not have had their conversations given back yet. */
export function asksDeleteImpact(project) {
  const access = readProjectAccess(project);
  return !!access && !!project?.id && access.isOwner;
}

export function useProjectDeleteImpact(project) {
  const [members, setMembers] = useState(NONE);
  const id = project?.id;
  const asks = asksDeleteImpact(project);
  useEffect(() => {
    setMembers(NONE);
    if (!asks) return undefined;
    let live = true;
    fetchProjectDeleteImpact(id).then(
      (answer) => { if (live) setMembers(returnedMembers(answer)); },
      () => {},
    );
    return () => { live = false; };
  }, [id, asks]);
  return members;
}

export function ProjectDeleteImpactNote({ project }) {
  const { t } = useTranslation('projects');
  const members = useProjectDeleteImpact(project);
  const { people } = useKnownPeople(members.map((m) => m.user_id));
  if (members.length === 0) return null;
  const names = people.slice(0, NAMES_SHOWN).map(ownerDisplayName);
  const more = members.length - names.length;
  return (
    <span data-testid="project-delete-impact">
      {t('projectSharing.deleteImpact', { names: names.join(', '), more })}
    </span>
  );
}

export default ProjectDeleteImpactNote;
