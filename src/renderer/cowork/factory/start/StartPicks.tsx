import { useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import {
  CLAUDE_EFFORT_LEVELS, CODEX_EFFORT_LEVELS, CODEX_START_EFFORTS, isServiceHarness, MODEL_ID_PATTERN, type ClaudeEffortLevel, type FactoryStartPick,
  type PrefillSource,
} from '../../../../shared/factory-contract';
import type { CodexBundledModel } from '../../../../shared/factory-cli';
import { host } from '../../../platform/host';
import { effortLabel, effortLevelsFor } from '../../code/reasoning';
import { buildModelPickerOptions, type ModelPickerMeta, type ModelPickerSource } from '../../lib/modelPickerOptions';
import { codingApi } from '../../code/api';
import { canonicalCodingModel, DEFAULT_CODING_AGENT_MODEL } from '../../code/defaults';
import { modelLabel } from '../../lib/settingsTransform';
import { isFrozenAlias } from '../../lib/modelCatalog';
import ModelSelect, { type ModelSelectOption } from '../../components/ModelSelect';
import Menu, { type MenuItem } from '../../components/ui/Menu';
import Button from '../../components/ui/Button';
import Switch from '../../components/ui/Switch';
import { Input } from '../../components/ui/Input';
import { Modal, ModalBody, ModalFooter, ModalHeader } from '../../components/ui/Modal';
import { Tooltip } from '../../components/ui/Tooltip';
import { CLAUDE_ALIASES, modelName } from '../agent/agentPage';
import { HarnessMenu, HarnessPanel } from '../harness/HarnessMenu';
import { pathHarness, startHarnessAvailability, startPath, type StartPath } from '../harness/harnessOptions';
import { holdsSuggestion, type SuggestedPick } from './suggestedPick';
import './start-box.css';

export const DEFAULT_START_PICK: FactoryStartPick = { model: null, effort: null, ultracode: false };

/* The harness menu's entry for a pick. It also keys the entry's label,
   `harnessMenu.<entry>` in the factory catalog. */
export function startHarnessPath(pick: Pick<FactoryStartPick, 'harness' | 'launch_mode'>): StartPath {
  return startPath(pick.harness, pick.launch_mode);
}

export interface StartCatalog {
  models?: ModelPickerSource[];
  modelMeta?: ModelPickerMeta & {
    engineCatalog?: { defaultModel: string; models: readonly ModelPickerSource[]; source?: 'live' | 'stored' };
  };
}

type PickContext = 'start' | 'settings' | 'running';

/* Max and Ultra need a model capability from the live MindsHub catalog. */
const uncataloguedEngineEfforts = CODEX_START_EFFORTS.filter(level => level !== 'max' && level !== 'ultra');

/* The order of the versioned models on Claude · MindsHub. */
const CLAUDE_FAMILY_ORDER = ['opus', 'fable', 'sonnet', 'haiku'];
const DEFAULT = '__harness_default__';
const withoutMaker = (name: string) => name.replace(/^Claude\s+/i, '');

/* MindsHub lists a pinned Claude model without the maker (`opus-5-5`, family
   `opus`); a provider on the user's own Anthropic key lists it as Claude Code
   takes it (`claude-opus-5-5`). A moving alias (`opus`) has no version. */
function claudeFamily({ id }: ModelPickerSource, meta: StartCatalog['modelMeta']): string | null {
  const provider = meta?.modelProviders?.[id];
  if (provider ? provider !== 'anthropic' : !id.startsWith('claude-')) return null;
  const families = meta?.modelFamilies ?? {};
  if (isFrozenAlias(id, families)) return families[id];
  return /^claude-([a-z]+)-\d/.exec(id)?.[1] ?? null;
}

function versionOf(id: string): number[] {
  return (id.match(/\d+/g) ?? []).map(Number);
}

function isNewer(id: string, than: string): boolean {
  const [a, b] = [versionOf(id), versionOf(than)];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

/** The newest catalog model of each Claude family, keyed by the id Claude
 * Code takes at launch, with its name. */
export function claudeCodeModels(models: readonly ModelPickerSource[], meta: StartCatalog['modelMeta']): Map<string, string> {
  const newest = new Map<string, ModelPickerSource>();
  /* useFactoryCatalog can merge a personal planning provider into models.
     Its engine catalog keeps the original MindsHub list, even when empty. */
  for (const model of meta?.engineCatalog?.models ?? models) {
    if (meta?.modelEnabled?.[model.id] === false) continue;
    const family = claudeFamily(model, meta);
    const held = family && newest.get(family);
    if (family && (!held || isNewer(model.id, held.id))) newest.set(family, model);
  }
  const rank = (family: string) => {
    const at = CLAUDE_FAMILY_ORDER.indexOf(family);
    return at === -1 ? CLAUDE_FAMILY_ORDER.length : at;
  };
  const ordered = [...newest].sort(([a], [b]) => rank(a) - rank(b));
  return new Map(ordered.map(([, { id, name }]) => [id.startsWith('claude-') ? id : 'claude-' + id, withoutMaker(name)]));
}

/* An explicit catalog entry, including an empty one, takes precedence over
   a versioned model's offline capabilities. */
function effortLevels(pick: FactoryStartPick, meta: StartCatalog['modelMeta'], context: PickContext,
  codexModels?: readonly CodexBundledModel[] | null): readonly string[] {
  /* The user's own Codex takes Codex's levels: those its bundled catalog,
     else MindsHub's catalog, lists for the picked model, else every level,
     which the sidecar checks too. */
  if (pick.harness === 'anton') {
    if (!pick.model) return [];
    const id = pick.model;
    const catalog = meta?.modelEfforts;
    const key = catalog && (Object.hasOwn(catalog, id) ? id : id.startsWith('claude-') ? id.slice(7) : id);
    const offered = effortLevelsFor(key ?? id, catalog);
    if (offered) return offered.levels;
    /* Offline, or with a catalog that doesn't list the model, keep the effort
       the pick holds, as a kind's row in Settings sets it. General's shipped
       row requests medium, which stays offered after Default effort. */
    if (key && catalog?.[key]) return [];
    const general = (id === 'sonnet-5-5' || id === 'claude-sonnet-5-5') && pick.effort !== 'medium' ? ['medium'] : [];
    return pick.effort ? [...general, pick.effort] : general;
  }
  if (pick.harness === 'codex_tab') {
    const advertised = pick.model
      ? codexModels?.find(({ id }) => id === pick.model)?.efforts ?? effortLevelsFor(pick.model, meta?.modelEfforts)?.levels
      : undefined;
    return advertised ? CODEX_EFFORT_LEVELS.filter(level => advertised.includes(level)) : CODEX_EFFORT_LEVELS;
  }
  const engine = pick.harness === 'codex_engine';
  const editingEngine = engine && context === 'settings';
  /* A stored MindsHub list contains only model IDs. Settings defers the
     check of the existing lower levels to the write route. */
  const storedCatalog = meta?.engineCatalog?.source === 'stored';
  if (editingEngine && storedCatalog) return uncataloguedEngineEfforts;
  const id = editingEngine ? canonicalCodingModel(pick.model ?? meta?.engineCatalog?.defaultModel ?? DEFAULT_CODING_AGENT_MODEL) : pick.model;
  if (!id) return engine ? [] : CLAUDE_EFFORT_LEVELS;
  /* Claude Code resolves its own aliases independently of MindsHub. */
  if (!engine && CLAUDE_ALIASES.has(id)) return id === 'haiku' ? [] : CLAUDE_EFFORT_LEVELS;
  const catalog = meta?.modelEfforts;
  // Running engine sessions can use any effort advertised by their model.
  if (engine && context === 'running') return effortLevelsFor(id, catalog)?.levels ?? [];
  const ids = engine ? [id] : [id, id.startsWith('claude-') ? id.slice(7) : 'claude-' + id];
  const key = catalog && ids.find(candidate => Object.hasOwn(catalog, candidate));
  if (key) {
    const advertised = effortLevelsFor(key, catalog)?.levels ?? [];
    const engineLevels = storedCatalog ? uncataloguedEngineEfforts : CODEX_START_EFFORTS;
    return (engine ? engineLevels : CLAUDE_EFFORT_LEVELS).filter(level => advertised.includes(level));
  }
  if (engine) {
    /* A listed model with no effort entry advertises no levels. Settings
       keeps the lower efforts editable for an unknown default model. */
    if (editingEngine && meta?.engineCatalog?.models.some(model => model.id === id)) return [];
    if (editingEngine && !pick.model) return uncataloguedEngineEfforts;
    return id === 'gpt-sol-6-1' ? ['low', 'medium', 'high', 'xhigh'] : [];
  }
  /* Claude Code can report a release before its effort metadata arrives. */
  const family = /^claude-([a-z]+)-\d/.exec(id)?.[1];
  return family && CLAUDE_ALIASES.has(family) && family !== 'haiku' ? CLAUDE_EFFORT_LEVELS : [];
}

/** The levels a Start can run `pick` at: the ones the Start box's effort menu
 * offers, and for an engine pick with no model, the ones its configured
 * default model takes, as the sidecar checks them (EngineStartEfforts in
 * cowork-server's cowork/factory/kind_of_work.py). */
export function startEffortLevels(pick: FactoryStartPick, meta: StartCatalog['modelMeta']): readonly string[] {
  if (pick.harness !== 'codex_engine' || pick.model) return effortLevels(pick, meta, 'start');
  const model = canonicalCodingModel(meta?.engineCatalog?.defaultModel ?? DEFAULT_CODING_AGENT_MODEL);
  if (!effortLevelsFor(model, meta?.modelEfforts)) return uncataloguedEngineEfforts;
  return effortLevels({ ...pick, model }, meta, 'start');
}

/* A personal sign-in follows Claude Code's families. Keep a version the
   user pinned or the running session reported visible until they switch.
   Only catalog models are selectable on MindsHub. */
export function claudeMenuModels(pick: FactoryStartPick, models: readonly ModelPickerSource[], meta: StartCatalog['modelMeta']): ReadonlyMap<string, string> {
  if (pick.launch_mode === 'mindshub') return claudeCodeModels(models, meta);
  if (!pick.model || CLAUDE_ALIASES.has(pick.model)) return CLAUDE_ALIASES;
  return new Map<string, string>([[pick.model, modelName(pick.model)], ...CLAUDE_ALIASES]);
}

export function hasClaudeAlias(pick: FactoryStartPick): boolean {
  return (pick.harness ?? 'claude_code') === 'claude_code' && pick.model !== null && CLAUDE_ALIASES.has(pick.model);
}

/* A change of Claude path can put an alias from the personal opening on
   MindsHub. Keep the alias until the catalog names a model of that family. */
export function resolveClaudeAlias(pick: FactoryStartPick, { models = [], modelMeta }: StartCatalog, fallbackModel?: string | null): FactoryStartPick {
  if (pick.launch_mode !== 'mindshub' || !hasClaudeAlias(pick)) return pick;
  const prefix = 'claude-' + pick.model + '-';
  const model = [...claudeCodeModels(models, modelMeta).keys()].find(id => id.startsWith(prefix))
    ?? (fallbackModel?.startsWith(prefix) ? fallbackModel : null);
  return model ? { ...pick, model } : pick;
}

/* MindsHub shows a version for a personal family. Keep the family in the
   editable pick until the user changes the model or leaves Claude Code. */
export function keepClaudeAlias(selected: FactoryStartPick | null | undefined, shown: FactoryStartPick, next: FactoryStartPick): FactoryStartPick {
  if (!selected || !hasClaudeAlias(selected) || (shown.harness ?? 'claude_code') !== 'claude_code'
    || (next.harness ?? 'claude_code') !== 'claude_code') return next;
  const changedPath = (shown.launch_mode ?? 'own_login') !== (next.launch_mode ?? 'own_login');
  return changedPath || next.model === shown.model ? { ...next, model: selected.model } : next;
}

/** The picks the project's coordinator suggested that a start's pick still
 * holds, each tagged "Suggested", and the tags' tooltip, which names the
 * coordinator where no line beside the picks names it. */
export interface CoordinatorTags {
  readonly model: boolean;
  readonly effort: boolean;
  readonly tip?: string;
}

/* Where a tag's tooltip goes when it doesn't fit beside the tag: the other
   side, else above it, so the box or the pane never cuts it. Beside the tag
   it clears the rest of the pill, the chevron and the pill's padding, as
   the suggested Start box's board draws it to the pill's right. */
const TAG_TIP_PLACEMENT = { side: 'flip', fallbackAxisSide: 'start' } as const;
const TAG_TIP_GAP = 36;

/** The "Suggested" tag inside a pill, between its text and its chevron. Its
 * tooltip, when it has one, opens beside it, on hover and while the keyboard
 * focuses the pill. The pill names the tag and the tooltip in its own
 * description, so the tag is hidden from a screen reader. */
export function SuggestedTag({ tip }: { tip?: string }) {
  const { t } = useTranslation('factory');
  const tag = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const pill = tip ? tag.current?.closest('button') : null;
    if (!pill) return;
    const focus = () => setOpen(pill.matches(':focus-visible'));
    const blur = () => setOpen(false);
    pill.addEventListener('focus', focus);
    pill.addEventListener('blur', blur);
    return () => {
      pill.removeEventListener('focus', focus);
      pill.removeEventListener('blur', blur);
    };
  }, [tip]);
  const label = <span ref={tag} className="factory-start__suggested" aria-hidden>{t('startBox.suggested')}</span>;
  return tip ? <Tooltip content={tip} side="right" sideOffset={TAG_TIP_GAP} collisionAvoidance={TAG_TIP_PLACEMENT}
    open={open} onOpenChange={setOpen}>{label}</Tooltip> : label;
}

