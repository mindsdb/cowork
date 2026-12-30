// Model → maker (the company that trains the model) inference + grouping
// for the model picker (ENG-1096).
//
// The backend names the vendor that serves a model, not the company that
// trained it: a `/v1/models` row carries MindsHub's policy `provider`
// (`anthropic`, `fireworks`, `meta`, …), which is what decides the picker
// section (see SECTION_BY_PROVIDER). The maker stays inferred from the alias +
// label the same way `modelLabel` derives display names — pure, family-aware,
// and resilient to new versions — because a host like `fireworks` serves
// several companies' models and so cannot supply the mark. An alias that
// matches nothing lands in the "Other" bucket rather than a wrong group, and an
// option carrying an explicit `maker` key skips the inference entirely.

import i18n from '../../lib/i18n';
import { PLAN_TIERS, cleanRequiredTier } from './subscriptionPlan';
import type { PaidPlanTier, PlanTier } from './subscriptionPlan';

/**
 * Why MindsHub lists a model as unavailable: the gateway's own reason words, as
 * the renderer holds them. cowork-server relays any non-empty `disabled_reason`
 * string; `knownModelDisabledReasons` keeps only these and drops any other
 * value, so a row with an unknown reason reads as having none ("Needs credits").
 */
export type ModelDisabledReason =
  | 'model_restricted'
  | 'zdr_restricted'
  | 'budget_exceeded'
  | 'wallet_empty'
  | 'included_allowance_exhausted'
  | 'model_not_in_tier'
  | 'window_allowance_exhausted';

/** The cheapest plan whose allowance covers a model. */
export type CoveringTier = PlanTier;

/** Picker-row fields for a model that cannot run (see unavailableModelFields). */
export interface UnavailableModelFields {
  disabled?: true;
  locked?: true;
  restricted?: true;
  zdr?: true;
  budgetReached?: true;
  /** The plan does not cover this model; ModelSelect adds "Upgrade". */
  tierLocked?: true;
  /** The paid tier that covers a tier-locked model, when the catalog says. */
  requiredTier?: PaidPlanTier;
  /** Locked because a plan window is spent (window_allowance_exhausted). */
  windowLocked?: true;
  tag?: string;
  title?: string;
}

/** The company that trains a model: the picker's icon identity. */
export interface ModelMaker {
  key: string;
  name: string;
  /** Matches the maker in a normalised id and label; absent on `OTHER_MAKER`. */
  test?: RegExp;
}

/** A heading the picker lists models under. */
export interface ModelSection {
  key: string;
  name: string;
  /** The makers the section collects; absent on `OTHER_SECTION`. */
  makers?: string[];
}

/** What sectioning reads off a picker option. */
export interface ModelSectionOption {
  value?: string;
  label?: string;
  /** MindsHub's serving-vendor field; decides the section. */
  provider?: string;
  /** Explicit maker key; skips the inference. */
  maker?: string;
}

/** Where router ids come from: cowork-server's `routerModels`, else `auto` on `mindshub`. */
export interface RouterModelMeta {
  routerModels?: string[];
  modelProviders?: Record<string, string>;
}

/** MindsHub's availability map: false for a model this org cannot run now. */
type ModelEnabled = Record<string, boolean> | undefined;
type ModelDisabledReasons = Record<string, ModelDisabledReason> | undefined;

/* User-facing copy, translated when it is read (never at import). */
const tr = (key: string, vars?: Record<string, unknown>): string => i18n.t(`messages.modelCatalog.${key}`, { ns: 'projects', ...vars });

