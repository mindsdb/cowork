import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FactoryStartPick } from '../../../../shared/factory-contract';
import { MalformedBody } from '../health/parseHelpers';
import suggestedPicks from './__fixtures__/suggested-picks.json';
import { changedPicks, depthEffort, heldPicks, keptEffort, layeredPick, parseSuggestion, shownOwnPicks, suggestedPick, suggestionHolds } from './coordinatorSuggestion';
import { startEffortLevels, supportedStartPick, type StartCatalog } from './StartPicks';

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

/* A model the window lists with no levels runs on its default effort, and the
   sidecar records none for it. A Codex tab and Anton take every Codex level
   where the window doesn't know their model. */
describe('a depth on a model with no known efforts', () => {
  const none = () => [];
  const codexTab: FactoryStartPick = { harness: 'codex_tab', launch_mode: null, model: 'gpt-sol-6-1', effort: 'ultra', ultracode: false };
  const engine: FactoryStartPick = { harness: 'codex_engine', launch_mode: null, model: 'gpt-other', effort: 'high', ultracode: false };
  it.each([
    ['Lean on Claude Code', SMALL_FIX, 'lean', { effort: null, ultracode: false }],
    ['Thorough on Claude Code', DEBUG, 'thorough', { effort: null, ultracode: true }],
    ['Lean on a Codex tab', codexTab, 'lean', { effort: 'low', ultracode: false }],
    ['Thorough on a Codex tab', codexTab, 'thorough', { effort: 'ultra', ultracode: false }],
    ['Lean on Anton', { ...codexTab, harness: 'anton' }, 'lean', { effort: 'low', ultracode: false }],
    ['Lean on the engine', engine, 'lean', { effort: null, ultracode: false }],
  ] as const)('maps %s', (_label, row, depth, expected) => {
    expect(suggestedPick(row, { model: null, depth }, none)).toEqual({ ...row, ...expected });
  });
});

/* The sidecar records the same picks for the same cases
   (tests/factory/test_coordinator_prepares.py in cowork-server). */
describe('the picks a start opens on, as the sidecar records them', () => {
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('are the cases the paired sidecar checks', () => {
    const paired = path.join(process.env.FACTORY_SIDECAR_CHECKOUT!, 'tests', 'factory', 'fixtures', 'suggested_picks.json');
    expect(suggestedPicks).toEqual(JSON.parse(fs.readFileSync(paired, 'utf8')));
  });

  it.each(suggestedPicks.cases)('$case', ({ row, levels: takes, suggested, opens }) => {
    const model = opens.model ?? 'gpt-sol-6-1';
    const meta: StartCatalog['modelMeta'] = {
      modelEfforts: { [model]: { efforts: takes } }, engineCatalog: { defaultModel: 'gpt-sol-6-1', models: [] },
    };
    const opened = suggestedPick(row as FactoryStartPick, suggested as Parameters<typeof suggestedPick>[1], pick => startEffortLevels(pick, meta));
    const { effort, ultracode } = supportedStartPick(opened, meta, true);
    expect({ model: opened.model, effort, ultracode }).toEqual(opens);
  });
});

