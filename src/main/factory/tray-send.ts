import { randomBytes } from 'node:crypto';
import { diagnostic } from '../../shared/diagnostics';
import {
  FACTORY_TRAY_NOTES_PATH,
  TRAY_RELEASE_ATTEMPT_ID_PATTERN, FACTORY_TRAY_SEND_PATH,
  FACTORY_TRAY_SENDS_PATH,
  SESSION_ID_PATTERN,
  TRAY_ATTENTION_REASONS,
  TRAY_DELIVERED,
  TRAY_HOLD_REASONS,
  TRAY_LINE_MAX,
  TRAY_NOTE_MAX_CHARS,
  TRAY_PART_KINDS,
  TRAY_REASONS,
  TRAY_RECENT_PROMPTS,
  TRAY_REFUSALS,
  TRAY_REOPEN_GOS,
  TRAY_REOPEN_OFFS,
  TRAY_REOPENABLE_KEPT,
  TRAY_SEND_MAX_NOTES,
  TRAY_SEND_STATES,
  TRAY_SENDING_TIMEOUT_SECONDS,
  TRAY_WRITER_HARNESSES,
  isOneOf,
  trayCoordinatorPath,
  trayDeliveryPath,
  trayReopenPath,
  trayRetryPath,
  type TrayDelivery,
  type TrayHoldReason,
  type TrayPart,
  type TrayPrompt,
  type TrayQueuedReason,
  type TrayReason,
  type TrayRecipientKind,
  type TrayRefusal,
  type TrayReopen,
  type TrayRetry,
  type TrayRetryNote,
  type TrayScreenRead,
  type TrayScreenTurn,
  type HostedTraySendAnswer as TraySendAnswer,
  type TraySendNote,
  type TraySendRequest,
  type TraySendState,
  type TrayTakeBackEvidence,
  type TrayThreadReply,
  type TrayWriterHarness,
} from '../../shared/factory-contract';
import { KEY_ECHO_MS, wellFormedText, type SendHoldReason } from '../../shared/factory-send-queue';
import {
  TRAY_SEND_REFUSALS,
  type AntonTrayHandoff, type AntonTrayReceipt, type TrayReopenSendIpcRequest, type TrayReopenSendOutcome, type TrayTransferIpcRequest,
  type InputHoldCause, type ScreenBlocker, type SendNowOff, type TrayRetryIpcRequest, type TrayRetryOutcome, type TraySendIpcRequest,
  type TraySendOutcome,
} from '../../shared/factory-tray';
import { FACTORY_SIGNED_IN_HEADER } from '../../shared/server-launch';
import { callSidecar, readJson, staleNoteIds, type SidecarTarget } from './launch-client';
import type { ClaudeAgentRead } from './agent-stop';
import {
  TYPED_BOX_POLL_MS, boxStartOf, checkTypedBox, dialogHoldsSend, dialogOverTextShows, dialogShows, promptHooksShow, readBoxMessage, readBoxWords, readInputArea, readScreenTurn,
  readScreenVerdict, readTakeBackScreen, rewindListShows, screenMessage, screenOf, waitingCalls, type ScreenMessage, type ScreenRead, type ScreenSnapshot, type ScreenUnread, type ScreenVerdict,
  type TakeBackScreen,
} from './claude-screen';
import { checkCodexComposer, readCodexTurn, readCodexVerdict } from './codex-screen';
import type { TypingTerminal } from './launcher';
import { displayWidth, rowWidth, type EditorMode, type PendingTools, type RecentPrompt, type TakeBackKey } from './redirects';
import { RESTORE_WATCHES_MAX, type RestoreReportKind } from './restore-watch';
import type { JoinFence, TrayJoin } from './send-queue';
import {
  typeMessage, withImagePathsPasted, writtenParts, type BoxBefore, type ScreenAnswer, type TypingClock, type TypingResult, type TypingStep, type WrittenPart,
} from './terminal-typing';

/*
 * Desktop main's side of a tray send. The window asks over IPC with the page,
 * each note as it resolved on the page's head, and whether the user picked
 * Send anyway. Desktop main:
 *
 * 0. Reads the page's writer from the notes list, and for a Claude Code or
 *    Codex writer whose tab this app hosts, what its screen says of its turn
 *    (claude-screen.ts's readScreenTurn; codex-screen.ts's readCodexTurn,
 *    from the state Codex reports), `working` or `idle` only on a positive
 *    sign, and what its input box shows (the screen check of step 4):
 *    `box: 'clear'` for a box that shows, is empty and has nothing over it,
 *    and `box: 'text'` for one that holds text with nothing over it. The
 *    send carries both as `screen` (screenReadOf), with the session it read,
 *    and carries none when the screen reads neither. With either box, the
 *    sidecar answers the writer idle or working from the turn, and neither
 *    an open ask nor the row's watch level holds the send, but for a running
 *    turn of a Claude Code writer whose hooks aren't known to reach the
 *    sidecar (step 4). A writer that waits on a trust, approval or setup
 *    step, waits for Resume, is stopping or sits at a usage limit whose
 *    reset time hasn't passed still holds it. For a box with text, the checks below then hold
 *    the send for the user's draft. A blocked screen names no box. Every
 *    release, retry and text record write carries the same read. The
 *    sidecar ignores a read of any session other than the writer it
 *    resolves, so a writer that changed in between takes nothing from it.
 *    The read waits first for an Enter the window holds in the tab
 *    (step 2).
 * 1. Posts the send to the sidecar this app spawned, with the bearer token,
 *    the window proof and the launch's app secret (launchSidecarTarget). The
 *    sidecar resolves the writer from the page record and answers `to_type`,
 *    with the writer's session and the parts to type, `queued`, with the
 *    reason it holds the send and the parts it keeps, or `held`, when the
 *    writer's terminal is gone and the notes are back in the tray. A 422 whose
 *    X-Cowork-Reason is stale_passage, no_writer or harness_not_supported
 *    made no send, and neither did a `page_check_failed` refusal, which the
 *    window gets as its own failure, since sending again meets the same
 *    check.
 * 2. For `to_type`, waits for an earlier send, or a stop's wrap-up
 *    (agent-stop.ts), to the same terminal (TypingTurns). When the
 *    sidecar restarted since it answered, it types nothing and reports
 *    `queued` with `not_delivered`. So it does when it starts more than
 *    SENDING_WAIT_MAX_MS after its post, since the sidecar returns the
 *    notes once its sending clock runs out. Otherwise it finds the writer's
 *    terminal. A closed tab leaves its terminal running, so only a terminal
 *    whose process ended, or one this app run never hosted, is gone, and the
 *    delivery says `tab_gone`. The checks below key on the harness the tab
 *    runs (TypingTerminal.harness), so an answer that names another harness
 *    types nothing and reports `queued` with `not_delivered`, with a
 *    warning: no answer of the sidecar's can turn the checks off. A tab
 *    whose take-back watches (step 6) follow OPEN_SENDS_MAX sends in the
 *    open states takes nothing, and the send holds with
 *    `open_sends_limit`: the tab keeps at most
 *    RESTORE_WATCHES_MAX watches, since one more would cost each of its
 *    output chunks more than the cost measurement allows, and
 *    TRAY_REOPENABLE_KEPT of them stay for returned sends a resubmit may
 *    still read, which the sidecar keeps open per writer. A watch that
 *    reports for the turns alone (step 6) takes a place too, and the oldest
 *    of those ends to make room. While the window holds an Enter of the
 *    user's in the tab to attest the line (redirects.ts's submitHeld), the
 *    send waits for it, every HELD_SUBMIT_POLL_MS, for up to
 *    HELD_SUBMIT_WAIT_MS. The screen read in step 4 then waits for the
 *    "running UserPromptSubmit hooks" row over the box to clear, every
 *    TYPED_BOX_POLL_MS, for up to PROMPT_HOOKS_WAIT_MS from the read that
 *    first shows it: Claude Code puts a prompt a hook of the user's blocks
 *    back in the box when the row clears, at the cursor, which would land in
 *    Cowork's words. A row that stays past the wait holds the send with
 *    `input_not_clear` and the blocker `prompt_hooks` (step 4). The checks
 *    below read the prompt and the screen after both. A writer whose input
 *    factory-m0 holds (TypingTerminal.inputHold) takes nothing: one it
 *    paused (its tab frozen, or a code writer whose worktree authority is
 *    not authorized or did not answer) holds the send with `writer_paused`,
 *    as it does when the pause comes before Cowork's first write went in,
 *    and keys of the user's still waiting for the folder's authority hold it
 *    with `input_not_clear`.
 * 3. Reads the writer's prompt (redirects.ts) with whether the writer asked
 *    something since its last prompt, the writer's recent prompts (which
 *    confirm the Enters the user pressed in the tab, and say which Claude
 *    Code queued under a running turn and when that queue drained), and the
 *    editor mode in Claude Code's settings (editor-mode.ts), and whether the
 *    screen read in step 4 shows the box clear while the writer is idle,
 *    which ends a pause of factory-m0's (SendContext.screenIdleClear): the
 *    screen reads the turn idle, or it can't tell, as after an interrupted
 *    turn under a footer with no "? for shortcuts", and the sidecar answered
 *    the writer idle with no busy agent list row over that answer (step 4).
 *    With it goes how long before the prompt read step 4
 *    took its input mark, so a recalled key old enough to show on that screen
 *    holds nothing (SendContext.sinceMarkMs). A prompt that isn't clear
 *    holds the send with `input_not_clear` and logs its cause with no text,
 *    except where the user's Send now on such a hold lets the screen answer
 *    for the cause (SendContext.screenOverKeys). In a Claude Code tab, the
 *    held send carries the cause, and what the reads saw that keeps Send now
 *    off on the terms the screen answers on: text in the box, a writer not
 *    known to be idle (the fresh list read must read it idle, and so must
 *    the screen's turn, or the sidecar's answer where the screen can't
 *    tell), or something in the tab less than KEY_ECHO_MS ago (SendNowOff).
 *    A draft holds it with `unsent_text`, unless the user picked Send
 *    anyway.
 * 4. For a Claude Code writer, first reads Claude Code's own agent list
 *    afresh (agent-list.ts, through readAgent), since a last poll can
 *    predate a dialog that opened since, or the answer that closed one.
 *    Then it takes the typing's
 *    input mark and reads the tab's rendered screen (the screen check,
 *    claude-screen.ts), both before the prompt check, so that a key during
 *    any await counts against the send: the typing stops at a key since the
 *    mark. A screen read that timed out is read once more, and one that
 *    still can't be read blocks with its reason: `unread` for a timeout,
 *    which passes, and `no_mirror`, `mirror_dropped` or `host_gone`, which
 *    last as long as the tab's pty host. The agent list's row holds the
 *    send only where the screen shows something over the box, or no box
 *    (agentListHold): there a row that waits on the user (`waitingFor`)
 *    holds it with `needs_you`, and a row that reads busy while the sidecar
 *    answered the writer idle holds it with `no_input_state` unless the
 *    screen reads the turn idle, since the hooks then missed a turn or the
 *    list is behind. Either hold carries the screen's blocker. A box that
 *    shows with nothing over it takes the message whether or not a turn
 *    runs, so neither row holds it there: an empty one types, and the
 *    prompt check of step 3 decides one with text. A busy row over the
 *    sidecar's idle answer reads the writer as working there. Where
 *    Cowork's Enter would interrupt a turn or answer a permission prompt,
 *    the checks of step 5 still hold it: the pty host's dialog check, the
 *    Enter hold for a tool call that may still ask, and Responsive mode's
 *    interrupting Enter. The user's Send now types
 *    whatever the writer's turn, so for it the busy row holds nothing. A
 *    send that waited behind another to the same terminal whose Enter went
 *    in reads the writer as working, whatever the sidecar answered: that
 *    Enter started the turn the list reads busy. A Claude Code tab from
 *    which no hook reached desktop main since its launch
 *    (TypingTerminal.hooksSeen) takes no message while such a turn, which
 *    the sidecar's idle answer missed, runs: the message holds with
 *    `no_input_state` before its first key and types once the turn is idle.
 *    A Send now or a Send anyway types there all the same. The sidecar holds
 *    a message the same way for the turns it knows of. Only the tool's PreToolUse hook holds the Enter of step 5 in time there: Claude
 *    Code 2.1.355 takes keys for a permission dialog about 16 ms before its
 *    first frame, and draws the tool's "Waiting…" row in the same burst, so
 *    the screen gives no warning and an Enter in that gap approves a command
 *    nobody saw. Any message types into a Codex tab's turn, since Codex
 *    0.180.0 reports that it is blocked first and draws its dialog only once
 *    keys have stopped for about a second. No row (no poll listed the tab in
 *    time) leaves the hooks and the screen to decide. The screen must read
 *    `clear`, or for Send anyway an input whose glyph row shows and
 *    that nothing blocks. Otherwise the send is held with
 *    `input_not_clear`, the window's answer carries the detail `screen` and
 *    the blocker when one blocked it, and the log names the screen's cause
 *    with no text. A Codex tab has no agent list, and its screen check is
 *    Codex's own (codex-screen.ts's readCodexVerdict): the turn comes from
 *    the state Codex reports, and the composer stands for the prompt of
 *    step 3, since the counter can't follow keys Codex reads: text in it is
 *    the user's draft, and an empty one that nothing covers reads clear.
 *    Codex's approvals, questions, menus, lists and shell mode block. A
 *    Codex screen with no state from Codex blocks as `unrecognized`.
 * 5. Types the parts under terminal-typing.ts's rules and reports `written`
 *    with `entered_at`, the time just before Cowork's Enter, and with
 *    `writer_state: 'working'` when the sidecar answered the writer idle
 *    while the screen or the agent list read a running turn, so the sidecar
 *    keeps the send as `next_step`. Before each
 *    of them the box must hold what it held at the start (a Send anyway's
 *    draft) and then the parts written so far (claude-screen.ts's
 *    readBoxWritten). The message loses its leading white space only in a
 *    box that held nothing at the start (terminal-typing.ts's BoxBefore),
 *    so a Send anyway's message keeps it after the draft. Before each write
 *    after the first, the screen must not read `blocked`, and the box may
 *    show only a start of those parts, since Claude Code may not have drawn
 *    the last write yet; a box taller than the screen reads as text there.
 *    Before Enter the screen must read `text` and the box must show every
 *    part, or for a box taller than the screen a run of them that ends at
 *    their end: it is read again every TYPED_BOX_POLL_MS while it still
 *    reads `clear` or shows only a start of them, as Claude Code draws the
 *    typed words and a long paste a moment after the pty takes them, and
 *    Enter waits at most TYPED_BOX_WAIT_MS. A box that never shows all of
 *    them, or that holds words Cowork didn't write, as a prompt a blocking
 *    hook of the user's put back after Cowork's words, stops the typing with
 *    no Enter, and the send holds with `input_not_clear`, its detail
 *    `screen` and `leftover`. A typed part longer than TYPED_WRITE_MAX_CHARS
 *    goes in writes of at most that many characters, since Claude Code
 *    2.1.337 takes a long typed run written at once as pastes, and before
 *    each write after its first the box must show every part so far, read as
 *    before Enter (the `drawn` step). A Codex tab's message goes as one
 *    paste (terminal-typing.ts), so its only check is before Enter: the
 *    composer must show text that nothing covers, read again every
 *    TYPED_BOX_POLL_MS while it still reads empty, for up to
 *    TYPED_BOX_WAIT_MS (codex-screen.ts). Cowork takes no words back out of
 *    a Codex composer: its Ctrl+C, which empties one, would stop a running
 *    turn, so words that stayed say `leftover`.
 *    - The Enter holds while a tool call of the writer's may still open a
 *      permission dialog, since a lone Enter there would approve it: while
 *      the counter marks a tool pending (redirects.ts's toolPending, from
 *      the PreToolUse hook until the call can no longer ask), or while the
 *      screen shows the latest tool line waiting or its PreToolUse hooks
 *      running (claude-screen.ts's toolMayAsk, the cold path's only gate).
 *      It reads again every ENTER_HOLD_POLL_MS (terminal-typing.ts) until
 *      ENTER_HOLD_MARGIN_MS before the sidecar's sending clock runs out
 *      from the post. Then the typing stops with no Enter, and Cowork takes
 *      its words back out as at Responsive mode's interrupting Enter below.
 *      Once the box is empty, the send holds with `input_not_clear` and its
 *      detail `screen`, as a hold before Cowork's first key, so it queues
 *      again. The queue's checks then type nothing while the call that held
 *      the Enter waits (TabScreen.toolWaits): while its pending mark
 *      (redirects.ts's pendingTools) or its waiting row on the screen
 *      (claude-screen.ts's waitingCalls) is still there. The writer's own
 *      marks also go once the agent list reads its turn idle and the screen
 *      shows none, since a hook that would clear them can get lost. Once neither
 *      is there, the send types again, even while another call waits. A box
 *      Cowork didn't empty reports as the typing's stop does below, with
 *      `leftover`. So does one the user pressed a key in since the typing
 *      began, with no `leftover`: their Enter may have submitted some of the
 *      words, so the send comes back rather than type them twice. When the
 *    typing stopped before Enter, it reports `input_not_clear` if some of the
 *    message may sit in the prompt or the screen stopped it, `unsent_text`
 *    if the user's key came first, and `not_delivered` if nothing was
 *    written, and the window's answer says `leftover` when some of it may
 *    sit in the prompt.
 *    Cowork takes its own words back out of the box with Ctrl+U in the
 *    cases below, and only in a normal launch, where Ctrl+U is known to delete,
 *    for a box that held nothing before the typing: a Send anyway types on
 *    the draft's line, which Ctrl+U would take whole, so it leaves the words
 *    and the answer says `leftover`. While the box holds only a start of
 *    what Cowork wrote (claude-screen.ts's readBoxWords), read character by
 *    character so that a prompt of the user's with no letter or digit or
 *    only a paste reads as theirs, it presses Ctrl+U, which deletes back to
 *    the start of the row the cursor is on, or the line break before an
 *    empty row, taking a paste's placeholder whole, as Claude Code 2.1.337
 *    did live, reading the box again after each press. So it presses at most
 *    once for each row its words take, wrapped at spaces at the prompt log's
 *    row width, and once for each line break, with one press to spare
 *    (pressesFor), and it starts no press that could end later than
 *    ENTER_HOLD_MARGIN_MS after the Enter's bound, less the report's call
 *    (CALL_TIMEOUT_MS). Any other box, a key of the user's, or a write the
 *    pty refused stops the presses too, and the words stay. Claude Code
 *    2.1.348 draws a permission dialog over a box that holds text, and the
 *    dialog takes the box's place once the box is empty, so a dialog that
 *    took the box's place after a press over such a box reads as an empty
 *    box (claude-screen.ts's dialogOverTextShows). When the box reads empty
 *    after a press, the typing tells the prompt log
 *    (TypingTerminal.coworkWordsPressedOut), which drops Cowork's words and
 *    presses only when no key of the user's and no Enter of Cowork's came
 *    after the words (redirects.ts), so words that wrapped past one row of
 *    the box, which one Ctrl+U doesn't take whole, hold no later send. After
 *    a refused Enter it drops nothing, since that Enter already started the
 *    log afresh. Claude Code 2.1.337's ask hides the box, so the user's key
 *    that answers it comes before the presses, and words that wrapped past
 *    one row then read as `edit` until a confirmed submit, though Send now,
 *    which `edit` allows, still types the item.
 *    - When Cowork's own Stop for the writer cut the typing short
 *      (stopKeysSince), it reads the box every TYPED_BOX_POLL_MS after
 *      the stop, since Claude Code can put the stopped turn's prompt back in
 *      front of Cowork's words more than a second later (round 10's lone Esc
 *      put-backs came up to 1.2 s after the key, and once 1.6 s). Once the
 *      box changed, as the put-back drew, or at once when the stopped turn
 *      showed something, after which nothing comes back, the read stops
 *      when the box has read the same for STOP_SETTLED_MS. A box that never
 *      changes reads for STOP_PUT_BACK_MS, and a box that changed in the
 *      last STOP_SETTLED_MS of that is still drawing, and nothing is
 *      pressed. Otherwise it presses as above. A box it emptied reports
 *      `not_delivered` with the detail `stopped`; a box it didn't reports
 *      `input_not_clear` with `stopped` and `leftover`.
 *    - When Responsive mode's "enter to interrupt and send" hint (the
 *      `interrupting_enter` blocker), which Claude Code draws once Cowork's
 *      words are in a working writer's box, stopped the typing after a
 *      write, the user's next Enter there would stop the writer's turn and
 *      submit Cowork's words, so it presses as above at once, with no key of
 *      the user's since the typing began. A box it emptied reports
 *      `input_not_clear` with the detail `screen` and its blocker and no
 *      `leftover`.
 *    - When the pty host refused Cowork's Enter (terminal-typing.ts's
 *      `enter_refused`: its mirror showed a dialog, the mirror went, or the
 *      Enter's deadline passed), the user's next Enter would submit the
 *      words. A box the screen shows takes the presses at once, as above,
 *      under a dialog too. A dialog that hides the box, as Claude Code
 *      2.1.337's do, hides it until the user answers it, so the screen is
 *      read every TYPED_BOX_POLL_MS until the dialog goes, up to the
 *      Enter's own bound, and the presses then count the user's keys from
 *      the read that showed the box again (clearOnceBoxShows). The send
 *      holds with `input_not_clear`, the detail `screen` and the blocker
 *      the screen showed right after the refusal, with `leftover` when the
 *      words stayed.
 *    - When a dialog stopped the typing with no key of the user's since it
 *      began (redirects.ts's userKeysSince), the words wait in the box while
 *      the dialog shows, and the user's answer there could take them. The
 *      stop is the dialog's open, or its close, which the counter counts as
 *      a key, or the screen's `dialog` blocker where no hook came. It
 *      presses as after a refused Enter, counting only the user's own keys.
 *      A box it emptied holds the send with `input_not_clear` and the
 *      detail `screen`, as a hold before Cowork's first key, so the send
 *      queues again and types once the dialog closes, and so does a stop
 *      before Cowork's first key, which no text of the user's caused. A key
 *      of the user's that reached the box by then may have submitted some
 *      of the words, so that send reports `after_keys` instead. A box it
 *      didn't empty reports as the typing's stop does below, with
 *      `leftover`.
 *    Ctrl+C, which also empties the box, would stop a working writer's
 *    turn, and Esc Esc can open the rewind list, so neither is pressed.
 * 5a. After Enter, while the screen shows Cowork's message waiting in a
 *    dialog Claude Code draws with no hook (claude-screen.ts's
 *    dialogHoldsSend), and the sidecar still answers the send `typed`, it
 *    posts the same `written` again every WRITTEN_REPEAT_MS, at most
 *    WRITTEN_REPEATS_MAX times, which moves the sidecar's 30 s submit
 *    check of a typed send no prompt holds to count from that report.
 * 6. For every send whose Enter went in and that the window gets as typed,
 *    desktop main reports each time the user may have taken the message
 *    back into the input, with `taken_back`, from the written report until
 *    the sidecar closes the send for good (TraySendRow.closed: resolved,
 *    Back to tray, not_delivered after its clock ran out, tab_gone, or the
 *    writer's launch ended). A returned send stays watched, since the user
 *    can submit the message the box holds again and a hook can return it
 *    again. It watches from before the typing, so what comes while the
 *    delivery posts still counts, and it posts the reports in the order they
 *    came, once the window's answer is in:
 *    - Restores. The tab's pty host watches the input box after every chunk
 *      its screen mirror parses (restore-watch.ts), armed with the message
 *      as Cowork starts typing it (TypingTerminal.watchRestore), and reports
 *      each time the box newly holds the message, under the watch's rules:
 *      a blocking hook, a rewind, a stop key or Up on a queued message alike,
 *      and with no key first. Each reports `restored`, at the time the
 *      mirror drew it.
 *    - Stops. The same watch sees Claude Code's "Operation stopped by hook"
 *      row under the message's entry, which a UserPromptSubmit hook of the
 *      user's that answered `{"continue": false}` leaves with the box empty,
 *      and reports `stopped` at the time the mirror drew the row.
 *    - Hooks. The same watch sees the "running UserPromptSubmit hooks" row
 *      the message's submit drew, and reports `hooks_running` when it draws
 *      and `hooks_done` when it clears, each at the time the mirror drew
 *      it, with no evidence.
 *    - Keys. Each Up or Ctrl+P (`up`) and Esc, Ctrl+C or Cowork's stop key
 *      (`stop`) the counter names (redirects.ts's watchTakeBack) reports the
 *      key's time with evidence from the screen right before it, read with
 *      the message's known text (readTakeBackScreen, takeBackEvidence):
 *      `queued` for Up on the message still queued, `fresh` for a stop key
 *      on the message's turn that showed nothing, and none when the screen
 *      couldn't tell. Once a key's screen shows the message's turn showed
 *      something with nothing queued, no later key reports, until the next
 *      restore puts the message back in the box. Any other key reports
 *      nothing.
 *    Once a report's answer says the sidecar closed the send for good, or
 *    the page's sends that may still change (FACTORY_TRAY_SENDS_PATH with
 *    open=true), read every OPEN_SENDS_POLL_MS, no longer list it, the
 *    watch reports for the message's turns alone (the sidecar answers such
 *    a report as the send stands and only ends the prompt's turn) until the
 *    message has left the box and the queue: two reads TYPED_BOX_POLL_MS
 *    apart, at the close and at each poll, whose box doesn't hold it, that
 *    show no queued entry of it and no "running UserPromptSubmit hooks"
 *    row. Then it ends, as it does when its terminal stops running. A
 *    page the sidecar answers the list for with its not_found refusal, as a
 *    purged page, lists no send. A report taken before the end still posts.
 *    While the watch follows the send as one the sidecar may hold open, each
 *    report posts again, REPORT_RETRY_FIRST_MS after its first try and twice
 *    as long each time after, up to REPORT_RETRY_MAX_MS, while no answer
 *    comes, no sidecar runs or the sidecar answers 5xx or another 4xx than
 *    those that end it, across a sidecar's restart in this app run: until
 *    the sidecar records it (any 2xx), or answers 404, 409 or 422, which say
 *    the send is unknown or closed or the report can't be taken. Once the
 *    sidecar closed the send for good, as an answer or the open-sends poll
 *    says, or the watch ended, a report makes no try after the one it is on,
 *    so a report the sidecar keeps failing stops posting. Its
 *    `at` stays the time of its key or of the mirror's first drawing. The
 *    sidecar returns the
 *    notes under its own rules (TRAY_REASONS in factory-contract.ts), or at
 *    once with evidence, with `restored` from any open state, and with
 *    `stopped` from any open state as `stopped_by_hook`, which closes the
 *    send for good.
 *
 * The send queue. A send the sidecar answers `queued`, or that the checks in
 * steps 2 to 4 hold with a reason in TRAY_HOLD_REASONS before Cowork's first
 * key reached the terminal, joins the writer's queue in desktop main
 * (send-queue.ts): desktop main reports `queued` with the reason, the sidecar
 * keeps the send `queued` with its parts, and the window gets the `queued`
 * outcome. A send held with `needs_you` or `no_input_state` keeps the blocker
 * the screen showed (heldOnScreen), from desktop main's own read or from the
 * read the sidecar answered. A send the sidecar answers `to_type` while older
 * items wait in the writer's queue joins it too, so the order holds, and so
 * does one whose turn to type comes after an older item joined the queue
 * while it waited: either takes the head's whole hold (TrayHold), its reason,
 * blocker, cause and what keeps Send now off. A send joins
 * in its own typing's turn, and one the sidecar queued joins once the
 * writer's typing in flight is done, so sends join in the order they type.
 * A hold report no sidecar answered (no answer, a 5xx, or a sidecar that
 * restarted after answering) still joins, with the window's answer
 * `queued`: the send may sit queued in the sidecar, and the queue's next
 * check drops it when it doesn't. A send whose typing stopped
 * after Cowork's first key reached the terminal never queues, since the input
 * may hold some of Cowork's words: it reports its hold as step 5 says, and
 * a hold reason there goes with `after_keys`, so the sidecar returns the send
 * with that reason. The window's answer keeps the reason and its `leftover`.
 * A send a dialog stopped, or whose Enter a waiting tool call held past its
 * bound, holds as one held before Cowork's first key once Cowork emptied the
 * box again (step 5), so it queues.
 * `not_delivered` and `open_sends_limit` return the send as before. The
 * queue types a released send through steps 2 to 6
 * (typeTray), and a text send's text as one typed part, with no take-back
 * watch (typeText). The `written` report of the user's Send now carries
 * `send_now`. A drain that takes a queued item while it types cancels the
 * typing (TrayReleaseTyping.cancelled): a cancel before the first write
 * types nothing, and a later one stops the typing before its next write and
 * before Enter. A typing that
 * Cowork's quit cut short before Enter reports nothing, so the sidecar's
 * quit receipt returns the send with `restarted`.
 *
 * Retry and Ask again. The user's Retry on a `needs_attention` send, or Ask
 * again on a `finished_unanswered` one, posts a TrayRetry to the sidecar's
 * retry route (FACTORY_TRAY_RETRY_PATH) with the writer's screen read, as a
 * queued send's release check reads it, and an attempt id. While no answer
 * comes, or one that doesn't read, the next Retry of the send names the
 * same attempt again, as the queue's release does, so the sidecar answers
 * a retry whose answer was lost with the same parts. The answer goes on as
 * a new send's does (steps 1 to 6, and the send queue below): `to_type`
 * types, `queued` joins the writer's queue, `held` and the 422
 * `stale_passage` give the notes back. The sidecar's `send_not_retryable`,
 * and its `not_found` for a send or page it doesn't know, refuse for good,
 * so the window offers no Retry after them (`not_retryable`).
 *
 * Each delivery goes to the sidecar running now, again up to
 * DELIVERY_ATTEMPTS times in all while no answer comes or the sidecar answers
 * 5xx, since the sidecar answers the same report again as the send stands.
 * The window's answer comes from the delivery's answer. Once Enter went in,
 * the answer is `typed` whatever the sidecar says: `typed` or `next_step` as
 * it answers, `typed` for a send the writer already read or answered, and
 * otherwise `next_step` for a working writer. A `not_delivered` delivery the sidecar answers with
 * not_found returns the notes, since that sidecar never had the send. Any
 * other refusal (TrayRefusal), no answer, an answer it can't read, or a
 * sidecar that restarted after answering gives `unavailable`. Sends and a
 * stop's wrap-up type into one terminal one at a time (TypingTurns), and a
 * wrap-up whose typing stopped takes its words back out with the presses in
 * step 5 (clearCoworkWordsNow, clearOnceBoxShows).
 */

