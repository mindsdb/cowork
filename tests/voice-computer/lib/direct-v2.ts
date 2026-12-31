/*
 * A stand-in for main's v2 runtime (voice-v2.ts) in tests of computer-nav: each step goes straight to the
 * fake helper's act, as one batch, with no world check. Tests of v2 itself use the real createVoiceV2.
 */
import type { VoiceV2 } from '../../../src/main/voice-v2';

export function directV2(act: (input: unknown) => Promise<Record<string, unknown>>): VoiceV2 {
  return {
    act: (body) => act(body),
    noteElements: () => {},
    kill: () => ({ ok: true as const }),
    stop: () => {},
    running: () => false,
  };
}