/** The Claude Code levels `model` takes, as a running agent's composer
 * offers them (a null model is the agent's own default, which takes them all). */
export function claudeEffortLevels(model: string | null, meta: StartCatalog['modelMeta']): ClaudeEffortLevel[] {
  const levels = effortLevels({ ...DEFAULT_START_PICK, model }, meta, 'running');
  return CLAUDE_EFFORT_LEVELS.filter(level => levels.includes(level));
}

/** An effort pill and its menu, as the Start box draws it: the level it
 * shows, the "Suggested" tag while the pick holds a suggestion, and a chevron.
 * Its name is `label`, or the element `labelledBy` names, and its hidden
 * description says the selected level and the tag. */
export function EffortPill({ label, labelledBy, shown, selected, suggested, tip, disabled, items }: {
  label: string;
  labelledBy?: string;
  /* The pill's text. */
  shown: string;
  /* The selected level, as its description reads it. */
  selected: string;
  suggested: boolean;
  /* The tag's tooltip, which names who suggested the level. */
  tip?: string;
  disabled?: boolean;
  items: MenuItem[];
}) {
  const { t } = useTranslation('factory');
  const description = useId();
  return <>
    <Menu ariaLabel={label} side="bottom" items={items}
      trigger={<button type="button" className="meta-pill whitespace-nowrap" disabled={disabled}
        aria-label={labelledBy ? undefined : label} aria-labelledby={labelledBy} aria-describedby={description}>
        <span title={shown}>{shown}</span>
        {suggested && <SuggestedTag tip={tip} />}<ChevronDown size={12} aria-hidden />
      </button>} />
    {/* The button's description: hidden, so it stays out of the button's own text. */}
    <span id={description} hidden>{!suggested ? t('shell:ui.select.selected', { label: selected })
      : tip ? t('startBox.selectedSuggestedTip', { level: selected, tip }) : t('startBox.selectedSuggested', { level: selected })}</span>
  </>;
}

