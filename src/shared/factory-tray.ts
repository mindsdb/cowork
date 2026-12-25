/*
 * What the window and desktop main share about a tray send. The window asks
 * desktop main to send a page's notes; desktop main posts the send to the
 * sidecar with the window's proof and the launch's app secret, types the parts
 * the sidecar returns into the writer's terminal, and posts the delivery. The
 * window reaches it only through the preload's `factoryTray` member, which
 * src/renderer/platform/host.ts exposes.
 */

import type {
  RefusedSkill, TrayAttentionReason, TrayHoldReason, TrayIntent, TrayRecipientKind, TrayReason, TrayReopen, TrayRetryNote, TraySendNote,
  TrayThreadReply, TrayWriterHarness,
} from './factory-contract';
import type { LibraryFolderOverlap, ResumeFailure } from './factory-launch';

/* What desktop main's screen check (src/main/factory/claude-screen.ts) saw
   in the writer's tab when it held a send, for the window's words:
   - `unrecognized`: no input box Cowork can read, as for a dialog that takes
     the box's place, a screen still drawing, or a layout a newer Claude Code
     draws.
   - `mode`: shell mode's `!`.
   - `insert_unseen`: a vim launch, or one whose editor mode Cowork couldn't
     read from Claude Code's settings, whose footer doesn't show
     `-- INSERT --`: vim's normal mode, or a status line that took the
     marker's row. The screen can't tell which.
   - `dialog`: a dialog drawn under the input box, such as "Teach auto mode
     about your environment?".
   - `menu`: the slash command suggestions, the @ file list, the shortcuts
     help, Ctrl+R's history search, a teammate list Down focused, or more rows
     under the box than the footer holds.
   - `esc_hint`: "esc again to clear", after an Esc on a line with text.
   - `prompt_hooks`: "running UserPromptSubmit hooks" over the input box
     for 2 s, the user's own prompt or one Cowork sent. Claude Code splices
     a prompt its hook blocks back into the box when the hooks end, so Cowork
     waits for the row to clear before it types, and holds the send when the
     row stays.
   - `unread`: the tab's screen gave no answer in time twice, as under load,
     so a send again in a moment may go.
   - `no_mirror`: the tab keeps no copy of its screen for Cowork to read, as
     when the headless terminal that keeps it couldn't load. It lasts until
     the agent restarts.
   - `mirror_dropped`: the tab's copy of its screen fell behind and was
     dropped. It lasts until the agent restarts.
   - `host_gone`: the process that runs the tab's terminal went away.
   - `interrupting_enter`: Responsive mode's "enter to interrupt and send"
     under the typed words, whose Enter would stop a working writer's turn.
     Cowork's words stay after any draft in the input, as Send anyway typed
     them (the answer's `leftover`).
   - `tool_waits`: a tool call held Cowork's Enter past its bound and still
     runs or asks, so Cowork took its words back out and waits for that call.
     The box itself shows clear.
   `dialog` also covers the choice dialogs Claude Code draws with no hook,
   such as the effort nudge or the use case chooser. */
export type ScreenBlocker =
  | 'unrecognized' | 'mode' | 'insert_unseen' | 'interrupting_enter' | 'dialog' | 'menu' | 'esc_hint' | 'prompt_hooks' | 'unread'
  | 'no_mirror' | 'mirror_dropped' | 'host_gone' | 'tool_waits';

/* Why desktop main's key counter (src/main/factory/redirects.ts's
   promptInput) reads the writer's prompt as not clear, which holds Cowork's
   typing, except where the user's Send now lets the tab's screen answer for
   the cause (that module's SendContext.screenOverKeys). That module's header
   says which keys read as each. An input_not_clear hold the counter gave in
   a Claude Code tab carries its cause; a Codex tab's composer stands for its
   prompt, so the counter gives none there. */
