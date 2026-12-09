/*
 * When a receipted write's bytes reached the pty. node-pty's UnixTerminal
 * write() only queues the bytes in its CustomWriteStream (`_writeStream`),
 * which hands them to the pty's fd from the event loop and keeps the rest in
 * `_writeQueue` while the kernel's buffer is full. A receipt stamped right
 * after write() could come before the bytes reach `claude`, and Cowork's
 * Enter gap would start too early. So the pty host stamps a receipt only once
 * the queue is empty, and answers null when the write's expiresAt passes
 * first. These are node-pty's private fields; pty-write-drain.test.ts pins
 * them against the installed lib/unixTerminal.js. A pty without them, such
 * as a test's fake, counts as drained at once, in the same tick.
 */

interface QueuedWrites {
  readonly _writeStream?: { readonly _writeQueue?: unknown };
}

const POLL_MS = 2;

/* How many writes node-pty still holds for the pty, or 0 when it doesn't
   say. */
function queuedWrites(pty: unknown): number {
  const queue = (pty as QueuedWrites | null)?._writeStream?._writeQueue;
  return Array.isArray(queue) ? queue.length : 0;
}

/* Answers a receipted write. `wrote` is the host's result for the write: a
   time when the pty took it, false when it took none, or null when it threw.
   A time waits for node-pty's queue to drain, then answers the time it
   drained, or null when `expiresAt` (ms since the epoch) passes first. Every
   other result answers at once. */
export function receiptWhenDrained(
  pty: unknown,
  wrote: string | false | null,
  expiresAt: number,
  answer: (writtenAt: string | false | null) => void,
  now: () => number = Date.now,
): void {
  if (wrote === false || wrote === null) {
    answer(wrote);
    return;
  }
  const check = () => {
    if (queuedWrites(pty) === 0) answer(new Date(now()).toISOString());
    else if (now() >= expiresAt) answer(null);
    else setTimeout(check, POLL_MS);
  };
  check();
}
