// The "Switching to {org}" takeover, carried across the reload a switch ends in.
//
// A switch starts here (signing in), then reloads. Just before the reload the
// record goes to sessionStorage. The next document's veil (public/org-switch-veil.js)
// and launch screen read it and keep the same screen up (loading) until the new
// organization's tasks and projects land. A record older than MAX_AGE_MS is
// ignored, so a load that never finishes can't keep it up. Storage can be
// missing or throw; the switch then just reloads into the generic launch screen.

import { useSyncExternalStore } from 'react';
import { sharedTranslator } from './i18n';

export const ORG_SWITCH_KEY = 'anton.orgSwitch';
export const MAX_AGE_MS = 60_000;
// The veil removes itself after MAX_AGE_MS; the app removes it sooner.
export const VEIL_ID = 'org-switch-veil';

export interface OrgMark { id: string; name: string; iconUrl?: string | null }
export interface OrgSwitch {
  // 'workspace': the account-ownership answer, which reloads onto other data.
  reason: 'switch' | 'workspace';
  to: OrgMark | null;
  from: OrgMark | null;
  startedAt: number;
  // 'signingIn' in the document that started it, 'loading' after the reload.
  step: 'signingIn' | 'loading';
}

type Translate = (key: string, vars?: Record<string, unknown>) => string;

export function orgSwitchCopy(s: OrgSwitch, t: Translate): { title: string; status: string } {
  if (s.reason === 'workspace' || !s.to) return { title: t('orgSwitch.settingUp'), status: '' };
  const org = s.to.name;
  return {
    title: t('orgSwitch.title', { org }),
    status: t(s.step === 'signingIn' ? 'orgSwitch.signingIn' : 'orgSwitch.loading', { org }),
  };
}

const isMark = (m: unknown): m is OrgMark =>
  !!m && typeof (m as OrgMark).id === 'string' && typeof (m as OrgMark).name === 'string';

/** The carried record, or null when there is none, it is stale, or it doesn't parse. */
export function readCarriedOrgSwitch(now = Date.now()): OrgSwitch | null {
  try {
    const r = JSON.parse(globalThis.sessionStorage?.getItem(ORG_SWITCH_KEY) ?? 'null');
    const age = now - r?.startedAt;
    if (!(age >= 0 && age < MAX_AGE_MS)) return null;
    if (r.reason !== 'workspace' && !isMark(r.to)) return null;
    return {
      reason: r.reason === 'workspace' ? 'workspace' : 'switch',
      to: isMark(r.to) ? r.to : null,
      from: isMark(r.from) ? r.from : null,
      startedAt: r.startedAt,
      step: 'loading',
    };
  } catch {
    return null;
  }
}

let current: OrgSwitch | null = readCarriedOrgSwitch();
// The veil reads the record more loosely; this is the one that decides.
if (!current) globalThis.document?.getElementById(VEIL_ID)?.remove();
const listeners = new Set<() => void>();
function set(next: OrgSwitch | null) {
  current = next;
  for (const listener of listeners) listener();
}

/** Put the cover up as a switch starts. Focus leaves the composer so nothing types into the old organization. */
export function beginOrgSwitch(to: OrgMark, from: OrgMark | null) {
  (document.activeElement as HTMLElement | null)?.blur?.();
  set({ reason: 'switch', to, from, startedAt: Date.now(), step: 'signingIn' });
}

/**
 * Record the switch in flight for the next document, right before the reload.
 * 'workspace' records the ownership answer's reload instead. The veil runs before i18n, so
 * the record carries its copy.
 */
export function carryOrgSwitch(reason: OrgSwitch['reason'] = 'switch') {
  const s: OrgSwitch | null = current
    ?? (reason === 'workspace' ? { reason, to: null, from: null, startedAt: 0, step: 'loading' } : null);
  if (!s) return;
  const record = { ...s, startedAt: Date.now(), step: 'loading' as const };
  try {
    globalThis.sessionStorage?.setItem(ORG_SWITCH_KEY, JSON.stringify({
      ...record, ...orgSwitchCopy(record, sharedTranslator('app')),
    }));
  } catch { /* the reload still happens, onto the generic launch screen */ }
}

/** Take the cover down: the switch failed, or the new organization is in. */
export function endOrgSwitch() {
  try { globalThis.sessionStorage?.removeItem(ORG_SWITCH_KEY); } catch { /* best effort */ }
  document.getElementById(VEIL_ID)?.remove();
  if (current) set(null);
}

/** The new organization's first data is in. Ends only a carried switch, not one still signing in. */
export function orgSwitchLanded() {
  if (current?.step === 'loading') endOrgSwitch();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const snapshot = () => current;

export function useOrgSwitch(): OrgSwitch | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function __resetOrgSwitchForTests() {
  current = readCarriedOrgSwitch();
  listeners.clear();
}
