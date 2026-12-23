/* Test-only entry: Code mode's terminal panel over its fixture API
   (`?codeFixture=normal`), so Playwright can measure what real xterm draws in
   it. `window.fixtureTerminal` keeps the sizes the panel sent. `?case=running`
   opens a shell that already printed, and by default the panel starts one. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../src/renderer/cowork/styles/globals.css';
import '../../src/renderer/styles.css';
import '../../src/renderer/cowork/styles/tailwind.css';
import '../../src/renderer/cowork/code/code.css';
import { codingApi, type TerminalChunk, type TerminalPage } from '../../src/renderer/cowork/code/api';
import { TaskTerminal } from '../../src/renderer/cowork/code/TaskTerminal';

export interface FixtureTerminal { starts: string[]; resizes: string[] }

const sent: FixtureTerminal = { starts: [], resizes: [] };
Object.assign(window, { fixtureTerminal: sent });

/* "café" ends its first chunk halfway through the é. */
const output = new TextEncoder().encode('caf\u00e9 \x1b[32mready\x1b[0m\r\n$ ');
const chunks: TerminalChunk[] = [output.slice(0, 4), output.slice(4)].map((bytes, index) => ({
  seq: index + 1, data_base64: btoa(String.fromCharCode(...bytes)), stream: 'stdout', cap_reached: false, timestamp: '2026-12-22T12:00:00Z',
}));
const running: TerminalPage = { process_id: 'fixture-terminal', status: 'running', items: chunks, first_seq: 1, next_seq: chunks.length };

if (new URLSearchParams(location.search).get('case') === 'running') codingApi.terminal = async () => running;
codingApi.startTerminal = async (_id, _terminalId, cols, rows) => {
  sent.starts.push(`${cols}x${rows}`);
  return running;
};
codingApi.resizeTerminal = async (_id, _terminalId, cols, rows) => {
  sent.resizes.push(`${cols}x${rows}`);
  return running;
};

createRoot(document.getElementById('root')!).render(
  <StrictMode><TaskTerminal sessionId="task-73c4" onClose={() => {}} /></StrictMode>,
);
