// Types for persona.mjs (the offline coverage test imports it).
export interface PersonaAction { run: (h: unknown, ctx: Record<string, unknown>) => Promise<void>; background?: boolean }
export const PERSONA: [RegExp, (m: RegExpExecArray) => PersonaAction][];
export function personaAction(text?: string): PersonaAction | null;
export const FIELD_LABELS: string[];
