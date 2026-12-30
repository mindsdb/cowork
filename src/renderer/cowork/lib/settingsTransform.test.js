import { describe, it, expect } from 'vitest';
import {
  resolveVideoModel, normalizeVideoProfile, videoProfileOf, VIDEO_PROFILE_DEFAULTS, VIDEO_DURATION_MAX, VIDEO_DURATION_MIN, VIDEO_RATIOS,
  decisionModelsOf,
  resolveRoleModel,
  resolveModelPickerValue,
  buildModelOptions,
  diffSettingsForWrite,
  committedSettingsPatch,
  effectiveRoleModel,
  effectiveRoleProvider,
  routerPlanningModel,
  recommendedModelOptions,
  mergeRecommendedModels,
  clampBudgetValue,
  clampBudgets,
  BUDGET_FIELDS,
  budgetSpec,
  isBudgetUnlimited,
  resolveBudgetRestore,
  toDisplayUnits,
  toNaturalUnits,
  formatCount,
  modelLabel,
  transformSettingsRows,
  routerRoleSubtitle,
  jevOffForZdr,
  zdrUnknown,
  resolveImageModel,
  IMAGE_MODEL_FALLBACK,
  showJevSwitch,
  showRouterRoleRow,
  jevClassifySwitch,
  SETTINGS_KEY_MAP,
} from './settingsTransform';
import { modelRouterDetail } from './modelPickerOptions';

describe('favicon settings translation', () => {
  it('round-trips the image, commits it, and writes an empty removal', () => {
    const favicon = 'data:image/png;base64,aWNvbg==';
    expect(transformSettingsRows([{ key: 'favicon', value: favicon, is_sensitive: false }]).favicon).toBe(favicon);
    expect(diffSettingsForWrite({ favicon }, { favicon: '' })).toEqual({ favicon });
    expect(committedSettingsPatch({ favicon }, ['favicon'])).toEqual({ favicon });
    expect(diffSettingsForWrite({ favicon: '' }, { favicon })).toEqual({ favicon: '' });
    expect(diffSettingsForWrite({ favicon }, { favicon })).toEqual({});
  });
});

describe('shared browser settings', () => {
  it('maps only the switch and the approvals choice', () => {
    const browserKeys = Object.keys(SETTINGS_KEY_MAP).filter((key) => key.startsWith('browser_'));
    expect(browserKeys).toEqual(['browser_enabled', 'browser_approve_steps', 'browser_only_when_needed', 'browser_approve_steps_off_at']);
  });

  it('round-trips Only show the browser when needed as a server setting', () => {
    expect(transformSettingsRows([{ key: 'browser_only_when_needed', value: 'false' }]).browserOnlyWhenNeeded).toBe(false);
    expect(transformSettingsRows([{ key: 'learn_from_sites', value: 'false' }]).learnFromSites).toBe(false);
    expect(diffSettingsForWrite({ learnFromSites: false }, { learnFromSites: true })).toEqual({ learn_from_sites: 'false' });
    expect(diffSettingsForWrite({ browserOnlyWhenNeeded: false }, { browserOnlyWhenNeeded: true }))
      .toEqual({ browser_only_when_needed: 'false' });
  });

  it('round-trips Approve browser steps as a server setting', () => {
    expect(transformSettingsRows([{ key: 'browser_approve_steps', value: 'false' }]).browserApproveSteps).toBe(false);
    expect(transformSettingsRows([{ key: 'browser_approve_steps', value: 'True' }]).browserApproveSteps).toBe(true);
    expect(diffSettingsForWrite({ browserApproveSteps: false }, { browserApproveSteps: true }))
      .toEqual({ browser_approve_steps: 'false' });
  });

  /* The server stamps when approvals last went off, by its clock; the app
     reads it to approve only steps held after it, and never writes it. */
  it('reads when approvals went off, and never writes it back', () => {
    expect(transformSettingsRows([{ key: 'browser_approve_steps_off_at', value: '1700000000123' }]).browserApproveStepsOffAt)
      .toBe('1700000000123');
    expect(diffSettingsForWrite({ browserApproveStepsOffAt: '1' }, { browserApproveStepsOffAt: '1700000000123' })).toEqual({});
    expect(committedSettingsPatch({ browserApproveStepsOffAt: '1' }, ['browser_approve_steps_off_at'])).toEqual({});
  });

  /* Each write of approvals off moves the server's stamp past the cards
     waiting then, so a card's Skip approvals must reach it even when this
     tab already reads approvals off; and turning them back on from a card
     is never dropped as unchanged from a stale read. */
  it('writes the approvals switch as given, whatever this tab last read', () => {
    expect(diffSettingsForWrite({ browserApproveSteps: false }, { browserApproveSteps: false })).toEqual({ browser_approve_steps: 'false' });
    expect(diffSettingsForWrite({ browserApproveSteps: false }, {})).toEqual({ browser_approve_steps: 'false' });
    expect(diffSettingsForWrite({ browserApproveSteps: true }, { browserApproveSteps: true })).toEqual({ browser_approve_steps: 'true' });
    // Only a real switch value: a missing one is never written.
    expect(diffSettingsForWrite({ browserApproveSteps: undefined }, {})).toEqual({});
    // Other switches still skip an unchanged value.
    expect(diffSettingsForWrite({ browserOnlyWhenNeeded: false }, { browserOnlyWhenNeeded: false })).toEqual({});
  });

  it('reads no server address, key, proxy switch or city from the settings rows', () => {
    const rows = [
      { key: 'browser_enabled', value: 'false', is_sensitive: false },
      { key: 'browser_mode', value: 'standalone', is_sensitive: false },
      { key: 'browser_service_url', value: 'https://browser.example.com', is_sensitive: false },
      { key: 'browser_service_api_key', value: '***', is_sensitive: true },
      { key: 'browser_proxy', value: 'false', is_sensitive: false },
      { key: 'browser_city', value: 'us-x', is_sensitive: false },
    ];
    const settings = transformSettingsRows(rows);
    expect(settings).not.toHaveProperty('browserMode');
    expect(settings).not.toHaveProperty('browserServiceUrl');
    expect(settings).not.toHaveProperty('browserServiceApiKey');
    expect(settings).not.toHaveProperty('browserProxy');
    expect(settings).not.toHaveProperty('browserCity');
  });
});

describe('keep-awake setting translation', () => {
  it('reads the server row and writes the opt-out back to it', () => {
    expect(transformSettingsRows([{ key: 'schedule_keep_awake', value: false }]).scheduleKeepAwake).toBe(false);
    expect(diffSettingsForWrite({ scheduleKeepAwake: false }, { scheduleKeepAwake: true }))
      .toEqual({ schedule_keep_awake: 'false' });
    expect(committedSettingsPatch({ scheduleKeepAwake: false }, ['schedule_keep_awake']))
      .toEqual({ scheduleKeepAwake: false });
  });
});

describe('scheduled-run notification settings translation', () => {
  const served = { scheduleNotifyFailed: true, scheduleNotifySucceeded: false };

  it('reads both server rows and writes a change back to them', () => {
    const settings = transformSettingsRows([
      { key: 'schedule_notify_failed', value: 'False' },
      { key: 'schedule_notify_succeeded', value: 'True' },
    ]);
    expect(settings.scheduleNotifyFailed).toBe(false);
    expect(settings.scheduleNotifySucceeded).toBe(true);
    expect(diffSettingsForWrite({ scheduleNotifyFailed: false, scheduleNotifySucceeded: true }, served))
      .toEqual({ schedule_notify_failed: 'false', schedule_notify_succeeded: 'true' });
    expect(committedSettingsPatch({ scheduleNotifySucceeded: true }, ['schedule_notify_succeeded']))
      .toEqual({ scheduleNotifySucceeded: true });
  });

  it('does not write them to a server that has not served them', () => {
    expect(diffSettingsForWrite({ scheduleNotifyFailed: false }, {})).toEqual({});
  });
});

describe('show_figure_sources translation', () => {
  it('round-trips the switch both ways and commits it', () => {
    expect(transformSettingsRows([{ key: 'show_figure_sources', value: 'False', is_sensitive: false }]).showFigureSources).toBe(false);
    expect(transformSettingsRows([{ key: 'show_figure_sources', value: 'true', is_sensitive: false }]).showFigureSources).toBe(true);
    expect(diffSettingsForWrite({ showFigureSources: false }, { showFigureSources: true })).toEqual({ show_figure_sources: 'false' });
    expect(diffSettingsForWrite({ showFigureSources: true }, { showFigureSources: false })).toEqual({ show_figure_sources: 'true' });
    expect(diffSettingsForWrite({ showFigureSources: true }, { showFigureSources: true })).toEqual({});
    expect(committedSettingsPatch({ showFigureSources: false }, ['show_figure_sources'])).toEqual({ showFigureSources: false });
  });
});

describe('modelLabel', () => {
  it('formats named GPT coding models without a version hyphen', () => {
    expect(modelLabel('gpt-codex')).toBe('GPT Codex');
    expect(modelLabel('gpt-5.6-sol')).toBe('GPT-5.6 Sol');
  });
});

describe('provider probe reasons in the settings blob', () => {
  it('starts every settings load with an empty reasons map beside the status maps', () => {
    const transformed = transformSettingsRows([]);
    expect(transformed.providerStatusReasons).toEqual({});
    expect(transformed.providerStatus).toEqual({});
    expect(transformed.providerStatusDetails).toEqual({});
  });

  it('never writes the reasons back to the server', () => {
    expect(diffSettingsForWrite(
      { providerStatusReasons: { 'minds-cloud': { code: 'rate_limited', resetAt: null } } },
      { providerStatusReasons: {} },
    )).toEqual({});
  });
});

describe('coding-agent settings translation', () => {
  it('round-trips the independent engine and model settings', () => {
    const transformed = transformSettingsRows([
      { key: 'coding_agent_engine', value: 'codex' },
      { key: 'coding_agent_model', value: 'gpt-codex' },
    ]);
    expect(transformed).toMatchObject({ codingAgentEngine: 'codex', codingAgentModel: 'gpt-codex' });
    expect(diffSettingsForWrite(
      { codingAgentEngine: 'codex', codingAgentModel: 'gpt-codex' },
      { codingAgentEngine: 'other', codingAgentModel: 'old' },
    )).toEqual({ coding_agent_engine: 'codex', coding_agent_model: 'gpt-codex' });
  });
});

// The minds-cloud recommended list holds bare aliases — never `latest:`-prefixed.
const MINDS_LIST = ['sonnet', 'opus', 'mindshub_air', 'haiku'];
const ANTHROPIC_LIST = ['claude-opus-4-8', 'claude-sonnet-5'];

describe('resolveRoleModel', () => {
  // Regression: an SSO sign-in writes the role's PROVIDER to minds-cloud
  // server-side without touching the paired model field. providerWasRepointed
  // is false (the provider itself isn't stale — minds-cloud IS configured),
  // so without this substitution the stale Anthropic model rides along
  // unchanged and surfaces as "legacy — re-select a model" for the user to
  // fix by hand, instead of silently landing on the provider's default.
  it('falls back when the provider is already correct but the stored model is from a different provider', () => {
    const model = resolveRoleModel(
      /* providerWasRepointed */ false, 'claude-opus-4-8', MINDS_LIST, /* allowOther */ false, 'mindshub_air',
    );
    expect(model).toBe('mindshub_air');
  });

  it('also falls back when the provider field itself was stale', () => {
    const model = resolveRoleModel(true, 'sonnet', MINDS_LIST, false, 'mindshub_air');
    expect(model).toBe('mindshub_air');
  });

  it('keeps a stored model that is actually listed under the current provider', () => {
    const model = resolveRoleModel(false, 'sonnet', MINDS_LIST, false, 'mindshub_air');
    expect(model).toBe('sonnet');
  });

  it('does not treat an unlisted model as stale for an allowOther (BYOK) provider — it is a legitimate custom id', () => {
    const model = resolveRoleModel(false, 'my-fine-tune-123', ANTHROPIC_LIST, true, 'claude-opus-4-8');
    expect(model).toBe('my-fine-tune-123');
  });

  it('passes an unset stored model straight through (nothing to be stale)', () => {
    const model = resolveRoleModel(false, '', MINDS_LIST, false, 'mindshub_air');
    expect(model).toBe('');
  });
});

