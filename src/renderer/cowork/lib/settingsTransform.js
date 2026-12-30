/**
 * Settings translation layer — pure functions, no network calls.
 *
 * Translates between the three representations of settings data:
 *
 *   1. **Server (DB)**: snake_case keys, string values, sensitive fields
 *      returned as {is_sensitive: true, is_set: bool} without the value.
 *      Provider enums use underscores: "openai_compatible", "minds_cloud".
 *
 *   2. **React state**: camelCase keys, parsed values (booleans, objects).
 *      Sensitive fields masked as "***" when set, empty string when unset.
 *      Provider UI types use hyphens: "openai-compatible", "minds-cloud".
 *
 *   3. **Provider cards** (providers_json): array of {type, apiKey, baseUrl, ...}
 *      objects that drive the Settings UI cards. Backfilled from individual
 *      API key settings on read; synced back on write.
 */

import { MINDS_API_BASE } from '../../lib/mindsUrls';
import { mindsServesOpenAiCompatible, endpointHost, mindsApiRoot } from '../../../shared/minds-endpoint';
import { isModelLocked, isRouterModel, knownModelCoveredByTier, knownModelDisabledReasons, latestAliasIds, orderByFamily, routerModelFields, routerModelsFirst, unavailableModelFields } from './modelCatalog';
import i18n from '../../lib/i18n';

/* User-facing copy, translated when it is read (never at import). */
const tr = (key, vars) => i18n.t(`messages.settingsTransform.${key}`, { ns: 'projects', ...vars });

// ─── Key maps ──────────────────────────────────────────────────────────

/** Server snake_case → client camelCase */
export const SETTINGS_KEY_MAP = {
  anthropic_api_key: 'anthropicApiKey',
  openai_api_key: 'openaiApiKey',
  gemini_api_key: 'geminiApiKey',
  openai_compatible_api_key: 'openaiCompatibleApiKey',
  minds_api_key: 'mindsApiKey',
  minds_url: 'mindsUrl',
  planning_provider: 'planningProvider',
  planning_model: 'planningModel',
  planning_reasoning_effort: 'planningReasoningEffort',
  coding_provider: 'codingProvider',
  coding_model: 'codingModel',
  coding_reasoning_effort: 'codingReasoningEffort',
  coding_agent_engine: 'codingAgentEngine',
  coding_agent_model: 'codingAgentModel',
  // Router role — history summarization, on the user's pick. The
  // respond-or-delegate gate ahead of each turn resolves its own model
  // server-side (ENG-1851; `settings.gate`, see routerRoleSubtitle) and only
  // runs on this pick for openai-compatible, which has no default to fall to.
  router_provider: 'routerProvider',
  router_model: 'routerModel',
  // The model Anton's generate_image tool runs on (ENG-4024). Image models are
  // served by MindsHub alone, so the role has no provider of its own.
  image_model: 'imageModel',
  // The model video generation runs on, and a clip's defaults (ENG-6075):
  // served by MindsHub, like the image model. `video_generation_enabled` is
  // the organization's switch.
  video_model: 'videoModel',
  video_duration: 'videoDuration',
  video_ratio: 'videoRatio',
  video_resolution: 'videoResolution',
  video_moderation: 'videoModeration',
  video_generation_enabled: 'videoGenerationEnabled',
  // Generated music and the default voice-over voice (ENG-6108), on MindsHub's
  // audio models: `music_generation_enabled` is the organization's switch.
  music_model: 'musicModel',
  music_generation_enabled: 'musicGenerationEnabled',
  voiceover_voice_id: 'voiceoverVoiceId',
  voiceover_voice_name: 'voiceoverVoiceName',
  openai_base_url: 'openaiBaseUrl',
  model_mode: 'modelMode',
  model_overrides: 'modelOverrides',
  providers_json: 'providers',
  provider_status: 'providerStatus',
  provider_status_details: 'providerStatusDetails',
  auto_pin: 'autoPin',
  show_dots: 'showDots',
  show_counters: 'showCounters',
  schedule_keep_awake: 'scheduleKeepAwake',
  schedule_notify_failed: 'scheduleNotifyFailed',
  schedule_notify_succeeded: 'scheduleNotifySucceeded',
  show_figure_sources: 'showFigureSources',
  nav_title: 'navTitle',
  nav_title_color: 'navTitleColor',
  nav_logo: 'navLogo',
  favicon: 'favicon',
  show_theme_toggle: 'showThemeToggle',
  show_8bit_toggle: 'show8bitToggle',
  show_coding_mode_toggle: 'showCodingModeToggle',
  accent_variant: 'accentVariant',
  memory_enabled: 'memoryEnabled',
  memory_mode: 'memoryMode',
  episodic_memory: 'episodicMemory',
  browser_enabled: 'browserEnabled',
  // "Talk to your Mac" (ENG-5748): off by default. Main follows it from the
  // server's /computer/status, which the save tells it to read again.
  computer_control_enabled: 'computerControlEnabled',
  // Whether the person approves consequential browser steps on a card (default
  // on; lib/browserPrefs.js reads anything but false as on).
  browser_approve_steps: 'browserApproveSteps',
  // Whether the browser pane opens by itself only when the person is needed,
  // with a turn's browser steps as one row (default on; lib/browserPrefs.js).
  browser_only_when_needed: 'browserOnlyWhenNeeded',
  // Whether the desktop agent keeps short lessons per site and reads them on
  // the next visit (default on; lib/browserPrefs.js).
  learn_from_sites: 'learnFromSites',
  // When the person last turned approvals off, stamped by the server (epoch
  // ms, its clock): the app approves only steps held after it
  // (lib/browserPrefs.js). Read only (WRITE_SKIP).
  browser_approve_steps_off_at: 'browserApproveStepsOffAt',
  proactive_dashboards: 'proactiveDashboards',
  act_first: 'actFirst',
  // Chart blocks, inline artifacts and widgets in the agent's replies (on by
  // default). Off, anton is taught none of them (ENG-4904).
  inline_visuals: 'inlineVisuals',
  // "Suggest next steps" (on by default): one short idea for what to do next
  // after real work (ENG-5349).
  proactive_mode: 'proactiveMode',
  // Off sends every MindsHub turn to the agent: no Jev routing or checks.
  jev_decisions_enabled: 'jevDecisionsEnabled',
  // Off takes the scratchpad's classify() and classify_yes_no() from the agent.
  jev_classify_enabled: 'jevClassifyEnabled',
  // The organization's own decision model (admins set it): with it, or with
  // Jev on MindsHub, the shared browser has a decisions model to pick its steps.
  decision_model_url: 'decisionModelUrl',
  decision_model_api_key: 'decisionModelApiKey',
  decision_model: 'decisionModel',
  // The search provider the agent uses off MindsHub (ENG-6076): none, exa or
  // brave; an Exa-compatible endpoint's URL; its key, a secret ('***' when set).
  web_search_provider: 'webSearchProvider',
  web_search_base_url: 'webSearchBaseUrl',
  web_search_api_key: 'webSearchApiKey',
  limits_enabled: 'limitsEnabled',
  max_tool_rounds: 'maxToolRounds',
  max_continuations: 'maxContinuations',
  max_turn_tokens: 'maxTurnTokens',
  publish_url: 'publishUrl',
  greeting: 'greeting',
  tone: 'tone',
  harness: 'harness',
  coding_mode_enabled: 'codingModeEnabled',
  harness_claude_code_enabled: 'harnessClaudeCodeEnabled',
};

/** Client camelCase → server snake_case */
export const CLIENT_TO_SERVER = Object.fromEntries(
  Object.entries(SETTINGS_KEY_MAP).map(([s, c]) => [c, s]),
);

/** Fields whose server value is a JSON string that the client uses as an object. */
const JSON_FIELDS = new Set(['modelOverrides', 'providers', 'providerStatus', 'providerStatusDetails']);

const PROVIDER_TO_CLIENT = {
  openai_compatible: 'openai-compatible',
  minds_cloud: 'minds-cloud',
};

const PROVIDER_TO_SERVER = {
  'openai-compatible': 'openai_compatible',
  'minds-cloud': 'minds_cloud',
};

const PROVIDER_FIELDS = new Set(['planningProvider', 'codingProvider', 'routerProvider']);

