/* A Factory pane beside a side bar's buttons, for where the keyboard goes as
   a page opens: a work item's page, its agent's own page and the
   coordinator's, each over the real terminal of the agent the spec's launcher
   stub hosts (hostTerminal in factory-fit.spec.ts). The buttons open each
   page as a side bar row does. A `fixture-notify` event on the window opens
   the page its detail names with no click, as an OS notification's click
   does. */
import { useEffect, useState } from 'react';
import '../../src/renderer/cowork/factory/workspace/factory-workspace.css';
import { FactoryAgentTab } from '../../src/renderer/cowork/factory/agent/FactoryAgentTab';
import { useFactoryAsks } from '../../src/renderer/cowork/factory/asks/useFactoryAsks';
import { CoordinatorPage } from '../../src/renderer/cowork/factory/coordinator/CoordinatorPage';
import { agent, minutesAgo, snapshot, workItem } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import { buildEntries } from '../../src/renderer/cowork/factory/inbox/inboxModel';
import { InboxSnapshotProvider } from '../../src/renderer/cowork/factory/inbox/inboxSnapshot';
import { WorkItemPage } from '../../src/renderer/cowork/factory/inbox/WorkItemPage';
import { FactoryWorkspace } from '../../src/renderer/cowork/factory/workspace/FactoryWorkspace';
import { useWorkspaceTabs } from '../../src/renderer/cowork/factory/workspace/useWorkspaceTabs';
import type { WorkspaceRoute } from '../../src/renderer/cowork/factory/workspace/workspaceModel';

const SESSION = 'b0000000-0000-4000-8000-000000000001';
const COORDINATOR = new URLSearchParams(location.search).has('coordinator');
const item = workItem(12, { title: 'Fix the flaky login test', session_ids: COORDINATOR ? [] : [SESSION] });
const row = agent(SESSION, COORDINATOR ? null : item.id, {
  name: COORDINATOR ? 'coordinator' : 'build', flow_agent: COORDINATOR ? 'coordinator' : 'build', state: 'working', group: 'working',
  launched_at: minutesAgo(5), launch_seq: 1,
});
const STATE = snapshot({ sessions: [row], work_items: [item] });
const entries = buildEntries(STATE);
const nothing = () => undefined;
const load = { snapshot: STATE, failed: false, loading: false, stale: false, live: true, syncedAt: null, retry: nothing };

/* Only the pages' own reads are answered; their streams open and stay quiet. */
function answerReads() {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (pathname.endsWith('/factory/state')) return Response.json(STATE);
    if (pathname.endsWith('/coordinator')) return Response.json({ project_id: 'p1', name: 'general', replies: [], started: [],
      coordinator: { session_id: SESSION, name: 'coordinator', state: 'working', launched_at: minutesAgo(5), launch_seq: 1,
        harness: 'claude_code', launch_mode: 'own_login' } });
    if (pathname.endsWith('/events')) return Response.json({ items: [], as_of_seq: 0, epoch: 1, more: false });
    if (pathname.includes('/factory/')) return Response.json({}, { status: 404 });
    return realFetch(input, init);
  };
  window.EventSource = class extends EventTarget { close() {} } as unknown as typeof EventSource;
}

const ITEM: WorkspaceRoute = { kind: 'workItem', id: item.id, title: item.title };
const AGENT: WorkspaceRoute = { kind: 'agent', id: SESSION, title: 'Build', workItemId: item.id };
const COORDINATOR_PAGE: WorkspaceRoute = { kind: 'coordinator', projectId: 'p1' };
const OPENS: Readonly<Record<string, WorkspaceRoute>> = {
  'Open work item': ITEM,
  'Open agent': AGENT,
  "Open agent's Terminal": { ...AGENT, section: 'terminal' },
  'Open coordinator': COORDINATOR_PAGE,
  "Open coordinator's Terminal": { ...COORDINATOR_PAGE, section: 'terminal' },
  'Open Agents': { kind: 'agents' },
};
/* The route each notification's click opens, as openAgentOpening and the window build it. */
const NOTIFIED: Readonly<Record<string, () => WorkspaceRoute>> = {
  agent: () => ({ ...AGENT, section: 'terminal', notification: { kind: 'agent', sessionId: SESSION, workItemId: item.id, askId: 'ask-1' } as never }),
  workItem: () => ({ ...ITEM, notification: { kind: 'work-item', workItemId: item.id, askId: 'ask-1' } }),
};

export function TerminalFocus() {
  useState(answerReads);
  const tabs = useWorkspaceTabs('account');
  const { open } = tabs;
  const windowAsks = useFactoryAsks('account');
  const inbox = { load, asks: [], latest: entries, answer: nothing, windowAsks } as never;
  useEffect(() => {
    const notify = (event: Event) => open(NOTIFIED[(event as CustomEvent<string>).detail]());
    window.addEventListener('fixture-notify', notify);
    return () => window.removeEventListener('fixture-notify', notify);
  }, [open]);
  return <div style={{ display: 'flex', height: 860 }}>
    <nav aria-label="Side bar" style={{ width: 180, flex: 'none' }}>
      {Object.entries(OPENS).map(([name, route]) => <button key={name} type="button" onClick={() => tabs.open(route)}>{name}</button>)}
    </nav>
    <InboxSnapshotProvider value={STATE}>
      <FactoryWorkspace tabs={tabs} renderRoute={(route, { active }) => {
        if (route.kind === 'workItem') return <WorkItemPage entry={entries[0]} load={load} titleOf={nothing} models={undefined}
          visible={active} navigationActive={active} connected />;
        if (route.kind === 'agent') return <FactoryAgentTab sessionId={SESSION} navigation={route} section={route.section} notification={route.notification}
          active={active} focused={active} inbox={inbox} onBack={nothing} onOutcome={nothing} />;
        if (route.kind === 'coordinator') return <CoordinatorPage route={route} projectId="p1" projectName="general" storeKey="account" serverOnline
          inbox={inbox} models={undefined} active={active} focused={active} onOpenHarness={nothing} onBack={nothing} onOutcome={nothing}
          onOpenPage={nothing} />;
        return <p>{route.kind}</p>;
      }} />
    </InboxSnapshotProvider>
  </div>;
}
