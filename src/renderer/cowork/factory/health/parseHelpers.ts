/*
 * The checks Factory's parsers share: Factory health's (coverage.ts,
 * snapshot.ts) and the Project settings rows' (projectSettings/). Each throws
 * MalformedBody on a value that doesn't match, and each parser turns that into
 * its own "doesn't match the contract" answer.
 */

export class MalformedBody extends Error {}

/** A plain object, never an array or null. */
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new MalformedBody();
  return value as Record<string, unknown>;
}

/** One of `allowed`, as the same string. */
export function oneOf<T extends string>(allowed: readonly T[], value: unknown): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) throw new MalformedBody();
  return value as T;
}

/** A non-empty string. */
export function text(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new MalformedBody();
  return value;
}

/** A non-negative safe integer, such as a count or a limit. */
export function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new MalformedBody();
  return value;
}
