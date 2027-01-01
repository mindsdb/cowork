import { useState } from 'react';
import UsageCallout, { type CalloutAction } from '../components/UsageCallout';
import { useUsageActionLinks } from '../hooks/useUsageActionLinks';
import { useHubUsageContext } from '../lib/hubUsageContext';
import type { ComposerNotice } from './composerNotices';
import { useTranslation } from '../../lib/i18n';
import './task-control.css';


/**
 * The notices waiting behind the one shown, as card edges peeking out above
 * it, nearest last. Choosing an edge brings that notice to the front.
 */
export function NoticeStack({ behind, onShow }: { behind: ComposerNotice[]; onShow: (key: string) => void }) {
  const { t } = useTranslation('code');
  const edges = behind.slice(0, 2).reverse();
  return (
    <>
      {edges.map((notice, i) => {
        const label = notice.title || notice.body || (notice.queue ? t('promptQueue.ariaLabel') : '');
        return (
          <button
            key={notice.key}
            type="button"
            className={`code-notice-edge is-${notice.tone} is-depth-${edges.length - i}`}
            aria-label={t('composerLip.showNotice', { title: label })}
            title={label}
            onClick={() => onShow(notice.key)}
          />
        );
      })}
    </>
  );
}


type Link = CalloutAction;

/**
 * The notice above Code's composer, drawn as chat's usage bar: full copy and
 * every action as a link. A usage warning offers chat's own actions.
 */
export function ComposerLip({ notice, onChooseModel, onAddCredits, onViewBudgets = () => {}, onTurnOnBalanceUse = () => {}, onViewUsage, onReopen, onAllowWrites = () => {}, onDismiss }: {
  notice: ComposerNotice;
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
      onDismiss={notice.dismissible ? () => onDismiss(notice.key) : null}
      dismissLabel={t('composerLip.dismiss')}
    >
      {detailOpen && notice.detail && <p className="code-composer-lip__detail">{notice.detail}</p>}
    </UsageCallout>
  );
}
