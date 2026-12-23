// A doc's tabs as a tablist: the rail beside the page (on its left, or on its
// right as a doc theme puts it) and the strip above the page, where the rail
// has no room or the theme puts the tabs on top. In both an editor can rename,
// move and delete tabs. Each is one tab stop; the arrow keys, Home and End
// move between tabs and open them. The rail folds away, as the app's sidebar
// does, and stays folded for the next doc (useTabsHidden).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Ellipsis, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Plus } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { Button, Menu, Tooltip } from '../ui';
import { useTranslation } from '../../../lib/i18n';

const TABS_HIDDEN_KEY = 'cowork:doc-tabs-hidden:v1';

function readTabsHidden() {
  try {
    return window.localStorage.getItem(TABS_HIDDEN_KEY) === '1';
  } catch {
    return false;
  }
}

/** Whether the person has folded the tab rail away: [hidden, setHidden], kept for the next doc. */
export function useTabsHidden() {
  const [hidden, setHiddenState] = useState(readTabsHidden);
  const setHidden = useCallback((next) => {
    setHiddenState(next);
    try {
      window.localStorage.setItem(TABS_HIDDEN_KEY, next ? '1' : '0');
    } catch { /* private mode or blocked storage: it holds for this session */ }
  }, []);
  return [hidden, setHidden];
}
import { opIndex } from './docModel';

/** Where an arrow, Home or End key moves from tab `index` of `count`; null for any other key. */
export function tabKeyTarget(key, index, count, vertical) {
  if (key === (vertical ? 'ArrowUp' : 'ArrowLeft')) return (index - 1 + count) % count;
  if (key === (vertical ? 'ArrowDown' : 'ArrowRight')) return (index + 1) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** The id of tab `tabId`'s element; the page gives `${idBase}-panel` to its tabpanel. */
export const tabElementId = (idBase, tabId) => `${idBase}-tab-${tabId}`;

/** The tablist's keydown: arrows, Home and End move the focus to a tab and open it. */
function tabKeys({ tabs, activeId, onSelect, idBase, vertical }) {
  return (e) => {
    const index = tabs.findIndex((t) => tabElementId(idBase, t.id) === e.target.id);
    const to = index < 0 ? null : tabKeyTarget(e.key, index, tabs.length, vertical);
    if (to == null) return;
    e.preventDefault();
    document.getElementById(tabElementId(idBase, tabs[to].id))?.focus();
    if (tabs[to].id !== activeId) onSelect(tabs[to].id);
  };
}

const tabProps = (idBase, t, activeId) => ({
  id: tabElementId(idBase, t.id),
  role: 'tab',
  'aria-selected': t.id === activeId,
  'aria-controls': `${idBase}-panel`,
  tabIndex: t.id === activeId ? 0 : -1,
});

/**
 * The changed tabs past the strip's ends: of `dots` (each changed tab's dot,
 * {id, left, right}, in order), the nearest past each end of `box`, or null.
 */
export function changedOffside(box, dots) {
  return {
    left: dots.filter((d) => d.left < box.left - 1).at(-1)?.id ?? null,
    right: dots.find((d) => d.right > box.right + 1)?.id ?? null,
  };
}

/** A tab's options in the rail (`vertical`) or the strip: rename, move one place back or on, delete. */
function tabMenuItems({ tabs, index, activeId, apply, onSelect, onRename, t, vertical }) {
  const tab = tabs[index];
  const move = (to) => apply([{ op: 'move_tab', tab: tab.id, index: opIndex(to) }]);
  return [
    { key: 'rename', label: t('tabs.rename'), onClick: onRename },
    ...(index > 0 ? [{ key: 'back', label: t(vertical ? 'tabs.moveUp' : 'tabs.moveLeft'), onClick: () => move(index - 1) }] : []),
    ...(index < tabs.length - 1 ? [{ key: 'on', label: t(vertical ? 'tabs.moveDown' : 'tabs.moveRight'), onClick: () => move(index + 1) }] : []),
    ...(tabs.length > 1 ? [{ divider: true }, {
      key: 'del',
      danger: true,
      label: t('tabs.delete'),
      onClick: () => {
        apply([{ op: 'delete_tab', tab: tab.id }]);
        if (tab.id === activeId) onSelect(tabs[index === 0 ? 1 : 0].id);
      },
    }] : []),
  ];
}

/**
 * The tab being renamed, shared by the rail and the strip: F2 on a tab starts
 * it for an editor (other keys go to `arrows`), and `rename` sends a changed,
 * non-empty name through `apply`.
 */
function useTabRename({ tabs, idBase, editable, apply, arrows }) {
  const [renaming, setRenaming] = useState(/** @type {string | null} */ (null));
  const onKeyDown = (e) => {
    const tab = tabs.find((x) => tabElementId(idBase, x.id) === e.target.id);
    if (tab && e.key === 'F2' && editable) { e.preventDefault(); setRenaming(tab.id); return; }
    arrows(e);
  };
  const rename = (tab, value) => {
    setRenaming(null);
    const v = value.trim();
    if (v && v !== tab.title) apply([{ op: 'rename_tab', tab: tab.id, title: v }]);
  };
  return { renaming, setRenaming, onKeyDown, rename };
}

/** The strip's name box: focused with the name selected; Enter or leaving keeps it, Escape drops it. */
function StripRenameBox({ tab, label, onDone, onCancel }) {
  const ref = useRef(null);
  // A box taken away while focused may still report a blur; Escape must not save then.
  const cancelled = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input /* ds-ignore: inline rename; .field-input would restyle it */ ref={ref} className="doc-tab__input" defaultValue={tab.title} aria-label={label}
      onBlur={(e) => { if (!cancelled.current) onDone(e.target.value); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') { cancelled.current = true; onCancel(); }
      }} />
  );
}

