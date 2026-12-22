// Types for stages.mjs (the offline coverage test imports it).
export interface Stage { title: string; skip?: string; needs?: string; build?: (h: unknown, ctx: Record<string, unknown>) => Promise<void> }
export const STAGES: Record<string, Stage>;
export const NEEDS_SECOND_DESKTOP: RegExp;
export const WORK_EMAIL: string;
export function stageFacts(ctx: Record<string, unknown>): Promise<{ tabs: number; front_app: string; front_title: string }>;
export function raiseOwn(h: unknown, ctx: Record<string, unknown>, app: string): Promise<void>;
