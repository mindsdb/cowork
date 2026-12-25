import Ico from '../components/Icons';
import Button from '../components/ui/Button';
import type { InputReference, QueuedInstruction } from './api';
import { QueueFrame, QueueItem } from '../components/LipFrame';
import { useTranslation } from '../../lib/i18n';


export function PromptQueue({
  items,
  active,
  busy,
  onSteer,
  onSend,
  onRemove,
  more = 0,
  onShowMore = () => {},
}: {
  items: QueuedInstruction[];
  active: boolean;
  busy: boolean;
  onSteer: (instructionId: string) => Promise<void>;
  /** Given while the task is idle, to start the first queued instruction. */
  onSend?: (instructionId: string) => Promise<void>;
  onRemove: (instructionId: string) => Promise<void>;
  /** Notices waiting behind the queue, which holds the composer lip's place. */
  more?: number;
  onShowMore?: () => void;
}) {
  const { t } = useTranslation('code');
  if (items.length === 0) return null;
  return (
    <QueueFrame label={t('promptQueue.ariaLabel')} more={more} onShowMore={onShowMore}>
      {items.map((instruction, index) => (
        <QueueItem
          key={instruction.id}
          text={instruction.prompt}
          title={instruction.prompt}
          note={t('promptQueue.queued', { count: instruction.attachments?.length ?? 0 })}
          actions={<>
          {active && (
            <Button
              variant="subtle"
              size="xs"
              disabled={busy}
              aria-label={t('promptQueue.steerAriaLabel', { position: index + 1 })}
              onClick={() => void onSteer(instruction.id)}
            >
              {Ico.arrowUpLeft(12)} {t('promptQueue.steer')}
            </Button>
          )}
          {onSend && index === 0 && (
            <Button
              variant="subtle"
              size="xs"
              disabled={busy}
              aria-label={t('promptQueue.sendAriaLabel')}
              onClick={() => void onSend(instruction.id)}
            >
              {Ico.send(12)} {t('promptQueue.send')}
            </Button>
          )}
          <Button
            icon
            variant="subtle"
            size="xs"
            disabled={busy}
            aria-label={t('promptQueue.removeAriaLabel', { position: index + 1 })}
            onClick={() => void onRemove(instruction.id)}
          >
            {Ico.trash(12)}
          </Button>
          </>}
        />
      ))}
    </QueueFrame>
  );
}


export function MentionMenu({
  items,
  selectedIndex,
  onChoose,
}: {
  items: InputReference[];
  selectedIndex: number;
  onChoose: (reference: InputReference) => void;
}) {
  const { t } = useTranslation('code');
  if (items.length === 0) return null;
  return (
    <div className="code-slash-menu code-mention-menu" role="listbox" aria-label={t('mentionMenu.ariaLabel')}>
      {items.slice(0, 8).map((reference, index) => (
        <button
          key={reference.path}
          type="button"
          role="option"
          aria-selected={index === selectedIndex}
          className={index === selectedIndex ? 'is-selected' : ''}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onChoose(reference)}
        >
          <code>@</code>
          <span><strong>{reference.name}</strong><small>{reference.path}</small></span>
        </button>
      ))}
    </div>
  );
}
