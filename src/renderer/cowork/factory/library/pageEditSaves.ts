/*
 * The save of each workspace view's page edit. The workspace runs the active
 * view's save on Cmd-S, or Ctrl-S off macOS, while focus sits outside every
 * view: on the document's body, where the shell's blur after a mouse click
 * leaves it, or on the active tab's bar. Inside the page, the editor and the page's
 * own handler take the key. The save belongs to the view that holds the
 * edit, as its mark in pageEditMarks does.
 */

/* A view's save, and the edit that set it. */
interface SaveEntry {
  owner: object;
  save: () => void;
}

const entries = new Map<string, SaveEntry>();

/* Records the save `owner`, one page edit, offers on the view `viewKey`
   names, or removes it with null. An edit that finished, while the view's
   next edit opened, removes only a save it set itself. */
export function setViewEditSave(viewKey: string, owner: object, save: (() => void) | null): void {
  if (save !== null) entries.set(viewKey, { owner, save });
  else if (entries.get(viewKey)?.owner === owner) entries.delete(viewKey);
}

/* The save of the page edit the view holds, if it holds one. */
export function viewEditSave(viewKey: string): (() => void) | undefined {
  return entries.get(viewKey)?.save;
}
