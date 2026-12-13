/* The Inbox's side bar groups in a side bar `width` px wide (300, its default),
   as RT4-After-Two draws them: four work items under Needs you, one of them at
   "Start work · Your sign-off" and one with the longest title and wait line,
   then one under In progress at "Build · Code", one Idle and one to-do. */
import React, { useEffect } from 'react';
import { InboxSidebarSection } from '../../src/renderer/cowork/factory/inbox/InboxSidebarSection';
import { agent, ask, snapshot, workItem, workItemUuid } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import { buildEntries } from '../../src/renderer/cowork/factory/inbox/inboxModel';
import type { FactoryInbox } from '../../src/renderer/cowork/factory/inbox/useFactoryInbox';

const LONG_TITLE = 'Probe Stop with a permission ask while the review agent waits on a merge conflict in a second repository';
const LONG_WAIT = 'Run pnpm test --filter login --repeat 20 --reporter verbose --bail 3 in packages/web-client?';

/* Times count back from the page's own clock, which the side bar reads. */
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const STATE = snapshot({
  work_items: [
    workItem(1, { title: '12c: probe Stop with a permission ask', flow_step: 'start_work', agent_step: 'sign_off', session_ids: ['s1'] }),
    workItem(2, { title: '12b: probe Stop on an idle agent', session_ids: ['s2'] }),
    workItem(3, { title: LONG_TITLE, session_ids: ['s3'] }),
    workItem(4, { title: '12a: probe the Stop wrap-up', session_ids: ['s4'] }),
    workItem(5, { title: '12d: probe Resume after a crash', agent_step: 'code', session_ids: ['s5'] }),
    workItem(6, { title: '12e: probe an idle agent', agent_step: 'code', session_ids: ['s6'] }),
    workItem(7, { title: 'Rotate the deploy key', item_type: 'todo', state: 'draft', flow_step: null, agent_step: null, work_kind: 'ops' }),
  ],
  sessions: [
    agent('s1', workItemUuid(1), { name: 'Start work', flow_agent: 'start_work', state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: ago(240) }),
    agent('s2', workItemUuid(2), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: ago(239) }),
    agent('s3', workItemUuid(3), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: ago(30) }),
    agent('s4', workItemUuid(4), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: ago(8) }),
    agent('s5', workItemUuid(5), { state_since: ago(12) }),
    agent('s6', workItemUuid(6), { state: 'idle', group: 'idle', line_code: 'idle', state_since: ago(1500) }),
  ],
  open_asks: [
    ask('a1', { session_id: 's1', agent_name: 'Start work', work_item_id: workItemUuid(1), summary: 'Start Build?', opened_at: ago(240) }),
    ask('a2', { session_id: 's2', work_item_id: workItemUuid(2), summary: 'Write probe.txt?', opened_at: ago(239) }),
    ask('a3', { session_id: 's3', work_item_id: workItemUuid(3), summary: LONG_WAIT, opened_at: ago(30) }),
    ask('a4', { session_id: 's4', work_item_id: workItemUuid(4), summary: 'Sign off Start work’s ticket draft?', opened_at: ago(8) }),
  ],
});

const noop = () => {};

/* The side bar reads only the entries, the load and the view; the rest answers nothing. */
const INBOX = {
  load: { snapshot: STATE, loading: false, failed: false, stale: false, syncedAt: null, retry: noop },
  asks: [], answer: noop, undoRuleSave: noop, rulesOnly: false, setRulesOnly: noop,
  openAskCount: 4, newAskCount: 0, markAsksSeen: noop, showNotification: noop,
  entries: buildEntries(STATE), latest: buildEntries(STATE), pendingUpdates: 0, applyUpdates: noop,
  holdHandlers: () => ({}), releaseList: noop,
  view: { kind: 'list' }, showTab: noop, showList: noop, showItem: noop,
} as unknown as FactoryInbox;

export function SideBar({ width }: { width: number }) {
  useEffect(() => { document.body.setAttribute('data-ready', '1'); }, []);
  return (
    <nav data-testid="sidebar" className="factory-sidebar" style={{ width, padding: '0 10px', boxSizing: 'border-box' }}>
      <InboxSidebarSection inbox={INBOX} active={false} envLines={[]} />
    </nav>
  );
}
