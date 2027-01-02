// `<Menu>` — token-skinned dropdown menu built on Base UI.
//
// Why a library here: the hand-rolled menus (TaskMenu, the ArtifactViewer
// kebab popover, HoverMenu) each re-implemented the same hard parts —
// portal positioning, flip-on-collision, Escape, click-outside, focus
// return, plus a fragile hover-corridor submenu — and none of them had
// real keyboard support (arrow keys, typeahead, focus loop). That
// behavior is exactly what an unstyled primitive layer is for. Base UI
// gives us all of it; we own only the skin, wired to the same design
// tokens (`bg-surface`, `text-ink-2`, `border-line`, `text-danger`) the
// rest of the app uses — so it's visually identical to the menus it
// replaces, with no new styling philosophy.
//
// Styled with `cva` + `cn()` + Tailwind's `data-[]:` arbitrary variants —
// the pattern `Switch.tsx`/`Checkbox.tsx`/`Select.tsx` use to skin Base
// UI's data-attribute-driven states (highlighted, disabled, open/closed).
// Not a runtime-injected stylesheet: every class here is real source
// text Tailwind's own pipeline sees and processes.
//
// Two mounting modes:
//
//   1. Trigger mode — pass a `trigger` element; Base UI owns open state
//      and anchors the popup to the trigger.
//        <Menu trigger={<button>⋯</button>} items={…} />
//
//   2. Anchored mode — the call site owns the trigger AND the open state,
//      and hands us a rect to position against (the pattern the legacy
//      TaskMenu / HoverMenu used, so those wrappers port with no call-site
//      churn). Drive it with `open` + `anchor` (a DOMRect or any
//      `{ getBoundingClientRect }`) + `onClose`.
//        <Menu open={open} anchor={rect} onClose={close} items={…} />
//
// Item shape — matches the legacy hand-rolled menus so call sites port
// 1:1: { icon?, label, onClick?, danger?, disabled?, hint?, title?, aria?,
//        divider?|separator?, submenu?: Item[], heading?, id?|key? }.
// `aria` is an object spread onto the rendered item, for state a screen reader
// has to hear. `title` cannot carry it: the row's accessible NAME comes from its
// label, so a title is demoted to the accessible description, which VoiceOver
// speaks only as a delayed hint and NVDA users can switch off entirely. Anything
// that changes what the row IS (`aria-current` on the row you are already on)
// belongs here instead.
// An item with a `submenu` array renders a nested fly-out (replaces
// TaskMenu's hand-rolled "Move to project" corridor).
// An item with a `heading` node renders as a non-interactive group label
// (Base UI Group + GroupLabel — announced by screen readers, skipped by
// arrow-key navigation). Used for identity headers like the user menu's
// email/org block.
//
// Rows an item can't draw go in as children, in place of `items`:
//   <Menu trigger={<button>Agents</button>} aria-labelledby={heading}>
//     <div id={heading}>Who runs it</div>
//     <MenuRadioGroup value={value} onValueChange={pick}>
//       <MenuRadioItem value="a" closeOnClick>…</MenuRadioItem>
//     </MenuRadioGroup>
//   </Menu>
// MenuRadioGroup, MenuRadioItem and MenuPlainItem carry the menu's roles and
// keyboard behavior and no look; the caller draws them.

import { useEffect, useMemo, useState, type ReactElement, type ReactNode, type RefObject } from 'react';
import { useCloseOnFrameFocus } from './useCloseOnFrameFocus';
import { Menu as BaseMenu } from '@base-ui/react/menu';
import { ChevronRight } from 'lucide-react';
import { Icon } from './Icon';
import { cva } from 'class-variance-authority';
import { cn } from '../../lib/cn';
import { OutsidePressLayer } from './OutsidePressLayer';
import { Tooltip } from './Tooltip';
import { popupPadding } from './popupPadding';

