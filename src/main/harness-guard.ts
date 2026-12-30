// The live-eval harness's guard on main's side (ENG-5836; the helper's is HarnessGuard). With
// COWORK_HARNESS_ALLOW_PIDS set (the harness's own app PIDs), open_app launches or brings up only an
// app one of those PIDs runs: a live case never opens a copy of the person's apps (it opened Notes
// once). Unset, as in every install: no guard, nothing changes.
import { execFile } from 'node:child_process';

/** The allowed PIDs, or null when the guard is off. Set but holding no PID: an empty set (nothing allowed). */
export function harnessPids(value: string | undefined = process.env.COWORK_HARNESS_ALLOW_PIDS): Set<number> | null {
  if (!value || !value.trim()) return null;
  return new Set(value.split(/[,\s]+/).map(Number).filter((p) => Number.isInteger(p) && p > 0));
}

/** The executable names (lowercase) the allowed PIDs run, e.g. "google chrome", "textedit". */
export function namesOf(pids: Set<number>): Promise<Set<string>> {
  if (!pids.size) return Promise.resolve(new Set());
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'comm=', '-p', [...pids].join(',')], { timeout: 5000 }, (error, stdout) => {
      if (error && !stdout) return resolve(new Set());
      resolve(new Set(String(stdout).split('\n').map((l) => l.trim().split(/[\\/]/).pop()?.replace(/\.exe$/i, '').toLowerCase() ?? '').filter(Boolean)));
    });
  });
}

/** Whether open_app may open `appName`: always with the guard off; else only an app a harness PID runs. */
export async function harnessAllowsApp(appName: string, pids: Set<number> | null = harnessPids(), names: (p: Set<number>) => Promise<Set<string>> = namesOf): Promise<boolean> {
  if (!pids) return true;
  return (await names(pids)).has(appName.trim().toLowerCase());
}
