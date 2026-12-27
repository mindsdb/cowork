# Collection kit

Shared pieces for index pages: Projects, Artifacts, Scheduled, Tasks, Skills,
Connectors, and their Code Mode counterparts. Pages compose these pieces
inside a `Page`, which owns only the layout around them.

## Which piece goes where

| Part of the page | Use |
|---|---|
| The page itself: scrolling, column width, gutter, end space | `Page` |
| Header | `PageHeader` |
| Toolbar | `FilterRow`. Left changes what's shown: `SearchInput`, then one `FilterMenu` holding every facet, with its `FilterChips` in `chips`. Right changes how it's shown: `SortPill` (a quiet control), then `ViewToggle`. A page with no facets has no Filter. |
| Count | `FilterRow`'s `counts`: the list's caption, "3 tasks" or "1 of 3 tasks" when filtered. |
| ⌘K focuses search | `useCollectionShortcut(searchRef)` |
| Grid or list preference | `useCollectionView(storageKey, { defaultView })`. It stores an explicit choice and gives phones the page default. |
| Loading, empty, no match | `CollectionState` wraps the body |
| Cards | `CardGrid` › `ItemCard` |
| Rows | `ListGroup` › `ListItem`, plus `ListNotice` for an inline line |
| Item controls | `actions` (a kebab: `<OverflowMenu size="sm">`); `ItemActions` for a control in `meta` |
| State worth noticing | the item's `state` (`{ tone, label }`); `StatusDot` only outside items |

## Choosing cards or rows

Lists are the default. Projects (Cowork and Code Mode), Artifacts, and Connected
Apps open as cards and offer a grid/list toggle; every other page is list-only. A task looks the
same everywhere: use `TaskRow` from `components/task`.

## Item slots

`ItemCard` and `ListItem` take the same slots, so a page builds an item once
and renders it either way.

```tsx
const slots = {
  leading: <Logo />,
  title: 'Gmail',
  badges: <Badge>Built-in</Badge>,
  description: 'work@example.com',
  state: needsReconnect ? { tone: 'warning', label: 'Reconnect needed' } : undefined,
  context: 'Shared with 3 people',
  time: '2h ago',
  actions: <OverflowMenu size="sm" items={…} />,
  onActivate: () => open(conn),
  activateLabel: 'Manage Gmail: work@example.com',
};
view === 'grid' ? <ItemCard as="article" {...slots} /> : <ListItem as="article" {...slots} />;
```

- **One fact per slot.** `context` is where the item lives or what it holds
  (a project, an account, counts), `time` is when, `meta` is anything else
  worth a glance. Rows line `context` and `time` up in columns; cards put all
  three in the footer.
- **State, not status.** Set `state` only when it isn't the normal one
  (running, needs you, paused, failed); connected, active and succeeded show
  nothing. Its glyph takes the leading icon's place and its label is the
  tooltip, so never repeat it in words or in a button.
- **Badges** go after the title, never on a line of their own.
- **Opening.** `onActivate` wraps the title in a real `<button>` whose
  `::after` covers the whole item, so the item can stay a `div`, `article` or
  `li` and still nest its own buttons. The button takes its name from the
  title, or from `activateLabel` when set. Omit `onActivate` while the title
  holds an input, such as an inline rename.
- **Actions.** At most one visible button, the thing to do now (Run, Stop,
  Reconnect), then the ⋮ menu for the rest. Actions sit in flow at the item's
  end, so they never cover the title. To put a control in `meta`, wrap it in
  `<ItemActions>` so it sits above the item's click area.
- **`busy`** dims the item, sets `aria-busy`, and disables opening.
- **`selected`** gives cards an accent border and rows a firmer fill.

## Spacing and columns

Every row uses one padding, `px-4 py-2.5`: a one-line row is 44px, a row with
a `description` or `meta` is 60px. Keep a list to one kind, so its rhythm
holds: Tasks and Projects are one line, Scheduled, Connected Apps, Skills and
Artifacts two. `ListGroup` is one grid and each row a subgrid of it, so
context, time and actions line up down the list, and a column no row uses
takes no room. Below 560px the context column drops. Don't add per-page
spacing.

`ListGroup` takes an optional header (`title`, `description`, `meta`,
`actions`) for grouped lists, such as Code Mode connectors grouped by provider
with a Connect button per provider.

## Layout

Put everything on the page directly in `Page`. It centres a 1080px column and
sets the gutter and end space, for its breadcrumb in the titlebar too, so its children never set their own; they only
space themselves from each other, such as `flex flex-col gap-6` around groups.