// Popup shell — background/radius/shadow + the open/close fade+scale.
// Borderless and token-shadowed per ENG-790; this keeps that visual
// treatment while replacing the runtime-injected CSS mechanism.
const MENU_POPUP_CLASSES = cn(
  'min-w-[var(--cw-menu-w,_200px)] bg-surface rounded-[10px] shadow-sh-popup',
  // The desktop shell makes the whole window a drag region and Electron
  // swallows mouse-downs there by geometry, not paint order. The portal puts
  // this popup outside every opted-out surface, so it opts out itself;
  // otherwise its items only respond where a button or scroller sits beneath.
  '[-webkit-app-region:no-drag]',
  'py-1 outline-none font-body [transform-origin:var(--transform-origin)]',
  // A long menu (the Filter menu's project list) scrolls within the space
  // Base UI measures below its anchor instead of running off-screen, as
  // Select's popup does.
  'max-h-[var(--available-height,_320px)] overflow-y-auto overscroll-contain',
  'data-[open]:animate-scale-in data-[closed]:animate-scale-out',
);

const itemVariants = cva(
  [
    'flex items-center gap-2.5',
    'w-[calc(100%-8px)] mx-1 px-2.5 py-2 rounded-[5px]',
    'text-13 cursor-pointer select-none outline-none box-border',
    'data-[disabled]:opacity-55 data-[disabled]:cursor-not-allowed',
  ],
  {
    variants: {
      danger: {
        // Two full utilities per branch (not a base + override) so only
        // one `data-[highlighted]:bg-*` utility is ever present on a
        // given item — Tailwind utilities are equal-specificity, so a
        // "base rule + more-specific override" (the old CSS's
        // `.danger[data-highlighted]` beating `[data-highlighted]`)
        // doesn't reliably translate; picking one utility per branch
        // sidesteps needing that specificity order at all.
        true:  'text-danger data-[highlighted]:bg-[color-mix(in_srgb,var(--danger)_12%,transparent)]',
        false: 'text-ink-2 data-[highlighted]:bg-surface-2',
      },
    },
    defaultVariants: { danger: false },
  },
);

/* Rows for a menu's children: Base UI's own, with no look. */
export const MenuRadioGroup = BaseMenu.RadioGroup;
export const MenuRadioItem = BaseMenu.RadioItem;
export const MenuPlainItem = BaseMenu.Item;

// Chevron for submenu triggers. Lucide directly so the primitive stays
// free of any app-icon dependency.
const CHEVRON_RIGHT = <Icon of={ChevronRight} size={12} />;

// A fly-out's root. In anchored mode Base UI has no Menu.Trigger to hang the
// menu tree on, so it can't tell the parent popup belongs to the fly-out's
// tree. When the pointer leaves the submenu row for the fly-out, the parent
// popup takes focus back, and the fly-out reads that as focus leaving the menu
// and closes before the pointer arrives (ENG-5055: the account menu's
// Language list). Anchored menus close themselves (outside press, Escape, a
// pick), so a fly-out there ignores focus-out and keeps every other close.
export interface MenuItem {
  id?: string;
  key?: string;
  icon?: ReactNode;
  label?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  disabled?: boolean;
  hint?: ReactNode;
  title?: string;
  keepOpen?: boolean;
  divider?: boolean;
  separator?: boolean;
  submenu?: MenuItem[];
  heading?: ReactNode;
  /** Spread onto the item, e.g. `{ role: 'menuitemradio', 'aria-checked': true }`. */
  aria?: Record<string, unknown>;
}

/** Why the menu opened or closed: Base UI's reason, or 'frame-focus'. */
interface OpenChangeDetails {
  reason?: string;
}

type MenuItems = readonly (MenuItem | null | undefined | false)[];

function SubmenuRoot({ anchored, children }: { anchored: boolean; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!anchored) return <BaseMenu.SubmenuRoot>{children}</BaseMenu.SubmenuRoot>;
  return (
    <BaseMenu.SubmenuRoot
      open={open}
      onOpenChange={(next, details) => {
        if (!next && submenuFocusOutIgnored(details?.reason)) return;
        setOpen(next);
      }}
    >
      {children}
    </BaseMenu.SubmenuRoot>
  );
}

