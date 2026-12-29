// Shared skills store — one source of truth for the skill list across the
// Skills page and the composer's "/" menu.
//
// The app has no React Query / global store; skills were page-local useState
// (SkillsView). That makes cross-surface sync impossible: saving a skill from
// a chat card, or deleting one on the Skills page, wouldn't update the "/"
// menu without a reload. This module is a tiny external store (a module-level
// cache + a subscriber set surfaced through React's useSyncExternalStore) so
// every consumer re-renders on any mutation — no reload, no prop-drilling
// through App.jsx.
//
// ponytail: deliberately ~50 lines instead of pulling in a query/state library
// for a single list. If skills ever need pagination/optimistic-cache merging,
// revisit React Query.

import { useSyncExternalStore } from 'react';

import {
  fetchSkills, saveSkill, deleteSkill, setSkillSharing, setSkillAccess, setSkillEnabledForMe,
  adaptSkill, resetSkill, keepMySkill,
} from '../api';
import i18n from '../../lib/i18n';
import type { SkillAccessPayload, SkillAlwaysOnPayload } from './sharingContract';
import type { SkillAdaptForm, SkillAdaptationState } from './skillAdaptContract';

/** An attribution actor. Hosted Cowork sends `{ userId, email }`; older
 *  loopback servers may send a bare string or a snake-cased id. */
export type SkillAttributionActor =
  | string
  | { userId?: string; user_id?: string; email?: string };

export type SkillAttribution = {
  createdBy?: SkillAttributionActor | null;
  lastModifiedBy?: SkillAttributionActor | null;
  lastModifiedAt?: string | null;
};

/** Factory skill metadata as stored. An omitted mutation field leaves it alone,
 *  null restores inheritance and an empty string clears the declaration. */
type FactorySkillFields = {
  factoryAgents?: string | null; factoryRequires?: string | null; factorySteps?: string | null;
  /** The steps a kind of work's skill declares for its own Plan, Build and Review. */
  factoryStepsStartWork?: string | null; factoryStepsBuild?: string | null; factoryStepsReview?: string | null;
};

/** Server verdicts on one skill. A missing key is not a grant: hosted Cowork
 *  refuses the mutation, desktop keeps its historical local-owner behaviour
 *  (see lib/sharedResourceAccess.js). */
export type SkillCapabilities = {
  canEdit?: boolean;
  canDelete?: boolean;
  canDisable?: boolean;
  /** Whether the caller may share this, their own skill, with everyone or
   *  stop sharing it. Unlike the keys above, a missing key is false
   *  everywhere, desktop included (lib/skillSharing.js). */
  canShare?: boolean;
};

/** One catalogue entry as the API serializes it. Everything but `label` is
 *  optional because desktop still talks to servers that predate shared
 *  resources, and the index signature keeps pass-through fields readable. */
export type CoworkSkill = FactorySkillFields & {
  id?: string;
  label: string;
  name?: string;
  description?: string | null;
  /** The instructions body; `declarative` is the API's wire name for it. */
  declarative?: string;
  enabled?: boolean;
  isBuiltin?: boolean;
  /** Present for instruction sets reserved for Factory agents. */
  factoryOnly?: boolean;
  /**
   * True for a skill its creator shares with everyone. With a change
   * capability false it is someone else's skill and the page says so beside
   * the disabled action; with the capabilities granted it is the caller's own
   * and keeps every action. Absent means false.
   */
  shared?: boolean;
  projects?: string[];
  /** Single-project form still present in older payloads. */
  project?: string;
  createdAt?: string;
  updatedAt?: string;
  capabilities?: SkillCapabilities;
  attribution?: SkillAttribution;
  /** Who the skill reaches inside the org. MindsHub mode only. */
  access?: SkillAccess;
  /** Which Skills page section the caller sees it in. */
  section?: 'mine' | 'shared_with_me' | 'team' | 'org';
  /** Whether the caller may change the skill (sharing in MindsHub mode). */
  canEdit?: boolean;
  owner?: { id: string | null; email: string | null };
  /** Present on a Factory built-in the caller can adapt: an unedited seeded
   *  copy on the desktop. Absent otherwise. */
  canAdapt?: true;
  /** Present on the caller's own version of a Factory built-in. */
  adaptation?: SkillAdaptation;
  [key: string]: unknown;
};

