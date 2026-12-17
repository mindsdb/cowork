/*
 * The "Talk to your Mac" widget's entry (computer-widget.html), a renderer of
 * its own in a transparent window main opens over the screen
 * (src/main/computer-widget-window.ts). It shares the app's preload, so it
 * reaches main only through platform/host.ts.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../cowork/components/voice-call.css';
import { whenI18nReady } from '../lib/i18n';
import ComputerWidget from './ComputerWidget';

let theme: 'light' | 'dark' = 'dark';
try {
  const saved = window.localStorage.getItem('anton.theme');
  if (saved === 'light' || saved === 'dark') theme = saved;
} catch { /* storage refused: dark */ }
document.body.dataset.theme = theme;

void whenI18nReady().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ComputerWidget />
    </StrictMode>,
  );
});
