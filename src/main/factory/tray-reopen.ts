/*
 * Desktop main's reopen of an ended Claude Code or Codex tab writer with a
 * Proposed tray send's notes, at the window's Reopen once the user's go is
 * recorded (TrayReopenIpcRequest).
 *
 * A Claude Code writer's conversation is checked first, as Resume checks it:
 * when this run's tab of the writer's last launch, or else the sidecar's
 * resume preview after a restart, names a conversation whose transcript is
 * gone, desktop main reports it to the sidecar
 * (SESSION_RESUME_MISSING_TRANSCRIPT_PATH), which turns the send's Reopen
 * off, and nothing launches. Then the relaunch posts the reopen route
 * (HOSTED_TAB_REOPEN_PATH) and starts the writer as a Resume does, with its
 * worktrees back first: Claude Code with the send's message as its prompt,
 * and a Codex tab with the send in its queue.
 *
 * A writer whose tab is live again, after an earlier send's Reopen or the
 * user's Resume, takes no reopen: the sidecar refuses it with
 * `not_reopenable`, and desktop main refuses it with `running` when this run
 * holds the process. Its notes then go as a Retry's do, through the reopen
 * send route (FACTORY_TRAY_REOPEN_PATH), on the same go.
 */

import type { ResumeTarget } from '../../shared/factory-resume';
import type { AntonTrayHandoff, TrayReopenIpcRequest, TrayReopenOutcome } from '../../shared/factory-tray';
import type { FactoryLauncher } from './launcher';
import type { JoinFence } from './send-queue';
import { isRecord, readTrayReopenSendRequest, type TrayTyping } from './tray-send';

/* What a missing-transcript report names: the exact launch and
   conversation desktop main found no file for. */
export interface MissingTranscriptEvidence {
  readonly session_id: string;
  readonly launch_seq: number;
  readonly harness_session_id: string;
}

export interface TrayReopenDeps {
  readonly launcher: Pick<FactoryLauncher, 'relaunch' | 'heldConversation'>;
  readonly tray: Pick<TrayTyping, 'reopenSend' | 'joinReopened'>;
  /* The send queue's join fence now (send-queue.ts). */
  readonly fence: () => JoinFence;
  /* transcript-mode.ts's missingClaudeTranscript. */
  readonly missingTranscript: (target: { readonly claude_config_dir: string | null; readonly harness_session_id: string }) => Promise<boolean>;
  /* launch-client.ts's reportMissingTranscript. */
  readonly reportMissingTranscript: (evidence: MissingTranscriptEvidence) => Promise<boolean>;
  /* agent-resume.ts's reopenTarget. */
  readonly readReopenTarget: (sessionId: string) => Promise<ResumeTarget | null>;
}

interface TranscriptTarget {
  readonly claude_config_dir: string | null;
  readonly harness_session_id: string;
}

export type TrayReopener = (request: TrayReopenIpcRequest) => Promise<TrayReopenOutcome | AntonTrayHandoff>;

export function createTrayReopen(deps: TrayReopenDeps): TrayReopener {
  /* The conversation of the writer's launch `launchSeq`: this run's tab of
     it, or else, after a restart, the sidecar's resume preview of it. Null
     when neither names a nonempty conversation of that launch. */
  async function transcriptTarget(sessionId: string, launchSeq: number): Promise<TranscriptTarget | null> {
    const held = deps.launcher.heldConversation(sessionId);
    if (held) {
      return held.launchSeq === launchSeq ? { claude_config_dir: held.claudeConfigDir, harness_session_id: held.harnessSessionId } : null;
    }
    const target = await deps.readReopenTarget(sessionId);
    return target && target.harness === 'claude_code' && target.launch_seq === launchSeq
      && !target.conversation_empty && target.harness_session_id !== null
      ? { claude_config_dir: target.claude_config_dir ?? null, harness_session_id: target.harness_session_id }
      : null;
  }

  return async (request) => {
    const { harness, sendId, sessionId, pageId, noteCount, launchSeq } = request;
    if (harness === 'claude_code') {
      const target = await transcriptTarget(sessionId, launchSeq);
      if (target && await deps.missingTranscript(target)) {
        await deps.reportMissingTranscript({ session_id: sessionId, launch_seq: launchSeq, harness_session_id: target.harness_session_id });
        return { kind: 'transcript_missing' };
      }
    }
    const fence = deps.fence();
    /* The tray's row shows the reopen, so the window stays on the page. */
    const result = await deps.launcher.relaunch(sessionId, {
      intent: 'reopen', harness, announce: false, seq: launchSeq,
      reopen: { sendId, queue: (send) => deps.tray.joinReopened(send, { pageId, noteCount }, fence) },
    });
    if (result.ok) return { kind: 'reopened' };
    if (result.reason === 'not_reopenable' || result.reason === 'running') {
      return deps.tray.reopenSend({ harness, sendId, sessionId, pageId, noteCount });
    }
    return { kind: 'not_reopened', reason: result.reason };
  };
}

/* The window's reopen request, read as the reopen send's with the writer's
   newest launch, or null when a field doesn't read. */
export function readTrayReopenRequest(value: unknown): TrayReopenIpcRequest | null {
  const read = readTrayReopenSendRequest(value);
  if (!read || (read.harness !== 'claude_code' && read.harness !== 'codex_tab') || !isRecord(value)) return null;
  const { launchSeq } = value;
  return typeof launchSeq === 'number' && Number.isSafeInteger(launchSeq) && launchSeq > 0
    ? { harness: read.harness, sendId: read.sendId, sessionId: read.sessionId, pageId: read.pageId, noteCount: read.noteCount, launchSeq }
    : null;
}
