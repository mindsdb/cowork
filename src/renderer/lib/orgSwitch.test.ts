import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_AGE_MS,
  ORG_SWITCH_KEY,
  VEIL_ID,
  __resetOrgSwitchForTests,
  beginOrgSwitch,
  carryOrgSwitch,
  endOrgSwitch,
  orgSwitchLanded,
  readCarriedOrgSwitch,
  useOrgSwitch,
} from './orgSwitch';

const ACME = { id: 'org-acme', name: 'Acme', iconUrl: null };
const PERSONAL = { id: 'org-p', name: 'Personal', iconUrl: null };

beforeEach(() => {
  sessionStorage.clear();
  __resetOrgSwitchForTests();
});
afterEach(() => sessionStorage.clear());

describe('the carried record', () => {
  it('is written at the reload with the copy the veil shows, and read back as loading', () => {
    beginOrgSwitch(ACME, PERSONAL);
    carryOrgSwitch();

    const raw = JSON.parse(sessionStorage.getItem(ORG_SWITCH_KEY)!);
    expect(raw).toMatchObject({ title: 'Switching to Acme', status: "Loading Acme's projects, tasks and connections…" });
    expect(readCarriedOrgSwitch()).toMatchObject({ reason: 'switch', to: ACME, from: PERSONAL, step: 'loading' });
  });

  it('records the workspace reload without a switch in flight, and nothing else', () => {
    carryOrgSwitch();
    expect(sessionStorage.getItem(ORG_SWITCH_KEY)).toBeNull();

    carryOrgSwitch('workspace');
    expect(JSON.parse(sessionStorage.getItem(ORG_SWITCH_KEY)!).title).toBe('Setting up your workspace…');
    expect(readCarriedOrgSwitch()).toMatchObject({ reason: 'workspace', to: null });
  });

  it('is ignored once stale or from the future', () => {
    beginOrgSwitch(ACME, null);
    carryOrgSwitch();
    const at = JSON.parse(sessionStorage.getItem(ORG_SWITCH_KEY)!).startedAt;
    expect(readCarriedOrgSwitch(at + MAX_AGE_MS - 1)).not.toBeNull();
    expect(readCarriedOrgSwitch(at + MAX_AGE_MS)).toBeNull();
    expect(readCarriedOrgSwitch(at - 1)).toBeNull();
  });

  it.each(['{', '"x"', 'null', '{"startedAt":1}', JSON.stringify({ reason: 'switch', startedAt: Date.now(), to: { id: 1 } })])(
    'reads a garbled record %s as none',
    (raw) => {
      sessionStorage.setItem(ORG_SWITCH_KEY, raw);
      expect(readCarriedOrgSwitch()).toBeNull();
    },
  );

  it('ends with the record and the veil gone', () => {
    beginOrgSwitch(ACME, null);
    carryOrgSwitch();
    document.body.insertAdjacentHTML('beforeend', `<div id="${VEIL_ID}"></div>`);
    endOrgSwitch();
    expect(sessionStorage.getItem(ORG_SWITCH_KEY)).toBeNull();
    expect(document.getElementById(VEIL_ID)).toBeNull();
  });
});

describe('the in-page switch', () => {
  it('lands only a carried switch, never one still signing in', () => {
    const { result } = renderHook(() => useOrgSwitch());
    act(() => beginOrgSwitch(ACME, PERSONAL));
    expect(result.current?.step).toBe('signingIn');
    act(() => orgSwitchLanded());
    expect(result.current?.step).toBe('signingIn');

    carryOrgSwitch();
    __resetOrgSwitchForTests();
    const next = renderHook(() => useOrgSwitch());
    expect(next.result.current?.step).toBe('loading');
    act(() => orgSwitchLanded());
    expect(next.result.current).toBeNull();
  });
});