/** Whether an anchored menu's fly-out stays open through this close reason. */
export function submenuFocusOutIgnored(reason?: string): boolean {
  return reason === 'focus-out';
}

// Maps the item array to Base UI nodes. Recursive so `submenu` items
// nest cleanly. `z` rises by one per level so deeper fly-outs always
// stack above their parent popup. `onActivate` fires after a leaf
// item's own onClick — anchored mode passes its `onClose` here so a
// pick reliably dismisses even though Base UI isn't driving the close.
function renderItems(items: MenuItems, z: number, onActivate?: () => void, anchored = false): ReactNode[] {
  return items.filter((it): it is MenuItem => !!it).map((it, i) => {
    // A label that is an element would stringify to "[object Object]" for
    // every such item, so only text labels serve as keys.
    const textLabel = typeof it.label === 'string' || typeof it.label === 'number' ? it.label : null;
    const key = it.id || it.key || textLabel || i;

    if (it.divider || it.separator) {
      return <BaseMenu.Separator key={`sep-${key}-${i}`} className="h-px bg-line my-1" />;
    }

    if (it.heading) {
      return (
        <BaseMenu.Group key={`heading-${key}-${i}`}>
          {/* Plain text gets Select's group label look; an element brings its own. */}
          <BaseMenu.GroupLabel
            className={cn(
              'px-3.5 pt-1.5 pb-1 select-none cursor-default',
              typeof it.heading === 'string' && 'text-xs font-semibold text-ink-4',
            )}
          >
            {it.heading}
          </BaseMenu.GroupLabel>
        </BaseMenu.Group>
      );
    }

    if (Array.isArray(it.submenu)) {
      return (
        <SubmenuRoot key={key} anchored={anchored}>
          <BaseMenu.SubmenuTrigger
            className={itemVariants({ danger: it.danger })}
            disabled={it.disabled}
          >
            {it.icon && (
              <span className={cn('inline-flex shrink-0', it.danger ? 'text-danger' : 'text-ink-3')}>{it.icon}</span>
            )}
            <span className="flex-1 min-w-0 truncate">{it.label}</span>
            {it.hint && <span className="max-w-[12rem] truncate text-sm text-ink-4">{it.hint}</span>}
            <span className="inline-flex shrink-0 text-ink-4">{CHEVRON_RIGHT}</span>
          </BaseMenu.SubmenuTrigger>
          <BaseMenu.Portal>
            <BaseMenu.Positioner side="right" align="start" sideOffset={4} collisionPadding={popupPadding()} style={{ zIndex: z + 1 }}>
              <BaseMenu.Popup className={MENU_POPUP_CLASSES}>
                {renderItems(it.submenu, z + 1, onActivate, anchored)}
              </BaseMenu.Popup>
            </BaseMenu.Positioner>
          </BaseMenu.Portal>
        </SubmenuRoot>
      );
    }

    return (
      <BaseMenu.Item
        key={key}
        className={itemVariants({ danger: it.danger })}
        disabled={it.disabled}
        title={it.title}
        {...it.aria}
        closeOnClick={!it.keepOpen}
        onClick={() => {
          it.onClick?.();
          if (!it.keepOpen) onActivate?.();
        }}
      >
        {it.icon && (
          <span className={cn('inline-flex shrink-0', it.danger ? 'text-danger' : 'text-ink-3')}>{it.icon}</span>
        )}
        <span className="flex-1 min-w-0 truncate">{it.label}</span>
        {it.hint && <span className="text-sm text-ink-3">{it.hint}</span>}
      </BaseMenu.Item>
    );
  });
}

type MenuAnchor = DOMRect | { getBoundingClientRect(): DOMRect };

