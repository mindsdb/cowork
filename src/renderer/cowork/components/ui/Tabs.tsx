// Tabs — accessible panel-switching tab bar.
//
// Built on Base UI's Tabs for correct role="tablist"/"tab"/"tabpanel"
// semantics, roving-focus keyboard nav (arrow keys, Home/End), and
// selection state. Consolidates the 4 divergent hand-rolled tab bars found
// in the ENG-1149 audit (raw ARIA, fully inline-styled, bespoke CSS, and one
// built directly on Base UI ToggleGroup).
//
//   <Tabs defaultValue="overview">
//     <TabList>
//       <Tab value="overview">Overview</Tab>
//       <Tab value="activity">Activity</Tab>
//     </TabList>
//     <TabPanel value="overview">…</TabPanel>
//     <TabPanel value="activity">…</TabPanel>
//   </Tabs>
//
// TabList's `variant` picks the look of every Tab in it: 'underline' (the
// default) or 'pill', a bordered 26px box filled while selected. A Tab's
// `count` shows muted after its label. A TabPanel with `bare` takes only its
// caller's classes. A list with no TabPanel is fine: its tabs then carry no
// aria-controls.
//
// The selected look is driven by the tab's own `aria-selected` state (a
// stable ARIA attribute): no JS style mutation, no extra CSS.

import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import { createContext, useContext, type ComponentPropsWithoutRef, type ComponentPropsWithRef } from 'react';
import { cn } from '../../lib/cn';

type WithClassName<T> = Omit<T, 'className'> & { className?: string };

export type TabsProps = WithClassName<ComponentPropsWithoutRef<typeof BaseTabs.Root>>;
export function Tabs({ className, ...rest }: TabsProps) {
  return <BaseTabs.Root className={cn('w-full', className)} {...rest} />;
}

export type TabsVariant = 'underline' | 'pill';

const TabsVariantContext = createContext<TabsVariant>('underline');

const LIST_VARIANTS: Record<TabsVariant, string> = {
  underline: 'flex items-center gap-1 border-b border-line',
  pill: 'flex min-w-0 items-center gap-1.5',
};

// Base UI keeps a disabled tab focusable, so it emits data-disabled (not the
// native `disabled` attr); `disabled:` would never match.
const TAB_VARIANTS: Record<TabsVariant, string> = {
  underline: cn(
    // Reset the native button chrome, keep a 2px bottom border that the
    // active state colors; -mb-px overlaps the list's own bottom border.
    'relative -mb-px cursor-pointer border-0 border-b-2 border-transparent bg-transparent px-3 py-1.5',
    'text-sm text-ink-3 transition-colors duration-hover hover:text-ink',
    'aria-[selected=true]:border-accent aria-[selected=true]:text-ink',
    'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
  ),
  pill: cn(
    'm-0 inline-flex h-[26px] flex-none cursor-pointer items-center gap-1.5 whitespace-nowrap px-2.5 py-0',
    'rounded-[7px] border border-solid border-line-2 bg-transparent',
    '[font-family:inherit] text-[12.5px] font-normal text-ink-2',
    'aria-[selected=true]:bg-surface-3 aria-[selected=true]:text-ink',
    // One property: cn() drops `outline` beside `outline-2`, and the ring would lose its solid style.
    'focus-visible:[outline:2px_solid_var(--accent)] focus-visible:outline-offset-2',
    'data-[disabled]:cursor-default data-[disabled]:opacity-50',
  ),
};

export type TabListProps = WithClassName<ComponentPropsWithoutRef<typeof BaseTabs.List>> & {
  /** The look of the list and every Tab in it. */
  variant?: TabsVariant;
};
export function TabList({ className, variant = 'underline', ...rest }: TabListProps) {
  return (
    <TabsVariantContext.Provider value={variant}>
      <BaseTabs.List className={cn(LIST_VARIANTS[variant], className)} {...rest} />
    </TabsVariantContext.Provider>
  );
}

export type TabProps = WithClassName<ComponentPropsWithoutRef<typeof BaseTabs.Tab>> & {
  /** Shown muted after the label: a number, or "12+" while more remain to load. */
  count?: number | string;
};
export function Tab({ className, children, count, ...rest }: TabProps) {
  const variant = useContext(TabsVariantContext);
  return (
    <BaseTabs.Tab className={cn('group/tab', TAB_VARIANTS[variant], className)} {...rest}>
      {children}
      {/* The space keeps the label and the count apart in the tab's name. */}
      {count !== undefined && <>{' '}<span className="font-medium text-ink-3 group-aria-[selected=true]/tab:text-ink-2">{count}</span></>}
    </BaseTabs.Tab>
  );
}

export type TabPanelProps = WithClassName<ComponentPropsWithRef<typeof BaseTabs.Panel>> & {
  /** Leaves out the panel's own padding and outline reset, for a caller that styles its own panel. */
  bare?: boolean;
};
export function TabPanel({ className, bare = false, ...rest }: TabPanelProps) {
  return <BaseTabs.Panel className={bare ? className : cn('pt-3 outline-none', className)} {...rest} />;
}

export default Tabs;
