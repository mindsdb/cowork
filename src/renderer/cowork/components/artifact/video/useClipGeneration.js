// One generated clip at a time (ENG-6075): start it, poll the server's job
// until it is done, and count the seconds meanwhile. The provider gives no
// finer progress than queued / in progress, so the dialog shows "Generating…"
// with the time spent, never a made-up percentage.
//
// A create that fails at a gateway or times out may have started the job
// anyway (`mayHaveStarted`). Then the dialog says it may still be generating
// and reads the person's recent clips a few times: a job made since the
// request is watched as if the create had answered; only when none shows up
// is the person offered to send it again.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CLIP_DONE, CLIP_POLL_MS, clipMayHaveStarted, createClip, listClips, readClip,
} from '../../../lib/videoGenerationApi';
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
    case 'project_required': return tr('projectRequired');
    case 'references_too_large': return tr('referencesTooLarge');
    case 'reference_needs_conform': return tr('needsConform');
    case 'reference_too_long': return tr('referenceTooLong');
    case 'reference_too_short': return tr('referenceTooShort');
    default: break;
  }
  const status = Number(error?.status);
  if (status === 429) return tr('rateLimited');
  // A frame or a range, asked of a server that can't cut one.
  if (status === 501) return tr('cutOnDesktop');
  return detail?.message || error?.message || error?.error?.message || tr('failed');
}

const IDLE = { phase: 'idle', id: '', startedAt: 0, error: '', unsure: false };
// How many times the recent clips are read after a create that may have started.
const STARTED_CHECKS = 3;
// Inference's clock and this one's may differ by this much.
const CLOCK_SLACK_SECONDS = 120;

/** A job the person started since `startedAt` (ms), from the recent clips, newest first. */
async function findStartedClip(startedAt, { signal, live }) {
  for (let check = 0; check < STARTED_CHECKS; check += 1) {
    if (check) await new Promise((resolve) => { setTimeout(resolve, CLIP_POLL_MS); });
    if (!live()) return null;
    try {
      const page = await listClips({ limit: 5, order: 'desc', signal });
      const since = startedAt / 1000 - CLOCK_SLACK_SECONDS;
      const found = (page?.data || []).find((job) => job?.id && Number(job.created_at) >= since);
      if (found) return found;
    } catch (error) {
      if (error?.name === 'AbortError') return null;
    }
  }
  return null;
}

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
      let job;
      try {
        job = await createClip(body);
      } catch (error) {
        if (!live() || !clipMayHaveStarted(error)) throw error;
        setState((prev) => ({ ...prev, phase: 'generating', unsure: true }));
        job = await findStartedClip(startedAt, { signal: controller.signal, live });
        if (!live()) return;
        if (!job) {
          setState((prev) => ({ ...prev, phase: 'failed', unsure: false, error: tr('notFoundAfterStart') }));
          return;
        }
      }
      if (!live()) return;
      setState((prev) => ({ ...prev, phase: 'generating', unsure: false, id: job.id }));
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