describe('resolveModelPickerValue', () => {
  // ─── ENG-739 regression ─────────────────────────────────────────────
  it('surfaces a login-written `latest:` minds-cloud pin as a selectable placeholder, not phantom __custom__', () => {
    const r = resolveModelPickerValue('latest:sonnet', MINDS_LIST, /* allowOther */ false);
    // The bug: this used to be inputMode=true / selectValue='__custom__',
    // which minds-cloud never renders as an <option> → control desyncs →
    // re-picking a model fires no change → "Saved" writes nothing.
    expect(r.inputMode).toBe(false);
    expect(r.showStalePin).toBe(true);
    // selectValue matches the placeholder <option value="__stale__">, so the
    // stored pin is what's shown as "current" and any real pick is a change.
    expect(r.selectValue).toBe('__stale__');
  });

  it('leaves a listed minds-cloud model selected directly (value matches its option)', () => {
    const r = resolveModelPickerValue('mindshub_air', MINDS_LIST, false);
    expect(r).toEqual({
      savedIsCustom: false,
      showStalePin: false,
      inputMode: false,
      selectValue: 'mindshub_air',
    });
  });

  // ─── allowOther providers: free-text mode preserved ─────────────────
  it('routes a not-listed model to free-text (__custom__) for allowOther providers', () => {
    const r = resolveModelPickerValue('my-fine-tune-123', ANTHROPIC_LIST, /* allowOther */ true);
    expect(r.savedIsCustom).toBe(true);
    expect(r.inputMode).toBe(true);
    expect(r.showStalePin).toBe(false);
    expect(r.selectValue).toBe('__custom__');
  });

  it('does not force a stale placeholder for allowOther providers', () => {
    const r = resolveModelPickerValue('latest:sonnet', ANTHROPIC_LIST, true);
    expect(r.showStalePin).toBe(false);
    expect(r.inputMode).toBe(true);
    expect(r.selectValue).toBe('__custom__');
  });

  // ─── forceCustom (user toggled "Other…") ────────────────────────────
  it('honours an explicit "Other…" toggle even when the model is listed', () => {
    const r = resolveModelPickerValue('claude-opus-4-8', ANTHROPIC_LIST, true, /* forceCustom */ true);
    expect(r.inputMode).toBe(true);
    expect(r.selectValue).toBe('__custom__');
  });

  // ─── ENG-739 review: forceCustom must not wedge a non-allowOther provider ─
  it('ignores a lingering forceCustom when the provider does not allow free text', () => {
    // Repro: user toggled "Other…" on Anthropic (forceCustom stays true), then
    // repointed to minds-cloud (allowOther=false) without a provider onChange to
    // reset it. minds-cloud renders neither a __custom__ option nor a text input,
    // so __custom__ would be a blank, unwritable select. Must stay selectable.
    const r = resolveModelPickerValue('mindshub_air', MINDS_LIST, /* allowOther */ false, /* forceCustom */ true);
    expect(r.inputMode).toBe(false);
    expect(r.selectValue).toBe('mindshub_air');
  });

  it('shows the stale placeholder (not __custom__) for a minds-cloud pin even with forceCustom', () => {
    const r = resolveModelPickerValue('latest:sonnet', MINDS_LIST, false, /* forceCustom */ true);
    expect(r.inputMode).toBe(false);
    expect(r.showStalePin).toBe(true);
    expect(r.selectValue).toBe('__stale__');
  });

  // ─── edge cases ─────────────────────────────────────────────────────
  it('treats an unset model as directly selectable (no placeholder, no custom)', () => {
    const r = resolveModelPickerValue('', MINDS_LIST, false);
    expect(r.showStalePin).toBe(false);
    expect(r.inputMode).toBe(false);
    expect(r.selectValue).toBe('');
  });

  it('tolerates a missing/undefined model list', () => {
    const r = resolveModelPickerValue('sonnet', undefined, false);
    expect(r.showStalePin).toBe(true);
    expect(r.selectValue).toBe('__stale__');
  });
});

// ─── ENG-739 self-serve recovery (the whole point of the picker fix) ──
//
// This is the safe recovery path the reviewer asked us to guarantee: rather
// than auto-deleting a `latest:` pin (which we removed as unsafe — a user can
// deliberately set one), a stuck user picks an enabled model and Save writes a
// *real* change. Chains the two pure functions the UI uses so the picker fix is
// proven end-to-end at the client layer.
describe('ENG-739 stale-pin recovery writes the chosen model', () => {
  it('latest:sonnet pin → picking mindshub_air produces a real planning_model write', () => {
    // 1. Picker surfaces the stale pin as a selectable placeholder (not a
    //    phantom __custom__ that would swallow the change).
    const picker = resolveModelPickerValue('latest:sonnet', MINDS_LIST, /* allowOther */ false);
    expect(picker.selectValue).toBe('__stale__');

    // 2. User selects an enabled model; Save diffs against the stored pin and
    //    emits the server-key write. Before the fix the control never fired a
    //    change, so this diff was empty and "Saved" was a no-op.
    const writes = diffSettingsForWrite(
      { planningModel: 'mindshub_air' },
      { planningModel: 'latest:sonnet' },
    );
    expect(writes).toEqual({ planning_model: 'mindshub_air' });
  });

  it('re-selecting the same stale pin writes nothing (no accidental churn)', () => {
    const writes = diffSettingsForWrite(
      { planningModel: 'latest:sonnet' },
      { planningModel: 'latest:sonnet' },
    );
    expect(writes).toEqual({});
  });
});

// ─── buildModelOptions — the <Select> options list paired with the values
// resolveModelPickerValue can return. Every value it can produce
// (curModel, '__stale__', '__custom__') must appear here, or the ENG-739
// invariant ("selectValue always matches a rendered option") breaks again
// one layer up, in the option list rather than the resolved value.
describe('buildModelOptions', () => {
  it('renders a disabled legacy placeholder first when showStalePin is set', () => {
    const options = buildModelOptions('latest:sonnet', MINDS_LIST, false, true);
    expect(options[0]).toEqual({
      value: '__stale__',
      label: 'sonnet (legacy — re-select a model)',
      disabled: true,
      pin: 'top',
    });
  });

  it('omits the legacy placeholder when showStalePin is false', () => {
    const options = buildModelOptions('mindshub_air', MINDS_LIST, false, false);
    expect(options.some((o) => o.value === '__stale__')).toBe(false);
  });

  // A model the wallet can't pay for can't be picked. Picking one used to be
  // allowed, and the turn then ran a different, affordable model, because
  // resolution substitutes a pin it knows the gateway will deny.
  it('lists every model in the recommended list, disabling the needs-credits ones', () => {
    const options = buildModelOptions('sonnet', MINDS_LIST, false, false, { opus: false });
    const byValue = Object.fromEntries(options.map((o) => [o.value, o]));
    expect(byValue.sonnet).toEqual({ value: 'sonnet', label: 'sonnet', disabled: false });
    expect(byValue.opus).toEqual({
      value: 'opus',
      label: 'opus',
      disabled: true,
      // Paired with `disabled` on purpose: closing the row off without this
      // leaves it naming an action it does not offer. ModelSelect turns the
      // flag into the row's "Add credits" button.
      locked: true,
      tag: 'Needs credits',
    });
  });

  // An id the map does not mention is available, which is what keeps every BYOK
  // provider (no availability map at all) and an older gateway (no flag for a
  // model it does serve) pickable.
  it('leaves a model the availability map does not mention selectable', () => {
    const options = buildModelOptions('sonnet', MINDS_LIST, false, false, { opus: false });
    expect(options.find((o) => o.value === 'mindshub_air').disabled).toBe(false);
    expect(buildModelOptions('sonnet', MINDS_LIST, false, false, {})
      .every((o) => o.disabled === false)).toBe(true);
  });

  // An org admin's model rule closes a row as firmly as an empty wallet, but
  // credits cannot open it, so it must not carry the credits route.
  it('tags a row an admin restricted, disabled and not locked, beside a wallet-locked one', () => {
    const options = buildModelOptions('sonnet', MINDS_LIST, false, false,
      { opus: false, haiku: false }, {},
      { modelDisabledReasons: { opus: 'model_restricted', haiku: 'wallet_empty' } });
    const byValue = Object.fromEntries(options.map((o) => [o.value, o]));
    expect(byValue.opus).toEqual({
      value: 'opus',
      label: 'opus',
      disabled: true,
      restricted: true,
      tag: 'Restricted',
      title: 'An admin in your organization restricted this model.',
    });
    expect(byValue.haiku).toEqual({ value: 'haiku', label: 'haiku', disabled: true, locked: true, tag: 'Needs credits' });
    expect(byValue.sonnet).toEqual({ value: 'sonnet', label: 'sonnet', disabled: false });
  });

  it('keeps Needs credits on a disabled row when the server sends no reasons at all', () => {
    const options = buildModelOptions('sonnet', MINDS_LIST, false, false, { opus: false });
    expect(options.find((o) => o.value === 'opus')).toMatchObject({ locked: true, tag: 'Needs credits' });
  });

  // The stored pin is never rewritten, so a wallet that drains leaves the user
  // sitting on a locked model. It still has to render, or the control holds a
  // value with no matching option and silently desyncs.
  it('still renders a locked model that is the stored pin, so the control keeps a matching option', () => {
    const options = buildModelOptions('opus', MINDS_LIST, false, false, { opus: false });
    const opus = options.find((o) => o.value === 'opus');
    expect(opus).toBeTruthy();
    expect(opus.disabled).toBe(true);
  });

  // `locked` rides with `disabled` and never without it. A row closed off with
  // no `locked` flag renders no "Add credits" button, which is how the row ends
  // up telling the user to add credits with nothing to click.
  it('flags every disabled row as locked, and no affordable row', () => {
    const options = buildModelOptions('sonnet', MINDS_LIST, false, false, { opus: false });
    for (const o of options) {
      if (o.value === '__custom__' || o.value === '__stale__') continue;
      expect(!!o.locked).toBe(o.disabled === true);
    }
  });

  it('appends an "Other…" entry only when allowOther is true', () => {
    const withOther = buildModelOptions('claude-opus-4-8', ANTHROPIC_LIST, true, false);
    expect(withOther.at(-1)).toEqual({ value: '__custom__', label: 'Other…', pin: 'bottom' });

    const withoutOther = buildModelOptions('mindshub_air', MINDS_LIST, false, false);
    expect(withoutOther.some((o) => o.value === '__custom__')).toBe(false);
  });

  it('tolerates a missing/undefined model list', () => {
    expect(buildModelOptions('sonnet', undefined, false, false)).toEqual([]);
  });

  it("every selectValue resolveModelPickerValue can return matches a rendered option's value", () => {
    // Stale-pin case.
    const stale = resolveModelPickerValue('latest:sonnet', MINDS_LIST, false);
    const staleOptions = buildModelOptions('latest:sonnet', MINDS_LIST, false, stale.showStalePin);
    expect(staleOptions.map((o) => o.value)).toContain(stale.selectValue);

    // Custom (__custom__) case.
    const custom = resolveModelPickerValue('my-fine-tune-123', ANTHROPIC_LIST, true);
    const customOptions = buildModelOptions('my-fine-tune-123', ANTHROPIC_LIST, true, custom.showStalePin);
    expect(customOptions.map((o) => o.value)).toContain(custom.selectValue);

    // Directly-listed case.
    const listed = resolveModelPickerValue('mindshub_air', MINDS_LIST, false);
    const listedOptions = buildModelOptions('mindshub_air', MINDS_LIST, false, listed.showStalePin);
    expect(listedOptions.map((o) => o.value)).toContain(listed.selectValue);
  });

  // ─── ENG-1049: the picker showed ids derived into names ("Mindshub Air")
  // instead of the policy's own labels ("MindsHub Air"). The label is
  // display-only — `value` stays the alias everything else is keyed on.
  it('prefers MindsHub\'s label over the id-derived one, keeping the id as the value', () => {
    const labels = { mindshub_air: 'MindsHub Air', opus: 'Claude Opus 5' };
    const options = buildModelOptions('sonnet', MINDS_LIST, false, false, {}, labels);
    const byValue = Object.fromEntries(options.map((o) => [o.value, o]));
    expect(byValue.mindshub_air.label).toBe('MindsHub Air');
    expect(byValue.opus.label).toBe('Claude Opus 5');
    // No label published for this one, so the derived form still shows.
    expect(byValue.sonnet.label).toBe('sonnet');
  });

  it('keeps the bare label on a labelled needs-credits model, moving the wallet state to the tag', () => {
    const options = buildModelOptions('sonnet', MINDS_LIST, false, false, { opus: false }, { opus: 'Claude Opus 5' });
    const opus = options.find((o) => o.value === 'opus');
    expect(opus).toEqual({
      value: 'opus',
      label: 'Claude Opus 5',
      disabled: true,
      locked: true,
      tag: 'Needs credits',
    });
  });

  it('labels the legacy placeholder from the label map too', () => {
    const options = buildModelOptions('latest:sonnet', MINDS_LIST, false, true, {}, { sonnet: 'Claude Sonnet 5' });
    expect(options[0].label).toBe('Claude Sonnet 5 (legacy — re-select a model)');
  });
});

