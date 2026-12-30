import { onTestFinished, vi } from 'vitest';

/** A computer as Factory's shortcuts see it: the key its chords hold, and the
 * one that takes nothing there. */
export interface ChordPlatform {
  name: string;
  userAgent: string;
  chord: { metaKey: true } | { ctrlKey: true };
  otherChord: { metaKey: true } | { ctrlKey: true };
  /* The chord with Enter, as a button shows it and as `aria-keyshortcuts` names it. */
  hint: string;
  aria: string;
}

const MAC: ChordPlatform = { name: 'a Mac', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
  chord: { metaKey: true }, otherChord: { ctrlKey: true }, hint: '⌘↵', aria: 'Meta+Enter' };
const LINUX: ChordPlatform = { name: 'Linux', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)',
  chord: { ctrlKey: true }, otherChord: { metaKey: true }, hint: 'Ctrl+↵', aria: 'Control+Enter' };
export const CHORD_PLATFORMS: readonly ChordPlatform[] = [MAC, LINUX];

/** Runs the rest of the test as on `platform` (usesMacShortcuts). */
export function runOn(platform: ChordPlatform): void {
  const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(platform.userAgent);
  onTestFinished(() => { userAgent.mockRestore(); });
}
