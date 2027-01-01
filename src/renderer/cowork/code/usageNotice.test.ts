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

  it('turns a used-up window with an empty balance into a red line with chat\'s own actions', () => {
    const warning = deriveComposerWarning(read({ plan: plusWindow(100), balance: empty }))!;
    const notice = usageNotice(warning)!;
    expect(notice).toMatchObject({ tone: 'danger', dismissible: true });
    expect(notice.key).toBe('usage:window_exhausted');
    expect(notice.title).toMatch(/Session limit used up/);
    expect(notice.usageActions).toEqual(warning.actions);
  });

  it('keeps an info tone, as chat draws it', () => {
    const notice = usageNotice({ kind: 'free_used', tone: 'info', title: 'Free allowance used', actions: [] })!;
    expect(notice.tone).toBe('info');
  });

  it('keys a stepped warning by its step, so a new step is a new line', () => {
    const notice = usageNotice({ kind: 'balance_low', dismissKey: 'balance_low:2', tone: 'warning', title: 'Balance running low', actions: [] })!;
    expect(notice.key).toBe('usage:balance_low:2');
  });
});
