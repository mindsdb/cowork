// `<ShareFields>`: who something is shared with, the way a Google Docs share
// dialog shows it (ENG-5283):
//
//   [ Add people, teams or emails                    ]
//    DF  David Fraser (you)                      Owner
//    DT  Design team                       Commenter ▾ 🗑
//    ✉   ana@partner.com · Invited            Viewer ▾ 🗑
//   ─────────────────────────────────────────────────
//    🏢  Anyone at MindsHub ▾  ⓘ            [Copy link]
//        Commenter ▾
//
// Controlled: `value` is a ShareState (lib/shareState) and `onChange(next,
// key)` gets the next one with the key of the row that changed it (a
// principal key, ADD_KEY or GENERAL_KEY), so a caller can show a failed save
// on that row. The Share dialog saves each change as it is made; the Add a
// Skill dialog keeps the state until its own Save.
//
// Roles show only with `rolesOn` (MindsHub mode): Desktop shares by email,
// without roles. `readOnly` shows the same rows with no controls, for
// everyone who may open the thing but not change who has access.

import { Fragment } from 'react';
import Ico from '../Icons';
import { Alert, Select, Spinner, Tooltip } from '../ui';
import RecipientField from '../RecipientField';
import { RecipientRow, useRecipientItems } from '../RecipientRows';
import { useAccountUser } from '../../hooks/useAccountUser';
import { useKnownPeople } from '../../hooks/useOrgSharing';
import { orgNameOrGeneric, unknownPerson } from '../../lib/orgSharing';
import { ORG_PRINCIPAL, SHARE_ROLE, emailPrincipal, teamPrincipal, userPrincipal } from '../../lib/sharingContract';
import {
  GENERAL_ACCESS,
  roleOf,
  withGeneral,
  withRecipients,
  withRole,
  withoutPrincipal,
} from '../../lib/shareState';
import { generalAccessLabel, roleLabel, roleOptions } from './shareLabels';
import { useTranslation } from '../../../lib/i18n';

/** The key of a change made from the add field, and from general access. */
export const ADD_KEY = 'add';
export const GENERAL_KEY = 'general';

const NONE = Object.freeze([]);
const ROW_LIST = 'm-0 flex min-w-0 list-none flex-col p-0';
const ICON_BUTTON = 'inline-grid shrink-0 place-items-center w-[28px] h-[28px] rounded-[6px] bg-transparent border-0 cursor-pointer text-ink-4 hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2';

/* What a row says while its save runs, or after it failed. */
function RowStatus({ rowKey, status }) {
  const { t } = useTranslation('artifacts');
  if (status?.busyKey === rowKey) {
    return <span role="status" aria-label={t('publish.saving')} className="inline-flex shrink-0 text-ink-3"><Spinner /></span>;
  }
  return null;
}

function RowError({ rowKey, status }) {
  const { t } = useTranslation('artifacts');
  const failed = status?.failed;
  if (!failed || failed.key !== rowKey || !status.error) return null;
  return (
    <Alert variant="danger" className="mx-2 mb-1" data-testid={`share-row-error-${rowKey}`}>
      <span>{status.error}</span>
      {failed.onRetry && (
        <>
          {' '}
          <button
            type="button"
            onClick={failed.onRetry}
            className="bg-transparent border-0 cursor-pointer p-0 font-body text-[inherit] font-semibold text-accent"
          >{t('publish.tryAgain')}</button>
        </>
      )}
    </Alert>
  );
}

/* A row's role: a picker, or its name where it can't change. */
function RoleControl({ kind, role, name, editable, onChange, disabled }) {
  const { t } = useTranslation('artifacts');
  if (!editable) {
    return <span className="shrink-0 font-body text-[12.5px] text-ink-3" data-testid="share-role">{roleLabel(kind, role)}</span>;
  }
  return (
    <Select
      variant="quiet"
      size="sm"
      value={role}
      onValueChange={onChange}
      options={roleOptions(kind)}
      ariaLabel={t('shareDialog.roleFor', { name })}
      disabled={disabled}
      className="shrink-0"
    />
  );
}

