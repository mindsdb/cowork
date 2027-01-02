import { Book, Circle, MessageSquare, SquareMenu, SquareTerminal } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Ico from '../../components/Icons';
import SearchModal from '../../components/SearchModal';
import { Command, CommandFooter, CommandGroup, CommandInput, CommandItem, CommandList, CommandStatus, Kbd, Tooltip } from '../../components/ui';
import { Icon } from '../../components/ui/Icon';
import { Modal } from '../../components/ui/Modal';
import { useSearchLookup } from '../../components/useSearchLookup';
import { shortcut } from '../../lib/shortcutLabel';
import { LIBRARY_KIND_ICONS } from '../parts/kindIcons';
import { highlightTitle } from './highlightTitle';
import { openFactorySearchResult, revealsAgentRow } from './openFactorySearchResult';
import { searchFactory } from './searchFactory';
import { searchGroups } from './searchRows';
import { useFactorySearchQuery } from './useFactorySearchQuery';

const glyphs = { work_item: SquareMenu, agent: SquareTerminal, page: Book, message: MessageSquare };
/* A result's icon: its type's, or its own for a to-do and for an image page. */
function hitIcon(hit) {
  if (hit.type === 'work_item' && hit.item_type === 'todo') return Circle;
  if (hit.type === 'page' && hit.kind === 'image') return LIBRARY_KIND_ICONS.images;
  return glyphs[hit.type];
}
/* Below the window buttons that Linux draws over the page, too. */
const TOP = 'max(min(12vh, 96px), calc(var(--window-controls-height, 0px) + 8px))';
const styles = {
  viewport: { paddingTop: TOP },
  popup: { maxHeight: `min(680px, calc(100dvh - ${TOP} - 12px))` },
};

/* App keeps the query across visits to Factory search. */
function FactorySearchModal({ open, onClose, openView, models, snapshot, searchStore }) {
  const [query, onQueryChange] = useFactorySearchQuery(searchStore);
  const { t, i18n } = useTranslation('factory');
  const { results, busy, error, complete } = useSearchLookup(open, query, searchFactory);
  const groups = useMemo(() => searchGroups(results, t, i18n.language, models, snapshot), [results, t, i18n.language, models, snapshot]);
  const selected = useRef(null);
  useEffect(() => { if (open) selected.current = null; }, [open]);
  function finalFocus() {
    if (!selected.current) return true;
    // Agents focuses the revealed row itself, including when its snapshot arrives later.
    if (revealsAgentRow(selected.current)) return false;
    return document.querySelector('[data-factory-key-view]') ?? false;
  }
  function choose(hit) {
    selected.current = hit;
    openFactorySearchResult(hit, openView);
    onClose();
  }
  const label = t('search.label');
  return (
    <Modal open={open} onClose={onClose} placement="top" layer="palette" finalFocus={finalFocus}
      slotStyles={styles} ariaLabel={label} width="min(660px, calc(100vw - 32px))">
      <Command items={groups} mode="none" value={query} onValueChange={value => onQueryChange(value)} itemToStringValue={hit => hit.title}>
        <CommandInput type="search" className="[&::-webkit-search-cancel-button]:hidden"
          placeholder={label} aria-label={label} leading={Ico.search(16)} trailing={<>
            <Kbd>{shortcut('K')}</Kbd>
            <Tooltip content={t('shell:ui.modal.close')}>
              <button type="button" className="mini-icon-btn" aria-label={t('shell:ui.modal.close')} onClick={onClose}>{Ico.close(14)}</button>
            </Tooltip>
          </>} />
        <CommandList>{group => (
          <CommandGroup key={group.key} items={group.items} label={group.label}>{hit => (
            <CommandItem key={hit.type + '-' + hit.id} value={hit} title={hit.dateHover} onClick={() => choose(hit)}>
              <span className="inline-flex shrink-0 text-ink-3"><Icon of={hitIcon(hit)} size={16} /></span>
              <span className="flex flex-col min-w-0 flex-1">
                <span className="truncate text-[13.5px] font-medium text-ink">{highlightTitle(hit.title, query)}</span>
                {hit.subtitle && <span className="truncate text-[12px] text-ink-3">{hit.subtitle}</span>}
              </span>
              {hit.statusLabel && <span className={hit.needsAttention ? 'shrink-0 text-warning-text text-xs' : 'shrink-0 text-ink-3 text-xs'}>{hit.statusLabel}</span>}
            </CommandItem>
          )}</CommandGroup>
        )}</CommandList>
        {busy && <CommandStatus>{t('shell:search.searching')}</CommandStatus>}
        {error && <div className="dialog-error" role="alert">{t('shell:search.failed')}</div>}
        {complete && !groups.length && <CommandStatus>{t('search.noResults')}</CommandStatus>}
        {!query.trim() && <CommandStatus>{t('search.hint')}</CommandStatus>}
        <CommandFooter>
          <span><Kbd>↑</Kbd> <Kbd>↓</Kbd> {t('shell:search.toNavigate')}</span>
          <span><Kbd>↵</Kbd> {t('shell:search.toOpen')}</span>
          <span><Kbd>esc</Kbd> {t('shell:search.toClose')}</span>
        </CommandFooter>
      </Command>
    </Modal>
  );
}

export function WorkspaceSearchModal({ factory, accountKey, openView, factoryModels, factorySnapshot, searchStore, ...props }) {
  /* A palette belongs to one workspace and account, even when an earlier query is still in flight. */
  return factory ? <FactorySearchModal key={accountKey} open={props.open} onClose={props.onClose} openView={openView} models={factoryModels}
    snapshot={factorySnapshot} searchStore={searchStore} />
    : <SearchModal key={accountKey} {...props} />;
}