export function providerValueToType(value) {
  if (!value) return '';
  return PROVIDER_TO_CLIENT[value] || value;
}

export function providerTypeToServerValue(value) {
  if (!value) return '';
  return PROVIDER_TO_SERVER[value] || value;
}

// ─── Effective (server-executed) role config ────────────────────────
//
// ENG-739: the model/provider a role ACTUALLY runs on comes from the
// canonical planning_model / coding_model (+ *_provider) settings — the flat
// fields cowork-server resolves from at turn time. `model_overrides` is
// orphaned renderer state the server stopped reading (resolution moved off the
// nested blob and its reader, cowork/runtime/inference.py, was removed). The
// picker used to source its "current model" from `model_overrides`, so a stale
// planning_model pin — e.g. a login-written `latest:sonnet` — was invisible in
// the picker: it showed the override's model as already-selected, offered no
// change to save, and a stuck free-tier user had no self-serve recovery. These
// helpers read the executed field so the pin surfaces (via the stale
// placeholder in resolveModelPickerValue) and picking an enabled model is a
// real, savable change — matching what a direct PUT /settings/planning_model
// does. Never consult `model_overrides` for the current value.
export function effectiveRoleModel(settings, role) {
  const s = settings || {};
  if (role === 'planning') return s.planningModel ?? s.defaultModel ?? '';
  if (role === 'router') return s.routerModel ?? '';
  return s.codingModel ?? '';
}

/**
 * The planning model a send on Model Router runs: the stored pick, else the
 * model the server starts the planning role on (`recommendedPair`, which it
 * builds from the same availability-adjusted default resolution uses). The
 * same fallback the Settings planning row shows when nothing is stored.
 */
export function routerPlanningModel(settings) {
  const stored = effectiveRoleModel(settings, 'planning');
  if (stored) return stored;
  const pair = (settings?.recommendedPair || {})[effectiveRoleProvider(settings, 'planning')] || [];
  return pair[0] || '';
}

export function effectiveRoleProvider(settings, role) {
  const s = settings || {};
  const raw = role === 'planning' ? s.planningProvider
    : role === 'router' ? s.routerProvider
    : s.codingProvider;
  return providerValueToType(raw) || 'minds-cloud';
}

// ─── Static metadata ────────────────────────────────────────────────

// Model names are NOT maintained in this repo. The cowork-server
// (`RECOMMENDED_MODELS` / `RECOMMENDED_PAIR` in app_settings.py) is the
// single source of truth for every provider — it's served by
// `/settings/recommended-models` and overlaid onto `recommendedModels` /
// `recommendedPair` in fetchSettings(). The buckets below are empty
// placeholders so the structure exists before the overlay lands (and so an
// offline shell degrades to free-text model inputs rather than crashing).
export const STATIC_SETTINGS = {
  providerTypes: ['minds-cloud', 'anthropic', 'openai', 'gemini', 'openai-compatible'],
  providerTypeLabels: {
    'minds-cloud': 'MindsHub',
    anthropic: 'Anthropic',
    openai: 'OpenAI',
    gemini: 'Gemini',
    'openai-compatible': 'OpenAI-compatible',
  },
  // Per-provider model id lists (filled at runtime by the backend overlay).
  recommendedModels: {
    'minds-cloud': [], anthropic: [], openai: [], gemini: [], 'openai-compatible': [],
  },
  // Per-provider default model tuple (filled at runtime by the backend
  // overlay). Historically [planning, coding]; extended to
  // [planning, coding, router]. A missing 3rd slot falls back to the coding
  // default in the UI, so an un-upgraded backend still works.
  recommendedPair: {
    'minds-cloud': ['', '', ''], anthropic: ['', '', ''], openai: ['', '', ''], gemini: ['', '', ''], 'openai-compatible': ['', '', ''],
  },
  // Image model ids (ENG-4024): MindsHub's `kind: "image"` rows, in catalog
  // order, kept out of every chat list above (filled at runtime by the
  // overlay). `imageModelDefault` is the catalog's `default_for: ["image"]`.
  imageModels: [],
  imageModelDefault: '',
  // Video model ids (ENG-6075): the recommended-models answer's
  // `videoModels`, kept out of every chat list like the image models.
  // Empty when no provider serves one; never a compiled default.
  videoModels: [],
  videoModelDefault: '',
  // Music models (ENG-6108), kept out of every chat list like the video ones.
  audioModels: [],
  musicModels: [],
  musicModelDefault: '',
  // Whether video can be generated now and why not (the answer's `video`:
  // `{available, reason, message, model, profile, choices}`), null until read.
  videoAvailability: null,
  // Whether generated audio can be made (the answer's `audio`: `{available, reason, message?, models, voice}`), null until read.
  audioAvailability: null,
  // Decision models MindsHub serves (ENG-5770): the recommended-models
  // answer's `decisionModels` ids, in its order (filled at runtime by the
  // overlay); their names ride `modelLabels`, a lock `modelEnabled`. Empty
  // (no MindsHub key, or a MindsHub that lists none): Jev alone.
  decisionModels: [],
  // What an unset or unlisted decision model resolves to, while the list has any.
  decisionModelDefault: '',
};

/* The recommended-models answer's `decisionModels`: model ids, in order.
   Anything else is dropped, and a repeated id is kept once. */
