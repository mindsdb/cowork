import { useEffect, useEffectEvent, useRef } from 'react';
import { clearForm, getForm, patchForm, subscribe } from '../components/datavault/formStore';
import { hasEmailConnection } from '../lib/nextSteps';

/**
 * A connect started from Connect Apps and Data runs in a throwaway "Connect
 * X" task. Its form spec carries `_return_to_connectors` (ENG-5106): once
 * the connect succeeds while that task is open, `onReturn` gets it (which
 * connection to show) and the form is cleared, so the person lands back on
 * Connectors rather than staying in the task. A connect started from a
 * chat's next step returns to that chat instead (`{ chat }`).
 *
 * Leaving the task before it succeeds drops the return, so opening the task
 * later never jumps away from it. The spec moves with the task when its
 * temporary id becomes the server's (formStore's moveForm), and so does this.
 *
 * A chat that makes the connection itself has no such spec: `chatTarget(id)`
 * names where that chat's form returns, or null. `onLeave(left, next)` says
 * the person moved from the task `left` to `next`.
 */
/**
 * Back to the chat a connect started from. Its next step reads the person's
 * connections to know an email is connected now, and a sign-in does not
 * always announce the new one, so the list is fetched before the chat shows.
 * Someone who moved elsewhere during the fetch (`isCurrent` false) stays
 * where they went.
 */
export async function returnToChat(chat, { refresh, open, isCurrent = () => true }) {
  try { await refresh(); } catch { /* the chat still opens; a later click connects again */ }
  if (!isCurrent()) return;
  open(chat);
}

// How long an email step waits for the connections before asking to connect.
const EMAIL_READ_TIMEOUT_MS = 8000;

/**
 * An email step clicked with no email connected. The person may have
 * connected one by a way that doesn't update the list the chat holds (the
 * sign-in finished in the provider's tab after the connect window closed,
 * another tab, Desktop's sign-in left mid-way), so the list is read first.
 * Resolves true when an email is connected now, for the step to go ahead;
 * otherwise opens the connect and resolves false. A failed or slow read
 * opens the connect too: asking again is safer than a step that does nothing.
 * Nothing opens once `isCurrent` says the person left the chat; `openConnect`
 * gets it too, to check again after its own setup read.
 */
export async function connectEmail({
  fetchConnections, setConnections, openConnect, isCurrent = () => true, timeoutMs = EMAIL_READ_TIMEOUT_MS,
}) {
  let timer;
  const timedOut = new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); });
  let connections = null;
  try {
    connections = await Promise.race([fetchConnections(), timedOut]);
  } catch { /* fall through to connecting */ } finally {
    clearTimeout(timer);
  }
  if (connections) setConnections(connections);
  if (hasEmailConnection(connections)) return true;
  // Left the chat while reading: a connect opened now would cover another one.
  if (!isCurrent()) return false;
  // Opening reads the connector's setup first; the step stays busy until it
  // has opened, so a second click can't open a second one, but no longer
  // than the same limit, so a hung read can't leave the row dead.
  let openTimer;
  await Promise.race([
    Promise.resolve().then(() => openConnect({ isCurrent })).catch(() => {}),
    new Promise((resolve) => { openTimer = setTimeout(resolve, timeoutMs); }),
  ]);
  clearTimeout(openTimer);
  return false;
}

export function useReturnToConnectors({ route, taskId, onReturn, chatTarget = () => null, onLeave = () => {} }) {
  const returnTo = useEffectEvent(onReturn);
  const targetOf = useEffectEvent((id, spec) => spec._return_to_connectors ?? chatTarget(id));
  const leave = useEffectEvent(onLeave);
  const watching = useRef(null);
  useEffect(() => {
    const left = watching.current;
    if (left && (route !== 'task' || left !== taskId)) {
      const spec = getForm(left);
      if (spec?._return_to_connectors) patchForm(left, { form_id: spec.form_id, _return_to_connectors: null });
      leave(left, route === 'task' ? taskId : null);
    }
    watching.current = route === 'task' ? taskId : null;
    if (route !== 'task' || !taskId) return undefined;
    const check = () => {
      const spec = getForm(taskId);
      if (!spec?._is_success) return;
      const target = targetOf(taskId, spec);
      if (!target) return;
      clearForm(taskId);
      returnTo(target);
    };
    // The success may have landed just before the task's id settled.
    const id = setTimeout(check, 0);
    const stop = subscribe(taskId, check);
    return () => { clearTimeout(id); stop(); };
  }, [route, taskId]);
}