// ─── recommendedModelOptions — the composer's model dropdown. Same label
// rule as the Settings picker, or the two disagree about a model's name.
describe('recommendedModelOptions', () => {
  const rec = { 'minds-cloud': ['mindshub_air', 'sonnet'] };

  it('uses MindsHub\'s label when there is one, the derived label otherwise', () => {
    const options = recommendedModelOptions(rec, 'minds-cloud', { mindshub_air: 'MindsHub Air' });
    expect(options).toEqual([
      { id: 'mindshub_air', label: 'MindsHub Air' },
      { id: 'sonnet', label: 'sonnet' },
    ]);
  });

  it('falls back to derived labels with no label map at all', () => {
    expect(recommendedModelOptions(rec, 'minds-cloud')).toEqual([
      { id: 'mindshub_air', label: 'mindshub_air' },
      { id: 'sonnet', label: 'sonnet' },
    ]);
  });

  it('returns [] for a provider with no list', () => {
    expect(recommendedModelOptions(rec, 'anthropic')).toEqual([]);
    expect(recommendedModelOptions(undefined, 'minds-cloud')).toEqual([]);
  });
});

// ─── mergeRecommendedModels — the one rule for folding a
// /settings/recommended-models response into settings. Used by the mount-time
// load and by the picker's on-open refresh, which is the whole point: the
// refresh used to assign the response straight through, so a failed MindsHub
// fetch (still a 200, with empty buckets) emptied the dropdown until restart.
describe('mergeRecommendedModels', () => {
  const held = {
    recommendedModels: { 'minds-cloud': ['mindshub_air', 'sonnet'], anthropic: ['claude-opus-5'] },
    recommendedPair: { 'minds-cloud': ['sonnet', 'haiku', 'kimi'] },
    modelEfforts: { sonnet: { efforts: ['low', 'high'], default: 'high' } },
    modelEnabled: { mindshub_air: true, sonnet: false },
    modelLabels: { mindshub_air: 'MindsHub Air' },
  };

  it('takes the live values when the server has them', () => {
    const merged = mergeRecommendedModels(held, {
      recommendedModels: { 'minds-cloud': ['mindshub_air', 'sonnet', 'opus'] },
      recommendedPair: {},
      modelEfforts: {},
      modelEnabled: { mindshub_air: true, sonnet: true, opus: true },
      modelLabels: { opus: 'Claude Opus 5' },
    });
    expect(merged.recommendedModels['minds-cloud']).toEqual(['mindshub_air', 'sonnet', 'opus']);
    // A top-up unlocking paid models is exactly what the refresh is for.
    expect(merged.modelEnabled).toEqual({ mindshub_air: true, sonnet: true, opus: true });
    expect(merged.modelLabels).toEqual({ opus: 'Claude Opus 5' });
    // Buckets the response left empty keep what we already had.
    expect(merged.recommendedPair).toEqual(held.recommendedPair);
    expect(merged.modelEfforts).toEqual(held.modelEfforts);
  });

  it('keeps the held order on an on-open refresh, appending new ids and dropping gone ones', () => {
    // ENG-1737: the picker refetches as it opens, so the response lands on a
    // list that is already on screen. The server's order can differ between
    // calls (auth served its catalog in two orders); the rows must not move.
    const merged = mergeRecommendedModels(held, {
      recommendedModels: { 'minds-cloud': ['opus', 'sonnet', 'mindshub_air'], anthropic: ['claude-sonnet-5'] },
      recommendedPair: { 'minds-cloud': ['haiku', 'sonnet', 'kimi'] },
    }, { keepOrder: true });
    expect(merged.recommendedModels['minds-cloud']).toEqual(['mindshub_air', 'sonnet', 'opus']);
    // A bucket with nothing in common takes the server's list.
    expect(merged.recommendedModels.anthropic).toEqual(['claude-sonnet-5']);
    // The pair is positional (planning, coding, router): never reordered.
    expect(merged.recommendedPair['minds-cloud']).toEqual(['haiku', 'sonnet', 'kimi']);
  });

  it('takes the server order without keepOrder (the mount-time load)', () => {
    const merged = mergeRecommendedModels(held, {
      recommendedModels: { 'minds-cloud': ['opus', 'sonnet', 'mindshub_air'] },
    });
    expect(merged.recommendedModels['minds-cloud']).toEqual(['opus', 'sonnet', 'mindshub_air']);
  });

  it('keeps the model list when the MindsHub fetch failed behind a 200', () => {
    // What cowork-server answers when its own /v1/models call fails:
    // RECOMMENDED_MODELS['minds-cloud'] is an empty placeholder, and the live
    // overlay is skipped. Assigning this through emptied the picker.
    const merged = mergeRecommendedModels(held, {
      recommendedModels: { 'minds-cloud': [], anthropic: [], openai: [] },
      recommendedPair: { 'minds-cloud': ['sonnet', 'haiku', 'kimi'] },
      modelEfforts: {},
      modelEnabled: {},
      modelLabels: {},
    });
    expect(merged.recommendedModels['minds-cloud']).toEqual(['mindshub_air', 'sonnet']);
    expect(merged.recommendedModels.anthropic).toEqual(['claude-opus-5']);
    // An empty enabled map reads as "everything available" and would silently
    // unlock paid models; cowork-server refuses to persist one for the same reason.
    expect(merged.modelEnabled).toEqual(held.modelEnabled);
    expect(merged.modelLabels).toEqual(held.modelLabels);
    expect(merged.modelEfforts).toEqual(held.modelEfforts);
  });

  it('keeps held effort entries the server left out of a partial map', () => {
    // When the MindsHub fetch fails, cowork-server still sends the static
    // direct-provider entries. That map is real but partial; taking it as the
    // whole catalog dropped every MindsHub model's levels (ENG-2591).
    const merged = mergeRecommendedModels(held, {
      recommendedModels: { 'minds-cloud': [] },
      modelEfforts: { 'claude-opus-4-8': { efforts: ['low', 'medium', 'high'], default: 'high' } },
    });
    expect(merged.modelEfforts).toEqual({
      sonnet: { efforts: ['low', 'high'], default: 'high' },
      'claude-opus-4-8': { efforts: ['low', 'medium', 'high'], default: 'high' },
    });
  });

  it('lets a live effort entry replace the held one for the same model', () => {
    const merged = mergeRecommendedModels(held, {
      modelEfforts: { sonnet: { efforts: ['low', 'medium', 'high', 'max'], default: 'medium' } },
    });
    expect(merged.modelEfforts.sonnet).toEqual({ efforts: ['low', 'medium', 'high', 'max'], default: 'medium' });
  });

  it('returns null when the request itself failed, so the caller changes nothing', () => {
    expect(mergeRecommendedModels(held, null)).toBeNull();
    expect(mergeRecommendedModels(held, undefined)).toBeNull();
  });

  it('populates from empty on first load', () => {
    const merged = mergeRecommendedModels(
      { recommendedModels: { 'minds-cloud': [] }, recommendedPair: {} },
      {
        recommendedModels: { 'minds-cloud': ['mindshub_air'] },
        recommendedPair: { 'minds-cloud': ['sonnet', 'haiku', 'kimi'] },
        modelEnabled: { mindshub_air: true },
        modelLabels: { mindshub_air: 'MindsHub Air' },
      },
    );
    expect(merged.recommendedModels['minds-cloud']).toEqual(['mindshub_air']);
    expect(merged.modelEnabled).toEqual({ mindshub_air: true });
    expect(merged.modelLabels).toEqual({ mindshub_air: 'MindsHub Air' });
    // Absent from the response entirely, not just empty.
    expect(merged.modelEfforts).toEqual({});
  });

  it('tolerates missing settings keys', () => {
    const merged = mergeRecommendedModels({}, { recommendedModels: { 'minds-cloud': ['sonnet'] } });
    expect(merged.recommendedModels).toEqual({ 'minds-cloud': ['sonnet'] });
    expect(merged.modelEnabled).toEqual({});
    expect(merged.modelDisabledReasons).toEqual({});
  });

  describe('modelDisabledReasons moves with modelEnabled', () => {
    const withReasons = {
      ...held,
      modelEnabled: { mindshub_air: true, sonnet: false },
      modelDisabledReasons: { sonnet: 'model_restricted' },
    };

    it('takes the live reasons whenever it takes the live enabled map', () => {
      const merged = mergeRecommendedModels(withReasons, {
        modelEnabled: { mindshub_air: true, sonnet: false, opus: false },
        modelDisabledReasons: { opus: 'wallet_empty' },
      });
      expect(merged.modelDisabledReasons).toEqual({ opus: 'wallet_empty' });
    });

    it('drops a live reason the renderer does not know, leaving that row with none', () => {
      /* cowork-server relays any non-empty disabled_reason. An unknown word
         held here would sit in a map typed as the three known reasons. */
      const merged = mergeRecommendedModels(withReasons, {
        modelEnabled: { mindshub_air: true, sonnet: false, opus: false },
        modelDisabledReasons: { sonnet: 'model_restricted', opus: 'org_budget_cap' },
      });
      expect(merged.modelDisabledReasons).toEqual({ sonnet: 'model_restricted' });
    });

    it('clears held reasons when a live enabled map arrives with none', () => {
      /* The admin lifted the rule and the wallet is empty: sonnet is still
         false, but a held "model_restricted" would keep telling the member an
         admin blocks it. A server too old to send reasons lands here too. */
      const merged = mergeRecommendedModels(withReasons, {
        modelEnabled: { mindshub_air: true, sonnet: false },
      });
      expect(merged.modelEnabled).toEqual({ mindshub_air: true, sonnet: false });
      expect(merged.modelDisabledReasons).toEqual({});
    });

    it('keeps held reasons exactly when it keeps the held enabled map', () => {
      // A failed MindsHub fetch still answers 200, with an empty enabled map.
      const merged = mergeRecommendedModels(withReasons, {
        modelEnabled: {},
        modelDisabledReasons: {},
      });
      expect(merged.modelEnabled).toEqual(withReasons.modelEnabled);
      expect(merged.modelDisabledReasons).toEqual({ sonnet: 'model_restricted' });
    });
  });

  /* cowork-server marks the MindsHub list `stored` when the listing failed
     and it served the ids its last good listing stored. App retries while the
     marker reads stored, so the marker has to follow the list it describes. */
  describe('mindsCatalog moves with the MindsHub list', () => {
    const STORED = { recommendedModels: { 'minds-cloud': ['sonnet', 'mindshub_air'] }, mindsCatalog: 'stored' };
    const heldStored = { ...held, mindsCatalog: 'stored' };

    it('takes "stored" from a response that served the stored list', () => {
      const merged = mergeRecommendedModels(held, STORED);
      expect(merged.mindsCatalog).toBe('stored');
      expect(merged.recommendedModels['minds-cloud']).toEqual(['sonnet', 'mindshub_air']);
    });

    it('clears "stored" when a live list arrives, so the retries stop', () => {
      const merged = mergeRecommendedModels(heldStored, {
        recommendedModels: { 'minds-cloud': ['mindshub_air', 'sonnet'] },
        mindsCatalog: 'live',
      });
      expect(merged.mindsCatalog).toBe('live');
    });

    it('reads a list from a server that sends no marker as live', () => {
      const merged = mergeRecommendedModels(heldStored, { recommendedModels: { 'minds-cloud': ['sonnet'] } });
      expect(merged.mindsCatalog).toBe('live');
    });

    it('keeps the held marker when the response carries no MindsHub list, since the held list stays', () => {
      const empty = { recommendedModels: { 'minds-cloud': [], anthropic: ['claude-opus-5'] } };
      expect(mergeRecommendedModels(heldStored, empty).mindsCatalog).toBe('stored');
      expect(mergeRecommendedModels(heldStored, empty).recommendedModels['minds-cloud']).toEqual(held.recommendedModels['minds-cloud']);
      expect(mergeRecommendedModels({ ...held, mindsCatalog: 'live' }, empty).mindsCatalog).toBe('live');
      expect(mergeRecommendedModels({}, empty).mindsCatalog).toBe('live');
    });

    it('reads an unknown marker as live', () => {
      const merged = mergeRecommendedModels({}, { recommendedModels: { 'minds-cloud': ['sonnet'] }, mindsCatalog: 'cached' });
      expect(merged.mindsCatalog).toBe('live');
    });
  });
});

