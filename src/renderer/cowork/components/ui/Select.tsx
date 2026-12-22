// `<Select>` — token-skinned dropdown select built on Base UI.
//
// Why a library here: the hand-rolled selects across the app were either
// bare native `<select>` elements (inconsistent padding/chevron per call
// site) or a "transparent `<select>` overlaid on a styled pill" trick
// (ConnectorPicker's `SelectPill`) that fakes a custom look while keeping
// the OS popup — fine
// until you want consistent styling, real keyboard support, or a divider
// between options. Base UI's Select gives us a fully custom, accessible
// popup (arrow keys, typeahead, focus management) while we own only the
// skin, wired to the same design tokens (`bg-surface`, `text-ink-2`,
// `border-line`, …) the rest of the app uses.
//
// Styled with `cva` + `cn()` + Tailwind's `data-[]:`/`aria-[]:` arbitrary
// variants — the pattern `Switch.tsx`/`Checkbox.tsx` already established
// for skinning Base UI's data-attribute-driven states (highlighted,
// disabled, selected, open/closed). Not a runtime-injected stylesheet:
// Tailwind's own pipeline sees and processes every class here, same as
// any other component.
//
// API is options-array driven (mirrors `Menu`'s `items` prop) rather than
// compound children — nearly every call site already builds its options
// via `.map()` over an existing list, so handing in that array is less
// code than wrapping each entry in a `<Select.Item>`.
//
//   <Select
//     value={sortBy}
//     onValueChange={setSortBy}
//     options={[
//       { value: 'name', label: 'Name' },
//       { value: 'date', label: 'Date' },
//       { separator: true },
//       { value: 'x', label: 'X', disabled: true },
//     ]}
//   />
//
// Option shape: { value, label, disabled?, title?, icon?, meta?, textClassName?,
// metaClassName?, pinned? }. `meta` sits at the row's right, before the check;
// `textClassName` and `metaClassName` restyle the label's and the meta's boxes.
// `pinned` on the last entries (a separator and an option) keeps them at the
// list's foot while the rest scrolls, still options the arrow keys reach. `icon` is an
// optional leading glyph shown in the open list only (not echoed into the
// closed trigger, which renders just the label via `<Select.Value>`) — use it
// to set a mode entry like "All projects" apart from the real options beneath
// it. `{ separator: true }` renders a divider. `{ group, options }` renders a
// labeled group (only used if a call site needs it — none currently do).
//
// Three visual variants:
//   - `variant="field"` (default) — full-width bordered control, matches
//     the form fields it replaces (settings-select, channels-input, etc).
//   - `variant="pill"` — compact "Label: value ⌄" control, replaces the
//     SelectPill / customize-select overlay trick used for sort/filter.
//   - `variant="unstyled"` — wiring only, for domain controls that use an
//     established trigger treatment such as Composer's `meta-pill`.

