import { describe, expect, it } from 'vitest';
import { callSnapshot, levelOf } from './callSnapshot';

const analyser = (v) => ({ getByteFrequencyData: (buf) => buf.fill(v) });

describe('the call as the widget shows it', () => {
  it('takes the phase, the microphone, the levels and the task, never what the person said', () => {
    const snap = callSnapshot({
      phase: 'live', micOn: true, agentSpeaking: false, working: true, notice: '',
      captions: { user: 'open Mail', agent: 'Sure.' }, meters: { current: { user: analyser(255), agent: analyser(0) } },
    }, true, { status: 'running', action: 'open', target: 'Mail', note: '' });
    expect(snap).toEqual({
      phase: 'live', micOn: true, handsFree: true, agentSpeaking: false, working: true,
      user: '', agent: 'Sure.', userLevel: 1, agentLevel: 0, notice: '',
      task: { status: 'running', action: 'open', target: 'Mail', note: '' }, agentName: '', detail: '', pending: false,
    });
  });

  it('reads a muted microphone as silent, and a missing call as idle', () => {
    expect(callSnapshot({ phase: 'live', micOn: false, meters: { current: { user: analyser(255) } } }).userLevel).toBe(0);
    expect(callSnapshot(null).phase).toBe('idle');
    expect(levelOf(null)).toBe(0);
  });
});
