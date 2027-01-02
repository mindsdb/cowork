import { beforeEach, describe, expect, it } from 'vitest';
import type { FactoryStartPick } from '../../../../shared/factory-contract';
import type { ResolvedStartPrefill } from '../start/firstStart';
import { DEFAULT_START_PICK } from '../start/StartPicks';
import { changedComposerPick, readComposerPick, shownComposerPick, storeComposerPick, UNTOUCHED_COMPOSER_PICK, type ComposerPick } from './composerPick';

const hub = [{ id: 'opus-5-5', name: 'Claude Opus 5.5' }, { id: 'haiku-5-5', name: 'Claude Haiku 5.5' }];
const catalog = {
  models: hub,
  modelMeta: {
    modelProviders: { 'opus-5-5': 'anthropic', 'haiku-5-5': 'anthropic' }, modelFamilies: { 'opus-5-5': 'opus', 'haiku-5-5': 'haiku' },
    modelEfforts: { 'opus-5-5': { efforts: ['low', 'medium', 'high', 'xhigh'] }, 'haiku-5-5': { efforts: ['low'] } },
  },
};
const opus = { model: 'claude-opus-5-5', effort: 'high', ultracode: false } as const;
const codex: FactoryStartPick = { ...DEFAULT_START_PICK, harness: 'codex_tab' };
const hosted: FactoryStartPick = { ...DEFAULT_START_PICK, launch_mode: 'mindshub' };
const recommended: ResolvedStartPrefill = {
  prefill_source: 'recommended', prefill: { harness: 'claude_code', launch_mode: 'own_login', ...opus, mode: 'manual' },
};

beforeEach(() => sessionStorage.clear());

describe('shownComposerPick', () => {
  it('shows the opening on the card’s own Claude path', () => {
    expect(shownComposerPick(UNTOUCHED_COMPOSER_PICK, recommended, catalog, null)).toEqual(opus);
    expect(shownComposerPick({ pick: hosted, own: false }, recommended, catalog, null)).toEqual({ ...opus, launch_mode: 'mindshub' });
  });

  it('follows a family across sign-in changes without saving the catalog version as a user pick', () => {
    const family = { ...opus, model: 'opus' };
    const opening = { ...recommended, prefill: { ...recommended.prefill, ...family } };
    const next = changedComposerPick(UNTOUCHED_COMPOSER_PICK, family, { ...opus, launch_mode: 'mindshub' });
    expect(next).toEqual({ pick: hosted, own: false });
    expect(shownComposerPick(next, opening, catalog, null)).toEqual({ ...opus, launch_mode: 'mindshub' });
    expect(shownComposerPick(next, { ...opening, prefill_source: 'user_default' }, catalog, null)).toEqual({ ...opus, launch_mode: 'mindshub' });
    expect(shownComposerPick(next, opening, {}, null)).toEqual({ ...family, launch_mode: 'mindshub' });
  });

  it('shows the harness default until the opening comes', () => {
    expect(shownComposerPick({ pick: codex, own: false }, null, catalog, null)).toEqual(codex);
  });

  it('shows the user’s own pick over the opening', () => {
    const own: ComposerPick = { pick: { ...DEFAULT_START_PICK, model: 'claude-haiku-5-5' }, own: true };
    expect(shownComposerPick(own, recommended, catalog, null)).toBe(own.pick);
  });

  it('takes no opening for a harness the card isn’t on', () => {
    /* A saved default, which no menu check would drop. */
    const saved: ResolvedStartPrefill = { ...recommended, prefill_source: 'user_default' };
    expect(shownComposerPick({ pick: codex, own: false }, saved, catalog, null)).toEqual(codex);
  });

  it('shows the harness default for a recommended model the menu doesn’t list, and keeps a saved default’s', () => {
    const offline = {};
    expect(shownComposerPick(UNTOUCHED_COMPOSER_PICK, recommended, offline, null)).toEqual(DEFAULT_START_PICK);
    expect(shownComposerPick(UNTOUCHED_COMPOSER_PICK, { ...recommended, prefill_source: 'user_default' }, offline, null)).toEqual(opus);
  });

  it('keeps a recommended effort only where the menu’s model takes it', () => {
    const lower = { ...catalog, modelMeta: { ...catalog.modelMeta, modelEfforts: { 'opus-5-5': { efforts: ['low', 'medium'] } } } };
    expect(shownComposerPick(UNTOUCHED_COMPOSER_PICK, recommended, lower, null)).toEqual({ ...opus, effort: null });
  });
});

