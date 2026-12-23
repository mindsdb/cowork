import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api', () => ({ startVoiceSession: vi.fn(async () => ({ transport: { sdp: 'answer' } })) }));

import { createDictationSession } from './dictationSession';

afterEach(() => {
  delete globalThis.AudioContext;
  vi.restoreAllMocks();
});

describe('the dictation session\'s meter', () => {
  it('closes its audio context once, and never rejects unhandled', async () => {
    const close = vi.fn(function close() {
      if (this.state === 'closed') return Promise.reject(new Error('InvalidStateError: Cannot close a closed AudioContext'));
      this.state = 'closed';
      return Promise.resolve();
    });
    globalThis.AudioContext = class {
      constructor() { this.state = 'running'; this.close = close; }
      createAnalyser() { return { fftSize: 0 }; }
      createMediaStreamSource() { return { connect() {} }; }
    };
    const track = { enabled: true, stop: vi.fn() };
    Object.defineProperty(globalThis.navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn(async () => ({ getAudioTracks: () => [track], getTracks: () => [track] })) },
    });
    globalThis.RTCPeerConnection = class {
      constructor() { this.iceGatheringState = 'complete'; }
      addTrack() {}
      addEventListener() {}
      createDataChannel() { return { readyState: 'connecting', addEventListener() {}, close() {}, send() {} }; }
      async createOffer() { return { sdp: 'offer' }; }
      async setLocalDescription(d) { this.localDescription = d; }
      async setRemoteDescription() {}
      close() {}
    };
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    let meter = null;
    const session = createDictationSession({ onMeter: (m) => { if (m) meter = m; } });
    await session.start();
    expect(meter).not.toBeNull();
    meter.closeContext();
    meter.closeContext();
    meter.closeContext();
    await new Promise((r) => setTimeout(r, 0));
    process.off('unhandledRejection', unhandled);
    expect(close).toHaveBeenCalledTimes(1);
    expect(unhandled).not.toHaveBeenCalled();
    session.dispose();
  });
});
