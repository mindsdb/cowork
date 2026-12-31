import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FactoryAgentInfo } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import type { StatusTone } from '../../components/collection/StatusDot';
import { useRestoredTabs } from './useRestoredTabs';
import { onFactoryAgentPageSelection } from '../agent/agentPage';
import { agentTitle } from '../agents/agentsLabels';
import type { InboxAgent, InboxSnapshot } from '../inbox/inboxModel';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { agentChip } from '../inbox/agentControl';
import { agentPlace, agentWork, workTone } from '../inbox/stageState';
import { pageGroup } from '../library/pages';
import { LIBRARY_KIND_ICONS } from '../parts/kindIcons';
import { FACTORY_ROW_GLYPHS } from './FactorySideBar';
import { WorkItemGlyph } from '../parts/glyphs';
import type { ViewDescription } from './types';
import { activeView, routeKey, type WorkspaceRoute } from './workspaceModel';
import type { WorkspaceTabs } from './useWorkspaceTabs';

/* A Codex tab's trust step shows only in its Terminal, so its view opens
   there. Every other launch opens on Chat. */
export function opensOnTerminal(agent: FactoryAgentInfo): boolean {
  return agent.harness === 'codex_tab' && agent.trustStep === true;
}

/* The tone of an agent's tab. A pause under way keeps Working's tone, also
   once the agent's turn ended before its note was written. */
function agentTone(row: InboxAgent, snapshot: InboxSnapshot): StatusTone {
  const work = agentWork(row, agentPlace(snapshot, row), snapshot.open_asks);
  return workTone(agentChip(row, work) === 'pausing' ? 'working' : work, row);
}

export function useWorkspaceItems(scope: string, tabs: WorkspaceTabs, inbox: FactoryInbox, restoredTabs: readonly string[] | null, active: boolean,
  enabled: boolean, bringToFront: () => void) {
  const { t } = useTranslation('factory');
  const restored = useRestoredTabs(scope, tabs, inbox, restoredTabs, active, enabled);
  const [items, setItems] = useState(() => ({ scope, receipts: new Map<string, FactoryAgentInfo>() }));
  if (scope !== items.scope) setItems({ scope, receipts: new Map() });
  const { open } = tabs;
  const shownView = activeView(tabs.layout);
  const visit = useMemo(() => ({ scope, active, key: routeKey(shownView), route: shownView }), [scope, active, shownView]);
  const current = useRef(visit);
  useLayoutEffect(() => { current.current = visit; }, [visit]);
  function remember(agent: FactoryAgentInfo) {
    setItems(previous => previous.scope === scope ? { ...previous, receipts: new Map(previous.receipts).set(agent.sessionId, agent) } : previous);
  }
  const openedAgent = shownView.kind === 'agent' ? shownView.id : undefined;
  const coordinatorVisible = shownView.kind === 'coordinator' || Boolean(openedAgent &&
    (items.receipts.get(openedAgent)?.flowAgent ?? inbox.load.snapshot?.sessions.find(row => row.session_id === openedAgent)?.flow_agent) === 'coordinator');
  const live = useRef({ openAgent, remember, coordinatorVisible });
  function openAgent(id: string, terminalOnly: boolean, workItemId?: string | null) {
    bringToFront();
    open({ kind: 'agent', id, ...(workItemId && { workItemId }), ...(terminalOnly && { section: 'terminal' as const }) });
  }
  useLayoutEffect(() => { live.current = { openAgent, remember, coordinatorVisible }; });
  useEffect(() => {
    if (!enabled) return;
    const unselect = onFactoryAgentPageSelection((target, terminalOnly = false) => {
      if (!target) return;
      if (typeof target !== 'string') live.current.remember(target);
      live.current.openAgent(typeof target === 'string' ? target : target.sessionId, terminalOnly, typeof target === 'string' ? undefined : target.workItemId);
    });
    const unsubscribe = factoryLaunch.onOpened(agent => {
      /* Work-item launches navigate through the initiating card's receipt. */
      if (agent.workItemId) return;
      live.current.remember(agent);
      /* The coordinator can start in the background on entry or for a Library
         send. Its broadcast must keep the user's destination. Only the
         coordinator's own view presents its terminal. */
      if (agent.flowAgent === 'coordinator' && !live.current.coordinatorVisible) return;
      live.current.openAgent(agent.sessionId, opensOnTerminal(agent));
    });
    return () => { unselect(); unsubscribe(); };
  }, [enabled, scope]);
  /* A start navigates while its source view still shows. From the Inbox
     list, it opens its work item's page, on Overview, where the new session
     shows beside the document. On the work item's own
     page, the page stays on the tab the user is on, and its session window
     takes the new session. From an agent's own page, the new agent's page
     opens in its place. */
  function started(sourceKey: string, id: string, agent: FactoryAgentInfo) {
    if (!active || current.current !== visit || visit.key !== sourceKey || id !== agent.workItemId) return;
    remember(agent);
    const kind = visit.route.kind;
    if (kind === 'inbox') {
      if (!inbox.latest.some(entry => entry.item.id === id)) inbox.load.retry();
      open({ kind: 'workItem', id });
    } else if (kind === 'agent') {
      open({ kind: 'agent', id: agent.sessionId, workItemId: id, ...(opensOnTerminal(agent) && { section: 'terminal' as const }) });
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
        const { snapshot } = inbox.load;
        const row = snapshot?.sessions.find(agent => agent.session_id === route.id);
        const tone = snapshot && row ? agentTone(row, snapshot) : undefined;
        const receipt = route.id ? items.receipts.get(route.id) : undefined;
        const agent = row ?? (receipt ? { name: receipt.name ?? '', flow_agent: receipt.flowAgent } : null);
        const name = agent ? agentTitle(t, agent) : restored.title(route) ?? route.title;
        if (agent?.flow_agent === 'coordinator') return { title: t('workspace.coordinator'), row: 'agents', agentId: route.id, tone };
        const workItem = workItemOf(row?.work_item_id ?? receipt?.workItemId ?? route.workItemId);
        return { title: name, tone, agentId: route.id, ...(workItem ? { workItem } : { row: 'agents' }) };
      }
      case 'page': {
        const page = restored.page(route);
        const workItem = workItemOf(page?.workItem?.id ?? route.workItemId);
        const group = page?.kind && pageGroup(page.kind);
        /* A page with no work item names its project once the page reports
           it, and the Library until then. */
        return { title: page?.title ?? route.title, ...(group && { icon: LIBRARY_KIND_ICONS[group] }), ...(workItem
          ? { workItem: { ...workItem, title: workItem.title ?? (page?.workItem ? page.workItem.title : route.workItemTitle) } }
          : page?.project ? { project: page.project } : { row: 'library' }) };
      }
      case 'library':
        return { row: 'library', icon: FACTORY_ROW_GLYPHS.library };
      case 'projects': case 'connectors':
        return { row: route.kind, icon: FACTORY_ROW_GLYPHS[route.kind] };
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
  return { started, report: restored.report, describe, receipts: items.receipts, reports: restored.reports };
}
