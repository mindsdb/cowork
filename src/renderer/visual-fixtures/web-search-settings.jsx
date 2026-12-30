import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../cowork/styles/skin-8bit.css';
import '../styles.css';
import '../cowork/styles/tailwind.css';
import WebSearchSettingsGroup from '../cowork/views/settings/WebSearchSettingsGroup';

/* Settings > Agent > Web search (ENG-6076), every state on one page: on
   MindsHub with MindsHub's search (included, no key), None, Exa-compatible at
   a custom URL with a saved key, and Brave with a key the provider refuses.
   Test answers here as cowork-server's /settings/test-web-search would: the
   MindsHub and Exa cases pass, the Brave case fails. Open with
   `npm run dev:renderer` at /web-search-settings-fixture.html; add
   ?theme=dark for the dark pass. */

const originalFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.includes('/settings/test-web-search')) {
    const body = JSON.parse(init?.body || '{}');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const answer = body.provider === 'brave'
      ? { ok: false, error: 'The search provider refused the API key.', ms: 182 }
      : { ok: true, error: null, ms: 241 };
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }
  return originalFetch(input, init);
};

const theme = new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light';
document.body.dataset.theme = theme;
document.body.dataset.skin = 'normal';
document.body.style.background = 'var(--bg)';
document.documentElement.style.overflow = 'auto';
document.body.style.overflow = 'auto';
document.body.style.height = 'auto';

const CASES = [
  { id: 'mindshub', label: 'On MindsHub: MindsHub (Exa) selected, included, no key.', settings: { planningProvider: 'minds-cloud', webSearchProvider: 'mindshub' }, minds: true },
  { id: 'none', label: 'None selected: no early search, the model keeps its own.', settings: { planningProvider: 'anthropic', webSearchProvider: 'none' }, minds: false },
  { id: 'exa-compatible', label: 'Exa-compatible endpoint at a custom URL, key saved.', settings: { planningProvider: 'openai-compatible', webSearchProvider: 'exa', webSearchBaseUrl: 'https://search.internal.example.com', webSearchApiKey: '***' }, minds: false },
  { id: 'brave', label: 'Brave, with a key the provider refuses.', settings: { planningProvider: 'openai-compatible', webSearchProvider: 'brave', webSearchApiKey: 'BSA-wrong-key' }, minds: false },
];

function Case({ id, label, settings: initial, minds }) {
  const [settings, setSettings] = useState(initial);
  const setSetting = (key, value) => setSettings((prev) => ({ ...prev, [key]: value }));
  return (
    <section id={`case-${id}`} style={{ marginBottom: 20 }}>
      <p style={{ font: '12px/1.4 var(--font-body, system-ui)', color: 'var(--ink-4)', margin: '0 0 6px' }}>{label}</p>
      <WebSearchSettingsGroup settings={settings} setSetting={setSetting} agentLabel="Anton" mindsConnected={minds} />
    </section>
  );
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <main style={{ padding: 32, maxWidth: 760 }}>
      {CASES.map((c) => <Case key={c.id} {...c} />)}
    </main>
  </StrictMode>,
);
