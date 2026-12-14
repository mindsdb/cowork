// The part of the delete-project dialog about other people's work (ENG-4943).
// When others worked in the project, its owner chooses: give their
// conversations and artifacts back (moved to their own private
// `personal-<project>`, the default) or delete them with the project.
// `DELETE /projects/{id}?others_work=return|delete` carries the choice;
// `GET /projects/{id}/delete-impact` lists them as
// `{ returned: [{ user_id, conversations, artifacts }] }`. Nothing shows
// while it loads, when it fails (an older server has no such route), or when
// nobody else's work is in the project.

import { useEffect, useState } from 'react';
import { fetchProjectDeleteImpact } from '../../api';
import { useKnownPeople } from '../../hooks/useOrgSharing';
import { readProjectAccess } from '../../lib/orgSharing';
import { ownerDisplayName } from '../../lib/sharedResourceAccess';
import { RadioGroup, Radio } from '../ui';
import { useTranslation } from '../../../lib/i18n';

/** What happens to other people's work when the project is deleted. */
export const OTHERS_WORK = Object.freeze({ RETURN: 'return', DELETE: 'delete' });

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
  // Each answer carries the project it is for, so one for another project
  // (or from before the dialog closed) is never shown.
  const [answer, setAnswer] = useState({ id: null, members: NONE });
  const id = asksDeleteImpact(project) ? project.id : null;
  useEffect(() => {
    if (!id) return undefined;
    let live = true;
    fetchProjectDeleteImpact(id).then(
      (body) => { if (live) setAnswer({ id, members: returnedMembers(body) }); },
      () => {},
    );
    return () => { live = false; };
  }, [id]);
  return id && answer.id === id ? answer.members : NONE;
}

/** `members` is what useProjectDeleteImpact read: the dialog reads it once,
    since its message changes too when others worked there. */
export function ProjectDeleteImpactNote({ members = NONE, choice = OTHERS_WORK.RETURN, onChoiceChange }) {
  const { t } = useTranslation('projects');
  const { people } = useKnownPeople(members.map((m) => m.user_id));
  if (members.length === 0) return null;
  const names = people.slice(0, NAMES_SHOWN).map(ownerDisplayName);
  const more = members.length - names.length;
  return (
    <span className="grid gap-2" data-testid="project-delete-impact">
      <span>{t('projectSharing.deleteImpact', { names: names.join(', '), more })}</span>
      <RadioGroup
        value={choice}
        onValueChange={(next) => onChoiceChange?.(next)}
        aria-label={t('projectSharing.deleteOthers.label')}
        className="grid gap-2"
      >
        <Radio value={OTHERS_WORK.RETURN} variant="card" size="sm">
          <span className="text-sm text-ink">{t('projectSharing.deleteOthers.giveBack')}</span>
        </Radio>
        <Radio value={OTHERS_WORK.DELETE} variant="card" size="sm">
          <span className="text-sm text-ink">{t('projectSharing.deleteOthers.delete')}</span>
        </Radio>
      </RadioGroup>
    </span>
  );
}

export default ProjectDeleteImpactNote;
