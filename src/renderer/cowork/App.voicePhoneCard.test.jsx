/*
 * The voice call's card on a phone (ENG-6038): in an open task it sits where it sits on Home, the same card pinned
 * under the top bar (voice-call.css, max-width 639.98px), never docked inline in the chat, where it pushed the
 * history down and left a gap above it.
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
import { startVoiceSession, fetchSessions, fetchSession, fetchSessionResult, fetchSettings, fetchRecommendedModels, fetchBrowseStatus, fetchVoiceStatus } from './api';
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
const TASK = { id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' };
const width = window.innerWidth;
let iframeLoading;

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  __resetDraftsForTests();
  // A phone.
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  startVoiceSession.mockImplementation(async () => ({ session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'answer-sdp' } }));
  fetchSessions.mockResolvedValue([TASK]);
  fetchSession.mockImplementation(async (id) => ({ id, messages: [], hasMoreMessages: false, messagesCursor: null }));
  fetchSessionResult.mockImplementation(async () => ({ status: 'ok', task: { ...TASK, hasMoreMessages: false, messagesCursor: null } }));
  fetchSettings.mockResolvedValue({ configReady: true });
  fetchRecommendedModels.mockResolvedValue(null);
  fetchBrowseStatus.mockResolvedValue({ enabled: true, available: true, status: 'none' });
  fetchVoiceStatus.mockResolvedValue({ available: true });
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
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  window.happyDOM.settings.disableIframePageLoading = iframeLoading;
});

// On a phone the call's button is the top bar's, not the composer's.
const callButton = () => screen.queryByRole('button', { name: 'Voice mode' });

/** Starts a call where the app is now; the call's card once it is live. */
async function startCall() {
  await waitFor(() => expect(callButton()).not.toBeNull());
  await act(async () => { callButton().click(); });
  await waitFor(() => expect(peer?.remote).toEqual({ type: 'answer', sdp: 'answer-sdp' }));
  act(() => { peer.channel.emit({ type: 'session.started' }); });
  return waitFor(() => {
    const card = document.querySelector('.voice-call');
    if (!card) throw new Error('no call card');
    return card;
  });
}

describe("the voice call's card on a phone (ENG-6038)", () => {
  it('in an open task is the card Home shows, pinned under the top bar, not docked in the chat', async () => {
    const user = userEvent.setup();
    // Home (a new task), the card the owner calls right.
    const home = render(<App />);
    const onHome = await startCall();
    const homeCard = { card: onHome.className, slot: onHome.parentElement.className };
    expect(onHome).not.toHaveClass('voice-call--docked');
    home.unmount();

    window.history.replaceState(null, '', '/');
    render(<App />);
    await user.click(await screen.findByText('Alpha task'));
    const inTask = await startCall();
    // The same card, placed as Home places it: fixed under the top bar (voice-call.css), taking no room in the chat.
    expect({ card: inTask.className, slot: inTask.parentElement.className }).toEqual(homeCard);
    expect(inTask.parentElement).not.toHaveClass('voice-call-slot--docked');
  });
});
