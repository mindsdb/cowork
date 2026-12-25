import { useEffect, useRef, useState } from 'react';
import { FilePen, Globe, Lock, Terminal } from 'lucide-react';
import DecisionCard from '../components/DecisionCard';
import { Icon } from '../components/ui/Icon';
import type { ApprovalDecision, PendingApproval } from './api';
import { compactPath } from './presentation';
import { useTranslation } from '../../lib/i18n';
import './task-control.css';


// Questions live in the `code` catalog under approval.kinds.<key>.
const KINDS: Record<string, { key: string; icon: typeof Lock }> = {
  command: { key: 'command', icon: Terminal },
  file_change: { key: 'fileChange', icon: FilePen },
  network_or_permission: { key: 'network', icon: Globe },
  site: { key: 'site', icon: Globe },
  elevated_action: { key: 'elevated', icon: Lock },
};


/**
 * Deny (Escape) and Allow once (Enter) answer this request. Always allow,
 * offered only when the engine sends the rule it would keep, sits in the menu
 * and asks once more: the card then names the commands it covers and what
 * that risks, and no shortcut confirms it. A site's rule is the site already
 * on the card, so allowing it for the task needs no second step.
 * The card shows what a click grants (`approval.grant`): the files a file
 * change writes and the folder it asks to write under, and the paths and
 * network an access request asks for, or a command asks to run with.
 */
export function ApprovalCard({
  approval,
  busy,
  onDecision,
}: {
  approval: PendingApproval;
  busy: boolean;
  onDecision: (decision: ApprovalDecision) => void;
}) {
  const { t } = useTranslation('code');
  const kind = KINDS[approval.kind];
  const bodyRef = useRef<HTMLDivElement>(null);
  // The approval whose Always allow is being confirmed: a new approval starts over.
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const decide = (decision: ApprovalDecision) => { if (!busy) onDecision(decision); };
  const grant = approval.grant;
  const files = grant?.files ?? [];
  const rule = approval.allow_session ? approval.session_rule : null;
  const isSite = approval.kind === 'site';
  const confirming = !!rule && !isSite && confirmingId === approval.id;
  // The menu that opened this step is gone, so focus returns to the card.
  useEffect(() => {
    if (confirming) bodyRef.current?.closest('section')?.focus({ preventScroll: true });
  }, [confirming]);
  const risk = isSite ? t('approval.site.note') : approval.risk;
  const question = confirming ? t('approval.alwaysAllowQuestion')
    : (kind && t(`approval.kinds.${kind.key}.question`)) || approval.title || t('approval.fallbackQuestion');
  return (
    <DecisionCard
      label={t('approval.label')}
      className="mt-5"
      takesFocus
      question={<h2 className="m-0 inline text-sm font-normal">{question}</h2>}
      aside={approval.cwd ? compactPath(approval.cwd) : undefined}
      onEscape={confirming ? () => setConfirmingId(null) : () => decide('deny')}
      onEnter={confirming ? undefined : () => decide('approve_once')}
      actions={confirming ? {
        secondary: { label: t('approval.back'), disabled: busy, shortcut: 'Escape', onClick: () => setConfirmingId(null) },
        primary: { label: t('approval.alwaysAllow'), disabled: busy, tone: 'danger', onClick: () => decide('approve_session') },
      } : {
        secondary: { label: t('approval.deny'), disabled: busy, shortcut: 'Escape', onClick: () => decide('deny') },
        primary: { label: t('approval.allowOnce'), disabled: busy, shortcut: 'Enter', onClick: () => decide('approve_once') },
        overflow: [!!rule && {
          label: isSite ? t('approval.site.allowForTask') : t('approval.alwaysAllowMenu'),
          disabled: busy,
          onClick: () => { if (isSite) decide('approve_session'); else setConfirmingId(approval.id); },
        }],
      }}
    >
      <div ref={bodyRef} className="code-approval">
        {approval.detail && (
          <div className="code-approval__request">
            <Icon of={kind?.icon || Lock} size={16} />
            <pre>{isSite && rule ? rule : approval.detail}</pre>
          </div>
        )}
        {files.length > 0 && (
          <div className="code-approval__grant">
            <p>{t('approval.grant.files')}</p>
            <ul>{files.map((file, index) => <li key={`${index}:${file.path}`}>{t(`approval.grant.change.${file.kind}`)} <code>{file.path}</code></li>)}</ul>
          </div>
        )}
        {grant?.write_root && <p className="code-approval__grant">{t('approval.grant.writeRoot')} <code>{grant.write_root}</code></p>}
        {grant && (grant.network || grant.paths.length > 0) && (
          <div className="code-approval__grant">
            <p>{t(approval.kind === 'command' ? 'approval.grant.command' : 'approval.grant.paths')}</p>
            <ul>
              {grant.network && <li>{t('approval.grant.network')}</li>}
              {grant.paths.map((path, index) => (
                <li key={`${index}:${path.access}:${path.path}`}>{t(`approval.grant.access.${path.access}`)} <code>{path.path}</code></li>
              ))}
            </ul>
          </div>
        )}
        {grant?.other && (
          <div className="code-approval__grant">
            <p>{t('approval.grant.other')}</p>
            <pre>{grant.other}</pre>
          </div>
        )}
        {confirming && (
          <div className="code-approval__rule">
            <p>{t('approval.alwaysAllowKeeps')} <code>{rule}</code></p>
            {approval.session_warning && <p className="text-danger">{t(`approval.warnings.${approval.session_warning}`)}</p>}
          </div>
        )}
        {risk && !confirming && <p className="code-approval__risk">{risk}</p>}
      </div>
    </DecisionCard>
  );
}
