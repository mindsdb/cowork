/*
 * The voice call's round button through App, as GET /voice/status answers:
 * hidden where live voice isn't served (never a disabled button), and shown
 * once a read that failed is asked again and answers yes (ENG-4138).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  fetchSessions: vi.fn(),
  fetchSessionResult: vi.fn(),
  fetchBrowseStatus: vi.fn(),
  provisionBrowser: vi.fn(),
  embedBrowser: vi.fn(),
  openBrowserAt: vi.fn(),
  fetchVoiceStatus: vi.fn(),
}));

const streams = [];

vi.mock('./api');

vi.mock('../platform/host');

vi.mock('./code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({ available: false, enabled: false, state: 'disabled', setEnabled: () => {} }),
}));
vi.mock('./code/CodeView', () => ({ default: () => null }));
vi.mock('./code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));

import App from './App';
import { fetchHealth, startVoiceSession, fetchSessions, fetchSession, fetchSessionResult, fetchSettings, fetchRecommendedModels, fetchBrowseStatus, provisionBrowser, embedBrowser, openBrowserAt, fetchVoiceStatus, streamNewSession, streamMessage } from './api';
import { noteZdrRefusal, setVoiceZdrOff } from './lib/voice/zdrVoice';
import { __resetDraftsForTests } from './lib/draftStore';

startVoiceSession.mockImplementation(async () => ({ session: { id: 'live_1' }, transport: { type: 'webrtc', sdp: 'answer-sdp' } }));
fetchSessions.mockImplementation((...args) => spies.fetchSessions(...args));
fetchSession.mockImplementation(async (id) => ({ id, messages: [], hasMoreMessages: false, messagesCursor: null }));
fetchSessionResult.mockImplementation((...args) => spies.fetchSessionResult(...args));
// The browser is off until turned on (Beta): these tests turn it on.
fetchSettings.mockImplementation(async () => ({ configReady: true, browserEnabled: true }));
fetchRecommendedModels.mockImplementation(async () => null);
fetchBrowseStatus.mockImplementation((...args) => spies.fetchBrowseStatus(...args));
provisionBrowser.mockImplementation((...args) => spies.provisionBrowser(...args));
embedBrowser.mockImplementation((...args) => spies.embedBrowser(...args));
openBrowserAt.mockImplementation((...args) => spies.openBrowserAt(...args));
fetchVoiceStatus.mockImplementation((...args) => spies.fetchVoiceStatus(...args));
streamNewSession.mockImplementation((...args) => {
  const handle = { kind: 'new', text: args[0], opts: args[args.length - 1], abort: vi.fn() };
  streams.push(handle);
  return handle;
});
streamMessage.mockImplementation((...args) => {
  const handle = { kind: 'reply', opts: args[args.length - 1], abort: vi.fn() };
  streams.push(handle);
  return handle;
});

const AVAILABLE = { enabled: true, available: true, status: 'none' };

// WebRTC stood in for, as in lib/voice/useVoiceCall.test.jsx.
class FakeChannel {
  constructor() { this.readyState = 'open'; this.sent = []; this.listeners = {}; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 'closed'; }
  emit(event) { (this.listeners.message || []).forEach((fn) => fn({ data: JSON.stringify(event) })); }
}
let peer = null;
class FakePeer {
  constructor() { peer = this; this.iceGatheringState = 'complete'; this.remote = null; this.closed = false; }
  addEventListener() {}
  removeEventListener() {}
  addTrack() {}
  addTransceiver() { return { sender: { replaceTrack: async () => {} } }; }
  createDataChannel() { this.channel = new FakeChannel(); return this.channel; }
  async createOffer() { return { type: 'offer', sdp: 'offer-sdp' }; }
  async setLocalDescription(d) { this.localDescription = d; }
  async setRemoteDescription(d) { this.remote = d; }
  close() { this.closed = true; }
}
const track = { enabled: true, stop: vi.fn() };

const width = window.innerWidth;
let iframeLoading;

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  __resetDraftsForTests();
  streams.length = 0;
  spies.fetchSessions.mockReset().mockResolvedValue([]);
  spies.fetchSessionResult.mockReset();
  spies.fetchBrowseStatus.mockReset();
  spies.provisionBrowser.mockReset().mockResolvedValue({ status: 'starting' });
  spies.openBrowserAt.mockReset().mockResolvedValue({ session_id: 't-abc' });
  spies.embedBrowser.mockReset().mockResolvedValue({
    session_id: 't-abc',
    view_url: `${window.location.origin}/browser/sessions/t-abc/view?et=tok`,
    ticket_expires_at: 1_900_000_000,
    lease_expires_at: 1_900_000_780,
  });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });
  peer = null;
  track.stop.mockClear();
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
  setVoiceZdrOff(false);
  fetchSettings.mockResolvedValue({ configReady: true, browserEnabled: true });
  fetchHealth.mockResolvedValue({ status: 'ok', config_ready: true });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  window.happyDOM.settings.disableIframePageLoading = iframeLoading;
});

function savedTask(id, messages) {
  return { id, title: `Task ${id}`, status: 'idle', projectName: 'general', hasMoreMessages: false, messagesCursor: null, messages };
}

/* Opens a task, so App has seen the backend online, then goes Home, where
   HomeView mounts straight at its composer. */
