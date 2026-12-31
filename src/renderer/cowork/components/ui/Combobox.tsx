// `<Combobox>` — searchable, optionally-grouped picker primitive.
//
// Built on Base UI's Combobox in its "input inside popup" shape: the closed
// control is a Select-style trigger; opening it shows a search input pinned
// above a grouped, scrollable list. Base UI owns filtering, keyboard nav
// (arrows/Enter/Esc, typing lands in the search box), focus management, and
// hiding groups whose items all filtered out — we own only the skin, wired
// to the same design tokens as `Select` (whose trigger cva this reuses, so
// the two controls are indistinguishable when closed).
//
// This is a generic primitive: it knows nothing about what it's picking.
// Domain pickers (e.g. `components/ModelSelect`) build the groups, the
// filter, and the trigger adornments, and compose this for the wiring.
//
//   <Combobox
//     value={id}
//     onValueChange={setId}
//     groups={[{ key: 'fruit', name: 'Fruit', items: [{ value: 'a', label: 'Apple' }] }]}
//   />
//
// Group shape:  { key, name, items }  — `name: null` renders unheaded.
// Item shape:   { value, label, disabled?, title?, icon?, tag?, note?, ... }  — extra fields
//   pass through untouched, so domain filters/renderers can read them.
//   `icon` renders before the label; `tag` renders as a compact right-aligned pill on the row (the
//   availability state); `note` renders as muted "(note)" text after the label. Neither
//   touches the label, so search still matches the bare model name and nothing truncates.
//   `info` adds an info icon after the label whose tooltip explains the row, in place of `title`.
//
// Optional hooks for domain pickers:
//   - `filter(item, query, contains)`: replaces the default match on
//     label + value. `contains` is Base UI's locale-aware substring test.
//   - `renderValue(selected)`: replaces the default trigger content
//     (truncated label, or placeholder styling when nothing is selected).
//   - `typedItem`: a last row for the typed text itself, such as
//     "Use 'release'", for a picker that also takes a value it doesn't list.
//     The filter must match it, as the default one does by its value. The
//     caller builds it from `onQueryChange`, which reports the search text,
//     and '' once it clears.
//   - `footer`: a plain React node (not a render function — a domain picker
//     that needs live values, e.g. ModelSelect's effort row, closes over
//     them itself before passing the node down) rendered inside the popup
//     AFTER the scrollable list, below a top divider. It sits outside Base
//     UI's item/filter/keyboard-nav machinery entirely — it is not a
//     `BaseCombobox.Item`/`BaseCombobox.Collection` child, so it never
//     participates in search filtering or arrow-key highlighting, and a
//     click inside it never fires `onValueChange` or closes the popup
//     (that's on the footer's own content to do, e.g. by driving the same
//     `open`/`onOpenChange` the caller passed in). Used for a fixed,
//     always-present row below the model list (ModelSelect's "Effort"
//     footer) rather than another filterable option.

import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useCloseOnFrameFocus } from './useCloseOnFrameFocus';
import { Combobox as BaseCombobox } from '@base-ui/react/combobox';
import { ChevronDown, ChevronsUpDown, Check, Info, Search } from 'lucide-react';
import { Icon } from './Icon';
import { cn } from '../../lib/cn';
import { useNativeOverlay } from '../../lib/nativeOverlay';
import { useTranslation } from '../../../lib/i18n';
import Spinner from './Spinner';
import { Tooltip } from './Tooltip';
import { PickerMenuHeading, triggerVariants, type OpenChangeDetails } from './Select';
import { popupPadding } from './popupPadding';

const CARET_UP_DOWN = <Icon of={ChevronsUpDown} size={12} />;
const CARET_DOWN = <Icon of={ChevronDown} size={12} />;

const CHECK = <Icon of={Check} size={12} />;

const SEARCH = <Icon of={Search} size={14} />;

