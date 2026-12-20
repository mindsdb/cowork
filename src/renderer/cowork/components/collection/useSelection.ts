// Select several items of a collection, then act on them (ENG-4937).
//
//   const selection = useSelection(visible.map((t) => t.id));
//   <Button onClick={selection.toggleActive}>Select</Button>
//   {selection.active && <SelectionBar selection={selection} actions={…} />}
//   <ListItem select={selection.active ? selection.itemProps(id, title) : undefined} />
//
// `ids` are the items the page shows now, after its search and filters. The
// selection is always read through them, so an item that leaves the list
// (deleted, moved out of a project, filtered away) drops out of the count and
// out of what an action receives, with no effect to keep in step.

import { useCallback, useEffect, useMemo, useState } from 'react';

/** `selected` with `id` flipped. */
export function toggleId(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** The selected ids still in `ids`, in `ids`' order. */
export function selectedAmong(selected: ReadonlySet<string>, ids: readonly string[]): string[] {
  return ids.filter((id) => selected.has(id));
}

/** 'none', 'some' or 'all' of `ids` selected; the select-all box reads it. */
export function selectionState(count: number, total: number): 'none' | 'some' | 'all' {
  if (count === 0 || total === 0) return 'none';
  return count >= total ? 'all' : 'some';
}

export interface Selection {
  /** Select mode is on: items show a checkbox, and clicking one ticks it. */
  active: boolean;
  toggleActive: () => void;
  /** Leaves select mode and forgets the selection. */
  stop: () => void;
  /** The selected ids among the items shown, in their order. */
  ids: string[];
  count: number;
  /** How many items are shown, so select-all knows what "all" is. */
  total: number;
  isSelected: (id: string) => boolean;
  toggle: (id: string) => void;
  /** Selects every item shown, or clears when all already are. */
  toggleAll: () => void;
  clear: () => void;
}

export function useSelection(ids: readonly string[]): Selection {
  const [active, setActive] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const stop = useCallback(() => {
    setActive(false);
    setSelected(new Set());
  }, []);
  const toggleActive = useCallback(() => {
    setActive((was) => {
      if (was) setSelected(new Set());
      return !was;
    });
  }, []);

  // Esc leaves select mode, unless something above the page (a menu, a
  // dialog) already took the key.
  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="menu"]')) return; // ds-ignore: a selector that finds open overlays, not markup
      stop();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, stop]);

  const shown = useMemo(() => selectedAmong(selected, ids), [selected, ids]);
  const total = ids.length;

  return {
    active,
    toggleActive,
    stop,
    ids: shown,
    count: shown.length,
    total,
    isSelected: (id) => selected.has(id),
    toggle: (id) => setSelected((prev) => toggleId(prev, id)),
    toggleAll: () => setSelected(
      selectionState(shown.length, total) === 'all' ? new Set() : new Set(ids),
    ),
    clear: () => setSelected(new Set()),
  };
}
