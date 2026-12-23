import { useId, useState } from 'react';
import Ico from '../components/Icons';
import type { ActionSpec } from '../components/ui/ActionBar';
import type { ApprovalDecision, PendingApproval } from './api';
import { DecisionTray, isTrayShortcut } from './DecisionTray';
import { compactPath } from './presentation';
import { useTranslation } from '../../lib/i18n';


// Labels and questions live in the `code` catalog under approval.kinds.<key>.
const KINDS: Record<string, { key: string; icon: () => React.ReactNode }> = {
  command: { key: 'command', icon: () => Ico.code(12) },
  file_change: { key: 'fileChange', icon: () => Ico.edit(12) },
  network_or_permission: { key: 'network', icon: () => Ico.globe(12) },
  site: { key: 'site', icon: () => Ico.globe(12) },
  elevated_action: { key: 'elevated', icon: () => Ico.lock(12) },
};


/**
 * Three answers of rising commitment, all visible: Deny (ghost, Escape),
 * Always allow (outlined, only when the engine offers a session amendment),
 * Allow once (filled, Enter). Always allow names the words it keeps, and when
 * they cover any code its first click arms it and a second click sends it.
 * The card shows what a click grants (`approval.grant`): the files a file
 * change writes, or that Codex named none, and the folder it asks to write
 * under, and the paths and network an access request asks for, or a command
 * asks to run with.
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
  const warningId = useId();
  // The approval whose Always allow takes one more click: a new approval starts unarmed.
  const [armedId, setArmedId] = useState<string | null>(null);
  const armed = armedId === approval.id;
  const decide = (decision: ApprovalDecision) => { if (!busy) onDecision(decision); };
  const deny: ActionSpec = { label: t('approval.deny'), disabled: busy, shortcut: 'Escape', onClick: () => decide('deny') };
  const grant = approval.grant;
  const files = grant?.files ?? [];
  const rule = approval.allow_session ? approval.session_rule : null;
  // A site's card is about the site alone, so its second answer names the task and needs no rule or second click.
  const isSite = approval.kind === 'site';
  const warning = rule && !isSite ? approval.session_warning : null;
  const alwaysLabel = t(isSite ? 'approval.site.allowForTask' : 'approval.alwaysAllow');
  const always: ActionSpec | null = rule
    ? {
      label: armed ? `${alwaysLabel} · ${t('approval.confirm')}` : alwaysLabel,
      disabled: busy,
      tone: armed ? 'danger' : 'default',
      tooltip: t(isSite ? 'approval.site.allowForTaskTooltip' : 'approval.alwaysAllowTooltip'),
      describedBy: warning ? warningId : undefined,
      onClick: () => { if (warning && !armed) setArmedId(approval.id); else decide('approve_session'); },
    }
    : null;
  const risk = isSite ? t('approval.site.note') : approval.risk;
  return (
    <DecisionTray
      label={t('approval.label')}
      kind={kind ? t(`approval.kinds.${kind.key}.label`) : t('approval.kind')}
      icon={kind?.icon() || Ico.lock(12)}
      aside={approval.cwd && <span className="code-decision-tray__aside" title={approval.cwd}>{compactPath(approval.cwd)}</span>}
      actions={{
        leading: risk && <p className="code-decision-tray__note" title={risk}>{risk}</p>,
        tertiary: always && deny,
        secondary: always || deny,
        primary: { label: t('approval.allowOnce'), disabled: busy, shortcut: 'Enter', onClick: () => decide('approve_once') },
      }}
      onKeyDown={(event) => {
        if (isTrayShortcut(event, 'Escape')) { event.preventDefault(); decide('deny'); }
        // A focused button already answers Enter with its own click.
        else if (isTrayShortcut(event, 'Enter') && !(event.target instanceof HTMLButtonElement)) { event.preventDefault(); decide('approve_once'); }
      }}
    >
      <h2 className="code-decision-tray__question">{(kind && t(`approval.kinds.${kind.key}.question`)) || approval.title || t('approval.fallbackQuestion')}</h2>
      {approval.detail && <pre className="code-decision-tray__detail">{isSite && rule ? rule : approval.detail}</pre>}
      {files.length > 0 && (
        <div className="code-decision-tray__grant">
          <p>{t('approval.grant.files')}</p>
          <ul>{files.map((file, index) => <li key={`${index}:${file.path}`}>{t(`approval.grant.change.${file.kind}`)} <code>{file.path}</code></li>)}</ul>
        </div>
      )}
      {approval.kind === 'file_change' && files.length === 0 && <p className="code-decision-tray__grant">{t('approval.grant.filesUnnamed')}</p>}
      {grant?.write_root && <p className="code-decision-tray__grant">{t('approval.grant.writeRoot')} <code>{grant.write_root}</code></p>}
      {grant && (grant.network || grant.paths.length > 0) && (
        <div className="code-decision-tray__grant">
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
        <div className="code-decision-tray__grant">
          <p>{t('approval.grant.other')}</p>
          <pre className="code-decision-tray__detail">{grant.other}</pre>
        </div>
      )}
      {rule && !isSite && <p className="code-decision-tray__rule">{t('approval.alwaysAllowKeeps')} <code>{rule}</code></p>}
      {warning && <p id={warningId} className="code-decision-tray__warning">{t(`approval.warnings.${warning}`)}</p>}
    </DecisionTray>
  );
}
