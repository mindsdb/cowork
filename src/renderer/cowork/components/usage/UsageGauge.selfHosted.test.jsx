import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('../../../lib/deployment', () => ({ PLATFORM_UI: false }));
vi.mock('../../../platform/host', () => ({ host: { openExternal: vi.fn(), isMobileShell: false, onWindowVisibility: vi.fn(() => () => {}) }, getAccessToken: vi.fn(async () => null) }));
vi.mock('../../lib/analytics', () => ({ trackUpgradeClicked: vi.fn(), trackUsagePanelOpened: vi.fn(), trackUsagePanelAction: vi.fn() }));
vi.mock('../../hooks/useAccountUser', () => ({ useAccountUser: () => ({ orgIsPersonal: true, orgId: 'org-1', sub: 'u-1' }) }));

import { UsageGaugeBar, UsageGaugeRail } from './UsageGauge';
import { HubUsageContext } from '../../lib/hubUsageContext';

const SOON = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
const read = {
  reachable: true,
  freeTokens: null,
  balance: { usd: 0, canConsume: false, alert: 'depleted' },
  autoTopUp: { enabled: false, status: 'ok' },
  plan: { tier: 'plus', status: 'active', windows: [{ window: '5h', percentUsed: 100, resetsAt: SOON }, { window: '7d', percentUsed: 40, resetsAt: SOON }] },
};

// A self-hosted build has no MindsHub plan or balance to show.
describe('usage gauge in a self-hosted build', () => {
  it.each([
    ['before the first read', null],
    ['with a read in hand', read],
  ])('draws nothing %s', (_, usage) => {
    const { container } = render(
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
        <UsageGaugeRail onManage={() => {}} />
        <UsageGaugeBar onManage={() => {}} />
      </HubUsageContext.Provider>,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