/* Ultracode is Claude Code's alone. */
function supportsUltracode(pick: FactoryStartPick, levels: readonly string[], flexible: boolean) {
  return (pick.harness ?? 'claude_code') === 'claude_code' && levels.includes('xhigh') && (flexible || pick.effort === 'xhigh');
}

export function supportedStartPick(pick: FactoryStartPick, meta: StartCatalog['modelMeta'], flexible: boolean, context: PickContext = 'start',
  codexModels?: readonly CodexBundledModel[] | null): FactoryStartPick {
  /* A Start pick without a model uses the configured coding model. Keep
     inherited lower efforts clearable, and check Max/Ultra against that model. */
  const inherited = context !== 'settings' && pick.harness === 'codex_engine' && !pick.model;
  const defaultModel = inherited && context === 'start' && meta?.engineCatalog?.defaultModel;
  const resolved = defaultModel ? { ...pick, model: canonicalCodingModel(defaultModel) } : pick;
  const levels = effortLevels(resolved, meta, context, codexModels);
  const allowed = inherited ? [...uncataloguedEngineEfforts, ...levels] : levels;
  const effort = pick.effort && allowed.includes(pick.effort) ? pick.effort : null;
  const ultracode = pick.ultracode && supportsUltracode({ ...pick, effort }, levels, flexible);
  return effort === pick.effort && ultracode === pick.ultracode ? pick : { ...pick, effort, ultracode };
}

