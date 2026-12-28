// Types for accuracy.mjs (the eval port's test imports it).
export function needOf(expect: { macro?: string; params?: Record<string, unknown> } | undefined): [string, unknown] | null;
export function found(map: unknown, need: [string, unknown] | null): boolean;
