// LipFrame and QueueFrame — what the composer lip draws, in chat and Code Mode.
// The lip is for what stays true until someone resolves it: no funds, a model
// that can't run, a wait, queued messages. A step in the conversation is a
// card in the transcript instead (DecisionCard).

import type { HTMLAttributes, ReactNode } from 'react';
import { ArrowUpLeft, Clock, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { Icon } from './ui/Icon';
import Button from './ui/Button';
import ActionBar, { type ActionBarProps } from './ui/ActionBar';
import { cn } from '../lib/cn';
import NoticeText from './NoticeText';
import { useTranslation } from '../../lib/i18n';
import './composer-lip.css';

const ICONS = { clock: Clock, warning: TriangleAlert, refresh: RefreshCw } as const;

export type LipTone = 'neutral' | 'warning' | 'danger';

/** Steps to the next notice waiting behind the lip. */
function MoreNotices({ count, onShow }: { count: number; onShow?: () => void }) {
  const { t } = useTranslation('code');
  if (count < 1) return null;
  return (
    <Button size="xs" variant="subtle" aria-label={t('composerLip.showMore', { count })} onClick={onShow}>
      +{count}
    </Button>
  );
}

interface More {
  more?: number;
  onShowMore?: () => void;
}

export interface LipFrameProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'>, More {
  tone?: LipTone;
  icon?: keyof typeof ICONS;
  title?: string;
  body?: ReactNode;
  /** The whole text on hover; clamps the line to two. */
  clampedText?: string;
  actions?: ActionBarProps | null;
  detail?: ReactNode;
  onDismiss?: () => void;
}

export default function LipFrame({
  tone = 'neutral', icon = 'warning', title, body, clampedText, actions, detail, more = 0, onShowMore, onDismiss, className, ...rest
}: LipFrameProps) {
  const { t } = useTranslation('code');
  return (
    <div className={cn('composer-lip', `is-${tone}`, className)} {...rest}>
      <div className="composer-lip__row">
        <span className="composer-lip__icon" aria-hidden="true"><Icon of={ICONS[icon]} size={12} /></span>
        <p className={cn('composer-lip__text', clampedText && 'is-clamped')} title={clampedText}>
          <NoticeText title={title}>{body}</NoticeText>
        </p>
        <div className="composer-lip__actions">
          {actions && <ActionBar size="xs" emphasis="text" menuSide="top" {...actions} />}
          <MoreNotices count={more} onShow={onShowMore} />
          {onDismiss && (
            <Button icon size="xs" variant="subtle" aria-label={t('composerLip.dismiss')} onClick={onDismiss}><Icon of={X} size={12} /></Button>
          )}
        </div>
      </div>
      {detail && <p className="composer-lip__detail">{detail}</p>}
    </div>
  );
}

/** Messages waiting for the running turn, one QueueItem each. */
export function QueueFrame({ label, more = 0, onShowMore, children }: More & { label: string; children: ReactNode }) {
  return (
    <div className="prompt-queue" role="group" aria-label={label}>
      <div className="prompt-queue__items">{children}</div>
      {more > 0 && <span className="prompt-queue__more"><MoreNotices count={more} onShow={onShowMore} /></span>}
    </div>
  );
}

export function QueueItem({ text, note, actions, ...rest }: HTMLAttributes<HTMLDivElement> & {
  text: ReactNode; note?: ReactNode; actions: ReactNode;
}) {
  return (
    <div className="prompt-queue__item" {...rest}>
      <span className="prompt-queue__icon" aria-hidden="true"><Icon of={ArrowUpLeft} size={12} /></span>
      <div className="prompt-queue__text">{text}</div>
      {note && <small>{note}</small>}
      <div className="prompt-queue__actions">{actions}</div>
    </div>
  );
}
