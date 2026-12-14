/*
 * The view pills and the row that holds them. A pill is a bordered 26px tab,
 * filled while selected, with an optional muted count after its name. It is
 * Base UI's Tab, so the row keeps the tab roles, the arrow keys and Home and
 * End. A disabled pill dims and doesn't open. The row is 46px tall, puts its
 * first pill on the main column's 22px edge, and holds the screen's 28px icon
 * buttons at its right end, outside the tablist. A screen wraps the row in Base UI's Tabs root, or Cowork's
 * Tabs, and puts each view in a TabPanel:
 *
 *   <Tabs value={view} onValueChange={setView}>
 *     <PillsRow label={t('views')} actions={<Button icon … />}>
 *       <ViewPill value="open" count={8}>{t('tabs.open')}</ViewPill>
 *       <ViewPill value="done" count={14}>{t('tabs.done')}</ViewPill>
 *     </PillsRow>
 *     <TabPanel value="open">…</TabPanel>
 *     <TabPanel value="done">…</TabPanel>
 *   </Tabs>
 */
import type { ReactNode } from 'react';
import { Tabs as BaseTabs } from '@base-ui/react/tabs';
import './parts.css';

export interface ViewPillProps {
  value: string;
  children: ReactNode;
  /* A number, or "12+" while more remain to load. */
  count?: number | string;
  /* The view can't open now, as while a saved pick can't be read or saved. */
  disabled?: boolean;
}

export function ViewPill({ value, children, count, disabled = false }: ViewPillProps) {
  return (
    <BaseTabs.Tab value={value} className="factory-pill" disabled={disabled}>
      {children}
      {count !== undefined && <>{' '}<span className="factory-pill__count">{count}</span></>}
    </BaseTabs.Tab>
  );
}

export interface PillsRowProps {
  children: ReactNode;
  actions?: ReactNode;
  /* The tablist's name, for a screen with more than one set of views. */
  label?: string;
}

export function PillsRow({ children, actions, label }: PillsRowProps) {
  return (
    <div className="factory-pills-row">
      <BaseTabs.List className="factory-pills-row__list" aria-label={label}>{children}</BaseTabs.List>
      {actions && <div className="factory-pills-row__actions">{actions}</div>}
    </div>
  );
}
