// The Share dialog's words that depend on what is shared: each kind's role
// names, and the general access choices.

import Ico from '../Icons';
import i18n from '../../../lib/i18n';
import { PLATFORM_UI } from '../../../lib/deployment';
import { hasSharedPublishToken } from '../../../lib/sharedPublishToken';
import { SHARED_KIND } from '../../lib/orgSharing';
import { SHARE_ROLE, SHARE_ROLES } from '../../lib/sharingContract';
import { GENERAL_ACCESS } from '../../lib/shareState';

const tr = (key, vars) => i18n.t(`shareDialog.${key}`, { ns: 'artifacts', ...vars });

/* A deployment that publishes with one shared token sends links to its own
   publisher, which may put a sign-in in front of them: a link reaches
   anyone with it, not the whole internet. */
const SHARED_TOKEN_PUBLISH = !PLATFORM_UI && hasSharedPublishToken();

/* A skill's roles read as what they let someone do with it. */
const ROLE_KEYS = {
  [SHARED_KIND.SKILL]: { [SHARE_ROLE.VIEWER]: 'canUse', [SHARE_ROLE.EDITOR]: 'canEdit' },
};

/** A role's name for `kind`: "Commenter", "Editor", "Can use", "Owner". */
export function roleLabel(kind, role) {
  return tr(`roles.${ROLE_KEYS[kind]?.[role] || role}`);
}

/** The roles `kind` offers, as Select options; `editor` only with `editorOffered`, or to someone who has it. */
export function roleOptions(kind, { editorOffered = true, role: held = null } = {}) {
  return (SHARE_ROLES[kind] || [])
    .filter((role) => role !== SHARE_ROLE.EDITOR || editorOffered || held === role)
    .map((role) => ({ value: role, label: roleLabel(kind, role) }));
}

/** A general access choice: its icon, title and, for Restricted and a link, what it means. */
export function generalAccessLabel(general, { kind, orgName = null } = {}) {
  if (general === GENERAL_ACCESS.ORG) {
    return {
      icon: Ico.building,
      title: orgName ? tr('general.org', { org: orgName }) : tr('general.orgGeneric'),
    };
  }
  if (general === GENERAL_ACCESS.LINK) {
    return {
      icon: Ico.globe,
      title: tr('general.link'),
      info: tr(SHARED_TOKEN_PUBLISH ? 'general.linkInfoShared' : 'general.linkInfo'),
    };
  }
  return { icon: Ico.lock, title: tr('general.restricted'), info: tr(`general.restrictedInfo.${kind}`) };
}

/** Everyone's role on a skill: "Can use", shown and never changed, since
    changing a skill shared with everyone takes the `skills.write_org`
    permission, whatever the role says. */
export function orgSkillRole() {
  return { label: roleLabel(SHARED_KIND.SKILL, SHARE_ROLE.VIEWER), hint: tr('orgSkillRoleHint') };
}

/** Why Restricted with nobody listed can't be chosen, nor its last row
    removed, or null where it can.
    A deployment that publishes with one shared token (`hasSharedPublishToken`)
    has no owner to let in, so its publisher refuses a link only its owner
    could open (400): Restricted needs someone on it there. Shown the way a
    locked choice says why (orgShareLockReason), disabled with this on hover. */
export function restrictedLockReason() {
  return SHARED_TOKEN_PUBLISH ? tr('general.restrictedNeedsPeople') : null;
}
