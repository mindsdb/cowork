import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { factoryLaunch } from '../../../platform/host';
import type { FactoryAsk } from '../asks/types';
import { forgetStartElsewhere, keepStartElsewhere, restoreRefusedStart, runsElsewhere, useStartRecords } from './startRecord';

/**
 * The starts desktop main runs that this window doesn't: a reload takes the
 * window's records while the starts go on. The window reads them back as it
 * loads, so every list and page shows them as running, and follows each one to
 * its end, one that a click met included (`launch_running`). A start that ended
 * on a branch refusal then shows it, and any other leaves the ask to the store.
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
  const following = useRef(new Set<string>());
  const restore = useEffectEvent((askId: string, held: Awaited<ReturnType<typeof factoryLaunch.heldSetup>>) => {
    const open = asks.find(ask => ask.ask_id === askId && ask.state === 'open');
    if (open && held?.code === 'branch_refused') restoreRefusedStart(open, held);
  });
  useEffect(() => {
    for (const { ask_id: askId } of records.filter(runsElsewhere)) {
      if (following.current.has(askId)) continue;
      following.current.add(askId);
      factoryLaunch.heldSetup(askId).then(held => restore(askId, held), () => undefined).finally(() => {
        following.current.delete(askId);
        forgetStartElsewhere(askId);
      });
    }
  }, [records]);
}
