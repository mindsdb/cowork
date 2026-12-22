import { PLATFORM_UI } from '../../lib/deployment';
import { useCallback, useEffect, useRef, useState } from 'react';
import { isElectron, mindshubListOrgs, mindshubSwitchOrg } from '../../platform/host';
import { prepareForOrganizationReload } from '../lib/organizationTransition';
import { notifyOrganizationChanged } from '../lib/organizationChanges';
import { purgeOrganizationScopedState } from '../lib/accountLocalState';
import { clearDraftsForOrganizationSwitch } from '../lib/draftStore';
import { clearCachedSettings } from '../lib/settingsCache';
import { clearCachedOrgBranding } from '../lib/orgBrandingCache';
import { resetDocThemes } from '../lib/docThemesCache';
import { getOrgIcons } from '../lib/orgIcons';
import { organizationLabel } from '../../../shared/minds-orgs';
import { sharedTranslator } from '../../lib/i18n';
import { beginOrgSwitch, carryOrgSwitch, endOrgSwitch } from '../../lib/orgSwitch';

/**
 * The MindsHub organizations this person belongs to, and which one is active in
 * their authenticated Cowork session.
 *
 * Read when the signed-in identity resolves rather than on every menu open. The
 * list comes from Keycloak through the platform host and rarely moves within a
 * session, while the account menu is mounted for the whole of one — a fetch per
 * open would mostly re-answer the same question. `refresh` covers the case that
 * actually changes it, which is a switch.
 *
 * Every failure resolves to no organizations, and that is the resting state
 * too: while the read is in flight, when the person is signed out, and when the
 * installed main process predates these channels. The account menu then renders
 * exactly as it does today. There is no loading affordance for the same reason
 * the workspace selector has none — a group that appeared, flickered and
 * vanished reads worse than one that appears a beat late.
 *
 * A read that didn't reach its source says so with `reachable: false`: a web
 * network read, or a refused desktop call. Retry those: the first request can
 * race authentication settling, and one miss must not hide the organization
 * group for the whole session. A desktop read whose membership listing failed
 * says `complete: false`; its organizations are the ones the token names,
 * which are real, so they show while it is retried. A missing field is a
 * definite answer, including an older main process's intentional empty
 * fallback when it has no such channel. Once the retries run out, the
 * identity's answer stands as whatever the reads found, none included.
 */

const NONE = Object.freeze({ orgs: [], activeOrgId: null, subject: null });

/**
 * Three tries after the first, then stop. A bounded retry repairs a startup
 * race without turning the account menu into a background poller.
 */
const RETRY_DELAYS_MS = [2_000, 8_000, 30_000];

/** What the switch screen shows for an organization. */
function markOf(org) {
  if (!org) return null;
  const iconUrl = getOrgIcons()[org.id] ?? org.iconUrl ?? null;
  return { id: org.id, name: organizationLabel(org, sharedTranslator('app')) ?? '', iconUrl };
}

/** One shape whatever came back, so nothing downstream guards a field. */
function normalize(payload, subject) {
  return {
    orgs: Array.isArray(payload?.orgs) ? payload.orgs : [],
    activeOrgId: payload?.activeOrgId ?? null,
    subject,
  };
}

