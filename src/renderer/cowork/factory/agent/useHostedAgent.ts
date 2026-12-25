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
 * no `opened`, so a tab that holds no running process reads again once, when
 * main says the relaunch happened or, from a shell that predates that push,
 * when this agent's output starts; while the agent runs, `relaunched` says
 * main changed what the page shows of the launch, such as a plan's restart.
 *
 * The same session may show in more than one place at once, as a work
 * item's page and the agent's own tab. showSession keeps desktop main told
 * the session is visible until its last visible reader leaves.
 */
import { useCallback, useEffect, useState } from 'react';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';

export type RegistryRead = 'loading' | 'loaded' | 'failed';

export interface HostedAgentRead {
  /* The agent's tab, or null while the first read runs and when main holds none. */
  readonly hosted: HostedAgentInfo | null;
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

/**
 * The registry's tab of `sessionId`, read once and again on each change
 * main reports. A null `sessionId`, as for an engine or Anton agent that
 * main never lists, reads nothing. `visible` reads again each time the
 * reader shows, since a reader kept mounted can outlive main's history.
 */
export function useHostedAgent(sessionId: string | null, visible: boolean, seed: HostedAgentInfo | null = null): HostedAgentRead {
  const [hosted, setHosted] = useState<HostedAgentInfo | null>(seed);
  const [registry, setRegistry] = useState<RegistryRead>(sessionId ? 'loading' : 'loaded');
  const [readFor, setReadFor] = useState(sessionId);
  const [seeded, setSeeded] = useState(seed);
  const [rereads, setRereads] = useState(0);
  if (readFor !== sessionId) {
    setReadFor(sessionId);
    setHosted(seed);
    setRegistry(sessionId ? 'loading' : 'loaded');
  }
  /* A new receipt stands for the agent until the next read merges into it. */
  if (seeded !== seed) {
    setSeeded(seed);
    if (seed) setHosted(seed);
  }
  const retry = useCallback(() => {
    setRegistry('loading');
    setRereads(count => count + 1);
  }, []);
  const readAgain = useCallback(() => setRereads(count => count + 1), []);
  const running = Boolean(hosted?.running);
  useEffect(() => {
    if (!sessionId || running) return;
    const relaunched = (id: string) => {
      if (id !== sessionId) return;
      stopData();
      stopRelaunched?.();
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
    let lastExit: { running: false; exitCode: number | null; resumable: boolean } | null = null;
    let openedSinceRead = false;
    /* `resumable`: the process exited without Cowork asking, so the page
       offers Resume. An older shell omits it. */
    const stop = factoryLaunch.onExit((id, code, resumable) => {
      if (id !== sessionId) return;
      const exit = { running: false as const, exitCode: code, resumable: resumable === true };
      lastExit = exit;
      setHosted(previous => previous && { ...previous, ...exit });
    });
    const stopOpened = factoryLaunch.onOpened(agent => {
      if (agent.sessionId !== sessionId) return;
      openedSinceRead = true;
      lastExit = null;
      setHosted(agent);
    });
    void factoryLaunch.agents().then(rows => {
      if (!live) return;
      const found = rows.find(candidate => candidate.sessionId === sessionId);
      if (!openedSinceRead) {
        setHosted(previous => {
          if (!found) return null;
          /* A launch newer than the one the registry answered with already came in. */
          if (previous?.launchSeq !== undefined && found.launchSeq !== undefined && previous.launchSeq > found.launchSeq) return previous;
          /* A field the registry leaves out is gone, except the setup lines,
             which only a launch's own receipt has. */
          const setupOutput = previous?.launchSeq === found.launchSeq ? previous?.setupOutput : undefined;
          return { ...found, ...(setupOutput !== undefined && { setupOutput }), ...lastExit };
        });
      }
      setRegistry('loaded');
    }).catch(() => { if (live) setRegistry('failed'); });
    return () => { live = false; stop(); stopOpened(); };
  }, [sessionId, visible, rereads, seed]);
  return { hosted, registry, retry, readAgain };
}
