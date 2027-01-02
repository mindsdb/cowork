import type { Terminal } from '@xterm/headless';
import type { ScreenBlocker } from '../../shared/factory-tray';
import type { AgentViewScreen, PermissionModeFlag, TrayScreenTurn } from '../../shared/factory-contract';
import type { EditorMode } from './redirects';
import { skeletonOf } from './screen-skeleton';
import type { ScreenAnswer, TypingClock, TypingStep } from './terminal-typing';

export type { ScreenBlocker };

/*
 * The screen check: desktop main's reading of a Claude Code writer's rendered
 * screen, before a tray send types into it and again before each later write
 * and its Enter (tray-send.ts).
 *
 * The pty host (coding-pty-host.ts) keeps a headless terminal (@xterm/headless,
 * the same major version as the window's @xterm/xterm) for each hosted
 * Claude Code tab. It writes every output chunk to it before it passes the
 * chunk on, and resizes it with the tab. A read waits until the terminal has
 * parsed every chunk written so far and no frame Claude Code draws is half
 * done (pty-host-screen.ts), then snapshotOf takes its visible rows.
 *
 * How it reads Claude Code 2.1.337's input area (readInputArea):
 * - The input box is a rule row, the glyph row, the input's other rows, and
 *   a second rule row. A rule row holds `─` across at least half the width,
 *   with at most one label set off by blanks, as the session's name or
 *   "History 28/28" while Up recalls a prompt. Claude Code draws the box's
 *   labeled top rule across the full width, so a narrow screen leaves less
 *   `─` beside the label: at 29 columns, "coord-general" leaves 14 `─`. When
 *   no `─` fits before the label, Claude Code cuts the label short with "…"
 *   and the row starts with the single blank before it. So a labeled row
 *   that spans the full width, in either form, is the box's top rule when a
 *   glyph row follows it (isTopRule), and no other rule: a dialog pads each
 *   of its rows with one blank, so a line of a command or a question in it
 *   can take the second form, and it must never end a box taller than the
 *   screen or stand for a rule under one. The glyph row starts at the
 *   first column with the prompt glyph (❯) or the shell glyph (!), then a
 *   space or a no-break space. Each other row of the box is blank or starts
 *   with two blanks. The lowest such box is the input. A dialog that takes
 *   the box's place (a permission ask, a question, a teammate's ask, the
 *   rewind list, the trust prompt) leaves no box, and neither does any
 *   layout this module doesn't know.
 * - A box taller than the screen, as for a tray message of three notes or
 *   more in a 120x32 tab, loses its first rule and its glyph row off the top,
 *   and the mirror keeps no scrollback. When no whole box shows, the first
 *   rule row that every row above it, from the screen's top, reads as a row
 *   of the box (blank, or starting with two blanks) ends a tall box, but
 *   only over Claude Code's footer: a row of text under the rule, and every
 *   row of text there starting with two blanks. The transcript's last rows
 *   over a dialog that took the box's place read as such a box's rows down
 *   to the dialog's top rule, and a read of output that doesn't frame its
 *   draws can come while the dialog draws, with only its first rows under
 *   the rule or nothing yet. The permission, question and trust dialogs
 *   start their first row under the rule with one blank; the rewind list
 *   starts it with two, so while it draws it can still read as a footer. A
 *   box exactly one row taller than the screen keeps its glyph row on the
 *   screen's first row with no rule over it, so that row may also be the
 *   glyph row. Either way the top rule, and any label on it, is out of
 *   sight, so the glyph counts as unknown and the box reads only as `text`
 *   whose glyph didn't show: enough for a write after Cowork's first and for
 *   Enter, after the screen read clear before the first write, and never
 *   enough to start typing.
 * - The input's text is the box's cells after the glyph that aren't dim.
 *   Claude Code draws its placeholder and its prompt suggestion dim ("Try
 *   ...", "Press up to edit queued messages"), so an empty input reads
 *   empty. Its own block cursor, one inverse cell that isn't dim, on that
 *   dim text's first character leaves the input empty too (boxTextOf). A
 *   paste shows as a
 *   plain "[Pasted text #N ...]", so it reads as text. A bracketed token
 *   that starts with "[Pasted" in any other form, as a later Claude Code
 *   may draw a paste, is a box this module can't read.
 * - The rows below are every row under the box's second rule down to the
 *   last row that holds text: the footer's hints and notices, and any menu
 *   or panel. The rows above are every row over the box's first rule.
 *
 * What the screen says (readScreenVerdict), as `clear` (an empty input),
 * `text` (an input that holds text, with whether its glyph row showed) or
 * `blocked` with the first cause:
 * - `unrecognized`: no input box, or an input that shows a paste placeholder
 *   in a form Claude Code 2.1.337 doesn't draw (PASTED_TOKEN), whose words
 *   the checks after each write couldn't tell from the user's.
 * - `menu`: the agents view that ← opens on an empty input (AGENTS_VIEW),
 *   which moves the session to the background and draws a box of its own
 *   whose Enter starts a new session. A hosted tab sets
 *   CLAUDE_CODE_DISABLE_AGENT_VIEW=1, where ← does nothing, so this is a
 *   backstop.
 * - `mode`: a glyph other than the prompt's (shell mode's `!`). A permission
 *   mode's footer (accept edits, plan, auto) blocks nothing.
 * - `insert_unseen`: a vim launch, or one whose editor mode the config
 *   didn't say (editor-mode.ts), whose footer doesn't show `-- INSERT --`.
 *   Claude Code 2.1.337 shows no marker in vim's normal mode, and a status
 *   line can take the marker's row, so the screen can't tell the two apart.
 * - `dialog`: a rule row below the box, as above the "Teach auto mode about
 *   your environment?" dialog that an auto-mode launch can draw after a turn
 *   with no hook, or a row below that names a dialog's keys or a choice
 *   (DIALOG_MARKERS). A row below the box that names one of the choice
 *   dialogs Claude Code draws with no hook (HOOKLESS_DIALOGS) reads as
 *   `dialog` too: the effort nudge, the auto mode and bypass permissions
 *   offers, the use case chooser and the plugin hint. With no box, as when
 *   such a dialog takes the box's place, the rows under the screen's lowest
 *   rule row count. The transcript over the box, the user's draft and
 *   Cowork's typed message in it never count, since a quoted passage can
 *   hold the same words. Some of these dialogs hold a submitted message
 *   until the user chooses (dialogHoldsSend). Claude Code 2.1.348 draws a
 *   permission dialog over a box that holds text, with "Send or clear your
 *   message to answer" as the last row over the box (DIALOG_OVER_TEXT): the
 *   dialog takes no answer until the box is sent or cleared, and takes the
 *   box's place once the box is empty. That row over a box that holds text
 *   reads as `dialog` too.
 * - `menu`: Ctrl+R's history search ("search prompts:" in the footer, or
 *   "no matching prompt:" when nothing matches), or more than
 *   FOOTER_ROWS_MAX rows of text below the box, as for the slash command
 *   suggestions, the shortcuts help or the @ file list. The rows of a
 *   teammate list that Down hasn't focused (TEAMMATE_LIST) don't count, with
 *   a draft in the box too, which hides the footer's "↓ to manage". Focused,
 *   the list shows a ❯ on one of its rows and the footer reads "↑/↓ to
 *   select" or "enter to view", and it reads as `menu` whatever its length.
 *   Nor do the rows of Claude Code 2.1.348's warning that CLAUDE_CONFIG_DIR
 *   is set (CONFIG_DIR_WARNING), which shows over the mode line in a
 *   MindsHub tab and in a tab whose user set CLAUDE_CONFIG_DIR, and which
 *   wraps to three rows or more on a narrow tab, under about 115 to 125
 *   columns for a MindsHub tab's config folder, by the length of the
 *   folder's path. Its rows are left out only when they read as its whole
 *   text by their structure, for any POSIX config folder: rows two blanks
 *   in that read as its words, then a path from `~` or `/` to the first row
 *   that ends with /CLAUDE.md. A near miss of its words, a warning cut
 *   short, a relative path, a path in any other form, as a Windows path
 *   would be (no recording shows the warning on Windows), and a row of the
 *   @ file list in the run count every row; text after the path counts as
 *   its own rows.
 *   The focus on Claude Code 2.1.348's footer pill for a background task
 *   doesn't read as `menu`. Down on an empty box moves focus to the pill
 *   ("· 1 shell"), whose "↓ to manage" turns into "enter to view tasks",
 *   and there Enter or a second Down opens the task's view. The focus
 *   returns to the box with the first typed key: in the recordings, a typed
 *   key, a typed chunk and a bracketed paste each went into the box from
 *   the focused pill. Cowork's first write into an empty box starts with a
 *   character that is neither white space nor a control character, or is a
 *   paste: a typed part keeps no control character but the line break, and
 *   the message's leading white space goes nowhere there
 *   (terminal-typing.ts's chunksOf and fromFirstKey). A format character
 *   such as U+200B goes in as a key, and no recording shows the pill taking
 *   one any other way. Cowork presses Ctrl+U only while the box shows a
 *   start of its words (tray-send.ts's pressOutCoworkWords), and it writes
 *   Enter only once the box shows all of them (checkTypedBox), so the screen
 *   check needn't hold for the pill's focus. A focused teammate list still
 *   reads as `menu`, as above: no recording tried a typed key there.
 * - `interrupting_enter`: Responsive mode's "enter to interrupt and send" in
 *   the footer, which Claude Code 2.1.337 shows only for a draft under a
 *   working turn: there Enter stops the writer's turn to send the message.
 * - `esc_hint`: "esc again to clear", which shows after an Esc on a line
 *   with text.
 * Queued messages shown above the box are allowed, since typing under a
 * running turn is a send's next_step path.
 *
 * screenClear asks for `clear`, and screenReadyForEnter for `text`. A send
 * the user picked Send anyway for may also type after a draft, so it asks
 * for an input that isn't `blocked` and whose glyph row showed
 * (screenTypable).
 *
 * Cowork's Enter and a tool's permission dialog (tray-send.ts, terminal-
 * typing.ts): a lone Enter that reaches a permission dialog approves it,
 * and Claude Code 2.1.337 makes the dialog live up to about 36 ms before
 * its first chunk draws.
 * - toolMayAsk: the screen shows a tool call whose permission check may
 *   still open a dialog, so the Enter holds. Claude Code draws the call's
 *   tool line with "⎿  Waiting…" under it (WAITING_TOOL_ROW) from its
 *   PreToolUse hooks until the call runs ("⎿  Running…"), and its status row
 *   reads "(running PreToolUse hook · 1s)" or "(running PreToolUse hooks…
 *   1/2 · 2s)" while those hooks run (PRE_TOOL_HOOKS_ROW). Both are read
 *   only in the RUNNING_ROW_REACH rows of text over the box. This is the
 *   cold path's only gate, where the hooks run but none reaches desktop
 *   main's tap: Claude Code 2.1.355 draws "Waiting…" there 58 ms or more
 *   before the dialog, while a PreToolUse hook of about 40 ms runs. It can't gate a tab whose hooks run nowhere: Claude Code 2.1.355 draws
 *   "Waiting…" there in the same burst as the dialog, which takes keys about
 *   16 ms before its first frame, so tray-send.ts types nothing into a
 *   running turn of such a tab (step 4).
 * - waitingCalls: the same calls by name, each as the row over its waiting
 *   row, without the glyph that blinks at its start. tray-send.ts knows the
 *   call that held an Enter by it on a later screen.
 * - dialogShows: the pty host's last check right before it writes the
 *   Enter, once its mirror parsed every chunk so far and no frame is open
 *   (pty-host-screen.ts): no input box, or a `dialog` blocker as above. The
 *   rewind list, which leaves no box either, reads as a dialog here, since a
 *   lone Enter would pick from it; rewindListShows tells it apart for the
 *   user's Send now, which names a dialog only where one shows.
 *
 * What dialog blocks the agent (readScreenDialog), which the agent-list poll
 * (agent-list.ts) posts as each session's screen, so the sidecar opens an
 * ask for a dialog no hook reported. Only a dialog that dialogShows reads
 * counts, and of those only one that takes the box's place or that Claude
 * Code 2.1.348 draws over the box: over a box that holds text
 * (DIALOG_OVER_TEXT), or over a box that just emptied, before the dialog
 * takes its place (DIALOG_OVER_EMPTIED_BOX). A dialog under the box, as a
 * hookless offer or a menu, never blocks the agent. The dialog's rows are
 * those under the screen's lowest rule row, or every row when no rule row
 * shows, as for a dialog taller than the screen, whose header the screen's
 * top cut off.
 * - `permission`: Claude Code's tool permission dialog (PERMISSION_DIALOG),
 *   a header, a question and its first numbered choice under it, each one
 *   blank in, where AskUserQuestion and an MCP server's request for input
 *   draw theirs two blanks in. The question is "Do you want to proceed?" under any header, or any
 *   "Do you want to …?" under a header that names its tool, as "Do you want
 *   to create new1.txt?" under "Create file" or "Do you want to overwrite
 *   existing.txt?" under "Overwrite file". A question too long for its row
 *   wraps onto the rows under it, as an Edit of a long file name does at 60
 *   columns, or onto five rows and more at 29 and 40 columns, and every
 *   rule reads it with those rows joined, up to the row that ends with "?"
 *   and never past the first choice.
 *   The question is the asking row nearest over the dialog's first choice,
 *   since a tall dialog's content rows can read as a question too.
 *   With no rule row and no header that names a tool, the header is off the
 *   screen, and a question that names its tool counts too, as "Do you want
 *   to create big.md?" (Write). Over a box that holds text the rows over it
 *   can hold the transcript, so this never applies there. Over a box that
 *   just emptied, a dialog with no rule row over it took every row over the
 *   box, so it applies there. AskUserQuestion's "Do you want to proceed?" under
 *   its "Ask · <header>" row is not this dialog. `tool` is the label the
 *   dialog draws for its tool: the tool a header names ("Bash" under "Bash
 *   command", "NotebookEdit" under "Edit notebook"); under "Tool use", an
 *   MCP tool's "<server> — <tool>" from the row under it, or the tool its
 *   "This tool:" row over the question names ("WebSearch" for "Web
 *   Search"). A window too narrow for the MCP tool's row cuts it with "…",
 *   and the label reads as drawn, "…" included, as "rec4-srv — Publish V…"
 *   at 29 columns, less a start of " Tool:" only while a start of the
 *   tool's title stays. With the header off the screen, the tool comes from that
 *   "This tool:" row, from a question that names it, or for Bash from a
 *   choice that offers a rule for its commands, in Claude Code's older
 *   words ("don't ask again for <commands> commands in <folder>") or its
 *   newer ones ("don’t ask again for: git commit *"), or that offers access
 *   to a folder from this project ("Yes, and always allow access to
 *   <folder> from this project"), which in the 2.1.355 recordings only Bash
 *   offers. A choice whose rule
 *   names an MCP tool's "<server> — <tool>", as Claude Code 2.1.348 offers
 *   one, is no Bash rule; a subject that holds " — " outside its quoted
 *   words names one, since a Bash command holds it only inside quotes, as
 *   `echo 'Build — done'`. A quoted word starts after a blank and ends
 *   before a blank, a comma or the subject's end, so the apostrophes of
 *   "Bob's tools — Get user's profile" quote nothing. It is null when the screen shows none of these,
 *   as under a header Factory has no tool for, or a Bash dialog taller than
 *   the screen that offers neither. `agent` is the name
 *   the header draws for the teammate or subagent whose dialog it is, as
 *   "worker3" for " Edit file · from the worker3 agent" or
 *   "general-purpose" for a subagent's, or for the same header drawn in two
 *   columns at 29 columns, " Edit    · from the worker3" over " file
 *   agent", or with only its last words wrapped under the agent's column,
 *   " Edit file · from the worker3" over "           agent". A title whose
 *   column broke a word, as "comma" over "nd", reads as the header whose
 *   words it holds with blanks dropped. A key hint beside the header is
 *   never part of the name: the name's words end at two blanks or at a word
 *   that starts a key hint, as "ctrl+x", even one blank from the name's
 *   column, and the rows a one-row header's long hint wraps onto, right of
 *   the header's own words, belong to the header. A two-column header ends
 *   at its "agent" row even when the name there read as a key hint, as
 *   "shift+lead", and left no name, so its title still names the tool. It
 *   is null for the agent's own dialog, and when the header is off the
 *   screen. `header_shown` says which: true when the whole header shows
 *   (under the dialog's rule, or as a header Factory knows), false when it
 *   is off the screen, when it holds " · from" but no name that reads, as
 *   one cut with "…", when the window cut its title with "…" before a
 *   whole " · from the <name> agent" could show, as " Bash command · fr…"
 *   or " Bash comm…", and always for `unreadable`. Over a box, only this dialog reads: tray-send.ts presses
 *   Cowork's own words out from under any other over a box that holds
 *   text, and a dialog over a box that just emptied takes the box's place
 *   a moment later, where it reads as any dialog in the box's place does.
 * - `unreadable`: any other dialog in the box's place that shows a row of a
 *   dialog's keys or choices (DIALOG_MARKERS), as an MCP server's request
 *   for input or AskUserQuestion, but none that HOOKLESS_DIALOGS names, and
 *   none of NOT_AGENT_DIALOGS: the folder trust prompt and a project MCP
 *   server's approval, which the sidecar reads as a pending trust, and the
 *   panels the user's own keys open, /model, /config, the rewind list, and
 *   Claude Code 2.1.355's /mcp, /permissions, /hooks, /memory, /plugin and
 *   /export, by the title row on top of the panel under its rule, and the
 *   server detail view and the tool list that /mcp opens from its server list, by their
 *   top rows and the panel's key row under them, which ends "esc to go
 *   back"; the tool list's count can say how many tools Claude Code turned
 *   off, as "41 tools · 2 turned off by Claude Code". `tool` and `agent`
 *   are null. Another panel a slash command opens reads `unreadable` too.
 *   Claude Code 2.1.355 lists the agent as waiting for "dialog open" while
 *   any such panel shows, even over a busy agent, and agent-list.ts never
 *   posts `unreadable` while the agent's row waits for "dialog open".
 * - null otherwise, a screen whose dialog shows no such row included, as
 *   the launch's splash or a dialog's first rows before its question draws.
 *   Claude Code 2.1.355 draws a teammate's message as a transcript row over
 *   the input box, "› Message from @worker3 (ctrl+o to expand)", even right
 *   after the teammate's own dialog closed, so it reads null too.
 * The dialog's shape (readDialogShape), its first row and the row over its
 * first choice, tells agent-list.ts whether an `unreadable` reading is a
 * redraw of the dialog it last posted (sameDialogShape). A view Claude Code
 * draws over the whole screen, Ctrl+O's transcript view, hides any dialog
 * under it (coveringViewShows), so agent-list.ts posts no reading of it:
 * its rule with its banner as the only text under it, on one row or wrapped
 * onto more in a narrow window, with any status Claude Code's status line
 * draws before "Showing detailed transcript", as "waiting for permission"
 * or "working (12s)", and "verbose" set off at a row's end by one blank or
 * more.
 *
 * What the screen says of the writer's turn (readScreenTurn), for the send's
 * screen read (TraySendRequest.screen), only on a positive sign:
 * - `working` when the footer shows "esc to interrupt" or "Waiting for
 *   permission…", or the rows just over the box hold Claude Code's
 *   running-turn status row (a spinner glyph, then a verb that ends in an
 *   ellipsis, as "✶ Tinkering… (9s · ↓ 81 tokens)").
 * - `idle` when the last row over the box is a finished turn's row ("✻
 *   Worked for 22s · done 4:49 AM", which can end with " · 1 shell still
 *   running"), or when a launch outside vim shows "? for shortcuts" in the
 *   footer under an empty input that nothing blocks. Claude Code's recap
 *   under the finished turn's row (RECAP_ROW) doesn't count as a row over
 *   the box.
 * - null otherwise. Claude Code 2.1.337 drops its status row while a
 *   reply's text streams, and then shows "esc to interrupt" only in a
 *   normal-mode footer under an empty input: a draft hides it, and vim's
 *   insert mode shows only `-- INSERT --`. So a streamed reply under a draft
 *   or in a vim launch shows no sign either way, as does a box taller than
 *   the screen, which hides the rows over it.
 *
 * What the screen showed at a key that may take a send back
 * (readTakeBackScreen), read from the snapshot the launcher asks for before
 * the key reaches the pty. The transcript draws each prompt as a row that
 * starts with ❯ and the indented rows under it, down to a blank row. A
 * prompt Claude Code still queues has a "⎿  Queued" row in that entry, and
 * the box shows the dim "Press up to edit queued messages". After the latest
 * prompt that isn't queued come the turn's rows: a ⏺ row for its text or a
 * tool step (whose ⏺ blinks, but whose "⎿  Running…" row stays), a ⎿ row
 * under one, an "Interrupted" row, or the finished turn's row, any of which
 * means the turn showed something. The spinner row, a "⎿  Tip:" row, blank
 * rows and indented rows (more of the prompt, which can hold blank lines)
 * show nothing. A row of any other kind leaves the read unknown.
 */

