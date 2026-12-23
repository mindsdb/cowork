/*
 * The sidecar's answer to a message, for a fake sidecar that keeps
 * cowork-server's own rule: the row for the writer's Agents row and the
 * posted screen read in
 * src/main/factory/__fixtures__/writer-answers.json. cowork-server holds the
 * same bytes in tests/factory/fixtures/writer-answers.json, where its
 * test_writer_answers.py checks its `writer_answer` against every row, and
 * send-queue.sidecar.test.ts compares the two files.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { TypingHarness } from '../../src/main/factory/terminal-typing';
import type { TrayScreenRead } from '../../src/shared/factory-contract';

export const WRITER_ANSWERS_FILE = join(__dirname, '..', '..', 'src', 'main', 'factory', '__fixtures__', 'writer-answers.json');

/* The parts of the writer's Agents row the sidecar's answer reads. */
export interface WriterRow {
  readonly state: string;
  /* Whether a needs_you writer's turn ended under its ask. */
  readonly idle_under_ask: boolean;
  /* How many asks the writer waits on. */
  readonly blocking_asks: number;
  readonly watch_level: string;
  readonly watch_cause: string | null;
  /* Whether a usage limit's reset time is still ahead (`open`) or has
     passed, or null for a row that names none. */
  readonly limit: 'open' | 'passed' | null;
}

interface AnswerRow extends WriterRow {
  readonly name: string;
  readonly harness: TypingHarness;
  readonly turn: TrayScreenRead['turn'];
  readonly box: NonNullable<TrayScreenRead['box']> | null;
  readonly answer: 'idle' | 'working' | 'needs_you' | 'no_input_state' | 'stopped';
}

/* An idle writer that waits on no ask, whose hooks reach the sidecar. */
export const IDLE_WRITER: WriterRow = {
  state: 'idle', idle_under_ask: false, blocking_asks: 0, watch_level: 'full', watch_cause: null, limit: null,
};

/* What the sidecar's answer does to a message, as the answer's fields. */
export type WriterOutcome =
  | { readonly delivered: 'to_type'; readonly reason: null; readonly writer_state: 'idle' | 'working' }
  | { readonly delivered: 'queued'; readonly reason: 'needs_you' | 'no_input_state' | 'stopped'; readonly writer_state: null };

const keyOf = (harness: string, writer: WriterRow, turn: string | null, box: string | null) => JSON.stringify([
  harness, writer.state, writer.idle_under_ask, writer.blocking_asks, writer.watch_level, writer.watch_cause, writer.limit, turn, box,
]);
const ANSWERS = new Map((JSON.parse(readFileSync(WRITER_ANSWERS_FILE, 'utf8')) as readonly AnswerRow[])
  .map((row) => [keyOf(row.harness, row, row.turn, row.box), row.answer] as const));

/* What the sidecar does with a message to the writer over the posted
   screen, the user's Send now when `sendNow`, as cowork-server's
   `queue_outcome` reads the answer. A row the table doesn't hold throws, so
   no test runs on a guess. */
export function writerOutcome(harness: TypingHarness, writer: WriterRow, screen: TrayScreenRead | null, sendNow: boolean): WriterOutcome {
  const key = keyOf(harness, writer, screen?.turn ?? null, screen?.box ?? null);
  const answer = ANSWERS.get(key);
  if (answer === undefined) throw new Error(`writer-answers.json holds no row for ${key}`);
  if (answer === 'idle') return { delivered: 'to_type', reason: null, writer_state: 'idle' };
  if (answer === 'working' || (sendNow && answer === 'no_input_state')) return { delivered: 'to_type', reason: null, writer_state: 'working' };
  return { delivered: 'queued', reason: answer, writer_state: null };
}
