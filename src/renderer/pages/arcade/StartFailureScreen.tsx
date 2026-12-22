/*
 * The sign-in page for a backend that did not start. Onboarding shows it when
 * the settings save found no server and main says the last start failed, in
 * place of a "could not save" error that names no cause.
 *
 * One panel, in the setup screen's family: a head row (what happened, the exit
 * code), backendFailureCopy's headline and hints with main's error (which ends
 * with the server's own reason line when it printed one), the log, and a foot
 * row to copy it. A data store the backend would not open gets its actions
 * (DataStoreFailurePanel); every other failure gets a Start button.
 * `onStarted` runs once a server is up.
 */

import { useEffect, useMemo, useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { host, type ServerDiagnostics } from '../../platform/host';
import { backendFailureCopy } from '../../../shared/server-status';
import DataStoreFailurePanel from '../../cowork/components/DataStoreFailurePanel';
import { scrubLog } from '../../cowork/lib/diagnostics';
import { copyText } from '../../cowork/lib/clipboard';
import { sharedTranslator, useTranslation } from '../../lib/i18n';
import { Icon } from '../../cowork/components/ui/Icon';
import Takeover, { TakeoverLog } from '../../cowork/components/ui/Takeover';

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
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  // Scrubbed: this is raw server output and it is about to be on screen.
  const log = useMemo(() => scrubLog(diag.recentLog).trim(), [diag.recentLog]);
  const copy = backendFailureCopy({
    kind: diag.lastErrorKind,
    hasLog: log.length > 0,
    port: diag.port,
    portHolderPid: diag.portHolderPid,
    dataStoreRefusal: diag.dataStoreRefusal,
  }, sharedTranslator('app'));
  // The last hint is about the log; the foot row and the empty log say it here.
  const hints = copy.hints.slice(0, -1);
  const noLogNote = copy.hints.at(-1);
  // How long it ran, when this exit belongs to the last start.
  const ranMs = diag.lastExitAt != null && diag.lastStartAt != null && diag.lastExitAt >= diag.lastStartAt
    ? diag.lastExitAt - diag.lastStartAt : null;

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
      mark={(
        <span className="grid size-12 place-items-center rounded-full bg-danger-bg text-danger" aria-hidden="true">
          <Icon of={CircleAlert} size={20} />
        </span>
      )}
      title={t('startFailure.title')}
      status={t('startFailure.intro')}
      actions={{
        primary: diag.dataStoreRefusal ? undefined : {
          label: starting ? t('startFailure.starting') : t('startFailure.start'),
          onClick: start,
          disabled: starting,
        },
        tertiary: { label: t('startFailure.back'), onClick: onBack, disabled: starting },
      }}
    >
      <div className="takeover__panel" data-testid="start-failure-screen">
        <div className="takeover__panel-head">
          <span>{t(diag.lastExitCode === null ? 'startFailure.notStarted' : 'startFailure.exited')}</span>
          {diag.lastExitCode !== null && (
            <span>
              {t('startFailure.code', { code: diag.lastExitCode })}
              {ranMs !== null && ` · ${t('startFailure.after', { seconds: (ranMs / 1000).toFixed(1) })}`}
            </span>
          )}
        </div>
        <div className="takeover__panel-body" role="alert">
          <Icon of={CircleAlert} size={14} className="mt-[3px] flex-none text-danger" />
          <div className="grid min-w-0 gap-1">
            <span>{copy.headline}</span>
            {diag.lastError && <span className="select-text text-ink-3">{diag.lastError}</span>}
            {hints.map((hint) => <span key={hint} className="text-ink-3">{hint}</span>)}
          </div>
        </div>
        {diag.dataStoreRefusal && (
          <div className="px-4 py-3" style={{ borderTop: '1px solid var(--card-border)' }}>
            <DataStoreFailurePanel
              refusal={diag.dataStoreRefusal}
              storePath={diag.dataStorePath}
              disabled={starting}
              onStarted={onStarted}
              onSettled={readAgain}
            />
          </div>
        )}
        <TakeoverLog text={log} empty={noLogNote} />
        {log && (
          <div className="takeover__panel-foot">
            <span>{t('startFailure.sendLog')}</span>
            <button
              type="button"
              className="takeover__link"
              onClick={() => { void copyText(log).then((ok) => setCopied(ok)); }}
            >
              {copied ? t('startFailure.copied') : t('startFailure.copyLog')}
            </button>
          </div>
        )}
      </div>
    </Takeover>
  );
}