export interface TraySenderDeps {
  /* How often a send's watch asks the sidecar whether the send is still
     open; OPEN_SENDS_POLL_MS when absent. */
  readonly openSendsPollMs?: number;
  readonly fetch: typeof fetch;
  /* The sidecar this app spawned and proved, or null (launchSidecarTarget). */
  readonly sidecar: () => SidecarTarget | null;
  /* The writer's terminal, or null when it is gone (launcher.typingTerminal). */
  readonly terminal: (sessionId: string) => TypingTerminal | null;
  /* Whether the session's tab runs Codex's trust step now, for which
     `terminal` gives none. */
  readonly trustStep: (sessionId: string) => boolean;
  /* Claude Code's agent list's read of the writer, or null when no poll
     listed it in time (agent-list.ts's read): a fresh one, or the last
     poll's. */
  readonly readAgent: (sessionId: string, fresh: boolean) => Promise<ClaudeAgentRead | null>;
  /* Each terminal's typings in turn, which a stop's wrap-up takes too
     (createTypingTurns). */
  readonly typingTurns: TypingTurns;
  readonly clock: TypingClock;
  /* The wall clock for a written delivery's entered_at; the system's when
     absent. */
  readonly wallClock?: () => Date;
  readonly callTimeoutMs?: number;
  /* Desktop main's send queue (send-queue.ts). */
  readonly queue: TraySendQueue;
  /* Whether Cowork quits (worktrees.ts's factoryQuitting): a typing the
     quit cut short before Enter reports nothing, and the sidecar's quit
     receipt returns the send with `restarted`. Never when absent. */
  readonly quitting?: () => boolean;
  /* A new attempt id for a Retry or Ask again; newReleaseAttemptId when
     absent. */
  readonly newAttemptId?: () => string;
}

/* What a held item waits for: its reason, with the blocker its tab's screen
   showed, and the key counter's cause with what keeps Send now off, as
   TraySendOutcome's `queued` carries them. */
export interface TrayHold {
  readonly reason: TrayHoldReason;
  readonly screen?: ScreenBlocker;
  readonly cause?: InputHoldCause;
  readonly sendNowOff?: SendNowOff;
}

/* What a tray send asks of desktop main's send queue (send-queue.ts). */
export interface TraySendQueue {
  /* What the oldest item of the session's queue waits for, or null when the
     queue is empty. A new send waits behind it, for the same. */
  waiting(sessionId: string): TrayHold | null;
  /* What a send must still match when it joins later, read as the send
     starts. */
  fence(): JoinFence;
  /* Keeps a send held before Cowork typed any of it, unless the store
     moved or the writer ended since `fence`. */
  join(send: TrayJoin, fence: JoinFence): void;
}

export type TraySender = (request: TraySendIpcRequest) => Promise<TraySendOutcome | AntonTrayHandoff>;
export type TrayRetrier = (request: TrayRetryIpcRequest) => Promise<TrayRetryOutcome | AntonTrayHandoff>;

/* What a queued item's release check reads of its Claude Code or Codex
   tab's screen: the screen read a send carries (TrayRelease.screen, built by
   screenReadOf), with the writer's turn and whether the box reads clear or
   shows text, or null when the screen reads neither; whether a dialog shows
   (claude-screen.ts's dialogShows: no input box, or a dialog under it, but
   for the rewind list, which the user opened and no agent waits on; for
   Codex, codex-screen.ts's `dialog` blocker), which keeps Send now off;
   whether the input reads `clear` for typing, with the blocker that blocks
   it when one does, or shows text (the `text` verdict); whether the tool
   call that held Cowork's last Enter there past its bound still waits (step
   5), which holds the queue's next check; and why the screen couldn't be
   read, which this read doesn't log, so the queue logs it once per item. A
   tab this app doesn't host shows no screen read, no dialog, no blocker, no
   text and no waiting call, and reads clear, but for one at Codex's trust
   step, which shows its dialog. */
export interface TabScreen {
  readonly turn: TrayScreenRead | null;
  readonly dialog: boolean;
  readonly clear: boolean;
  readonly blocker: ScreenBlocker | null;
  readonly boxText: boolean;
  readonly toolWaits: boolean;
  readonly unread: ScreenUnread | null;
}

/* A queued tray send the sidecar released (`to_type`), for the typing. */
export interface TrayReleaseTyping {
  readonly answer: TraySendAnswer;
  /* The sidecar that answered the release. */
  readonly target: SidecarTarget;
  readonly pageId: string;
  /* The user's Send anyway, which types after the draft (step 3). */
  readonly sendAnyway: boolean;
  /* The user's Send now: the written report carries send_now, and the
     agent list's busy read holds nothing (step 4). */
  readonly sendNow: boolean;
  /* The user's Send now on an input_not_clear hold: a screen that shows the
     box clear while the writer is idle answers for the key log's cause
     (redirects.ts's SendContext.screenOverKeys) while the agent list reads
     the writer idle. The written report carries no send_now. */
  readonly screenOverKeys: boolean;
  /* The monotonic clock's reading as the release check was posted, at or
     before the sidecar's sending clock started for the send. */
  readonly postedAt: number;
  /* A drain took the item: the typing presses no Enter, and stops before
     its next write. */
  readonly cancelled: () => boolean;
  /* Called once, as the typing passed its checks and starts its first
     write, so the queue shows the item as typing only from then on. */
  readonly writing?: () => void;
}

/* A queued text send the sidecar's record write answered `to_type`, for the
   typing: its text types as one typed part. */
export interface TextTyping {
  readonly recordId: string;
  readonly sessionId: string;
  readonly agentName: string;
  readonly text: string;
  readonly harness: TrayWriterHarness;
  readonly writerState: 'idle' | 'working' | null;
  readonly askedSincePrompt: boolean;
  readonly recentPrompts: readonly TrayPrompt[];
  readonly sendAnyway: boolean;
  /* The user's Send now: the agent list's busy read holds nothing. */
  readonly sendNow: boolean;
  /* As TrayReleaseTyping.screenOverKeys. */
  readonly screenOverKeys: boolean;
  readonly target: SidecarTarget;
  readonly postedAt: number;
  /* As TrayReleaseTyping.cancelled. */
  readonly cancelled: () => boolean;
  /* As TrayReleaseTyping.writing. */
  readonly writing?: () => void;
  /* The text approves a Codex tab writer's plan: a tab that started in its
     agent's ask-first setting takes the command that moves it to the
     after-approval one first (switchForPlanGo). */
  readonly planGo?: boolean;
  /* The text comes from an agent's Chat box, where a pasted or dropped
     image puts its quoted path: each such path goes in as a paste
     (withImagePathsPasted). */
  readonly pastesImagePaths?: boolean;
}

