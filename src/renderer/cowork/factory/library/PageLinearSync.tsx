import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PageSyncState } from '../../../../shared/library-linear';
import { useTranslation } from '../../../lib/i18n';
import { isAppVisible, subscribeAppVisibility } from '../../code/useAppVisible';
import { LinearSyncLine, linearSyncMenu, useStopQuestion } from './FindingsSync';
import { linearSyncStatus } from './linearSyncStatus';
import {
  ACTION_FAILURE_MS, pageLinearApi, UploadRefusal, uploadProblem, usePageLinearSupported, type UploadProblem,
} from './linearUpload';
import type { PageSummary } from './pages';
import { UploadLinearDialog } from './UploadLinearDialog';

type PageAction = 'retry' | 'apply' | 'discard' | 'stop';

interface PageOperation {
  pageId: string;
  action: PageAction;
}

export function usePageLinearSync(pageId: string, version: number, visible: boolean, connected: boolean, eligible: boolean) {
  const supported = usePageLinearSupported(connected && visible && eligible);
  const [state, setState] = useState<PageSyncState | null>(null);
  const [readFailure, setReadFailure] = useState<{ pageId: string; problem: UploadProblem } | null>(null);
  const [actionFailure, setActionFailure] = useState<{ pageId: string; problem: UploadProblem; at: number } | null>(null);
  const [operation, setOperation] = useState<PageOperation | null>(null);
  const [attempt, setAttempt] = useState(0);
  const running = useRef<PageOperation | null>(null);
  /* The page that `state` describes. */
  const held = useRef<string | null>(null);
  const generation = useRef(0);
  const visit = useRef<object | null>(null);
  useLayoutEffect(() => {
    visit.current = {};
    return () => { visit.current = null; };
  }, [pageId]);
  useEffect(() => {
    if (!supported) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let reading = false;
    async function update() {
      /* The action's answer brings the new state. A person who comes back to the page meanwhile still needs its line. */
      if (reading || (running.current?.pageId === pageId && held.current === pageId)) return;
      clearTimeout(timer);
      reading = true;
      const request = generation.current;
      try {
        const next = await pageLinearApi.status(pageId, controller.signal);
        if (controller.signal.aborted || request !== generation.current || next.page_id !== pageId) return;
        const now = Date.now();
        held.current = pageId;
        setState(next); setReadFailure(null);
        setActionFailure(failure => failure && now - failure.at < ACTION_FAILURE_MS ? failure : null);
        if (next.destination) timer = setTimeout(updateWhenVisible, next.state === 'pending' ? 2000 : 15000);
      } catch (reason) {
        if (!controller.signal.aborted && request === generation.current) {
          if (reason instanceof UploadRefusal && reason.code === 'findings_document') return;
          setReadFailure({ pageId, problem: uploadProblem(reason, 'reader') }); timer = setTimeout(updateWhenVisible, 15000);
        }
      } finally { reading = false; }
    }
    /* A hidden window reads nothing. It reads once when it shows again. */
    function updateWhenVisible() {
      if (isAppVisible()) void update();
    }
    void update();
    window.addEventListener('focus', update);
    const unsubscribeVisibility = subscribeAppVisibility(updateWhenVisible);
    return () => {
      controller.abort();
      clearTimeout(timer);
      unsubscribeVisibility();
      window.removeEventListener('focus', update);
    };
  }, [attempt, pageId, supported, version]);

  function refresh() {
    setActionFailure(null);
    setAttempt(value => value + 1);
  }

  async function act(action: PageAction) {
    if (!supported || state?.page_id !== pageId) return;
    const earlier = running.current?.pageId === pageId ? running.current.action : null;
    /* Stop doesn't wait for another action, and its newer generation drops that action's late answer. */
    if (earlier && (action !== 'stop' || earlier === 'stop')) return;
    const started: PageOperation = { pageId, action };
    running.current = started;
    const request = ++generation.current;
    const startedIn = visit.current;
    setActionFailure(null);
    setOperation(started);
    try {
      const next = await (action === 'retry' ? pageLinearApi.retry(pageId)
        : action === 'stop' ? pageLinearApi.stop(pageId) : pageLinearApi.resolve(state, action));
      if (startedIn === visit.current && generation.current === request) { setState(next); setReadFailure(null); }
    } catch (reason) {
      if (startedIn === visit.current && generation.current === request) {
        setActionFailure({ pageId, problem: uploadProblem(reason, 'reader'), at: Date.now() });
      }
    } finally {
      if (running.current === started) {
        running.current = null;
        if (visit.current) { setOperation(null); setAttempt(value => value + 1); }
      }
    }
  }

  const current = eligible && state?.page_id === pageId ? state : null;
  const failure = actionFailure?.pageId === pageId ? actionFailure : readFailure?.pageId === pageId ? readFailure : null;
  const active = operation?.pageId === pageId ? operation.action : null;
  return { state: current, problem: eligible && supported && failure ? failure.problem : null,
    busy: active !== null, stopping: active === 'stop', act, refresh };
}

export function PageLinearSync({ page, sync, connected, editBase }: {
  page: PageSummary; sync: ReturnType<typeof usePageLinearSync>; connected: boolean; editBase?: number;
}) {
  const { t } = useTranslation('factoryLibrary');
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [mayStop, question] = useStopQuestion();
  const { state, problem, busy, stopping, act } = sync;
  /* Only a page known to be linked says anything about Linear, also when its status can't be read. A page whose
     approval stopped before its first upload keeps its destination, so the person can approve it again. */
  if (!state?.destination || state.state === 'local' || (state.state === 'needs_consent' && !state.error)) return null;
  const { destination } = state;
  const review = () => setReviewing(page.page_id);
  async function stop() {
    if (await mayStop(state?.conflict_version)) void act('stop');
  }
  const on = state.state !== 'stopped';
  return <LinearSyncLine label={destination.kind === 'issue' ? destination.label.split(' ', 1)[0] : destination.label}
    documentUrl={state.document_url}
    status={linearSyncStatus({ kind: 'page', sync: state, failure: problem, busy, blocked: !connected, editBase })}
    onAct={click => click === 'review' ? review() : void act('retry')}
    menu={linearSyncMenu(t, { on, canSync: on && state.state !== 'needs_consent' && connected && !busy,
      /* Stop doesn't wait for a retry, which can take minutes. */
      canSwitch: connected && !stopping, onSync: () => void act('retry'), onStop: () => void stop(), onStart: review })}>
    {question}
    {reviewing === page.page_id && <UploadLinearDialog page={page} onClose={() => setReviewing(null)}
      onLinked={() => { setReviewing(null); sync.refresh(); }} />}
  </LinearSyncLine>;
}
