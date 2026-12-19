/*
 * A coordinator go the Start box recorded but couldn't launch: a held
 * refusal (isHeldRefusal), such as a launch check that warns, leaves the go on
 * its ask. The coordinator's panel takes it up, so its Start launches that
 * same ask again through the start card's checks, and the Start box's next
 * Start in the project launches it rather than recording another go.
 */
import type { FactoryStartPick } from '../../../../shared/factory-contract';

export interface HeldCoordinatorStart {
  readonly askId: string;
  /* The pick the go recorded, which its launch takes again. */
  readonly pick: FactoryStartPick;
}

const held = new Map<string, HeldCoordinatorStart>();
const changes = new EventTarget();

export function heldCoordinatorStart(projectId: string): HeldCoordinatorStart | null {
  return held.get(projectId) ?? null;
}

export function holdCoordinatorStart(projectId: string, start: HeldCoordinatorStart): void {
  held.set(projectId, start);
  changes.dispatchEvent(new Event('change'));
}

/* Drops the held go once a launch of `askId` used it or refused it for good. */
export function releaseCoordinatorStart(projectId: string, askId: string): void {
  if (held.get(projectId)?.askId !== askId) return;
  held.delete(projectId);
  changes.dispatchEvent(new Event('change'));
}

export function onHeldCoordinatorStart(listener: () => void): () => void {
  changes.addEventListener('change', listener);
  return () => changes.removeEventListener('change', listener);
}
