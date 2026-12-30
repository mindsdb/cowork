/*
 * The project's coordinator's suggestion for a work item or a to-do
 * (WorkItemSuggestion): how the window reads it, and how a start's picks
 * take it. The suggestion names a kind of work, a model from the default
 * harness's menu and a depth, each only where it differs from the kind's
 * row. A depth shapes Plan's effort and Ultracode:
 *
 * - Lean, the default, is the lowest level the model takes from `low` up,
 *   with Ultracode off.
 * - Thorough is the kind's row's effort, or the highest level the model takes
 *   below it, with the row's Ultracode.
 *
 * With no depth, the row's effort maps onto the pick's model as Thorough
 * maps it, so a suggested model that can't take the row's effort runs at the
 * nearest level below it, never at its own default.
 *
 * The sidecar records the start's `recommended` with the same mapping, so a
 * start on the picks the box opened on reads as the suggestion taken.
 */
import {
  CODEX_EFFORT_LEVELS, CODEX_START_EFFORTS, MODEL_ID_PATTERN, REPOSITORIES_FROM, SUGGESTION_DEPTHS, WORK_KINDS, harnessOffers, type FactoryStartPick,
  type StartHarness, type SuggestionDepth, type WorkItemSuggestion,
} from '../../../../shared/factory-contract';
import { MalformedBody, oneOf, record, text } from '../health/parseHelpers';

/* The harness whose model menu the suggestion's model comes from: the first
   the Start box launches. On this build that is Claude Code
   (FACTORY_MODEL_MENU_PATH carries its menu). */
export const SUGGESTION_HARNESS: StartHarness = 'claude_code';

/* The suggestion a work item or a to-do carries, null for none. Any other
   value throws MalformedBody, as the rest of the snapshot's work item does. */
export function parseSuggestion(value: unknown): WorkItemSuggestion | null {
  if (value === undefined || value === null) return null;
  const row = record(value);
  const model = row.model ?? null;
  if (model !== null && (typeof model !== 'string' || !MODEL_ID_PATTERN.test(model))) throw new MalformedBody();
  if (typeof row.reason !== 'string' || Number.isNaN(Date.parse(text(row.stored_at)))) throw new MalformedBody();
  return {
    work_kind: row.work_kind == null ? null : oneOf(WORK_KINDS, row.work_kind),
    model,
    depth: row.depth == null ? null : oneOf(SUGGESTION_DEPTHS, row.depth),
    reason: row.reason,
    coordinator_name: text(row.coordinator_name),
    stored_at: row.stored_at as string,
    repositories: row.repositories == null ? null : textList(row.repositories),
    repositories_from: row.repositories_from == null ? null : oneOf(REPOSITORIES_FROM, row.repositories_from),
    notes: row.notes == null ? null : text(row.notes),
  };
}

function textList(value: unknown): string[] {
  if (!Array.isArray(value)) throw new MalformedBody();
  return value.map(entry => text(entry));
}

/* Every effort a Start pick can name, lowest first. */
const EFFORT_ORDER: readonly string[] = CODEX_START_EFFORTS;
const rank = (effort: string) => EFFORT_ORDER.indexOf(effort);

/* The effort and Ultracode `depth` runs Plan at, from the levels the
   pick's model takes and the kind's row. A model that takes no level from
   `low` up runs on its default effort. */
export function depthEffort(depth: SuggestionDepth, levels: readonly string[], row: Pick<FactoryStartPick, 'effort' | 'ultracode'>):
  Pick<FactoryStartPick, 'effort' | 'ultracode'> {
  const ordered = levels.filter(level => rank(level) >= 0).sort((a, b) => rank(a) - rank(b));
  if (depth === 'lean') return { effort: ordered.find(level => rank(level) >= rank('low')) ?? null, ultracode: false };
  if (row.effort === null || levels.includes(row.effort)) return { effort: row.effort, ultracode: row.ultracode };
  const below = ordered.filter(level => rank(level) < rank(row.effort!));
  return { effort: below.at(-1) ?? null, ultracode: row.ultracode };
}