/* A run of cells on one row that share the dim attribute and the inverse
   one. `inverse` is set only on a run drawn in inverse video, as Claude Code
   draws its own block cursor. */
export interface ScreenRun {
  readonly text: string;
  readonly dim: boolean;
  readonly inverse?: true;
}

export type ScreenRow = readonly ScreenRun[];

/* Where the terminal's cursor sits, its column and row from 0, and whether
   the program shows it (DECTCEM, CSI ? 25 h and l). */
export interface ScreenCursor {
  readonly x: number;
  readonly y: number;
  readonly shown: boolean;
}

/* The state Codex last wrote to its terminal for its own session (OSC 7501,
   codex-screen.ts), with the kind of a blocked one. */
export interface ProgramStatus {
  readonly state: 'idle' | 'working' | 'blocked' | 'done' | 'error';
  readonly kind: 'permission' | 'question' | 'auth' | null;
}

/* What the mirror's parser saw besides the cells: whether the cursor shows,
   and Codex's last status, or null when it wrote none or cleared it. */
export interface ScreenMarks {
  readonly cursorShown: boolean;
  readonly status: ProgramStatus | null;
}

/* A terminal's visible rows, top to bottom. A snapshot of a mirror that
   follows the parser's marks (pty-host-screen.ts) also gives the cursor and
   Codex's status, which codex-screen.ts reads; Claude Code's reading here
   needs neither. */
export interface ScreenSnapshot {
  readonly cols: number;
  readonly rows: readonly ScreenRow[];
  readonly cursor?: ScreenCursor;
  readonly status?: ProgramStatus | null;
}

/* Why a screen read gave no screen: no answer came in time (`timeout`),
   the pty host's mirror couldn't load or the tab asked for none
   (`no_mirror`), the mirror went after a write it couldn't take
   (`mirror_dropped`), or the pty host is gone (`host_gone`). Only a timeout
   passes; the others last as long as the tab's pty host. */
export type ScreenUnread = 'timeout' | 'no_mirror' | 'mirror_dropped' | 'host_gone';

/* A screen read: the screen, or why there is none. */
export type ScreenRead =
  | { readonly kind: 'read'; readonly screen: ScreenSnapshot }
  | { readonly kind: 'unread'; readonly reason: ScreenUnread };

/* The screen a read gave, or null. */
export function screenOf(read: ScreenRead): ScreenSnapshot | null {
  return read.kind === 'read' ? read.screen : null;
}

/* What blocks Cowork's typing is ScreenBlocker (src/shared/factory-tray.ts),
   which the window names in its words. The module header says what reads as
   each. `glyphShown` is false for a box taller than the screen. */
export type ScreenVerdict =
  | { readonly kind: 'clear' }
  | { readonly kind: 'text'; readonly glyphShown: boolean }
  | { readonly kind: 'blocked'; readonly blocker: ScreenBlocker };

/* Claude Code's input area, read from the screen. */
export interface InputArea {
  /* The first character of the glyph row: ❯ for a prompt, ! in shell mode,
     or null for a box taller than the screen, whose glyph row scrolled off. */
  readonly glyph: string | null;
  /* The input's text with dim cells left out, its rows joined with `\n` and
     each row's trailing blanks dropped. */
  readonly text: string;
  /* The box's rows after the glyph with dim cells kept, joined the same
     way, so a placeholder shows. */
  readonly drawn: string;
  /* The rows over the box, and the rows under it down to the last row that
     holds text, as plain text with trailing blanks dropped. */
  readonly above: readonly string[];
  readonly below: readonly string[];
  /* The top rule's label, as the session's name or "History 28/28" while Up
     recalls a prompt, or null when it has none or scrolled off. */
  readonly label: string | null;
}

/* The options the pty host's headless terminal and the fixture tests share.
   Claude Code redraws inside the visible rows, so no scrollback is kept. */
export const SCREEN_TERMINAL_OPTIONS = { allowProposedApi: true, scrollback: 0 } as const;

const PROMPT_GLYPH = '❯';
const SHELL_GLYPH = '!';
/* A rule row: `─` across the row, with at most one label set off by blanks,
   such as the session's name or "History 28/28" while Up recalls a prompt. */
const RULE = /^─+(?: ([^─]+) ─+)?$/u;
/* The box's labeled top rule as Claude Code draws it across the full width
   (isTopRule): `─`, the label set off by blanks, and `─`, or with no `─`
   before the label, one blank, the label, a blank and `─`. A row of the box
   starts with two blanks, so it never takes the second form. */
const LABELED_TOP_RULE = /^(?:─+ ([^─]+) ─+| (\S[^─]*) ─+)$/u;
const GLYPH_GAP = /^[ \u00a0]$/u;
const INDENT = /^[ \u00a0]{2}/u;
const TRAILING_BLANKS = /[\s\u00a0]+$/u;
/* The most rows of text the footer holds under the box: the mode line, a
   hint line, and one notice, or a status line of two rows and the mode
   line. The CLAUDE_CONFIG_DIR warning (CONFIG_DIR_WARNING) is a notice that
   can wrap past these rows on its own, so its rows don't count
   (footerRows). */
const FOOTER_ROWS_MAX = 3;
/* Claude Code 2.1.348's warning under the input when CLAUDE_CONFIG_DIR is
   set, for any POSIX config folder: a MindsHub tab's, or the user's own,
   which coding-resume.ts's ownClaudeConfig keeps for a tab outside
   MindsHub. Its words up to the folder's path; each of its rows, indented
   two blanks as the footer's notices are, where the @ file list indents
   its rows four; the path's start, `~` or `/`, since Claude Code prints
   the absolute path and shortens one under the home folder to `~`; the @
   file list's marker for a file, which a row two blanks in can start with
   too; and the end of the path, the folder's CLAUDE.md. The path may hold
   blanks. A warning whose path takes another form, as a Windows path
   would, counts every row; no recording shows the warning on Windows.
   Ending the run at the marker has one known cost: a user's own config
   folder whose path holds a " + " word that the wrap puts at a row's
   start, as "~/work/Claude + Codex/config" at 41 and 42 columns, counts
   every row, so the screen reads as a menu and holds the send rather than
   letting it through. */
const CONFIG_DIR_WARNING = {
  words: '⚠ ~/.claude/CLAUDE.md and ~/.claude/rules no longer load here because CLAUDE_CONFIG_DIR is set · to keep using CLAUDE.md, add @~/.claude/CLAUDE.md to',
  row: /^ {2}\S/u,
  pathStart: /^[~/]/u,
  listMarker: '+ ',
  end: '/CLAUDE.md',
} as const;
const VIM_INSERT = '-- INSERT --';
const ESC_HINT = /esc again to clear/iu;
/* The row Claude Code 2.1.348 draws right over the input box while a
   dialog shows over a box that holds text (module header, `dialog`). */
const DIALOG_OVER_TEXT = /^\s*Send or clear your message to answer\b/u;
/* The row Claude Code 2.1.348 draws there for a moment once that box
   empties, before the dialog takes the box's place (readScreenDialog). */
const DIALOG_OVER_EMPTIED_BOX = /^\s*You can answer in a moment$/u;

/* The heading of Claude Code's rewind list, its first row of text under the
   rule. */
const REWIND_LIST = /^ {2}Rewind$/u;
/* Ctrl+R's history search, which Claude Code 2.1.337 shows in the footer,
   and its words when no prompt matches what the user typed. */
const HISTORY_SEARCH = /search prompts:|no matching prompt:/iu;
/* The bullet of a reply, a tool call and the lead agent: ⏺ on macOS and ●
   elsewhere. The patterns below spell both. */
const BULLETS = ['⏺', '●'] as const;
/* A teammate list under the footer: the footer offers "↓ to manage" (a
   draft hides the offer), the list's first row is the lead's ("⏺ main"),
   and each row is the lead or a teammate under its status glyph. Focused,
   the footer reads "↑/↓ to select" or "enter to view", and a ❯ marks one
   row. */
const TEAMMATE_LIST = {
  offer: /↓ to manage/u,
  lead: /^ {2}[⏺●] main(?:\s|$)/u,
  row: /^ {2}[⏺●◯] \S/u,
  focused: [/^❯/u, /to select/iu, /enter to view/iu],
} as const;
/* Claude Code's running-turn status row over the box: a spinner glyph, a
   blank, then words that end in an ellipsis, with the time and tokens after
   it in parentheses. */
const RUNNING_ROW = /^[^\s\p{L}\p{N}❯⏺●!>] \p{L}[^…]*…(?: \(.*\))?$/u;
/* That row with Claude Code's Reduce motion setting on: its glyph holds still
   as ●, on macOS too. Off macOS a reply starts with ● as well, and can end in
   an ellipsis, so only the last such entry over the box is the status row
   (runningRowAt), and a tool's line that offers ctrl+o is none. */
const STILL_RUNNING_ROW = /^● \p{L}[^…]*…(?: \((?!ctrl\+o ).*\))?$/u;
/* That row with no time after it, which over an idle footer may be a one-row
   reply (readScreenTurn). */