export type ComboboxItem = {
  value: string;
  label: string;
  disabled?: boolean;
  title?: string;
  /** Explains the row: an info icon after the label, with this as its tooltip. */
  info?: string;
  /** Joins the label in the row's tooltip: "label (note)". */
  note?: string;
  icon?: ReactNode;
  tag?: string;
  action?: ReactNode;
  /** Quiet text beside the name: what the row stands for right now. */
  detail?: string;
  /** Shows `detail` in the warning colour. */
  detailWarning?: boolean;
  [key: string]: unknown;
};

export type ComboboxGroup = {
  key: string;
  name: string | null;
  items: ComboboxItem[];
  className?: string;
};

type TriggerRest = Omit<BaseCombobox.Trigger.Props, 'className' | 'style' | 'children' | 'title' | 'id' | 'disabled' | 'value'>;

export interface ComboboxProps extends TriggerRest {
  value?: string | null;
  onValueChange?: (value: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean, details?: OpenChangeDetails) => void;
  groups?: ComboboxGroup[];
  filter?: (item: ComboboxItem, query: string, contains: (value: string, query: string) => boolean) => boolean;
  renderValue?: (selected: ComboboxItem | null) => ReactNode;
  typedItem?: ComboboxItem | null;
  onQueryChange?: (query: string) => void;
  footer?: ReactNode;
  placeholder?: string;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  menuLabel?: ReactNode;
  emptyText?: string;
  variant?: 'field' | 'unstyled';
  size?: 'sm' | 'md';
  disabled?: boolean;
  loading?: boolean;
  invalid?: boolean;
  ariaLabel?: string;
  title?: string;
  id?: string;
  width?: string | number;
  minWidth?: string | number;
  className?: string;
  style?: CSSProperties;
  zIndex?: number;
  disableAnchorTracking?: boolean;
  /** The trigger's caret: `updown` (the default) for a picker, `down` among menu pills,
   * `none` where the trigger is a button that says what it does. */
  caret?: 'updown' | 'down' | 'none';
  /** Which edge of the trigger the popup lines up with. */
  align?: 'start' | 'end';
  /** The gap between the trigger and the popup, in px. */
  sideOffset?: number;
}

