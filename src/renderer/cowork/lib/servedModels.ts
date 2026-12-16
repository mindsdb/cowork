import { isRouterModel, type RouterModelMeta } from './modelCatalog';
import { displayModelLabel } from './settingsTransform';

/* Which model answered a reply on a router such as Auto (ENG-5543).

   cowork-server sends one `response.served_models` event before
   `response.completed` and replays it with the turn's other saved events:

     model   the model the reply was sent to (e.g. `auto`)
     served  the model that wrote the reply
     also    other models that answered the turn's calls sent to `model` */

export type ServedModels = { model: string; served: string; also: string[] };

/** `{ model, served, also }` off the event, or null when it doesn't read as one. */
export function parseServedModels(event: unknown): ServedModels | null {
  const { model, served, also } = (event || {}) as Record<string, unknown>;
  if (typeof model !== 'string' || !model || typeof served !== 'string' || !served) return null;
  const others = Array.isArray(also)
    ? also.filter((id): id is string => typeof id === 'string' && !!id && id !== served)
    : [];
  return { model, served, also: [...new Set(others)] };
}

/** Display names for a router reply's label, or null when the reply didn't run on a router. */
export function servedModelNames(
  servedModels: ServedModels | null | undefined,
  { routerMeta, modelLabels }: { routerMeta?: RouterModelMeta | null; modelLabels?: Record<string, string> | null } = {},
): { router: string; served: string; also: string[] } | null {
  if (!servedModels || !isRouterModel(servedModels.model, routerMeta || {})) return null;
  const labels = modelLabels || {};
  return {
    router: displayModelLabel(servedModels.model, labels),
    served: displayModelLabel(servedModels.served, labels),
    also: servedModels.also.map((id) => displayModelLabel(id, labels)),
  };
}
