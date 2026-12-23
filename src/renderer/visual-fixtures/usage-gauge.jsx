import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../cowork/styles/skin-8bit.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import { UsageGaugeBar, UsageGaugeRail, UsagePanel } from '../cowork/components/usage/UsageGauge';
import { HubUsageContext } from '../cowork/lib/hubUsageContext';
import { deriveUsageGauge } from '../cowork/lib/usageGauge';

/* Every state the rail's usage gauge can reach, on one page: the ring in the
   collapsed rail, the bar in the wide sidebar, and the panel either one opens.
   Each comes from the real `deriveUsageGauge`, so the copy and colours are the
   ones a user sees. Open with `npm run dev:renderer` at
   /usage-gauge-fixture.html, and add ?theme=dark for the dark pass. */

const SOON = new Date(Date.now() + 70 * 60 * 1000).toISOString();
const FRIDAY = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString();

const windows = (five, week) => [
  { window: '5h', percentUsed: five, resetsAt: SOON },
  { window: '7d', percentUsed: week, resetsAt: FRIDAY },
];
const balance = (usd) => ({ usd, canConsume: usd > 0, alert: usd > 0 ? '' : 'depleted' });
const read = (over) => ({ reachable: true, isBillingOwner: true, autoTopUp: { enabled: false, status: 'ok' }, ...over });
const plan = (tier, five, week) => ({ tier, status: 'active', renewsAt: null, cancelAtPeriodEnd: false, windows: windows(five, week) });

const CASES = [
  { label: 'Plus, plenty left', usage: read({ plan: plan('plus', 10, 25), balance: balance(12.4) }) },
  { label: 'Plus, weekly limit low, balance cannot carry on', usage: read({ plan: plan('plus', 30, 85), balance: balance(0) }) },
  { label: 'Plus, 5-hour limit at 8%, balance cannot carry on', usage: read({ plan: plan('plus', 92, 40), balance: balance(0) }) },
  { label: 'Plus, 5-hour limit used up, nothing can pay', usage: read({ plan: plan('plus', 100, 40), balance: balance(0) }) },
  { label: 'Plus, 5-hour limit used up, balance paying', usage: read({ plan: plan('plus', 100, 40), balance: balance(18.6) }) },
  { label: 'Plus, weekly limit used up with the 5-hour limit nearly full, balance paying', usage: read({ plan: plan('plus', 4, 100), balance: balance(247.94) }) },
  { label: 'Plus, model outside the plan, balance paying', usage: read({ plan: plan('plus', 10, 10), balance: balance(18.6) }), model: 'opus', coveredByTier: 'pro' },
  { label: 'Free, two limits', usage: read({ plan: plan('free', 36, 15), freeTokens: { limit: 100, remaining: 64, resetsAt: SOON }, balance: null }) },
  { label: 'Free, one figure (auth before two limits)', usage: read({ plan: { tier: 'free', status: 'active', windows: [] }, freeTokens: { limit: 100, remaining: 12, resetsAt: SOON }, balance: balance(0) }) },
  { label: 'Pay as you go only, $3.20 left', usage: read({ plan: { tier: 'free', status: 'active', windows: [] }, freeTokens: { limit: 0, remaining: 0 }, balance: balance(3.2) }) },
  { label: 'Team member who may not read the wallet, model outside the plan', usage: read({ plan: plan('plus', 10, 10), balance: null, walletCanConsume: true }), model: 'opus', coveredByTier: 'pro' },
  { label: 'Free, model outside the plan, balance empty', usage: read({ plan: plan('free', 10, 10), balance: balance(0) }), model: 'opus', coveredByTier: 'pro' },
  { label: 'Team member who cannot add funds, model outside the plan, balance empty', usage: read({ isBillingOwner: false, billingAccess: { topUp: false, managePaymentMethods: false, manageAutoTopUp: false }, plan: plan('plus', 10, 10), balance: balance(0) }), model: 'opus', coveredByTier: 'pro' },
  { label: 'Plus, 5-hour limit used up, balance empty', usage: read({ plan: plan('plus', 100, 40), balance: balance(0) }), model: 'blaze', coveredByTier: 'plus' },
  { label: 'Compare, both models outside the plan, balance paying', usage: read({ plan: plan('free', 10, 10), balance: balance(18.6) }), models: [{ id: 'opus', coveredByTier: 'pro' }, { id: 'gpt-sol', coveredByTier: 'pro' }] },
  { label: 'Compare, one model on the allowance and one on an empty balance', usage: read({ plan: plan('free', 10, 10), balance: balance(0) }), models: [{ id: 'air', coveredByTier: 'free' }, { id: 'opus', coveredByTier: 'pro' }] },
  { label: 'No free allowance, balance empty', usage: read({ plan: { tier: 'free', status: 'active', windows: [] }, freeTokens: { limit: 0, remaining: 0 }, balance: balance(0) }) },
  { label: 'Free, model outside the plan, balance unknown', usage: read({ plan: plan('free', 10, 10), balance: null, walletCanConsume: null }), model: 'opus', coveredByTier: 'pro' },
  { label: 'No free allowance, balance unknown', usage: read({ plan: { tier: 'free', status: 'active', windows: [] }, freeTokens: { limit: 0, remaining: 0 }, balance: null, walletCanConsume: null }) },
  { label: 'Loading', usage: null },
];

const slug = (label) => `case-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')}`;

function Case({ label, usage, model = null, coveredByTier = null, models = null }) {
  const ctx = { usage, providerType: 'minds-cloud', model, coveredByTier, models };
  const gauge = deriveUsageGauge(usage, { model, coveredByTier, models });
  return (
    <HubUsageContext.Provider value={ctx}>
      <section id={slug(label)} style={{ marginBottom: 32 }}>
        <p style={{ font: '12px/1.4 var(--font-body, system-ui)', color: 'var(--ink-3)', margin: '0 0 8px' }}>{label}</p>
        <div style={{ display: 'flex', gap: 24, alignItems: 'flex-start' }}>
          {/* The collapsed rail's foot. */}
          <div className="app-sidebar" style={{ width: 60, padding: '10px 0', display: 'flex', justifyContent: 'center', background: 'var(--sidebar-bg, var(--surface))', border: '1px solid var(--line)', borderRadius: 14 }}>
            <UsageGaugeRail onManage={() => {}} />
          </div>
          {/* The wide sidebar's foot. */}
          <div className="app-sidebar" style={{ width: 268, padding: '8px 0', background: 'var(--sidebar-bg, var(--surface))', border: '1px solid var(--line)', borderRadius: 14 }}>
            <UsageGaugeBar onManage={() => {}} />
          </div>
          {/* The panel, open. */}
          {gauge?.state === 'ready' && (
            <div className="bg-surface rounded-[14px] shadow-sh-popup overflow-hidden font-body" style={{ width: 300 }}>
              <UsagePanel gauge={gauge} onManage={() => {}} />
            </div>
          )}
        </div>
      </section>
    </HubUsageContext.Provider>
  );
}

document.body.dataset.theme = new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light';
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <main style={{ padding: 32, display: 'flex', flexDirection: 'column' }}>
      {CASES.map((c) => <Case key={c.label} {...c} />)}
    </main>
  </StrictMode>,
);