// Declaration order = group display order in the picker (mirrors the
// design: MindsHub first, then the frontier labs, Other last).
const MAKERS = [
  { key: 'mindshub', name: 'MindsHub', test: /\bmindshub\b|\bminds hub\b/ },
  { key: 'openai', name: 'OpenAI', test: /\bgpt\b|\bcodex\b|\bchatgpt\b|\bopenai\b|\bo\d\b/ },
  { key: 'anthropic', name: 'Anthropic', test: /\bclaude\b|\bopus\b|\bsonnet\b|\bhaiku\b|\bfable\b/ },
  { key: 'google', name: 'Google', test: /\bgemini\b|\bgemma\b/ },
  { key: 'xai', name: 'xAI', test: /\bgrok\b/ },
  { key: 'moonshot', name: 'Moonshot', test: /\bkimi\b/ },
  { key: 'alibaba', name: 'Alibaba', test: /\bqwen\d?\b|\bqwq\b/ },
  { key: 'deepseek', name: 'DeepSeek', test: /\bdeepseek\b/ },
  { key: 'zai', name: 'Z.ai', test: /\bglm\b/ },
  { key: 'mistral', name: 'Mistral', test: /\bmistral\b|\bcodestral\b|\bdevstral\b|\bmagistral\b|\bpixtral\b/ },
  // `muse` alongside llama: Muse Spark is Meta's, and matching it here is what
  // gets it Meta's mark instead of the neutral placeholder. This is the alias
  // ENG-1111 named as unguessable — the backend `provider` now sections it (see
  // SECTION_BY_PROVIDER), but the section and the icon are separate signals, and
  // only the maker drives the icon.
  { key: 'meta', name: 'Meta', test: /\bllama\b|\bmuse\b/ },
];

export const OTHER_MAKER: ModelMaker = { key: 'other', name: 'Other' };

// Sentinel model "id" for the composer's default pick: defer to whatever
// this account's Settings has configured (planning/coding/router model),
// rather than pinning one specific model for the task. Never a real model
// id and never sent to the backend as-is — api.js's _streamResponse
// translates it to `model: null`, which cowork-server already treats as
// "use account settings" (see ResponsesRequest.model in cowork-server).
export const MODEL_ROUTER_ID = 'model-router';
export const MODEL_ROUTER_LABEL = 'Model Router';
// The same row under an operator's picker (lib/modelPicker), which has no
// account Settings to route by: the question runs on the operator's models.
export const OPERATOR_DEFAULT_LABEL = 'Operator default';
/** MODEL_ROUTER_LABEL in the viewer's language. */
export function modelRouterLabel(): string {
  return tr('modelRouter.label');
}
/** OPERATOR_DEFAULT_LABEL in the viewer's language. */
export function operatorDefaultLabel(): string {
  return tr('operatorDefault');
}
/* `name` and `desc` are read when shown, so they follow the language. */
export const MODEL_ROUTER: { id: typeof MODEL_ROUTER_ID; readonly name: string; readonly desc: string } = {
  id: MODEL_ROUTER_ID,
  get name() { return modelRouterLabel(); },
  get desc() { return tr('modelRouter.desc'); },
};

// ─── Picker sections ────────────────────────────────────────────────
//
// Makers are the *icon* identity (one mark per company). Sections are the
// coarser thing the picker actually lists under a heading: the labs that most
// users pick by name get their own section, and the open-weight models are
// collected into one, because "which lab trained this open-weight model" is a
// finer distinction than the choice a user is making at this menu.
//
// Two makers are deliberately NOT in Open Weight, because the section is a claim
// about the model rather than about the company:
//
//   - xAI. Grok is not open weight.
//   - Meta. It publishes open-weight models (Llama) *and* proprietary ones, and
//     the only Meta model in the catalog is Muse Spark, which is not open weight.
//     So "Meta" alone cannot decide the section. If a Llama model is ever served,
//     it wants Open Weight and should be matched on the model, not on the maker.
//
// Both therefore fall through to Other, along with anything unrecognised.
//
// Declaration order = section display order.
const SECTIONS = [
  { key: 'mindshub', name: 'MindsHub', makers: ['mindshub'] },
  { key: 'anthropic', name: 'Anthropic', makers: ['anthropic'] },
  { key: 'openai', name: 'OpenAI', makers: ['openai'] },
  { key: 'google', name: 'Google', makers: ['google'] },
  {
    key: 'open-weight',
    name: 'Open Weight',
    makers: ['moonshot', 'alibaba', 'deepseek', 'zai', 'mistral'],
  },
];

export const OTHER_SECTION: ModelSection = { key: 'other', name: 'Other' };

/**
 * MindsHub Air's model id, named once so a rename is one edit rather than a hunt
 * for string literals that must all agree. App.jsx carries its own copy for the
 * "Switch to MindsHub Air" escape hatch and should import this one instead.
 */
export const MINDSHUB_AIR_MODEL_ID = 'mindshub_air';

