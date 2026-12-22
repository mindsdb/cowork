import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import { whenI18nReady } from '../lib/i18n';
import ArtifactWidget from '../artifact-widget/ArtifactWidget';

/* A floating widget's window (ENG-5836): its header (drag bar, title, Ask about this, Open in Cowork, close) over
   the frame. Open with `npm run dev:renderer` at /artifact-widget-fixture.html; add &theme=dark. The header's asks
   land in window.__widgetAsks (artifact-widget-fixture.html's stand-in bridge). */

const params = new URLSearchParams(window.location.search);
if (params.get('theme') === 'dark') document.documentElement.classList.add('dark');
const card = { title: params.get('title') || 'Weekly numbers', artifact: { path: '/fixture/weekly.html' } };

void whenI18nReady().then(() => {
  createRoot(document.getElementById('root')).render(
    <StrictMode>
      <div style={{ width: 480, height: 360, border: '1px solid var(--border)' }}>
        <ArtifactWidget card={card} />
      </div>
    </StrictMode>,
  );
});
