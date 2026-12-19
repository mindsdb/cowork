/* The coordinator's page in Factory's own pane (.factory-workspace__panel,
   which scrolls), at `?height=` px tall. `&state=` is none, running, stopped
   or stopping, whose Stop could not ask the coordinator for its note because
   of a dialog in its terminal: the longest line a stop shows, with Stop now
   beside it. `&turns=` sets how many prompts its chat holds, and `&ask=1`
   adds the coordinator's open ask_user question at the end of the chat.
   `&queue=1` holds a long note for the coordinator in its send queue. */
import { useState } from 'react';
import '../../src/renderer/cowork/factory/workspace/factory-workspace.css';
import { useFactoryAsks } from '../../src/renderer/cowork/factory/asks/useFactoryAsks';
import { CoordinatorPage } from '../../src/renderer/cowork/factory/coordinator/CoordinatorPage';
import { agent, ask, minutesAgo, snapshot } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import { createSendQueueStore, SendQueueStoreProvider } from '../../src/renderer/cowork/factory/queue/sendQueueStore';

const SESSION = 'c0000000-0000-4000-8000-000000000001';
const params = new URLSearchParams(location.search);
const STATE = params.get('state') ?? 'running';
const TURNS = Number(params.get('turns') ?? 0);
const HEIGHT = Number(params.get('height') ?? 800);

const RUN_STATE = STATE === 'stopped' || STATE === 'stopping' ? STATE : 'working';
const coordinatorRow = STATE === 'none' ? null : agent(SESSION, null, {
  name: 'coordinator', flow_agent: 'coordinator', group: STATE === 'stopped' ? 'stopped' : 'working', state: RUN_STATE,
  launched_at: minutesAgo(60), launch_seq: 1, pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: false, launch_mode: 'own_login' },
  ...(STATE === 'stopping' ? { line_code: 'stop_wrap_up_unfinished', action_code: 'stop_now',
    line_args: { exit_code: null, background_tasks: 0, recurring_crons: 0, reason: null, until: null, cause: 'dialog' } } : {}),
});
const question = ask('mcp-question-eng5634', {
  kind: 'question', session_id: SESSION, agent_name: 'coordinator', summary: 'Which weekday do you prefer for releases: Tuesday or Thursday?',
  questions: [{ text: 'Which weekday do you prefer for releases: Tuesday or Thursday?', multi_select: false, is_other: true,
    options: [{ label: 'Tuesday', description: '' }, { label: 'Thursday', description: '' }] }],
  answerable_in: ['inbox', 'tab'],
});
const STATE_BODY = snapshot({ sessions: coordinatorRow ? [coordinatorRow] : [], open_asks: params.get('ask') === '1' ? [question] : [] });

const EVENTS = Array.from({ length: TURNS }, (_, index) => ({
  seq: index + 1, at: minutesAgo(TURNS - index), session_id: SESSION, harness: 'claude_code', source: 'hook', prompt_id: null, kind: 'turn.started',
  data: { turn_index: index + 1, opened_by: 'user', prompt: `Line ${index + 1}: check how the ledger rounds, and say whether it matches the invoice total`, spans: [] },
  partial_fields: [],
}));

/* Only the page's own reads are answered; its streams open and stay quiet. */
function answerReads() {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (pathname.endsWith('/factory/state')) return Response.json(STATE_BODY);
    if (pathname.endsWith('/coordinator')) return Response.json({ project_id: 'p1', name: 'general', replies: [], started: [],
      coordinator: STATE === 'none' ? null : { session_id: SESSION, name: 'coordinator', state: RUN_STATE,
        launched_at: minutesAgo(60), launch_seq: 1, harness: 'claude_code', launch_mode: 'own_login' } });
    if (pathname.endsWith(`/factory/sessions/${SESSION}/events`)) return Response.json({ items: EVENTS, as_of_seq: TURNS, epoch: 1, more: false });
    if (pathname.includes('/factory/')) return Response.json({}, { status: 404 });
    return realFetch(input, init);
  };
  window.EventSource = class extends EventTarget { close() {} } as unknown as typeof EventSource;
}

const QUEUED = params.get('queue') === '1' ? [{ sessionId: SESSION, agentName: 'coordinator', items: [{
  kind: 'text', id: 'queued-eng5634', sessionId: SESSION, agentName: 'coordinator', box: 'dock', reason: 'input_not_clear', queuedAt: minutesAgo(2),
  text: "For a layout test, reply with exactly 60 numbered lines, each one 'Line N: the ledger rounds at the invoice total.' Nothing else.",
}] }] : [];
const QUEUE = createSendQueueStore({
  type: async () => ({ kind: 'taken' }), act: async () => ({ kind: 'taken' }), snapshot: async () => ({ queues: QUEUED, returned: [] }), onChanged: () => () => {},
} as never);

export function Coordinator() {
  useState(answerReads);
  const load = { snapshot: STATE_BODY, loading: false, failed: false, stale: false, retry: () => undefined };
  /* The window's asks store, which the chat reads, as CoordinatorPanel opens it. */
  const windowAsks = useFactoryAsks('account');
  return <div className="factory-workspace" style={{ height: HEIGHT }}>
    <div className="factory-workspace__body"><div className="factory-workspace__grid">
      <div className="factory-workspace__panel" data-testid="coordinator-pane">
        <SendQueueStoreProvider value={QUEUE}>
          <CoordinatorPage route={{ kind: 'coordinator', projectId: 'p1' }} projectId="p1" projectName="general" storeKey="account"
            serverOnline inbox={{ load, latest: [], asks: [], answer: () => undefined, windowAsks } as never} models={undefined} active focused
            onOpenHarness={() => undefined} onBack={() => undefined} onOutcome={() => undefined} onOpenPage={() => undefined} />
        </SendQueueStoreProvider>
      </div>
    </div></div>
  </div>;
}
