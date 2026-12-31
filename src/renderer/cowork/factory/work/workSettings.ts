import { useEffect, useState } from 'react';
import { FACTORY_WORK_SETTINGS_PATH, WORK_ITEM_MODES, type FactoryWorkSettings } from '../../../../shared/factory-contract';
import { authFetch, BASE } from '../../api';
import { MalformedBody, oneOf, record } from '../health/parseHelpers';
import { noteModeSetting } from '../start/useStartPrefill';

/*
 * "Suggest each agent's picks" and "Mode for new work items", from the
 * sidecar's user settings through the Factory route (cowork-server's
 * work_settings.py). Suggestions are on and new work items start in Manual
 * until the user changes them. A PUT carries both settings.
 */
/* Read at request time, as the other Factory requests do. */
const url = () => new URL(FACTORY_WORK_SETTINGS_PATH, new URL(BASE, window.location.href)).href;

/* The settings in a GET's or a PUT's answer. Any other body throws MalformedBody. */
export function parseWorkSettings(body: unknown): FactoryWorkSettings {
  const row = record(body);
  if (typeof row.suggest_picks !== 'boolean') throw new MalformedBody();
  return { suggest_picks: row.suggest_picks, new_work_item_mode: oneOf(WORK_ITEM_MODES, row.new_work_item_mode) };
}

/* absent: a sidecar that predates the route answered 404. */
export type WorkSettingsRead =
  | { readonly kind: 'settings'; readonly settings: FactoryWorkSettings }
  | { readonly kind: 'absent' };

/* Throws on any answer but the settings or a 404. */
export async function readWorkSettings(signal?: AbortSignal): Promise<WorkSettingsRead> {
  const response = await authFetch(url(), { signal });
  if (response.status === 404) return { kind: 'absent' };
  if (!response.ok) throw new Error(String(response.status));
  return { kind: 'settings', settings: parseWorkSettings(await response.json()) };
}

/* The stored settings, or null when the save failed. The window's proof rides
   on the request, as on every Factory write from the main window
   (server-token-listener.ts in desktop main adds it). Once the PUT ends,
   every open Start box reads its opening again, since a save that failed may
   have stored its settings. */
export async function saveWorkSettings(settings: FactoryWorkSettings): Promise<FactoryWorkSettings | null> {
  try {
    const response = await authFetch(url(), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
    return response.ok ? parseWorkSettings(await response.json()) : null;
  } catch {
    return null;
  } finally {
    noteModeSetting();
  }
}

/* loading: the first read runs. absent: the sidecar predates the route.
   failed: the read failed, and `retry` reads again. */
export type WorkSettingsState =
  | { readonly status: 'loading' }
  | { readonly status: 'absent' }
  | { readonly status: 'failed' }
  | { readonly status: 'ready'; readonly settings: FactoryWorkSettings };

export function useWorkSettings(): { state: WorkSettingsState; retry: () => void } {
  const [revision, setRevision] = useState(0);
  const [read, setRead] = useState<{ revision: number; state: WorkSettingsState } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    readWorkSettings(controller.signal)
      .then(answer => {
        if (!controller.signal.aborted) {
          setRead({ revision, state: answer.kind === 'absent' ? { status: 'absent' } : { status: 'ready', settings: answer.settings } });
        }
      })
      .catch(() => { if (!controller.signal.aborted) setRead({ revision, state: { status: 'failed' } }); });
    return () => controller.abort();
  }, [revision]);
  return {
    state: read?.revision === revision ? read.state : { status: 'loading' },
    retry: () => setRevision(value => value + 1),
  };
}
