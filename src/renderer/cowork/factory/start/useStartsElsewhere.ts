import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { QueuedStartChange } from '../../../../shared/factory-queued-start';
import { factoryLaunch } from '../../../platform/host';
import type { FactoryAsk } from '../asks/types';
import { queueChanged } from './queuedStart';
import { forgetStartElsewhere, keepQueuedStart, keepStartElsewhere, restoreRefusedStart, runsElsewhere, useStartRecords } from './startRecord';

/**
 * The starts desktop main runs that this window doesn't. A reload takes the
 * window's records while the starts go on: the window reads them back as it
 * loads, so every list and page shows them as running, and follows each one to
 * its end, one that a click met included (`launch_running`). A start that ended
 * on a branch refusal then shows it, and any other leaves the ask to the store.
 * A queued Start begins in desktop main, which says when it began and how it
 * ended, so the window follows none of those. One that recorded its go and
 * started no agent shows why.
 * Mounted once for the window, beside useAutoAnswers.
 */
export function useStartsElsewhere(asks: readonly FactoryAsk[]): void {
  const records = useStartRecords();
  const [found, setFound] = useState<readonly string[]>([]);
  useEffect(() => {
    let live = true;
    factoryLaunch.runningStarts?.().then(ids => { if (live) setFound(ids); }, () => undefined);
    return () => { live = false; };
  }, []);
  /* The window's asks can come after the answer. Each start counts once, so
     one that ended doesn't come back. */
  const kept = useRef(new Set<string>());
  useEffect(() => {
    for (const ask of asks) {
      if (!found.includes(ask.ask_id) || kept.current.has(ask.ask_id)) continue;
      kept.current.add(ask.ask_id);
      keepStartElsewhere(ask);
    }
  }, [asks, found]);
  /* The queued Starts desktop main runs now, by their ask's id. */
  const queued = useRef(new Set<string>());
  const followQueued = useEffectEvent(({ askId, phase, refusal }: QueuedStartChange) => {
    const ask = asks.find(({ ask_id: id }) => id === askId);
    if (phase === 'began') {
      queued.current.add(askId);
      if (ask) keepQueuedStart(ask, null);
    } else {
      queued.current.delete(askId);
      if (ask && refusal) keepQueuedStart(ask, refusal);
      else forgetStartElsewhere(askId);
    }
    queueChanged();
  });
  useEffect(() => factoryLaunch.onQueuedStart?.(change => followQueued(change)), []);
  const following = useRef(new Set<string>());
  const restore = useEffectEvent((askId: string, held: Awaited<ReturnType<typeof factoryLaunch.heldSetup>>) => {
    const open = asks.find(ask => ask.ask_id === askId && ask.state === 'open');
    if (open && held?.code === 'branch_refused') restoreRefusedStart(open, held);
  });
  useEffect(() => {
    for (const { ask_id: askId } of records.filter(runsElsewhere)) {
      if (following.current.has(askId) || queued.current.has(askId)) continue;
      following.current.add(askId);
      factoryLaunch.heldSetup(askId).then(held => restore(askId, held), () => undefined).finally(() => {
        following.current.delete(askId);
        if (!queued.current.has(askId)) forgetStartElsewhere(askId);
      });
    }
  }, [records]);
}
