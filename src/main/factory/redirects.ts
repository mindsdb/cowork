/*
 * Desktop main's count of redirects: an Enter the user presses on a line they
 * sent to an agent's terminal.
 *
 * Main's write path for a hosted agent's Terminal (the launcher's write in
 * launcher.ts) hands countTerminalInput each chunk of data it writes to the
 * pty, with whether Cowork typed it itself. For each Enter that submits a
 * line that counts, the counter posts the time to the sidecar's
 * FACTORY_REDIRECTS_PATH (src/shared/factory-contract.ts). The sidecar decides
 * whether the agent had a turn open, whether an ask waits on the user, and
 * whether the session has a record, and answers whether it recorded the
 * redirect, so the counter posts every such Enter. The call carries
 * authHeader() (server-auth.ts), as every main-process fetch to the local
 * server does.
 *
 * The redirect count never keeps, logs or sends the text. For each session it
 * keeps the parser's place in an escape sequence, a terminal reply or a
 * bracketed paste, and the line as runs of blank and non-blank character
 * counts. It also keeps whether the line is a command, whether its last
 * character is `\`, how far Up stepped back through history, whether the last
 * key submitted a line, and the shapes of the text Ctrl+S put aside and a
 * delete removed.
 *
 * xterm.js hands the renderer each key's whole sequence, and each terminal
 * reply, in one onData call. A hosted agent's tab (AgentTerminal.tsx's
 * agentTerminalSource) sends each call as its own write, in order, holding
 * later calls behind a line the window attests, so a chunk holds one call:
 * a key's sequence, a reply, or a paste. A sequence never splits between
 * chunks unless a reply does. So an ESC that ends a
 * chunk is the Esc key, and ESC plus a byte that starts no sequence is an
 * Alt key.
 *
 * How it reads a session's input for the count:
 * - Enter is `\r` outside a bracketed paste. It submits a line holding text,
 *   and the line counts unless it is a command. Claude Code holds `/` commands
 *   and `!` shell lines until the turn ends, so they steer nothing. A `#` line
 *   is a prompt. A `/` line whose first word starts with punctuation after the
 *   `/`, or holds a second `/` as a path does, is a prompt too. A line's first
 *   character that came alone in its chunk, followed by `/` or `!`, went to a
 *   menu or a view, so the line is that command.
 * - Up on a blank line recalls a prompt from history, and Down steps back
 *   toward the draft. Ctrl+P and Ctrl+N read as Up and Down, as Claude Code
 *   reads them. The counter can't see the recalled text, so Enter on a
 *   recalled line counts, a recalled `/` command included, and typing after a
 *   recall keeps it a line that counts. Up as the first key after a submit
 *   takes back the messages still queued instead, and Enter queues them again
 *   as the same entry, so that line never counts.
 * - `\` then Enter, Alt+Enter (ESC `\r`) and Ctrl+J (`\n`) add a new line
 *   inside the prompt: one blank character. `\` then Enter replaces the `\`.
 * - Backspace (DEL) removes the line's last character. Ctrl+W, Ctrl+Backspace
 *   (BS), Alt+Backspace (ESC DEL) and Ctrl+Alt+Backspace (ESC BS) remove the
 *   trailing blanks and the last run of non-blank characters before them.
 *   Ctrl+U removes back to the start of the line the cursor ends, and across
 *   the new line before it when pressed there. Claude Code 2.1.337 removes
 *   only the last row of a line that wraps, so after Ctrl+U on such a line
 *   the count misses the next Enter. Ctrl+Y puts back what the last
 *   of those removed.
 * - Ctrl+S puts a line aside and clears it, and on an empty prompt brings the
 *   line back.
 * - Ctrl+C and a double Esc clear the line: a second lone Esc in a row, or two
 *   ESCs in one chunk.
 * - Escape sequences are not text: CSI (`ESC [` up to a final byte in `@`-`~`),
 *   SS3 (`ESC O` and one character), and the strings a terminal reply carries
 *   (OSC, DCS, SOS, PM and APC: `ESC ]`, `P`, `X`, `^` and `_`, up to ST
 *   `ESC \` or BEL). A sequence or string split across chunks reads whole, but
 *   an introducer that ends its chunk is an Alt key, since a reply never ends
 *   there. A reply never holds `\r` or `\n`, so one inside a string shows the
 *   user typed it after an Esc: the string becomes text and the key reads as
 *   typed. Other bytes after ESC make an Alt key, which adds no text.
 * - Inside a bracketed paste, `\r`, `\n` and `\t` are blank characters, and the
 *   markers `ESC [200~` and `ESC [201~` are not text.
 * - Other control characters, Tab included, do nothing. Ctrl+L only redraws
 *   the screen in Claude Code 2.1.337, so it leaves the line as it is.
 * - Data Cowork typed itself never posts and adds nothing to the line it
 *   counts. A `\r` in it starts the session's count afresh when the launcher
 *   writes it, in order with the user's keys. A stop key Cowork pressed for
 *   the user counts as the user's key, but never posts and never clears the
 *   line the count reads; promptInput reads it apart, below.
 * - Whether a key came alone in its chunk counts the chunk's keys, a
 *   terminal's own reports left out.
 *
 * Desktop main reads these facts for a tray send (tray-send.ts):
 * - keysSince: the user pressed a key after a mark. Every key counts, a
 *   cursor key, Esc or a stop key Cowork pressed included, and so does a
 *   dialog a hook of the writer's opened (claudeHook). A terminal's own
 *   reports don't: focus in and out, cursor position, device attributes, mode
 *   and window reports, SGR mouse reports, and the OSC, DCS, SOS, PM and APC
 *   strings.
 * - stopKeysSince: Cowork's stop key went to the terminal after a mark, so
 *   Cowork's Stop, and not the user, cut a send's typing short. Cowork's
 *   Ctrl+U, which then takes its own words back out, deletes in the prompt
 *   log as the user's does.
 * - userKeysSince: the user's own key came after a mark, not Cowork's stop
 *   key or a dialog's open or close, so a dialog, and not the user, cut a
 *   send's typing short.
 * - watchTakeBack: each key in the session's terminal from Cowork's next
 *   Enter on, with the key's time, its kind and, for a key that may take
 *   Cowork's message back into the input, the screen right before it (the
 *   launcher asks the pty host's mirror for it before it writes the key).
 *   Up and Ctrl+P are `up` whatever the turn, since Claude Code 2.1.337
 *   takes back at either what its queue still holds. Esc, Ctrl+C and a stop
 *   key Cowork pressed are `stop` on a line that holds nothing while the
 *   writer's turn runs and queues nothing, since Claude Code puts that
 *   turn's prompt back in the input when one stops it before the turn shows
 *   anything. They are `stop` too less than SUBMIT_HOOK_WAIT_MS after an
 *   Enter that submitted a prompt while the tap saw no turn run, until a
 *   hook of the writer's moves the turn: Claude Code 2.1.337 put the prompt
 *   back at an Esc 50 to 300 ms after Enter in 8 live runs of 8, with the
 *   prompt's hook before the Esc in some and after it in others. On a queued
 *   prompt they stop the turn, and Claude Code submits the queue at once.
 *   Every other chunk of the user's, and a stop key Cowork pressed that
 *   isn't `stop`, is `other`: the watcher reads the input box after each
 *   key for Cowork's message (tray-send.ts), which a key the counter can't
 *   follow may have put back. The sidecar judges each reported key against
 *   the send. A session keeps at most TAKE_BACK_WATCHES_MAX watches, and
 *   its SessionEnd hook or forget drops them all.
 * - toolPending: a tool call of the writer's, or of one of its agents, is
 *   between its PreToolUse and its end, so Cowork's Enter holds
 *   (terminal-typing.ts). A lone Enter that reaches a permission dialog
 *   approves it, and Claude Code 2.1.337 awaits PreToolUse before its
 *   permission check. claudeHook marks the call at its PreToolUse, by its
 *   tool_use_id and counting calls whose hooks name none, whether or not the
 *   hook names an agent, since an agent's tool can open a dialog in the same
 *   tab. That call's PostToolUse, PostToolUseFailure or PermissionDenied
 *   clears it. So does the close of its own ask, since a call whose dialog
 *   opened and closed opens no other: the hook relay hands over how the
 *   call's PermissionRequest run ended, and a decision Claude Code applies
 *   or Claude Code leaving before any answer clears the mark, while a run
 *   that ends with no decision leaves the dialog to the user and clears
 *   nothing (HookRunEnd). The counter's own close of the call's dialog
 *   (closesDialog) clears it too, as Claude Code 2.1.337 goes on running a
 *   subagent's PermissionRequest hook after the user denies its dialog in
 *   the tab. The ask is matched to its call by tool_use_id when the
 *   PermissionRequest names one, and otherwise by the tool call's digest
 *   (ClaudeHookSeen.toolCall) and the agent, since 2.1.337's names none. An
 *   ask matched by its digest takes the oldest such call whose mark no open
 *   dialog holds, so each of two identical asks clears its own.
 *   Each SubagentStart clears the oldest pending Agent or Task call, the
 *   names 2.1.337 gives its subagent tool (SUBAGENT_TOOLS): a subagent that
 *   runs shows its call passed its permission check, and 2.1.337's
 *   SubagentStart names the new agent, not the call that started it. The
 *   subagent's own tools set their own marks. A turn end clears the marks of
 *   its own agent's calls, so a lost hook holds no Enter past the turn: the
 *   writer's Stop, StopFailure or Interrupt with no agent id clears the
 *   writer's, and a subagent's or teammate's SubagentStop, or its Stop,
 *   StopFailure or Interrupt that names it, clears that agent's. A background
 *   subagent or a teammate goes on after the writer's turn ends, and its
 *   call can still open a dialog in the tab, so the writer's turn end keeps
 *   its marks. A turn can end with no hook that says so, as after an Esc in
 *   a Claude Code with no Interrupt hook, so writerTurnEnded clears the
 *   writer's own marks too, which the tray sender calls once the tab's
 *   screen shows no turn and the agent list reads the session idle
 *   (enterHolderWaits in tray-send.ts). SessionEnd and forget clear every
 *   mark of the session. Claude Code runs no end hook for a call a
 *   PreToolUse hook denies, so Cowork's send gate hands over a
 *   PermissionDenied for each call it refuses whose input it read
 *   (cowork-hook.ts's reportRefusedCall). The gate runs beside the hook that
 *   marks the call, so that end may come before the call's PreToolUse. The
 *   counter keeps the ids of a session's latest ENDED_CALLS_MAX ends that
 *   found no mark, and a PreToolUse that names one of them marks nothing. A
 *   PreToolUse answers the receipt of Cowork's Enter on its way to the
 *   session's pty (coworkEnterSent), if any, which the relay awaits before
 *   it answers the hook (hook-relay.ts). A PermissionRequest, or a dialog's
 *   close, that lands within DIALOG_AFTER_ENTER_MS after Cowork's Enter may
 *   mean the Enter answered that dialog, so it logs a warning that names the
 *   session and the tool (toolLabel).
 * - submitHeld: the window holds the user's Enter in the session's tab while
 *   it attests the submitted line (attestTerminalInput in the renderer's
 *   inputOrigins.ts), from the attest's first request, which
 *   server-token-listener.ts reports (submitAttesting), until a chunk of the
 *   user's with an Enter reaches the pty, or SUBMIT_HELD_MS. The window gives
 *   the attest 1.5 s.
 * - promptInput: what the prompt holds, as clear, a draft the user typed, or
 *   not clear with a cause. For it the counter keeps a log of each session's
 *   input, in the pty's order: the user's printable text and pastes, each key,
 *   the stop keys Cowork pressed, Cowork's words and Enter, and the dialogs
 *   the writer's hooks open and close. The log keeps the typed text in memory
 *   only, to digest the line an Enter submits (promptDigest in
 *   claude-submit-text.ts); it never logs or sends it. It holds at most
 *   PROMPT_LOG_MAX_EVENTS events and PROMPT_LOG_MAX_CHARS characters, and past
 *   either it drops its oldest events, which reads as not clear (`overflow`)
 *   until a confirmed submit. A freeze of factory-m0's (pause) reads as not
 *   clear (`paused`) the same way, since it drops the keys the writer held
 *   for its folder's authority, which the user saw typed. After the thaw,
 *   the pause holds nothing once the tab's screen, read for the send, shows
 *   the box clear with no dialog while the writer is idle
 *   (SendContext.screenIdleClear).
 *
 * readPrompt reads the log at send time with the send's context. It follows
 * the line exactly from a clean point while every key is one it can follow,
 * and anything else leaves the prompt not clear until a confirmed submit:
 * - Clean points: the session's start; Cowork's own Enter right after its
 *   words, when the pty took it; a plain submit the counter followed; a
 *   confirmed submit; and exactly `/clear`, or `/compact` with or without its
 *   focus, typed from an empty line with printable keys and Backspace only,
 *   then Enter.
 * - Keys it follows: printable text and bracketed pastes, which add to the
 *   line; Backspace, which removes the line's last grapheme, as Claude Code
 *   2.1.337 does; Ctrl+U, back to the last new line, or across it when the
 *   line ends there, on a line no wider than a row of the box (rowWidth at
 *   the width the launcher last set); Ctrl+J, a new line; Ctrl+L, which changes nothing;
 *   Ctrl+T (app:toggleTodos), which changes nothing on a line that ends on
 *   no picker token, and Shift+Tab (chat:cycleMode), which changes nothing there
 *   too unless the writer's launch set bypassPermissions; Left, Right, Home
 *   and End on an empty line, where the cursor can't move (a hosted tab sets
 *   CLAUDE_CODE_DISABLE_AGENT_VIEW=1, and a live run of Claude Code 2.1.337
 *   with it set drew nothing at Left there; without it Left opens the agents
 *   view, which the screen check reads as a menu); a lone Esc, which
 *   only stops the writer's turn, and on a line that ends on a picker token
 *   only closes the suggestions; Enter after a `\`, which turns the `\` into a new
 *   line; Enter on a line whose text is blanks only, which changes nothing;
 *   and Enter on a plain line, a submit that empties it. A plain line's first
 *   non-blank character is neither `!` nor `/`.
 * - The solo prefix: `?` and digits each typed alone in its chunk onto a line
 *   that holds only such keys. Claude Code takes `?` on an empty input for its
 *   shortcuts help, and a dialog takes a digit, so a key of the prefix may
 *   never have reached the line, and a `/` or `!` right after the prefix
 *   (blanks aside) makes the line a command (`command`).
 * - Two Escs. Claude Code 2.1.337 reads a second Esc within 800 ms of the
 *   first as a double, and key times reach it with some jitter after main's.
 *   An Esc an Interrupt hook claimed (claudeHook) stopped the writer's turn
 *   and Claude Code consumed it, so it pairs with no other Esc, and neither
 *   does an Esc alone in its chunk that answered a dialog. Two other Escs at
 *   most SINGLE_ESC_MS apart pair. They pair across any keys when each saw a
 *   line that may hold nothing, since Claude Code's rewind helper counts every
 *   Esc on an empty idle input, and otherwise only with no key between them.
 *   A pair empties a plain line that holds text only when the second Esc came
 *   less than DOUBLE_ESC_MS after the first and the tap saw the writer idle
 *   at both. While the writer works, the first Esc stops the turn and Claude
 *   Code consumes it even when no Interrupt hook reports it, so the draft may
 *   stay (`esc`), and a pair from DOUBLE_ESC_MS to SINGLE_ESC_MS apart may
 *   have been read either way (`esc`). On a line that may hold nothing, a
 *   pair may open the rewind list, a picker (below). Escs further apart are
 *   lone Escs.
 *   Ctrl+C on a plain line that holds text may only interrupt the writer, so
 *   the counter keeps the line as the one Claude Code may hold instead, and
 *   reads it as a draft until Enter or Esc Esc settles it.
 * - A key may take a submit back into the input, and then reads as
 *   `taken_back`, judged by the key's own time. Up or Ctrl+P takes back what
 *   Claude Code still queues: a submit no recent prompt confirms, or one
 *   whose prompt is `queued` when the key came before its `drained_at` plus
 *   TRAY_DRAIN_MARGIN_SECONDS, since Claude Code drains its queue only after
 *   the turn end's hooks return. After that, Up recalls history
 *   (`recalled`). Esc and Ctrl+C take no queued prompt back: they stop the
 *   turn, and Claude Code submits the queue at once. A lone Esc on a line
 *   that may hold nothing puts back the prompt of a turn that runs and queues
 *   nothing, unless the screen right before the Esc showed the latest
 *   prompt's turn had shown something (readTakeBackScreen's `output`); and
 *   the prompt whose hook hasn't reached the tap (submitPending). A screen
 *   that couldn't be read, or whose read hasn't come, counts as showing
 *   nothing. Esc and Ctrl+C on a line with text, and Esc Esc,
 *   read as `taken_back` only while no recent prompt confirms the latest
 *   submit.
 * - What it can't follow, with the cause it reads: a line whose first
 *   non-blank character is `!`, or a `/` line other than a free command
 *   (`command`); Up, Down, Ctrl+P, Ctrl+N and Ctrl+_ (`recalled`); Tab,
 *   Enter, Esc Esc, Shift+Tab or Ctrl+T while the line ends on a picker token
 *   (terminal-typing.ts's ENDS_ON_PICKER_TOKEN: a last word that holds `@`,
 *   or a `:` and an emoji name or a `#` and a channel name at the line's
 *   start or after a blank), whose suggestions may take the key, and Shift+Tab when the writer's
 *   launch set bypassPermissions, where it may open Claude Code's hookless
 *   'Switch to bypass permissions?' dialog (`menu`); Esc Esc on a line that
 *   holds only Cowork's words, which a write the pty refused left out of the
 *   real prompt, so the rewind list may open (`cowork_words`); a stop key
 *   Cowork pressed, Esc or Ctrl+C, which never pairs with the user's Esc, and
 *   two Escs on a line with text that may have left it (`esc`); Ctrl+C on an
 *   empty line (`interrupt`); Ctrl+W, Ctrl+Y, Delete,
 *   Left, Right, Home and End on a line with text, other cursor keys, Alt
 *   keys, Ctrl+O (app:toggleTranscript) and other control keys, Backspace on
 *   a line whose last grapheme holds more than one code point, and Backspace
 *   or Ctrl+U into pasted text, which Claude Code may show as one placeholder
 *   (`edit`); Ctrl+U on a line wider than a row of the box, where Claude
 *   Code 2.1.337 deletes only the row the cursor is on, as a live run at 120
 *   columns showed, four presses for a draft of four rows (`edit`); Ctrl+S
 *   (`stash`); Cowork's Enter the pty may not have taken
 *   (`cowork_words`); and in vim mode, or an editor mode the config didn't
 *   say, any key since the last clean point (`vim_keys`), except a stop key
 *   Cowork pressed once a send's screen shows the box clear while the writer
 *   is idle, which in vim it shows only in insert mode (`esc`).
 * - Cowork's words that its own Ctrl+U took back out. Cowork's Ctrl+U
 *   (tray-send.ts's pressOutCoworkWords) deletes as the user's does, so on
 *   words wider than a row of the box it reads as `edit` too. Once the
 *   screen read after one of its presses shows the box empty, or a dialog
 *   in the place of a box that held text, the typing tells the counter
 *   (coworkWordsPressedOut). The log then looks at its latest events that
 *   are Cowork's words, its Ctrl+U or a dialog's open or close, back to the
 *   first event of any other kind: a key of the user's, a stop key, an
 *   Enter, a launch start, a pause or an overflow. When they hold Cowork's
 *   words, it drops those words and presses and keeps the dialogs, so the
 *   prompt reads as though Cowork never typed them, however many rows they
 *   took. When they hold none, another event came since Cowork's words,
 *   such as a key of the user's, and the log drops nothing. Either way the
 *   events before them read as they did, so a cause or a dialog key of the
 *   user's from before Cowork's words stays.
 * - Pickers no hook reports. Enter on a `/` line other than a free command
 *   may open the command's picker (`command`), and Esc Esc on a line that may
 *   hold nothing may open the rewind list (`menu`). The picker takes the keys
 *   after it until one closes it: Esc, a pick or a step back, as /config's
 *   first Esc only leaves its search. The counter can't tell which key that
 *   was, nor what the picker left in the box, as the rewind list may put an
 *   earlier prompt back. So it follows the line no further, and reads the
 *   picker's cause only where no screen check follows the read
 *   (SendContext.screenGated). Elsewhere the screen shows what the box holds,
 *   and claude-screen.ts reads an open picker as blocked. A control key the
 *   counter can't follow (`edit`) still reads as the picker's cause, as it
 *   does in a dialog, and so does Shift+Tab in a bypassPermissions launch
 *   (`menu`). Cowork's words, its own Ctrl+U and its Enter after it read as
 *   usual, and a confirmed submit ends it.
 * - History search. Ctrl+R opens Claude Code's history search, which shows its
 *   match in the box and takes the keys typed after it as its query: text,
 *   Backspace, and Ctrl+R for an older match. Ctrl+C while the writer is idle
 *   closes it and puts back the line from before it, as Claude Code 2.1.348
 *   does. Any other key closes it and may keep the match, as Esc and Tab do,
 *   or submit it, as Enter does (`recalled`), and then reads as usual. While
 *   the search is open, the prompt reads as `recalled`.
 * - Keys from before a launch's start, the writer's own SessionStart at
 *   `startup` or `resume`, went to Claude Code's startup screens, such as
 *   its folder trust dialog, which no hook reports, or to the run before it.
 *   A Down that moved the trust dialog's selection reads as `recalled`, so
 *   they stand until a send's screen shows the box clear while the writer is
 *   idle (SendContext.screenIdleClear), as a pause's do, and keys after the
 *   start read from an empty line. Only the hook relay's tap logs the start,
 *   so with the cold hook command (hook-relay.ts's keepCold) the log holds
 *   none, and the trust dialog's Down reads under the next rule.
 * - A Down, as CSI or SS3, a Ctrl+N or a Ctrl+_ (`recalled`) draws what it
 *   recalled in the box. Once a send's screen shows the box clear while the
 *   writer is idle (SendContext.screenIdleClear), such a key holds nothing
 *   when it came at least KEY_ECHO_MS before the send's input mark, which
 *   comes before that screen read (SendContext.sinceMarkMs). Each key reads
 *   on its own, so a later key, and every other cause, still holds. Up and
 *   Ctrl+P never read this way, since they may take a queued prompt back,
 *   and neither does Ctrl+R, whose search reads under the rule above. A key
 *   while a hook's dialog is open reads under the dialog's rule below. A
 *   counter with no monotonic clock (RedirectCounterDeps.monotonicNow), or a
 *   send with no mark, holds every such key.
 * - The user's Send now on an input_not_clear hold, the user's Resume and a
 *   Pause's note after its own stop key (SendContext.screenOverKeys) read
 *   the prompt clear when the send's screen shows the box clear while the
 *   writer is idle and nothing came in the tab within KEY_ECHO_MS before the
 *   send's input mark: no key of the user's, no stop key, no word or Enter
 *   of Cowork's, and no dialog a hook opened or closed (keyAgeMs answers how
 *   long ago that last came). It holds while a paste is open, and after an
 *   open dialog, a `/` or `!` line, vim mode's keys or an overflow of the log
 *   anywhere since the last clean point (factory-send-queue.ts's
 *   SEND_NOW_HELD_CAUSES), and the first of those names the hold in place of
 *   an earlier cause, so the window keeps Send now off for it. Text or a
 *   paste that starts with `/` or `!` after the prompt went not clear counts
 *   as such a line, since the counter no longer follows the line there. A
 *   counter with no monotonic clock, or a send with no mark, holds too. For
 *   Resume alone (SendContext.screenOverLines), an Enter or a Ctrl+C after
 *   such a line ends its hold, and a line Ctrl+C may have emptied reads as
 *   `interrupt`, not a draft.
 * - A confirmed submit is an Enter whose run, the printable text and pastes
 *   typed just before it with Backspace, Ctrl+J and Ctrl+U applied, has the
 *   digest of one of the writer's recent prompts that reached the sidecar no
 *   earlier than the Enter. Enters and recent prompts pair up in order, each
 *   prompt with one Enter. Cowork's Enter, which starts the log afresh, keeps
 *   each earlier Enter as a placeholder, so a prompt whose hook comes late
 *   still pairs with its own Enter. The latest confirmed Enter after the
 *   prompt went not clear is a clean point, and the keys after it read from
 *   there. A run that starts with `/` or `!` never confirms. Shift+Tab,
 *   Ctrl+T and Ctrl+L keep the run, since they leave the input as it is.
 * - Ctrl+S may put a line aside, and Claude Code puts it back after the next
 *   submit. So the first submit after it leaves the prompt not clear
 *   (`stash`), and the next confirmed submit clears it.
 * - A dialog the writer's hooks opened (a permission ask, a teammate's
 *   permission ask, an elicitation, or their notifications) reads as
 *   `dialog`. While it is open, a digit, Enter or Esc alone in its chunk
 *   answers it and stays out of the line. Any other key, or Esc Esc, went to
 *   it, as Down to pick "No" or Tab and the words of its feedback, or
 *   reached the prompt before it drew, and so did the user's Ctrl+U. Once it
 *   closes, those keys read as `dialog` only where no screen check follows
 *   the read (SendContext.screenGated): the screen shows what they left in
 *   the box. Cowork's words, and the Ctrl+U it presses only while the
 *   screen shows the box with a start of them (tray-send.ts's
 *   pressOutCoworkWords), as under Claude Code 2.1.348's ask drawn over a
 *   box that holds text, read as they do with no dialog open.
 *   A control key the counter can't follow, such as Ctrl+X, whose pending
 *   chord no screen shows, reads as `dialog` until a confirmed submit, as a
 *   key does outside a dialog. A digit that answered it also leaves the run
 *   an Enter's digest reads, so the prompt the user types next can still
 *   confirm. Claude Code draws a dialog some time after its hook and puts
 *   keys typed before that in the prompt, so each digit onto a line that
 *   holds only the solo prefix joins the prefix too. An Esc that answers a
 *   dialog takes no queued prompt back, so it reads as `taken_back` only
 *   while no recent prompt confirms the latest submit. A later digit
 *   answered the dialog's next question, as in an AskUserQuestion with more
 *   than one. A PermissionRequest for a tool other than AskUserQuestion or
 *   ExitPlanMode shows one choice, so the key that answers it closes it, and
 *   the keys after it are the prompt's, as when the user allows a tool and
 *   types the next instruction while it runs. With more than one dialog open,
 *   Claude Code shows the oldest, so the key answers that one and the others
 *   stay open. Any other dialog (a question, a plan, an elicitation, a
 *   teammate's ask, or a PermissionRequest whose tool the hook didn't name)
 *   stays open until a hook closes it, or its PermissionRequest's run ends,
 *   under claudeHook's rules.
 * - The answer: `paste_open` while a bracketed paste the user started hasn't
 *   ended; not clear while a dialog is open, with any cause above, while the
 *   line is a `/` line, or while it holds Cowork's words; clear when the line
 *   is empty, or holds only one digit of the solo prefix while the writer
 *   asked something since its last prompt; otherwise a draft.
 *
 * claudeHook reads each hook the writer's Claude Code ran:
 * - The writer's turn (trackTurn), from the writer's own hooks. A hook that
 *   names an agent, a subagent's or an in-process teammate's, moves nothing.
 *   UserPromptSubmit starts a turn that has shown nothing yet or, while a
 *   turn runs, marks a prompt queued, since Claude Code 2.1.337 runs the hook
 *   about 30 ms after Enter even for a queued prompt and runs none when its
 *   queue drains. A prompt that starts as another session's message does
 *   (ClaudeHookSeen.peerPrompt) queues nothing: Claude Code 2.1.355 runs its
 *   hook as it folds the message into the running turn. The user can paste
 *   such text too, so it marks a prompt queued when an Enter that submitted
 *   text, the user's or Cowork's, came less than SUBMIT_HOOK_WAIT_MS before
 *   it with no prompt's hook in between. An Enter that answered a dialog with
 *   typed words submitted none (dialogTakesKeys). PostToolUse folds the queue
 *   into the turn: Claude Code absorbs it once the tool call's batch is done.
 *   Cowork's launches register no PostToolBatch hook (session-settings.ts), so
 *   a batch of denied or blocked calls, which Claude Code also absorbs the
 *   queue at, folds nothing here: the queue then reads as the turn the next
 *   turn end starts, which holds a later send rather than letting one through.
 *   What the turn has shown comes from the screen at a key, not from hooks.
 *   Stop, StopFailure and Interrupt end the turn or, with a prompt queued,
 *   start the turn Claude Code runs the queue as. SessionEnd ends it. Until
 *   the tap sees a turn end, the turn is unknown, and Esc Esc there never
 *   empties a line. An Enter that submits a prompt while no turn runs leaves
 *   the prompt pending until one of those hooks, or SUBMIT_HOOK_WAIT_MS.
 * - An Interrupt from the user's terminal (source `user`, via other than
 *   `client`, reason `stop` or `permission_denied`) claims the earliest Esc,
 *   Ctrl+C or stop key less than INTERRUPT_CLAIM_MS before it that came while
 *   the turn wasn't idle and that no Interrupt claimed yet. Claude Code
 *   consumed that key. Claude Code before CLAUDE_CODE_INTERRUPT_HOOK_VERSION
 *   (claude-cli.ts) runs no Interrupt hook, so there no key is claimed.
 * - Dialogs, each by its owner: the writer, an agent by its id, or a
 *   teammate in its own pane, whose worker_permission_prompt names no agent.
 *   PermissionRequest, Elicitation and a Notification of a dialog's type open
 *   one. A `permission_prompt` Notification while a dialog is open is Claude
 *   Code's reminder of that dialog, so it opens no second one. Stop,
 *   StopFailure, Interrupt and SubagentStop close only their own owner's
 *   dialogs, so the lead's turn end leaves a teammate's ask on screen.
 *   PostToolUse and PostToolUseFailure close only the dialog of their own
 *   owner's call: the PermissionRequest matched to the call the report names
 *   by its tool_use_id or, where either names none, the one with the same
 *   tool and input (ClaudeHookSeen.toolCall), or a dialog whose hook named no
 *   call, as an Elicitation. A sibling tool's report, or the first of two
 *   parallel asks, leaves the other ask on screen, and so does the first of
 *   two calls with the same tool and input. SessionEnd closes every dialog.
 *   The end of a PermissionRequest's own run through the relay closes the
 *   dialog that hook opened, and no other, while the allowed tool still runs.
 *   Claude Code leaving the run before any answer, as when the user answers
 *   in the tab, closes it in every version. A decision, as when Cowork's
 *   Inbox answers, closes it only on Claude Code 2.1.350 or newer
 *   (FIRST_ANSWER_APPLIES_VERSION), by the version the launcher hands forget
 *   at the launch. An older one waits for every PermissionRequest hook before
 *   it applies an answer, so another hook of the user's can keep the dialog
 *   on screen. There, and for a version the launch couldn't read, the dialog
 *   stays open until the tool's report or another hook above closes it. A
 *   run that ends with no decision closes nothing.
 *   UserPromptSubmit closes a dialog of the writer's own only when the user's
 *   latest typed Enter came at least DIALOG_PROMPT_GRACE_SECONDS after it
 *   opened, since the hook carries no source, a task notification or a /loop
 *   fire runs it too, and a prompt queued while a PermissionRequest was on
 *   its way doesn't close the dialog it raced. It never closes a question or
 *   a plan (AskUserQuestion, ExitPlanMode): Claude Code 2.1.337 draws an
 *   AskUserQuestion about 2.6 s after its PermissionRequest and puts the keys
 *   typed before that in the prompt, so the prompt came before the dialog.
 *   An `idle_prompt` Notification closes a pane teammate's ask, and a dialog
 *   that only a `permission_prompt` Notification reported, once
 *   DIALOG_PROMPT_GRACE_SECONDS passed since it opened, since Claude Code
 *   sends it only while no dialog is on screen. The dialog that holds another
 *   session's message is of the second kind: no hook follows the user's deny,
 *   and Claude Code 2.1.355 sends no `idle_prompt` once the user pressed a
 *   key since the turn's end. So such a dialog holds no send whose screen
 *   read shows the box clear while Claude Code's own agent list says that the
 *   writer is idle and waits for nothing (SendContext.listedIdle), and a lone
 *   digit answered it.
 *
 * What it can't see from the keys alone, so it misses the count or, where
 * noted, posts for a line Claude Code didn't send: a prompt Ctrl+V's image
 * chip holds alone, a prompt voice dictation typed, a word delete that stops at
 * punctuation, and a recall right after a submit whose queue the agent already
 * took. An external editor (Ctrl+G) runs in the same terminal, so each Enter on
 * a line in it posts, and the send after it is missed. For promptInput, a
 * dialog no hook reports reads as the prompt, as the "Teach auto mode about
 * your environment?" dialog that an auto-mode launch can draw after a turn,
 * and so does a lead turn that a teammate's message starts with no
 * UserPromptSubmit, where the first of two Escs stops the turn and the draft
 * stays. The tray send's screen check (claude-screen.ts) reads both from the
 * tab's screen, and tray-send.ts rechecks Claude Code's own agent list
 * (agent-list.ts) afresh before it types: a row that waits on the user, or
 * reads busy what the sidecar answered idle, holds the send only while the
 * screen shows something over the box (agentListHold). A box that reads clear
 * takes the send whatever the list says, but for a busy row in a tab from
 * which no hook came (hooksSeen). The only way back from not clear is a
 * prompt the user submits in the tab that the writer's hooks report, apart
 * from the keys a closed dialog took and a recalled key old enough to show,
 * which a screen check reads instead. An Esc whose screen couldn't be read,
 * as in a tab with no mirror, reads as `taken_back` in a turn that showed
 * something too. A pasted prompt reaches the prompt hook
 * wrapped, so its Enter never confirms. An AskUserQuestion's
 * PermissionRequest comes about 2.6 s before its dialog draws, so a digit
 * typed in that window joins the solo prefix, and an ask of two questions
 * answered with two digits reads as a draft. A teammate's dialog stays on
 * screen while the lead works: an in-process teammate's PermissionRequest
 * names its agent and fires while the lead works, and only that agent's own
 * hooks close it, as a live run of Claude Code 2.1.337 showed. A teammate in
 * its own pane asks through worker_permission_prompt, which no live run saw,
 * and its dialog stays open until `idle_prompt` or SessionEnd; Claude Code
 * 2.1.337 sent no `idle_prompt` in 95 s while a teammate's dialog was on
 * screen.
 */

