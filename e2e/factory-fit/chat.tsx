/* A hosted agent's Chat with its composer: `&read=failed` answers its read
   with an error, and without it the Chat shows its prompts and their rail.
   `&prompts=` sets how many prompts it holds (3 by default), and `&replies=1`
   gives each prompt its reply. The Chat sits in
   a pane that scrolls, as a work item's tab panel does. */
import { useState } from 'react';
import type { HostedAgentInfo } from '../../src/shared/factory-launch';
import { HostedAgentChat } from '../../src/renderer/cowork/factory/agent/HostedAgentChat';
import { HostedAgentComposer } from '../../src/renderer/cowork/factory/agent/HostedAgentComposer';
import { useRunningPicks } from '../../src/renderer/cowork/factory/agent/useRunningPicks';
import { agent, workItemUuid } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import { createSendQueueStore, SendQueueStoreProvider } from '../../src/renderer/cowork/factory/queue/sendQueueStore';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const FIRST_PROMPTS = ['Where else does a total round before the invoice adds it up?', 'Check how the ledger rounds, and say whether it matches',
  'Plan the fix: one rounding at the invoice total, half to even'];
const COUNT = Number(new URLSearchParams(location.search).get('prompts') ?? FIRST_PROMPTS.length);
const PROMPTS = Array.from({ length: COUNT }, (_, index) => FIRST_PROMPTS[index] ?? `Prompt ${index + 1}: check the next invoice's rounding`);
const REPLIES = new URLSearchParams(location.search).get('replies') === '1';
const TURNS = PROMPTS.flatMap((prompt, index) => [
  { kind: 'turn.started', data: { turn_index: index + 1, opened_by: 'user', prompt, spans: [] } },
  ...(REPLIES ? [{ kind: 'turn.ended', data: { turn_index: index + 1, reason: 'stop', reply: `Reply ${index + 1}: the **invoice total** rounds half to even.`,
    historical: false, phantom: false, restored: false } }] : []),
]);
const EVENTS = TURNS.map((turn, index) => ({
  seq: index + 1, at: new Date(Date.now() - (30 - index) * 60_000).toISOString(), session_id: SESSION, harness: 'claude_code', source: 'hook',
  prompt_id: null, partial_fields: [], ...turn,
}));

/* Only the Chat's own reads are answered here; its stream opens and stays quiet. */
function answerReads(failed: boolean) {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (!pathname.endsWith(`/factory/sessions/${SESSION}/events`)) return realFetch(input, init);
    return failed ? Response.json({}, { status: 500 }) : Response.json({ items: EVENTS, as_of_seq: EVENTS.length, epoch: 1, more: false });
  };
  window.EventSource = class extends EventTarget { close() {} } as unknown as typeof EventSource;
}

const QUEUE = createSendQueueStore({
  type: async () => ({ kind: 'taken' }), act: async () => ({ kind: 'taken' }), snapshot: async () => ({ queues: [], returned: [] }), onChanged: () => () => {},
} as never);

const HOSTED: HostedAgentInfo = {
  sessionId: SESSION, launchSeq: 1, name: 'Build', flowAgent: 'build', workItemId: workItemUuid(1), cliVersion: '2.1.322',
  model: 'claude-opus-5-5', effort: 'high', ultracode: false, running: true, exitCode: null, permissionMode: null, cwd: '/work', commit: null,
};

export function Chat() {
  useState(() => answerReads(new URLSearchParams(location.search).get('read') === 'failed'));
  const row = agent(SESSION, workItemUuid(1), { name: 'Build', pick: { model: 'claude-opus-5-5', effort: 'high', ultracode: false, launch_mode: 'own_login' } });
  const picks = useRunningPicks({ sessionId: SESSION, harness: 'claude_code', row, hosted: HOSTED });
  return <div data-testid="chat-pane" style={{ height: 620, display: 'flex', overflow: 'auto' }}>
    <SendQueueStoreProvider value={QUEUE}>
      <HostedAgentChat sessionId={SESSION} harness="claude_code" agentName="Build" watchLevel="full" watchCause={null} terminalPrompt={null}
        recordsDeleted={false} store={{ epoch: 1, seq: EVENTS.length } as never} active onOpenTerminal={() => undefined}
        footer={<HostedAgentComposer sessionId={SESSION} harness="claude_code" agentName="Build" live picks={picks} row={row}
          projectId={null} />} />
    </SendQueueStoreProvider>
  </div>;
}
