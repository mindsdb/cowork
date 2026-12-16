import { describe, expect, it } from 'vitest';
import { buildModelPickerOptions, modelRouterDetail, modelRouterModelId, modelRouterStatus, offeredModelId, offeredModels, sendableModelPick, shownModelPick, splitRouterOptions, withModelPickerFallback, zdrBlockedPick } from './modelPickerOptions';
import { host } from '../../platform/host';
import { MODEL_ROUTER_ID } from './modelCatalog';

describe('buildModelPickerOptions', () => {
  it('produces the same provider, family order, and wallet metadata for every picker', () => {
    const models = [
      { id: 'sonnet-4-5', name: 'Claude Sonnet 4.5' },
      { id: 'mindshub_air', name: 'MindsHub Air' },
      { id: 'sonnet', name: 'Claude Sonnet 5' },
    ];

    expect(buildModelPickerOptions(models, {
      modelProviders: { mindshub_air: 'openai', sonnet: 'anthropic', 'sonnet-4-5': 'anthropic' },
      modelFamilies: { mindshub_air: 'mindshub_air', sonnet: 'sonnet', 'sonnet-4-5': 'sonnet' },
      modelEnabled: { mindshub_air: true, sonnet: false, 'sonnet-4-5': false },
    })).toEqual([
      { value: 'mindshub_air', label: 'MindsHub Air', provider: 'openai' },
      {
        value: 'sonnet',
        label: 'Claude Sonnet 5',
        disabled: true,
        locked: true,
        tag: 'Needs credits',
        note: 'latest',
        provider: 'anthropic',
      },
      {
        value: 'sonnet-4-5',
        label: 'Claude Sonnet 4.5',
        disabled: true,
        locked: true,
        tag: 'Needs credits',
        provider: 'anthropic',
      },
    ]);
  });

  it('tags a row an admin restricted, with no credits route, while wallet rows keep Needs credits', () => {
    const models = [
      { id: 'mindshub_air', name: 'MindsHub Air' },
      { id: 'opus', name: 'Claude Opus 5' },
      { id: 'fable', name: 'Claude Fable 5' },
      { id: 'sonnet', name: 'Claude Sonnet 5' },
    ];
    const options = buildModelPickerOptions(models, {
      modelEnabled: { mindshub_air: true, opus: false, fable: false, sonnet: false },
      // sonnet has no reason: an older server, or one the map missed.
      modelDisabledReasons: { opus: 'model_restricted', fable: 'wallet_empty' },
    });
    const byValue = Object.fromEntries(options.map((o) => [o.value, o]));
    expect(byValue.opus).toEqual({
      value: 'opus',
      label: 'Claude Opus 5',
      disabled: true,
      restricted: true,
      tag: 'Restricted',
      title: 'An admin in your organization restricted this model.',
    });
    expect(byValue.fable).toEqual({ value: 'fable', label: 'Claude Fable 5', disabled: true, locked: true, tag: 'Needs credits' });
    expect(byValue.sonnet).toEqual({ value: 'sonnet', label: 'Claude Sonnet 5', disabled: true, locked: true, tag: 'Needs credits' });
    expect(byValue.mindshub_air).toEqual({ value: 'mindshub_air', label: 'MindsHub Air' });
  });

  it('tags a row a spent budget stops as Budget reached, with no credits route', () => {
    const options = buildModelPickerOptions([
      { id: 'mindshub_air', name: 'MindsHub Air' },
      { id: 'opus', name: 'Claude Opus 5' },
    ], {
      modelEnabled: { mindshub_air: true, opus: false },
      modelDisabledReasons: { opus: 'budget_exceeded' },
    });
    expect(options.find((o) => o.value === 'opus')).toEqual({
      value: 'opus',
      label: 'Claude Opus 5',
      disabled: true,
      budgetReached: true,
      tag: 'Budget reached',
      title: "A budget covering this model is used up. An administrator can raise it in Budgets.",
    });
  });

  it('notes "latest" on a moving alias beside its pinned version, leaving every label bare', () => {
    // The moving alias is named by its line only, so next to its pinned twin it
    // reads as a duplicate unless it says it moves. The note stays out of `label`,
    // which the closed trigger shows and the search matches.
    const options = buildModelPickerOptions([
      { id: 'mindshub_air', name: 'MindsHub Air' },
      { id: 'sonnet', name: 'Claude Sonnet' },
      { id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' },
    ], {
      modelFamilies: { mindshub_air: 'mindshub_air', sonnet: 'sonnet', 'sonnet-5-5': 'sonnet' },
    });
    const byValue = Object.fromEntries(options.map((o) => [o.value, o]));
    expect(byValue.sonnet).toEqual({ value: 'sonnet', label: 'Claude Sonnet', note: 'latest' });
    expect(byValue['sonnet-5-5']).toEqual({ value: 'sonnet-5-5', label: 'Claude Sonnet 5.5' });
    expect(byValue.mindshub_air).toEqual({ value: 'mindshub_air', label: 'MindsHub Air' });
  });

  it('keeps an unannotated catalog usable', () => {
    expect(buildModelPickerOptions([{ id: 'custom', name: 'Custom model' }])).toEqual([
      { value: 'custom', label: 'Custom model' },
    ]);
  });
});

describe('withModelPickerFallback', () => {
  it('keeps the configured model usable when the live catalog is empty', () => {
    expect(withModelPickerFallback([], 'gpt-5.6-sol', 'GPT 5.6 Sol')).toEqual([
      { id: 'gpt-5.6-sol', name: 'GPT 5.6 Sol' },
    ]);
  });

  it('does not duplicate a model already present in the live catalog', () => {
    const models = [{ id: 'gpt-5.6-sol', name: 'GPT 5.6 Sol' }];
    expect(withModelPickerFallback(models, 'gpt-5.6-sol')).toEqual(models);
  });
});

describe('offeredModels', () => {
  const models = [
    { id: 'gpt-5.6-luna', name: 'GPT 5.6 Luna' },
    { id: 'opus-5-5', name: 'Opus 5.5' },
    { id: 'gpt-luna-5-6', name: 'GPT Luna 5.6' },
  ];

  it('leaves out each model the catalog lists as not enabled', () => {
    expect(offeredModels(models, { 'gpt-5.6-luna': true, 'opus-5-5': true, 'gpt-luna-5-6': false }))
      .toEqual(models.slice(0, 2));
  });

  it('keeps a model the catalog says nothing about', () => {
    expect(offeredModels(models, { 'gpt-luna-5-6': false })).toEqual(models.slice(0, 2));
  });

  it('offers nothing before the catalog loads', () => {
    expect(offeredModels(undefined, undefined)).toEqual([]);
  });
});

describe('offeredModelId', () => {
  const offered = [{ id: 'gpt-5.6-luna', name: 'GPT 5.6 Luna' }, { id: 'opus-5-5', name: 'Opus 5.5' }];

  it('keeps an offered model', () => {
    expect(offeredModelId('opus-5-5', offered)).toBe('opus-5-5');
  });

  it("sends a model the picker no longer offers as the operator's own", () => {
    expect(offeredModelId('gpt-luna-5-6', offered)).toBe(MODEL_ROUTER_ID);
    expect(offeredModelId('opus-5-5', [])).toBe(MODEL_ROUTER_ID);
  });

  it('keeps no model, and the operator row, as they are', () => {
    expect(offeredModelId(null, offered)).toBeNull();
    expect(offeredModelId(undefined, offered)).toBeNull();
    expect(offeredModelId(MODEL_ROUTER_ID, [])).toBe(MODEL_ROUTER_ID);
  });
});

describe('sendableModelPick', () => {
  const models = [{ id: 'gpt-5.6-luna', name: 'GPT 5.6 Luna' }, { id: 'opus-5-5', name: 'Opus 5.5' }];
  // What a refetch of recommended-models holds once ZDR turns on: the refused model blocked for ZDR.
  const zdrBlocked = { modelEnabled: { 'opus-5-5': false }, modelDisabledReasons: { 'opus-5-5': 'zdr_restricted' } };

  it('sends a pinned model ZDR now blocks as Model Router, with or without a picker', () => {
    expect(sendableModelPick('opus-5-5', { pickerMode: 'off', models, ...zdrBlocked })).toBe(MODEL_ROUTER_ID);
    expect(sendableModelPick('opus-5-5', { pickerMode: 'open', models, ...zdrBlocked })).toBe(MODEL_ROUTER_ID);
  });

  it('keeps the pin until the refetch reports the block', () => {
    expect(sendableModelPick('opus-5-5', { pickerMode: 'off', models })).toBe('opus-5-5');
    expect(sendableModelPick('gpt-5.6-luna', { pickerMode: 'off', models, ...zdrBlocked })).toBe('gpt-5.6-luna');
  });

  it('leaves a model locked for another reason to its own card', () => {
    const credits = { modelEnabled: { 'opus-5-5': false }, modelDisabledReasons: { 'opus-5-5': 'wallet_empty' } };
    expect(sendableModelPick('opus-5-5', { pickerMode: 'off', models, ...credits })).toBe('opus-5-5');
  });

  it("follows the operator's picker otherwise, and keeps no model as none", () => {
    expect(sendableModelPick('gone', { pickerMode: 'open', models })).toBe(MODEL_ROUTER_ID);
    expect(sendableModelPick(null, { pickerMode: 'off', models, ...zdrBlocked })).toBeNull();
  });
});

describe('shownModelPick', () => {
  const zdrBlocked = { modelEnabled: { 'opus-5-5': false }, modelDisabledReasons: { 'opus-5-5': 'zdr_restricted' } };
  const router = { id: MODEL_ROUTER_ID, name: 'Model Router' };
  const opus = { id: 'opus-5-5', name: 'Opus 5.5' };

  it('shows Model Router for a pick ZDR rules out, as the send does', () => {
    expect(shownModelPick(opus, zdrBlocked, router)).toBe(router);
    expect(sendableModelPick(opus.id, { pickerMode: 'off', ...zdrBlocked })).toBe(router.id);
  });

  it('shows the pick otherwise, including one locked for credits', () => {
    expect(shownModelPick(opus, {}, router)).toBe(opus);
    expect(shownModelPick(opus, { modelEnabled: { 'opus-5-5': false }, modelDisabledReasons: { 'opus-5-5': 'wallet_empty' } }, router)).toBe(opus);
    expect(shownModelPick(router, zdrBlocked, router)).toBe(router);
    expect(shownModelPick(null, zdrBlocked, router)).toBeNull();
  });
});

describe('zdrBlockedPick', () => {
  it('is a pick MindsHub lists as closed for ZDR', () => {
    expect(zdrBlockedPick('opus-5-5', { modelEnabled: { 'opus-5-5': false }, modelDisabledReasons: { 'opus-5-5': 'zdr_restricted' } })).toBe(true);
    expect(zdrBlockedPick('opus-5-5', { modelEnabled: { 'opus-5-5': true } })).toBe(false);
    expect(zdrBlockedPick(null, {})).toBe(false);
  });
});

describe('modelRouterModelId', () => {
  const astra = { id: 'gpt-6-astra', name: 'GPT-6 Astra' };
  const air = { id: 'mindshub_air', name: 'MindsHub Air' };
  const models = [air, astra];
  const meta = { planningProvider: 'minds-cloud', planningModel: astra.id };

  it('is the planning model while it can run', () => {
    expect(modelRouterModelId(models, { ...meta, modelEnabled: { [air.id]: true, [astra.id]: true } })).toBe(astra.id);
    expect(modelRouterModelId(models, { ...meta, planningModel: `latest:${astra.id}` })).toBe(astra.id);
  });

  it('is the model that answers instead when the planning model is locked or not served', () => {
    expect(modelRouterModelId(models, { ...meta, modelEnabled: { [astra.id]: false, [air.id]: true } })).toBe(air.id);
    expect(modelRouterModelId(models, { ...meta, modelEnabled: { [air.id]: true } })).toBe(air.id);
  });

  it('is nothing when no model can run, or none is known yet', () => {
    expect(modelRouterModelId(models, { ...meta, modelEnabled: { [astra.id]: false, [air.id]: false } })).toBeNull();
    expect(modelRouterModelId([], meta)).toBeNull();
    expect(modelRouterModelId(models, {})).toBeNull();
  });
});

describe('modelRouterDetail', () => {
  const astra = { id: 'gpt-6-astra', name: 'GPT-6 Astra' };
  const air = { id: 'mindshub_air', name: 'MindsHub Air' };
  const models = [air, astra];
  const efforts = { [astra.id]: { efforts: ['low', 'medium', 'high'], default: 'high' } };

  it('names the planning model and the effort saved beside it', () => {
    expect(modelRouterDetail(models, {
      planningModel: astra.id, modelEfforts: efforts, planningReasoningEffort: 'medium',
    })).toBe('GPT-6 Astra · Medium');
  });

  it("falls back to the model's own default effort when none is saved, or the saved one isn't offered", () => {
    expect(modelRouterDetail(models, { planningModel: astra.id, modelEfforts: efforts })).toBe('GPT-6 Astra · High');
    expect(modelRouterDetail(models, {
      planningModel: astra.id, modelEfforts: efforts, planningReasoningEffort: 'xhigh',
    })).toBe('GPT-6 Astra · High');
  });

  it('names a model with no effort levels alone', () => {
    expect(modelRouterDetail(models, { planningModel: air.id, modelEfforts: efforts })).toBe('MindsHub Air');
  });

  it("says why the planning model can't run instead of an effort", () => {
    const enabled = { [astra.id]: false };
    expect(modelRouterDetail(models, {
      planningModel: astra.id, modelEfforts: efforts, planningReasoningEffort: 'medium', modelEnabled: enabled,
    })).toBe('GPT-6 Astra · Needs credits');
    expect(modelRouterDetail(models, {
      planningModel: astra.id, modelEnabled: enabled, modelDisabledReasons: { [astra.id]: 'model_restricted' },
    })).toBe('GPT-6 Astra · Restricted');
    expect(modelRouterDetail(models, {
      planningModel: astra.id, modelEnabled: enabled, modelDisabledReasons: { [astra.id]: 'budget_exceeded' },
    })).toBe('GPT-6 Astra · Budget reached');
  });

  it('names the model that answers instead when another one can still run, in the map\'s order', () => {
    const locked = { [astra.id]: false, [air.id]: true };
    expect(modelRouterDetail(models, {
      planningModel: astra.id, modelEfforts: efforts, planningReasoningEffort: 'medium', modelEnabled: locked,
    })).toBe('MindsHub Air · GPT-6 Astra needs credits');
    const blaze = { id: 'mindshub_blaze', name: 'MindsHub Blaze' };
    expect(modelRouterDetail([air, blaze, astra], {
      planningModel: astra.id, modelEnabled: { [astra.id]: false, [blaze.id]: true, [air.id]: true },
    })).toBe('MindsHub Blaze · GPT-6 Astra needs credits');
  });

  it('says why in the fallback line for a restricted or over-budget model', () => {
    const locked = { [astra.id]: false, [air.id]: true };
    expect(modelRouterDetail(models, {
      planningModel: astra.id, modelEnabled: locked, modelDisabledReasons: { [astra.id]: 'model_restricted' },
    })).toBe('MindsHub Air · GPT-6 Astra is restricted');
    expect(modelRouterDetail(models, {
      planningModel: astra.id, modelEnabled: locked, modelDisabledReasons: { [astra.id]: 'budget_exceeded' },
    })).toBe('MindsHub Air · GPT-6 Astra is over budget');
  });

  it('warns whenever the Settings model cannot run as it is, and only then', () => {
    const meta = { planningModel: astra.id, modelEnabled: { [air.id]: true, [astra.id]: false } };
    expect(modelRouterStatus(models, meta)).toEqual({ text: 'MindsHub Air · GPT-6 Astra needs credits', warning: true });
    expect(modelRouterStatus(models, { ...meta, modelEnabled: { [astra.id]: false } }))
      .toEqual({ text: 'GPT-6 Astra · Needs credits', warning: true });
    expect(modelRouterStatus(models, { ...meta, modelEnabled: { [astra.id]: true } })?.warning).toBe(false);
  });

  it('never names a router model as the one that answers', () => {
    const auto = { id: 'auto', name: 'Auto' };
    const enabled = { [auto.id]: true, [astra.id]: false, [air.id]: true };
    expect(modelRouterDetail([auto, ...models], {
      planningModel: astra.id, modelEnabled: enabled, routerModels: [auto.id],
    })).toBe('MindsHub Air · GPT-6 Astra needs credits');
    // An older server sends no routerModels: auto on mindshub still counts.
    expect(modelRouterDetail([auto, ...models], {
      planningModel: astra.id, modelEnabled: enabled, modelProviders: { [auto.id]: 'mindshub' },
    })).toBe('MindsHub Air · GPT-6 Astra needs credits');
    expect(modelRouterDetail([auto, ...models], {
      planningModel: astra.id, modelEnabled: { [auto.id]: true, [astra.id]: false }, routerModels: [auto.id],
    })).toBe('GPT-6 Astra · Needs credits');
  });

  it('never names an image model as the one that answers', () => {
    expect(modelRouterDetail(models, {
      planningModel: astra.id, modelEnabled: { 'gpt-image-2': true, [astra.id]: false },
    })).toBe('GPT-6 Astra · Needs credits');
  });

  it('inside the mobile app, says Unavailable rather than naming a purchase', () => {
    host.isMobileShell = true;
    try {
      expect(modelRouterDetail(models, {
        planningModel: astra.id, modelEnabled: { [astra.id]: false },
      })).toBe('GPT-6 Astra · Unavailable');
      expect(modelRouterDetail(models, {
        planningModel: astra.id, modelEnabled: { [astra.id]: false, [air.id]: true },
      })).toBe('MindsHub Air · GPT-6 Astra is unavailable');
    } finally {
      host.isMobileShell = false;
    }
  });

  it("names the task's own effort pick, which the server applies over Settings", () => {
    const meta = { planningModel: astra.id, modelEfforts: efforts, planningReasoningEffort: 'medium', modelEnabled: { [astra.id]: true } };
    expect(modelRouterDetail(models, meta, 'high')).toBe('GPT-6 Astra · High');
    expect(modelRouterDetail(models, meta, 'xhigh')).toBe('GPT-6 Astra · Medium');
    expect(modelRouterDetail(models, meta, '')).toBe('GPT-6 Astra · Medium');
  });

  it("names a surface's own request default over Settings, unless a pick was made", () => {
    const meta = { planningModel: astra.id, modelEfforts: efforts, planningReasoningEffort: 'low', modelEnabled: { [astra.id]: true } };
    expect(modelRouterDetail(models, meta, null, 'medium')).toBe('GPT-6 Astra · Medium');
    expect(modelRouterDetail(models, meta, 'high', 'medium')).toBe('GPT-6 Astra · High');
    expect(modelRouterDetail(models, meta, null, 'xhigh')).toBe('GPT-6 Astra · High');
    expect(modelRouterDetail(models, meta)).toBe('GPT-6 Astra · Low');
  });

  it('shows a planning model missing from the catalog by its id', () => {
    expect(modelRouterDetail(models, { planningModel: 'my-custom-model' })).toBe('my-custom-model');
  });

  it('shows nothing with no planning model, or before the catalog loads', () => {
    expect(modelRouterDetail(models, {})).toBeNull();
    expect(modelRouterDetail([], { planningModel: astra.id })).toBeNull();
  });
});

describe('modelRouterDetail on a stored pin MindsHub does not serve', () => {
  const astra = { id: 'gpt-6-astra', name: 'GPT-6 Astra' };
  const air = { id: 'mindshub_air', name: 'MindsHub Air' };
  const models = [air, astra];
  const minds = { planningProvider: 'minds-cloud' };

  it('probes a latest: pin bare, by name, and follows its availability', () => {
    expect(modelRouterDetail(models, {
      ...minds, planningModel: 'latest:gpt-6-astra', modelEnabled: { [astra.id]: true, [air.id]: true },
    })).toBe('GPT-6 Astra');
    expect(modelRouterDetail(models, {
      ...minds, planningModel: 'latest:gpt-6-astra', modelEnabled: { [astra.id]: false, [air.id]: true },
    })).toBe('MindsHub Air · GPT-6 Astra needs credits');
  });

  it('names the model that answers instead of an id the availability map does not list', () => {
    expect(modelRouterDetail(models, {
      ...minds, planningModel: 'claude-opus-4-8', modelEnabled: { [astra.id]: true, [air.id]: true },
    })).toBe('GPT-6 Astra · claude-opus-4-8 is unavailable');
  });

  it('never sends a model on your own key to the MindsHub fallback', () => {
    expect(modelRouterDetail(models, {
      planningProvider: 'openai', planningModel: astra.id, modelEnabled: { [air.id]: true, [astra.id]: false },
      modelDisabledReasons: { [astra.id]: 'wallet_empty' },
    })).toBe('GPT-6 Astra');
  });

  it('keeps an id it cannot judge: on your own provider, or with no availability map', () => {
    expect(modelRouterDetail(models, {
      planningProvider: 'anthropic', planningModel: 'claude-opus-4-8', modelEnabled: { [air.id]: true },
    })).toBe('claude-opus-4-8');
    expect(modelRouterDetail(models, { ...minds, planningModel: 'claude-opus-4-8', modelEnabled: {} }))
      .toBe('claude-opus-4-8');
  });
});

describe('buildModelPickerOptions with a router model', () => {
  const models = [
    { id: 'sonnet', name: 'Claude Sonnet 5' },
    { id: 'mindshub_air', name: 'MindsHub Air' },
    { id: 'auto', name: 'Auto' },
  ];

  it('lists auto first, with the MindsHub mark and a description', () => {
    const options = buildModelPickerOptions(models, {
      modelProviders: { sonnet: 'anthropic', auto: 'mindshub' },
      routerModels: ['auto'],
    });
    expect(options.map((o) => o.value)).toEqual(['auto', 'sonnet', 'mindshub_air']);
    expect(options[0]).toEqual({
      value: 'auto',
      label: 'Auto',
      provider: 'mindshub',
      maker: 'mindshub',
      info: 'Picks the best model for each task',
      description: 'Picks the best model for each task',
    });
    expect(options[1]).not.toHaveProperty('description');
  });

  it('treats auto on mindshub as a router when the server sends no routerModels', () => {
    const options = buildModelPickerOptions(models, { modelProviders: { auto: 'mindshub' } });
    expect(options[0]).toMatchObject({ value: 'auto', maker: 'mindshub' });
  });
});

describe('splitRouterOptions', () => {
  it('separates router rows from the rest, keeping order', () => {
    const options = [{ value: 'auto' }, { value: 'sonnet' }, { value: 'air' }];
    expect(splitRouterOptions(options, { routerModels: ['auto'] }))
      .toEqual([[{ value: 'auto' }], [{ value: 'sonnet' }, { value: 'air' }]]);
    expect(splitRouterOptions(options, {})).toEqual([[], options]);
  });
});
