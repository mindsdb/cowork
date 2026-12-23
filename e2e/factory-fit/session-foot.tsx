/* A work item's Terminal at `?height=` px tall, with `&items=` texts queued
   for its Build under it, while another agent holds Build's folder, so the
   Resume block shows in the same foot. Each text is the board's, six lines
   in a 400px pane, or with `&words=long` one of well over eight, and each
   waits for a pause, or with `&hold=dialog` for a dialog the screen check
   saw, whose two lines are the longest. The spec
   stubs desktop main's launcher before the page loads (sessionFoot in
   factory-fit.spec.ts), since platform/host.ts reads it once. */
import { WorkItemSession } from '../../src/renderer/cowork/factory/inbox/WorkItemSession';
import { agent, minutesAgo, snapshot, workItem } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import { createSendQueueStore, SendQueueStoreProvider } from '../../src/renderer/cowork/factory/queue/sendQueueStore';

const params = new URLSearchParams(location.search);
/* The session the spec's launcher stub lists. */
const SESSION = 'b0000000-0000-4000-8000-000000000001';
const TEXT = 'Please check the failing sync test again and tell me which of the three retries timed out, then compare it with the run from this morning'
  + ' and say whether the fix in the parser holds for the long file names too, since that is what broke before.';

const item = workItem(12, { branch: 'fix/flaky-login-test' });
const build = agent(SESSION, item.id, { flow_agent: 'build', state: 'idle', group: 'idle' });
const load = { loading: false, failed: false, snapshot: snapshot({ sessions: [build], work_items: [item] }), retry: () => undefined };

const LONG = TEXT + ' If the fix doesn’t hold, write down the exact file names that fail, the number of characters in each, and the line of the'
  + ' parser that cuts them. Then look at the retry log from the last three runs, list each wait in seconds, and tell me whether the third retry'
  + ' ever ran at all. Don’t change the parser yet: I want to read what you found first.';
const WORDS = params.get('words') === 'long' ? LONG : TEXT;
const HOLD = params.get('hold') === 'dialog' ? { reason: 'needs_you', screen: 'unrecognized' } : { reason: 'writer_paused' };

const ITEMS = Array.from({ length: Number(params.get('items') ?? 1) }, (_, index) => ({
  kind: 'text', id: `queued-${index + 1}`, sessionId: SESSION, agentName: build.name, box: 'chat_view', text: `${index + 1}. ${WORDS}`,
  ...HOLD, queuedAt: minutesAgo(3 - index),
}));
const QUEUE = createSendQueueStore({
  type: async () => ({ kind: 'taken' }), act: async () => ({ kind: 'taken' }), onChanged: () => () => {},
  snapshot: async () => ({ queues: [{ sessionId: SESSION, agentName: build.name, items: ITEMS }], returned: [] }),
} as never);

export function SessionFoot() {
  return <div data-testid="panel" style={{ display: 'flex', height: Number(params.get('height') ?? 520) }}>
    <SendQueueStoreProvider value={QUEUE}>
      <WorkItemSession item={item} agent={build} view="terminal" active load={load} models={undefined} />
    </SendQueueStoreProvider>
  </div>;
}
