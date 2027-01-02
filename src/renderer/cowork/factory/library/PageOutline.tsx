import type { ReactNode, Ref } from 'react';

import { useTranslation } from '../../../lib/i18n';
import './reader-contents.css';

/* One entry of a page's outline: a heading of the page. */
export interface PageOutlineEntry {
  /* Names the entry among the page's, the same across renders. */
  key: string;
  /* Its heading's level, 1 for an h1 or a `#` heading. */
  level: number;
  /* Its heading's words; an empty label reads as an untitled heading. */
  label: string;
}

export interface PageOutlineProps<TEntry extends PageOutlineEntry> {
  entries: readonly TEntry[];
  /* The key of the entry the reader is in, or null. */
  current: string | null;
  /* Called with the entry whose button was pressed. */
  onJump: (entry: TEntry) => void;
  /* The outline's <nav>, which Read scrolls to keep the current entry in view
     (useReaderContents' revealCurrent). */
  navRef?: Ref<HTMLElement>;
}

/* The "On this page" outline beside a page's text, the same in Read and in
   Edit: a button per heading, each indented by its level below the
   shallowest level listed, so a page whose sections start at h2 lists them
   flush. The current entry carries aria-current="location", which draws its
   accent rule. A page with no heading draws no outline. */
export function PageOutline<TEntry extends PageOutlineEntry>({
  entries, current, onJump, navRef,
}: PageOutlineProps<TEntry>): ReactNode {
  const { t } = useTranslation('factory');
  if (entries.length === 0) return null;
  const topLevel = Math.min(...entries.map(entry => entry.level));
  return (
    <nav ref={navRef} className="library-contents" aria-label={t('reader.contents')}>
      <p>{t('reader.contents')}</p>
      <ul>{entries.map(entry => <li key={entry.key} data-level={entry.level - topLevel + 1}>
        <button type="button" aria-current={current === entry.key ? 'location' : undefined} onClick={() => onJump(entry)}>
          {entry.label || t('reader.untitledHeading')}
        </button>
      </li>)}</ul>
    </nav>
  );
}