/* Derived from the runtime lists in skillAdaptContract, which the contract
   test checks against cowork-server. */
export type { SkillAdaptForm, SkillAdaptationState };

export interface SkillAdaptation {
  form: SkillAdaptForm;
  state: SkillAdaptationState;
  /** The built-in's version the caller's started from; null when not kept. */
  adaptedFrom: string | null;
  /** The built-in's version now. */
  current: string;
}

/** POST /skills/{label}/adapt's body. */
export interface SkillAdaptRequest extends FactorySkillFields {
  form: SkillAdaptForm;
  declarative: string;
  /** A team library item (`<source id>:<path of its SKILL.md>`) whose skill
   *  the version adapts, read at its source's applied revision; absent for a
   *  Factory built-in. */
  teamItemId?: string;
}

/** GET /skills/{label}/update's answer: a unified diff of the built-in since
 *  the caller's copy started, null when that earlier version isn't kept, and
 *  the built-in's text now. */
export interface SkillUpdate {
  diff: string | null;
  current: string;
}

/** A skill's `access`: everyone in the org, teams, people in the org
 *  (MindsHub user ids), and whether it's part of every task for everyone it
 *  reaches (only for skills shared with everyone or a team). */
export type SkillAccess = {
  orgAllowed: boolean;
  allowedTeamIds: string[];
  allowedUserIds: string[];
  alwaysOn?: boolean;
};

export type { SkillAccessPayload, SkillAlwaysOnPayload };

/** `loaded` is the only status whose absence/presence decision came from a
 *  valid server response. A refresh moves the status to `loading` while the
 *  last settled list stays in place. */
export type SkillCatalogueStatus = 'idle' | 'loading' | 'loaded' | 'error';

export interface ReloadSkillsOptions {
  /** Let a request that started before this call settle, then fetch again, so
   *  a mutation's own reload can never observe a pre-mutation list. */
  afterCurrent?: boolean;
}

/** `ok: false` still carries the last settled list (`[]` when none loaded). */
export type SkillsReloadResult =
  | { ok: true; skills: CoworkSkill[] }
  | { ok: false; skills: CoworkSkill[]; error: unknown };

export type SkillSavePayload = FactorySkillFields & {
  label: string;
  name?: string;
  description?: string;
  declarative?: string;
  enabled?: boolean;
  projects?: string[];
  /** Create only: the "Who can use it" answer, true for Everyone. Sent only
   *  when the skills list's `canShare` asked; omitted means Only me. */
  shared?: boolean;
};

const tr = (key: string, vars?: Record<string, unknown>) => i18n.t(`messages.skillsStore.${key}`, { ns: 'projects', ...vars });

// `null` = never loaded yet (consumers can show a loading state); an array
// once a fetch has settled. `_catalogueStatus` distinguishes a verified empty
// catalogue from the compatibility `[]` used after an initial fetch failure.
let _skills: CoworkSkill[] | null = null;
let _skillNames = new Set<string>(); // derived; rebuilt once per reload, not per-consumer
let _inFlight: Promise<SkillsReloadResult> | null = null; // de-dupe concurrent reloads
let _catalogueStatus: SkillCatalogueStatus = 'idle';
/* The list's `canShare`: whether this caller may share their own skills, so
   whether a create asks "Who can use it". False until a load succeeds, and a
   failed refresh keeps the last answer, as it keeps the last list. */
let _canShare = false;
const _subscribers = new Set<() => void>();

function _emit() {
  for (const notify of _subscribers) notify();
}

function _getSnapshot() {
  /* Must return a stable reference between mutations or useSyncExternalStore
     loops. `_skills` is reassigned only by a reload or the patches in
     setSkillSharingAndSync, setSkillAccessAndSync and
     setSkillEnabledForMeAndSync, and each emits, so it is stable between mutations. */
  return _skills;
}

function _getCatalogueStatusSnapshot() {
  return _catalogueStatus;
}

function _getCanShareSnapshot() {
  return _canShare;
}

/** Re-fetch the canonical skills list and notify every subscriber. Concurrent
 *  calls share one in-flight request. Throws are swallowed (the list is left
 *  as-is) so a transient fetch failure can't blank the UI — callers that need
 *  to surface mutation errors await the *AndSync wrappers, which do throw. */
