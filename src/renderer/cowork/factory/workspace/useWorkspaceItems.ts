import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FactoryAgentInfo } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import { useRestoredTabs } from './useRestoredTabs';
import { onFactoryAgentPageSelection } from '../agent/agentPage';
import { agentTitle } from '../agents/agentsLabels';
import type { FactoryInbox } from '../inbox/useFactoryInbox';
import { routeKey, selectedTab, type WorkspaceRoute } from './workspaceModel';
import type { WorkspaceTabs } from './useWorkspaceTabs';

/* A Codex tab's trust step shows only in its Terminal, so its tab opens
   there. Every other launch opens on Chat. */
function opensOnTerminal(agent: FactoryAgentInfo): boolean {
  return agent.harness !== 'codex_engine' && agent.trustStep === true;
}

export function useWorkspaceItems(scope: string, tabs: WorkspaceTabs, inbox: FactoryInbox, restoredKeys: string[] | null, active: boolean,
  enabled: boolean, bringToFront: () => void) {
  const { t } = useTranslation('factory');
  const restored = useRestoredTabs(scope, tabs, inbox, restoredKeys, active, enabled);
  const [items, setItems] = useState(() => ({ scope, receipts: new Map<string, FactoryAgentInfo>() }));
  if (scope !== items.scope) setItems({ scope, receipts: new Map() });
  const { open } = tabs;
  const selected = selectedTab(tabs.layout);
  const visit = useMemo(() => ({ scope, active, key: selected?.key, route: tabs.route }), [scope, active, selected?.key, tabs.route]);
  const current = useRef(visit);
  useLayoutEffect(() => { current.current = visit; }, [visit]);
  function remember(agent: FactoryAgentInfo) {
    setItems(previous => previous.scope === scope ? { ...previous, receipts: new Map(previous.receipts).set(agent.sessionId, agent) } : previous);
  }
  const live = useRef({ openAgent, remember });
  function openAgent(id: string, terminalOnly: boolean) {
    bringToFront();
    open({ kind: 'agent', id, ...(terminalOnly && { section: 'terminal' as const }) }, { inPlace: active && tabs.route?.kind === 'workItem' });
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
      live.current.openAgent(agent.sessionId, opensOnTerminal(agent));
    });
    return () => { unselect(); unsubscribe(); };
  }, [enabled, scope]);
  function started(sourceKey: string, id: string, agent: FactoryAgentInfo) {
    if (!active || current.current !== visit || visit.key !== sourceKey || id !== agent.workItemId) return;
    remember(agent);
    const itemRoute: WorkspaceRoute = { kind: 'workItem', id };
    const agentRoute: WorkspaceRoute = { kind: 'agent', id: agent.sessionId, ...(opensOnTerminal(agent) && { section: 'terminal' as const }) };
    if (tabs.route?.kind === 'start' || tabs.route?.kind === 'welcome' || tabs.route?.kind === 'inbox') {
      if (!inbox.latest.some(entry => entry.item.id === id)) inbox.load.retry();
      /* The agent opens in place in its work item's tab, so Back shows the work item's page. */
      open(itemRoute, { sourceKey, atRoot: true });
      open(agentRoute, { sourceKey: routeKey(itemRoute), inPlace: true });
    } else if (tabs.route?.kind === 'workItem' && tabs.route.id === id) {
      open(agentRoute, { sourceKey, inPlace: true });
    } else if (tabs.route?.kind === 'agent') {
      open(agentRoute, { sourceKey, inPlace: sourceKey === routeKey(itemRoute) });
    }
  }
  function describe(route: WorkspaceRoute) {
    if (route.kind === 'workItem') return { title: inbox.latest.find(entry => entry.item.id === route.id)?.item.title };
    if (route.kind === 'agent') {
      const row = inbox.load.snapshot?.sessions.find(agent => agent.session_id === route.id);
      const receipt = route.id && items.receipts.get(route.id);
      const agent = row ?? (receipt ? { name: receipt.name ?? '', flow_agent: receipt.flowAgent } : null);
      const work = row?.work_item_id ?? (receipt && receipt.workItemId);
      const parent = work && inbox.latest.find(entry => entry.item.id === work)?.item.title;
      if (agent) {
        const name = agentTitle(t, agent);
        return { title: [name, parent].filter(Boolean).join(' · '), breadcrumb: name, state: row?.group ?? undefined };
      }
    }
    return { title: restored.title(route) ?? route.title };
  }
  return { started, report: restored.report, describe, receipts: items.receipts };
}
