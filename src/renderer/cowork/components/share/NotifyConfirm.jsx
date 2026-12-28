// Asked in the Share dialog's footer when a change adds people one by one
// (not teams, everyone, or a link): whether to tell them by email. Either
// answer saves; Escape goes back without saving.

import { useEffect, useRef } from 'react';
import { Alert, Button, Spinner } from '../ui';
import { useRecipientItems } from '../RecipientRows';
import { useTranslation } from '../../../lib/i18n';

const NOTIFY_SHOWN = 3;

/* The people a save adds, by name: the first few, then how many more. */
function useAddedNames(added, { teamsState, orgName, emailsOnly }) {
  const items = useRecipientItems(
    { userIds: added.userIds, emails: added.emails },
    { teamsState, orgName, emailsOnly },
  );
  return {
    count: items.length,
    first: items.slice(0, NOTIFY_SHOWN).map((item) => item.primary).join(', '),
    more: Math.max(0, items.length - NOTIFY_SHOWN),
    all: items.map((item) => item.primary).join(', '),
  };
}

/**
 * @param {{
 *   added: { userIds: string[], emails: string[] },
 *   teamsState?: object | null,
 *   orgName?: string | null,
 *   emailsOnly?: boolean,
 *   busy: boolean,
 *   choice: boolean | null,
 *   onDecide: (notify: boolean) => void,
 *   onCancel: () => void,
 * }} props
 */
export function NotifyConfirm({ added, teamsState = null, orgName = null, emailsOnly = false, busy, choice, onDecide, onCancel }) {
  const { t } = useTranslation('artifacts');
  const names = useAddedNames(added, { teamsState, orgName, emailsOnly });
  const notifyRef = useRef(null);
  useEffect(() => { notifyRef.current?.focus(); }, []);
  // Escape on either answer goes back to the change, unsaved.
  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || busy) return;
    e.preventDefault();
    e.stopPropagation();
    onCancel();
  };
  return (
    <div
      role="group"
      aria-label={t('publish.notify.ariaLabel')}
      data-testid="notify-confirm"
      className="flex min-w-0 flex-1 flex-col gap-2"
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-body font-semibold text-sm text-ink">{t('publish.notify.question', { count: names.count })}</span>
        <span className="truncate font-body text-xs text-ink-3" title={names.all}>
          {names.first}{names.more > 0 && <span className="text-ink-4">{` ${t('comparison.more', { count: names.more })}`}</span>}
        </span>
      </div>
      <div className="flex justify-end gap-2">
        <Button onClick={() => onDecide(false)} onKeyDown={onKeyDown} disabled={busy}>
          {busy && choice === false && <Spinner style={{ color: 'currentColor' }} />}
          {busy && choice === false ? t('publish.saving') : t('publish.notify.dontNotify')}
        </Button>
        <Button ref={notifyRef} variant="primary" onClick={() => onDecide(true)} onKeyDown={onKeyDown} disabled={busy}>
          {busy && choice === true && <Spinner style={{ color: 'currentColor' }} />}
          {busy && choice === true ? t('publish.saving') : t('publish.notify.notify')}
        </Button>
      </div>
    </div>
  );
}

/** After a save that asked to email people: a warning when the email didn't
    go out (`emailed` false), with whom. */
export function NotifyResult({ added, emailed, teamsState = null, orgName = null, emailsOnly = false }) {
  const { t } = useTranslation('artifacts');
  const names = useAddedNames(added, { teamsState, orgName, emailsOnly });
  if (emailed !== false || names.count === 0) return null;
  return (
    <Alert variant="warning" data-testid="share-result">
      {t('publish.result.sharedNotEmailed', { names: names.first, more: names.more })}
    </Alert>
  );
}

export default NotifyConfirm;