/**
 * The strip: the tabs in a row, and `onAdd`'s + after them for an editor;
 * `unseen`, as the rail's. `editable` adds the rail's rename (double-click or
 * F2) and options menu, sent through `apply`.
 */
export function TabStrip({ tabs, activeId, onSelect, idBase, onAdd, unseen, editable = false, apply }) {
  const { t } = useTranslation('docs');
  const arrows = tabKeys({ tabs, activeId, onSelect, idBase, vertical: false });
  const { renaming, setRenaming, onKeyDown, rename } = useTabRename({ tabs, idBase, editable, apply, arrows });
  const [menuFor, setMenuFor] = useState(/** @type {string | null} */ (null));
  // A strip with more tabs than room scrolls, and a changed tab past its end
  // kept its dot out of sight (found in the packaged app). That end shows the
  // dot then, and brings the tab into view.
  const listRef = useRef(/** @type {HTMLDivElement | null} */ (null));
  const [offside, setOffside] = useState({ left: null, right: null });
  const measure = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const dots = [...list.querySelectorAll('.doc-tab__dot')].map((dot) => {
      const r = dot.getBoundingClientRect();
      return { id: dot.closest('[role="tab"]').id, left: r.left, right: r.right };
    });
    const next = changedOffside(list.getBoundingClientRect(), dots);
    setOffside((was) => (was.left === next.left && was.right === next.right ? was : next));
  }, []);
  useLayoutEffect(measure, [measure, tabs, unseen, activeId]);
  useEffect(() => {
    const list = listRef.current;
    list.addEventListener('scroll', measure, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(list);
    return () => { list.removeEventListener('scroll', measure); ro?.disconnect(); };
  }, [measure]);
  const edge = (side) => offside[side] && (
    <Button variant="subtle" icon size="xs" className="doc-tabstrip__more" aria-label={t('tabs.showChanged')}
      onClick={() => document.getElementById(offside[side])?.scrollIntoView({ block: 'nearest', inline: 'nearest' })}>
      <span className="doc-tab__dot" aria-hidden="true" />
    </Button>
  );
  return (
    <div className="doc-tabstrip">
      {edge('left')}
      <div className="doc-tabstrip__tabs" ref={listRef} role="tablist" aria-label={t('tabs.label')} onKeyDown={onKeyDown}>
        {tabs.map((tab, i) => (
          <div key={tab.id} role="presentation" className="doc-tabstrip__item" data-menu-open={menuFor === tab.id || undefined}>
            {renaming === tab.id ? (
              <StripRenameBox tab={tab} label={t('tabs.name')} onDone={(v) => rename(tab, v)} onCancel={() => setRenaming(null)} />
            ) : (
              <Button variant="tab" className="doc-tab" {...tabProps(idBase, tab, activeId)} onClick={() => onSelect(tab.id)}
                onDoubleClick={() => editable && setRenaming(tab.id)}>
                <span className="doc-tab__title">{tab.title}</span>
                {unseen?.has(tab.id) && tab.id !== activeId && <span className="doc-tab__dot" aria-label={t('tabs.changed')} />}
              </Button>
            )}
            {editable && (
              <span className="doc-tab__more">
                <Menu
                  open={menuFor === tab.id}
                  onOpenChange={(o) => setMenuFor(o ? tab.id : null)}
                  ariaLabel={t('tabs.menu', { title: tab.title })}
                  trigger={<Button variant="subtle" size="xxs" icon aria-label={t('tabs.options', { title: tab.title })}><Icon of={Ellipsis} size={14} /></Button>}
                  items={tabMenuItems({ tabs, index: i, activeId, apply, onSelect, onRename: () => setRenaming(tab.id), t, vertical: false })}
                />
              </span>
            )}
          </div>
        ))}
      </div>
      {edge('right')}
      {onAdd && (
        <Button variant="subtle" size="sm" icon className="shrink-0" aria-label={t('tabs.add')} onClick={onAdd}><Icon of={Plus} size={14} /></Button>
      )}
    </div>
  );
}