/* The levels a depth maps onto for `pick`: the ones the effort menu offers
   its model, or, for a Codex tab or Anton whose model the window doesn't
   know, every Codex level. A Claude or engine model the window lists with no
   levels gives none, so a depth leaves it on its default effort, as the
   sidecar records it (`model_levels` in cowork-server's
   cowork/factory/model_menu.py). */
function depthLevels(pick: FactoryStartPick, levelsFor: (pick: FactoryStartPick) => readonly string[]): readonly string[] {
  const levels = levelsFor(pick);
  const harness = pick.harness ?? 'claude_code';
  return levels.length > 0 || harness === 'codex_engine' || harness === 'claude_code' ? levels : CODEX_EFFORT_LEVELS;
}

/* The picks a start opens on: the kind's row with the suggested model and
   the depth's effort and Ultracode in their places, or with no depth the
   row's effort as Thorough maps it onto the pick's model. The model applies
   only on the harness whose menu it came from. `levelsFor` answers the
   levels the effort menu offers for a pick (depthLevels). */
export function suggestedPick(row: FactoryStartPick, suggestion: Pick<WorkItemSuggestion, 'model' | 'depth'>,
  levelsFor: (pick: FactoryStartPick) => readonly string[]): FactoryStartPick {
  const onMenu = (row.harness ?? 'claude_code') === SUGGESTION_HARNESS;
  const pick = suggestion.model !== null && onMenu ? { ...row, model: suggestion.model } : row;
  return { ...pick, ...depthEffort(suggestion.depth ?? 'thorough', depthLevels(pick, levelsFor), row) };
}

/* The picks the user set on a start: the model, and the effort with
   Ultracode. */
export interface OwnPicks {
  readonly model?: boolean;
  readonly effort?: boolean;
}

/* The user's own picks once the box or the card goes from `shown` to `next`.
   Each menu sets one pick, so an effort that moves with a new model is the
   one that model takes, not the user's, and a later suggestion still fills
   it. */
export function changedPicks(shown: FactoryStartPick, next: FactoryStartPick, before: OwnPicks | undefined): OwnPicks {
  if (next.model !== shown.model) return { ...before, model: true };
  return next.effort !== shown.effort || next.ultracode !== shown.ultracode ? { ...before, effort: true } : { ...before };
}

/* The user's own picks after a change of harness: the model the new harness
   offers too, with its effort. With no model kept, the start opens on that
   harness's own picks. */
export function switchedPicks(next: FactoryStartPick): OwnPicks | undefined {
  return next.model ? { model: true, effort: true } : undefined;
}

/* The user's own picks that may hold on `row`'s harness: each one on the
   harness the user picked it on, and on another only an effort that harness
   offers. Whether the start's model takes that effort, and its Ultracode, is
   keptEffort's call. `picked` holds the user's picks, which `own` names. The
   sidecar keeps the same ones when a Draft's kind changes (`_proposal_on_row`
   in cowork-server's cowork/factory/first_start.py). */
export function heldPicks(row: FactoryStartPick, own: OwnPicks | undefined, picked: FactoryStartPick): OwnPicks | undefined {
  const harness = row.harness ?? 'claude_code';
  if ((picked.harness ?? 'claude_code') === harness) return own;
  return own?.effort && harnessOffers({ harness, effort: picked.effort }) ? { effort: true } : undefined;
}

/* What `pick`'s model keeps of the effort the user picked: the level where
   the model takes it, and with it Ultracode, only on Claude Code and a model
   that takes Xhigh, as the start launches it (supportedStartPick). Off Claude
   Code the level moves without Ultracode. The sidecar keeps the same when a
   Draft's kind changes (`_proposal_on_row`). */
export interface KeptEffort {
  readonly level: boolean;
  readonly ultracode: boolean;
}

