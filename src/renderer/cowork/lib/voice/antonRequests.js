// ENG-5836: Anton's desktop tool, the voice call's side. Main (voice-anton.ts) answers look, show and
// history itself and asks the main window for the rest: `tell` (said on the call through the speech
// arbiter, P2, stale once its ttl or the request epoch has passed), `do` (computerTasks.antonDo: the
// background lane) and `cancel` (computerTasks.antonCancel). Replies: {ok, result} or {ok: false, error}.
import { P2 } from './speechArbiter';
import { inCallLanguage } from './callLanguage';

const TELL_TTL_S = 30;
const TELL_MOST = 2000;

/**
 * `tell(content, item)`: the call's (false when no call is up). `tasks`: the computer tasks
 * (antonDo, antonCancel, epoch). `now`: ms, for tests.
 */
export async function answerAntonRequest(request, { tell, tasks, now = Date.now } = {}) {
  const r = request && typeof request === 'object' ? request : {};
  if (r.op === 'tell') {
    const text = String(r.text || '').trim().slice(0, TELL_MOST);
    if (!text) return { ok: false, error: { code: 'bad_request', message: '`text` is required.' } };
    const ttlS = typeof r.ttl_s === 'number' && r.ttl_s > 0 ? Math.min(3600, r.ttl_s) : TELL_TTL_S;
    const until = now() + ttlS * 1000;
    const epoch = tasks?.epoch?.() ?? 0;
    const said = Boolean(tell?.(`Anton, the person's agent, says this to them; say it ${inCallLanguage()}, briefly: "${text}"`, {
      source: 'anton', priority: P2, said: text, event: `anton:${r.id || ''}`,
      // Too late to say, or the person has moved on (a stop or a new request since).
      stale: () => now() > until || (tasks?.epoch?.() ?? 0) !== epoch,
    }));
    return { ok: true, result: { said, ...(said ? { expires_at: until / 1000 } : {}) } };
  }
  if (r.op === 'do') {
    if (!tasks?.antonDo) return { ok: false, error: { code: 'computer_off', message: "The desktop's voice isn't running." } };
    return tasks.antonDo({ id: String(r.id || ''), request: String(r.request || '').slice(0, 1000), text: typeof r.text === 'string' ? r.text.slice(0, 4000) : '', groupId: typeof r.group_id === 'string' ? r.group_id : '' });
  }
  if (r.op === 'cancel') {
    return { ok: true, result: { cancelled: tasks?.antonCancel?.(r.ids) ?? 0 } };
  }
  return { ok: false, error: { code: 'bad_request', message: 'The call answers tell, do and cancel.' } };
}
