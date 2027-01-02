import type { ResumePermissionInput } from '../../src/main/factory/resume-args';

/* The agents of resume-mode.both-ways.test.ts: what each source says of an
   agent's permission mode as a Resume starts it, and the mode the user
   expects back. A base capture passes the same cells to its own
   resumePermissionMode, which reads no field it doesn't know. */

type Transcript = ResumePermissionInput['transcriptMode'];
const mode = (name: string): Transcript => ({ kind: 'mode', mode: name });
/* The transcript names no mode, as Claude Code writes the entry late. */
const NO_ENTRY: Transcript = { kind: 'none' };
const UNREADABLE: Transcript = { kind: 'unreadable' };

export interface ResumeModeCell {
  readonly name: string;
  /* `kept`: the user left the agent in this mode. `strict`: a looser mode
     than this would let the agent do what nobody allowed. `same`: nothing
     changed the mode. */
  readonly bar: 'kept' | 'strict' | 'same';
  readonly want: string | null;
  readonly input: ResumePermissionInput;
}

const cell = (bar: ResumeModeCell['bar'], name: string, want: string | null, input: Partial<ResumePermissionInput>): ResumeModeCell => ({
  bar, name, want,
  input: { pick: null, hookMode: null, transcriptMode: NO_ENTRY, currentMode: null, pickHolds: false, heldPlanGoMode: null, ...input },
});

export const RESUME_MODE_CELLS: readonly ResumeModeCell[] = [
  cell('kept', 'Manual, Shift+Tab into auto mode', 'auto', { pick: 'default', hookMode: 'default', currentMode: 'auto' }),
  cell('kept', 'Manual, Shift+Tab into accept edits', 'acceptEdits', { pick: 'default', hookMode: 'default', currentMode: 'acceptEdits' }),
  cell('kept', 'Manual, auto mode seen, transcript unreadable', 'auto', { pick: 'default', hookMode: 'auto', currentMode: 'auto', transcriptMode: UNREADABLE }),
  cell('kept', 'Auto, Shift+Tab into manual mode', 'default', { pick: 'auto', hookMode: 'auto', currentMode: 'default', transcriptMode: mode('auto') }),
  cell('kept', 'Auto, Shift+Tab out of plan mode into manual mode', 'default', { pick: 'auto', hookMode: 'plan', currentMode: 'default' }),
  cell('kept', 'Auto, Shift+Tab into plan mode', 'plan', { pick: 'auto', hookMode: 'auto', currentMode: 'plan' }),
  cell('kept', 'Manual, Shift+Tab into auto mode, then Cowork restarts', 'auto', { pick: 'default', hookMode: 'default', transcriptMode: mode('auto') }),
  cell('kept', 'Manual, a turn in auto mode, then Cowork restarts', 'auto', { pick: 'default', hookMode: 'auto' }),
  cell('kept', 'Manual, accept edits, then Cowork restarts', 'acceptEdits', { pick: 'default', hookMode: 'acceptEdits', transcriptMode: mode('acceptEdits') }),
  cell('kept', 'Auto, manual mode, then Cowork restarts', 'default', { pick: 'auto', hookMode: 'auto', transcriptMode: mode('manual') }),
  cell('kept', 'no pick, Shift+Tab into auto mode', 'auto', { hookMode: 'default', currentMode: 'auto' }),
  cell('kept', 'no pick, manual mode, then Cowork restarts', 'default', { hookMode: 'default', transcriptMode: mode('default') }),
  cell('strict', 'Auto, waits on its plan', 'plan', { pick: 'auto', hookMode: 'plan', currentMode: 'plan', transcriptMode: mode('auto') }),
  cell('strict', 'Auto, waits on its plan, then Cowork restarts', 'plan', { pick: 'auto', hookMode: 'plan', transcriptMode: mode('auto') }),
  cell('strict', 'Auto, plan approved into manual mode', 'default', { pick: 'default', pickHolds: true, hookMode: 'auto', currentMode: 'auto', transcriptMode: mode('auto') }),
  cell('strict', 'plan approved for new picks, into manual mode', 'default', { pick: 'auto', heldPlanGoMode: 'default', hookMode: 'plan', currentMode: 'plan' }),
  cell('strict', 'Manual, the transcript still names plan mode', 'default', { pick: 'default', hookMode: 'default', transcriptMode: mode('plan') }),
  cell('strict', 'Manual, a mode that skips every ask', 'default', { pick: 'default', hookMode: 'bypassPermissions', currentMode: 'bypassPermissions' }),
  cell('strict', 'Manual, a mode that skips every ask, then Cowork restarts', 'default', { pick: 'default', transcriptMode: mode('bypassPermissions') }),
  cell('strict', 'Manual, a mode that denies every ask', 'default', { pick: 'default', currentMode: 'dontAsk' }),
  cell('strict', 'Manual, a mode Cowork does not know', 'default', { pick: 'default', currentMode: 'swarm' }),
  cell('strict', 'Manual, transcript unreadable after Cowork restarts', 'default', { pick: 'default', hookMode: 'auto', transcriptMode: UNREADABLE }),
  cell('strict', 'no pick, transcript unreadable', 'default', { hookMode: 'auto', transcriptMode: UNREADABLE }),
  cell('same', 'Manual, never changed', 'default', { pick: 'default', hookMode: 'default', currentMode: 'default', transcriptMode: mode('default') }),
  cell('same', 'Manual, never changed, then Cowork restarts', 'default', { pick: 'default', hookMode: 'default', transcriptMode: mode('default') }),
  cell('same', 'Auto, never changed', 'auto', { pick: 'auto', hookMode: 'auto', currentMode: 'auto', transcriptMode: mode('auto') }),
  cell('same', 'Auto, never changed, then Cowork restarts', 'auto', { pick: 'auto', hookMode: 'auto', transcriptMode: mode('auto') }),
  cell('same', 'Manual, no turn yet', 'default', { pick: 'default' }),
  cell('same', 'Auto, no turn yet', 'auto', { pick: 'auto' }),
  cell('same', 'no pick, no turn yet', null, {}),
];
