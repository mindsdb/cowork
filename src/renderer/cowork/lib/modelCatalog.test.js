import { describe, it, expect } from 'vitest';
import {
  modelMaker, groupModelOptions, isModelLocked, isModelRestricted, isModelZdrRestricted, isModelBudgetReached, unavailableModelFields,
  knownModelDisabledReasons, knownModelCoveredByTier, isModelNotInTier, orderByFamily, latestAliasIds, OTHER_MAKER,
  isClaudeCodeModel, isRouterModel, withoutRouterModels, withoutRouterModelEntries, routerModelsFirst, routerModelFields, MODEL_ROUTER_ID,
} from './modelCatalog';

// The live minds-cloud catalog as of ENG-1096 (alias → MindsHub label).
const CATALOG = [
  ['grok', 'Grok 4.5', 'xai'],
  ['gpt-codex', 'GPT 5.3 Codex', 'openai'],
  ['kimi', 'Kimi K3', 'moonshot'],
  ['haiku', 'Claude Haiku 4.5', 'anthropic'],
  ['qwen', 'Qwen3.7 Plus', 'alibaba'],
  ['sonnet', 'Claude Sonnet 5', 'anthropic'],
  ['fable', 'Claude Fable 5', 'anthropic'],
  ['gpt-terra', 'GPT 5.6 Terra', 'openai'],
  ['mindshub_air', 'MindsHub Air', 'mindshub'],
  ['gpt-mini', 'GPT 5.4 Mini', 'openai'],
  ['gpt-nano', 'GPT 5.4 Nano', 'openai'],
  ['gpt-luna', 'GPT 5.6 Luna', 'openai'],
  ['gemini', 'Gemini 3.1 Pro Preview', 'google'],
  ['gemini-flash', 'Gemini 3.6 Flash', 'google'],
  ['deepseek', 'DeepSeek V4 Pro', 'deepseek'],
  ['gpt', 'GPT 5.6 Sol', 'openai'],
  ['opus', 'Claude Opus 5', 'anthropic'],
  ['glm', 'GLM 5.2', 'zai'],
];

describe('modelMaker', () => {
  it.each(CATALOG)('%s (%s) → %s', (id, label, expected) => {
    expect(modelMaker(id, label).key).toBe(expected);
  });

  it('classifies BYOK provider ids without a label', () => {
    expect(modelMaker('claude-opus-4-8').key).toBe('anthropic');
    expect(modelMaker('claude-haiku-4-5-20251001').key).toBe('anthropic');
    expect(modelMaker('gpt-5.5-mini').key).toBe('openai');
    expect(modelMaker('o4-mini').key).toBe('openai');
    expect(modelMaker('o3').key).toBe('openai');
    expect(modelMaker('gemini-2.5-pro').key).toBe('google');
    expect(modelMaker('mistral-large').key).toBe('mistral');
    expect(modelMaker('llama-4-70b').key).toBe('meta');
  });

  it('sends unknown models to Other instead of guessing wrong', () => {
    // `muse-spark` used to be the example here. It now matches Meta deliberately —
    // it is Meta's model, and matching it is what earns it a real icon instead of
    // the placeholder — so this needs a genuinely unrecognisable alias.
    expect(modelMaker('zephyr-base', 'Zephyr Base 2')).toBe(OTHER_MAKER);
    expect(modelMaker('', '')).toBe(OTHER_MAKER);
  });

  it('infers Meta for Muse Spark, so it gets a mark rather than the placeholder', () => {
    expect(modelMaker('muse-spark', 'Muse Spark 1.1').key).toBe('meta');
  });

  it('does not read "o" words as OpenAI o-series', () => {
    // "grok 4" must not trip the /o\d/ matcher via coincidence.
    expect(modelMaker('grok', 'Grok 4.5').key).toBe('xai');
    expect(modelMaker('command-r', 'Command R7B').key).toBe('other');
  });
});

