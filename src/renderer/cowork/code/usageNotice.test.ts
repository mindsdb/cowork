import { describe, expect, it } from 'vitest';
import { usageNotice } from './composerNotices';
import { deriveComposerWarning } from '../lib/usageWarnings';

const SOON = new Date(Date.now() + 2 * 3600 * 1000).toISOString();
const read = (over: Record<string, unknown>) => ({
  reachable: true,
  isBillingOwner: true,
  autoTopUp: { enabled: false, status: 'ok' },
  ...over,
});
const plusWindow = (percentUsed: number) => ({
  tier: 'plus', status: 'active', renewsAt: null, cancelAtPeriodEnd: false,
  windows: [{ window: '5h', percentUsed, resetsAt: SOON }, { window: '7d', percentUsed: 10, resetsAt: SOON }],
});
const empty = { usd: 0, canConsume: false, alert: 'depleted' };

describe('usageNotice', () => {
  it('says nothing when the chat rule says nothing', () => {
    const warning = deriveComposerWarning(read({ plan: plusWindow(20), balance: { usd: 40, canConsume: true, alert: '' } }));
    expect(usageNotice(warning)).toBeNull();
  });

  it('turns a used-up window with an empty balance into a red line that offers credits', () => {
    const warning = deriveComposerWarning(read({ plan: plusWindow(100), balance: empty }));
    const notice = usageNotice(warning)!;
    expect(notice).toMatchObject({ tone: 'danger', icon: 'clock', addCredits: true, billingTrigger: 'usage_notice', dismissible: true });
    expect(notice.key).toBe('usage:window_exhausted');
    expect(notice.title).toMatch(/5-hour allowance used up/);
  });

  it('offers the plan the warning names only where this session may buy it', () => {
    const warning = deriveComposerWarning(read({ plan: plusWindow(100), balance: empty }));
    expect(usageNotice(warning, () => true)!.upgradeTier).toBe('pro');
    expect(usageNotice(warning, () => false)!.upgradeTier).toBeUndefined();
  });

  it('carries View usage when the warning does', () => {
    const notice = usageNotice({ kind: 'free_low', tone: 'warning', title: '8% left', actions: [{ key: 'viewUsage' }] })!;
    expect(notice).toMatchObject({ viewUsage: true, tone: 'warning', icon: 'warning' });
    expect(notice.addCredits).toBeUndefined();
  });

  it('keys a stepped warning by its step, so a new step is a new line', () => {
    const notice = usageNotice({ kind: 'balance_low', dismissKey: 'balance_low:2', tone: 'warning', title: 'Balance running low', actions: [] })!;
    expect(notice.key).toBe('usage:balance_low:2');
  });
});