/* What a text send's typing came to. Desktop main reports nothing for it;
   the send queue writes the send record.
   - `typed`: Enter went in, just after `enteredAt`. `state` is `next_step`
     for a working writer, and `writerState` says that only the typing's own
     reads knew it works (SendRecordWrite.writer_state).
   - `held`: a check held it before Cowork's first key (TrayHold).
   - `not_typed`: it typed nothing for a reason that isn't the writer's: the
     sidecar restarted, the answer named another harness, it waited past
     the sidecar's sending clock, or Cowork quits.
   - `tab_gone`: the writer's terminal is gone, and none of Cowork's keys
     reached it.
   - `stopped`: the typing stopped after Cowork's first key reached the
     terminal, or may have, so it never types again. That holds for an Enter
     that went in with no receipt before the terminal ended too, since the
     writer may have taken the text. `leftover` says some of Cowork's words
     may still sit in the input. */
export type TextTypingResult =
  | { readonly kind: 'typed'; readonly state: 'typed' | 'next_step'; readonly enteredAt: string; readonly writerState?: 'working' }
  | { readonly kind: 'held' } & TrayHold
  | { readonly kind: 'not_typed' }
  | { readonly kind: 'tab_gone' }
  | { readonly kind: 'stopped'; readonly leftover: boolean };

/* Desktop main's typing into a writer's tab: the window's tray send, and
   the send queue's typing of a released item. */
export interface TrayTyping {
  readonly send: TraySender;
  /* A Sent row's Retry or Ask again (retry). */
  readonly retry: TrayRetrier;
  transfer(request: TrayTransferIpcRequest): Promise<TrayRetryOutcome | AntonTrayHandoff>;
  /* The send of a Proposed send's notes on its recorded go
     (FACTORY_TRAY_REOPEN_PATH): a Codex · MindsHub or Anton writer's Chat
     composer Send, and a hosted reopen whose writer's tab is live again. */
  reopenSend(request: TrayReopenSendIpcRequest): Promise<TrayReopenSendOutcome | AntonTrayHandoff>;
  antonReceipt(receipt: AntonTrayReceipt): Promise<void>;
  /* What the session's tab shows for a release check. */
  screen(sessionId: string): Promise<TabScreen>;
  typeTray(release: TrayReleaseTyping): Promise<TraySendOutcome>;
  typeText(typing: TextTyping): Promise<TextTypingResult>;
}

const CALL_TIMEOUT_MS = 10_000;
/* A delivery's posts in all, and the wait between two. */
const DELIVERY_ATTEMPTS = 3;
const DELIVERY_RETRY_MS = 1_000;
const LOGGER = 'main.factory.tray-send';
/* An ISO time with its offset, as the sidecar's aware datetimes read. */
const AWARE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const REASON_HEADER = 'X-Cowork-Reason';
const UNAVAILABLE: TraySendOutcome = { kind: 'failed', failure: 'unavailable' };
const PAGE_CHECK_FAILED: TraySendOutcome = { kind: 'failed', failure: 'page_check_failed' };
/* How often a send looks again for an Enter the window holds while it
   attests the line, and how long it waits in all for it: past the window's
   1.5 s attest and the counter's SUBMIT_HELD_MS. */
const HELD_SUBMIT_POLL_MS = 50;
const HELD_SUBMIT_WAIT_MS = 2_000;
/* How long a send waits for the UserPromptSubmit hooks row to clear, from
   the screen read that first shows it, so the agent list's read before it,
   which can wait for that list's next poll, takes none of the wait. */
const PROMPT_HOOKS_WAIT_MS = 2_000;
/* How long the approval's line waits, after the command that moves a Codex
   tab to its after-approval setting, for the screen to read the turn idle
   and the composer clear (switchForPlanGo). */
const PLAN_GO_SETTLE_MS = 3_000;
const TAB_GONE: TrayDelivery = { result: 'tab_gone', reason: null, at: null, entered_at: null, evidence: null };
/* The sidecar's sending clock: cowork-server's tray.py returns the notes of
   a send still `sending` TRAY_SENDING_TIMEOUT_SECONDS after it made it. */
const SIDECAR_SENDING_CLOCK_MS = TRAY_SENDING_TIMEOUT_SECONDS * 1_000;
/* How much of the sidecar's sending clock a send keeps for its checks, its
   typing and its written report once it starts them: the checks before the
   first write alone can take about 16 s (the held Enter, the agent list's
   fresh read, the hooks row). */
const SENDING_CLOCK_MARGIN_MS = 30_000;
/* How long after its post a send may still start its checks and typing, so
   that it never types after the sidecar returned its notes. */
const SENDING_WAIT_MAX_MS = SIDECAR_SENDING_CLOCK_MS - SENDING_CLOCK_MARGIN_MS;
/* How much of the sidecar's sending clock an Enter that holds for a pending
   tool leaves for taking Cowork's words back out and for the report's call
   (CALL_TIMEOUT_MS). The presses come from pressesFor, each waiting up to
   CLEAR_REDRAW_WAIT_MS for its redraw, and stop at a deadline: the end of
   this margin less the report's call (pressOutCoworkWords). Words that take
   more presses than that leaves time for stay, and the answer says
   `leftover`. */
const ENTER_HOLD_MARGIN_MS = 20_000;
/* How often a send's take-back watch asks the sidecar for the page's sends
   that may still change, to end the watch of a send the sidecar closed for
   good with no report of desktop main's: the user resolved it or took it
   back to the tray, or its clock ran out. */
const OPEN_SENDS_POLL_MS = 30_000;
/* The wait before a take-back report posts again, doubled each time up to
   the most. */
const REPORT_RETRY_FIRST_MS = 500;
const REPORT_RETRY_MAX_MS = 30_000;
/* The statuses that end a take-back report unrecorded: the send is unknown
   (404 not_found), the sidecar won't change it (409), or the report can't
   be taken (422). */
const REPORT_END_STATUSES: ReadonlySet<number> = new Set([404, 409, 422]);
/* How often desktop main repeats `written` while a hookless dialog holds
   Cowork's message, and how many times at most, 30 minutes in all. Each
   repeat moves the sidecar's submit check of the typed send to count from
   it, so a repeat at half of TRAY_SUBMIT_CHECK_SECONDS lands before the
   check falls due, with room for the screen read and the post. */
export const WRITTEN_REPEAT_MS = 15_000;
const WRITTEN_REPEATS_MAX = 120;
/* Ctrl+U, which Claude Code 2.1.337 reads as deleting back to the start of
   the row the cursor is on, or the line break before an empty row. */
const CLEAR_LINE = '\x15';
/* The most sends in the open states one tab's take-back watches follow
   (step 2): RESTORE_WATCHES_MAX less the TRAY_REOPENABLE_KEPT returned
   sends that may still read, which the sidecar keeps open per writer. */
const OPEN_SENDS_MAX = RESTORE_WATCHES_MAX - TRAY_REOPENABLE_KEPT;
/* How long the clearing after Cowork's Stop reads the box for the stop's
   put-back at most, how long the box must then have read the same, and how
   long it waits for each Ctrl+U's redraw. */
const STOP_PUT_BACK_MS = 2_000;
const STOP_SETTLED_MS = 300;
const CLEAR_REDRAW_WAIT_MS = 500;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}


function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function awareTime(value: unknown): value is string {
  return typeof value === 'string' && AWARE_TIME.test(value) && Number.isFinite(Date.parse(value));
}

function readThreadReply(value: unknown): TrayThreadReply | null {
  if (!isRecord(value)) return null;
  const { thread_id, revision, version, line, text, to, to_explicit, request_id } = value;
  if (!nonEmptyString(thread_id) || !positiveInteger(revision) || !positiveInteger(version)
    || !positiveInteger(line) || line > TRAY_LINE_MAX || !wellFormedText(text)
    || !text.trim() || Array.from(text).length > TRAY_NOTE_MAX_CHARS
    || (to !== 'writer' && to !== 'coordinator') || (to_explicit !== undefined && typeof to_explicit !== 'boolean')
    || !nonEmptyString(request_id) || !SESSION_ID_PATTERN.test(request_id)) return null;
  return { thread_id, revision, version, line, text, to, ...(to_explicit !== undefined && { to_explicit }), request_id };
}

/* The window's request, only when every field has its type. */
export function readTraySendRequest(value: unknown): TraySendIpcRequest | null {
  if (!isRecord(value) || !nonEmptyString(value.pageId) || typeof value.sendAnyway !== 'boolean') return null;
  const { notes } = value;
  if (!Array.isArray(notes) || notes.length > TRAY_SEND_MAX_NOTES) return null;
  if (value.threadReply !== undefined) {
    const reply = readThreadReply(value.threadReply);
    if (!reply || notes.length || value.sendAnyway || value.confirmedSessionId !== undefined || value.summary != null
      || (value.to !== undefined && value.to !== reply.to) || (value.intent !== undefined && value.intent !== 'discuss')) return null;
    return { pageId: value.pageId, to: reply.to, notes: [], threadReply: reply, sendAnyway: false };
  }
  if (!notes.length) return null;
  const read: TraySendNote[] = [];
  for (const note of notes) {
    if (!isRecord(note) || !nonEmptyString(note.note_id) || !positiveInteger(note.resolved_version)
      || !positiveInteger(note.line) || note.line > TRAY_LINE_MAX || !positiveInteger(note.number)) return null;
    read.push({ note_id: note.note_id, resolved_version: note.resolved_version, line: note.line, number: note.number });
  }
  if (value.to !== undefined && value.to !== 'writer' && value.to !== 'coordinator') return null;
  if (value.intent !== undefined && value.intent !== 'discuss' && value.intent !== 'start_line') return null;
  if (value.summary != null && typeof value.summary !== 'string') return null;
  if (value.confirmedSessionId !== undefined && (typeof value.confirmedSessionId !== 'string' || !SESSION_ID_PATTERN.test(value.confirmedSessionId))) return null;
  return {
    pageId: value.pageId, notes: read, sendAnyway: value.sendAnyway,
    ...(typeof value.confirmedSessionId === 'string' && { confirmedSessionId: value.confirmedSessionId }),
    ...(value.to !== undefined && { to: value.to }), ...(value.intent !== undefined && { intent: value.intent }),
    ...(typeof value.summary === 'string' && { summary: value.summary }),
  };
}

/* The window's Retry or Ask again, only when every field has its type: a
   send id, the send's writer as a Cowork session id, its page, its note
   count, which no send exceeds TRAY_SEND_MAX_NOTES of, and at most that
   many notes the reader found again. */
export function readTrayTransferRequest(value: unknown): TrayTransferIpcRequest | null {
  if (!isRecord(value) || !nonEmptyString(value.sendId)
    || !nonEmptyString(value.pageId) || !positiveInteger(value.noteCount) || value.noteCount > TRAY_SEND_MAX_NOTES) return null;
  const { notes } = value;
  if (!Array.isArray(notes) || notes.length > TRAY_SEND_MAX_NOTES) return null;
  const read: TrayRetryNote[] = [];
  for (const note of notes) {
    if (!isRecord(note) || !nonEmptyString(note.note_id) || !positiveInteger(note.resolved_version)
      || !positiveInteger(note.line) || note.line > TRAY_LINE_MAX) return null;
    read.push({ note_id: note.note_id, resolved_version: note.resolved_version, line: note.line });
  }
  return { sendId: value.sendId, pageId: value.pageId, noteCount: value.noteCount, notes: read };
}

export function readTrayRetryRequest(value: unknown): TrayRetryIpcRequest | null {
  const request = readTrayTransferRequest(value);
  return request && isRecord(value) && typeof value.sessionId === 'string' && SESSION_ID_PATTERN.test(value.sessionId)
    ? { ...request, sessionId: value.sessionId } : null;
}

/* The window's send of a Proposed send's notes, read as a Retry's request
   with the notes the reader found again at the user's Reopen. */
export function readTrayReopenSendRequest(value: unknown): TrayReopenSendIpcRequest | null {
  if (!isRecord(value) || !(value.harness === undefined || isOneOf(TRAY_WRITER_HARNESSES, value.harness))) return null;
  const request = readTrayRetryRequest(value);
  return request && { harness: value.harness, ...request };
}

/* A new release attempt id (TRAY_RELEASE_ATTEMPT_ID_PATTERN), for a queued
   send's release check and for a Retry or Ask again. */
export function newReleaseAttemptId(): string {
  return `ra_${randomBytes(16).toString('hex')}`;
}

/* A recent prompt's digest: promptDigest's lowercase hex SHA-256. */
const PROMPT_DIGEST = /^[0-9a-f]{64}$/;

/* The recent prompts of a tray send's answer or a stop command, only when each has an aware time, a digest,
   whether Claude Code queued it, and the aware time its queue drained or
   null, with no drain on a prompt it didn't queue, and there are no more
   than TRAY_RECENT_PROMPTS. */
export function readRecentPrompts(value: unknown): TrayPrompt[] | null {
  if (!Array.isArray(value) || value.length > TRAY_RECENT_PROMPTS) return null;
  const prompts: TrayPrompt[] = [];
  for (const prompt of value) {
    if (!isRecord(prompt) || !awareTime(prompt.at) || typeof prompt.digest !== 'string' || !PROMPT_DIGEST.test(prompt.digest)
      || typeof prompt.queued !== 'boolean' || !(prompt.drained_at === null || awareTime(prompt.drained_at))
      || (prompt.drained_at !== null && !prompt.queued)) {
      return null;
    }
    prompts.push({ at: prompt.at, digest: prompt.digest, queued: prompt.queued, drained_at: prompt.drained_at });
  }
  return prompts;
}

function readParts(value: unknown): TrayPart[] | null {
  if (!Array.isArray(value)) return null;
  const parts: TrayPart[] = [];
  for (const part of value) {
    if (!isRecord(part) || !isOneOf(TRAY_PART_KINDS, part.kind) || typeof part.text !== 'string') return null;
    parts.push({ kind: part.kind, text: part.text });
  }
  return parts;
}

/* The prompt reader's view of the sidecar's recent prompts (redirects.ts's RecentPrompt). */
export function recentPromptsOf(prompts: readonly TrayPrompt[]): RecentPrompt[] {
  return prompts.map((prompt) => ({
    at: new Date(prompt.at), digest: prompt.digest, queued: prompt.queued,
    drainedAt: prompt.drained_at === null ? null : new Date(prompt.drained_at),
  }));
}

/* A Proposed send's reopen (TrayReopen), only when every field has the
   contract's type. */
export function readTrayReopen(value: unknown): TrayReopen | null {
  if (!isRecord(value) || !nonEmptyString(value.ask_id) || !positiveInteger(value.opened_seq)
    || !isOneOf(TRAY_REOPEN_GOS, value.go) || !(value.off == null || isOneOf(TRAY_REOPEN_OFFS, value.off))
    || !(value.held_by == null || nonEmptyString(value.held_by))) return null;
  return {
    ask_id: value.ask_id, opened_seq: value.opened_seq, go: value.go, ...(value.off != null && { off: value.off }),
    ...(value.held_by != null && { held_by: value.held_by }),
  };
}

/* A `proposed` answer as the window's outcome, or null when it isn't one or
   names no reopen. Nothing typed, and the answer names no reason. */
function proposedOf(answer: Pick<TraySendAnswer, 'send_id' | 'agent_name' | 'delivered' | 'reason' | 'reopen'> & {
  readonly harness: TrayWriterHarness;
}): Extract<TraySendOutcome, { kind: 'proposed' }> | null {
  if (answer.delivered !== 'proposed' || answer.reason !== null || !answer.reopen) return null;
  return { kind: 'proposed', sendId: answer.send_id, agentName: answer.agent_name, harness: answer.harness, reopen: answer.reopen };
}

/* The send's answer, only when every field has the contract's type; a held
   answer carries its reason, and a queued one a reason in
   TRAY_HOLD_REASONS. A `proposed` one names no reason; the send route's
   carries its reopen, and the hosted reopen's its parts. */
export function parseTraySendAnswer(body: unknown): TraySendAnswer | null {
  if (!isRecord(body)) return null;
  const parts = readParts(body.parts);
  const recentPrompts = readRecentPrompts(body.recent_prompts);
  if (!nonEmptyString(body.send_id) || typeof body.session_id !== 'string' || !SESSION_ID_PATTERN.test(body.session_id)
    || typeof body.agent_name !== 'string' || (body.harness !== 'claude_code' && body.harness !== 'codex_tab')
    || !isOneOf(TRAY_DELIVERED, body.delivered) || !(body.reason === null || isOneOf(TRAY_REASONS, body.reason))
    || !(body.writer_state === null || body.writer_state === 'idle' || body.writer_state === 'working')
    || !parts || typeof body.inline !== 'boolean' || typeof body.asked_since_prompt !== 'boolean'
    || !recentPrompts) return null;
  if (body.delivered === 'started' || body.delivered === 'already_dispatched') return null;
  if (body.delivered === 'held' && body.reason === null) return null;
  if (body.delivered === 'queued' && !isOneOf(TRAY_HOLD_REASONS, body.reason)) return null;
  const reopen = body.reopen == null ? null : readTrayReopen(body.reopen);
  if ((body.reopen != null && !reopen) || (reopen && body.delivered !== 'proposed')) return null;
  if (body.delivered === 'proposed' && (body.reason !== null || body.writer_state !== null)) return null;
  return {
    send_id: body.send_id, session_id: body.session_id, agent_name: body.agent_name, harness: body.harness,
    delivered: body.delivered, reason: body.reason, writer_state: body.writer_state, parts, inline: body.inline,
    asked_since_prompt: body.asked_since_prompt, recent_prompts: recentPrompts, ...(reopen && { reopen }),
  };
}

/** Only a user-initiated send hands the private Anton conversation to the window. */
function nativeHandoff(body: Record<string, unknown>, pageId: string): TraySendOutcome | AntonTrayHandoff {
  if (!nonEmptyString(body.send_id) || !nonEmptyString(body.agent_name)
    || typeof body.session_id !== 'string' || !SESSION_ID_PATTERN.test(body.session_id)
    || body.writer_state !== null || typeof body.inline !== 'boolean' || body.asked_since_prompt !== false
    || !Array.isArray(body.recent_prompts) || body.recent_prompts.length > 0) return UNAVAILABLE;
  const named = { sendId: body.send_id, agentName: body.agent_name };
  if (body.delivered === 'held' && body.reason === 'tab_gone' && Array.isArray(body.parts) && !body.parts.length) {
    return { kind: 'returned', ...named, reason: 'tab_gone', staleNoteIds: [] };
  }
  /* A send to an ended writer waits, Proposed, on the user's go. */
  if (body.delivered === 'proposed') {
    const reopen = readTrayReopen(body.reopen);
    if ((body.harness !== 'codex_engine' && body.harness !== 'anton') || body.reason !== null || !reopen
      || !Array.isArray(body.parts) || body.parts.length > 0 || body.anton_attempt_id != null) return UNAVAILABLE;
    return { kind: 'proposed', ...named, harness: body.harness, reopen };
  }
  if (body.inline !== true || !(body.reason === null || (body.delivered === 'queued' && body.reason === 'needs_you'))) return UNAVAILABLE;
  if (body.harness === 'codex_engine' && (body.delivered === 'queued' || body.delivered === 'started')
    && Array.isArray(body.parts) && !body.parts.length && body.project_id == null && body.conversation_id == null) {
    if (body.reason === 'needs_you') return { kind: 'queued', ...named, reason: 'needs_you' };
    return { kind: 'typed', ...named, state: body.delivered === 'started' ? 'read' : 'next_step' };
  }
  const parts = readParts(body.parts);
  if (body.harness !== 'anton' || body.delivered !== 'queued' || !parts?.length || !body.inline
    || !nonEmptyString(body.project_id) || body.conversation_id !== body.session_id
    || !nonEmptyString(body.anton_attempt_id) || !TRAY_RELEASE_ATTEMPT_ID_PATTERN.test(body.anton_attempt_id)) return UNAVAILABLE;
  return { kind: 'anton', ...named, pageId, projectId: body.project_id, conversationId: body.session_id,
    text: parts.map(part => part.text).join(''), attemptId: body.anton_attempt_id };
}