export function useMindsOrgs(accountUser) {
  const [state, setState] = useState(NONE);
  const [switching, setSwitching] = useState(false);
  // Bumped on every identity change. A read that resolves after the identity
  // moved on compares its own generation and drops itself, which is what stops
  // the previous account's organizations landing in the new account's menu.
  const generation = useRef(0);

  // Keyed on the subject rather than the object: `useAccountUser` builds a
  // fresh object on every resolve, so depending on it directly would re-fetch
  // on any re-render that re-decoded the same token.
  const sub = accountUser?.sub ?? null;

  /**
   * One attempt only. The mounting effect owns automatic retries so callers of
   * `refresh` always get exactly the single re-read they asked for.
   */
  const load = useCallback(async () => {
    const mine = generation.current;
    if (!PLATFORM_UI || !sub) {
      setState(NONE);
      return true;
    }
    try {
      const payload = await mindshubListOrgs();
      const reached = payload?.reachable !== false;
      if (generation.current === mine) {
        setState(reached ? normalize(payload, sub) : NONE);
      }
      return reached && payload?.complete !== false;
    } catch {
      if (generation.current === mine) setState(NONE);
      return false;
    }
  }, [sub]);

  useEffect(() => {
    if (!PLATFORM_UI) return;
    generation.current += 1;
    /**
     * A switch belongs to the identity that started it. Do not hand a new
     * account the old one's disabled menu while that request finishes.
     */
    setSwitching(false);
    const mine = generation.current;
    let timer;
    const attempt = async (n) => {
      if (await load()) return;
      if (generation.current !== mine) return;
      const delay = RETRY_DELAYS_MS[n];
      if (delay === undefined) {
        /* A reader waiting for `subject` gets the last read's answer, no
           organizations included, rather than waiting for good. */
        setState((previous) => (previous.subject === sub ? previous : { ...NONE, subject: sub }));
        return;
      }
      timer = setTimeout(() => attempt(n + 1), delay);
    };
    attempt(0);
    return () => {
      /**
       * Unmount changes no identity, so invalidate in-flight reads explicitly.
       * Otherwise a late failure can arm a retry after cleanup already ran.
       */
      generation.current += 1;
      clearTimeout(timer);
    };
  }, [load, sub]);

  /**
   * Resolves to the result rather than throwing, because a refusal is an
   * outcome the caller has to render and not an exception it has to translate.
   * Nothing is applied optimistically: the host decides whether the switch
   * happened and what the organization list looks like afterwards, so painting
   * the check on a row it then refuses is how the app ends up disagreeing with
   * the organization its requests are scoped to.
   */
  const switchOrg = useCallback(async (organizationId) => {
    if (!PLATFORM_UI) return { ok: false };
    const mine = generation.current;
    setSwitching(true);
    const target = state.orgs.find((org) => org.id === organizationId);
    if (target) beginOrgSwitch(markOf(target), markOf(state.orgs.find((org) => org.id === state.activeOrgId)));
    // Set once the cover is handed to the next document; anything else ends it.
    let carried = false;
    try {
      const result = await mindshubSwitchOrg(organizationId);
      /**
       * On web, Keycloak may change the server-side tenant before its forced
       * token refresh succeeds. Either outcome then carries `reloadRequired`:
       * old org-scoped caches must be gone before a hard reload reconciles the
       * session. This runs even after identity change or unmount, because a
       * responsive shell swap must not cancel a tenant-safety reload.
       */
      if (result?.reloadRequired === true) {
        /**
         * Desktop takes its own path. `prepareForOrganizationReload` budgets
         * three reloads per 10s and then stays put "refusing tokens", which in
         * a desktop window is simply wedged, and it returns before
         * `notifyOrganizationChanged` below, cutting off the in-app refresh
         * signal mounted readers have.
         *
         * The reload itself is not optional here: the sidecar has moved to a
         * different database, so module state and component state both still
         * belong to the organization being left, and only a reload clears them.
         */
        if (isElectron) {
          carryOrgSwitch();
          carried = true;
          if (result.clearTenantState !== false) {
            // 'purge': this is an explicit switch, so state carrying no
            // organization marker belongs to the one being left. Boot cannot
            // assume that and passes the default.
            purgeOrganizationScopedState(result.activeOrgId ?? organizationId, 'purge');
            // Removing the keys is not the whole job, which is why the web path
            // through `prepareForOrganizationReload` does both. A draft typed in
            // the last 400 ms leaves a flush timer armed, and `pagehide` fires
            // it during the reload below — writing the organization being LEFT
            // back to a storage key the next document reads under the
            // destination's marker. Cancelling the timer is the load-bearing
            // half; the in-memory clear is what stops the same heap serving it.
            clearDraftsForOrganizationSwitch();
            clearCachedSettings();
            clearCachedOrgBranding();
            resetDocThemes();
          }
          /**
           * The reload goes FIRST, and nothing may be put between it and the
           * cache clear above. It is the only thing that reconciles this
           * document with the stores the sidecar has already moved to; the
           * notification below is an in-app refresh signal for mounted readers,
           * which matters only in the case where the reload does not take.
           * Ordered the other way round, anything that threw on the way through
           * the listeners left the document on the previous organization's
           * data — the reload line simply never ran.
           */
          globalThis.location?.reload();
          notifyOrganizationChanged(sub);
          return result;
        }
        carryOrgSwitch();
        const reloadQueued = prepareForOrganizationReload({
          clearTenantState: result.clearTenantState !== false,
        });
        carried = reloadQueued;
        return { ...result, reloadQueued };
      }
      // Desktop has handed the new credential to the sidecar before success.
      // Its readers must refresh even if this menu unmounted during the switch.
      if (result?.ok) notifyOrganizationChanged(sub);
      if (generation.current !== mine) return result;
      if (result?.ok) {
        /**
         * Electron switches its API-key-backed session in main and answers
         * without `reloadRequired`; retain its current in-place update.
         */
        setState((previous) => ({
          orgs: Array.isArray(result.orgs) && result.orgs.length ? result.orgs : previous.orgs,
          activeOrgId: result.activeOrgId ?? previous.activeOrgId,
          subject: sub,
        }));
      }
      return result;
    } finally {
      if (!carried) endOrgSwitch();
      if (generation.current === mine) setSwitching(false);
    }
  }, [sub, state]);

  /**
   * React renders with the new subject before its effect can clear the old
   * snapshot. Key it here so the previous person's organization names never
   * survive even that one render while the replacement read is pending.
   */
  const visibleState = state.subject === sub ? state : NONE;
  const activeOrg = visibleState.orgs.find((org) => org.id === visibleState.activeOrgId) ?? null;

  return {
    orgs: visibleState.orgs,
    activeOrgId: visibleState.activeOrgId,
    // The identity this answer belongs to, or null until a read for the
    // current one lands. A caller that must not read the empty resting state
    // as "no organizations" waits for it to equal the identity's `sub`.
    subject: visibleState.subject,
    activeOrg,
    switching,
    switchOrg,
    refresh: load,
  };
}
