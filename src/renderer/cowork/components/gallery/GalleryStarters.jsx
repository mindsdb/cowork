import { useState } from 'react';
import StarterRow from '../StarterRow';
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

function Thumb({ entry }) {
  const [failed, setFailed] = useState(false);
  return entry.thumbnail && !failed
    ? <img src={entry.thumbnail} alt="" loading="lazy" onError={() => setFailed(true)} />
    : Ico.sparkle(32);
}

/**
 * A row of the Use Case Gallery's examples, for a page with nothing of the
 * person's own yet (ENG-4923, after Claude Cowork's "Make something new").
 * Each opens that example in the gallery on Home; the "+" opens the gallery.
 */
export default function GalleryStarters({ manifest, onOpen, onOpenAll }) {
  const { t } = useTranslation('shell');
  const entries = starterEntries(manifest);
  return (
    <StarterRow
      heading={t('gallery.makeSomethingNew')}
      items={entries.map((entry) => ({
        id: entry.id,
        title: entry.title,
        thumb: <Thumb entry={entry} />,
        onOpen: () => onOpen(entry),
      }))}
      more={{ label: t('gallery.allExamples'), onClick: onOpenAll }}
    />
  );
}
