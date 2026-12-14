import { sharedResourceAttribution } from '../lib/sharedResourceAccess';
import { useTranslation } from '../../lib/i18n';

// `viewerEmail`: the signed-in person, so their own name reads "you".
// `leadingSeparator`: the line follows something on the same line (the
// project pill under the project page's composer), so it opens with "· ".
// `inline`: its parts join the line around it (a card's activity line), in
// that line's type and spacing, rather than a block of their own (ENG-5106).
export default function SharedResourceAttribution({ resource, className = '', viewerEmail = null, leadingSeparator = false, inline = false }) {
  const { t } = useTranslation('library');
  const attribution = sharedResourceAttribution(resource);
  if (!attribution) return null;

  const { createdBy, lastModifiedBy, lastModifiedAt } = attribution;
  const isViewer = (name) => !!viewerEmail && !!name && isSameEmail(name, viewerEmail);
  const modifiedDate = lastModifiedAt ? new Date(lastModifiedAt) : null;
  const modifiedLabel = modifiedDate && !Number.isNaN(modifiedDate.getTime())
    ? modifiedDate.toLocaleString()
    : null;

  /* A resource can carry any subset of these three parts, so each separator
     belongs to the part that follows it and only renders once something
     precedes it. It stays inside that part so a wrap never strands it. */
  const hasCreated = Boolean(createdBy);
  const hasModifiedBy = Boolean(lastModifiedBy);

  return (
    <div
      /* --ink-4 is a placeholder tone and clears only 2.7:1 on the light
         surface, so secondary metadata uses --ink-3 at 12px to hold the
         4.5:1 floor in both themes while staying quieter than body copy. */
      className={inline ? `contents ${className}` : `min-w-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px] leading-[1.45] text-ink-3 ${className}`}
    >
      {hasCreated && (
        <span className="min-w-0 break-all">
          {leadingSeparator && <span aria-hidden="true">· </span>}
          {isViewer(createdBy) ? t('attribution.createdByYou') : t('attribution.createdBy', { name: createdBy })}
        </span>
      )}
      {hasModifiedBy && (
        <span className="min-w-0 break-all">
          {(hasCreated || leadingSeparator) && <span aria-hidden="true">· </span>}
          {isViewer(lastModifiedBy) ? t('attribution.lastModifiedByYou') : t('attribution.lastModifiedBy', { name: lastModifiedBy })}
        </span>
      )}
      {modifiedLabel && (
        <time dateTime={lastModifiedAt} className="whitespace-nowrap">
          {(hasCreated || hasModifiedBy || leadingSeparator) && <span aria-hidden="true">· </span>}
          {modifiedLabel}
        </time>
      )}
    </div>
  );
}

/** Emails compare without case or surrounding space. */
export function isSameEmail(a, b) {
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}