async function openHomeComposer(user) {
  spies.fetchSessions.mockResolvedValue([{ id: 'conv-a', title: 'Alpha task', messages: [], status: 'idle', projectName: 'general' }]);
  spies.fetchSessionResult.mockResolvedValue({ status: 'ok', task: savedTask('conv-a', []) });
  render(<App />);
  await user.click(await screen.findByText('Alpha task'));
  await user.click(screen.getByRole('button', { name: /new task/i }));
  return waitFor(() => {
    const ta = document.querySelector('textarea');
    if (!ta) throw new Error('composer not mounted');
    return ta;
  });
}

// In Send's place while the box is empty (ENG-5106).
const callButton = () => document.querySelector('.voice-send-btn');

describe("the voice call's button through App", () => {
  afterEach(() => { vi.useRealTimers(); });

  it('shows no button, not a disabled one, where live voice is not served', async () => {
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    spies.fetchVoiceStatus.mockReset().mockResolvedValue({ available: false });
    await openHomeComposer(userEvent.setup());
    await waitFor(() => expect(spies.fetchVoiceStatus).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(callButton()).toBeNull();
    // Send keeps its place.
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/available here yet/)).toBeNull();
  });

  it('asks again after a failed read, and shows the button once it says yes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    let served = false;
    spies.fetchVoiceStatus.mockReset()
      .mockImplementation(async () => (served ? { available: true } : { available: false, failed: true }));
    await openHomeComposer(userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await waitFor(() => expect(spies.fetchVoiceStatus).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(callButton()).toBeNull();
    const asked = spies.fetchVoiceStatus.mock.calls.length;
    served = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(spies.fetchVoiceStatus.mock.calls.length).toBeGreaterThan(asked);
    await waitFor(() => expect(callButton()).not.toBeNull());
    expect(callButton()).not.toHaveAttribute('aria-disabled');
  });

  // ENG-5836: the PR build's launch showed no button until a reload; the server's first answer was a passing no
  // and the window, launched in the background, never got the focus that asks again.
  it('a no at launch is asked again on its own, and the button shows once it says yes, with no focus and no reload', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    let served = false;
    spies.fetchVoiceStatus.mockReset().mockImplementation(async () => ({ available: served }));
    await openHomeComposer(userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await waitFor(() => expect(spies.fetchVoiceStatus).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(callButton()).toBeNull();
    served = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    await waitFor(() => expect(callButton()).not.toBeNull());
  });

  it('asks again on coming back to the window while there is no button, at most once per gap', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    let served = false;
    spies.fetchVoiceStatus.mockReset().mockImplementation(async () => ({ available: served }));
    await openHomeComposer(userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await waitFor(() => expect(spies.fetchVoiceStatus).toHaveBeenCalled());
    await act(async () => { await Promise.resolve(); });
    expect(callButton()).toBeNull();
    // A no is asked again a few times (a passing one at launch), then no timer asks again.
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    let asked = spies.fetchVoiceStatus.mock.calls.length;
    expect(asked).toBeGreaterThan(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(spies.fetchVoiceStatus.mock.calls.length).toBe(asked);
    // Coming back to the window does, once per burst.
    act(() => { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('focus')); });
    expect(spies.fetchVoiceStatus.mock.calls.length).toBe(asked + 1);
    served = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
    act(() => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(callButton()).not.toBeNull());
    // With the button shown, focus asks nothing.
    asked = spies.fetchVoiceStatus.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(spies.fetchVoiceStatus.mock.calls.length).toBe(asked);
  });

  /* ENG-5106: as ChatGPT's, the call sits in Send's place while nothing is
     written, and Send comes back as soon as something is. */
  it("swaps the call for Send once something is typed, and back once it's cleared", async () => {
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    spies.fetchVoiceStatus.mockReset().mockResolvedValue({ available: true });
    const user = userEvent.setup();
    const composer = await openHomeComposer(user);
    await waitFor(() => expect(callButton()).not.toBeNull());
    expect(callButton()).not.toHaveAttribute('aria-hidden');
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();

    await user.type(composer, 'Draft the agenda');
    expect(callButton()).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();

    await user.clear(composer);
    expect(callButton()).not.toHaveAttribute('aria-hidden');
  });

  /* ENG-5272: a ZDR refusal hides the button though /voice/status, read before, still says yes,
     and keeps it hidden through the refetch's stale "off" (the server caches ZDR up to 60 s).
     The read 65 s later, past that cache, brings it back once it says off. */
  it('hides the button on a ZDR refusal until a read past the server cache says ZDR is off', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    spies.fetchVoiceStatus.mockReset().mockResolvedValue({ available: true });
    fetchRecommendedModels.mockReset().mockResolvedValue({ routing: { mode: 'jev', zdr: false, zdrState: 'off' } });
    await openHomeComposer(userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await waitFor(() => expect(callButton()).not.toBeNull());

    await act(async () => { noteZdrRefusal({ code: 'zdr_restricted', message: 'Not under zero data retention.' }); });
    await waitFor(() => expect(fetchRecommendedModels).toHaveBeenCalledWith(expect.objectContaining({ refresh: true })));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(callButton()).toBeNull();

    const reads = fetchRecommendedModels.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000); });
    expect(fetchRecommendedModels.mock.calls.length).toBeGreaterThan(reads);
    await waitFor(() => expect(callButton()).not.toBeNull());
  });

  it('ends a live call once settings report ZDR on, with a line saying why', async () => {
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    spies.fetchVoiceStatus.mockReset().mockResolvedValue({ available: true });
    fetchSettings.mockResolvedValue({ configReady: true, browserEnabled: true, recommendedModels: { 'minds-cloud': ['opus-5-5', 'gpt-5.6-luna'] } });
    fetchRecommendedModels.mockReset().mockResolvedValue(null);
    const user = userEvent.setup();
    await openHomeComposer(user);
    await waitFor(() => expect(callButton()).not.toBeNull());

    await act(async () => { callButton().click(); });
    await waitFor(() => expect(peer?.remote).toEqual({ type: 'answer', sdp: 'answer-sdp' }));
    act(() => peer.channel.emit({ type: 'session.started' }));
    expect(track.stop).not.toHaveBeenCalled();

    fetchRecommendedModels.mockResolvedValue({ routing: { mode: 'off', zdr: true, zdrState: 'on' } });
    await user.click(screen.getByRole('combobox', { name: 'Choose model' }));
    await waitFor(() => expect(screen.getByText('The call ended because zero data retention is on.')).toBeInTheDocument());
    expect(track.stop).toHaveBeenCalled();
    expect(peer.channel.sent).toContainEqual({ type: 'session.close' });
  });

  // A recommended-models answer with a model list, so the empty-list retry doesn't add reads.
  const withModels = (routing) => ({ recommendedModels: { 'minds-cloud': ['opus-5-5'] }, routing });
  const OFF_READ = withModels({ mode: 'jev', zdr: false, zdrState: 'off' });

  it('brings voice back when the 65 s read fails and the retry 30 s later says ZDR is off', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    spies.fetchVoiceStatus.mockReset().mockResolvedValue({ available: true });
    fetchRecommendedModels.mockReset().mockResolvedValue(OFF_READ);
    await openHomeComposer(userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await waitFor(() => expect(callButton()).not.toBeNull());

    await act(async () => { noteZdrRefusal({ code: 'zdr_restricted' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(callButton()).toBeNull();
    const before = fetchRecommendedModels.mock.calls.length;

    fetchRecommendedModels.mockResolvedValueOnce(null);
    await act(async () => { await vi.advanceTimersByTimeAsync(65_000); });
    expect(fetchRecommendedModels.mock.calls.length).toBe(before + 1);
    expect(fetchRecommendedModels).toHaveBeenLastCalledWith({ refresh: true, scope: 'minds' });
    expect(callButton()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(fetchRecommendedModels.mock.calls.length).toBe(before + 2);
    await waitFor(() => expect(callButton()).not.toBeNull());
  });

  it("an older refusal's failed re-check doesn't cancel a newer refusal's", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    spies.fetchVoiceStatus.mockReset().mockResolvedValue({ available: true });
    fetchRecommendedModels.mockReset().mockResolvedValue(OFF_READ);
    await openHomeComposer(userEvent.setup({ advanceTimers: vi.advanceTimersByTime }));
    await waitFor(() => expect(callButton()).not.toBeNull());

    await act(async () => { noteZdrRefusal({ code: 'zdr_restricted' }); });
    // The first refusal's 65 s re-check is still out when a second refusal comes.
    let failFirst;
    fetchRecommendedModels.mockImplementationOnce(() => new Promise((resolve) => { failFirst = () => resolve(null); }));
    await act(async () => { await vi.advanceTimersByTimeAsync(65_500); });
    expect(failFirst).toBeTypeOf('function');
    await act(async () => { noteZdrRefusal({ code: 'zdr_restricted' }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    const before = fetchRecommendedModels.mock.calls.length;

    await act(async () => { failFirst(); await vi.advanceTimersByTimeAsync(55_000); });
    // No retry from the stale one (it would have come 30 s after it failed).
    expect(fetchRecommendedModels.mock.calls.length).toBe(before);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    // The second refusal's own re-check, 65 s after it.
    expect(fetchRecommendedModels.mock.calls.length).toBe(before + 1);
    await waitFor(() => expect(callButton()).not.toBeNull());
  });

  it('brings voice back when the app data refresh says ZDR is off after a read confirmed it on', async () => {
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    spies.fetchVoiceStatus.mockReset().mockResolvedValue({ available: true });
    fetchRecommendedModels.mockReset().mockResolvedValue({ routing: { mode: 'off', zdr: true, zdrState: 'on' } });
    const user = userEvent.setup();
    const composer = await openHomeComposer(user);
    await waitFor(() => expect(callButton()).not.toBeNull());

    await act(async () => { noteZdrRefusal({ code: 'zdr_restricted' }); });
    await waitFor(() => expect(fetchRecommendedModels).toHaveBeenCalled());
    await waitFor(() => expect(callButton()).toBeNull());

    // ZDR off: the server drops, comes back, and the app data refresh reads settings again.
    fetchSettings.mockResolvedValue({ configReady: true, browserEnabled: true, routing: { mode: 'jev', zdr: false, zdrState: 'off' } });
    const asked = fetchSettings.mock.calls.length;
    fetchHealth.mockResolvedValueOnce({ status: 'offline' });
    await user.type(composer, 'First{Enter}');
    await waitFor(() => expect(streams.length).toBeGreaterThan(0));
    await user.type(document.querySelector('textarea'), 'Second{Enter}');
    await waitFor(() => expect(fetchSettings.mock.calls.length).toBeGreaterThan(asked));
    // Home's empty composer, away from the running task's Stop.
    await user.click(screen.getByRole('button', { name: /new task/i }));
    await waitFor(() => expect(callButton()).not.toBeNull());
  });

  async function liveCall() {
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    spies.fetchVoiceStatus.mockReset().mockResolvedValue({ available: true });
    fetchRecommendedModels.mockReset().mockResolvedValue(null);
    await openHomeComposer(userEvent.setup());
    await waitFor(() => expect(callButton()).not.toBeNull());
    await act(async () => { callButton().click(); });
    await waitFor(() => expect(peer?.remote).toEqual({ type: 'answer', sdp: 'answer-sdp' }));
    act(() => peer.channel.emit({ type: 'session.started' }));
  }

  it("ends a live call on a turn's ZDR refusal, saying ZDR is on", async () => {
    await liveCall();
    await act(async () => { noteZdrRefusal({ code: 'zdr_restricted', message: "no 'sonnet' under ZDR" }); });
    await waitFor(() => expect(screen.getByText('The call ended because zero data retention is on.')).toBeInTheDocument());
    expect(track.stop).toHaveBeenCalled();
  });

  it("ends a live call on a voice refusal with the server's own sentence", async () => {
    await liveCall();
    const neutral = "Voice calls aren't available right now.";
    await act(async () => { noteZdrRefusal({ code: 'zdr_restricted', message: neutral, voice: true }); });
    await waitFor(() => expect(screen.getByText(neutral)).toBeInTheDocument());
    expect(screen.queryByText('The call ended because zero data retention is on.')).toBeNull();
  });

  it('keeps no call button in the sidebar', async () => {
    spies.fetchBrowseStatus.mockResolvedValue(AVAILABLE);
    spies.fetchVoiceStatus.mockReset().mockResolvedValue({ available: true });
    await openHomeComposer(userEvent.setup());
    await waitFor(() => expect(callButton()).not.toBeNull());
    expect(document.querySelectorAll('.voice-send-btn')).toHaveLength(1);
    expect(document.querySelector('.app-sidebar .voice-send-btn')).toBeNull();
  });
});
