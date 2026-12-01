import { useState } from 'react';
import { Tooltip } from '../ui';
import Ico from '../Icons';
import { useTranslation } from '../../../lib/i18n';
import { orderedEntries } from './galleryFilter';

// How many examples the row shows before the "+" that opens the whole gallery.
const SHOWN = 6;

/** The examples the row offers: the gallery's Start here picks, then the rest in its order. */
export function starterEntries(manifest, count = SHOWN) {
  if (!manifest) return [];
  const byId = new Map(manifest.entries.map((entry) => [entry.id, entry]));
  const picked = manifest.startHere.map((id) => byId.get(id)).filter(Boolean);
  const seen = new Set(picked.map((entry) => entry.id));
  return [...picked, ...orderedEntries(manifest).filter((entry) => !seen.has(entry.id))].slice(0, count);
}

function Tile({ entry, onOpen }) {
  const [failed, setFailed] = useState(false);
  return (
    <button type="button" className="gallery-starters__tile" onClick={() => onOpen(entry)}>
      <span className="gallery-starters__thumb" aria-hidden="true">
        {entry.thumbnail && !failed
          ? <img src={entry.thumbnail} alt="" loading="lazy" onError={() => setFailed(true)} />
          : Ico.sparkle(32)}
      </span>
      <span className="gallery-starters__title">{entry.title}</span>
    </button>
  );
}

/**
 * A row of the Use Case Gallery's examples, for a page with nothing of the
 * person's own yet (ENG-4923, after Claude Cowork's "Make something new").
 * Each opens that example in the gallery on Home; the "+" opens the gallery.
 */
export default function GalleryStarters({ manifest, onOpen, onOpenAll }) {
  const { t } = useTranslation('shell');
  const entries = starterEntries(manifest);
  if (!entries.length) return null;
  return (
    <section className="gallery-starters" aria-label={t('gallery.makeSomethingNew')}>
      <h2 className="gallery-starters__heading">{t('gallery.makeSomethingNew')}</h2>
      <div className="gallery-starters__row">
        {entries.map((entry) => <Tile key={entry.id} entry={entry} onOpen={onOpen} />)}
        <Tooltip content={t('gallery.allExamples')}>
          <button type="button" className="gallery-starters__more" onClick={onOpenAll} aria-label={t('gallery.allExamples')}>
            {Ico.plus(16)}
          </button>
        </Tooltip>
      </div>
    </section>
  );
}
