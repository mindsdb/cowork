import type { ProjectFolder } from './userTerminalLabels';

/* A Cowork project as the app lists it: an id beside its folder and name. */
export interface ListedProject extends ProjectFolder {
  readonly id: string;
}

/* The Code task on screen, as its session row names its project and folder. */
export interface CodeSessionOnScreen {
  readonly project_id?: string | null;
  readonly project_name?: string | null;
  readonly source_path?: string | null;
}

export interface ScreenPlace<P extends ListedProject> {
  readonly mode: 'cowork' | 'code' | 'factory';
  /* The Code task on screen in Code, else null. */
  readonly codeSession: CodeSessionOnScreen | null;
  /* The project Factory came from, in Factory, else null. */
  readonly factoryProjectId: string | null;
  /* The Cowork task's project while a task is on screen, else null. */
  readonly taskProject: P | null;
  readonly projects: readonly P[];
  /* The Projects page's selection. */
  readonly selected: P | null;
}

/* The project on screen, where New terminal opens: the Code task's in Code
   (its folder when it has no project), the project Factory came from in
   Factory, the Cowork task's on a task, else the Projects page's selection. */
export function projectOnScreen<P extends ListedProject>(place: ScreenPlace<P>): P | ProjectFolder | null {
  const { mode, codeSession, factoryProjectId, taskProject, projects, selected } = place;
  const byId = (id: string | null | undefined) => (id ? projects.find((project) => project.id === id) ?? null : null);
  if (mode === 'code') {
    if (!codeSession) return selected;
    const listed = byId(codeSession.project_id);
    if (listed) return listed;
    return codeSession.source_path ? { path: codeSession.source_path, name: codeSession.project_name ?? null } : selected;
  }
  if (mode === 'factory') return byId(factoryProjectId) ?? selected;
  return taskProject ?? selected;
}
