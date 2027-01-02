/* The agent page and the work-item stage row with the asks drawn on the
   five Factory boards. Both views read the same shaped records as the app.
   The agent page is `?height=` px tall, and with `&queue=` its agent's send
   queue holds that text for the dialog its ask opened. */
import { FactoryAgentTab } from '../../src/renderer/cowork/factory/agent/FactoryAgentTab';
import { FactoryAskCards } from '../../src/renderer/cowork/factory/asks/FactoryAskCards';
import type { AskAnswer, FactoryAsk } from '../../src/renderer/cowork/factory/asks/types';
import { agent, ask, minutesAgo, snapshot, workItem, workItemUuid } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import { buildEntries } from '../../src/renderer/cowork/factory/inbox/inboxModel';
import { InboxSnapshotProvider } from '../../src/renderer/cowork/factory/inbox/inboxSnapshot';
import { WorkItemActionsProvider } from '../../src/renderer/cowork/factory/keys/workItemActions';
import { createSendQueueStore, SendQueueStoreProvider } from '../../src/renderer/cowork/factory/queue/sendQueueStore';
import { WorkItemStageRow } from '../../src/renderer/cowork/factory/inbox/WorkItemStageRow';

const params = new URLSearchParams(location.search);
const scene = params.get('scene');
const plan = scene === 'ticket';
const stage = plan ? 'start_work' : 'build';
const name = plan ? 'Plan' : 'Build';
const session = '2ed04e18-0000-4000-8000-000000000001';
const title = 'Add retry to the sync job';
const item = workItem(1, { title, work_kind: 'feature', session_ids: [session], flow_step: stage,
  sources: [{ provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' }],
  agent_step: scene === 'refusal' ? 'plan' : scene === 'sub-issues' || scene === 'repeated' ? 'code' : 'sign_off' });
const harness = params.get('harness') === 'codex' ? 'codex_tab' : 'claude_code';
const member = agent(session, item.id, { name, flow_agent: stage, harness, state: 'needs_you', group: 'needs_you', line_code: null });

const draft = [
  '# Add retry to the sync job',
  'The sync job gives up after one timeout, so a slow API call leaves the nightly import half done.',
  '## Acceptance criteria',
  '- Retry a timeout or a 503 three times with backoff.\n- Log each retry and its wait.\n- A retry never writes a row twice.',
  ...(params.has('long') ? [
    '## Regression cases',
    [
      'When the first request times out, schedule another attempt after the backoff interval.',
      'When the second attempt succeeds, publish the imported row once and clear its pending retry.',
      'When all attempts time out, leave the cursor at the last committed row so the next nightly run can resume.',
      'When a write succeeds but its response is lost, look up the same import key before writing again.',
      'When the process restarts during backoff, restore the scheduled time and original attempt count.',
      'When a retry receives a 503, log the response status and the delay before the next request.',
      'When an API returns a permanent error, stop retrying and report the failing row and status.',
      'When two imports reach the same row, only the one holding the import lock may advance its cursor.',
    ].map(testCase => '- ' + testCase).join('\n'),
  ] : []),
  'Team Northwind · ENG  Priority Urgent',
].join('\n\n');

function opening(id: string, fields: Partial<FactoryAsk>): FactoryAsk {
  return ask(id, { agent_name: name, session_id: session, harness, work_item_id: workItemUuid(1),
    opened_seq: 15, storeEpoch: 1, opened_at: minutesAgo(1), repeatedly_asking: params.has('repeated'), ...fields });
}

/* Sub-issues that wait for the go: a full card, in the Chat or under the stage row. */
function subIssues(): FactoryAsk {
  return opening('sub-issues', { kind: 'reaches_people', source: 'sidecar', answerable_in: ['inbox'],
    summary: 'Sub-issues of NW-128 · Add retry to the sync job', linear_write: {
      kind: 'sub_issues', parent: 'NW-128', priority: 1, team_name: 'Northwind', team: 'ENG',
      parts: ['Retry the fetch with backoff', 'Make the row write safe to repeat', 'Log each retry with its wait']
        .map((part, index) => ({ label: ['a', 'b', 'c'][index], title: part, description: 'Changes the sync worker for NW-128.' })),
    } });
}

function sceneAsks(): FactoryAsk[] {
  switch (scene) {
    case 'ticket':
      return [opening('ticket', { kind: 'sign_off', source: 'sidecar', summary: draft,
        handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true, then: {
          next_agent: 'build', send_back_to: 'start_work', goes_on: null,
          next_pick: { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false },
        } } })];
    case 'sub-issues':
      return [subIssues()];
    case 'stage-card':
      return [opening('question', { kind: 'question', source: 'hook', summary: 'Which branch?', opened_seq: 16 }), subIssues()];
    case 'terminal':
      return [opening('terminal', { kind: 'sign_off', source: 'sidecar', summary: 'Build added the retries and covered them with tests.',
        handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true,
          then: { next_agent: null, send_back_to: 'build', goes_on: 'draft_pr', next_pick: null } } })];
    case 'repeated':
      return Array.from({ length: 11 }, (_, index) => {
        const command = 'pnpm vitest run test/api/' + (index === 0 ? 'sessions' : 'sync-' + index) + '.test.ts';
        return opening('repeat-' + index, { source: 'hook', opened_seq: 15 + index, repeatedly_asking: true,
          opened_at: new Date(Date.now() - (60 - index * 5) * 1000 + 1000).toISOString(),
          answerable_in: ['tab'], summary: 'Run ' + command + '?', grant: {
            type: 'command', command, paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [],
          } });
      });
    case 'refusal':
      return [opening('refusal', { kind: 'plan_review', source: 'hook', summary: 'Approve Build’s plan?',
        plan: 'Retry three times with backoff and make each write safe to repeat.', refused_at: minutesAgo(1) })];
    default:
      throw new Error('Unknown ask placement scene: ' + scene);
  }
}