/* The refusal code under FastAPI's `detail`, or null. */
function refusalOf(body: unknown): TrayRefusal | null {
  const detail = isRecord(body) ? body.detail : undefined;
  return isOneOf(TRAY_REFUSALS, detail) ? detail : null;
}

interface DeliveryAnswer {
  readonly state: TraySendState;
  readonly reason: TrayReason | null;
  /* The sidecar closed the send for good (TraySendRow.closed). */
  readonly closed: boolean;
}

/* The delivery's answer, a TraySendRow: the send's new state, its reason
   when it returned the notes, and whether the sidecar closed it for good. */
function parseDeliveryAnswer(body: unknown): DeliveryAnswer | null {
  if (!isRecord(body) || !isOneOf(TRAY_SEND_STATES, body.state) || typeof body.closed !== 'boolean') return null;
  const reason = body.reason ?? null;
  if (!(reason === null || isOneOf(TRAY_REASONS, reason))) return null;
  return { state: body.state, reason, closed: body.closed };
}

function queued(reason: TrayQueuedReason): TrayDelivery {
  return { result: 'queued', reason, at: null, entered_at: null, evidence: null };
}

/* A `written` delivery. The user's Send now adds `send_now`, which the
   contract leaves out of every other delivery. */
function written(enteredAt: string, sendNow = false): TrayDelivery {
  const delivery: TrayDelivery = { result: 'written', reason: null, at: null, entered_at: enteredAt, evidence: null };
  return sendNow ? { ...delivery, send_now: true } : delivery;
}

/* What the window reads of a message that went in when no sidecar's answer
   says: `next_step` where the sidecar answered the writer working, or the
   delivery says the typing's own reads did. */
function typedStateOf(writerState: TraySendAnswer['writer_state'], delivery: TrayDelivery): 'typed' | 'next_step' {
  return writerState === 'working' || delivery.writer_state === 'working' ? 'next_step' : 'typed';
}

/* A reason a queued send carries, or null for any other. */
export function holdReasonOf(reason: unknown): TrayHoldReason | null {
  return isOneOf(TRAY_HOLD_REASONS, reason) ? reason : null;
}

/* The page's writer as the notes list names it, or null when the list
   names none or can't be read. */
function readWriter(body: unknown, to: TrayRecipientKind): { readonly sessionId: string; readonly harness: TrayWriterHarness } | null {
  const writer = isRecord(body) && isRecord(body[to]) ? body[to] : null;
  if (!writer || typeof writer.session_id !== 'string' || !SESSION_ID_PATTERN.test(writer.session_id)
    || !isOneOf(TRAY_WRITER_HARNESSES, writer.harness)) return null;
  return { sessionId: writer.session_id, harness: writer.harness };
}

/* The blocker a screen read with no screen gives: `unread` for a timeout,
   which passes, and its own reason for the others, which last. */
function unreadBlocker(reason: ScreenUnread): ScreenBlocker {
  return reason === 'timeout' ? 'unread' : reason;
}

/* What desktop main reports for a typing result, given whether the terminal
   still runs afterwards. */
export function deliveryFor(result: TypingResult, running: boolean): TrayDelivery {
  /* An Enter the pty took counts as written even if the process ended
     right after; one whose receipt was lost counts only while it runs. */
  if (result.kind === 'submitted') return result.confirmed || running ? written(result.enteredAt) : TAB_GONE;
  if (result.kind === 'refused') return queued('not_delivered');
  if (!running) return TAB_GONE;
  /* Some of the message may sit in the prompt, which no send may type after. */
  if (result.wrote) return queued('input_not_clear');
  /* The user's key came before any of the message. */
  if (result.cause === 'user_input') return queued('unsent_text');
  if (result.cause === 'screen') return queued('input_not_clear');
  return queued('not_delivered');
}

/* The screen's cause for a log event's name. */
function screenCause(verdict: ScreenVerdict): string {
  return verdict.kind === 'blocked' ? verdict.blocker : verdict.kind;
}

/* Whether the screen lets a send start typing: an empty input, or for Send
   anyway an input whose glyph row shows and that nothing blocks. A box
   taller than the screen hides its glyph, which may be shell mode's. */
export function screenAllowsStart(verdict: ScreenVerdict, sendAnyway: boolean): boolean {
  return verdict.kind === 'clear' || (sendAnyway && verdict.kind === 'text' && verdict.glyphShown);
}

/* Whether Cowork may press Ctrl+U to take its words back out of the box: in
   a normal launch, since in vim Ctrl+U isn't known to delete, and only for
   a box that held nothing before the typing (`start`, boxStartOf), since a
   Send anyway types on the draft's line, which Ctrl+U would take whole. */
function mayClearBox(editorMode: EditorMode, start: string): boolean {
  return editorMode === 'normal' && start === '';
}

/* The tab's screen, read once more when the first read timed out, as
   under load. Another reason lasts, so it isn't read again. A warning
   names a screen that couldn't be read, with its reason, unless `logUnread`
   is false. */
async function readScreen(terminal: Pick<TypingTerminal, 'screen'>, logUnread = true): Promise<ScreenRead> {
  const first = await terminal.screen();
  const read = first.kind === 'unread' && first.reason === 'timeout' ? await terminal.screen() : first;
  if (read.kind === 'unread' && logUnread) diagnostic(LOGGER, 'WARNING', `factory_tray_screen_unread_${read.reason}`);
  return read;
}

/* What a screen read says for typing; one with no screen blocks with its
   reason (unreadBlocker). */
function verdictOf(read: ScreenRead, editorMode: EditorMode): ScreenVerdict {
  return read.kind === 'read' ? readScreenVerdict(read.screen, editorMode) : { kind: 'blocked', blocker: unreadBlocker(read.reason) };
}

/* What a Codex tab's screen read says for typing (codex-screen.ts), as
   verdictOf. */
function codexVerdictOf(read: ScreenRead): ScreenVerdict {
  return read.kind === 'read' ? readCodexVerdict(read.screen) : { kind: 'blocked', blocker: unreadBlocker(read.reason) };
}

/* The parts of a typing terminal that taking Cowork's words back out of its
   box reads and writes. */
export type PressOutTerminal = Pick<TypingTerminal, 'screen' | 'write' | 'typedSince' | 'inputMark' | 'coworkWordsPressedOut'>;

/* The terminal as the presses after a dialog's stop read it: only the
   user's own keys stop them, since the dialog's open and close count as
   keys for typedSince (redirects.ts's userKeysSince). */
function userKeysOf(terminal: TypingTerminal): PressOutTerminal {
  return {
    screen: () => terminal.screen(),
    write: (data) => terminal.write(data),
    inputMark: () => terminal.inputMark(),
    typedSince: (mark) => terminal.userKeysSince(mark),
    coworkWordsPressedOut: () => terminal.coworkWordsPressedOut(),
  };
}

/* The screen once its input box changed from `before`'s, read every
   TYPED_BOX_POLL_MS for up to CLEAR_REDRAW_WAIT_MS; the last read when
   it didn't change. */
async function redrawnScreen(terminal: PressOutTerminal, clock: TypingClock, before: ScreenSnapshot | null): Promise<ScreenSnapshot | null> {
  const shownBefore = before ? readInputArea(before)?.drawn : undefined;
  let screen = before;
  for (let waited = 0; waited < CLEAR_REDRAW_WAIT_MS; waited += TYPED_BOX_POLL_MS) {
    await clock.sleep(TYPED_BOX_POLL_MS);
    screen = screenOf(await readScreen(terminal));
    if ((screen ? readInputArea(screen)?.drawn : undefined) !== shownBefore) return screen;
  }
  return screen;
}

/* The rows `line` takes in a box whose rows hold `width` columns, measured
   with displayWidth, wrapped greedily at spaces: a word goes on the row so
   far when it fits there after a space, and starts the next row when it
   doesn't. A word wider than a row is cut each time a row fills. A line
   takes one row at least. */
function wrappedRows(line: string, width: number): number {
  let rows = 1;
  let used = 0;
  line.split(' ').forEach((word, index) => {
    /* The line's first word starts the row; any other comes after a space. */
    const start = index === 0 ? 0 : used + 1;
    if (start + displayWidth(word) <= width) {
      used = start + displayWidth(word);
      return;
    }
    /* A word that doesn't fit starts the next row, unless it is the line's
       first, and is cut each time a row fills. */
    if (index > 0) rows += 1;
    used = 0;
    for (const ch of word) {
      if (used + displayWidth(ch) > width) {
        rows += 1;
        used = 0;
      }
      used += displayWidth(ch);
    }
  });
  return rows;
}

/* The most Ctrl+U presses that could take `written` out of a box on a
   screen `cols` columns wide. Claude Code 2.1.337's Ctrl+U deletes back to
   the start of the row the cursor is on, so each line takes a press for
   each row it takes in the box and one for its line break. The last line
   has none, which leaves a press to spare. Claude Code wraps the box's text
   at spaces, so a line of long words, such as URLs and paths, takes more
   rows than its width alone says. The rows here come from a greedy wrap at
   the prompt log's row width (rowWidth, wrappedRows), which is narrower
   than a row of Claude Code's box, and a greedy wrap never takes more rows
   on a wider row. So the count is at least the rows Claude Code draws each
   line in, and a box that holds only Cowork's words reads empty before the
   presses run out. */
function pressesFor(written: readonly WrittenPart[], cols: number): number {
  const width = rowWidth(cols);
  const lines = written.map((part) => part.text).join('').split('\n');
  return lines.reduce((presses, line) => presses + wrappedRows(line, width) + 1, 0);
}

/* Presses Ctrl+U while the box holds only a start of what Cowork wrote
   (readBoxWords), reading it again after each press, and answers whether
   it ended empty. A key of the user's since `mark`, a write the pty
   refused, anything else in the box, the most presses its words could take
   (pressesFor), or the presses' deadline stops it. The deadline comes
   ENTER_HOLD_MARGIN_MS after the typing's Enter hold (`holdEnterUntil`),
   less the report's call (CALL_TIMEOUT_MS), and a press whose redraw's
   wait (CLEAR_REDRAW_WAIT_MS) could end past it doesn't start. Claude Code
   2.1.348 draws a dialog's box under it only while the box holds text, so
   a dialog that took the box's place after a press over such a box
   (dialogOverTextShows) says the box is empty. When its own presses
   emptied the box, and only then, it tells the prompt log
   (coworkWordsPressedOut), which drops Cowork's words and presses only
   when no key of the user's and no Enter of Cowork's came after the words.
   Until then, Ctrl+U on words that wrap past one row reads as `edit` there
   (redirects.ts). A box that read empty before any press says nothing of
   where the words went, as when Claude Code hasn't drawn them yet. */
async function pressOutCoworkWords(
  terminal: PressOutTerminal, clock: TypingClock, mark: number, first: ScreenSnapshot | null, written: readonly WrittenPart[],
  holdEnterUntil: number,
): Promise<boolean> {
  let screen = first;
  /* A screen that couldn't be read shows no box to press in. */
  const pressesMax = first === null ? 0 : pressesFor(written, first.cols);
  const deadline = holdEnterUntil + ENTER_HOLD_MARGIN_MS - CALL_TIMEOUT_MS;
  for (let presses = 0; presses <= pressesMax; presses += 1) {
    const words = readBoxWords(screen, written);
    if (words === 'empty') {
      if (presses > 0) terminal.coworkWordsPressedOut();
      return true;
    }
    if (words === 'other' || terminal.typedSince(mark) || presses === pressesMax) return false;
    if (clock.now() + CLEAR_REDRAW_WAIT_MS > deadline) return false;
    const receipt = await terminal.write(CLEAR_LINE);
    if (receipt === false || receipt === 'unknown') return false;
    const pressed = screen;
    screen = await redrawnScreen(terminal, clock, screen);
    if (dialogOverTextShows(pressed) && screen !== null && dialogShows(screen) && !dialogOverTextShows(screen)) {
      terminal.coworkWordsPressedOut();
      return true;
    }
  }
  return false;
}

/* Takes Cowork's words back out of the box at once, and answers whether
   the box ended empty: after Responsive mode's interrupting Enter stopped a
   tray send's typing, after its Enter held past its bound for a tool that
   may ask (typeInto), and after a stop's wrap-up typing stopped with some of
   its text written (agent-stop.ts's typeStopPrompt). `mark` is the typing's,
   so a key of the user's since the typing began takes no press, and
   `holdEnterUntil` is its Enter hold, which sets the presses' deadline. */
export async function clearCoworkWordsNow(
  terminal: PressOutTerminal, clock: TypingClock, editorMode: EditorMode, mark: number, start: string, written: readonly WrittenPart[],
  holdEnterUntil: number,
): Promise<boolean> {
  if (!mayClearBox(editorMode, start)) return false;
  return pressOutCoworkWords(terminal, clock, mark, screenOf(await readScreen(terminal)), written, holdEnterUntil);
}

/* Takes Cowork's words back out of the box once a dialog no longer hides
   it: after the pty host refused Cowork's Enter (enter_refused), for a tray
   send and a stop's wrap-up alike, and after a dialog stopped a tray send's
   typing (typeInto). Answers whether the box ended empty with the verdict
   of the screen right after the stop, which names what stopped it. A
   dialog, as Claude Code 2.1.337 draws them, hides the box until the user
   answers it, so the screen is read every TYPED_BOX_POLL_MS while one
   shows, until the typing's Enter hold (`holdEnterUntil`), which also sets
   the presses' deadline. The user's keys while it showed went to the
   dialog, so the presses then count the keys from the read that showed the
   box again, after one more read, by which a key that came just before it
   drew. A box no dialog hid, as under Claude Code 2.1.348's dialog over a
   box that holds text, takes the presses at once, with no key of the
   user's since the typing began. `touched` says a key of the user's may have
   submitted some of the words: one that came after the box showed again, or
   any since the typing began when the box shows empty before Cowork's first
   press, since an Enter right after the dialog's answer can beat the read
   that shows the box. */
export async function clearOnceBoxShows(
  terminal: PressOutTerminal, clock: TypingClock, editorMode: EditorMode, mark: number, start: string, written: readonly WrittenPart[],
  holdEnterUntil: number,
): Promise<{ readonly cleared: boolean; readonly touched: boolean; readonly verdict: ScreenVerdict }> {
  let read = await readScreen(terminal);
  const verdict = verdictOf(read, editorMode);
  const hidden = (shown: ScreenRead) => shown.kind === 'read' && dialogShows(shown.screen) && !dialogOverTextShows(shown.screen);
  let shownFrom = mark;
  const ended = (cleared: boolean) => ({ cleared, touched: terminal.typedSince(shownFrom), verdict });
  if (!mayClearBox(editorMode, start)) return ended(false);
  if (!hidden(read)) return ended(await pressOutCoworkWords(terminal, clock, mark, screenOf(read), written, holdEnterUntil));
  while (hidden(read) && clock.now() < holdEnterUntil) {
    await clock.sleep(TYPED_BOX_POLL_MS);
    shownFrom = terminal.inputMark();
    read = await readScreen(terminal);
  }
  if (hidden(read)) return ended(false);
  await clock.sleep(TYPED_BOX_POLL_MS);
  const box = screenOf(await readScreen(terminal));
  if (readBoxWords(box, written) === 'empty') shownFrom = mark;
  return ended(await pressOutCoworkWords(terminal, clock, shownFrom, box, written, holdEnterUntil));
}

/* A typing's place in its terminal's turn (TypingTurns). */
export interface TurnSlot {
  /* An Enter went in, or may have, from a typing this one waited behind,
     which was still typing or reporting when this one asked for its turn. */
  afterEnter: boolean;
  /* This typing's own Enter went in, or may have. */
  entered: boolean;
}

/* Each terminal's typings, one at a time: a tray send and a stop's wrap-up
   (agent-stop.ts) never type into one terminal at once, and each learns
   whether an Enter went in from a typing it waited behind. Desktop main
   keeps one, which the tray sender and the agent stops share
   (launch-wiring.ts). */
export interface TypingTurns {
  /* Runs `type` once the typings before it into the session's terminal are
     done, with `slot.afterEnter` set from them. */
  take<T>(sessionId: string, slot: TurnSlot, type: () => Promise<T>): Promise<T>;
  /* The typing into the session's terminal now, a send's or a stop's
     wrap-up, which settles once it is done; undefined when none types. */
  current(sessionId: string): Promise<boolean> | undefined;
}

export function createTypingTurns(): TypingTurns {
  /* The typing into each terminal now, so the next waits, which settles to
     whether an Enter went in from it or a typing it waited behind. */
  const typing = new Map<string, Promise<boolean>>();
  return {
    async take<T>(sessionId: string, slot: TurnSlot, type: () => Promise<T>): Promise<T> {
      const before = typing.get(sessionId);
      const mine = (async () => {
        slot.afterEnter = (await before) ?? false;
        return type();
      })();
      const enteredBy = () => slot.afterEnter || slot.entered;
      const settled = mine.then(enteredBy, enteredBy);
      typing.set(sessionId, settled);
      try {
        return await mine;
      } finally {
        if (typing.get(sessionId) === settled) typing.delete(sessionId);
      }
    },
    current(sessionId: string): Promise<boolean> | undefined {
      return typing.get(sessionId);
    },
  };
}

/* The window's answer for a send the screen check held, queued or
   returned, with its detail and the blocker when one blocked it. */
function withScreenDetail(outcome: TraySendOutcome, verdict: ScreenVerdict | null): TraySendOutcome {
  if ((outcome.kind !== 'returned' && outcome.kind !== 'queued') || outcome.reason !== 'input_not_clear') return outcome;
  const screen: ScreenBlocker | undefined = verdict?.kind === 'blocked' ? verdict.blocker : undefined;
  return screen ? { ...outcome, detail: 'screen', screen } : { ...outcome, detail: 'screen' };
}

