// Types for run-cases.mjs (the offline coverage test imports its pure helpers).
export function loadCases(name: string): Record<string, unknown>[];
export function skipReason(c: Record<string, unknown>): string;
export function eventPlayable(e: { kind: string; text?: string; target?: Record<string, unknown> }): boolean;
