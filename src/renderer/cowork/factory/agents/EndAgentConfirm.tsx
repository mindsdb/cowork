/*
 * End agent's confirm: the agent stops now without writing a note, its open
 * asks close, and its findings stay on its work item. The End of a General
 * work item's Answer that has answered closes the question too, as the close
 * check's `closes_question` says. A coordinator has no
 * work item, so its confirm says its project's work items go on. The close check names
 * what is still open on it, and the end sends the ids of the asks it named,
 * so the sidecar refuses an end whose asks changed behind the confirm. The
 * Agents row's menu, the agent's page and the Inbox card for the agent's own
 * request to end all show the same body.
 */
import { useEffect, useReducer, useRef, useState } from 'react';
import type { EndAgentResult } from '../../../../shared/factory-launch';
import { useTranslation } from '../../../lib/i18n';
import { ConfirmModal } from '../../components/ConfirmModal';
import Button from '../../components/ui/Button';
import { closeCheckAskLine } from '../asks/askHeading';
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

export interface EndAgentBodyProps {
  /* The agent's kind, as agentTitle names it: "Build". */
  name: string;
  /* The agent's handle, SessionRow.name: "build-3f9a1c2e-b". */
  handle: string;
  check: CloseCheckRead;
  /* The sidecar refused the last click because the asks changed since the
     check was read. */
  changed: boolean;
  /* The agent is a project's coordinator, which works on no work item. */
  coordinator?: boolean;
  /* The end leads on to a new attempt of the agent's step, as the Agents
     list's "Run Build again" does, so the body says the new attempt's Start
     opens next. */
  runAgain?: boolean;
}

export function EndAgentBody({ name, handle, check: { load, reload }, changed, coordinator = false, runAgain = false }: EndAgentBodyProps) {
  const { t } = useTranslation('factoryAgents');
  const check = load.state === 'loaded' ? load.check : null;
  const asks = check?.open_asks ?? [];
  /* A recurring wakeup is also in pending_wakeups, so the larger count
     names every wakeup once. */
  const wakeups = check ? Math.max(check.recurring_crons, check.pending_wakeups) : 0;
  /* With no answer from a failed check, the end still withdraws any open
     ask, so the first line says so. */
  let stops = coordinator ? t('end.coordinatorStopsNow') : t('end.stopsNow');
  if (load.state === 'failed') stops = coordinator ? t('end.coordinatorStopsNowAnyAskCloses') : t('end.stopsNowAnyAskCloses');
  else if (asks.length > 0) {
    stops = coordinator ? t('end.coordinatorStopsNowAskCloses', { count: asks.length })
      : t('end.stopsNowAskCloses', { count: asks.length });
  }
  return <div className="grid gap-2">
    {changed && <p role="status" className="m-0">{t('end.changed')}</p>}
    <p className="m-0">{stops}</p>
    <p className="m-0">{coordinator ? t('end.coordinatorKeepsGoing') : runAgain ? t('end.runsAgain', { name })
      : check?.closes_question ? t('end.closesQuestion') : t('end.keepsGoing', { name })}</p>
    {load.state === 'loading' && <p role="status" className="m-0 text-ink-3">{t('end.checking')}</p>}
    {load.state === 'failed' && <div className="flex flex-wrap items-center gap-2">
      <p className="m-0 text-ink-3">{t('end.checkFailed', { name })}</p>
      <Button size="xs" variant="subtle" onClick={() => reload()}>{t('load.retry')}</Button>
    </div>}
    {asks.length > 0 && <div>
      <p className="m-0">{t('end.asksOpen', { count: asks.length })}</p>
      <ul aria-label={t('end.asksOpenList')} className="m-0 pl-5">
        {asks.map(ask => <li key={ask.ask_id}>{closeCheckAskLine(ask, t)}</li>)}
      </ul>
    </div>}
    {check?.running_turn && <p className="m-0">{t('end.midTurn', { name: handle })}</p>}
    {check && check.background_tasks > 0 && <p className="m-0">{t('end.backgroundTasks', { count: check.background_tasks })}</p>}
    {wakeups > 0 && <p className="m-0">{t('end.wakeups', { count: wakeups })}</p>}
  </div>;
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

export interface EndAgentConfirmProps {
  sessionId: string;
  /* The agent's kind, as agentTitle names it: "Build". */
  name: string;
  /* The agent's handle, SessionRow.name: "build-3f9a1c2e-b". */
  handle: string;
  /* The agent is a project's coordinator. */
  coordinator?: boolean;
  /* Cancel, the X and Escape, and a successful end, all close it. */
  onClose: () => void;
  /* A successful end, before the confirm closes. */
  onEnded?: () => void;
  /* The end leads on to a new attempt of the agent's step, as the Agents
     list's "Run Build again" does: the body says the new attempt's Start
     opens next, and the button reads "End and run again". */
  runAgain?: boolean;
}

/* Shown while mounted. Cancel calls nothing but onClose. */
export function EndAgentConfirm({ sessionId, name, handle, coordinator, onClose, onEnded, runAgain = false }: EndAgentConfirmProps) {
  const { t } = useTranslation('factoryAgents');
  const check = useCloseCheck(sessionId);
  const ending = useEndAgent(sessionId, name, check, () => {
    onEnded?.();
    onClose();
  });
  return <ConfirmModal open title={t('end.title', { name })}
    message={<EndAgentBody name={name} handle={handle} check={check} changed={ending.changed} coordinator={coordinator} runAgain={runAgain} />}
    confirmLabel={runAgain ? t('add.endAndRunAgain') : t('end.confirm')} busyLabel={t('end.ending')} destructive busy={ending.busy}
    confirmDisabled={check.load.state === 'loading' || ending.gone} error={ending.error ?? undefined}
    onClose={onClose} onConfirm={ending.end} />;
}

export interface EndAgentActionProps {
  sessionId: string;
  name: string;
  handle: string;
  /* The agent is a project's coordinator. */
  coordinator?: boolean;
  /* Whether the page offers End agent now. An open confirm stays until it
     closes, so an end in flight still shows how it went. */
  offered?: boolean;
  /* A successful end. */
  onEnded?: () => void;
}

/* The agent page's End agent button and its confirm. */
export function EndAgentAction({ sessionId, name, handle, coordinator, offered = true, onEnded }: EndAgentActionProps) {
  const { t } = useTranslation('factoryAgents');
  const [open, setOpen] = useState(false);
  return <>
    {offered && <Button size="sm" className="factory-agent__end" onClick={() => setOpen(true)}>{t('end.confirm')}</Button>}
    {open && <EndAgentConfirm sessionId={sessionId} name={name} handle={handle} coordinator={coordinator}
      onClose={() => setOpen(false)} onEnded={onEnded} />}
  </>;
}