export interface MenuProps {
  trigger?: ReactElement;
  items?: MenuItems;
  /** Rows drawn by the caller, in place of `items`. */
  children?: ReactNode;
  open?: boolean;
  /** A rect, an element, or a virtual element: anything with getBoundingClientRect.
   * Also a ref to an element, or a function that finds one when the menu opens. */
  anchor?: MenuAnchor | RefObject<Element | null> | (() => Element | null) | null;
  onClose?: () => void;
  zIndex?: number;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  sideOffset?: number;
  /** The gap kept from the window's edges, in px (Base UI's default: 5). */
  collisionPadding?: BaseMenu.Positioner.Props['collisionPadding'];
  /** Where the popup goes when it doesn't fit (Base UI's default: flip, then shift). */
  collisionAvoidance?: BaseMenu.Positioner.Props['collisionAvoidance'];
  /** Min width in px; 'anchor' makes the popup exactly as wide as its anchor, or its trigger without one. */
  width?: number | 'anchor';
  popupClassName?: string;
  ariaLabel?: string;
  /** The id of a heading inside the menu that names it, over the trigger's name. */
  'aria-labelledby'?: string;
  tooltip?: ReactNode;
  /** Whether an open menu fills its trigger. `false` leaves the open look to the trigger's own. */
  openTriggerFill?: boolean;
  onOpenChange?: (open: boolean, details?: OpenChangeDetails) => void;
  /** Where focus goes when the menu closes (Base UI's Menu.Popup finalFocus). */
  finalFocus?: BaseMenu.Popup.Props['finalFocus'];
}