/* The blocker a needs_you or no_input_state hold keeps from the screen read
   that gave it, so the item's line names what shows in the agent's tab, such
   as a dialog. The sidecar gives those holds while the read carries no box,
   or for a wait the box can't answer for, such as a trust step or a usage
   limit, and agentListHold gives them over a blocker. Null for every other
   reason: an input_not_clear hold takes its blocker from the check that gave
   it. */
export function heldOnScreen(reason: SendHoldReason, blocker: ScreenBlocker | null): ScreenBlocker | null {
  return reason === 'needs_you' || reason === 'no_input_state' ? blocker : null;
}

/* The window's answer for a send that waits for `hold`, with all the hold
   carries. An answer with another reason stands as it is. */
function withHold(outcome: TraySendOutcome, hold: TrayHold): TraySendOutcome {
  return outcome.kind === 'queued' && outcome.reason === hold.reason ? { ...outcome, ...hold } : outcome;
}

/* The window's answer for a send the key counter held, queued with the
   counter's cause and what keeps Send now off. */
function withCause(outcome: TraySendOutcome, cause: InputHoldCause, off: SendNowOff | null): TraySendOutcome {
  if (outcome.kind !== 'queued' || outcome.reason !== 'input_not_clear') return outcome;
  return off === null ? { ...outcome, cause } : { ...outcome, cause, sendNowOff: off };
}

/* What a typing's reads saw that keeps the user's Send now from typing over
   the key counter's hold, on the terms typeInto lets the screen answer for
   it: text in the box; a writer not known to be idle, as the fresh list
   read doesn't read it idle, or neither the screen's turn nor the sidecar's
   answer does (`idle`); or something in the tab less than KEY_ECHO_MS ago
   (`keyAgeMs`, redirects.ts's keyAgeMs). */
function sendNowOffOf(verdict: ScreenVerdict, read: ClaudeAgentRead | null, idle: boolean, keyAgeMs: number): SendNowOff | null {
  if (verdict.kind === 'text') return 'box_text';
  if (read?.status !== 'idle' || !idle) return 'writer_busy';
  return keyAgeMs < KEY_ECHO_MS ? 'recent_key' : null;
}

/* The screen read a send, a retry, a release or a text record write posts
   for a hosted tab (TrayScreenRead): the turn the screen reads, and what the
   input box shows with nothing over it: `clear` when it is empty, and `text`
   when it holds text. The sidecar then answers the writer idle or working
   from the turn, whatever an open ask or the watch level says, but for a
   running Claude Code turn whose hooks aren't known to reach it, and the
   typing's own checks hold the send over a draft (typeInto). A blocker
   carries no box. Null when the screen reads neither. */
export function screenReadOf(sessionId: string, turn: TrayScreenTurn | null, verdict: ScreenVerdict): TrayScreenRead | null {
  if (verdict.kind !== 'blocked') return { session_id: sessionId, turn, box: verdict.kind };
  return turn && { session_id: sessionId, turn };
}

/* Whether the agent list shows the writer idle and waiting for nothing
   (SendContext.listedIdle). */
export function listedIdle(read: ClaudeAgentRead | null): boolean {
  return read?.status === 'idle' && read.waitingFor === null;
}

/* Whether the agent list reads busy what the sidecar answered idle while
   the screen, read after the list, reads the turn working or can't tell:
   the hooks missed a turn, or the list is behind. A screen that reads the
   turn idle says the list is behind. */
function listBusyOverIdle(
  read: ClaudeAgentRead | null, writerState: TraySendAnswer['writer_state'], screenTurn: TrayScreenTurn | null,
): boolean {
  return read?.status === 'busy' && writerState === 'idle' && screenTurn !== 'idle';
}

/* Why the agent list's read holds a send, or null when it doesn't. The list
   holds only where the screen shows something over the box: there a row
   that waits on the user (`waitingFor`) holds the send with `needs_you`,
   and a row that reads busy over the sidecar's idle answer
   (listBusyOverIdle) holds it with `no_input_state`. A box the screen reads
   clear (it shows, is empty and nothing covers it) takes the message
   whatever the list says, and the screen's own checks decide. Text in the
   box holds the send with `unsent_text` past this check, so Send anyway
   can type it. */
export function agentListHold(
  read: ClaudeAgentRead | null, writerState: TraySendAnswer['writer_state'], screenTurn: TrayScreenTurn | null, verdict: ScreenVerdict,
): 'needs_you' | 'no_input_state' | null {
  if (!read || verdict.kind !== 'blocked') return null;
  if (read.waitingFor !== null) return 'needs_you';
  return listBusyOverIdle(read, writerState, screenTurn) ? 'no_input_state' : null;
}

/* A take-back key's evidence when its own reads didn't find the message
   back in the box, from the screen right before the key, read with the
   message's known text (readTakeBackScreen): Up gives `queued` when the
   message showed queued, and Esc, Ctrl+C or Cowork's stop key gives `fresh`
   when the message's turn showed nothing and it queued nothing. Null when
   the screen couldn't tell, or showed what the key can't take back: an Esc
   or Ctrl+C on a queued message, which Claude Code then sends at once, or
   on a turn that showed something. */
export function takeBackEvidence(kind: 'up' | 'stop', before: TakeBackScreen): TrayTakeBackEvidence | null {
  if (kind === 'up') return before.queued ? 'queued' : null;
  return !before.queued && before.after === 'nothing' ? 'fresh' : null;
}

/* A send's take-back reports, from before its typing: the user's take-back
   keys the counter names, and the restores and stops the pty host's watch
   sees. */
interface TakeBackWatch {
  /* Reports each key, restore and stop of a send whose Enter went in, once
     the window's answer is in: those that came already, then each later
     one, until the sidecar closes the send for good. */
  follow(pageId: string): void;
  /* Drops the watch and every report it took, for a send the window gets as
     anything else. */
  drop(): void;
}

/* A report the take-back watch posts, in the order it came. A key carries
   how many restores came before it. */
type TakeBackReport =
  | { readonly kind: 'key'; readonly key: TakeBackKey; readonly restoresBefore: number }
  | { readonly kind: RestoreReportKind; readonly at: Date };

/* How a report ended: recorded, with the sidecar's answer when it could be
   read, or unrecorded on an answer that ends it. */
type ReportEnd = { readonly kind: 'recorded'; readonly answer: DeliveryAnswer | null } | { readonly kind: 'ended' };

/* What desktop main knows of a send its take-back watch follows, for the
   tab's cap (step 2): `open` from the typing until an answer or the open
   sends poll says otherwise, `returned` for one the sidecar returned that a
   resubmit may still read, and `turn_only` once the sidecar closed it for
   good while its message may still sit in the box or the queue (step 6). */
type WatchedAs = 'open' | 'returned' | 'turn_only';

interface TabWatch {
  as: WatchedAs;
  /* Ends the watch at once. */
  readonly end: () => void;
}

/* What the watch knows of a send from the sidecar's state for it, while it
   is not closed. */
function watchedAs(state: TraySendState): WatchedAs {
  return state === 'returned' ? 'returned' : 'open';
}

/* The states of the sends an open-sends list names, by id, or null when it
   can't be read. A page the sidecar no longer knows, as a purged page, has
   none: it answers the list with its not_found refusal. */
async function openSendsOf(response: Response): Promise<Map<string, TraySendState> | null> {
  const body = await readJson(response);
  if (response.ok) return openSendStates(body);
  return response.status === 404 && refusalOf(body) === 'not_found' ? new Map() : null;
}

/* The states of the sends an open-sends list's body names, by id, or null
   when it can't be read. */
function openSendStates(body: unknown): Map<string, TraySendState> | null {
  const sends = isRecord(body) ? body.sends : null;
  if (!Array.isArray(sends)) return null;
  const states = new Map<string, TraySendState>();
  for (const send of sends) {
    if (!isRecord(send) || !nonEmptyString(send.send_id) || !isOneOf(TRAY_SEND_STATES, send.state)) return null;
    states.set(send.send_id, send.state);
  }
  return states;
}

/* A take-back report's delivery: `taken_back` with its time and evidence. */
function takenBack(at: Date, evidence: TrayTakeBackEvidence | null): TrayDelivery {
  return { result: 'taken_back', reason: null, at: at.toISOString(), entered_at: null, evidence };
}

/* A send's place in its terminal's turn of typings (typeInTurn). Its
   afterEnter says an Enter from a typing it waited behind may have started
   a turn the sidecar's answer doesn't know of, so this send's writer_state
   may say idle of a writer that works on that Enter's prompt. */
interface TypingSlot extends TurnSlot {
  /* The monotonic clock's reading as the send was posted, at or before the
     sidecar's sending clock started for it. */
  readonly postedAt: number;
}

/* What the screen reads of one typing leave for its end: the verdict that
   stopped it, and the tool calls that waited on the last read
   (claude-screen.ts's waitingCalls). */
interface TypingStop {
  verdict: ScreenVerdict | null;
  calls: readonly string[];
}

/* The tool calls that held Cowork's Enter past its bound: whether a mark of
   theirs is still pending, and their names on the screen. */
interface EnterHolder {
  readonly pending: PendingTools;
  readonly calls: readonly string[];
}

/* One typing into a writer's tab, a tray send's or a text send's, under
   steps 2 to 5 of the module header. */
interface TypingJob {
  readonly sessionId: string;
  /* The harness the sidecar's answer names, which must be the tab's. */
  readonly harness: TrayWriterHarness;
  readonly writerState: 'idle' | 'working' | null;
  readonly askedSincePrompt: boolean;
  readonly recentPrompts: readonly TrayPrompt[];
  readonly parts: readonly TrayPart[];
  readonly sendAnyway: boolean;
  /* The sidecar that answered; once it restarted, nothing types. */
  readonly target: SidecarTarget;
  /* The user's Send now released it: the agent list's busy read holds
     nothing (step 4). */
  readonly sendNow: boolean;
  /* As TrayReleaseTyping.screenOverKeys. */
  readonly screenOverKeys: boolean;
  /* A new tray send's own typing, which waits behind any item the writer's
     queue holds by the time its turn comes, rather than one the queue
     released. */
  readonly fresh: boolean;
  /* A drain took the queued item this types: no Enter, and no write after
     the next. */
  readonly cancelled: () => boolean;
  /* As TrayReleaseTyping.writing. */
  readonly writing?: () => void;
  /* A tray send's id, page and whether the user's Send now released it, for
     its take-back watch (step 6) and its `written` report; null for a text
     send, which has neither. */
  readonly tray: { readonly sendId: string; readonly pageId: string; readonly sendNow: boolean } | null;
  /* TextTyping.planGo. */
  readonly planGo?: boolean;
  /* TextTyping.pastesImagePaths. */
  readonly pastesImagePaths?: boolean;
  /* Reports the delivery and answers from the report. `keyed` says Cowork's
     first key reached the terminal, or may have. */
  readonly deliver: (delivery: TrayDelivery, keyed: boolean) => Promise<TraySendOutcome>;
}

