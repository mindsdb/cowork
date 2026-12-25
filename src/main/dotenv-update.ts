/* Settings, sign-in and sign-out update the same account dotenv. A Windows
 * rename can yield while a reader holds the file open, so queue the read as
 * well as the write. Each caller then edits the previous caller's result. A
 * dotenv another account wrote into a home an older build left open reads as
 * none (`readOwnTextFileSync`), so its lines never reach the user's own file,
 * and the write replaces it. One whose owner Cowork could not check, as where
 * Windows could not report it or the Linux mount table could not be read, may
 * be the user's own, so the update rejects with `OwnerUnread` and writes
 * nothing, which leaves every line of it as it is. */
import * as fs from 'fs';
import * as path from 'path';
import { readOwnTextFileSync, writeEnvFileAtomic } from './private-files';

const pending = new Map<string, Promise<void>>();

/* One file reached through a linked folder and through its real one must share
 * a queue, so the key is the folder's real path plus the file's name. A folder
 * that can't be resolved yet keys on its path as written; the write there then
 * reports its own error. */
function queueKey(file: string): string {
  try {
    return path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
  } catch {
    return file;
  }
}

export async function updateEnvFile(
  envPath: string,
  transform: (existing: string | null) => string | null,
): Promise<void> {
  const file = path.resolve(envPath);
  const key = queueKey(file);
  const previous = pending.get(key);
  const run = async () => {
    const content = transform(readOwnTextFileSync(file));
    if (content !== null) await writeEnvFileAtomic(file, content);
  };
  const current = previous ? previous.then(run, run) : run();
  pending.set(key, current);
  try {
    await current;
  } finally {
    if (pending.get(key) === current) pending.delete(key);
  }
}
