import { describe, expect, it } from 'vitest';
import type { FactoryStartPick } from '../../../../shared/factory-contract';
import { MalformedBody } from '../health/parseHelpers';
import { depthEffort, parseSuggestion, suggestedPick, suggestionHolds } from './coordinatorSuggestion';

const ALL = ['low', 'medium', 'high', 'xhigh', 'max'];
/* The shipped Small fix row: Sonnet 5.5 at Medium, and Debug's: Opus 5.5 at Xhigh with Ultracode. */
const SMALL_FIX: FactoryStartPick = { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-sonnet-5-5', effort: 'medium', ultracode: false };
const DEBUG: FactoryStartPick = { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true };
const levels = (pick: FactoryStartPick) => (pick.model === 'claude-haiku-5' ? ['medium', 'high'] : ALL);

describe('depthEffort', () => {
  it.each([
    ['Lean on a model that takes low', 'lean', ALL, SMALL_FIX, { effort: 'low', ultracode: false }],
    ['Lean on a model whose lowest level is medium', 'lean', ['high', 'medium'], SMALL_FIX, { effort: 'medium', ultracode: false }],
    ['Lean on a model that takes none from low up', 'lean', ['none', 'minimal'], SMALL_FIX, { effort: null, ultracode: false }],
    ['Lean with Ultracode on the row', 'lean', ALL, DEBUG, { effort: 'low', ultracode: false }],
    ['Thorough on a model that takes the row’s effort', 'thorough', ALL, DEBUG, { effort: 'xhigh', ultracode: true }],
    ['Thorough on a model that takes less than the row', 'thorough', ['low', 'medium', 'high'], DEBUG, { effort: 'high', ultracode: true }],
    ['Thorough on a row of the model’s default effort', 'thorough', ALL, { ...SMALL_FIX, effort: null }, { effort: null, ultracode: false }],
  ] as const)('maps %s', (_label, depth, takes, row, expected) => {
    expect(depthEffort(depth, takes, row)).toEqual(expected);
  });
});

describe('suggestedPick', () => {
  it('puts the depth’s effort over the kind’s row and keeps the row’s model when none is suggested', () => {
    expect(suggestedPick(SMALL_FIX, { model: null, depth: 'lean' }, levels)).toEqual({ ...SMALL_FIX, effort: 'low' });
  });

  it('puts the suggested model in place and maps the depth on that model’s levels', () => {
    expect(suggestedPick(SMALL_FIX, { model: 'claude-haiku-5', depth: 'lean' }, levels))
      .toEqual({ ...SMALL_FIX, model: 'claude-haiku-5', effort: 'medium' });
  });

  it('keeps the row’s effort and Ultracode with no depth on a model that takes them', () => {
    expect(suggestedPick(DEBUG, { model: 'claude-sonnet-5-5', depth: null }, levels)).toEqual({ ...DEBUG, model: 'claude-sonnet-5-5' });
  });

  /* Haiku takes Medium and High: the Debug row's Xhigh goes to High, as Thorough maps it, and never to the model's default. */
  it('maps the row’s effort onto a suggested model that can’t take it, with no depth, as Thorough does', () => {
    const suggestion = { model: 'claude-haiku-5', depth: null };
    const pick = suggestedPick(DEBUG, suggestion, levels);
    expect(pick).toEqual({ ...DEBUG, model: 'claude-haiku-5', effort: 'high' });
    /* The depth wasn't suggested, so the effort carries no tag. */
    expect(suggestionHolds(pick, DEBUG, suggestion, levels)).toEqual({ model: true, effort: false });
  });

  /* The suggested model comes from Claude Code's menu, so a row on another
     harness keeps its own model. */
  it('keeps the model of a row on another harness', () => {
    const codex: FactoryStartPick = { harness: 'codex_tab', launch_mode: null, model: 'gpt-sol-6-1', effort: 'high', ultracode: false };
    expect(suggestedPick(codex, { model: 'claude-opus-5-5', depth: 'lean' }, () => ['low', 'high'])).toEqual({ ...codex, effort: 'low' });
  });
});

/* A model whose catalog entry lists no efforts: the sidecar maps the depth
   on the harness's own levels (`_levels` in cowork-server's
   cowork/factory/coordinator_suggestions.py), so the window does too, and
   the start's `recommended` reads the same on both sides. The engine's
   levels come from its own catalog on both sides, so its empty list stays. */
describe('a depth on a model with no known efforts', () => {
  const none = () => [];
  const codexTab: FactoryStartPick = { harness: 'codex_tab', launch_mode: null, model: 'gpt-sol-6-1', effort: 'ultra', ultracode: false };
  const engine: FactoryStartPick = { harness: 'codex_engine', launch_mode: null, model: 'gpt-other', effort: 'high', ultracode: false };
  it.each([
    ['Lean on Claude Code', SMALL_FIX, 'lean', { effort: 'low', ultracode: false }],
    ['Thorough on Claude Code', DEBUG, 'thorough', { effort: 'xhigh', ultracode: true }],
    ['Lean on a Codex tab', codexTab, 'lean', { effort: 'low', ultracode: false }],
    ['Thorough on a Codex tab', codexTab, 'thorough', { effort: 'ultra', ultracode: false }],
    ['Lean on Anton', { ...codexTab, harness: 'anton' }, 'lean', { effort: 'low', ultracode: false }],
    ['Lean on the engine', engine, 'lean', { effort: null, ultracode: false }],
  ] as const)('maps %s on the harness’s own levels', (_label, row, depth, expected) => {
    const pick = suggestedPick(row, { model: null, depth }, none);
    expect(pick).toEqual({ ...row, ...expected });
    expect(suggestionHolds(pick, row, { model: null, depth }, none).effort).toBe(true);
  });
});

describe('suggestionHolds', () => {
  it('marks the effort and not the model when only a depth was suggested', () => {
    const pick = suggestedPick(SMALL_FIX, { model: null, depth: 'lean' }, levels);
    expect(suggestionHolds(pick, SMALL_FIX, { model: null, depth: 'lean' }, levels)).toEqual({ model: false, effort: true });
  });

  it('marks only the model when only a model was suggested', () => {
    const suggestion = { model: 'claude-sonnet-5-5', depth: null };
    expect(suggestionHolds(suggestedPick(DEBUG, suggestion, levels), DEBUG, suggestion, levels)).toEqual({ model: true, effort: false });
  });

  it('drops a tag once the pick no longer holds its part of the suggestion', () => {
    const suggestion = { model: 'claude-haiku-5', depth: 'lean' } as const;
    const pick = suggestedPick(SMALL_FIX, suggestion, levels);
    expect(suggestionHolds({ ...pick, model: 'claude-opus-5-5' }, SMALL_FIX, suggestion, levels)).toEqual({ model: false, effort: false });
    expect(suggestionHolds({ ...pick, effort: 'high' }, SMALL_FIX, suggestion, levels)).toEqual({ model: true, effort: false });
  });

  /* The user's Opus 5.5 stays, and Lean on it is still the suggestion. */
  it('marks the depth’s effort on a model the user picked', () => {
    const pick = { ...SMALL_FIX, model: 'claude-opus-5-5', effort: 'low' };
    expect(suggestionHolds(pick, SMALL_FIX, { model: null, depth: 'lean' }, levels)).toEqual({ model: false, effort: true });
  });
});

describe('parseSuggestion', () => {
  const stored = {
    work_kind: 'small_fix', model: null, depth: 'lean', reason: 'One flaky test in one fixture.', coordinator_name: 'coord-auth',
    stored_at: '2026-12-15T14:00:00Z',
  };

  it('reads a suggestion, and none for a sidecar that sends none', () => {
    expect(parseSuggestion(stored)).toEqual(stored);
    expect(parseSuggestion(null)).toBeNull();
    expect(parseSuggestion(undefined)).toBeNull();
  });

  it.each([
    ['a kind outside the kinds', { ...stored, work_kind: 'chore' }],
    ['a depth other than Lean or Thorough', { ...stored, depth: 'deep' }],
    ['a model that is no model id', { ...stored, model: 'Opus 5.5!' }],
    ['no coordinator name', { ...stored, coordinator_name: '' }],
    ['a time that is no time', { ...stored, stored_at: 'later' }],
    ['no reason', { ...stored, reason: null }],
  ])('refuses %s', (_label, value) => {
    expect(() => parseSuggestion(value)).toThrow(MalformedBody);
  });
});
