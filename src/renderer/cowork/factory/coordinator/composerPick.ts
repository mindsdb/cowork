/*
 * The picks the coordinator's start card shows before a start. They open on
 * the sidecar's opening for the card's harness and project: the user's saved
 * default, else the pick the sidecar recommends for the harness. Once the
 * user sets the model, the effort or Ultracode, the card shows what they set,
 * and keeps it for its store and project while the window stays open, as the
 * Start box keeps its draft.
 */
import type { FactoryStartPick } from '../../../../shared/factory-contract';
import type { CodexBundledModel } from '../../../../shared/factory-cli';
import { samePick, validPick, type ResolvedStartPrefill } from '../start/firstStart';
import { DEFAULT_START_PICK, keepClaudeAlias, offeredPick, resolveClaudeAlias, type StartCatalog } from '../start/StartPicks';

export interface ComposerPick {
  /* The harness and Claude path the card starts on, with the model, effort
     and Ultracode the user set while `own`, and none of them otherwise. */
  readonly pick: FactoryStartPick;
  /* The user set the model, the effort or Ultracode, so the card shows
     `pick` and reads no opening. */
  readonly own: boolean;
}

/* A card on Claude · your sign-in whose picks the user hasn't set. */
export const UNTOUCHED_COMPOSER_PICK: ComposerPick = { pick: DEFAULT_START_PICK, own: false };

function storageKey(storeKey: string, projectId: string): string {
  return 'factory.coordinatorPicks.' + JSON.stringify([storeKey, projectId]);
}

/* `pick` with its harness and Claude path alone. */
function pathOf(pick: FactoryStartPick): FactoryStartPick {
  return { ...DEFAULT_START_PICK, ...(pick.harness && { harness: pick.harness }), ...(pick.launch_mode != null && { launch_mode: pick.launch_mode }) };
}

/* What the card kept for `storeKey` and `projectId`, or the untouched card. */
export function readComposerPick(storeKey: string, projectId: string): ComposerPick {
  let stored: Partial<ComposerPick> | null = null;
  try {
    stored = JSON.parse(sessionStorage.getItem(storageKey(storeKey, projectId)) || 'null');
  } catch { /* Storage is optional in a restricted renderer. */ }
  if (!stored || typeof stored.own !== 'boolean' || !validPick(stored.pick)) return UNTOUCHED_COMPOSER_PICK;
  return { pick: stored.own ? stored.pick : pathOf(stored.pick), own: stored.own };
}

export function storeComposerPick(storeKey: string, projectId: string, kept: ComposerPick): void {
  try {
    const key = storageKey(storeKey, projectId);
    if (!kept.own && samePick(kept.pick, DEFAULT_START_PICK)) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(kept));
  } catch { /* The card then keeps its picks until it closes. */ }
}

/* The pick the card shows. An untouched card shows the opening the sidecar
   answered for its harness, on the card's own Claude path, and the harness's
   own default until that answer comes, when the read fails, and when the
   answer is for a harness the card has left. A recommended model that the
   path's menu doesn't list shows as the harness's own default (offeredPick). */
export function shownComposerPick(kept: ComposerPick, opening: ResolvedStartPrefill | null, catalog: StartCatalog,
  codexModels: readonly CodexBundledModel[] | null): FactoryStartPick {
  if (kept.own) return resolveClaudeAlias(kept.pick, catalog);
  if (!opening || opening.prefill.harness !== (kept.pick.harness ?? 'claude_code')) return kept.pick;
  const { model, effort, ultracode } = opening.prefill;
  const opened = { ...kept.pick, model: opening.model_alias ?? model, effort, ultracode };
  return opening.prefill_source === 'recommended' ? offeredPick(opened, catalog, codexModels) : resolveClaudeAlias(opened, catalog);
}

/* What the card keeps after the menus changed the pick it shows, `shown`, to
   `next`. A change of model, effort or Ultracode is the user's own from then
   on. A change of harness keeps the user's model where the harness menu kept
   it for the new harness; an untouched card, and one whose model the new
   harness doesn't offer, opens on the new harness's opening. A change of
   Claude path keeps the card as it is. */
export function changedComposerPick(kept: ComposerPick, shown: FactoryStartPick, next: FactoryStartPick,
  opening?: ResolvedStartPrefill | null): ComposerPick {
  const path = pathOf(next);
  if ((next.harness ?? 'claude_code') !== (shown.harness ?? 'claude_code')) {
    return kept.own && !samePick(next, path) ? { pick: next, own: true } : { pick: path, own: false };
  }
  const initial = opening?.model_alias ? { ...opening.prefill, model: opening.model_alias } : opening?.prefill;
  const pick = keepClaudeAlias(kept.own ? kept.pick : initial, shown, next);
  const samePath = (next.launch_mode ?? 'own_login') === (shown.launch_mode ?? 'own_login');
  const picksChanged = next.model !== shown.model || next.effort !== shown.effort || next.ultracode !== shown.ultracode;
  const own = kept.own || (samePath && picksChanged);
  return { pick: own ? pick : path, own };
}