export function Menu({
  // Trigger mode: a React element Base UI composes onto (merges
  // onClick/aria/ref). Omit for anchored mode.
  trigger,
  // Anchored mode: a DOMRect or any `{ getBoundingClientRect }` /
  // element to position against. Used with `open` + `onClose`.
  anchor,
  items = [],
  children,
  // Positioning — Base UI handles collision flipping/shifting itself.
  side = 'bottom',
  align = 'end',
  sideOffset = 6,
  collisionPadding,
  collisionAvoidance,
  // Min width of the popup (px). Items can still push it wider. 'anchor'
  // makes the popup exactly as wide as its anchor, and long labels truncate.
  width = 200,
  popupClassName,
  // z-index of the positioner. Default sits above default-layer modals
  // (Modal.tsx `default` layer is 80) so a kebab inside a modal stacks
  // over the modal chrome. Bump for menus inside system-layer modals.
  zIndex = 95,
  ariaLabel,
  'aria-labelledby': ariaLabelledBy,
  // Trigger mode: a hover/focus hint for the trigger. The Tooltip wraps
  // Base UI's Menu.Trigger (not the trigger element) so the two triggers
  // compose onto one element instead of competing for its ref.
  tooltip,
  openTriggerFill = true,
  // Base UI's Menu.Popup finalFocus: where focus goes when the menu closes.
  // Without it Base UI returns focus to the last tabbable element it saw
  // focused, which skips a row with tabIndex -1 that opened the menu.
  finalFocus,
  // Controlled open state. Pass for anchored mode (the call site owns
  // the trigger); omit for the common uncontrolled trigger case.
  open,
  onOpenChange,
  // Convenience for anchored callers: fired whenever Base UI requests a
  // close (Escape, outside-click, item activation).
  onClose,
}: MenuProps) {
  const controlled = open !== undefined;

  // Anchored mode = controlled open against a trigger we don't own (the
  // legacy TaskMenu / HoverMenu pattern). Base UI's Menu only wires
  // dismiss when it owns a <Menu.Trigger>; with none it opens/positions
  // fine but never closes itself, so we supply dismiss here — and ONLY
  // here (overlay + Escape + item activation). Trigger mode is left to
  // Base UI (the ArtifactViewer kebab).
  const anchoredMode = controlled && !trigger;
  // Trigger mode keeps its own open state, so a close from outside (focus
  // moving into the artifact preview's iframe) can land. It still reports
  // each change to onOpenChange.
  const [menuOpen, setMenuOpen] = useState(false);
  const changeMenuOpen = (next: boolean, details?: OpenChangeDetails) => {
    setMenuOpen(next);
    onOpenChange?.(next, details);
  };
  useCloseOnFrameFocus(controlled ? !!open && !anchoredMode : menuOpen, () => {
    if (controlled) {
      onOpenChange?.(false, { reason: 'frame-focus' });
      onClose?.();
    } else {
      changeMenuOpen(false, { reason: 'frame-focus' });
    }
  });

  const rootProps = controlled
    ? {
        open,
        onOpenChange: (next: boolean, details?: OpenChangeDetails) => {
          onOpenChange?.(next, details);
          // Critical: do NOT close an anchored menu on Base UI's own
          // signal. With no trigger, Base UI's focus/hover-out heuristics
          // misfire and emit onOpenChange(false) when the pointer merely
          // leaves the popup — which would slam the menu shut on hover.
          // Our explicit handlers are the only closers in anchored mode.
          if (!next && !anchoredMode) onClose?.();
        },
      }
    : { open: menuOpen, onOpenChange: changeMenuOpen };

  // Normalise the anchor into a virtual element Base UI/Floating UI
  // accepts. A raw DOMRect has no `getBoundingClientRect`, so wrap it;
  // an element, a virtual element, a ref or a function passes through untouched.
  const anchorEl = useMemo(() => {
    if (!anchor) return undefined;
    if (typeof anchor === 'function' || 'current' in anchor || 'getBoundingClientRect' in anchor) return anchor;
    return { getBoundingClientRect: () => anchor };
  }, [anchor]);

  // Escape closes. Keyboard events fire regardless of drag regions, so a
  // listener is fine here (unlike mouse events — see the overlay below).
  useEffect(() => {
    if (!anchoredMode || !open) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose?.(); };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [anchoredMode, open, onClose]);

  return (
    <>
      {/* Outside-press dismiss for anchored mode. We can't use a document
          mousedown listener: Electron swallows mouse events over the
          window's drag regions, so clicking the empty canvas would never
          reach one. See OutsidePressLayer for the rest. */}
      {anchoredMode && open && (
        <OutsidePressLayer onPress={() => onClose?.()} zIndex={zIndex - 1} />
      )}
      <BaseMenu.Root {...rootProps}>
        {trigger && (
          <Tooltip content={tooltip}>
            <BaseMenu.Trigger
              // !important beats the trigger's own inline background,
              // which an onMouseOut handler would otherwise reset the
              // moment the pointer leaves to travel into the menu.
              className={openTriggerFill ? 'data-[popup-open]:!bg-surface-2 data-[popup-open]:!text-ink' : undefined}
              render={trigger}
            />
          </Tooltip>
        )}
        <BaseMenu.Portal>
          <BaseMenu.Positioner
            side={side}
            align={align}
            sideOffset={sideOffset}
            collisionPadding={popupPadding(collisionPadding)}
            collisionAvoidance={collisionAvoidance}
            anchor={anchorEl}
            style={{ zIndex }}
          >
            <BaseMenu.Popup
              className={cn(MENU_POPUP_CLASSES, popupClassName)}
              finalFocus={finalFocus}
              aria-label={ariaLabel}
              // Only when set: an undefined one would drop the trigger's id,
              // which names the menu by default.
              {...(ariaLabelledBy && { 'aria-labelledby': ariaLabelledBy })}
              style={width === 'anchor'
                ? { '--cw-menu-w': 'var(--anchor-width)', maxWidth: 'var(--anchor-width)' }
                : { '--cw-menu-w': `${width}px` }}
            >
              {children ?? renderItems(items, zIndex, anchoredMode ? onClose : undefined, anchoredMode)}
            </BaseMenu.Popup>
          </BaseMenu.Positioner>
        </BaseMenu.Portal>
      </BaseMenu.Root>
    </>
  );
}

export default Menu;
