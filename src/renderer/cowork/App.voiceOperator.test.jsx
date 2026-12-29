/*
 * The voice call's in-app actions through App (ENG-6038): on the web, and on a desktop with Computer control off,
 * which runs the call exactly as the web does (the owner's rule). A request the call hands over goes to the
 * operator (POST /voice/operate) with the same body in both, and the app's own actions run. The operator's round
 * used to read a computer task state the step loop no longer keeps, so every hand-over failed before reaching the
 * server and the call said it couldn't do it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('./api');
vi.mock('../platform/host');
vi.mock('./code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({ available: false, enabled: false, state: 'disabled', setEnabled: () => {} }),
}));
vi.mock('./code/CodeView', () => ({ default: () => null }));
vi.mock('./code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));

import App from './App';
import { host } from '../platform/host';
import { startVoiceSession, streamNewSession, streamMessage, fetchSessions, fetchSession, fetchSessionResult, fetchSettings, fetchRecommendedModels, fetchBrowseStatus, fetchVoiceStatus, voiceOperate } from './api';
import { __resetDraftsForTests } from './lib/draftStore';

// WebRTC stood in for, as in App.voiceButton.test.jsx.
class FakeChannel {
  constructor() { this.readyState = 'open'; this.sent = []; this.listeners = {}; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 'closed'; }
  emit(event) { (this.listeners.message || []).forEach((fn) => fn({ data: JSON.stringify(event) })); }
}
let peer = null;
class FakePeer {
  constructor() { peer = this; this.iceGatheringState = 'complete'; this.remote = null; }
  addEventListener() {}
  removeEventListener() {}
  addTrack() {}
  addTransceiver() { return { sender: { replaceTrack: async () => {} } }; }
  createDataChannel() { this.channel = new FakeChannel(); return this.channel; }
  async createOffer() { return { type: 'offer', sdp: 'offer-sdp' }; }
  async setLocalDescription(d) { this.localDescription = d; }
  async setRemoteDescription(d) { this.remote = d; }
  close() {}
}
const track = { enabled: true, stop: vi.fn() };
const TASKS = [
  { id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' },
  { id: 'conv-b', title: 'Beta budget', messages: [], status: 'idle', projectName: 'general' },
];
// The host calls that tell a desktop from the web; restored after each test.
const HOST_CALLS = ['computerCapabilities', 'computerHostHere', 'computerScreenReady', 'voiceRuntimeHere'];
const real = Object.fromEntries(HOST_CALLS.map((k) => [k, host[k]]));
let iframeLoading;

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  __resetDraftsForTests();
  startVoiceSession.mockImplementation(async () => ({ session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'answer-sdp' } }));
  fetchSessions.mockResolvedValue(TASKS);
  fetchSession.mockImplementation(async (id) => ({ id, messages: [], hasMoreMessages: false, messagesCursor: null }));
  fetchSessionResult.mockImplementation(async (id) => ({ status: 'ok', task: { ...TASKS.find((t) => t.id === id), hasMoreMessages: false, messagesCursor: null } }));
  fetchSettings.mockResolvedValue({ configReady: true });
  fetchRecommendedModels.mockResolvedValue(null);
  fetchBrowseStatus.mockResolvedValue({ enabled: true, available: true, status: 'none' });
  fetchVoiceStatus.mockResolvedValue({ available: true });
  voiceOperate.mockReset();
  streamNewSession.mockReset().mockImplementation((...args) => ({ kind: 'new', text: args[0], opts: args[args.length - 1], abort: vi.fn() }));
  streamMessage.mockReset().mockImplementation((...args) => ({ kind: 'reply', opts: args[args.length - 1], abort: vi.fn() }));
  peer = null;
  globalThis.RTCPeerConnection = FakePeer;
  globalThis.MediaStream = class {};
  Object.defineProperty(globalThis.navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getAudioTracks: () => [track], getTracks: () => [track] })) },
  });
  vi.spyOn(globalThis.HTMLMediaElement.prototype, 'play').mockResolvedValue();
  iframeLoading = window.happyDOM.settings.disableIframePageLoading;
  window.happyDOM.settings.disableIframePageLoading = true;
});

afterEach(() => {
  Object.assign(host, real);
  window.happyDOM.settings.disableIframePageLoading = iframeLoading;
});

const callButton = () => document.querySelector('.voice-send-btn');

/* A desktop with Computer control off, as host.ts answers there (host.test.ts): a computer host, with no desktop
   action offered, no screen to work on and no runtime. */
function desktopWithComputerControlOff() {
  Object.assign(host, {
    computerHostHere: () => true, computerCapabilities: () => [], computerScreenReady: () => false, voiceRuntimeHere: () => false,
  });
}

