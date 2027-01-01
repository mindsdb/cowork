import { useState } from 'react';
import LipFrame from '../components/LipFrame';
import { endsSentence } from '../lib/endsSentence';
import type { ComposerNotice } from './composerNotices';
import { useTranslation } from '../../lib/i18n';


/**
 * One status line that peeks out from behind the composer. It stays within
 * two lines; technical detail opens on request instead of growing the strip.
 */
export function ComposerLip({ notice, more = 0, onShowMore = () => {}, onChooseModel, onAddCredits, onViewBudgets = () => {}, onUpgrade = () => {}, onTurnOnBalanceUse = () => {}, onViewUsage, onShowDecision = () => {}, onReopen, onAllowWrites = () => {}, onDismiss }: {
  notice: ComposerNotice;
  more?: number;
  onShowMore?: () => void;
  onChooseModel: () => void;
  onAddCredits: (billingTrigger: string) => void;
  onViewBudgets?: () => void;
  onUpgrade?: (tier: 'plus' | 'pro') => void;
  /** Billing's "Use my balance beyond my plan" setting. */
  onTurnOnBalanceUse?: () => void;
  /** Settings > Usage; without it a usage warning offers no View usage. */
  onViewUsage?: () => void;
  onShowDecision?: () => void;
  onReopen: () => void;
  onAllowWrites?: () => void;
  onDismiss: (key: string) => void;
}) {
  const { t } = useTranslation('code');
  const [detailOpen, setDetailOpen] = useState(false);
  const title = notice.title && notice.body && !endsSentence(notice.title) ? `${notice.title}.` : notice.title;
  const text = [title, notice.body].filter(Boolean).join(' ');
  // Two controls at most: the step that unblocks the next send, then one
  // more as a plain button, or a menu when there are several.
  const upgradeTier = notice.upgradeTier;
  const upgrade = upgradeTier ? { label: t('composerLip.upgrade', { tier: upgradeTier }), onClick: () => onUpgrade(upgradeTier) } : null;
  const balanceUse = notice.turnOnBalanceUse ? { label: t('composerLip.turnOnBalanceUse'), onClick: onTurnOnBalanceUse } : null;
  // Balance use off with an empty wallet: the setting leads and Add credits follows it.
  const fundsToo = notice.addCredits && balanceUse
    ? { label: t('composerLip.addCredits'), button: t('composerLip.addCredits'), onClick: () => onAddCredits(notice.fundsTrigger || notice.billingTrigger || 'unknown') }
    : null;
  const primary = notice.addCredits && !fundsToo ? { label: t('composerLip.addCredits'), onClick: () => onAddCredits(notice.billingTrigger || 'unknown') }
    : balanceUse ? balanceUse
    : upgrade ? upgrade
    : notice.viewBudgets ? { label: t('composerLip.viewBudgets'), onClick: onViewBudgets }
    : notice.showDecision ? { label: t('composerLip.showDecision'), onClick: onShowDecision }
    : notice.reopen ? { label: notice.reopening ? t('composerLip.reopening') : t('composerLip.reopen'), onClick: onReopen, disabled: notice.reopening }
    : notice.allowWrites ? { label: t('composerLip.allowWrites'), onClick: onAllowWrites, disabled: notice.actionDisabled }
      : notice.chooseModel ? { label: t('composerLip.chooseModel'), onClick: onChooseModel }
        : null;
  // A plan or balance-use offer is the visible second control, never buried in the menu.
  const upgradeSecondary = upgrade && primary !== upgrade ? upgrade
    : balanceUse && primary !== balanceUse ? balanceUse : null;
  const others = [
    ...(fundsToo ? [fundsToo] : []),
    ...(notice.viewUsage && onViewUsage ? [{ label: t('composerLip.viewUsage'), button: t('composerLip.viewUsage'), onClick: onViewUsage }] : []),
    ...((notice.addCredits || notice.viewBudgets || notice.turnOnBalanceUse) && notice.chooseModel ? [{ label: t('composerLip.chooseAnotherModel'), button: t('composerLip.chooseModel'), onClick: onChooseModel }] : []),
    ...(notice.detail ? [{ label: detailOpen ? t('composerLip.hideDetails') : t('composerLip.showDetails'), button: t('composerLip.details'), expanded: detailOpen, onClick: () => setDetailOpen((open) => !open) }] : []),
  ];
  // With no plan offer beside the setting, Add credits takes the visible second slot.
  const pinned = upgradeSecondary || fundsToo;
  const rest = upgradeSecondary ? others : others.filter((item) => item !== fundsToo);
  const secondary = pinned || (rest.length === 1 ? { ...rest[0], label: rest[0].button } : null);
  const overflow = pinned ? rest : rest.length > 1 ? rest : [];
  return (
    <LipFrame
      role="status"
      tone={notice.tone}
      icon={notice.icon}
      title={title}
      body={notice.body}
      clampedText={text}
      actions={{ primary, secondary, overflow }}
      detail={detailOpen && notice.detail}
      more={more}
      onShowMore={onShowMore}
      onDismiss={notice.dismissible ? () => onDismiss(notice.key) : undefined}
    />
  );
}
