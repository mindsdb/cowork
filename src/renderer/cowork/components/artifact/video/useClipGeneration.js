// One generated clip at a time (ENG-6075): start it, poll the server's record
// until it is done, and count the seconds meanwhile. The provider gives no
// finer progress than queued / in progress, so the dialog shows "Generating…"
// with the time spent, never a made-up percentage.

import { useCallback, useEffect, useRef, useState } from 'react';
import { CLIP_DONE, CLIP_POLL_MS, createClip, readClip } from '../../../lib/videoGenerationApi';
import i18n from '../../../../lib/i18n';

const tr = (key, vars) => i18n.t(`video.generate.errors.${key}`, { ns: 'artifacts', ...vars });

/** What went wrong, in the person's words, from the create or poll error or a failed record. */
export function clipErrorMessage(error) {
  const code = error?.code || error?.detail?.code || error?.error?.code || '';
  switch (code) {
    case 'content_policy_violation': return tr('policy');
    case 'service_overloaded': return tr('overloaded');
    case 'zdr_required': return tr('zdr');
    case 'no_video_model': return tr('noModel');
    case 'rate_limited': return tr('rateLimited');
    default: break;
  }
  if (Number(error?.status) === 429) return tr('rateLimited');
  return error?.message || error?.error?.message || tr('failed');
}

const IDLE = { phase: 'idle', id: '', startedAt: 0, artifact: null, error: '' };

export function useClipGeneration() {
  const [state, setState] = useState(IDLE);
  const [now, setNow] = useState(0);
  const runRef = useRef(null);

  const stop = useCallback(() => {
    runRef.current?.abort();
    runRef.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  // The seconds spent, while it runs.
  const running = state.phase === 'starting' || state.phase === 'generating';
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);

  const start = useCallback(async (body) => {
    stop();
    const controller = new AbortController();
    runRef.current = controller;
    const startedAt = Date.now();
    setNow(startedAt);
    setState({ ...IDLE, phase: 'starting', startedAt });
    const live = () => runRef.current === controller && !controller.signal.aborted;
    try {
      let record = await createClip(body);
      if (!live()) return;
      setState((prev) => ({ ...prev, phase: 'generating', id: record.id }));
      while (!CLIP_DONE.has(record.status)) {
        await new Promise((resolve) => { setTimeout(resolve, CLIP_POLL_MS); });
        if (!live()) return;
        record = await readClip(record.id, { signal: controller.signal });
        if (!live()) return;
      }
      if (record.status === 'completed' && record.artifact) {
        setState((prev) => ({ ...prev, phase: 'done', artifact: record.artifact }));
      } else {
        setState((prev) => ({ ...prev, phase: 'failed', error: clipErrorMessage(record) }));
      }
    } catch (error) {
      if (!live() || error?.name === 'AbortError') return;
      setState((prev) => ({ ...prev, phase: 'failed', error: clipErrorMessage(error) }));
    } finally {
      if (runRef.current === controller) runRef.current = null;
    }
  }, [stop]);

  // Stops watching. The server finishes the clip on its own; it lands in the
  // project's artifacts like any other.
  const reset = useCallback(() => {
    stop();
    setState(IDLE);
  }, [stop]);

  const elapsed = running ? Math.max(0, Math.floor((now - state.startedAt) / 1000)) : 0;
  return { ...state, running, elapsed, start, reset };
}
