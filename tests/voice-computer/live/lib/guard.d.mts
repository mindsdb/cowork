// Types for guard.mjs (the offline case-guard test imports it).
export interface WorldWindow { id: number; pid: number; spaces: number[]; on: boolean }
export interface World { spaces: number[]; active?: number; windows: WorldWindow[] }
export function readWorld(bin?: string): World;
export function worldChanges(before: World, after: World, ownerPids: Set<number>): string[];
export function ownerPidsOf(world: World, appPids: Set<number>): Set<number>;
export function appPidsNow(root: string): Set<number>;
