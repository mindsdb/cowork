import { useState } from 'react';
import Ico from '../components/Icons';
import Button from '../components/ui/Button';
import { ActionBar } from '../components/ui/ActionBar';
import type { ComposerNotice } from './composerNotices';
import { useTranslation } from '../../lib/i18n';
import './task-control.css';


const ICONS = {
  clock: () => Ico.clock(12),
  warning: () => Ico.warning(12),
  refresh: () => Ico.refresh(12),
} as const;


/** Steps to the next notice waiting behind the lip. */
export function MoreNotices({ count, onShow }: { count: number; onShow: () => void }) {
  const { t } = useTranslation('code');
  if (count < 1) return null;
  return (
    <Button size="xs" variant="subtle" aria-label={t('composerLip.showMore', { count })} onClick={onShow}>
      +{count}
    </Button>
  );
}


/**
 * One status line that peeks out from behind the composer. It stays within
 * two lines; technical detail opens on request instead of growing the strip.
 */
export function ComposerLip({ notice, more = 0, onShowMore = () => {}, onChooseModel, onAddCredits, onViewBudgets = () => {}, onUpgrade = () => {}, onViewUsage, onReopen, onAllowWrites = () => {}, onDismiss }: {
  notice: ComposerNotice;
  more?: number;
  onShowMore?: () => void;
  onChooseModel: () => void;
  onAddCredits: (billingTrigger: string) => void;
  onViewBudgets?: () => void;
  onUpgrade?: (tier: 'plus' | 'pro') => void;
  /** Settings > Usage; without it a usage warning offers no View usage. */
  onViewUsage?: () => void;
  onReopen: () => void;
  onAllowWrites?: () => void;
  onDismiss: (key: string) => void;
}) {
  const { t } = useTranslation('code');
  const [detailOpen, setDetailOpen] = useState(false);
  // A title runs into its body on one line, so it ends as a sentence.
  const title = notice.title && notice.body && !/[.!?…]$/.test(notice.title) ? `${notice.title}.` : notice.title;
  const text = [title, notice.body].filter(Boolean).join(' ');
  // Two controls at most: the step that unblocks the next send, then one
  // more as a plain button, or a menu when there are several.
  const upgradeTier = notice.upgradeTier;
  const upgrade = upgradeTier ? { label: t('composerLip.upgrade', { tier: upgradeTier }), onClick: () => onUpgrade(upgradeTier) } : null;
  const primary = notice.addCredits ? { label: t('composerLip.addCredits'), onClick: () => onAddCredits(notice.billingTrigger || 'unknown') }
    : upgrade ? upgrade
    : notice.viewBudgets ? { label: t('composerLip.viewBudgets'), onClick: onViewBudgets }
    : notice.reopen ? { label: notice.reopening ? t('composerLip.reopening') : t('composerLip.reopen'), onClick: onReopen, disabled: notice.reopening }
    : notice.allowWrites ? { label: t('composerLip.allowWrites'), onClick: onAllowWrites, disabled: notice.actionDisabled }
      : notice.chooseModel ? { label: t('composerLip.chooseModel'), onClick: onChooseModel }
        : null;
  // A plan the warning offers is the visible second control, never buried in the menu.
  const upgradeSecondary = upgrade && primary !== upgrade ? upgrade : null;
  const others = [
    ...(notice.viewUsage && onViewUsage ? [{ label: t('composerLip.viewUsage'), button: t('composerLip.viewUsage'), onClick: onViewUsage }] : []),
    ...((notice.addCredits || notice.viewBudgets) && notice.chooseModel ? [{ label: t('composerLip.chooseAnotherModel'), button: t('composerLip.chooseModel'), onClick: onChooseModel }] : []),
    ...(notice.detail ? [{ label: detailOpen ? t('composerLip.hideDetails') : t('composerLip.showDetails'), button: t('composerLip.details'), expanded: detailOpen, onClick: () => setDetailOpen((open) => !open) }] : []),
  ];
  const secondary = upgradeSecondary || (others.length === 1 ? { ...others[0], label: others[0].button } : null);
  const overflow = upgradeSecondary ? others : others.length > 1 ? others : [];
  return (
    <div className={`code-composer-lip is-${notice.tone}`} role="status">
      <div className="code-composer-lip__row">
        <span className="code-composer-lip__icon" aria-hidden="true">{ICONS[notice.icon]()}</span>
        <p className="code-composer-lip__text" title={text}>
          {title && <strong>{title} </strong>}{notice.body && <span>{notice.body}</span>}
        </p>
        <div className="code-composer-lip__actions">
          <ActionBar size="xs" primary={primary} secondary={secondary} overflow={overflow} menuSide="top" overflowLabel={t('composerLip.moreOptions')} />
          <MoreNotices count={more} onShow={onShowMore} />
          {notice.dismissible && (
            <Button icon size="xs" variant="subtle" aria-label={t('composerLip.dismiss')} onClick={() => onDismiss(notice.key)}>{Ico.close(12)}</Button>
          )}
        </div>
      </div>
      {detailOpen && notice.detail && <p className="code-composer-lip__detail">{notice.detail}</p>}
    </div>
  );
}
