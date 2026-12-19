/*
 * A to-do's Start outside React: Capture's Start work, the to-do's page and S
 * ask for the Start box, and the window's hook opens Factory's Start tab on
 * the to-do's project with its note typed in, carrying the to-do, which the
 * Start turns into a work item in place. The sidecar keeps the to-do's title
 * and saves the Start text as its note. Nothing is sent until the user clicks
 * Start.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { useToastManager } from '../../components/ui/Toast';
import { saveOpenPageEdit } from '../library/PageEditor';
import { readPage } from '../library/pages';
import type { WorkItemWithoutRepositories } from '../workItems';
import { forgetTodoDraft, seedTodoDraft, type PageUpdateOpening, type TodoStartSeed } from './FactoryStartBox';

type TodoStartListener = (item: WorkItemWithoutRepositories) => void;

const listeners = new Set<TodoStartListener>();

export function requestTodoStart(item: WorkItemWithoutRepositories): void {
  for (const listener of listeners) listener(item);
}

/** Clears the store's Start tab draft that would start the to-do, after
    Undo removed it. */
export function forgetTodoStart(storeKey: string, workItemId: string): void {
  forgetTodoDraft(storeKey, workItemId);
}

function onTodoStartRequest(listener: TodoStartListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** A to-do's note: the body of its Library page and that page's head version. */
export interface TodoNote {
  body: string;
  version: number;
}

/* The to-do's note page, or null when the sidecar couldn't read it or no
   longer has it. A Description open in Edit on the note saves first, once
   each image pasted or dropped into it has its link in the draft, so the
   Start box opens on the note the user sees. */
async function readTodoNote(pageId: string, projectId: string): Promise<TodoNote | null> {
  await saveOpenPageEdit(pageId);
  try {
    const page = await readPage(pageId, new AbortController().signal, projectId);
    return page ? { body: page.body_markdown, version: page.version } : null;
  } catch {
    return null;
  }
}

/** What a to-do's Start puts in the Start box: the note as it reads, so an
    unchanged Start writes no note version, with the version it was read
    from. A to-do with no note page, or an emptied note, opens on its title,
    as the sidecar starts a note with the title when nothing else fills it. */
export function todoStartSeed(item: WorkItemWithoutRepositories, note: TodoNote | null): TodoStartSeed {
  const seed = { projectId: item.project_id, workItemId: item.id, todoTitle: item.title };
  return note?.body.trim() ? { ...seed, text: note.body, noteBaseVersion: note.version } : { ...seed, text: item.title };
}

/**
 * The window calls this once, beside usePageUpdateStart. On each request it
 * reads the to-do's note, puts it, the to-do's project and the to-do in
 * `storeKey`'s Start tab draft, and then calls `openStart` with the to-do's
 * project and the opening for the Start tab's box. A draft whose first agent
 * holds a setup stays as it is, and the opening is null. A note the sidecar
 * can't read opens no box and says so, since a Start on the title alone
 * would save the title over the note. Only the newest request opens, and only
 * while its store is the window's.
 */
export function useTodoStart(
  storeKey: string,
  openStart: (projectId: string, opening: PageUpdateOpening | null) => void,
): void {
  const { t } = useTranslation('factory');
  const toast = useToastManager();
  const latest = useRef({ storeKey, openStart, t, toast });
  useLayoutEffect(() => { latest.current = { storeKey, openStart, t, toast }; });
  useEffect(() => {
    let requests = 0;
    return onTodoStartRequest(async item => {
      const request = ++requests;
      const store = latest.current.storeKey;
      const note = item.notes_page_id ? await readTodoNote(item.notes_page_id, item.project_id) : null;
      if (request !== requests || latest.current.storeKey !== store) return;
      if (item.notes_page_id && !note) {
        latest.current.toast.add({ type: 'danger', title: latest.current.t('startBox.todo.noteUnreadable') });
        return;
      }
      const opening = await seedTodoDraft(store, todoStartSeed(item, note));
      const { storeKey: shown, openStart: open } = latest.current;
      if (request !== requests || shown !== store) return;
      open(item.project_id, opening);
    });
  }, []);
}