describe('groupModelOptions', () => {
  const options = CATALOG.map(([value, label]) => ({ value, label }));

  it('groups into sections in declaration order, MindsHub first', () => {
    // Sections, not one group per maker: the labs users pick by name get their
    // own, the open-weight models collect into one, and xAI is not among them
    // (Grok isn't open weight) so it falls through to Other.
    const groups = groupModelOptions(options);
    expect(groups.map((g) => g.key)).toEqual([
      'mindshub', 'anthropic', 'openai', 'google', 'open-weight', 'other',
    ]);
    expect(groups.map((g) => g.name)).toEqual([
      'MindsHub', 'Anthropic', 'OpenAI', 'Google', 'Open Weight', 'Other',
    ]);
  });

  it('collects the open-weight makers into one section', () => {
    const groups = groupModelOptions(options);
    const openWeight = groups.find((g) => g.key === 'open-weight');
    // Moonshot / Alibaba / DeepSeek / Z.ai models share a heading; each keeps its
    // own maker, so each still gets its own icon.
    expect(openWeight.items.length).toBeGreaterThan(1);
    expect(new Set(openWeight.items.map((o) => modelMaker(o.value, o.label).key)).size)
      .toBeGreaterThan(1);
  });

  it('leaves xAI out of Open Weight', () => {
    const groups = groupModelOptions([{ value: 'grok', label: 'Grok 4.5' }]);
    expect(groups.map((g) => g.key)).toEqual(['other']);
  });

  it('leaves Meta out of Open Weight', () => {
    // The section is a claim about the model, not the company: Meta publishes
    // open-weight models AND proprietary ones, and the Meta model MindsHub serves
    // is Muse Spark, which is not open weight.
    const groups = groupModelOptions([
      { value: 'muse-spark', label: 'Muse Spark 1.1', provider: 'meta' },
    ]);
    expect(groups.map((g) => g.key)).toEqual(['other']);
  });

  it('sections muse-spark from the backend provider and still gives it Meta\'s icon', () => {
    // The case ENG-1111 named as unguessable. Section and icon are separate
    // signals: `provider: meta` puts it in Other, while the maker gives it a real
    // mark instead of the neutral placeholder.
    const opt = { value: 'muse-spark', label: 'Muse Spark 1.1', provider: 'meta' };
    expect(groupModelOptions([opt]).map((g) => g.key)).toEqual(['other']);
    expect(modelMaker(opt.value, opt.label).key).toBe('meta');
  });

  it('keeps option order within a group', () => {
    const groups = groupModelOptions(options);
    const anthropic = groups.find((g) => g.key === 'anthropic');
    expect(anthropic.items.map((o) => o.value)).toEqual(['haiku', 'sonnet', 'fable', 'opus']);
  });

  it('drops empty groups and puts unknowns in Other last', () => {
    const groups = groupModelOptions([
      { value: 'muse-spark', label: 'Muse Spark 1.1' },
      { value: 'sonnet', label: 'Claude Sonnet 5' },
    ]);
    expect(groups.map((g) => g.key)).toEqual(['anthropic', 'other']);
  });

  it('trusts an explicit maker field over inference (ENG-1111 forward-compat)', () => {
    const groups = groupModelOptions([
      { value: 'muse-spark', label: 'Muse Spark 1.1', maker: 'mindshub' },
    ]);
    expect(groups.map((g) => g.key)).toEqual(['mindshub']);
  });

  it('puts a maker no section claims into Other rather than its own heading', () => {
    // Replaces the earlier per-maker "dynamic group" behaviour: with a fixed set
    // of sections, an unrecognised maker or provider is listed under Other. Still
    // no app release needed for a new one to appear — just not its own heading.
    const groups = groupModelOptions([
      { value: 'x', label: 'X', maker: 'somebody-new' },
      { value: 'y', label: 'Y', maker: 'acme' },
    ]);
    expect(groups.map((g) => g.key)).toEqual(['other']);
    expect(groups[0].items.map((o) => o.value)).toEqual(['x', 'y']);
  });

  it('sections by the backend provider, which outranks alias inference', () => {
    // `provider` is MindsHub's authoritative field. `fireworks` is a host that
    // serves several open-weight models, which is why it maps to a section rather
    // than to a maker/icon.
    const groups = groupModelOptions([
      { value: 'some-alias', label: 'Some Alias', provider: 'fireworks' },
      { value: 'another', label: 'Another', provider: 'gemini' },
    ]);
    expect(groups.map((g) => g.key)).toEqual(['google', 'open-weight']);
  });

  it('keeps a MindsHub-branded model in MindsHub whatever provider the backend reports', () => {
    // Air is sold as MindsHub's own model and the engine behind it is expected to
    // change, so it must not follow whichever vendor currently serves it.
    const groups = groupModelOptions([
      { value: 'mindshub_air', label: 'MindsHub Air', provider: 'anthropic' },
    ]);
    expect(groups.map((g) => g.key)).toEqual(['mindshub']);
  });

  it('routes an explicit maker of "other" to the Other section, not a duplicate', () => {
    const groups = groupModelOptions([
      { value: 'muse-spark', label: 'Muse Spark 1.1' },
      { value: 'x', label: 'X', maker: 'other' },
    ]);
    expect(groups.map((g) => g.key)).toEqual(['other']);
    expect(groups[0].items.map((o) => o.value)).toEqual(['muse-spark', 'x']);
  });

  it('ignores null/undefined entries', () => {
    expect(groupModelOptions([null, undefined])).toEqual([]);
    expect(groupModelOptions()).toEqual([]);
  });
});

