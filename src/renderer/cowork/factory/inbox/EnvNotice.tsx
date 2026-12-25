/*
 * "Cowork ignored a line in .env": the sidecar's security events for its
 * current start, read once per start from `GET /api/v1/security/events`.
 * The desktop app sets the server's security switches in its launch
 * environment, so a switch written into the Cowork home's `.env` is ignored,
 * and the server lists each such line for the start it covers.
 *
 * A 404 is a sidecar without that route, and any other failed read shows no
 * notice either: the notice never holds up the Inbox's groups.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from '../../../lib/i18n';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { readFactoryRoute } from '../factoryRead';

/* The route's path, relative to BASE. */
export const SECURITY_EVENTS_PATH = '/security/events';

/* One ignored `.env` line, as the route lists it. `value` is left out on
   purpose: the notice names the line, never what it held. */
export interface IgnoredEnvLine {
  file: string;
  name: string;
  at: string;
}

export function parseIgnoredLines(body: unknown): IgnoredEnvLine[] {
  if (typeof body !== 'object' || body === null || !Array.isArray((body as { events?: unknown }).events)) return [];
  return (body as { events: unknown[] }).events.flatMap(event => {
    if (typeof event !== 'object' || event === null) return [];
    const { kind, file, name, at } = event as Record<string, unknown>;
    if (kind !== 'env_line_ignored' || typeof file !== 'string' || typeof name !== 'string' || typeof at !== 'string') return [];
    return [{ file, name, at }];
  });
}

function lineKey(line: IgnoredEnvLine): string {
  return JSON.stringify([line.file, line.name, line.at]);
}

/* Dismissed lines, for this app run. A new start of the sidecar writes new
   times, so its lines show again. */
const dismissed = new Set<string>();
const listeners = new Set<() => void>();
let dismissedVersion = 0;
function dismiss(lines: IgnoredEnvLine[]) {
  lines.forEach(line => dismissed.add(lineKey(line)));
  dismissedVersion++;
  listeners.forEach(listener => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/* Test reset. */
export function resetDismissedEnvLines() {
  dismissed.clear();
  dismissedVersion++;
}

/**
 * The lines the current sidecar start ignored, read again each time the
 * sidecar comes back online, which is each new start.
 */
export function useIgnoredEnvLines(enabled: boolean, serverOnline: boolean): IgnoredEnvLine[] {
  const [lines, setLines] = useState<IgnoredEnvLine[]>([]);
  useSyncExternalStore(subscribe, () => dismissedVersion);
  useEffect(() => {
    if (!enabled || !serverOnline) return undefined;
    const controller = new AbortController();
    readFactoryRoute(SECURITY_EVENTS_PATH, controller.signal)
      .then(answer => {
        if (!controller.signal.aborted) setLines(answer.kind === 'body' ? parseIgnoredLines(answer.body) : []);
      })
      .catch(() => { if (!controller.signal.aborted) setLines([]); });
    return () => controller.abort();
  }, [enabled, serverOnline]);
  return lines.filter(line => !dismissed.has(lineKey(line)));
}

export function EnvNotice({ lines }: { lines: IgnoredEnvLine[] }) {
  const { t } = useTranslation('factoryInbox');
  const [why, setWhy] = useState(false);
  if (lines.length === 0) return null;
  return <Alert variant="warning" title={t('envNotice.title')}
    actions={<>
      <Button size="sm" variant="subtle" aria-expanded={why} onClick={() => setWhy(open => !open)}>{t('envNotice.why')}</Button>
      <Button size="sm" variant="subtle" onClick={() => dismiss(lines)}>{t('envNotice.dismiss')}</Button>
    </>}>
    <ul className="m-0 p-0 list-none grid gap-1">
      {lines.map(line => <li key={lineKey(line)} className="min-w-0 [overflow-wrap:anywhere]">
        {t('envNotice.line', { name: line.name, file: line.file })}
      </li>)}
    </ul>
    {why && <p className="mt-2 mb-0">{t('envNotice.whyText')}</p>}
  </Alert>;
}
