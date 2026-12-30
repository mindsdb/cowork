import { describe, it, expect } from 'vitest';
import { dataStoreActions, setAsideSuffix } from './data-store-recovery';
import { DATA_STORE_REFUSALS } from './server-launch';

describe('dataStoreActions', () => {
  it('offers the upgrade only for a store with no version record', () => {
    expect(dataStoreActions(DATA_STORE_REFUSALS.UNSTAMPED)).toEqual(['start-fresh', 'upgrade', 'quit']);
  });

  it.each([DATA_STORE_REFUSALS.NEWER, DATA_STORE_REFUSALS.MIGRATION_FAILED])(
    'offers starting fresh and quitting, and no upgrade, for %s',
    (refusal) => {
      expect(dataStoreActions(refusal)).toEqual(['start-fresh', 'quit']);
    },
  );
});

describe('setAsideSuffix', () => {
  it('stamps the UTC time to the second, as yyyymmddThhmmssZ', () => {
    expect(setAsideSuffix(new Date('2026-12-17T10:15:09.482Z'))).toBe('.set-aside-20261217T101509Z');
  });

  it('uses UTC whatever zone the time was written in', () => {
    expect(setAsideSuffix(new Date('2027-01-02T03:04:05+09:00'))).toBe('.set-aside-20270101T180405Z');
  });

  it('pads every field, so two stamps sort in time order', () => {
    expect(setAsideSuffix(new Date('2027-03-04T05:06:07Z'))).toBe('.set-aside-20270304T050607Z');
  });
});
