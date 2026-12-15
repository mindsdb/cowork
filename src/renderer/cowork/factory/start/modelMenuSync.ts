/*
 * Tells the sidecar which models the default harness's model menu lists,
 * and the effort levels the Start box offers for each, since the
 * coordinator's `work_item_suggest` takes only a model from that menu and
 * the sidecar keeps no catalog of its own: it maps a suggestion's depth with
 * the model's levels, as the window does (coordinatorSuggestion.ts). The
 * menu is the Start box's Claude Code menu (claudeMenuModelIds), the first
 * harness the Start box launches on this build, and each model's levels are
 * the ones its effort menu offers (startEffortLevels), empty where the
 * window doesn't know them. The window sends it whenever the catalog loads
 * or changes, and again each time the event stream opens, since the stream
 * may open on a sidecar that restarted.
 */
import { useEffect } from 'react';
import { FACTORY_MODEL_MENU_PATH, type FactoryModelMenu } from '../../../../shared/factory-contract';
import { diagnostic } from '../../../../shared/diagnostics';
import { factoryLaunch } from '../../../platform/host';
import { authFetch } from '../../api';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { factoryRouteUrl } from '../factoryRead';
import { SUGGESTION_HARNESS } from './coordinatorSuggestion';
import { claudeMenuModelIds, startEffortLevels, type StartCatalog } from './StartPicks';

const LOGGER = 'renderer.factory';

/* The body the menu's PUT carries: each model with the levels the Start
   box's effort menu offers for it on the default harness. */
export function modelMenu(models: readonly ModelPickerSource[], meta: StartCatalog['modelMeta']): FactoryModelMenu {
  return {
    harness: SUGGESTION_HARNESS,
    models: claudeMenuModelIds(models, meta).map(id => ({
      id, efforts: [...startEffortLevels({ harness: SUGGESTION_HARNESS, model: id, effort: null, ultracode: false }, meta)],
    })),
  };
}

/* True when the sidecar stored the menu (204). A refusal or a failed send is
   logged, and the next catalog change or stream open sends it again. */
export async function putModelMenu(menu: FactoryModelMenu): Promise<boolean> {
  try {
    const response = await authFetch(factoryRouteUrl(FACTORY_MODEL_MENU_PATH).href, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(menu),
    });
    if (response.ok) return true;
    diagnostic(LOGGER, 'WARNING', 'factory_model_menu_refused', { status: response.status });
  } catch {
    diagnostic(LOGGER, 'WARNING', 'factory_model_menu_unsent');
  }
  return false;
}

/* Sends the menu while Factory is on and the shell runs Claude Code tabs:
   once for each list of models and levels, and again at each stream open
   (`streamOpens`). */
export function useModelMenuSync({ enabled, models, modelMeta, streamOpens }: StartCatalog & {
  enabled: boolean;
  streamOpens: number | undefined;
}): void {
  const body = enabled && factoryLaunch.supportsHostedClaude() ? JSON.stringify(modelMenu(models ?? [], modelMeta)) : null;
  useEffect(() => {
    if (body === null) return;
    void putModelMenu(JSON.parse(body) as FactoryModelMenu);
  }, [body, streamOpens]);
}
