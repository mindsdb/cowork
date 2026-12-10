import { useEffect, useId, useState } from 'react';

/*
 * An agent's Terminal stays mounted once it showed, under another section,
 * workspace tab or mode, so a switch back draws nothing again. Each kept
 * Terminal holds an xterm and its scrollback, so at most KEPT_TERMINALS stay
 * kept: past that, the one that showed longest ago and isn't showing now
 * unmounts, and its next show replays from desktop main's buffer.
 */
export const KEPT_TERMINALS = 6;

interface KeptTerminal {
  readonly showing: boolean;
  readonly release: () => void;
}

/* Kept Terminals, the one that showed longest ago first. */
const keptTerminals = new Map<string, KeptTerminal>();

function releaseOverLimit(): void {
  let over = keptTerminals.size - KEPT_TERMINALS;
  for (const [id, kept] of keptTerminals) {
    if (over <= 0) return;
    if (kept.showing) continue;
    keptTerminals.delete(id);
    kept.release();
    over -= 1;
  }
}

/* Says whether a Terminal mounts: while it shows, and after that until the
   limit releases it or `enabled` turns false. */
export function useKeptTerminal(showing: boolean, enabled: boolean): boolean {
  const id = useId();
  const [kept, setKept] = useState(false);
  if (kept !== (enabled && (kept || showing))) setKept(!kept);
  const mounted = enabled && (kept || showing);
  useEffect(() => {
    if (!mounted) return;
    /* A Terminal that just showed or just hid is the newest. */
    keptTerminals.set(id, { showing, release: () => setKept(false) });
    releaseOverLimit();
    return () => { keptTerminals.delete(id); };
  }, [id, mounted, showing]);
  return mounted;
}
