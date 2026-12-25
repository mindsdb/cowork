/*
 * The view pills and the row that holds them. A pill is the shared Tab in its
 * pill look (components/ui/Tabs), with an optional muted count after its
 * name. A disabled pill dims and doesn't open. The row is Factory's: 46px
 * tall, its first pill on the main column's 22px edge, and the screen's 28px
 * icon buttons at its right end, outside the tablist. A screen wraps the row
 * in the shared Tabs and puts each view in a TabPanel:
 *
 *   <Tabs value={view} onValueChange={setView}>
 *     <PillsRow label={t('views')} actions={<Button icon … />}>
 *       <ViewPill value="open" count={8}>{t('tabs.open')}</ViewPill>
 *       <ViewPill value="done" count={14}>{t('tabs.done')}</ViewPill>
 *     </PillsRow>
 *     <TabPanel bare value="open">…</TabPanel>
 *     <TabPanel bare value="done">…</TabPanel>
 *   </Tabs>
 */
import type { ReactNode } from 'react';
import { Tab, TabList } from '../../components/ui/Tabs';
import './parts.css';

export interface ViewPillProps {
  value: string;
  children: ReactNode;
  /* A number, or "12+" while more remain to load. */
  count?: number | string;
  /* The view can't open now, as while a saved pick can't be read or saved. */
  disabled?: boolean;
  /* The user pressed the pill, the one that shows too. A move onto it with
     the arrow keys selects it with no press. */
  onPress?: () => void;
}

export function ViewPill({ value, children, count, disabled = false, onPress }: ViewPillProps) {
  return <Tab value={value} count={count} disabled={disabled} onClick={onPress}>{children}</Tab>;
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
      <TabList variant="pill" aria-label={label}>{children}</TabList>
      {actions && <div className="factory-pills-row__actions">{actions}</div>}
    </div>
  );
}
