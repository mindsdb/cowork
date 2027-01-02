import { useState, useEffect, useCallback, useRef } from 'react';
import { host } from '../../platform/host';
import { SERVER_START_CAP_MS, type ServerControlResult, type ServerState } from '../../../shared/server-status';

// Local cowork-server lifecycle: the online / busy / busy-kind state, the
// start & stop actions, and the state main reports. Main pushes the sidecar's
// state on every change (a crash and an automatic restart included), and a
// first-paint seed-and-poll reads it until it settles. Neither runs in the
// hosted web shell, which has no server to control.
//
// `refreshDataRef` holds the app-wide data-load orchestrator (which, where
// main pushes no state, writes serverOnline via the returned setter, so it's
// defined after this hook — hence a ref rather than a direct arg). A
// successful manual start re-fetches through it, matching the pre-extraction
// behavior.
export function useServerControl({ refreshDataRef }: { refreshDataRef: React.RefObject<(() => void) | null> }) {
  const [serverRunning, setServerOnline] = useState<boolean | null>(host.isWeb ? true : null);
  const [serverBusy, setServerBusy] = useState(false);
  const [serverBusyKind, setServerBusyKind] = useState<'starting' | 'stopping'>('starting');
  // True while the busy state is main restarting a sidecar that exited
  // unasked. A person's Stop stays usable then, so a click ends the loop.
  const [serverRestarting, setServerRestarting] = useState(false);
  // True while the person's own Start or Stop waits for main. Main's state
  // still sets serverOnline then, but the busy state stays the person's until
  // that call returns, so the button they pressed does not flip back early.
  const localOperationRef = useRef(false);
  // The last state main pushed while that call was out.
  const pushedDuringOperationRef = useRef<ServerState | null>(null);

  // One place turns main's state, from the seed poll or a push, into ours.
  const applyServerState = useCallback((state: ServerState) => {
    setServerOnline(state.running === true);
    if (localOperationRef.current) return;
    const stopping = state.stopping === true;
    const restarting = state.restarting === true;
    const busy = state.starting === true || restarting || stopping;
    setServerRestarting(restarting);
    setServerBusy(busy);
    if (busy) setServerBusyKind(stopping ? 'stopping' : 'starting');
  }, []);

  const runLocalOperation = useCallback(async (
    kind: 'starting' | 'stopping',
    call: () => Promise<ServerControlResult> | undefined,
  ) => {
    localOperationRef.current = true;
    pushedDuringOperationRef.current = null;
    setServerRestarting(false);
    setServerBusyKind(kind);
    setServerBusy(true);
    let result: ServerControlResult | null | undefined = null;
    try {
      result = await call();
    } catch {
      // The busy state ends below all the same.
    }
    localOperationRef.current = false;
    // startServer and stopServerUnlocked (main/server-process.ts) send main's
    // state before they return, so a state pushed during the call is the
    // latest word. It can also know what the answer cannot: a sidecar that
    // crashed during the credential hand-over still answers a start that
    // worked, while main already reports the restart.
    const pushed = pushedDuringOperationRef.current;
    pushedDuringOperationRef.current = null;
    if (pushed) {
      applyServerState(pushed);
    } else {
      if (result) setServerOnline(!!result.running);
      setServerBusy(false);
    }
    return result;
  }, [applyServerState]);

  const handleServerStart = useCallback(async () => {
    // A person's Start gives main's restart supervisor its whole budget again.
    const result = await runLocalOperation('starting', () => host.serverStart?.({ byPerson: true }));
    if (result?.running) setTimeout(() => refreshDataRef.current?.(), 400);
  }, [refreshDataRef, runLocalOperation]);

  const handleServerStop = useCallback(async () => {
    await runLocalOperation('stopping', () => host.serverStop?.());
  }, [runLocalOperation]);

  // Seed server state from main's truth on first paint so the toggle
  // button reflects reality (running OR starting) even before /health
  // has returned. While main is mid-start, show the spinner; poll
  // every 600 ms until it resolves — OR until we've polled long
  // enough that we'd expect main to have decided one way or the
  // other.
  //
  // The earlier version stopped as soon as `info.starting === false`,
  // which lost the race against main's boot path: the renderer
  // mounts and runs its first tick before main has finished
  // `checkInstallStatus()` + spawned the python (so `pendingStart`
  // is still null and `info.starting === false` even though the
  // boot path is about to start one). The renderer would settle on
  // "offline" and never re-poll, leaving the user looking at a
  // grey status pill while a perfectly healthy server was
  // listening in the background.
  //
  // Fix: keep ticking until either `info.running` flips true OR a
  // hard ceiling elapses. After the ceiling we stop and trust the
  // pushed state, the status pill and the sidebar toggle to recover.
  //
  // The ceiling has to outlast main's start budget, or this loop declares
  // the backend offline while main is still legitimately waiting for it —
  // the user sees the failure panel for a start that goes on to succeed.
  // Derived from the shared cap rather than a second hand-picked number so
  // the two cannot drift apart.
  //
  // The push subscription starts before the first tick, so no change main
  // sends while the first answer is on its way is lost.
  useEffect(() => {
    if (host.isWeb) return undefined; // No server lifecycle in the hosted web shell.
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const startedAt = Date.now();
    const POLL_CEILING_MS = SERVER_START_CAP_MS + 60_000;
    let pushes = 0;
    const unsubscribe = host.onServerState((state) => {
      if (cancelled || !state) return;
      pushes += 1;
      if (localOperationRef.current) pushedDuringOperationRef.current = state;
      applyServerState(state);
    });

    // Exactly one timer per tick. An earlier version scheduled inside the
    // starting/not-running branch AND again below it, overwriting `timer` and
    // leaking the first — so the poll rate doubled every tick. A warm start
    // resolved in two ticks and hid it; a slow start would have turned it into
    // thousands of concurrent polls.
    const tick = async () => {
      try {
        const pushesBefore = pushes;
        const info = await host.serverInfo();
        if (cancelled || !info) return;
        // A state main pushed while this answer was on its way is newer.
        if (pushes === pushesBefore) applyServerState(info);
        if (info.running === true) return; // settled
        // Keep polling while main says a start, a restart or a stop is under
        // way (main owns the caps, so this can't run forever), and otherwise
        // until the ceiling — which covers the window where main is still
        // resolving `checkInstallStatus` before kicking off `startServer`.
        const busy = info.starting === true || info.restarting === true || info.stopping === true;
        if (busy || Date.now() - startedAt < POLL_CEILING_MS) {
          timer = setTimeout(tick, busy ? 600 : 1000);
        }
      } catch {
        // Polling errors (IPC blip, restart) shouldn't kill the
        // loop — keep trying within the ceiling so a transient
        // hiccup doesn't strand the renderer in offline state.
        if (Date.now() - startedAt < POLL_CEILING_MS) {
          timer = setTimeout(tick, 600);
        }
      }
    };

    tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [applyServerState]);

  return {
    serverOnline: serverRunning === true,
    serverStatusKnown: serverRunning !== null,
    setServerOnline,
    serverBusy,
    serverBusyKind,
    serverRestarting,
    handleServerStart,
    handleServerStop,
  };
}