import { promptDigest } from '../../shared/claude-submit-text';
import { diagnostic } from '../../shared/diagnostics';
import { isOlderVersion } from '../../shared/factory-cli';
import {
  DIALOG_PROMPT_GRACE_SECONDS, TRAY_DRAIN_MARGIN_SECONDS, factoryRedirectsPath, isOneOf, type RedirectCounted, type RedirectSent,
} from '../../shared/factory-contract';
import { KEY_ECHO_MS, SEND_NOW_HELD_CAUSES } from '../../shared/factory-send-queue';
import type { InputHoldCause } from '../../shared/factory-tray';
import { authHeader } from '../server-auth';
import { getServerOrigin } from '../server-process';
import { readTakeBackScreen, type ScreenSnapshot, type TakeBackScreen } from './claude-screen';
import type { ClaudeHookSeen, HookRunEnd } from './cowork-hook';
import { RESTORE_WATCHES_MAX } from './restore-watch';
import { ENDS_ON_PICKER_TOKEN, type TerminalWriteReceipt } from './terminal-typing';

export interface TerminalInputOptions {
  /* Cowork wrote this data itself: a tray send's words or its Enter, or a stop
     key. Cowork's data never posts. */
  readonly typedByCowork: boolean;
  /* With typedByCowork, a stop key Cowork pressed for the user, which reads as
     the user's own key. */
  readonly asKey?: boolean;
  readonly mayPost?: () => boolean;
  /* The screen right before the chunk reached the pty, for a chunk that may
     take a message back (mayTakeBack), or for Cowork's stop key, right
     before the key's write. */
  readonly keyScreen?: Promise<ScreenSnapshot | null>;
}

/* A key a take-back watch fires at, under the module header's rules: when
   it came, its kind, and the screen right before it, which reads null with
   no mirror, no read, or for a chunk the launcher read no screen for
   (mayTakeBack). */
export interface TakeBackKey {
  readonly at: Date;
  readonly kind: 'up' | 'stop' | 'other';
  readonly screen: Promise<ScreenSnapshot | null>;
}

/* A chunk of the user's that may take a message back into the input: Up
   (CSI or SS3 A), Ctrl+P, Ctrl+C, or an Esc that ends the chunk or comes
   twice. The launcher reads the screen before it writes such a chunk. */
const TAKE_BACK_KEYS = ['\x03', '\x10', '\x1b[A', '\x1bOA', '\x1b\x1b'] as const;
export function mayTakeBack(data: string): boolean {
  return TAKE_BACK_KEYS.some((key) => data.includes(key)) || data.endsWith('\x1b');
}

/* The editor mode Claude Code's config sets for the writer: the default, vim,
   or unknown when the config couldn't be read. */
export type EditorMode = 'normal' | 'vim' | 'unknown';

/* One of the writer's recent prompts (TraySendAnswer.recent_prompts): when its
   hook reached the sidecar, promptDigest of its text, whether Claude Code
   queued it under a running turn, where Up or Ctrl+P can take it back into the
   input, and when that queue drained, or null while it hasn't or for a prompt
   that is not queued. */
export interface RecentPrompt {
  readonly at: Date;
  readonly digest: string;
  readonly queued: boolean;
  readonly drainedAt: Date | null;
}