/* A row's trash. With `lockReason` it can't remove (the save would be
   refused) and says why on hover and focus: aria-disabled rather than
   disabled, so the hint still reaches it, as ProjectNotShareable does. */
function RemoveButton({ name, onClick, disabled, lockReason = null }) {
  const { t } = useTranslation('library');
  return (
    <Tooltip content={lockReason || t('recipients.removeTooltip')}>
      <button
        type="button"
        aria-label={t('recipients.remove', { name })}
        aria-disabled={lockReason ? 'true' : undefined}
        onClick={lockReason ? (e) => e.preventDefault() : onClick}
        disabled={disabled}
        className={`${ICON_BUTTON}${lockReason ? ' cursor-default opacity-50' : ''}`}
      >{Ico.trash(14)}</button>
    </Tooltip>
  );
}

/* The owner's row: their name, "(you)" when it is the caller, and Owner. */
function OwnerRow({ owner, kind, accountUser }) {
  const { t } = useTranslation('artifacts');
  const { people } = useKnownPeople(!owner.you && owner.userId ? [owner.userId] : NONE);
  const person = owner.you ? { name: accountUser?.name || null, email: accountUser?.email || null } : people[0] || null;
  const known = person?.name || person?.email;
  if (!owner.you && !owner.userId && !owner.name) return null;
  const name = owner.name || known || unknownPerson();
  const item = {
    key: 'owner',
    kind: 'person',
    primary: owner.you ? t('shareDialog.you', { name }) : name,
    secondary: person?.name && person?.email ? person.email : null,
    person: person || {},
    muted: !owner.name && !known,
  };
  return (
    <RecipientRow
      item={item}
      trailing={<span className="shrink-0 font-body text-[12.5px] text-ink-3" data-testid="share-role">{roleLabel(kind, SHARE_ROLE.OWNER)}</span>}
    />
  );
}

/* The general access row: who beyond the people listed, with the role
   everyone gets, and Copy link beside it. */
function GeneralAccessRow({
  kind, state, readOnly, rolesOn, orgName, options, orgLockReason, restrictedLock, orgRoleFixed, onChange, status,
}) {
  const { t } = useTranslation('artifacts');
  const orgRole = roleOf(state, ORG_PRINCIPAL, kind);
  const label = generalAccessLabel(state.general, { kind, orgName, role: orgRoleFixed ? SHARE_ROLE.VIEWER : orgRole });
  const offered = options.includes(state.general) ? options : [...options, state.general];
  // Restricted with nobody on it, where the deployment refuses that.
  const nobodyListed = state.teamIds.length + state.userIds.length + state.emails.length === 0;
  const lockOf = (general) => {
    if (general === state.general) return null;
    if (general === GENERAL_ACCESS.ORG) return orgLockReason;
    if (general === GENERAL_ACCESS.RESTRICTED && nobodyListed) return restrictedLock;
    return null;
  };
  const choices = offered.map((general) => ({
    value: general,
    label: generalAccessLabel(general, { kind, orgName }).title,
    ...(lockOf(general) ? { disabled: true, title: lockOf(general) } : {}),
  }));
  const busy = status?.busyKey != null;
  let role = null;
  if (state.general === GENERAL_ACCESS.ORG && rolesOn) {
    role = orgRoleFixed ? (
      <span className="flex items-center gap-1">
        <span className="font-body text-[12.5px] text-ink-3" data-testid="share-org-role">{orgRoleFixed.label}</span>
        <Tooltip content={orgRoleFixed.hint}>
          <button type="button" aria-label={orgRoleFixed.hint} className={ICON_BUTTON}>{Ico.info(12)}</button>
        </Tooltip>
      </span>
    ) : (
      <RoleControl
        kind={kind}
        role={orgRole}
        name={label.title}
        editable={!readOnly}
        disabled={busy}
        onChange={(next) => onChange(withRole(state, ORG_PRINCIPAL, next), GENERAL_KEY)}
      />
    );
  } else if (state.general === GENERAL_ACCESS.LINK) {
    // Anyone with the link only ever views.
    role = <span className="font-body text-[12.5px] text-ink-3" data-testid="share-link-role">{roleLabel('artifact', SHARE_ROLE.VIEWER)}</span>;
  }
  // As Google Docs lays it out: who can open it, with a line saying what that
  // means under it, and what they may do on the right of the row.
  return (
    <div className="flex min-w-0 flex-col" data-testid="share-general-access">
      <div className="flex min-w-0 items-center gap-2.5 py-[6px] px-2">
        <span aria-hidden="true" className="inline-grid shrink-0 place-items-center w-[28px] h-[28px] rounded-full border border-solid border-line bg-surface-2 text-ink-3">{label.icon(14)}</span>
        <div className="flex min-w-0 flex-1 flex-col items-start">
          {readOnly ? (
            <span className="truncate font-body text-[13px] font-medium text-ink">{label.title}</span>
          ) : (
            // The quiet Select pads its label; pulled back so it lines up
            // with the line under it.
            <span className="-ml-[10px] max-w-full">
            <Select
              variant="quiet"
              size="sm"
              value={state.general}
              options={choices}
              onValueChange={(next) => { if (next !== state.general) onChange(withGeneral(state, next, kind), GENERAL_KEY); }}
              ariaLabel={t('shareDialog.generalAccess')}
              disabled={busy || state.website}
            />
            </span>
          )}
          <span className="font-body text-[12px] leading-[16px] text-ink-3" data-testid="share-general-info">{label.info}</span>
        </div>
        <span className="flex shrink-0 items-center gap-1">
          <RowStatus rowKey={GENERAL_KEY} status={status} />
          {role}
        </span>
      </div>
      <RowError rowKey={GENERAL_KEY} status={status} />
    </div>
  );
}