export type InputHoldCause =
  /* A bracketed paste the user started hasn't ended. */
  | 'paste_open'
  /* A dialog the writer's hooks opened, or a key that went to one. */
  | 'dialog'
  /* A menu that may have taken a key. */
  | 'menu'
  /* Vim mode, with a key since the last clean point. */
  | 'vim_keys'
  /* Cowork's words in the line, or its Enter the pty may not have taken. */
  | 'cowork_words'
  /* A `/` or `!` line, or one whose first characters a menu or a view may
     have taken before a `/` or `!`. */
  | 'command'
  /* Text the counter never saw: a history entry, a search match or an undo. */
  | 'recalled'
  /* An edit the counter can't follow. */
  | 'edit'
  /* A stop key Cowork pressed for the user. */
  | 'esc'
  /* Ctrl+C where the counter can't tell what it cleared. */
  | 'interrupt'
  /* Up while a submit may still wait in the queue, Esc that may have put a
     turn's prompt back in the input, or Esc, Ctrl+C or Up after a submit no
     recent prompt confirms. */
  | 'taken_back'
  /* A line Ctrl+S may have put aside, or put back. */
  | 'stash'
  /* The input log dropped its oldest events. */
  | 'overflow'
  /* factory-m0 froze the writer while another agent's Start took its
     branch's folder (launcher.ts's withHolderStopped), and dropped the keys
     it held for the folder's authority, and the screen doesn't yet show the
     box clear while the writer is idle (SendContext.screenIdleClear). */
  | 'paused';

/* What a check read that keeps the user's Send now from typing an
   input_not_clear item the key counter held, beside a screen blocker:
   - `box_text`: the input box shows text (claude-screen.ts's `text`
     verdict), such as a line Down recalled, which Send now never types
     over.
   - `writer_busy`: the writer isn't known to be idle: the agent list's read
     doesn't read it idle, or the screen reads its turn working, or can't
     tell the turn while nothing else reads the writer idle.
   - `recent_key`: something came in the tab less than KEY_ECHO_MS ago
     (src/main/factory/redirects.ts): a key, Cowork's words or Enter, or a
     dialog a hook opened or closed. */
export type SendNowOff = 'box_text' | 'writer_busy' | 'recent_key';

export interface TraySendIpcRequest {
  readonly harness?: TrayWriterHarness;
  readonly to?: TrayRecipientKind;
  readonly intent?: TrayIntent;
  readonly summary?: string | null;
  readonly pageId: string;
  /* Each note as the reader resolved it on the page's head just before Send. */
  readonly notes: readonly TraySendNote[];
  /* A reply takes its single passage from the thread, leaving notes empty. */
  readonly threadReply?: TrayThreadReply;
  /* The user picked "Send anyway" after a send came back with `unsent_text`:
     desktop main types after the user's draft in the writer's prompt. A
     prompt that isn't clear (`input_not_clear`) still holds the send. */
  readonly sendAnyway: boolean;
  readonly confirmedSessionId?: string;
}

/* Why desktop main sent nothing to the sidecar, or got no usable answer. */
export type TraySendFailure =
  /* The call came from a subframe or another window. */
  | 'not_main_frame'
  /* The sidecar refused the send with `page_check_failed`: it couldn't check
     the page's file for an edit made outside Cowork, so it made no send and
     the notes stay in the tray. A send again meets the same check. */
  | 'page_check_failed'
  /* No sidecar this app started answered, or it refused the call itself. */
  | 'unavailable';

/* The sidecar's 422 refusals of a send, Retry or Send to the coordinator,
   which desktop main answers as `returned` with the refusal as its reason.
   Nothing was typed. `stale_passage` returns a send already made to the
   tray. The others mostly roll the sidecar's write back, so such a send
   stays as it was, a Proposed send included. A Codex · MindsHub
   recipient's `queue_full` or `engine_unavailable` can also come after the
   send moved to it, and the sends list then shows the send returned. */
export const TRAY_SEND_REFUSALS = [
  'stale_passage', 'no_writer', 'harness_not_supported', 'no_coordinator', 'message_too_long', 'queue_full', 'engine_unavailable',
] as const satisfies readonly TrayReason[];

