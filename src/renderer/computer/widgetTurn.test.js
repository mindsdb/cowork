import { describe, expect, it } from 'vitest';
import { levelMeter, widgetVoiceAvailable } from './widgetTurn';

describe('the widget\'s voice', () => {
  it('listens only where /computer/status says voice is available', () => {
    expect(widgetVoiceAvailable({ voice_available: true })).toBe(true);
    expect(widgetVoiceAvailable({ voice_available: false, voice_reason: 'zdr_restricted' })).toBe(false);
    expect(widgetVoiceAvailable(null)).toBe(false);
    expect(widgetVoiceAvailable({})).toBe(false);
  });

  it('draws the call\'s levels through a stand-in analyser', () => {
    let level = 0.5;
    const meter = levelMeter(() => level);
    const buf = new Uint8Array(4);
    meter.getByteFrequencyData(buf);
    expect([...buf]).toEqual([49, 49, 49, 49]);
    level = 2;
    meter.getByteFrequencyData(buf);
    expect(buf[0]).toBe(98);
  });
});
