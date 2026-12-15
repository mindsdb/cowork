/*
 * The project's coordinator's suggestion for a work item or a to-do
 * (WorkItemSuggestion): how the window reads it, and how a start's picks
 * take it. The suggestion names a kind of work, a model from the default
 * harness's menu and a depth, each only where it differs from the kind's
 * row. A depth shapes Start work's effort and Ultracode:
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
  CLAUDE_EFFORT_LEVELS, CODEX_EFFORT_LEVELS, CODEX_START_EFFORTS, MODEL_ID_PATTERN, SUGGESTION_DEPTHS, WORK_KINDS, type FactoryStartPick,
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
  };
}

/* Every effort a Start pick can name, lowest first. */
const EFFORT_ORDER: readonly string[] = CODEX_START_EFFORTS;
const rank = (effort: string) => EFFORT_ORDER.indexOf(effort);

/* The effort and Ultracode `depth` runs Start work at, from the levels the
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
   its model, or, where the window knows none for the model, the harness's
   own, as the sidecar maps them (`_levels` in cowork-server's
   cowork/factory/coordinator_suggestions.py): every Claude level for Claude
   Code, and every Codex level for a Codex tab and Anton. The engine's levels
   come from its own catalog on both sides, so its empty list stays. */
function depthLevels(pick: FactoryStartPick, levelsFor: (pick: FactoryStartPick) => readonly string[]): readonly string[] {
  const levels = levelsFor(pick);
  const harness = pick.harness ?? 'claude_code';
  if (levels.length > 0 || harness === 'codex_engine') return levels;
  return harness === 'claude_code' ? CLAUDE_EFFORT_LEVELS : CODEX_EFFORT_LEVELS;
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

/* Which of a start's picks still hold the suggestion, for their "Suggested"
   tags: the model while it is the suggested one, and the effort while it and
   Ultracode are what the depth gives the pick's model. A pick the suggestion
   left to the kind's row holds nothing. */
export interface SuggestionHolds {
  readonly model: boolean;
  readonly effort: boolean;
}

export function suggestionHolds(pick: FactoryStartPick, row: FactoryStartPick, suggestion: Pick<WorkItemSuggestion, 'model' | 'depth'>,
  levelsFor: (pick: FactoryStartPick) => readonly string[]): SuggestionHolds {
  const onMenu = (pick.harness ?? 'claude_code') === SUGGESTION_HARNESS;
  const depth = suggestion.depth ? depthEffort(suggestion.depth, depthLevels(pick, levelsFor), row) : null;
  return {
    model: suggestion.model !== null && onMenu && pick.model === suggestion.model,
    effort: depth !== null && pick.effort === depth.effort && pick.ultracode === depth.ultracode,
  };
}