/**
 * The rail. Each row holds its tab and, beside it, the tab's name box while
 * it is renamed (double-click or F2) and its options menu; `apply` sends the
 * tab ops, `unseen` holds the tabs the agent changed out of sight. `onHide`
 * folds it away; `hidden`, it is folded, and out of reach of keys and readers.
 * `addable` false leaves adding a tab to the viewer's rail (DocPane's preview).
 * `side` 'right' mirrors it for a rail placed after the page.
 */
export function TabRail({ tabs, activeId, unseen, editable, onSelect, apply, idBase, hidden = false, onHide, addable = true, side = 'left' }) {
  const { t } = useTranslation('docs');
  const arrows = tabKeys({ tabs, activeId, onSelect, idBase, vertical: true });
  const { renaming, setRenaming, onKeyDown, rename } = useTabRename({ tabs, idBase, editable, apply, arrows });
  const [menuFor, setMenuFor] = useState(/** @type {string | null} */ (null));
  const add = async () => {
    const before = new Set(tabs.map((t) => t.id));
    const res = await apply([{ op: 'add_tab', title: 'Untitled' }]);
    const created = res?.doc?.tabs?.find((t) => !before.has(t.id));
    if (created) { onSelect(created.id); setRenaming(created.id); }
  };
  return (
    <nav className={side === 'right' ? 'doc-tabs doc-tabs--right' : 'doc-tabs'} aria-label={t('tabs.label')}
      data-hidden={hidden || undefined} aria-hidden={hidden || undefined}
      inert={hidden ? true : undefined}>
      <div className="doc-tabs__head">
        <div className="doc-tabs__label">{t('tabs.label')}</div>
        {onHide && (
          <Tooltip content={t('tabs.hide')}>
            <Button variant="subtle" icon size="xs" className="doc-tabs__hide" aria-label={t('tabs.hide')} onClick={onHide}>
              <Icon of={side === 'right' ? PanelRightClose : PanelLeftClose} size={16} />
            </Button>
          </Tooltip>
        )}
      </div>
      <div className="doc-tabs__list" role="tablist" aria-orientation="vertical" aria-label={t('tabs.label')} onKeyDown={onKeyDown}>
        {tabs.map((tab, i) => (
          <div key={tab.id} role="presentation" className="doc-tab" data-selected={tab.id === activeId}
            onClick={() => onSelect(tab.id)}
            onDoubleClick={() => editable && setRenaming(tab.id)}>
            {renaming === tab.id ? (
              <input /* ds-ignore: inline rename; .field-input would restyle it */ className="doc-tab__input" autoFocus defaultValue={tab.title} aria-label={t('tabs.name')}
                // The name selected, so a new tab's "Untitled" is typed over.
                onFocus={(e) => e.currentTarget.select()}
                onClick={(e) => e.stopPropagation()}
                onBlur={(e) => rename(tab, e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setRenaming(null); }} />
            ) : (
              <Button variant="tab" className="doc-tab__title" {...tabProps(idBase, tab, activeId)}>{tab.title}</Button>
            )}
            {unseen.has(tab.id) && tab.id !== activeId && <span className="doc-tab__dot" aria-label={t('tabs.changed')} />}
            {editable && (
              <span className="doc-tab__more" onClick={(e) => e.stopPropagation()}>
                <Menu
                  open={menuFor === tab.id}
                  onOpenChange={(o) => setMenuFor(o ? tab.id : null)}
                  ariaLabel={t('tabs.menu', { title: tab.title })}
                  trigger={<Button variant="subtle" size="xxs" icon aria-label={t('tabs.options', { title: tab.title })}><Icon of={Ellipsis} size={14} /></Button>}
                  items={tabMenuItems({ tabs, index: i, activeId, apply, onSelect, onRename: () => setRenaming(tab.id), t, vertical: true })}
                />
              </span>
            )}
          </div>
        ))}
      </div>
      {editable && addable && (
        <Button variant="subtle" size="sm" className="mt-1.5 justify-start" onClick={add}><Icon of={Plus} size={14} /> {t('tabs.add')}</Button>
      )}
    </nav>
  );
}

/**
 * The way back to a folded rail: on the page's edge where the rail was (`side`),
 * on the line where the rail's Hide tabs sat, so the two read as one control.
 * `changed`, a tab changed out of sight.
 */
export function ShowTabsButton({ onShow, changed = false, buttonRef, side = 'left' }) {
  const { t } = useTranslation('docs');
  return (
    <div className="doc-tabs-show">
      <Tooltip content={t('pane.showTabs')}>
        <Button variant="subtle" icon size="xs" ref={buttonRef} className="doc-tabs-show__btn" onClick={onShow}
          aria-label={t(changed ? 'pane.showTabsChanged' : 'pane.showTabs')}>
          <Icon of={side === 'right' ? PanelRightOpen : PanelLeftOpen} size={16} />
          {changed && <span className="doc-tabs-show__dot" />}
        </Button>
      </Tooltip>
    </div>
  );
}
