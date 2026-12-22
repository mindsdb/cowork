// Types for checks.mjs (the offline coverage test imports it).
export type Check = (ctx: Record<string, unknown>, want: unknown) => Promise<{ ok: boolean | null; note?: string }>;
export const CHECKERS: Record<string, Check>;
export const FIELD_KEYS: Record<string, string>;
export function mirrored(titles: string[], prefix?: string): Record<string, string | boolean>;
export function score(ctx: Record<string, unknown>, expect?: Record<string, unknown>): Promise<{ success: boolean | null; checks: Record<string, boolean | null>; notes: Record<string, string> }>;
