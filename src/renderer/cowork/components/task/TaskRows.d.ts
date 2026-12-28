import type { ReactNode } from 'react';
import type { MenuItem } from '../ui/Menu';
import type { ItemSelect, StatusTone } from '../collection';

export interface TaskRowProps {
  title?: string;
  subtitle?: string;
  /** Omit inside a project, where every row's project is the page's own. */
  project?: { label: string; onOpen?: () => void } | null;
  /** Only states worth seeing: in progress, needs attention, failed. */
  status?: { label: string; tone: StatusTone } | null;
  updatedAt?: string | number | null;
  onOpen?: () => void;
  menuItems?: MenuItem[];
  leading?: ReactNode;
  badges?: ReactNode;
  /** Replaces the menu built from `menuItems`. */
  actions?: ReactNode;
  className?: string;
  /** Select mode: the row's checkbox. Hides the ⋯ menu. */
  select?: ItemSelect;
  selected?: boolean;
}

export function TaskRow(props: TaskRowProps): JSX.Element;

/** A task record as the task lists hold it; only the fields the rows read are named. */
export interface TaskRowTask {
  id?: string;
  title?: string;
  /** Older records stamp a display time here. */
  subtitle?: string;
  updatedAt?: string | number | null;
  createdAt?: string | number | null;
  status?: string;
  projectName?: string;
  project?: string;
  [key: string]: unknown;
}

/** A project a row can name and open. */
export interface TaskRowProject {
  name?: string;
  [key: string]: unknown;
}

/** A timestamp in ms from an ISO string or a number; 0 when missing or unreadable. */
export function ts(raw?: string | number | null): number;

/** The most recently updated run (by `updatedAt`, then `subtitle`). */
export function latestRun<T extends TaskRowTask>(runs: T[]): T | undefined;

export type TaskRowEntry<T = TaskRowTask> =
  | { kind: 'task'; task: T }
  | { kind: 'group'; scheduledId: string; runs: T[] };

/**
 * Lone tasks pass through; runs of one schedule fold into a single group at
 * the position of the first run. `schedules` lets a run the server did not
 * label with its schedule still fold.
 */
export function groupScheduleRuns<T extends TaskRowTask>(
  tasks: T[] | null | undefined,
  schedules?: ReadonlyArray<unknown>,
): TaskRowEntry<T>[];

/** Cowork task → row props. Omit `projects` inside a project. */
export function chatTaskRow<P extends TaskRowProject>(
  task: TaskRowTask,
  opts?: { projects?: P[] | null; onOpenProject?: (project: P) => void },
): Pick<TaskRowProps, 'title' | 'subtitle' | 'project' | 'status' | 'updatedAt'>;

/** A task's menu: an entry for each handler given. */
export function chatTaskMenu<T extends TaskRowTask>(
  task: T,
  handlers: { onMoveToProject?: ((task: T) => void) | null; onDelete?: ((id: T['id']) => void) | null },
): MenuItem[];

export interface ScheduleGroupRowProps {
  schedule?: {
    title?: string;
    /** The schedule's whole history; only some of its runs are in the list. */
    runCount?: number;
    project?: string;
    lastRunAt?: string | number | null;
    [key: string]: unknown;
  } | null;
  runs?: TaskRowTask[];
  /** Omit inside a project, where every row's project is the page's own. */
  projects?: TaskRowProject[] | null;
  onOpenSchedule?: () => void;
  /** Opens the most recent run. */
  onOpenTask?(id: string): void;
  onOpenProject?(project: TaskRowProject): void;
}

export function ScheduleGroupRow(props: ScheduleGroupRowProps): JSX.Element;
