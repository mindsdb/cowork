import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PageSyncState } from '../../../../shared/library-linear';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { LinearSyncIndicators } from './FindingsSync';
import { pageLinearApi, uploadErrorKey, usePageLinearSupported } from './linearUpload';

export function usePageLinearSync(pageId: string, version: number, visible: boolean, connected: boolean, eligible: boolean) {
  const supported = usePageLinearSupported(connected && visible && eligible);
  const [state, setState] = useState<PageSyncState | null>(null);
  const [readFailure, setReadFailure] = useState<{ pageId: string; key: string } | null>(null);
  const [actionFailure, setActionFailure] = useState<{ pageId: string; key: string } | null>(null);
  const [busyPage, setBusyPage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const running = useRef<string | null>(null);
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
      if (reading || running.current === pageId) return;
      clearTimeout(timer);
      reading = true;
      const request = generation.current;
      try {
        const next = await pageLinearApi.status(pageId, controller.signal);
        if (controller.signal.aborted || request !== generation.current || next.page_id !== pageId) return;
        setState(next); setReadFailure(null);
        if (next.destination) timer = setTimeout(update, next.state === 'pending' ? 2000 : 15000);
      } catch (reason) {
        if (!controller.signal.aborted && request === generation.current) {
          const key = uploadErrorKey(reason);
          if (key === 'linearUpload.findings') return;
          setReadFailure({ pageId, key }); timer = setTimeout(update, 15000);
        }
      } finally { reading = false; }
    }
    void update();
    window.addEventListener('focus', update);
    return () => { controller.abort(); clearTimeout(timer); window.removeEventListener('focus', update); };
  }, [attempt, pageId, supported, version]);

  function refresh() {
    setActionFailure(null);
    setAttempt(value => value + 1);
  }

  async function act(action: 'retry' | 'apply' | 'discard') {
    if (running.current === pageId || !supported || state?.page_id !== pageId) return;
    running.current = pageId;
    const operation = ++generation.current;
    const startedIn = visit.current;
    setActionFailure(null);
    setBusyPage(pageId);
    try {
      const next = action === 'retry' ? await pageLinearApi.retry(pageId) : await pageLinearApi.resolve(state, action);
      if (startedIn === visit.current && generation.current === operation) { setState(next); setReadFailure(null); }
    } catch (reason) {
      if (startedIn === visit.current && generation.current === operation) setActionFailure({ pageId, key: uploadErrorKey(reason) });
    } finally {
      if (running.current === pageId) {
        running.current = null;
        if (visit.current) { setBusyPage(null); setAttempt(value => value + 1); }
      }
    }
  }

  const current = eligible && state?.page_id === pageId ? state : null;
  const error = actionFailure?.pageId === pageId ? actionFailure.key : readFailure?.pageId === pageId ? readFailure.key : null;
  return { state: current, error: eligible && supported ? error : null, busy: busyPage === pageId, act, refresh };
}

export function PageLinearSync({ sync, connected, editBase }: {
  sync: ReturnType<typeof usePageLinearSync>; connected: boolean; editBase?: number;
}) {
  const { t } = useTranslation('factoryLibrary');
  const { state, error, busy, act } = sync;
  if (!state?.destination || state.state === 'local' || state.state === 'needs_consent') {
    return error ? <div className="library-findings-sync" role="status">{t(error)}
      <Button size="sm" variant="subtle" onClick={sync.refresh}>{t('retry')}</Button></div> : null;
  }
  const failed = state.state === 'unavailable' || !!error;
  const newer = editBase !== undefined && state.common_version !== null && editBase < state.common_version;
  const status = failed ? 'unavailable' : state.state === 'stopped' ? 'stopped' : state.state === 'conflict' || newer ? 'newer'
    : state.state === 'pending' || busy ? 'pending' : 'synced';
  const { destination } = state;
  const label = destination.kind === 'issue' ? destination.label.split(' ', 1)[0] : destination.label;
  return <div className="library-findings-sync library-linear-sync">
    <LinearSyncIndicators label={label} documentUrl={state.document_url} status={status} lastSync={state.last_synced_at}>
      {failed && <><span className="library-linear-sync__reason">{t(error ?? uploadErrorKey(state.error))}</span>
        <Button size="sm" variant="subtle" disabled={!connected || busy} onClick={() => void act('retry')}>{t('retry')}</Button></>}
    </LinearSyncIndicators>
  </div>;
}