describe('effectiveRoleModel / effectiveRoleProvider — canonical fields, never model_overrides (ENG-739 reopen)', () => {
  // The exact real-hardware divergence captured on the free-tier machine:
  // the server executes planning_model = latest:sonnet (→ 403 → card), while
  // model_overrides.planning = mindshub_air (what the old picker displayed as
  // already-selected → no change → Save disabled → no recovery).
  const drifted = {
    modelMode: 'custom',
    planningModel: 'latest:sonnet',
    codingModel: 'latest:haiku',
    planningProvider: 'minds_cloud',
    codingProvider: 'minds_cloud',
    modelOverrides: {
      planning: { providerType: 'minds-cloud', model: 'mindshub_air' },
      coding: { providerType: 'minds-cloud', model: 'mindshub_air' },
    },
  };

  it('returns the executed planning_model (the pin), NOT the model_overrides value', () => {
    expect(effectiveRoleModel(drifted, 'planning')).toBe('latest:sonnet');
    expect(effectiveRoleModel(drifted, 'coding')).toBe('latest:haiku');
  });

  it('feeding the effective model to the picker surfaces the stale placeholder', () => {
    const picker = resolveModelPickerValue(effectiveRoleModel(drifted, 'planning'), MINDS_LIST, false);
    expect(picker.showStalePin).toBe(true);
    expect(picker.selectValue).toBe('__stale__'); // mindshub_air is now a real, savable change
  });

  it('resolves the provider from the canonical field, mapped to client type', () => {
    expect(effectiveRoleProvider(drifted, 'planning')).toBe('minds-cloud');
  });

  it('planning falls back to defaultModel when planningModel is unset', () => {
    expect(effectiveRoleModel({ defaultModel: 'sonnet' }, 'planning')).toBe('sonnet');
  });

  it('unset provider defaults to minds-cloud', () => {
    expect(effectiveRoleProvider({}, 'planning')).toBe('minds-cloud');
  });
})

describe('agent tool-budget settings (max_tool_rounds / max_continuations)', () => {
  it('transforms server rows into camelCase string values', async () => {
    const { transformSettingsRows } = await import('./settingsTransform');
    const rows = [
      { key: 'max_tool_rounds', value: '50', is_sensitive: false, is_set: false },
      { key: 'max_continuations', value: '5', is_sensitive: false, is_set: false },
    ];
    const s = transformSettingsRows(rows);
    // Strings, not numbers: the page-wide dirty compare is a JSON diff
    // against the post-save re-fetch, so the type must survive the
    // save -> PUT -> re-fetch round trip unchanged.
    expect(s.maxToolRounds).toBe('50');
    expect(s.maxContinuations).toBe('5');
  });

  it('writes changed budgets to their snake_case keys as strings', () => {
    const writes = diffSettingsForWrite(
      { maxToolRounds: '80', maxContinuations: '3' },
      { maxToolRounds: '50', maxContinuations: '3' },
    );
    expect(writes).toEqual({ max_tool_rounds: '80' }); // unchanged key skipped
  });

  it('never writes a budget key the server did not send', () => {
    // Older server (no budget settings): the key is absent from the fetched
    // snapshot, and a PUT would 400 and fail the whole multi-key save. The
    // UI also hides the section in this state; this pins the write layer.
    expect(diffSettingsForWrite({ maxToolRounds: '200' }, { theme: 'dark' })).toEqual({});
    // Non-budget keys keep the old behavior (writable even when absent).
    expect(diffSettingsForWrite({ greeting: 'hi' }, {})).toEqual({ greeting: 'hi' });
  });
});

describe('the limits switch (limits_enabled)', () => {
  it('reads the stored switch as a boolean', async () => {
    const { transformSettingsRows } = await import('./settingsTransform');
    const rows = [{ key: 'limits_enabled', value: 'False', is_sensitive: false, is_set: false }];
    expect(transformSettingsRows(rows).limitsEnabled).toBe(false);
  });

  it('keeps the served safety limits apart from the saved budgets', async () => {
    const { transformSettingsRows } = await import('./settingsTransform');
    const rows = [
      { key: 'max_tool_rounds', value: '40', default: '250', is_sensitive: false, is_set: true },
      { key: 'max_turn_tokens', value: '25000000', default: '25000000', is_sensitive: false, is_set: false },
      { key: 'greeting', value: 'hi', default: 'ignored', is_sensitive: false, is_set: true },
    ];
    const s = transformSettingsRows(rows);
    expect(s.maxToolRounds).toBe('40');
    expect(s.budgetDefaults).toEqual({ maxToolRounds: '250', maxTurnTokens: '25000000' });
    // Not a server key, so it can never be written back.
    expect(diffSettingsForWrite({ budgetDefaults: { maxToolRounds: '1' } }, {})).toEqual({});
  });

  it("reads an older server's default off an unset budget row", async () => {
    const { transformSettingsRows } = await import('./settingsTransform');
    const rows = [
      { key: 'max_tool_rounds', value: '50', is_sensitive: false, is_set: false },
      { key: 'max_turn_tokens', value: '2000000', is_sensitive: false, is_set: true },
    ];
    // A stored value says nothing about the default.
    expect(transformSettingsRows(rows).budgetDefaults).toEqual({ maxToolRounds: '50' });
  });

  it('edits each budget against the served default', () => {
    expect(budgetSpec('maxToolRounds', { maxToolRounds: '50' }).fallback).toBe(50);
    expect(budgetSpec('maxToolRounds', undefined)).toBe(BUDGET_FIELDS.maxToolRounds);
    expect(budgetSpec('maxToolRounds', { maxToolRounds: 'x' })).toBe(BUDGET_FIELDS.maxToolRounds);
  });

  it('never restores a served default that is itself "No limit"', () => {
    const spec = budgetSpec('maxTurnTokens', { maxTurnTokens: '50000000' });
    expect(resolveBudgetRestore(null, null, spec)).toBe(String(BUDGET_FIELDS.maxTurnTokens.fallback));
    expect(resolveBudgetRestore(null, null, budgetSpec('maxTurnTokens', { maxTurnTokens: '1250000' }))).toBe('1250000');
  });

  it('writes a changed switch to its snake_case key', () => {
    expect(diffSettingsForWrite({ limitsEnabled: true }, { limitsEnabled: false }))
      .toEqual({ limits_enabled: 'true' });
  });

  it('rides along with any budget write, so an unchanged "off" stays off', () => {
    expect(diffSettingsForWrite({ maxToolRounds: '80' }, { maxToolRounds: '50', limitsEnabled: false }))
      .toEqual({ max_tool_rounds: '80', limits_enabled: 'false' });
    expect(diffSettingsForWrite({ maxToolRounds: '80', limitsEnabled: true }, { maxToolRounds: '50', limitsEnabled: true }))
      .toEqual({ max_tool_rounds: '80', limits_enabled: 'true' });
    expect(diffSettingsForWrite({ tone: 'spicy' }, { tone: 'balanced', limitsEnabled: false }))
      .toEqual({ tone: 'spicy' });
  });

  it('is not written to a server that did not send it', () => {
    // An older server 400s the unknown key and fails the whole save with it.
    expect(diffSettingsForWrite({ limitsEnabled: true, maxToolRounds: '80' }, { maxToolRounds: '50' }))
      .toEqual({ max_tool_rounds: '80' });
  });

  it("defaults the budget fields to the server's safety limits", () => {
    expect(BUDGET_FIELDS.maxTurnTokens.fallback).toBe(25_000_000);
    expect(BUDGET_FIELDS.maxToolRounds.fallback).toBe(250);
    expect(BUDGET_FIELDS.maxContinuations.fallback).toBe(10);
  });
});

describe('harness picker enable flags', () => {
  it('transforms the per-harness enable flag into a camelCase boolean', async () => {
    // Anton has no enable flag — it's the default agent and always offered.
    const { transformSettingsRows } = await import('./settingsTransform');
    const rows = [
      { key: 'harness_claude_code_enabled', value: 'False', is_sensitive: false, is_set: true },
    ];
    expect(transformSettingsRows(rows).harnessClaudeCodeEnabled).toBe(false);
  });
});