/** One call: `said` handed over, the operator answering `call` then `words`. What the call sent and the server got. */
async function handOver(said, call, words, { home = false } = {}) {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  __resetDraftsForTests();
  voiceOperate
    .mockResolvedValueOnce({ content: '', tool_calls: [{ id: 'c1', ...call }] })
    .mockResolvedValueOnce({ content: words, tool_calls: [] });
  const user = userEvent.setup();
  const view = render(<App />);
  await user.click(await screen.findByText('Alpha task'));
  if (home) await user.click(screen.getAllByRole('button', { name: /new task/i })[0]);
  await waitFor(() => expect(callButton()).not.toBeNull());
  await act(async () => { callButton().click(); });
  await waitFor(() => expect(peer?.remote).toEqual({ type: 'answer', sdp: 'answer-sdp' }));
  act(() => {
    peer.channel.emit({ type: 'session.started' });
    peer.channel.emit({ type: 'session.input_transcript.delta', delta: said });
    peer.channel.emit({ type: 'session.delegation.created', delegation: { id: 'item_1', target: 'client' } });
  });
  const answered = (e) => e.delegation_id === 'item_1' && e.type === 'session.commentary.append';
  await waitFor(() => expect(peer.channel.sent.some(answered)).toBe(true), { timeout: 10000 });
  const sent = { answer: peer.channel.sent.find(answered), operate: voiceOperate.mock.calls.map((c) => [...c]), instructions: peer.channel.sent.filter((e) => !e.delegation_id).map((e) => e.content) };
  view.unmount();
  return sent;
}

/* Each test renders App and waits up to 10 s for the call's answer (handOver); a CI runner can take past
   vitest's default 5 s for one, so each test gets this. */
const TEST_LIMIT = 20000;

const ACTIONS = [
  ['open a task', 'Open the beta task.', { name: 'open_task', arguments: { task_id: 'conv-b' } }, 'The Beta budget task is open.'],
  ['start a new task', 'Start a new task to plan the offsite.', { name: 'ask_anton', arguments: { request: 'Plan the offsite.', task_id: 'new' } }, 'Anton is on it in a new task.'],
  ['create a project', 'Make a project called Harbor.', { name: 'create_project', arguments: { name: 'Harbor' } }, 'Created the Harbor project.'],
  ['open a project', 'Open the general project.', { name: 'open_project', arguments: { project: 'general' } }, 'The general project is open.'],
];

describe("the voice call's in-app actions through App, with no computer to operate (ENG-6038)", () => {
  it.each(ACTIONS)('%s works on the web and on a desktop with Computer control off, the same way', async (_what, said, call, words) => {
    const web = await handOver(said, call, words);
    voiceOperate.mockReset();
    desktopWithComputerControlOff();
    const desktop = await handOver(said, call, words);

    for (const run of [web, desktop]) {
      expect(run.operate).toHaveLength(2);
      expect(run.answer.content).toContain(words);
      expect(run.answer.content).not.toMatch(/couldn't finish/);
      // The action ran: the second round read its result, never a failure.
      const result = run.operate[1][0].at(-1);
      expect(result).toMatchObject({ role: 'tool', tool_call_id: 'c1' });
      expect(String(result.content)).not.toMatch(/failed|There is no|only works in the desktop app/i);
    }
    // The same path: what the operator was sent (history, screen, widgets, no computer context) and what the call's
    // model was told, round for round.
    expect(desktop.operate).toEqual(web.operate);
    expect(web.operate.every((args) => args.length <= 3)).toBe(true);
    expect(desktop.instructions).toEqual(web.instructions);
  }, TEST_LIMIT);
});

/* Which task a request goes to (ENG-6038): with a task open on screen, a follow-up goes on in it even when the
   operator says "new"; a new task only when they ask for one (separate) or from Home. The same on the web and on a
   desktop with Computer control off. */
describe("the voice call's ask_anton: the task open on screen first (ENG-6038)", () => {
  const WHERE = [['on the web', () => {}], ['on a desktop with Computer control off', desktopWithComputerControlOff]];
  const ROWS = [
    ['"make it shorter" in a task goes on in it', 'Make it shorter.', { task_id: 'new' }, {}, 'reply'],
    ['"add a chart" in a task goes on in it, named by id', 'Add a chart.', { task_id: 'conv-a' }, {}, 'reply'],
    ['"start a new task to …" in a task starts one', 'Start a new task to plan the offsite.', { task_id: 'new', separate: true }, {}, 'new'],
    ['a request on Home starts a new task', 'Plan the offsite.', { task_id: 'new' }, { home: true }, 'new'],
  ];
  it.each(WHERE.flatMap(([where, setUp]) => ROWS.map((row) => [`${where}: ${row[0]}`, setUp, ...row.slice(1)])))('%s', async (_name, setUp, said, args, opts, sent) => {
    setUp();
    const run = await handOver(said, { name: 'ask_anton', arguments: { request: said, ...args } }, 'On it.', opts);
    const result = String(run.operate[1][0].at(-1).content);
    // Where the request was sent: a new task's stream, or a reply in the open one (a new task's starts a moment later).
    const where = () => ({
      newTask: streamNewSession.mock.calls.some((c) => c[0] === said),
      inTask: streamMessage.mock.calls.some((c) => JSON.stringify(c).includes(said)),
    });
    if (sent === 'reply') {
      await waitFor(() => expect(where()).toEqual({ newTask: false, inTask: true }));
      // Said as it was: it went on in the open task.
      expect(result).toContain('in "Alpha task"');
    } else {
      await waitFor(() => expect(where()).toEqual({ newTask: true, inTask: false }));
      expect(result).not.toContain('in "Alpha task"');
    }
  }, TEST_LIMIT);
});