// ─── Families: which alias moves, and which version sits under which head ───
//
// Both pickers read these, so a rule that disagrees with itself shows up twice.

describe('orderByFamily', () => {
  it('nests a chain under the alias at the top of it', () => {
    // Two levels: `sonnet-4-1` froze `sonnet-4-5`, which froze `sonnet`. Walking one
    // level left the deepest version to the final sweep, which appended it after the
    // unrelated `opus` family — under a sibling it has nothing to do with.
    expect(orderByFamily(
      ['sonnet', 'sonnet-4-5', 'sonnet-4-1', 'opus', 'opus-4-1'],
      {
        sonnet: 'sonnet', 'sonnet-4-5': 'sonnet', 'sonnet-4-1': 'sonnet-4-5',
        opus: 'opus', 'opus-4-1': 'opus',
      },
    )).toEqual(['sonnet', 'sonnet-4-5', 'sonnet-4-1', 'opus', 'opus-4-1']);
  });

  it('keeps heads in the incoming order and moves only the versions', () => {
    // The gateway's order is meaningful upstream (free/baseline model first).
    expect(orderByFamily(
      ['sonnet', 'kimi', 'sonnet-4-5'],
      { sonnet: 'sonnet', kimi: 'kimi', 'sonnet-4-5': 'sonnet' },
    )).toEqual(['sonnet', 'sonnet-4-5', 'kimi']);
  });

  it('stays a permutation on a cycle, where nothing roots the walk', () => {
    // A dropped id is a model the user can no longer select, and for a persisted
    // selection a desync. Cycles reach the app through a Statsig edit with no deploy
    // and no validation of the family target.
    expect(orderByFamily(['a', 'b'], { a: 'b', b: 'a' })).toEqual(['a', 'b']);
    expect(orderByFamily(['a', 'b', 'c'], { a: 'b', b: 'a', c: 'a' }).slice().sort())
      .toEqual(['a', 'b', 'c']);
  });
});

// ─── isModelLocked — the one definition of "the wallet can't pay for this",
// read by the Settings picker and the composer's menu so the two can never
// disagree about which rows a user is allowed to choose.
describe('isModelLocked', () => {
  it('locks a model the availability map flags false', () => {
    expect(isModelLocked({ fable: false }, 'fable')).toBe(true);
  });

  it('leaves a model the map flags true alone', () => {
    expect(isModelLocked({ fable: true }, 'fable')).toBe(false);
  });

  // Absent means available, deliberately. Every BYOK provider has no such map,
  // and an older gateway publishes no flag for a model it does serve, so
  // reading absence as locked would empty those pickers.
  it('treats an id the map does not mention as available', () => {
    expect(isModelLocked({ fable: false }, 'sonnet')).toBe(false);
    expect(isModelLocked({}, 'sonnet')).toBe(false);
    expect(isModelLocked(undefined, 'sonnet')).toBe(false);
    expect(isModelLocked(null, 'sonnet')).toBe(false);
  });

  // The map is written from real booleans. A stringy value would make
  // `!value` read "false" as available and, worse, a truthy "false" lock
  // nothing, so the test pins the strict comparison rather than the coercion.
  it('only a real false locks, never a falsy lookalike', () => {
    expect(isModelLocked({ fable: 0 }, 'fable')).toBe(false);
    expect(isModelLocked({ fable: 'false' }, 'fable')).toBe(false);
  });
});

/* An org admin's model rule closes a row too, but for a reason money cannot
   lift. The reason map says which rows those are; the enabled map stays the
   authority on whether a row runs at all. */
