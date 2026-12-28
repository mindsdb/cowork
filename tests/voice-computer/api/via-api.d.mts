// Types for via-api.mjs (the eval port to computer-api.1).
export interface PortPick { macro: string; params?: Record<string, unknown>; place?: { app?: string } | null }
export interface PortCall { tool: string; args?: Record<string, unknown> }
export interface PortResult { ok: boolean; line: string; asks: boolean; calls: string[]; params?: Record<string, unknown> }
export interface PortDeps {
  call(call: PortCall, opts: { confirmed: boolean }): Promise<{ ok: boolean; verified?: boolean; line: string; ask?: string }>;
  map(): Promise<unknown>;
  windowFor(app: string): string | null;
  frontTitle(): string;
}
export function findElement(map: unknown, label: unknown, opts?: { roles?: Set<string> | null; within?: Set<string> | null }): { ref: string; label: string; role: string } | null;
export function findArea(map: unknown, area: unknown): { ref: string; kind: string; name?: string } | null;
export function createApiPort(deps: PortDeps): { ported(macro: string): boolean; step(pick: PortPick): Promise<PortResult | null> };
export function findField(map: unknown, words: unknown): { ref: string; label: string; role: string } | null;
export function findNth(map: unknown, nth: unknown, of?: unknown): { ref: string; label: string; role: string } | null;
export function recordedName(said: unknown, onScreen: unknown): string;
