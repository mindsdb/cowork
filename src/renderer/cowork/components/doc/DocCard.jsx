// DocCard — a doc in the chat transcript. Opens the doc beside the chat.
import { FileText } from 'lucide-react';
import { Icon } from '../ui/Icon';
import ResultCard from '../ResultCard';
import { useArtifactLiveness } from '../../lib/artifactsStore';
import { useTranslation } from '../../../lib/i18n';

export default function DocCard({ artifact, onOpen, live = false, active = false }) {
  const { t } = useTranslation('docs');
  const deleted = useArtifactLiveness(artifact, { live });
  const open = () => { if (!deleted) onOpen?.(artifact); };
  return (
    <ResultCard
      tile={<Icon of={FileText} size={16} />}
      title={artifact.title}
      onOpen={deleted ? null : open}
      meta={deleted ? t('card.kindDeleted') : active ? t('card.kindOpen') : t('doc')}
      action={deleted ? null : { label: t(active ? 'card.showing' : 'card.openButton'), onClick: open, disabled: active }}
      aria-label={t(deleted ? 'card.deleted' : 'card.open', { title: artifact.title })}
      data-active={active || undefined}
    />
  );
}