export async function reloadSkills({ afterCurrent = false }: ReloadSkillsOptions = {}): Promise<SkillsReloadResult> {
  if (_inFlight) {
    if (!afterCurrent) return _inFlight;
    // Mutation-critical callers cannot accept a request which began before
    // their write. Let that request settle, then start (or join) the next one,
    // whose request boundary is necessarily after the mutation.
    await _inFlight;
    return reloadSkills();
  }
  _inFlight = (async (): Promise<SkillsReloadResult> => {
    _catalogueStatus = 'loading';
    _emit();
    try {
      const data: { skills?: unknown; canShare?: unknown } = await fetchSkills();
      if (!Array.isArray(data?.skills)) {
        throw new Error(tr('catalogueInvalid'));
      }
      _skills = data.skills;
      _canShare = data.canShare === true;
      _skillNames = new Set(_skills.filter((s) => s.factoryOnly !== true).map((s) => s.label).filter(Boolean));
      _catalogueStatus = 'loaded';
      return { ok: true, skills: _skills };
    } catch (error) {
      if (_skills === null) _skills = []; // first load failed → empty, not stuck loading
      _catalogueStatus = 'error';
      return { ok: false, skills: _skills, error };
    } finally {
      _inFlight = null;
      _emit();
    }
  })();
  return _inFlight;
}

function _subscribe(notify: () => void) {
  _subscribers.add(notify);
  /* Lazily load on first subscriber. Deferred so the fetch starts after the
     current render cycle — firing reloadSkills() synchronously here (inside
     useSyncExternalStore's subscribe call) can trigger a React "update during
     render" warning if _emit() resolves before the tree finishes mounting.
     A failed load leaves an empty list behind, so retry on 'error' as well:
     without it one offline blip pins every consumer to an unverified
     catalogue until someone opens the Skills page, which reloads on mount.
     At most one retry is in flight, so a persistent outage costs one request
     per failed request, not one per subscriber. */
  if ((_skills === null || _catalogueStatus === 'error') && !_inFlight) {
    queueMicrotask(reloadSkills);
  }
  return () => _subscribers.delete(notify);
}

/**
 * React hook: the shared skills list + a reload trigger.
 * `catalogueStatus === 'loaded'` means the current absence/presence decision
 * came from a valid server response. A refresh reports 'loading' while the
 * last settled list stays in place.
 */
export function useSkills(): {
  skills: CoworkSkill[] | null;
  catalogueStatus: SkillCatalogueStatus;
  reload: typeof reloadSkills;
  /** The list's own `canShare`: whether creating a skill asks who can use it.
   *  False until a load succeeds; a failed refresh keeps the last answer. */
  canShare: boolean;
} {
  const skills = useSyncExternalStore(_subscribe, _getSnapshot, _getSnapshot);
  const catalogueStatus = useSyncExternalStore(
    _subscribe,
    _getCatalogueStatusSnapshot,
    _getCatalogueStatusSnapshot,
  );
  const canShare = useSyncExternalStore(_subscribe, _getCanShareSnapshot, _getCanShareSnapshot);
  return { skills, catalogueStatus, reload: reloadSkills, canShare };
}

/**
 * React hook: stable Set of chat skill labels, rebuilt once per reload.
 * Prefer this over useSkills() when you only need label membership (e.g. for
 * mention highlighting) — all consumers share one Set instead of each building
 * their own inside a useMemo.
 */
export function useSkillNames(): Set<string> {
  return useSyncExternalStore(_subscribe, () => _skillNames, () => _skillNames);
}

/** Create/update a skill, then refresh the shared list so every surface (the
 *  Skills page AND the "/" menu) reflects it without a reload. Re-throws so the
 *  caller can surface a toast / handle a 409 collision. */
export async function saveSkillAndSync(payload: SkillSavePayload, isEdit = false): Promise<CoworkSkill> {
  const saved = await saveSkill(payload, isEdit);
  await reloadSkills({ afterCurrent: true });
  return saved;
}

/** Share the caller's own skill with everyone or stop sharing it, then refresh
 *  the shared list so its `shared` flag and Shared badge follow. Re-throws so
 *  the caller can revert the control and show the server's refusal. */
