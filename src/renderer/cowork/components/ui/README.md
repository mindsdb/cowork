# `components/ui` — shared UI primitives

Cowork's low-level UI building blocks. Import from the barrel — `index.ts` is the
canonical list of what's exported:

```js
import { Button, Input, Textarea, Menu } from '../components/ui';
```

(A few primitives live outside the barrel and are imported by path — e.g.
`import { Modal, ModalHeader, ModalBody, ModalFooter } from './ui/Modal'`.)

Each primitive wraps [Base UI](https://base-ui.com) (unstyled, accessible behaviour)
and paints it with the existing `.btn` / `.btn-link` / `.field-*` CSS class systems, so the rendered
markup and look match the hand-rolled originals it replaced (the ENG-639 migration).

**Convention: prefer these primitives over raw `<button className="btn-*">` /
`<input className="field-input">` markup.** One implementation means accessibility,
theming, and behaviour get fixed in one place instead of per call-site.

## One component per part

Cowork, Code and Factory draw each of these parts from one component, so a change to its look lands in all three:

| Part | Use | Don't |
|---|---|---|
| A row of views, one open at a time | `Tabs` with `TabList`, `Tab` and `TabPanel`. `<TabList variant="pill">` draws the 26px view pills, and a `Tab`'s `count` shows after its label. Factory's screens take `PillsRow` and `ViewPill` from `factory/parts`, which draw these. | import `@base-ui/react/tabs`, write `role="tablist"` |
| A menu of actions | `Menu` with `items` | import `@base-ui/react/menu`, write `role="menu"` |
| A menu with custom rows, such as a name with who pays and a Sign in | `Menu` with its rows as children, built from `MenuRadioGroup`, `MenuRadioItem` and `MenuPlainItem`. Give the popup its own box with Tailwind classes in `popupClassName`, as `factory/harness/HarnessMenu.tsx` does. | import `@base-ui/react/menu`, give the popup its box from a stylesheet |
| A row of action buttons | At most two `Button`s at one size, on one line, then `MoreMenu` for the rest. `ActionBar` draws the whole row. | set a height or padding on a row's buttons, wrap the row, show a third button |
| One choice from a few values | `ToggleGroup` | write `role="tablist"` |
| A chip: a 22px bordered label for a value in a row, such as a priority or a PR number | `<Badge shape="chip">`. Factory's screens take the kinds of chip in `factory/parts`, which draw it. | style an `.x-chip` or `.x-pill` class |
| A status, a count or a tag | `Badge` | style an `.x-badge` or `.x-tag` class |
| An action | `Button`. An icon button is `<Button icon variant="subtle" size="sm">`, and `toggle` keeps it filled while `aria-pressed` or `aria-expanded` is true. | restyle `.btn` from a caller's stylesheet, style an `.x-btn` or `.x-button` class |
| A text link that acts, such as Retry or See all | `<Button variant="link">`: 12.5px in the accent, darker in light so it reads, with an underline on hover and keyboard focus only | style an `.x-link` or `.x-action` class, underline it at rest, give it a second color |
| A composer: the box a prompt is written in | `ComposerFrame` from `components/chat`, which draws the border, 16px corners, shadow, focus border and drop state. Its pickers are `.meta-pill`: 28px tall, 13px text, 8px corners and no border at rest. Factory's chat composers take `<StartPicks inComposer>`. | draw a border, radius or shadow on an `.x-composer` class, give a picker in the toolbar a border or its own height, put the pickers in a row outside the frame |
| The actions under a chat reply, such as Copy | `TurnActions` from `components/chat`, inside an element with the class `answer-turn`, which shows them on hover and focus. `isLast` keeps the newest reply's in view. | write a Copy button of your own, keep every reply's actions in view, leave Copy off a new kind of reply |
| A terminal | `TerminalView` from `terminal/` | import `@xterm/xterm`, except for its types |

`npm run lint` holds this with two checks:

- The ESLint rule `shared-parts/one-copy` ([eslint.config.mjs](../../../../../eslint.config.mjs)) refuses any `@base-ui/react/*` import and a literal `role="tablist"` or `role="menu"` outside this folder, and an import of `@xterm/xterm` or its files, except its stylesheet, outside `terminal/`.
- [scripts/check-shared-parts.mjs](../../../../../scripts/check-shared-parts.mjs) refuses a CSS rule that gives a border, radius, background, height, padding or font size to a class whose last name part is `pill`, `chip`, `badge` or `tag`.

  It refuses a color, background, font or text decoration on a class whose last name part is `link`, or `action` in `factory/` and `code/`, and any look on one that ends in `btn` or `button` there.
  It refuses a border around, a radius or a shadow on a class whose last name part is `composer`. A line on one side passes.
  It also refuses a rule outside `globals.css` that changes the look of `.btn` or `.btn-link`: a color, background, border, radius, shadow, font, text decoration, outline, opacity, filter, case, letter spacing, height or padding. Layout passes, such as a margin, flex, width, gap, alignment, wrapping or an ellipsis.

**What a caller adds to a button is layout only.** The desktop app loads Tailwind after the app's CSS, and the web build loads it before, so a color or size a caller adds can win in one and lose in the other.

**These stay raw `<button>` elements**, because no shared look fits them: a whole row, a disclosure and its caret, a tab, a close `×`, a checkbox or radio row, and window chrome.

**To keep a part of your own**, add an entry with the copy, the files and a one-line reason: to `SHARED_PART_EXCEPTIONS` in `eslint.config.mjs` for an import or a role, or to `EXCEPTIONS` in the script for a CSS class or for the whole selector of a rule that restyles a button. An entry covers only the copy and the files it names, so a popover exception doesn't allow tabs. Remove the entry with the copy, because an exception that no longer holds fails too. Don't use a disable comment or a suppressions file.

**The checks can't see** a pill drawn with Tailwind classes in a `className` or in a `<style>` string, tabs or a menu built with another role or none, a role set by a spread, `setAttribute` or an expression, a class whose last name part isn't the part itself (`.x-state`, `.x-chips`, `.xChip`, `.x-chip-sm`), a box drawn only with an outline, a shadow or `@apply`, or a second copy inside this folder. They can't see a composer's frame on a class with another last name part (`.x-composer__box`, `.x-composer-shell`, `.x-frame`), one drawn with only a fill, a picker in a composer's toolbar with a look of its own, or a Copy button that isn't `TurnActions`. For buttons and links they also can't see a raw `<button>` with no class, one styled by its element (`.x button`, which outranks `.btn-link` and so repaints a shared link too), a class with another last name part (`.x-undo`, `.x__toggle`), an `.x-link` given only a border, radius, height or padding, a shared button or link given only a `line-height`, a `max-height` or a new value for a token such as `--accent`, an inline `style` or a Tailwind class that sets a look on one, or a rule for `.btn` in `globals.css`. Look for those in review.

## The primitives

- `<Button variant="primary|subtle|tinted|danger|danger-solid|link" size icon block toggle>` — forwards its ref,
  so it can also back a `<Menu trigger={<Button/>}>` or render polymorphically via `render`.
  `variant="link"` has no box, so it takes no `size`, `icon`, `block` or `toggle`.
  An `<a>` that opens a URL takes `className="btn-link"` instead, because `Button` would give it the role of a button.
- `<ActionBar primary secondary tertiary overflow leading size align menuSide>` — the action row of a card,
  tray or notice. At most one filled primary (rightmost button), one quiet secondary to its left,
  and the rest in a trailing `MoreMenu` (`menuSide="top"` when docked to the composer).
  A three-answer decision adds a ghost `tertiary` left of the secondary, which then renders
  outlined. Each action is `{ label, onClick, disabled, busy, tone: 'default'|'danger', tooltip,
  shortcut, icon, expanded, type }`; `type: 'submit'` when the bar sits in a form it submits; `shortcut` sets `aria-keyshortcuts` and a key hint in the tooltip, but the
  surface still handles the key. After a decision resolves, replace the bar with a status line.
  `DecisionTray` takes it as its `actions` prop.
- `<MoreMenu items size side label>` — the bordered ⋯ that ends a row of buttons. An item is a `Menu` item or one of
  `ActionBar`'s actions: it keeps its `shortcut`, and while it is off, `offReason` says why under its label.
  A list row's quiet ⋮, which shows on hover, is `OverflowMenu`.
- `<RadioGroup>` + `<Radio>` — one choice from a short list; a `<Radio>` with children is the whole
  clickable row (indicator + content). `variant="card"` is the bordered title-and-description option
  row, with one shared selected style. Use it instead of native `<input type="radio">` rows.
- `<Command>` (+ `CommandInput/List/Group/Item/Status/Footer`) — command-palette list on Base UI Autocomplete,
  rendered inside a `<Modal placement="top" layer="palette">`. Cmd+K search (`SearchModal`) is the first consumer.
- `<Menu trigger items>` — a dropdown. It closes on Escape, on a press outside and when focus moves into
  an iframe, and it opts out of the window's drag region. When an item can't draw a row, pass children in place of
  `items`, built from `MenuRadioGroup`, `MenuRadioItem` and `MenuPlainItem`, which have no look of their own, and
  name the menu from a heading inside it with `aria-labelledby`. `anchor` also takes a ref or a function, and
  `width="anchor"` makes the popup as wide as what it is anchored to. `openTriggerFill={false}` leaves the open
  trigger's look to the trigger. `factory/harness/HarnessMenu.tsx` is the example.
- `<Input>` / `<Textarea>`, `<Modal>` (+ `ModalHeader/Body/Footer`), `<Menu>` — see each
  file's header comment for the full prop list and usage examples.

The bespoke button systems (`channels-btn`, `dispatch-btn`, `customize-*btn`) were folded
into `<Button>` during the ENG-936 button sweep; their CSS classes in `globals.css` are now
orphaned and can be dropped in the design-system styling follow-up. `icon-btn` survives on a
few window-chrome affordances (the titlebar's sidebar toggle and new-task shortcut) where a
custom animation or Electron drag-region is essential; genuine icon actions elsewhere use
`<Button icon>`.

Structural affordances are **not** buttons in this sense and stay as raw elements: menu items
(use `Menu`), list/nav rows, panel-switching tab bars (use `Tabs`), segmented toggles (use
`ToggleGroup`), the composer send control,
and modal/panel close-`×` chrome.