describe('per-turn spend ceiling (max_turn_tokens, ENG-1286)', () => {
  it('transforms the server row into a camelCase string value', async () => {
    const { transformSettingsRows } = await import('./settingsTransform');
    const rows = [
      { key: 'max_turn_tokens', value: '1250000', is_sensitive: false, is_set: false },
    ];
    expect(transformSettingsRows(rows).maxTurnTokens).toBe('1250000');
  });

  it('writes the changed ceiling to its snake_case key', () => {
    expect(
      diffSettingsForWrite({ maxTurnTokens: '2000000' }, { maxTurnTokens: '1250000' }),
    ).toEqual({ max_turn_tokens: '2000000' });
  });

  it('is not written to a server that did not send it', () => {
    // The renderer ships OTA and leads the installed server, so it will run
    // against a cowork-server that has the other two budgets but not this one.
    // A PUT there 400s and fails the WHOLE multi-key save — taking the user's
    // other settings changes down with it, which is why this is budget-scoped
    // rather than best-effort.
    expect(
      diffSettingsForWrite(
        { maxTurnTokens: '2000000', maxToolRounds: '80' },
        { maxToolRounds: '50' },
      ),
    ).toEqual({ max_tool_rounds: '80' });
  });

  it('clamps to bounds that match the server, and cannot be switched off', () => {
    const spec = BUDGET_FIELDS.maxTurnTokens;
    // The floor is 750_000, and it is not arbitrary: below roughly a couple of
    // LLM calls' worth of context the ceiling stops the turn before it has done
    // any work. This input clamps UP into the valid range, so a user typing 0 —
    // the natural way to say "no limit" — must not land in that band.
    // No sentinel: 0 is just below the floor and clamps up like anything else.
    expect(clampBudgetValue('0', spec)).toBe('750000');
    expect(clampBudgetValue('1', spec)).toBe('750000');
    expect(clampBudgetValue('100000', spec)).toBe('750000');
    expect(clampBudgetValue('749999', spec)).toBe('750000');
    expect(clampBudgetValue('999999999', spec)).toBe('50000000');
    expect(clampBudgetValue('2000000', spec)).toBe('2000000');
    // Mirrors UserSettings' ge/le exactly; a value the client allows and the
    // server rejects 400s the whole multi-key save (cowork-server asserts the
    // other direction in test_agent_budget_settings.py).
    expect([spec.min, spec.max]).toEqual([750_000, 50_000_000]);
  });
});

describe('clampBudgetValue / clampBudgets', () => {
  const spec = { min: 5, max: 500, fallback: 50 };

  it('clamps into range and returns strings', () => {
    expect(clampBudgetValue('80', spec)).toBe('80');
    expect(clampBudgetValue('2', spec)).toBe('5');
    expect(clampBudgetValue('9999', spec)).toBe('500');
    expect(clampBudgetValue(' 50 ', spec)).toBe('50');
  });

  it('treats number-input-legal scientific notation as its numeric value', () => {
    // parseInt('5e2') === 5 was the bug: a user-entered 5e2 means 500.
    expect(clampBudgetValue('5e2', spec)).toBe('500');
    expect(clampBudgetValue('1e3', spec)).toBe('500'); // 1000, max-clamped
  });

  it('empty/unparseable input reverts to the factory fallback', () => {
    // Clearing the field is the discoverable way to reset it to default.
    expect(clampBudgetValue('', spec)).toBe('50');
    expect(clampBudgetValue('abc', spec)).toBe('50');
    expect(clampBudgetValue('   ', spec)).toBe('50');
  });

  it('toDisplayUnits/toNaturalUnits round-trip through spec.unitDivisor', () => {
    const tokenSpec = BUDGET_FIELDS.maxTurnTokens; // unitDivisor: 1_000_000
    expect(toDisplayUnits('750000', tokenSpec)).toBe('0.75');
    expect(toDisplayUnits('50000000', tokenSpec)).toBe('50');
    expect(toDisplayUnits('1250000', tokenSpec)).toBe('1.25');
    expect(toNaturalUnits('0.75', tokenSpec)).toBe('750000');
    expect(toNaturalUnits('1.25', tokenSpec)).toBe('1250000');
    // Fields with no unitDivisor pass through unchanged.
    expect(toDisplayUnits('50', spec)).toBe('50');
    expect(toNaturalUnits('50', spec)).toBe('50');
  });

  it('toDisplayUnits/toNaturalUnits leave empty and non-numeric drafts alone', () => {
    const tokenSpec = BUDGET_FIELDS.maxTurnTokens;
    expect(toDisplayUnits('', tokenSpec)).toBe('');
    expect(toDisplayUnits(null, tokenSpec)).toBe('');
    expect(toNaturalUnits('', tokenSpec)).toBe('');
    // A transient mid-edit fragment (e.g. a lone "-") passes through as-is
    // rather than rendering "NaN".
    expect(toDisplayUnits('-', tokenSpec)).toBe('-');
    expect(toNaturalUnits('-', tokenSpec)).toBe('-');
  });

  it('formatCount comma-groups a number', () => {
    expect(formatCount(50)).toBe('50');
    expect(formatCount('750')).toBe('750');
    expect(formatCount('50000')).toBe('50,000');
    expect(formatCount('1250')).toBe('1,250');
  });

  it('clampBudgets clamps present keys and never materializes absent ones', () => {
    const out = clampBudgets({ maxToolRounds: '9999', harness: 'anton' });
    expect(out.maxToolRounds).toBe('500');
    expect(out.harness).toBe('anton');
    // absent keys stay absent: materializing one would create a phantom
    // write — and a failing PUT on an older server without these settings
    expect('maxContinuations' in out).toBe(false);
    // untouched settings object is returned by reference (no spurious dirty)
    const clean = { maxToolRounds: '50', maxContinuations: '5' };
    expect(clampBudgets(clean)).toBe(clean);
  });

  it('clampBudgets drops empty/unparseable drafts instead of defaulting them', () => {
    // An Escape-orphaned '' draft must not become a factory-default write
    // that silently overwrites the user's saved value — no key, no PUT,
    // server keeps what it has.
    const out = clampBudgets({ maxToolRounds: '', maxContinuations: 'abc', harness: 'anton' });
    expect('maxToolRounds' in out).toBe(false);
    expect('maxContinuations' in out).toBe(false);
    expect(out.harness).toBe('anton');
  });
});

// ─── buildModelOptions: version tags + section metadata (ENG-1287) ───
//
// `modelFamilies[id] === id` means the version behind that alias moves, so
// picking it always gets the newest release. Version state rides on `tag`, the
// row's right-aligned pill, never on `label`: the label is what the collapsed
// trigger shows and what the search matches. `modelProviders[id]` is MindsHub's
// authoritative serving-vendor field, which decides the picker section instead of
// the alias-inference in lib/modelCatalog.

const FAMILY_META = {
  modelProviders: { sonnet: 'anthropic', 'sonnet-4-5': 'anthropic', kimi: 'moonshot' },
  modelFamilies: { sonnet: 'sonnet', 'sonnet-4-5': 'sonnet', kimi: 'kimi' },
};
const FAMILY_LABELS = {
  sonnet: 'Claude Sonnet 5',
  'sonnet-4-5': 'Claude Sonnet 4.5',
  kimi: 'Kimi K3',
};

describe('buildModelOptions — moving vs pinned versions', () => {
  it('tags nothing when no model in the list is a frozen version', () => {
    const options = buildModelOptions('sonnet', ['sonnet', 'kimi'], false, false, {}, FAMILY_LABELS, FAMILY_META);
    const byValue = Object.fromEntries(options.map((o) => [o.value, o]));
    expect(byValue.sonnet).toEqual({ value: 'sonnet', label: 'Claude Sonnet 5', disabled: false, provider: 'anthropic' });
    expect(byValue.kimi).toEqual({ value: 'kimi', label: 'Kimi K3', disabled: false, provider: 'moonshot' });
  });

  it('notes "latest" on the moving alias beside its frozen version, with no pill and a bare label', () => {
    // A version pill on most rows truncated long names, so version state is a
    // muted note on the moving alias only, and only where its frozen version is
    // listed beside it. The label stays bare: ModelSelect shows it verbatim in the
    // closed trigger and filters on it.
    const options = buildModelOptions(
      'sonnet', ['sonnet', 'sonnet-4-5', 'kimi'], false, false, {}, FAMILY_LABELS, FAMILY_META,
    );
    const byValue = Object.fromEntries(options.map((o) => [o.value, o]));
    for (const o of options) expect(o.tag).toBeUndefined();
    expect(byValue.sonnet.note).toBe('latest');
    expect(byValue['sonnet-4-5'].note).toBeUndefined();
    expect(byValue.kimi.note).toBeUndefined();
    expect(byValue.sonnet.label).toBe('Claude Sonnet 5');
    expect(byValue['sonnet-4-5'].label).toBe('Claude Sonnet 4.5');
    expect(byValue.kimi.label).toBe('Kimi K3');
  });

  it('tags no BYOK model when the metadata covers only MindsHub ids', () => {
    // The shape every call site actually produces: `modelFamilies` is global to the
    // settings blob, `modelList` is per-provider. A user with a MindsHub key who
    // points a role at Anthropic previously saw every row tagged "(latest)",
    // including `claude-haiku-4-5-20251001`, a dated snapshot that never moves.
    const options = buildModelOptions(
      'claude-opus-4-8', ANTHROPIC_LIST, true, false, {}, {},
      { modelProviders: { sonnet: 'anthropic' }, modelFamilies: { sonnet: 'sonnet' } },
    );
    for (const o of options) {
      expect(o.tag).toBeUndefined();
      expect(o.note).toBeUndefined();
      expect(o.label || '').not.toContain('latest');
      expect(o.label || '').not.toContain('version');
    }
  });

  it('never drops a model, on a family chain or a cycle', () => {
    // Options must stay a permutation of modelList: resolveModelPickerValue
    // resolves the stored model against the unordered list, so a dropped id gives
    // showStalePin === false with no rendered option (the ENG-739 desync class).
    // A Statsig edit reaches the app with no deploy and auth does not validate the
    // family target, so neither shape is theoretical.
    const chain = ['sonnet', 'sonnet-4-5', 'sonnet-4-1'];
    const chainOpts = buildModelOptions('sonnet', chain, false, false, {}, {}, {
      modelProviders: { sonnet: 'anthropic', 'sonnet-4-5': 'anthropic', 'sonnet-4-1': 'anthropic' },
      modelFamilies: { sonnet: 'sonnet', 'sonnet-4-5': 'sonnet', 'sonnet-4-1': 'sonnet-4-5' },
    });
    expect(chainOpts.map((o) => o.value).sort()).toEqual([...chain].sort());

    const cycle = ['a', 'b'];
    const cycleOpts = buildModelOptions('a', cycle, false, false, {}, {}, {
      modelProviders: { a: 'anthropic', b: 'anthropic' },
      modelFamilies: { a: 'b', b: 'a' },
    });
    expect(cycleOpts.map((o) => o.value).sort()).toEqual([...cycle].sort());
  });

  it('lists a frozen version directly under the alias it froze', () => {
    // The gateway's order is meaningful upstream (free/baseline model first), so
    // heads keep their positions and only the pin moves to follow its head.
    const options = buildModelOptions(
      'sonnet', ['sonnet', 'kimi', 'sonnet-4-5'], false, false, {}, FAMILY_LABELS, FAMILY_META,
    );
    expect(options.map((o) => o.value)).toEqual(['sonnet', 'sonnet-4-5', 'kimi']);
  });

  it('keeps an orphaned pin listed, untagged, in its own position', () => {
    // A typo'd family in the policy, or a head filtered out upstream. The model is
    // still selectable so it must not vanish — but it must not claim to be latest.
    const options = buildModelOptions('sonnet-4-5', ['sonnet-4-5'], false, false, {}, FAMILY_LABELS, {
      modelProviders: { 'sonnet-4-5': 'anthropic' },
      modelFamilies: { 'sonnet-4-5': 'sonet' },
    });
    expect(options.map((o) => o.value)).toEqual(['sonnet-4-5']);
    expect(options[0].tag).toBeUndefined();
    expect(options[0].note).toBeUndefined();
    expect(options[0].label).toBe('Claude Sonnet 4.5');
  });

  it('leaves the other rows untagged when the only pin in the list is an orphan', () => {
    const options = buildModelOptions('sonnet', ['sonnet', 'kimi', 'sonnet-4-5'], false, false, {}, FAMILY_LABELS, {
      modelProviders: FAMILY_META.modelProviders,
      modelFamilies: { sonnet: 'sonnet', kimi: 'kimi', 'sonnet-4-5': 'sonet' },
    });
    for (const o of options) {
      expect(o.tag).toBeUndefined();
      expect(o.note).toBeUndefined();
    }
  });

  it('carries the backend provider through so the picker stops inferring it', () => {
    const options = buildModelOptions('sonnet', ['sonnet', 'kimi'], false, false, {}, FAMILY_LABELS, FAMILY_META);
    expect(options.find((o) => o.value === 'sonnet').provider).toBe('anthropic');
    expect(options.find((o) => o.value === 'kimi').provider).toBe('moonshot');
  });

  it('tags nothing and sets no provider without the metadata', () => {
    // A BYOK provider, or a cowork-server too old to send it: every model renders
    // exactly as it does today rather than claiming to be "latest".
    const options = buildModelOptions('claude-opus-4-8', ANTHROPIC_LIST, true, false);
    for (const o of options) {
      expect(o.tag).toBeUndefined();
      expect(o.note).toBeUndefined();
      expect(o.provider).toBeUndefined();
    }
  });

  it('marks a locked pin independently of its head, disabling only the locked row', () => {
    const options = buildModelOptions(
      'sonnet', ['sonnet', 'sonnet-4-5'], false, false,
      { 'sonnet-4-5': false }, FAMILY_LABELS, FAMILY_META,
    );
    const byValue = Object.fromEntries(options.map((o) => [o.value, o]));
    // Only the row the wallet can't pay for is closed off. The head is
    // affordable and stays pickable, so a locked version can't take it down.
    expect(byValue.sonnet.disabled).toBe(false);
    expect(byValue['sonnet-4-5'].disabled).toBe(true);
    // The wallet state rides on the tag and the label stays the bare name, so
    // the closed trigger and the search never see a marker.
    expect(byValue['sonnet-4-5'].label).toBe('Claude Sonnet 4.5');
    expect(byValue['sonnet-4-5'].tag).toBe('Needs credits');
    expect(byValue.sonnet.tag).toBeUndefined();
  });

  it('tags a locked moving alias with the wallet state only', () => {
    const options = buildModelOptions(
      'sonnet', ['sonnet', 'sonnet-4-5'], false, false,
      { sonnet: false }, FAMILY_LABELS, FAMILY_META,
    );
    const head = options.find((o) => o.value === 'sonnet');
    expect(head.label).toBe('Claude Sonnet 5');
    expect(head.disabled).toBe(true);
    expect(head.tag).toBe('Needs credits');
  });

  it('keeps the __stale__ and "Other…" entries pinned outside the sections', () => {
    const options = buildModelOptions('latest:sonnet', ['sonnet'], true, true, {}, FAMILY_LABELS, FAMILY_META);
    expect(options[0]).toMatchObject({ value: '__stale__', pin: 'top' });
    expect(options[options.length - 1]).toMatchObject({ value: '__custom__', pin: 'bottom' });
  });
});

