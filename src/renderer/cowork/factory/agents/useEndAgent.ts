/*
 * An agent's close check and its end, which End agent's confirm, a session's
 * End dialog and the Inbox card for an agent's own request to end all use.
 */
import { useEffect, useReducer, useRef, useState } from 'react';
import type { EndAgentResult } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import type { Translate } from '../inbox/inboxLabels';
import { endAgent, readCloseCheck, type CloseCheck } from './agentsRequests';

export type CloseCheckLoad =
  | { state: 'loading' }
  | { state: 'loaded'; check: CloseCheck }
  | { state: 'failed' };

/* The agent's close check, and a way to read it again. */
export interface CloseCheckRead {
  load: CloseCheckLoad;
  /* Reads the check again; `load` shows loading until the new answer. */
  reload: () => void;
}

const LOADING: CloseCheckLoad = { state: 'loading' };

/* Reads the agent's close check while `enabled`. A new session id, or a
   reload, shows loading until its own read answers, never an older one. */
export function useCloseCheck(sessionId: string, enabled = true): CloseCheckRead {
  const [attempt, reload] = useReducer((n: number) => n + 1, 0);
  const [result, setResult] = useState<{ sessionId: string; attempt: number; load: CloseCheckLoad } | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    readCloseCheck(sessionId, controller.signal).then(check => {
      if (!controller.signal.aborted) setResult({ sessionId, attempt, load: { state: 'loaded', check } });
    }, () => {
      if (!controller.signal.aborted) setResult({ sessionId, attempt, load: { state: 'failed' } });
    });
    return () => controller.abort();
  }, [sessionId, enabled, attempt]);
  const load = result?.sessionId === sessionId && result.attempt === attempt ? result.load : LOADING;
  return { load, reload };
}

/* The refusals that leave a failure line. `close_check_changed` leaves none:
   the confirm reads the check again and waits for a second click. */
type EndFailure = Exclude<Extract<EndAgentResult, { ok: false }>['reason'], 'close_check_changed'>;

/* The failure line for each reason End agent can refuse. */
export function endFailureLine(t: Translate, reason: EndFailure, name: string): string {
  return reason === 'not_found' ? t('end.notFound', { name }) : t('end.failed', { name });
}

/*
 * Ends the agent once per click, however fast the clicks come, with the ids
 * of the asks its close check named, or null when the check failed. A
 * refusal for changed asks reads the check again and leaves End for a second
 * click. After a 404 nothing can end it, so `gone` turns End off.
 */
export function useEndAgent(sessionId: string, name: string, check: CloseCheckRead, onEnded: () => void) {
  const { t } = useTranslation('factoryAgents');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<EndFailure | null>(null);
  const [changed, setChanged] = useState(false);
  const sending = useRef(false);
  const gone = failure === 'not_found';
  async function end() {
    if (sending.current || gone || check.load.state === 'loading') return;
    const askIds = check.load.state === 'loaded' ? check.load.check.open_asks.map(ask => ask.ask_id) : null;
    sending.current = true;
    setBusy(true);
    setFailure(null);
    setChanged(false);
    const result = await endAgent(sessionId, askIds);
    sending.current = false;
    setBusy(false);
    if (result.ok) onEnded();
    else if (result.reason === 'close_check_changed') {
      setChanged(true);
      check.reload();
    } else setFailure(result.reason);
  }
  return { busy, changed, gone, error: failure ? endFailureLine(t, failure, name) : null, end };
}
