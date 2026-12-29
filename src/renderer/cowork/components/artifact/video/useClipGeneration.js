// One generated clip at a time (ENG-6075): start it, poll the server's job
// until it is done, and count the seconds meanwhile. The provider gives no
// finer progress than queued / in progress, so the dialog shows "Generating…"
// with the time spent, never a made-up percentage.

import { useCallback, useEffect, useRef, useState } from 'react';
import { CLIP_DONE, CLIP_POLL_MS, createClip, readClip } from '../../../lib/videoGenerationApi';
import i18n from '../../../../lib/i18n';

const tr = (key, vars) => i18n.t(`video.generate.errors.${key}`, { ns: 'artifacts', ...vars });

/** What went wrong, in the person's words, from an error or a failed job. */
export function clipErrorMessage(error) {
  const detail = error?.detail && typeof error.detail === 'object' ? error.detail : null;
  const code = error?.code || detail?.code || error?.error?.code || '';
  switch (code) {
    case 'content_policy_violation': return tr('policy');
    case 'service_overloaded': return tr('overloaded');
    case 'zdr_restricted': return tr('zdr');
    case 'zdr_unknown': return tr('zdrUnknown');
    case 'no_video_model': return tr('noModel');
    case 'video_disabled': return tr('disabled');
    case 'not_on_mindshub': return tr('notOnMindsHub');
    case 'rate_limited': return tr('rateLimited');
    default: break;
  }
  const status = Number(error?.status);
  if (status === 429) return tr('rateLimited');
  // A frame or a range, asked of a server that can't cut one.
  if (status === 501) return tr('cutOnDesktop');
  return detail?.message || error?.message || error?.error?.message || tr('failed');
}

const IDLE = { phase: 'idle', id: '', startedAt: 0, error: '' };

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
      let job = await createClip(body);
      if (!live()) return;
      setState((prev) => ({ ...prev, phase: 'generating', id: job.id }));
      while (!CLIP_DONE.has(job.status)) {
        await new Promise((resolve) => { setTimeout(resolve, CLIP_POLL_MS); });
        if (!live()) return;
        job = await readClip(job.id, { signal: controller.signal });
        if (!live()) return;
      }
      if (job.status === 'completed') setState((prev) => ({ ...prev, phase: 'done', id: job.id }));
      else setState((prev) => ({ ...prev, phase: 'failed', error: clipErrorMessage(job) }));
    } catch (error) {
      if (!live() || error?.name === 'AbortError') return;
      setState((prev) => ({ ...prev, phase: 'failed', error: clipErrorMessage(error) }));
    } finally {
      if (runRef.current === controller) runRef.current = null;
    }
  }, [stop]);

  // Stops watching. Inference finishes the clip on its own; it isn't kept
  // unless the person keeps it.
  const reset = useCallback(() => {
    stop();
    setState(IDLE);
  }, [stop]);

  const elapsed = running ? Math.max(0, Math.floor((now - state.startedAt) / 1000)) : 0;
  return { ...state, running, elapsed, start, reset };
}
