# CoworkComputerHelper for Windows

The "Talk to your PC" helper (ENG-5822): Electron main's hands and eyes on
Windows, a drop-in for the Swift helper in `native/computer-helper`. Main spawns
it the same way (`src/main/computer-helper.ts`) and speaks the same protocol.

C# on .NET 8, published as one self-contained `CoworkComputerHelper.exe` (no
.NET install needed on the user's PC). It uses UI Automation (UIA3 COM), GDI
capture and `SendInput`. It installs no hooks and needs no admin rights.

## Layout

| Path | What |
|---|---|
| `src/Cowork.ComputerCore` | Platform-free logic (`net8.0`): command decoding, coordinate mapping, keys and refused chords, the talk shortcut, event planning, the stop arbiter and latch, masking decisions, element ordering and naming, read text, the frame gate, the window list, the UIA role map, the input poller, and the contract shapes. Ported from the Swift `ComputerCore`, file by file. |
| `src/CoworkComputerHelper` | The Windows exe (`net8.0-windows`): P/Invoke, UIA, capture, posting input, `open`, browser tabs, the Start menu's apps, the stop and talk watchers, and the request loop. |
| `tests/Cowork.ComputerCore.Tests` | xUnit tests for the core. They run on any OS, and hold the answers to the shared fixtures in `src/main/__fixtures__/computer-contract`. |

## Protocol

Identical to the Mac helper's. Arguments: `--owner-pid N` (repeatable; the
parent's pid when none is given), `--shortcut combo`, `--version` (prints
`CoworkComputerHelper protocol 1`). Newline-delimited JSON on stdin and stdout:
requests `{id, method, params}`, answers `{id, ok: true, result}` or
`{id, ok: false, error, message}`, events `{event, ...}`: `ready` (with the
status), `talk_down`/`talk_up` `{via}`, `stopped` `{reason}`, `escape_key`. It
exits 0 when stdin closes, after stopping a running batch and letting go of any
key or button it holds.

Methods: `hello`/`status`, `set_confirm_pending`, `set_widget_focus`,
`last_injection`, `request_permission` (a no-op: Windows asks for no grant),
`set_shortcut`, `set_busy`, `stop`, `windows`, `observe`, `act`. The `act`
commands, their errors, and the `via` values (`ax-press`, `ax-focus`,
`ax-insert`, `hid-events`, `open`, `wait`) are the Mac's.

Additions on Windows:

- `status.os` is `"win32"`.
- `tabs` `{app, op: "list" | "switch", window, tab}`: a browser's tabs from its
  UIA tab strip (front window is window 1, at most 200 tabs). `list` answers
  `{tabs: [{window, tab, title, url: "", active}]}` (addresses aren't readable
  through UIA). `switch` selects the tab, brings its window up, and answers
  `{ok: true}`. Errors: `open_not_found` (the app isn't running),
  `element_missing` (no such tab).
- `apps`: the Start menu's apps, `{apps: [{name, id}]}`, read from
  `shell:AppsFolder` (`id` is an AppUserModelID or a path).
- `open_app` `{id}`: starts one of those apps, the way the Start menu does.

`open` takes an `https://` or `mailto:` link, a running app (brought to front),
a Start menu app by name, or a folder in the home folder, Desktop or Documents.

## Coordinates

The exe is per-monitor DPI aware (v2, `app.manifest`), so Windows never scales
what it reads or posts. Global points are **physical pixels of the virtual
screen**: a display's `x`/`y` is its top-left in pixels, `width_pt`/`height_pt`
are its size in pixels, and `scale` (DPI / 96) is information only. A display's
`id` is the number of its device name (`\\.\DISPLAY2` is 2).

Frame pixels map to global points with the Mac's formula
(`Mapping.ToGlobal`: `geometry.x + (px + 0.5) * width_pt / width`, rounded to
0.1), so element frames, `pointer` and `act` coordinates all agree with the
frame, and main's maths needs no change.

Electron's `screen` module works in DIPs on Windows. Main must not mix its
`screen.getAllDisplays()` bounds with the helper's points: use the helper's
`displays`, or convert with `screen.screenToDipPoint` / `screen.dipToScreenPoint`.

## Element roles

UIA control types map to the Mac's role names, so the server's role sets
(text roles, press roles) work unchanged (`RoleMap.cs`):

| UIA | Role |
|---|---|
| Button (expandable) / SplitButton | `button` (`menubutton`) |
| CheckBox, RadioButton | `checkbox`, `radiobutton` |
| ComboBox (editable / not) | `combobox` / `popupbutton` |
| Edit (search-like / other) | `searchfield` / `textfield` |
| Document (editable / not) | `textarea` / `webarea` |
| Hyperlink, MenuItem, TabItem | `link`, `menuitem`, `tab` |
| ListItem, TreeItem / DataItem | `row` / `cell` |
| Text, Image, Slider, Spinner | `statictext`, `image`, `slider`, `incrementor` |
| Tab, Tree, List, DataGrid/Table | `tabgroup`, `outline`, `list`, `table` |
| Menu, MenuBar, ToolBar | `menu`, `menubar`, `toolbar` |
| Pane, Group, Custom, … | `group` |

Password fields (`IsPassword`) are left out of the element table and blacked out of
every frame. Values come from the Toggle, SelectionItem, Value and Text
patterns. `el_type` sets the value through the Value pattern and reads it back
(`ax-insert`); when it can't, it focuses the field and types (`hid-events`).

Chromium and Electron apps build their accessibility tree only once asked: the
first read of such an app waits briefly for its document to appear.

## Stop controls and the talk key

No low-level keyboard or mouse hook. A thread polls every 20 ms
(`GetLastInputInfo`, the cursor, the buttons, Esc and the modifiers through
`GetAsyncKeyState`) and turns the changes into the input events the Mac's event
tap sees (`InputPoll`). The same arbiter decides: Esc twice within a second
stops, and the person's own input while Cowork acts is a takeover. The
helper's own input is tagged (`dwExtraInfo`) and, since polling can't see tags,
input within 150 ms of what it posted is taken as its own.

The talk key is a `RegisterHotKey` hotkey (default `ctrl+alt+space`; `cmd` in
a shortcut means Ctrl). Its release is polled. When another app holds that
combination, the keys are polled instead (`talk: "tap"`).

## Limits Windows sets

- **UIPI.** A helper running without admin rights can't read or send input to
  an app running as administrator. Acting on one fails with
  `permission_missing` ("That app is running as administrator, so Cowork can't
  control it."), and a frame with such an app in front is held.
- **Refused chords.** Besides the Mac's, Ctrl+Alt+Del and Ctrl+Shift+Esc are
  refused (`refused_chord`). Windows wouldn't deliver Ctrl+Alt+Del anyway.
- **Cowork's own windows.** GDI capture includes them; the helper blacks them
  out. The widget should also set `setContentProtection(true)` on Windows, so
  it is left out of the capture altogether.

## Build and test

Needs the .NET 8 SDK. Builds and tests run on macOS and Linux too.

```sh
dotnet test native/computer-helper-windows/CoworkComputerHelper.sln
bash scripts/build-computer-helper-windows.sh x64     # or arm64
# → build/computer-helper-windows/CoworkComputerHelper.exe

# On Windows: run the built exe against the contract (and type into Notepad)
node scripts/computer-helper-contract-check.mjs build/computer-helper-windows/CoworkComputerHelper.exe --notepad
```

CI: `.github/workflows/computer-helper-windows.yml`.

Parts are adapted from Freefall (https://github.com/walidboulanouar/freefall),
MIT License, as the Swift helper's are; those files keep its notice.