describe('isModelRestricted / unavailableModelFields', () => {
  const ENABLED = { mindshub_air: true, opus: false, fable: false, haiku: false, sonnet: false };
  const REASONS = {
    opus: 'model_restricted',
    fable: 'wallet_empty',
    haiku: 'included_allowance_exhausted',
    sonnet: 'zdr_restricted',
  };

  it('names a disabled row with the model_restricted reason as restricted', () => {
    expect(isModelRestricted(ENABLED, REASONS, 'opus')).toBe(true);
    expect(unavailableModelFields(ENABLED, REASONS, 'opus')).toEqual({
      disabled: true,
      restricted: true,
      tag: 'Restricted',
      title: 'An admin in your organization restricted this model.',
    });
  });

  it('names a disabled row with the zdr_restricted reason as ZDR-restricted, not Needs credits', () => {
    expect(isModelRestricted(ENABLED, REASONS, 'sonnet')).toBe(true);
    expect(isModelZdrRestricted(ENABLED, REASONS, 'sonnet')).toBe(true);
    expect(isModelZdrRestricted(ENABLED, REASONS, 'opus')).toBe(false);
    expect(unavailableModelFields(ENABLED, REASONS, 'sonnet')).toEqual({
      disabled: true,
      restricted: true,
      zdr: true,
      tag: 'Zero data retention',
      title: 'Zero data retention is on, so only models from ZDR-compliant providers can be used.',
    });
  });

  it.each([
    ['the wallet', 'fable'],
    ['the spent allowance', 'haiku'],
  ])('keeps a row closed by %s on Needs credits, with the credits route', (_label, id) => {
    expect(isModelRestricted(ENABLED, REASONS, id)).toBe(false);
    expect(unavailableModelFields(ENABLED, REASONS, id)).toEqual({ disabled: true, locked: true, tag: 'Needs credits' });
  });

  it('marks a row a spent plan window closes, still on Needs credits (ENG-4707)', () => {
    expect(unavailableModelFields({ opus: false }, { opus: 'window_allowance_exhausted' }, 'opus'))
      .toEqual({ disabled: true, locked: true, windowLocked: true, tag: 'Needs credits' });
  });

  it('reads a disabled row with no reason, as an older server sends it, as Needs credits', () => {
    expect(unavailableModelFields(ENABLED, undefined, 'opus')).toEqual({ disabled: true, locked: true, tag: 'Needs credits' });
    expect(unavailableModelFields(ENABLED, {}, 'opus')).toEqual({ disabled: true, locked: true, tag: 'Needs credits' });
  });

  it('leaves an available row alone, whatever a stale reason says', () => {
    expect(unavailableModelFields(ENABLED, REASONS, 'mindshub_air')).toEqual({});
    expect(isModelRestricted({ opus: true }, REASONS, 'opus')).toBe(false);
    expect(unavailableModelFields({ opus: true }, REASONS, 'opus')).toEqual({});
    expect(unavailableModelFields({}, REASONS, 'opus')).toEqual({});
  });

  it('never marks a restricted row locked, which is what would attach Add credits', () => {
    expect(unavailableModelFields(ENABLED, REASONS, 'opus').locked).toBeUndefined();
    expect(unavailableModelFields(ENABLED, REASONS, 'sonnet').locked).toBeUndefined();
  });
});

/* The org's spent budget closes a paid row, and credits do not lift it either. */
describe('isModelBudgetReached / unavailableModelFields', () => {
  const ENABLED = { mindshub_air: true, opus: false, fable: false };
  const REASONS = { opus: 'budget_exceeded', fable: 'wallet_empty' };

  it('tags a disabled row with the budget_exceeded reason Budget reached, never locked', () => {
    expect(isModelBudgetReached(ENABLED, REASONS, 'opus')).toBe(true);
    expect(isModelRestricted(ENABLED, REASONS, 'opus')).toBe(false);
    expect(unavailableModelFields(ENABLED, REASONS, 'opus')).toEqual({
      disabled: true,
      budgetReached: true,
      tag: 'Budget reached',
      title: "A budget covering this model is used up. An administrator can raise it in Budgets.",
    });
  });

  it('ignores the reason on an available row and on a wallet row', () => {
    expect(isModelBudgetReached({ opus: true }, REASONS, 'opus')).toBe(false);
    expect(isModelBudgetReached(ENABLED, REASONS, 'fable')).toBe(false);
  });

  it('keeps budget_exceeded when narrowing the relay', () => {
    expect(knownModelDisabledReasons(REASONS)).toEqual(REASONS);
  });
});

