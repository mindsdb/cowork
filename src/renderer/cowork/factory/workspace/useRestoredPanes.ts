import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { useToastManager } from '../../components/ui/Toast';
import { useRestoredTerminalCount } from '../../terminal/useTerminalList';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import type { PageKind } from '../library/pages';
import { currentView, routeKey, type WorkspaceRoute } from './workspaceModel';
import type { WorkspacePanes } from './useWorkspacePanes';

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

/* What a restored pane shows while its restore settles: the view checked
   now, which moves back a step each time a view's item is gone. */
interface RestoredPane {
  displayed: WorkspaceRoute;
  settled: boolean;
  /* The displayed view's item is gone, and its drop hasn't reached the layout yet. */
  dropping: boolean;
}

interface Batch {
  count: number | null;
  panes: RestoredPane[] | null;
  gone: number;
  announcedGone: number | null;
}

function holdsItem(route: WorkspaceRoute) {
  return route.kind === 'workItem' || route.kind === 'agent' || route.kind === 'page';
}

/* `count` is the panes that came back from the last quit, and is null while
   the saved layout loads, so a terminal-only toast never goes out ahead of
   the panes it should count. A view whose item is gone drops out of its
   pane's history, and the pane shows the step before it, or the Inbox. The
   terminal tabs came back once, so once a toast has counted them, a later
   read of the layout, after a failed read or a scope change, toasts only its
   panes. */
export function useRestoredPanes(scope: string, panes: WorkspacePanes, inbox: FactoryInbox, count: number | null, active: boolean,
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
  const [reports, setReports] = useState(() => new Map<string, Report>());
  const live = useRef({ scope, layout: panes.layout });
  useLayoutEffect(() => { live.current = { scope, layout: panes.layout }; }, [scope, panes.layout]);

  /* A view reports whether its item loaded. Only a view still in a pane's
     history counts, and the reports keep only such views. A report counts
     for every step of its view: a kept view reports once, and a later open
     of it puts a new step in the history. */
  const report = useCallback((route: WorkspaceRoute, next: Report) => {
    const current = live.current;
    const key = routeKey(route);
    const steps = current.layout.panes.flatMap(pane => pane.history.map(routeKey));
    if (current.scope !== scope || !steps.includes(key)) return;
    setReports(previous => {
      if (sameReport(previous.get(key), next)) return previous;
      const retained = new Map<string, Report>();
      for (const step of steps) {
        const item = previous.get(step);
        if (item) retained.set(step, item);
      }
      retained.set(key, next);
      return retained;
    });
  }, [scope]);

  const restore = useRef<Batch | null>(null);
  // The batch whose toast counted the terminal tabs.
  const terminalsBatch = useRef<Batch | null>(null);
  const { layout, dropMissing } = panes;
  useEffect(() => {
    if (count !== restore.current?.count) {
      restore.current = { count, panes: null, gone: 0, announcedGone: null };
    }
    const batch = restore.current;
    if (count !== null && batch.panes === null) {
      batch.panes = layout.panes.slice(0, count).map(pane => ({ displayed: currentView(pane), settled: false, dropping: false }));
    }
    const restoredTerminals = terminalsBatch.current && terminalsBatch.current !== batch ? 0 : terminals;
    // A relaunch that brings back terminal tabs and no pane still toasts.
    if (!active || count === null || (!count && !restoredTerminals)) return;
    let pending = false;
    const load = inbox.load;
    const inboxRead = Boolean(load.snapshot && !load.stale && !load.failed);
    for (const [index, restored] of (batch.panes ?? []).entries()) {
      const pane = layout.panes[index];
      if (restored.settled || !pane) continue;
      /* Once the drop lands, the pane shows its step before, which is checked in turn. */
      if (restored.dropping) {
        if (currentView(pane) === restored.displayed) {
          pending = true;
          continue;
        }
        restored.displayed = currentView(pane);
        restored.dropping = false;
      }
      // The user moved on while the view was loading.
      if (currentView(pane) !== restored.displayed) continue;
      const shown = restored.displayed;
      const absent = shown.kind === 'workItem' && inboxRead && !load.snapshot?.work_items.some(item => item.id === shown.id);
      /* A snapshot that left the dropped items out can't say a work item is
         gone, so the pane waits for the read its page asks for. */
      const unsure = absent && Boolean(load.snapshot?.left_out.includes('dropped'));
      const outcome = absent ? (unsure ? undefined : 'missing')
        : shown.kind === 'workItem' && inboxRead ? 'ready' : reports.get(routeKey(shown))?.outcome;
      if (outcome === 'missing') {
        batch.gone += 1;
        restored.dropping = true;
        dropMissing(index, shown);
        pending = true;
      } else if (holdsItem(shown) && !outcome) {
        pending = true;
      } else if (shown.kind === 'workItem' && !load.snapshot && load.loading) {
        pending = true;
      } else if (outcome !== 'error' && (shown.kind !== 'workItem' || inboxRead)) {
        restored.settled = true;
      }
    }
    if (pending || (terminalsLoading && !terminalWaitOver) || batch.announcedGone === batch.gone) return;
    batch.announcedGone = batch.gone;
    if (restoredTerminals) terminalsBatch.current = batch;
    const title = !restoredTerminals ? t('workspace.restored', { count })
      : count ? t('workspace.restoredWithTerminals', { count, terminals: restoredTerminals })
      : t('workspace.restoredTerminals', { count: restoredTerminals });
    toast.add({ title, description: batch.gone ? t('workspace.gone', { count: batch.gone }) : undefined });
  }, [count, active, inbox.load, layout, dropMissing, reports, terminals, terminalsLoading, terminalWaitOver, t, toast]);

  return { report, title: (route: WorkspaceRoute) => reports.get(routeKey(route))?.title, page: (route: WorkspaceRoute) => reports.get(routeKey(route)) };
}
