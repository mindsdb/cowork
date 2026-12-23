import { isOneOf } from '../../shared/factory-contract';
import { RESUME_INPUTS, type ResumeTarget } from '../../shared/factory-resume';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import { SseParser } from '../guarded-fetch';
import { validStopSessionId, type StopConnection } from './agent-stop';

export type ResumeDispatch = { readonly nativeTurnId?: string; readonly uncertain?: true };

/* A detached Anton run publishes its identity in response.created. Read through
   that frame, then close the reader while the producer and the chat continue. */
async function antonRun(response: Response, id: string): Promise<ResumeDispatch> {
  const reader = response.body?.getReader();
  if (!reader) return { uncertain: true };
  const decoder = new TextDecoder();
  const events = new SseParser();
  let remaining = 64 * 1024;
  try {
    while (remaining > 0) {
      const { value, done } = await reader.read();
      if (done) break;
      const data = value.subarray(0, remaining);
      remaining -= data.byteLength;
      for (const frame of events.push(decoder.decode(data, { stream: true }))) {
        if (frame === '[DONE]') return { uncertain: true };
        const event: unknown = JSON.parse(frame);
        if (!event || typeof event !== 'object' || !('type' in event)) continue;
        if (event.type === 'response.created') {
          return 'conversation_id' in event && event.conversation_id === id
            && 'run_id' in event && typeof event.run_id === 'string' && event.run_id.length > 0
            ? { nativeTurnId: event.run_id } : { uncertain: true };
        }
        if (event.type === 'response.failed' || event.type === 'response.completed') return { uncertain: true };
      }
    }
    return { uncertain: true };
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/* The response API adopts a missing conversation on a first send. A Resume
   reads the existing chat before submitting the fixed follow-up. It carries
   the saved model and effort as the chat composer does. Browser stays off
   because its per-chat switch belongs to the renderer. */
export async function deliverNonterminalResume(connection: StopConnection, target: ResumeTarget): Promise<ResumeDispatch | null> {
  const { harness, session_id: id, input } = target;
  if (!connection.current() || !validStopSessionId(id) || (harness !== 'anton' && harness !== 'codex_engine')
    || (target.state !== 'stopped' && target.state !== 'interrupted')
    || !isOneOf(RESUME_INPUTS, input)) return null;

  const escaped = encodeURIComponent(id);
  const engine = harness === 'codex_engine';
  const sessionPath = engine ? '/api/v1/coding/sessions/' + escaped : '/api/v1/conversations/' + escaped;
  const request = { headers: connection.headers, redirect: 'error' as const, signal: AbortSignal.timeout(15_000) };
  let submitted = false;
  try {
    const session = await fetch(connection.origin + sessionPath, request);
    if (!session.ok) return null;
    const stored: unknown = await session.json();
    if (!stored || typeof stored !== 'object' || !('id' in stored) || stored.id !== id || !connection.current()) return null;
    let path: string, body: object;
    if (engine) {
      if (!('factory_owned' in stored) || stored.factory_owned !== true
        || !('project_id' in stored) || stored.project_id !== target.project_id) return null;
      path = sessionPath + '/turns';
      /* The sidecar binds these submitted words to the native turn at engine
         acceptance. The ordinary POST snapshots the session before the
         worker starts, so active_turn_id cannot identify this submission. */
      body = { prompt: input, attachments: [], factory_input: { spans: [] } };
    } else {
      if (!('projectId' in stored) || stored.projectId !== target.project_id
        || !('model' in stored) || (stored.model !== null && typeof stored.model !== 'string')
        || !('reasoningEffort' in stored) || (stored.reasoningEffort !== null && typeof stored.reasoningEffort !== 'string')) return null;
      path = '/api/v1/responses/';
      body = { conversation: id, harness: 'anton', input, model: stored.model,
        reasoning_effort: stored.reasoningEffort, browser: 'off', stream: true, cancel_on_disconnect: false };
    }
    submitted = true;
    const response = await fetch(connection.origin + path, {
      ...request, method: 'POST', headers: { ...connection.headers, [FACTORY_SIGNED_IN_HEADER]: '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!response.ok || !connection.current()) {
      void response.body?.cancel().catch(() => {});
      return response.status >= 500 && connection.current() ? { uncertain: true } : null;
    }
    if (engine) {
      const task: unknown = await response.json();
      if (!connection.current()) return null;
      return task && typeof task === 'object' && 'id' in task && task.id === id ? {} : { uncertain: true };
    }
    if (response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'text/event-stream') {
      void response.body?.cancel().catch(() => {});
      return { uncertain: true };
    }
    const witness = await antonRun(response, id);
    return connection.current() ? witness : null;
  } catch {
    /* A lost POST reply may still have committed. Only durable evidence can
       then finish the receipt, so the caller polls it without resending. */
    return submitted && connection.current() ? { uncertain: true } : null;
  }
}
