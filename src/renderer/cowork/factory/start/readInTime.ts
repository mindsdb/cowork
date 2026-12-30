/* The longest a start may read before it asks the sidecar, in ms. The login
   shell, the CLI's version, the skill preview and the folder's preview each
   give up after about 10 seconds, so a start whose reads answer asks well
   within this. The Project's read has no limit of its own. */
export const START_READS_DEADLINE_MS = 60_000;

/* Answers as `reads` do, or fails once START_READS_DEADLINE_MS passed. A read
   that never answers would otherwise keep its start running, and Start off on
   every copy of the card. */
export async function readInTime<T>(reads: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('A read the start needs did not answer in time')), START_READS_DEADLINE_MS);
  });
  try {
    return await Promise.race([reads, late]);
  } finally {
    clearTimeout(timer);
  }
}
