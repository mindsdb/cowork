// Test-only entry: the real Home, with the plan offer and the welcome notice,
// so Playwright can check what sits under the notice's close button (happy-dom
// has no layout). `?plan=free|plus|pro`, `?lang=en|de|…`, `?welcome=0`.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { whenI18nReady } from '../../src/renderer/lib/i18n';
import HomeView from '../../src/renderer/cowork/views/HomeView';
import { HubUsageContext } from '../../src/renderer/cowork/lib/hubUsageContext';
import { ToastProvider } from '../../src/renderer/cowork/components/ui/Toast';
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/styles/globals.css';

document.body.setAttribute('data-theme', 'light');

const tier = new URLSearchParams(location.search).get('plan') || 'free';
const usage = {
  reachable: true,
  isBillingOwner: true,
  autoTopUp: { enabled: false, status: 'ok' },
  plan: { tier, status: 'active', windows: [] },
  balance: null,
};
const noop = () => {};

// After the chosen language's catalog has loaded, so `?lang=de` renders German.
whenI18nReady().then(() => createRoot(document.getElementById('root')!).render(
  <ToastProvider>
    <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
      <main data-testid="main" style={{ height: '100vh', display: 'flex', flexDirection: 'column', minWidth: 0, position: 'relative' }}>
        <HomeView
          onSend={noop} activeTasks={[]} onSelectTask={noop} onClearActive={noop}
          project={{ name: 'general' }} projects={[{ name: 'general' }]} models={[]}
          onProjectChange={noop} onModelChange={noop}
          configReady serverOnline skipIntro
          onOpenGallery={noop}
        />
      </main>
    </HubUsageContext.Provider>
  </ToastProvider>,
));
