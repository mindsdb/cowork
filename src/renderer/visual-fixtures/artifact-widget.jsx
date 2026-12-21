import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../artifact-widget/artifact-widget.css';
import { whenI18nReady } from '../lib/i18n';
import { WidgetChrome } from '../artifact-widget/ArtifactWidget';

/* A floating widget's window (ENG-5836): the HUD panel (corner brackets, the header strip with its status dot, small
   caps title and icon buttons, the ask row) around a stand-in widget, over a desktop-like backdrop. Open with
   `npm run dev:renderer` at /artifact-widget-fixture.html; add ?theme=light, &ask=1 (the ask row open),
   &title=… (a long one truncates). The header's asks land in window.__widgetAsks (the fixture's stand-in bridge). */

const params = new URLSearchParams(window.location.search);
document.body.dataset.theme = params.get('theme') === 'light' ? 'light' : 'dark';
const title = params.get('title') || 'Weekly numbers · Dec 14–20';

// Made-up numbers, drawn the way a widget artifact would: wins in green, concerns in red.
const ROWS = [['Web activity', 28], ['Usage per user', 22], ['Payments', 25], ['Reported amount', -34], ['Paid units', -23], ['Free-tier cost', -41]];
function Sample() {
  return (
    <div style={{ padding: '12px 16px 16px', display: 'grid', gap: 8, fontSize: 12 }}>
      {ROWS.map(([name, pct]) => (
        <div key={name} style={{ display: 'grid', gridTemplateColumns: '120px 1fr 44px', alignItems: 'center', gap: 8 }}>
          <span style={{ color: 'var(--aw-ink-2)' }}>{name}</span>
          <span style={{ height: 8, borderRadius: 2, background: 'var(--aw-hair)', position: 'relative' }}>
            <span style={{ position: 'absolute', inset: 0, width: `${Math.abs(pct) * 2}%`, borderRadius: 2, background: pct > 0 ? '#3ecf8e' : '#f05d5e' }} />
          </span>
          <span style={{ textAlign: 'right', fontFamily: 'var(--font-mono)', color: pct > 0 ? '#3ecf8e' : '#f05d5e' }}>{pct > 0 ? '+' : ''}{pct}%</span>
        </div>
      ))}
    </div>
  );
}

void whenI18nReady().then(() => {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <div style={{ position: 'fixed', inset: 0, background: 'linear-gradient(135deg, #1d2b4a 0%, #4b2a52 50%, #233f3c 100%)' }} />
      <div style={{ position: 'absolute', left: 40, top: 40, width: 420, height: 300 }}>
        <WidgetChrome title={title}><Sample /></WidgetChrome>
      </div>
    </StrictMode>,
  );
  if (params.get('ask') === '1') setTimeout(() => document.querySelector('[aria-label="Ask about this"]')?.click(), 50);
});