/* What the tray send knows beyond the keys. */
export interface SendContext {
  /* The writer asked the user something since its last prompt ended, so a
     lone digit answered it (TraySendAnswer.asked_since_prompt). */
  readonly askedSincePrompt: boolean;
  readonly editorMode: EditorMode;
  /* The writer's latest prompts, newest first. An Enter whose run one of them
     matches submitted that run. */
  readonly recentPrompts: readonly RecentPrompt[];
  /* The tab's screen, read for this send, shows an empty input that nothing
     blocks (claude-screen.ts's `clear` verdict) while the writer is idle:
     readScreenTurn reads `idle`, or reads nothing and the sidecar answered
     the writer idle (TraySendAnswer.writer_state), as after an interrupted
     turn under a footer with no idle sign. The clear box shows the keys a
     pause dropped are gone, so a pause of factory-m0's then holds
     nothing, and so does a recalled key old enough to show there
     (sinceMarkMs). */
  readonly screenIdleClear: boolean;
  /* How long before this read the send took its input mark
     (RedirectCounter.inputMark), in milliseconds on a clock that never steps
     back, or null for a send that took none. The mark comes before the
     screen read behind screenIdleClear, so a Down, Ctrl+N or Ctrl+_ at least
     KEY_ECHO_MS before the mark had that long to draw what it recalled
     before the screen was read. */
  readonly sinceMarkMs: number | null;
  /* The user's Send now on an input_not_clear hold: the screen read behind
     screenIdleClear answers for the log's cause, unless a cause
     SEND_NOW_HELD_CAUSES names came since the last clean point, once
     nothing came in the tab within KEY_ECHO_MS before the send's input mark
     (sinceMarkMs): a key, Cowork's words or Enter, or a dialog's open or
     close. Resume sets it too, and so does a Pause's note after its own stop
     key (agent-stop.ts's StopPromptContext). Absent for every other send. */
  readonly screenOverKeys?: boolean;
  /* Resume's, beside screenOverKeys: the screen also answers for a `/` or
     `!` line once an Enter or a Ctrl+C came after it, and for a line Ctrl+C may have
     emptied. The screen shows a line that stayed in the box as text, an open
     picker as a menu and shell mode by its glyph, so none of them reads
     clear. Absent for every other send. */
  readonly screenOverLines?: boolean;
  /* The caller reads the tab's screen for this send and types only where
     it reads clear (claude-screen.ts's `clear` verdict), as tray-send.ts's
     typeInto and agent-stop.ts's typeStopPrompt do. Keys that went to a
     dialog, or reached the prompt before it drew, then hold nothing once
     it closes: the screen shows any they left in the box. */
  readonly screenGated: boolean;
  /* Claude Code's agent list, read for this send, shows the writer idle and
     waiting for nothing, or only waiting for nothing where its turn is known
     to have ended (agent-stop.ts's idleClaude). With screenIdleClear, a dialog that only a
     `permission_prompt` Notification reported is then gone. */
  readonly listedIdle?: boolean;
}

/* What promptInput reads beyond the keys: the send's context, and the
   permission mode the writer's launch started in
   (HostedAgentInfo.permissionMode): the go's pick, else the defaultMode
   Claude Code applies from the settings files, managed first
   (factory-permission.ts's effectiveClaudeMode, which reads `default` for a
   repository's bypassPermissions Claude Code refuses), or null for Claude
   Code's built-in mode. */
export interface PromptContext extends SendContext {
  readonly permissionMode: string | null;
}

/* Why the prompt isn't clear, which holds Cowork's typing, except where the
   user's Send now lets the send's screen answer for the cause
   (SendContext.screenOverKeys). The module header says which keys read as
   each. The window shows the cause of a queued item's hold, so the causes
   and their meanings live in src/shared/factory-tray.ts. */
export type NotClearCause = InputHoldCause;

export type PromptInput =
  | { readonly kind: 'clear' }
  /* Text the user typed and hasn't sent, which Send anyway types after. */
  | { readonly kind: 'draft' }
  | { readonly kind: 'not_clear'; readonly cause: NotClearCause };

export type RedirectFailure =
  | 'no_credentials'
  | 'server_unreachable'
  | 'refused'
  | 'server_error'
  | 'unexpected_answer';

export type RedirectResult =
  | { readonly kind: 'recorded' }
  | { readonly kind: 'not_recorded' }
  /* status is 0 when no answer came back. */
  | { readonly kind: 'failed'; readonly status: number; readonly reason: RedirectFailure };

export interface RedirectCounterDeps {
  readonly fetch: typeof fetch;
  readonly origin: () => string;
  /* authHeader()'s shape: empty before a launch publishes credentials. */
  readonly headers: () => Record<string, string>;
  readonly now: () => Date;
  /* Milliseconds on a clock that never steps back, which times each key the
     counter can't follow against a send's input mark (SendContext.sinceMarkMs):
     performance.now() in desktop main. A counter given none times no key, so
     each recalled key holds. */
  readonly monotonicNow?: () => number;
  /* How long one post may take before it counts as server_unreachable. */
  readonly timeoutMs: number;
}

export interface RedirectCounter {
  /* One result per redirect the chunk submitted, in order; never rejects. */
  input(sessionId: string, data: string, options: TerminalInputOptions): Promise<RedirectResult[]>;
  /* Drops all the counter keeps of the session, as its terminal starts or
     ends. `cliVersion` is the version of the CLI a starting terminal runs,
     which says when an answered ask's dialog closes, or null when the launch
     read none. */
  forget(sessionId: string, cliVersion?: string | null): void;
  /* factory-m0 froze the writer and dropped the keys it held for its
     folder's authority: its prompt reads not clear (`paused`) until a
     confirmed submit, or until a send's screen shows the box clear while
     the writer is idle (SendContext.screenIdleClear). The rest of the session's
     state, its take-back watches among it, stays. */
  pause(sessionId: string): void;
  /* What the session's prompt holds, read before Cowork types into it. */
  promptInput(sessionId: string, context: PromptContext): PromptInput;
  /* How long ago, in milliseconds on the monotonic clock
     (RedirectCounterDeps.monotonicNow), the last thing came in the
     session's tab that Send now's screen answer waits KEY_ECHO_MS after
     (SendContext.screenOverKeys): a key, Cowork's words or Enter, or a
     hook's dialog open or close. Infinity when nothing came, and 0 for a
     counter with no clock, whose screen answer never reads a prompt
     clear. */
  keyAgeMs(sessionId: string): number;
  /* A mark of every session's input so far, for keysSince. */
  inputMark(): number;
  /* Calls onKey, with the key's time, kind and screen, at each key in the
     session's terminal from Cowork's next Enter there on. The module header
     says which kind each key is. The answer drops the watch, and so do
     forget, the session's SessionEnd hook, and TAKE_BACK_WATCHES_MAX newer
     watches of the session. */
  watchTakeBack(sessionId: string, onKey: (key: TakeBackKey) => void): () => void;
  /* The window attests a submitted line in the session's tab and holds its
     Enter until the attest settles (submitHeld). */
  submitAttesting(sessionId: string): void;
  /* Whether the window may still hold an Enter of the user's in the
     session's tab: an attest began less than SUBMIT_HELD_MS ago and no chunk
     of the user's with an Enter reached the pty since. */
  submitHeld(sessionId: string): boolean;
  /* Whether Cowork's stop key (agent-stop.ts) went to the session's terminal
     after `mark`. keysSince counts it too. */
  stopKeysSince(sessionId: string, mark: number): boolean;
  /* Whether a key came to the session's terminal after `mark`: the user's,
     Cowork's stop key, a dialog's open, or the close that counts as a key
     (claudeHook). */
  keysSince(sessionId: string, mark: number): boolean;
  /* Whether the user pressed a key in the session's terminal after `mark`,
     not counting Cowork's stop key or a dialog's open or close. */
  userKeysSince(sessionId: string, mark: number): boolean;
  /* The pty never took Cowork's latest Enter, or its receipt never came, so
     the Enter may not have submitted Cowork's words. */
  coworkEnterRefused(sessionId: string): void;
  /* Cowork's own Ctrl+U presses emptied the session's box of its words, as
     the screen read after a press showed (tray-send.ts's
     pressOutCoworkWords). The prompt log drops those words and presses
     where no key of the user's came since the words, under the module
     header's rules. */
  coworkWordsPressedOut(sessionId: string): void;
  /* A hook the session's Claude Code ran, as the hook relay saw it. One that
     opens a dialog counts as a key for keysSince, and so does one that
     closes the last open dialog when some dialog it closed was one no key
     closes (a question, a plan, an elicitation, a teammate's ask, or a
     PermissionRequest whose tool the hook didn't name). A PreToolUse marks a tool
     pending (toolPending) and answers the receipt of Cowork's Enter on its
     way to the session's pty, if any (coworkEnterSent), which the relay
     awaits before it answers the hook; every other hook answers null.
     `end` settles once the hook's run through the relay ended, so a
     PermissionRequest's may clear its call's mark and close the dialog this
     hook opened, and no other, under the module header's rules. */
  claudeHook(sessionId: string, hook: ClaudeHookSeen, end?: Promise<HookRunEnd>): Promise<void> | null;
  /* Whether a tool call of the session's writer, or of one of its agents,
     is between its PreToolUse and its end, under the module header's
     rules. */
  toolPending(sessionId: string): boolean;
  /* The session's tool calls that toolPending reads pending now. */
  pendingTools(sessionId: string): PendingTools;
  /* Whether a hook of the session's reached claudeHook since its terminal
     started. */
  hooksSeen(sessionId: string): boolean;
  /* Cowork's Enter is on its way to the session's pty, from the start of its
     write: `receipt` settles once the pty host answered for it, and when it
     says the host wrote the Enter, it gives coworkEnterAt. */
  coworkEnterSent(sessionId: string, receipt: Promise<TerminalWriteReceipt>): void;
  /* The session's terminal is `cols` columns wide now, for how Ctrl+U
     reads. */
  resize(sessionId: string, cols: number): void;
}

/* What makes a line a command Claude Code holds to the turn's end. */
type CommandStart = '/' | '!';

/* A run of blank or non-blank characters on the line; only its length is kept. */
interface Run {
  readonly blank: boolean;
  length: number;
  /* A blank run that holds a new line, where Ctrl+U stops. */
  newline: boolean;
}

/* Text a delete removed, which Ctrl+Y puts back. */
interface Removed {
  readonly runs: readonly Run[];
  /* The line's command and slash, when the delete took the line's first word. */
  readonly command: CommandStart | null;
  readonly slash: boolean;
}

/* A line Ctrl+S put aside. */
interface Stashed {
  readonly runs: Run[];
  readonly command: CommandStart | null;
  readonly slash: boolean;
  readonly historyDepth: number;
  readonly takenBack: boolean;
}

/* Where the writer's turn stands, as the writer's own hooks the tap saw tell
   it (trackTurn). `unknown` until the tap saw a turn end. */
interface WriterTurn {
  phase: 'unknown' | 'idle' | 'running';
  /* A prompt submitted while the turn ran may still wait in Claude Code's
     queue: no tool step has folded it into the turn yet. */
  queued: boolean;
  /* When an Enter submitted a prompt while the tap saw no turn run, in
     milliseconds, until a hook of the writer's moves the turn: the prompt's
     hook has not reached the tap yet (submitPending). Null otherwise. */
  submittedAt: number | null;
}

/* Who opened a dialog in the writer's tab: the writer's own turn, a subagent
   or a teammate in the writer's process by its agent id, or a teammate in its
   own pane, whose worker_permission_prompt names none. */
type DialogOwner = 'writer' | 'pane_teammate' | `agent:${string}`;

/* A dialog a hook opened in the writer's tab: its owner, the tool call it
   asks about (ClaudeHookSeen.toolCall, null for a hook that names none),
   whether it shows a question or a plan (MULTI_ANSWER_TOOLS), and when it
   opened, in milliseconds. */
interface OpenDialog {
  readonly owner: DialogOwner;
  readonly call: string | null;
  readonly question: boolean;
  readonly at: number;
  /* The tool a PermissionRequest asked for, for the log of a close right
     after Cowork's Enter. */
  readonly tool: string | null;
  /* The pending mark of the call a PermissionRequest asks for, which the
     dialog's close clears (toolPending). */
  readonly mark: ToolMark | null;
  /* The key that answers the dialog closes it: a PermissionRequest for a
     tool other than AskUserQuestion or ExitPlanMode (closesAtKey). */
  readonly closesAtKey: boolean;
  /* Only Claude Code's `permission_prompt` Notification reported it. */
  readonly noticeOnly: boolean;
}

/* The tool calls that were pending when they were asked for (pendingTools). */
export interface PendingTools {
  /* Whether any of them still is. */
  readonly waiting: () => boolean;
  /* The writer's turn ended with no hook that says so, as after an Esc in a
     Claude Code with no Interrupt hook: none of its own calls among them can
     ask anymore. A subagent's may, since it can outlive the turn. */
  readonly writerTurnEnded: () => void;
}

/* A tool call between its PreToolUse and its end (toolPending): the ids its
   hooks name, its tool, and the subagent or teammate whose call it is. */
interface ToolMark {
  readonly toolUseId: string | null;
  readonly call: string | null;
  readonly tool: string | null;
  readonly agentId: string | null;
}

/* A key a take-back watch acts on: one that may take Cowork's message back
   into the input, by its kind, or the user's Enter, which arms the watches
   again. */
type WatchKey = 'up' | 'stop';

/* One entry of a session's prompt log, in the pty's order. Times are in
   milliseconds on main's wall clock (RedirectCounterDeps.now), apart from a
   dirty_key's monotonicAt. */
type PromptEvent =
  /* Printable text the user typed outside a paste, joined while nothing else
     comes between, but never onto a lone SOLO_KEY. `chunk` is the chunk the
     text started in, and `alone` marks one character that was its chunk's
     only key. */
  | { readonly kind: 'text'; text: string; readonly chunk: number; alone: boolean }
  /* A whole bracketed paste the user made, its line breaks as `\n`. */
  | { readonly kind: 'paste'; readonly text: string }
  /* Enter, with promptDigest of the run before it, or null for a run that
     can't confirm a submit. `alone` marks an Enter that was its chunk's only
     key. */
  | { readonly kind: 'enter'; readonly at: number; readonly digest: string | null; readonly chunk: number; alone: boolean }
  | { readonly kind: 'backspace' }
  /* Ctrl+U, with the most columns a row of the box held text in when it
     came (rowWidth). `cowork` marks the one Cowork pressed to take its own
     words back out of the box (logCoworkData). */
  | { readonly kind: 'kill_line'; readonly width: number; readonly cowork: boolean }
  /* Ctrl+J. */
  | { readonly kind: 'line_feed' }
  /* Ctrl+L, which only redraws. */
  | { readonly kind: 'redraw' }
  /* Shift+Tab (chat:cycleMode, `mode`) or Ctrl+T (app:toggleTodos, `todos`),
     which change Claude Code's mode or view and leave the input as it is. */
  | { readonly kind: 'toggle'; readonly key: 'mode' | 'todos' }
  /* Left, Right, Home or End, which move the cursor. */
  | { readonly kind: 'cursor' }
  /* Up or Ctrl+P, which recall history or take back the queued messages. */
  | { readonly kind: 'up'; readonly at: number }
  /* The user's Esc. `alone` marks an Esc that was its chunk's only key,
     `turn` is the writer's turn when it came, `stopped` marks the key an
     Interrupt hook reported stopping the turn (claimStopKey), and `after`
     is what the screen right before it showed after the latest prompt
     (readTakeBackScreen), undefined until that read comes. */
  | {
    readonly kind: 'esc'; readonly at: number; readonly alone: boolean; readonly turn: Readonly<WriterTurn>; stopped: boolean;
    after?: TakeBackScreen['after'];
  }
  /* A stop key Cowork pressed for the user: Esc or Ctrl+C. */
  | { readonly kind: 'stop_key'; readonly at: number; readonly turn: Readonly<WriterTurn>; stopped: boolean }
  /* Ctrl+C. */
  | { readonly kind: 'interrupt'; readonly at: number; readonly turn: Readonly<WriterTurn>; stopped: boolean }
  /* Ctrl+S. */
  | { readonly kind: 'stash' }
  /* Ctrl+R, which opens Claude Code's history search. */
  | { readonly kind: 'search' }
  /* A key the counter can't follow, and when its chunk came on the
     counter's monotonic clock (RedirectCounterDeps.monotonicNow), or null
     for a counter with none. */
  | { readonly kind: 'dirty_key'; readonly cause: NotClearCause; readonly monotonicAt: number | null }
  /* Words Cowork typed, as keys or as one bracketed paste. */
  | { readonly kind: 'cowork_text'; readonly text: string; readonly pasted: boolean }
  /* Cowork's Enter. `typed` when Cowork's words came right before it, and
     `refused` once the pty answered that it never took it, or no receipt
     came. */
  | { readonly kind: 'cowork_enter'; readonly at: number; readonly digest: string | null; readonly typed: boolean; refused: boolean }
  /* An Enter, the user's or Cowork's, from before Cowork's latest Enter
     started the log afresh. It reads as nothing, and only takes its part in
     pairing Enters with recent prompts. */
  | { readonly kind: 'past_enter'; readonly at: number; readonly digest: string }
  /* A hook of the writer's opened `dialog`, or closed it, or the
     PermissionRequest's run that opened it ended and closed it. */
  | { readonly kind: 'dialog'; readonly open: boolean; readonly dialog: OpenDialog }
  /* The log dropped its oldest events here. */
  | { readonly kind: 'overflow' }
  /* factory-m0 froze the writer here (pause). */
  | { readonly kind: 'paused' }
  /* The writer's Claude Code started its session here: its own SessionStart
     hook at a launch (LAUNCH_STARTS). */
  | { readonly kind: 'started' };

/* A session's prompt log, which outlives the parse state Cowork's Enter
   starts afresh. */
interface PromptLog {
  events: PromptEvent[];
  /* The characters the events keep. */
  chars: number;
  /* The run an Enter's digest reads: the text typed since the last key that
     breaks it, a digit that answered a dialog left out. */
  run: string;
  /* A count of the user's chunks, for a text event's `chunk`. */
  chunk: number;
  /* The dialogs a hook opened that no hook, nor the end of a
     PermissionRequest's run, closed since, oldest first. */
  dialogs: OpenDialog[];
  /* The writer's turn, as its hooks tell it. */
  turn: WriterTurn;
  /* When the user's latest Enter on a run that can confirm a submit came. */
  typedEnterAt: number;
  /* When the latest Enter that submitted text came, the user's or Cowork's,
     in milliseconds, until a prompt's hook of the writer's reaches the tap.
     An Enter that answered a dialog submits none. Null otherwise. */
  unreportedEnterAt: number | null;
  /* When the pty host wrote Cowork's latest Enter that it wrote, as its
     receipt says (coworkEnterSent). An Enter the host refused, or whose
     receipt never came, leaves it as it was. */
  coworkEnterAt: number;
  /* The keys a take-back watch acts on since input() last read them. */
  watchKeys: WatchKey[];
  /* The terminal's width in columns, as the launcher last set it. */
  cols: number;
}

interface InputState {
  /* Where the parser stands in an escape sequence or a terminal reply's string.
     `string_esc` is an ESC inside a string, which ST (`ESC \`) ends. */
  escape: 'none' | 'esc' | 'csi' | 'ss3' | 'string' | 'string_esc';
  /* The last byte read opened a CSI, SS3 or string, so a chunk that ends here
     was an Alt key. */
  introduced: boolean;
  /* The byte after ESC that opened the current string. */
  stringIntroducer: string;
  /* The open CSI sequence's parameter and intermediate bytes, which tell the
     paste markers and the arrows apart; capped at CSI_BYTES_MAX. */
  csiBytes: string;
  paste: boolean;
  /* The open paste's text, for the prompt log. */
  pasteText: string;
  /* The line, as alternating blank and non-blank runs. */
  runs: Run[];
  /* The line is a command Claude Code holds. Read only while it holds text. */
  command: CommandStart | null;
  /* The line's first non-blank character is `/`, a path included. Read only
     while it holds text. */
  slash: boolean;
  /* The line's only text is one character that came alone in its chunk. */
  soloFirst: boolean;
  /* soloFirst was set in the open chunk, before the chunk's keys are all
     counted. */
  soloPending: boolean;
  /* The last character added was `\`, so the next Enter adds a new line. */
  continues: boolean;
  /* How many prompts Up stepped back through history from a blank line. */
  historyDepth: number;
  /* Up right after a submit took back the queued messages. */
  takenBack: boolean;
  /* The last key submitted a line. */
  submitted: boolean;
  /* The last chunk was the Esc key alone. */
  loneEsc: boolean;
  removed: Removed | null;
  stashed: Stashed | null;
  /* The keys the user pressed while this state lived, a terminal's own
     reports left out. Only its change within one chunk is read. */
  keys: number;
  /* `keys` when the open chunk started. */
  chunkStart: number;
  /* When the open chunk came, in milliseconds. */
  chunkAt: number;
  /* When the open chunk came on the counter's monotonic clock, or null for
     a counter with none. */
  chunkMonotonicAt: number | null;
  log: PromptLog;
}

