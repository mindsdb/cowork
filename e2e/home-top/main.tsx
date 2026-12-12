// Test-only entry: the real Home, with the plan offer and the welcome notice,
// so Playwright can check what sits under the notice's close button (happy-dom
// has no layout). `?plan=free|plus|pro`, `?lang=en|de|…`, `?welcome=0`.
import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PHONE_MAX } from '../../src/renderer/cowork/lib/breakpoints';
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

// As in App: the gallery is not offered on a phone, so Home gets no gallery
// button below PHONE_MAX.
function Home() {
  const [phone, setPhone] = useState(() => window.innerWidth < PHONE_MAX);
  useEffect(() => {
    const onResize = () => setPhone(window.innerWidth < PHONE_MAX);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return (
    <HomeView
      onSend={noop} activeTasks={[]} onSelectTask={noop} onClearActive={noop}
      project={{ name: 'general' }} projects={[{ name: 'general' }]} models={[]}
      onProjectChange={noop} onModelChange={noop}
      configReady serverOnline skipIntro
      onOpenGallery={phone ? null : noop}
    />
  );
}

// After the chosen language's catalog has loaded, so `?lang=de` renders German.
whenI18nReady().then(() => createRoot(document.getElementById('root')!).render(
  <ToastProvider>
    <HubUsageContext.Provider value={{ usage, providerType: 'minds-cloud' }}>
      <main data-testid="main" style={{ height: '100vh', display: 'flex', flexDirection: 'column', minWidth: 0, position: 'relative' }}>
        <Home />
      </main>
    </HubUsageContext.Provider>
  </ToastProvider>,
));
