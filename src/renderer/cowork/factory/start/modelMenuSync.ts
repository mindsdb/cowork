/*
 * Send the sidecar the versioned models Claude Code can run on MindsHub
 * and the effort levels the Start box offers for each. The sidecar uses
 * this catalog for suggestions and to resolve aliases on MindsHub, even
 * when the window currently shows the user's own Claude sign-in. Send
 * again at each stream open in case the sidecar restarted.
 */
import { useEffect, useMemo } from 'react';
import { FACTORY_MODEL_MENU_PATH, type FactoryModelMenu } from '../../../../shared/factory-contract';
import { diagnostic } from '../../../../shared/diagnostics';
import { factoryLaunch } from '../../../platform/host';
import { authFetch } from '../../api';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { factoryRouteUrl } from '../factoryRead';
import { SUGGESTION_HARNESS } from './coordinatorSuggestion';
import { claudeCodeModels, startEffortLevels, type StartCatalog } from './StartPicks';

const LOGGER = 'renderer.factory';

/* The body the menu's PUT carries: each model with the levels the Start
   box's effort menu offers for it on the default harness. */
export function modelMenu(models: readonly ModelPickerSource[], meta: StartCatalog['modelMeta']): FactoryModelMenu {
  return {
    harness: SUGGESTION_HARNESS,
    models: [...claudeCodeModels(models, meta).keys()].map(id => ({
      id, efforts: [...startEffortLevels({ harness: SUGGESTION_HARNESS, launch_mode: 'mindshub', model: id, effort: null, ultracode: false }, meta)],
    })),
  };
}

/* How long a PUT waits for the sidecar's answer before it gives up, so a
   PUT the sidecar never answers doesn't hold every later menu. */
export const MODEL_MENU_PUT_TIMEOUT_MS = 30_000;

/* The waits before each new try of a menu the sidecar didn't store. After
   them, the next catalog change or stream open sends it again. */
const RETRY_MS = [5_000, 30_000];

/* True when the sidecar stored the menu (204). A refusal, a failed send or
   one with no answer in time is logged. */
export async function putModelMenu(menu: FactoryModelMenu): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_MENU_PUT_TIMEOUT_MS);
  try {
    const response = await authFetch(factoryRouteUrl(FACTORY_MODEL_MENU_PATH).href, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(menu), signal: controller.signal,
    });
    if (response.ok) return true;
    diagnostic(LOGGER, 'WARNING', 'factory_model_menu_refused', { status: response.status });
  } catch {
    diagnostic(LOGGER, 'WARNING', 'factory_model_menu_unsent');
  } finally {
    clearTimeout(timer);
  }
  return false;
}

/* The window's PUTs, one after another: the sidecar keeps the menu it
   stores last, so each PUT goes only once the one before it answered, and a
   later menu always wins over an earlier one. putModelMenu never throws. */
let sending: Promise<unknown> = Promise.resolve();

/* A mounted Start or Settings pane may have read its picks before the
   sidecar had a menu, or while it held an older release of a family. */
const readers = new Set<() => void>();

export function subscribeStoredModelMenu(reader: () => void) {
  readers.add(reader);
  return () => { readers.delete(reader); };
}

/* Sends the menu while Factory is on and the shell runs Claude Code tabs:
   once for each list of models and levels, and again at each stream open
   (`streamOpens`). */
export function useModelMenuSync({ enabled, models, modelMeta, streamOpens }: StartCatalog & {
  enabled: boolean;
  streamOpens: number | undefined;
}): void {
  const on = enabled && factoryLaunch.supportsHostedClaude();
  const body = useMemo(() => on ? JSON.stringify(modelMenu(models ?? [], modelMeta)) : null, [on, models, modelMeta]);
  useEffect(() => {
    if (body === null) return;
    const menu = JSON.parse(body) as FactoryModelMenu;
    /* A newer menu ends the older one's tries. */
    let newest = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    function send(tries: number) {
      sending = sending.then(async () => {
        if (await putModelMenu(menu)) {
          if (newest) {
            for (const reader of [...readers]) reader();
          }
          return;
        }
        if (!newest || tries >= RETRY_MS.length) return;
        retry = setTimeout(() => send(tries + 1), RETRY_MS[tries]);
      });
    }
    send(0);
    return () => {
      newest = false;
      clearTimeout(retry);
    };
  }, [body, streamOpens]);
}
