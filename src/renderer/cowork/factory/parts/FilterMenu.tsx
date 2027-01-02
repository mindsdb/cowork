/*
 * The filter menu: the 28px funnel button at the pills row's right end, and
 * the popover it opens. The popover first lists the properties, each a 28px
 * row with its 14px icon and name. Picking a flag property, such as "Has
 * PR", sets it and closes. Picking a value property shows its values in the
 * same popover: a 30px search field, "Kind…", that narrows them by label,
 * then a 28px row per value with a 15px checkbox, the value's icon when it
 * has one, its label and its count, muted, at the right end. A check or an
 * uncheck calls back at once and keeps the popover open. The popover is
 * 230px wide, 12px round, on the panel surface, with 6px of padding.
 *
 * One popover serves the funnel, the filter bar's "+" and each chip's values
 * (FilterBar.tsx). useFilterMenu keeps which one opened it and at which page,
 * and the screen hands the same state to both parts. A screen builds one
 * FilterSet and spreads it into both:
 *
 *   const menu = useFilterMenu();
 *   const filters: FilterSet = {
 *     properties: [
 *       { id: 'kind', label: t('kind'), icon: Tag, kind: 'values', selected: kinds,
 *         options: [{ value: 'feature', label: 'Feature', icon: <Icon of={Sparkles} size={12} />, count: 1 }] },
 *       { id: 'pr', label: t('hasPr'), icon: GitPullRequest, kind: 'flag', set: hasPr },
 *     ],
 *     onToggleValue: (id, value) => …, onSetFlag: id => …, onRemove: id => …, onClear: () => …,
 *   };
 *   <PillsRow actions={<FilterMenu menu={menu} {...filters} />}>…</PillsRow>
 *   {anyFilterSet(filters.properties) && <FilterBar menu={menu} {...filters} />}
 *
 * The keys: the arrow keys, Home and End move through the field and the
 * rows, Space or Enter checks the row in focus, typing on a row goes back to
 * the field, and Escape or a press outside closes the popover.
 */
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Popover } from '@base-ui/react/popover';
import { Check, Funnel, type LucideIcon } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { useNativeOverlay } from '../../lib/nativeOverlay';
import './parts.css';
import { popupPadding } from '../../components/ui/popupPadding';

export interface FilterOption {
  value: string;
  label: string;
  /* A 12px mark drawn before the label, in the menu and in the chip. */
  icon?: ReactNode;
  /* How many items carry this value, shown muted at the row's right end. */
  count: number;
}

export interface ValueFilterProperty {
  id: string;
  label: string;
  icon: LucideIcon;
  kind: 'values';
  options: readonly FilterOption[];
  /* The checked values, in the order the chip names them. */
  selected: readonly string[];
}

export interface FlagFilterProperty {
  id: string;
  label: string;
  icon: LucideIcon;
  kind: 'flag';
  set: boolean;
}

export type FilterProperty = ValueFilterProperty | FlagFilterProperty;

/* Everything a screen hands the filter menu and the filter bar. */
export interface FilterSet {
  properties: readonly FilterProperty[];
  /* Checks the value when it is unchecked, and unchecks it when it is checked. */
  onToggleValue: (propertyId: string, value: string) => void;
  onSetFlag: (propertyId: string) => void;
  onRemove: (propertyId: string) => void;
  onClear: () => void;
}

/* Whether a property shows a chip: a value property with a checked value, or a set flag. */
export function filterIsSet(property: FilterProperty): boolean {
  return property.kind === 'flag' ? property.set : property.selected.length > 0;
}

export function anyFilterSet(properties: readonly FilterProperty[]): boolean {
  return properties.some(filterIsSet);
}

/* The popover's state: whether it is open, the button it hangs from, and the
   property whose values it shows first, or null for the property list. */
export interface FilterMenuState {
  open: boolean;
  anchor: HTMLElement | null;
  start: string | null;
  /* Counts the opens, so each open starts on its own page with an empty search. */
  opens: number;
  show: (anchor: HTMLElement, start: string | null) => void;
  close: () => void;
  /* FilterMenu hands its funnel button here. */
  setFunnel: (button: HTMLButtonElement | null) => void;
  /* Moves focus to the funnel, before a change removes the control in focus,
     as clearing the last chip removes the filter bar. */
  focusFunnel: () => void;
}

