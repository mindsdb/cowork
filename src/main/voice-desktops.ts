/*
 * Desktops Cowork made (ENG-5836, the owner's ask: "a great way to organize widgets for a given
 * task"). A desktop made for a request group is recorded here, in memory and on disk under the home,
 * and only a desktop recorded here may be removed: never one of the person's own. A desktop the person
 * removed themselves drops out the next time the map is read.
 */

export interface MadeDesktop { space: number; at: number; group?: string }

export interface DesktopRegistryDeps {
  now(): number;
  /** The saved registry ('' when there is none). */
  read(): string;
  /** Saves the registry (whole file). */
  write(text: string): void;
}

const MOST = 20;

export function createDesktopRegistry(deps: DesktopRegistryDeps) {
  let made: MadeDesktop[] = [];
  try {
    const saved = JSON.parse(deps.read() || '{}') as { made?: unknown };
    made = (Array.isArray(saved.made) ? saved.made : [])
      .filter((d): d is MadeDesktop => !!d && typeof (d as MadeDesktop).space === 'number' && (d as MadeDesktop).space > 0)
      .map((d) => ({ space: d.space, at: Number(d.at) || 0, ...(typeof d.group === 'string' ? { group: d.group.slice(0, 80) } : {}) }))
      .slice(-MOST);
  } catch { made = []; }
  const save = () => { try { deps.write(`${JSON.stringify({ made }, null, 2)}\n`); } catch { /* memory still holds it */ } };
  return {
    /** Records a desktop Cowork just made. */
    add(space: number, group?: string): MadeDesktop {
      const d: MadeDesktop = { space, at: deps.now(), ...(group ? { group: group.slice(0, 80) } : {}) };
      made = [...made.filter((x) => x.space !== space), d].slice(-MOST);
      save();
      return d;
    },
    /** Whether Cowork made this desktop (the only kind it may remove). */
    owns: (space: number) => made.some((d) => d.space === space),
    /** The desktop made for a group, if any. */
    forGroup: (group: string) => made.find((d) => d.group === group) ?? null,
    forget(space: number) { made = made.filter((d) => d.space !== space); save(); },
    /** Drops desktops that no longer exist (the person removed them). */
    keepOnly(existing: ReadonlySet<number>) {
      const before = made.length;
      made = made.filter((d) => existing.has(d.space));
      if (made.length !== before) save();
    },
    list: (): readonly MadeDesktop[] => made,
    ids: (): ReadonlySet<number> => new Set(made.map((d) => d.space)),
  };
}

export type DesktopRegistry = ReturnType<typeof createDesktopRegistry>;