/* The line readPrompt follows: its text, where Cowork's words start in it,
   and where the last pasted character ends. */
interface TrackedLine {
  text: string;
  coworkFrom: number | null;
  pastedTo: number;
}

/* Where readPrompt stands at one event of the log. */
interface Reading {
  /* Why the prompt is not clear, or null while the line is followed. */
  dirty: NotClearCause | null;
  /* The first cause since the last clean point that Send now's screen
     answer never types over (SEND_NOW_HELD_CAUSES), which names the hold in
     place of `dirty`, or null. */
  heldCause: NotClearCause | null;
  line: TrackedLine;
  /* After Ctrl+C on a line with text: that line, which Claude Code may still
     hold if the key only interrupted the writer. */
  alt: TrackedLine | null;
  /* How many characters at the line's start are SOLO_KEYs, each typed alone
     in its chunk while the line held only such keys. Claude Code may have
     taken any of them without inserting it. */
  soloPrefix: number;
  /* Ctrl+S may have put a line aside, which the next submit puts back. */
  stash: boolean;
  /* The dialogs a hook opened that no hook closed and no key answered since,
     oldest first. Claude Code shows the oldest and keeps each newer one
     waiting behind it. */
  dialogs: readonly OpenDialog[];
  /* A key went to an open dialog, or reached the prompt before the dialog
     drew, where the screen shows what it left. */
  dialogKeys: boolean;
  /* A picker no hook reports may be open, or may have closed and left the
     box to the screen: a command's (`command`) or the rewind list
     (`menu`). */
  picker: PickerCause | null;
  /* Ctrl+R's history search is open. */
  search: boolean;
  /* No recent prompt confirms the latest submit, so the counter can't tell
     whether Claude Code queued it, or whether its turn has shown anything. */
  unconfirmed: boolean;
  /* Until when, in milliseconds, Up may take the latest submit back out of
     Claude Code's queue: forever while its queue hasn't drained,
     TRAY_DRAIN_MARGIN_SECONDS past the drain once it has, and never for a
     prompt that was not queued. */
  queueUntil: number;
  /* The writer's launch set bypassPermissions, where Shift+Tab may open a
     dialog no hook reports. */
  readonly bypassLaunch: boolean;
  /* SendContext.screenOverLines. */
  readonly screenOverLines: boolean;
  /* A recalled key at or before this time, on the counter's monotonic
     clock, came at least KEY_ECHO_MS before the send's input mark, so the
     box the send's screen read shows clear while the writer is idle would
     show what it recalled; -Infinity when the send shows no such screen, or
     gives no mark or clock to time the key by. */
  readonly echoedBy: number;
}

/* What may have opened a picker no hook reports. */
type PickerCause = Extract<NotClearCause, 'command' | 'menu'>;

/* What Enter does to a line readPrompt follows. */
type TrackedEnter = 'newline' | 'nothing' | 'submit' | 'not_clear';

/* An Esc readPrompt may pair with a later one: when it came, its place in
   the log, whether the line Claude Code holds may have been empty there, and
   whether the tap saw the writer idle. */
interface PairableEsc {
  readonly at: number;
  readonly index: number;
  readonly empty: boolean;
  readonly idle: boolean;
}

/* A watch for the user's take-back keys, open from Cowork's next Enter. */
interface TakeBackWatch {
  open: boolean;
  readonly onKey: (key: TakeBackKey) => void;
}

const LOGGER = 'main.factory.redirects';
const CLEAR: PromptInput = { kind: 'clear' };
const DRAFT: PromptInput = { kind: 'draft' };
const POST_TIMEOUT_MS = 10_000;
/* Longer than either paste marker's bytes, so a capped string never matches one. */
const CSI_BYTES_MAX = 8;
/* The prompt log's bounds, and what it keeps once it passes one. */
const PROMPT_LOG_MAX_EVENTS = 4_096;
const PROMPT_LOG_MAX_CHARS = 1_048_576;
const PROMPT_LOG_KEEP_EVENTS = 3_072;
const PROMPT_LOG_KEEP_CHARS = 786_432;
/* Claude Code 2.1.337 reads a second Esc within 800 ms of the first as a
   double (its double-press helper's window). Key times reach it with jitter
   after main's, so a second Esc sooner than DOUBLE_ESC_MS reads as a double,
   one up to SINGLE_ESC_MS as either, and a later one as a lone Esc. */
const DOUBLE_ESC_MS = 400;
/* The SessionStart sources of a launch: a new session, a resumed one, and a
   sub-session's, which starts as a copy of its parent's conversation.
   Claude Code runs the hook only once its folder trust dialog is answered,
   and /clear and /compact start no launch. */
const LAUNCH_STARTS: ReadonlySet<string> = new Set(['startup', 'resume', 'fork']);
const SINGLE_ESC_MS = 1_000;
/* Claude Code 2.1.337 fires Interrupt 37 to 156 ms after the Esc or Ctrl+C
   that stopped the turn, so the key an Interrupt reports came less than this
   long before the hook reached the tap. */
const INTERRUPT_CLAIM_MS = 1_000;
/* The most take-back watches a session keeps; a newer one drops the oldest.
   tray-send.ts keeps one per send a tab's take-back watches follow, and at
   most RESTORE_WATCHES_MAX of those (its OPEN_SENDS_MAX open sends and the
   TRAY_REOPENABLE_KEPT returned ones), so each of them hears the tab's keys. */
const TAKE_BACK_WATCHES_MAX = RESTORE_WATCHES_MAX;
/* How long after an Enter that submitted a prompt at idle the counter waits
   for the prompt's hook. Claude Code 2.1.337 runs it about 30 to 60 ms after
   Enter, and the relay hands it to the tap after the shim starts. An Esc or
   Ctrl+C before it puts the prompt back in the input. */
const SUBMIT_HOOK_WAIT_MS = 5_000;
/* How long the window may hold the user's Enter while it attests the line:
   its attest's 1.5 s, and a margin for the IPC that brings the Enter. */
const SUBMIT_HELD_MS = 1_700;
const NO_SCREEN: Promise<ScreenSnapshot | null> = Promise.resolve(null);
/* The context of a read of the log at a key, where no send asks
   (dialogTakesKeys). */
const KEYS_CONTEXT: PromptContext = {
  askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], permissionMode: null, screenIdleClear: false, screenGated: false,
  sinceMarkMs: null,
};
/* The width the launcher starts each pty at (launcher.ts's INITIAL_COLS),
   until it sets another. */
const DEFAULT_COLS = 120;
/* The columns of a terminal row that the input box's text never takes: the
   glyph or its indent, the box's margin, and room for a word that wraps
   early. A live run at 120 columns put 111 characters on one row. */
const BOX_MARGIN_COLS = 10;

const ESC = '\x1b';
const BEL = '\x07';
const ENTER = '\r';
const LINE_FEED = '\n';
const BACKSPACE = '\x08';
const DELETE = '\x7f';
const TAB = '\t';
const CTRL_C = '\x03';
const CTRL_L = '\x0c';
const CTRL_N = '\x0e';
const CTRL_P = '\x10';
const CTRL_R = '\x12';
const CTRL_S = '\x13';
/* Claude Code's app:toggleTodos. */
const CTRL_T = '\x14';
const CTRL_U = '\x15';
const CTRL_W = '\x17';
const CTRL_Y = '\x19';
/* Claude Code's undo (chat:undo). */
const CTRL_UNDERSCORE = '\x1f';
const PASTE_START = '200';
const PASTE_END = '201';
const PASTE_TEXT_CONTROLS = new Set(['\r', '\n', '\t']);
/* The bytes after ESC that open OSC, DCS, SOS, PM and APC strings. */
const STRING_INTRODUCERS = new Set([']', 'P', 'X', '^', '_']);
const COMMAND_STARTS = new Set<string>(['/', '!']);
const BLANK = /^\s$/u;
const WORD_CHARACTER = /^[\p{L}\p{N}]$/u;
/* The bracketed paste markers around Cowork's pasted words. */
const COWORK_PASTE_MARKERS: readonly string[] = [`${ESC}[${PASTE_START}~`, `${ESC}[${PASTE_END}~`];
/* The `/` lines that run and return to the prompt with no menu, read with
   the line's blanks at both ends left out: `/clear`, and `/compact` with or
   without its focus. */
const FREE_COMMAND = /^\/(?:clear|compact(?:\s[\s\S]*)?)$/u;
const DIGIT = /^[0-9]$/;
/* A key Claude Code 2.1.337 may take without inserting it when it comes alone:
   `?` on an empty input opens the shortcuts help, and a digit may answer a
   dialog. */
const SOLO_KEY = /^[?0-9]$/;
/* The final bytes of Right, Left, End and Home, as CSI or SS3. */
const CURSOR_FINALS = new Set(['C', 'D', 'F', 'H']);
/* Shift+Tab's final byte, CSI with no parameters. */
const BACK_TAB_FINAL = 'Z';
/* Claude Code's Backspace takes the whole grapheme before the cursor. The
   counter reads graphemes from at most the line's last GRAPHEME_TAIL code
   units, so a cluster longer than that reads as more than one code point. */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const GRAPHEME_TAIL = 1_024;
/* CSI parameter prefixes that only a terminal's reports carry: DEC private
   replies (`?`), secondary device attributes (`>`) and SGR mouse (`<`). */
const REPORT_PREFIXES = new Set(['?', '>', '<']);
/* CSI finals of a terminal's reports: cursor position, device attributes,
   device status, mode and window reports. */
const REPORT_FINALS = new Set(['R', 'c', 'n', 'y', 't']);
/* The Notification Claude Code sends 6 s into a permission dialog, the one a
   teammate's permission ask sends (an agent team's leader shows that ask in
   its own tab), and the one it sends only while no dialog is on screen. */
const PERMISSION_NOTIFICATION = 'permission_prompt';
const TEAMMATE_NOTIFICATION = 'worker_permission_prompt';
const IDLE_NOTIFICATION = 'idle_prompt';
/* The hooks that open a dialog in the writer's tab, the Notification types
   that show one, and the hooks after which no dialog is open. */
const DIALOG_HOOKS = new Set(['PermissionRequest', 'Elicitation']);
const DIALOG_NOTIFICATIONS = new Set([
  PERMISSION_NOTIFICATION, 'elicitation_dialog', 'elicitation_url_dialog', TEAMMATE_NOTIFICATION,
]);
/* The hooks after which the dialogs their own agent opened are gone: the
   writer's for a hook with no agent id, a subagent's or teammate's for one
   that names it. A tool's report closes only its own call's dialog. */
const OWNER_CLOSE_HOOKS = new Set(['Stop', 'StopFailure', 'Interrupt', 'SubagentStop']);
const TOOL_REPORT_HOOKS = new Set(['PostToolUse', 'PostToolUseFailure']);
/* The hooks that end one tool call's pending mark, and the turn ends, which
   clear the marks of their own agent's calls: the writer's for a hook with no
   agent id, a subagent's or teammate's for one that names it (toolPending). */
const TOOL_END_HOOKS = new Set(['PostToolUse', 'PostToolUseFailure', 'PermissionDenied']);
const TURN_END_HOOKS = new Set(['Stop', 'StopFailure', 'Interrupt']);
/* The most ends of a session with no mark to clear that the counter keeps.
   The hooks of one call run within seconds of each other, so an end that
   waits for its PreToolUse is among the latest. */
const ENDED_CALLS_MAX = 64;
/* Claude Code 2.1.337's subagent tool, Agent, and its older name. */
const SUBAGENT_TOOLS = new Set(['Agent', 'Task']);
/* The ends of a PermissionRequest's run that close its ask. */
const ASK_CLOSING_ENDS = new Set<HookRunEnd>(['answered', 'cancelled']);
/* The oldest Claude Code that applies the first PermissionRequest hook's
   answer at once. An older one, such as 2.1.348, waits for every such hook, so
   another hook of the user's can keep the dialog on screen after the answer. */
const FIRST_ANSWER_APPLIES_VERSION = '2.1.350';
/* How soon after Cowork's Enter a PermissionRequest or a dialog's close
   may mean the Enter answered that dialog. */
const DIALOG_AFTER_ENTER_MS = 150;
/* The tools whose PermissionRequest shows a dialog with more than one
   answer: questions, or a plan's choices. */
const MULTI_ANSWER_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
/* The permission mode in which Shift+Tab may open a dialog no hook reports. */
const BYPASS_PERMISSIONS = 'bypassPermissions';

function freshLog(): PromptLog {
  return {
    events: [], chars: 0, run: '', chunk: 0, dialogs: [],
    turn: { phase: 'unknown', queued: false, submittedAt: null }, typedEnterAt: -Infinity, unreportedEnterAt: null,
    coworkEnterAt: -Infinity, watchKeys: [], cols: DEFAULT_COLS,
  };
}

function freshState(log: PromptLog): InputState {
  return {
    escape: 'none', introduced: false, stringIntroducer: '', csiBytes: '', paste: false, pasteText: '', runs: [],
    command: null, slash: false, soloFirst: false, soloPending: false, continues: false, historyDepth: 0,
    takenBack: false, submitted: false, loneEsc: false, removed: null, stashed: null, keys: 0, chunkStart: 0,
    chunkAt: 0, chunkMonotonicAt: null, log,
  };
}

function isControl(code: number): boolean {
  return code < 0x20 || code === 0x7f;
}

function isCommandStart(ch: string): ch is CommandStart {
  return COMMAND_STARTS.has(ch);
}

/* Runs alternate, so a line with text holds it in its first or second run. */
function hasText(state: InputState): boolean {
  return state.runs.length > 1 || state.runs[0]?.blank === false;
}

/* The line holds something Enter would send: text, a recalled prompt, or the
   queued messages Up took back. */
function holdsLine(state: InputState): boolean {
  return hasText(state) || state.historyDepth > 0 || state.takenBack;
}

/* A CSI sequence the terminal sent on its own, not for a key: focus in and
   out, a report, or a mouse event. */
function isTerminalReport(params: string, final: string): boolean {
  if (params === '' && (final === 'I' || final === 'O')) return true;
  return REPORT_PREFIXES.has(params[0]) || REPORT_FINALS.has(final);
}

/* The length of the line's first word while the line holds that word alone,
   0 for a line with no text, and -1 once a blank follows the word. */
function firstWordLength(state: InputState): number {
  const [first, second] = state.runs;
  if (!first) return 0;
  if (first.blank) {
    if (!second) return 0;
    return state.runs.length === 2 ? second.length : -1;
  }
  return state.runs.length === 1 ? first.length : -1;
}

function clearLine(state: InputState): void {
  state.runs = [];
  state.command = null;
  state.slash = false;
  state.soloFirst = false;
  state.continues = false;
  state.historyDepth = 0;
  state.takenBack = false;
}

function appendRun(state: InputState, run: Run): void {
  const last = state.runs.at(-1);
  if (last && last.blank === run.blank) {
    last.length += run.length;
    last.newline ||= run.newline;
  } else {
    state.runs.push({ ...run });
  }
}

/* Classifies the line by its first word as a non-blank character arrives. */
function readTextCharacter(state: InputState, ch: string, alone: boolean): void {
  const position = firstWordLength(state);
  if (position === 0) {
    const fresh = state.historyDepth === 0 && !state.takenBack;
    state.command = fresh && isCommandStart(ch) ? ch : null;
    state.slash = fresh && ch === '/';
    state.soloFirst = alone;
    state.soloPending = alone;
    return;
  }
  /* A second character in the same chunk: the first didn't come alone. */
  if (state.soloPending) state.soloFirst = false;
  state.soloPending = false;
  state.soloFirst &&= position === 1;
  if (position < 0) return;
  if (position === 1 && state.soloFirst && state.command === null && isCommandStart(ch)) {
    /* A menu or a view took the first character, so the line starts here. */
    const fresh = state.historyDepth === 0 && !state.takenBack;
    state.command = fresh ? ch : null;
    state.slash = fresh && ch === '/';
  } else if (state.command === '/' && (ch === '/' || (position === 1 && !WORD_CHARACTER.test(ch)))) {
    /* The first word is a path, or starts with punctuation: Claude Code sends
       the line as a prompt. */
    state.command = null;
  }
  state.soloFirst = false;
}

function addCharacter(state: InputState, ch: string, alone = false): void {
  const blank = BLANK.test(ch);
  if (!blank) readTextCharacter(state, ch, alone);
  state.continues = ch === '\\';
  appendRun(state, { blank, length: 1, newline: ch === LINE_FEED || ch === ENTER });
}

function addNewLine(state: InputState): void {
  addCharacter(state, LINE_FEED);
}

function removeCharacter(state: InputState): void {
  state.continues = false;
  const last = state.runs.at(-1);
  if (!last) return;
  last.length -= 1;
  if (last.length === 0) state.runs.pop();
}

/* Keeps what a delete took, for Ctrl+Y. A recalled prompt before the typed
   text stays, since a word delete only reaches into it. */
function keepRemoved(state: InputState, runs: Run[]): void {
  state.continues = false;
  if (runs.length === 0) return;
  const tookStart = !hasText(state);
  state.removed = { runs, command: tookStart ? state.command : null, slash: tookStart && state.slash };
}

function removeWord(state: InputState): void {
  const runs: Run[] = [];
  if (state.runs.at(-1)?.blank) runs.unshift(state.runs.pop()!);
  const word = state.runs.pop();
  if (word) runs.unshift(word);
  keepRemoved(state, runs);
}

/* Ctrl+U: back to the start of the line the cursor ends, or across the new
   line before it when the cursor already sits there. */
function removeToLineStart(state: InputState): void {
  const runs: Run[] = [];
  while (state.runs.length > 0 && !state.runs.at(-1)!.newline) runs.unshift(state.runs.pop()!);
  if (runs.length === 0 && state.runs.length > 0) runs.unshift(state.runs.pop()!);
  keepRemoved(state, runs);
  /* Nothing is left before the line start, so a recalled or taken-back
     prompt on that line went too. */
  if (state.runs.length === 0) clearLine(state);
}

function putBackRemoved(state: InputState): void {
  if (!state.removed) return;
  const hadText = hasText(state);
  for (const run of state.removed.runs) appendRun(state, run);
  if (!hadText && hasText(state)) {
    const fresh = state.historyDepth === 0 && !state.takenBack;
    state.command = fresh ? state.removed.command : null;
    state.slash = fresh && state.removed.slash;
    state.soloFirst = false;
  }
  state.continues = false;
}

/* Ctrl+S: puts a line aside and clears it, or on an empty prompt brings the
   line back. */
function stash(state: InputState): void {
  if (holdsLine(state)) {
    state.stashed = {
      runs: state.runs, command: state.command, slash: state.slash, historyDepth: state.historyDepth,
      takenBack: state.takenBack,
    };
    clearLine(state);
  } else if (state.stashed) {
    state.runs = state.stashed.runs.map((run) => ({ ...run }));
    state.command = state.stashed.command;
    state.slash = state.stashed.slash;
    state.historyDepth = state.stashed.historyDepth;
    state.takenBack = state.stashed.takenBack;
    state.soloFirst = false;
    state.continues = false;
    state.stashed = null;
  }
}

