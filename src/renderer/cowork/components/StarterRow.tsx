import { Button } from './ui';
import { useId } from 'react';
import { Tooltip } from './ui';
import Ico from './Icons';

type Starter = {
  id: string;
  title: string;
  description?: string;
  thumb: React.ReactNode;
  onOpen: () => void;
};

type StarterRowProps = {
  heading: string;
  items: readonly Starter[];
  more?: { label: string; onClick: () => void } | null;
  className?: string;
};

/**
 * A row of examples to start from, for a page with nothing of the person's
 * own yet: the empty Artifacts page's gallery examples (ENG-4923) and the
 * empty Scheduled Tasks page's schedule ideas (ENG-4937).
 *
 * Each item is `{ id, title, description?, thumb, onOpen }`; `thumb` fills
 * the tile's picture (an image, or an icon with a caption). `more` adds the
 * trailing "+" tile: `{ label, onClick }`.
 */
export default function StarterRow({ heading, items, more = null, className = '' }: StarterRowProps) {
  if (!items?.length) return null;
  return (
    <section className={`gallery-starters ${className}`.trim()} aria-label={heading}>
      <h2 className="gallery-starters__heading">{heading}</h2>
      <div className="gallery-starters__row">
        {items.map((item) => <StarterTile key={item.id} item={item} />)}
        {more && (
          <Tooltip content={more.label}>
            <Button variant="default" icon className="gallery-starters__more" onClick={more.onClick} aria-label={more.label}>
              {Ico.plus(16)}
            </Button>
          </Tooltip>
        )}
      </div>
    </section>
  );
}

function StarterTile({ item }: { item: Starter }) {
  const descId = useId();
  return (
    <Button
      variant="preview"
      className="gallery-starters__tile"
      onClick={item.onOpen}
      // Named by its title; the description is read as its description.
      aria-label={item.description ? item.title : undefined}
      aria-describedby={item.description ? descId : undefined}
    >
      <span className="gallery-starters__thumb" aria-hidden="true">{item.thumb}</span>
      <span className="gallery-starters__title">{item.title}</span>
      {item.description && <span id={descId} className="gallery-starters__desc">{item.description}</span>}
    </Button>
  );
}
