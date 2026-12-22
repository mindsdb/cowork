// First-install setup: the installer's named steps (src/main/installer.ts) as a
// timeline in a <Takeover> steps panel, under a "Step n of N" head, with each
// step's status at the right, the raw log streaming at its foot, and
// Cancel / Try again. Host wiring is startInstall plus the progress, log, done,
// error and cancelled events.

import { useState, useEffect, useRef } from 'react';
import { host } from '../../platform/host';
import Takeover, { type TakeoverStepState } from '../../cowork/components/ui/Takeover';
import { productName } from '../../lib/deploymentBrand';
import { STOCK_PRODUCT_NAME } from '../../../shared/product-name';
import i18n, { useTranslation } from '../../lib/i18n';

interface Step {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'error' | 'skipped' | 'warning';
}

// A warning still finished the step, so it counts as done.
const STEP_STATE: Record<Step['status'], TakeoverStepState> = {
  pending: 'todo',
  running: 'current',
  done: 'done',
  skipped: 'done',
  warning: 'done',
  error: 'failed',
};

// Installer step ids → catalog keys. The main process sends English labels; a
// step it adds later falls back to that label.
const STEP_KEYS: Record<string, string> = {
  xcode: 'xcode',
  git: 'git',
  uv: 'uv',
  'cowork-server': 'coworkServer',
  verify: 'verify',
  server: 'server',
};

function stepLabel(step: Step): string {
  const key = STEP_KEYS[step.id];
  return key ? i18n.t(`install.steps.${key}`, { ns: 'setup' }) : step.label;
}

export default function SetupScreen({ onComplete }: { onComplete: () => void }) {
  const { t } = useTranslation('setup');
  const [phase, setPhase] = useState<'installing' | 'done' | 'error'>('installing');
  const [steps, setSteps] = useState<Step[]>([]);
  const [logs, setLogs] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [isCancelling, setIsCancelling] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);
  // The log follows new lines unless the reader has scrolled up to look back.
  const followLog = useRef(true);
  // App hands a fresh onComplete every render; the done event fires it once.
  const complete = useRef(onComplete);
  useEffect(() => { complete.current = onComplete; });
  const failedStep = steps.find((s) => s.status === 'error');

  useEffect(() => {
    void host.startInstall();
  }, []);

  useEffect(() => {
    const unsubs: (() => void)[] = [];
    unsubs.push(host.onInstallProgress((s) => setSteps(s as Step[])));
    unsubs.push(host.onInstallLog((msg) => setLogs((prev) => prev + msg)));
    unsubs.push(host.onInstallDone(() => { setIsCancelling(false); setPhase('done'); complete.current(); }));
    unsubs.push(host.onInstallError((err) => { setIsCancelling(false); setPhase('error'); setErrorMsg(err); }));
    unsubs.push(host.onInstallCancelled(() => {
      setIsCancelling(false);
      setPhase('error');
      setErrorMsg(i18n.t('install.cancelled', { ns: 'setup' }));
    }));
    return () => unsubs.forEach((fn) => fn());
  }, []);

  useEffect(() => {
    if (logRef.current && followLog.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs]);
  const onLogScroll = () => {
    const el = logRef.current;
    if (el) followLog.current = el.scrollHeight - el.scrollTop - el.clientHeight < 4;
  };

  const handleRetry = async () => {
    setIsCancelling(false);
    setPhase('installing');
    setLogs('');
    setErrorMsg('');
    await host.startInstall();
  };

  const handleCancel = async () => {
    setIsCancelling(true);
    await host.cancelInstall();
    setLogs((prev) => `${prev}\n${t('install.cancellingLog')}\n`);
  };

  const doneCount = steps.filter((s) => STEP_STATE[s.status] === 'done').length;
  const at = steps.findIndex((s) => s.status === 'running' || s.status === 'error');
  const current = at === -1 ? Math.min(doneCount, steps.length - 1) : at;
  const head = steps.length > 0 && (
    <>
      <span>{t(failedStep ? 'install.stoppedAt' : 'install.stepOf', { current: current + 1, total: steps.length })}</span>
      <span>{stepLabel(steps[current])}</span>
    </>
  );

  return (
    <Takeover
      width="diagnostics"
      title={t('install.title', { product: productName(STOCK_PRODUCT_NAME) })}
      status={{ installing: t('install.estimate'), done: t('install.launching'), error: null }[phase]}
      progress={{
        kind: 'steps',
        head,
        steps: steps.map((step) => {
          const state = STEP_STATE[step.status];
          return { label: stepLabel(step), state, note: state !== 'todo' && t(`install.stepState.${state}`) };
        }),
        details: (
          <div className="takeover__log">
            <pre ref={logRef} role="log" aria-live="polite" onScroll={onLogScroll}>
              {logs || <span className="takeover__log-empty">{t('install.waitingForOutput')}</span>}
            </pre>
          </div>
        ),
      }}
      error={phase === 'error' && <>{failedStep && `${t('install.failedAt')} ${stepLabel(failedStep)}. `}{errorMsg}</>}
      actions={{
        primary: phase === 'error' ? { label: t('install.tryAgain'), onClick: handleRetry } : undefined,
        secondary: phase === 'installing'
          ? { label: isCancelling ? t('install.cancelling') : t('install.cancel'), onClick: handleCancel, disabled: isCancelling }
          : undefined,
      }}
    />
  );
}