/* A model's name on any harness: its words, then its version. Claude Code
   takes `claude-opus-5-5` where MindsHub lists `opus-5-5`, and the user's own
   Codex lists `gpt-6.1-sol` where MindsHub lists `gpt-sol-6-1`. A moving
   alias, such as `opus`, has no version, so it names no one model. */
function versionedName(id: string): string | null {
  const parts = id.replace(/^claude-/, '').split(/[-.]/);
  const isNumber = (part: string) => /^\d+$/.test(part);
  return parts.some(isNumber) ? [...parts.filter(part => !isNumber(part)), ...parts.filter(isNumber)].join('-') : null;
}

type CodexModels = readonly CodexBundledModel[] | null;

/* Versioned models that carry over from another harness or a recommendation.
   A personal Claude sign-in can still keep an existing version. */
function offeredModelIds(path: StartPath, { models = [], modelMeta }: StartCatalog, codexModels: CodexModels): string[] {
  if (pathHarness(path) === 'claude_code') return [...claudeCodeModels(models, modelMeta).keys()];
  if (path === 'codexOwn') return (codexModels ?? []).map(({ id }) => id);
  const listed = path === 'anton' ? models : modelMeta?.engineCatalog?.models ?? [];
  return buildModelPickerOptions([...listed], modelMeta).filter(({ disabled }) => !disabled).map(({ value }) => value);
}

/* The pick after a change to `path`. Both Claude paths run one harness, so a
   change of payer keeps a pinned model. Another harness keeps the model when
   it offers the same one, under its own id, and the effort when that model
   takes it there. Anything else is the new harness's default. */