export function createTrayTyping(deps: TraySenderDeps): TrayTyping {
  const timeoutMs = deps.callTimeoutMs ?? CALL_TIMEOUT_MS;
  // Only a handoff this desktop returned may acknowledge the private chat's input.
  const antonReceipts = new Map<string, { sessionId: string; generation: SidecarTarget['generation']; attemptId: string; reporting: boolean }>();
  /* For each session, the calls that held Cowork's last Enter past its bound
     and whose words came back out, while they still wait (step 5). */
  const enterHolders = new Map<string, EnterHolder>();

  function post(path: string, body: unknown) {
    return callSidecar(deps, { method: 'POST', path, body, headers: { [FACTORY_SIGNED_IN_HEADER]: '1' }, timeoutMs });
  }

  /* Posts a delivery, again while no answer comes or the sidecar answers
     5xx. */
  async function postDelivery(sendId: string, delivery: TrayDelivery) {
    let sent = await post(trayDeliveryPath(sendId), delivery);
    for (let attempt = 1; attempt < DELIVERY_ATTEMPTS; attempt += 1) {
      if (sent.kind === 'no_sidecar' || (sent.kind === 'response' && sent.response.status < 500)) break;
      await deps.clock.sleep(DELIVERY_RETRY_MS);
      sent = await post(trayDeliveryPath(sendId), delivery);
    }
    return sent;
  }

  /* Posts a report after `written` (step 6) once, and again under the
     module header's rules until the sidecar records it or answers what ends
     it, while `retries` says the watch still follows the send as one the
     sidecar may hold open. Logs a diagnostic, with no text, at the first try
     no sidecar recorded, and at an answer that ends it. */
  async function postReport(sendId: string, delivery: TrayDelivery, retries: () => boolean): Promise<ReportEnd> {
    for (let wait = REPORT_RETRY_FIRST_MS; ; wait = Math.min(wait * 2, REPORT_RETRY_MAX_MS)) {
      const sent = await post(trayDeliveryPath(sendId), delivery);
      if (sent.kind === 'response' && sent.response.ok) {
        return { kind: 'recorded', answer: parseDeliveryAnswer(await readJson(sent.response)) };
      }
      const status = sent.kind === 'response' ? sent.response.status : null;
      if (status !== null && REPORT_END_STATUSES.has(status)) {
        diagnostic(LOGGER, 'WARNING', `factory_tray_${delivery.result}_refused`, { status });
        return { kind: 'ended' };
      }
      if (wait === REPORT_RETRY_FIRST_MS) diagnostic(LOGGER, 'WARNING', `factory_tray_${delivery.result}_not_recorded`, { status });
      if (!retries()) return { kind: 'ended' };
      await deps.clock.sleep(wait);
      if (!retries()) return { kind: 'ended' };
    }
  }

  /* The followed take-back watches, by send, each with its page, for the
     open-sends poll: `closed` says the sidecar closed the send for good, and
     `poll` lets a turn-only watch look at the screen again. */
  interface Followed {
    readonly pageId: string;
    readonly terminal: TypingTerminal;
    readonly watch: TabWatch;
    readonly closed: () => void;
    readonly poll: () => Promise<void>;
  }
  const followed = new Map<string, Followed>();
  /* Each terminal's take-back watches, by session and then by send in the
     order they started, for the tab's cap (step 2). */
  const watched = new Map<string, Map<string, TabWatch>>();
  let polling = false;

  /* Whether a tab can take one more take-back watch (step 2): fewer than
     OPEN_SENDS_MAX of its watches follow open sends, and its turn-only
     watches, oldest first, end to keep it under RESTORE_WATCHES_MAX. */
  function roomForWatch(sessionId: string): boolean {
    const tab = watched.get(sessionId);
    if (!tab) return true;
    if ([...tab.values()].filter((watch) => watch.as === 'open').length >= OPEN_SENDS_MAX) return false;
    for (const watch of [...tab.values()]) {
      if (tab.size < RESTORE_WATCHES_MAX) break;
      if (watch.as === 'turn_only') watch.end();
    }
    return tab.size < RESTORE_WATCHES_MAX;
  }

  /* Asks the sidecar for each followed page's sends that may still change
     every openSendsPollMs while any watch is followed: a send it no longer
     lists is closed for good, and a turn-only watch looks at the screen
     again. A watch whose terminal stopped running ends. */
  function pollOpenSends(): void {
    if (polling) return;
    polling = true;
    const pollMs = deps.openSendsPollMs ?? OPEN_SENDS_POLL_MS;
    const poll = async () => {
      for (const pageId of new Set([...followed.values()].map((watch) => watch.pageId))) {
        const listed = await callSidecar(deps, {
          method: 'GET', path: `${FACTORY_TRAY_SENDS_PATH}?page_id=${encodeURIComponent(pageId)}&open=true`, timeoutMs,
        });
        const open = listed.kind === 'response' ? await openSendsOf(listed.response) : null;
        for (const [sendId, watch] of [...followed]) {
          if (watch.pageId !== pageId) continue;
          if (!watch.terminal.running()) {
            watch.watch.end();
            continue;
          }
          const state = open?.get(sendId);
          if (open && state === undefined) watch.closed();
          else if (state !== undefined && watch.watch.as !== 'turn_only') watch.watch.as = watchedAs(state);
          if (watch.watch.as === 'turn_only') await watch.poll();
        }
      }
    };
    const next = () => {
      if (followed.size === 0) {
        polling = false;
        return;
      }
      setTimeout(() => {
        void poll().catch(() => diagnostic(LOGGER, 'WARNING', 'factory_tray_open_sends_poll_failed')).finally(next);
      }, pollMs).unref?.();
    };
    next();
  }

  /* Watches the writer's tab, from before the typing, for each key that may
     take the send's message back into the input, each restore and stop of
     it and its hooks row the pty host sees, under the module header's rules
     (step 6). A message the screen can't find arms no restore watch, and
     reports each key with no evidence. */
  function watchTakeBack(terminal: TypingTerminal, sessionId: string, sendId: string, message: ScreenMessage | null): TakeBackWatch {
    const queue: TakeBackReport[] = [];
    let pageId: string | null = null;
    let draining = false;
    let watching = true;
    let dropped = false;
    let keysOpen = true;
    let restores = 0;
    const unwatchKeys = terminal.watchTakeBack((key) => {
      if (key.kind !== 'other' && keysOpen) take({ kind: 'key', key, restoresBefore: restores });
    });
    const unwatchRestore = message ? terminal.watchRestore({ id: sendId, message }, (at, kind) => take({ kind, at })) : () => {};
    const tab = watched.get(sessionId) ?? new Map<string, TabWatch>();
    watched.set(sessionId, tab);
    const tabWatch: TabWatch = { as: 'open', end };
    tab.set(sendId, tabWatch);
    /* Stops watching: no key, restore, stop or hooks row of the send's comes
       in from here. The reports already taken still post. */
    function end(): void {
      if (!watching) return;
      watching = false;
      unwatchKeys();
      unwatchRestore();
      followed.delete(sendId);
      tab.delete(sendId);
      if (tab.size === 0 && watched.get(sessionId) === tab) watched.delete(sessionId);
    }
    /* The sidecar closed the send for good: the watch keeps reporting the
       message's prompt for the turns alone until it has left the box and
       the queue (step 6). */
    function closed(): void {
      if (!watching || tabWatch.as === 'turn_only') return;
      tabWatch.as = 'turn_only';
      void endOnceLeft().catch(() => diagnostic(LOGGER, 'WARNING', 'factory_tray_turn_watch_read_failed'));
    }
    async function endOnceLeft(): Promise<void> {
      if (!watching) return;
      if (!message || !terminal.running() || await messageLeft(terminal, message)) end();
    }
    function take(report: TakeBackReport): void {
      if (!watching) return;
      /* The box holds the message again, so a later key can take it back. */
      if (report.kind === 'restored') {
        restores += 1;
        keysOpen = true;
      }
      queue.push(report);
      if (pageId !== null && !draining) void drain();
    }
    /* A key's evidence from the screen right before it. A key on a turn
       that showed output with nothing queued can't take the message back,
       nor can any later key until a restore that came after it. */
    async function evidenceOf(report: Extract<TakeBackReport, { kind: 'key' }>): Promise<TrayTakeBackEvidence | null> {
      const { key } = report;
      if (!message || key.kind === 'other') return null;
      const shown = readTakeBackScreen(await key.screen.catch(() => null), message);
      if (!shown.queued && shown.after === 'output' && restores === report.restoresBefore) keysOpen = false;
      return takeBackEvidence(key.kind, shown);
    }
    async function deliveryOf(report: TakeBackReport): Promise<TrayDelivery> {
      if (report.kind === 'key') return takenBack(report.key.at, await evidenceOf(report));
      if (report.kind === 'restored' || report.kind === 'stopped') return takenBack(report.at, report.kind);
      return { result: report.kind, reason: null, at: report.at.toISOString(), entered_at: null, evidence: null };
    }
    /* A report posts again only while the watch follows the send as one
       the sidecar may hold open: not once it dropped or ended, nor once the
       sidecar closed the send for good (closed), as an answer or the open
       sends poll says. */
    const retries = () => watching && tabWatch.as !== 'turn_only';
    /* Posts the reports in the order they came, one at a time. */
    async function drain(): Promise<void> {
      draining = true;
      while (queue.length > 0 && !dropped) {
        const report = queue.shift()!;
        try {
          const delivery = await deliveryOf(report);
          if (dropped) break;
          const ended = await postReport(sendId, { ...delivery, recipient_session_id: sessionId }, retries);
          const answered = ended.kind === 'recorded' ? ended.answer : null;
          if (answered?.closed) closed();
          else if (answered && tabWatch.as !== 'turn_only') tabWatch.as = watchedAs(answered.state);
        } catch {
          diagnostic(LOGGER, 'WARNING', 'factory_tray_take_back_report_failed');
        }
      }
      draining = false;
    }
    return {
      drop() {
        end();
        dropped = true;
        queue.length = 0;
      },
      follow(page) {
        if (!watching) return;
        pageId = page;
        followed.set(sendId, { pageId: page, terminal, watch: tabWatch, closed, poll: endOnceLeft });
        pollOpenSends();
        if (!draining) void drain();
      },
    };
  }

  /* Whether Cowork's message has left the writer's box and queue, by two
     reads TYPED_BOX_POLL_MS apart: the box shows and doesn't hold it, no
     queued entry of it shows, and no UserPromptSubmit hooks row, whose
     prompt Claude Code may still put back. */
  async function messageLeft(terminal: TypingTerminal, message: ScreenMessage): Promise<boolean> {
    for (let read = 0; read < 2; read += 1) {
      if (read > 0) await deps.clock.sleep(TYPED_BOX_POLL_MS);
      const screen = screenOf(await readScreen(terminal));
      if (!screen || readBoxMessage(screen, message) !== 'not_held' || readTakeBackScreen(screen, message).queued
        || promptHooksShow(screen)) return false;
    }
    return true;
  }

  /* Posts the delivery to the sidecar running now, and answers the window
     from its answer. */
  async function deliver(answer: TraySendAnswer, delivery: TrayDelivery): Promise<TraySendOutcome> {
    return (await report(answer, delivery)).outcome;
  }

  /* deliver's answer, and whether a sidecar answered the delivery at all:
     no answer, a 5xx, or a sidecar that restarted after answering says
     nothing of what it recorded. */
  async function report(answer: TraySendAnswer, delivery: TrayDelivery): Promise<{ readonly outcome: TraySendOutcome; readonly answered: boolean }> {
    const named = { sendId: answer.send_id, agentName: answer.agent_name };
    /* Enter went in, so the message was typed whatever the sidecar answers. */
    const failed: TraySendOutcome = delivery.result === 'written'
      ? { kind: 'typed', ...named, state: typedStateOf(answer.writer_state, delivery) }
      : UNAVAILABLE;
    const sent = await postDelivery(answer.send_id, { ...delivery, recipient_session_id: answer.session_id });
    if (sent.kind !== 'response') return { outcome: failed, answered: false };
    const body = await readJson(sent.response);
    if (deps.sidecar()?.generation !== sent.target.generation || sent.response.status >= 500) return { outcome: failed, answered: false };
    if (!sent.response.ok) {
      const lost = delivery.reason === 'not_delivered' && sent.response.status === 404 && refusalOf(body) === 'not_found';
      return { outcome: lost ? { kind: 'returned', ...named, reason: 'not_delivered', staleNoteIds: [] } : failed, answered: true };
    }
    const state = parseDeliveryAnswer(body);
    if (!state) return { outcome: failed, answered: true };
    if (state.state === 'typed' || state.state === 'next_step') return { outcome: { kind: 'typed', ...named, state: state.state }, answered: true };
    /* The writer read or answered the send before this answer. */
    if (state.state === 'read' || state.state === 'answered') return { outcome: { kind: 'typed', ...named, state: 'typed' }, answered: true };
    /* The sidecar keeps a send held before any typing queued, with its
       reason. One held after Cowork's first key never queues. */
    const held = delivery.result === 'queued' && !delivery.after_keys
      ? holdReasonOf(state.reason) ?? holdReasonOf(delivery.reason) : null;
    if (state.state === 'queued' && held) return { outcome: { kind: 'queued', ...named, reason: held }, answered: true };
    if (state.state === 'returned' && delivery.result !== 'written') {
      const reason = state.reason ?? delivery.reason ?? 'tab_gone';
      return { outcome: { kind: 'returned', ...named, reason, ...(reason === 'unsent_text' && { draftSessionId: answer.session_id }), staleNoteIds: [] }, answered: true };
    }
    /* A send the sidecar flagged, as after a `tab_gone` report, keeps its
       notes out of the tray for the user's Retry. */
    if (state.state === 'needs_attention' && isOneOf(TRAY_ATTENTION_REASONS, state.reason)) {
      return { outcome: { kind: 'attention', ...named, reason: state.reason }, answered: true };
    }
    return { outcome: failed, answered: true };
  }

  /* Reports a typing that stopped after Cowork's first key reached the
     terminal. A hold there never queues the send (module header): its hold
     reason goes with `after_keys`, so the sidecar returns the send with that
     reason, as it did before the queue. Any other report, `not_delivered`
     for a box Cowork emptied included, goes as it is. */
  function deliverAfterKeys(answer: TraySendAnswer, delivery: TrayDelivery): Promise<TraySendOutcome> {
    const held = delivery.result === 'queued' && holdReasonOf(delivery.reason) !== null;
    return deliver(answer, held ? { ...delivery, after_keys: true } : delivery);
  }

  /* Waits while the window may hold an Enter of the user's in the tab, until
     `until` at the latest. */
  async function untilHeldSubmitLands(terminal: TypingTerminal, until = deps.clock.now() + HELD_SUBMIT_WAIT_MS): Promise<void> {
    if (!terminal.submitHeld()) return;
    diagnostic(LOGGER, 'INFO', 'factory_tray_waits_for_held_submit');
    while (terminal.submitHeld() && deps.clock.now() < until) await deps.clock.sleep(HELD_SUBMIT_POLL_MS);
  }

  /* What the page's writer's tab shows just before the send, or null when
     the list names no Claude Code or Codex writer. */
  async function writerScreen(pageId: string, to: TrayRecipientKind): Promise<WriterScreen | null> {
    const listed = await callSidecar(deps, {
      method: 'GET', path: `${FACTORY_TRAY_NOTES_PATH}?page_id=${encodeURIComponent(pageId)}`, timeoutMs,
    });
    if (listed.kind !== 'response' || !listed.response.ok) return null;
    const writer = readWriter(await readJson(listed.response), to);
    if (!writer || (writer.harness !== 'claude_code' && writer.harness !== 'codex_tab')) return null;
    return { sessionId: writer.sessionId, screen: await tabScreen(writer.sessionId, true) };
  }

  /* What the session's Claude Code or Codex tab shows (TabScreen). A tab
     this app doesn't host shows nothing, and one at Codex's trust step shows
     that step's dialog. Neither posts a screen read. */
  async function tabScreen(sessionId: string, logUnread: boolean): Promise<TabScreen> {
    const terminal = deps.terminal(sessionId);
    if (!terminal) {
      enterHolders.delete(sessionId);
      const trust = deps.trustStep(sessionId);
      return { turn: null, dialog: trust, clear: !trust, blocker: trust ? 'dialog' : null, boxText: false, toolWaits: false, unread: null };
    }
    /* A held Enter starts a turn the screen doesn't show yet. */
    await untilHeldSubmitLands(terminal);
    const read = await readScreen(terminal, logUnread);
    if (terminal.harness === 'codex_tab') {
      const verdict = codexVerdictOf(read);
      return {
        turn: screenReadOf(sessionId, readCodexTurn(screenOf(read)), verdict),
        dialog: verdict.kind === 'blocked' && verdict.blocker === 'dialog',
        clear: verdict.kind === 'clear',
        blocker: verdict.kind === 'blocked' ? verdict.blocker : null,
        boxText: verdict.kind === 'text',
        toolWaits: false,
        unread: read.kind === 'unread' ? read.reason : null,
      };
    }
    const editorMode = await terminal.editorMode();
    const verdict = verdictOf(read, editorMode);
    const turn = readScreenTurn(screenOf(read), editorMode);
    return {
      turn: screenReadOf(sessionId, turn, verdict),
      dialog: read.kind === 'read' && dialogShows(read.screen) && !rewindListShows(read.screen),
      clear: verdict.kind === 'clear',
      blocker: verdict.kind === 'blocked' ? verdict.blocker : null,
      boxText: verdict.kind === 'text',
      /* Only manual mode's footer says a turn ended. Under another one, a
         clear box with no turn on the screen leaves it to the agent list. */
      toolWaits: await enterHolderWaits(sessionId, read, turn === 'idle' || (turn === null && verdict.kind === 'clear')),
      unread: read.kind === 'unread' ? read.reason : null,
    };
  }

  /* Whether a call that held Cowork's last Enter in the session's tab past
     its bound still waits: its mark is pending, or its row still waits on
     the screen. One that no longer does is forgotten, so the same words on a
     later call's row hold nothing. A screen that can't be read keeps it. The
     writer's own calls ended with its turn once the screen shows no turn
     (`noTurnShows`) and the agent list reads it idle, whatever hook never
     came. */
  async function enterHolderWaits(sessionId: string, read: ScreenRead, noTurnShows: boolean): Promise<boolean> {
    const holder = enterHolders.get(sessionId);
    if (!holder) return false;
    if (read.kind === 'unread' || waitingCalls(read.screen).some((call) => holder.calls.includes(call))) return true;
    if (holder.pending.waiting() && noTurnShows && (await deps.readAgent(sessionId, false))?.status === 'idle') {
      holder.pending.writerTurnEnded();
    }
    if (holder.pending.waiting()) return true;
    enterHolders.delete(sessionId);
    return false;
  }

  /* The tab's screen once Claude Code's UserPromptSubmit hooks row (the
     `prompt_hooks` blocker) cleared: read again every TYPED_BOX_POLL_MS
     for PROMPT_HOOKS_WAIT_MS from the first read, and once more
     TYPED_BOX_POLL_MS after the row cleared, since Claude Code puts a
     prompt its hook blocked back in the box as the row clears. The last read
     while the row still shows. */
  async function readScreenPastPromptHooks(terminal: TypingTerminal, editorMode: EditorMode): Promise<ScreenRead> {
    const hooksRun = (read: ScreenRead) => {
      const verdict = verdictOf(read, editorMode);
      return verdict.kind === 'blocked' && verdict.blocker === 'prompt_hooks';
    };
    const until = deps.clock.now() + PROMPT_HOOKS_WAIT_MS;
    let read = await readScreen(terminal);
    if (!hooksRun(read)) return read;
    diagnostic(LOGGER, 'INFO', 'factory_tray_waits_for_prompt_hooks');
    while (deps.clock.now() < until) {
      await deps.clock.sleep(TYPED_BOX_POLL_MS);
      read = await readScreen(terminal);
      if (!hooksRun(read)) {
        await deps.clock.sleep(TYPED_BOX_POLL_MS);
        return readScreen(terminal);
      }
    }
    return read;
  }

  /* typeMessage's question before a later write or Enter, with the box
     after `start`, the box's text when the typing began, read against the
     parts written so far (readBoxWritten). A write needs a screen that
     nothing blocks and a box that shows a start of the parts, since Claude
     Code may not have drawn the last write yet. Enter, and a write of a
     long typed part after its first (`drawn`), need a screen that shows the
     typed words and a box that shows every part: it reads again every
     TYPED_BOX_POLL_MS, up to TYPED_BOX_WAIT_MS, while the box reads
     empty or shows only a start of them. Enter answers `hold` while the
     screen shows a tool call that may still ask (toolMayAsk). `stopped`
     keeps the verdict that stopped the typing, and the calls that waited on
     the last screen read. */
  function screenStep(terminal: TypingTerminal, editorMode: EditorMode, start: string, stopped: TypingStop) {
    return async (step: TypingStep, written: readonly WrittenPart[]): Promise<ScreenAnswer> => {
      const check = await checkTypedBox(async () => {
        const read = await readScreen(terminal);
        stopped.calls = waitingCalls(screenOf(read));
        return { screen: screenOf(read), verdict: verdictOf(read, editorMode) };
      }, step, start, written, deps.clock);
      if (check.answer === false) {
        stopped.verdict = check.verdict;
        const cause = !check.shows ? screenCause(check.verdict) : check.box === 'part' ? 'part_words' : 'other_words';
        diagnostic(LOGGER, 'INFO', `factory_tray_screen_stopped_${step}_${cause}`);
      }
      return check.answer;
    };
  }

  /* typeMessage's question before a Codex tab's Enter, the one step after
     its single paste (codex-screen.ts's checkCodexComposer). `stopped` keeps
     the verdict that stopped the typing. */
  function codexStep(terminal: TypingTerminal, stopped: Pick<TypingStop, 'verdict'>) {
    return async (step: TypingStep): Promise<ScreenAnswer> => {
      const check = await checkCodexComposer(async () => codexVerdictOf(await readScreen(terminal)), deps.clock);
      if (!check.answer) {
        stopped.verdict = check.verdict;
        diagnostic(LOGGER, 'INFO', `factory_tray_codex_screen_stopped_${step}_${screenCause(check.verdict)}`);
      }
      return check.answer;
    };
  }

  async function typeInto(given: TypingJob, slot: TypingSlot): Promise<TraySendOutcome> {
    /* A typing the quit cut short before Enter reports nothing: the
       sidecar's quit receipt returns the send with `restarted`. */
    const job: TypingJob = {
      ...given,
      deliver: (delivery, keyed) => (delivery.result !== 'written' && deps.quitting?.() ? Promise.resolve(UNAVAILABLE) : given.deliver(delivery, keyed)),
    };
    /* The sidecar restarted while this send waited: type nothing. */
    const restarted = () => deps.sidecar()?.generation !== job.target.generation;
    const notTyped = (delivery: TrayDelivery) => job.deliver(delivery, false);
    if (restarted()) return notTyped(queued('not_delivered'));
    /* A new send never types ahead of an older one, though the queue held
       none when the sidecar answered it: one may have joined while this
       send waited its turn. */
    const ahead = job.fresh ? deps.queue.waiting(job.sessionId) : null;
    if (ahead) return withHold(await notTyped(queued(ahead.reason)), ahead);
    /* The sidecar returns the notes of a send its clock ran out on, so one
       that waited this long types nothing. */
    if (deps.clock.now() - slot.postedAt > SENDING_WAIT_MAX_MS) {
      diagnostic(LOGGER, 'WARNING', 'factory_tray_send_waited_past_sending_clock');
      return notTyped(queued('not_delivered'));
    }
    const terminal = deps.terminal(job.sessionId);
    if (!terminal) return notTyped(TAB_GONE);
    /* The checks below key on the harness the tab runs, so an answer that
       names another can't turn them off. */
    if (job.harness !== terminal.harness) {
      diagnostic(LOGGER, 'WARNING', 'factory_tray_harness_mismatch');
      return notTyped(queued('not_delivered'));
    }
    /* Only a tray send takes a take-back watch. */
    if (job.tray && !roomForWatch(job.sessionId)) {
      diagnostic(LOGGER, 'INFO', 'factory_tray_open_sends_limit');
      return notTyped(queued('open_sends_limit'));
    }
    await untilHeldSubmitLands(terminal);
    const inputHold = await terminal.inputHold();
    if (inputHold) {
      diagnostic(LOGGER, 'INFO', `factory_tray_input_held_${inputHold}`);
      return notTyped(queued(inputHold === 'writer_paused' ? 'writer_paused' : 'input_not_clear'));
    }
    const editorMode = await terminal.editorMode();
    if (restarted()) return notTyped(queued('not_delivered'));
    const claude = terminal.harness === 'claude_code';
    /* Always a fresh read: a last poll can predate a dialog that opened
       since, or the answer that closed one, and the hooks can miss either. */
    const agentRead = claude ? await deps.readAgent(job.sessionId, true) : null;
    if (restarted()) return notTyped(queued('not_delivered'));
    /* The mark comes before the screen read, so a key during the read stops
       the typing before its first write, and a key before the mark had at
       least the mark's age to show on that read (SendContext.sinceMarkMs). */
    const mark = terminal.inputMark();
    const markedAt = deps.clock.now();
    const read = claude ? await readScreenPastPromptHooks(terminal, editorMode) : await readScreen(terminal);
    if (restarted()) return notTyped(queued('not_delivered'));
    /* No await from here to typeMessage's first check of the mark. */
    const turn = claude ? readScreenTurn(screenOf(read), editorMode) : readCodexTurn(screenOf(read));
    const screen = claude ? verdictOf(read, editorMode) : codexVerdictOf(read);
    /* An Enter of a send this one waited behind started a turn the
       sidecar's answer may not know of: the writer works. */
    const answered = slot.afterEnter ? 'working' : job.writerState;
    /* Send now types whatever the writer's turn, so the list's busy read
       holds nothing. The list holds only where the screen shows something
       over the box (agentListHold). */
    const listState = job.sendNow ? 'working' : answered;
    const held = agentListHold(agentRead, listState, turn, screen);
    if (held) {
      diagnostic(LOGGER, 'INFO', `factory_tray_agent_list_${held}`);
      const blocker = screen.kind === 'blocked' ? heldOnScreen(held, screen.blocker) : null;
      return withHold(await notTyped(queued(held)), { reason: held, ...(blocker && { screen: blocker }) });
    }
    /* A list that reads busy over the sidecar's idle answer, over a box with
       nothing over it, types: the writer works on a turn the hooks
       missed, as after an Enter this send waited behind. */
    const writerState = listBusyOverIdle(agentRead, answered, turn) ? 'working' : answered;
    /* The typing's own reads show a turn that the sidecar's idle answer
       missed, so the `written` report says the writer works. */
    const missedTurn = job.writerState === 'idle' && (turn === 'working' || listBusyOverIdle(agentRead, 'idle', turn));
    /* The writer is idle: the screen reads the turn idle, or can't tell and
       the sidecar answered idle with no busy list row over that answer, as
       after an interrupted turn under a footer with no idle sign. */
    const idle = turn === 'idle' || (turn === null && writerState === 'idle');
    /* A Codex tab's composer stands for its prompt (step 4). */
    const input = claude ? terminal.promptInput({
      askedSincePrompt: job.askedSincePrompt,
      editorMode,
      screenIdleClear: screen.kind === 'clear' && idle,
      screenGated: true,
      sinceMarkMs: deps.clock.now() - markedAt,
      recentPrompts: recentPromptsOf(job.recentPrompts),
      /* Send now on the key log's hold, which the screen answers for only
         while the agent list's fresh read shows the writer idle. */
      screenOverKeys: job.screenOverKeys && agentRead?.status === 'idle',
      listedIdle: listedIdle(agentRead),
    }) : { kind: screen.kind === 'text' ? 'draft' as const : 'clear' as const };
    if (input.kind === 'not_clear') {
      diagnostic(LOGGER, 'INFO', `factory_tray_input_not_clear_${input.cause}`);
      const delivered = await notTyped(queued('input_not_clear'));
      /* Only a Claude Code tab gives the counter's cause, since a Codex
         tab's composer stands for its prompt. The screen's blocker, when it
         shows one, and what else keeps Send now off go with it, so the
         queue offers Send now only where a click can type. */
      const held = claude ? withCause(delivered, input.cause, sendNowOffOf(screen, agentRead, idle, terminal.keyAgeMs())) : delivered;
      return screen?.kind === 'blocked' ? withScreenDetail(held, screen) : held;
    }
    if (input.kind === 'draft' && !job.sendAnyway) return notTyped(queued('unsent_text'));
    if (!screenAllowsStart(screen, job.sendAnyway)) {
      diagnostic(LOGGER, 'INFO', `factory_tray_input_not_clear_screen_${screenCause(screen)}`);
      return withScreenDetail(await notTyped(queued('input_not_clear')), screen);
    }
    /* A turn the sidecar's idle answer missed runs in a Claude Code tab whose
       hooks never reached desktop main, so nothing would hold Cowork's Enter
       off a permission dialog that opens (step 4). */
    if (claude && !job.sendNow && !job.sendAnyway && !terminal.hooksSeen() && (missedTurn || (slot.afterEnter && job.writerState === 'idle'))) {
      diagnostic(LOGGER, 'INFO', 'factory_tray_hookless_turn_runs');
      return notTyped(queued('no_input_state'));
    }
    /* A drain took the item before its first key. */
    if (job.cancelled()) return notTyped(queued('no_input_state'));
    job.writing?.();
    const holdEnterUntil = slot.postedAt + SIDECAR_SENDING_CLOCK_MS - ENTER_HOLD_MARGIN_MS;
    const planGo = !claude && job.planGo ? terminal.planGoCommand() : null;
    if (planGo !== null) {
      const held = await switchForPlanGo(terminal, planGo, mark, holdEnterUntil, job.cancelled);
      if (held) return notTyped(held);
    }
    /* The box's text before the typing: a Send anyway's draft, or ''. Only
       over an empty box does the message lose its leading white space
       (terminal-typing.ts); a Codex tab's one paste keeps it either way. */
    const start = claude ? boxStartOf(screenOf(read)) : '';
    const boxBefore: BoxBefore = start === '' ? 'empty' : 'draft';
    /* The message as the screen check reads it, from its parts as Cowork
       types them. */
    /* A Chat send's image paths go in as pastes, by the tab's own read
       folders (withImagePathsPasted). */
    const parts = job.pastesImagePaths ? withImagePathsPasted(job.parts, terminal.readFolders()) : job.parts;
    const message = claude ? screenMessage(writtenParts(parts, terminal.harness, boxBefore)) : null;
    const takeBack = job.tray ? watchTakeBack(terminal, job.sessionId, job.tray.sendId, message) : null;
    const stopped: TypingStop = { verdict: null, calls: [] };
    const screenAllows = claude ? screenStep(terminal, editorMode, start, stopped) : codexStep(terminal, stopped);
    const result = await typeMessage({
      parts, harness: terminal.harness, boxBefore, target: terminal, clock: deps.clock, mark, wallClock: deps.wallClock,
      /* A drain that took the item stops the typing before its next write
         and before Enter, with no await between this check and the write. */
      screenAllows: async (step, written) => {
        const allows = await screenAllows(step, written);
        return job.cancelled() ? false : allows;
      },
      holdEnterUntil,
    });
    const enterHeld = result.kind === 'stopped' && result.cause === 'enter_held';
    /* The calls that hold the Enter now, before any await. */
    const holder: EnterHolder | null = enterHeld ? { pending: terminal.pendingTools(), calls: stopped.calls } : null;
    if (enterHeld) diagnostic(LOGGER, 'INFO', 'factory_tray_enter_held_past_bound');
    if (result.kind === 'stopped' && result.cause === 'enter_refused') diagnostic(LOGGER, 'INFO', 'factory_tray_enter_refused');
    slot.entered = result.kind === 'submitted';
    /* Some of the message went in, or may have, or its Enter did: a hold
       from here never queues the send (module header), and a terminal gone
       now never keeps it for Resume. */
    const keyed = (result.kind === 'stopped' && result.wrote) || result.kind === 'submitted';
    if (result.kind === 'stopped' && terminal.stoppedSince(mark)) {
      takeBack?.drop();
      return stoppedByCowork(job, terminal, editorMode, result, claude ? start : null, holdEnterUntil);
    }
    /* A dialog stopped the typing, with no key of the user's: its open or
       close, which counts as a key, or the screen's `dialog` blocker. A
       stop before Cowork's first key, or a box Cowork empties again, holds
       the send as a menu does, so the send queues again (module header,
       step 5). */
    const byDialog = result.kind === 'stopped' && claude && !terminal.userKeysSince(mark)
      && (result.cause === 'user_input' || (result.cause === 'screen' && stopped.verdict?.kind === 'blocked' && stopped.verdict.blocker === 'dialog'));
    const back = byDialog && result.wrote
      ? await clearOnceBoxShows(userKeysOf(terminal), deps.clock, editorMode, mark, start, result.written, holdEnterUntil) : null;
    if (byDialog) {
      diagnostic(LOGGER, 'INFO', 'factory_tray_typing_stopped_by_dialog', { wrote: result.wrote, cleared: back?.cleared ?? false });
      if (!back || (back.cleared && !back.touched)) {
        takeBack?.drop();
        const delivered = await job.deliver(queued('input_not_clear'), false);
        const verdict = back ? back.verdict : stopped.verdict;
        return verdict ? withScreenDetail(delivered, verdict) : delivered;
      }
    }
    /* Responsive mode's "enter to interrupt and send" hint, which draws once
       Cowork's words are in the box of a working writer, stopped the typing:
       the user's next Enter there would stop the writer's turn and submit
       them, so they come back out. So do they when the Enter held past its
       bound for a tool that may ask, since the user's next Enter would
       submit them. That send then queues again, and the queue's checks hold
       it while the same call waits (TabScreen.toolWaits). */
    const interrupting = result.kind === 'stopped' && result.cause === 'screen'
      && stopped.verdict?.kind === 'blocked' && stopped.verdict.blocker === 'interrupting_enter';
    const cleared = claude && result.kind === 'stopped' && result.wrote && (interrupting || enterHeld)
      && await clearCoworkWordsNow(terminal, deps.clock, editorMode, mark, start, result.written, holdEnterUntil);
    /* A key of the user's since the typing began may have submitted some of
       the words, so that send comes back instead of typing twice. */
    if (holder && cleared && !terminal.userKeysSince(mark)) {
      enterHolders.set(job.sessionId, holder);
      takeBack?.drop();
      return withScreenDetail(await job.deliver(queued('input_not_clear'), false), { kind: 'blocked', blocker: 'tool_waits' });
    }
    /* The pty host refused the Enter, so the user's next Enter would submit
       the words: they come back out once no dialog hides the box. */
    const refusedAt = result.kind === 'stopped' && result.cause === 'enter_refused' && claude
      ? await clearOnceBoxShows(terminal, deps.clock, editorMode, mark, start, result.written, holdEnterUntil) : null;
    if (refusedAt) stopped.verdict = refusedAt.verdict;
    /* A writer whose input factory-m0 held while Cowork typed took none of
       the message, so the hold is why it holds. */
    const typingHold = result.kind === 'stopped' && result.cause === 'write_failed' && !result.wrote && terminal.running()
      ? await terminal.inputHold() : null;
    const ended = deliveryFor(result, terminal.running());
    const delivered = await job.deliver(typingHold === 'writer_paused' ? queued('writer_paused')
      : typingHold === 'keys_waiting' ? queued('input_not_clear')
        : ended.result === 'written' && missedTurn ? { ...ended, writer_state: 'working' } : ended, keyed);
    const detailed = result.kind === 'stopped' && (result.cause === 'screen' || result.cause === 'enter_held' || refusedAt)
      ? withScreenDetail(delivered, stopped.verdict) : delivered;
    const outcome = result.kind === 'stopped' && result.wrote && !cleared && !back?.cleared && !refusedAt?.cleared && detailed.kind === 'returned'
      ? { ...detailed, leftover: true as const } : detailed;
    if (result.kind === 'submitted' && outcome.kind === 'typed' && takeBack && job.tray) {
      takeBack.follow(job.tray.pageId);
      if (message && outcome.state === 'typed') {
        repeatWhileDialogHolds(
          job.tray.sendId, { ...written(result.enteredAt, job.tray.sendNow), recipient_session_id: job.sessionId }, terminal, message,
        );
      }
    } else {
      takeBack?.drop();
    }
    return outcome;
  }

  /* Moves a Codex tab that started in its agent's ask-first setting to the
     after-approval one before the approval's line (TextTyping.planGo). The
     command types as a message does, one paste and then Enter past the
     composer check, and the line follows once the screen reads the turn
     idle and the composer clear, as Codex 0.178.0 draws it once it took
     the command. Null once that holds; else the hold for the line, which
     typed nothing of its own. Codex keeps a command it refuses in the
     composer, which holds the line as any text there does. */
  async function switchForPlanGo(
    terminal: TypingTerminal, command: string, mark: number, holdEnterUntil: number, cancelled: () => boolean,
  ): Promise<TrayDelivery | null> {
    const screenAllows = codexStep(terminal, { verdict: null });
    const result = await typeMessage({
      parts: [{ kind: 'typed', text: command }], harness: 'codex_tab', boxBefore: 'empty', target: terminal, clock: deps.clock, mark,
      wallClock: deps.wallClock, holdEnterUntil, ownCommand: true,
      screenAllows: async (step) => {
        const allows = await screenAllows(step);
        return cancelled() ? false : allows;
      },
    });
    if (result.kind !== 'submitted') {
      diagnostic(LOGGER, 'INFO', `factory_tray_plan_go_${result.kind === 'stopped' ? result.cause : 'refused'}`);
      return queued('input_not_clear');
    }
    terminal.planGoTyped();
    for (const started = deps.clock.now(); deps.clock.now() - started < PLAN_GO_SETTLE_MS;) {
      await deps.clock.sleep(TYPED_BOX_POLL_MS);
      const read = await readScreen(terminal);
      if (readCodexTurn(screenOf(read)) === 'idle' && codexVerdictOf(read).kind === 'clear') return null;
    }
    diagnostic(LOGGER, 'INFO', 'factory_tray_plan_go_not_settled');
    return queued('input_not_clear');
  }

  /* Reports a send whose typing Cowork's own Stop for the writer cut short,
     after taking Cowork's words back out of the box where it can (module
     header, step 5). `start` is the box's text before the typing
     (boxStartOf), or null for a Codex tab, whose composer Cowork takes no
     words back out of. `holdEnterUntil` is the typing's Enter hold, which
     sets the presses' deadline (pressOutCoworkWords). */
  async function stoppedByCowork(
    job: TypingJob, terminal: TypingTerminal, editorMode: EditorMode, result: Extract<TypingResult, { kind: 'stopped' }>,
    start: string | null, holdEnterUntil: number,
  ): Promise<TraySendOutcome> {
    diagnostic(LOGGER, 'INFO', 'factory_tray_typing_stopped_by_cowork');
    const cleared = !result.wrote || (start !== null && await clearCoworkWords(terminal, editorMode, start, result.written, holdEnterUntil));
    if (!terminal.running()) return job.deliver(TAB_GONE, result.wrote);
    const delivered = await job.deliver(queued(cleared ? 'not_delivered' : 'input_not_clear'), result.wrote);
    if (delivered.kind !== 'returned') return delivered;
    return cleared ? { ...delivered, detail: 'stopped' } : { ...delivered, detail: 'stopped', leftover: true };
  }

  /* The screen once Cowork's stop could have put the stopped turn's prompt
     back, read every TYPED_BOX_POLL_MS: the first read whose box has read
     the same for STOP_SETTLED_MS, once that turn showed something, after
     which Claude Code puts nothing back, or once the box changed, as the
     put-back drew. A turn that showed nothing can put its prompt back up to
     STOP_PUT_BACK_MS late, so an unchanged box reads on until then. Null
     when the box still changed in the last STOP_SETTLED_MS of that. */
  async function putBackScreen(terminal: TypingTerminal): Promise<ScreenSnapshot | null> {
    const started = deps.clock.now();
    let screen: ScreenSnapshot | null = null;
    let drawn: string | null | undefined;
    let changedAt = started;
    let changed = false;
    let putBackMayCome: boolean | undefined;
    while (deps.clock.now() - started < STOP_PUT_BACK_MS) {
      await deps.clock.sleep(TYPED_BOX_POLL_MS);
      screen = screenOf(await readScreen(terminal));
      putBackMayCome ??= readTakeBackScreen(screen, null).after !== 'output';
      const now = screen ? (readInputArea(screen)?.drawn ?? null) : null;
      if (drawn !== undefined && now !== drawn) {
        changedAt = deps.clock.now();
        changed = true;
      }
      drawn = now;
      if ((changed || !putBackMayCome) && deps.clock.now() - changedAt >= STOP_SETTLED_MS) return screen;
    }
    return deps.clock.now() - changedAt >= STOP_SETTLED_MS ? screen : null;
  }

  /* Takes Cowork's words back out of the box after Cowork's Stop, once the
     stopped turn's prompt could have come back (putBackScreen), and answers
     whether the box ended empty. A box still drawing the stop's put-back
     takes no press, and neither does one mayClearBox rules out. */
  async function clearCoworkWords(
    terminal: TypingTerminal, editorMode: EditorMode, start: string, written: readonly WrittenPart[], holdEnterUntil: number,
  ): Promise<boolean> {
    if (!mayClearBox(editorMode, start)) return false;
    /* Cowork's own stop key counts as a key since the typing's mark. */
    const mark = terminal.inputMark();
    const screen = await putBackScreen(terminal);
    return screen !== null && pressOutCoworkWords(terminal, deps.clock, mark, screen, written, holdEnterUntil);
  }

  /* Posts the same `written` again every WRITTEN_REPEAT_MS while the screen
     shows Cowork's message waiting in a hookless dialog and the sidecar
     answers the send `typed` (module header, step 5a). */
  function repeatWhileDialogHolds(sendId: string, delivery: TrayDelivery, terminal: TypingTerminal, message: ScreenMessage): void {
    void (async () => {
      for (let repeat = 0; repeat < WRITTEN_REPEATS_MAX; repeat += 1) {
        await deps.clock.sleep(WRITTEN_REPEAT_MS);
        if (!terminal.running() || !dialogHoldsSend(screenOf(await terminal.screen()), message)) return;
        diagnostic(LOGGER, 'INFO', 'factory_tray_written_repeated');
        const sent = await postDelivery(sendId, delivery);
        const answer = sent.kind === 'response' && sent.response.ok ? parseDeliveryAnswer(await readJson(sent.response)) : null;
        if (answer?.state !== 'typed') return;
      }
    })().catch(() => diagnostic(LOGGER, 'WARNING', 'factory_tray_written_repeat_failed'));
  }

  /* Types the job once the typings before it into the same terminal, a
     send's or a stop's wrap-up, are done (TypingTurns), and tells the next
     whether an Enter went in from this one or one it waited behind. `after`
     runs in the job's own turn, on its outcome, before the next starts. */
  function typeInTurn(
    job: TypingJob, postedAt: number, after: (outcome: TraySendOutcome) => TraySendOutcome = (outcome) => outcome,
  ): Promise<TraySendOutcome> {
    const slot: TypingSlot = { postedAt, afterEnter: false, entered: false };
    return deps.typingTurns.take(job.sessionId, slot, async () => after(await typeInto(job, slot)));
  }

  /* A tray send's typing job: its delivery reports go to the tray's
     delivery route, a hold after Cowork's first key returns it
     (deliverAfterKeys), and the user's Send now marks its `written`
     report. */
  function trayJob(
    answer: TraySendAnswer, target: SidecarTarget, pageId: string,
    how: {
      readonly sendAnyway: boolean; readonly sendNow: boolean; readonly screenOverKeys: boolean; readonly fresh: boolean;
      readonly cancelled: () => boolean; readonly writing?: () => void;
    },
  ): TypingJob {
    const { sendAnyway, sendNow, screenOverKeys, fresh, cancelled, writing } = how;
    return {
      sessionId: answer.session_id, harness: answer.harness, writerState: answer.writer_state,
      askedSincePrompt: answer.asked_since_prompt, recentPrompts: answer.recent_prompts, parts: answer.parts,
      sendAnyway, target, sendNow, screenOverKeys, fresh, cancelled, writing,
      tray: { sendId: answer.send_id, pageId, sendNow },
      deliver: (delivery, keyed) => {
        const reported: TrayDelivery = sendNow && delivery.result === 'written' ? { ...delivery, send_now: true } : delivery;
        return keyed ? deliverAfterKeys(answer, reported) : deliver(answer, reported);
      },
    };
  }

  /* Types a text send's text as one typed part. Its typing reports nothing
     to the sidecar: the job's deliver only names what the report would be,
     and the send queue writes the send record from the result. */
  async function typeText(typing: TextTyping): Promise<TextTypingResult> {
    const report: { delivery: TrayDelivery | null; keyed: boolean } = { delivery: null, keyed: false };
    const named = { sendId: typing.recordId, agentName: typing.agentName };
    const outcome = await typeInTurn({
      sessionId: typing.sessionId, harness: typing.harness, writerState: typing.writerState,
      askedSincePrompt: typing.askedSincePrompt, recentPrompts: typing.recentPrompts, parts: [{ kind: 'typed', text: typing.text }],
      sendAnyway: typing.sendAnyway, target: typing.target,
      sendNow: typing.sendNow, screenOverKeys: typing.screenOverKeys, fresh: false, cancelled: typing.cancelled, writing: typing.writing,
      tray: null,
      ...(typing.planGo && { planGo: true }),
      ...(typing.pastesImagePaths && { pastesImagePaths: true }),
      deliver: async (delivery, keyed) => {
        report.delivery = delivery;
        report.keyed = keyed;
        if (delivery.result === 'written') return { kind: 'typed', ...named, state: typedStateOf(typing.writerState, delivery) };
        const held = delivery.result === 'queued' && !keyed ? holdReasonOf(delivery.reason) : null;
        if (held) return { kind: 'queued', ...named, reason: held };
        return { kind: 'returned', ...named, reason: delivery.reason ?? 'tab_gone', staleNoteIds: [] };
      },
    }, typing.postedAt);
    const { delivery, keyed } = report;
    if (outcome.kind === 'typed' && outcome.state !== 'read' && delivery?.entered_at) {
      return {
        kind: 'typed', state: outcome.state, enteredAt: delivery.entered_at, ...(delivery.writer_state && { writerState: delivery.writer_state }),
      };
    }
    if (outcome.kind === 'queued') {
      return {
        kind: 'held', reason: outcome.reason, ...(outcome.screen && { screen: outcome.screen }), ...(outcome.cause && { cause: outcome.cause }),
        ...(outcome.sendNowOff && { sendNowOff: outcome.sendNowOff }),
      };
    }
    if (keyed) return { kind: 'stopped', leftover: outcome.kind === 'returned' && outcome.leftover === true };
    return delivery?.result === 'tab_gone' ? { kind: 'tab_gone' } : { kind: 'not_typed' };
  }

  /* Keeps a held send in the writer's queue once the session's typing in
     flight, a send's or a stop's wrap-up, is done, so a send that waited
     behind it joins after any send that typing holds. `holdOf` reads what
     the send waits for then. */
  async function joinInTurn(answer: TraySendAnswer, request: SendFor, fence: JoinFence, holdOf: () => TrayHold): Promise<TraySendOutcome> {
    await deps.typingTurns.current(answer.session_id);
    const outcome = { kind: 'queued' as const, sendId: answer.send_id, agentName: answer.agent_name, ...holdOf() };
    deps.queue.join(joinOf(answer, request, outcome), fence);
    return outcome;
  }

  /* Types a new send the sidecar answered `to_type`, or holds it behind the
     older items of the writer's queue for what the oldest waits for, and
     keeps it in the queue when it comes to `queued`. A hold report no
     sidecar answered still joins: the send may sit `queued` in the
     sidecar, and the queue's next check drops it when it doesn't. */
  async function sendToType(
    answer: TraySendAnswer, target: SidecarTarget, request: SendFor, postedAt: number, fence: JoinFence,
  ): Promise<TraySendOutcome> {
    /* A hold before Cowork's first key, which queues even when no sidecar
       answered its report. */
    const reportHold = async (delivery: TrayDelivery): Promise<TraySendOutcome> => {
      const reported = await report(answer, delivery);
      const hold = reported.answered ? null : holdReasonOf(delivery.reason);
      return hold ? { kind: 'queued', sendId: answer.send_id, agentName: answer.agent_name, reason: hold } : reported.outcome;
    };
    const ahead = deps.queue.waiting(answer.session_id);
    if (ahead) {
      const outcome = withHold(await reportHold(queued(ahead.reason)), ahead);
      return outcome.kind === 'queued' ? joinInTurn(answer, request, fence, () => outcome) : outcome;
    }
    const job = trayJob(answer, target, request.pageId, {
      sendAnyway: request.sendAnyway && request.confirmedSessionId === answer.session_id, sendNow: false, screenOverKeys: false, fresh: true,
      cancelled: () => false,
    });
    /* The send joins in its typing's own turn, so a send that waits behind
       this typing joins after it. */
    return typeInTurn({
      ...job,
      deliver: (delivery, keyed) => (delivery.result === 'queued' && !keyed ? reportHold(delivery) : job.deliver(delivery, keyed)),
    }, postedAt, (outcome) => {
      if (outcome.kind === 'queued') deps.queue.join(joinOf(answer, request, outcome), fence);
      return outcome;
    });
  }

  /* A send's answer, from the send route or the retry route, under the
     module header's steps: `to_type` types, `queued` joins the writer's
     queue, and `held` or a 422 refusal gives the notes back. `sendId` is the
     send a refusal returns, null for a new send, which the sidecar made only
     once it answered 200. `read` is the writer's screen the post carried. */
  async function onAnswer(
    sent: { readonly response: Response; readonly target: SidecarTarget }, json: unknown, request: SendFor, sendId: string | null,
    postedAt: number, fence: JoinFence, read: WriterScreen | null,
  ): Promise<TraySendOutcome | AntonTrayHandoff> {
    const { response, target } = sent;
    if (response.ok && isRecord(json) && (json.harness === 'anton' || json.harness === 'codex_engine')) {
      if (deps.sidecar()?.generation !== target.generation) return UNAVAILABLE;
      const outcome = nativeHandoff(json, request.pageId);
      if (outcome.kind === 'anton') {
        for (const [id, receipt] of antonReceipts) if (receipt.generation !== target.generation) antonReceipts.delete(id);
        antonReceipts.set(outcome.sendId, { sessionId: outcome.conversationId, generation: target.generation,
          attemptId: outcome.attemptId, reporting: false });
      }
      return outcome;
    }
    const answer = response.status === 200 ? parseTraySendAnswer(json) : null;
    /* A send to an ended writer typed nothing and waits on the user's go. */
    if (answer?.delivered === 'proposed') return proposedOf(answer) ?? UNAVAILABLE;
    /* The sidecar made a send to type, so a delivery accounts for it, even
       to a sidecar that restarted since. */
    if (answer?.delivered === 'to_type') return sendToType(answer, target, request, postedAt, fence);
    /* The sidecar holds the send with its parts, and the writer's queue
       keeps it, even when that sidecar restarted since: its next check asks
       the sidecar running then. Behind an older item it waits for what that
       item waits for, and otherwise for the sidecar's reason, with what the
       screen showed when the read was of that writer's tab. */
    const held = answer?.delivered === 'queued' ? holdReasonOf(answer.reason) : null;
    if (answer && held) {
      const blocker = read?.sessionId === answer.session_id ? heldOnScreen(held, read.screen.blocker) : null;
      return joinInTurn(answer, request, fence, () => deps.queue.waiting(answer.session_id) ?? { reason: held, ...(blocker && { screen: blocker }) });
    }
    if (deps.sidecar()?.generation !== target.generation) return UNAVAILABLE;
    if (answer) {
      return answer.reason
        ? { kind: 'returned', sendId: answer.send_id, agentName: answer.agent_name, reason: answer.reason, ...(answer.reason === 'unsent_text' && { draftSessionId: answer.session_id }), staleNoteIds: [] }
        : UNAVAILABLE;
    }
    /* The sidecar answers it with 409 (tray_routes.py's REFUSAL_STATUS), and
       the code alone names it. */
    if (!response.ok && refusalOf(json) === 'page_check_failed') return PAGE_CHECK_FAILED;
    if (response.status !== 422) return UNAVAILABLE;
    const reason = response.headers.get(REASON_HEADER);
    if (!isOneOf(TRAY_SEND_REFUSALS, reason)) return UNAVAILABLE;
    const stale = reason === 'stale_passage' ? staleNoteIds(json) : [];
    if (!stale) return UNAVAILABLE;
    return { kind: 'returned', sendId, agentName: null, reason, staleNoteIds: stale };
  }

  const replyAttempts = new Map<string, { id: string; postedAt: number }>();
  const pendingReplies = new Map<string, ReturnType<TraySender>>();

  const send: TraySender = request => {
    const fence = deps.queue.fence();
    if (!request.threadReply) return sendRequest(request, fence, null);
    const key = JSON.stringify([fence.scope, fence.switches, request.pageId, request.threadReply.request_id]);
    // Each caller still gets its own validated receipt if its payload differs.
    // Only one main-process attempt can accept this handoff at a time.
    const previous = pendingReplies.get(key);
    const dispatch = () => sendRequest(request, fence, key);
    const operation = (previous ? previous.then(dispatch, dispatch) : dispatch()).finally(() => {
      if (pendingReplies.get(key) === operation) pendingReplies.delete(key);
    });
    pendingReplies.set(key, operation);
    return operation;
  };

  async function sendRequest(request: TraySendIpcRequest, fence: JoinFence, key: string | null): ReturnType<TraySender> {
    const to = request.threadReply?.to ?? request.to ?? 'writer';
    const read = await writerScreen(request.pageId, to);
    const generation = deps.sidecar()?.generation;
    if (key && (!generation || deps.queue.fence().switches !== fence.switches || deps.queue.fence().scope !== fence.scope)) return UNAVAILABLE;
    // Keep the original clock through an explicit retry too: receiving the
    // lost response must never extend a hosted send's safe typing window.
    const attempt = key ? replyAttempts.get(key) ?? { id: (deps.newAttemptId ?? newReleaseAttemptId)(), postedAt: deps.clock.now() } : null;
    if (key && attempt) replyAttempts.set(key, attempt);
    const body: TraySendRequest = {
      page_id: request.pageId, to, notes: request.notes, screen: read?.screen.turn ?? null,
      ...(request.threadReply && { thread_reply: { ...request.threadReply, handoff_attempt: attempt?.id } }),
      ...(request.intent && { intent: request.intent }), ...(request.summary != null && { summary: request.summary }),
    };
    /* At or before the sidecar's sending clock starts for the send. */
    const postedAt = attempt?.postedAt ?? deps.clock.now();
    const response = await postHandoff(FACTORY_TRAY_SEND_PATH, body, Boolean(attempt), generation);
    if (!response) return UNAVAILABLE;
    const { sent, json } = response;
    if (request.threadReply && sent.response.ok && isRecord(json) && json.delivered === 'already_dispatched'
      && nonEmptyString(json.send_id) && json.reason === null && Array.isArray(json.parts) && !json.parts.length
      && deps.sidecar()?.generation === sent.target.generation) {
      if (key) replyAttempts.delete(key);
      return { kind: 'already_dispatched', sendId: json.send_id };
    }
    if (key) {
      if (sent.response.ok && !(parseTraySendAnswer(json) || (isRecord(json) && nativeHandoff(json, request.pageId).kind !== 'failed'))) return UNAVAILABLE;
      // From here main owns the accepted handoff. Even if the renderer loses its
      // acknowledgement, its next attempt must not type or join the queue again.
      replyAttempts.delete(key);
      if (sent.response.status === 409 && refusalOf(json) === 'request_conflict') {
        return { kind: 'returned', sendId: null, agentName: null, reason: 'stale_passage', staleNoteIds: [] };
      }
    }
    const forSend: SendFor = {
      pageId: request.pageId, noteCount: request.threadReply ? 1 : request.notes.length,
      sendAnyway: request.sendAnyway, confirmedSessionId: request.confirmedSessionId,
    };
    return onAnswer(sent, json, forSend, null, postedAt, fence, read);
  }

  async function postHandoff(path: string, body: TraySendRequest | TrayRetry, recover: boolean, generation: string | undefined) {
    let sent = await post(path, body);
    let json = sent.kind === 'response' ? await readJson(sent.response) : null;
    for (let attempt = 1; recover && attempt < DELIVERY_ATTEMPTS; attempt += 1) {
      if (sent.kind === 'no_sidecar' || (sent.kind === 'response' && sent.response.status < 500
        && (!sent.response.ok || json != null))) break;
      await deps.clock.sleep(DELIVERY_RETRY_MS);
      if (!generation || deps.sidecar()?.generation !== generation) return null;
      sent = await post(path, body);
      json = sent.kind === 'response' ? await readJson(sent.response) : null;
    }
    if (sent.kind !== 'response' || sent.response.status >= 500 || (recover && deps.sidecar()?.generation !== generation)) return null;
    return { sent, json };
  }

  /* Each send's Retry attempt whose answer never came, or came unread,
     which its next Retry names again (module header). */
  const retryAttempts = new Map<string, string>();

  /* Retry and Ask again type the send again to its writer, Send to the
     coordinator moves it to the coordinator, and a reopen sends a Proposed
     send's notes to its writer on the recorded go. */
  type SendAgainRoute = { readonly kind: 'retry' | 'reopen'; readonly sessionId: string } | { readonly kind: 'transfer' };

  async function retryOrTransfer(request: TrayTransferIpcRequest, route: SendAgainRoute): Promise<TrayReopenSendOutcome | AntonTrayHandoff> {
    const fence = deps.queue.fence();
    const retrySession = route.kind === 'transfer' ? null : route.sessionId;
    const path = route.kind === 'retry' ? trayRetryPath(request.sendId)
      : route.kind === 'reopen' ? trayReopenPath(request.sendId) : trayCoordinatorPath(request.sendId);
    const attemptId = retryAttempts.get(path) ?? (deps.newAttemptId ?? newReleaseAttemptId)();
    retryAttempts.set(path, attemptId);
    const read = retrySession
      ? { sessionId: retrySession, screen: await tabScreen(retrySession, true) } : await writerScreen(request.pageId, 'coordinator');
    const body: TrayRetry = { screen: read?.screen.turn ?? null, attempt_id: attemptId, notes: request.notes };
    const postedAt = deps.clock.now();
    const generation = deps.sidecar()?.generation;
    const response = await postHandoff(path, body, !retrySession, generation);
    if (!response || deps.sidecar()?.generation !== generation) return UNAVAILABLE;
    const { sent, json } = response;
    if (sent.response.ok && isRecord(json) && json.delivered === 'already_dispatched'
      && json.send_id === request.sendId && json.reason === null && Array.isArray(json.parts) && !json.parts.length) {
      retryAttempts.delete(path);
      return { kind: retrySession ? 'already_retried' : 'already_transferred' };
    }
    const answered = sent.response.ok && isRecord(json) && (parseTraySendAnswer(json) || nativeHandoff(json, request.pageId).kind !== 'failed')
      ? json : null;
    if (sent.response.ok && !answered) return UNAVAILABLE;
    retryAttempts.delete(path);
    /* An answer for another send types nothing. */
    if (answered && answered.send_id !== request.sendId) {
      diagnostic(LOGGER, 'WARNING', 'factory_tray_retry_names_another_send');
      return UNAVAILABLE;
    }
    const refusal = refusalOf(json);
    if ((sent.response.status === 409 && refusal === 'send_not_retryable') || (sent.response.status === 404 && refusal === 'not_found')) {
      return { kind: 'not_retryable' };
    }
    if (route.kind === 'reopen' && sent.response.status === 409
      && (refusal === 'reopen_unavailable' || refusal === 'go_used' || refusal === 'branch_not_held'
        || refusal === 'skill_unavailable' || refusal === 'team_sources_unreadable' || refusal === 'checkout_unavailable')) {
      return { kind: 'reopen_refused', reason: refusal };
    }
    const forRetry: SendFor = { pageId: request.pageId, noteCount: request.noteCount, sendAnyway: false };
    return onAnswer(sent, json, forRetry, request.sendId, postedAt, fence, read);
  }

  /* Only the reopen route refuses a go, so Retry and Send to the
     coordinator never get one. */
  async function notReopen(outcome: Promise<TrayReopenSendOutcome | AntonTrayHandoff>): Promise<TrayRetryOutcome | AntonTrayHandoff> {
    const settled = await outcome;
    return settled.kind === 'reopen_refused' ? UNAVAILABLE : settled;
  }

  const transfers = new Map<string, Promise<TrayRetryOutcome | AntonTrayHandoff>>();
  function transfer(request: TrayTransferIpcRequest) {
    const pending = transfers.get(request.sendId);
    if (pending) return pending;
    const operation = notReopen(retryOrTransfer(request, { kind: 'transfer' })).finally(() => transfers.delete(request.sendId));
    transfers.set(request.sendId, operation);
    return operation;
  }

  return {
    send,
    retry: request => notReopen(retryOrTransfer(request, { kind: 'retry', sessionId: request.sessionId })),
    transfer,
    reopenSend: request => retryOrTransfer(request, { kind: 'reopen', sessionId: request.sessionId }),
    async antonReceipt(receipt) {
      const grant = antonReceipts.get(receipt.sendId);
      if (!grant || grant.reporting || grant.sessionId !== receipt.sessionId || grant.attemptId !== receipt.attemptId
        || grant.generation !== deps.sidecar()?.generation) return;
      grant.reporting = true;
      const delivery = receipt.result === 'written' ? written((deps.wallClock?.() ?? new Date()).toISOString()) : queued('not_delivered');
      await postReport(receipt.sendId, { ...delivery, recipient_session_id: receipt.sessionId, anton_attempt_id: grant.attemptId },
        () => !deps.quitting?.() && deps.sidecar()?.generation === grant.generation && antonReceipts.get(receipt.sendId) === grant);
      if (antonReceipts.get(receipt.sendId) === grant) antonReceipts.delete(receipt.sendId);
    },
    screen: (sessionId) => tabScreen(sessionId, false),
    typeTray: ({ answer, target, pageId, sendAnyway, sendNow, screenOverKeys, postedAt, cancelled, writing }) =>
      typeInTurn(trayJob(answer, target, pageId, { sendAnyway, sendNow, screenOverKeys, fresh: false, cancelled, writing }), postedAt),
    typeText,
  };
}

/* The screen of a send's writer as the post read it, with the session of the
   tab, since the sidecar may answer for another writer. */
interface WriterScreen {
  readonly sessionId: string;
  readonly screen: TabScreen;
}

/* What a send's typing and its queue item take from the window's request:
   the page, how many notes the send carries, and the user's Send anyway,
   which a Retry never picks. */
interface SendFor {
  readonly confirmedSessionId?: string;
  readonly pageId: string;
  readonly noteCount: number;
  readonly sendAnyway: boolean;
}

/* A queued send as it joins the writer's queue. */
function joinOf(answer: TraySendAnswer, request: SendFor, outcome: Extract<TraySendOutcome, { kind: 'queued' }>): TrayJoin {
  return {
    sendId: answer.send_id, sessionId: answer.session_id, agentName: answer.agent_name, pageId: request.pageId,
    noteCount: request.noteCount, reason: outcome.reason, ...(outcome.screen && { screen: outcome.screen }),
    ...(outcome.cause && { cause: outcome.cause }), ...(outcome.sendNowOff && { sendNowOff: outcome.sendNowOff }),
  };
}