export type TraySendOutcome =
  /* Repeating a reply reads the prior receipt without typing it again. */
  | { readonly kind: 'already_dispatched'; readonly sendId: string }
  /* Desktop main typed the message and pressed Enter. `next_step` means the
     writer was working, so Claude Code passes the message on at its next step. */
  | {
    readonly kind: 'typed';
    readonly sendId: string;
    readonly agentName: string;
    readonly state: 'typed' | 'next_step' | 'read';
  }
  /* The sidecar or desktop main held the send before Cowork typed any of it,
     and desktop main keeps it in the writer's send queue
     (src/shared/factory-send-queue.ts) until the writer can take it, the
     user acts on it, or the queue drains. `detail` `screen` says desktop
     main's screen check held it, with `screen` naming what blocked the
     typing, as for `returned`. A `needs_you` or `no_input_state` hold
     carries `screen` with no `detail`: what the tab showed over its box as
     the hold was read. `cause` is the key counter's, for an
     input_not_clear hold the counter gave in a Claude Code tab, with
     `sendNowOff` when the typing's reads saw what keeps Send now off; a
     screen that blocked the typing too adds its detail. */
  | {
    readonly kind: 'queued';
    readonly sendId: string;
    readonly agentName: string;
    readonly reason: TrayHoldReason;
    readonly detail?: 'screen';
    readonly screen?: ScreenBlocker;
    readonly cause?: InputHoldCause;
    readonly sendNowOff?: SendNowOff;
  }
  /* Nothing was submitted, and the notes are in the tray again. `sendId` is
     null when the sidecar refused the send before it made one: `stale_passage`
     (with `staleNoteIds`), `no_writer` or `harness_not_supported`. */
  | {
    readonly kind: 'returned';
    readonly sendId: string | null;
    readonly agentName: string | null;
    readonly reason: TrayReason;
    readonly draftSessionId?: string;
    readonly staleNoteIds: readonly string[];
    /* `screen` with `input_not_clear` when desktop main's screen check held
       the send: the writer's screen showed no input box it could read, an
       input that wasn't empty, or a dialog, a menu or a mode marker
       (src/main/factory/claude-screen.ts). `stopped` when Cowork's Stop for
       the writer cut the send's typing short, with `not_delivered` when
       Cowork took its words back out or had typed none, and with
       `input_not_clear` when some may still sit in the writer's input.
       Absent when the sidecar held it, or the key counter held it on a
       screen that blocked nothing. The sidecar stores no detail, so a notes
       list read later names only the reason. */
    readonly detail?: 'screen' | 'stopped';
    /* With detail `screen`, what blocked the typing. Absent when the screen
       showed an input that wasn't empty, which `unsent_text` and
       `input_not_clear` already name. */
    readonly screen?: ScreenBlocker;
    /* Some of Cowork's typed words may still sit in the writer's input, as
       when the typing stopped part way and Cowork couldn't take them back
       out. The user's next Enter there would send them. */
    readonly leftover?: true;
  }
  /* The sidecar answered the delivery with the send at `needs_attention`, as
     after a `tab_gone` report: its notes stay out of the tray, and the Sent
     row offers Retry. */
  | {
    readonly kind: 'attention';
    readonly sendId: string;
    readonly agentName: string;
    readonly reason: TrayAttentionReason;
  }
  /* The writer's Agents row is Ended, so nothing typed: the notes left the
     tray with a send that waits, Proposed, for the user's go to reopen the
     writer (TrayReopen), which the Sent row offers. */
  | {
    readonly kind: 'proposed';
    readonly sendId: string;
    readonly agentName: string;
    readonly harness: TrayWriterHarness;
    readonly reopen: TrayReopen;
  }
  | { readonly kind: 'failed'; readonly failure: TraySendFailure };

/* The user's Retry on a `needs_attention` send, or Ask again on a
   `finished_unanswered` one, from the Sent tab. Desktop main posts the
   sidecar's retry route (FACTORY_TRAY_RETRY_PATH) under the same send id and
   handles its answer as a new send's: it types the message, queues it, or
   gives the notes back. */
export interface TrayRetryIpcRequest {
  readonly harness?: TrayWriterHarness;
  readonly sendId: string;
  /* The send's writer, whose screen desktop main reads for the retry, as a
     queued send's release check reads it. */
  readonly sessionId: string;
  readonly pageId: string;
  /* The notes the send carries, which the writer's send queue shows when
     the retry waits there. */
  readonly noteCount: number;
  /* The send's notes the reader found on the version it shows (TrayRetry.notes). */
  readonly notes: readonly TrayRetryNote[];
}

