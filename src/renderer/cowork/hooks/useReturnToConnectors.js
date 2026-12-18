import { useEffect, useEffectEvent, useRef } from 'react';
import { clearForm, getForm, patchForm, subscribe } from '../components/datavault/formStore';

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
 */
/**
 * Back to the chat a connect started from. Its next step reads the person's
 * connections to know an email is connected now, and a sign-in does not
 * always announce the new one, so the list is fetched before the chat shows.
 */
export async function returnToChat(chat, { refresh, open }) {
  try { await refresh(); } catch { /* the chat still opens; a later click connects again */ }
  open(chat);
}

export function useReturnToConnectors({ route, taskId, onReturn }) {
  const returnTo = useEffectEvent(onReturn);
  const watching = useRef(null);
  useEffect(() => {
    const left = watching.current;
    if (left && (route !== 'task' || left !== taskId)) {
      const spec = getForm(left);
      if (spec?._return_to_connectors) patchForm(left, { form_id: spec.form_id, _return_to_connectors: null });
    }
    watching.current = route === 'task' ? taskId : null;
    if (route !== 'task' || !taskId) return undefined;
    const check = () => {
      const spec = getForm(taskId);
      if (!spec?._is_success || !spec._return_to_connectors) return;
      const target = spec._return_to_connectors;
      clearForm(taskId);
      returnTo(target);
    };
    // The success may have landed just before the task's id settled.
    const id = setTimeout(check, 0);
    const stop = subscribe(taskId, check);
    return () => { clearTimeout(id); stop(); };
  }, [route, taskId]);
}