/**
 * MindsHub's own models, by id.
 *
 * Keyed on id rather than inferred from the name because auth rarely tells us:
 * only a router row (Auto) is listed under provider `mindshub`; a branded alias
 * like Air is listed under the provider that serves it. Adding a branded model here is a deliberate
 * one-line edit; the alternative — matching our name against the id and label — is
 * a rule that silently stops working the day a branded model isn't named after us.
 */
// `undefined` is admitted so a lookup can take an option's missing value as is.
export const MINDSHUB_MODEL_IDS = new Set<string | undefined>([MINDSHUB_AIR_MODEL_ID]);

/** Every section a lookup can resolve to, Other included. */
const ALL_SECTIONS = [...SECTIONS, OTHER_SECTION];

/** maker key → section, for every maker a section claims. */
const SECTION_BY_MAKER = new Map(
  SECTIONS.flatMap((section) => section.makers.map((maker): [string, ModelSection] => [maker, section])),
);

// Backend `provider` values (MindsHub's policy) → the section they belong to.
// `fireworks` is a *host*, not a maker — it serves several open-weight models —
// which is exactly why the backend field decides the section while the icon
// keeps coming from the per-model maker inference below.
//
// `meta` maps to Other, not Open Weight: the Meta model MindsHub serves is Muse
// Spark, which is not open weight (see the SECTIONS note above).
const SECTION_BY_PROVIDER = new Map([
  ['mindshub', 'mindshub'],
  ['anthropic', 'anthropic'],
  ['openai', 'openai'],
  ['gemini', 'google'],
  ['fireworks', 'open-weight'],
  ['moonshot', 'open-weight'],
  ['meta', 'other'],
]);

// ─── Router models (MindsHub's smart router) ────────────────────────

/** MindsHub's smart router: picks a model per task. Not Model Router (MODEL_ROUTER_ID). */
export const AUTO_MODEL_ID = 'auto';

/**
 * True when `id` is a router model rather than one fixed model. `routerModels`
 * comes from cowork-server; an older server sends none, so `auto` served by
 * `mindshub` counts too.
 */
export function isRouterModel(id: string | null | undefined, { routerModels, modelProviders }: RouterModelMeta = {}): boolean {
  if (!id) return false;
  if (Array.isArray(routerModels) && routerModels.includes(id)) return true;
  return id === AUTO_MODEL_ID && (modelProviders || {})[id] === 'mindshub';
}

/** True when Claude Code can run `id`: one fixed model, not Model Router or a router model. */
export function isClaudeCodeModel(id: string | null | undefined, meta: RouterModelMeta = {}): boolean {
  return !!id && id !== MODEL_ROUTER_ID && !isRouterModel(id, meta || {});
}

/** `ids` without router models: for pickers that only take a fixed model. */
export function withoutRouterModels(ids: string[], meta: RouterModelMeta = {}): string[] {
  return (ids || []).filter((id) => !isRouterModel(id, meta || {}));
}

/** `models` ({ id }) without router models: Code's catalog, which runs one fixed model. */
export function withoutRouterModelEntries<T extends { id: string }>(models: T[], meta: RouterModelMeta = {}): T[] {
  return (models || []).filter((model) => !isRouterModel(model?.id, meta || {}));
}

/** `ids` with router models moved to the front, other order kept. */
export function routerModelsFirst(ids: string[], meta: RouterModelMeta = {}): string[] {
  const list = ids || [];
  const routers = list.filter((id) => isRouterModel(id, meta || {}));
  return routers.length ? [...routers, ...list.filter((id) => !routers.includes(id))] : list;
}

/** Row fields for a router model: MindsHub's mark and an info icon explaining it. */
export function routerModelFields(): { maker: 'mindshub'; info: string; description: string } {
  const desc = tr('auto.desc');
  return { maker: 'mindshub', info: desc, description: desc };
}

/**
 * The picker section an option belongs under.
 *
 * Precedence, and the reason for it:
 *
 *   1. A model whose maker infers as MindsHub stays in the MindsHub section
 *      whatever the backend says its provider is. MindsHub Air is sold as
 *      MindsHub's own model and the engine behind it is expected to change, so
 *      filing it under whichever vendor currently serves it would be unstable
 *      and beside the point.
 *   2. The backend `provider` (authoritative — it comes from MindsHub's policy).
 *   3. Inference from the alias/label, for every provider that publishes no
 *      `provider` field at all (BYOK endpoints, older cowork-server).
 *
 * An unrecognised provider or maker lands in Other, so a new one appearing in
 * the policy never needs an app release to be listed somewhere sensible.
 */
