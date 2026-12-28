import { displayModelLabel } from './settingsTransform';

/* Which model answered a reply on a router such as Auto (ENG-5543).

   cowork-server sends one `response.served_models` event before
   `response.completed` and replays it with the turn's other saved events:

     model   the model the reply was sent to (e.g. `auto`)
     served  the model that wrote the reply
     also    other models that answered the turn's calls sent to `model`

   The server sends it only for a router, decided when the turn is saved, so a
   later catalog change can't hide a saved label. */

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

/** A backing id's own name, without a host's path (`accounts/fireworks/models/x` → `x`). */
function servedLabel(id: string, labels: Record<string, string>): string {
  return labels[id] || displayModelLabel(id.slice(id.lastIndexOf('/') + 1), labels);
}

/** Display names for a router reply's label, or null when there's nothing to show. */
export function servedModelNames(
  servedModels: ServedModels | null | undefined,
  { modelLabels }: { modelLabels?: Record<string, string> | null } = {},
): { router: string; served: string; also: string[] } | null {
  // A served id equal to the router's is an inference that still echoes it: no "Auto → Auto".
  if (!servedModels || servedModels.served === servedModels.model) return null;
  const labels = modelLabels || {};
  return {
    router: displayModelLabel(servedModels.model, labels),
    served: servedLabel(servedModels.served, labels),
    also: servedModels.also.map((id) => servedLabel(id, labels)),
  };
}
