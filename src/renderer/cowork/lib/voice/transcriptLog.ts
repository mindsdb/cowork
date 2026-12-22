// Dev only, for the voice test harness: what the call said and heard, with
// times, for the recording folder (voice-text.jsonl, COWORK_VOICE_RECORD_TEXT=1).
//
// - `said`: the agent's transcript, one row per response (the arbiter's response id: ENG-5836, a quiet gap
//   merged two responses into one row): its words, when its first and last delta came, and whether the
//   person spoke over it.
// - `agent_audio` / `mic`: when the agent's audio and the person's microphone
//   went on and off (levels; off after a hold, so a pause between words is no end).
//
// `emit(row)` gets each row; `t` fields are this clock's milliseconds.

// The agent's transcript quiet this long with no response id to go by: its response is over.
export const SAID_QUIET_MS = 1_200;
// With a response id, the row waits for the next id (or this long, the call's end).
export const SAID_ID_QUIET_MS = 10_000;
// Below the level this long: the sound is off.
export const AUDIO_OFF_MS = 300;
export const MIC_OFF_MS = 600;

export function createTranscriptLog({ emit, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }: {
  emit: (row: Record<string, unknown>) => void;
  now?: () => number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
}) {
  let said: { text: string; start_t: number; last_t: number; interrupted: boolean; id: string | null } | null = null;
  let quiet: ReturnType<typeof setTimeout> | null = null;
  const sound = { agent: { on: false, at: -Infinity }, mic: { on: false, at: -Infinity } };

  const out = (row: Record<string, unknown>) => { try { emit(row); } catch { /* a log never breaks the call */ } };

  function flush() {
    if (quiet) clearTimer(quiet);
    quiet = null;
    const done = said;
    said = null;
    if (!done || !done.text.trim()) return;
    out({ event: 'said', source: 'gpt-live', text: done.text.trim(), start_t: done.start_t, end_t: done.last_t, interrupted: done.interrupted, ...(done.id ? { response: done.id } : {}) });
  }

  /* Level `on` now for `which` (agent | mic): a row when it goes on, and when it has been off its hold. */
  function level(which: keyof typeof sound, on: boolean, hold: number) {
    const s = sound[which];
    const t = now();
    if (on) {
      if (!s.on) out({ event: which === 'agent' ? 'agent_audio' : 'mic', on: true, t });
      s.on = true;
      s.at = t;
    } else if (s.on && t - s.at >= hold) {
      s.on = false;
      out({ event: which === 'agent' ? 'agent_audio' : 'mic', on: false, t: s.at });
    }
  }

  return {
    /** A delta of the agent's transcript. */
    agent(delta: string, id: string | null = null) {
      const t = now();
      // Another response: the last one's row goes out, whatever the gap.
      if (said && id && said.id && said.id !== id) flush();
      if (!said) said = { text: '', start_t: t, last_t: t, interrupted: false, id };
      if (!said.id && id) said.id = id;
      said.text += String(delta || '');
      said.last_t = t;
      if (quiet) clearTimer(quiet);
      quiet = setTimer(flush, said.id ? SAID_ID_QUIET_MS : SAID_QUIET_MS);
    },
    /** A response ended (the arbiter's `response_done`): its row goes out now. */
    end(id?: string | null) {
      if (said && (!id || !said.id || said.id === id)) flush();
    },
    /** The person's transcript moved: what the agent is saying, they spoke over. */
    person() {
      if (said) said.interrupted = true;
    },
    /** The levels sampled now: the agent's audio, the person's microphone (null: unknown). */
    levels(agentOn: boolean | null, micOn: boolean | null) {
      if (agentOn !== null) level('agent', agentOn, AUDIO_OFF_MS);
      if (micOn !== null) level('mic', micOn, MIC_OFF_MS);
    },
    /** A moment worth a row (the barge-in mute going on or off). */
    mark(event: string) {
      out({ event, t: now() });
    },
    /** The call ended: what is open goes out. */
    stop() {
      flush();
    },
  };
}
