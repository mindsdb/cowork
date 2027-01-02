import { useCallback, useEffect, useRef, useState } from 'react';
import { factoryLaunch } from '../../../platform/host';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { harnessOptions, startHarnessAvailability } from '../harness/harnessOptions';
import type { KindPickFields } from './api';

export function availablePicks() {
  const availability = startHarnessAvailability(factoryLaunch.supportsHostedClaude(), factoryLaunch.supportsEngine?.() === true);
  return { availability, options: harnessOptions(availability) };
}

export function storedPath(pick: KindPickFields) {
  if (pick.harness !== 'claude_code' && (pick.launch_mode !== null || pick.ultracode)) return null;
  switch (pick.harness) {
    case 'claude_code':
      if (pick.launch_mode === null) return null;
      return pick.launch_mode === 'mindshub' ? 'claudeMindsHub' : 'claudeOwn';
    case 'codex_engine': return 'codexMindsHub';
    case 'codex_tab': return 'codexOwn';
    case 'anton': return 'anton';
  }
}

export const PERSONAL_DEFAULTS = Symbol('personal defaults');
type PickScope = string | null | typeof PERSONAL_DEFAULTS;

// Keep only completion signals across mounts. Each new pane reads its own rows
// from the sidecar after outstanding edits to those rows have settled.
const pendingWrites = new Map<Promise<void>, PickScope>();

/* The rows of one scope. Another scope shows none until its own read
   answers, and a write that ends after the scope changed leaves it alone. */
export function usePickRows<Row>(scope: PickScope, load: (signal: AbortSignal) => Promise<Row[]>) {
  const [held, setHeld] = useState<{ scope: PickScope; rows: Row[] } | null>(null);
  const [failed, setFailed] = useState<{ scope: PickScope; error: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      while (!controller.signal.aborted) {
        const pending = Array.from(pendingWrites)
          .filter(([, target]) => target === scope || (typeof scope === 'string' && target === null));
        if (!pending.length) return load(controller.signal);
        await Promise.allSettled(pending.map(([write]) => write));
      }
    }
    void read().then(
      result => { if (result && !controller.signal.aborted) { setHeld({ scope, rows: result }); setFailed(null); } },
      cause => { if (!controller.signal.aborted) setFailed({ scope, error: errorKey(cause, 'read') }); },
    );
    return () => controller.abort();
  }, [scope, load, attempt]);
  const setRows = (change: (rows: Row[]) => Row[]) => setHeld(current => (current?.scope === scope ? { scope, rows: change(current.rows) } : current));
  const retry = useCallback(() => setAttempt(count => count + 1), []);
  return { rows: held?.scope === scope ? held.rows : null, setRows, error: failed?.scope === scope ? failed.error : null, retry };
}

function errorKey(cause: unknown, action: 'read' | 'save'): string {
  if (cause instanceof Error) {
    if (cause.message === '403' || cause.message === '401') return 'workPicks.accessError';
    if (cause.message === '422') return 'workPicks.invalidPick';
  }
  return action === 'save' ? 'workPicks.saveError' : 'workPicks.readError';
}

/* One write at a time among everything that shares the gate. A write asked
   for while another runs doesn't start. */
export interface WriteGate {
  readonly busy: boolean;
  readonly run: (write: () => Promise<void>) => Promise<void>;
}

export function useWriteGate(): WriteGate {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (write: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try { await write(); } finally { locked.current = false; setBusy(false); }
  }, []);
  return { busy, run };
}

/* The writes of one control, on a gate of its own or on the page's. */
export function usePickWrite(scope: PickScope, shared?: WriteGate) {
  const own = useWriteGate();
  const gate = shared ?? own;
  const [error, setError] = useState<string | null>(null);
  const run = (write: () => Promise<void>) => gate.run(async () => {
    setError(null);
    const pending = Promise.resolve().then(write);
    pendingWrites.set(pending, scope);
    try { await pending; }
    catch (cause) { setError(errorKey(cause, 'save')); }
    finally { pendingWrites.delete(pending); }
  });
  return { busy: gate.busy, error, run };
}

export function PickLoadState({ error, retry }: { error: string | null; retry: () => void }) {
  const { t } = useTranslation('factory');
  if (!error) return <p role="status">{t('workPicks.loading')}</p>;
  return <p role="alert">{t(error)}{' '}<Button size="xs" onClick={retry}>{t('startBox.retry')}</Button></p>;
}
