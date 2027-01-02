// Standard filter / toolbar row for collection screens. Lays out:
//
//   [search] [filter] ……spacer…… [right] [sort] [view]
//   [chips]
//   (32px)
//   [counts]   ← caption for the list below
//   (8px)
//
// Each slot accepts a ReactNode. The rule for what goes in them:
// search = <SearchInput>, filter = <FilterMenu> with its <FilterChips> in
// chips, sort = <SortPill>, view = <ViewToggle>. The left side changes what
// is shown, the right side how it is shown.
//
// In select mode a page passes its <SelectionBar> as `selecting`: it takes the
// controls' row, and the chips and counts stay, so the list doesn't move.
//
// The row owns the space down to the page body, so bodies start flush
// below it and every page has the same gap. `counts` sits at the bottom
// of that gap as the list's caption, not under the controls. It is a
// ReactNode so views can mix values and accents (Projects highlights the
// pinned count with `var(--accent)`).

import { useState, type ReactNode } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';

export interface FilterRowProps {
  mobile?: boolean;
  search?: ReactNode;
  filter?: ReactNode;
  sort?: ReactNode;
  view?: ReactNode;
  counts?: ReactNode;
  right?: ReactNode;
  chips?: ReactNode;
  selecting?: ReactNode;
}

export function FilterRow({
  search, filter, sort, view, counts, right, chips, selecting, mobile = false,
}: FilterRowProps) {
  const { t } = useTranslation('library');
  const [expanded, setExpanded] = useState(false);
  if (mobile && !selecting) return (
    <div className="mobile-collection-toolbar">
      <div className="flex items-center gap-2">
        {search}
        <button type="button" className="mobile-collection-toggle" aria-expanded={expanded}
          aria-label={[filter && t('collection.filter.label'), t('collection.sort')].filter(Boolean).join(', ')}
          onClick={() => setExpanded(!expanded)}>
          <SlidersHorizontal size={17} />
        </button>
      </div>
      {expanded && (
        <div className="flex flex-wrap items-center gap-2">
          {filter}
          {right}
          <span className="flex-1" />
          {sort}
        </div>
      )}
      {chips}
      {expanded && counts && <div className="text-xs text-ink-3">{counts}</div>}
    </div>
  );
  return (
    <div className="flex flex-col pb-2">
      {selecting ?? (
        <div className="flex flex-wrap items-center gap-2.5">
          {search}
          {filter}
          <span className="flex-1" />
          {right}
          {sort}
          {view}
        </div>
      )}
      {chips && <div className="mt-2.5">{chips}</div>}
      {counts ? (
        <div className="mt-8 font-body text-sm text-ink-4">{counts}</div>
      ) : (
        <div className="h-6" aria-hidden="true" />
      )}
    </div>
  );
}