describe('mergeRecommendedModels — the section/version maps', () => {
  it('overlays modelProviders and modelFamilies when the server sends them', () => {
    const merged = mergeRecommendedModels({}, {
      modelProviders: { sonnet: 'anthropic' },
      modelFamilies: { sonnet: 'sonnet' },
    });
    expect(merged.modelProviders).toEqual({ sonnet: 'anthropic' });
    expect(merged.modelFamilies).toEqual({ sonnet: 'sonnet' });
  });

  it('keeps what we hold when the server sends them empty or omits them', () => {
    // An older cowork-server, a BYOK provider, or a failed MindsHub fetch — the
    // endpoint still answers 200. Wiping would flatten the picker until restart.
    const held = { modelProviders: { sonnet: 'anthropic' }, modelFamilies: { sonnet: 'sonnet' } };
    expect(mergeRecommendedModels(held, { modelProviders: {}, modelFamilies: {} }).modelProviders)
      .toEqual(held.modelProviders);
    expect(mergeRecommendedModels(held, { recommendedModels: {} }).modelFamilies)
      .toEqual(held.modelFamilies);
  });
});


describe('the "no limit" switch (ENG-1286)', () => {
  const spec = BUDGET_FIELDS.maxTurnTokens;

  it('reads the top of the range as unlimited, and nothing else', () => {
    expect(isBudgetUnlimited('50000000', spec)).toBe(true);
    expect(isBudgetUnlimited('1250000', spec)).toBe(false);
    expect(isBudgetUnlimited('750000', spec)).toBe(false);
    expect(isBudgetUnlimited('', spec)).toBe(false);
    expect(isBudgetUnlimited(null, spec)).toBe(false);
    // 0 is NOT unlimited — it is below the floor. `maxContinuations` next door
    // uses 0 to mean literally zero auto-continues, and letting 0 mean "no
    // limit" here would give the same number opposite meanings two fields apart.
    expect(isBudgetUnlimited('0', spec)).toBe(false);
  });

  it('restores the pre-toggle value when the switch goes off', () => {
    expect(resolveBudgetRestore('2000000', '1250000', spec)).toBe('2000000');
  });

  it('falls back to the last committed value, then the factory default', () => {
    expect(resolveBudgetRestore(null, '1250000', spec)).toBe('1250000');
    expect(resolveBudgetRestore(null, null, spec)).toBe(String(spec.fallback));
    expect(resolveBudgetRestore('', '', spec)).toBe(String(spec.fallback));
  });

  it('never restores the max, which would leave the switch stuck on', () => {
    expect(resolveBudgetRestore('50000000', '50000000', spec)).toBe(String(spec.fallback));
    expect(spec.fallback).toBeLessThan(spec.max);
  });

  it('clamps a remembered value that predates a floor change', () => {
    // Someone who saved 100_000 before the floor moved must come back legal —
    // the settings write is all-or-nothing, so one out-of-range key 400s the lot.
    expect(resolveBudgetRestore('100000', null, spec)).toBe('750000');
  });
});

describe('diffSettingsForWrite — null tombstones (ENG-1632)', () => {
  it('never PUTs a null value — a tombstone is a DELETE, not a write of "null"', () => {
    const writes = diffSettingsForWrite(
      { codingModel: null, routerModel: null, actFirst: 'true' },
      { codingModel: 'haiku', routerModel: 'kimi', actFirst: 'false' },
    );
    expect(writes).toEqual({ act_first: 'true' });
  });
});


describe('mergeRecommendedModels — the gate binding (ENG-1851)', () => {
  it('takes the gate the server reports', () => {
    const merged = mergeRecommendedModels({}, {
      gate: { provider: 'minds-cloud', model: 'mindshub_air', followsRouterPick: false },
    });
    expect(merged.gate).toEqual({ provider: 'minds-cloud', model: 'mindshub_air', followsRouterPick: false });
  });

  it('keeps what it holds when the server sends none, and null when it never has', () => {
    const held = { gate: { provider: 'minds-cloud', model: 'mindshub_air', followsRouterPick: false } };
    expect(mergeRecommendedModels(held, { recommendedModels: {} }).gate).toEqual(held.gate);
    expect(mergeRecommendedModels({}, { recommendedModels: {} }).gate).toBeNull();
  });
});

