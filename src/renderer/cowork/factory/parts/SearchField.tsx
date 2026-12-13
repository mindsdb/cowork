import { Search } from 'lucide-react';

import { useTranslation } from '../../../lib/i18n';
import { Icon } from '../../components/ui/Icon';
import Kbd from '../../components/ui/Kbd';
import { Tooltip } from '../../components/ui/Tooltip';
import { shortcut, usesMacShortcuts } from '../../lib/shortcutLabel';
import './parts.css';
import './SearchField.css';

export interface SearchFieldProps {
  /** The last search typed in Factory's search, or '' for none. */
  query: string;
  /** Opens Factory's search. */
  onOpen: () => void;
}

/* A button drawn as a search field. It shows the last search, or "Search"
   when there is none, and the Cmd-K hint at its end; a press opens the
   search, where the query is edited. Its tip, "Search (Cmd-K)", names the
   keys once a narrow pane's bar draws the field as its magnifier alone
   (factory-workspace.css). */
export function SearchField({ query, onOpen }: SearchFieldProps) {
  const { t } = useTranslation('factory');
  const keys = shortcut('K');
  return (
    <Tooltip content={t('workspace.searchTitle', { shortcut: keys })}>
      <button type="button" className="factory-search-field" onClick={onOpen}
        aria-label={query ? t('workspace.searchLast', { query }) : t('workspace.search')}
        aria-keyshortcuts={`${usesMacShortcuts() ? 'Meta' : 'Control'}+K`}>
        <Icon of={Search} size={14} className="factory-search-field__icon" />
        {query
          ? <span className="factory-search-field__text">
            <span className="factory-search-field__prefix">{t('workspace.searchPrefix')}</span>{' '}
            <span className="factory-search-field__query">{query}</span>
          </span>
          : <span className="factory-search-field__text factory-search-field__placeholder">{t('workspace.search')}</span>}
        <Kbd className="factory-search-field__kbd">{keys}</Kbd>
      </button>
    </Tooltip>
  );
}