export async function setSkillSharingAndSync(label: string, shared: boolean): Promise<CoworkSkill> {
  const saved = await setSkillSharing(label, shared);
  /* The PUT succeeded, so the row's `shared` is settled even when the reload
     that would carry it can't run. Patch the cached row so the list badge, a
     reopened detail and the control's equality guard all read the same value;
     don't adopt `saved`, whose capabilities a mutation response may omit. */
  const refreshed = await reloadSkills({ afterCurrent: true });
  if (!refreshed.ok && Array.isArray(_skills)) {
    _skills = _skills.map((s) => (s.label === label ? { ...s, shared } : s));
    _emit();
  }
  return saved;
}

/** Set who an org skill reaches, then refresh the shared list so
 *  its section and badge follow. The PUT answers the skill's new `access`
 *  and `section`, so the cached row takes them at once and the skill moves
 *  section before the reload lands (and stays moved if the reload fails);
 *  nothing else is adopted from the response, whose capabilities a mutation
 *  response may omit. Re-throws, so the dialog can show a refusal. */
export async function setSkillAccessAndSync(
  slug: string,
  access: SkillAccessPayload | SkillAlwaysOnPayload,
): Promise<Record<string, unknown>> {
  const saved = await setSkillAccess(slug, access);
  const patch: Record<string, unknown> = {};
  if (saved?.access && typeof saved.access === 'object') patch.access = saved.access;
  if (typeof saved?.section === 'string') patch.section = saved.section;
  if (Object.keys(patch).length && Array.isArray(_skills)) {
    _skills = _skills.map((s) => (
      s.label === slug || s.slug === slug || s.id === slug ? { ...s, ...patch } : s
    ));
    _emit();
  }
  await reloadSkills({ afterCurrent: true });
  return saved;
}

/* Per skill, the number of the latest `enabledForMe` answer patched into the
   cached row, so an older request answering late never overwrites a newer
   one's value. */
let _forMeSeq = 0;
const _forMeApplied = new Map<string, number>();

/** Turn a skill on or off for the caller alone, then refresh the
 *  shared list. The PUT succeeded, so the cached row takes the new
 *  `enabledForMe` at once and keeps it if the reload fails, unless a request
 *  sent later has already set it; nothing else is adopted from the response.
 *  Re-throws, so the switch can move back. */
export async function setSkillEnabledForMeAndSync(slug: string, enabled: boolean): Promise<CoworkSkill> {
  const seq = ++_forMeSeq;
  const saved = await setSkillEnabledForMe(slug, enabled);
  const enabledForMe = typeof saved?.enabledForMe === 'boolean' ? saved.enabledForMe : enabled;
  const stale = (_forMeApplied.get(slug) ?? 0) > seq;
  if (!stale) _forMeApplied.set(slug, seq);
  if (!stale && Array.isArray(_skills)) {
    _skills = _skills.map((s) => (
      s.label === slug || s.slug === slug || s.id === slug ? { ...s, enabledForMe } : s
    ));
    _emit();
  }
  await reloadSkills({ afterCurrent: true });
  return saved;
}

/** Delete a skill, then refresh the shared list. Re-throws on failure. The API
 *  answers with 204, which the client surfaces as `{ ok: true }`. */
export async function deleteSkillAndSync(label: string): Promise<{ ok: true }> {
  const res = await deleteSkill(label);
  await reloadSkills({ afterCurrent: true });
  return res;
}

/** Make the caller's own version of a Factory built-in under its name, then
 *  refresh the shared list so every surface (the Skills page, Factory's
 *  "Your copies" and the "/" menu) shows theirs. Re-throws, so the editor can
 *  show a refusal. */
export async function adaptSkillAndSync(label: string, body: SkillAdaptRequest): Promise<CoworkSkill> {
  const saved = await adaptSkill(label, body);
  await reloadSkills({ afterCurrent: true });
  return saved;
}

/** Drop the caller's adapted skill and bring the built-in back, then refresh
 *  the shared list. Re-throws on failure. */
export async function resetSkillAndSync(label: string): Promise<CoworkSkill> {
  const restored = await resetSkill(label);
  await reloadSkills({ afterCurrent: true });
  return restored;
}

/** Keep the caller's adapted skill as it is after the built-in changed ("Keep
 *  mine", "Got it"), then refresh the shared list so its state follows.
 *  Re-throws on failure. */
export async function keepMySkillAndSync(label: string): Promise<CoworkSkill> {
  const kept = await keepMySkill(label);
  await reloadSkills({ afterCurrent: true });
  return kept;
}