export function useFilterMenu(): FilterMenuState {
  const [state, setState] = useState({ open: false, anchor: null as HTMLElement | null, start: null as string | null, opens: 0 });
  const show = useCallback((anchor: HTMLElement, start: string | null) => {
    setState(previous => ({ open: true, anchor, start, opens: previous.opens + 1 }));
  }, []);
  const close = useCallback(() => setState(previous => (previous.open ? { ...previous, open: false } : previous)), []);
  const funnel = useRef<HTMLButtonElement | null>(null);
  const setFunnel = useCallback((button: HTMLButtonElement | null) => { funnel.current = button; }, []);
  const focusFunnel = useCallback(() => funnel.current?.focus(), []);
  return { ...state, show, close, setFunnel, focusFunnel };
}

export interface FilterMenuProps extends Pick<FilterSet, 'properties' | 'onToggleValue' | 'onSetFlag'> {
  menu: FilterMenuState;
  /* The filters can't change now, as while a saved view can't be read or saved. */
  disabled?: boolean;
}

/* The funnel button, filled while a filter is set or its popover is open,
   and the popover itself. */
export function FilterMenu({ menu, disabled = false, ...filters }: FilterMenuProps) {
  const { t } = useTranslation('factory');
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const { setFunnel } = menu;
  const ref = useCallback((element: HTMLButtonElement | null) => {
    setButton(element);
    setFunnel(element);
  }, [setFunnel]);
  return (
    <>
      <Button ref={ref} icon variant="subtle" size="sm" toggle aria-label={t('parts.filter.filter')}
        data-active={anyFilterSet(filters.properties) || undefined} aria-haspopup="dialog"
        aria-expanded={menu.open && button !== null && menu.anchor === button} disabled={disabled}
        onClick={event => menu.show(event.currentTarget, null)}>
        <Icon of={Funnel} size={16} className="factory-pills-row__icon" />
      </Button>
      <FilterPopover menu={menu} {...filters} />
    </>
  );
}

/*
 * A clear layer over the window, under the popover, that closes it on a
 * press. It does what components/ui/OutsidePressLayer.tsx does, which has no
 * type declarations for a TypeScript file to import: Base UI's own outside
 * press never hears a press in an iframe or on Electron's drag region, and a
 * press on the funnel lands here, so it closes the popover rather than
 * opening it again.
 */
export function PressOutside({ onPress }: { onPress: () => void }) {
  useNativeOverlay(true);
  return createPortal(
    <div className="factory-filter-outside" role="presentation" onMouseDown={onPress} />,
    document.body,
  );
}

type Anchor = Element | { getBoundingClientRect: () => DOMRect } | null;