function countKey(state: InputState): void {
  state.keys += 1;
}

/* Where the last grapheme of `text` starts: the length Backspace leaves, since
   Claude Code 2.1.337's Backspace removes the whole grapheme before the
   cursor. */
function lastGraphemeStart(text: string): number {
  let from = Math.max(0, text.length - GRAPHEME_TAIL);
  /* Start the tail on a pair's first half, never between its halves. */
  const unit = text.charCodeAt(from);
  if (from > 0 && unit >= 0xdc00 && unit <= 0xdfff) from -= 1;
  let start = from;
  for (const { index } of GRAPHEMES.segment(text.slice(from))) start = from + index;
  return start;
}

/* The last grapheme of `text` holds more than one code point, such as an
   emoji with a skin tone, a flag or a letter with a combining mark. */
function endsInCluster(text: string): boolean {
  return [...text.slice(lastGraphemeStart(text))].length > 1;
}

/* The length Ctrl+U leaves: back to the last new line, or across it when the
   text ends there. */
function killLineLength(text: string): number {
  if (text.endsWith(LINE_FEED)) return text.length - 1;
  return text.lastIndexOf(LINE_FEED) + 1;
}

function eventChars(event: PromptEvent): number {
  return event.kind === 'text' || event.kind === 'paste' || event.kind === 'cowork_text' ? event.text.length : 0;
}

/* Keeps the log within its bounds. Past either one it drops its oldest
   events, and an overflow event in their place reads as not clear until a
   confirmed submit. */
function boundLog(log: PromptLog): void {
  if (log.events.length <= PROMPT_LOG_MAX_EVENTS && log.chars <= PROMPT_LOG_MAX_CHARS) return;
  let dropped = 0;
  while (dropped < log.events.length
    && (log.events.length - dropped > PROMPT_LOG_KEEP_EVENTS || log.chars > PROMPT_LOG_KEEP_CHARS)) {
    log.chars -= eventChars(log.events[dropped]);
    dropped += 1;
  }
  log.events = [{ kind: 'overflow' }, ...log.events.slice(dropped)];
}

function pushEvent(log: PromptLog, event: PromptEvent): void {
  log.events.push(event);
  log.chars += eventChars(event);
  boundLog(log);
}

/* Logs one event other than typed text and Enter, and carries the run an
   Enter's digest reads. A dialog, Ctrl+L, Shift+Tab and Ctrl+T leave the run
   as it is. */
function logEvent(log: PromptLog, event: PromptEvent): void {
  switch (event.kind) {
    case 'paste':
    case 'cowork_text':
      log.run += event.text;
      break;
    case 'line_feed':
      log.run += LINE_FEED;
      break;
    case 'backspace':
      log.run = log.run.slice(0, lastGraphemeStart(log.run));
      break;
    case 'kill_line':
      log.run = log.run.slice(0, killLineLength(log.run));
      break;
    case 'redraw':
    case 'toggle':
    case 'dialog':
      break;
    default:
      log.run = '';
  }
  pushEvent(log, event);
}

/* A key the counter can't follow, in the open chunk. */
function dirtyKey(state: InputState, cause: NotClearCause): PromptEvent {
  return { kind: 'dirty_key', cause, monotonicAt: state.chunkMonotonicAt };
}

/* Esc, Ctrl+C or a stop key now: when it came and the writer's turn then. */
function stopKey<K extends 'esc' | 'interrupt' | 'stop_key'>(kind: K, state: InputState) {
  return { kind, at: state.chunkAt, turn: { ...state.log.turn }, stopped: false };
}

/* An Enter submitted a prompt at idle less than SUBMIT_HOOK_WAIT_MS before
   `at`, and no hook of the writer's moved the turn since. */
function submitPending(turn: Readonly<WriterTurn>, at: number): boolean {
  return turn.submittedAt !== null && at - turn.submittedAt < SUBMIT_HOOK_WAIT_MS;
}

/* A turn of the writer's that a lone Esc at `at` would stop and whose prompt
   Claude Code 2.1.337 would put back in an empty input: it runs, nothing
   waits in its queue, and the screen right before the key, `after`, didn't
   show the latest prompt's turn had shown something; or its prompt's hook
   hasn't come yet (submitPending), as a live run showed at an Esc 50 to 300
   ms after Enter. */
function restores(turn: Readonly<WriterTurn>, at: number, after?: TakeBackScreen['after']): boolean {
  return (turn.phase === 'running' && !turn.queued && after !== 'output') || submitPending(turn, at);
}

/* The most columns of a row that hold the input's text at a terminal width:
   less than Claude Code's own, so a line that may wrap counts as wrapped.
   Cowork's own presses count rows by it too (tray-send.ts's pressesFor). */
export function rowWidth(cols: number): number {
  return Math.max(1, cols - BOX_MARGIN_COLS);
}

/* The columns `text` takes: two for each code point from U+1100 on, which
   counts every wide character and some narrow ones as wide. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += (ch.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1;
  return width;
}

/* The row Ctrl+U deletes is not the whole last line: Claude Code 2.1.337
   deletes back to the start of the row the cursor is on, so on a line that
   wraps it leaves the rows before. */
function killLeavesRows(text: string, width: number): boolean {
  return !text.endsWith(LINE_FEED) && displayWidth(text.slice(killLineLength(text))) > width;
}

/* Notes a key that may take Cowork's message back into the input, for the
   take-back watches: Up or Ctrl+P, which takes back what Claude Code still
   queues, and Esc, Ctrl+C or a stop key on an empty line, which puts back the
   prompt of a turn that has shown nothing yet. The watcher reads from the
   key's screen whether the turn showed something. */
function noteTakeBackKey(state: InputState, key: 'up' | 'stop'): void {
  if (key === 'up' || (!holdsLine(state) && restores(state.log.turn, state.chunkAt))) state.log.watchKeys.push(key);
}

/* Logs a character the user typed, joined to the text right before it unless
   that text is a lone SOLO_KEY. */
function logText(log: PromptLog, ch: string): void {
  log.run += ch;
  const last = log.events.at(-1);
  if (last?.kind !== 'text' || (last.alone && SOLO_KEY.test(last.text))) {
    pushEvent(log, { kind: 'text', text: ch, chunk: log.chunk, alone: false });
    return;
  }
  last.text += ch;
  last.alone = false;
  log.chars += ch.length;
  boundLog(log);
}

/* promptDigest of a run, or null for a run that can't confirm a submit: one
   with no text, or one that starts with `/` or `!`. */
function runDigest(run: string): string | null {
  const first = run.trimStart()[0];
  return first === undefined || isCommandStart(first) ? null : promptDigest(run);
}

/* Whether an open dialog takes the user's keys now, as readLog reads the log.
   The key that allows a tool closes its dialog there, while `dialogs` keeps
   it until a hook, so the user's keys go to the prompt while that tool runs. */
function dialogTakesKeys(log: PromptLog): boolean {
  return log.dialogs.length > 0 && readLog(log.events, KEYS_CONTEXT, -Infinity).dialogs.length > 0;
}

/* Logs the user's Enter. After a `\`, Enter adds a new line in place of the
   `\`, so it submits nothing and the run goes on. */
function logEnter(log: PromptLog, at: number): void {
  const continues = log.run.endsWith('\\');
  const digest = continues ? null : runDigest(log.run);
  log.run = continues ? `${log.run.slice(0, -1)}${LINE_FEED}` : '';
  if (digest !== null) {
    log.typedEnterAt = at;
    if (!dialogTakesKeys(log)) log.unreportedEnterAt = at;
    if (log.turn.phase !== 'running') log.turn.submittedAt = at;
  }
  pushEvent(log, { kind: 'enter', at, digest, chunk: log.chunk, alone: false });
}

/* Logs one key outside a paste. Ctrl+P and Ctrl+N come as cursor keys, and
   Ctrl+O (app:toggleTranscript) reads as a key the counter can't follow. */
function logKey(state: InputState, ch: string): void {
  const { log } = state;
  if (ch === ENTER) logEnter(log, state.chunkAt);
  else if (ch === LINE_FEED) logEvent(log, { kind: 'line_feed' });
  else if (ch === DELETE) logEvent(log, { kind: 'backspace' });
  else if (ch === CTRL_U) logEvent(log, { kind: 'kill_line', width: rowWidth(log.cols), cowork: false });
  else if (ch === CTRL_L) logEvent(log, { kind: 'redraw' });
  else if (ch === CTRL_T) logEvent(log, { kind: 'toggle', key: 'todos' });
  else if (ch === CTRL_C) {
    logEvent(log, stopKey('interrupt', state));
    noteTakeBackKey(state, 'stop');
  }
  else if (ch === CTRL_S) logEvent(log, { kind: 'stash' });
  else if (ch === TAB) logEvent(log, dirtyKey(state, 'menu'));
  else if (ch === CTRL_R) logEvent(log, { kind: 'search' });
  else if (ch === CTRL_UNDERSCORE) logEvent(log, dirtyKey(state, 'recalled'));
  /* Ctrl+W, Ctrl+Y, Ctrl+Backspace and the other control keys. */
  else if (isControl(ch.charCodeAt(0))) logEvent(log, dirtyKey(state, 'edit'));
  else logText(log, ch);
}

/* Logs a cursor or function key by its final byte, '' for one with
   parameters: Up and Down recall history, Up may also take back the queued
   messages, Left, Right, Home and End move the cursor, Shift+Tab cycles the
   mode, and any other does what the counter can't follow. */
function logCursorKey(state: InputState, final: string): void {
  if (final === 'A') {
    logEvent(state.log, { kind: 'up', at: state.chunkAt });
    noteTakeBackKey(state, 'up');
  } else if (final === 'B') logEvent(state.log, dirtyKey(state, 'recalled'));
  else if (CURSOR_FINALS.has(final)) logEvent(state.log, { kind: 'cursor' });
  else if (final === BACK_TAB_FINAL) logEvent(state.log, { kind: 'toggle', key: 'mode' });
  else logEvent(state.log, dirtyKey(state, 'edit'));
}

/* Reads a key that ends with ENTER outside a paste: a new line after `\`, or a
   submit. True when the line it submits counts. */
function readEnter(state: InputState): boolean {
  if (state.continues) {
    removeCharacter(state);
    addNewLine(state);
    return false;
  }
  const submits = holdsLine(state);
  const counts = !state.takenBack && (hasText(state) ? state.command === null : state.historyDepth > 0);
  clearLine(state);
  state.submitted = submits;
  return counts;
}

/* Two Escs in a row clear a line that holds text. */
function readDoubleEsc(state: InputState): void {
  state.submitted = false;
  if (holdsLine(state)) clearLine(state);
}

/* Reads the byte after an ESC, in the same chunk. */
function readAfterEsc(state: InputState, ch: string): void {
  state.escape = 'none';
  if (ch === '[') {
    state.escape = 'csi';
    state.csiBytes = '';
    state.introduced = true;
    return;
  }
  if (ch === 'O') {
    state.escape = 'ss3';
    state.introduced = true;
    return;
  }
  if (STRING_INTRODUCERS.has(ch)) {
    state.escape = 'string';
    state.stringIntroducer = ch;
    state.introduced = true;
    return;
  }
  state.submitted = false;
  countKey(state);
  if (ch === ESC) {
    /* Esc twice, joined in one chunk. The second ESC can still open a key. */
    if (!state.paste) {
      logEvent(state.log, { ...stopKey('esc', state), alone: false });
      noteTakeBackKey(state, 'stop');
    }
    readDoubleEsc(state);
    state.escape = 'esc';
    return;
  }
  /* An ESC the paste carries adds nothing. */
  if (state.paste) return;
  /* An Alt key: Alt+Backspace and Alt+Enter edit the line, any other adds
     no text. */
  logEvent(state.log, dirtyKey(state, 'edit'));
  if (ch === DELETE || ch === BACKSPACE) removeWord(state);
  else if (ch === ENTER) addNewLine(state);
}

/* Reads one byte of an open CSI sequence. */
function readCsi(state: InputState, ch: string): void {
  const code = ch.charCodeAt(0);
  if (code >= 0x20 && code <= 0x3f) {
    if (state.csiBytes.length < CSI_BYTES_MAX) state.csiBytes += ch;
    return;
  }
  state.escape = 'none';
  if (code < 0x40 || code > 0x7e) return;
  const report = isTerminalReport(state.csiBytes, ch);
  if (!report) countKey(state);
  if (ch === '~' && state.csiBytes === PASTE_START) {
    state.paste = true;
    state.pasteText = '';
    state.submitted = false;
    return;
  }
  if (ch === '~' && state.csiBytes === PASTE_END) {
    if (state.paste) logEvent(state.log, { kind: 'paste', text: state.pasteText.replace(/\r\n?/g, LINE_FEED) });
    state.paste = false;
    return;
  }
  if (state.paste) return;
  if (!report) logCursorKey(state, state.csiBytes === '' ? ch : '');
  if (state.csiBytes === '') readCursorKey(state, ch);
  else state.submitted = false;
}

/* Up on a blank line recalls a prompt from history, or right after a submit
   takes back the queued messages. Down steps back toward the draft. Other
   keys move the cursor, which the count doesn't follow. */
function readCursorKey(state: InputState, final: string): void {
  const afterSubmit = state.submitted;
  state.submitted = false;
  if (final === 'A') {
    if (!hasText(state) && !state.takenBack) {
      if (afterSubmit) state.takenBack = true;
      else state.historyDepth += 1;
    }
  } else if (final === 'B') {
    if (!hasText(state) && state.historyDepth > 0) state.historyDepth -= 1;
  }
}

/* Reads one byte of a terminal reply's string. */
function readString(state: InputState, ch: string): void {
  if (state.escape === 'string_esc') {
    /* ST ends the string. Another byte ends it too, and starts an escape. */
    if (ch === '\\') state.escape = 'none';
    else readAfterEsc(state, ch);
  } else if (ch === ESC) {
    state.escape = 'string_esc';
  } else if (ch === BEL) {
    state.escape = 'none';
  }
}

/* Reads one key outside any sequence. True when it submitted a line that counts. */
function readKey(state: InputState, ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (ch === ESC) {
    state.escape = 'esc';
    state.continues = false;
    return false;
  }
  countKey(state);
  if (state.paste) {
    if (!isControl(code) || PASTE_TEXT_CONTROLS.has(ch)) {
      addCharacter(state, ch);
      state.pasteText += ch;
    }
    return false;
  }
  if (ch === CTRL_P || ch === CTRL_N) {
    /* Claude Code reads Ctrl+P and Ctrl+N as Up and Down. */
    const final = ch === CTRL_P ? 'A' : 'B';
    logCursorKey(state, final);
    readCursorKey(state, final);
    return false;
  }
  logKey(state, ch);
  /* Alone so far; the chunk's end settles it once its keys are counted. */
  const alone = state.keys - state.chunkStart === 1;
  state.submitted = false;
  if (ch === ENTER) return readEnter(state);
  if (ch === LINE_FEED) addNewLine(state);
  else if (ch === DELETE) removeCharacter(state);
  else if (ch === BACKSPACE || ch === CTRL_W) removeWord(state);
  else if (ch === CTRL_U) removeToLineStart(state);
  else if (ch === CTRL_Y) putBackRemoved(state);
  else if (ch === CTRL_S) stash(state);
  else if (ch === CTRL_C) clearLine(state);
  else if (!isControl(code)) addCharacter(state, ch, alone);
  return false;
}

/* Feeds one chunk the user typed through the session's state, and answers how
   many of its Enters submitted a line that counts. */
function countSubmits(state: InputState, data: string): number {
  const afterLoneEsc = state.loneEsc;
  state.loneEsc = false;
  state.chunkStart = state.keys;
  state.log.chunk += 1;
  let submits = 0;
  for (const ch of data) {
    state.introduced = false;
    if ((state.escape === 'string' || state.escape === 'string_esc') && (ch === ENTER || ch === LINE_FEED)) {
      /* A reply never holds one, so the user typed this string after an Esc,
         and the log can't tell which keys of it reached the line. */
      state.escape = 'none';
      addCharacter(state, state.stringIntroducer);
      logEvent(state.log, dirtyKey(state, 'edit'));
    }
    switch (state.escape) {
      case 'esc':
        readAfterEsc(state, ch);
        continue;
      case 'csi':
        readCsi(state, ch);
        continue;
      case 'ss3':
        state.escape = 'none';
        countKey(state);
        if (!state.paste) {
          logCursorKey(state, ch);
          readCursorKey(state, ch);
        }
        continue;
      case 'string':
      case 'string_esc':
        readString(state, ch);
        continue;
      case 'none':
        break;
    }
    if (readKey(state, ch)) submits += 1;
  }
  endChunk(state, afterLoneEsc);
  const alone = state.keys - state.chunkStart === 1;
  /* A first character came alone only when it was the chunk's one key. */
  if (state.soloPending && !alone) state.soloFirst = false;
  state.soloPending = false;
  const { log } = state;
  const last = log.events.at(-1);
  if (alone && (last?.kind === 'text' || last?.kind === 'enter') && last.chunk === log.chunk
    && (last.kind === 'enter' || last.text.length === 1)) {
    last.alone = true;
    /* A digit alone in its chunk while a dialog is open answered it, so the
       prompt a later Enter submits doesn't hold it. */
    if (last.kind === 'text' && DIGIT.test(last.text) && log.dialogs.length > 0 && log.run.endsWith(last.text)) {
      log.run = log.run.slice(0, -1);
    }
  }
  return submits;
}

/* Settles what a chunk's last byte left open: an ESC is the Esc key, and an
   introducer is an Alt key. A second lone Esc in a row clears the line. A
   paste split across chunks keeps its place. */
function endChunk(state: InputState, afterLoneEsc: boolean): void {
  if (state.paste) return;
  if (state.introduced) {
    /* An Alt key. */
    state.introduced = false;
    state.escape = 'none';
    state.submitted = false;
    countKey(state);
    logEvent(state.log, dirtyKey(state, 'edit'));
    return;
  }
  if (state.escape !== 'esc') return;
  /* The Esc key. */
  state.escape = 'none';
  state.submitted = false;
  countKey(state);
  const alone = state.keys - state.chunkStart === 1;
  logEvent(state.log, { ...stopKey('esc', state), alone });
  noteTakeBackKey(state, 'stop');
  if (afterLoneEsc && alone) {
    readDoubleEsc(state);
    return;
  }
  state.loneEsc = alone;
}

/* A stop key Cowork pressed for the user. It counts as the user's key, but
   never posts and never clears the line the count reads. The log keeps it as
   its own event, which never pairs with the user's Esc. */
function pressStopKey(state: InputState): void {
  state.keys += 1;
  state.submitted = false;
  state.loneEsc = false;
  logEvent(state.log, stopKey('stop_key', state));
  noteTakeBackKey(state, 'stop');
}

/* An Enter as the placeholder it leaves when Cowork's Enter starts the log
   afresh, or nothing for one that can't confirm a submit. */
function pastEnter(event: PromptEvent): PromptEvent[] {
  if (event.kind !== 'enter' && event.kind !== 'cowork_enter' && event.kind !== 'past_enter') return [];
  return event.digest === null ? [] : [{ kind: 'past_enter', at: event.at, digest: event.digest }];
}