import { cloneElement, useId, useMemo, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { useCloseOnFrameFocus } from './useCloseOnFrameFocus';
import { Select as BaseSelect } from '@base-ui/react/select';
import { ChevronDown, ChevronsUpDown, Check } from 'lucide-react';
import { Icon } from './Icon';
import { cva } from 'class-variance-authority';
import { cn } from '../../lib/cn';
import { useNativeOverlay } from '../../lib/nativeOverlay';
import { useTranslation } from '../../../lib/i18n';
import Spinner from './Spinner';

// Exported for Combobox, which renders a popup-based trigger that
// must look identical to a Select trigger (same tokens, same variants).
export const triggerVariants = cva(
  [
    'inline-flex items-center justify-between gap-[10px]',
    // `border-solid` is load-bearing, not redundant: preflight is disabled
    // (tailwind.config.js), so nothing resets the trigger `<button>`'s UA
    // default `border-style: outset`. Tailwind's `border` sets only width,
    // `border-line` only color — without this the 1px border renders
    // beveled/uneven instead of a clean line.
    'font-body bg-surface border border-solid border-line rounded-[var(--r)] text-ink',
    'cursor-pointer outline-none box-border',
    '[transition:border-color_var(--dur-hover)_ease,box-shadow_var(--dur-hover)_ease]',
    'hover:border-line-2',
    'focus-visible:border-accent focus-visible:shadow-[var(--ring)]',
    'data-[disabled]:opacity-55 data-[disabled]:cursor-not-allowed',
    'aria-[invalid=true]:border-[var(--danger)] aria-[invalid=true]:shadow-[0_0_0_1px_var(--danger)]',
  ],
  {
    variants: {
      variant: {
        field: 'w-full px-[10px] py-[7px] text-[13px]',
        pill: 'rounded-[7px] px-[11px] py-[7px] bg-surface-2 text-ink-2 text-[12.5px]',
        // Borderless until hover: for display controls (sort) beside filter pills.
        quiet: 'gap-[6px] rounded-[7px] px-[9px] py-[7px] bg-transparent border-transparent text-ink-3 text-[12.5px] hover:border-transparent hover:bg-surface-2',
      },
      size: {
        md: '',
        sm: '',
      },
    },
    compoundVariants: [
      // Only the field variant has a distinct "sm" size — a pill's size
      // is fixed regardless of `size` (matches the original hand-rolled
      // SelectPill, which never took a size prop).
      { variant: 'field', size: 'sm', class: 'px-[8px] py-[5px] text-[12px]' },
    ],
    defaultVariants: { variant: 'field', size: 'md' },
  },
);

export function PickerMenuHeading({ children }: { children?: ReactNode }) {
  if (!children) return null;
  return (
    <div className="px-[14px] pt-[9px] pb-[5px] text-[10.5px] font-semibold leading-[16px] text-ink-4 select-none">
      {children}
    </div>
  );
}

const CHEVRON_DOWN = <Icon of={ChevronDown} size={12} />;
const CARET_UP_DOWN = <Icon of={ChevronsUpDown} size={12} />;

const CHECK = <Icon of={Check} size={12} />;

// Flattens the options tree (unwrapping groups, dropping separators) into
// the `{ value, label }` pairs Base UI's Root `items` prop wants — that's
// what lets `<Select.Value>` resolve the selected item's label instead of
// echoing back the raw value.
export interface SelectOption {
  value?: string;
  label?: ReactNode;
  triggerLabel?: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  disabled?: boolean;
  title?: string;
  icon?: ReactNode;
  separator?: boolean;
  group?: string;
  options?: SelectOption[];
  /** Classes for the box that holds the label, merged over its own. */
  textClassName?: string;
  /** Classes for the meta's box, merged over its own. */
  metaClassName?: string;
  /** On the last entries: kept at the list's foot while the rest scrolls. */
  pinned?: boolean;
}

/** Why the popup opened or closed: Base UI's reason, or 'frame-focus'. */
export interface OpenChangeDetails {
  reason?: string;
  isCanceled?: boolean;
}

function flattenForLabels(options: readonly (SelectOption | null | undefined | false)[]): { value: string | undefined; label: ReactNode }[] {
  const out: { value: string | undefined; label: ReactNode }[] = [];
  for (const opt of options) {
    if (!opt || opt.separator) continue;
    if (Array.isArray(opt.options)) {
      out.push(...flattenForLabels(opt.options));
      continue;
    }
    out.push({ value: opt.value, label: opt.triggerLabel ?? opt.label });
  }
  return out;
}

type MaybeOption = SelectOption | null | undefined | false;

// The options with the trailing `pinned` entries split off, for the list's foot.
function splitPinned(options: readonly MaybeOption[]): [SelectOption[], SelectOption[]] {
  const shown = options.filter((opt): opt is SelectOption => !!opt);
  let start = shown.length;
  while (start > 0 && shown[start - 1].pinned) start -= 1;
  return [shown.slice(0, start), shown.slice(start)];
}

function renderOptions(options: readonly MaybeOption[], itemClassName?: string): ReactNode[] {
  return options.filter((opt): opt is SelectOption => !!opt).map((opt, i) => {
    if (opt.separator) {
      return <BaseSelect.Separator key={`sep-${i}`} className="h-px bg-line my-[4px]" />;
    }

    if (Array.isArray(opt.options)) {
      return (
        <BaseSelect.Group key={opt.group ?? i}>
          <BaseSelect.GroupLabel className="section-label pt-[6px] px-[14px] pb-[2px]">
            {opt.group}
          </BaseSelect.GroupLabel>
          {renderOptions(opt.options, itemClassName)}
        </BaseSelect.Group>
      );
    }

    return (
      <BaseSelect.Item
        key={opt.value}
        value={opt.value}
        disabled={opt.disabled}
        title={opt.title}
        className={cn(
          'group flex items-center gap-[8px]',
          'w-[calc(100%-8px)] mx-[4px] px-[10px] py-[8px] rounded-[5px]',
          'text-[13px] text-ink-2 cursor-pointer select-none outline-none box-border',
          'data-[highlighted]:bg-surface-2',
          'data-[disabled]:opacity-55 data-[disabled]:cursor-not-allowed',
          itemClassName,
        )}
      >
        {opt.icon && (
          <span className="inline-flex shrink-0 text-ink-3">{opt.icon}</span>
        )}
        <BaseSelect.ItemText className={cn('flex-1 min-w-0', opt.textClassName)}>
          <span className="block truncate">{opt.label}</span>
          {opt.description && (
            <span className="block mt-[2px] truncate text-[11px] leading-[14px] font-normal text-ink-4">
              {opt.description}
            </span>
          )}
        </BaseSelect.ItemText>
        {opt.meta && (
          <span className={cn('inline-flex shrink-0 text-[10.5px] text-ink-4', opt.metaClassName)}>{opt.meta}</span>
        )}
        <span className="inline-flex shrink-0 text-accent invisible group-data-[selected]:visible">
          <BaseSelect.ItemIndicator>{CHECK}</BaseSelect.ItemIndicator>
        </span>
      </BaseSelect.Item>
    );
  });
}

type TriggerRest = Omit<BaseSelect.Trigger.Props, 'className' | 'style' | 'children' | 'title' | 'id' | 'disabled' | 'value'>;

export interface SelectProps extends TriggerRest {
  value?: string;
  onValueChange?: (value: string) => void;
  open?: boolean;
  onOpenChange?: (open: boolean, details?: OpenChangeDetails) => void;
  options?: readonly (SelectOption | null | undefined | false)[];
  placeholder?: ReactNode;
  variant?: 'field' | 'pill' | 'quiet' | 'unstyled';
  size?: 'md' | 'sm';
  disabled?: boolean;
  loading?: boolean;
  invalid?: boolean;
  label?: string;
  menuLabel?: ReactNode;
  leading?: ReactNode;
  ariaLabel?: string;
  title?: string;
  id?: string;
  name?: string;
  width?: number | string;
  minWidth?: number | string;
  menuMinWidth?: number | string;
  className?: string;
  style?: CSSProperties;
  zIndex?: number;
  /** Drawn after the value, before the chevron. */
  trailing?: ReactNode;
  'aria-describedby'?: string;
  /** false: the pill shows no "Label:" prefix; ariaLabel still names it. */
  showLabel?: boolean;
  /** An element under the options, such as a note on what a pick does, which
   *  takes the id the list's aria-describedby names; renders nothing when unset. */
  menuFooter?: ReactElement<{ id?: string }>;
  /** A fixed width for the popup. */
  menuWidth?: number | string;
  /** A cap on the popup's height in px; a short window makes it shorter still. */
  menuMaxHeight?: number;
  /** The popup stays on its side of the trigger and never covers it. */
  menuKeepSide?: boolean;
  /** Classes every option row adds over the defaults. */
  menuItemClassName?: string;
  /** Where the popup lines up along its trigger; unset keeps it centered. */
  menuAlign?: 'start' | 'center' | 'end';
}

export function Select({
  value,
  onValueChange,
  // Optional controlled open state — omit for the usual uncontrolled popup
  // (Base UI manages it internally). Lets a caller force the popup open,
  // e.g. EffortSelect (ENG-1940) auto-opening itself the moment a model
  // with effort levels is picked.
  open,
  // Fires on open and on close. For a caller that wants to refresh `options`
  // when the popup opens; the popup opens straight away either way, so the
  // new options land in place rather than gating the open on a fetch.
  onOpenChange,
  options = [],
  placeholder,
  // "field" = full-width bordered control (form fields).
  // "pill"  = compact "Label: value ⌄" control (sort/filter selectors).
  variant = 'field',
  size = 'md',
  disabled = false,
  // Swaps the chevron for a spinner — for a caller re-fetching `options`
  // (e.g. on open) so the trigger reflects "still loading" instead of
  // silently showing possibly-stale data for the fetch's duration.
  loading = false,
  // Sets aria-invalid + a danger-tinted ring on the trigger.
  invalid = false,
  // Pill-variant prefix, e.g. "Sort by". Falls back to `ariaLabel` when
  // omitted so a pill always has an accessible name.
  label,
  // false: a pill whose value names itself, such as a model, shows no prefix.
  // `ariaLabel` still names the trigger.
  showLabel = true,
  // Optional identity shown only inside the open popup. Composer controls
  // use this to stay terse when closed without making a menu ambiguous.
  menuLabel,
  // An element drawn under the list inside the popup, such as a note on what
  // a pick does. It takes the id the list's aria-describedby names, so a
  // screen reader reads it with the list. Unset draws nothing.
  menuFooter,
  // Quiet-variant icon before the value (the sort arrows).
  leading,
  // Drawn after the value, before the chevron, such as a "Suggested" tag.
  trailing,
  ariaLabel,
  title,
  id,
  name,
  width,
  minWidth,
  // Floor for the popup's width, for a compact trigger whose menu carries
  // descriptions or metas. The popup otherwise matches the trigger's width.
  menuMinWidth,
  // A fixed width for the popup, which then neither grows with its options
  // nor shrinks below it.
  menuWidth,
  // A cap on the popup's height in px. The room the window leaves can only
  // make it shorter.
  menuMaxHeight,
  // The popup stays on its side of the trigger and never covers it; a short
  // window makes it shorter. Off, the popup flips to the side with more room.
  menuKeepSide = false,
  // Classes every option row adds over the defaults, e.g. a denser padding.
  menuItemClassName,
  // Where the popup lines up along its trigger: 'start' hangs it from the
  // trigger's left edge. Unset keeps Base UI's default, centered.
  menuAlign,
  className,
  style,
  zIndex = 95,
  // Escape hatch — forwarded straight to the trigger button (e.g.
  // `aria-describedby` to associate an inline error message).
  ...rest
}: SelectProps) {
  const { t } = useTranslation('shell');
  const itemsForLabels = useMemo(() => flattenForLabels(options), [options]);
  const selectedLabel = itemsForLabels.find((item) => item.value === value)?.label;
  /* An open popup counts as an overlay, so the desktop browser pane's
     native view steps aside rather than draw over it. */
  const [popupOpen, setPopupOpen] = useState(false);
  useNativeOverlay(open ?? popupOpen);
  // Controlled or not is decided at mount, as Base UI decides it: a caller
  // that starts uncontrolled and later passes `open` is still ignored.
  const [controlled] = useState(open !== undefined);
  const footerId = useId();
  const footer = menuFooter ? cloneElement(menuFooter, { id: footerId }) : null;
  const shownOpen = controlled ? open : popupOpen;
  const [scrolled, pinned] = useMemo(() => splitPinned(options), [options]);
  const popupStyle: CSSProperties = {
    ...(menuWidth !== undefined && { width: menuWidth, minWidth: menuWidth }),
    ...(menuMinWidth !== undefined && { minWidth: menuMinWidth }),
    ...(menuMaxHeight !== undefined && { maxHeight: `min(${menuMaxHeight}px, var(--available-height, ${menuMaxHeight}px))` }),
  };
  // A click into the artifact preview (an iframe) is outside the popup too.
  useCloseOnFrameFocus(shownOpen, () => {
    onOpenChange?.(false, { reason: 'frame-focus' });
    setPopupOpen(false);
  });

  return (
    <BaseSelect.Root
      value={value}
      items={itemsForLabels}
      // Base UI ≥ 1.7 emits null when the selected value leaves a shrinking
      // option list. A user can't pick null from a listbox, so never forward it.
      onValueChange={(next) => { if (next != null) onValueChange?.(next); }}
      // Controlled either way, so a close from outside (the iframe focus) lands.
      open={shownOpen}
      onOpenChange={(next, details) => {
        // The caller may cancel the change, and then the popup stays as it is.
        onOpenChange?.(next, details);
        if (!details?.isCanceled) setPopupOpen(next);
      }}
      disabled={disabled}
      id={id}
      name={name}
    >
      <BaseSelect.Trigger
        // "unstyled" (mirrors Combobox.tsx, which shares this cva) skips the
        // field/pill trigger classes entirely so a caller's own className is
        // the sole visual definition — e.g. EffortSelect's `meta-pill`
        // (ENG-1940), which needs to look identical to ModelSelect's pill
        // next to it and would otherwise fight the pill-variant classes.
        className={cn(variant === 'unstyled' ? null : triggerVariants({ variant, size }), className)}
        aria-label={ariaLabel || label}
        aria-description={(typeof selectedLabel === 'string' || typeof selectedLabel === 'number')
          ? t('ui.select.selected', { label: String(selectedLabel) })
          : undefined}
        aria-invalid={invalid || undefined}
        // The spinner that replaces the chevron is aria-hidden, so without
        // this a screen-reader user gets no signal that a click is being
        // worked on and the popup just hasn't opened yet.
        aria-busy={loading || undefined}
        title={title}
        style={{ width, minWidth, ...style }}
        {...rest}
      >
        {variant === 'quiet' && leading && <span className="inline-flex shrink-0 text-ink-4">{leading}</span>}
        {variant === 'pill' && showLabel && (label || ariaLabel) && (
          <span className="text-ink-4 text-[11.5px]">{label || ariaLabel}:</span>
        )}
        {/* Base UI stamps `data-placeholder` on this span when nothing is
            selected — mute it to `text-ink-4` so an unselected control reads as
            a prompt, not a value (matches Combobox's `placeholder:text-ink-4`).
            Without this the placeholder inherited full-strength `text-ink` and
            looked identical to a real selection. */}
        <BaseSelect.Value placeholder={placeholder === undefined ? t('ui.select.placeholder') : placeholder} className="truncate data-[placeholder]:text-ink-4" />
        {trailing}
        <BaseSelect.Icon className="inline-flex shrink-0 text-ink-3">
          {loading
            ? <Spinner style={{ color: 'currentColor' }} />
            : variant === 'unstyled' ? CARET_UP_DOWN : CHEVRON_DOWN}
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Backdrop className="fixed inset-0" />
        <BaseSelect.Positioner
          className="box-border outline-none"
          sideOffset={6}
          alignItemWithTrigger={false}
          {...(menuAlign && { align: menuAlign })}
          {...(menuKeepSide && { collisionAvoidance: { side: 'none', fallbackAxisSide: 'none' } })}
          style={{ zIndex }}
        >
          <BaseSelect.Popup
            style={popupStyle}
            className={cn(
              'min-w-[var(--anchor-width,_160px)] max-h-[var(--available-height,_320px)] overflow-y-auto',
              // With a pinned foot the heading and the foot stay put and only the rows between them scroll.
              pinned.length > 0 && 'flex flex-col overflow-y-hidden',
              // Bordered popup matching Menu's look (same var(--surface) bg,
              // 1px var(--line) border, 10px radius). `border-solid` is
              // load-bearing, not redundant: preflight is disabled, so a bare
              // `border` on this <div> sets width but leaves border-style at
              // the UA default `none` — which forces the used border-width to
              // 0, i.e. no border renders at all. Without the border a
              // borderless popup on the light Settings surface has only the
              // soft shadow-sh-popup to separate it from the background, and
              // its top edge all but vanishes. (When ENG-790 lands it drops
              // borders from every popup — Menu and Select together — so
              // matching Menu today keeps the two in lockstep either way.)
              'bg-surface border border-solid border-line rounded-[10px] shadow-sh-popup py-[4px] outline-none font-body',
              '[transform-origin:var(--transform-origin)]',
              'data-[open]:animate-scale-in data-[closed]:animate-scale-out',
            )}
          >
            <PickerMenuHeading>{menuLabel}</PickerMenuHeading>
            {/* ariaLabel names the list as it names the trigger, and the footer describes the list. */}
            <BaseSelect.List aria-label={ariaLabel} aria-describedby={footer ? footerId : undefined}
              className={pinned.length > 0 ? 'flex min-h-0 flex-1 flex-col' : undefined}>
              {pinned.length > 0 ? (
                <>
                  {/* The keys scroll the active row into view inside this box, which ends where the foot starts. */}
                  <div role="presentation" className="scroll-clean scroll-thin min-h-0 flex-1 overflow-y-auto">
                    {renderOptions(scrolled, menuItemClassName)}
                  </div>
                  <div role="presentation" className="flex-none">
                    {renderOptions(pinned, menuItemClassName)}
                  </div>
                </>
              ) : renderOptions(scrolled, menuItemClassName)}
            </BaseSelect.List>
            {footer}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
  );
}

export default Select;
