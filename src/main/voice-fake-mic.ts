/* Dev only, for the voice test harness: COWORK_VOICE_FAKE_MIC=<wav> has
   Chromium take that file as the microphone (and grant it without a prompt),
   so a scripted call hears recorded speech. The file plays once from when the
   microphone opens, then silence (`%noloop`). Never in a packaged build. */

/** The Chromium switches for a fake microphone, as [name, value?] pairs; none when packaged or unset. */
export function fakeMicSwitches(env: Record<string, string | undefined>, packaged: boolean): Array<[string, string?]> {
  const wav = String(env.COWORK_VOICE_FAKE_MIC || '').trim();
  if (packaged || !wav) return [];
  const loop = env.COWORK_VOICE_FAKE_MIC_LOOP === '1';
  return [
    ['use-fake-device-for-media-stream'],
    ['use-fake-ui-for-media-stream'],
    ['use-file-for-fake-audio-capture', loop ? wav : `${wav}%noloop`],
  ];
}