function pickForPath(path: StartPath, current: FactoryStartPick, catalog: StartCatalog, context: PickContext, codexModels: CodexModels): FactoryStartPick {
  const harness = pathHarness(path);
  const next: FactoryStartPick = { ...DEFAULT_START_PICK, ...(harness !== 'claude_code' && { harness }),
    ...(path === 'claudeMindsHub' && { launch_mode: 'mindshub' }) };
  const { model, effort, ultracode } = current;
  if ((current.harness ?? 'claude_code') === harness) {
    const changed = resolveClaudeAlias({ ...next, model, effort, ultracode }, catalog);
    return changed.model === model ? changed : supportedStartPick(changed, catalog.modelMeta, true, context);
  }
  if (!model) return next;
  const name = versionedName(model);
  /* The engine and Anton both list MindsHub's ids, so an alias is the same
     alias on both. */
  const sharesIds = isServiceHarness(current.harness) && isServiceHarness(harness);
  const kept = offeredModelIds(path, catalog, codexModels)
    .find(id => (sharesIds && id === model) || (name !== null && versionedName(id) === name));
  if (!kept) return next;
  const levels = effortLevels({ ...next, model: kept }, catalog.modelMeta, context, codexModels);
  return { ...next, model: kept, effort: effort && levels.includes(effort) ? effort : null };
}

/* Codex's own list of the models it ships with, or null when the read fails
   or this shell has none. */
function readCodexModels(): Promise<CodexModels> {
  return (host.factoryHealth?.codexModels?.() ?? Promise.resolve(null))
    .then(answer => answer?.kind === 'models' ? answer.models : null, () => null);
}

/* A Claude alias follows the chosen path, including when the catalog is
   still loading. Other recommendations need a listed model and effort.
   Anton and the engine already passed that check on the sidecar. */
export function offeredPick(pick: FactoryStartPick, catalog: StartCatalog, codexModels: CodexModels): FactoryStartPick {
  if (isServiceHarness(pick.harness)) return pick;
  if (hasClaudeAlias(pick)) {
    return supportedStartPick(resolveClaudeAlias(pick, catalog), catalog.modelMeta, false);
  }
  if (pick.model && !offeredModelIds(startHarnessPath(pick), catalog, codexModels).includes(pick.model)) {
    return { ...pick, model: null, effort: null, ultracode: false };
  }
  return supportedStartPick(pick, catalog.modelMeta, false, 'start', codexModels);
}

/** The models the user's own Codex ships with, read while `needed`. Null
 * before the read answers, after a failed read, and in a shell without it. */
export function useCodexModels(needed: boolean): CodexModels {
  const [codexModels, setCodexModels] = useState<CodexModels>(null);
  useEffect(() => {
    if (!needed) return;
    let active = true;
    void readCodexModels().then(models => { if (active && models) setCodexModels(models); });
    return () => { active = false; };
  }, [needed]);
  return codexModels;
}

/* An opening keeps its own pins, with only recommendations checked against
   the menu. The window sends the sidecar its original opening unchanged. */
export function useOpeningPick(pick: FactoryStartPick | null, source: PrefillSource | undefined, catalog: StartCatalog): FactoryStartPick | null {
  const recommended = source === 'recommended';
  const codexModels = useCodexModels(recommended && pick?.harness === 'codex_tab');
  if (!pick) return null;
  return recommended ? offeredPick(pick, catalog, codexModels) : resolveClaudeAlias(pick, catalog);
}

/** The harness menu's side of a change of harness, which keeps the model and
 * the effort the new harness offers too. The user's own Codex lists its
 * models only through a read, which starts as the menu opens on a pick with
 * a model, so a change to it waits for that read, and `waiting` says so. A
 * later change, or a pick that changed meanwhile, drops the waiting one. */
export function useHarnessSwitch(pick: FactoryStartPick, catalog: StartCatalog, context: 'start' | 'settings',
  onSwitch: (pick: FactoryStartPick) => void) {
  const read = useRef<Promise<CodexModels> | null>(null);
  const changes = useRef(0);
  const [waiting, setWaiting] = useState(false);
  /* A change that waited goes to the caller as it is by then. */
  const latest = useRef(onSwitch);
  useLayoutEffect(() => { latest.current = onSwitch; });
  const { harness, launch_mode: launchMode, model, effort, ultracode } = pick;
  useEffect(() => () => { changes.current += 1; setWaiting(false); }, [harness, launchMode, model, effort, ultracode]);
  function readModels(): Promise<CodexModels> {
    read.current ??= readCodexModels();
    return read.current;
  }
  function onOpenChange(open: boolean) {
    read.current = null;
    if (open && model && harness !== 'codex_tab') void readModels();
  }
  function change(path: StartPath) {
    changes.current += 1;
    if (path !== 'codexOwn' || !model) {
      setWaiting(false);
      onSwitch(pickForPath(path, pick, catalog, context, null));
      return;
    }
    const mine = changes.current;
    setWaiting(true);
    void readModels().then(codexModels => {
      if (mine !== changes.current) return;
      setWaiting(false);
      latest.current(pickForPath(path, pick, catalog, context, codexModels));
    });
  }
  return { onOpenChange, change, waiting };
}

