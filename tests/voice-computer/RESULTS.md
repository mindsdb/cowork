# Voice computer control evals: results (ENG-5836)

Datasets are in `datasets/` (one case per JSONL line, levels 1 to 5, made-up fixtures only). The shared case
format is `lib/format.ts`; the action catalog is `src/main/__fixtures__/computer-contract/action-catalog.schema.json`
(draft.4, byte-identical to cowork-server's `evals/voice_agent/datasets/v2/action_catalog.schema.json`).

Run offline: `npx vitest run --project main tests/voice-computer` (set `VOICE_EVAL_OUT=<file>` for the scores).
Live: `tests/voice-computer/live/run-set.sh --dataset <file>`. It runs only on an unlocked screen and an empty desktop,
saves and restores the clipboard, and closes only its own windows.

## Baseline and after (offline)

"v1 (staging)" is staging at fb0249cd3. "Now" is this branch. `baseline-v1.json` holds the floors the tests keep.

| Suite | What | Cases | v1 (staging) | Now | Bar |
|---|---|---|---|---|---|
| Q1 | tick holds 5 Hz, ≤ 50 ms work a tick | 5 | 0 (no tick) | 5 (v2 runtime) | 100% |
| Q2 | progress every tick, never blocks | 5 | 0 | 5 | 100% |
| Q3 | five ops per lane under races, kill < 200 ms | 22 | 1 | 22 (worst stop 70 ms) | 100% |
| Q4 | old-epoch lines dropped by every reader | 7 | 4 | 7 | 100% |
| Q5 | slow reader: no backlog, nothing lost | 5 | 1 | 5 | 100% |
| Q6 | dependency order across lanes | 5 | 1 | 5 | 100% |
| Q7 | TTL: progress expires, results kept | 5 | 2 | 5 | 100% |
| E1 | single primitives | 48 | 33 | 47 (v2 executor, helper v1.10) | 100% |
| E3 | preconditions catch a changed world | 12 | 7 (5 blind) | 12, 0 blind (v2 executor) | 0 blind |
| E4 | windows on every desktop | 7 | 4 (recall 0.855) | 7 (recall 1.0) | 98% recall |
| E5 | hard targets, never the wrong window | 17 | 14 (3 wrong) | 17 (0 wrong) | 90%, 0 wrong |
| X1g | fast-path grammar (X1 resolver:grammar rows) | 20 | n/a (every command took an operator turn) | 20 of 20, 0 wrong on the other 20 | 100% |
| V2 | widget windows by voice (spec) | 18 | 0 (no widgets) | reference 18 | 95% |
| V3 | feed tidiness (spec) | 10 | 0 (orphan tasks) | reference 10 | 90% |

Q and the E3 preconditions apply to `src/main/voice-runtime.ts`. v1 is modelled as one serial lane where anything new
replaces what runs, with no epochs, TTLs or dependencies and a stop of about 1 s (the overnight live measure).

### What the evals found in v1, and what changed

- **E5, three wrong windows.** `pickWindow` dropped one-letter words, so "harness-b" tied with "harness-a". A title
  that contains the words beat the one named whole ("Fixture list 2" over "Fixture list"). Two windows with the same
  title couldn't be told apart. Fixed in `computer-screen.ts`: one-letter words count, a title named whole scores higher,
  and the desktop of the last focus place breaks a tie between same-titled windows (`computer-nav.ts`).
- **E4, minimized windows and busy desktops left out.** Fixed: the desktops summary adds a "Minimized" entry and names
  up to 10 windows a desktop (was 6). The server keeps 6 until its own cap is raised, and reads the extra entry leniently.
- **E1, 12 kinds unsupported, plus three pointer clicks at a point.** v1 refuses a press on nothing in the element table,
  on purpose. The v2 executor (`src/main/voice-executor.ts`) runs clicks at a point, double and right clicks, element set,
  clear and toggle, and app hide and quit (Mac keys; quit asks first). Helper contract v1.10 adds `window` (move, resize,
  tile, maximize, minimize, restore, close, by window number) and `menu` (an item by its path), on a Mac. Main adds a tab
  by its title and a pop-up's option. That makes 47 of 48. Moving a window to another desktop has no public macOS API.
  The Windows helper answers "can't do that yet" for the new steps.
- **E3, five blind steps** (a renamed button, a dialog, another app in front, another desktop, another tab). v1 checks only
  the element table's id. The v2 executor checks before every command that the world still fits the one the step was
  planned on: same desktop, same window in front showing the same page, the same element table, and the element still there,
  with the same label and enabled. 12 of 12 now; nothing reaches the helper blind.

## Probe (live, read-only; helper on this Mac)

`probe/helper-probe.mjs` spawns its own helper (never the app's), reads only, and keeps numbers only.

| Read | p50 | p95 |
|---|---|---|
| windows (every desktop) | 17.3 to 24.1 ms | 21.3 to 31.5 ms |
| attention | 2.5 to 3.5 ms | 7.1 to 7.5 ms |
| observe, 150 elements / 2 elements | 119 / 11 ms | 136 / 19 ms |

CPU: idle 0 to 0.2%; a 4 Hz attention poll 5.6 to 7.4%; a 5 Hz deep poll (observe as well) 7.3% (small window) to 24.6% (150 elements).
That is why the world model reads attention every tick and the window list and elements only on a change.
Inventory: helper 72 windows against CoreGraphics' 72 (recall 1.0) across 8 desktops.

## Live

Not run in this pass: the screen was locked or on the owner's desktop. `offline/live-coverage.test.ts` checks that every
live case has a stage and a checker. Of 203 live cases, 97 can run. 106 skip with a reason: 58 helper-level cases scored
offline, 24 recorded worlds, 12 that need a second empty desktop, 6 that need the v2 world model's timing, 1 that needs an
Electron fixture app, and 5 whose events the persona can't play yet. Checks that need v2 parts report a skip, never a pass.