/* What a Retry or Ask again came to: a send's outcomes, or `not_retryable`
   when the sidecar refused it for good, since the send left
   TRAY_RETRY_STATES or the sidecar doesn't know it. A later try gets the
   same refusal, so the window offers no Retry for it. */
export type TrayRetryOutcome = TraySendOutcome | { readonly kind: 'not_retryable' }
  // The sidecar already handled this attempt. Its current receipt is in the Sent list.
  | { readonly kind: 'already_transferred' } | { readonly kind: 'already_retried' };

export type TrayTransferIpcRequest = Omit<TrayRetryIpcRequest, 'sessionId'>;

/* The send of a Proposed send's notes on its recorded go
   (FACTORY_TRAY_REOPEN_PATH): the Send of a Codex · MindsHub or Anton
   writer's Chat composer that holds them, and the fallback of a hosted
   reopen whose writer's tab is live again. Its `notes` are the ones the
   reader found again at the user's Reopen, which desktop main posts as a
   Retry's. */
export type TrayReopenSendIpcRequest = TrayRetryIpcRequest;

/* What such a send came to: a Retry's outcomes, or the sidecar's refusal
   of the go: the send no longer waits on its writer's reopen or has no
   recorded go (`reopen_unavailable`), an earlier send used the go
   (`go_used`), or the writer's branch folders can't come back
   (`branch_not_held`). A skill the writer uses is over its size limit or
   can't be read (`skill_unavailable`), or the list of team skill sources
   can't be read (`team_sources_unreadable`): the sidecar refuses those
   before it writes anything, so the go stays unused for the next Send. */
export type TrayReopenSendOutcome = TrayRetryOutcome
  | {
    readonly kind: 'reopen_refused';
    readonly reason: 'reopen_unavailable' | 'go_used' | 'branch_not_held' | 'skill_unavailable' | 'team_sources_unreadable' | 'checkout_unavailable';
  };

/* The check of a Claude Code or Codex tab writer's conversation that the
   user's Reopen runs before the window records the go: the writer and the
   newest launch its Agents row names, as the reopen names them. */
export interface TrayReopenCheckIpcRequest {
  readonly harness: 'claude_code' | 'codex_tab';
  readonly sessionId: string;
  /* The writer's newest launch, its Agents row's launch_seq, which the
     reopen names in LAUNCH_SEQ_HEADER. */
  readonly launchSeq: number;
}

/* What the check found. `checked`: the conversation's file is there, or
   the sidecar's resume preview names none to check, so the window records
   the go and reopens. `transcript_missing`: the file is gone, which desktop
   main reported, so the sidecar marks the send, and the window records no
   go. `not_reopened`: the preview or the report got no answer, or desktop
   main couldn't run the check, as on a shell from before it, so the window
   records no go and the user can try again. */
export type TrayReopenCheckOutcome =
  | { readonly kind: 'checked' }
  | { readonly kind: 'transcript_missing' }
  | { readonly kind: 'not_reopened'; readonly reason: 'unavailable' };

/* The user's Reopen on a Proposed send to a Claude Code or Codex tab
   writer, once its check passed and the window recorded the go. Desktop
   main checks the conversation again, as for a go recorded before a
   restart, and reopens the writer with the send's notes
   (HOSTED_TAB_REOPEN_PATH). */
export interface TrayReopenIpcRequest extends TrayReopenCheckIpcRequest {
  readonly sendId: string;
  readonly pageId: string;
  readonly noteCount: number;
  /* The send's notes the reader found again on the version it showed at
     the Reopen (TrayReopenRequest.notes). */
  readonly notes: readonly TrayRetryNote[];
}

