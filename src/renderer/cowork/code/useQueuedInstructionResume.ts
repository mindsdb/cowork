import { useEffect, useRef, useState, useInsertionEffect } from 'react';
import i18n from '../../lib/i18n';

import { codingApi, type CodingSession } from './api';

// The server starts queued work itself only after a completed turn. A
// stopped or failed turn keeps its queue until the person sends it; an
// interrupted one was cut off by the app closing, which this hook recovers.
const RESUMABLE_STATUSES = new Set<CodingSession['status']>(['completed', 'ready', 'interrupted']);


/** Resume a persisted queue after a desktop restart without racing live turns.
 * The server owns normal queue progression; this hook is only the reconnecting
 * safety net, with bounded backoff for transient local/API failures. Each
 * queued instruction is sent at most once until its retry is due. */
export function useQueuedInstructionResume(
  session: CodingSession | null,
  refresh: () => Promise<void>,
  onError: (message: string) => void,
) {
  const attempts = useRef(new Map<string, { failures: number; retryDue: boolean; settled: boolean }>());
  const currentKey = useRef('');
  const [retryTick, setRetryTick] = useState(0);
  const queuedInstructionId = session?.queued_instructions?.[0]?.id;
  const sessionId = session?.id;
  const sessionStatus = session?.status;
  useInsertionEffect(() => {
    currentKey.current = session && queuedInstructionId ? `${session.id}:${queuedInstructionId}` : '';
  });

  useEffect(() => {
    const key = currentKey.current;
    for (const [known, entry] of attempts.current) {
      if (entry.settled && (!sessionId || !known.startsWith(`${sessionId}:`))) attempts.current.delete(known);
    }
    if (!sessionId || !queuedInstructionId || sessionStatus === undefined || !key || !RESUMABLE_STATUSES.has(sessionStatus)) return;
    const attempt = attempts.current.get(key);
    if (attempt && !attempt.retryDue) return;
    const entry = { failures: attempt?.failures || 0, retryDue: false, settled: false };
    attempts.current.set(key, entry);

    const settle = () => {
      entry.settled = true;
      if (currentKey.current === key) void refresh();
    };
    codingApi.runQueued(sessionId, queuedInstructionId).then(
      settle,
      (reason) => {
        if (attempts.current.get(key) !== entry) return;
        if ((reason as { status?: number }).status === 409) {
          settle();
          return;
        }
        entry.failures += 1;
        if (currentKey.current === key) {
          onError(reason instanceof Error ? reason.message : i18n.t('queuedResume.failed', { ns: 'code' }));
        }
        window.setTimeout(() => {
          if (attempts.current.get(key) !== entry) return;
          entry.retryDue = true;
          entry.settled = true;
          if (currentKey.current === key) setRetryTick((value) => value + 1);
        }, Math.min(30_000, 1_000 * (2 ** (entry.failures - 1))));
      },
    );
  }, [onError, queuedInstructionId, refresh, retryTick, sessionId, sessionStatus]);
}
