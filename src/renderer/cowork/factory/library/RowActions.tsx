import { useEffect, useRef, useState } from 'react';
import Ico from '../../components/Icons';
import Button from '../../components/ui/Button';
import Menu, { type MenuItem } from '../../components/ui/Menu';

interface RowActionsProps {
  /* The button's accessible name, which also names the menu. */
  label: string;
  items: MenuItem[];
}

/* A Library row's actions: one button, and the menu only while it is open.
   A row that scrolls into view or opens with its folder then mounts a
   button, not a menu's store, trigger and tooltip, which kept opening a
   folder and scrolling past 50 ms tasks on a slower machine. The menu
   anchors to the button, closes on a choice, Escape or a press outside it,
   and hands focus back to the button, as the Remind later menu does. */
export function RowActions({ label, items }: RowActionsProps) {
  const button = useRef<HTMLButtonElement>(null);
  /* The open menu's anchor, the button, and whether a key or the pointer opened it. */
  const [open, setOpen] = useState<{ anchor: HTMLElement; by: 'pointer' | 'keyboard' } | null>(null);
  /* Opened from the keyboard, the menu starts on its first item, as a
     menu's own trigger starts it. An anchored menu can't tell how it opened. */
  useEffect(() => {
    if (open?.by !== 'keyboard') return;
    const frame = requestAnimationFrame(() => {
      const menu = document.querySelector<HTMLElement>(`[role="menu"][aria-label="${CSS.escape(label)}"]`);
      menu?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, label]);
  return <>
    <Button ref={button} icon size="sm" variant="subtle" aria-label={label} aria-haspopup="menu" aria-expanded={open !== null}
      className={open ? '!bg-surface-2 !text-ink' : undefined}
      onClick={event => {
        event.stopPropagation();
        setOpen({ anchor: event.currentTarget, by: event.detail === 0 ? 'keyboard' : 'pointer' });
      }}
      onKeyDown={event => event.stopPropagation()}>
      {Ico.moreVert(14)}
    </Button>
    {open && <Menu open anchor={open.anchor} align="end" side="bottom" sideOffset={6} width={200} ariaLabel={label}
      items={items} onClose={() => setOpen(null)} finalFocus={button} />}
  </>;
}
