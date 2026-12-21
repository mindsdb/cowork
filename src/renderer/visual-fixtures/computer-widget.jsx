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
   confirm, help, error, done, typing. */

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
  // After the widget subscribed.
  setTimeout(() => events.forEach((e) => window.__widgetEmit(e)), 50);
});
