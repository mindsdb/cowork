// Test-only entry: the real sidebar, signed in, so Playwright can measure its
// footer (happy-dom has no layout). `?state=calm|update|low|balance` picks what
// the account row's slot shows, `&steps=1` opens the "Get to know Cowork"
// steps above it, and `&rail=1` collapses the sidebar.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/cowork/styles/globals.css';
import '../../src/renderer/cowork/styles/skin-8bit.css';
import '../../src/renderer/styles.css';
import '../../src/renderer/cowork/styles/tailwind.css';

const query = new URLSearchParams(location.search);
const state = query.get('state') ?? 'calm';

const segment = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const token = [segment({ alg: 'none' }), segment({
  sub: 'user-1', name: 'Alex Morgan', email: 'alex@example.com', exp: 4102444800,
  activate_organization: { id: 'org-1', name: 'personal_user-1' },
}), 'x'].join('.');
Object.assign(window, { antontron: { getPlatform: () => 'darwin', serverPort: 1, getAccessToken: async () => token } });
window.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
localStorage.clear();
if (!query.has('steps')) localStorage.setItem('anton.onboarding.dismissed', 'true');
document.body.dataset.theme = query.get('theme') === 'dark' ? 'dark' : 'light';

const resetsAt = new Date(Date.now() + 70 * 60_000).toISOString();
const read = (tier: string, percentUsed: number, usd: number) => ({
  reachable: true, isBillingOwner: true, autoTopUp: { enabled: false, status: 'ok' },
  plan: { tier, status: 'active', renewsAt: null, cancelAtPeriodEnd: false, windows: [{ window: '5h', percentUsed, resetsAt }] },
  balance: { usd, canConsume: usd > 0, alert: usd > 0 ? '' : 'depleted' },
});
const usage = state === 'low' ? read('free', 92, 0) : state === 'balance' ? read('plus', 100, 18.6) : read('free', 36, 0);
const update = { kind: 'ota-ready', tone: 'ready', title: 'Update ready', actionLabel: 'Restart now', action: 'reload', disabled: false, dismissible: false };
const tasks = Array.from({ length: 20 }, (_, i) => ({ id: `t${i}`, title: `Task ${i + 1}`, status: 'idle', updatedAt: Date.now() }));

// After the bridge stub above: host.ts reads it when it loads.
const [{ default: Sidebar }, { ToastProvider }, { AppHeaderProvider }, { HubUsageContext }, { navBrand }] = await Promise.all([
  import('../../src/renderer/cowork/components/Sidebar'),
  import('../../src/renderer/cowork/components/ui/Toast'),
  import('../../src/renderer/cowork/components/appHeader'),
  import('../../src/renderer/cowork/lib/hubUsageContext'),
  import('../../src/renderer/cowork/lib/sidebarBrand'),
]);

createRoot(document.getElementById('root')!).render(
  <ToastProvider>
    <AppHeaderProvider>
      <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' } as never}>
        <div style={{ height: '100vh', display: 'flex', ['--sidebar-w' as string]: '280px' }}>
          <Sidebar
            tasks={tasks} onNavigate={() => {}} onSelectTask={() => {}} onNewTask={() => {}} onStartChat={() => true}
            onOpenDisplaySettings={() => {}} brand={navBrand(null, null)} showWorkspaceSwitch serverOnline isSsoConnected
            activeRoute="home" collapsed={query.has('rail')} onToggleCollapsed={() => {}} lightsInset={18}
            updateBanner={state === 'update' || state === 'low' ? update : null}
          />
        </div>
      </HubUsageContext.Provider>
    </AppHeaderProvider>
  </ToastProvider>,
);
