import { useCallback, useEffect, useState } from 'react';
import type { UserTerminalBridge, UserTerminalList } from '../../../shared/user-terminal';
import { userTerminal } from '../../platform/host';

/* The account's tabs as desktop main reports them. A change pushed while the
   first read is under way wins over that read's older answer. */
export function useTerminalList(bridge: UserTerminalBridge | null, enabled: boolean) {
  const [list, setList] = useState<UserTerminalList | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || !bridge) return undefined;
    let live = true;
    let pushed = false;
    const stop = bridge.onChanged((next) => {
      pushed = true;
      if (live) setList(next);
    });
    bridge.list().then((next) => {
      if (!live || pushed) return;
      if (next) setList(next);
      else setFailed(true);
    }, () => { if (live) setFailed(true); });
    return () => { live = false; stop(); };
  }, [bridge, enabled, attempt]);
  const retry = useCallback(() => { setFailed(false); setAttempt((n) => n + 1); }, []);
  return { list, failed, retry };
}

/* How many terminal tabs came back from the last quit, for Factory's restore
   toast: null while the count loads, and 0 on a run without terminal tabs or
   when the count can't be read. The count reads the saved tab list and starts
   no shell. A run without Factory reads 0 and asks main nothing, since the
   count makes main read the saved list and check each tab's folder. */
export function useRestoredTerminalCount(enabled: boolean, bridge: UserTerminalBridge | null = userTerminal): number | null {
  const [count, setCount] = useState<{ bridge: UserTerminalBridge; value: number } | null>(null);
  useEffect(() => {
    if (!enabled || !bridge) return undefined;
    let live = true;
    bridge.restoredCount().then(
      (value) => { if (live) setCount({ bridge, value: value ?? 0 }); },
      () => { if (live) setCount({ bridge, value: 0 }); },
    );
    return () => { live = false; };
  }, [bridge, enabled]);
  if (!enabled || !bridge) return 0;
  return count?.bridge === bridge ? count.value : null;
}
