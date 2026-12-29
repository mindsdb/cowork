import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import '../cowork/styles/globals.css';
import '../cowork/styles/skin-8bit.css';
import '../cowork/components/voice-call.css';
import { whenI18nReady } from '../lib/i18n';
import ComputerWidget from '../computer/ComputerWidget';

/* The "Talk to your Mac" widget in one state, over a desktop-like backdrop,
   its events pushed in by computer-widget-fixture.html's stand-in bridge.
   Open with `npm run dev:renderer` at /computer-widget-fixture.html?state=working;
   add &theme=dark, &skin=8bit. States: idle, listening, working, speaking,
   confirm, help, error, done, typing, dock (&hover=1: its list), dockin (a dot flying into the orb), boot (the ring booting), bootend (and ending), act (the action orb), actpreview. */

const call = (over = {}) => ({
  phase: 'live', micOn: true, handsFree: true, agentSpeaking: false, working: false, user: '', agent: '',
  userLevel: 0.4, agentLevel: 0, notice: '', task: null, agentName: 'Anton', detail: '', ...over,
});
const task = (over) => ({ status: 'running', action: '', target: '', note: '', ...over });

const STATES = {
  idle: [],
  listening: [{ kind: 'call', call: call() }],
  working: [{ kind: 'call', call: call({ working: true, task: task({ action: 'read', target: 'Terminal' }) }) }],
  speaking: [{ kind: 'call', call: call({ agentSpeaking: true, agentLevel: 0.6, agent: 'The form is filled in.' }) }],
  confirm: [
    { kind: 'call', call: call({ working: true, task: task({ status: 'waiting_confirm', note: 'Send the form?' }) }) },
    { kind: 'confirm', confirm: { id: 'c1', summary: 'Send the form?', detail: 'Contact us · Acme', countdownS: 20, at: null } },
  ],
  help: [{ kind: 'call', call: call({ task: task({ status: 'waiting_help', note: 'I can\'t find the email field in Chrome. Can you point me to it?' }) }) }],
  error: [{ kind: 'turn', event: { type: 'failed', message: 'Turn on Accessibility for this app in System Settings, then ask again.' } }],
  done: [{ kind: 'call', call: call({ task: task({ status: 'done', note: 'Filled the form in Chrome.' }) }) }],
  typing: [{ kind: 'type' }],
  // The dock (made-up widgets): the pip, and with &hover=1 the list unfurled; dockin: a dot flying into the orb.
  dock: [{ kind: 'dock', items: [
    { id: 1, title: 'ACME · 2-WEEK PERFORMANCE // COMPILING', status: 'compiling', steps: 4 },
    { id: 2, title: 'Weekly numbers · Dec 14–20', status: 'ready', steps: 0 },
    { id: 3, title: 'Y = SIN(X) // UPDATING', status: 'updating', steps: 2 },
    { id: 4, title: 'Zeta signups', status: 'failed', steps: 1 },
  ] }],
  // The ring booting as a call starts (frames at 0.3-1.8 s), and shrinking to a dot as it ends (&end=1).
  boot: [{ kind: 'call', call: call({ phase: 'starting' }) }],
  bootend: [{ kind: 'call', call: call() }, { kind: 'call', call: call({ phase: 'idle' }), after: 2200 }],
  // The action orb (made-up targets): out to a click, on to a field to type in, done, home; and Anton's preview.
  act: [
    { kind: 'aim', stage: 'click', label: 'Bold', ms: 550, x: 180, y: 140 },
    { kind: 'aim', stage: 'type', label: '', ms: 300, x: 330, y: 210, after: 1200 },
    { kind: 'aim_end', how: 'done', after: 2200 },
  ],
  actpreview: [{ kind: 'preview', x: 220, y: 130, label: 'Weekly numbers' }],
  dockin: [{ kind: 'dock', items: [{ id: 2, title: 'Weekly numbers · Dec 14–20', status: 'ready', steps: 0 }] }, { kind: 'dock_in', id: 2, x: 260, y: 180 }],
};

const params = new URLSearchParams(window.location.search);
document.body.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
if (params.get('skin') === '8bit') document.body.dataset.skin = '8bit';
// A desktop behind the transparent widget window.
document.getElementById('backdrop').style.background = params.get('theme') === 'dark'
  ? 'linear-gradient(135deg, #1d2633, #3a2f4a)' : 'linear-gradient(135deg, #c9d8e8, #e9dccd)';

void whenI18nReady().then(() => {
  createRoot(document.getElementById('root')).render(<StrictMode><ComputerWidget /></StrictMode>);
  const events = STATES[params.get('state') || 'idle'] || [];
  // After the widget subscribed; an event with `after` comes that much later.
  events.forEach(({ after = 0, ...e }) => setTimeout(() => window.__widgetEmit(e), 50 + after));
  // The pointer over the orb: the dock's list unfurls.
  if (params.get('hover') === '1') setTimeout(() => document.querySelector('.cw-orb')?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })), 150);
});