const queued = params.get('queue');
const QUEUE = createSendQueueStore({
  type: async () => ({ kind: 'taken' }), act: async () => ({ kind: 'taken' }), onChanged: () => () => {},
  snapshot: async () => ({ returned: [], queues: queued === null ? [] : [{ sessionId: session, agentName: name, items: [{
    kind: 'text', id: 'queued-1', sessionId: session, agentName: name, box: 'chat_view', text: queued, reason: 'needs_you',
    screen: 'unrecognized', queuedAt: minutesAgo(1),
  }] }] }),
} as never);

const nothing = () => undefined;
const answer = async (askId: string, body: AskAnswer) => {
  window.dispatchEvent(new CustomEvent('factory-fit-answer', { detail: { askId, body } }));
};
const actions = { close: () => false };

export function AskPage() {
  const asks = sceneAsks();
  const state = snapshot({ sessions: [member], work_items: [item], open_asks: asks });
  const entries = buildEntries(state);
  if (scene === 'repeated' || scene === 'refusal' || scene === 'stage-card' || params.has('repeated')) {
    return <div style={{ minHeight: 470, padding: 18 }}>
      <WorkItemStageRow agent={member} entry={entries[0]} events={[]} live
        answers={<FactoryAskCards layout="rows" asks={asks} onAnswer={answer} onOpenAgent={nothing} onOpenTerminal={nothing}
          agentName={() => name} workItemTitle={() => title} announce={false} />} />
    </div>;
  }
  const load = { snapshot: state, failed: false, loading: false, stale: false, live: true, syncedAt: null, retry: nothing };
  return <div style={{ height: Number(params.get('height') ?? 760), display: 'flex' }}>
    <SendQueueStoreProvider value={QUEUE}><InboxSnapshotProvider value={state}>
      <WorkItemActionsProvider value={actions}>
        <FactoryAgentTab sessionId={session} section={scene === 'terminal' ? 'terminal' : 'chat'}
          active focused inbox={{ load, asks, latest: entries, answer }} onBack={nothing} onOutcome={nothing} />
      </WorkItemActionsProvider>
    </InboxSnapshotProvider></SendQueueStoreProvider>
  </div>;
}
