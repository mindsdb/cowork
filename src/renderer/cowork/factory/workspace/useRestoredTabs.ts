import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { useToastManager } from '../../components/ui/Toast';
import { useRestoredTerminalCount } from '../../terminal/useTerminalList';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import type { PageKind } from '../library/pages';
import { currentView, routeKey, workspaceReducer, HOME_TAB, type WorkspaceRoute } from './workspaceModel';
import type { WorkspaceTabs } from './useWorkspaceTabs';
import { useFollowPart } from '../asks/useFactoryAsks';

/* How long the restore toast waits for the terminal count before it goes
   out without it. */
export const TERMINAL_COUNT_WAIT_MS = 2000;

export type Outcome = 'ready' | 'missing' | 'error';
/** The work item a view's item belongs to, as the view read it. */
export interface ViewWorkItem { id: string; title?: string }
/** The project a Library page belongs to, as the page read it. */
export interface ViewProject { id: string; name: string }
/**
 * What a view says once its item loaded or failed, and what the breadcrumb
 * draws from it: the item's title and work item, and for a Library page its
 * kind, as an icon, and its project, which a page with no work item names
 * first.
 */
export interface Report { outcome: Outcome; title?: string; workItem?: ViewWorkItem; kind?: PageKind; project?: ViewProject }

function sameReport(known: Report | undefined, next: Report) {
  return known?.outcome === next.outcome && known.title === next.title && known.kind === next.kind
    && known.workItem?.id === next.workItem?.id && known.workItem?.title === next.workItem?.title
    && known.project?.id === next.project?.id && known.project?.name === next.project?.name;
}

interface RestoreBatch {
  keys: readonly string[];
  scope: string;
  pendingOwners: Set<string>;
  views: Map<string, WorkspaceRoute>;
  survivors: number;
  announced: boolean;
}

/** The tab keys identify restored owners even if their last view is an agent or finding.
 * The toast counts surviving work items once. An inactive tab can be verified by the Inbox
 * without mounting its contents. A restored view that later reports a missing page steps back. */
export function useRestoredTabs(scope: string, tabs: WorkspaceTabs, inbox: FactoryInbox, keys: readonly string[] | null, active: boolean,
  enabled: boolean) {
  const { t } = useTranslation('factory');
  const toast = useToastManager();
  const terminals = useRestoredTerminalCount(enabled);
  const [terminalWaitOver, setTerminalWaitOver] = useState(false);
  useEffect(() => {
    if (terminals !== null) return;
    const timer = window.setTimeout(() => setTerminalWaitOver(true), TERMINAL_COUNT_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [terminals]);

  const { layout, closeMissing, dropMissing } = tabs;
  const [record, setRecord] = useState(() => ({ scope, reports: new Map<string, Report>() }));
  if (record.scope !== scope) setRecord({ scope, reports: new Map() });
  const reports = record.reports;
  const live = useRef({ scope, layout });
  useLayoutEffect(() => { live.current = { scope, layout }; }, [scope, layout]);

  const report = useCallback((route: WorkspaceRoute, next: Report) => {
    const current = live.current;
    const key = routeKey(route);
    const steps = new Set(current.layout.tabs.flatMap(tab => tab.history.map(routeKey)));
    if (current.scope !== scope || !steps.has(key)) return;
    setRecord(previous => {
      if (previous.scope !== scope || sameReport(previous.reports.get(key), next)) return previous;
      const retained = new Map([...previous.reports].filter(([step]) => steps.has(step)));
      retained.set(key, next);
      return { scope, reports: retained };
    });
  }, [scope]);

  const restore = useRef<RestoreBatch | null>(null);
  const terminalsCounted = useRef(false);
  const { snapshot, stale, failed, followPart } = inbox.load;
  const owners = useMemo(() => new Set(snapshot?.work_items.map(item => 'workItem:' + item.id)), [snapshot?.work_items]);
  const [needsDropped, setNeedsDropped] = useState(false);
  useFollowPart(followPart, 'dropped', active && keys !== null && needsDropped);

  useEffect(() => {
    if (keys === null) {
      restore.current = null;
      return;
    }
    if (!active) return;
    if (restore.current?.keys !== keys || restore.current.scope !== scope) {
      restore.current = {
        scope, keys, pendingOwners: new Set(keys), survivors: 0, announced: false,
        views: new Map(layout.tabs.filter(tab => tab.key === HOME_TAB || keys.includes(tab.key))
          .map(tab => [tab.key, currentView(tab)])),
      };
    }
    const batch = restore.current;
    for (const key of batch.pendingOwners) {
      const tab = layout.tabs.find(candidate => candidate.key === key);
      if (tab) {
        if (!snapshot || stale || failed) continue;
        if (owners.has(key)) batch.survivors += 1;
        else {
          if (snapshot.left_out.includes('dropped')) continue;
          closeMissing(key);
          batch.views.delete(key);
        }
      }
      batch.pendingOwners.delete(key);
    }

    setNeedsDropped(Boolean(snapshot?.left_out.includes('dropped') &&
      [...batch.pendingOwners].some(key => !owners.has(key))));

    for (const [key, displayed] of batch.views) {
      const tab = layout.tabs.find(candidate => candidate.key === key);
      if (tab && currentView(tab) === displayed && (displayed.kind === 'page' || displayed.kind === 'agent')) {
        const outcome = reports.get(routeKey(displayed))?.outcome;
        if (!outcome || outcome === 'error') continue;
        if (outcome === 'missing') {
          // The preceding step can also be gone. Check it once its view reports.
          const next = workspaceReducer(layout, { type: 'dropMissing', key, expectedRoute: displayed });
          const fallback = next.tabs.find(candidate => candidate.key === key);
          if (fallback) batch.views.set(key, currentView(fallback));
          dropMissing(key, displayed);
          continue;
        }
      }
      batch.views.delete(key);
    }
    if (batch.announced || batch.pendingOwners.size || (terminals === null && !terminalWaitOver)) return;
    batch.announced = true;
    const count = batch.survivors;
    const restoredTerminals = terminalsCounted.current ? 0 : terminals;
    if (!count && !restoredTerminals) return;
    if (restoredTerminals) terminalsCounted.current = true;
    const title = !restoredTerminals ? t('workspace.restored', { count })
      : count ? t('workspace.restoredWithTerminals', { count, terminals: restoredTerminals })
      : t('workspace.restoredTerminals', { count: restoredTerminals });
    toast.add({ title, type: 'factory-workspace-restored' });
  }, [keys, scope, active, snapshot, owners, stale, failed, layout, closeMissing, dropMissing, reports, terminals, terminalWaitOver, t, toast]);

  return { reports, report, title: (route: WorkspaceRoute) => reports.get(routeKey(route))?.title,
    page: (route: WorkspaceRoute) => reports.get(routeKey(route)) };
}