describe('image model settings (ENG-4024)', () => {
  const FLARE = 'gpt-image-2.6-flare';
  const SUNBURST = 'gpt-image-2.6-sunburst';

  it('round-trips image_model like the other model settings', () => {
    expect(transformSettingsRows([{ key: 'image_model', value: SUNBURST }]).imageModel).toBe(SUNBURST);
    expect(diffSettingsForWrite({ imageModel: SUNBURST }, { imageModel: FLARE })).toEqual({ image_model: SUNBURST });
    expect(committedSettingsPatch({ imageModel: SUNBURST }, ['image_model'])).toEqual({ imageModel: SUNBURST });
  });

  it("reads an unset image_model as no pick, so the server's filled-in default is never saved back", () => {
    const transformed = transformSettingsRows([{ key: 'image_model', value: FLARE, is_set: false }]);
    expect(transformed.imageModel).toBeUndefined();
    // So the picker follows the live default, not the one /settings/ was read with.
    expect(resolveImageModel(transformed.imageModel, { catalogDefault: SUNBURST })).toBe(SUNBURST);
    expect(diffSettingsForWrite({ ...transformed }, transformed)).not.toHaveProperty('image_model');
    // A real pick still reads as one.
    expect(transformSettingsRows([{ key: 'image_model', value: SUNBURST, is_set: true }]).imageModel).toBe(SUNBURST);
  });

  it('starts a settings load with an empty image list and default', () => {
    const transformed = transformSettingsRows([]);
    expect(transformed.imageModels).toEqual([]);
    expect(transformed.imageModelDefault).toBe('');
  });

  describe('mergeRecommendedModels keeps image models out of every chat list', () => {
    it('takes the image list and catalog default the server sends', () => {
      const merged = mergeRecommendedModels({}, {
        recommendedModels: { 'minds-cloud': ['mindshub_air', 'sonnet'] },
        imageModels: [FLARE, SUNBURST],
        imageModelDefault: FLARE,
      });
      expect(merged.imageModels).toEqual([FLARE, SUNBURST]);
      expect(merged.imageModelDefault).toBe(FLARE);
      expect(merged.recommendedModels['minds-cloud']).toEqual(['mindshub_air', 'sonnet']);
    });

    it('strips an image model a chat bucket lists anyway, in every bucket', () => {
      const merged = mergeRecommendedModels({}, {
        recommendedModels: {
          'minds-cloud': ['mindshub_air', FLARE, 'sonnet', SUNBURST],
          'openai-compatible': [FLARE, 'local-llm'],
        },
        imageModels: [FLARE, SUNBURST],
      });
      expect(merged.recommendedModels['minds-cloud']).toEqual(['mindshub_air', 'sonnet']);
      expect(merged.recommendedModels['openai-compatible']).toEqual(['local-llm']);
      // So the composer's picker, built from that bucket, offers no image model.
      expect(recommendedModelOptions(merged.recommendedModels, 'minds-cloud').map((o) => o.id))
        .toEqual(['mindshub_air', 'sonnet']);
    });

    it('keeps and strips by the held image list when MindsHub could not be read', () => {
      const merged = mergeRecommendedModels(
        { imageModels: [FLARE], imageModelDefault: FLARE },
        { recommendedModels: { 'minds-cloud': [], 'openai-compatible': ['local-llm', FLARE] }, imageModels: [] },
      );
      // No MindsHub ids means no MindsHub read: an empty image list says nothing.
      expect(merged.imageModels).toEqual([FLARE]);
      expect(merged.imageModelDefault).toBe(FLARE);
      expect(merged.recommendedModels['openai-compatible']).toEqual(['local-llm']);
    });

    it('drops the held image list when MindsHub was read and lists none', () => {
      const merged = mergeRecommendedModels(
        { imageModels: [FLARE], imageModelDefault: FLARE },
        { recommendedModels: { 'minds-cloud': ['mindshub_air'] }, imageModels: [] },
      );
      expect(merged.imageModels).toEqual([]);
      expect(merged.imageModelDefault).toBe('');
    });

    it('keeps the held image list from a server that sends no image list at all', () => {
      const merged = mergeRecommendedModels(
        { imageModels: [FLARE], imageModelDefault: FLARE },
        { recommendedModels: { 'minds-cloud': ['mindshub_air'] } },
      );
      expect(merged.imageModels).toEqual([FLARE]);
      expect(merged.imageModelDefault).toBe(FLARE);
    });

    it('keeps the held image order on an on-open refresh', () => {
      const merged = mergeRecommendedModels(
        { imageModels: [FLARE, SUNBURST] },
        { imageModels: [SUNBURST, FLARE] },
        { keepOrder: true },
      );
      expect(merged.imageModels).toEqual([FLARE, SUNBURST]);
    });

    it('ignores an image list that is not a list of ids (older or odd server)', () => {
      expect(mergeRecommendedModels({}, { imageModels: 'gpt-image-2.6-flare' }).imageModels).toEqual([]);
      expect(mergeRecommendedModels({}, { imageModels: [FLARE, 7, null, ''] }).imageModels).toEqual([FLARE]);
      expect(mergeRecommendedModels({}, { recommendedModels: {} }).imageModelDefault).toBe('');
    });
  });

  describe('resolveImageModel', () => {
    it('shows the saved choice', () => {
      expect(resolveImageModel(SUNBURST, { catalogDefault: FLARE })).toBe(SUNBURST);
    });

    it('keeps a saved id the catalog no longer lists, so the picker can show it as stale', () => {
      expect(resolveImageModel('gpt-image-1-mini', { catalogDefault: FLARE })).toBe('gpt-image-1-mini');
    });

    it("defaults to the server's image default", () => {
      expect(resolveImageModel('', { catalogDefault: SUNBURST })).toBe(SUNBURST);
      expect(resolveImageModel(null, { catalogDefault: SUNBURST })).toBe(SUNBURST);
    });

    it('falls back to the compiled default when the server names none', () => {
      expect(IMAGE_MODEL_FALLBACK).toBe(FLARE);
      expect(resolveImageModel(undefined)).toBe(FLARE);
      expect(resolveImageModel('', { catalogDefault: '' })).toBe(FLARE);
    });

    it("never swaps the server's default for another listed model", () => {
      // The server hands generate_image this id, listed or not.
      expect(resolveImageModel('', { catalogDefault: 'nano-banana' })).toBe('nano-banana');
    });

    it('pairs with the picker helpers: the shown value is always a rendered option', () => {
      const list = [FLARE, SUNBURST];
      for (const [stored, catalogDefault] of [['', FLARE], [SUNBURST, FLARE], ['gone-model', FLARE], ['', 'nano-banana'], ['', '']]) {
        const cur = resolveImageModel(stored, { catalogDefault });
        const { showStalePin, selectValue } = resolveModelPickerValue(cur, list, false);
        const values = buildModelOptions(cur, list, false, showStalePin).map((o) => o.value);
        expect(values).toContain(selectValue);
        expect(values).not.toContain('__custom__');
      }
    });
  });
});

describe('routerRoleSubtitle (ENG-1851)', () => {
  const labels = { 'minds-cloud': 'MindsHub', anthropic: 'Anthropic' };

  it('describes the legacy server when no gate is reported — there the gate runs on the pick', () => {
    expect(routerRoleSubtitle(null)).toMatch(/respond-or-delegate gating on each turn, and history summarization/);
    expect(routerRoleSubtitle(undefined)).toBe(routerRoleSubtitle(null));
  });

  it('names the model the server resolved, and only names the provider when it is not the row\'s', () => {
    const gate = { provider: 'minds-cloud', model: 'mindshub_air', followsRouterPick: false };
    expect(routerRoleSubtitle(gate, { rowProviderType: 'minds-cloud', providerTypeLabels: labels }))
      .toBe('Used for history summarization. The respond-or-delegate gate ahead of each chat turn runs on mindshub_air, not on this pick.');
    // The server resolved the role to a provider other than the one the row shows.
    expect(routerRoleSubtitle({ ...gate, provider: 'anthropic', model: 'claude-haiku-4-5-20251001' },
      { rowProviderType: 'minds-cloud', providerTypeLabels: labels }))
      .toContain('runs on claude-haiku-4-5-20251001 (Anthropic), not on this pick.');
  });

  it('tells an openai-compatible user to pick for speed, since the gate runs on the pick there', () => {
    const text = routerRoleSubtitle({ provider: 'openai-compatible', model: 'my-fast-model', followsRouterPick: true });
    expect(text).toMatch(/pick your fastest model here, not your smartest/);
    expect(text).not.toMatch(/\d/); // no budget figure to go stale against the server constant
  });

  it('says the gate is off when the server has no model for it', () => {
    expect(routerRoleSubtitle({ provider: 'openai-compatible', model: null, followsRouterPick: true }))
      .toMatch(/off until a model is picked here/);
    expect(routerRoleSubtitle({ provider: 'minds-cloud', model: null, followsRouterPick: false }))
      .toMatch(/off: no model is available/);
  });
});


describe('committedSettingsPatch', () => {
  it('includes only accepted writable keys and masks credential copies', () => {
    const patch = {
      anthropicApiKey: 'new-secret',
      providers: [{ type: 'anthropic', apiKey: 'new-secret', baseUrl: 'https://provider.example' }],
      maxContinuations: '9',
      modelEnabled: { opus: true },
    };
    expect(committedSettingsPatch(patch, ['anthropic_api_key', 'providers_json'])).toEqual({
      anthropicApiKey: '***',
      providers: [{ type: 'anthropic', apiKey: '***', baseUrl: 'https://provider.example' }],
    });
  });

  it('preserves credential removal and model tombstones', () => {
    expect(committedSettingsPatch({ anthropicApiKey: '', planningModel: null },
      ['anthropic_api_key', 'planning_model'])).toEqual({
      anthropicApiKey: '', planningModel: null, defaultModel: null,
    });
  });
});


// ─── Jev routing ─────────────────────────────────────────────────────

describe('jev routing settings', () => {
  it('reads and writes the Jev switch under the server key', () => {
    expect(transformSettingsRows([{ key: 'jev_decisions_enabled', value: 'False' }]))
      .toMatchObject({ jevDecisionsEnabled: false });
    expect(diffSettingsForWrite({ jevDecisionsEnabled: false }, { jevDecisionsEnabled: true }))
      .toEqual({ jev_decisions_enabled: 'false' });
  });

  it('keeps the routing it holds when the server sends none', () => {
    const held = { routing: { mode: 'jev' } };

    expect(mergeRecommendedModels(held, { routing: { mode: 'off' } }).routing).toEqual({ mode: 'off' });
    expect(mergeRecommendedModels(held, {}).routing).toEqual({ mode: 'jev' });
    expect(mergeRecommendedModels({}, {}).routing).toBeNull();
  });

  const COMPAT_GATE = { provider: 'openai-compatible', model: 'llama', followsRouterPick: true };
  const MINDS_GATE = { provider: 'minds-cloud', model: 'mindshub_air', followsRouterPick: false };

  it.each([
    [null, MINDS_GATE, true], // older server: it still gates on the row
    [{ mode: 'jev', routerProvider: 'minds-cloud' }, MINDS_GATE, false],
    [{ mode: 'llm', routerProvider: 'anthropic' }, null, false],
    // The pick is the only router model there, whatever provider is stored.
    [{ mode: 'llm', routerProvider: 'openai-compatible' }, COMPAT_GATE, true],
    [{ mode: 'llm', routerProvider: 'openai-compatible' }, null, true],
    [{ mode: 'own', routerProvider: 'minds-cloud' }, COMPAT_GATE, true],
  ])('shows the router row for routing %j and gate %j: %s', (routing, gate, shown) => {
    expect(showRouterRoleRow(routing, gate)).toBe(shown);
  });

  it.each([
    [{ mode: 'jev' }, 'minds-cloud', true],
    [{ mode: 'off' }, 'minds-cloud', true],
    // The switch also turns off Jev's completion check on a MindsHub coding model.
    [{ mode: 'llm' }, 'minds-cloud', true],
    [{ mode: 'own' }, 'minds-cloud', true],
    [{ mode: 'llm' }, 'anthropic', false],
    [{ mode: 'own' }, 'openai-compatible', false],
    [null, 'minds-cloud', false], // older server: nothing to save
  ])('shows the Jev switch for routing %j with coding on %s: %s', (routing, coding, shown) => {
    expect(showJevSwitch(routing, coding)).toBe(shown);
  });
});

describe('jevOffForZdr', () => {
  it.each([
    [{ mode: 'jev', zdr: true }, true],
    [{ mode: 'jev', zdr: false }, false],
    [{ mode: 'jev' }, false],
    [null, false],
    ['jev', false],
  ])('reads %j as %s', (routing, off) => {
    expect(jevOffForZdr(routing)).toBe(off);
  });
});

describe('zdrUnknown', () => {
  it.each([
    [{ zdr: true, zdrState: 'unknown' }, true],
    [{ zdr: true, zdrState: 'on' }, false],
    [{ zdr: true }, false],
    [{ zdr: false, zdrState: 'unknown' }, false],
    [null, false],
  ])('reads %j as %s', (routing, unknown) => {
    expect(zdrUnknown(routing)).toBe(unknown);
  });
});

describe('jev classification setting', () => {
  it('reads and writes the switch under the server key', () => {
    expect(transformSettingsRows([{ key: 'jev_classify_enabled', value: 'False' }]))
      .toMatchObject({ jevClassifyEnabled: false });
    expect(diffSettingsForWrite({ jevClassifyEnabled: false }, { jevClassifyEnabled: true }))
      .toEqual({ jev_classify_enabled: 'false' });
  });

  it.each([
    [{ jevClassifyEnabled: true }, 'minds-cloud', { shown: true, available: true, checked: true }],
    [{ jevClassifyEnabled: false }, 'minds-cloud', { shown: true, available: true, checked: false }],
    // Elsewhere the agent has no classify(): off and locked, whatever is stored.
    [{ jevClassifyEnabled: true }, 'anthropic', { shown: true, available: false, checked: false }],
    [{ jevClassifyEnabled: true }, 'openai-compatible', { shown: true, available: false, checked: false }],
    // A server without the setting: nothing to save.
    [{}, 'minds-cloud', { shown: false, available: true, checked: true }],
  ])('for settings %j with coding on %s: %j', (settings, coding, state) => {
    expect(jevClassifySwitch(settings, coding)).toEqual({ ...state, zdr: false });
  });

  it('shows off and locked under zero data retention, whatever is stored', () => {
    expect(jevClassifySwitch({ jevClassifyEnabled: true }, 'minds-cloud', true))
      .toEqual({ shown: true, available: false, zdr: true, checked: false });
  });
});