/* Logs what Cowork wrote: its words, as keys or as one bracketed paste, and
   its Enter. Cowork's Enter right after its words is a clean point the send
   read before typing, so the log starts again from it, keeping each earlier
   Enter as a placeholder so the recent prompts still pair one to one and in
   order. */
function logCoworkData(log: PromptLog, data: string, at: number): void {
  /* Ctrl+U, which Cowork presses to take its own words back out of the box
     (tray-send.ts's pressOutCoworkWords), deletes as the user's does. Cowork
     presses it only while the screen shows the box with a start of its
     words, as under Claude Code 2.1.348's ask drawn over a box that holds
     text, so its mark reads it as going to the box, not to a dialog or a
     picker (isCoworkWrite). A dialog that took a press before it drew is
     the screen check's to read: the screen the next send checks shows the
     dialog, and what the press left in the box (SendContext.screenGated). */
  if (data === CTRL_U) {
    logEvent(log, { kind: 'kill_line', width: rowWidth(log.cols), cowork: true });
    return;
  }
  const pasted = data.startsWith(COWORK_PASTE_MARKERS[0]);
  const unmarked = COWORK_PASTE_MARKERS.reduce((text, marker) => text.split(marker).join(''), data);
  const words = [...unmarked].filter((ch) => !isControl(ch.charCodeAt(0)) || ch === LINE_FEED || ch === TAB).join('');
  if (words) logEvent(log, { kind: 'cowork_text', text: words, pasted });
  if (!data.includes(ENTER)) return;
  const typed = log.events.at(-1)?.kind === 'cowork_text';
  const enter: PromptEvent = { kind: 'cowork_enter', at, digest: runDigest(log.run), typed, refused: false };
  log.run = '';
  if (typed) log.unreportedEnterAt = at;
  if (typed && log.turn.phase !== 'running') log.turn.submittedAt = at;
  if (!typed) {
    pushEvent(log, enter);
    return;
  }
  log.events = [...log.events.flatMap(pastEnter), enter];
  log.chars = 0;
}

/* Drops Cowork's words and the Ctrl+U presses that emptied the box of them
   (coworkWordsPressedOut), under the module header's rules: the log's
   latest events that are Cowork's words, its Ctrl+U or a dialog's open or
   close, when they hold Cowork's words. The dialogs among them, and every
   event before them, stay. Claude Code 2.1.337's ask hides the box, so the
   user's key that answers it comes before Cowork's presses and stops this
   walk, and words that wrapped past one row then read as `edit` until a
   confirmed submit, though Send now, which `edit` allows, still types the
   item. */
function dropPressedOutWords(log: PromptLog): void {
  let from = log.events.length;
  while (from > 0 && (isCoworkWrite(log.events[from - 1]) || log.events[from - 1].kind === 'dialog')) from -= 1;
  const latest = log.events.slice(from);
  /* Another event came since Cowork's words, such as a key of the user's,
     so the log keeps them. */
  if (!latest.some((event) => event.kind === 'cowork_text')) return;
  const dropped = latest.filter(isCoworkWrite);
  log.events = [...log.events.slice(0, from), ...latest.filter((event) => !isCoworkWrite(event))];
  log.chars -= dropped.reduce((chars, event) => chars + eventChars(event), 0);
}

function emptyLine(): TrackedLine {
  return { text: '', coworkFrom: null, pastedTo: 0 };
}

/* The line, and the one Claude Code may hold instead. */
function linesOf(reading: Reading): TrackedLine[] {
  return reading.alt ? [reading.line, reading.alt] : [reading.line];
}

function firstMark(text: string): string | undefined {
  return text.trimStart()[0];
}

function isSlashLine(line: TrackedLine): boolean {
  return firstMark(line.text) === '/';
}

function isBlank(line: TrackedLine): boolean {
  return firstMark(line.text) === undefined;
}

function holdsCoworkWords(line: TrackedLine): boolean {
  return line.coworkFrom !== null && line.text.length > line.coworkFrom;
}

/* The line holds Cowork's words and only blanks before them, all of which a
   write the pty refused would have left out of the real prompt. */
function holdsOnlyCoworkWords(line: TrackedLine): boolean {
  return holdsCoworkWords(line) && line.text.slice(0, line.coworkFrom ?? 0).trim() === '';
}

function appendText(line: TrackedLine, text: string, cowork: boolean, pasted: boolean): void {
  if (cowork && line.coworkFrom === null) line.coworkFrom = line.text.length;
  line.text += text;
  if (pasted) line.pastedTo = line.text.length;
}

/* Cuts the line to `length`, and false when that would cut into pasted text,
   which Claude Code may show as one placeholder. */
function cutLine(line: TrackedLine, length: number): boolean {
  if (length < line.pastedTo) return false;
  line.text = line.text.slice(0, length);
  if (line.coworkFrom !== null && length <= line.coworkFrom) line.coworkFrom = null;
  return true;
}

function notClear(cause: NotClearCause): PromptInput {
  return { kind: 'not_clear', cause };
}

/* The prompt goes not clear, with the first cause it met, and the first
   cause Send now's screen answer never types over, wherever it comes
   (Reading.heldCause). For Resume, whose `command` ends at an Enter
   or a Ctrl+C (endCommand), a later such cause takes its place, so that key
   can't end an open paste's hold. */
function makeDirty(reading: Reading, cause: NotClearCause): void {
  reading.dirty ??= cause;
  if (!isOneOf(SEND_NOW_HELD_CAUSES, cause)) return;
  if (reading.heldCause === null || (reading.screenOverLines && reading.heldCause === 'command')) reading.heldCause = cause;
}

/* Until when Up may take a confirmed submit back out of Claude Code's queue:
   forever while its queue hasn't drained, TRAY_DRAIN_MARGIN_SECONDS past the
   drain once it has, since Claude Code drains the queue only after the turn
   end's hooks return, and never for a prompt that was not queued. */
function queueEnd(prompt: RecentPrompt): number {
  if (!prompt.queued) return -Infinity;
  return (prompt.drainedAt?.getTime() ?? Infinity) + TRAY_DRAIN_MARGIN_SECONDS * 1_000;
}

/* Up at `at` may have taken the latest submit back into the input. */
function upTakesBack(reading: Reading, at: number): boolean {
  return reading.unconfirmed || at < reading.queueUntil;
}

/* The line Claude Code holds may be empty: the line is, or Ctrl+C may have
   emptied it, or it holds only keys Claude Code may never have inserted, the
   solo prefix or Cowork's words. */
function mayBeEmpty(reading: Reading): boolean {
  const lines = linesOf(reading);
  const onlyPrefix = reading.soloPrefix > 0 && reading.soloPrefix === reading.line.text.length;
  return onlyPrefix || lines.some((line) => line.text === '' || holdsOnlyCoworkWords(line));
}

/* A lone Esc took a submit back into the input: one no recent prompt
   confirms, or the prompt of a turn that had shown nothing yet by the
   screen at the Esc, which Claude Code 2.1.337 puts back in an empty input
   when Esc stops it. An Esc takes no
   queued prompt back: it stops the turn, and Claude Code submits the queue at
   once. */
function escTakesBack(reading: Reading, event: Extract<PromptEvent, { kind: 'esc' }>): boolean {
  return reading.unconfirmed || (mayBeEmpty(reading) && restores(event.turn, event.at, event.after));
}

/* A submit emptied the prompt. Claude Code puts a line Ctrl+S put aside back
   after it. `prompt` is the recent prompt that confirms the submit, if any. */
function submitted(reading: Reading, prompt: RecentPrompt | null): void {
  reading.dirty = null;
  reading.heldCause = null;
  reading.dialogKeys = false;
  reading.picker = null;
  reading.line = emptyLine();
  reading.alt = null;
  reading.soloPrefix = 0;
  reading.unconfirmed = prompt === null;
  reading.queueUntil = prompt === null ? -Infinity : queueEnd(prompt);
  if (reading.stash) {
    reading.stash = false;
    reading.dirty = 'stash';
  }
}

/* The keys a person pressed and the stop keys Cowork pressed for them, which
   in vim mode may leave insert mode. */
function isUserKey(event: PromptEvent): boolean {
  return event.kind !== 'cowork_text' && event.kind !== 'cowork_enter' && event.kind !== 'past_enter'
    && event.kind !== 'dialog' && event.kind !== 'overflow' && event.kind !== 'paused' && event.kind !== 'started';
}

/* The Enters whose run matches a recent prompt that reached the sidecar no
   earlier than the Enter, by their index in `events`, each with its prompt.
   Enters and prompts pair in order, each prompt with one Enter, and an Enter
   from before Cowork's latest Enter takes its part through its placeholder. */
function confirmedSubmits(events: readonly PromptEvent[], prompts: readonly RecentPrompt[]): Map<number, RecentPrompt> {
  const ordered = [...prompts].reverse().sort((a, b) => a.at.getTime() - b.at.getTime());
  const confirmed = new Map<number, RecentPrompt>();
  let next = 0;
  events.forEach((event, index) => {
    if (event.kind !== 'enter' && event.kind !== 'cowork_enter' && event.kind !== 'past_enter') return;
    if (event.digest === null) return;
    for (let j = next; j < ordered.length; j += 1) {
      if (ordered[j].digest === event.digest && ordered[j].at.getTime() >= event.at) {
        confirmed.set(index, ordered[j]);
        next = j + 1;
        return;
      }
    }
  });
  return confirmed;
}

/* Text, a paste or Cowork's words added to the line. A `/` line stays
   followed only while printable keys type it from an empty line, for a free
   command. A SOLO_KEY typed alone while the line holds only such keys joins
   the solo prefix, and a `/` or `!` after that prefix makes the line a
   command, since Claude Code may have taken the prefix without inserting
   it. */
function addToLine(reading: Reading, event: Extract<PromptEvent, { kind: 'text' | 'paste' | 'cowork_text' }>): void {
  const solo = event.kind === 'text' && event.alone && SOLO_KEY.test(event.text)
    && reading.soloPrefix === reading.line.text.length;
  const cowork = event.kind === 'cowork_text';
  const pasted = event.kind === 'paste' || (event.kind === 'cowork_text' && event.pasted);
  for (const line of linesOf(reading)) appendText(line, event.text, cowork, pasted);
  if (solo) reading.soloPrefix += 1;
  const lines = linesOf(reading);
  const afterPrefix = reading.soloPrefix > 0 ? firstMark(reading.line.text.slice(reading.soloPrefix)) : undefined;
  if (lines.some((line) => firstMark(line.text) === '!')) makeDirty(reading, 'command');
  else if (afterPrefix !== undefined && isCommandStart(afterPrefix)) makeDirty(reading, 'command');
  else if (lines.some(isSlashLine) && (event.kind !== 'text' || reading.alt !== null)) makeDirty(reading, 'command');
}

function removeFromLine(reading: Reading, length: (text: string) => number): void {
  for (const line of linesOf(reading)) {
    if (!cutLine(line, length(line.text))) {
      makeDirty(reading, 'edit');
      return;
    }
  }
  reading.soloPrefix = Math.min(reading.soloPrefix, reading.line.text.length);
}

/* Ctrl+C on a plain line with text clears it at idle, but may only interrupt
   a working writer. Like Esc, it takes no queued prompt back. */
function readInterrupt(reading: Reading): void {
  if (reading.alt !== null || reading.line.text === '') {
    makeDirty(reading, 'interrupt');
  } else if (reading.unconfirmed) {
    makeDirty(reading, 'taken_back');
  } else {
    reading.alt = reading.line;
    reading.line = emptyLine();
    reading.soloPrefix = 0;
  }
}

/* Two Escs Claude Code may have read as a double press. Its rewind helper
   counts every Esc on an empty idle line, whatever keys come between, so two
   Escs that each saw a line that may be empty pair across any keys. Its
   draft helper is the one a line with text reaches, and two Escs on such a
   line pair only with no key between them. */
function pairsWith(events: readonly PromptEvent[], first: PairableEsc, second: PairableEsc): boolean {
  if (second.at - first.at > SINGLE_ESC_MS) return false;
  if (first.empty && second.empty) return true;
  return events.slice(first.index + 1, second.index).every((event) => event.kind === 'dialog');
}

/* Two Escs that pair. Esc Esc clears a plain line that holds text, but only
   when the tap saw the writer idle at both: while it works, the first Esc
   stops the turn and Claude Code consumes it, so the draft stays. A second
   Esc from DOUBLE_ESC_MS to SINGLE_ESC_MS after the first may have been read
   either way. On a line that may be empty, Esc Esc opens the rewind list,
   and so it does on a line whose text Claude Code may never have inserted:
   Cowork's words alone, or the solo prefix alone. */
function readEscEsc(reading: Reading, first: PairableEsc, second: PairableEsc): void {
  const lines = linesOf(reading);
  if (lines.some(isSlashLine)) makeDirty(reading, 'command');
  else if (reading.dialogs.length > 0) reading.dialogKeys = true;
  else if (lines.some((line) => ENDS_ON_PICKER_TOKEN.test(line.text))) makeDirty(reading, 'menu');
  else if (reading.unconfirmed) makeDirty(reading, 'taken_back');
  else if (lines.some(holdsOnlyCoworkWords)) makeDirty(reading, 'cowork_words');
  else if (second.empty) openPicker(reading, 'menu');
  else if (!first.idle || !second.idle || second.at - first.at >= DOUBLE_ESC_MS) makeDirty(reading, 'esc');
  else {
    reading.line = emptyLine();
    reading.alt = null;
    reading.soloPrefix = 0;
  }
}

/* A key may have opened a picker no hook reports, which takes the keys after
   it. Once it closes, the box holds what the screen shows. */
function openPicker(reading: Reading, cause: PickerCause): void {
  reading.line = emptyLine();
  reading.alt = null;
  reading.soloPrefix = 0;
  reading.picker = cause;
}

/* A key after a picker may have opened, which the picker took, or the prompt
   once the picker closed: the screen shows what it left. A control key the
   counter can't follow (`edit`), such as Ctrl+X, whose pending chord no
   screen shows, reads as the picker's cause, and Shift+Tab in a
   bypassPermissions launch may open a dialog no hook reports (`menu`). */
function readPickerKey(reading: Reading, picker: PickerCause, event: PromptEvent): void {
  if (event.kind === 'dirty_key' && event.cause === 'edit') makeDirty(reading, picker);
  else if (event.kind === 'toggle' && event.key === 'mode' && reading.bypassLaunch) makeDirty(reading, 'menu');
}

/* An event while Ctrl+R's history search is open: true when the search took
   it. Text, Backspace and Ctrl+R edit the query or step to an older match.
   Ctrl+C while the writer is idle closes the search and puts back the line
   from before it. Any other event closes it, with the match the box may
   keep (`recalled`), and then reads as usual. */
function readSearchKey(reading: Reading, event: PromptEvent): boolean {
  if (event.kind === 'text' || event.kind === 'backspace' || event.kind === 'search') return true;
  reading.search = false;
  if (event.kind === 'interrupt' && event.turn.phase === 'idle' && !submitPending(event.turn, event.at)) return true;
  makeDirty(reading, 'recalled');
  return false;
}

/* Enter on the line readPrompt follows. */
function readTrackedEnter(reading: Reading): TrackedEnter {
  const lines = linesOf(reading);
  if (lines.every((line) => line.text.endsWith('\\'))) {
    for (const line of lines) {
      cutLine(line, line.text.length - 1);
      appendText(line, LINE_FEED, false, false);
    }
    return 'newline';
  }
  if (lines.some(isSlashLine)) {
    if (FREE_COMMAND.test(reading.line.text.trim())) {
      reading.line = emptyLine();
      reading.soloPrefix = 0;
      return 'nothing';
    }
    openPicker(reading, 'command');
    return 'nothing';
  }
  if (lines.every(isBlank)) return 'nothing';
  if (lines.some((line) => ENDS_ON_PICKER_TOKEN.test(line.text))) makeDirty(reading, 'menu');
  /* The line and the one Ctrl+C may have left differ in what Enter leaves,
     unless the line is empty, which Enter leaves empty either way. */
  else if (lines.some((line) => (isBlank(line) && line.text !== '') || line.text.endsWith('\\'))) {
    makeDirty(reading, 'interrupt');
  }
  return reading.dirty === null ? 'submit' : 'not_clear';
}

/* The user's or Cowork's Enter, with the recent prompt that confirms it.
   Cowork's Enter the pty took right after its words submits them, and so
   does a followed submit; either empties the line. An Enter that leaves the
   prompt not clear, or comes while it is, clears it only as a confirmed
   submit. */
function readSubmit(reading: Reading, event: Extract<PromptEvent, { kind: 'enter' | 'cowork_enter' }>, prompt: RecentPrompt | null): void {
  if (event.kind === 'cowork_enter' && event.typed && !event.refused) {
    submitted(reading, prompt);
    return;
  }
  if (event.kind === 'cowork_enter') makeDirty(reading, 'cowork_words');
  /* Keys that went to an open dialog or a picker left the line, so an Enter
     there submits a line only a recent prompt confirms. */
  if (reading.dirty === null && reading.picker === null && !(reading.dialogs.length > 0 && reading.dialogKeys)) {
    const enter = readTrackedEnter(reading);
    if (enter === 'submit') submitted(reading, prompt);
    if (enter !== 'not_clear') return;
  }
  if (prompt) submitted(reading, prompt);
  else if (reading.screenOverLines && event.kind === 'enter') endCommand(reading);
}

/* An Enter or a Ctrl+C after a `/` or `!` line the counter couldn't follow
   sent it or cleared it, or left it in the box for the screen to show
   (SendContext.screenOverLines). The prompt stays not clear, under a cause
   the screen answers for. */
function endCommand(reading: Reading): void {
  if (reading.heldCause !== 'command') return;
  reading.heldCause = null;
  if (reading.dirty === 'command') reading.dirty = 'edit';
}

/* Drops the line Ctrl+C may have left once it reads as the line itself. */
function settleAlt(reading: Reading): void {
  const { alt, line } = reading;
  if (alt && alt.text === line.text && alt.coworkFrom === line.coworkFrom && alt.pastedTo === line.pastedTo) reading.alt = null;
}

/* A key answered the dialog on screen, the oldest open one, and closed it
   unless only a hook closes it. With none left, the keys are the prompt's. */
function answerDialog(reading: Reading): void {
  if (reading.dialogs[0]?.closesAtKey) reading.dialogs = reading.dialogs.slice(1);
}

/* A hook opened a dialog, or closed one, which a key may have closed
   already. */
function readDialog(reading: Reading, { open, dialog }: Extract<PromptEvent, { kind: 'dialog' }>): void {
  reading.dialogs = open ? [...reading.dialogs, dialog] : reading.dialogs.filter((other) => other !== dialog);
}

/* A key while the writer's hooks say a dialog is open. A digit, Enter or Esc
   alone in its chunk answers the dialog, and any other key may have gone to
   the dialog. The dialog draws some time after its hook, and Claude Code
   2.1.337 puts the keys typed before that in the prompt, so each digit onto a
   line that holds only the solo prefix reads as a solo key there too. An Esc
   that answers a dialog takes no queued prompt back; only a submit no recent
   prompt confirms makes it read as `taken_back`. Any other key leaves what
   the screen shows once the dialog closes (dialogKeys), except a control key
   the log can't follow (`edit`), such as Ctrl+X, whose pending chord no
   screen shows. */