/* What a hosted reopen came to. `reopened`: the writer's process started
   with the notes as its prompt, which a Codex tab gets as `codex resume`'s
   prompt. `transcript_missing`: the writer's conversation is gone, its
   Claude Code transcript or its Codex tab's rollout, which desktop main
   reported, so the sidecar marks the send. `not_reopened`: nothing
   started, for `reason`. The go stays recorded for the next Reopen, unless
   the reopen route's answer was lost after it used the go. A Library
   folder over one of the tab's agent config folders stops it with
   `overlap`, which names both folders for the send's row, as for a Resume
   (ResumeResult). That stop keeps the writer restorable, so its quitting
   receipt moves the send to Needs attention instead. An extra folder that
   stopped it names the `folder`, and a skill the sidecar refused names the
   `skill`, or the `slug` and `chain` of a missing or circular one, as
   ResumeResult does, each null or empty when the refusal named none. A
   Codex tab whose Codex doesn't trust Cowork's hooks gives
   `hooks_untrusted`, `hooks_not_listed` or `hooks_unread` before the reopen
   route is posted, so the go stays unused. A writer whose tab is live
   again gets the notes as a Retry's, and the reopen route's refusals of
   the go read as the reopen send route's (TrayReopenSendOutcome). A note
   still on a version older than the page's head gives `returned` with
   `stale_passage` and the notes the route named, since the sidecar
   returned the send to the tray and used no go. */
export type TrayReopenOutcome = TrayReopenSendOutcome
  | { readonly kind: 'reopened' }
  | { readonly kind: 'transcript_missing' }
  | {
    readonly kind: 'not_reopened';
    readonly reason: Exclude<
      ResumeFailure, 'library_folder_overlaps_config' | 'extra_folder_unavailable' | 'skill_unavailable' | 'skill_missing' | 'skill_cycle' | 'stale_passage'
    >;
  }
  | { readonly kind: 'not_reopened'; readonly reason: 'library_folder_overlaps_config'; readonly overlap: LibraryFolderOverlap }
  | { readonly kind: 'not_reopened'; readonly reason: 'extra_folder_unavailable'; readonly folder: string | null }
  | { readonly kind: 'not_reopened'; readonly reason: 'skill_unavailable'; readonly skill: RefusedSkill | null }
  | {
    readonly kind: 'not_reopened';
    readonly reason: 'skill_missing' | 'skill_cycle';
    readonly slug: string | null;
    readonly chain: readonly string[];
  };

/** The sidecar chose this private Factory chat for the window's send. */
export interface AntonTrayHandoff {
  readonly kind: 'anton';
  readonly attemptId: string;
  readonly sendId: string;
  readonly agentName: string;
  readonly conversationId: string;
  readonly projectId: string;
  readonly pageId: string;
  readonly text: string;
}
export interface AntonTrayReceipt {
  readonly attemptId: string;
  readonly sendId: string;
  readonly sessionId: string;
  readonly result: 'written' | 'not_delivered';
}

/* The renderer consumes the handoff before returning the outcome to the tray. */
export interface FactoryTrayClient {
  send(request: TraySendIpcRequest): Promise<TraySendOutcome>;
  retry(request: TrayRetryIpcRequest): Promise<TrayRetryOutcome>;
  transfer(request: TrayTransferIpcRequest): Promise<TrayRetryOutcome>;
  reopen(request: TrayReopenIpcRequest): Promise<TrayReopenOutcome>;
  reopenSend(request: TrayReopenSendIpcRequest): Promise<TrayReopenSendOutcome>;
  reopenCheck(request: TrayReopenCheckIpcRequest): Promise<TrayReopenCheckOutcome>;
}

/* The preload's `factoryTray` member. */
export interface FactoryTrayBridge {
  send(request: TraySendIpcRequest): Promise<TraySendOutcome | AntonTrayHandoff>;
  retry(request: TrayRetryIpcRequest): Promise<TrayRetryOutcome | AntonTrayHandoff>;
  transfer?(request: TrayTransferIpcRequest): Promise<TrayRetryOutcome | AntonTrayHandoff>;
  antonAdmission?: true;
  antonReceipt?(receipt: AntonTrayReceipt): Promise<void>;
  reopen?(request: TrayReopenIpcRequest): Promise<TrayReopenOutcome | AntonTrayHandoff>;
  reopenSend?(request: TrayReopenSendIpcRequest): Promise<TrayReopenSendOutcome | AntonTrayHandoff>;
  reopenCheck?(request: TrayReopenCheckIpcRequest): Promise<TrayReopenCheckOutcome>;
}