describe('the user’s own picks under a suggestion', () => {
  const lean = { model: null, depth: 'lean' } as const;

  /* Haiku takes no Xhigh, so the model menu moves the effort with the model. */
  it('counts an effort that moved with a new model as the model’s, so a later Lean still fills it', () => {
    const next = { ...DEBUG, model: 'claude-haiku-5', effort: null, ultracode: false };
    const own = changedPicks(DEBUG, next, undefined);
    expect(own).toEqual({ model: true });
    expect(layeredPick(DEBUG, lean, own, next, levels)).toEqual({ ...DEBUG, model: 'claude-haiku-5', effort: 'medium', ultracode: false });
  });

  it('keeps an effort the user set under a later Lean, and an effort set before a new model', () => {
    const next = { ...SMALL_FIX, effort: 'high' };
    const own = changedPicks(SMALL_FIX, next, undefined);
    expect(own).toEqual({ effort: true });
    expect(layeredPick(SMALL_FIX, lean, own, next, levels)).toEqual(next);
    expect(changedPicks(next, { ...next, model: 'claude-opus-5-5' }, own)).toEqual({ model: true, effort: true });
  });

  /* Haiku takes Medium and High alone. */
  it.each([
    ['leaves the row’s model where the suggested one can’t run at the user’s effort', 'max', 'claude-sonnet-5-5'],
    ['takes the suggested model where it runs at the user’s effort', 'high', 'claude-haiku-5'],
    ['takes the suggested model on the user’s pick of its default effort', null, 'claude-haiku-5'],
  ])('%s', (_label, effort, model) => {
    const picked = { ...SMALL_FIX, effort };
    expect(layeredPick(SMALL_FIX, { model: 'claude-haiku-5', depth: 'lean' }, { effort: true }, picked, levels)).toEqual({ ...picked, model });
  });

  /* Haiku takes no Xhigh, so it can't run Ultracode, which the user's effort carries. */
  it.each([
    ['High with Ultracode', 'high'],
    ['Default with Ultracode', null],
  ])('leaves the row’s model where the suggested one can’t run the user’s %s', (_label, effort) => {
    const picked = { ...SMALL_FIX, effort, ultracode: true };
    expect(layeredPick(SMALL_FIX, { model: 'claude-haiku-5', depth: 'lean' }, { effort: true }, picked, levels)).toEqual(picked);
  });

  it('gives way to the row’s effort on a model that can’t run the user’s', () => {
    const haikuRow = { ...SMALL_FIX, model: 'claude-haiku-5' };
    expect(layeredPick(haikuRow, null, { effort: true }, { ...SMALL_FIX, effort: 'max' }, levels)).toEqual(haikuRow);
    expect(layeredPick(haikuRow, null, { effort: true }, { ...SMALL_FIX, effort: 'high' }, levels)).toEqual({ ...haikuRow, effort: 'high' });
  });

  it('moves the user’s effort off Claude Code without its Ultracode', () => {
    const row = { harness: 'codex_tab', model: null, effort: 'medium', ultracode: false } as const;
    const picked = { ...SMALL_FIX, effort: 'xhigh', ultracode: true };
    expect(layeredPick(row, null, heldPicks(row, { effort: true }, picked), picked, levels)).toEqual({ ...row, effort: 'xhigh' });
  });

  it.each([
    ['the level and Ultracode on a Claude model that takes Xhigh', SMALL_FIX, { effort: 'high', ultracode: true }, { level: true, ultracode: true }],
    ['the level alone on a Claude model without Xhigh', { ...SMALL_FIX, model: 'claude-haiku-5' }, { effort: 'high', ultracode: true }, { level: true, ultracode: false }],
    ['nothing on a model without the level', { ...SMALL_FIX, model: 'claude-haiku-5' }, { effort: 'max', ultracode: false }, { level: false, ultracode: false }],
    ['the level alone off Claude Code', { harness: 'codex_tab', model: null, effort: null, ultracode: false }, { effort: 'xhigh', ultracode: true }, { level: true, ultracode: false }],
  ] as const)('keeps %s', (_label, pick, picked, kept) => {
    expect(keptEffort(pick, picked, levels)).toEqual(kept);
  });

  it('names an effort the user picked only where the shown model keeps it', () => {
    const shown = { ...SMALL_FIX, model: 'claude-haiku-5', effort: 'medium' };
    expect(shownOwnPicks(shown, { effort: true }, { ...SMALL_FIX, effort: 'max' }, levels)).toBeUndefined();
    expect(shownOwnPicks(shown, { model: true, effort: true }, { ...shown, effort: 'max' }, levels)).toEqual({ model: true });
    expect(shownOwnPicks(shown, { effort: true }, { ...SMALL_FIX, effort: 'high' }, levels)).toEqual({ effort: true });
  });

  const CODEX: FactoryStartPick = { harness: 'codex_tab', model: null, effort: null, ultracode: false };
  it.each<[string, FactoryStartPick, FactoryStartPick, ReturnType<typeof heldPicks>]>([
    ['every pick on the harness it was made on', SMALL_FIX, { ...SMALL_FIX, effort: 'max' }, { model: true, effort: true }],
    ['an effort alone on another harness that offers it', CODEX, { ...SMALL_FIX, effort: 'high' }, { effort: true }],
    ['nothing on a harness that lacks the effort', SMALL_FIX, { ...CODEX, effort: 'ultra' }, undefined],
    ['an effort without Ultracode where it would leave Claude Code', CODEX, { ...SMALL_FIX, effort: 'xhigh', ultracode: true }, { effort: true }],
  ])('holds %s', (_label, row, picked, held) => {
    expect(heldPicks(row, { model: true, effort: true }, picked)).toEqual(held);
  });
});

describe('suggestionHolds', () => {
  it('marks no pick that equals the kind’s row', () => {
    expect(suggestionHolds(SMALL_FIX, SMALL_FIX, { model: 'claude-sonnet-5-5', depth: 'thorough' }, levels)).toEqual({ model: false, effort: false });
    const docs = { ...SMALL_FIX, effort: 'low' };
    expect(suggestionHolds(docs, docs, { model: null, depth: 'lean' }, levels)).toEqual({ model: false, effort: false });
  });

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
    expect(parseSuggestion(stored)).toEqual({ ...stored, repositories: null, repositories_from: null, notes: null });
    expect(parseSuggestion(null)).toBeNull();
    expect(parseSuggestion(undefined)).toBeNull();
  });

  it('reads the repositories the coordinator picked and what it picked them from', () => {
    const picked = { ...stored, repositories: ['repo-server', 'repo-web'], repositories_from: 'ticket' };
    expect(parseSuggestion(picked)).toEqual({ ...picked, notes: null });
  });

  it("reads the coordinator's notes for Plan as it wrote them", () => {
    const noted = { ...stored, notes: '- The test waits on a fixed port.\n- Ask about the timeout.' };
    expect(parseSuggestion(noted)?.notes).toBe(noted.notes);
  });

  it.each([
    ['a kind outside the kinds', { ...stored, work_kind: 'chore' }],
    ['a depth other than Lean or Thorough', { ...stored, depth: 'deep' }],
    ['a model that is no model id', { ...stored, model: 'Opus 5.5!' }],
    ['no coordinator name', { ...stored, coordinator_name: '' }],
    ['a time that is no time', { ...stored, stored_at: 'later' }],
    ['no reason', { ...stored, reason: null }],
    ['repositories that are no list', { ...stored, repositories: 'repo-server', repositories_from: 'ticket' }],
    ['a pick from an unknown source', { ...stored, repositories: ['repo-server'], repositories_from: 'chat' }],
    ['notes that are no text', { ...stored, notes: ['The test waits on a fixed port.'] }],
  ])('refuses %s', (_label, value) => {
    expect(() => parseSuggestion(value)).toThrow(MalformedBody);
  });
});
