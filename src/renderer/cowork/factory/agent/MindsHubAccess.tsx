import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import type { MindsHubNotice } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import Button from '../../components/ui/Button';
import { resumeFailedLine } from './resumeFailedLine';
import { resumeRefusal } from './useRelaunch';

export type MindsHubAccess = { kind: 'ended' } | ({ kind: 'refused' } & Pick<MindsHubNotice, 'reason' | 'launchMode'>);
const EMPTY = new Map<string, MindsHubAccess>();

/* Main scopes both reads to the active store. A restore that failed before a
   process existed is present only in the notices. */
export function useMindsHubAccess(storeKey: string | undefined) {
  const [state, setState] = useState({ storeKey, entries: EMPTY });
  useEffect(() => {
    const noticesForStore = factoryLaunch.mindshubNotices;
    if (!noticesForStore) return;
    let version = 0;
    const refresh = async () => {
      const mine = ++version;
      try {
        const [agents, notices] = await Promise.all([factoryLaunch.agents(), noticesForStore()]);
        if (mine !== version) return;
        const entries = new Map<string, MindsHubAccess>();
        for (const agent of agents) {
          if (agent.mindsHubAccessEnded) entries.set(agent.sessionId, { kind: 'ended' });
        }
        for (const notice of notices) entries.set(notice.sessionId, { kind: 'refused', reason: notice.reason, launchMode: notice.launchMode });
        setState({ storeKey, entries });
      } catch {
        // A sidecar restart can interrupt a read. Its relaunch or focus retries.
      }
    };
    void refresh();
    const stop = factoryLaunch.onRelaunched?.(refresh);
    const opened = factoryLaunch.onOpened(refresh);
    window.addEventListener('focus', refresh);
    return () => {
      version++;
      stop?.();
      opened();
      window.removeEventListener('focus', refresh);
    };
  }, [storeKey]);
  return state.storeKey === storeKey ? state.entries : EMPTY;
}

export function MindsHubAccessNotice({ sessionId, access }: { sessionId: string; access: MindsHubAccess }) {
  const { t } = useTranslation('factory');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const reasonText = (reason: string) => reason === 'mindshub_cost_records_pending' ? t('mindsHubLaunch.costPending') : reason;
  async function relaunch(mode: 'mindshub' | 'own_login') {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await factoryLaunch.resumeAgent?.(sessionId, mode);
      /* Any refusal but MindsHub's own reads as the agent page's Resume
         line, so a Library folder over the sign-in's config folder names
         both folders. */
      if (result && !result.ok && result.reason === 'mindshub_unavailable') setError(reasonText(result.detail));
      else if (result && !result.ok) {
        setError(result.reason === 'mindshub_cost_records_pending' ? t('mindsHubLaunch.costPending') : resumeFailedLine(resumeRefusal(result), t));
      } else if (!result) setError(t('agent.resumeFailed'));
    } catch {
      setError(t('agent.resumeFailed'));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  const personal = access.kind === 'refused' && access.launchMode === 'own_login';
  return <div className="relative z-10 flex flex-wrap items-center gap-2 text-sm">
    <div className="w-full" role="status">{access.kind === 'ended' ? t('codingTerminal.accessEnded', { ns: 'chat' }) : <>
      <strong>{personal ? t('harnessMenu.claudeOwn') : t('mindsHubLaunch.title')}</strong>
      <div>{reasonText(access.reason)}</div>
      <div>{t('mindsHubLaunch.nothingRan')}</div>
    </>}</div>
    {error && <p role="alert" className="m-0 w-full">{error}</p>}
    <Button type="button" size="sm" disabled={busy} onClick={() => { void relaunch('mindshub'); }}>{access.kind === 'ended' || personal ? t('codingTerminal.relaunchMindsHub', { ns: 'chat' }) : t('launch.retry')}</Button>
    <Button type="button" size="sm" disabled={busy} onClick={() => { void relaunch('own_login'); }}>{personal ? t('codingTerminal.relaunchOwn', { ns: 'chat' }) : t('mindsHubLaunch.ownSignIn')}</Button>
  </div>;
}
