import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FactoryAgentInfo } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { useRestoredPanes } from './useRestoredPanes';
import { onFactoryAgentPageSelection } from '../agent/agentPage';
import { agentTitle } from '../agents/agentsLabels';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { agentTone } from '../inbox/WorkItemAgents';
import { pageGroup } from '../library/pages';
import { LIBRARY_KIND_ICONS } from '../parts/kindIcons';
import { FACTORY_ROW_GLYPHS } from './FactorySideBar';
import { WorkItemGlyph } from '../parts/glyphs';
import type { ViewDescription } from './types';
import { activeView, routeKey, type WorkspaceRoute } from './workspaceModel';
import type { WorkspacePanes } from './useWorkspacePanes';

/* A Codex tab's trust step shows only in its Terminal, so its view opens
   there. Every other launch opens on Chat. */
function opensOnTerminal(agent: FactoryAgentInfo): boolean {
  return agent.harness === 'codex_tab' && agent.trustStep === true;
}

export function useWorkspaceItems(scope: string, panes: WorkspacePanes, inbox: FactoryInbox, restoredPanes: number | null, active: boolean,
  enabled: boolean, bringToFront: () => void) {
  const { t } = useTranslation('factory');
  const restored = useRestoredPanes(scope, panes, inbox, restoredPanes, active, enabled);
  const [items, setItems] = useState(() => ({ scope, receipts: new Map<string, FactoryAgentInfo>() }));
  if (scope !== items.scope) setItems({ scope, receipts: new Map() });
  const { open } = panes;
  const shownView = activeView(panes.layout);
  const visit = useMemo(() => ({ scope, active, key: routeKey(shownView), route: shownView }), [scope, active, shownView]);
  const current = useRef(visit);
  useLayoutEffect(() => { current.current = visit; }, [visit]);
  function remember(agent: FactoryAgentInfo) {
    setItems(previous => previous.scope === scope ? { ...previous, receipts: new Map(previous.receipts).set(agent.sessionId, agent) } : previous);
  }
  const live = useRef({ openAgent, remember });
  function openAgent(id: string, terminalOnly: boolean) {
    bringToFront();
    open({ kind: 'agent', id, ...(terminalOnly && { section: 'terminal' as const }) });
  }
  useLayoutEffect(() => { live.current = { openAgent, remember }; });
  useEffect(() => {
    if (!enabled) return;
    const unselect = onFactoryAgentPageSelection((target, terminalOnly = false) => {
      if (!target) return;
      if (typeof target !== 'string') live.current.remember(target);
      live.current.openAgent(typeof target === 'string' ? target : target.sessionId, terminalOnly);
    });
    const unsubscribe = factoryLaunch.onOpened(agent => {
      /* Work-item launches navigate through the initiating card's receipt. */
      if (agent.workItemId) return;
      live.current.remember(agent);
      /* On a Library page, a coordinator starts or resumes for a send to it
         (bringCoordinatorForSend). The user stays on the page they sent
         from, whose Sent row says where the send waits. */
      if (agent.flowAgent === 'coordinator' && current.current.route.kind === 'page') return;
      live.current.openAgent(agent.sessionId, opensOnTerminal(agent));
    });
    return () => { unselect(); unsubscribe(); };
  }, [enabled, scope]);
  /* A start opens in its view's pane while the view still shows. From the
     Start box, Welcome or the Inbox list, it opens its work item's page, on
     Overview, where the new session shows beside the document. On the work
     item's own page, the page stays on the tab the user is on, and its
     session window takes the new session. From an agent's own page, the new
     agent's page opens in its place. */
  function started(sourceKey: string, id: string, agent: FactoryAgentInfo) {
    if (!active || current.current !== visit || visit.key !== sourceKey || id !== agent.workItemId) return;
    remember(agent);
    const kind = visit.route.kind;
    if (kind === 'start' || kind === 'welcome' || kind === 'inbox') {
      if (!inbox.latest.some(entry => entry.item.id === id)) inbox.load.retry();
      open({ kind: 'workItem', id });
    } else if (kind === 'agent') {
      open({ kind: 'agent', id: agent.sessionId, ...(opensOnTerminal(agent) && { section: 'terminal' as const }) });
    }
  }
  function workItemOf(id: string | undefined) {
    if (!id) return undefined;
    return { id, title: inbox.latest.find(entry => entry.item.id === id)?.item.title };
  }
  function describe(route: WorkspaceRoute): ViewDescription {
    switch (route.kind) {
      case 'workItem':
        return { title: workItemOf(route.id)?.title ?? restored.title(route) ?? route.title, workItem: workItemOf(route.id), icon: WorkItemGlyph };
      case 'agent': {
        const row = inbox.load.snapshot?.sessions.find(agent => agent.session_id === route.id);
        const receipt = route.id ? items.receipts.get(route.id) : undefined;
        const agent = row ?? (receipt ? { name: receipt.name ?? '', flow_agent: receipt.flowAgent } : null);
        const name = agent ? agentTitle(t, agent) : restored.title(route) ?? route.title;
        if (agent?.flow_agent === 'coordinator') return { title: t('workspace.coordinator'), row: 'agents', agentId: route.id, tone: row && agentTone(row) };
        const workItem = workItemOf(row?.work_item_id ?? receipt?.workItemId ?? undefined);
        return { title: name, tone: row && agentTone(row), agentId: route.id, ...(workItem ? { workItem } : { row: 'agents' }) };
      }
      case 'page': {
        const page = restored.page(route);
        const workItem = workItemOf(page?.workItem?.id ?? route.workItemId);
        const group = page?.kind && pageGroup(page.kind);
        /* A page with no work item names its project once the page reports
           it, and the Library until then. */
        return { title: page?.title ?? route.title, ...(group && { icon: LIBRARY_KIND_ICONS[group] }), ...(workItem
          ? { workItem: { ...workItem, title: workItem.title ?? page?.workItem?.title } }
          : page?.project ? { project: page.project } : { row: 'library' }) };
      }
      case 'library':
        return { row: 'library', icon: FACTORY_ROW_GLYPHS.library };
      case 'agents':
        return { row: 'agents' };
      case 'coordinator':
        return { title: t('workspace.coordinator') };
      case 'inbox':
        return { row: 'inbox' };
      default:
        return { title: route.title };
    }
  }
  return { started, report: restored.report, describe, receipts: items.receipts };
}
