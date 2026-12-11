import { useCallback, useEffect, useRef, useState } from 'react';
import { cloudApi } from '../api';

// A cloud conversation on the desktop, read-only (ENG-4938): a cloud task's
// run or a cloud artifact's chat. Its transcript comes from the cloud's
// `conversations` route; while a turn is going, its live stream comes from
// the cloud's `responses/tail` over fetch (the pass-through's window proof
// rides only on fetch, never EventSource); Stop is the cloud's
// `responses/cancel`. Nothing is kept once the screen closes.
//
// status: 'loading' | 'ready' | 'failed'
export function useCloudRun(conversationId) {
  const [task, setTask] = useState(null);
  const [status, setStatus] = useState('loading');
  // The answer streaming in now, until the turn ends and the transcript is read again.
  const [live, setLive] = useState({ running: false, text: '' });
  const [stopping, setStopping] = useState(false);
  const [stopFailed, setStopFailed] = useState(false);
  const tailRef = useRef(null);

  const load = useCallback(async () => {
    const next = await cloudApi.fetchSession(conversationId);
    if (!next) {
      setStatus('failed');
      return false;
    }
    setTask(next);
    setStatus('ready');
    return true;
  }, [conversationId]);

  const follow = useCallback(async () => {
    const state = await cloudApi.fetchInFlightStatus(conversationId);
    if (!state?.in_flight) return;
    setLive({ running: true, text: '' });
    const end = () => {
      tailRef.current = null;
      setLive({ running: false, text: '' });
      void load();
    };
    tailRef.current = cloudApi.tailInFlight(conversationId, {
      fromSeq: 0,
      onChunk: (delta) => setLive((prev) => ({ running: true, text: prev.text + delta })),
      onDone: end,
      onError: end,
    });
  }, [conversationId, load]);

  useEffect(() => {
    if (!conversationId) return undefined;
    let alive = true;
    cloudApi.fetchSession(conversationId).then((next) => {
      if (!alive) return;
      if (!next) {
        setStatus('failed');
        return;
      }
      setTask(next);
      setStatus('ready');
      void follow();
    });
    return () => {
      alive = false;
      tailRef.current?.abort?.();
      tailRef.current = null;
    };
  }, [conversationId, follow]);

  const stop = useCallback(async () => {
    setStopping(true);
    setStopFailed(false);
    try {
      const result = await cloudApi.cancelResponse(conversationId);
      // 'gone' means nothing is running any more: the end asked for.
      if (result?.status === 'error') setStopFailed(true);
    } finally {
      setStopping(false);
    }
  }, [conversationId]);

  return { task, status, live, stopping, stopFailed, stop, reload: load };
}