/* cowork-server relays any non-empty `disabled_reason` string, so the renderer
   narrows the relay to the reasons it knows before anything reads it. */
describe('knownModelDisabledReasons', () => {
  it('keeps each of the known reasons', () => {
    const relayed = {
      opus: 'model_restricted',
      sonnet: 'zdr_restricted',
      fable: 'wallet_empty',
      haiku: 'included_allowance_exhausted',
    };
    expect(knownModelDisabledReasons(relayed)).toEqual(relayed);
  });

  it('drops an unknown reason, so its row reads as Needs credits', () => {
    const narrowed = knownModelDisabledReasons({ opus: 'org_budget_cap', fable: 'model_restricted' });
    expect(narrowed).toEqual({ fable: 'model_restricted' });
    expect(unavailableModelFields({ opus: false }, narrowed, 'opus'))
      .toEqual({ disabled: true, locked: true, tag: 'Needs credits' });
  });

  it('drops a value that is not a known reason string', () => {
    expect(knownModelDisabledReasons({ a: '', b: null, c: 7, d: ['model_restricted'], e: 'MODEL_RESTRICTED' }))
      .toEqual({});
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'model_restricted'],
    ['an array', ['model_restricted']],
  ])('gives an empty map for %s', (_label, raw) => {
    expect(knownModelDisabledReasons(raw)).toEqual({});
  });
});

describe('latestAliasIds', () => {
  const FAMILIES = {
    mindshub_air: 'mindshub_air',
    sonnet: 'sonnet', 'sonnet-5-5': 'sonnet', 'sonnet-5': 'sonnet',
    fable: 'fable',
  };

  it('marks a moving alias listed beside one of its pinned versions', () => {
    expect([...latestAliasIds(['mindshub_air', 'sonnet', 'sonnet-5-5', 'sonnet-5', 'fable'], FAMILIES)])
      .toEqual(['sonnet']);
  });

  it('leaves a moving alias with no pinned version listed unmarked', () => {
    // Its name alone reads fine; marking it would put "latest" on most rows.
    expect(latestAliasIds(['mindshub_air', 'sonnet', 'fable'], FAMILIES).size).toBe(0);
  });

  it('marks only the alias at the top of a chain, never a pinned version', () => {
    const chain = { sonnet: 'sonnet', 'sonnet-4-5': 'sonnet', 'sonnet-4-1': 'sonnet-4-5' };
    expect([...latestAliasIds(['sonnet', 'sonnet-4-5', 'sonnet-4-1'], chain)]).toEqual(['sonnet']);
  });

  it('marks nothing for a pin whose head is not in the list', () => {
    expect(latestAliasIds(['sonnet-5-5'], FAMILIES).size).toBe(0);
    expect(latestAliasIds(['sonnet-4-5'], { 'sonnet-4-5': 'sonet' }).size).toBe(0);
  });

  it('marks nothing the families map does not describe (BYOK, older servers)', () => {
    expect(latestAliasIds(['claude-sonnet-4-5', 'claude-sonnet-4-5-20250929'], FAMILIES).size).toBe(0);
    expect(latestAliasIds(['sonnet', 'sonnet-5-5'], {}).size).toBe(0);
    expect(latestAliasIds(['sonnet', 'sonnet-5-5'], null).size).toBe(0);
  });
});