const BARE_STILL_ROW = /^● [^(]*$/u;
/* That row with its parenthesis still open: caught half drawn, or wrapped in
   a narrow terminal. */
const HALF_DRAWN_STILL_ROW = /^● \p{L}[^…]*… \((?!ctrl\+o )[^)]*$/u;
/* Footer words that show a turn runs. */
const RUNNING_FOOTER = /esc to interrupt|Waiting for permission…/iu;
/* The running-turn status row's words while Claude Code runs a prompt's
   UserPromptSubmit hooks, as "✻ Proofing… (running UserPromptSubmit hooks…
   1/2 · 0s)". Claude Code 2.1.337 draws them for every prompt of a launch
   that has such hooks, a hosted tab's relay included, from about 55 to 75
   ms after the prompt's Enter until the last of its hooks ends. */
const PROMPT_HOOKS_ROW = /\(running UserPromptSubmit hooks…/u;
/* A finished turn's row, as "✻ Worked for 22s · done 4:49 AM", which can
   end with " · 1 shell still running". A running turn's row has an ellipsis
   and no "for". */
const FINISHED_ROW = /^✻ \p{L}[\p{L}'’-]* for \d+[hms](?: \d+[hms])*(?: · .+)?$/u;
/* The row a stop leaves. */
const INTERRUPTED_ROW = /Interrupted · /u;
/* The footer's hint that shows at an idle turn under an empty input. A vim
   launch shows it only in normal mode, with `esc to interrupt` in its place
   while a reply streams (recordings sv-finished-normal and
   sv-stream-normal-1), and its insert mode shows `-- INSERT --` there, idle
   or not. Only a launch whose editor mode reads `normal` reads it, so a vim
   launch and one whose mode is unknown read idle from the finished turn's
   row alone. Claude Code shows it only in manual mode: in accept edits,
   plan and auto modes the footer shows "(shift+tab to cycle)" in its place,
   idle or not (r12-d120x32n1-s5), which is no sign either way, so those
   modes read idle from the finished turn's row alone too. */
const IDLE_FOOTER = /\? for shortcuts/u;
/* Responsive mode's footer hint for a draft under a working turn, where
   Enter stops the turn to send the draft. */
const INTERRUPTING_ENTER = /enter to interrupt and send/iu;
/* How many rows over the box the running-turn row may sit: tips, a todo
   list and teammates' notices draw between it and the box. */
const RUNNING_ROW_REACH = 12;
/* A tool call's line while its PreToolUse hooks and its permission check
   run, as "  ⎿  Waiting…", and the status row's words while PreToolUse
   hooks run (toolMayAsk). */
const WAITING_TOOL_ROW = /^\s+⎿\s+Waiting…/u;
const PRE_TOOL_HOOKS_ROW = /\(running PreToolUse hooks?\b/u;
/* The glyph at the start of a tool call's line, which blinks. */
const TOOL_GLYPH = /^\s*[⏺●]/u;
/* Claude Code 2.1.337's agents view: its box's placeholder, the notice and
   the header line over its list, and its footer's hints, as for a session
   row (enter to return) or for words in its box (enter to create). */
const AGENTS_VIEW = {
  box: /describe a task for a new session/u,
  above: [/Your session moved to the background/u, /New sessions: /u],
  below: [/enter to (?:create|return)/iu, /space to reply/iu, /ctrl\+x to remove/iu],
} as const;
/* Rows that name a dialog's keys or show a choice under a selection cursor,
   each as a row of Claude Code 2.1.337 shows it (claude-screen.test.ts pins
   one recorded row for each). Vim's visual mode shows `-- VISUAL --`, and
   its normal mode shows no marker. */
export const DIALOG_MARKERS: readonly RegExp[] = [
  /^\s*❯\s*\d+\.\s/u,
  /Do you want to/iu,
  /Esc to cancel/iu,
  /Enter to confirm/iu,
  /Enter to select/iu,
  /to navigate/iu,
  /from the \S+ agent/iu,
  /-- VISUAL --/u,
];
/* The choice dialogs Claude Code 2.1.337 draws with no hook, by words its
   own strings hold: the effort nudge ("Apply (all models)", "Sends when
   this closes:" or "Waiting in the prompt:" over the held message, "Closes
   in 9s", the cost line), the auto mode and bypass permissions offers, the
   Life Sciences use case chooser, which holds a submitted message until the
   user chooses, and the plugin hint. Read only on the dialog's rows
   (dialogRows). */
export const HOOKLESS_DIALOGS: readonly RegExp[] = [
  /Apply \(all models\)/u,
  /Sends when this closes:/u,
  /Waiting in the prompt:/u,
  /Closes in \d+s/u,
  /effort uses more tokens per task than|the estimated cost of .* \(the default\)/u,
  /Make auto mode your default permission mode\?/u,
  /Auto mode can learn your environment: set it up\?/u,
  /Switch to bypass permissions\?/u,
  /Your message waits until you choose/u,
  /Choose (?:your Life Sciences use case|a use case)/u,
  /Would you like to install it\?/u,
];

/* A built-in tool's own question and the tool it names, the first match
   winning (PERMISSION_DIALOG.questionTools). */
interface QuestionTool {
  readonly words: RegExp;
  readonly tool: string;
}

/* The word that starts the key hint Claude Code sets beside a dialog's
   header, a key chord as a background subagent's "ctrl+x" in "ctrl+x r to
   report unwanted prompt", or "ctrl+" when the row's end cut the chord
   (PERMISSION_DIALOG.keyHint). A bare key's name, as "esc", "tab", "enter"
   or "↑", starts no such hint and can be an agent's name, so it counts as
   one of the agent's words. */
const KEY_HINT_WORD = String.raw`(?:ctrl|shift)\+\S*`;

/* Claude Code's tool permission dialog as 2.1.355 draws it in the box's
   place (readScreenDialog): its header one blank in, as " Tool use" or
   " Bash command", with " · from the worker3 agent" after it for a
   teammate's or a subagent's, as " · from the general-purpose agent", and
   on the same row a key hint set off by two blanks or more, or by one blank
   when the hint starts with a key chord (KEY_HINT_WORD), as "ctrl+x r to report
   unwanted prompt" (`header`, whose second group is the agent's name, its
   third the blanks before the hint and its fourth the hint). A hint too
   long for its row would wrap onto the rows under it, right of the
   header's own words, and those rows belong to the header (headerOf). A
   window too narrow for that row, as 29 columns, draws the header in two
   columns instead, the title's words down the first and the agent's words
   down the second, which starts at the same column on each row and sits
   two blanks or more right of the title's first row
   (`headerColumns`, read by headerOf), as " Edit    · from the worker3"
   over " file    agent", or " Bash   · from" over " comma  the" when the
   agent's column is narrower still. A word too long for its column breaks
   where the column ends, as "comma" over "nd", so a title reads as a header
   Factory knows when its words, blanks dropped, are that header's
   (knownTitle). A window a few columns too narrow keeps the title whole and
   wraps only the agent's last words, under the column one blank right of
   the title (`headerAgentWrap`), as " Edit file · from the worker3" over
   "           agent". The agent's words on each row run to the first two
   blanks (`agentWords`) or to the first word of a key hint (`keyHint`), so
   a key hint is none of them, even one blank from the agent's column, as
   " Bash     · from the ctrl+x" over " command  general-". The agent's
   words end at the row that completes " · from the <name> agent" (`agent`),
   or at the row whose last word is "agent" with no name left before it
   once a row's key hint was cut from them (`agentEnd`). Then
   comes its question with its first numbered choice under it, the
   selection cursor on it or not. The question is the asking row nearest
   over that choice (questionRowOf), since a tall dialog's content rows can
   read as one. The question is " Do you want to proceed?", or under a
   header that names its tool one of that tool's own: " Do you want to
   create new1.txt?" (Create file), " Do you want to overwrite
   existing.txt?" (Overwrite file, Write over a file that exists), " Do you
   want to make this edit to existing.txt?" (Edit file), " Do you want to
   make this edit to nb.ipynb?" (Edit notebook) and " Do you want to allow
   Claude to fetch this content?" (Fetch). `headerTools` gives the label of
   a tool whose header names it, and `questionTools` the label of a tool
   whose own question names it, for a dialog whose header is off the
   screen. Under "Tool use", an MCP tool's row reads "<server> — <tool>
   Tool: (MCP)", as "Claude Docs — Create doc, tab, or comment Tool: (MCP)"
   (`mcpTool`). A window too narrow for that row cuts "<server> — <tool>
   Tool:" with "…" before " (MCP)", as "rec4-srv — Publish V… (MCP)" at 29
   columns (`mcpCutTool`): the label reads as drawn, "…" included, less a
   start of " Tool:" before the "…" (`mcpCutToolWord`) while " — " and a
   start of the tool's title stay, so it stays the start of the whole
   label. Otherwise those letters are the title's own and stay, as "Linear
   Workspa — T…", and a cut right after " —" keeps the mark's blank, as
   "srv — …". The row right over the question reads " │ This tool: <label>", as
   " │ This tool: Web Search" for WebSearch, whose label `toolUseTools` maps
   to the tool's name. A Bash dialog's second choice can offer a rule for
   its commands, as " 2. Yes, and don't ask again for touch a.txt commands
   in <folder>", wrapped onto rows six blanks in, or in Claude Code 2.1.355's
   newer words " 2. Yes, and don’t ask again for: git commit *", with a
   curly apostrophe and a colon (`bashRules`). It can offer access to a
   folder instead, " 2. Yes, and always allow access to <folder> from this
   project" (`bashAccess`), which Write words "for this session" and Read
   "allow reading from". Neither names Bash on Windows, where Claude Code
   2.1.355's PowerShell tool can offer the same words. Claude Code 2.1.3xx offered
   the first words for an MCP tool, under its " About the <label> Tool:" row
   (`mcpAbout`), with the tool's "<server> — <tool>" label as the rule's
   subject, as " 2. Yes, and don't ask again for probe — Ping Note commands
   in <folder>". A Bash rule's subject holds " — " (`mcpLabelGap`) only
   inside a quoted command, as `touch 'tall — 1.txt'` or `touch a.txt and
   "echo \"Build — done\""`, so a subject that holds it outside quotes
   names an MCP tool even when a tall dialog took the "About" row off the
   top. A quoted word (`quoted`) starts after a blank or at the subject's
   start and ends before a blank, a comma or the subject's end, as
   `touch 'tall — 2.txt', …`, so an apostrophe inside a word, as in
   "Bob's tools — Get user's profile", opens no quote. A question too long for its row wraps onto the rows under it, one
   blank in (`questionStart`, `questionWrap`), as an Edit of a long file
   name does at 60 columns, or onto five rows and more at 29 and 40
   columns, up to the row that ends with "?" and never past the first
   choice (questionAt). AskUserQuestion draws its question two blanks in
   under "  Ask · Proceed", or under "  Ask  Proceed   Target   Submit" when
   it asks more than one, a row no permission dialog draws
   (`askUserQuestion`). Its choices sit two blanks in too, as "  ❯ 1. Yes",
   and so do an MCP server's request for input's question and choices.
   `question`, `toolQuestion` and `firstChoice` take only a permission
   dialog's one blank, which tells the dialogs apart even when a tall
   AskUserQuestion's "Ask · Proceed" row went off the top. */
const PERMISSION_DIALOG = {
  header: new RegExp(`^ (\\S.*?)(?: · from the (.+?) agent)?(?:( {2,}| (?=${KEY_HINT_WORD}(?: |$)))(\\S.*))?$`, 'u'),
  headerColumns: /^ (\S.*?) {2,}(· from\b.*)$/u,
  headerAgentWrap: /^ (\S.*?) (· from the\b.*)$/u,
  agentWords: /^\S+(?: \S+)*/u,
  keyHint: new RegExp(`^${KEY_HINT_WORD}$`, 'u'),
  agent: /^· from the (.+) agent$/u,
  agentEnd: /^· from the(?: .+)? agent$/u,
  fromAgent: / · from\b/u,
  question: /^ Do you want to proceed\?$/u,
  toolQuestion: /^ Do you want to \S.*\?$/u,
  questionStart: /^ Do you want to\b/u,
  questionWrap: /^ \S/u,
  firstChoice: /^ (?:❯ | {2})1\. \S/u,
  choice: /^ {1,3}(?:❯ )?\d+\. (\S.*)$/u,
  choiceWrap: /^ {5,}\S/u,
  toolUse: 'Tool use',
  mcpTool: /^ (\S.*?) Tool: \(MCP\)$/u,
  mcpCutTool: /^ (\S.*?)… \(MCP\)$/u,
  mcpCutToolWord: / (?:T(?:o(?:o(?:l:?)?)?)?)?$/u,
  cutMark: '…',
  thisTool: /^ │ This tool: (\S.*)$/u,
  mcpAbout: /^ About the .+ Tool:$/u,
  bashRules: [/^Yes, and don['’]t ask again for (.+) commands in\b/u, /^Yes, and don['’]t ask again for: (.+)$/u] as readonly RegExp[],
  bashAccess: /^Yes, and always allow access to \S.* from this project$/u,
  mcpLabelGap: ' — ',
  quoted: /(?<=^|\s)(?:'[^']*'|"(?:[^"\\]|\\.)*")(?=[\s,]|$)/gu,
  askUserQuestion: /^ {2}Ask(?: · | {2,})\S/u,
  headerTools: new Map([
    ['Bash command', 'Bash'], ['Create file', 'Write'], ['Overwrite file', 'Write'], ['Edit file', 'Edit'], ['Edit notebook', 'NotebookEdit'],
    ['Read file', 'Read'], ['Fetch', 'WebFetch'],
  ]) as ReadonlyMap<string, string>,
  questionTools: [
    { words: /^ Do you want to create \S.*\?$/u, tool: 'Write' },
    { words: /^ Do you want to overwrite \S.*\?$/u, tool: 'Write' },
    { words: /^ Do you want to make this edit to \S.*\.ipynb\?$/u, tool: 'NotebookEdit' },
    { words: /^ Do you want to make this edit to \S.*\?$/u, tool: 'Edit' },
    { words: /^ Do you want to allow Claude to fetch this content\?$/u, tool: 'WebFetch' },
  ] as readonly QuestionTool[],
  toolUseTools: new Map([['Web Search', 'WebSearch']]) as ReadonlyMap<string, string>,
} as const;
/* Dialogs that take the box's place but that readScreenDialog leaves to
   other paths or that never block the agent, by words on their rows: the
   folder trust prompt and Claude Code 2.1.355's approval of a project's new
   MCP server, which show before the session lists and which the sidecar
   reads as a pending trust; the panels Claude Code 2.1.349 opens on the
   user's own key, /model's picker, /config's dialog and the rewind list;
   and the panels Claude Code 2.1.355's /mcp, /permissions, /hooks, /memory,
   /plugin and /export open, by their title rows (PANEL_TITLES), with the
   views /mcp opens from its server list (MCP_PANEL_VIEWS). */
const NOT_AGENT_DIALOGS: readonly RegExp[] = [
  /Yes, I trust this folder/u,
  /New MCP server found in this project:/u,
  /^ {2}Select model$/u,
  /^ {2}Settings {2}Status {3}Config\b/u,
  /^ {2}Rewind$/u,
];
/* The title rows of the panels Claude Code 2.1.355's /mcp, /permissions,
   /hooks, /memory, /plugin and /export open, each two blanks in and alone
   on its row or followed by the panel's tabs. Each panel draws its title as
   the first row under its rule, and every recorded panel's frame shows that
   rule. So only that row counts, and only under a rule that shows, since an
   MCP server's request for input or AskUserQuestion draws its own message
   rows two blanks in too and may say "Memory", and one taller than the
   screen can put such a row first with its rule off the top. */
const PANEL_TITLES: readonly RegExp[] = [
  /^ {2}MCP servers$/u,
  /^ {2}Permissions {2}Recently blocked\b/u,
  /^ {2}Hooks$/u,
  /^ {2}Memory$/u,
  /^ {2}Plugins {2}Discover\b/u,
  /^ {2}Export conversation$/u,
];
/* The views Claude Code 2.1.355's /mcp panel opens from its server list,
   each under its rule: a server's detail view, whose top rows are the
   server's name, "  MCP server" and its "  Status:" row, and the server's
   tool list, whose top rows are "  Tools for <server>" and its count of
   tools, as "  43 tools" or "  41 tools · 2 turned off by Claude Code".
   Each ends in the panel's own key row, which ends "esc to go back".
   A detail view's first row is the server's name, which can read anything,
   so the rows under it carry the mark. An MCP server's request for input and AskUserQuestion end in a key row
   of their own that ends "esc to cancel", under the rows the server or the
   model wrote, so their words never make the last row. */
const MCP_PANEL_VIEWS = {
  keys: /^ {2}\S.* · esc to go back$/u,
  tops: [
    [/^ {2}\S/u, /^ {2}MCP server$/u, /^ {2}Status: +\S/u],
    [/^ {2}Tools for \S/u, /^ {2}\d+ tools?(?: · \S.*)?$/u],
  ] as readonly (readonly RegExp[])[],
} as const;

/* The banner of the view Claude Code 2.1.355 draws over the whole screen,
   over a pending dialog too, alone under the view's rule
   (coveringViewShows). Ctrl+O's transcript view draws the transcript, a
   rule, and under it "  Showing detailed transcript · ctrl+o to toggle ·
   ctrl+e to show all", with the turn's status before it, as "working · ",
   and "verbose" set off at the row's end once the turn ends (the both-ways
   recording r01-transcript-prose, frames 291 to 313, at 120 columns). The
   banner's first row starts two blanks in (`first`). A window narrower than
   the banner's 69 or 79 columns wraps it at its blanks onto the rows under
   it, so the banner reads with its rows joined by a blank, each less the
   word set off at its end (`mode`): any word set off by two blanks or more,
   or "verbose" set off by one blank or more, as a narrow row leaves it one
   blank from the hint before it. Then come the turn's status as Claude
   Code's status line draws it, any words with no "·" or bracket in them,
   as a spinner word ("working", "Pondering…") or "waiting for permission",
   with the elapsed time in brackets after them, as "working (12s)" (the
   recordings show only "working"); "Showing detailed transcript"; and one
   key hint or more, each a key chord and the words of what it does, as
   "ctrl+o to toggle" (`banner`), so a hint that says something else, as
   after Ctrl+E, reads too. The banner's words in the transcript, as a reply
   that quotes them, never read as the view: they sit over the input box's
   rules, so the rows under the lowest rule are the box's footer. A dialog's
   rows under the banner hold its question's "?" and its numbered choices,
   which no hint's words do, and coveringViewShows also takes no row that
   marks a dialog (DIALOG_MARKERS), as "Esc to cancel", so the banner never
   hides a dialog readScreenDialog would read. It is the only such view the recordings pin:
   none opens Ctrl+T's task list, and a slash command's panel needs the
   input box to type in, which a pending dialog has taken. */
const TRANSCRIPT_VIEW = {
  first: /^ {2}\S/u,
  mode: /(?<=\S)(?: {2,}\p{L}+| +verbose)$/u,
  banner: /^(?:[^\s·()][^·()]*?(?: \([^()]*\))? · )?Showing detailed transcript(?: · (?:ctrl|shift)\+\S+ to \p{L}+(?: \p{L}+)*)+$/u,
} as const;

/* A run of `text` with the attributes given. */
function runOf(text: string, dim: boolean, inverse: boolean): ScreenRun {
  return inverse ? { text, dim, inverse } : { text, dim };
}

/* The runs of a headless terminal's visible row `y`. A wide character's
   second cell is left out. */
export function rowOf(terminal: Pick<Terminal, 'cols' | 'buffer'>, y: number): ScreenRow {
  const buffer = terminal.buffer.active;
  const cell = buffer.getNullCell();
  const line = buffer.getLine(buffer.baseY + y);
  const runs: ScreenRun[] = [];
  for (let x = 0; line && x < terminal.cols; x += 1) {
    line.getCell(x, cell);
    if (cell.getWidth() === 0) continue;
    const text = cell.getChars() || ' ';
    const dim = cell.isDim() !== 0;
    const inverse = cell.isInverse() !== 0;
    const last = runs.at(-1);
    if (last && last.dim === dim && (last.inverse === true) === inverse) runs[runs.length - 1] = runOf(last.text + text, dim, inverse);
    else runs.push(runOf(text, dim, inverse));
  }
  return runs;
}

/* The visible rows of a headless terminal, read after it parsed every chunk
   written so far. With the parser's `marks`, the snapshot also gives the
   cursor and Codex's status. */
export function snapshotOf(terminal: Pick<Terminal, 'cols' | 'rows' | 'buffer'>, marks?: ScreenMarks): ScreenSnapshot {
  const buffer = terminal.buffer.active;
  const rows: ScreenRow[] = [];
  for (let y = 0; y < terminal.rows; y += 1) rows.push(rowOf(terminal, y));
  if (!marks) return { cols: terminal.cols, rows };
  return { cols: terminal.cols, rows, cursor: { x: buffer.cursorX, y: buffer.cursorY, shown: marks.cursorShown }, status: marks.status };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRun(value: unknown): value is ScreenRun {
  return isRecord(value) && typeof value.text === 'string' && typeof value.dim === 'boolean'
    && (value.inverse === undefined || value.inverse === true);
}

function isCursor(value: unknown): value is ScreenCursor {
  return isRecord(value) && Number.isSafeInteger(value.x) && Number.isSafeInteger(value.y) && typeof value.shown === 'boolean';
}

const PROGRAM_STATES: ReadonlySet<unknown> = new Set<ProgramStatus['state']>(['idle', 'working', 'blocked', 'done', 'error']);
const PROGRAM_KINDS: ReadonlySet<unknown> = new Set<ProgramStatus['kind']>(['permission', 'question', 'auth', null]);

function isStatus(value: unknown): value is ProgramStatus {
  return isRecord(value) && PROGRAM_STATES.has(value.state) && PROGRAM_KINDS.has(value.kind);
}

/* A snapshot the pty host posted, only when every field has its type. */
export function readScreenSnapshot(value: unknown): ScreenSnapshot | null {
  if (!isRecord(value) || !Number.isSafeInteger(value.cols) || !Array.isArray(value.rows)) return null;
  const rows: ScreenRow[] = [];
  for (const row of value.rows) {
    if (!Array.isArray(row) || !row.every(isRun)) return null;
    rows.push(row.map((run) => runOf(run.text, run.dim, run.inverse === true)));
  }
  if (value.cursor === undefined && value.status === undefined) return { cols: value.cols as number, rows };
  if (!isCursor(value.cursor) || !(value.status === null || isStatus(value.status))) return null;
  const { x, y, shown } = value.cursor;
  return {
    cols: value.cols as number, rows, cursor: { x, y, shown },
    status: value.status && { state: value.status.state, kind: value.status.kind },
  };
}

export function plain(row: ScreenRow): string {
  return row.map((run) => run.text).join('').replace(TRAILING_BLANKS, '');
}

/* The row's text from the column `from` on, with dim runs left out unless
   `dim` keeps them. */
export function shown(row: ScreenRow, from: number, dim = false): string {
  let out = '';
  let column = 0;
  for (const run of row) {
    for (const ch of run.text) {
      if (column >= from && (dim || !run.dim)) out += ch;
      column += 1;
    }
  }
  return out.replace(TRAILING_BLANKS, '');
}

/* The character in the row's cell at the column `at` when that cell is
   drawn inverse and not dim, else null. */
function blockCursorAt(row: ScreenRow, at: number): string | null {
  let column = 0;
  for (const run of row) {
    const chars = [...run.text];
    if (at < column + chars.length) return run.inverse === true && !run.dim ? chars[at - column] : null;
    column += chars.length;
  }
  return null;
}

/* The text of an input box's rows, from its glyph row to the row over its
   bottom rule, with dim cells left out. Claude Code, when it draws its own block cursor and not
   the terminal's, draws it as one inverse cell that isn't dim. Over a
   placeholder or a prompt suggestion that cell holds the dim text's first
   character, so a box whose only text that isn't dim is that cell, with dim
   text after it, is empty. A character the user typed with the cursor on it
   has no dim text after it, and stays the box's text. */
export function boxTextOf(box: readonly ScreenRow[]): string {
  const text = box.map((row) => shown(row, 2)).join('\n').trim();
  if (text === '' || blockCursorAt(box[0] ?? [], 2) !== text) return text;
  const drawn = box.map((row) => shown(row, 2, true)).join('\n').trim();
  return [...drawn].length > 1 ? '' : text;
}

/* A top rule's label, or null when the row has none. */
function ruleLabel(text: string): string | null {
  const rule = RULE.exec(text) ?? LABELED_TOP_RULE.exec(text);
  return (rule?.[1] ?? rule?.[2])?.trim() ?? null;
}

function isRule(text: string, cols: number): boolean {
  return RULE.test(text) && [...text].filter((ch) => ch === '─').length * 2 >= cols;
}

/* The box's top rule: a rule row, or a labeled one that spans the full
   width (LABELED_TOP_RULE), as Claude Code draws it on a narrow screen or
   for a long name. findInputBox asks it only of the row over a glyph row. */
function isTopRule(text: string, cols: number): boolean {
  return isRule(text, cols) || (LABELED_TOP_RULE.test(text) && [...text].length === cols);
}

/* A row's text as `plain` gives it, from a terminal line's text. */
export function rowText(text: string): string {
  return text.replace(TRAILING_BLANKS, '');
}

/* A glyph row: the prompt glyph or the shell glyph in the first column,
   then a space or a no-break space. */
function isGlyphRow(text: string): boolean {
  const chars = [...text];
  return (chars[0] === PROMPT_GLYPH || chars[0] === SHELL_GLYPH) && (chars.length === 1 || GLYPH_GAP.test(chars[1]));
}

/* Where the box that starts at the rule row `top` ends, or null when the rows
   after it aren't an input box. */
function boxEnd(texts: readonly string[], top: number, cols: number): number | null {
  if (!isGlyphRow(texts[top + 1] ?? '')) return null;
  for (let y = top + 2; y < texts.length; y += 1) {
    if (isRule(texts[y], cols)) return y;
    if (texts[y] !== '' && !INDENT.test(texts[y])) return null;
  }
  return null;
}

/* The input area of the box whose rows run from `first` to the rule row
   `bottom`, with its glyph row's glyph, or null for a tall box's. */
function areaOf(screen: ScreenSnapshot, texts: readonly string[], first: number, bottom: number, glyph: string | null): InputArea {
  const box = screen.rows.slice(first, bottom);
  let last = texts.length - 1;
  while (last > bottom && texts[last] === '') last -= 1;
  return {
    glyph,
    label: glyph === null ? null : ruleLabel(texts[first - 1]),
    text: boxTextOf(box),
    drawn: box.map((row) => shown(row, 2, true)).join('\n').trim(),
    above: texts.slice(0, Math.max(0, first - 1)),
    below: texts.slice(bottom + 1, last + 1),
  };
}

/* The rule row that ends a box taller than the screen: the first rule row
   that every row above it reads as a row of the box, with text in one of
   them, over the footer's rows (footerShows). Null when there is none. The
   screen's first row may be the box's glyph row, as when a box exactly
   fills the screen, but only over a footer that shows no dialog's row
   either (underFooter): a prompt entry of the transcript there, over a
   dialog Claude Code drew in the box's place, reads the same down to the
   dialog's rule. */
function tallBoxEnd(texts: readonly string[], cols: number): number | null {
  for (let y = 0; y < texts.length; y += 1) {
    if (isRule(texts[y], cols)) {
      if (!texts.slice(0, y).some((row) => row !== '')) return null;
      const below = texts.slice(y + 1);
      return footerShows(below) && (!isGlyphRow(texts[0]) || underFooter(below)) ? y : null;
    }
    if (y === 0 && isGlyphRow(texts[0])) continue;
    if (texts[y] !== '' && !INDENT.test(texts[y])) return null;
  }
  return null;
}

/* Whether the rows under a tall box's rule show Claude Code's footer: a row
   of text, and every row of text starting with two blanks, as the footer's
   hints, its notices, a status line and the @ file list do. The
   permission, question and trust dialogs start their first row under their
   rule with one blank, and while a dialog's first rows draw nothing may show
   under its rule yet. */
function footerShows(below: readonly string[]): boolean {
  const rows = below.filter((row) => row !== '');
  return rows.length > 0 && rows.every((row) => INDENT.test(row));
}

/* Whether the rows under a box's rule read as its footer alone: no row of a
   dialog, and no more rows than the footer holds. */
function underFooter(below: readonly string[]): boolean {
  const dialog = (row: string) => row !== '' && [...DIALOG_MARKERS, ...HOOKLESS_DIALOGS].some((marker) => marker.test(row));
  return !below.some(dialog) && footerRows(below).length <= FOOTER_ROWS_MAX;
}

/* Where the input box sits among the screen's rows (findInputBox): its rows
   run from `first` to the rule row `bottom`, and `glyph` is its glyph row's
   first character, or null for a box whose top rule is out of sight. */
export interface InputBoxRows {
  readonly first: number;
  readonly bottom: number;
  readonly glyph: string | null;
}

/* The input box among the screen's rows, as `plain` gives each, under the
   module header's rules, or null when the screen shows none. */
export function findInputBox(texts: readonly string[], cols: number): InputBoxRows | null {
  for (let top = texts.length - 2; top >= 0; top -= 1) {
    if (!isTopRule(texts[top], cols)) continue;
    const bottom = boxEnd(texts, top, cols);
    if (bottom === null) continue;
    return { first: top + 1, bottom, glyph: [...texts[top + 1]][0] };
  }
  const tall = tallBoxEnd(texts, cols);
  return tall === null ? null : { first: 0, bottom: tall, glyph: null };
}

/* Claude Code's input area on the screen, or null when the screen shows no
   input box. */
export function readInputArea(screen: ScreenSnapshot): InputArea | null {
  const texts = screen.rows.map(plain);
  const box = findInputBox(texts, screen.cols);
  return box && areaOf(screen, texts, box.first, box.bottom, box.glyph);
}

/* A footer that names the permission mode: its glyph, then the mode's words,
   after `-- INSERT --` in vim's insert mode. */
const MODE_FOOTER = /^\s*(?:-- [A-Z]+ -- )?\S{1,2} (manual mode|plan mode|accept edits|auto mode|bypass permissions) on\b/u;
const FOOTER_MODES: Readonly<Record<string, PermissionModeFlag>> = {
  'manual mode': 'default', 'plan mode': 'plan', 'accept edits': 'acceptEdits', 'auto mode': 'auto', 'bypass permissions': 'bypassPermissions',
};

/* The permission mode the footer under the input box names, or null when no
   box shows or its footer names none, as while a notice takes its place.
   Shift+Tab fires no hook, so this is the first to know the new mode. */
export function readFooterMode(screen: ScreenSnapshot | null): PermissionModeFlag | null {
  const area = screen && readInputArea(screen);
  if (!area) return null;
  for (const row of area.below) {
    const named = MODE_FOOTER.exec(row);
    if (named) return FOOTER_MODES[named[1]];
  }
  return null;
}

/* The footer's rows of text with the CLAUDE_CONFIG_DIR warning's rows left
   out (CONFIG_DIR_WARNING), or all of them when no run of rows reads as its
   whole text. Each row may start the warning, since another notice or a
   status line can come before it. */
function withoutConfigDirWarning(rows: readonly string[]): readonly string[] {
  for (let first = 0; first < rows.length; first += 1) {
    const last = configDirWarningEnd(rows, first);
    if (last !== null) return [...rows.slice(0, first), ...rows.slice(last + 1)];
  }
  return rows;
}

/* The last row of the CLAUDE_CONFIG_DIR warning that starts at row `first`,
   or null when the rows from there don't read as its whole text, by the
   rows' structure alone. Claude Code wraps the warning at blanks and cuts a
   word longer than a row, as a long path, where the row ends, then drops
   the blanks at each row's edges. So each of its rows starts with exactly
   two blanks, its rows joined with a blank read as its words, a blank and a
   path that starts with `~` or `/`, and joined with nothing they end with
   the path's /CLAUDE.md. The first row where both hold is its last, so a
   row after it always counts. A row indented otherwise, or one that starts
   with the @ file list's "+ ", ends the run with no last row, so every row
   counts: joined after a path cut short, "+ docs/CLAUDE.md" would end the
   same way. */
function configDirWarningEnd(rows: readonly string[], first: number): number | null {
  const { words } = CONFIG_DIR_WARNING;
  let spaced = '';
  let joined = '';
  for (let y = first; y < rows.length; y += 1) {
    const text = rows[y].trim();
    if (!CONFIG_DIR_WARNING.row.test(rows[y]) || text.startsWith(CONFIG_DIR_WARNING.listMarker)) return null;
    spaced = y === first ? text : `${spaced} ${text}`;
    joined += text;
    const pastWords = spaced.startsWith(`${words} `) && CONFIG_DIR_WARNING.pathStart.test(spaced.slice(words.length + 1));
    if (pastWords && joined.endsWith(CONFIG_DIR_WARNING.end)) return y;
  }
  return null;
}

/* The footer's rows that count toward FOOTER_ROWS_MAX: every row of text
   below the box but those of a teammate list Down hasn't focused and those
   of the CLAUDE_CONFIG_DIR warning (withoutConfigDirWarning). */
function footerRows(below: readonly string[]): readonly string[] {
  const rows = withoutConfigDirWarning(below.filter((row) => row !== ''));
  const unfocusedList = rows.some((row) => TEAMMATE_LIST.offer.test(row) || TEAMMATE_LIST.lead.test(row))
    && !rows.some((row) => TEAMMATE_LIST.focused.some((marker) => marker.test(row)));
  return unfocusedList ? rows.filter((row) => !TEAMMATE_LIST.row.test(row)) : rows;
}

/* A teammate list Down focused: a focus marker and a row of the list, with
   the ❯ on it or not. A list of one teammate fits in FOOTER_ROWS_MAX. */
function focusedTeammateList(below: readonly string[]): boolean {
  const rows = below.filter((row) => row !== '');
  return rows.some((row) => TEAMMATE_LIST.focused.some((marker) => marker.test(row)))
    && rows.some((row) => TEAMMATE_LIST.row.test(row) || TEAMMATE_LIST.row.test(row.replace(/^❯/u, ' ')));
}

/* The rows a dialog Claude Code draws with no hook shows on: the rows under
   the input box, or with no box the rows under the screen's lowest rule
   row, where such a dialog takes the box's place. Never the transcript, the
   user's draft or Cowork's typed message. */
function dialogRows(screen: ScreenSnapshot, area: InputArea | null): readonly string[] {
  if (area) return area.below;
  const texts = screen.rows.map(plain);
  for (let y = texts.length - 1; y >= 0; y -= 1) {
    if (isRule(texts[y], screen.cols)) return texts.slice(y + 1);
  }
  return [];
}

/* A dialog row names a choice dialog Claude Code draws with no hook. */
function showsHooklessDialog(rows: readonly string[]): boolean {
  return rows.some((row) => row !== '' && HOOKLESS_DIALOGS.some((marker) => marker.test(row)));
}

/* Whether a dialog shows over the input box, which holds text: the box's
   last row over it is DIALOG_OVER_TEXT (module header, `dialog`). */
function dialogOverText(area: InputArea): boolean {
  const last = lastRowOverBox(area);
  return area.text !== '' && last !== undefined && DIALOG_OVER_TEXT.test(last);
}

/* The last row over the input box that holds anything. */
function lastRowOverBox(area: InputArea): string | undefined {
  return [...area.above].reverse().find((row) => row !== '');
}

/* Whether the screen shows a dialog over an input box that holds text, as
   Claude Code 2.1.348 draws one (DIALOG_OVER_TEXT). */
export function dialogOverTextShows(screen: ScreenSnapshot | null): boolean {
  const area = screen ? readInputArea(screen) : null;
  return area !== null && dialogOverText(area);
}

/* Whether the screen shows a dialog that a lone Enter would reach, under
   the module header's rules: no input box, or a `dialog` blocker. */
export function dialogShows(screen: ScreenSnapshot): boolean {
  const area = readInputArea(screen);
  if (!area || showsHooklessDialog(dialogRows(screen, area)) || dialogOverText(area)) return true;
  return area.below.some((row) => isRule(row, screen.cols) || DIALOG_MARKERS.some((marker) => marker.test(row)));
}

/* The rows of a dialog that took the box's place, whether its top rule
   shows, and the screen's width. */
interface DialogRows {
  readonly rows: readonly string[];
  readonly ruled: boolean;
  readonly cols: number;
}

/* A dialog's rows: those under the screen's lowest rule row, or every row
   when a dialog taller than the screen took its top rule off. */
function rowsUnderLowestRule(texts: readonly string[], cols: number): DialogRows {
  for (let y = texts.length - 1; y >= 0; y -= 1) {
    if (isRule(texts[y], cols)) return { rows: texts.slice(y + 1), ruled: true, cols };
  }
  return { rows: texts, ruled: false, cols };
}

/* The question that starts at row `y` of a dialog's rows, with the rows it
   wraps onto joined to it (PERMISSION_DIALOG.questionStart), or the row
   alone when it starts no question or no row under it ends one. Claude Code
   wraps a long question at a blank, and cuts a word longer than the row's
   room, as a long file name, where the row ends: at 60 columns, a row cut
   mid-word holds 59 characters. So a row of `cols` - 2 characters or more
   joins the next row with nothing, and any other row joins it with a blank,
   as the both-ways labeler joins them. Each row under the first is one
   blank in and no numbered choice, and the question ends at the first row
   that ends with "?", however many rows that takes: at 29 columns a long
   file name wraps the question onto six rows. The first choice bounds it,
   since a choice row ends the question. */
function questionAt({ rows, cols }: DialogRows, y: number): string {
  const first = rows[y] ?? '';
  if (!PERMISSION_DIALOG.questionStart.test(first) || first.endsWith('?')) return first;
  let text = first;
  for (let next = y + 1; next < rows.length; next += 1) {
    const row = rows[next];
    if (!PERMISSION_DIALOG.questionWrap.test(row) || PERMISSION_DIALOG.choice.test(row)) return first;
    text += ([...rows[next - 1]].length >= cols - 2 ? '' : ' ') + row.trim();
    if (text.endsWith('?')) return text;
  }
  return first;
}

/* Whether a choice offers a rule for Bash commands, in either of Claude
   Code's wordings (PERMISSION_DIALOG.bashRules), whose subject names no MCP
   tool's "<server> — <tool>" label. A subject names one when it holds " — "
   (PERMISSION_DIALOG.mcpLabelGap) outside its quoted words
   (PERMISSION_DIALOG.quoted), since a Bash command holds " — " only inside
   quotes, as `touch 'tall — 1.txt'` or `touch a.txt and "echo \"Build —
   done\""`, and an MCP label sets its server's name off from its tool's
   title with it. */
function offersBashRule(choice: string): boolean {
  const subject = PERMISSION_DIALOG.bashRules.map((rule) => rule.exec(choice)?.[1]).find((words) => words !== undefined);
  if (subject === undefined) return false;
  return !subject.replace(PERMISSION_DIALOG.quoted, '').includes(PERMISSION_DIALOG.mcpLabelGap);
}

/* Each numbered choice's words from the first choice among `rows` on, with
   its wrapped rows joined to it by a blank. */
function choicesOf(rows: readonly string[]): readonly string[] {
  const choices: string[] = [];
  for (const row of rows) {
    const choice = PERMISSION_DIALOG.choice.exec(row)?.[1];
    if (choice !== undefined) choices.push(choice);
    else if (choices.length > 0 && PERMISSION_DIALOG.choiceWrap.test(row)) choices[choices.length - 1] += ` ${row.trim()}`;
    else if (choices.length > 0) break;
  }
  return choices;
}

/* The tool of a permission dialog whose header is off the screen, from its
   question at row `question`, its wrapped rows joined (questionAt; module
   header, `permission`): the tool a question of its own names, or Bash for
   "Do you want to proceed?" when no row describes an MCP tool and a choice
   offers a rule for its commands (offersBashRule) or access to a folder
   from this project (PERMISSION_DIALOG.bashAccess), which in the 2.1.355
   recordings only Bash offers: Write offers access "for this session" and
   Read "reading from" a folder. On Windows (`platform` win32) neither
   names Bash: Claude Code 2.1.355 offers its PowerShell tool there, whose
   dialog builds its choices from the same words, so with the header off
   the screen a PowerShell dialog reads as Bash's. */
function headerOffTool(dialog: DialogRows, question: number, platform: NodeJS.Platform): string | null {
  const asked = questionAt(dialog, question);
  const named = PERMISSION_DIALOG.questionTools.find(({ words }) => words.test(asked))?.tool;
  if (named !== undefined) return named;
  if (platform === 'win32' || dialog.rows.some((row) => PERMISSION_DIALOG.mcpAbout.test(row))) return null;
  const choices = choicesOf(dialog.rows.slice(question + 1));
  return choices.some((choice) => offersBashRule(choice) || PERMISSION_DIALOG.bashAccess.test(choice)) ? 'Bash' : null;
}

/* Whether a dialog's rows show a view the /mcp panel opens from its server
   list (MCP_PANEL_VIEWS), under its rule. */
function showsMcpPanelView({ rows, ruled }: DialogRows): boolean {
  const shown = rows.filter((row) => row !== '');
  if (!ruled || !MCP_PANEL_VIEWS.keys.test(shown.at(-1) ?? '')) return false;
  return MCP_PANEL_VIEWS.tops.some((top) => top.every((marker, index) => marker.test(shown[index] ?? '')));
}

/* The row of a dialog's question: the asking row (`asks`, its wrapped rows
   joined by questionAt) nearest over the first numbered choice that sits
   under any asking row, or -1 when no asking row has a choice under it.
   A tall dialog's content rows can read as a question, as a heredoc's line
   " Do you want to create a new" over " branch.txt?", so the row nearest
   the choices, not the first from the top, is the dialog's own. */
function questionRowOf(dialog: DialogRows, asks: (asked: string) => boolean): number {
  const { rows } = dialog;
  const first = rows.findIndex((_row, y) => asks(questionAt(dialog, y)));
  if (first === -1) return -1;
  const choice = rows.findIndex((row, y) => y > first && PERMISSION_DIALOG.firstChoice.test(row));
  if (choice === -1) return -1;
  for (let y = choice - 1; y > first; y -= 1) {
    if (asks(questionAt(dialog, y))) return y;
  }
  return first;
}

/* A permission dialog's header (PERMISSION_DIALOG.header): its title, the
   name of the teammate or subagent whose dialog it is, or null for the
   agent's own, and how many of the dialog's rows of text it takes. */
interface DialogHeader {
  readonly title: string;
  readonly agent: string | null;
  readonly rows: number;
}

/* The headers Factory knows: those PERMISSION_DIALOG.headerTools names a
   tool for, and "Tool use". */
const KNOWN_TITLES: readonly string[] = [...PERMISSION_DIALOG.headerTools.keys(), PERMISSION_DIALOG.toolUse];

/* Whether `title` is a header Factory knows (KNOWN_TITLES), or the first
   words of one. */
function startsKnownTitle(title: string): boolean {
  return KNOWN_TITLES.some((known) => known === title || known.startsWith(`${title} `));
}

/* The header Factory knows (KNOWN_TITLES) whose words, blanks dropped, are
   `title`'s, or null. A two-column header's title column breaks a word too
   long for it where the column ends, as " Bash   · from" over " comma  the"
   over " nd", and columnsHeaderOf joins the title's rows with a blank, so
   "Bash comma nd" is "Bash command". */
function knownTitle(title: string): string | null {
  const compact = (words: string) => words.replaceAll(' ', '');
  return KNOWN_TITLES.find((known) => compact(known) === compact(title)) ?? null;
}

/* The header that starts a dialog's rows of text (`shown`), on one row or in
   two columns. In two columns the agent's column starts where "· from the"
   starts on the first row, two blanks or more right of the title
   (PERMISSION_DIALOG.headerColumns), or one blank right of a whole title
   when a window a few columns too narrow for the header's row wraps only
   the agent's last words (PERMISSION_DIALOG.headerAgentWrap), as " Edit
   file · from the worker3" over "           agent" (columnsHeaderOf). That
   one-blank form counts only for a title Factory knows (startsKnownTitle)
   whose agent's words end in "agent", and otherwise the first row reads as
   a header on one row, as it did before the agent's words wrapped. A key
   hint on a one-row header that wraps onto the rows under it, right of the
   header's own words (hintRows), takes those rows too, as a background
   subagent's " Tool use · from the general-purpose agent   ctrl+x r to"
   over "report unwanted" right of "agent", so the MCP tool's row is the
   row after them. */
function headerOf(shown: readonly string[]): DialogHeader {
  const first = shown[0] ?? '';
  const row = PERMISSION_DIALOG.header.exec(first);
  const [gap, hint] = [row?.[3], row?.[4]];
  const rows = gap === undefined || hint === undefined ? 1 : 1 + hintRows(shown, first.length - gap.length - hint.length);
  const oneRow: DialogHeader = { title: row?.[1] ?? '', agent: row?.[2] ?? null, rows };
  const columns = PERMISSION_DIALOG.headerColumns.exec(first);
  if (columns) return columnsHeaderOf(shown, columns[1], first.length - columns[2].length);
  if (oneRow.agent !== null) return oneRow;
  const wrapped = PERMISSION_DIALOG.headerAgentWrap.exec(first);
  if (!wrapped || !startsKnownTitle(wrapped[1])) return oneRow;
  const header = columnsHeaderOf(shown, wrapped[1], first.length - wrapped[2].length);
  return header.agent === null ? oneRow : header;
}

/* How many rows under a one-row header hold the words its key hint wrapped
   onto them: each row whose text starts right of the header's own words,
   which end at column `end`, past the blank after them. A row of the
   dialog's own starts one blank in, under the header's title. */
function hintRows(shown: readonly string[], end: number): number {
  let y = 1;
  while (y < shown.length && shown[y].length > end + 1 && shown[y].slice(0, end + 1).trim() === '') y += 1;
  return y - 1;
}

/* A header in two columns whose title starts with `title` and whose agent's
   column starts at column `at` on each row. Each row from the first holds
   the next of the title's words left of that column and the next of the
   agent's words from it on, until the agent's words end in "agent". The
   agent's words on a row start at the column and run to the first two
   blanks (PERMISSION_DIALOG.agentWords) or to the first word of a key hint
   (PERMISSION_DIALOG.keyHint), so a key hint the row sets off by blanks, as
   a background subagent's "ctrl+x r to report unwanted prompt", is none of
   them, even one blank from them, and a row whose column starts with a
   blank holds none. The agent's words end at the row that completes
   " · from the <name> agent" (PERMISSION_DIALOG.agent). They end at a row
   whose last word is "agent" with no name before it
   (PERMISSION_DIALOG.agentEnd) only once a row's key hint was cut from
   them, as when a name that reads as a key hint, "shift+lead" in
   " command  shift+lead", left no name: the header still ends there, so the
   title's column stays whole and names its tool, and the agent reads as
   null. With no hint cut, an agent named "agent" reads whole, as
   " · from the" over "agent" over "agent".
   A row whose text runs across the column, as the dialog's first row of
   content, ends the header, and so does a row with none of the agent's
   words before they end, unless it holds a title word. A row that holds
   only a title word, before the agent's words end or after, still belongs
   to the header while the title it makes starts a header Factory knows
   (startsKnownTitle), as " Edit    · from the worker3" over " file" when
   the agent's column draws no more words there. Rows under it in the
   agent's column, as "          see notes.txt", join the agent's words,
   which then never end in "agent" and name no agent. */
function columnsHeaderOf(shown: readonly string[], title: string, at: number): DialogHeader {
  let hintCut = false;
  const agentAt = (row: string) => {
    const words = (PERMISSION_DIALOG.agentWords.exec(row.slice(at))?.[0] ?? '').split(' ');
    const hint = words.findIndex((word) => PERMISSION_DIALOG.keyHint.test(word));
    if (hint !== -1) hintCut = true;
    return (hint === -1 ? words : words.slice(0, hint)).join(' ');
  };
  const titles = [title];
  const agent = [agentAt(shown[0] ?? '')];
  let y = 1;
  for (; y < shown.length; y += 1) {
    const row = shown[y];
    if (row.length > at && row[at - 1] !== ' ') break;
    const left = row.slice(0, at).trim();
    const words = agent.join(' ');
    const agentEnded = PERMISSION_DIALOG.agent.test(words) || (hintCut && PERMISSION_DIALOG.agentEnd.test(words));
    const right = agentAt(row);
    const titleWord = left !== '' && startsKnownTitle([...titles, left].join(' '));
    if (agentEnded ? right !== '' || !titleWord : right === '' && !titleWord) break;
    if (left !== '') titles.push(left);
    if (right !== '') agent.push(right);
  }
  return { title: titles.join(' '), agent: PERMISSION_DIALOG.agent.exec(agent.join(' '))?.[1] ?? null, rows: y };
}

/* The label an MCP tool's row under "Tool use" draws (PERMISSION_DIALOG.mcpTool),
   or the part of it a narrow window left, "…" included (mcpCutTool). A cut
   drops the start of " Tool:" before the "…" (mcpCutToolWord) while the
   label left still holds " — " and a start of the tool's title, so it stays
   the start of the whole label. When dropping it would leave no start of
   the title, the letters before the "…" are the title's own, as " Linear
   Workspa — T… (MCP)", and the label reads as drawn; a cut right after the
   " —" keeps the blank the mark is drawn with, as "srv — …", so the label
   still names an MCP tool. */
function mcpToolOf(row: string): string | undefined {
  const whole = PERMISSION_DIALOG.mcpTool.exec(row)?.[1];
  if (whole !== undefined) return whole;
  const drawn = PERMISSION_DIALOG.mcpCutTool.exec(row)?.[1];
  if (drawn === undefined) return undefined;
  const label = drawn.replace(PERMISSION_DIALOG.mcpCutToolWord, '');
  if (label.includes(PERMISSION_DIALOG.mcpLabelGap)) return `${label}${PERMISSION_DIALOG.cutMark}`;
  const gap = PERMISSION_DIALOG.mcpLabelGap.trimEnd();
  return `${drawn.endsWith(gap) ? `${drawn} ` : drawn}${PERMISSION_DIALOG.cutMark}`;
}

/* The permission dialog among a dialog's rows (PERMISSION_DIALOG), with its
   tool label and the agent its header names (headerOf), or null when the
   rows don't show one. Each rule that reads the question reads it with its
   wrapped rows joined (questionAt). `overText` says the rows sit over an
   input box that holds text, where the header-off rules never apply. The
   header shows under a rule, or as a header Factory knows (knownTitle);
   the agent counts only there. `header_shown` says the header showed and
   its agent reads: a header row that holds " · from" (`fromAgent`) but
   names no agent headerOf can read, as one cut with "…" or one whose
   agent's words never end in "agent", posts it false, and so does a header
   whose title the window cut with "…" before a whole " · from the <name>
   agent" could show, as " Bash command · fr…", " Bash command ·…", " Bash
   comm…" or " Bash command…", since a name may follow the cut. Its null
   agent then says the name couldn't be read, not that the dialog is the
   agent's own. A whole header with no " · from", as " Bash command", is
   the agent's own and posts true. */
function readPermissionDialog(dialog: DialogRows, overText: boolean, platform: NodeJS.Platform): ScreenDialog | null {
  const { rows, ruled } = dialog;
  if (rows.some((row) => PERMISSION_DIALOG.askUserQuestion.test(row))) return null;
  const shownRows = rows.filter((row) => row !== '');
  const header = headerOf(shownRows);
  const title = knownTitle(header.title);
  const named = title === null ? null : PERMISSION_DIALOG.headerTools.get(title) ?? null;
  const headerShows = ruled || title !== null;
  const headerOff = !overText && !headerShows;
  const asks = (asked: string) => PERMISSION_DIALOG.question.test(asked)
    || (named !== null && PERMISSION_DIALOG.toolQuestion.test(asked))
    || (headerOff && PERMISSION_DIALOG.questionTools.some(({ words }) => words.test(asked)));
  const question = questionRowOf(dialog, asks);
  if (question === -1) return null;
  const cutBeforeAgent = header.title.endsWith(PERMISSION_DIALOG.cutMark);
  const agentUnread = header.agent === null && (cutBeforeAgent || PERMISSION_DIALOG.fromAgent.test(shownRows[0] ?? ''));
  const mcpTool = title === PERMISSION_DIALOG.toolUse ? mcpToolOf(shownRows[header.rows] ?? '') : undefined;
  const shown = PERMISSION_DIALOG.thisTool.exec(rows[question - 1] ?? '')?.[1];
  const thisTool = shown === undefined ? undefined : PERMISSION_DIALOG.toolUseTools.get(shown) ?? shown;
  return {
    dialog: 'permission',
    tool: named ?? mcpTool ?? thisTool ?? (headerOff ? headerOffTool(dialog, question, platform) : null),
    agent: headerShows ? header.agent : null,
    header_shown: headerShows && !agentUnread,
  };
}

/* The rows of the dialog that may block the agent (readScreenDialog), and
   where it sits: in the box's place (`boxless`), over a box that holds text
   (`over_text`, DIALOG_OVER_TEXT) or over a box that just emptied
   (`over_emptied_box`, DIALOG_OVER_EMPTIED_BOX). With no box, the dialog's
   rows are those under the screen's lowest rule row, or every row. Over a
   box, they are the rows over it under their lowest rule row, or every row
   over it when a dialog taller than the screen took its rule off the top. */
interface AgentDialog {
  readonly dialog: DialogRows;
  readonly place: 'boxless' | 'over_text' | 'over_emptied_box';
}

/* The dialog that may block the agent, or null when an input box shows
   with no dialog over it. */
function agentDialogOf(screen: ScreenSnapshot): AgentDialog | null {
  const area = readInputArea(screen);
  if (!area) return { dialog: rowsUnderLowestRule(screen.rows.map(plain), screen.cols), place: 'boxless' };
  const dialog = rowsUnderLowestRule(area.above, screen.cols);
  if (dialogOverText(area)) return { dialog, place: 'over_text' };
  const last = lastRowOverBox(area);
  return last !== undefined && DIALOG_OVER_EMPTIED_BOX.test(last) ? { dialog, place: 'over_emptied_box' } : null;
}

/* What readScreenDialog reads: the dialog as the agent-view poll posts it,
   always with whether its header shows (`header_shown`, false for
   `unreadable`). */
export interface ScreenDialog extends AgentViewScreen {
  readonly header_shown: boolean;
}

const UNREADABLE: ScreenDialog = { dialog: 'unreadable', tool: null, agent: null, header_shown: false };

/* What dialog blocks the agent on the screen, under the module header's
   rules, or null when none does. `platform` is where the agent runs,
   desktop main's own, which decides whether a header-off dialog's choices
   can name Bash (headerOffTool). Over a box, only a permission dialog
   reads. Over a box that just emptied, a dialog whose rule went off the
   top took every row over the box, so the header-off rules apply there as
   they do with no box; over a box that holds text they never do. */
export function readScreenDialog(screen: ScreenSnapshot, platform: NodeJS.Platform = process.platform): ScreenDialog | null {
  const found = agentDialogOf(screen);
  if (!found) return null;
  const { dialog, place } = found;
  if (place !== 'boxless') return readPermissionDialog(dialog, place === 'over_text', platform);
  if (showsHooklessDialog(dialog.rows)) return null;
  const permission = readPermissionDialog(dialog, false, platform);
  if (permission) return permission;
  if (dialog.rows.some((row) => NOT_AGENT_DIALOGS.some((marker) => marker.test(row)))) return null;
  const title = dialog.rows.find((row) => row !== '');
  if (dialog.ruled && title !== undefined && PANEL_TITLES.some((marker) => marker.test(title))) return null;
  if (showsMcpPanelView(dialog)) return null;
  return dialog.rows.some((row) => DIALOG_MARKERS.some((marker) => marker.test(row))) ? UNREADABLE : null;
}

/* Whether the screen shows a view Claude Code draws over the whole screen,
   which hides any dialog that blocks the agent (TRANSCRIPT_VIEW): the rows
   of text under the lowest rule row are the view's banner and nothing
   else, on one row or wrapped onto more. A dialog drawn under the banner
   adds rows of its own there, one of them a row that marks a dialog
   (DIALOG_MARKERS), or a rule of its own under it, so the banner never
   hides a dialog that shows. */
export function coveringViewShows(screen: ScreenSnapshot): boolean {
  const { rows, ruled } = rowsUnderLowestRule(screen.rows.map(plain), screen.cols);
  const shown = rows.filter((row) => row !== '');
  if (!ruled || !TRANSCRIPT_VIEW.first.test(shown[0] ?? '')) return false;
  if (shown.some((row) => DIALOG_MARKERS.some((marker) => marker.test(row)))) return false;
  return TRANSCRIPT_VIEW.banner.test(shown.map((row) => row.replace(TRANSCRIPT_VIEW.mode, '').trim()).join(' '));
}

/* What tells one dialog from another across its redraws, for agent-list.ts's
   post of an `unreadable` reading under a row that doesn't wait: the
   dialog's first row of text, its header or title (`title`), and its
   question, the row of text right over its first numbered choice or its
   selection cursor, or null when no such row shows. A tall dialog's first
   row changes as its rows move, so either row matching counts
   (sameDialogShape). */
export interface DialogShape {
  readonly title: string;
  readonly question: string | null;
}

/* A row that holds a numbered choice or the selection cursor. */
const CHOICE_ROW = /^\s*(?:❯|\d+\.\s)/u;

/* The shape of the dialog that may block the agent on the screen
   (agentDialogOf), or null when the screen shows no such dialog's rows. */
export function readDialogShape(screen: ScreenSnapshot): DialogShape | null {
  const rows = agentDialogOf(screen)?.dialog.rows.filter((row) => row !== '') ?? [];
  if (rows.length === 0) return null;
  const choice = rows.findIndex((row) => CHOICE_ROW.test(row));
  return { title: rows[0], question: choice > 0 ? rows[choice - 1] : null };
}

/* Whether two readings show the same dialog: the same title, or the same
   question. */
export function sameDialogShape(posted: DialogShape, now: DialogShape): boolean {
  return posted.title === now.title || (posted.question !== null && posted.question === now.question);
}

/* Whether the screen shows Claude Code's rewind list, which Esc Esc opens on
   an empty input. It takes the box's place as a dialog does, but asks for no
   permission or trust. */
export function rewindListShows(screen: ScreenSnapshot): boolean {
  if (readInputArea(screen)) return false;
  return REWIND_LIST.test(dialogRows(screen, null).find((row) => row !== '') ?? '');
}

/* The tool calls on the screen whose permission check may still open a
   dialog, the lowest first, each as the row over its waiting row under the
   module header's rules: that row without the glyph and the blanks around
   it, or '' when no row shows over it. */
export function waitingCalls(screen: ScreenSnapshot | null): readonly string[] {
  const area = screen ? readInputArea(screen) : null;
  const rows = (area?.above ?? []).filter((row) => row !== '');
  const waits = (row: string) => WAITING_TOOL_ROW.test(row) || PRE_TOOL_HOOKS_ROW.test(row);
  const calls: string[] = [];
  for (let y = rows.length - 1; y >= Math.max(0, rows.length - RUNNING_ROW_REACH); y -= 1) {
    if (!waits(rows[y])) continue;
    let over = y - 1;
    while (over >= 0 && waits(rows[over])) over -= 1;
    calls.push(over < 0 ? '' : rows[over].replace(TOOL_GLYPH, '').trim());
  }
  return calls;
}

/* Whether the screen shows a tool call whose permission check may still
   open a dialog, under the module header's rules. */
export function toolMayAsk(screen: ScreenSnapshot | null): boolean {
  return waitingCalls(screen).length > 0;
}

/* The transcript's rows: those over the input box, or with no box those over
   the screen's lowest rule row. */
function transcriptRows(screen: ScreenSnapshot, area: InputArea | null): readonly string[] {
  if (area) return area.above;
  const texts = screen.rows.map(plain);
  for (let y = texts.length - 1; y >= 0; y -= 1) {
    if (isRule(texts[y], screen.cols)) return texts.slice(0, y);
  }
  return [];
}

/* What the screen says for Cowork's typing, under the module header's rules.
   A vim launch, and one whose editor mode is unknown, must show insert mode. */
export function readScreenVerdict(screen: ScreenSnapshot | null, editorMode: EditorMode): ScreenVerdict {
  if (!screen) return { kind: 'blocked', blocker: 'unrecognized' };
  const area = readInputArea(screen);
  if (showsHooklessDialog(dialogRows(screen, area))) return { kind: 'blocked', blocker: 'dialog' };
  if (!area) return { kind: 'blocked', blocker: 'unrecognized' };
  return verdictOf(area, screen.cols, editorMode);
}

function verdictOf(area: InputArea, cols: number, editorMode: EditorMode): ScreenVerdict {
  if (AGENTS_VIEW.box.test(area.drawn) || area.above.some((row) => AGENTS_VIEW.above.some((marker) => marker.test(row)))
    || area.below.some((row) => AGENTS_VIEW.below.some((marker) => marker.test(row)))) {
    return { kind: 'blocked', blocker: 'menu' };
  }
  if (area.glyph !== null && area.glyph !== PROMPT_GLYPH) return { kind: 'blocked', blocker: 'mode' };
  if (dialogOverText(area)) return { kind: 'blocked', blocker: 'dialog' };
  if (area.below.some((row) => isRule(row, cols))) return { kind: 'blocked', blocker: 'dialog' };
  if (area.below.some((row) => DIALOG_MARKERS.some((marker) => marker.test(row)))) return { kind: 'blocked', blocker: 'dialog' };
  if (area.below.some((row) => HISTORY_SEARCH.test(row))) return { kind: 'blocked', blocker: 'menu' };
  if (focusedTeammateList(area.below)) return { kind: 'blocked', blocker: 'menu' };
  if (footerRows(area.below).length > FOOTER_ROWS_MAX) return { kind: 'blocked', blocker: 'menu' };
  if (promptHooksRowOver(area.above)) return { kind: 'blocked', blocker: 'prompt_hooks' };
  if (area.below.some((row) => ESC_HINT.test(row))) return { kind: 'blocked', blocker: 'esc_hint' };
  if (area.below.some((row) => INTERRUPTING_ENTER.test(row))) return { kind: 'blocked', blocker: 'interrupting_enter' };
  if (editorMode !== 'normal' && !area.below.some((row) => row.includes(VIM_INSERT))) return { kind: 'blocked', blocker: 'insert_unseen' };
  if (showsUnknownPlaceholder(area.text)) return { kind: 'blocked', blocker: 'unrecognized' };
  if (area.text === '') return area.glyph === null ? { kind: 'blocked', blocker: 'unrecognized' } : { kind: 'clear' };
  return { kind: 'text', glyphShown: area.glyph !== null };
}

/* Whether the entry whose first row is `y` goes on as a reply does, on rows
   indented two blanks. A status row wraps onto rows indented one blank or
   none, and the rows Claude Code draws under it start with ⎿. */
function goesOnAsReply(rows: readonly string[], y: number): boolean {
  const next = rows.slice(y + 1).find((row) => row !== '') ?? '';
  return INDENT.test(next) && !next.trimStart().startsWith('⎿');
}

/* Whether row `y` is Claude Code's running-turn status row. */
function runningRowAt(rows: readonly string[], y: number): boolean {
  if (RUNNING_ROW.test(rows[y])) return true;
  return STILL_RUNNING_ROW.test(rows[y]) && !goesOnAsReply(rows, y) && !rows.slice(y + 1).some((row) => RUNNING_ROW.test(row)
    || FINISHED_ROW.test(row) || INTERRUPTED_ROW.test(row) || row.startsWith(PROMPT_GLYPH) || BULLETS.some((bullet) => row.startsWith(bullet)));
}

/* Claude Code's running-turn status row among the rows over the box, from
   the box up to the transcript's latest entry, or null when none shows. */
function runningRowOf(above: readonly string[]): string | null {
  for (let y = above.length - 1, seen = 0; y >= 0 && seen < RUNNING_ROW_REACH; y -= 1) {
    const row = above[y];
    if (row === '') continue;
    seen += 1;
    if (runningRowAt(above, y)) return row;
    if (row.startsWith(PROMPT_GLYPH) || BULLETS.some((bullet) => row.startsWith(bullet))) return null;
  }
  return null;
}

/* Whether the status row over the box says Claude Code runs a prompt's
   UserPromptSubmit hooks (PROMPT_HOOKS_ROW). */
export function promptHooksRowOver(above: readonly string[]): boolean {
  return PROMPT_HOOKS_ROW.test(runningRowOf(above) ?? '');
}

/* Claude Code's recap of the session, which it can draw after a finished
   turn's row, as "※ recap: Goal: …", its words wrapping onto rows indented
   two blanks under it and ending "(turn off recaps in /config)". Where the
   first word wraps too, the row ends at the colon. */
const RECAP_ROW = /^※ recap:(?: |$)/u;

/* The last row of text over the box, past a recap block that sits under
   it: the recap's row and the indented rows its words wrap onto, so a
   finished turn under a recap still shows its row here. */
function lastRowOver(above: readonly string[]): string | null {
  let last = -1;
  for (let y = above.length - 1; y >= 0; y -= 1) {
    if (above[y] === '') continue;
    if (RECAP_ROW.test(above[y])) return lastRowOver(above.slice(0, y));
    if (last === -1) last = y;
    if (!above[y].startsWith('  ')) break;
  }
  return last === -1 ? null : above[last];
}

/* What the screen says of the writer's turn, under the module header's rules:
   only a positive sign reads `working` or `idle`. */
export function readScreenTurn(screen: ScreenSnapshot | null, editorMode: EditorMode): TrayScreenTurn | null {
  const area = screen ? readInputArea(screen) : null;
  if (!area || !screen) return null;
  const idleHint = area.below.some((row) => IDLE_FOOTER.test(row));
  const running = runningRowOf(area.above);
  if (area.below.some((row) => RUNNING_FOOTER.test(row))) return 'working';
  if (running !== null) return idleHint && BARE_STILL_ROW.test(running) ? null : 'working';
  /* A box taller than the screen hides the rows over it. */
  if (area.glyph === null) return null;
  if (FINISHED_ROW.test(lastRowOver(area.above) ?? '')) return 'idle';
  return idleHint && editorMode === 'normal' && verdictOf(area, screen.cols, editorMode).kind === 'clear' ? 'idle' : null;
}

/* What a key's screen showed of a send's message (readTakeBackScreen).
   `queued`: Claude Code still queues an entry of the message. `after`: what
   shows after the message's latest entry that isn't queued: `nothing`,
   `output`, or null when no such entry shows or a row after it is of no
   known kind. With no message given, `after` reads the latest prompt
   whoever's it is, and `queued` says whether any entry queues. */
export interface TakeBackScreen {
  readonly queued: boolean;
  readonly after: 'nothing' | 'output' | null;
}

/* Cowork's message as the screen check finds it, from the parts it typed
   (screenMessage). Claude Code draws a prompt entry with markdown, so a
   fence's backticks or a link's brackets may not show, and it wraps and
   indents rows; each line is therefore compared by its skeleton
   (skeletonOf), its letters and digits alone. */
export interface ScreenMessage {
  /* The skeletons of the message's first line, which holds the send id, and
     of its last line, which ends its prompt entry. */
  readonly first: string;
  readonly last: string;
  /* The message's own text an input box that holds it shows: its first
     line, its last line, and each typed line of MARK_MIN_CHARS or more, such
     as a passage line, a note's file line or its words, each as many times
     as the message holds it. A pasted part's placeholder is never one, since
     the user's own paste of the same line count shows the same. Only the
     first line, or the last line with one more mark, says a box holds the
     message (showsMessage); the others tell apart the messages of several
     sends one box could hold. */
  readonly marks: readonly string[];
}

/* A part of the message as Cowork types it (terminal-typing.ts). */
export interface ScreenMessagePart {
  readonly kind: 'typed' | 'pasted';
  readonly text: string;
}

const UNKNOWN_TAKE_BACK: TakeBackScreen = { queued: false, after: null };
/* A transcript prompt's first row. */
const PROMPT_ROW = /^❯[ \u00a0]/u;
/* The row Claude Code draws under the prompts it still queues: one row, under
   the last of them. */
const QUEUED_ROW = /^\s+⎿\s+Queued\b/u;
/* The row that ends a long queued prompt Claude Code shows cut short. */
const CUT_SHORT_ROW = /^\s+… \+\d+ lines?$/u;
/* The dim placeholder an empty box shows while Claude Code queues a prompt,
   which it can draw before the "Queued" row. */
const QUEUED_HINT = /\bPress up to edit queued messages\b/u;
/* Rows that show nothing of the turn: a tip under the spinner. */
const TIP_ROW = /^\s+⎿\s+Tip:/u;
/* Rows that show the turn showed something: a ⏺ entry, a ⎿ row under one,
   and the "Interrupted" row a stop leaves. */
const OUTPUT_ROW = /^(?:[⏺●]|\s+⎿\s)|Interrupted · /u;
/* The fewest letters and digits a typed line of the message needs to mark an
   input box that holds the message. */
const MARK_MIN_CHARS = 16;
/* Claude Code's placeholder for a pasted part in the input box, with the line
   breaks the part holds. */
const PASTED_PLACEHOLDER = /\[Pasted text #\d+(?: \+(\d+) lines)?\]/gu;
/* Claude Code's placeholder for a pasted path to an image file, which it
   attaches to the prompt in place of the path's text. */
const IMAGE_PLACEHOLDER = /\[Image #\d+\]/gu;
/* A pasted part that names one image file, as a Chat send's image path
   (terminal-typing's withImagePathsPasted), which the box can show as
   IMAGE_PLACEHOLDER. */
const IMAGE_PATH_PASTE = /^'[^'\n]*(?:'\\''[^'\n]*)*\.(?:png|jpe?g|gif|webp)'$/iu;
/* Either placeholder, the paste's in its first form with its line count. */
const BOX_PLACEHOLDER = new RegExp(`${PASTED_PLACEHOLDER.source}|${IMAGE_PLACEHOLDER.source}`, 'gu');
/* A bracketed token on one row of the box that starts as the paste
   placeholder does, and the placeholder's whole token. */
const PASTED_TOKEN = /\[Pasted\b[^\]\n]*\]/gu;
const PASTED_PLACEHOLDER_TOKEN = new RegExp(`^${PASTED_PLACEHOLDER.source}$`, 'u');
/* The top rule's label while Up or Ctrl+P shows a prompt from history. */
const HISTORY_LABEL = /^History\b/u;

/* Whether the input shows a paste placeholder of a form Claude Code 2.1.337
   doesn't draw. */
function showsUnknownPlaceholder(text: string): boolean {
  return [...text.matchAll(PASTED_TOKEN)].some((token) => !PASTED_PLACEHOLDER_TOKEN.test(token[0]));
}

/* Cowork's message as the screen shows it, from the parts as Cowork types
   them: typed words as their keys and pasted text as the paste's inside.
   Null for a message whose first or last line holds no letter or digit,
   which the screen can't find. */
export function screenMessage(parts: readonly ScreenMessagePart[]): ScreenMessage | null {
  const lines = parts.map((part) => part.text).join('').split('\n');
  const first = skeletonOf(lines[0]);
  const last = skeletonOf(lines.at(-1) ?? '');
  if (first === '' || last === '') return null;
  const typedLines = parts.filter((part) => part.kind === 'typed').flatMap((part) => part.text.split('\n')).map(skeletonOf)
    .filter((line) => line.length >= MARK_MIN_CHARS);
  /* The first and last lines are typed lines too, as a tray message types
     them: each counts once. */
  for (const line of first === last ? [first] : [first, last]) {
    const typed = typedLines.indexOf(line);
    if (typed !== -1) typedLines.splice(typed, 1);
  }
  return { first, last, marks: [...(first === last ? [first] : [first, last]), ...typedLines] };
}

/* What the input box shows of Cowork's message (readBoxMessage): `held`
   when its text shows the message (showsMessage), `held_tall` when a box
   whose top rule, and any "History" label on it, is out of sight shows it,
   `not_held` otherwise, and `unknown` when the screen shows no input box. A
   prompt that Up or Ctrl+P shows from history (the top rule's "History"
   label) and Ctrl+R's search hold nothing, since neither took the message
   back. A match the search accepted with Tab or Esc shows neither the label
   nor the search's footer, so one screen reads it as the message; the
   restore watch (restore-watch.ts) tells it by the user's keys. */
export type BoxMessage = 'held' | 'held_tall' | 'not_held' | 'unknown';

/* What the input box shows, read once per screen for finding any number of
   Cowork's messages in it (boxHolds): the skeleton of its text with dim
   cells left out (InputArea.text), whether the box's top rule is out of
   sight (a box taller than the screen), whether it shows a prompt Up,
   Ctrl+P or Ctrl+R recalled from history (the top rule's "History" label,
   or Ctrl+R's search under the box; a match the search accepted with Tab or
   Esc shows neither, and the restore watch's keys say it is recalled), the
   prompt entries over the box that Claude Code ended with its "Operation
   stopped by hook" row (stoppedEntries), the box's rows from its top rule
   to its bottom rule as plain text, which say whether a chunk changed any
   of its cells, and whether the status row over it says Claude Code runs a
   prompt's UserPromptSubmit hooks (PROMPT_HOOKS_ROW). */
export interface BoxFrame {
  readonly skeleton: string;
  readonly tall: boolean;
  readonly recalled: boolean;
  readonly stopped: readonly StoppedEntry[];
  readonly rows: string;
  readonly hooksRunning: boolean;
}

/* A prompt entry over the box that Claude Code ended with its "Operation
   stopped by hook" row: the skeleton of its prompt row after the glyph, or
   null when that row scrolled off the top, and the skeleton of the whole
   entry. */
export interface StoppedEntry {
  readonly head: string | null;
  readonly skeleton: string;
}

/* The row Claude Code 2.1.337 draws, at the first column under a prompt's
   entry, when a UserPromptSubmit hook answered `{"continue": false}`: "∷
   Operation stopped by hook", then the hook's stopReason after a colon when
   it gave one. */
const STOPPED_ROW = /^\S Operation stopped by hook\b/u;
const NO_STOPPED_ENTRIES: readonly StoppedEntry[] = [];

/* The prompt entries over the box that a "stopped by hook" row ends, from
   the transcript's rows (InputArea.above). Each entry runs up from the row
   over the stop row, past blank rows and indented rows, to its prompt row,
   or to the screen's top when that scrolled off. */
export function stoppedEntries(above: readonly string[]): readonly StoppedEntry[] {
  let entries: StoppedEntry[] | null = null;
  for (let stop = 0; stop < above.length; stop += 1) {
    if (!STOPPED_ROW.test(above[stop])) continue;
    let y = stop - 1;
    while (y >= 0 && above[y] === '') y -= 1;
    const rows: string[] = [];
    let head: string | null = null;
    for (; y >= 0; y -= 1) {
      if (PROMPT_ROW.test(above[y])) {
        head = skeletonOf(above[y].slice(2));
        rows.unshift(above[y].slice(2));
        break;
      }
      if (!continuesEntry(above[y])) break;
      rows.unshift(above[y]);
    }
    /* An entry cut by a row of another kind is no prompt's. */
    if (head === null && y >= 0) continue;
    (entries ??= []).push({ head, skeleton: skeletonOf(rows.join('')) });
  }
  return entries ?? NO_STOPPED_ENTRIES;
}

/* Whether a stopped entry is the message's: it ends with the message's last
   line, and its prompt row, when it shows, starts its first line. */
export function stoppedEntryIs(entry: StoppedEntry, message: ScreenMessage): boolean {
  if (!entry.skeleton.endsWith(message.last)) return false;
  return entry.head === null || (entry.head !== '' && (message.first.startsWith(entry.head) || entry.head.startsWith(message.first)));
}

/* Whether a prompt over the box or the box's dim placeholder says Claude
   Code queues a prompt, which a history key takes back into the box. */
function queueShows(texts: readonly string[], box: InputBoxRows): boolean {
  if (texts.slice(box.first, box.bottom).some((row) => QUEUED_HINT.test(row))) return true;
  return texts.slice(0, Math.max(0, box.first - 1)).some((row) => QUEUED_ROW.test(row));
}

/* Whether a history key (Up, Down, Ctrl+P or Ctrl+N) recalls a prompt from
   history rather than taking a queued message back into the box: the box
   shows its glyph and holds nothing, and Claude Code queues nothing
   (queueShows). */
export function historyKeyRecalls(texts: readonly string[], cols: number, boxText: (box: InputBoxRows) => string): boolean {
  const box = findInputBox(texts, cols);
  if (!box || box.glyph === null || boxText(box) !== '') return false;
  return !queueShows(texts, box);
}

/* Whether a history key takes a queued message back into the box, whatever
   the box holds: the screen shows Claude Code queues one (queueShows). */
export function historyKeyTakesQueued(texts: readonly string[], cols: number): boolean {
  const box = findInputBox(texts, cols);
  return box !== null && queueShows(texts, box);
}

/* The box's frame from the screen's rows as `plain` gives each, and
   `boxText`, which gives the box's text with dim cells left out as
   InputArea.text does, or null when the screen shows no input box. The pty
   host's restore watch (restore-watch.ts) reads its live mirror through
   this, and readBoxMessage a snapshot. */
export function boxFrameOf(texts: readonly string[], cols: number, boxText: (box: InputBoxRows) => string): BoxFrame | null {
  const box = findInputBox(texts, cols);
  if (!box) return null;
  const label = box.glyph === null ? null : ruleLabel(texts[box.first - 1]);
  const above = rowsOverBox(texts, box);
  return {
    skeleton: skeletonOf(boxText(box)),
    tall: box.glyph === null,
    recalled: (label !== null && HISTORY_LABEL.test(label)) || texts.slice(box.bottom + 1).some((row) => HISTORY_SEARCH.test(row)),
    stopped: stoppedEntries(above),
    rows: boxRowsOf(texts, box),
    hooksRunning: promptHooksRowOver(above),
  };
}

/* The rows over a box's top rule. */
export function rowsOverBox(texts: readonly string[], box: InputBoxRows): readonly string[] {
  return texts.slice(0, Math.max(0, box.first - 1));
}

/* A box's rows from its top rule to its bottom rule (BoxFrame.rows). */
export function boxRowsOf(texts: readonly string[], box: InputBoxRows): string {
  return texts.slice(Math.max(0, box.first - 1), box.bottom + 1).join('\n');
}

/* How many times `mark` shows in `skeleton`, not overlapping. */
export function showings(skeleton: string, mark: string): number {
  let count = 0;
  for (let at = skeleton.indexOf(mark); at !== -1; at = skeleton.indexOf(mark, at + mark.length)) count += 1;
  return count;
}

/* Whether a box shows Cowork's message, from how many times its text shows
   each of the message's marks (`shown`): its first line, which holds the
   send id, or, for a box whose top is out of sight (BoxFrame.tall), its
   last line together with one more of its marks. A passage line, a note's
   words or its file line, or the last line alone never do, since the
   user's own prompt can hold any of them. */
export function showsMessage(message: ScreenMessage, tall: boolean, shown: (mark: string) => number): boolean {
  if (shown(message.first) > 0) return true;
  if (!tall || shown(message.last) === 0) return false;
  const lastAt = message.marks.indexOf(message.last);
  return message.marks.some((mark, index) => index !== lastAt && shown(mark) > (mark === message.last ? 1 : 0));
}

/* What the box's frame shows of Cowork's message, as readBoxMessage says. */
export function boxHolds(frame: BoxFrame | null, message: ScreenMessage): BoxMessage {
  if (!frame) return 'unknown';
  if (frame.recalled || !showsMessage(message, frame.tall, (mark) => showings(frame.skeleton, mark))) return 'not_held';
  return frame.tall ? 'held_tall' : 'held';
}

/* The input box's text in a snapshot, with dim cells left out, as
   InputArea.text gives it. */
function snapshotBoxText(screen: ScreenSnapshot, box: InputBoxRows): string {
  return boxTextOf(screen.rows.slice(box.first, box.bottom));
}

/* A snapshot's input box as the restore watch reads the live mirror's
   (restore-watch.ts's liveBoxReader). */
export function snapshotBoxFrame(screen: ScreenSnapshot): BoxFrame | null {
  return boxFrameOf(screen.rows.map(plain), screen.cols, (box) => snapshotBoxText(screen, box));
}

/* Whether a history key on a snapshot's box recalls from history, as the
   restore watch reads the live mirror's (restore-watch.ts's
   liveRecallReader). */
export function snapshotHistoryKeyRecalls(screen: ScreenSnapshot): boolean {
  return historyKeyRecalls(screen.rows.map(plain), screen.cols, (box) => snapshotBoxText(screen, box));
}

/* Whether a history key on a snapshot takes a queued message back into the
   box, as the restore watch reads the live mirror's (restore-watch.ts's
   liveQueuedReader). */
export function snapshotHistoryKeyTakesQueued(screen: ScreenSnapshot): boolean {
  return historyKeyTakesQueued(screen.rows.map(plain), screen.cols);
}

export function readBoxMessage(screen: ScreenSnapshot | null, message: ScreenMessage): BoxMessage {
  return boxHolds(screen && snapshotBoxFrame(screen), message);
}

/* A prompt entry over the box: its prompt row (null when that row scrolled
   off the top), its last row, and whether Claude Code still queues it. */
interface PromptEntry {
  readonly row: number | null;
  readonly end: number;
  readonly queued: boolean;
}

/* A row that may be part of the entry over it: blank, or indented. */
function continuesEntry(row: string): boolean {
  return row === '' || INDENT.test(row);
}

/* Whether the prompts from row `from` down end in Claude Code's "Queued" row,
   before a row that is neither a prompt row nor part of an entry. */
function queuedFrom(above: readonly string[], from: number): boolean {
  for (let y = from; y < above.length; y += 1) {
    if (QUEUED_ROW.test(above[y])) return true;
    if (!continuesEntry(above[y]) && !PROMPT_ROW.test(above[y])) return false;
  }
  return false;
}

/* The prompt entries over the box, each ending at the first blank row after
   its prompt row, for a read that doesn't know the message. */
function promptEntries(above: readonly string[]): PromptEntry[] {
  const entries: PromptEntry[] = [];
  for (let y = 0; y < above.length; y += 1) {
    if (!PROMPT_ROW.test(above[y])) continue;
    let end = y;
    while (end + 1 < above.length && above[end + 1] !== '' && !PROMPT_ROW.test(above[end + 1])) end += 1;
    entries.push({ row: y, end, queued: above.slice(y + 1, end + 1).some((row) => QUEUED_ROW.test(row)) });
  }
  return entries;
}

/* The entries of Cowork's message over the box, by its known text. An entry
   starts at a prompt row that starts with the message's first line, or at
   the screen's top when the rows there are part of an entry whose prompt row
   scrolled off. It ends at the last of the rows that may be part of it where
   its letters and digits so far end with the message's last line. So neither
   a blank row in the message nor a row in it that looks like Claude Code's
   own ends the entry early. Claude Code shows a long queued prompt cut short
   at a "… +17 lines" row over its "Queued" row, so such a row followed by
   the queue's "Queued" row ends a queued entry too. */
function messageEntries(above: readonly string[], message: ScreenMessage): PromptEntry[] {
  const entries: PromptEntry[] = [];
  for (let start = 0; start < above.length; start += 1) {
    const prompt = PROMPT_ROW.test(above[start]);
    if (prompt) {
      const head = skeletonOf(above[start].slice(2));
      if (head === '' || !(message.first.startsWith(head) || head.startsWith(message.first))) continue;
    } else if (start !== 0 || !continuesEntry(above[0])) {
      continue;
    }
    let shownSoFar = '';
    let end: number | null = null;
    for (let y = start; y < above.length && (y === start || continuesEntry(above[y])); y += 1) {
      if (y > start && CUT_SHORT_ROW.test(above[y]) && queuedFrom(above, y + 1)) {
        end = y;
        break;
      }
      shownSoFar += skeletonOf(y === start && prompt ? above[y].slice(2) : above[y]);
      if (shownSoFar.endsWith(message.last)) end = y;
    }
    if (end !== null) entries.push({ row: prompt ? start : null, end, queued: queuedFrom(above, end + 1) });
  }
  return entries;
}

/* What the rows after a prompt's entry show of its turn. */
function shownAfter(rows: readonly string[]): 'nothing' | 'output' | null {
  let known = true;
  for (const [y, row] of rows.entries()) {
    if (row === '' || runningRowAt(rows, y) || TIP_ROW.test(row) || (INDENT.test(row) && !OUTPUT_ROW.test(row))) continue;
    const halfDrawn = HALF_DRAWN_STILL_ROW.test(row) && !goesOnAsReply(rows, y);
    if (!halfDrawn && (OUTPUT_ROW.test(row) || FINISHED_ROW.test(row))) return 'output';
    known = false;
  }
  return known ? 'nothing' : null;
}

/* What the rows after Cowork's entry, which ends at row `end`, show of its
   turn. The prompts Claude Code still queues under it belong to the queue,
   not the turn. Any other prompt after it means its turn is over. */
function shownAfterEntry(above: readonly string[], end: number): 'nothing' | 'output' | null {
  const after: string[] = [];
  for (let y = end + 1; y < above.length; y += 1) {
    if (!PROMPT_ROW.test(above[y])) {
      after.push(above[y]);
      continue;
    }
    if (!queuedFrom(above, y)) return 'output';
    while (y + 1 < above.length && !QUEUED_ROW.test(above[y])) y += 1;
  }
  return shownAfter(after);
}

/* What the screen at a key showed of Cowork's message, under the module
   header's rules. With no message, it reads the latest prompt whoever's it
   is, each entry ending at its first blank row. */
export function readTakeBackScreen(screen: ScreenSnapshot | null, message: ScreenMessage | null): TakeBackScreen {
  const area = screen ? readInputArea(screen) : null;
  if (!area || area.glyph === null) return UNKNOWN_TAKE_BACK;
  if (message) {
    const entries = messageEntries(area.above, message);
    const latest = entries.filter((entry) => !entry.queued).at(-1);
    return { queued: entries.some((entry) => entry.queued), after: latest ? shownAfterEntry(area.above, latest.end) : null };
  }
  const entries = promptEntries(area.above);
  const queued = entries.some((entry) => entry.queued);
  const latest = entries.filter((entry) => !entry.queued).at(-1);
  /* With no prompt row left on the screen, every row shown came after the
     latest prompt, so an output row says its turn showed something. */
  if (!latest) return { queued, after: entries.length === 0 && shownAfter(area.above) === 'output' ? 'output' : null };
  /* A queued entry after the prompt belongs to the queue, not the turn. */
  const inQueue = (y: number) => entries.some((entry) => entry.queued && entry.row !== null && y >= entry.row && y <= entry.end);
  const after: string[] = [];
  for (let y = latest.end + 1; y < area.above.length; y += 1) {
    if (!inQueue(y)) after.push(area.above[y]);
  }
  return { queued, after: shownAfter(after) };
}

/* Whether Cowork's message waits in a choice dialog Claude Code drew with no
   hook after Cowork's Enter, as the effort nudge's "Sends when this
   closes:" or the use case chooser: the dialog shows on its rows and the
   transcript shows no entry of the message, so no prompt took it yet. */
export function dialogHoldsSend(screen: ScreenSnapshot | null, message: ScreenMessage): boolean {
  if (!screen) return false;
  const area = readInputArea(screen);
  return showsHooklessDialog(dialogRows(screen, area)) && messageEntries(transcriptRows(screen, area), message).length === 0;
}

/* What the input box holds against the parts Cowork wrote of a message
   before its typing stopped (readBoxWords), for taking them back out of a
   box that held nothing before the typing: `empty`; `cowork` when the box
   shows its prompt glyph and holds only a start of what Cowork wrote, as
   Ctrl+U leaves it from the end, read character by character as
   readBoxWritten reads it, each pasted part as its placeholder or its text;
   or `other` for anything else, a box taller than the screen included. A
   prompt of the user's in front of Cowork's words, such as one Claude Code
   puts back after a stop, reads `other` even when it holds no letter or
   digit or only a paste's placeholder. */
export type BoxWords = 'empty' | 'cowork' | 'other';

export function readBoxWords(screen: ScreenSnapshot | null, written: readonly ScreenMessagePart[]): BoxWords {
  const area = screen ? readInputArea(screen) : null;
  if (!area || area.glyph !== PROMPT_GLYPH) return 'other';
  if (area.text === '') return 'empty';
  return codeMatchesFrom(boxCodeOf(area.text), shownParts(written), 0, 0) === null ? 'other' : 'cowork';
}

/* A text as the input box shows it, for matching the box against what Cowork
   wrote (readBoxWritten): every character but white space, in Unicode's
   composed form. The box shows typed and pasted text as written, only
   wrapped and indented, so unlike a prompt entry's skeleton (skeletonOf) it
   keeps marks and symbols, and a prompt of the user's with no letter or
   digit, such as "?!" or an emoji, still reads as words Cowork didn't
   write. */
function boxCharsOf(text: string): string {
  return text.normalize('NFC').replace(/\s/gu, '');
}

/* What the box shows as one string, for matching it against what Cowork
   wrote (readBoxWritten): each run of text as its characters
   (boxCharsOf), and each paste placeholder as a code no such run holds,
   with the paste's line breaks, which Claude Code 2.1.337 shows as "+N
   lines". */
function placeholderCode(breaks: number): string {
  return `\u0001${breaks}\u0002`;
}

/* An image placeholder's code, which no paste placeholder's code holds. */
const IMAGE_CODE = '\u0003';

function boxCodeOf(text: string): string {
  let code = '';
  let from = 0;
  for (const match of text.matchAll(BOX_PLACEHOLDER)) {
    const shown = match[0].startsWith('[Image') ? IMAGE_CODE : placeholderCode(Number(match[1] ?? 0));
    code += boxCharsOf(text.slice(from, match.index)) + shown;
    from = match.index + match[0].length;
  }
  return code + boxCharsOf(text.slice(from));
}

/* A written part as the box can show it: its text's characters
   (boxCharsOf), and for a pasted part its placeholder's code too, the image
   placeholder's for a pasted image path. */
interface ShownPart {
  readonly inline: string;
  readonly placeholder: string | null;
}

function shownParts(written: readonly ScreenMessagePart[]): ShownPart[] {
  return written.map((part) => ({
    inline: boxCharsOf(part.text),
    placeholder: part.kind !== 'pasted' ? null
      : IMAGE_PATH_PASTE.test(part.text) ? IMAGE_CODE : placeholderCode(part.text.split('\n').length - 1),
  }));
}

/* How `code` reads as the parts from `offset` into part `first` on, each
   pasted part as its placeholder or its text: `whole` when it reads as all
   of them to their end, `part` when it reads as a strict start of them, cut
   anywhere, and null when it reads as anything else. */
function codeMatchesFrom(code: string, parts: readonly ShownPart[], first: number, offset: number): Exclude<BoxWritten, 'other'> | null {
  let at = 0;
  let index = first;
  for (; index < parts.length && at < code.length; index += 1) {
    const part = parts[index];
    const skip = index === first ? offset : 0;
    if (part.placeholder !== null && skip === 0 && code.startsWith(part.placeholder, at)) {
      at += part.placeholder.length;
      continue;
    }
    const inline = part.inline.slice(skip);
    const length = Math.min(inline.length, code.length - at);
    if (code.slice(at, at + length) !== inline.slice(0, length)) return null;
    /* The code ends inside this part. */
    if (length < inline.length) return 'part';
    at += length;
  }
  if (at < code.length) return null;
  /* A part that shows nothing, such as the space before Enter, needs no
     drawing. */
  return parts.slice(index).every((part) => part.inline === '') ? 'whole' : 'part';
}

/* The box's text at the start of a send's typing, for readBoxWritten: the
   draft a Send anyway types after, or '' for an empty box. */
export function boxStartOf(screen: ScreenSnapshot | null): string {
  const area = screen ? readInputArea(screen) : null;
  return area && area.glyph !== null ? boxCodeOf(area.text) : '';
}

/* What the input box shows of the parts Cowork wrote so far, after the box's
   text at the start (boxStartOf), before Cowork's next write or Enter
   (readBoxWritten): `whole` when it shows every part, each pasted part as its
   placeholder or its text; `part` when it shows a strict start of them, as
   when Claude Code hasn't drawn the last write yet, in whole or in part; and
   `other` for anything else, a screen with no input box included. A box
   taller than the screen shows only its last rows, so what shows must read
   as a run of the parts from anywhere in them, and it is `whole` only when
   that run ends at their end. Words the parts don't hold, as the user's own
   prompt that Claude Code puts back in the box at the cursor after Cowork's
   words when a UserPromptSubmit hook of the user's blocks it, read
   `other`. */
export type BoxWritten = 'whole' | 'part' | 'other';

export function readBoxWritten(screen: ScreenSnapshot | null, start: string, written: readonly ScreenMessagePart[]): BoxWritten {
  const area = screen ? readInputArea(screen) : null;
  if (!area) return 'other';
  const code = boxCodeOf(area.text);
  const parts = shownParts(written);
  if (area.glyph !== null) {
    if (!code.startsWith(start)) return 'other';
    return codeMatchesFrom(code.slice(start.length), parts, 0, 0) ?? 'other';
  }
  if (code === '') return 'part';
  const all: ShownPart[] = start === '' ? parts : [{ inline: start, placeholder: null }, ...parts];
  let shown: BoxWritten = 'other';
  for (const [index, part] of all.entries()) {
    const reads: Array<BoxWritten | null> = [];
    if (part.placeholder !== null && code.startsWith(part.placeholder)) reads.push(codeMatchesFrom(code, all, index, 0));
    for (let offset = part.inline.indexOf(code[0]); offset !== -1; offset = part.inline.indexOf(code[0], offset + 1)) {
      reads.push(codeMatchesFrom(code, all, index, offset));
    }
    if (reads.includes('whole')) return 'whole';
    if (reads.includes('part')) shown = 'part';
  }
  return shown;
}

/* How long the check before Enter reads the screen again while the box doesn't
   show the typed words yet, and how often. */
export const TYPED_BOX_WAIT_MS = 1_000;
export const TYPED_BOX_POLL_MS = 100;

/* One screen read: the tab's screen, or null when none was read, and what it says for typing. */
export interface TypedBoxRead { readonly screen: ScreenSnapshot | null; readonly verdict: ScreenVerdict }

/* What the screen answers a typed message's step (terminal-typing's
   screenAllows), with the read that decided it. A write needs a screen that
   nothing blocks and a box that holds only `start` and the words written so
   far; Enter needs a box that holds them all, and holds while a tool may
   still ask. Before Enter, a box that still draws the words is read again
   every TYPED_BOX_POLL_MS until TYPED_BOX_WAIT_MS passes. */
export async function checkTypedBox(
  read: () => Promise<TypedBoxRead>, step: TypingStep, start: string, written: readonly ScreenMessagePart[],
  clock: TypingClock,
): Promise<{ answer: ScreenAnswer; verdict: ScreenVerdict; box: BoxWritten; shows: boolean }> {
  const whole = step !== 'write';
  const until = clock.now() + TYPED_BOX_WAIT_MS;
  let current = await read();
  let box = readBoxWritten(current.screen, start, written);
  while (whole && (current.verdict.kind === 'clear' || (current.verdict.kind === 'text' && box === 'part')) && clock.now() < until) {
    await clock.sleep(TYPED_BOX_POLL_MS);
    current = await read();
    box = readBoxWritten(current.screen, start, written);
  }
  const shows = whole ? current.verdict.kind === 'text' : current.verdict.kind !== 'blocked';
  const holds = shows && (whole ? box === 'whole' : box !== 'other');
  const answer: ScreenAnswer = !holds ? false : step === 'enter' && toolMayAsk(current.screen) ? 'hold' : true;
  return { answer, verdict: current.verdict, box, shows };
}

/* Whether the status row over the input box says Claude Code runs a
   prompt's UserPromptSubmit hooks (PROMPT_HOOKS_ROW). */
export function promptHooksShow(screen: ScreenSnapshot | null): boolean {
  const area = screen ? readInputArea(screen) : null;
  return area !== null && promptHooksRowOver(area.above);
}

/* The input box is empty and nothing blocks typing. */
export function screenClear(screen: ScreenSnapshot | null, editorMode: EditorMode): boolean {
  return readScreenVerdict(screen, editorMode).kind === 'clear';
}

/* The input box holds text, such as the words Cowork typed, and nothing
   blocks Enter. */
export function screenReadyForEnter(screen: ScreenSnapshot | null, editorMode: EditorMode): boolean {
  return readScreenVerdict(screen, editorMode).kind === 'text';
}

/* Nothing blocks typing, whether or not the input holds text, and the box's
   glyph row shows. */
export function screenTypable(screen: ScreenSnapshot | null, editorMode: EditorMode): boolean {
  const verdict = readScreenVerdict(screen, editorMode);
  return verdict.kind === 'clear' || (verdict.kind === 'text' && verdict.glyphShown);
}