describe('changedComposerPick', () => {
  const untouched = UNTOUCHED_COMPOSER_PICK;
  const own: ComposerPick = { pick: { ...DEFAULT_START_PICK, model: 'claude-haiku-5-5' }, own: true };

  it('keeps a change of model, effort or Ultracode as the user’s own', () => {
    expect(changedComposerPick(untouched, opus, { ...opus, effort: 'low' })).toEqual({ pick: { ...opus, effort: 'low' }, own: true });
    expect(changedComposerPick(untouched, opus, { ...opus, ultracode: true })).toEqual({ pick: { ...opus, ultracode: true }, own: true });
    /* The harness's own default is a pick the user can make too. */
    expect(changedComposerPick(untouched, opus, { ...opus, model: null, effort: null })).toEqual({ pick: DEFAULT_START_PICK, own: true });
  });

  it.each([false, true])('keeps the family across a MindsHub effort edit (user picked the family: %s)', picked => {
    const family = { ...opus, model: 'opus' };
    const opening = { ...recommended, prefill: { ...recommended.prefill, ...family } };
    const initial = picked ? { pick: family, own: true } : untouched;
    const switched = changedComposerPick(initial, family, { ...opus, launch_mode: 'mindshub' }, opening);
    const shown = shownComposerPick(switched, opening, catalog, null);
    const edited = changedComposerPick(switched, shown, { ...shown, effort: 'low' }, picked ? null : opening);
    expect(shownComposerPick(edited, null, catalog, null)).toEqual({ ...opus, launch_mode: 'mindshub', effort: 'low' });
    const back = changedComposerPick(edited, { ...shown, effort: 'low' }, { ...opus, effort: 'low' });
    expect(back).toEqual({ pick: { ...family, effort: 'low' }, own: true });
  });

  it('keeps a version explicitly picked on MindsHub when returning to a personal sign-in', () => {
    const opening = { ...recommended, prefill: { ...recommended.prefill, model: 'opus' } };
    const shown = { ...opus, launch_mode: 'mindshub' } as const;
    const pin = { ...shown, model: 'claude-haiku-5-5', effort: 'low' };
    const edited = changedComposerPick({ pick: hosted, own: false }, shown, pin, opening);
    const personal = { ...opus, model: pin.model, effort: pin.effort };
    expect(changedComposerPick(edited, pin, personal)).toEqual({ pick: personal, own: true });
  });

  it('keeps an untouched card untouched on a change of path or harness, without the opening’s picks', () => {
    expect(changedComposerPick(untouched, opus, { ...opus, launch_mode: 'mindshub' })).toEqual({ pick: hosted, own: false });
    /* The harness menu kept a model the new harness offers too; the card opens on the new harness's opening instead. */
    expect(changedComposerPick(untouched, opus, { ...codex, model: 'gpt-6.1-sol' })).toEqual({ pick: codex, own: false });
  });

  it('keeps the user’s pick on a change of path, and on a change of harness that kept its model', () => {
    expect(changedComposerPick(own, own.pick, { ...own.pick, launch_mode: 'mindshub' })).toEqual({ pick: { ...own.pick, launch_mode: 'mindshub' }, own: true });
    const kept = { ...codex, model: 'gpt-6.1-sol' };
    expect(changedComposerPick(own, own.pick, kept)).toEqual({ pick: kept, own: true });
  });

  it('opens on the new harness’s opening where the harness menu kept none of the user’s pick', () => {
    expect(changedComposerPick(own, own.pick, codex)).toEqual({ pick: codex, own: false });
  });
});

describe('the kept pick', () => {
  it('reads back what it stored, per store and project', () => {
    const own: ComposerPick = { pick: { ...opus, effort: 'low' }, own: true };
    storeComposerPick('store', 'p1', own);
    expect(readComposerPick('store', 'p1')).toEqual(own);
    expect(readComposerPick('store', 'p2')).toEqual(UNTOUCHED_COMPOSER_PICK);
    expect(readComposerPick('other', 'p1')).toEqual(UNTOUCHED_COMPOSER_PICK);
  });

  it('keeps an untouched card’s harness alone', () => {
    storeComposerPick('store', 'p1', { pick: codex, own: false });
    expect(readComposerPick('store', 'p1')).toEqual({ pick: codex, own: false });
    storeComposerPick('store', 'p1', UNTOUCHED_COMPOSER_PICK);
    expect(sessionStorage.length).toBe(0);
  });

  it.each([
    ['text that is no JSON', '{'],
    ['a pick no Start sends', JSON.stringify({ pick: { model: 'opus', effort: 'loud', ultracode: false }, own: true })],
    ['no word on whose pick it is', JSON.stringify({ pick: opus })],
  ])('reads %s as an untouched card', (_case, stored) => {
    storeComposerPick('store', 'p1', { pick: opus, own: true });
    sessionStorage.setItem(sessionStorage.key(0)!, stored);
    expect(readComposerPick('store', 'p1')).toEqual(UNTOUCHED_COMPOSER_PICK);
  });

  it('drops the picks an untouched card stored with its harness', () => {
    storeComposerPick('store', 'p1', { pick: { ...codex, model: 'gpt-6.1-sol', effort: 'high' }, own: false });
    expect(readComposerPick('store', 'p1')).toEqual({ pick: codex, own: false });
  });
});
