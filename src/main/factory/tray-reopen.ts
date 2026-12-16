/*
 * Desktop main's reopen of an ended Claude Code or Codex tab writer with a
 * Proposed tray send's notes, at the window's Reopen once the user's go is
 * recorded (TrayReopenIpcRequest).
 *
 * The writer's conversation is checked first, as Resume checks it, at the
 * window's check before it records the go (TrayReopenCheckIpcRequest) and
 * again at the reopen, for a go recorded before a restart. The sidecar's
 * resume preview names the conversation the relaunch resumes, and desktop
 * main looks for its file: a Claude Code writer's transcript under its
 * Claude profile, or a Codex tab's rollout under its Codex home. When the
 * file is gone, desktop main reports it to the sidecar
 * (SESSION_RESUME_MISSING_TRANSCRIPT_PATH), which marks the send, and
 * nothing launches. A preview that can't be read launches nothing either,
 * since the relaunch would spend the go on a conversation no one checked.
 * A preview the sidecar refuses skips the check, and the relaunch's route
 * gives the refusal. Then the relaunch posts the reopen route
 * (HOSTED_TAB_REOPEN_PATH) with the notes the reader found again at the
 * Reopen, and starts the writer as a Resume does, with its worktrees back
 * first and the send's message as its prompt: after `--` for Claude Code,
 * and as `codex resume`'s prompt behind the conversation's id for a Codex
 * tab. A note the route still finds on an older version than the page's
 * head returns the send to the tray with `stale_passage`, as a Retry's
 * does, and uses no go.
 *
 * A writer whose tab is live again, after an earlier send's Reopen or the
 * user's Resume, takes no reopen: the sidecar refuses it with
 * `not_reopenable`, and desktop main refuses it with `running` when this
 * run holds the process. Its notes then go as a Retry's do, through the
 * reopen send route (FACTORY_TRAY_REOPEN_PATH), on the same go. A `running`
 * whose tab isn't live yet, as while another send's Reopen of the same
 * writer starts it, gives `not_reopened` instead, so the go stays for a
 * later Reopen. The route's refusals of the go itself give
 * `reopen_refused`, as the reopen send route's do.
 */

import { SESSION_ID_PATTERN } from '../../shared/factory-contract';
import type { ResumeTarget } from '../../shared/factory-resume';
import type {
  AntonTrayHandoff, TrayReopenCheckIpcRequest, TrayReopenCheckOutcome, TrayReopenIpcRequest, TrayReopenOutcome,
} from '../../shared/factory-tray';
import type { ReopenTargetRead } from './agent-resume';
import type { FactoryLauncher } from './launcher';
import { isRecord, readTrayReopenSendRequest, type TrayTyping } from './tray-send';

/* What a missing-transcript report names: the exact launch and
   conversation desktop main found no file for. */
export interface MissingTranscriptEvidence {
  readonly session_id: string;
  readonly launch_seq: number;
  readonly harness_session_id: string;
}

/* The conversation a reopen checks, and the folders its file lives under:
   the Claude profile for Claude Code, the Codex home for a Codex tab. */
export interface TranscriptTarget {
  readonly harness: 'claude_code' | 'codex_tab';
  readonly harness_session_id: string;
  readonly claude_config_dir: string | null;
  readonly codex_home: string | null;
}

export interface TrayReopenDeps {
  readonly launcher: Pick<FactoryLauncher, 'relaunch' | 'heldConversation' | 'liveTab'>;
  readonly tray: Pick<TrayTyping, 'reopenSend'>;
  /* transcript-mode.ts's missingClaudeTranscript. */
  readonly missingTranscript: (target: TranscriptTarget) => Promise<boolean>;
  /* transcript-mode.ts's missingCodexRollout. */
  readonly missingRollout: (target: TranscriptTarget) => Promise<boolean>;
  /* launch-client.ts's reportMissingTranscript. */
  readonly reportMissingTranscript: (evidence: MissingTranscriptEvidence) => Promise<boolean>;
  /* agent-resume.ts's reopenTarget. */
  readonly readReopenTarget: (sessionId: string) => Promise<ReopenTargetRead>;
}

export type TrayReopenChecker = (request: TrayReopenCheckIpcRequest) => Promise<TrayReopenCheckOutcome>;
export type TrayReopener = (request: TrayReopenIpcRequest) => Promise<TrayReopenOutcome | AntonTrayHandoff>;

/* The check a Reopen runs before the window records the go, and the
   reopen itself. */
export interface TrayReopenCalls {
  readonly check: TrayReopenChecker;
  readonly reopen: TrayReopener;
}

const NOT_CHECKED: TrayReopenCheckOutcome = { kind: 'not_reopened', reason: 'unavailable' };

