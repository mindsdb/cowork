/*
 * A hosted agent's tab as desktop main's registry holds it: a Claude Code or
 * Codex tab agent's launch, its picks and folder, and whether its process
 * runs. The agent's own page (FactoryAgentTab), the work item's session
 * window and its stage row read it here. The agent's page seeds the read
 * with its launch receipt, which stands until the registry answers.
 *
 * The read follows main's pushes for this agent: `opened` replaces the tab,
 * `exit` marks it exited. It reads the registry again when main changes the
 * agent without a push the read merges: a restore relaunches the agent with
 * no `opened`, so each `relaunched` reads again, including after a failed
 * attempt. The first output covers shells that predate that push. While
 * the agent runs, `relaunched` reports changes such as a plan's restart.
 *
 * The same session may show in more than one place at once, as a work
 * item's page and the agent's own tab. showSession keeps desktop main told
 * the session is visible until its last visible reader leaves.
 */
import { useCallback, useEffect, useState } from 'react';
import type { HostedAgentInfo, HostedAgentStatus } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';

export type RegistryRead = 'loading' | 'loaded' | 'failed';

export interface HostedAgentRead extends HostedAgentStatus {
  readonly registry: RegistryRead;
  /* Reads the registry again, showing the read as loading until it answers. */
  readonly retry: () => void;
  /* Reads the registry again and keeps what it shows meanwhile, as after an
     End agent on an exited process, which main pushes nothing for. */
  readonly readAgain: () => void;
}

/* How many visible readers each session has. */
const visibleSessions = new Map<string, number>();

/** Tells desktop main `id` shows, and returns the call that says this reader left. */
export function showSession(id: string): () => void {
  const count = visibleSessions.get(id) ?? 0;
  visibleSessions.set(id, count + 1);
  if (!count) void factoryLaunch.setVisible?.(id, true);
  return () => {
    const remaining = (visibleSessions.get(id) ?? 1) - 1;
    if (remaining) visibleSessions.set(id, remaining);
    else {
      visibleSessions.delete(id);
      void factoryLaunch.setVisible?.(id, false);
    }
  };
}

function tabStatus(hosted: HostedAgentInfo | null): HostedAgentStatus {
  return { hosted, starting: false, restarted: false };
}

/* Older shells list tabs but cannot tell us why one is absent. */
async function readStatus(sessionId: string, launchSeq?: number | null): Promise<HostedAgentStatus> {
  if (factoryLaunch.agentStatus) return factoryLaunch.agentStatus(sessionId, launchSeq);
  const rows = await factoryLaunch.agents();
  return tabStatus(rows.find(agent => agent.sessionId === sessionId) ?? null);
}

/**
 * The registry's tab of `sessionId`, read once and again on each change
 * main reports. A null `sessionId`, as for an engine or Anton agent that
 * main never lists, reads nothing. `visible` reads again each time the
 * reader shows, since a reader kept mounted can outlive main's history.
 */
export function useHostedAgent(sessionId: string | null, visible: boolean, seed: HostedAgentInfo | null = null,
  launchSeq?: number | null, navigation?: object, rowStarting = false): HostedAgentRead {
  const [status, setStatus] = useState(() => tabStatus(seed));
  const [registry, setRegistry] = useState<RegistryRead>(sessionId ? 'loading' : 'loaded');
  const [readFor, setReadFor] = useState({ sessionId, launchSeq, navigation });
  const [seeded, setSeeded] = useState(seed);
  const [rereads, setRereads] = useState(0);
  /* Each visit needs a fresh answer. A retained page's last answer may
     concern a different launch, even within the same session. */
  const changed = readFor.sessionId !== sessionId || readFor.launchSeq !== launchSeq || readFor.navigation !== navigation;
  if (changed) {
    setReadFor({ sessionId, launchSeq, navigation });
    if (readFor.sessionId !== sessionId) setStatus(tabStatus(seed));
    setRegistry(sessionId ? 'loading' : 'loaded');
  }
  /* A new receipt stands for the agent until the next read merges into it. */
  if (seeded !== seed) {
    setSeeded(seed);
    if (seed) setStatus(tabStatus(seed));
  }
  const retry = useCallback(() => {
    setRegistry('loading');
    setRereads(count => count + 1);
  }, []);
  const readAgain = useCallback(() => setRereads(count => count + 1), []);
  const running = Boolean(status.hosted?.running);
  useEffect(() => {
    if (!sessionId || running) return;
    const relaunched = (id: string) => {
      if (id !== sessionId) return;
      stopData();
      setRereads(count => count + 1);
    };
    const stopData = factoryLaunch.onData(relaunched);
    const stopRelaunched = factoryLaunch.onRelaunched?.(relaunched);
    return () => {
      stopData();
      stopRelaunched?.();
    };
  }, [running, sessionId]);
  useEffect(() => {
    if (!sessionId || !running) return;
    return factoryLaunch.onRelaunched?.((id) => { if (id === sessionId) setRereads(count => count + 1); });
  }, [running, sessionId]);
  useEffect(() => {
    if (!sessionId) return;
    let live = true;
    let starting = false;
    let lastExit: { running: false; exitCode: number | null; resumable: boolean } | null = null;
    const stopStatus = factoryLaunch.onAgentStatusChanged?.(id => {
      if (id !== sessionId) return;
      live = false;
      /* Leave Starting in place until the next read sees the tab or
         confirms the launch ended. An old absence is no longer reliable. */
      if (starting) readAgain();
      else retry();
    });
    /* `resumable`: the process exited without Cowork asking, so the page
       offers Resume. An older shell omits it. */
    const stop = factoryLaunch.onExit((id, code, resumable) => {
      if (id !== sessionId) return;
      const exit = { running: false as const, exitCode: code, resumable: resumable === true };
      lastExit = exit;
      setStatus(previous => previous.hosted ? { ...previous, hosted: { ...previous.hosted, ...exit } } : previous);
    });
    const stopOpened = factoryLaunch.onOpened(agent => {
      if (agent.sessionId !== sessionId) return;
      live = false;
      lastExit = null;
      setStatus(tabStatus(agent));
      setRegistry('loaded');
    });
    void readStatus(sessionId, launchSeq).then(next => {
      if (!live) return;
      starting = next.starting;
      setStatus(previous => {
        const found = next.hosted;
        if (!found) return next;
        /* A launch newer than the one the registry answered with already came in. */
        const prior = previous.hosted;
        if (prior?.launchSeq !== undefined && found.launchSeq !== undefined && prior.launchSeq > found.launchSeq) return previous;
        /* A field the registry leaves out is gone, except the setup lines,
           which only a launch's own receipt has. */
        const setupOutput = prior?.launchSeq === found.launchSeq ? prior?.setupOutput : undefined;
        return { ...next, hosted: { ...found, ...(setupOutput !== undefined && { setupOutput }), ...lastExit } };
      });
      setRegistry('loaded');
    }).catch(() => { if (live) setRegistry('failed'); });
    return () => { live = false; stop(); stopOpened(); stopStatus?.(); };
  }, [sessionId, visible, rereads, seed, launchSeq, navigation, retry, readAgain]);
  /* A caller choosing its section during this render must wait for the
     new read too, before React applies the state updates above. */
  /* Only a list-only bridge needs the snapshot's starting hint. A status
     answer from main can already know the launch has been cancelled. */
  const starting = status.starting || (rowStarting && !status.hosted && !factoryLaunch.agentStatus);
  return { ...status, starting, registry: changed && sessionId ? 'loading' : registry, retry, readAgain };
}
