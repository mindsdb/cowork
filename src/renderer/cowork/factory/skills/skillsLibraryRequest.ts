import { useEffect, useSyncExternalStore } from 'react';

import { useSkills, type CoworkSkill } from '../../lib/skillsStore';

/* The skill a Factory view asked Cowork's Skills page to open, by label.
   Factory sets it just before App navigates to the Skills page, and the page
   opens that skill once its list has loaded, so a page that mounts with the
   request and one already on screen both pick it up. */
let requested: string | null = null;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

/** Asks the Skills page to open the skill with this label; no label clears the ask. */
export function requestSkillsLibrarySkill(label?: string | null): void {
  requested = label || null;
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const snapshot = () => requested;

/**
 * Opens the requested skill on the Skills page: `select` gets the catalogue's
 * own entry once a loaded list holds it. A loaded list without it drops the
 * ask, so a skill deleted meanwhile never opens later by surprise.
 */
export function useRequestedSkill(select: (skill: CoworkSkill) => void): void {
  const label = useSyncExternalStore(subscribe, snapshot, snapshot);
  const { skills, catalogueStatus } = useSkills();
  useEffect(() => {
    if (!label || catalogueStatus !== 'loaded' || !Array.isArray(skills)) return;
    const skill = skills.find((entry) => entry.label === label);
    requestSkillsLibrarySkill(null);
    if (skill) select(skill);
  }, [label, skills, catalogueStatus, select]);
}
