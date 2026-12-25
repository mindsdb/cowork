import { FilePen, Globe, Lock, Terminal } from 'lucide-react';
import ApprovalFrame from '../components/ApprovalFrame';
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
 * A Code task's request. Always allow is offered only when the engine sends
 * the rule it would keep, and names the commands it covers and what that
 * risks first. A site's rule is the site already on the card, so allowing it
 * for the task needs no second step.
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
  const grant = approval.grant;
  const files = grant?.files ?? [];
  const rule = approval.allow_session ? approval.session_rule : null;
  const isSite = approval.kind === 'site';
  return (
    <ApprovalFrame
      id={approval.id}
      label={t('approval.label')}
      className="mt-5"
      shortcuts
      busy={busy}
      icon={kind?.icon || Lock}
      request={approval.detail && <pre className="code-approval__request">{isSite && rule ? rule : approval.detail}</pre>}
      question={(kind && t(`approval.kinds.${kind.key}.question`)) || approval.title || t('approval.fallbackQuestion')}
      where={approval.cwd ? compactPath(approval.cwd) : undefined}
      note={isSite ? t('approval.site.note') : approval.risk}
      onAllow={() => onDecision('approve_once')}
      onDeny={() => onDecision('deny')}
      standing={rule ? {
        label: isSite ? t('approval.site.allowForTask') : t('approval.alwaysAllowMenu'),
        onAllow: () => onDecision('approve_session'),
        confirm: isSite ? undefined : {
          question: t('approval.alwaysAllowQuestion'),
          detail: (
            <div className="code-approval__grant">
              <p>{t('approval.alwaysAllowKeeps')} <code>{rule}</code></p>
              {approval.session_warning && <p className="text-danger">{t(`approval.warnings.${approval.session_warning}`)}</p>}
            </div>
          ),
        },
      } : null}
    >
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
    </ApprovalFrame>
  );
}