export function createTrayReopen(deps: TrayReopenDeps): TrayReopenCalls {
  /* The conversation to check: the one the preview of the window's launch
     names, with a folder from this run's tab of that launch when the
     preview names none. Null when the preview names no nonempty
     conversation. */
  function transcriptTarget(target: ResumeTarget, request: TrayReopenCheckIpcRequest): TranscriptTarget | null {
    if (target.conversation_empty || target.harness_session_id === null) return null;
    const held = deps.launcher.heldConversation(request.sessionId);
    const own = held?.launchSeq === request.launchSeq ? held : null;
    return {
      harness: request.harness, harness_session_id: target.harness_session_id,
      claude_config_dir: target.claude_config_dir ?? own?.claudeConfigDir ?? null,
      codex_home: target.codex_home ?? own?.codexHome ?? null,
    };
  }

  /* The check's outcome, with the preview of the window's launch when the
     sidecar gave one. It launches nothing. */
  async function inspect(request: TrayReopenCheckIpcRequest): Promise<{ outcome: TrayReopenCheckOutcome; target: ResumeTarget | null }> {
    const { harness, sessionId, launchSeq } = request;
    const read = await deps.readReopenTarget(sessionId);
    if (read.kind === 'failed') return { outcome: NOT_CHECKED, target: null };
    /* Only a preview of the launch and harness the window names speaks for
       this reopen. */
    const target = read.kind === 'target' && read.target.launch_seq === launchSeq && read.target.harness === harness ? read.target : null;
    const checked = target && transcriptTarget(target, request);
    if (checked && await (harness === 'claude_code' ? deps.missingTranscript(checked) : deps.missingRollout(checked))) {
      const reported = await deps.reportMissingTranscript({ session_id: sessionId, launch_seq: launchSeq, harness_session_id: checked.harness_session_id });
      return { outcome: reported ? { kind: 'transcript_missing' } : NOT_CHECKED, target };
    }
    return { outcome: { kind: 'checked' }, target };
  }

  async function reopen(request: TrayReopenIpcRequest): Promise<TrayReopenOutcome | AntonTrayHandoff> {
    const { harness, sendId, sessionId, pageId, noteCount, notes, launchSeq } = request;
    const { outcome, target } = await inspect(request);
    if (outcome.kind !== 'checked') return outcome;
    /* The tray's row shows the reopen, so the window stays on the page. A
       Claude Code writer that ran through MindsHub reads its telemetry
       choice from its project's profile, as Resume's relaunch does. */
    const result = await deps.launcher.relaunch(sessionId, {
      ...(harness === 'claude_code' && target?.launch_mode === 'mindshub' && target.project_id && { hostedProjectId: target.project_id }),
      intent: 'reopen', harness, announce: false, seq: launchSeq, reopen: { sendId, notes },
    });
    if (result.ok) return { kind: 'reopened' };
    if (result.reason === 'not_reopenable' || (result.reason === 'running' && deps.launcher.liveTab(sessionId))) {
      return deps.tray.reopenSend({ harness, sendId, sessionId, pageId, noteCount, notes });
    }
    /* The sidecar returned the send to the tray, as a Retry's stale
       passage does, and the row marks the notes the route named. */
    if (result.reason === 'stale_passage') {
      return { kind: 'returned', sendId, agentName: null, reason: result.reason, staleNoteIds: result.staleNoteIds };
    }
    /* The send's row names what stopped the relaunch, as the agent's page
       does: both folders of an overlap, the extra folder, or the skill. */
    if (result.reason === 'library_folder_overlaps_config') return { kind: 'not_reopened', reason: result.reason, overlap: result.overlap };
    if (result.reason === 'extra_folder_unavailable') return { kind: 'not_reopened', reason: result.reason, folder: result.folder };
    if (result.reason === 'skill_unavailable') return { kind: 'not_reopened', reason: result.reason, skill: result.skill };
    if (result.reason === 'skill_missing' || result.reason === 'skill_cycle') {
      return { kind: 'not_reopened', reason: result.reason, slug: result.slug ?? null, chain: result.chain ?? [] };
    }
    if (result.reason === 'reopen_unavailable' || result.reason === 'go_used' || result.reason === 'branch_not_held' || result.reason === 'checkout_unavailable') {
      return { kind: 'reopen_refused', reason: result.reason };
    }
    return { kind: 'not_reopened', reason: result.reason };
  }

  return { check: async (request) => (await inspect(request)).outcome, reopen };
}

/* The window's check request, or null when a field doesn't read. */
export function readTrayReopenCheckRequest(value: unknown): TrayReopenCheckIpcRequest | null {
  if (!isRecord(value)) return null;
  const { harness, sessionId, launchSeq } = value;
  return (harness === 'claude_code' || harness === 'codex_tab') && typeof sessionId === 'string' && SESSION_ID_PATTERN.test(sessionId)
    && typeof launchSeq === 'number' && Number.isSafeInteger(launchSeq) && launchSeq > 0
    ? { harness, sessionId, launchSeq } : null;
}

/* The window's reopen request, read as the reopen send's with the check's
   writer and newest launch, or null when a field doesn't read. */
export function readTrayReopenRequest(value: unknown): TrayReopenIpcRequest | null {
  const read = readTrayReopenSendRequest(value);
  const checked = readTrayReopenCheckRequest(value);
  return read && checked
    ? {
      harness: checked.harness, sendId: read.sendId, sessionId: read.sessionId, pageId: read.pageId, noteCount: read.noteCount, notes: read.notes,
      launchSeq: checked.launchSeq,
    }
    : null;
}
