import { useState, useEffect, useMemo } from 'react';
import Ico from '../../components/Icons';
import { Alert, Button, Tooltip } from '../../components/ui';
import DataStoreFailurePanel from '../../components/DataStoreFailurePanel';
import { host } from '../../../platform/host';
import { backendFailureCopy, exitCodeLabel } from '../../../../shared/server-status';
import { scrubLog } from '../../lib/diagnostics';
import { SettingsSectionPanel } from './settingsLayout';
import { sharedTranslator, useTranslation } from '../../../lib/i18n';

// Port / Exit / Started chips in the status card.
const CHIP_CLASS = 'py-1.5 px-2.5 rounded-md bg-surface-2 border border-solid border-line';
const CHIP_LABEL_CLASS = 'section-label mr-1.5';

// The Backend settings section: local Python server status, diagnostics, and
// start/stop/restart controls. Electron-only — unreachable from the nav since
// ENG-932 (navItemsForHost drops it on web), kept as a defensive fallback.
// Owns its diagnostics state; server lifecycle is driven through the
// onStartServer / onStopServer props.
export default function BackendSection({
  serverOnline = false,
  serverBusy = false,
  serverBusyKind = 'starting',
  // The busy state is main restarting a backend that exited unasked. Stop and
  // Restart stay usable then, so the person can end the loop.
  serverRestarting = false,
  onStartServer,
  onStopServer,
}) {
  const { t } = useTranslation('settingsSystem');
  const { t: tApp } = useTranslation('app');
  const [diag, setDiag] = useState(null);
  const [diagBusy, setDiagBusy] = useState(false);

  // Load diagnostics when the section mounts, and again whenever the backend
  // goes up, goes down or starts a transition, so the error, the exit code
  // and the log follow a crash and the restarts after it. A failed read keeps
  // the last answer on screen.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await host.serverDiagnostics();
        if (!cancelled) setDiag(data || null);
      } catch {
        // Keep the last answer on screen.
      }
    })();
    return () => { cancelled = true; };
  }, [serverOnline, serverBusy]);

  const refreshDiag = async () => {
    try {
      const data = await host.serverDiagnostics();
      setDiag(data || null);
    } catch { }
  };

  const handleBackendStart = async () => {
    if (!onStartServer) return;
    setDiagBusy(true);
    try {
      await onStartServer();
      await refreshDiag();
    } finally {
      setDiagBusy(false);
    }
  };

  const handleBackendStop = async () => {
    if (!onStopServer) return;
    setDiagBusy(true);
    try {
      await onStopServer();
      await refreshDiag();
    } finally {
      setDiagBusy(false);
    }
  };

  const handleBackendRestart = async () => {
    setDiagBusy(true);
    try {
      if (onStopServer && onStartServer) {
        await onStopServer();
        await onStartServer();
      }
      await refreshDiag();
    } finally {
      setDiagBusy(false);
    }
  };

  // The current run's tail, and, while that is empty, the output of the last
  // backend that exited unasked, which the restarts after it keep. The crash
  // shows under its own label and time, so its output never reads as a later
  // failure's log. Scrubbed:
  // this is raw sidecar output and it is about to be on screen. Memoised
  // because the scrub walks the whole 32KB tail on every render. Above the web
  // return: a hook must run on every render or none.
  const log = useMemo(() => scrubLog(diag?.recentLog).trim(), [diag?.recentLog]);
  const crash = diag?.lastCrash ?? null;
  const crashLog = useMemo(() => scrubLog(crash?.log).trim(), [crash?.log]);

  // Unreachable from the nav since ENG-932 — `navItemsForHost` drops Backend
  // on web, and `effectiveSection` refuses to resolve to a section the host
  // doesn't offer. Kept as a defensive fallback for any future caller that
  // renders a section directly rather than through the nav.
  if (host.isWeb) {
    return (
      <SettingsSectionPanel>
        <div className="py-8 px-0 flex flex-col items-center justify-center gap-2.5 text-center text-ink-3 text-[13px]">
          <span className="text-[32px] leading-none">☁</span>
          <div className="font-semibold text-ink text-base">{t('backend.web.title')}</div>
          <div className="max-w-[320px]">{t('backend.web.body')}</div>
        </div>
      </SettingsSectionPanel>
    );
  }

  const error = diag?.lastError;
  const port = diag?.port;
  const errorKind = diag?.lastErrorKind ?? null;
  const startedAt = diag?.lastStartAt
    ? new Date(diag.lastStartAt).toLocaleTimeString()
    : null;
  // "never started" is wrong for a backend that was still importing when we
  // stopped waiting for it (the most common failure on a slow machine's first
  // launch), and equally wrong for one the user deliberately stopped — a
  // signal kill leaves no exit code, so both used to land on that string.
  const exitLabel = exitCodeLabel({
    kind: errorKind,
    exitCode: diag?.lastExitCode ?? null,
    stopIntentional: diag?.lastStopIntentional ?? null,
  }, sharedTranslator('app'));
  const failureCopy = backendFailureCopy({
    kind: errorKind,
    hasLog: log.length > 0,
    port: port ?? null,
    portHolderPid: diag?.portHolderPid ?? null,
    dataStoreRefusal: diag?.dataStoreRefusal ?? null,
  }, sharedTranslator('app'));

  const state = serverBusy
    ? (serverBusyKind === 'stopping' ? 'stopping' : 'starting')
    : serverOnline ? 'online' : 'offline';
  const offlineKind = state === 'offline'
    && !error
    && diag?.lastStopIntentional === true
    ? 'stopped'
    : 'failed';
  // Busy blocks the controls, except a restart's: Stop ends it.
  const controlsBlocked = serverBusy && !serverRestarting;

  const STATUS_META = {
    online: { title: t('backend.status.online.title'), subtitle: t('backend.status.online.subtitle'), iconColor: 'var(--success)', iconBgMix: 'var(--success)' },
    starting: { title: t('backend.status.starting.title'), subtitle: t('backend.status.starting.subtitle'), iconColor: 'var(--accent)', iconBgMix: 'var(--accent)' },
    stopping: { title: t('backend.status.stopping.title'), subtitle: t('backend.status.stopping.subtitle'), iconColor: 'var(--ink-3)', iconBgMix: 'var(--ink-3)' },
    offline: offlineKind === 'stopped'
      ? { title: t('backend.status.stopped.title'), subtitle: t('backend.status.stopped.subtitle'), iconColor: 'var(--ink-3)', iconBgMix: 'var(--ink-3)' }
      : { title: t('backend.status.failed.title'), subtitle: t('backend.status.failed.subtitle'), iconColor: 'var(--danger)', iconBgMix: 'var(--danger)' },
  }[state];

  const backendFooter = (
    <>
      <Tooltip content={t('backend.refreshTooltip')}>
        <Button onClick={refreshDiag}>
          {Ico.refresh(14)}{t('backend.refresh')}
        </Button>
      </Tooltip>
      {(onStartServer || onStopServer) && state !== 'offline' && (
        <Button onClick={handleBackendStop} disabled={diagBusy || controlsBlocked || !onStopServer}>
          {(diagBusy && serverBusyKind === 'stopping') ? t('backend.stopping') : t('backend.stop')}
        </Button>
      )}
      {(onStartServer || onStopServer) && (
        <Button variant="primary" onClick={state === 'offline' ? handleBackendStart : handleBackendRestart}
          disabled={diagBusy || controlsBlocked || (state === 'offline' ? !onStartServer : !(onStartServer && onStopServer))}
        >{diagBusy ? (state === 'offline' ? t('backend.starting') : t('backend.restarting')) : (state === 'offline' ? t('backend.start') : t('backend.restart'))}</Button>
      )}
    </>
  );

  return (
    <SettingsSectionPanel footer={backendFooter}>
      <div className="flex flex-col gap-[14px]">

        {/* Status card — status header + port + logs */}
        <div className="border border-solid border-line rounded-card bg-surface-glass backdrop-blur-[var(--surface-glass-blur)] overflow-hidden">
          <div className="py-2.5 px-4 border-b border-x-0 border-t-0 border-solid border-line section-label">{t('backend.statusHeading')}</div>

          {/* Status summary row */}
          <div className="flex items-start gap-3 py-[14px] px-4">
            <span
              className="inline-grid place-items-center w-[34px] h-[34px] rounded-lg shrink-0 border border-solid"
              style={{
                background: `color-mix(in srgb, ${STATUS_META.iconBgMix} 14%, var(--surface))`,
                color: STATUS_META.iconColor,
                borderColor: `color-mix(in srgb, ${STATUS_META.iconBgMix} 35%, transparent)`,
              }}
            >
              {Ico.power ? Ico.power(16) : '⏻'}
            </span>
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-[13.5px] text-ink">{STATUS_META.title}</div>
              <div className="text-[12px] text-ink-3 mt-0.5 leading-[1.5]">{STATUS_META.subtitle}</div>
            </div>
          </div>

          {/* Port + exit code + last attempt chips */}
          <div className="flex gap-2 pt-0 px-4 pb-[14px] text-xs tabular-nums">
            <div className={CHIP_CLASS}>
              <span className={CHIP_LABEL_CLASS}>{t('backend.port')}</span>
              <span className="text-ink">{port ?? '—'}</span>
            </div>
            {state === 'offline' && (
              <div className={CHIP_CLASS}>
                <span className={CHIP_LABEL_CLASS}>{t('backend.exit')}</span>
                <span className="text-ink">{exitLabel}</span>
              </div>
            )}
            {startedAt && (
              <div className={CHIP_CLASS}>
                <span className={CHIP_LABEL_CLASS}>{t('backend.started')}</span>
                <span className="text-ink">{startedAt}</span>
              </div>
            )}
          </div>

          {/* Headline error inside card — offline + start-failure */}
          {state === 'offline' && offlineKind === 'failed' && (
            <div className="pt-0 px-4 pb-[14px]">
              {error ? (
                <Alert variant="danger" className="font-[family-name:var(--font-mono)] break-words">{error}</Alert>
              ) : (
                <div className="py-2.5 px-3 rounded-lg bg-surface-2 border border-solid border-line text-ink-3 text-sm leading-[1.5]">{t('backend.noStartError')}</div>
              )}
            </div>
          )}

          {/* Recent log */}
          <div className="border-t border-x-0 border-b-0 border-solid border-line pt-2.5 px-4 pb-[14px]">
            <div className="section-label mb-1.5">{t('backend.log')}</div>
            {/* ENG-1320: grow to fill the modal instead of a fixed 200px cap
                that squeezed a long log into a tiny scroller while the panel
                had room to spare. Viewport-relative so it scales with the
                modal (min(820px, 88vh)); still capped + scrollable so a very
                long log can't push the section controls off-screen. */}
            <pre className="m-0 py-2.5 px-3 bg-surface-2 border border-solid border-line rounded-lg font-[family-name:var(--font-mono)] text-[11.5px] leading-[1.55] text-ink-2 max-h-[min(520px,52vh)] overflow-auto whitespace-pre-wrap break-words select-text">{log || t('backend.noLog')}</pre>
            {!log && crash && crashLog && (
              <>
                <div className="section-label mt-2.5 mb-1.5">{tApp('serverStatus.crashLog', { time: new Date(crash.at).toLocaleTimeString() })}</div>
                <pre className="m-0 py-2.5 px-3 bg-surface-2 border border-solid border-line rounded-lg font-[family-name:var(--font-mono)] text-[11.5px] leading-[1.55] text-ink-2 max-h-[min(520px,52vh)] overflow-auto whitespace-pre-wrap break-words select-text">{crashLog}</pre>
              </>
            )}
          </div>
        </div>

        {/* What actually happened + what to do about it. Driven by the
            failure kind, so the panel never asks for a log in the state
            where no log can exist. */}
        {state === 'offline' && offlineKind === 'failed' && (
          <div className="text-[12px] text-ink-3 leading-[1.5]">
            <div className="text-ink-2 font-semibold mb-1">{failureCopy.headline}</div>
            <ul className="m-0 pl-[18px] flex flex-col gap-[3px]">
              {failureCopy.hints.map((hint) => <li key={hint}>{hint}</li>)}
            </ul>
          </div>
        )}

        {/* A data store the backend would not open: what the user can do
            about it. Main already started the server when an action succeeds,
            so handleBackendStart only tells the app that it runs. */}
        {state === 'offline' && diag?.dataStoreRefusal && (
          <DataStoreFailurePanel
            refusal={diag.dataStoreRefusal}
            storePath={diag.dataStorePath ?? null}
            disabled={diagBusy || serverBusy}
            onStarted={handleBackendStart}
            onSettled={refreshDiag}
          />
        )}

      </div>
    </SettingsSectionPanel>
  );
}