function readDialogKey(reading: Reading, event: PromptEvent): void {
  if (event.kind === 'text' && event.alone && DIGIT.test(event.text)) {
    if (reading.dirty === null && reading.soloPrefix === reading.line.text.length) addToLine(reading, event);
    answerDialog(reading);
  } else if (event.kind === 'esc' && event.alone) {
    if (reading.unconfirmed) makeDirty(reading, 'taken_back');
    answerDialog(reading);
  } else if (event.kind === 'enter' && event.alone) {
    answerDialog(reading);
  } else if (event.kind === 'dirty_key' && event.cause === 'edit') {
    makeDirty(reading, 'dialog');
  } else {
    reading.dialogKeys = true;
  }
}

/* One event while the line is followed. */
function readFollowed(reading: Reading, event: PromptEvent): void {
  if (isSlashLine(reading.line) && event.kind !== 'text' && event.kind !== 'backspace') {
    makeDirty(reading, 'command');
    return;
  }
  const lines = linesOf(reading);
  switch (event.kind) {
    case 'text':
    case 'paste':
    case 'cowork_text':
      addToLine(reading, event);
      return;
    case 'line_feed':
      for (const line of lines) appendText(line, LINE_FEED, false, false);
      return;
    case 'backspace':
      /* Claude Code's Backspace takes the whole grapheme, which a line the
         counter follows may not end on, such as a cluster typed with a
         character Claude Code never inserted. */
      if (lines.some((line) => endsInCluster(line.text))) makeDirty(reading, 'edit');
      else removeFromLine(reading, lastGraphemeStart);
      return;
    case 'kill_line':
      if (lines.some((line) => killLeavesRows(line.text, event.width))) makeDirty(reading, 'edit');
      else removeFromLine(reading, killLineLength);
      return;
    case 'interrupt':
      readInterrupt(reading);
      return;
    case 'cursor':
      /* The counter follows the line as typed at its end. */
      if (reading.line.text !== '' || reading.alt !== null) makeDirty(reading, 'edit');
      return;
    case 'toggle':
      /* In a launch that set bypassPermissions, Shift+Tab may open the
         'Switch to bypass permissions?' dialog, which no hook reports. */
      if (lines.some((line) => ENDS_ON_PICKER_TOKEN.test(line.text))) makeDirty(reading, 'menu');
      else if (event.key === 'mode' && reading.bypassLaunch) makeDirty(reading, 'menu');
      return;
    case 'up':
      makeDirty(reading, upTakesBack(reading, event.at) ? 'taken_back' : 'recalled');
      return;
    case 'esc':
      /* A lone Esc only stops the writer's turn, or closes a picker
         token's suggestions. */
      if (escTakesBack(reading, event)) makeDirty(reading, 'taken_back');
      return;
    case 'search':
      reading.search = true;
      return;
    case 'dirty_key':
      if (echoed(reading, event)) return;
      makeDirty(reading, event.cause);
      return;
    default:
      return;
  }
}

/* A recalled key whose recall the box the send's screen read shows clear
   would show by now (Reading.echoedBy), so it left nothing there. readEvent
   hands a key that came while a hook's dialog was open to readDialogKey,
   never here. */
function echoed(reading: Reading, event: Extract<PromptEvent, { kind: 'dirty_key' }>): boolean {
  return event.cause === 'recalled' && event.monotonicAt !== null && event.monotonicAt <= reading.echoedBy;
}

/* Cowork's words, or the Ctrl+U it pressed to take them back out of the
   box, which the log reads as going to the box, not to an open dialog or
   picker (logCoworkData). */
function isCoworkWrite(event: PromptEvent): boolean {
  return event.kind === 'cowork_text' || (event.kind === 'kill_line' && event.cowork);
}

/* One event of the log other than Esc Esc, with the recent prompt that
   confirms it when it is an Enter. */
function readEvent(reading: Reading, event: PromptEvent, prompt: RecentPrompt | null): void {
  switch (event.kind) {
    case 'dialog':
      readDialog(reading, event);
      return;
    case 'overflow':
    case 'paused':
      makeDirty(reading, event.kind);
      return;
    case 'past_enter':
    case 'started':
      return;
    case 'stash':
      reading.stash = true;
      makeDirty(reading, 'stash');
      return;
    case 'stop_key':
      makeDirty(reading, 'esc');
      return;
    case 'enter':
      if (reading.dialogs.length > 0 && prompt === null) readDialogKey(reading, event);
      else readSubmit(reading, event, prompt);
      return;
    case 'cowork_enter':
      readSubmit(reading, event, prompt);
      return;
    default:
      if (reading.dialogs.length > 0 && !isCoworkWrite(event)) readDialogKey(reading, event);
      else if (reading.dirty !== null) readUnfollowed(reading, event);
      else if (reading.picker !== null && !isCoworkWrite(event)) readPickerKey(reading, reading.picker, event);
      else readFollowed(reading, event);
      if (reading.screenOverLines && event.kind === 'interrupt') endCommand(reading);
  }
}

/* One event once the prompt went not clear, where the counter no longer
   follows the line. The user's text or paste that starts with `/` or `!`
   may start a command line (`command`), which then names the hold
   (Reading.heldCause). */
function readUnfollowed(reading: Reading, event: PromptEvent): void {
  if (event.kind !== 'text' && event.kind !== 'paste') return;
  const first = firstMark(event.text);
  if (first !== undefined && isCommandStart(first)) makeDirty(reading, 'command');
}

/* The index of the log's latest launch start, or 0 when it holds none. */
function latestStart(events: readonly PromptEvent[]): number {
  for (let index = events.length - 1; index >= 0; index -= 1) if (events[index].kind === 'started') return index;
  return 0;
}

/* What the prompt holds, read from a session's log with a send's context
   and the latest time a recalled key may have come to show on the send's
   screen read (Reading.echoedBy), under the rules in this module's
   header. */
function readPrompt(events: readonly PromptEvent[], context: PromptContext, echoedBy: number): PromptInput {
  return answerOf(readLog(events, context, echoedBy), context);
}

/* Where readPrompt stands past the log's last event. */
function readLog(events: readonly PromptEvent[], context: PromptContext, echoedBy: number): Reading {
  const confirmed = confirmedSubmits(events, context.recentPrompts);
  const vim = context.editorMode !== 'normal';
  const reading: Reading = {
    dirty: null, line: emptyLine(), alt: null, soloPrefix: 0, stash: false, dialogs: [], dialogKeys: false, picker: null, search: false,
    unconfirmed: false, queueUntil: -Infinity, bypassLaunch: context.permissionMode === BYPASS_PERMISSIONS, echoedBy, heldCause: null,
    screenOverLines: context.screenOverLines === true,
  };
  /* The latest Esc a later one may pair with. An Esc an Interrupt reported
     stopping the turn, or one that answered a dialog, was consumed and pairs
     with none. */
  let open: PairableEsc | null = null;
  /* Keys from before the latest launch's start went to Claude Code's
     startup screens, such as its folder trust dialog, which no hook reports,
     or to the run before it. The screen shows the box clear while the writer
     is idle, so none of them is in the prompt. */
  const from = context.screenIdleClear ? latestStart(events) : 0;
  for (let index = from; index < events.length; index += 1) {
    const event = events[index];
    /* The screen shows what the pause dropped is gone. */
    if (event.kind === 'paused' && context.screenIdleClear) continue;
    /* A vim box reads clear only in insert mode (claude-screen.ts's
       readScreenVerdict), so such a screen shows that Cowork's stop key left
       it there. */
    const stayedInInsert = event.kind === 'stop_key' && context.screenIdleClear;
    if (vim && isUserKey(event) && !stayedInInsert) makeDirty(reading, 'vim_keys');
    if (reading.search && readSearchKey(reading, event)) continue;
    if (event.kind === 'esc' && !event.stopped && !(reading.dialogs.length > 0 && event.alone)) {
      const esc: PairableEsc = { at: event.at, index, empty: mayBeEmpty(reading), idle: event.turn.phase === 'idle' && !submitPending(event.turn, event.at) };
      if (open !== null && pairsWith(events, open, esc)) {
        if (reading.dirty === null && reading.picker === null) readEscEsc(reading, open, esc);
        open = null;
        continue;
      }
      open = esc;
    }
    readEvent(reading, event, confirmed.get(index) ?? null);
    settleAlt(reading);
  }
  return reading;
}

/* The prompt's answer once readPrompt read the whole log. A cause Send
   now's screen answer never types over names a not-clear prompt wherever
   it came, so every reader of the answer sees it. */
function answerOf(reading: Reading, context: PromptContext): PromptInput {
  const noticeGone = reading.dialogs.length > 0 && reading.dialogs.every((dialog) => dialog.noticeOnly)
    && context.screenIdleClear && context.listedIdle === true;
  if (reading.dialogs.length > 0 && !noticeGone) return notClear('dialog');
  if (reading.dirty !== null) return notClear(reading.heldCause ?? reading.dirty);
  if (reading.search) return notClear('recalled');
  if (reading.dialogKeys && !context.screenGated) return notClear('dialog');
  if (reading.picker !== null && !context.screenGated) return notClear(reading.picker);
  if (reading.screenOverLines && reading.alt !== null && reading.line.text === '') return notClear('interrupt');
  const lines = linesOf(reading);
  if (lines.some(isSlashLine)) return notClear('command');
  if (lines.some(holdsCoworkWords)) return notClear('cowork_words');
  if (reading.alt === null && reading.line.text === '') return CLEAR;
  /* One digit typed alone onto an empty line, after an ask the writer's
     hooks saw since its last prompt, or while a dialog that is now gone
     showed: the digit answered it. */
  if (reading.alt === null && reading.soloPrefix === 1 && DIGIT.test(reading.line.text) && (context.askedSincePrompt || noticeGone)) return CLEAR;
  return DRAFT;
}

/* A tool as the log of a dialog right after Cowork's Enter names it: a
   Claude Code tool by its own name, an MCP tool as `mcp`, and any other
   name as `other`, so no MCP server name of the user's reaches the log. */
function toolLabel(tool: string | null): string {
  if (tool === null) return 'unknown';
  if (tool.startsWith('mcp__')) return 'mcp';
  return /^[A-Za-z]{1,40}$/.test(tool) ? tool : 'other';
}

/* Logs a PermissionRequest, or a dialog's close, at `at` within
   DIALOG_AFTER_ENTER_MS after Cowork's latest Enter, which may have answered
   that dialog. */
function warnNearCoworkEnter(sessionId: string, log: PromptLog, at: number, tool: string | null): void {
  const after = at - log.coworkEnterAt;
  if (after < 0 || after > DIALOG_AFTER_ENTER_MS) return;
  diagnostic(LOGGER, 'WARNING', `factory_tray_enter_near_dialog_${toolLabel(tool)}`, { session_id: sessionId, duration_ms: after });
}

function opensDialog(hook: ClaudeHookSeen): boolean {
  return DIALOG_HOOKS.has(hook.event)
    || (hook.event === 'Notification' && hook.notificationType !== null && DIALOG_NOTIFICATIONS.has(hook.notificationType));
}

/* A PermissionRequest for a tool whose dialog one key answers. */
function closesAtKey(hook: ClaudeHookSeen): boolean {
  return hook.event === 'PermissionRequest' && hook.toolName !== null && !MULTI_ANSWER_TOOLS.has(hook.toolName);
}

/* Who opened the dialog a hook opens. */
function dialogOwner(hook: ClaudeHookSeen): DialogOwner {
  if (hook.notificationType === TEAMMATE_NOTIFICATION) return 'pane_teammate';
  return hook.agentId === null ? 'writer' : `agent:${hook.agentId}`;
}

/* `from` came at least DIALOG_PROMPT_GRACE_SECONDS before `to`. */
function graceBefore(from: number | undefined, to: number): boolean {
  return from !== undefined && to - from >= DIALOG_PROMPT_GRACE_SECONDS * 1_000;
}

/* The owner whose turn a hook names: the writer's for a hook with no agent
   id, and otherwise the subagent's or teammate's. */
function hookOwner(hook: ClaudeHookSeen): DialogOwner {
  return hook.agentId === null ? 'writer' : `agent:${hook.agentId}`;
}

/* Whether a tool's report is about the call a dialog asks for: by the call's
   tool_use_id where the dialog's mark and the report both name one, which
   tells two identical calls apart, and otherwise by the tool call's digest. */
function reportsCallOf(dialog: OpenDialog, hook: ClaudeHookSeen): boolean {
  const toolUseId = dialog.mark?.toolUseId ?? null;
  return toolUseId !== null && hook.toolUseId !== null ? toolUseId === hook.toolUseId : dialog.call === hook.toolCall;
}

/* Whether a hook, at `at` on main's clock, shows that an open dialog is no
   longer on screen, under the rules in this module's header. A tool's report
   closes only the dialog of its own call, and one that names no call. */
function closesDialog(log: PromptLog, hook: ClaudeHookSeen, at: number, dialog: OpenDialog): boolean {
  if (hook.event === 'SessionEnd') return true;
  if (TOOL_REPORT_HOOKS.has(hook.event)) return dialog.owner === hookOwner(hook) && (dialog.call === null || reportsCallOf(dialog, hook));
  if (OWNER_CLOSE_HOOKS.has(hook.event)) return dialog.owner === hookOwner(hook);
  if (hook.event === 'UserPromptSubmit') {
    return hook.agentId === null && dialog.owner === 'writer' && !dialog.question && graceBefore(dialog.at, log.typedEnterAt);
  }
  return hook.event === 'Notification' && hook.notificationType === IDLE_NOTIFICATION
    && (dialog.owner === 'pane_teammate' || dialog.noticeOnly) && graceBefore(dialog.at, at);
}

/* Moves the writer's turn along at one of its own hooks, under the rules in
   this module's header. A subagent's or a teammate's hook names its agent
   and moves nothing. `at` is the hook's time on main's clock. */
function trackTurn(log: PromptLog, hook: ClaudeHookSeen, at: number): void {
  if (hook.agentId !== null) return;
  const { turn } = log;
  switch (hook.event) {
    case 'UserPromptSubmit': {
      const entered = log.unreportedEnterAt !== null && at - log.unreportedEnterAt < SUBMIT_HOOK_WAIT_MS;
      if (turn.phase !== 'running') Object.assign(turn, { phase: 'running', queued: false });
      else if (!hook.peerPrompt || entered) turn.queued = true;
      turn.submittedAt = null;
      log.unreportedEnterAt = null;
      return;
    }
    case 'PostToolUse':
      /* A tool step folds the queued prompts into the turn. */
      Object.assign(turn, { phase: 'running', queued: false, submittedAt: null });
      return;
    case 'PostToolUseFailure':
    case 'PermissionRequest':
    case 'Elicitation':
      Object.assign(turn, { phase: 'running', submittedAt: null });
      return;
    case 'Stop':
    case 'StopFailure':
    case 'Interrupt':
      /* Claude Code runs what its queue holds as a turn of its own. */
      if (turn.queued) Object.assign(turn, { phase: 'running', queued: false });
      else turn.phase = 'idle';
      turn.submittedAt = null;
      return;
    case 'SessionEnd':
      Object.assign(turn, { phase: 'idle', queued: false, submittedAt: null });
      return;
    default:
      return;
  }
}

/* The user's Esc or Ctrl+C, or a stop key Cowork pressed, that an Interrupt
   at `at` reports stopping the turn: the earliest such key less than
   INTERRUPT_CLAIM_MS before it that came while the tap didn't see the writer
   idle, and that no Interrupt reported yet. Only the user's own Interrupt,
   from the terminal, for a stopped turn or a denied permission, reports one. */
