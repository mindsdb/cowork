// The Share / Shared button that opens the Share dialog, as the artifact
// viewer, a doc and a project's header draw it. "Shared" (with how it is
// shared, on hover) once someone else can open it, "Share" otherwise.

import { forwardRef } from 'react';
import { Tooltip } from '../ui';
import { shareStateIcon } from '../ShareStateLabel';
import { useTranslation } from '../../../lib/i18n';

export const SHARE_TRIGGER_STYLE = Object.freeze({
  cursor: 'pointer',
  fontFamily: "'Inter', system-ui, sans-serif", fontWeight: 600, fontSize: 'var(--text-13)', lineHeight: 1,
  display: 'inline-flex', alignItems: 'center', gap: 'var(--space-1-5)', borderRadius: 'var(--r-8)',
  background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--line)', padding: '7px 10px',
});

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
      <button
        ref={ref}
        type="button"
        onClick={onClick}
        disabled={disabled}
        title={disabled ? (disabledReason || undefined) : undefined}
        aria-haspopup="dialog"
        style={{ ...SHARE_TRIGGER_STYLE, ...(disabled ? { cursor: 'not-allowed', opacity: 0.55 } : {}) }}
        data-share-state={kind}
        {...rest}
      >
        {shared && <span aria-hidden="true" className="inline-flex text-ink-3">{shareStateIcon(kind, 14)}</span>}
        {shared ? t('publish.shared') : t('publish.share')}
      </button>
    </Tooltip>
  );
});

export default ShareTrigger;