/* ENG-4186: a model outside the org's plan, with a wallet that cannot pay. */
describe('model_not_in_tier rows', () => {
  const ENABLED = { glm: false, opus: false, air: true };
  const REASONS = { glm: 'model_not_in_tier', opus: 'model_not_in_tier' };
  const COVERED = { glm: 'plus', opus: 'pro', air: 'free' };

  it('is a recognized reason, so it no longer falls back to Needs credits', () => {
    expect(knownModelDisabledReasons({ glm: 'model_not_in_tier', x: 'window_allowance_exhausted', y: 'nope' }))
      .toEqual({ glm: 'model_not_in_tier', x: 'window_allowance_exhausted' });
    expect(isModelNotInTier(ENABLED, REASONS, 'glm')).toBe(true);
    expect(isModelNotInTier({ glm: true }, REASONS, 'glm')).toBe(false);
  });

  it('is locked (funds lift it) and tier-locked (so does a plan), tagged with the covering tier', () => {
    expect(unavailableModelFields(ENABLED, REASONS, 'opus', COVERED)).toEqual({
      disabled: true,
      locked: true,
      tierLocked: true,
      requiredTier: 'pro',
      tag: 'Needs Pro',
      title: "Your plan's allowance doesn't cover this model. Upgrade, or add credits to use it at API rates.",
    });
    expect(unavailableModelFields(ENABLED, REASONS, 'glm', COVERED).tag).toBe('Needs Plus');
  });

  it('without coverage data, names no tier', () => {
    const fields = unavailableModelFields(ENABLED, REASONS, 'glm');
    expect(fields.requiredTier).toBeUndefined();
    expect(fields.tag).toBe('Needs upgrade');
  });

  it('narrows the coverage relay to known tiers', () => {
    expect(knownModelCoveredByTier({ a: 'plus', b: 'ultra', c: null, d: 'free' })).toEqual({ a: 'plus', d: 'free' });
    expect(knownModelCoveredByTier(['plus'])).toEqual({});
    expect(knownModelCoveredByTier(null)).toEqual({});
  });
});

describe('router models (MindsHub auto)', () => {
  it('reads router ids from routerModels, else auto served by mindshub', () => {
    expect(isRouterModel('auto', { routerModels: ['auto'] })).toBe(true);
    expect(isRouterModel('smart', { routerModels: ['smart'] })).toBe(true);
    // Older server: no routerModels.
    expect(isRouterModel('auto', { modelProviders: { auto: 'mindshub' } })).toBe(true);
    expect(isRouterModel('auto', { modelProviders: { auto: 'openai' } })).toBe(false);
    expect(isRouterModel('auto', {})).toBe(false);
    expect(isRouterModel('sonnet', { routerModels: ['auto'] })).toBe(false);
  });

  it('lets Claude Code run only one fixed model', () => {
    const meta = { routerModels: ['auto'] };
    expect(isClaudeCodeModel('sonnet', meta)).toBe(true);
    expect(isClaudeCodeModel('auto', meta)).toBe(false);
    expect(isClaudeCodeModel(MODEL_ROUTER_ID, meta)).toBe(false);
    expect(isClaudeCodeModel('', meta)).toBe(false);
    expect(isClaudeCodeModel(undefined)).toBe(false);
  });

  it('filters router ids out, or moves them to the front', () => {
    const meta = { routerModels: ['auto'] };
    expect(withoutRouterModels(['sonnet', 'auto', 'mindshub_air'], meta)).toEqual(['sonnet', 'mindshub_air']);
    expect(routerModelsFirst(['sonnet', 'mindshub_air', 'auto'], meta)).toEqual(['auto', 'sonnet', 'mindshub_air']);
    expect(routerModelsFirst(['sonnet', 'mindshub_air'], meta)).toEqual(['sonnet', 'mindshub_air']);
  });

  it("filters router entries out of Code's model list", () => {
    const models = [{ id: 'sonnet' }, { id: 'auto' }, { id: 'smart' }];
    expect(withoutRouterModelEntries(models, { routerModels: ['auto', 'smart'] })).toEqual([{ id: 'sonnet' }]);
    expect(withoutRouterModelEntries(models, { modelProviders: { auto: 'mindshub' } }))
      .toEqual([{ id: 'sonnet' }, { id: 'smart' }]);
    expect(withoutRouterModelEntries(null)).toEqual([]);
  });

  it('sections auto under MindsHub, ahead of the other makers', () => {
    const groups = groupModelOptions([
      { value: 'sonnet', label: 'Claude Sonnet 5', provider: 'anthropic' },
      { value: 'auto', label: 'Auto', provider: 'mindshub' },
      { value: 'mindshub_air', label: 'MindsHub Air' },
    ]);
    expect(groups[0].key).toBe('mindshub');
    expect(groups[0].items.map((o) => o.value)).toEqual(['auto', 'mindshub_air']);
  });

  it('gives a router row the MindsHub mark and an info tooltip', () => {
    expect(routerModelFields()).toEqual({
      maker: 'mindshub',
      info: 'Picks the best model for each task',
      description: 'Picks the best model for each task',
    });
  });
});
