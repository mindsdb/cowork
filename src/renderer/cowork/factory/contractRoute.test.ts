import { describe, expect, expectTypeOf, it } from 'vitest';
import { ASK_MORE_TIME_PATH, FACTORY_COORDINATOR_PATH, SESSION_RECORDS_PATH } from '../../../shared/factory-contract';
import { sessionRoute } from './agents/agentsRequests';
import { askContractRoute } from './asks/askRoute';
import { underBase } from './contractRoute';

describe('a contract path under BASE', () => {
  it('drops only the prefix BASE already ends in', () => {
    expect(underBase(FACTORY_COORDINATOR_PATH)).toBe('/factory/coordinator');
    expect(underBase(ASK_MORE_TIME_PATH)).toBe('/factory/asks/{ask_id}/more-time');
    expect(underBase(SESSION_RECORDS_PATH)).toBe('/factory/sessions/{session_id}/records');
  });

  /* A route already under BASE would lose its first characters, so the
     compiler refuses it. */
  it('takes only a path from the sidecar root', () => {
    expectTypeOf<typeof FACTORY_COORDINATOR_PATH>().toExtend<Parameters<typeof underBase>[0]>();
    expectTypeOf<'/factory/coordinator'>().not.toExtend<Parameters<typeof underBase>[0]>();
  });

  /* Each route fills one placeholder, so the compiler refuses a path that
     names another. */
  it('fills a path only through the route for its placeholder', () => {
    expectTypeOf<typeof ASK_MORE_TIME_PATH>().toExtend<Parameters<typeof askContractRoute>[0]>();
    expectTypeOf<typeof SESSION_RECORDS_PATH>().not.toExtend<Parameters<typeof askContractRoute>[0]>();
    expectTypeOf<typeof SESSION_RECORDS_PATH>().toExtend<Parameters<typeof sessionRoute>[0]>();
    expectTypeOf<typeof ASK_MORE_TIME_PATH>().not.toExtend<Parameters<typeof sessionRoute>[0]>();
  });
});