export function keptEffort(pick: FactoryStartPick, picked: Pick<FactoryStartPick, 'effort' | 'ultracode'>,
  levelsFor: (pick: FactoryStartPick) => readonly string[]): KeptEffort {
  const levels = depthLevels({ ...pick, effort: picked.effort }, levelsFor);
  const level = picked.effort === null || levels.includes(picked.effort);
  return { level, ultracode: level && picked.ultracode && (pick.harness ?? 'claude_code') === 'claude_code' && levels.includes('xhigh') };
}

/* The user's own picks that `shown`, the pick a start shows, holds: those
   that hold on its harness, with the effort only where its model keeps the
   user's level. The Start box sends these as `own_picks`, and no
   "Suggested" tag goes on them. */
export function shownOwnPicks(shown: FactoryStartPick, own: OwnPicks | undefined, picked: FactoryStartPick,
  levelsFor: (pick: FactoryStartPick) => readonly string[]): OwnPicks | undefined {
  const held = heldPicks(shown, own, picked);
  if (!held?.effort || keptEffort(shown, picked, levelsFor).level) return held;
  return held.model ? { model: true } : undefined;
}

/* The picks a start shows on the row's harness: the kind's row, the user's
   own model, the suggestion over the rest with its depth mapped on the model
   the start shows, then the user's own effort where that model keeps it
   (keptEffort). A suggested model that would keep less of that effort than
   the row's model gives way to the row's. `picked` holds the user's picks,
   which `own` names. */
export function layeredPick(row: FactoryStartPick, suggestion: Pick<WorkItemSuggestion, 'model' | 'depth'> | null, own: OwnPicks | undefined,
  picked: FactoryStartPick | undefined, levelsFor: (pick: FactoryStartPick) => readonly string[]): FactoryStartPick {
  const ownModel = own?.model === true && picked !== undefined;
  const base = ownModel ? { ...row, model: picked.model } : row;
  const ownEffort = own?.effort === true ? picked : undefined;
  const keeps = (model: string | null) => ownEffort && keptEffort({ ...base, model }, ownEffort, levelsFor);
  const onRow = keeps(base.model);
  const onSuggested = suggestion?.model != null ? keeps(suggestion.model) : undefined;
  const dropsEffort = onRow !== undefined && onSuggested !== undefined
    && ((onRow.level && !onSuggested.level) || (onRow.ultracode && !onSuggested.ultracode));
  const suggested = suggestion ? suggestedPick(base, ownModel || dropsEffort ? { ...suggestion, model: null } : suggestion, levelsFor) : base;
  const kept = ownEffort && keptEffort(suggested, ownEffort, levelsFor);
  return ownEffort && kept?.level ? { ...suggested, effort: ownEffort.effort, ultracode: kept.ultracode } : suggested;
}

/* Which of a start's picks still hold the suggestion, for their "Suggested"
   tags: the model while it is the suggested one, and the effort while it and
   Ultracode are what the depth gives the pick's model. A pick the suggestion
   left to the kind's row, or one that equals the row's, holds nothing. */
export interface SuggestionHolds {
  readonly model: boolean;
  readonly effort: boolean;
}

export function suggestionHolds(pick: FactoryStartPick, row: FactoryStartPick, suggestion: Pick<WorkItemSuggestion, 'model' | 'depth'>,
  levelsFor: (pick: FactoryStartPick) => readonly string[]): SuggestionHolds {
  const onMenu = (pick.harness ?? 'claude_code') === SUGGESTION_HARNESS;
  const depth = suggestion.depth ? depthEffort(suggestion.depth, depthLevels(pick, levelsFor), row) : null;
  return {
    model: suggestion.model !== null && onMenu && pick.model === suggestion.model && suggestion.model !== row.model,
    effort: depth !== null && pick.effort === depth.effort && pick.ultracode === depth.ultracode
      && (depth.effort !== row.effort || depth.ultracode !== row.ultracode),
  };
}