/* The popover alone, for a screen that opens it from buttons of its own. */
export function FilterPopover({ menu, properties, onToggleValue, onSetFlag }: FilterMenuProps) {
  const { t } = useTranslation('factory');
  /* Unchecking a chip's last value removes the chip the popover hangs from,
     so the popover stays where that chip last was. */
  const lastRect = useRef<DOMRect | null>(null);
  const anchor = (): Anchor => {
    const element = menu.anchor;
    if (element?.isConnected) {
      lastRect.current = element.getBoundingClientRect();
      return element;
    }
    const rect = lastRect.current;
    return rect ? { getBoundingClientRect: () => rect } : null;
  };
  const { close } = menu;
  return (
    <>
      {menu.open && <PressOutside onPress={close} />}
      <Popover.Root open={menu.open} onOpenChange={next => { if (!next) close(); }}>
        <Popover.Portal>
          <Popover.Positioner anchor={anchor} side="bottom" align="start" sideOffset={5} collisionPadding={popupPadding()} style={{ zIndex: 90 }}>
            <Popover.Popup className="factory-popup factory-filter-popup" aria-label={t('parts.filter.filter')} onKeyDown={moveFocus}
              finalFocus={() => (menu.anchor?.isConnected ? menu.anchor : true)}>
              <FilterPanel key={menu.opens} start={menu.start} properties={properties} onToggleValue={onToggleValue}
                onPickFlag={id => { onSetFlag(id); close(); }} />
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
}

interface FilterPanelProps extends Pick<FilterSet, 'properties' | 'onToggleValue'> {
  start: string | null;
  onPickFlag: (propertyId: string) => void;
}

const ROW = '[data-filter-row]';

/* The arrow keys, Home and End move focus along the field and the rows
   (`data-filter-row`). In the field, Home and End keep moving the caret. */
export function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const inField = event.target instanceof HTMLInputElement;
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ROW));
  const at = rows.indexOf(event.target as HTMLElement);
  let next: number;
  if (event.key === 'ArrowDown') next = Math.min(at + 1, rows.length - 1);
  else if (event.key === 'ArrowUp') next = Math.max(at - 1, 0);
  else if (event.key === 'Home' && !inField) next = 0;
  else if (event.key === 'End' && !inField) next = rows.length - 1;
  else {
    /* A letter typed on a row goes to the search field. */
    const field = event.currentTarget.querySelector('input');
    if (!inField && field && event.key.length === 1 && event.key !== ' ' && !event.metaKey && !event.ctrlKey && !event.altKey) field.focus();
    return;
  }
  event.preventDefault();
  rows[next]?.focus();
}

function FilterPanel({ start, properties, onToggleValue, onPickFlag }: FilterPanelProps) {
  const [page, setPage] = useState(start);
  const property = properties.find((candidate): candidate is ValueFilterProperty => candidate.id === page && candidate.kind === 'values');
  return (
    <div className="factory-filter-menu">
      {property
        ? <ValueList property={property} onToggleValue={onToggleValue} />
        : properties.map(candidate => (
          <button key={candidate.id} type="button" className="factory-filter-menu__row" data-filter-row
            onClick={() => (candidate.kind === 'flag' ? onPickFlag(candidate.id) : setPage(candidate.id))}>
            <Icon of={candidate.icon} size={14} className="factory-filter-menu__icon" />
            <span className="factory-filter-menu__label">{candidate.label}</span>
          </button>
        ))}
    </div>
  );
}

function ValueList({ property, onToggleValue }: { property: ValueFilterProperty } & Pick<FilterSet, 'onToggleValue'>) {
  const { t } = useTranslation('factory');
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  /* A pick in the property list lands here with the field ready for typing. */
  useEffect(() => field.current?.focus(), []);
  const needle = query.trim().toLocaleLowerCase();
  const shown = property.options.filter(option => option.label.toLocaleLowerCase().includes(needle));
  const placeholder = t('parts.filter.searchPlaceholder', { property: property.label });
  return (
    <>
      <input ref={field} type="text" className="factory-filter-menu__search" data-filter-row value={query}
        placeholder={placeholder} aria-label={placeholder} aria-controls={id} autoComplete="off" spellCheck={false}
        onChange={event => setQuery(event.target.value)} />
      <div id={id} role="group" aria-label={property.label} className="factory-filter-menu__options">
        {shown.map((option, index) => {
          const checked = property.selected.includes(option.value);
          const countId = `${id}-count-${index}`;
          return (
            <button key={option.value} type="button" role="checkbox" aria-checked={checked} aria-describedby={countId}
              className="factory-filter-menu__row" data-filter-row onClick={() => onToggleValue(property.id, option.value)}>
              <span className="factory-filter-menu__check" aria-hidden="true">
                {checked && <Icon of={Check} size={12} />}
              </span>
              {option.icon && <span className="factory-filter-menu__option-icon" aria-hidden="true">{option.icon}</span>}
              <span className="factory-filter-menu__label">{option.label}</span>
              <span id={countId} className="factory-filter-menu__count" aria-hidden="true">{option.count}</span>
            </button>
          );
        })}
        {shown.length === 0 && <p className="factory-filter-menu__empty">{t('parts.filter.noValues')}</p>}
      </div>
    </>
  );
}
