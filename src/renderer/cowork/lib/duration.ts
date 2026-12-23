import { useEffect, useState } from 'react';
import i18n from '../../lib/i18n';

/** "19s", "4m 36s" or "1h 5m"; null when there is nothing to say. */
export function formatDuration(ms: number | null | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return i18n.t('duration.seconds', { ns: 'chat', seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return i18n.t('duration.minutesSeconds', { ns: 'chat', minutes, seconds: seconds % 60 });
  return i18n.t('duration.hoursMinutes', { ns: 'chat', hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/** The same, but exact under a minute: "740ms" or "12.3s". */
export function formatExactDuration(ms: number | null | undefined): string | null {
  if (ms == null || !(ms >= 0 && ms < 60_000)) return formatDuration(ms);
  if (ms < 1000) return i18n.t('duration.milliseconds', { ns: 'chat', ms: Math.round(ms) });
  return i18n.t('duration.seconds', { ns: 'chat', seconds: (Math.floor(ms / 100) / 10).toFixed(1) });
}

/** Milliseconds since `startedAt`, ticking once a second; 0 with no start. */
export function useElapsed(startedAt: number | null | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!startedAt) return undefined;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [startedAt]);
  return startedAt ? Math.max(0, now - startedAt) : 0;
}