export function modelSection(option: ModelSectionOption | null | undefined): ModelSection {
  const maker = option?.maker || modelMaker(option?.value, option?.label).key;
  // Our own models are matched by id first. `mindshub` is NOT a value auth's
  // provider enum can carry, so auth structurally cannot say "this model is
  // ours" — and falling back to the maker regex means the MindsHub section works
  // only because our models happen to be named after us. Rename Air, or add a
  // sibling whose id and label don't say "mindshub", and our flagship would file
  // under whichever vendor currently serves it. The id is the stable thing: it is
  // the public API contract and cannot change without breaking callers.
  if (MINDSHUB_MODEL_IDS.has(option?.value)) return SECTION_BY_MAKER.get('mindshub')!;
  if (maker === 'mindshub') return SECTION_BY_MAKER.get('mindshub')!;
  // Resolved against ALL_SECTIONS, not SECTIONS: a provider may map to Other
  // deliberately (`meta`), and that has to find a section rather than fall
  // through as if the provider were unrecognised.
  const byProvider = option?.provider && SECTION_BY_PROVIDER.get(option.provider);
  if (byProvider) return ALL_SECTIONS.find((s) => s.key === byProvider) || OTHER_SECTION;
  return SECTION_BY_MAKER.get(maker) || OTHER_SECTION;
}

/**
 * Infer the maker of a model from its id/alias and display label.
 * First declared match wins. Unknown → OTHER_MAKER.
 *
 *   modelMaker('gpt-codex', 'GPT 5.3 Codex')   → { key: 'openai', … }
 *   modelMaker('fable', 'Claude Fable 5')      → { key: 'anthropic', … }
 *   modelMaker('muse-spark', 'Muse Spark 1.1') → { key: 'other', … }
 *
 * Aliases use `_`, `-`, `.` and spaces as separators; normalising them all
 * to spaces lets one word-boundary regex per maker cover id and label.
 */
export function modelMaker(id: string | null | undefined, label: string | null = ''): ModelMaker {
  const haystack = `${id || ''} ${label || ''}`.toLowerCase().replace(/[_\-./]/g, ' ');
  for (const maker of MAKERS) {
    if (maker.test.test(haystack)) return maker;
  }
  return OTHER_MAKER;
}

/**
 * Group flat picker options into sections, ready for the ModelSelect popup.
 *
 * @param {Array<{value: string, label: string, provider?: string, maker?: string}>} options
 *   Flat option list. `provider` is MindsHub's authoritative serving-vendor field
 *   (the ENG-1111 contract) and decides the section; `maker`, explicit or
 *   inferred, stays the *icon* identity, so collapsing several makers into one
 *   section never costs a model its own mark.
 * @returns {Array<{key: string, name: string, items: object[]}>}
 *   Sections in declaration order, Other last; empty sections dropped; option
 *   order preserved within each section — the server's order is meaningful
 *   upstream (the gateway lists the free/baseline model first), so grouping
 *   never re-ranks.
 */
export function groupModelOptions<T extends ModelSectionOption>(
  options: ReadonlyArray<T | null | undefined> | null | undefined,
): Array<{ key: string; name: string; items: T[] }> {
  const byKey = new Map<string, T[]>();
  for (const opt of options || []) {
    if (!opt) continue;
    const section = modelSection(opt);
    if (!byKey.has(section.key)) byKey.set(section.key, []);
    byKey.get(section.key)!.push(opt);
  }
  return ALL_SECTIONS
    .filter((s) => byKey.has(s.key))
    .map((s) => ({ key: s.key, name: s.name, items: byKey.get(s.key)! }));
}