export function decisionModelsOf(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const id of raw) {
    if (typeof id !== 'string' || !id.trim() || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** The image role's compiled default (ENG-4024), shown only when neither the
 *  saved setting nor the catalog names one. Same value as cowork-server's. */
export const IMAGE_MODEL_FALLBACK = 'gpt-image-2.6-flare';

// ─── Model label derivation ─────────────────────────────────────────

const _cap = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

/**
 * Derive a human-readable label from a model id, so the UI never has to
 * maintain a parallel name map alongside the backend's id list. Pure and
 * family-aware (Claude / GPT / Gemini); unknown ids fall through to a
 * best-effort title-cased form. Resilient to new versions — adding
 * `claude-opus-4-9` server-side needs no change here.
 *
 *   claude-opus-4-8            → "Claude Opus 4.8"
 *   claude-haiku-4-5-20251001  → "Claude Haiku 4.5"  (date snapshot dropped)
 *   gpt-5.5-mini               → "GPT-5.5 Mini"
 *   gemini-3-flash-preview     → "Gemini 3 Flash Preview"
 *   o4-mini                    → "o4 Mini"
 *
 * This is the FALLBACK half of the naming rule, not the rule. Render paths must
 * call `displayModelLabel` (catalog label first) — calling this directly is
 * how the 402/403 card came to say "Mindshub air" under a picker that said
 * "MindsHub Air" (ENG-1638). Exported for tests and for displayModelLabel.
 */
export function modelLabel(id) {
  if (!id) return '';
  // Drop a trailing date snapshot suffix (e.g. -20251001).
  const s = String(id).replace(/-\d{6,}$/, '');
  if (s.startsWith('claude-')) {
    const [, family, ...ver] = s.split('-');
    const version = ver.join('.');
    return `Claude ${_cap(family)}${version ? ` ${version}` : ''}`;
  }
  if (s.startsWith('gpt-')) {
    const [head, ...rest] = s.slice(4).split('-');
    const family = /^\d/.test(head) ? `GPT-${head}` : `GPT ${_cap(head)}`;
    return `${family}${rest.map((t) => ` ${_cap(t)}`).join('')}`;
  }
  if (s.startsWith('gemini-')) {
    return `Gemini ${s.slice(7).split('-').map(_cap).join(' ')}`;
  }
  const [head, ...rest] = s.split('-');
  return rest.length ? `${head} ${rest.map(_cap).join(' ')}` : head;
}

/**
 * The display name for a model id: MindsHub's policy-supplied label when we
 * have one, else the id-derived form above. One rule, used by every picker, so
 * the composer and the Settings dropdown can't disagree about a model's name.
 *
 * `modelLabels` only ever covers minds-cloud (direct providers don't publish
 * labels), so the fallback is the normal case, not an error path.
 */
export function displayModelLabel(id, modelLabels = {}) {
  return (modelLabels && modelLabels[id]) || modelLabel(id);
}

/**
 * Map a provider's runtime model-id list to `{id, label}` options for
 * dropdowns. `recommendedModels` is the backend-overlaid map from settings.
 */
export function recommendedModelOptions(recommendedModels, providerType, modelLabels = {}) {
  const ids = (recommendedModels && recommendedModels[providerType]) || [];
  return ids.map((id) => ({ id, label: displayModelLabel(id, modelLabels) }));
}

/** `live` in the order of `current`, with ids new to `live` appended. */
function keepListOrder(current, live) {
  const held = (current || []).filter((id) => live.includes(id));
  return [...held, ...live.filter((id) => !held.includes(id))];
}

/**
 * Merge a `/settings/recommended-models` response into the settings we already
 * hold, returning just the keys it owns. Used by both the mount-time load and
 * the picker's on-open refresh so there is one rule for this, not two.
 *
 * Nothing empty from the server ever overwrites something we have:
 *
 *   - a per-provider list is replaced only when the live one is non-empty. An
 *     unconfigured provider comes back `[]` (`RECOMMENDED_MODELS['minds-cloud']`
 *     is an empty placeholder server-side), and so does a *failed* MindsHub
 *     fetch — the endpoint still answers 200. Overwriting on that empties the
 *     picker until the app restarts.
 *   - the id-keyed maps are replaced only when the live one is non-empty, for
 *     the same reason. An empty `modelEnabled` reads as "everything is
 *     available" and would silently unlock paid models; cowork-server refuses
 *     to persist an empty map for exactly this reason.
 *   - `modelDisabledReasons` says why a `modelEnabled` row is false, so it
 *     moves with that map and never on its own: replaced (by the live map, or
 *     by `{}` when the response carries none) exactly when `modelEnabled` is,
 *     and kept exactly when it is kept. A reason must never outlive the
 *     enabled map it described, and an empty reasons map is a real answer
 *     ("no row is restricted"), unlike an empty enabled map. The live map
 *     keeps only the reasons `knownModelDisabledReasons` recognizes, so a
 *     reason word the renderer does not know reads as no reason.
 *
 * The cost of that is a stale entry outliving a model's removal from the
 * policy, which self-corrects on the next successful fetch. Losing the list
 * does not self-correct, so this is the right way round.
 *
 * @param {object} prev current settings (or the freshly transformed rows)
 * @param {object|null} rec the endpoint's response, or null when it failed
 * @returns {object|null} the subset of settings keys to apply, null if nothing
 *   is usable (caller leaves what it has alone)
 */
export function mergeRecommendedModels(prev, rec, { keepOrder = false } = {}) {
  if (!rec || typeof rec !== 'object') return null;
  const base = prev || {};
  const overlayLists = (current, live, reorder) => {
    const merged = { ...current };
    for (const [k, v] of Object.entries(live || {})) {
      if (Array.isArray(v) && v.length) merged[k] = reorder ? reorder(current?.[k], v) : v;
    }
    return merged;
  };
  const hasEntries = (live) => !!live && typeof live === 'object' && Object.keys(live).length > 0;
  const overlayMap = (current, live) => (hasEntries(live) ? live : (current || {}));
  const liveReasons = knownModelDisabledReasons(rec.modelDisabledReasons);
  // Image models (ENG-4024): a non-empty live list replaces ours, and so does an
  // empty one once MindsHub was read (its chat bucket is filled only then).
  const liveImageModels = Array.isArray(rec.imageModels)
    ? rec.imageModels.filter((id) => typeof id === 'string' && id)
    : [];
  const mindsHubRead = Array.isArray(rec.recommendedModels?.['minds-cloud'])
    && rec.recommendedModels['minds-cloud'].length > 0;
  const imageListLive = liveImageModels.length > 0 || (mindsHubRead && Array.isArray(rec.imageModels));
  /* Where the MindsHub list came from: 'live' from a listing that worked, or
     'stored' when the listing failed and cowork-server served the ids its last
     good listing stored, with no labels, effort levels or grouping. The marker
     describes the 'minds-cloud' list, so it moves with that list: it is
     replaced whenever a response carries a non-empty one, and kept when the
     list is kept. Keeping the held marker whenever a response leaves it out,
     the way the maps below keep theirs, would hold 'stored' past a new list
     that carries no marker, and App would retry that list forever. A missing
     marker (an older server) reads as live. */
  const asMindsCatalog = (marker) => (marker === 'stored' ? 'stored' : 'live');
  const mindsCatalog = asMindsCatalog(mindsHubRead ? rec.mindsCatalog : base.mindsCatalog);
  // Video models (ENG-6075), the same way.
  const liveVideoModels = Array.isArray(rec.videoModels)
    ? rec.videoModels.filter((id) => typeof id === 'string' && id)
    : [];
  const videoListLive = liveVideoModels.length > 0 || (mindsHubRead && Array.isArray(rec.videoModels));
  const videoModels = liveVideoModels.length
    ? (keepOrder ? keepListOrder(base.videoModels, liveVideoModels) : liveVideoModels)
    : (videoListLive ? [] : (Array.isArray(base.videoModels) ? base.videoModels : []));
  // Audio models (ENG-6108: music, sound effects and voice-over), the same way.
  const liveAudioModels = Array.isArray(rec.audioModels)
    ? rec.audioModels.filter((id) => typeof id === 'string' && id)
    : [];
  const audioListLive = liveAudioModels.length > 0 || (mindsHubRead && Array.isArray(rec.audioModels));
  const audioModels = liveAudioModels.length
    ? (keepOrder ? keepListOrder(base.audioModels, liveAudioModels) : liveAudioModels)
    : (audioListLive ? [] : (Array.isArray(base.audioModels) ? base.audioModels : []));
  // The audio models that make music (ENG-6108), the music picker's list, the same way.
  const liveMusicModels = Array.isArray(rec.musicModels)
    ? rec.musicModels.filter((id) => typeof id === 'string' && id)
    : [];
  const musicListLive = liveMusicModels.length > 0 || (mindsHubRead && Array.isArray(rec.musicModels));
  const musicModels = liveMusicModels.length
    ? (keepOrder ? keepListOrder(base.musicModels, liveMusicModels) : liveMusicModels)
    : (musicListLive ? [] : (Array.isArray(base.musicModels) ? base.musicModels : []));
  const imageModels = liveImageModels.length
    ? (keepOrder ? keepListOrder(base.imageModels, liveImageModels) : liveImageModels)
    : (imageListLive ? [] : (Array.isArray(base.imageModels) ? base.imageModels : []));
  // No chat picker may offer one: a planning or coding role pinned to an image
  // model fails every turn. cowork-server already leaves them out of the chat
  // lists; stripping them here as well covers a bucket that lists them anyway
  // (an OpenAI-compatible endpoint pointed at MindsHub, say).
  const withoutImageModels = (buckets) => {
    if (imageModels.length === 0 && videoModels.length === 0 && audioModels.length === 0) return buckets;
    const image = new Set([...imageModels, ...videoModels, ...audioModels]);
    return Object.fromEntries(Object.entries(buckets).map(([k, ids]) => (
      [k, Array.isArray(ids) ? ids.filter((id) => !image.has(id)) : ids]
    )));
  };
  return {
    // `keepOrder` is for the refresh a picker fires as it opens: the list is on
    // screen by the time the response lands, so a row that moves is a row that
    // jumps under the cursor (ENG-1737). Ids we already hold keep their place,
    // new ids go on the end, ids the server dropped go. The mount-time load
    // takes the server's order as-is; it is the order the next open starts from.
    recommendedModels: withoutImageModels(
      overlayLists(base.recommendedModels, rec.recommendedModels, keepOrder ? keepListOrder : null),
    ),
    recommendedPair: overlayLists(base.recommendedPair, rec.recommendedPair),
    mindsCatalog,
    imageModels,
    videoModels,
    videoModelDefault: (typeof rec.videoModelDefault === 'string' && rec.videoModelDefault)
      || (videoListLive ? '' : base.videoModelDefault) || '',
    videoAvailability: rec.video && typeof rec.video === 'object' ? rec.video : (base.videoAvailability ?? null),
    audioModels,
    musicModels,
    musicModelDefault: (typeof rec.musicModelDefault === 'string' && rec.musicModelDefault)
      || (audioListLive ? '' : base.musicModelDefault) || '',
    audioAvailability: rec.audio && typeof rec.audio === 'object' ? rec.audio : (base.audioAvailability ?? null),
    // The answer's list is the list (empty without a MindsHub key); an
    // answer without the field (an older server) keeps ours.
    decisionModels: Array.isArray(rec.decisionModels)
      ? decisionModelsOf(rec.decisionModels)
      : (Array.isArray(base.decisionModels) ? base.decisionModels : []),
    decisionModelDefault: Array.isArray(rec.decisionModels)
      ? (typeof rec.decisionModelDefault === 'string' ? rec.decisionModelDefault : '')
      : (base.decisionModelDefault || ''),
    imageModelDefault: (typeof rec.imageModelDefault === 'string' && rec.imageModelDefault)
      || (imageListLive ? '' : base.imageModelDefault) || '',
    // Merged, not replaced: when the MindsHub fetch fails the server still
    // sends the static direct-provider entries, and taking that partial map
    // as the whole catalog dropped every MindsHub model's levels (ENG-2591).
    // A live entry wins over a held one; an entry the server omits is kept.
    modelEfforts: { ...(base.modelEfforts || {}), ...(overlayMap(null, rec.modelEfforts)) },
    modelEnabled: overlayMap(base.modelEnabled, rec.modelEnabled),
    modelDisabledReasons: hasEntries(rec.modelEnabled) ? liveReasons : (base.modelDisabledReasons || {}),
    // The cheapest plan covering each MindsHub model (ENG-4186). Same rule as
    // the other maps: an empty or missing one (older server, gate off, failed
    // fetch) keeps what we hold.
    modelCoveredByTier: overlayMap(base.modelCoveredByTier, knownModelCoveredByTier(rec.modelCoveredByTier)),
    modelLabels: overlayMap(base.modelLabels, rec.modelLabels),
    // Picker grouping metadata, same rule: an empty map from the server (older
    // cowork-server, BYOK provider, failed fetch) must not wipe what we hold.
    // Losing these degrades the picker to inferred sections and no "latest"
    // tags rather than breaking it.
    modelProviders: overlayMap(base.modelProviders, rec.modelProviders),
    modelFamilies: overlayMap(base.modelFamilies, rec.modelFamilies),
    // Which model the server's per-turn route gate runs on (ENG-1851). Sent by
    // servers that resolve it apart from the router pick; an older server sends
    // nothing and the row falls back to describing what that server does.
    gate: (rec.gate && typeof rec.gate === 'object') ? rec.gate : (base.gate ?? null),
    // Which gate decides turns now. Sent by servers with Jev routing; an older
    // server sends nothing, and the Settings page keeps its older layout.
    routing: (rec.routing && typeof rec.routing === 'object') ? rec.routing : (base.routing ?? null),
    // The model each role runs on now; differs from the saved pick while that model is unavailable.
    resolvedModels: (rec.resolvedModels && typeof rec.resolvedModels === 'object') ? rec.resolvedModels : (base.resolvedModels ?? null),
    // Whether the caller may change organization settings; an older server sends nothing, so they stay editable.
    canManageOrg: typeof rec.canManageOrg === 'boolean' ? rec.canManageOrg : (base.canManageOrg ?? null),
    // Router model ids (MindsHub's `auto`). Moves with the MindsHub list; an older server sends none.
    routerModels: mindsHubRead && Array.isArray(rec.routerModels)
      ? rec.routerModels.filter((id) => typeof id === 'string' && id)
      : (Array.isArray(base.routerModels) ? base.routerModels : []),
  };
}

// ─── Jev routing ────────────────────────────────────────────────────

/**
 * Whether Settings shows the "Routing and summarization model" row.
 *
 * A server that reports `routing` decides turns with Jev or a decision model
 * of the org's own, so the row only picks the summarization model and stays
 * hidden — except where the server resolved the role to openai-compatible,
 * which has no default model, so the row's pick is the only model the gate
 * and summaries can run on. Read from the server's resolution (`gate`,
 * `routing.routerProvider`), not the stored provider, which can name a
 * provider with no key that the server resolved elsewhere. An older server
 * (no `routing`) still gates on this role, so the row stays.
 */
export function showRouterRoleRow(routing, gate) {
  if (!routing || typeof routing !== 'object') return true;
  return gate?.followsRouterPick === true || routing.routerProvider === 'openai-compatible';
}

/**
 * Whether Settings shows the "Fast answers with Jev" switch: wherever it
 * changes something. That is while turns route with Jev on MindsHub (`jev`) or
 * have it turned off (`off`), and whenever the coding model runs on MindsHub,
 * where the switch also turns off Jev's check that the agent finished. On
 * other providers with an org's own decision model it would change nothing.
 * An older server (no `routing`) has no switch to save.
 */
export function showJevSwitch(routing, codingProviderType) {
  if (!routing || typeof routing !== 'object') return false;
  return routing.mode === 'jev' || routing.mode === 'off' || codingProviderType === 'minds-cloud';
}

/** Whether zero data retention keeps Jev off, whatever the switch says. Sent by servers with ZDR. */
export function jevOffForZdr(routing) {
  return !!routing && typeof routing === 'object' && routing.zdr === true;
}

/** Whether Jev is off only because the server couldn't read ZDR, so Settings mustn't name ZDR. */
export function zdrUnknown(routing) {
  return jevOffForZdr(routing) && routing.zdrState === 'unknown';
}

/**
 * The "Use Jev for classification" switch. Shown when the server has the
 * setting (a server always sends every setting it knows). The agent's
 * classify() runs on Jev, which only MindsHub serves, so the switch is usable,
 * and on unless turned off, only while the coding model runs on MindsHub;
 * elsewhere it shows off and locked. Under zero data retention (`zdr`) MindsHub
 * refuses Jev, so it shows off and locked there too.
 */
export function jevClassifySwitch(settings, codingProviderType, zdr = false) {
  const shown = typeof settings?.jevClassifyEnabled === 'boolean';
  const available = codingProviderType === 'minds-cloud' && !zdr;
  return { shown, available, zdr, checked: available && settings?.jevClassifyEnabled !== false };
}

// ─── Role row copy ──────────────────────────────────────────────────

/**
 * Subtitle for the router role's Settings row (ENG-1851).
 *
 * The router pick has two consumers: history summarization, and the
 * respond-or-delegate gate that runs ahead of each chat turn on a strict
 * latency budget. The server resolves the gate's model apart from the pick and
 * reports it as `gate` — `{ provider, model, followsRouterPick }` — and the row
 * shows that rather than restating the rule, so the copy stays true across the
 * UI/server OTA skew and whichever provider the server resolved the role to.
 * A server that sends no `gate` is one whose gate does run on this pick, and
 * the legacy copy describes it.
 *
 * Pure so the copy decision is unit-tested directly; RoleRow inlines the JSX.
 */
export function routerRoleSubtitle(gate, { rowProviderType = '', providerTypeLabels = {} } = {}) {
  if (!gate || typeof gate !== 'object') {
    return tr('routerSubtitle.legacy');
  }
  if (!gate.model) {
    return gate.followsRouterPick
      ? tr('routerSubtitle.gateOffUntilPicked')
      : tr('routerSubtitle.gateOffNoModel');
  }
  if (gate.followsRouterPick) {
    return tr('routerSubtitle.followsPick');
  }
  // Name the provider only when it is not the one this row shows — the server
  // may have resolved the role elsewhere (a stored provider with no key).
  return gate.provider && gate.provider !== rowProviderType
    ? tr('routerSubtitle.gateRunsOnWithProvider', { model: gate.model, provider: providerTypeLabels[gate.provider] || gate.provider })
    : tr('routerSubtitle.gateRunsOn', { model: gate.model });
}

// ─── Model picker select-value resolution ───────────────────────────

/**
 * Resolve which model id a role's picker should treat as "current," given a
 * provider that may have changed out from under a model saved for a
 * DIFFERENT provider. Pure so this substitution is unit-tested directly
 * (SettingsView.jsx's RoleRow inlines the JSX around it).
 *
 * `providerWasRepointed` (the role's stored provider itself didn't match any
 * configured provider card, e.g. it named a provider the user disconnected)
 * already substitutes the fallback. This covers the other, easy-to-miss way
 * a stored model goes stale: the PROVIDER field is already correct (e.g. an
 * SSO sign-in wrote `planning_provider: minds_cloud` server-side) but the
 * paired model field wasn't touched, so it still names a model from
 * whatever provider was configured before — an Anthropic id sitting under a
 * now-minds-cloud provider. minds-cloud has no free-text mode, so that
 * surfaces as `resolveModelPickerValue`'s "legacy — re-select a model"
 * stale-pin placeholder instead of just picking a valid model. Defaulting
 * to `fallbackModel` here is the same substitution an explicit provider
 * switch already gets via `setRoleDriver`.
 *
 * A BYOK provider (`allowOther: true`) is exempt: an unlisted id there is a
 * legitimate user-typed custom model, not staleness.
 *
 * @param {boolean} providerWasRepointed the role's provider field was itself stale
 * @param {string} storedModel the role's persisted model id ('' when unset)
 * @param {string[]} modelList the CURRENT provider's recommended model ids
 * @param {boolean} allowOther whether the current provider accepts a free-text id
 * @param {string} fallbackModel the current provider's recommended default for this role
 */
export function resolveRoleModel(providerWasRepointed, storedModel, modelList, allowOther, fallbackModel) {
  const list = Array.isArray(modelList) ? modelList : [];
  const modelStaleForProvider = !!storedModel && !allowOther && !list.includes(storedModel);
  return (providerWasRepointed || modelStaleForProvider) ? fallbackModel : storedModel;
}

/**
 * The model the Image model picker shows as current (ENG-4024): the saved
 * `image_model`, else the server's image default (`imageModelDefault`, from
 * cowork-server's `_image_model_default`), else the compiled default, exactly
 * as the server resolves it. Only a pick the user makes is ever written, so an
 * untouched picker leaves the server's default in charge (ENG-1632).
 *
 * Never substitutes another listed model: an id missing from `imageModels`
 * (saved or default) is returned as-is, and the picker shows it as one to
 * re-pick (resolveModelPickerValue) rather than reading as a different model
 * than generate_image will ask for.
 *
 * @param {string | null | undefined} stored settings.imageModel
 * @param {{ catalogDefault?: string }} [opts]
 */
export function resolveImageModel(stored, { catalogDefault = '' } = {}) {
  return stored || catalogDefault || IMAGE_MODEL_FALLBACK;
}

/**
 * The model the Video model picker shows as current (ENG-6075): the saved
 * `video_model`, else the catalog's video default, else the first video model
 * the person's providers list. There is no compiled default: with no video
 * model listed this is '', and Settings explains why.
 *
 * @param {string | null | undefined} stored settings.videoModel
 * @param {{ catalogDefault?: string, models?: string[] }} [opts]
 */
export function resolveVideoModel(stored, { catalogDefault = '', models = [] } = {}) {
  return stored || catalogDefault || (Array.isArray(models) ? models[0] : '') || '';
}

/** A generated clip's limits and choices (ENG-6075), as the video API takes them. */
export const VIDEO_DURATION_MIN = 4;
export const VIDEO_DURATION_MAX = 30;
export const VIDEO_RATIOS = ['16:9', '9:16', '4:3', '3:4', '1:1', '21:9'];
export const VIDEO_RESOLUTIONS = ['720p'];
export const VIDEO_MODERATION = ['auto', 'low'];
export const VIDEO_PROFILE_DEFAULTS = Object.freeze({ duration: 10, ratio: '16:9', resolution: '720p', moderation: 'auto' });

/**
 * A clip's defaults (`video_duration`, `video_ratio`, `video_resolution`,
 * `video_moderation`, or the availability answer's `profile`), every field
 * valid: a missing or unknown value takes its default, and the duration is a
 * whole number of seconds within the limits.
 *
 * @param {unknown} raw
 * @returns {{ duration: number, ratio: string, resolution: string, moderation: string }}
 */
export function normalizeVideoProfile(raw) {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const duration = Math.round(Number(value.duration));
  return {
    duration: Number.isFinite(duration)
      ? Math.min(VIDEO_DURATION_MAX, Math.max(VIDEO_DURATION_MIN, duration))
      : VIDEO_PROFILE_DEFAULTS.duration,
    ratio: VIDEO_RATIOS.includes(value.ratio) ? value.ratio : VIDEO_PROFILE_DEFAULTS.ratio,
    resolution: VIDEO_RESOLUTIONS.includes(value.resolution) ? value.resolution : VIDEO_PROFILE_DEFAULTS.resolution,
    moderation: VIDEO_MODERATION.includes(value.moderation) ? value.moderation : VIDEO_PROFILE_DEFAULTS.moderation,
  };
}

/**
 * Resolve the controlled <select> value + mode for the Agent-Models model
 * picker, given the currently-stored model and the provider's recommended
 * list. Pure so the desync rule is unit-tested directly (SettingsView.jsx
 * inlines the JSX around this).
 *
 * The invariant this enforces: the returned `selectValue` must always match a
 * rendered <option>, or selection silently breaks. A stored value that isn't
 * in `modelList` splits two ways:
 *
 *   - `allowOther` provider (anthropic/openai/…): it's a user-typed custom id →
 *     free-text mode (`__custom__`, with a text input).
 *   - minds-cloud (no free text): it's a stale pin, e.g. the login-written
 *     `latest:sonnet` → show it as a disabled placeholder (`__stale__`) so
 *     re-picking a listed model is a real change event that writes the model.
 *     Routing it through `__custom__` (never rendered for minds-cloud) is the
 *     ENG-739 bug: value matches no option → "Saved" changes nothing.
 *
 * @param {string} curModel   currently-stored model id ('' when unset)
 * @param {string[]} modelList provider's recommended model ids
 * @param {boolean} allowOther whether the provider accepts a free-text id
 * @param {boolean} forceCustom user has explicitly toggled "Other…" mode
 */
export function resolveModelPickerValue(curModel, modelList, allowOther, forceCustom = false) {
  const list = Array.isArray(modelList) ? modelList : [];
  const savedNotListed = !!curModel && !list.includes(curModel);
  const savedIsCustom = savedNotListed && allowOther;
  const showStalePin = savedNotListed && !allowOther;
  // Free-text mode requires a provider that accepts it. Gating on `allowOther`
  // keeps the invariant "selectValue always matches a rendered option" true
  // even when `forceCustom` lingers from a prior provider: toggling "Other…"
  // on Anthropic then repointing to minds-cloud (which renders neither a
  // `__custom__` option nor a text input) would otherwise wedge the control
  // into a blank, unwritable select — the same "Saved but not applied" bug via
  // a different door.
  const inputMode = (!!forceCustom || savedIsCustom) && allowOther;
  const selectValue = inputMode
    ? '__custom__'
    : (showStalePin ? '__stale__' : curModel);
  return { savedIsCustom, showStalePin, inputMode, selectValue };
}

/**
 * Build the model `<Select>` option list for the Agent-Models picker, given
 * `resolveModelPickerValue`'s `showStalePin` flag. Pairs with it: every
 * value `resolveModelPickerValue` can return (`selectValue`) has a matching
 * entry here, which is what keeps the ENG-739 invariant true end-to-end —
 * a stored pin or a locked model is always a real, rendered (if disabled)
 * option, never a value the control can silently desync on.
 *
 * @param {string} curModel     currently-stored model id
 * @param {string[]} modelList  provider's recommended model ids
 * @param {boolean} allowOther  whether to append the "Other…" custom-id entry
 * @param {boolean} showStalePin from resolveModelPickerValue
 * @param {Record<string, boolean>} modelEnabled per-model availability map
 *   (settings.modelEnabled); a model mapped to `false` renders disabled. Its
 *   tag comes from `unavailableModelFields`: "Needs credits" and `locked` (so
 *   the picker puts an "Add credits" button on the row), or "Restricted" and
 *   `restricted` when `meta.modelDisabledReasons` names an admin's model rule,
 *   or "Budget reached" and `budgetReached` when it names a spent budget.
 * @param {Record<string, string>} modelLabels per-model display label
 *   (settings.modelLabels, MindsHub-supplied). Display-only — the id/alias
 *   passed as `value` is still what's saved/resolved everywhere else. A
 *   model missing here (every direct provider; a minds-cloud model with no
 *   label) falls back to modelLabel()'s id-derived label.
 * @param {{
 *   modelProviders?: Record<string, string>,
 *   modelFamilies?: Record<string, string>,
 *   modelDisabledReasons?: Record<string, string>,
 *   modelCoveredByTier?: Record<string, string>,
 *   routerModels?: string[],
 * }} meta picker metadata from the settings blob
 */
export function buildModelOptions(
  curModel,
  modelList,
  allowOther,
  showStalePin,
  modelEnabled = {},
  modelLabels = {},
  meta = {},
) {
  const list = Array.isArray(modelList) ? modelList : [];
  const isLocked = (m) => isModelLocked(modelEnabled, m);
  const labelFor = (m) => displayModelLabel(m, modelLabels);

  const {
    modelProviders = {}, modelFamilies = {}, modelDisabledReasons = {}, modelCoveredByTier = {},
    routerModels,
  } = meta || {};
  const routerMeta = { routerModels, modelProviders };

  // Display-only ordering: a frozen version is listed directly under the alias it
  // froze. Total by construction — see orderByFamily; a dropped id would give
  // `showStalePin === false` with no rendered option, the ENG-739 desync class.
  // A router model leads, so it lists first in the MindsHub section.
  const ordered = routerModelsFirst(orderByFamily(list, modelFamilies), routerMeta);
  const latest = latestAliasIds(list, modelFamilies);

  const modelOption = (m) => {
    const locked = isLocked(m);
    return {
      value: m,
      label: labelFor(m),
      /*
       * A model the wallet can't currently pay for can't be picked. Letting it
       * be picked meant the turn ran a different, affordable model instead,
       * because resolution substitutes a pin it knows will be denied. So the
       * user was told one model wrote their code while another did.
       *
       * The row stays visible so the model is still discoverable, and `locked`
       * is what ModelSelect turns into the "Add credits" button on the row.
       * Closing the pick without that button would leave the row naming an
       * action it does not offer: the call site's top-up hint only renders when
       * the CURRENT model is locked, so it says nothing to someone sitting on an
       * affordable model and looking at one they can't pay for.
       *
       * A stored pin that is locked also still renders here, disabled and
       * selected, which is what keeps a saved value from ever being a value with
       * no matching option.
       *
       * A row an org admin's model rule blocks is closed the same way but is
       * `restricted`, not `locked`: credits cannot unlock it, so it carries no
       * "Add credits" button (see unavailableModelFields). A row the org's
       * spent budget closes is `budgetReached`, for the same reason.
       */
      disabled: locked,
      // Availability is the only row tag, and it rides on `tag`,
      // never in `label`: ModelSelect shows the selected label verbatim in the
      // closed trigger and filters on it. The "latest" note stays out of
      // `label` for the same reason. lib/modelPickerOptions builds both the same
      // way, so the pickers agree.
      ...unavailableModelFields(modelEnabled, modelDisabledReasons, m, modelCoveredByTier),
      // Which plan covers it. ModelSelect names it on a paid plan's
      // open rows, and on Free's wallet-locked rows as the plan to buy.
      ...(modelCoveredByTier?.[m] ? { coveredByTier: modelCoveredByTier[m] } : {}),
      ...(latest.has(m) ? { note: tr('latestNote') } : {}),
      // MindsHub's authoritative serving-vendor field, which decides the picker
      // section. Absent for every BYOK provider, where it falls back to inference.
      ...(modelProviders[m] ? { provider: modelProviders[m] } : {}),
      ...(isRouterModel(m, routerMeta) ? routerModelFields() : {}),
    };
  };

  return [
    ...(showStalePin
      // Labeled "legacy — re-select" (not "current") so it reads as an
      // action to take, not a selection: the same model may also appear
      // below as a real selectable row, and a bare "(current)" would look
      // like two identical, already-selected entries (ENG-739 review).
      ? [{
          value: '__stale__',
          label: tr('staleModel', { model: labelFor(curModel.replace(/^latest:/, '')) }),
          disabled: true,
          // `pin` keeps the special entries out of ModelSelect's provider
          // groups: 'top'/'bottom' render unheaded above/below the groups.
          pin: 'top',
        }]
      : []),
    // Wallet-based access, pay-as-you-go shape: a model the org's wallet can't
    // currently pay for renders disabled, carrying the route to credits on the
    // row. The "Needs credits" state rides in the same pill as the version state
    // rather than in the label, because a label suffix ate the width and
    // truncated to "…Add credits to unl.".
    ...ordered.map(modelOption),
    ...(allowOther ? [{ value: '__custom__', label: tr('otherModel'), pin: 'bottom' }] : []),
  ];
}

// ─── Row → client transform ─────────────────────────────────────────

/**
 * Transform a SettingResponse[] from the server into the flat camelCase
 * settings blob the React UI expects.
 *
 * Handles: key remapping, boolean parsing, JSON parsing, sensitive-field
 * masking, defaultModel derivation, and provider card backfill.
 */
export function transformSettingsRows(rows) {
  const result = { ...STATIC_SETTINGS, providerStatus: {}, providerStatusDetails: {}, providerStatusReasons: {} };

  for (const row of rows) {
    const clientKey = SETTINGS_KEY_MAP[row.key];
    if (!clientKey) continue;
    // The server's default for a budget: the safety limit in force while the
    // limits switch is off, and what a cleared field resets to. Kept apart
    // from the budget itself, which holds the user's saved value. A server
    // that predates `default` still reveals it on an unset row, whose value
    // is the default.
    if (clientKey in BUDGET_FIELDS) {
      const served = row.default ?? (row.is_set === false ? row.value : null);
      if (served != null) result.budgetDefaults = { ...result.budgetDefaults, [clientKey]: String(served) };
    }
    // An unset image_model carries the server's start-time default, not a pick:
    // leave it unset so the picker follows the live `imageModelDefault`.
    if ((clientKey === 'imageModel' || clientKey === 'videoModel' || clientKey === 'musicModel') && row.is_set === false) continue;
    if (row.is_sensitive) {
      result[clientKey] = row.is_set ? '***' : '';
    } else if (row.value != null) {
      if (row.value === 'True' || row.value === 'true') result[clientKey] = true;
      else if (row.value === 'False' || row.value === 'false') result[clientKey] = false;
      else if (JSON_FIELDS.has(clientKey)) {
        try { result[clientKey] = JSON.parse(row.value); } catch { result[clientKey] = row.value; }
      } else if (PROVIDER_FIELDS.has(clientKey)) {
        result[clientKey] = providerValueToType(row.value);
      } else {
        result[clientKey] = row.value;
      }
    }
  }

  result.defaultModel = result.planningModel || result.defaultModel;
  result.providers = backfillProviders(result);
  return result;
}

// ─── Provider card backfill ──────────────────────────────────────────

/**
 * Ensure the providers array reflects all configured API keys.
 *
 * The stored providers_json may be incomplete (e.g. migrated from
 * state.json with only some providers, or the user configured a key
 * via the Credentials section rather than a provider card).  This
 * backfills missing entries and masks API keys for display.
 */
function backfillProviders(result) {
  const providers = Array.isArray(result.providers)
    ? result.providers.map((p) => ({ ...p, type: providerValueToType(p.type) }))
    : [];
  const hasType = (t) => providers.some((p) => p.type === t);
  const rawPlanningType = providerValueToType(result.planningProvider);
  const rawCodingType = providerValueToType(result.codingProvider);

  // MindsHub is itself an OpenAI-compatible gateway, so a provider set to
  // openai-compatible may really be MindsHub — promote it so the UI shows a
  // MindsHub card instead of a phantom empty OpenAI-compatible row. The key
  // alone does not establish that, though: a user who signs in and then points
  // Cowork at a local model has one too, and promoting there hides the endpoint
  // they actually run on and costs them the card the save path reads to decide
  // a role can stay put. The base URL is what settles it.
  //
  // No OpenAI key is passed: this decides what the UI draws, not where a turn
  // goes, so a config with no base URL at all stays on the MindsHub card rather
  // than rendering a custom row that routes nowhere.
  const isMindsBacked = result.mindsApiKey === '***'
    && mindsServesOpenAiCompatible({
      baseUrl: result.openaiBaseUrl,
      mindsUrl: result.mindsUrl,
    });
  const planningType = (rawPlanningType === 'openai-compatible' && isMindsBacked) ? 'minds-cloud' : rawPlanningType;
  const codingType = (rawCodingType === 'openai-compatible' && isMindsBacked) ? 'minds-cloud' : rawCodingType;

  const activeTypes = [planningType, codingType].filter(Boolean);

  for (const type of activeTypes) {
    if (!hasType(type) && STATIC_SETTINGS.providerTypes.includes(type)) {
      const card = { type, apiKey: '', isDefault: type === planningType };
      // A base URL is this provider's credential, so a card reconstructed
      // without it reads as unconfigured — which is what repoints a role away
      // from a working local endpoint whose card was never persisted.
      if (type === 'openai-compatible' && result.openaiBaseUrl) {
        card.baseUrl = result.openaiBaseUrl;
        // A custom provider must carry a name or the Save button stays
        // disabled, so a card the user never created cannot be the reason
        // their settings will not save. The endpoint is the honest label.
        card.name = endpointHost(result.openaiBaseUrl) || 'OpenAI-compatible';
      }
      providers.push(card);
    }
  }

  if (result.anthropicApiKey === '***' && !hasType('anthropic')) {
    providers.push({ type: 'anthropic', apiKey: '***', isDefault: planningType === 'anthropic' });
  }
  if (result.mindsApiKey === '***' && !hasType('minds-cloud')) {
    providers.push({
      type: 'minds-cloud', apiKey: '***',
      mindsUrl: mindsApiRoot(result.mindsUrl) || MINDS_API_BASE,
      isDefault: planningType === 'minds-cloud',
    });
  }
  // Skip OpenAI backfill when the active provider is minds-cloud — the
  // stored openai_api_key may just be the Minds key copied during legacy
  // onboarding, and showing a phantom OpenAI card for it is confusing.
  if (result.openaiApiKey === '***' && !hasType('openai') && !isMindsBacked) {
    providers.push({ type: 'openai', apiKey: '***', isDefault: planningType === 'openai' });
  }

  // Stamp the masked sentinel on existing entries that have a stored key.
  // gemini / openai-compatible read their own slot, falling back to the shared
  // openai slot for display (mirrors the server-side provider_api_key fallback)
  // so a user on the legacy shared key still shows as configured.
  for (const p of providers) {
    if (p.type === 'anthropic' && result.anthropicApiKey === '***') p.apiKey = '***';
    if (p.type === 'openai' && result.openaiApiKey === '***') p.apiKey = '***';
    if (p.type === 'gemini' && (result.geminiApiKey === '***' || result.openaiApiKey === '***')) p.apiKey = '***';
    if (p.type === 'openai-compatible' && (result.openaiCompatibleApiKey === '***' || result.openaiApiKey === '***')) p.apiKey = '***';
    if (p.type === 'minds-cloud' && result.mindsApiKey === '***') p.apiKey = '***';
  }
  if (providers.length > 0 && !providers.some((p) => p.isDefault)) {
    providers[0].isDefault = true;
  }
  return providers;
}

// ─── Write diff ──────────────────────────────────────────────────────

/**
 * Diff the current settings against the last-fetched snapshot and return
 * only the server-key → value pairs that actually changed.
 *
 * Skips: masked sentinels ("***"), unchanged values, and keys that don't
 * map to a server setting.  JSON-encodes object values.
 */
/** Keys that are read from the server but never written back — they are
 *  transient UI-only state (e.g. provider test results), or the server's own
 *  stamp of when approvals went off. */
const WRITE_SKIP = new Set(['providerStatus', 'providerStatusDetails', 'providerStatusReasons', 'browserApproveStepsOffAt']);

// Accepted values remain usable if the canonical post-write read fails. Only
// acknowledged keys enter shared state, and credentials keep the read-side mask.
export function committedSettingsPatch(patch, serverKeys) {
  const confirmed = {};
  for (const serverKey of serverKeys) {
    const key = SETTINGS_KEY_MAP[serverKey];
    if (!key || !(key in patch) || WRITE_SKIP.has(key)) continue;
    const value = patch[key];
    if (key.endsWith('ApiKey')) confirmed[key] = value ? '***' : '';
    else if (key === 'providers' && Array.isArray(value)) {
      confirmed[key] = value.map((p) => ({ ...p, apiKey: p.apiKey ? '***' : '' }));
    } else confirmed[key] = value;
  }
  if ('planningModel' in confirmed) confirmed.defaultModel = confirmed.planningModel;
  return confirmed;
}

/** Writable only once a fetch shows the server knows them; see diffSettingsForWrite. */
const SERVED_ONLY_FIELDS = new Set(['limitsEnabled', 'scheduleNotifyFailed', 'scheduleNotifySucceeded']);

export function diffSettingsForWrite(patch, lastFetched) {
  const writes = {};
  for (const [clientKey, value] of Object.entries(patch)) {
    if (WRITE_SKIP.has(clientKey)) continue;
    /* Approve browser steps goes as given whenever a save carries it (the
       switch in Settings, a held step's card), whatever this tab last read:
       the server stamps when approvals went off on each write of off, and
       the app approves only steps held after that (lib/browserPrefs.js). So
       a card's Skip approvals reaches the server, and moves that time past
       the card, even where this tab already reads approvals off, and a card
       turning them back on is never dropped as unchanged. */
    const asGiven = clientKey === 'browserApproveSteps' && typeof value === 'boolean';
    const serverKey = CLIENT_TO_SERVER[clientKey];
    if (!serverKey) continue;
    if (value === '***') continue;
    // `null` is a tombstone ("clear the stored row"), handled by
    // updateSettings as a DELETE — never a PUT of the string "null".
    if (value === null) continue;
    // Budget keys are writable only when the server serves them: the server
    // returns a row for every settings field, so absence from the fetched
    // snapshot means an older server that would 400 the write (and fail the
    // whole multi-key save with it). Deliberately budget-scoped: lastFetched
    // is {} until the first successful fetch, so as a global rule this would
    // silently drop the first save of a session. For budget keys the trade
    // is worth it — absence really does mean a server that can't take them.
    // The limits switch and the scheduled-run notification choices ride the
    // same rule: they reached the server later.
    if ((clientKey in BUDGET_FIELDS || SERVED_ONLY_FIELDS.has(clientKey)) && !(clientKey in lastFetched)) continue;
    const prev = lastFetched[clientKey];
    if (!asGiven && prev === value) continue;
    if (typeof value === 'object' && JSON.stringify(prev) === JSON.stringify(value)) continue;
    if (JSON_FIELDS.has(clientKey) && typeof value === 'object') {
      writes[serverKey] = JSON.stringify(value);
    } else if (PROVIDER_FIELDS.has(clientKey)) {
      writes[serverKey] = providerTypeToServerValue(value);
    } else {
      writes[serverKey] = String(value);
    }
  }
  // A budget saved without the switch beside it reads, to the server, like a
  // renderer that predates the switch, and turns limits on at that scope. So
  // any budget write carries the switch the user is looking at: switching
  // limits on, editing a budget and switching off again must save "off".
  const switchKey = CLIENT_TO_SERVER.limitsEnabled;
  const writesBudget = Object.keys(BUDGET_FIELDS).some((key) => CLIENT_TO_SERVER[key] in writes);
  if (writesBudget && !(switchKey in writes) && 'limitsEnabled' in lastFetched) {
    writes[switchKey] = String(patch.limitsEnabled ?? lastFetched.limitsEnabled);
  }
  return writes;
}

// ─── Agent budget clamping ───────────────────────────────────────────
//
// The server bounds these (pydantic ge/le) and 400s anything outside, and a
// failed key fails the whole multi-key save — so the client must never PUT
// an out-of-range value. Values are STRINGS end-to-end (server rows are
// strings; the page-wide dirty compare is a JSON diff, so types must survive
// the save → re-fetch round trip unchanged).

// `fallback` is cowork-server's default, the safety limit a task runs to
// while the limits switch is off; keep it equal to COWORK_DEFAULT_MAX_*.
export const BUDGET_FIELDS = {
  maxToolRounds: { min: 5, max: 500, fallback: 250 },
  maxContinuations: { min: 0, max: 25, fallback: 10 },
  // Per-turn spend ceiling (ENG-1286). `min` is 750_000, not 0 and not a
  // rounder-looking 100_000: a turn's first LLM call costs roughly the
  // conversation's context (~190k on a long one), so a ceiling below a couple
  // of calls stops the turn before it has done anything. Measured against
  // anton, a 100_000 ceiling dispatched ZERO tools and still spent 400_000 —
  // and this input CLAMPS INTO that band, so a user typing 0 (the natural way
  // to say "no limit") landed on the single worst value available. 750_000 is
  // the lowest value where a 190k-context turn still gets several rounds, and
  // it sits just above the p75 external turn (736k).
  // Ranges must stay in lockstep with UserSettings' ge/le — a value this clamp
  // allows but the server rejects 400s the whole multi-key save, not just this
  // field. cowork-server pins the mirror in test_agent_budget_settings.py.
  // `unitDivisor`: the stored/written value is always the natural token
  // count (server rows, clamping, and the diff-for-write all stay in real
  // tokens) — this only tells the input to display and accept millions
  // (1.25 on screen means 1_250_000 tokens), since nobody wants to type or
  // read seven digits. See `toDisplayUnits`/`toNaturalUnits` below.
  maxTurnTokens: { min: 750_000, max: 50_000_000, fallback: 25_000_000, unitDivisor: 1_000_000 },
};

/**
 * Natural-units value -> what the input displays/accepts, per `spec.unitDivisor`.
 * Passes non-numeric fragments (a lone "-" mid-edit) through unchanged rather
 * than showing "NaN" — they're transient typing states, not real values.
 */
export function toDisplayUnits(v, spec) {
  const unit = spec.unitDivisor || 1;
  if (v == null) return '';
  if (unit === 1 || v === '') return String(v);
  const n = Number(v);
  return Number.isFinite(n) ? String(n / unit) : String(v);
}

/** Inverse of `toDisplayUnits` — what the input holds -> natural units to store. */
export function toNaturalUnits(raw, spec) {
  const unit = spec.unitDivisor || 1;
  if (unit === 1 || raw === '' || raw == null) return raw;
  const n = Number(raw);
  return Number.isFinite(n) ? String(n * unit) : raw;
}

/** Comma-group a number for display — e.g. 50000 -> "50,000". */
export function formatCount(n) {
  const num = Number(n);
  return Number.isFinite(num) ? num.toLocaleString('en-US') : String(n);
}

/**
 * Clamp one budget value into its range, as a string.
 *
 * Number() (not parseInt) so number-input-legal forms like "5e2" mean 500,
 * not 5. Unparseable/empty input reverts to the spec fallback — clearing one
 * of the three budget fields is the discoverable way to reset it to the
 * factory default, not a mid-retype state to silently preserve.
 */
export function clampBudgetValue(raw, spec) {
  const { min, max, fallback } = spec;
  let n = Math.round(Number(raw));
  if (raw == null || String(raw).trim() === '' || Number.isNaN(n)) {
    n = fallback;
  }
  return String(Math.min(max, Math.max(min, n)));
}

/**
 * Is this budget effectively unlimited — i.e. pinned to the top of its range?
 *
 * "No limit" writes `spec.max` rather than a sentinel, so the top of the range
 * IS the off switch — it was only ever a problem because it was undiscoverable,
 * which the checkbox fixes.
 *
 * EFFECTIVELY off, not literally: a turn makes roughly
 * `maxToolRounds x (maxContinuations + 1)` LLM calls, so at the server's
 * defaults (250 x 11 = ~2,750) 50M is reached at ~18k per call — far below the
 * ~190k a long conversation carries. It has never happened (largest turn in 30
 * days of production: 34.4M), but the step cap is not a guarantee that it can't.
 *
 * A 0-means-unlimited sentinel was
 * built and removed: it needed a hole in the range, a server-side validator to
 * guard the hole, and a special case in this clamp, and it collided with
 * `maxContinuations`, where 0 means literally zero.
 */
export function isBudgetUnlimited(value, spec) {
  if (spec?.max == null || value == null || String(value).trim() === '') return false;
  return Number(value) >= spec.max;
}

/**
 * The number to put back when "no limit" is switched OFF.
 *
 * Lives here rather than in the component because it is the one real decision
 * in the toggle, and `SettingsView` has no test coverage. Order: the value the
 * user had before they ticked the box, then the last committed value, then the
 * factory default — never the sentinel itself, which would leave the switch
 * stuck on. Candidates are clamped, so a remembered value that predates a floor
 * change comes back legal rather than 400ing the save.
 */
export function resolveBudgetRestore(remembered, saved, spec) {
  for (const candidate of [remembered, saved]) {
    if (candidate == null) continue;
    if (String(candidate).trim() === '') continue;
    if (isBudgetUnlimited(candidate, spec)) continue;
    return clampBudgetValue(candidate, spec);
  }
  // A served default can itself be the max (a deployment set to 50M), which
  // would leave the switch stuck on; `restoreFallback` is the way out.
  if (isBudgetUnlimited(spec.fallback, spec) && spec.restoreFallback != null) {
    return String(spec.restoreFallback);
  }
  return String(spec.fallback);
}

/**
 * The spec a budget field edits with: `fallback` (the "default" hint, and what
 * a cleared field resets to) is the server's served default when it sends one,
 * since that is what the server applies with nothing stored. A newer renderer
 * on an older server whose default is lower must not save its own, higher
 * number as a "reset".
 */
export function budgetSpec(key, budgetDefaults) {
  const spec = BUDGET_FIELDS[key];
  const served = Number(budgetDefaults?.[key]);
  if (budgetDefaults?.[key] == null || !Number.isFinite(served)) return spec;
  return { ...spec, fallback: served, restoreFallback: spec.fallback };
}

/**
 * Return `settings` with any present budget keys clamped into range, and
 * empty/unparseable drafts DROPPED from the write entirely.
 *
 * Safety net for values that skipped the input's blur clamp (e.g. the
 * settings modal dismissed with Escape mid-edit — React fires no blur on
 * unmount, and the raw draft survives in App state). Two rules:
 *   * Keys the server never sent stay absent: materializing them here would
 *     create a phantom write — and a failing one on an older server. (Also
 *     enforced structurally: the Settings UI only renders the budget section
 *     when the fetched snapshot has the keys, and diffSettingsForWrite skips
 *     budget keys absent from it.)
 *   * An empty or unparseable draft is "no instruction", not "reset to
 *     default": clamping '' to the factory fallback here would silently
 *     overwrite the user's saved value (this function has no access to it).
 *     Dropping the key means diffSettingsForWrite writes nothing and the
 *     server keeps what it has; the post-save re-fetch heals the input.
 */
export function clampBudgets(settings) {
  let out = settings;
  for (const [key, spec] of Object.entries(BUDGET_FIELDS)) {
    const v = settings?.[key];
    if (v == null) continue;
    if (String(v).trim() === '' || Number.isNaN(Math.round(Number(v)))) {
      const { [key]: _dropped, ...rest } = out;
      out = rest;
      continue;
    }
    const clamped = clampBudgetValue(v, spec);
    if (clamped !== String(v)) out = { ...out, [key]: clamped };
  }
  return out;
}

// ─── Provider card ↔ individual key mapping ──────────────────────────

/**
 * Map a provider card type to the individual API key setting it should
 * sync to.  Returns null for unknown types.
 */
export function providerTypeToKeyField(type) {
  if (type === 'anthropic') return 'anthropicApiKey';
  if (type === 'minds-cloud') return 'mindsApiKey';
  if (type === 'openai') return 'openaiApiKey';
  if (type === 'gemini') return 'geminiApiKey';
  if (type === 'openai-compatible') return 'openaiCompatibleApiKey';
  return null;
}

/** The video profile the settings hold, from their four fields. */
export function videoProfileOf(settings) {
  return normalizeVideoProfile({
    duration: settings?.videoDuration,
    ratio: settings?.videoRatio,
    resolution: settings?.videoResolution,
    moderation: settings?.videoModeration,
  });
}
