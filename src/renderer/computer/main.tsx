/*
 * The "Talk to your Mac" widget's entry (computer-widget.html), a renderer of
 * its own in a transparent window main opens over the screen
 * (src/main/computer-widget-window.ts). It shares the app's preload, so it
 * reaches main only through platform/host.ts.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// The app's theme tokens (--accent and friends) and skins, so the listening
// wave and rings take the person's accent: MindsHub blue unless their theme or
// skin sets another. The widget's own sheet comes after and keeps its page
// transparent.
import '../cowork/styles/globals.css';
import '../cowork/styles/skin-8bit.css';
import '../cowork/components/voice-call.css';
import { whenI18nReady } from '../lib/i18n';
import { loadSkin } from '../lib/skins';
import ComputerWidget from './ComputerWidget';
import { applyLook } from './look';

applyLook(document.body, window.localStorage, loadSkin);
// The app's window saves a new theme or skin to the same storage: follow it.
window.addEventListener('storage', (e) => {
  if (e.key === null || e.key === 'anton.theme' || e.key === 'anton.skin') applyLook(document.body, window.localStorage, loadSkin);
});

void whenI18nReady().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ComputerWidget />
    </StrictMode>,
  );
});
