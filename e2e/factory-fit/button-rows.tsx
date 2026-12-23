/* Every ask that ends in a row of buttons, as rows and as cards, and the
   coordinator's and a version's rows beside them, so Playwright can measure
   that each row keeps one line of at most two buttons and a ⋯. */
import { CoordinatorLifecycleCard } from '../../src/renderer/cowork/factory/coordinator/CoordinatorLifecycleCard';
import { FactoryAskCards } from '../../src/renderer/cowork/factory/asks/FactoryAskCards';
import type { FactoryAsk } from '../../src/renderer/cowork/factory/asks/types';
import { agent, ask, draftPrAsk, keptAsk, snapshot, workItem, workItemUuid } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../../src/renderer/cowork/factory/inbox/inboxSnapshot';
import { CoordinatorRow } from '../../src/renderer/cowork/factory/agents/AgentRow';
import { FactoryStandardsPane } from '../../src/renderer/cowork/factory/standards/FactoryStandardsPane';
import { WorkItemActionsProvider } from '../../src/renderer/cowork/factory/keys/workItemActions';

const params = new URLSearchParams(location.search);
const answer = async () => undefined;
const nothing = () => undefined;
const NOTE = { page_id: 'note-1', version: 2, markdown: 'Follow up with Build.', written_at: '2026-12-01T12:34:00Z',
  writer_name: 'coord-auth', writer_kind: 'session' as const, changed_since_stop: false };

const open = (id: string, fields: Partial<FactoryAsk>) => ask(id, {
  session_id: id, agent_name: 'Build', harness: 'claude_code', work_item_id: workItemUuid(1), opened_seq: 1, ...fields,
});
const permission = (id: string, fields: Partial<FactoryAsk> = {}) => open(id, { kind: 'permission', source: 'hook', summary: 'Bash', grant: {
  type: 'command', command: 'npm run test:fixtures', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] }, ...fields });

const ASKS: Readonly<Record<string, FactoryAsk>> = {
  permission: permission('permission'),
  'permission-held': permission('permission-held', { queue_blocked: true }),
  handoff: open('handoff', { kind: 'sign_off', source: 'sidecar', agent_name: 'Plan', summary: '# Add retry to the sync job\n\nRetry the fetch.',
    handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: false, then: { next_agent: 'build', goes_on: null, send_back_to: 'start_work',
      next_pick: { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false } } } }),
  'handoff-draft-pr': open('handoff-draft-pr', { kind: 'sign_off', source: 'sidecar', summary: 'Retry the fetch.',
    handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true, then: { next_agent: null, goes_on: 'draft_pr', send_back_to: 'build', next_pick: null } } }),
  plan: open('plan', { kind: 'plan_review', source: 'hook', handoff: null, summary: 'ExitPlanMode', plan: 'Retry three times with backoff.' }),
  linear: open('linear', { kind: 'reaches_people', source: 'mcp', answerable_in: ['inbox'],
    linear_write: { kind: 'ticket', team: 'ENG', priority: 1, title: 'Retry the sync', description: 'Keep retries bounded.' } }),
  'draft-pr': draftPrAsk('draft-pr'),
  kept: keptAsk('kept'),
  'session-close': open('session-close', { kind: 'session_close', summary: 'End Build?', answerable_in: ['inbox'] }),
};

/* The rows that aren't asks: a coordinator the user can resume, whose
   terminal is still open, in the Agents list, and Settings' standards. */
const COORDINATOR = agent('coordinator', null, { name: 'coordinator', flow_agent: 'coordinator', state: 'stopped', group: 'stopped',
  action_code: 'resume', watch_action_code: 'open_terminal' });
const standard = (kind: string, text: string) => ({ kind, text, bytes: text.length, source: text ? 'imported' : null,
  source_name: text ? '_' + kind + '-standards-the-whole-team-shares.md' : null, version: text ? 1 : null, updated_at: null,
  over_cap_on_disk: false, unreadable_on_disk: false });
const STANDARDS = [standard('coding', 'Run the tests.'), standard('writing', 'Use full sentences.'), standard('review', '')];
if (params.get('layout') === 'others') {
  const network = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (pathname.endsWith('/factory/standards')) return Response.json(STANDARDS);
    if (pathname.endsWith('/factory/memory-folder')) return Response.json({ default: null, project: null, effective: null });
    return network(input, init);
  };
}

function Others() {
  return <>
    <div className="factory-agents" data-row="agents"><CoordinatorRow agent={COORDINATOR} now={Date.parse(NOTE.written_at)} models={undefined} onOpen={nothing} /></div>
    <FactoryStandardsPane memoryMode="copilot" hints={{ autopilot: '', copilot: '', off: '' }} canEnableMemory onMemoryModeChange={nothing} />
  </>;
}

const SNAPSHOT = snapshot({ work_items: [workItem(1, { title: 'Add retry to the sync job', work_kind: 'small_fix' })] });

/* `layout=cards` draws the cards, `layout=others` the rows that aren't asks, and the asks' rows by default. */
export function ButtonRows() {
  if (params.get('layout') === 'others') return <Others />;
  const layout = params.get('layout') === 'cards' ? 'cards' : 'rows';
  return <InboxSnapshotProvider value={SNAPSHOT}>
    <WorkItemActionsProvider value={{ close: () => false }}>
      <div style={{ display: 'grid', gap: 16, padding: 12 }}>
        {Object.entries(ASKS).map(([name, one]) => <section key={name} data-row={name} style={{ minWidth: 0 }}>
          <FactoryAskCards layout={layout} asks={[one]} onAnswer={answer} onOpenTerminal={nothing} onOpenAgent={nothing} announce={false} />
        </section>)}
        {layout === 'cards' && [NOTE, null].map(note => <section key={String(note)} data-row={note ? 'coordinator' : 'coordinator-no-note'}>
          <CoordinatorLifecycleCard card={{ ask_id: 'restart', session_id: 'old', kind: 'coordinator_restart', stage: 'offer', note, stopped_at: NOTE.written_at }}
            projectId="auth" replaceReason={null} storeKey="fixture" agentName="coord-auth" harness="claude_code" disabled={false} onChanged={nothing} onOpenPage={nothing} />
        </section>)}
      </div>
    </WorkItemActionsProvider>
  </InboxSnapshotProvider>;
}
