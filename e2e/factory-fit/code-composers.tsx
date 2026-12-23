/* The composers Factory and Code mode draw on the shared frame. `engine` is a
   Codex engine agent's Chat, whose composer holds the agent's model and
   effort beside Send; `&status=running` has it work, so Stop shows too.
   `code-task` is Code mode's new task. */
import { useState } from 'react';
import type { CodingSession } from '../../src/renderer/cowork/code/api';
import { NewTaskPanel } from '../../src/renderer/cowork/code/NewTaskPanel';
import { EngineAgentChat } from '../../src/renderer/cowork/factory/agent/EngineAgentChat';
import { workItemUuid } from '../../src/renderer/cowork/factory/inbox/inboxFixtures';
import '../../src/renderer/cowork/code/code.css';

const SESSION = 'e0000000-0000-4000-8000-000000000001';
const MODELS = [{ id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
const MODEL_META = { modelProviders: { 'gpt-sol-6-1': 'openai' }, modelEfforts: { 'gpt-sol-6-1': { efforts: ['low', 'medium', 'high', 'xhigh'] } } };
const SAID = [
  { type: 'user_message', title: 'You', text: 'Check how the ledger rounds.' },
  { type: 'agent_message', title: 'Codex', text: 'The ledger rounds each line, and the invoice rounds its total.' },
];
const EVENTS = SAID.map((said, index) => ({
  schema_version: 1, seq: index + 2, timestamp: '2026-12-01T10:00:00Z', phase: 'completed', data: {}, ...said,
}));

/* Only the parts' own reads are answered here; their streams open and stay quiet. */
function answerReads() {
  const status = new URLSearchParams(location.search).get('status') === 'running' ? 'running' : 'completed';
  const session: CodingSession = {
    schema_version: 1, id: SESSION, title: 'Trace the failure', engine_id: 'codex', engine_adapter_version: '1',
    model: 'gpt-sol-6-1', reasoning_effort: 'xhigh', permission_mode: 'read_only', task_mode: 'build', status,
    source_path: '/work/repo', workspace_path: '/work/repo', workspace_kind: 'git_worktree', source_dirty: false,
    event_count: EVENTS.length, created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:01:00Z', factory_owned: true,
  };
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (pathname.endsWith(`/sessions/${SESSION}`)) return Response.json(session);
    if (pathname.endsWith(`/sessions/${SESSION}/events`)) return Response.json({ items: EVENTS, next_seq: EVENTS.length + 1 });
    if (pathname.endsWith('/coding/models')) return Response.json({ items: MODELS.map(({ id }) => id) });
    if (pathname.startsWith('/api/')) return Response.json({}, { status: 404 });
    return realFetch(input, init);
  };
  window.EventSource = class extends EventTarget { close() {} } as unknown as typeof EventSource;
}

export function EngineChat() {
  useState(answerReads);
  return <div data-testid="chat-pane" style={{ height: 620, display: 'flex' }}>
    <EngineAgentChat agent={{ harness: 'codex_engine', name: 'plan', workItemId: workItemUuid(1), flowAgent: 'start_work', sessionId: SESSION }}
      authority={{ call: undefined, refresh: () => undefined } as never} models={MODELS} modelMeta={MODEL_META} />
  </div>;
}

export function CodeTask() {
  useState(answerReads);
  return <div className="code-page" style={{ height: 620, display: 'flex' }}>
    <NewTaskPanel busy={false} error="" defaultEngineId="codex" defaultModel="gpt-sol-6-1" models={MODELS} modelMeta={MODEL_META}
      projects={[]} selectedProjectId={null} onProjectChange={() => undefined} onOpenProjectSettings={() => undefined} onCreate={async () => undefined} />
  </div>;
}