// ─── Model families (moving aliases vs frozen versions) ─────────────
//
// One implementation, used by both pickers. These rules lived twice — once over
// id strings in settingsTransform and once over `{id, name}` objects in the
// composer — and the duplication is how they drifted: a fix had to be written in
// two shapes, so the bug below was live in both.
//
// `families` maps a model id to the moving alias it belongs to. cowork-server
// emits it densely for every model it describes, so:
//
//   families[id] === id   → a moving alias; picking it always gets the newest
//   families[id] !== id   → a frozen version of families[id]
//   families[id] absent   → NOT DESCRIBED by this map at all
//
// That last case is the one that matters and the one that was wrong. The map is
// global to the settings blob while the list rendered is per-provider, so for a
// BYOK role every id is absent. Deriving "moving" from `families[id] || id`
// treats absent as "is its own head" and tags every BYOK model as the latest —
// including dated snapshots that provably never move. Presence is the signal;
// global non-emptiness is not.

/**
 * True when MindsHub says `id` cannot run for this org right now, for any reason.
 *
 * `modelEnabled` is MindsHub's availability map: it flags a model as `false` when
 * the org's wallet cannot pay for it, when its free allowance is spent, or when an
 * org admin's model rule blocks it. An id it does not mention counts as available,
 * which is what keeps every BYOK provider (no such map at all) and an older
 * gateway (no flag for a model it serves) selectable. `isModelRestricted` tells
 * the admin rule apart from the money reasons.
 *
 * Both pickers read this one predicate so they cannot disagree about which rows a
 * user may choose. They already share the family rules below for the same reason.
 */
export function isModelLocked(modelEnabled: ModelEnabled, id: string): boolean {
  return (modelEnabled || {})[id] === false;
}

/* The `modelDisabledReasons` value for a row an org admin's model rule blocks.
   The same word the gateway puts on its 403 for that denial, so one vocabulary
   serves the picker row and the turn card. */
export const MODEL_RESTRICTED_REASON = 'model_restricted';

/* The row tooltip for a restricted model. */
export const RESTRICTED_MODEL_TITLE = 'An admin in your organization restricted this model.';

/** RESTRICTED_MODEL_TITLE in the viewer's language. */
export function restrictedModelTitle(): string {
  return tr('restricted.title');
}

/* The `modelDisabledReasons` value for a row the org's zero data retention blocks. */
export const ZDR_RESTRICTED_REASON = 'zdr_restricted';

/* The row tooltip for a ZDR-blocked model. */
export function zdrRestrictedModelTitle(): string {
  return tr('zdrRestricted.title');
}

/* The `disabled_reason` for a paid row while a spending budget is used
   up. Credits do not lift it; an administrator raises the budget. */
export const BUDGET_EXCEEDED_REASON = 'budget_exceeded';

/* The row tooltip for a model a spent budget stops. */
export function budgetReachedModelTitle(): string {
  return tr('budgetReached.title');
}

/* The `disabled_reason` for a row the org's plan does not cover while the
   wallet cannot pay for it (ENG-4186). Both an upgrade and funds lift it:
   funds pay for any model at API rates, on any plan. */
export const MODEL_NOT_IN_TIER_REASON = 'model_not_in_tier';

/* A plan window used up with an empty wallet also closes the rows it covers;
   funds lift it, so it reads as "Needs credits" like the spent allowance. */
export const WINDOW_ALLOWANCE_EXHAUSTED_REASON = 'window_allowance_exhausted';

/* Every `disabled_reason` the renderer recognizes on a MindsHub model row: an
   admin's model rule, zero data retention, a spent budget, the empty
   wallet, the spent allowance, a model outside the plan, and a used-up
   plan window. */
const KNOWN_MODEL_DISABLED_REASONS = new Set<unknown>([
  MODEL_RESTRICTED_REASON,
  ZDR_RESTRICTED_REASON,
  BUDGET_EXCEEDED_REASON,
  'wallet_empty',
  'included_allowance_exhausted',
  MODEL_NOT_IN_TIER_REASON,
  WINDOW_ALLOWANCE_EXHAUSTED_REASON,
]);

/* The tiers a model row's `coveredByTier` may name. */
const COVERING_TIERS = new Set<unknown>(PLAN_TIERS);

/**
 * cowork-server's `modelCoveredByTier` relay narrowed to known tiers, id →
 * 'free' | 'plus' | 'pro' (ENG-4186): the cheapest plan whose allowance
 * covers each model. Anything else, and any input that is not a plain object,
 * gives `{}`, which every reader takes as "coverage unknown".
 */
export function knownModelCoveredByTier(raw: unknown): Record<string, CoveringTier> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, CoveringTier] => COVERING_TIERS.has(entry[1])),
  );
}

