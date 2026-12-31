// DocCard — a doc in the chat transcript. Opens the doc beside the chat.
import { FileText } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { ActionBar, Button, Card } from '../ui';
import { useArtifactLiveness } from '../../lib/artifactsStore';
import { useTranslation } from '../../../lib/i18n';

export default function DocCard({ artifact, onOpen, live = false, active = false }) {
  const { t } = useTranslation('docs');
  const deleted = useArtifactLiveness(artifact, { live });
  const open = () => { if (!deleted) onOpen?.(artifact); };
  return (
    <Card
      as="div"
      interactive={!deleted}
      flat
      padding="none"
      onActivate={deleted ? undefined : open}
      aria-label={t(deleted ? 'card.deleted' : 'card.open', { title: artifact.title })}
      className="railed chat-artifact-card"
      data-active={active || undefined}
    >
      <div className="chat-artifact-card__tile grid size-8 shrink-0 place-items-center overflow-hidden rounded-lg bg-accent-bg text-accent">
        <Icon of={FileText} size={16} />
      </div>
      <div className="chat-artifact-card__text flex min-w-0 flex-col gap-0.5">
        <Button variant="quiet-link"
          onClick={(e) => { e.stopPropagation(); open(); }}
          disabled={deleted}
        >{artifact.title}</Button>
        <span className="font-body text-xs text-ink-3">{deleted ? t('card.kindDeleted') : active ? t('card.kindOpen') : t('doc')}</span>
      </div>
      <div
        className="chat-artifact-card__actions"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}
      >
        {!deleted && <ActionBar size="sm" align="start" primary={{ label: t(active ? 'card.showing' : 'card.openButton'), onClick: open, disabled: active }} />}
      </div>
    </Card>
  );
}
