import { CircleAlert, Info, ShieldOff } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { claudeTrustFailure, type ClaudeTrustFailure, type ClaudeTrustRow } from './claudeTrust';
import { insideRepositoryText, trustTargetLabel } from './ClaudeTrustQuestion';

/* Each place's line, in the type and indent of the lines around it. */
const LINE_CLASS = {
  card: 'mt-1 flex items-center gap-1.5 text-[12px] leading-[18px] text-ink-3',
  folder: 'm-0 flex items-center gap-1.5 pb-2 pl-[38px] pr-3 text-xs text-ink-3',
  setting: 'm-0 mt-1 flex items-center gap-1.5 text-xs text-ink-3',
} as const;

/*
 * The line under a folder's row that says what Claude Code does with it:
 * - declined: not trusted, with Trust, which saves a Trust at once. Once the
 *   save lands the line goes, and `onTrusted` moves focus to the row's name,
 *   so focus doesn't fall to the page.
 * - ask: Claude Code asks each session, with Answer, which opens the
 *   Project's question (`onAnswer`; no line without it).
 * - per_session inside a repository (Project settings' rows only): why
 *   Claude Code asks about it until that repository is trusted.
 * Every other state draws no line. `place` says which row draws it: the
 * Repositories card's (`card`), a folder's in the Extra folders list
 * (`folder`), or a setting's own row in Project settings, as the Library
 * folder's (`setting`).
 */
export function ClaudeTrustLine({ row, rows, place, onTrust, onTrusted, onAnswer }: {
  row: ClaudeTrustRow;
  rows: readonly ClaudeTrustRow[];
  place: keyof typeof LINE_CLASS;
  onTrust: (row: ClaudeTrustRow) => Promise<void>;
  onTrusted?: () => void;
  onAnswer?: () => void;
}) {
  const { t } = useTranslation('factory');
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<ClaudeTrustFailure | null>(null);
  const { state, target } = row;
  const lineClass = LINE_CLASS[place];

  const trust = async () => {
    setSaving(true);
    setFailure(null);
    try {
      await onTrust(row);
      onTrusted?.();
    } catch (error) {
      setFailure(claudeTrustFailure(error));
    } finally {
      setSaving(false);
    }
  };

  if (state.kind === 'declined') {
    return <div className={lineClass}>
      <Icon of={ShieldOff} size={14} className="shrink-0" />
      <span className="min-w-0 flex-1">
        {place === 'card' ? t('claudeTrust.row.notTrusted') : t('claudeTrust.row.notTrustedFolder')}
        {failure && <span role="alert" className="ml-1.5 inline-flex items-center gap-1 text-danger-text">
          <Icon of={CircleAlert} size={12} />{failure === 'access' ? t('claudeTrust.accessFailed') : t('claudeTrust.row.trustFailed')}
        </span>}
      </span>
      <Button size="xs" variant="subtle" disabled={saving} aria-label={t('claudeTrust.row.trustLabel', { name: trustTargetLabel(target) })}
        onClick={() => void trust()}>{t('claudeTrust.row.trust')}</Button>
    </div>;
  }
  if (state.kind === 'ask' && onAnswer) {
    return <div className={lineClass}>
      <span className="min-w-0 flex-1">{t('claudeTrust.row.asksEachSession')}</span>
      <Button size="xs" variant="subtle" aria-label={t('claudeTrust.row.answerLabel', { name: trustTargetLabel(target) })}
        onClick={onAnswer}>{t('claudeTrust.row.answer')}</Button>
    </div>;
  }
  if (state.kind === 'per_session' && state.refused === 'inside_repository' && place !== 'card') {
    return <p className={lineClass}>
      <Icon of={Info} size={14} className="shrink-0" />
      <span>{insideRepositoryText({ row, rows, short: true, t })}</span>
    </p>;
  }
  return null;
}
