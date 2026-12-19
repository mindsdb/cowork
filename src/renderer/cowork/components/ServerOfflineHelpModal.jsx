// Backend state modal — opened by clicking the sidebar's status pill.
// Reflects the live server state in its header (running / starting /
// stopping / offline) and shows the diagnostics block (port, last
// start time, log tail). Exit code + offline-specific causes / hints
// only surface when the backend isn't currently up.

import { useEffect, useMemo, useState } from 'react';
import Ico from './Icons';
import { Alert, Button } from './ui';
import DataStoreFailurePanel from './DataStoreFailurePanel';
import { Modal, ModalBody, ModalFooter, ModalHeader } from './ui/Modal';
import { host } from '../../platform/host';
import { backendFailureCopy, exitCodeLabel } from '../../../shared/server-status';
import { scrubLog } from '../lib/diagnostics';
import { sharedTranslator, useTranslation } from '../../lib/i18n';

export default function ServerOfflineHelpModal({
  open,
  onClose,
  // Atomic server actions wired from App.jsx. The modal composes
  // "Restart" locally from `onStop` + `onStart` so the parent only
  // needs to expose the two primitives. Older callers passed a
  // single `onRetry` that did stop+start; that hid the "I just want
  // to stop, not restart" intent and made it impossible to give the
  // user a Stop button. Kept here for backwards-compat — when neither
  // `onStop` nor `onStart` is provided, `onRetry` runs the legacy
  // stop+start cycle.
  onStart,
  onStop,
  onRetry,
  serverOnline = false,
  serverBusy = false,
  serverBusyKind = 'starting',
  // The busy state is main restarting a backend that exited unasked. Stop and
  // Restart stay usable then, so the person can end the loop.
  serverRestarting = false,
  agentLabel,
}) {
  const { t } = useTranslation('shell');
  const { t: tApp } = useTranslation('app');
  const [diag, setDiag] = useState(null);
  const agent = agentLabel || 'Anton';
  const [busy, setBusy] = useState(false);

  // Pull diagnostics fresh on each open — the recentLog only grows
  // while the python process is running, so we want the latest tail
  // every time the user clicks the icon. While open, pull them again
  // whenever the backend goes up, goes down or starts a transition, so
  // the panel follows a crash and the restarts after it. A failed
  // re-read keeps the last answer on screen.
  useEffect(() => {
    if (!open) return;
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
  }, [open, serverOnline, serverBusy]);

  // Esc + backdrop dismissal are handled by <Modal>.

  const error = diag?.lastError;
  // The current run's tail, and, while that is empty, the output of the last
  // backend that exited unasked, which the restarts after it keep. The crash
  // shows under its own label and time, so its output never reads as a later
  // failure's log. Scrubbed:
  // this is raw sidecar output and it is about to be on screen. Memoised
  // because the scrub walks the whole 32KB tail on every render.
  const log = useMemo(() => scrubLog(diag?.recentLog).trim(), [diag?.recentLog]);
  const crash = diag?.lastCrash ?? null;
  const crashLog = useMemo(() => scrubLog(crash?.log).trim(), [crash?.log]);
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

  // Live state → title + header colour + subtitle. The same modal is
  // used in every state — clicking the status pill while the backend
  // is up should read as "Backend status" not "Backend isn't running".
  //
  // The offline branch splits further. Three signals are involved:
  //   - `lastError`: present when a start attempt failed (timeout,
  //     spawn error, deps missing, …). Absent after a successful
  //     start, even if the python later crashed.
  //   - `lastStopIntentional`: TRUE when the death was caused by a
  //     user/app stopServer() call; FALSE on crash; NULL pre-first-
  //     stop. This is the load-bearing signal — `lastError` alone
  //     can't distinguish a clean stop from a post-start crash since
  //     both leave it null.
  // Decision: stopped panel iff there's no start-time error AND the
  // last transition was intentional. Everything else (including the
  // initial "never tried" state and post-start crashes) gets the
  // failure panel.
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
  const HEADER = {
    online:   {
      title:    t('serverHelp.online.title', { agent }),
      subtitle: t('serverHelp.online.subtitle', { port: port ?? '—' }),
      iconColor:  'var(--success, #1F8F5F)',
      iconBgMix:  'var(--success, #1F8F5F)',
    },
    starting: {
      title:    t('serverHelp.starting.title', { agent }),
      subtitle: t('serverHelp.starting.subtitle'),
      iconColor:  'var(--accent)',
      iconBgMix:  'var(--accent)',
    },
    stopping: {
      title:    t('serverHelp.stopping.title', { agent }),
      subtitle: t('serverHelp.stopping.subtitle'),
      iconColor:  'var(--ink-3)',
      iconBgMix:  'var(--ink-3)',
    },
    offline: offlineKind === 'stopped'
      ? {
          title:    t('serverHelp.stopped.title', { agent }),
          subtitle: t('serverHelp.stopped.subtitle'),
          iconColor:  'var(--ink-3)',
          iconBgMix:  'var(--ink-3)',
        }
      : {
          title:    t('serverHelp.failed.title', { agent }),
          subtitle: t('serverHelp.failed.subtitle'),
          iconColor:  'var(--danger)',
          iconBgMix:  'var(--danger)',
        },
  }[state];

  const refreshDiag = async () => {
    try {
      const data = await host.serverDiagnostics();
      setDiag(data || null);
    } catch {}
  };

  const handleStart = async () => {
    if (!onStart) return;
    setBusy(true);
    try {
      await onStart();
      await refreshDiag();
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    if (!onStop) return;
    setBusy(true);
    try {
      await onStop();
      await refreshDiag();
    } finally {
      setBusy(false);
    }
  };

  const handleRestart = async () => {
    setBusy(true);
    try {
      // Prefer atomic actions when wired; fall back to the legacy
      // single onRetry handler so older callers still work.
      if (onStop && onStart) {
        await onStop();
        await onStart();
      } else if (onRetry) {
        await onRetry();
      }
      await refreshDiag();
    } finally {
      setBusy(false);
    }
  };

  // Legacy single-button click target — only used when atomic
  // handlers aren't provided. Kept as a thin wrapper so the existing
  // disabled-while-busy + diagnostics-refresh logic is unchanged for
  // any caller that still ships the old API.
  const handleRetry = async () => {
    setBusy(true);
    try {
      await onRetry?.();
      // Pull fresh diagnostics after the retry attempt — gives the
      // user immediate feedback on whether the new attempt worked.
      const data = await host.serverDiagnostics();
      setDiag(data || null);
    } finally {
      setBusy(false);
    }
  };

  // What actually happened + what to do about it. Driven by the
  // failure kind, so the panel never asks for a log in the state
  // where no log can exist.
  const failureExplanation = state === 'offline' && offlineKind === 'failed' && (
    <div className="text-[12px] text-ink-3 leading-[1.5]">
      <div className="text-ink-2 font-semibold mb-1">{failureCopy.headline}</div>
      <ul className="m-0 pl-[18px] flex flex-col gap-[3px]">
        {failureCopy.hints.map((hint) => <li key={hint}>{hint}</li>)}
      </ul>
    </div>
  );

  /* A data store the backend would not open: what the user can do about
     it. Main already started the server when an action succeeds, so
     handleStart only tells the app that it runs. The reason and the
     actions then go above the log, which is long and says less. */
  const dataStorePanel = state === 'offline' && diag?.dataStoreRefusal && (
    <DataStoreFailurePanel
      refusal={diag.dataStoreRefusal}
      storePath={diag.dataStorePath ?? null}
      disabled={busy || serverBusy}
      onStarted={handleStart}
      onSettled={refreshDiag}
    />
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      width="min(640px, 92vw)"
      maxHeight="min(640px, 88vh)"
      labelledBy="server-help-title"
    >
        <ModalHeader
          id="server-help-title"
          title={HEADER.title}
          subtitle={HEADER.subtitle}
          onClose={onClose}
          leading={(
          <span
            className="inline-grid place-items-center w-9 h-9 rounded-card-row shrink-0 border border-solid"
            style={{
              // Icon tint tracks the live server state (success/accent/ink/danger).
              background: `color-mix(in srgb, ${HEADER.iconBgMix} 14%, var(--surface))`,
              color: HEADER.iconColor,
              borderColor: `color-mix(in srgb, ${HEADER.iconBgMix} 35%, transparent)`,
            }}
          >
            {Ico.power(20)}
          </span>
          )}
        />

        <ModalBody padding="14px 18px" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {/* Quick facts row — exit code only renders when the
              backend isn't running, otherwise it's irrelevant noise.
              The grid auto-fits whichever tiles are present. */}
          <div
            className="grid gap-[10px] text-xs tabular-nums"
            style={{ gridTemplateColumns: `repeat(${state === 'offline' ? 3 : 2}, minmax(0, 1fr))` }}
          >
            <div className="py-2 px-[10px] rounded-[7px] bg-surface-2 border border-solid border-line">
              <div className="section-label">{t('serverHelp.port')}</div>
              <div className="text-ink mt-[2px]">{port ?? '—'}</div>
            </div>
            {state === 'offline' && (
              <div className="py-2 px-[10px] rounded-[7px] bg-surface-2 border border-solid border-line">
                <div className="section-label">{t('serverHelp.exitCode')}</div>
                <div className="text-ink mt-[2px]">{exitLabel}</div>
              </div>
            )}
            <div className="py-2 px-[10px] rounded-[7px] bg-surface-2 border border-solid border-line">
              <div className="section-label">{t('serverHelp.lastAttempt')}</div>
              <div className="text-ink mt-[2px]">{startedAt ?? '—'}</div>
            </div>
          </div>

          {/* Headline error — offline + start-failure only. A
              user-initiated stop has no failure to surface, so we
              skip the error block entirely; the header subtitle
              already explains why the backend is down. */}
          {state === 'offline' && offlineKind === 'failed' && (error ? (
            <Alert variant="danger" className="font-[family-name:var(--font-mono)] break-words">{error}</Alert>
          ) : (
            <div className="py-[10px] px-3 rounded-card-row bg-surface-2 border border-solid border-line text-ink-3 text-[13px] leading-[1.5]">
              {t('serverHelp.noError')}
            </div>
          ))}

          {dataStorePanel && failureExplanation}
          {dataStorePanel}

          {/* Recent log */}
          <div>
            <div className="section-label mb-[6px]">{t('serverHelp.recentLog')}</div>
            <pre className="m-0 py-[10px] px-3 bg-surface-2 border border-solid border-line rounded-card-row font-[family-name:var(--font-mono)] text-[11.5px] leading-[1.55] text-ink-2 max-h-[280px] overflow-auto whitespace-pre-wrap break-words select-text">{log || t('serverHelp.noLog')}</pre>
          </div>
          {!log && crash && crashLog && (
            <div>
              <div className="section-label mb-[6px]">{tApp('serverStatus.crashLog', { time: new Date(crash.at).toLocaleTimeString() })}</div>
              <pre className="m-0 py-[10px] px-3 bg-surface-2 border border-solid border-line rounded-card-row font-[family-name:var(--font-mono)] text-[11.5px] leading-[1.55] text-ink-2 max-h-[280px] overflow-auto whitespace-pre-wrap break-words select-text">{crashLog}</pre>
            </div>
          )}

          {!dataStorePanel && failureExplanation}
        </ModalBody>

        <ModalFooter cancel={<Button variant="subtle" onClick={onClose}>{t('ui.modal.close')}</Button>}>
          {/* Action buttons — split by intent so the user can stop
              the backend without it immediately restarting:
                * online   → [Stop] [Restart]   (Restart = stop + start)
                * offline  → [Start]
              All disabled while a transition is in flight so we
              don't fire concurrent toggles into the main process,
              except main's automatic restart, which Stop ends.
              Falls back to a single legacy button when only the
              old `onRetry` API was provided. */}
          {(onStart || onStop) ? (
            <>
              {state !== 'offline' && (
                <Button
                  onClick={handleStop}
                  disabled={busy || controlsBlocked || !onStop}
                >
                  {(busy && serverBusyKind === 'stopping') ? t('serverHelp.actions.stopping') : t('serverHelp.actions.stop')}
                </Button>
              )}
              <Button
                variant="primary"
                onClick={state === 'offline' ? handleStart : handleRestart}
                disabled={busy || controlsBlocked || (state === 'offline' ? !onStart : !(onStart && onStop))}
              >
                {busy
                  ? (state === 'offline' ? t('serverHelp.actions.starting') : t('serverHelp.actions.restarting'))
                  : (state === 'offline' ? t('serverHelp.actions.start') : t('serverHelp.actions.restart'))}
              </Button>
            </>
          ) : (
            <Button
              variant="primary"
              onClick={handleRetry}
              disabled={busy || serverBusy}
            >
              {busy
                ? (state === 'offline' ? t('serverHelp.actions.starting') : t('serverHelp.actions.restarting'))
                : (state === 'offline' ? t('serverHelp.actions.start') : t('serverHelp.actions.restart'))}
            </Button>
          )}
        </ModalFooter>
    </Modal>
  );
}