export function Combobox({
  value,
  onValueChange,
  // Optional controlled open state — omit for the usual uncontrolled
  // popup. Lets a caller force-close the popup itself (e.g. a row's own
  // action navigates elsewhere and the popup underneath would otherwise
  // linger open behind whatever that action opens).
  open,
  // Fires on open and on close, same contract as Select — callers refresh
  // their options on open and the popup reconciles in place.
  onOpenChange,
  groups = [],
  filter,
  renderValue,
  typedItem = null,
  onQueryChange,
  footer,
  placeholder: placeholderProp,
  searchPlaceholder: searchPlaceholderProp,
  searchAriaLabel: searchAriaLabelProp,
  menuLabel,
  emptyText: emptyTextProp,
  variant = 'field',
  // The trigger's caret: `updown` for a picker, `down` where the trigger
  // sits among menu pills that draw one down chevron.
  caret = 'updown',
  align = 'start',
  sideOffset = 6,
  size = 'md',
  disabled = false,
  loading = false,
  invalid = false,
  ariaLabel,
  title,
  id,
  width,
  minWidth,
  className,
  style,
  zIndex = 95,
  // Compute the popup's position once at open instead of live-tracking the
  // anchor. For a popup whose own interactions rewrite the anchor's content
  // (ModelSelect: picking a model relabels — and resizes — the trigger pill
  // while the popup stays open), tracking would drag the whole popup
  // sideways to follow the resize. The tradeoff (no repositioning on
  // scroll/resize while open) is fine for a short-lived menu.
  disableAnchorTracking = false,
  ...rest
}: ComboboxProps) {
  const { t } = useTranslation('shell');
  const placeholder = placeholderProp === undefined ? t('ui.combobox.placeholder') : placeholderProp;
  const searchPlaceholder = searchPlaceholderProp === undefined ? t('ui.combobox.search') : searchPlaceholderProp;
  const searchAriaLabel = searchAriaLabelProp === undefined ? t('ui.combobox.search') : searchAriaLabelProp;
  const emptyText = emptyTextProp === undefined ? t('ui.combobox.empty') : emptyTextProp;
  const entries = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  // The controlled selection as an item object (Combobox deals in items,
  // call sites deal in string ids). A value with no matching option still
  // renders on the trigger via a synthesized entry — resilience for when
  // the saved value vanished from the list.
  const selected = useMemo((): ComboboxItem | null => {
    if (value == null) return null;
    // An empty value is a selection only where the list has a row for it.
    return entries.find((o) => o.value === value) || (value === '' ? null : { value, label: String(value) });
  }, [entries, value]);
  const { contains } = BaseCombobox.useFilter();
  /* An open popup counts as an overlay, so the desktop browser pane's
     native view steps aside rather than draw over it. */
  const [popupOpen, setPopupOpen] = useState(false);
  useNativeOverlay(open ?? popupOpen);
  // Controlled or not is decided at mount, as Base UI decides it: a caller
  // that starts uncontrolled and later passes `open` is still ignored.
  const [controlled] = useState(open !== undefined);
  const shownOpen = controlled ? open : popupOpen;
  // A click into the artifact preview (an iframe) is outside the popup too.
  useCloseOnFrameFocus(shownOpen, () => {
    onOpenChange?.(false, { reason: 'frame-focus' });
    setPopupOpen(false);
  });

  return (
    <BaseCombobox.Root
      items={typedItem ? [...groups, { key: 'typed', name: null, items: [typedItem] }] : groups}
      value={selected}
      onInputValueChange={(text) => onQueryChange?.(text)}
      // No null guard needed, unlike Select (ENG-2416): Base UI's Combobox
      // only changes the value on user action, never when the item list
      // shrinks under it. Pinned in Combobox.test.jsx.
      onValueChange={(item) => onValueChange?.(item ? item.value : '')}
      // Controlled either way: by the caller, or by the state Base UI's own
      // changes keep, so a close from outside (the iframe focus) can land.
      open={shownOpen}
      onOpenChange={(next, details) => {
        // The caller may cancel the change, and then the popup stays as it is.
        onOpenChange?.(next, details);
        if (!details?.isCanceled) setPopupOpen(next);
      }}
      isItemEqualToValue={(a, b) => a?.value === b?.value}
      itemToStringLabel={(item) => item?.label ?? ''}
      // Default: match on the display label OR the raw id, across every
      // group at once. Domain pickers override via `filter`.
      filter={(item, query) => (filter
        ? filter(item, query, contains)
        : contains(item?.label ?? '', query) || contains(item?.value ?? '', query))}
      autoHighlight
      disabled={disabled}
      id={id}
    >
      <BaseCombobox.Trigger
        className={cn(variant === 'unstyled' ? null : triggerVariants({ variant, size }), className)}
        aria-label={ariaLabel}
        aria-description={selected?.label ? `Selected: ${selected.label}` : undefined}
        aria-invalid={invalid || undefined}
        aria-busy={loading || undefined}
        title={title}
        style={{ width, minWidth, ...style }}
        {...rest}
      >
        <span className="flex items-center gap-2 min-w-0">
          {renderValue ? renderValue(selected) : (
            <span className={cn('truncate', !selected && 'text-ink-4')}>
              {selected ? selected.label : placeholder}
            </span>
          )}
        </span>
        {(loading || caret !== 'none') && <span className="inline-flex shrink-0 text-ink-3">
          {loading ? <Spinner style={{ color: 'currentColor' }} /> : caret === 'down' ? CARET_DOWN : CARET_UP_DOWN}
        </span>}
      </BaseCombobox.Trigger>
      <BaseCombobox.Portal>
        <BaseCombobox.Backdrop className="fixed inset-0" />
        <BaseCombobox.Positioner
          className="box-border outline-none"
          sideOffset={sideOffset}
          align={align}
          collisionPadding={popupPadding()}
          style={{ zIndex }}
          disableAnchorTracking={disableAnchorTracking}
        >
          <BaseCombobox.Popup
            className={cn(
              // overflow-hidden clips the square-cornered search row to the
              // popup's rounded corners. The 320px floor keeps the longest
              // catalog names on one line under a compact trigger such as the
              // composer's model pill; at 240px they truncated (ENG-2591).
              'flex flex-col overflow-hidden w-[max(var(--anchor-width),380px)] max-w-[var(--available-width)]',
              // Same bordered-popup treatment as Select/Menu. `border-solid`
              // is load-bearing: preflight is disabled, so a bare `border`
              // sets width but leaves style at the UA default `none`.
              'bg-surface border border-solid border-line rounded-[10px] shadow-sh-popup outline-none font-body',
              '[transform-origin:var(--transform-origin)]',
              'data-[open]:animate-scale-in data-[closed]:animate-scale-out',
            )}
          >
            <PickerMenuHeading>{menuLabel}</PickerMenuHeading>
            {/* Search row — pinned; only the list below scrolls. Border
                widths are set per-side: with preflight disabled,
                `border-solid` alone would resurrect the UA's `medium`
                width on the sides `border-b` doesn't touch, drawing a fat
                box around the whole row. */}
            <div className="flex items-center gap-2 px-3 py-2 border-solid border-line border-b border-t-0 border-x-0 text-ink-4">
              {SEARCH}
              <BaseCombobox.Input
                placeholder={searchPlaceholder}
                aria-label={searchAriaLabel}
                className="flex-1 min-w-0 border-0 bg-transparent p-0 outline-none font-body text-13 text-ink placeholder:text-ink-4"
              />
            </div>
            {/* Base UI keeps this root element mounted at all times (needed
                for its live-region announcement), only nulling out the
                children once the list has matches — so with no `empty:`
                guard the padding alone renders as a blank strip above the
                results. `:empty` only matches when there are truly no
                child nodes, which is exactly the has-results case here. */}
            <BaseCombobox.Empty className="empty:p-0 px-3.5 py-2.5 text-sm text-ink-4">
              {emptyText}
            </BaseCombobox.Empty>
            <BaseCombobox.List
              // With a footer present, the list's cap shrinks by the footer's
              // ~40px so the POPUP's total height (list + footer) stays what
              // it was without one. This matters when the footer appears
              // while the popup is already open (ModelSelect: picking a model
              // with effort options mounts the Effort row in place): the
              // composer's popup sits ABOVE its trigger, bottom edge pinned
              // to the anchor, so any growth extends the top edge upward —
              // a visible jump. Constant total height = no jump; the list
              // just scrolls in slightly less room.
              className={cn(
                footer
                  ? 'max-h-[min(280px,calc(var(--available-height,320px)-84px))]'
                  : 'max-h-[min(320px,calc(var(--available-height,320px)-44px))]',
                'overflow-y-auto overscroll-contain py-1 outline-none empty:p-0',
              )}
            >
              {(group) => (
                <BaseCombobox.Group key={group.key} items={group.items} className={group.className}>
                  {group.name && (
                    <BaseCombobox.GroupLabel className="pt-2 px-3.5 pb-[3px] text-sm text-ink-4 select-none">
                      {group.name}
                    </BaseCombobox.GroupLabel>
                  )}
                  <BaseCombobox.Collection>
                    {(item) => (
                      <BaseCombobox.Item
                        key={item.value}
                        value={item}
                        disabled={item.disabled}
                        aria-description={item.description ?? item.info}
                        title={item.info ? undefined : item.title ?? (typeof item.label === 'string' ? (item.note ? `${item.label} (${item.note})` : item.label) : undefined)}
                        className={cn(
                          'grid items-center gap-1.5',
                          // A row with a `detail` keeps its short name whole
                          // and lets the detail take, and give up, the room.
                          item.detail ? 'grid-cols-[16px_auto_minmax(0,1fr)]'
                            : (item.icon || item.tag || item.action) ? 'grid-cols-[16px_1fr_auto]' : 'grid-cols-[16px_1fr]',
                          'w-[calc(100%-8px)] mx-1 px-2.5 py-2 rounded-[5px]',
                          'text-13 text-ink-2 cursor-pointer select-none outline-none box-border',
                          'data-[highlighted]:bg-surface-2',
                          'data-[disabled]:opacity-55 data-[disabled]:cursor-not-allowed',
                        )}
                      >
                        <span className={cn('inline-flex justify-center', item.icon ? 'text-ink-3' : 'text-accent')}>
                          {item.icon || <BaseCombobox.ItemIndicator>{CHECK}</BaseCombobox.ItemIndicator>}
                        </span>
                        {/* One line: a long name ends in an ellipsis and
                            shows in full on hover (the row's title). The
                            popup is wide enough that a locked row's tag
                            plus action still leaves room for the name. */}
                        <span className="flex min-w-0 items-center gap-1">
                          <span className="min-w-0 truncate whitespace-nowrap">
                            {item.label}
                            {item.note && <span className="text-ink-4"> ({item.note})</span>}
                          </span>
                          {item.info && (
                            <Tooltip content={item.info} side="right">
                              <span className="inline-flex shrink-0 text-ink-4 hover:text-ink-2" data-testid="combobox-item-info" aria-hidden="true">
                                <Icon of={Info} size={12} />
                              </span>
                            </Tooltip>
                          )}
                        </span>
                        {(item.icon || item.tag || item.action || item.detail) && (
                          <span className={cn('flex items-center gap-1.5', item.detail ? 'min-w-0 justify-end' : 'shrink-0')}>
                            {/* What the row stands for right now (Model
                                Router: the model it will run), quiet beside
                                its name, ending in an ellipsis if long. */}
                            {item.detail && (
                              <span className={cn('min-w-0 truncate text-sm', item.detailWarning ? 'text-warning-text' : 'text-ink-4')}>
                                {item.detail}
                              </span>
                            )}
                            {item.tag && (
                              <span className="rounded-full border border-line px-2 py-[1px] text-xs leading-[15px] text-ink-4 select-none">
                                {item.tag}
                              </span>
                            )}
                            {/* A per-item trailing action (e.g. a settings
                                shortcut) — a plain React node so the caller
                                owns its own onClick (must stopPropagation,
                                or the click also selects this item). */}
                            {item.action}
                            {item.icon && (
                              <span className="inline-flex text-accent">
                                <BaseCombobox.ItemIndicator>{CHECK}</BaseCombobox.ItemIndicator>
                              </span>
                            )}
                          </span>
                        )}
                      </BaseCombobox.Item>
                    )}
                  </BaseCombobox.Collection>
                </BaseCombobox.Group>
              )}
            </BaseCombobox.List>
            {/* Trailing footer slot — plain content, NOT a BaseCombobox.Item,
                so it never enters the list's filter/highlight/keyboard-nav
                machinery. Top border mirrors the search row's `border-b`
                convention (same reasoning: `border-solid` is load-bearing
                with preflight disabled). */}
            {footer && (
              // fade-in covers the mid-open appearance case (ModelSelect's
              // Effort row mounting on a model pick) — opacity only, so it
              // adds no motion on top of the list's height rebalancing above.
              <div className="border-solid border-line border-t border-b-0 border-x-0 animate-fade-in">
                {footer}
              </div>
            )}
          </BaseCombobox.Popup>
        </BaseCombobox.Positioner>
      </BaseCombobox.Portal>
    </BaseCombobox.Root>
  );
}

export default Combobox;
