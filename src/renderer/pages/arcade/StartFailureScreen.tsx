/*
 * The sign-in page for a backend that did not start. Onboarding shows it when
 * the settings save found no server and main says the last start failed, in
 * place of a "could not save" error that names no cause.
 *
 * It prints what the Backend settings section prints for the same failure:
 * backendFailureCopy's headline and hints, main's error (which ends with the
 * server's own reason line when it printed one) and the log. A data store the
 * backend would not open gets its actions (DataStoreFailurePanel); every other
 * failure gets a Start button. `onStarted` runs once a server is up.
 */

import { useMemo, useState } from 'react';
import { host, type ServerDiagnostics } from '../../platform/host';
import { backendFailureCopy } from '../../../shared/server-status';
import DataStoreFailurePanel from '../../cowork/components/DataStoreFailurePanel';
import { scrubLog } from '../../cowork/lib/diagnostics';
import { sharedTranslator, useTranslation } from '../../lib/i18n';
import { ArcadeShell } from './components';

export interface StartFailureScreenProps {
  /** Main's diagnostics, read when the save failed. */
  diagnostics: ServerDiagnostics;
  /** A server is up: carry on with what the failure interrupted. */
  onStarted: () => void | Promise<void>;
  /** Leave this page for the sign-in form. */
  onBack: () => void;
}

export default function StartFailureScreen({ diagnostics, onStarted, onBack }: StartFailureScreenProps) {
  const { t } = useTranslation('setup');
  const [diag, setDiag] = useState(diagnostics);
  const [starting, setStarting] = useState(false);
  // Scrubbed: this is raw server output and it is about to be on screen.
  const log = useMemo(() => scrubLog(diag.recentLog).trim(), [diag.recentLog]);
  const copy = backendFailureCopy({
    kind: diag.lastErrorKind,
    hasLog: log.length > 0,
    port: diag.port,
    portHolderPid: diag.portHolderPid,
    dataStoreRefusal: diag.dataStoreRefusal,
  }, sharedTranslator('app'));

  /* A start that failed again has a new error to show. A failed read keeps
     the one on screen. */
  const readAgain = async () => {
    const next = await host.serverDiagnostics().catch(() => null);
    if (next) setDiag(next);
  };

  const start = async () => {
    setStarting(true);
    try {
      const result = await host.serverStart().catch(() => null);
      if (result?.running) await onStarted();
      else await readAgain();
    } finally {
      setStarting(false);
    }
  };

  return (
    <ArcadeShell title={t('startFailure.title')} subtitle={t('startFailure.subtitle')}>
      <div className="arc-stack arc-fade-in" style={{ gap: 16, width: 'min(560px, 100%)', textAlign: 'left' }} data-testid="start-failure-screen">
        <div style={{ fontSize: 12.5, lineHeight: 1.6, color: 'var(--arc-muted)', width: '100%' }}>
          {t('startFailure.intro')}
        </div>

        <div className="arc-error" role="alert" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
          <div style={{ fontWeight: 700 }}>{copy.headline}</div>
          {diag.lastError && <div style={{ overflowWrap: 'anywhere', userSelect: 'text' }}>{diag.lastError}</div>}
        </div>

        {copy.hints.length > 0 && (
          <ul style={{ margin: 0, paddingLeft: 18, width: '100%', boxSizing: 'border-box', fontSize: 12, lineHeight: 1.6, color: 'var(--arc-muted)', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {copy.hints.map((hint) => <li key={hint} style={{ overflowWrap: 'anywhere' }}>{hint}</li>)}
          </ul>
        )}

        {diag.dataStoreRefusal ? (
          /* The panel is drawn with the app's tokens, so it sits on one of
             the app's surfaces and not on the arcade backdrop. */
          <div className="w-full box-border rounded-card border border-solid border-line bg-surface p-4">
            <DataStoreFailurePanel
              refusal={diag.dataStoreRefusal}
              storePath={diag.dataStorePath}
              disabled={starting}
              onStarted={onStarted}
              onSettled={readAgain}
            />
          </div>
        ) : (
          <button type="button" className="arc-btn" style={{ width: '100%' }} disabled={starting} onClick={start}>
            {starting ? t('startFailure.starting') : t('startFailure.start')}
          </button>
        )}

        {log && (
          <div style={{ width: '100%' }}>
            <div className="arc-label">{t('startFailure.log')}</div>
            <pre
              style={{ margin: 0, padding: '10px 12px', maxHeight: 180, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', userSelect: 'text', fontSize: 11, lineHeight: 1.55, color: 'var(--arc-muted)', background: 'var(--arc-bg-2)', border: '1px solid var(--arc-edge-2)', borderRadius: 4 }}
            >
              {log}
            </pre>
          </div>
        )}

        <button type="button" className="arc-link" style={{ alignSelf: 'center' }} disabled={starting} onClick={onBack}>
          {t('startFailure.back')}
        </button>
      </div>
    </ArcadeShell>
  );
}