/**
 * The entries of cowork-server's `modelDisabledReasons` relay whose reason the
 * renderer recognizes, id → reason.
 *
 * cowork-server relays any non-empty `disabled_reason` string MindsHub sends. An
 * entry whose value is not one of the known reasons is dropped, so its row
 * reads as having no reason, the same as a row from a server too old to send
 * one: "Needs credits". Anything that is not a plain object gives `{}`.
 */
export function knownModelDisabledReasons(raw: unknown): Record<string, ModelDisabledReason> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, ModelDisabledReason] => KNOWN_MODEL_DISABLED_REASONS.has(entry[1])),
  );
}

/**
 * True when `id` is unavailable because an org rule blocks it: an admin's model
 * rule or zero data retention. Credits cannot unlock either.
 *
 * `modelDisabledReasons` is cowork-server's relay of MindsHub's per-row
 * `disabled_reason`, taken from the MindsHub listing only. A reason counts only
 * beside `enabled: false`: the enabled map stays the authority on whether a row
 * can run, and the reason only says why it cannot.
 */
export function isModelRestricted(modelEnabled: ModelEnabled, modelDisabledReasons: ModelDisabledReasons, id: string): boolean {
  const reason = (modelDisabledReasons || {})[id];
  return isModelLocked(modelEnabled, id)
    && (reason === MODEL_RESTRICTED_REASON || reason === ZDR_RESTRICTED_REASON);
}

/** True when `id` is unavailable because the org's zero data retention blocks it. */
export function isModelZdrRestricted(modelEnabled: ModelEnabled, modelDisabledReasons: ModelDisabledReasons, id: string): boolean {
  return isModelLocked(modelEnabled, id)
    && (modelDisabledReasons || {})[id] === ZDR_RESTRICTED_REASON;
}

/** True when `id` is unavailable because a spending budget is used up. */
export function isModelBudgetReached(modelEnabled: ModelEnabled, modelDisabledReasons: ModelDisabledReasons, id: string): boolean {
  return isModelLocked(modelEnabled, id)
    && (modelDisabledReasons || {})[id] === BUDGET_EXCEEDED_REASON;
}

/** True when `id` is unavailable because the plan does not cover it and the
 *  wallet cannot pay for it (ENG-4186). */
export function isModelNotInTier(modelEnabled: ModelEnabled, modelDisabledReasons: ModelDisabledReasons, id: string): boolean {
  return isModelLocked(modelEnabled, id)
    && (modelDisabledReasons || {})[id] === MODEL_NOT_IN_TIER_REASON;
}

/**
 * The picker-row fields for a model that cannot run, shared by both option
 * builders so the pickers cannot drift.
 *
 * - Available: `{}`.
 * - Restricted by an admin: disabled and `restricted`, tagged "Restricted", with
 *   the admin tooltip. Never `locked`, so ModelSelect attaches no "Add credits"
 *   button: money cannot unlock an admin rule.
 * - Blocked by zero data retention: the same, plus `zdr`, tagged "Zero data retention"
 *   with the ZDR tooltip.
 * - Stopped by a spent budget: disabled and `budgetReached`, tagged
 *   "Budget reached". Never `locked`, since credits do not raise a budget.
 * - Outside the plan with a wallet that cannot pay (ENG-4186): disabled,
 *   `locked` (funds lift it, so "Add credits" stays) and `tierLocked` (so does
 *   a plan that covers it, so ModelSelect adds "Upgrade"), tagged with the
 *   tier that covers it when the catalog says ("Needs Pro").
 * - Anything else unavailable (the wallet, the spent allowance, or a server too
 *   old to send a reason): disabled and `locked`, tagged "Needs credits".
 *
 * `modelCoveredByTier` is optional; without it a tier-locked row is tagged
 * "Needs upgrade".
 */
