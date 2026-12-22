// A new person's first visit, until their first task (ENG-5349). Cowork shows
// only what it takes to start one: the sidebar drops the pages that are empty
// until then (Projects, Scheduled tasks, Artifacts, Memories and Skills, the
// task list, usage), and the New task screen drops the project picker and the
// Cowork / Compare / Code switch. Everything comes back with the first task.
//
// "First visit" is read from the task list once it has loaded, never before:
// most people who open Cowork already have tasks, and they must not see the
// sidebar flicker into the short version while the list loads. Once a first
// task exists, this device remembers it, so deleting every task later does
// not bring the short version back.

import { useEffect, useState } from 'react';

export const FIRST_TASK_KEY = 'cowork.firstTaskStarted';

type TaskList = { tasks?: readonly unknown[]; tasksStatus?: string };
type FirstRunStorage = Pick<Storage, 'getItem' | 'setItem'>;

function readStarted(storage: FirstRunStorage) {
  try {
    return storage?.getItem(FIRST_TASK_KEY) === '1';
  } catch {
    return false;
  }
}

function writeStarted(storage: FirstRunStorage) {
  try {
    storage?.setItem(FIRST_TASK_KEY, '1');
  } catch {
    // Storage blocked: the task list still says so while it has a task.
  }
}

/** Whether this is a first visit: the list has loaded, empty, and no first task was seen here. */
export function isFirstRun({ tasks = [], tasksStatus = 'loading', started = false }: TaskList & { started?: boolean } = {}) {
  return !started && tasksStatus === 'ready' && tasks.length === 0;
}

/** Whether the person is on their first visit, before their first task. */
export function useFirstRun({ tasks, tasksStatus }: TaskList, storage: FirstRunStorage = globalThis.localStorage) {
  const [started, setStarted] = useState(() => readStarted(storage));
  const hasTask = tasksStatus === 'ready' && (tasks?.length || 0) > 0;
  // Seen a task: from now on this visit and every later one is past the first.
  if (hasTask && !started) setStarted(true);
  useEffect(() => { if (started) writeStarted(storage); }, [started, storage]);
  return isFirstRun({ tasks, tasksStatus, started: started || hasTask });
}
