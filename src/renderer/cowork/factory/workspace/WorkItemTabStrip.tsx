import { useLayoutEffect, useRef, useState, type DragEvent } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import Menu from '../../components/ui/Menu';
import { Icon } from '../../components/ui/Icon';
import { StateDot, standingDot } from '../parts/StateDot';
import { WORK_KIND_ICONS } from '../parts/kindIcons';
import { FACTORY_ROW_GLYPHS, START_WORK_GLYPH } from './FactorySideBar';
import type { FactoryRow, FactoryWorkspaceProps } from './types';
import { currentView, type WorkspaceRoute, type WorkspaceTab } from './workspaceModel';

interface Props extends Pick<FactoryWorkspaceProps, 'tabs' | 'getTabEntry' | 'describeRoute'> {
  title: (route: WorkspaceRoute) => string;
  close: (key: string) => void;
}

/* The strip fills the window's title bar row (<AppHeader>), so its empty part
   drags the window. */
/* The strip's padding, its first tab, the gap on either side of a tab and a work item's minimum width. */
const PADDING = 16;
const HOME = 40;
const GAP = 2;
const MIN_TAB = 120;

function isRow(kind: string): kind is FactoryRow {
  return kind in FACTORY_ROW_GLYPHS;
}

export function WorkItemTabStrip({ tabs, getTabEntry, describeRoute, title, close }: Props) {
  const { t } = useTranslation('factory');
  const strip = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState<HTMLButtonElement | null>(null);
  const [width, setWidth] = useState(Infinity);
  const [moreWidth, setMoreWidth] = useState(68);
  const [menuOpen, setMenuOpen] = useState(false);
  const [drag, setDrag] = useState<string | null>(null);
  const [before, setBefore] = useState<string | null>(null);
  const { layout } = tabs;
  const [home, ...items] = layout.tabs;
  const room = width - PADDING - HOME;
  const allFit = items.length * (MIN_TAB + GAP) <= room;
  const capacity = allFit ? items.length : Math.max(0, Math.floor((room - moreWidth - GAP) / (MIN_TAB + GAP)));
  const visible = items.slice(0, capacity);
  const active = items.find(item => item.key === layout.activeTab);
  if (active && capacity > 0 && !visible.includes(active)) visible[capacity - 1] = active;
  const overflow = items.filter(item => !visible.includes(item));
  useLayoutEffect(() => {
    const element = strip.current;
    if (!element) return;
    const measure = () => {
      if (element.clientWidth > 0) setWidth(element.clientWidth);
      if (more?.offsetWidth) setMoreWidth(more.offsetWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (more) observer.observe(more);
    return () => observer.disconnect();
  }, [more]);
  const homeRoute = currentView(home);
  const description = describeRoute?.(homeRoute);
  const row = description?.row ?? (isRow(homeRoute.kind) ? homeRoute.kind : 'inbox');
  const homeGlyph = description?.icon ?? (homeRoute.kind === 'start' ? START_WORK_GLYPH : FACTORY_ROW_GLYPHS[row]);
  function itemInfo(tab: WorkspaceTab) {
    const id = tab.key.slice('workItem:'.length);
    const entry = getTabEntry?.(id);
    const steps = tab.history.filter(step => step.kind === 'workItem');
    const route = steps.find(step => step.title) ?? steps[0];
    /* A tab that opens on one of the item's Library pages starts at a step with no title, so that page names it. */
    const name = entry?.item.title ?? route?.title
      ?? tab.history.map(step => describeRoute?.(step)?.workItem?.title).find(Boolean) ?? title(route ?? { kind: 'workItem', id });
    const glyph = WORK_KIND_ICONS[entry?.item.work_kind ?? route?.workKind ?? 'general'];
    const dot = entry?.standing === 'needs_you' || entry?.standing === 'in_progress'
      ? <StateDot state={standingDot(entry.standing)} /> : null;
    return { name, glyph, dot };
  }
  // Keep the dragged element mounted while its empty slot moves through the strip.
  const preview = visible.filter(tab => tab.key !== drag);
  const source = visible.find(tab => tab.key === drag);
  if (source) {
    const at = before === drag ? visible.indexOf(source) : preview.findIndex(tab => tab.key === before);
    preview.splice(at < 0 ? preview.length : at, 0, source);
  }
  function dropPoint(event: DragEvent<HTMLDivElement>, tab: WorkspaceTab) {
    if (tab.key === drag) return before;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX < bounds.left + bounds.width / 2) return tab.key;
    const item = items.indexOf(tab);
    return items.slice(item + 1).find(candidate => candidate.key !== drag)?.key ?? null;
  }
  function finishDrag() {
    setDrag(null);
    setBefore(null);
  }
  return <div className="factory-tabs" ref={strip} role="tablist" aria-label={t('workspace.tabs')}
    data-overflow={overflow.length > 0 || undefined}>
    <button type="button" role="tab" aria-selected={layout.activeTab === home.key}
      aria-label={title(homeRoute)} title={title(homeRoute)} className="factory-tabs__home"
      onClick={() => tabs.focus(home.key)}>
      <Icon of={homeGlyph} size={14} aria-hidden="true" />
    </button>
    {visible.map(tab => {
      const { name, glyph, dot } = itemInfo(tab);
      const selected = tab.key === layout.activeTab;
      return <div key={tab.key} className="factory-tabs__item" data-selected={selected || undefined}
        style={drag ? { order: preview.indexOf(tab) + 1 } : undefined}
        data-dragging={tab.key === drag || undefined}
        draggable onDragStart={event => {
          event.dataTransfer.setData('text/plain', tab.key);
          event.dataTransfer.effectAllowed = 'move';
          setDrag(tab.key);
          setBefore(tab.key);
        }} onDragOver={event => {
          if (!drag) return;
          event.preventDefault();
          setBefore(dropPoint(event, tab));
        }} onDrop={event => {
          if (!drag) return;
          event.preventDefault();
          tabs.move(drag, dropPoint(event, tab));
          finishDrag();
        }} onDragEnd={finishDrag}>
        <button type="button" role="tab" aria-selected={selected} className="factory-tabs__pick"
          aria-label={name} title={name} onClick={() => tabs.focus(tab.key)}>
          <Icon of={glyph} size={14} aria-hidden="true" /><span>{name}</span>{dot}
        </button>
        <button type="button" className="factory-tabs__close" aria-label={t('workspace.closeTab', { title: name })}
          onClick={() => close(tab.key)}><X size={12} /></button>
      </div>;
    })}
    {overflow.length > 0 && <>
      <button type="button" ref={setMore} className="factory-tabs__more" aria-haspopup="menu" aria-expanded={menuOpen}
        style={drag ? { order: preview.length + 1 } : undefined}
        onClick={() => setMenuOpen(!menuOpen)}>{t('workspace.moreTabs', { count: overflow.length })}<ChevronDown size={13} /></button>
      <Menu width={300} popupClassName="factory-tabs__menu" open={menuOpen} anchor={more} align="end" onClose={() => setMenuOpen(false)}
        items={overflow.map(tab => {
          const { name, glyph, dot } = itemInfo(tab);
          return { key: tab.key, label: name, icon: <Icon of={glyph} size={14} />, hint: dot, onClick: () => tabs.focus(tab.key) };
        })} />
    </>}
  </div>;
}