export function unavailableModelFields(
  modelEnabled: ModelEnabled,
  modelDisabledReasons: ModelDisabledReasons,
  id: string,
  modelCoveredByTier: Record<string, CoveringTier> | null = null,
): UnavailableModelFields {
  if (!isModelLocked(modelEnabled, id)) return {};
  if (isModelZdrRestricted(modelEnabled, modelDisabledReasons, id)) {
    return { disabled: true, restricted: true, zdr: true, tag: tr('zdrRestricted.tag'), title: zdrRestrictedModelTitle() };
  }
  if (isModelNotInTier(modelEnabled, modelDisabledReasons, id)) {
    const tier = (modelCoveredByTier || {})[id];
    const requiredTier = cleanRequiredTier(tier);
    return {
      disabled: true,
      locked: true,
      tierLocked: true,
      ...(requiredTier ? { requiredTier } : {}),
      tag: tr('notInTier.tag', { tier: requiredTier || 'other' }),
      title: tr('notInTier.title'),
    };
  }
  if (isModelRestricted(modelEnabled, modelDisabledReasons, id)) {
    return { disabled: true, restricted: true, tag: tr('restricted.tag'), title: restrictedModelTitle() };
  }
  if (isModelBudgetReached(modelEnabled, modelDisabledReasons, id)) {
    return { disabled: true, budgetReached: true, tag: tr('budgetReached.tag'), title: budgetReachedModelTitle() };
  }
  // A spent plan window: ModelSelect re-tags it when balance use is off (ENG-4707).
  const windowLocked = (modelDisabledReasons || {})[id] === WINDOW_ALLOWANCE_EXHAUSTED_REASON;
  return { disabled: true, locked: true, ...(windowLocked ? { windowLocked: true } : {}), tag: tr('needsCredits') };
}

/** True when `id` is a frozen version of some other alias. */
export function isFrozenAlias(id: string, families: Record<string, string> = {}): boolean {
  return !!families && !!families[id] && families[id] !== id;
}

/**
 * The moving aliases in `ids` that should say they are the latest: each one with a
 * frozen version of its own listed beside it.
 *
 * A moving alias is labelled with its line only ("Claude Sonnet"), so next to its
 * pinned twin ("Claude Sonnet 5.5") it reads as a duplicate unless it says it
 * moves. Alone it reads fine, and marking every moving alias put the marker on
 * most rows. Presence in `families` is required, so BYOK ids never qualify.
 */
export function latestAliasIds(ids: string[], families: Record<string, string> = {}): Set<string> {
  const list = ids || [];
  const latest = new Set<string>();
  if (!families) return latest;
  for (const id of list) {
    if (!isFrozenAlias(id, families)) continue;
    const head = families[id];
    if (families[head] === head && list.includes(head)) latest.add(head);
  }
  return latest;
}

/**
 * Order ids so each frozen version follows the alias it froze.
 *
 * Heads keep their position in the incoming order, which is meaningful upstream
 * (the gateway lists the free/baseline model first); only frozen versions move, to
 * sit under their head.
 *
 * **Total by construction.** Every input id appears exactly once in the output, so
 * the result is always a permutation of the input. That is load-bearing rather than
 * tidy: `resolveModelPickerValue` resolves the stored model against the unordered
 * list, so an id dropped here yields `showStalePin === false` with no rendered
 * option — the ENG-739 desync class. A family chain (`c → b → a`) or a two-key
 * cycle (`a → b → a`) both dropped models before the final sweep existed, and a
 * Statsig edit reaches the app with no deploy and no cross-reference validation on
 * the target, so neither shape is merely theoretical.
 */
export function orderByFamily(ids: string[], families: Record<string, string> = {}): string[] {
  const list = ids || [];
  const out: string[] = [];
  const placed = new Set<string>();
  const take = (id: string) => {
    if (placed.has(id)) return;
    placed.add(id);
    out.push(id);
  };
  // Every version that froze `head`, then the versions that froze those. The walk
  // is transitive so a chain (`c → b → a`) nests under the alias at the top of it;
  // one level deep left `c` for the sweep below, which appended it in input order
  // under an unrelated sibling.
  const takeVersionsOf = (head: string) => {
    for (const other of list) {
      if (other === head || placed.has(other) || families[other] !== head) continue;
      take(other);
      takeVersionsOf(other);
    }
  };
  for (const id of list) {
    // A frozen version whose head is also in this list waits for its head.
    if (isFrozenAlias(id, families) && list.includes(families[id])) continue;
    take(id);
    takeVersionsOf(id);
  }
  // What is left is a cycle, plus anything hanging off one: no member of a cycle is
  // a head, so none of them roots a walk. Appended in input order so the output
  // stays a permutation.
  for (const id of list) take(id);
  return out;
}
