// Types for kinds.mjs (the live harness's action kinds and its self-check).
export const ACTION_KINDS: Set<string>;
export const API_KIND: Record<string, string | null>;
export function apiKind(tool: string): string | null;
export function kindSelfCheck(input: { checks?: Record<string, unknown>; events?: Array<{ kind: string }>; dispatched?: number }): string[];
