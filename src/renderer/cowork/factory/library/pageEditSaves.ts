/*
 * The save of each workspace tab's page edit. The workspace runs the active
 * tab's save on Cmd-S, or Ctrl-S off macOS, while focus sits outside every
 * view: on the document's body, where the shell's blur after a mouse click
 * leaves it, or on the tab strip. Inside the page, the editor and the page's
 * own handler take the key. The save belongs to the tab that holds the edit,
 * as its mark in pageEditMarks does.
 */

/* A tab's save, and the edit that set it. */
interface SaveEntry {
  owner: object;
  save: () => void;
}

const entries = new Map<string, SaveEntry>();

/* Records the save `owner`, one page edit, offers on the tab `tabKey` names,
   or removes it with null. An edit that finished, while the tab's next edit
   opened, removes only a save it set itself. */
export function setTabEditSave(tabKey: string, owner: object, save: (() => void) | null): void {
  if (save !== null) entries.set(tabKey, { owner, save });
  else if (entries.get(tabKey)?.owner === owner) entries.delete(tabKey);
}

/* The save of the page edit the tab holds, if it holds one. */
export function tabEditSave(tabKey: string): (() => void) | undefined {
  return entries.get(tabKey)?.save;
}
