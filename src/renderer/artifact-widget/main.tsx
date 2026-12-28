/*
 * A floating widget's page (artifact-widget.html, ENG-5836 Phase 7): one widget artifact from the call,
 * in a frameless window main opens on the desktop (src/main/voice-widgets.ts). It mounts the same
 * live frame the chat's inline widget card uses (ArtifactInlinePreview: its sandboxed iframe, loader
 * and state), for the artifact main names in the page's `card` query. It shares the app's preload, so
 * it reaches main only through platform/host.ts.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../cowork/styles/globals.css';
import './artifact-widget.css';
import { whenI18nReady } from '../lib/i18n';
import { loadSkin } from '../lib/skins';
import { applyLook } from '../computer/look';
import ArtifactWidget, { cardFromSearch } from './ArtifactWidget';

applyLook(document.body, window.localStorage, loadSkin);
window.addEventListener('storage', (e) => {
  if (e.key === null || e.key === 'anton.theme' || e.key === 'anton.skin') applyLook(document.body, window.localStorage, loadSkin);
});

const card = cardFromSearch(window.location.search);
void whenI18nReady().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ArtifactWidget card={card} />
    </StrictMode>,
  );
});
