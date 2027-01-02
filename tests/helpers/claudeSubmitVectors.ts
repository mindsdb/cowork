import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/* One of the vectors cowork-server's tests/factory/claude_submit_vectors.json
   holds, made with the reference rules: an input, its submitted text and its
   digest. */
export interface SubmitVector {
  readonly input: string;
  readonly submitted: string;
  readonly digest: string;
}

/* The vectors' file, a copy of cowork-server's, which the paired contract
   test (factory-contract.test.ts) compares with it byte for byte. */
export const SUBMIT_VECTORS_FILE = join(__dirname, '..', '..', 'src', 'shared', '__fixtures__', 'claude-submit-vectors.json');

function isVector(value: unknown): value is SubmitVector {
  if (typeof value !== 'object' || value === null) return false;
  const vector = value as Record<string, unknown>;
  return typeof vector.input === 'string' && typeof vector.submitted === 'string' && typeof vector.digest === 'string';
}

/* The shared vectors, read with JSON.parse: the file escapes a lone
   surrogate, which Vite's JSON import refuses. Throws on a file whose entries
   are not vectors, so a bad copy fails instead of testing less. */
export function readSubmitVectors(): readonly SubmitVector[] {
  const parsed: unknown = JSON.parse(readFileSync(SUBMIT_VECTORS_FILE, 'utf8'));
  if (!Array.isArray(parsed) || !parsed.every(isVector)) throw new Error(`${SUBMIT_VECTORS_FILE} needs a list of submit vectors`);
  return parsed;
}
