// The Share / Shared button that opens the Share dialog, as the artifact
// viewer, a doc and a project's header draw it. "Shared" (with how it is
// shared, on hover) once someone else can open it, "Share" otherwise.

import { forwardRef } from 'react';
import { Button, Tooltip } from '../ui';
import { shareStateIcon } from '../ShareStateLabel';
import { useTranslation } from '../../../lib/i18n';

/**
 * @param {{
 *   shared: boolean,
 *   kind?: string,
 *   hint?: string | null,
 *   disabled?: boolean,
 *   disabledReason?: string,
 *   onClick: () => void,
 * }} props
 */
export const ShareTrigger = forwardRef(function ShareTrigger({
  shared, kind = 'specific', hint = null, disabled = false, disabledReason = '', onClick, ...rest
}, ref) {
  const { t } = useTranslation('artifacts');
  return (
    <Tooltip content={shared && !disabled ? hint : null}>
      <Button size="sm"
        ref={ref}
        onClick={onClick}
        disabled={disabled}
        title={disabled ? (disabledReason || undefined) : undefined}
        aria-haspopup="dialog"
        className="has-disabled-hint"
        data-share-state={kind}
        {...rest}
      >
        {shared && <span aria-hidden="true" className="inline-flex text-ink-3">{shareStateIcon(kind, 14)}</span>}
        {shared ? t('publish.shared') : t('publish.share')}
      </Button>
    </Tooltip>
  );
});

export default ShareTrigger;
