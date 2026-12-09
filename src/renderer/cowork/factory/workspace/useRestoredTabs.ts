import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { useToastManager } from '../../components/ui/Toast';
import { useRestoredTerminalCount } from '../../terminal/useTerminalList';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { routeKey, type WorkspaceRoute } from './workspaceModel';
import type { WorkspaceTabs } from './useWorkspaceTabs';

/* How long the restore toast waits for the terminal count before it goes
   out without it. */
export const TERMINAL_COUNT_WAIT_MS = 2000;

type Outcome = 'ready' | 'missing' | 'error';
interface Report { outcome: Outcome; title?: string }

interface RestoredVisit {
  key: string;
  origin: WorkspaceRoute;
  displayed: WorkspaceRoute;
}

interface Batch {
  keys: string[] | null;
  visits: RestoredVisit[];
  gone: Set<string>;
  settled: Set<string>;
  announcedGone: number | null;
}

/* `keys` names the Factory tabs that came back from the last quit, and is null
   while the saved layout loads, so a terminal-only toast never goes out ahead
   of the Factory tabs it should count. The terminal tabs came back once, so
   once a toast has counted them, a later read of the layout, after a failed
   read or a scope change, toasts only its Factory tabs. */
export function useRestoredTabs(scope: string, tabs: WorkspaceTabs, inbox: FactoryInbox, keys: string[] | null, active: boolean,
  enabled: boolean) {
  const { t } = useTranslation('factory');
  const toast = useToastManager();
  const terminals = useRestoredTerminalCount(enabled);
  const terminalsLoading = terminals === null;
  const [terminalWaitOver, setTerminalWaitOver] = useState(false);
  useEffect(() => {
    if (!terminalsLoading) return undefined;
    const timer = window.setTimeout(() => setTerminalWaitOver(true), TERMINAL_COUNT_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [terminalsLoading]);
  const [reports, setReports] = useState(() => new Map<WorkspaceRoute, Report>());
  const live = useRef({ scope, layout: tabs.layout });
  useLayoutEffect(() => { live.current = { scope, layout: tabs.layout }; }, [scope, tabs.layout]);

  const report = useCallback((key: string, route: WorkspaceRoute, outcome: Outcome, title?: string) => {
    const current = live.current;
    const open = current.layout.panes.flatMap(pane => pane.tabs);
    const tab = open.find(entry => entry.key === key);
    if (current.scope !== scope || !tab || tab.history[tab.index] !== route) return;
    setReports(previous => {
      const known = previous.get(route);
      if (known?.outcome === outcome && known.title === title) return previous;
      const retained = new Map<WorkspaceRoute, Report>();
      for (const entry of open) {
        for (const visit of entry.history) {
          const item = previous.get(visit);
          if (item) retained.set(visit, item);
        }
      }
      retained.set(route, { outcome, title });
      return retained;
    });
  }, [scope]);

  const restore = useRef<Batch | null>(null);
  // The batch whose toast counted the terminal tabs.
  const terminalsBatch = useRef<Batch | null>(null);
  useEffect(() => {
    const open = tabs.layout.panes.flatMap(pane => pane.tabs);
    if (keys !== restore.current?.keys) {
      const visits = open.filter(tab => keys?.includes(tab.key)).map(tab => ({
        key: tab.key, origin: tab.history[0], displayed: tab.history[tab.index],
      }));
      restore.current = { keys, visits, gone: new Set(), settled: new Set(), announcedGone: null };
    }
    const batch = restore.current;
    const restoredTerminals = terminalsBatch.current && terminalsBatch.current !== batch ? 0 : terminals;
    // A relaunch that brings back terminal tabs and no Factory tab still toasts.
    if (!active || keys === null || (!keys.length && !restoredTerminals)) return;
    let pending = false;
    let count = 0;
    for (const visit of batch.visits) {
      const { key, origin, displayed } = visit;
      if (batch.gone.has(key)) continue;
      const tab = open.find(candidate => candidate.key === key);
      if (!tab || tab.history[0] !== origin) continue;
      count += 1;
      // The user may have navigated while the original destination was loading.
      if (tab.history[tab.index] !== displayed || batch.settled.has(key)) continue;
      const load = inbox.load;
      const rootMissing = origin.kind === 'workItem' && load.snapshot && !load.stale && !load.failed
        && !load.snapshot.work_items.some(item => item.id === origin.id);
      const isItem = displayed.kind === 'workItem' || displayed.kind === 'agent' || displayed.kind === 'page';
      const outcome = displayed === origin && origin.kind === 'workItem' && load.snapshot && !load.stale && !load.failed
        ? (rootMissing ? 'missing' : 'ready') : reports.get(displayed)?.outcome;
      if (rootMissing || (outcome === 'missing' && routeKey(displayed) === routeKey(origin))) {
        tabs.reconcileRestore(key, displayed, true);
        batch.gone.add(key);
        count -= 1;
      } else if (outcome === 'missing') {
        const fallback = tab.history.slice(0, tab.index).reverse().find(route => routeKey(route) !== routeKey(displayed));
        if (fallback) visit.displayed = fallback;
        tabs.reconcileRestore(key, displayed, false);
        pending = true;
      } else if (isItem && !outcome) {
        pending = true;
      } else if (origin.kind === 'workItem' && !load.snapshot && load.loading) {
        pending = true;
      } else if (outcome !== 'error' && (origin.kind !== 'workItem' || (load.snapshot && !load.stale && !load.failed))) {
        batch.settled.add(key);
      }
    }
    if (pending || (terminalsLoading && !terminalWaitOver) || batch.announcedGone === batch.gone.size) return;
    batch.announcedGone = batch.gone.size;
    if (restoredTerminals) terminalsBatch.current = batch;
    const title = !restoredTerminals ? t('workspace.restored', { count })
      : count ? t('workspace.restoredWithTerminals', { count, terminals: restoredTerminals })
      : t('workspace.restoredTerminals', { count: restoredTerminals });
    toast.add({ title, description: batch.gone.size ? t('workspace.gone', { count: batch.gone.size }) : undefined });
  }, [keys, active, inbox.load, tabs, reports, terminals, terminalsLoading, terminalWaitOver, t, toast]);

  return { report, title: (route: WorkspaceRoute) => reports.get(route)?.title };
}
