// A skill's Share button and dialog inside the org in MindsHub mode
// (ENG-5283): the people and teams it is shared with, each who "Can use" it
// (viewer) or "Can edit" it (editor), and whether everyone at the org can
// use it. Changing a skill shared with everyone is governed by the
// `skills.write_org` permission, not by a role, so everyone's role shows as
// "Can use" and can't be changed. Its settings hold "Always include in
// every task" where it applies.
//
// Only the owner or an admin changes who a skill reaches
// (`canChangeSkillAudience`). Anyone else it opens for, such as an editor of
// a team skill, sees the dialog read-only, with "always on" in its settings,
// locked as `skillAlwaysOnLock` says; a save then sends `always_on` alone.

import { cloneElement, useState } from 'react';
import { Alert, Tooltip } from '../ui';
import { ShareDialog } from './ShareDialog';
import { ShareFields } from './ShareFields';
import { AlwaysOnRow } from './AlwaysOnRow';
import { orgSkillRole } from './shareLabels';
import { useMindsHubTeams } from '../../hooks/useOrgSharing';
import {
  SHARED_KIND,
  alwaysOnLockReason,
  canBeAlwaysOn,
  canChangeSkillAudience,
  canEditSkill,
  orgShareLockReason,
  skillAccess,
  skillAccessPayload,
  skillAlwaysOnLock,
} from '../../lib/orgSharing';
import { LOAD_STATUS, skillAlwaysOnRequest } from '../../lib/sharingContract';
import { GENERAL_ACCESS, shareStateFromSkill, skillAccessFromShareState } from '../../lib/shareState';
import { useTranslation } from '../../../lib/i18n';

const NONE = Object.freeze([]);

function SkillShareDialog({ skill, capabilities, orgName, onSave, onClose }) {
  const { t } = useTranslation('library');
  const teamsState = useMindsHubTeams(true);
  const teams = teamsState.teams || NONE;
  const audienceLocked = !canChangeSkillAudience(skill);
  // What the last save left, until the skill comes back from the list with it.
  const access = skillAccess(skill);
  const accessKey = JSON.stringify(access);
  const [saved, setSaved] = useState(null);
  if (saved && saved.from !== accessKey) setSaved(null);
  const shownAccess = saved?.access ?? access;
  const value = shareStateFromSkill(shownAccess, { teams });
  // Roles go only to whoever may change them: the server lists them to the
  // owner or an admin alone.
  const rolesOn = !audienceLocked;
  const [error, setError] = useState('');

  const save = async (next) => {
    setError('');
    const nextAccess = skillAccessFromShareState(next, { rolesOn });
    try {
      await onSave(audienceLocked ? skillAlwaysOnRequest(nextAccess.alwaysOn) : skillAccessPayload(nextAccess));
      setSaved({ from: accessKey, access: nextAccess });
      return true;
    } catch (err) {
      setError(err?.message || t('share.changeFailed'));
      return false;
    }
  };

  const lock = audienceLocked
    ? skillAlwaysOnLock(skill, capabilities).reason
    : alwaysOnLockReason(skillAccessFromShareState(value), { capabilities, canEdit: canEditSkill(skill) });
  const alwaysOnOffered = canBeAlwaysOn(skillAccessFromShareState(value));
  const settings = alwaysOnOffered && (
    <div className="flex flex-col gap-2" data-testid="share-settings">
      <AlwaysOnRow
        checked={value.alwaysOn}
        onCheckedChange={(on) => { void save({ ...value, alwaysOn: on }); }}
        lockReason={lock}
      />
      {error && <Alert variant="danger">{error}</Alert>}
    </div>
  );

  return (
    <ShareDialog
      onClose={onClose}
      title={skill?.label || ''}
      kind={SHARED_KIND.SKILL}
      status={LOAD_STATUS.READY}
      value={value}
      onSave={save}
      error={error}
      settings={settings}
      fields={{
        readOnly: audienceLocked,
        rolesOn: rolesOn || Object.keys(value.roles).length > 0,
        owner: skill?.owner?.isOwner ? { you: true } : { userId: skill?.owner?.id || null },
        orgName,
        teamsState,
        generalOptions: [GENERAL_ACCESS.RESTRICTED, GENERAL_ACCESS.ORG],
        orgLockReason: orgShareLockReason(capabilities, SHARED_KIND.SKILL),
        orgRoleFixed: orgSkillRole(),
      }}
    />
  );
}

/**
 * A skill's Share control: `trigger` (a button) opens the dialog, with
 * `tooltip` on hover.
 *
 * @param {{
 *   skill: object,
 *   capabilities: import('../../lib/sharingContract').SharingCapabilities,
 *   orgName?: string | null,
 *   onSave: (access: object) => Promise<void>,
 *   trigger: import('react').ReactElement,
 *   tooltip?: string | null,
 * }} props
 */
export function SkillShareButton({ skill, capabilities, orgName = null, onSave, trigger, tooltip = null }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip content={open ? null : tooltip}>
        {cloneElement(trigger, { onClick: () => setOpen(true), 'aria-haspopup': 'dialog' })}
      </Tooltip>
      {open && (
        <SkillShareDialog skill={skill} capabilities={capabilities} orgName={orgName} onSave={onSave} onClose={() => setOpen(false)} />
      )}
    </>
  );
}

/**
 * Who can use a skill, in the Add a Skill / Edit Skill dialog: the same
 * fields as its Share dialog, and "always on" where it applies, held as the
 * dialog's draft (orgSharing's skillAccess shape) until its Save.
 *
 * @param {{
 *   value: ReturnType<typeof skillAccess>,
 *   onChange: (next: ReturnType<typeof skillAccess>) => void,
 *   capabilities: import('../../lib/sharingContract').SharingCapabilities | null,
 *   orgName?: string | null,
 *   canEdit: boolean,
 *   owner?: object | null,
 * }} props
 */
export function SkillAudienceEditor({ value: access, onChange, capabilities, orgName = null, canEdit, owner = null }) {
  const teamsState = useMindsHubTeams(true);
  const state = shareStateFromSkill(access, { teams: teamsState.teams || NONE });
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <ShareFields
        kind={SHARED_KIND.SKILL}
        value={state}
        onChange={(next) => onChange(skillAccessFromShareState(next, { rolesOn: true }))}
        rolesOn
        owner={owner?.isOwner === false ? { userId: owner.id || null } : { you: true }}
        orgName={orgName}
        teamsState={teamsState}
        generalOptions={[GENERAL_ACCESS.RESTRICTED, GENERAL_ACCESS.ORG]}
        orgLockReason={orgShareLockReason(capabilities, SHARED_KIND.SKILL)}
        orgRoleFixed={orgSkillRole()}
      />
      {canBeAlwaysOn(access) && (
        <AlwaysOnRow
          checked={access.alwaysOn}
          onCheckedChange={(on) => onChange({ ...access, alwaysOn: on })}
          lockReason={alwaysOnLockReason(access, { capabilities, canEdit })}
        />
      )}
    </div>
  );
}

export default SkillShareButton;
