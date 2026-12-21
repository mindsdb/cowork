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
import Field from '../../cowork/components/ui/Field';
import Takeover from '../../cowork/components/ui/Takeover';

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
    <Takeover
      width="diagnostics"
      title={t('startFailure.title')}
      status={t('startFailure.intro')}
      actions={diag.dataStoreRefusal ? undefined : { primary: {
        label: starting ? t('startFailure.starting') : t('startFailure.start'),
        onClick: start,
        disabled: starting,
      } }}
      footer={<button type="button" disabled={starting} onClick={onBack}>{t('startFailure.back')}</button>}
    >
      <div className="grid w-full min-w-0 gap-3 text-start text-sm text-ink-3" data-testid="start-failure-screen">
        <div className="takeover__error" role="alert">
          <strong>{copy.headline}</strong>
          {diag.lastError && <div className="select-text">{diag.lastError}</div>}
        </div>
        {copy.hints.length > 0 && (
          <ul className="m-0 grid gap-1 pl-5">
            {copy.hints.map((hint) => <li key={hint}>{hint}</li>)}
          </ul>
        )}
        {diag.dataStoreRefusal && (
          <div className="box-border rounded-card border border-solid border-line bg-surface p-4">
            <DataStoreFailurePanel
              refusal={diag.dataStoreRefusal}
              storePath={diag.dataStorePath}
              disabled={starting}
              onStarted={onStarted}
              onSettled={readAgain}
            />
          </div>
        )}
        {log && (
          <Field label={t('startFailure.log')}>
            <pre className="m-0 box-border max-h-44 select-text overflow-auto whitespace-pre-wrap rounded-card border border-solid border-line bg-surface-2 px-3 py-2.5 font-mono text-xs leading-normal text-ink-3">
              {log}
            </pre>
          </Field>
        )}
      </div>
    </Takeover>
  );
}
