import { useState } from 'react';
import { Textarea } from '../components/ui/Input';
import DecisionCard from '../components/DecisionCard';
import { useTranslation } from '../../lib/i18n';

export function PlanDecision({ busy, onBuild, onRevise }: {
  busy: boolean;
  onBuild: () => Promise<void>;
  onRevise: (changes: string) => Promise<void>;
}) {
  const { t } = useTranslation('code');
  const [editing, setEditing] = useState(false);
  const [changes, setChanges] = useState('');
  const [error, setError] = useState('');
  const act = async (operation: () => Promise<void>) => {
    setError('');
    try { await operation(); } catch (reason) { setError(reason instanceof Error ? reason.message : t('planDecision.error')); }
  };
  return <DecisionCard
    className="mt-5"
    takesFocus
    label={t('planDecision.label')}
    question={<h2 className="m-0 text-sm font-normal">{t('planDecision.question')}</h2>}
    error={error}
    onEnter={editing || busy ? undefined : () => void act(onBuild)}
    actions={{
      secondary: { label: editing ? t('planDecision.cancelRevision') : t('planDecision.revise'), disabled: busy, onClick: () => setEditing(value => !value) },
      primary: editing
        ? { label: t('planDecision.update'), disabled: busy || !changes.trim(), onClick: () => void act(() => onRevise(changes.trim())) }
        : { label: t('planDecision.build'), disabled: busy, shortcut: 'Enter', tooltip: t('planDecision.buildTooltip'), onClick: () => void act(onBuild) },
    }}
  >
    {editing && <Textarea aria-label={t('planDecision.changesAriaLabel')} placeholder={t('planDecision.changesPlaceholder')} value={changes} onChange={setChanges} rows={3} disabled={busy} />}
  </DecisionCard>;
}
