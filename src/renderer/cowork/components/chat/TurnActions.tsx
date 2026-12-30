import { useEffect, useRef, useState, type ReactNode } from 'react';

import Ico from '../Icons';
import Button, { type ButtonProps } from '../ui/Button';
import Tooltip from '../ui/Tooltip';
import { copyText } from '../../lib/clipboard';
import { useTranslation } from '../../../lib/i18n';

const ICON_SZ = 14;

/** One action in the row: the design system's quiet icon button. */
export function TurnActionButton(props: Omit<ButtonProps, 'variant' | 'size' | 'icon'>) {
  return <Button {...props} icon size="xs" variant="subtle" />;
}

/**
 * The action row under a chat turn, shared by Cowork chat and Code Mode:
 * Edit (user turns), Copy, and Delete. Edit and Delete appear only when their
 * handler is given; Copy only when there is text to copy. `children` are extra
 * actions for the same row, so they hide and reveal with the rest.
 *
 * Hidden at rest and revealed on hover of the parent `.user-turn` /
 * `.answer-turn`; `isLast` keeps the most recent exchange's row visible.
 * Styles live with the turn rules in globals.css (`.turn-actions`).
 */
export function TurnActions({
  text = '',
  copyLabel: copyLabelProp,
  onEdit,
  onDelete,
  isLast = false,
  align = 'left',
  children,
}: {
  text?: string;
  copyLabel?: string;
  onEdit?: (() => void) | null;
  onDelete?: (() => void) | null;
  isLast?: boolean;
  align?: 'left' | 'right';
  children?: ReactNode;
}) {
  const { t } = useTranslation('chat');
  const copyLabel = copyLabelProp ?? t('turnActions.copy');
  const [status, setStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  // The live region exists once the reader has copied from this turn, so a
  // transcript of idle turns doesn't carry one status region per message.
  const [announced, setAnnounced] = useState(false);
  // A streamed update, a different turn, or a newer click invalidates the
  // result of a copy still in flight.
  const attempt = useRef(0);
  const [shownText, setShownText] = useState(text);
  if (shownText !== text) {
    setShownText(text);
    setStatus('idle');
  }
  useEffect(() => () => { attempt.current += 1; }, [text]);
  useEffect(() => {
    if (status !== 'copied') return undefined;
    const timer = window.setTimeout(() => setStatus('idle'), 1600);
    return () => window.clearTimeout(timer);
  }, [status]);

  const onCopy = async () => {
    const current = ++attempt.current;
    setAnnounced(true);
    setStatus('copying');
    const ok = await copyText(text);
    if (current === attempt.current) setStatus(ok ? 'copied' : 'failed');
  };
  const copied = status === 'copied';
  const canCopy = !!text.trim();

  return (
    <div className={`turn-actions${isLast ? ' is-last' : ''} ${align === 'right' ? 'justify-end' : 'justify-start'}`}>
      {onEdit && (
        <Tooltip content={t('turnActions.editTooltip')}>
          <TurnActionButton onClick={onEdit} aria-label={t('turnActions.editAriaLabel')}>
            {Ico.edit(ICON_SZ)}
          </TurnActionButton>
        </Tooltip>
      )}
      {canCopy && (
        <Tooltip content={copied ? t('turnActions.copied') : copyLabel}>
          <TurnActionButton
            aria-label={copyLabel}
            disabled={status === 'copying'}
            onClick={() => void onCopy()}
          >
            {copied ? Ico.check(ICON_SZ) : Ico.copy(ICON_SZ)}
          </TurnActionButton>
        </Tooltip>
      )}
      {onDelete && (
        <Tooltip content={t('turnActions.delete')}>
          <TurnActionButton aria-label={t('turnActions.delete')} onClick={onDelete}>
            {Ico.trash(ICON_SZ)}
          </TurnActionButton>
        </Tooltip>
      )}
      {children}
      {canCopy && announced && (
        <span role="status" className={status === 'failed' ? 'turn-actions__error' : 'sr-only'}>
          {copied ? t('turnActions.copied') : status === 'failed' ? t('turnActions.copyFailed') : ''}
        </span>
      )}
    </div>
  );
}
