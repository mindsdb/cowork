# Client and web diagnostics

Browser diagnostics default to WARNING and emit stable JSON events through the
native console. Arbitrary caller values, tokens, HTTP payloads and error messages
are omitted; safe error types, stack coordinates and explicit metadata remain.
For a temporary investigation run `localStorage.setItem('diagnostic_log_level',
'DEBUG')` in that browser and reload. Reset with
`localStorage.removeItem('diagnostic_log_level')` and reload. Blocked browser
storage falls back to WARNING. This does not enable application debug responses.

The nginx image defaults to `LOG_LEVEL=WARNING`, `ACCESS_LOG_MODE=errors`.
Dev/PR retains failures only; staging/production charts use `all` to retain
ordinary successes. Successful exact GET/HEAD `/healthz` probes are always quiet;
failed probes remain observable. Access records contain method, status, generated
request ID and duration without URL, query, address or headers.

Open-source nginx does not provide a JSON error formatter. The launcher classifies
its native stderr into static reasons (upstream connection/timeout, configuration,
permission, file and worker failures), excluding the original text. Native error
records have no request ID; correlated access records retain request IDs/status.
The template lives outside nginx's automatic template directory so the stock
entrypoint cannot render a duplicate log format. The launcher preserves failure exit codes, forwards termination, and drains its
error reader. `python3 scripts/test-nginx-logging.py` exercises actual nginx; it
requires nginx and envsubst on PATH. Restore WARNING and the environment access
mode after a temporary INFO/DEBUG or `all` override.

Electron uses the same adapter with the process `LOG_LEVEL` override. Server
stdout/stderr lines are forwarded without adding a text prefix, preserving JSON.
An unexpected backend exit with a nonzero code or a signal logs `backend_exited`
(ERROR) with that code or signal in the persisted log and console; intentional
shutdown stays quiet. When a healthy sidecar exits unasked, whatever its code,
main restarts it. Each scheduled restart logs `backend_restart_scheduled`
(WARNING) with the attempt number as `count` and its wait as `duration_ms`,
plus the `exit_code` or `exit_signal` when an exit caused it. A restart that
was already waiting when a macOS or Linux shutdown or an update's quit began
logs `backend_restart_held` (WARNING) with the hold's remaining wait as
`duration_ms`, and runs when the hold ends. After six
restarts since the last stop, or since a sidecar last stayed up for 2 minutes,
the next exit or failed start logs `backend_restart_gave_up` (ERROR) once, with
the restarts as `count`. Main writes these restart events to its
console and to `desktop.log`, not to `cowork-server.log`. Automatic restarts append to
`cowork-server.log` instead of rotating it, so the crash's output stays in the
file. HTTP failure events retain their status without copying provider
responses. Existing UI debug tails remain
available. Safe updater version/channel decisions
remain available at INFO, while normal successful startup is quiet. Backend logs
require an installed server release with its own privacy implementation; older
servers still produce their original output. The combined web image requires the
paired server logging config at build time and fails the build if it is absent.
Publish that package first or build the paired source refs for review.

Desktop main also writes each of its diagnostic lines from INFO up, whatever
`LOG_LEVEL` sets for the console, to `desktop.log` beside `cowork-server.log`.
Each launch moves the previous file to `desktop.log.1` and starts a new one, and
main appends each line as it logs it, so the file holds the lines from before a
hang or a crash. A write that fails stops the file and never stops the app.
Main's own events there include:

- `window_request_failed` (WARNING, or INFO for `net::ERR_ABORTED`): a main
  window request to the sidecar that failed before an answer, with
  `http_method`, `route`, Chromium's `net_error` and `duration_ms` since it was
  sent. The same failure on the same route logs once a minute, and the next
  line carries the skipped repeats as `count`.
- `factory_stream_opened` and `factory_stream_ended`: the Factory event
  stream's `http_status` and `duration_ms` since it was sent, then its end with
  the status or `net_error` and `duration_ms` since it opened, or since it was
  sent when it never opened.
- `window_request_held_for_server_start` (WARNING): a window request that a
  sidecar start held for over 2 seconds, at its release, with `duration_ms`.
- `server_started_hook_finished` (INFO): the work main does after each sidecar
  start, with `duration_ms` and each step's time as `step_durations_ms`, in the
  order the steps run. A step still running after 10 seconds logs
  `server_started_hook_step_slow` (WARNING) with its `step_index`.
- `server_hand_over_slow` (WARNING): a start's hand-over that is still running
  10 seconds after it began, while the window reads the sidecar as starting.

A `route` names the path by its shape, never by its values: under
`/api/v1/factory/`, `/api/v1/coding/sessions/` and `/api/v1/search/` each id
reads `{}`, and any other path keeps its first three segments, then `/*`.
These lines carry no query strings, headers or bodies.

Diagnostics use `logged_at`, `logger`, `log_level`, and `message`. Explicit events,
reasons, source locations and correlation fields identify failures. Exception
values, source lines, locals, arbitrary extras, HTTP queries and provider bodies
are excluded. Use the structured fields when querying logs; the previous text
prefixes are no longer a parsing contract.

Enable extra detail only for an owned troubleshooting session, repeat the failing
operation, and restore the default afterward. Logging controls do not enable
framework debug responses. Roll back a release by restoring its previous image
or package version and its previous logging settings together. Before promotion,
verify collector parsing, saved searches, alerts and retained operational streams
against the emitted records. A passing unit suite does not establish deployment
or collector compatibility.
