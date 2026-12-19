import { describe, expect, it } from 'vitest';

import { readDevMode } from './dev-mode';

const UNPACKAGED = { packaged: false, devHome: undefined };
const PACKAGED = { packaged: true, devHome: undefined };
const FACTORY_DEV_RUN = { packaged: false, devHome: '/Users/me/.cowork-factory' };
const SECOND_CHECKOUT = { packaged: false, devHome: '/Users/me/.cowork-dev-2' };

describe('readDevMode', () => {
  it.each([undefined, '', '  ', 'ota', 'false', 'none', 'NONE'])('reads %j as the default', (value) => {
    expect(readDevMode(value, UNPACKAGED)).toEqual({ mode: null, liveIgnored: null });
  });

  it('loads the dev server for DEV_MODE=live in an unpackaged run without COWORK_DEV_HOME', () => {
    expect(readDevMode(' Live ', UNPACKAGED)).toEqual({ mode: 'live', liveIgnored: null });
    expect(readDevMode('live', { packaged: false, devHome: '  ' })).toEqual({ mode: 'live', liveIgnored: null });
  });

  it('reads DEV_MODE=live as unset in a packaged build', () => {
    expect(readDevMode('live', PACKAGED)).toEqual({ mode: null, liveIgnored: 'packaged' });
    expect(readDevMode('live', { packaged: true, devHome: '/Users/me/.cowork-factory' })).toEqual({ mode: null, liveIgnored: 'packaged' });
  });

  it('reads DEV_MODE=live as unset in any unpackaged run with COWORK_DEV_HOME set, the factory dev run or another', () => {
    expect(readDevMode('live', FACTORY_DEV_RUN)).toEqual({ mode: null, liveIgnored: 'cowork-dev-home' });
    expect(readDevMode('LIVE', FACTORY_DEV_RUN)).toEqual({ mode: null, liveIgnored: 'cowork-dev-home' });
    expect(readDevMode('live', SECOND_CHECKOUT)).toEqual({ mode: null, liveIgnored: 'cowork-dev-home' });
  });

  it('keeps DEV_MODE=full and values it does not know in every run', () => {
    for (const run of [UNPACKAGED, PACKAGED, FACTORY_DEV_RUN, SECOND_CHECKOUT]) {
      expect(readDevMode('full', run)).toEqual({ mode: 'full', liveIgnored: null });
      expect(readDevMode('other', run)).toEqual({ mode: 'other', liveIgnored: null });
    }
  });
});
