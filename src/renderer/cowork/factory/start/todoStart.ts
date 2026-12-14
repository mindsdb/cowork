/*
 * A to-do's Start outside React: Capture's Start work, the to-do's page and S
 * ask for the Start box, and the window's hook opens Factory's Start tab on
 * the to-do's project with its title and note typed in, carrying the to-do,
 * which the Start turns into a work item in place. Nothing is sent until the
 * user clicks Start.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { readPage } from '../library/pages';
import type { WorkItem } from '../workItems';
import { seedTodoDraft, type PageUpdateOpening } from './FactoryStartBox';

type TodoStartListener = (item: WorkItem) => void;

const listeners = new Set<TodoStartListener>();

export function requestTodoStart(item: WorkItem): void {
  for (const listener of listeners) listener(item);
}

function onTodoStartRequest(listener: TodoStartListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The Start text for a to-do: its title, a blank line, then its note. */
export function todoStartText(title: string, note: string | null): string {
  return note?.trim() ? title + '\n\n' + note.trim() : title;
}

/* The to-do's note: the body of its Library page. A to-do with no note page,
   or one the sidecar couldn't read, starts on its title alone; its note stays
   on its page, which the work item keeps. */
async function todoNote(item: WorkItem): Promise<string | null> {
  if (!item.notes_page_id) return null;
  try {
    const page = await readPage(item.notes_page_id, new AbortController().signal, item.project_id);
    return page?.body_markdown ?? null;
  } catch {
    return null;
  }
}

/**
 * The window calls this once, beside usePageUpdateStart. On each request it
 * puts the to-do's title and note, its project and the to-do in `storeKey`'s
 * Start tab draft, and then calls `openStart` with the to-do's project and the
 * opening for the Start tab's box. A draft whose first agent holds a setup
 * stays as it is, and the opening is null. Only the newest request opens, and
 * only while its store is the window's.
 */
export function useTodoStart(
  storeKey: string,
  openStart: (projectId: string, opening: PageUpdateOpening | null) => void,
): void {
  const latest = useRef({ storeKey, openStart });
  useLayoutEffect(() => { latest.current = { storeKey, openStart }; });
  useEffect(() => {
    let requests = 0;
    return onTodoStartRequest(async item => {
      const request = ++requests;
      const store = latest.current.storeKey;
      const note = await todoNote(item);
      if (request !== requests) return;
      const opening = await seedTodoDraft(store, {
        projectId: item.project_id, text: todoStartText(item.title, note), workItemId: item.id,
      });
      const { storeKey: shown, openStart: open } = latest.current;
      if (request !== requests || shown !== store) return;
      open(item.project_id, opening);
    });
  }, []);
}