describe('routerPlanningModel', () => {
  const pair = { 'minds-cloud': ['mindshub_air', 'kimi', 'kimi'], anthropic: ['claude-sonnet-5', 'claude-haiku-5', ''] };

  it('is the stored planning pick when there is one', () => {
    expect(routerPlanningModel({ planningModel: 'gpt-6-astra', recommendedPair: pair })).toBe('gpt-6-astra');
  });

  it("falls back to the model the server starts the planning role on when nothing is stored", () => {
    expect(routerPlanningModel({ planningModel: null, recommendedPair: pair })).toBe('mindshub_air');
    expect(routerPlanningModel({ planningProvider: 'anthropic', recommendedPair: pair })).toBe('claude-sonnet-5');
  });

  it('is empty before the server has said', () => {
    expect(routerPlanningModel({})).toBe('');
  });

  it('feeds the Model Router line from the settings an account without a stored pick has', () => {
    const settings = transformSettingsRows([
      { key: 'planning_model', value: null, is_set: false, is_sensitive: false },
    ]);
    settings.recommendedPair = pair;
    const models = [{ id: 'mindshub_air', name: 'MindsHub Air' }, { id: 'kimi', name: 'Kimi' }];
    expect(modelRouterDetail(models, {
      planningModel: routerPlanningModel(settings),
      planningProvider: effectiveRoleProvider(settings, 'planning'),
      modelEnabled: { mindshub_air: true, kimi: true },
    })).toBe('MindsHub Air');
  });

  it("shows the start model's own default effort, not the saved one, when nothing is stored", () => {
    const settings = transformSettingsRows([
      { key: 'planning_model', value: null, is_set: false, is_sensitive: false },
      { key: 'planning_reasoning_effort', value: 'low', is_set: true, is_sensitive: false },
    ]);
    settings.recommendedPair = { 'minds-cloud': ['kimi', 'kimi', 'kimi'] };
    const meta = (s) => ({
      planningModel: routerPlanningModel(s),
      planningProvider: effectiveRoleProvider(s, 'planning'),
      planningModelStored: !!effectiveRoleModel(s, 'planning'),
      planningReasoningEffort: s.planningReasoningEffort,
      modelEnabled: { kimi: true },
      modelEfforts: { kimi: { efforts: ['low', 'medium', 'high'], default: 'high' } },
    });
    const models = [{ id: 'kimi', name: 'Kimi' }];
    expect(modelRouterDetail(models, meta(settings))).toBe('Kimi · High');
    expect(modelRouterDetail(models, meta({ ...settings, planningModel: 'kimi' }))).toBe('Kimi · Low');
  });
});

describe('router models in Settings (MindsHub auto)', () => {
  it('buildModelOptions lists auto first with the MindsHub mark and a description', () => {
    const options = buildModelOptions(
      'sonnet', ['sonnet', 'auto'], false, false, {}, { auto: 'Auto' },
      { modelProviders: { auto: 'mindshub', sonnet: 'anthropic' }, routerModels: ['auto'] },
    );
    expect(options.map((o) => o.value)).toEqual(['auto', 'sonnet']);
    expect(options[0]).toMatchObject({
      label: 'Auto', maker: 'mindshub', description: 'Picks the best model for each task',
    });
    expect(options[1]).not.toHaveProperty('description');
  });

  it('mergeRecommendedModels takes routerModels with the MindsHub list, and keeps it otherwise', () => {
    const live = mergeRecommendedModels({}, {
      recommendedModels: { 'minds-cloud': ['auto', 'sonnet'] },
      routerModels: ['auto', 7, ''],
    });
    expect(live.routerModels).toEqual(['auto']);
    // A failed MindsHub read keeps what we hold.
    expect(mergeRecommendedModels({ routerModels: ['auto'] }, { recommendedModels: {} }).routerModels).toEqual(['auto']);
    // An older server sends none.
    expect(mergeRecommendedModels({}, { recommendedModels: { 'minds-cloud': ['sonnet'] } }).routerModels).toEqual([]);
  });
});

describe('decision models (ENG-5770)', () => {
  it('reads model ids, once each, and nothing else', () => {
    expect(decisionModelsOf(['jev-1.13.0', 'jev', 'jev', '', 4, null, { id: 'x' }])).toEqual(['jev-1.13.0', 'jev']);
    expect(decisionModelsOf(undefined)).toEqual([]);
    expect(decisionModelsOf({ jev: 1 })).toEqual([]);
  });

  it("takes the answer's list and default, empty without a MindsHub key, and keeps ours from an older server", () => {
    const held = { decisionModels: ['jev'], decisionModelDefault: 'jev' };
    expect(mergeRecommendedModels(held, { decisionModels: ['jev-1.13.0', 'jev'], decisionModelDefault: 'jev' }))
      .toMatchObject({ decisionModels: ['jev-1.13.0', 'jev'], decisionModelDefault: 'jev' });
    // No MindsHub key: an empty list, and no default.
    expect(mergeRecommendedModels(held, { decisionModels: [] })).toMatchObject({ decisionModels: [], decisionModelDefault: '' });
    expect(mergeRecommendedModels(held, { recommendedModels: {} })).toMatchObject(held);
  });
});

describe('video model and profile (ENG-6075)', () => {
  const MUSE = 'aurora-video-1';
  const REEL = 'reel-video-1';

  it("maps the server's video settings keys, and reads the profile from them", () => {
    expect(diffSettingsForWrite({ videoModel: MUSE }, { videoModel: REEL })).toEqual({ video_model: MUSE });
    expect(diffSettingsForWrite({ videoDuration: 12, videoRatio: '9:16' }, { videoDuration: 10, videoRatio: '16:9' }))
      .toEqual({ video_duration: '12', video_ratio: '9:16' });
    expect(diffSettingsForWrite({ videoGenerationEnabled: false }, { videoGenerationEnabled: true }))
      .toEqual({ video_generation_enabled: 'false' });
    const rows = transformSettingsRows([
      { key: 'video_duration', value: '12', is_set: true },
      { key: 'video_ratio', value: '9:16', is_set: true },
      { key: 'video_moderation', value: 'low', is_set: true },
      { key: 'video_generation_enabled', value: 'False', is_set: true },
    ]);
    expect(videoProfileOf(rows)).toEqual({ duration: 12, ratio: '9:16', resolution: '720p', moderation: 'low' });
    expect(rows.videoGenerationEnabled).toBe(false);
    expect(videoProfileOf({})).toEqual(VIDEO_PROFILE_DEFAULTS);
  });

  it("keeps the server's video availability answer", () => {
    const video = { available: false, reason: 'zdr_restricted', model: null };
    expect(mergeRecommendedModels({}, { recommendedModels: { 'minds-cloud': ['a'] }, video }).videoAvailability).toEqual(video);
    expect(mergeRecommendedModels({ videoAvailability: video }, { recommendedModels: {} }).videoAvailability).toEqual(video);
  });

  it('reads an unset video_model as no pick', () => {
    expect(transformSettingsRows([{ key: 'video_model', value: MUSE, is_set: false }]).videoModel).toBeUndefined();
    expect(transformSettingsRows([]).videoModels).toEqual([]);
  });

  it('takes the video list from the server and keeps it out of chat lists', () => {
    const merged = mergeRecommendedModels({}, {
      recommendedModels: { 'minds-cloud': ['mindshub_air', MUSE] },
      videoModels: [MUSE, REEL],
      videoModelDefault: MUSE,
    });
    expect(merged.videoModels).toEqual([MUSE, REEL]);
    expect(merged.videoModelDefault).toBe(MUSE);
    expect(merged.recommendedModels['minds-cloud']).toEqual(['mindshub_air']);
  });

  it('keeps the held video list when MindsHub could not be read, drops it when read empty', () => {
    const held = { videoModels: [MUSE], videoModelDefault: MUSE };
    expect(mergeRecommendedModels(held, { recommendedModels: { 'minds-cloud': [] }, videoModels: [] }).videoModels).toEqual([MUSE]);
    const read = mergeRecommendedModels(held, { recommendedModels: { 'minds-cloud': ['mindshub_air'] }, videoModels: [] });
    expect(read.videoModels).toEqual([]);
    expect(read.videoModelDefault).toBe('');
  });

  it('resolves the pick: stored, then catalog default, then the first listed, never a compiled one', () => {
    expect(resolveVideoModel(REEL, { catalogDefault: MUSE, models: [MUSE] })).toBe(REEL);
    expect(resolveVideoModel('', { catalogDefault: MUSE, models: [REEL] })).toBe(MUSE);
    expect(resolveVideoModel(undefined, { models: [REEL] })).toBe(REEL);
    expect(resolveVideoModel(undefined, {})).toBe('');
  });

  it('normalizes the profile into the limits', () => {
    expect(normalizeVideoProfile(null)).toEqual(VIDEO_PROFILE_DEFAULTS);
    expect(normalizeVideoProfile({ duration: 99, ratio: '2:1', resolution: '4k', moderation: 'off' }))
      .toEqual({ ...VIDEO_PROFILE_DEFAULTS, duration: VIDEO_DURATION_MAX });
    expect(normalizeVideoProfile({ duration: 1.4, ratio: '21:9', moderation: 'low' }))
      .toEqual({ duration: VIDEO_DURATION_MIN, ratio: '21:9', resolution: '720p', moderation: 'low' });
    expect(VIDEO_RATIOS).toEqual(['16:9', '9:16', '4:3', '3:4', '1:1', '21:9']);
  });
});

describe('generated audio settings (ENG-6108)', () => {
  it('reads the audio list, the music default and availability, and keeps audio models out of chat lists', () => {
    const audio = { available: true, reason: null, models: { music: 'music_v2', voiceover: 'tts_flash' }, voice: { id: 'v1', name: 'Rachel' } };
    const merged = mergeRecommendedModels({}, {
      recommendedModels: { 'minds-cloud': ['mindshub_air', 'tts_flash'] },
      audioModels: ['music_v2', 'tts_flash'],
      musicModels: ['music_v2'],
      musicModelDefault: 'music_v2',
      audio,
    });
    expect(merged.audioModels).toEqual(['music_v2', 'tts_flash']);
    expect(merged.musicModels).toEqual(['music_v2']);
    expect(merged.musicModelDefault).toBe('music_v2');
    expect(merged.audioAvailability).toEqual(audio);
    expect(merged.recommendedModels['minds-cloud']).toEqual(['mindshub_air']);
  });

  it("maps the person's voice and the music switch both ways", () => {
    const rows = [
      { key: 'voiceover_voice_id', value: 'v1', is_set: true },
      { key: 'voiceover_voice_name', value: 'Rachel', is_set: true },
      { key: 'music_generation_enabled', value: 'false', is_set: true },
      { key: 'music_model', value: 'music_v2', is_set: false },
    ];
    const settings = transformSettingsRows(rows);
    expect(settings.voiceoverVoiceId).toBe('v1');
    expect(settings.voiceoverVoiceName).toBe('Rachel');
    expect(settings.musicModel).toBeUndefined();
    expect(transformSettingsRows([]).audioModels).toEqual([]);
    expect(transformSettingsRows([]).musicModels).toEqual([]);
  });

  it('keeps the held music list when MindsHub could not be read, drops it when read empty', () => {
    const held = { musicModels: ['music_v2'] };
    expect(mergeRecommendedModels(held, { recommendedModels: { 'minds-cloud': [] }, musicModels: [] }).musicModels).toEqual(['music_v2']);
    expect(mergeRecommendedModels(held, { recommendedModels: { 'minds-cloud': ['mindshub_air'] }, musicModels: [] }).musicModels).toEqual([]);
  });
});
