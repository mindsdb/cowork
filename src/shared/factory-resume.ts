import type { LaunchOptions, LaunchRefusal } from './factory-launch';
import { FLOW_AGENTS, isOneOf, SESSION_STATES, STOP_HARNESSES, type FlowAgent, type SessionState, type StopHarness } from './factory-contract';

/* Mirrored in cowork-server's cowork/factory/contract.py. */
export const SESSION_RESUME_PATH = '/api/v1/factory/sessions/{session_id}/resume';
export const SESSION_RESUME_CONTINUATION_PATH = SESSION_RESUME_PATH + '/continuation';
export const SESSION_RESUME_CONFIRM_PATH = SESSION_RESUME_PATH + '/confirm';
export const SESSION_RESUME_MISSING_TRANSCRIPT_PATH = SESSION_RESUME_PATH + '/missing-transcript';
export const SESSION_RESUME_SIGNAL_PATH = SESSION_RESUME_PATH + '/signal';
export const SESSION_RESUME_RECEIPT_PATH = SESSION_RESUME_PATH + '/receipt';

/* The prompts Resume types into a stopped agent's Terminal: the first when its note is newer than its stop. */
export const RESUME_INPUTS = ['Continue from your resume card.', 'continue'] as const;
export type ResumeInput = typeof RESUME_INPUTS[number];

/* The note and its journal position are supplied by the sidecar's session resume route. */
export interface ResumeNote {
  readonly page_id: string;
  readonly version: number;
  readonly markdown: string;
  readonly written_at: string;
  readonly writer_kind: 'session' | 'external' | 'user';
  readonly writer_name: string | null;
  readonly changed_since_stop: boolean;
}

export interface ResumeSignal {
  readonly launch_seq: number;
  readonly turn_seq: number;
  readonly hook_ready: boolean;
  readonly harness_session_id: string | null;
  readonly state: SessionState;
}

export interface ResumeTarget extends ResumeSignal {
  readonly session_id: string;
  readonly project_id: string;
  readonly work_item_id: string | null;
  readonly name: string;
  readonly flow_agent: FlowAgent;
  readonly harness: StopHarness;
  readonly state: 'stopped' | 'interrupted' | 'done';
  readonly stopped_at: string;
  readonly pid: number | null;
  readonly launch_mode: 'own_login' | 'mindshub' | null;
  readonly conversation_empty: boolean;
  readonly claude_config_dir?: string | null;
  /* A Codex tab's Codex home, where its conversation's rollout lives
     (HostedTabSpawned.codex_home): set only when the preview's tab is the
     row's own Codex tab, and null otherwise. */
  readonly codex_home?: string | null;
  readonly note: ResumeNote | null;
  readonly input: ResumeInput;
  /* Desktop main sets this only after checking the conversation's file on disk. */
  readonly replacement?: boolean;
}

export interface ResumePreview {
  readonly revision: string;
  readonly agent: ResumeTarget;
  readonly coordinator: ResumeTarget | null;
}

export interface CoordinatorReplacement {
  readonly ask_id: string;
  readonly project_id: string;
  readonly start_line: string;
  readonly launch?: Pick<LaunchOptions, 'harness' | 'acknowledgedWarnings' | 'skillWarningRevision' | 'codexCheckouts'>;
}
export function isCoordinatorReplacement(value: unknown): value is CoordinatorReplacement {
  return object(value) && typeof value.ask_id === 'string' && value.ask_id.length > 0
    && typeof value.project_id === 'string' && value.project_id.length > 0
    && typeof value.start_line === 'string' && value.start_line.trim().length > 0;
}
export interface ResumeEdit { readonly session_id: string; readonly markdown: string }
/* Why Resume typed nothing into the agent's Terminal: `unsent_text` when its
   box holds text nobody sent, `prompt_unknown` when Cowork can't tell what
   the prompt holds until the user sends one there, as with vim's keys, and
   `terminal_busy` when it can't take input for another reason, such as an
   open dialog or a key pressed meanwhile. */
export const RESUME_HOLDS = ['unsent_text', 'terminal_busy', 'prompt_unknown'] as const;
export type ResumeHold = (typeof RESUME_HOLDS)[number];
export interface HeldResume { readonly ok: false; readonly reason: ResumeHold; readonly session_id: string }
export type ContinueResult = { readonly ok: true } | HeldResume |
  { readonly ok: false; readonly reason: 'launch_refused'; readonly refusal: LaunchRefusal } |
  { readonly ok: false; readonly reason: 'stale' | 'unavailable' | 'not_main_frame' | 'open_terminal' | 'open_agent'; readonly session_id?: string };

export function isHeldResume(result: ContinueResult | null | undefined): result is HeldResume {
  return !!result && !result.ok && isOneOf(RESUME_HOLDS, result.reason);
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function natural(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function nullableString(value: unknown): value is string | null { return value === null || typeof value === 'string'; }
function timestamp(value: unknown): value is string { return typeof value === 'string' && Number.isFinite(Date.parse(value)); }

export function isResumeSignal(v: unknown): v is ResumeSignal {
  return object(v) && natural(v.launch_seq) && natural(v.turn_seq) && typeof v.hook_ready === 'boolean'
    && nullableString(v.harness_session_id) && isOneOf(SESSION_STATES, v.state);
}
export function isResumeNote(v: unknown): v is ResumeNote {
  return object(v) && typeof v.page_id === 'string' && natural(v.version) && v.version > 0 && typeof v.markdown === 'string'
    && timestamp(v.written_at) && isOneOf(['session', 'external', 'user'], v.writer_kind)
    && nullableString(v.writer_name) && typeof v.changed_since_stop === 'boolean';
}
function isTarget(v: unknown): v is ResumeTarget {
  return object(v) && isResumeSignal(v) && typeof v.session_id === 'string' && typeof v.project_id === 'string'
    && nullableString(v.work_item_id) && typeof v.name === 'string' && isOneOf(FLOW_AGENTS, v.flow_agent)
    && isOneOf(STOP_HARNESSES, v.harness) && isOneOf(['stopped', 'interrupted', 'done'], v.state)
    && timestamp(v.stopped_at) && (v.pid === null || natural(v.pid) && v.pid > 0)
    && (v.launch_mode === null || isOneOf(['own_login', 'mindshub'], v.launch_mode))
    && (v.claude_config_dir === undefined || nullableString(v.claude_config_dir))
    && (v.codex_home === undefined || nullableString(v.codex_home))
    && typeof v.conversation_empty === 'boolean' && (v.note === null || isResumeNote(v.note))
    && v.replacement === undefined && isOneOf(RESUME_INPUTS, v.input);
}
export function isResumePreview(v: unknown, sessionId: string): v is ResumePreview {
  return object(v) && typeof v.revision === 'string' && v.revision.length > 0 && isTarget(v.agent)
    && v.agent.session_id === sessionId && (v.coordinator === null || isTarget(v.coordinator)
      && v.coordinator.session_id !== sessionId && v.coordinator.flow_agent === 'coordinator'
      && v.coordinator.project_id === v.agent.project_id);
}
export function isResumeEdits(v: unknown): v is readonly ResumeEdit[] {
  return Array.isArray(v) && v.length <= 2 && v.every(edit => object(edit)
    && typeof edit.session_id === 'string' && typeof edit.markdown === 'string')
    && new Set(v.map(edit => edit.session_id)).size === v.length;
}