/**
 * @param {{
 *   kind: string,
 *   value: object,
 *   onChange: (next: object, key: string) => void,
 *   readOnly?: boolean,
 *   rolesOn?: boolean,
 *   owner?: { userId?: string | null, name?: string | null, you?: boolean } | null,
 *   yourRole?: string | null,
 *   orgName?: string | null,
 *   teamsState?: object | null,
 *   emailsOnly?: boolean,
 *   allowExternal?: boolean,
 *   generalOptions: string[],
 *   orgLockReason?: string | null,
 *   restrictedLockReason?: string | null,
 *   orgRoleFixed?: { label: string, hint: string } | null,
 *   listWithheld?: boolean,
 *   status?: { busyKey: string | null, failed: { key: string, onRetry?: () => void } | null, error: string } | null,
 *   addLabel?: string,
 * }} props
 */
export function ShareFields({
  kind, value, onChange, readOnly = false, rolesOn = false, owner = null, yourRole = null,
  orgName = null, teamsState = null, emailsOnly = false, allowExternal = false,
  generalOptions, orgLockReason = null, restrictedLockReason = null, orgRoleFixed = null, listWithheld = false, status = null,
  addLabel,
}) {
  const { t } = useTranslation('artifacts');
  const state = value;
  const accountUser = useAccountUser();
  const ownEmail = (accountUser?.email || '').toLowerCase();
  const items = useRecipientItems(
    { teamIds: state.teamIds, userIds: emailsOnly ? NONE : state.userIds, emails: state.emails },
    { teamsState, orgName, emailsOnly },
  );
  const busy = status?.busyKey != null;
  const link = state.general === GENERAL_ACCESS.LINK;
  // Restricted to its last row, where the deployment refuses a share with
  // nobody on it: that row stays.
  const lastRowLock = restrictedLockReason && state.general === GENERAL_ACCESS.RESTRICTED
    && state.teamIds.length + state.userIds.length + state.emails.length === 1 ? restrictedLockReason : null;
  // A link reaches anyone: there is nobody to add one by one.
  const canAdd = !readOnly && !link;

  const keyOf = (item) => {
    const id = item.key.slice(2);
    if (item.key.startsWith('t:')) return teamPrincipal(id);
    if (item.key.startsWith('u:')) return userPrincipal(id);
    return emailPrincipal(id);
  };
  const rows = items.map((item) => {
    const key = keyOf(item);
    const you = item.kind === 'person' && ownEmail && item.person?.email?.toLowerCase() === ownEmail;
    const shown = {
      ...item,
      primary: you ? t('shareDialog.you', { name: item.primary }) : item.primary,
      // Someone outside the org is invited by email.
      secondary: item.kind === 'outside' ? t('shareDialog.invited') : item.secondary,
    };
    const role = roleOf(state, key, kind);
    const failed = status?.failed?.key === key && status.error;
    return (
      <Fragment key={item.key}>
          <RecipientRow
            item={shown}
            trailing={(
              <span className="flex shrink-0 items-center gap-1">
                <RowStatus rowKey={key} status={status} />
                {rolesOn && (
                  <RoleControl
                    kind={kind}
                    role={role}
                    name={item.primary}
                    editable={!readOnly}
                    disabled={busy}
                    onChange={(next) => onChange(withRole(state, key, next), key)}
                  />
                )}
                {!readOnly && (
                  <RemoveButton name={item.primary} disabled={busy} lockReason={lastRowLock} onClick={() => onChange(withoutPrincipal(state, key), key)} />
                )}
              </span>
            )}
          />
          {failed && <li className="list-none"><RowError rowKey={key} status={status} /></li>}
      </Fragment>
    );
  });

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {canAdd && (
        <div className="flex min-w-0 flex-col">
          <RecipientField
            value={{ teamIds: state.teamIds, userIds: state.userIds, emails: state.emails }}
            onChange={(next) => onChange(withRecipients(state, next, kind), ADD_KEY)}
            allowExternal={allowExternal}
            emailsOnly={emailsOnly}
            orgName={orgName}
            teamsState={teamsState}
            label={addLabel}
            showList={false}
          />
          <RowStatus rowKey={ADD_KEY} status={status} />
          <RowError rowKey={ADD_KEY} status={status} />
        </div>
      )}
      <section aria-label={t('shareDialog.peopleWithAccess')} className="flex min-w-0 flex-col">
        <h3 className="m-0 mb-1 px-2 font-body text-[12px] font-semibold text-ink-3">{t('shareDialog.peopleWithAccess')}</h3>
        <ul className={ROW_LIST} data-testid="share-people">
          {owner && <OwnerRow owner={owner} kind={kind} accountUser={accountUser} />}
          {yourRole && !owner?.you && (
            <RecipientRow
              item={{ key: 'you', kind: 'person', primary: t('shareDialog.you', { name: accountUser?.name || accountUser?.email || unknownPerson() }), secondary: null, person: accountUser || {} }}
              trailing={rolesOn ? <span className="shrink-0 font-body text-[12.5px] text-ink-3" data-testid="share-your-role">{roleLabel(kind, yourRole)}</span> : null}
            />
          )}
          {rows}
        </ul>
        {listWithheld && (
          <p className="m-0 mt-1 px-2 font-body text-[12px] text-ink-3" role="note">{t('publish.sharedWith.listWithheld')}</p>
        )}
        {link && !readOnly && (
          <p className="m-0 mt-1 px-2 font-body text-[12px] text-ink-3" role="note">
            {t('shareDialog.linkPeopleNote', { org: orgNameOrGeneric(orgName) })}
          </p>
        )}
      </section>
      <div className="border-t border-b-0 border-x-0 border-solid border-line pt-3">
        <h3 className="m-0 mb-1 px-2 font-body text-[12px] font-semibold text-ink-3">{t('shareDialog.generalAccess')}</h3>
        <GeneralAccessRow
          kind={kind}
          state={state}
          readOnly={readOnly}
          rolesOn={rolesOn}
          orgName={orgName}
          options={generalOptions}
          orgLockReason={orgLockReason}
          restrictedLock={restrictedLockReason}
          orgRoleFixed={orgRoleFixed}
          onChange={onChange}
          status={status}
        />
      </div>
    </div>
  );
}

export default ShareFields;
