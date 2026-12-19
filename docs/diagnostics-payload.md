# Failure diagnostics payload

| | |
|---|---|
| **Status** | Current |
| **Last updated** | 2026-12-08 |
| **Applies to** | `cowork` renderer |
| **Scope** | What "Copy diagnostics" puts on the clipboard, and why the boundary sits where it does |

## Purpose

The generic turn-failure card says an unexpected error occurred and shows a
reference id. "Copy diagnostics" beside it puts everything a support reply
needs on the clipboard in one click, so reporting a failure does not start with
the user opening a log file by hand.

This note exists so the next person to extend the payload knows the boundary is
deliberate.

## What it contains

Assembled by `src/renderer/cowork/lib/diagnostics.js`:

- The version rows from `lib/versionRows.js` — App shell, the build ring when
  known, UI, Server, Agent. The same function feeds the Updates settings panel,
  so the two cannot report different versions.
- `Reference:` — the turn's server-side correlation id.
- `Error code:` — the failure's wire code.
- A note that the server was unreachable, when the backend rows are blank.
- `Recent server log:` — the sidecar tail from `server:get-diagnostics`,
  scrubbed and limited to the last `LOG_TAIL_LINES` lines. Omitted entirely
  when empty. Each start clears that tail, so after an automatic restart it
  holds only the new start's output. `server:get-diagnostics` also answers
  `lastCrash`, `{ at, exitCode, exitSignal, log }`: the exit and output of the
  last sidecar that exited unasked after it was healthy.
- `Last crash:` and `Last crash log:` — that `lastCrash`: its time, its exit
  code or signal, and its output, scrubbed and limited the same way. Omitted
  when no sidecar has crashed in this run.

## What it does not contain, on purpose

- **No traceback, exception text, or provider internals.** The server curates
  recognised failures and falls back to a generic message so internals never
  leak; the card keeps that rule. The gap this payload closes was that the
  generic branch gave the user no handle, not that it withheld detail.
- **Nothing beyond `server:get-diagnostics`.** The log is that IPC call's
  existing `recentLog`. Extending the payload means widening that surface,
  which is a separate decision with its own review.
- **No upload.** Clipboard only. Anything that transmits a user's log off the
  machine needs its own consent question.

## The scrub

`scrubLog()` redacts secret-shaped values — DSN credentials, `Authorization`
headers, recognisable provider key formats, and `key=value` pairs whose name
says the value is a secret — before the text is shown or copied. Quoted values
are covered in both quote styles, since the sidecar is Python.

The name list is a suffix match with a prefix allowed, because `_` is a word
character and every real credential name arrives prefixed
(`GITHUB_CLIENT_SECRET`, `AWS_SECRET_ACCESS_KEY`). A bare `key` is deliberately
**not** on the list: a SQLModel and Alembic sidecar logs `idempotency_key`,
`primary_key`, `sort_key` and `foreign_key` constantly, and blanking those
takes the explanation out of the log without removing a secret. Names ending
in `_key` are covered through an explicit prefix set instead.

It runs at every renderer consumer of the tail, not just the clipboard: the
backend settings panel and the offline help modal render the same text. If you
add a third consumer, call `scrubLog` there too.

**It is not a boundary around the log itself.** The sidecar's output is written
unredacted to `cowork-server.log` (see `main/server-process.ts`), which Help >
Reveal Logs opens, and it crosses IPC raw before any scrub happens. The scrub
covers what this app displays or copies, and nothing further upstream.

So it is a safety net over a surface we do not fully control, not a licence to
log secrets in the first place. Server-side logging rules still apply, and the
right fix for a leaked value is to stop logging it.