export function StartPicks({ agent, pick, onChange, onSwitching, supported, engineSupported = false, codexTab = true, fixedHarness, harnessLocked = false,
  pathUnknown = false,
  settings, disabled, waitingForPrefill = false, flexibleUltracode, compact = false, inComposer = false, layout = 'row', models = [], modelMeta, suggested, suggestedTip,
  coordinatorTags }: StartCatalog & {
  pick: FactoryStartPick;
  onChange: (pick: FactoryStartPick) => void;
  /* Told while a change of harness waits for Codex's models, so the surface
     holds its Start until the pick lands. */
  onSwitching?: (waiting: boolean) => void;
  /* Whether this shell runs terminal tabs, which both Claude Code and the
     user's own Codex run in. */
  supported: boolean;
  engineSupported?: boolean;
  /* False where the sidecar runs the start on Claude Code alone, so the menu
     leaves out "Codex · your sign-in". */
  codexTab?: boolean;
  disabled: boolean;
  waitingForPrefill?: boolean;
  flexibleUltracode: boolean;
  settings?: 'kind' | 'defaults';
  /** Short labels for a narrow composer, such as the coordinator's panel, so
   * the picks keep one row beside Send: the selected harness's name alone,
   * and a model pill that shrinks and truncates last. The menus keep their
   * full entries. */
  compact?: boolean;
  /** In a chat composer's toolbar: the model picker is Cowork's own
   * `.meta-pill`, as the harness and the effort are, and the open harness
   * pick takes the same fill as the open effort pick. */
  inComposer?: boolean;
  /** `panel` stacks the picks, as the hand-off's picks pill opens them:
   * "Who runs …" with the harness rows listed (HarnessPanel), a rule, then
   * Model, Effort and Ultracode, each on a labeled row. `row` is the Start
   * box's row of pills. */
  layout?: 'row' | 'panel';
  /** The picks a hand-off suggested. The effort pill or a harness suggested
   * alone carries the tag while the pick holds the suggestion. */
  suggested?: SuggestedPick;
  /** The Suggested tag's tooltip for `suggested`, which names who suggested it. */
  suggestedTip?: string;
  /** The picks the project's coordinator suggested that the pick still
   * holds: the model and effort pills carry a Suggested tag with its tooltip. */
  coordinatorTags?: CoordinatorTags;
} & ({ fixedHarness: true; harnessLocked?: never; pathUnknown?: never; agent?: never } | {
  fixedHarness?: false;
  /** A running agent's picks, as its Chat's composer shows them: the
   * harness shows as the agent's own pill and opens no menu. A null model
   * keeps the agent's own, so the model menu offers "Default model" only
   * while the pick holds none. A null effort is Default effort, which the
   * effort menu always offers, so a level the model doesn't take can be
   * cleared. The effort menu shows for every model, so a model that takes
   * no level shows its Default effort. */
  harnessLocked?: boolean;
  /** With `harnessLocked`: nothing told the page which Claude path the
   * agent's Claude Code runs on, so its pill reads "Claude" and never a path
   * it may not run on. A pick that names no path is otherwise the user's own
   * sign-in, as every start sends it. */
  pathUnknown?: boolean;
  agent: string;
})) {
  const { t } = useTranslation('factory');
  const engine = pick.harness === 'codex_engine';
  const tab = pick.harness === 'codex_tab';
  const anton = pick.harness === 'anton';
  const harnessPath = startHarnessPath(pick);
  const lockedName = t('harnessMenu.' + (pathUnknown && (pick.harness ?? 'claude_code') === 'claude_code' ? 'claude' : harnessPath));
  const [engineIds, setEngineIds] = useState<readonly string[] | null>(null);
  const [codexModels, setCodexModels] = useState<readonly CodexBundledModel[] | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [customModel, setCustomModel] = useState<string | null>(null);
  const [invalidModel, setInvalidModel] = useState(false);
  const customModelInput = useRef<HTMLInputElement>(null);
  const needsCatalog = engine && (!settings || (modelMenuOpen && engineIds === null));
  useEffect(() => {
    /* A settings table can contain several engine rows. Each uses the saved
       model until someone opens its menu, which needs the full catalog. */
    if (!needsCatalog) return;
    let active = true;
    codingApi.models('codex').then(({ items }) => { if (active) setEngineIds(items); })
      .catch(() => { if (active) setCatalogFailed(true); });
    return () => { active = false; };
  }, [needsCatalog]);
  const needsCodexModels = tab && (!settings || (modelMenuOpen && codexModels === null));
  useEffect(() => {
    /* As with the engine's catalog, a settings row reads the list when its
       menu opens. A failed read, or a shell without the read, leaves Codex's
       own default and the pick's model. */
    if (!needsCodexModels) return;
    const read = host.factoryHealth?.codexModels?.();
    if (!read) return;
    let active = true;
    read.then(answer => { if (active && answer.kind === 'models') setCodexModels(answer.models); }, () => {});
    return () => { active = false; };
  }, [needsCodexModels]);
  const labels = new Map(models.map(model => [model.id, model.name]));
  const antonModels = anton && pick.model && !labels.has(pick.model)
    ? [...models, { id: pick.model, name: modelLabel(pick.model) }] : models;
  const engineOptions = buildModelPickerOptions(Array.from(new Set([...(engineIds ?? []), ...(engine && pick.model ? [pick.model] : [])]),
    id => ({ id, name: labels.get(id) ?? modelLabel(id) })), modelMeta);
  const modelEffortDisabled = disabled || waitingForPrefill || !((engine || anton) ? engineSupported : supported);
  const ids = claudeMenuModels(pick, models, modelMeta);
  /* A pin no longer offered still names the pill. The menu must not offer
     that pin or a custom id on MindsHub. */
  const unlisted = harnessPath === 'claudeMindsHub' && pick.model && !ids.has(pick.model) ? modelName(pick.model) : null;
  /* The user's own Codex lists the models it ships with, beside its own
     default and a pick's model it doesn't list. Cowork never reads the user's
     sign-in, so the list can't say what the account runs, and Settings adds
     any other model by id. */
  const listedCodexModels = codexModels ?? [];
  const tabOptions = [...listedCodexModels.map(({ id, name }) => ({ value: id, label: name, maker: 'openai' })),
    ...(pick.model && !listedCodexModels.some(({ id }) => id === pick.model) ? [{ value: pick.model, label: modelLabel(pick.model) }] : [])];
  const modelOptions: ModelSelectOption[] = anton ? buildModelPickerOptions(antonModels, modelMeta) : engine ? engineOptions : tab ? tabOptions
    : Array.from(ids, ([value, label]) => ({ value, label, maker: 'anthropic' }));
  const running = fixedHarness || harnessLocked;
  const context = settings ? 'settings' : running ? 'running' : 'start';
  const levels = effortLevels(pick, modelMeta, context, codexModels);
  const allowUltra = supportsUltracode(pick, levels, flexibleUltracode);
  /* Ultracode is a switch after Effort. Settings' default picks keep it on
     every Claude Code line, off where the effort can't take it; everywhere
     else it shows only where the effort can. */
  const ultraShown = settings === 'defaults' ? !engine && !tab && !anton : allowUltra;
  const effortValue = pick.effort ? effortLabel(pick.effort) : t('startBox.defaultEffort');
  /* The effort pill names Ultracode only where no switch shows it. */
  const ultraLabel = !ultraShown && (settings === 'kind' || harnessLocked) && pick.ultracode ? ' · ' + t('startBox.ultracode') : '';
  const suggestedPick = holdsSuggestion(pick, suggested);
  const harnessTag = suggestedPick && !suggested?.effort ? <>
    <SuggestedTag tip={suggestedTip} />
    <span className="sr-only">{suggestedTip ? t('startBox.suggestedTip', { tip: suggestedTip }) : t('startBox.suggested')}</span>
  </> : undefined;
  const modelTagged = coordinatorTags?.model === true;
  const effortTagged = coordinatorTags?.effort === true || (suggestedPick && Boolean(suggested?.effort));
  const modelDescription = useId();
  const ultraName = useId();
  function changeEffort(effort: FactoryStartPick['effort']) {
    onChange(supportedStartPick({ ...pick, effort }, modelMeta, flexibleUltracode, context, codexModels));
  }
  function changeModel(model: string | null) {
    onChange(supportedStartPick({ ...pick, model }, modelMeta, flexibleUltracode, context, codexModels));
  }
  const harnessSwitch = useHarnessSwitch(pick, { models, modelMeta }, settings ? 'settings' : 'start', onChange);
  const { waiting } = harnessSwitch;
  useLayoutEffect(() => {
    if (!waiting || !onSwitching) return;
    onSwitching(true);
    return () => onSwitching(false);
  }, [waiting, onSwitching]);
  const availability = startHarnessAvailability(supported, engineSupported, codexTab);
  function changeHarness(path: StartPath) {
    if (path !== harnessPath) harnessSwitch.change(path);
  }
  /* The panel draws Model in Effort's box: the name, then one down chevron. */
  const modelPicker = <ModelSelect variant={layout === 'panel' ? 'menu-pill' : inComposer ? 'unstyled' : 'pill'} size="sm" ariaLabel={t('startBox.model')} menuLabel={t('startBox.model')}
    className={inComposer ? 'meta-pill' : compact ? 'min-w-0 gap-[6px] px-[8px]' : undefined}
    trailing={modelTagged ? <SuggestedTag tip={coordinatorTags?.tip} /> : undefined}
    aria-describedby={modelTagged ? modelDescription : undefined}
    value={unlisted ?? pick.model ?? DEFAULT}
    disabled={modelEffortDisabled || (running && !settings && Boolean(unlisted) && modelOptions.length === 0)}
    onOpenChange={settings ? open => { setModelMenuOpen(open); if (open) setCatalogFailed(false); } : undefined}
    // A running agent's composer can cut the model's name while its menu is off.
    title={harnessLocked ? unlisted ?? modelOptions.find(({ value }) => value === pick.model)?.label : undefined}
    // An unset pick names itself "Model"; its menu still offers "Default model".
    options={[...((!running || settings || (harnessLocked && !pick.model)) ? [{ value: DEFAULT, label: t('startBox.defaultModel'), triggerLabel: t('startBox.model'), pin: 'top' as const }] : []),
      ...modelOptions,
      ...(settings && harnessPath !== 'claudeMindsHub' ? [{ value: '__custom__', label: t('workPicks.otherModel'), pin: 'bottom' as const }] : [])]}
    onValueChange={value => {
      if (settings && value === '__custom__') {
        setInvalidModel(false);
        setCustomModel(pick.model ?? '');
      } else {
        changeModel(value === DEFAULT ? null : value);
      }
    }} />;
  const modelNotes = <>
    {modelTagged && <span id={modelDescription} hidden>
      {coordinatorTags?.tip ? t('startBox.suggestedTip', { tip: coordinatorTags.tip }) : t('startBox.suggested')}</span>}
    {settings && engine && catalogFailed && <span role="status">{t('chat:composer.model.unavailable')}</span>}
  </>;
  const effortShown = levels.length > 0 || Boolean(pick.effort) || harnessLocked;
  const effortPicker = <EffortPill label={t('startBox.effort')} disabled={modelEffortDisabled}
    shown={(pick.effort ? effortValue : t('startBox.effort')) + ultraLabel} selected={effortValue + ultraLabel}
    suggested={effortTagged} tip={coordinatorTags?.effort ? coordinatorTags.tip : suggestedPick ? suggestedTip : undefined}
    items={[{ id: DEFAULT, label: t('startBox.defaultEffort'),
      aria: { role: 'menuitemradio', 'aria-checked': pick.effort === null }, onClick: () => changeEffort(null) },
      ...levels.map(effort => ({ id: effort, label: effortLabel(effort),
        aria: { role: 'menuitemradio', 'aria-checked': effort === pick.effort }, onClick: () => changeEffort(effort) }))]} />;
  const ultraSwitch = <Switch size="sm" checked={pick.ultracode} disabled={modelEffortDisabled || !allowUltra}
    aria-labelledby={ultraName} onCheckedChange={ultracode => onChange({ ...pick, ultracode })} />;
  if (layout === 'panel') return <>
    <HarnessPanel agent={agent ?? ''} trailing={harnessTag} availability={availability} value={harnessPath} disabled={disabled} onChange={changeHarness} />
    <hr className="factory-picks-panel__rule" />
    <dl className="factory-picks-panel__fields">
      <dt>{t('startBox.model')}</dt><dd>{modelPicker}{modelNotes}</dd>
      {effortShown && <><dt>{t('startBox.effort')}</dt><dd>{effortPicker}</dd></>}
      {ultraShown && <><dt id={ultraName}>{t('startBox.ultracode')}</dt><dd>{ultraSwitch}</dd></>}
    </dl>
  </>;
  return <>
    {harnessLocked && <span className={'meta-pill harness-menu-trigger' + (compact ? ' whitespace-nowrap' : '')}>
      <span className="sr-only">{t('composer.agents', { ns: 'chat' })}</span>{' '}
      <span title={lockedName}>{lockedName}</span>
    </span>}
    {!fixedHarness && !harnessLocked && <HarnessMenu agent={agent} trailing={harnessTag} availability={availability}
      value={harnessPath} disabled={disabled} compact={compact} inComposer={inComposer}
      onOpenChange={harnessSwitch.onOpenChange} onChange={changeHarness} />}
    {modelPicker}
    {modelNotes}
    {effortShown && effortPicker}
    {ultraShown && <label className="factory-picks-switch">
      <span id={ultraName}>{t('startBox.ultracode')}</span> {ultraSwitch}
    </label>}
    {settings && customModel !== null && <Modal open onClose={() => setCustomModel(null)} size="sm" ariaLabel={t('workPicks.otherModel')}
      initialFocus={customModelInput}>
      <ModalHeader title={t('workPicks.otherModel')} onClose={() => setCustomModel(null)} />
      <form onSubmit={event => {
        event.preventDefault();
        if (!MODEL_ID_PATTERN.test(customModel)) { setInvalidModel(true); return; }
        changeModel(customModel);
        setCustomModel(null);
      }}>
        <ModalBody>
          <label>{t('workPicks.modelId')}<Input ref={customModelInput} value={customModel} aria-invalid={invalidModel}
            onChange={value => { setCustomModel(value); setInvalidModel(false); }} /></label>
          {invalidModel && <p role="alert">{t('workPicks.invalidModel')}</p>}
        </ModalBody>
        <ModalFooter><Button variant="subtle" onClick={() => setCustomModel(null)}>{t('workPicks.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={disabled}>{t('workPicks.save')}</Button></ModalFooter>
      </form>
    </Modal>}
  </>;
}