function claimStopKey(log: PromptLog, hook: ClaudeHookSeen, at: number): void {
  if (hook.agentId !== null || hook.source !== 'user' || hook.via === 'client') return;
  if (hook.reason !== 'stop' && hook.reason !== 'permission_denied') return;
  let claimed: Extract<PromptEvent, { kind: 'esc' | 'interrupt' | 'stop_key' }> | null = null;
  for (let index = log.events.length - 1; index >= 0; index -= 1) {
    const event = log.events[index];
    if (event.kind !== 'esc' && event.kind !== 'interrupt' && event.kind !== 'stop_key') continue;
    if (at - event.at >= INTERRUPT_CLAIM_MS) break;
    if (!event.stopped && event.turn.phase !== 'idle') claimed = event;
  }
  if (claimed) claimed.stopped = true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function readCounted(body: unknown): RedirectCounted | null {
  return isRecord(body) && typeof body.recorded === 'boolean' ? { recorded: body.recorded } : null;
}

export function createRedirectCounter(deps: RedirectCounterDeps): RedirectCounter {
  const bySession = new Map<string, InputState>();
  /* Each session's prompt log. It outlives a parse state Cowork's own Enter
     starts afresh. */
  const logs = new Map<string, PromptLog>();
  /* For each session, the mark of the last chunk that held a key. It
     outlives a state Cowork's own Enter starts afresh. */
  const lastKey = new Map<string, number>();
  /* For each session, when its last key came on the monotonic clock
     (RedirectCounterDeps.monotonicNow), or Infinity for a key a counter
     with no clock timed by nothing: the user's, a stop key Cowork pressed,
     Cowork's own words or Enter, or a hook's dialog open or close that
     keysSince counts. Send now's screen answer (SendContext.screenOverKeys)
     and keyAgeMs read it. */
  const lastKeyAt = new Map<string, number>();
  /* For each session, the mark of Cowork's last stop key there. */
  const lastStopKey = new Map<string, number>();
  /* The mark of each session's latest key of the user's, for userKeysSince. */
  const lastUserKey = new Map<string, number>();
  /* Each session's take-back watches, oldest first. */
  const takeBackWatches = new Map<string, TakeBackWatch[]>();
  /* For each session whose window attests a submitted line, until when it
     may hold the Enter, on deps.now's clock. */
  const heldSubmits = new Map<string, number>();
  /* Each session's tool calls between their PreToolUse and their end,
     oldest first. */
  const toolCalls = new Map<string, ToolMark[]>();
  /* For each session, the tool_use_ids of the latest ends that found no
     mark, oldest first, at most ENDED_CALLS_MAX. */
  const endedCalls = new Map<string, Set<string>>();
  /* The sessions a hook came from since their terminal started. */
  const hooked = new Set<string>();
  /* The version of the CLI each session's launch started, for the sessions
     whose launch read one. */
  const cliVersions = new Map<string, string>();
  /* Each session's Cowork Enter on its way to the pty, settled once the pty
     host answered for it. */
  const entersOnTheirWay = new Map<string, Promise<void>>();
  let marks = 0;

  /* Marks a tool call pending at its PreToolUse and clears it at its end,
     under the module header's rules. Answers the pending mark of the call a
     PermissionRequest asks for, if any. An ask matched by its digest takes no
     mark that an open dialog holds, so each of two identical asks has its
     own. */
  function trackToolCall(sessionId: string, hook: ClaudeHookSeen): ToolMark | null {
    const marks = toolCalls.get(sessionId);
    if (hook.event === 'PreToolUse') {
      if (hook.toolUseId !== null && endedCalls.get(sessionId)?.delete(hook.toolUseId)) return null;
      const mark = { toolUseId: hook.toolUseId, call: hook.toolCall, tool: hook.toolName, agentId: hook.agentId };
      toolCalls.set(sessionId, [...marks ?? [], mark]);
    } else if (hook.event === 'PermissionRequest') {
      const held = logs.get(sessionId)?.dialogs.map((dialog) => dialog.mark) ?? [];
      return marks?.find((mark) => (hook.toolUseId !== null
        ? mark.toolUseId === hook.toolUseId
        : hook.toolCall !== null && mark.call === hook.toolCall && mark.agentId === hook.agentId && !held.includes(mark))) ?? null;
    } else if (TOOL_END_HOOKS.has(hook.event)) {
      const mark = marks?.find((open) => open.toolUseId === hook.toolUseId) ?? null;
      if (mark) clearMark(sessionId, mark);
      else if (hook.toolUseId !== null) keepEnd(sessionId, hook.toolUseId);
    } else if (hook.event === 'SubagentStart') {
      clearMark(sessionId, marks?.find((mark) => mark.tool !== null && SUBAGENT_TOOLS.has(mark.tool)) ?? null);
    } else if (hook.event === 'SessionEnd') {
      toolCalls.delete(sessionId);
      endedCalls.delete(sessionId);
    } else if (TURN_END_HOOKS.has(hook.event) || (hook.event === 'SubagentStop' && hook.agentId !== null)) {
      clearMarksOf(sessionId, hook.agentId);
    }
    return null;
  }

  /* Keeps the end of a call that has no mark, for a PreToolUse of the same
     call that comes after it, and drops the oldest past ENDED_CALLS_MAX. */
  function keepEnd(sessionId: string, toolUseId: string): void {
    const ended = endedCalls.get(sessionId) ?? new Set<string>();
    endedCalls.set(sessionId, ended.add(toolUseId));
    if (ended.size > ENDED_CALLS_MAX) {
      const [oldest] = ended;
      ended.delete(oldest);
    }
  }

  /* Clears the pending marks of one owner's calls: the writer's for a null
     agent id, and otherwise that subagent's or teammate's. */
  function clearMarksOf(sessionId: string, agentId: string | null): void {
    const left = (toolCalls.get(sessionId) ?? []).filter((mark) => mark.agentId !== agentId);
    if (left.length > 0) toolCalls.set(sessionId, left);
    else toolCalls.delete(sessionId);
  }

  /* Clears one pending mark, if the session still has it. */
  function clearMark(sessionId: string, mark: ToolMark | null): void {
    const marks = toolCalls.get(sessionId);
    if (!mark || !marks?.includes(mark)) return;
    const left = marks.filter((open) => open !== mark);
    if (left.length > 0) toolCalls.set(sessionId, left);
    else toolCalls.delete(sessionId);
  }

  /* The prompt log's part of a hook: the writer's turn, the stop key an
     Interrupt claims, and the dialogs. Answers the dialog the hook opened,
     if any. */
  function logHook(sessionId: string, hook: ClaudeHookSeen, mark: ToolMark | null): OpenDialog | null {
    const at = deps.now().getTime();
    if (hook.event === 'SessionEnd') takeBackWatches.delete(sessionId);
    /* A session that ended keeps no log it didn't have. */
    const log = hook.event === 'SessionEnd' ? logs.get(sessionId) : logOf(sessionId);
    if (!log) return null;
    trackTurn(log, hook, at);
    if (hook.event === 'SessionStart' && hook.agentId === null && hook.source !== null && LAUNCH_STARTS.has(hook.source)) {
      pushEvent(log, { kind: 'started' });
    }
    if (hook.event === 'Interrupt') claimStopKey(log, hook, at);
    if (opensDialog(hook)) {
      if (hook.event === 'PermissionRequest') warnNearCoworkEnter(sessionId, log, at, hook.toolName);
      markHookKey(sessionId);
      /* Claude Code's reminder of a permission dialog on screen. */
      if (log.dialogs.length > 0 && hook.notificationType === PERMISSION_NOTIFICATION) return null;
      const question = hook.toolName !== null && MULTI_ANSWER_TOOLS.has(hook.toolName);
      const dialog: OpenDialog = {
        owner: dialogOwner(hook), call: hook.toolCall, question, at, tool: hook.toolName, mark, closesAtKey: closesAtKey(hook),
        noticeOnly: hook.notificationType === PERMISSION_NOTIFICATION,
      };
      log.dialogs.push(dialog);
      logEvent(log, { kind: 'dialog', open: true, dialog });
      return dialog;
    }
    closeDialogs(sessionId, log, at, log.dialogs.filter((dialog) => closesDialog(log, hook, at, dialog)));
    return null;
  }

  /* Whether the session's Claude Code closes a dialog as soon as Cowork's
     Inbox answers it (FIRST_ANSWER_APPLIES_VERSION), and false for a version
     its launch couldn't read. */
  function answerClosesDialog(sessionId: string): boolean {
    const version = cliVersions.get(sessionId);
    return version !== undefined && !isOlderVersion(version, FIRST_ANSWER_APPLIES_VERSION);
  }

  /* Takes the dialog a PermissionRequest opened out of the log at the end of
     the hook's own run, not at the tool's report, so a send waits only while
     the dialog shows and not while the allowed tool runs. A dialog a hook
     closed already, or one of an earlier launch, is in no log. */
  function closeAskedDialog(sessionId: string, dialog: OpenDialog): void {
    const log = logs.get(sessionId);
    if (log?.dialogs.includes(dialog)) closeDialogs(sessionId, log, deps.now().getTime(), [dialog]);
  }

  /* Takes the closed dialogs out of the log, and logs each one's close. */
  function closeDialogs(sessionId: string, log: PromptLog, at: number, closed: readonly OpenDialog[]): void {
    if (closed.length === 0) return;
    log.dialogs = log.dialogs.filter((dialog) => !closed.includes(dialog));
    for (const dialog of closed) {
      warnNearCoworkEnter(sessionId, log, at, dialog.tool);
      clearMark(sessionId, dialog.mark);
      logEvent(log, { kind: 'dialog', open: false, dialog });
    }
    /* A dialog no key closes holds the prompt until this close, so the close
       of the last one open counts as a key for keysSince, as its open does: a
       send queue that trusts a hold until a key comes reads the prompt again.
       A dialog its answering key closed counts no key here, so a typing that
       started after that key goes on. */
    if (log.dialogs.length === 0 && closed.some((dialog) => !dialog.closesAtKey)) markHookKey(sessionId);
  }

  /* Cowork's Enter opens every watch of the session. */
  function openTakeBackWatches(sessionId: string): void {
    for (const watch of takeBackWatches.get(sessionId) ?? []) watch.open = true;
  }

  /* Fires each open watch of the session at the chunk's keys the log noted
     for the watches, in order, or once as `other` for a chunk that held a
     key when it noted none. A terminal's own reports hold no key. */
  function readWatchKeys(sessionId: string, log: PromptLog, at: Date, screen: Promise<ScreenSnapshot | null>, keyed: boolean): void {
    if (log.watchKeys.length === 0 && !keyed) return;
    const kinds: TakeBackKey['kind'][] = log.watchKeys.length > 0 ? log.watchKeys : ['other'];
    log.watchKeys = [];
    for (const kind of kinds) {
      const key: TakeBackKey = { at, kind, screen };
      for (const watch of takeBackWatches.get(sessionId) ?? []) {
        if (watch.open) watch.onKey(key);
      }
    }
  }

  /* Gives each Esc the chunk logged from `from` on what its screen showed
     after the latest prompt, once the read comes. */
  function readEscScreens(log: PromptLog, from: number, screen: Promise<ScreenSnapshot | null>): void {
    const escs = log.events.slice(from).filter((event) => event.kind === 'esc');
    if (escs.length === 0) return;
    void screen.then((snapshot) => {
      const { after } = readTakeBackScreen(snapshot, null);
      for (const esc of escs) esc.after = after;
    }, () => undefined);
  }

  /* Posts one redirect, and logs one diagnostic line, with no text, for each
     post that fails. */
  async function post(sessionId: string, at: string): Promise<RedirectResult> {
    const headers = deps.headers();
    if (Object.keys(headers).length === 0) {
      diagnostic(LOGGER, 'WARNING', 'factory_redirect_not_sent_without_credentials');
      return { kind: 'failed', status: 0, reason: 'no_credentials' };
    }
    const sent: RedirectSent = { at };
    let response: Response;
    try {
      response = await deps.fetch(`${deps.origin()}${factoryRedirectsPath(sessionId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(sent),
        signal: AbortSignal.timeout(deps.timeoutMs),
      });
    } catch (error) {
      diagnostic(LOGGER, 'WARNING', 'factory_redirect_server_unreachable', error);
      return { kind: 'failed', status: 0, reason: 'server_unreachable' };
    }
    if (response.status >= 500) {
      diagnostic(LOGGER, 'WARNING', 'factory_redirect_server_error', { status: response.status });
      return { kind: 'failed', status: response.status, reason: 'server_error' };
    }
    if (!response.ok) {
      diagnostic(LOGGER, 'WARNING', 'factory_redirect_refused', { status: response.status });
      return { kind: 'failed', status: response.status, reason: 'refused' };
    }
    const counted = readCounted(await readJson(response));
    if (!counted) {
      diagnostic(LOGGER, 'WARNING', 'factory_redirect_answer_unreadable');
      return { kind: 'failed', status: response.status, reason: 'unexpected_answer' };
    }
    return counted.recorded ? { kind: 'recorded' } : { kind: 'not_recorded' };
  }

  /* Marks a chunk that held a key, the user's or a stop key Cowork
     pressed for the user, at the chunk's time. */
  function markKey(sessionId: string, state: InputState): void {
    lastKey.set(sessionId, ++marks);
    lastKeyAt.set(sessionId, state.chunkMonotonicAt ?? Infinity);
  }

  /* Marks a hook's dialog open or close, which counts as a key, now. */
  function markHookKey(sessionId: string): void {
    lastKey.set(sessionId, ++marks);
    lastKeyAt.set(sessionId, deps.monotonicNow?.() ?? Infinity);
  }

  /* Whether Send now's screen answer reads a not-clear prompt clear
     (SendContext.screenOverKeys): the send asks for it, the log's answer
     names no cause the screen can't answer for (answerOf names such a cause
     wherever it came since the last clean point), the send's screen shows
     the box clear while the writer is idle, and the last thing in the tab
     (`lastKeyAt`) came at least KEY_ECHO_MS before the send's input mark.
     echoedBy answers -Infinity, which holds even a session with no key, for
     a screen that shows otherwise, a counter with no clock and a send with
     no mark. */
  function screenAnswers(sessionId: string, context: SendContext, input: PromptInput): boolean {
    if (!context.screenOverKeys || input.kind !== 'not_clear' || isOneOf(SEND_NOW_HELD_CAUSES, input.cause)) return false;
    const by = echoedBy(context);
    return by !== -Infinity && (lastKeyAt.get(sessionId) ?? -Infinity) <= by;
  }

  /* The latest time on the counter's monotonic clock a recalled key may
     have come for the send's screen read to show what it recalled
     (Reading.echoedBy): KEY_ECHO_MS before the send's input mark, when that
     read shows the box clear while the writer is idle. A send with no mark,
     or a mark from the future, shows no key's echo. */
  function echoedBy(context: SendContext): number {
    const { sinceMarkMs } = context;
    if (!context.screenIdleClear || !deps.monotonicNow || sinceMarkMs === null || sinceMarkMs < 0) return -Infinity;
    return deps.monotonicNow() - sinceMarkMs - KEY_ECHO_MS;
  }

  function logOf(sessionId: string): PromptLog {
    let log = logs.get(sessionId);
    if (!log) {
      log = freshLog();
      logs.set(sessionId, log);
    }
    return log;
  }

  function stateOf(sessionId: string): InputState {
    let state = bySession.get(sessionId);
    if (!state) {
      state = freshState(logOf(sessionId));
      bySession.set(sessionId, state);
    }
    return state;
  }

  return {
    async input(sessionId, data, { typedByCowork, asKey, mayPost, keyScreen = NO_SCREEN }) {
      const now = deps.now();
      if (typedByCowork && !asKey) {
        logCoworkData(logOf(sessionId), data, now.getTime());
        /* Cowork's own words and Enter change the box too, so Send now's
           screen answer waits for them as for a key, though keysSince
           counts none. */
        lastKeyAt.set(sessionId, deps.monotonicNow?.() ?? Infinity);
        if (data.includes(ENTER)) {
          bySession.delete(sessionId);
          openTakeBackWatches(sessionId);
        }
        return [];
      }
      const state = stateOf(sessionId);
      state.chunkAt = now.getTime();
      state.chunkMonotonicAt = deps.monotonicNow ? deps.monotonicNow() : null;
      if (typedByCowork) {
        pressStopKey(state);
        markKey(sessionId, state);
        lastStopKey.set(sessionId, marks);
        readWatchKeys(sessionId, state.log, now, keyScreen, true);
        return [];
      }
      /* The window held this Enter while it attested the line. */
      if (data.includes(ENTER)) heldSubmits.delete(sessionId);
      const keysBefore = state.keys;
      const logged = state.log.events.length;
      const submits = countSubmits(state, data);
      if (state.keys !== keysBefore) {
        markKey(sessionId, state);
        lastUserKey.set(sessionId, marks);
      }
      readEscScreens(state.log, Math.min(logged, state.log.events.length), keyScreen);
      readWatchKeys(sessionId, state.log, now, keyScreen, state.keys !== keysBefore);
      if (submits === 0) return [];
      const at = now.toISOString();
      const results: RedirectResult[] = [];
      for (let i = 0; i < submits; i += 1) {
        if (mayPost && !mayPost()) break;
        results.push(await post(sessionId, at));
      }
      return results;
    },
    forget(sessionId, cliVersion = null) {
      if (cliVersion === null) cliVersions.delete(sessionId);
      else cliVersions.set(sessionId, cliVersion);
      bySession.delete(sessionId);
      logs.delete(sessionId);
      lastKey.delete(sessionId);
      lastKeyAt.delete(sessionId);
      lastStopKey.delete(sessionId);
      lastUserKey.delete(sessionId);
      takeBackWatches.delete(sessionId);
      heldSubmits.delete(sessionId);
      toolCalls.delete(sessionId);
      endedCalls.delete(sessionId);
      hooked.delete(sessionId);
      entersOnTheirWay.delete(sessionId);
    },
    pause(sessionId) {
      pushEvent(logOf(sessionId), { kind: 'paused' });
    },
    promptInput(sessionId, context) {
      if (bySession.get(sessionId)?.paste) return notClear('paste_open');
      const log = logs.get(sessionId);
      if (!log) return CLEAR;
      const input = readPrompt(log.events, context, echoedBy(context));
      return screenAnswers(sessionId, context, input) ? CLEAR : input;
    },
    keyAgeMs(sessionId) {
      if (!deps.monotonicNow) return 0;
      const at = lastKeyAt.get(sessionId);
      return at === undefined ? Infinity : deps.monotonicNow() - at;
    },
    inputMark() {
      return marks;
    },
    keysSince(sessionId, mark) {
      return (lastKey.get(sessionId) ?? 0) > mark;
    },
    stopKeysSince(sessionId, mark) {
      return (lastStopKey.get(sessionId) ?? 0) > mark;
    },
    userKeysSince(sessionId, mark) {
      return (lastUserKey.get(sessionId) ?? 0) > mark;
    },
    submitAttesting(sessionId) {
      heldSubmits.set(sessionId, deps.now().getTime() + SUBMIT_HELD_MS);
    },
    submitHeld(sessionId) {
      const until = heldSubmits.get(sessionId);
      if (until === undefined) return false;
      if (deps.now().getTime() < until) return true;
      heldSubmits.delete(sessionId);
      return false;
    },
    watchTakeBack(sessionId, onKey) {
      const watch: TakeBackWatch = { open: false, onKey };
      takeBackWatches.set(sessionId, [...(takeBackWatches.get(sessionId) ?? []), watch].slice(-TAKE_BACK_WATCHES_MAX));
      return () => {
        const left = (takeBackWatches.get(sessionId) ?? []).filter((other) => other !== watch);
        if (left.length > 0) takeBackWatches.set(sessionId, left);
        else takeBackWatches.delete(sessionId);
      };
    },
    coworkEnterRefused(sessionId) {
      const events = logs.get(sessionId)?.events ?? [];
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event.kind !== 'cowork_enter') continue;
        event.refused = true;
        return;
      }
    },
    coworkWordsPressedOut(sessionId) {
      dropPressedOutWords(logOf(sessionId));
    },
    resize(sessionId, cols) {
      logOf(sessionId).cols = cols;
    },
    claudeHook(sessionId, hook, end) {
      hooked.add(sessionId);
      /* The wait and the mark come first, so a log that throws drops neither,
         and an Enter that checks after this tap holds. */
      const wait = hook.event === 'PreToolUse' ? entersOnTheirWay.get(sessionId) ?? null : null;
      const asked = trackToolCall(sessionId, hook);
      let dialog: OpenDialog | null = null;
      try {
        dialog = logHook(sessionId, hook, asked);
      } catch (error) {
        diagnostic(LOGGER, 'WARNING', 'factory_redirect_hook_log_failed', error);
      }
      if (hook.event === 'PermissionRequest' && end) {
        void end.then((how) => {
          if (!ASK_CLOSING_ENDS.has(how)) return;
          clearMark(sessionId, asked);
          if (dialog && (how === 'cancelled' || answerClosesDialog(sessionId))) closeAskedDialog(sessionId, dialog);
        });
      }
      return wait;
    },
    toolPending(sessionId) {
      return toolCalls.has(sessionId);
    },
    pendingTools(sessionId) {
      const pending = toolCalls.get(sessionId) ?? [];
      return {
        waiting: () => toolCalls.get(sessionId)?.some((mark) => pending.includes(mark)) ?? false,
        writerTurnEnded: () => { for (const mark of pending) if (mark.agentId === null) clearMark(sessionId, mark); },
      };
    },
    hooksSeen(sessionId) {
      return hooked.has(sessionId);
    },
    coworkEnterSent(sessionId, receipt) {
      /* Only an Enter the host wrote may have answered a dialog right after
         it, so only its receipt moves coworkEnterAt, before the relay's wait
         settles. */
      const landed = receipt.then((answer) => {
        const log = logs.get(sessionId);
        const writtenAt = answer !== false && answer !== 'unknown' ? Date.parse(answer.writtenAt) : NaN;
        if (log && Number.isFinite(writtenAt)) log.coworkEnterAt = writtenAt;
      }, () => undefined);
      entersOnTheirWay.set(sessionId, landed);
      void landed.then(() => {
        if (entersOnTheirWay.get(sessionId) === landed) entersOnTheirWay.delete(sessionId);
      });
    },
  };
}

let instance: RedirectCounter | null = null;

function defaultInstance(): RedirectCounter {
  if (instance) return instance;
  instance = createRedirectCounter({
    fetch: (input, init) => fetch(input, init),
    origin: getServerOrigin,
    headers: authHeader,
    now: () => new Date(),
    /* The clock the typing's own times run on (launcher.ts's TYPING_CLOCK). */
    monotonicNow: () => performance.now(),
    timeoutMs: POST_TIMEOUT_MS,
  });
  return instance;
}

/* For main's write path to an agent's pty: counts the redirects in one chunk,
   after the write. The caller never awaits it, and the promise never rejects. */
export function countTerminalInput(sessionId: string, data: string, options: TerminalInputOptions): Promise<RedirectResult[]> {
  return defaultInstance().input(sessionId, data, options);
}

/* For a session whose terminal starts or closes: drops its input state, so a
   relaunch of the same session starts from a blank line. */
export function forgetTerminalInput(sessionId: string): void {
  defaultInstance().forget(sessionId);
}

/* The counter main's write paths, the hook relay and the token listener
   share: the launcher's write for the user's keys, its typing terminal for
   Cowork's own, the relay's hooks, and the window's attest of a submitted
   line (server-token-listener.ts). */
export function terminalInputCounter(): RedirectCounter {
  return defaultInstance();
}
