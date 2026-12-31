import { useState } from 'react';
import Button from '../components/ui/Button';
import UsageCallout, { type CalloutAction } from '../components/UsageCallout';
import { useUsageActionLinks } from '../hooks/useUsageActionLinks';
import { useHubUsageContext } from '../lib/hubUsageContext';
import type { ComposerNotice } from './composerNotices';
import { useTranslation } from '../../lib/i18n';
import './task-control.css';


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


type Link = CalloutAction;

/**
 * The notice above Code's composer, drawn as chat's usage bar: full copy and
 * every action as a link. A usage warning offers chat's own actions.
 */
export function ComposerLip({ notice, more = 0, onShowMore = () => {}, onChooseModel, onAddCredits, onViewBudgets = () => {}, onTurnOnBalanceUse = () => {}, onViewUsage, onReopen, onAllowWrites = () => {}, onDismiss }: {
  notice: ComposerNotice;
  more?: number;
  onShowMore?: () => void;
  onChooseModel: () => void;
  onAddCredits: (billingTrigger: string) => void;
  onViewBudgets?: () => void;
  /** Billing's "Use my balance beyond my plan" setting. */
  onTurnOnBalanceUse?: () => void;
  /** Settings > Usage; without it View usage opens the console. */
  onViewUsage?: () => void;
  onReopen: () => void;
  onAllowWrites?: () => void;
  onDismiss: (key: string) => void;
}) {
  const { t } = useTranslation('code');
  const [detailOpen, setDetailOpen] = useState(false);
  const hubUsage = useHubUsageContext();
  const usageLinks = useUsageActionLinks({
    isBillingOwner: !!hubUsage?.usage?.isBillingOwner,
    surface: 'code',
    placement: 'code_composer',
    onViewUsage: onViewUsage ?? null,
  });
  // The step that unblocks the next send leads; a billing setting comes before the funds it unlocks.
  function noticeLinks(): Link[] {
    const billing = notice.addCredits || notice.viewBudgets || notice.turnOnBalanceUse;
    const all: Array<Link | false | '' | undefined> = [
      notice.turnOnBalanceUse && { key: 'turnOnBalanceUse', label: t('composerLip.turnOnBalanceUse'), onClick: onTurnOnBalanceUse },
      notice.addCredits && {
        key: 'addCredits',
        label: t('composerLip.addCredits'),
        onClick: () => onAddCredits((notice.turnOnBalanceUse && notice.fundsTrigger) || notice.billingTrigger || 'unknown'),
      },
      notice.viewBudgets && { key: 'viewBudgets', label: t('composerLip.viewBudgets'), onClick: onViewBudgets },
      notice.reopen && { key: 'reopen', label: notice.reopening ? t('composerLip.reopening') : t('composerLip.reopen'), onClick: onReopen, disabled: notice.reopening },
      notice.allowWrites && { key: 'allowWrites', label: t('composerLip.allowWrites'), onClick: onAllowWrites, disabled: notice.actionDisabled },
      notice.chooseModel && { key: 'chooseModel', label: billing ? t('composerLip.chooseAnotherModel') : t('composerLip.chooseModel'), onClick: onChooseModel },
      notice.detail && { key: 'detail', label: detailOpen ? t('composerLip.hideDetails') : t('composerLip.showDetails'), expanded: detailOpen, onClick: () => setDetailOpen((open) => !open) },
    ];
    return all.filter((link): link is Link => !!link);
  }

  const links: Link[] = notice.usageActions ? usageLinks(notice.usageActions) : noticeLinks();

  return (
    <UsageCallout
      className={`code-composer-lip is-${notice.tone}`}
      role="status"
      tone={notice.tone}
      title={notice.title}
      body={notice.body}
      actions={links}
      extra={more > 0 ? <MoreNotices count={more} onShow={onShowMore} /> : null}
      onDismiss={notice.dismissible ? () => onDismiss(notice.key) : null}
      dismissLabel={t('composerLip.dismiss')}
    >
      {detailOpen && notice.detail && <p className="code-composer-lip__detail">{notice.detail}</p>}
    </UsageCallout>
  );
}
