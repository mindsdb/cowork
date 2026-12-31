// One attachment in a composer's strip: a thumbnail for a pending image, a
// glyph otherwise, its name, and a remove button. The main composer's chip,
// shared with the artifact viewer's chat bar and comment composers (ENG-4410).

import Ico from './Icons';
import { Button, Tooltip } from './ui';
import { AttachmentThumbnail } from './AttachmentThumbnail';
import { useTranslation } from '../../lib/i18n';

/**
 * `imageRef`, when set, is the image's number in its draft (lib/imageRefs):
 * the chip reads "image N", the label the text's `[image N]` points at. Only
 * the main composer numbers its images.
 */
export function AttachmentChip({ attachment, onRemove, imageRef = null }) {
  const { t } = useTranslation('chat');
  const src = attachment.source || attachment.kind || 'file';
  const isImage = attachment.mime && String(attachment.mime).startsWith('image/');
  const label = src === 'connector' ? t('composer.attachment.connector')
    : src === 'gdrive' ? 'Google Drive'
      : src === 'notion' ? 'Notion'
        : isImage ? t('composer.attachment.image') : t('composer.attachment.file');
  const status = attachment.pendingFile
    ? t('composer.attachment.queued')
    : (attachment.extractionStatus && attachment.extractionStatus !== 'ready'
      ? attachment.extractionStatus.replace('_', ' ')
      : null);
  // Pending image uploads carry the original File, so preview it straight
  // from a local object URL (no fetch). Other attachments keep the glyph.
  const showThumb = isImage && attachment.pendingFile;
  return (
    <div className="attachment-chip" title={attachment.note || attachment.textPreview || attachment.name}>
      <span className="attachment-chip-icon">
        {showThumb ? <AttachmentThumbnail file={attachment.pendingFile} cover size={30} alt={attachment.name || t('composer.attachment.image')} />
          : src === 'connector' ? Ico.link(14)
            : src === 'gdrive' ? Ico.googleDrive(14)
              : src === 'notion' ? Ico.notion(14)
                : isImage ? Ico.image(14)
                  : Ico.doc(14)}
      </span>
      <span className="attachment-chip-body">
        <span className="attachment-chip-name">{attachment.name || label}</span>
        <span className="attachment-chip-meta">
          {imageRef != null
            ? [t('composer.attachment.imageRef', { n: imageRef }), status].filter(Boolean).join(' · ')
            : status || label}
        </span>
      </span>
      {onRemove && (
        <Tooltip content={t('composer.attachment.remove')}>
          <Button variant="subtle" size="xxs" icon aria-label={t('composer.attachment.remove')} onClick={() => onRemove(attachment.id)}>
            x
          </Button>
        </Tooltip>
      )}
    </div>
  );
}

/** A row of chips; nothing when `attachments` is empty. */
// `imageRefs`: attachment id → its image number (lib/imageRefs), for a strip
// whose composer puts `[image n]` in its text.
export function AttachmentStrip({ attachments, onRemove, className = '', imageRefs = null }) {
  if (!attachments?.length) return null;
  return (
    <div className={`attachment-strip${className ? ` ${className}` : ''}`}>
      {attachments.map((attachment) => (
        <AttachmentChip
          key={attachment.id}
          attachment={attachment}
          onRemove={onRemove}
          imageRef={imageRefs?.get(attachment.id) ?? null}
        />
      ))}
    </div>
  );
}
