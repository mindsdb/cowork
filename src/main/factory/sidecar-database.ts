import * as os from 'os';
import * as path from 'path';

/* cowork-server's own home when COWORK_HOME is unset
   (cowork.common.paths._DEFAULT_HOME, ~/.cowork). */
const SIDECAR_DEFAULT_HOME_DIR = '.cowork';
const DATABASE_FILE = 'cowork.db';
/* The form orgStoreEnv (account-data.ts) writes: `sqlite:///` and an absolute
   path, which makes `sqlite:////Users/...`. */
const SQLITE_URI_PREFIX = 'sqlite:///';

/*
 * The SQLite file a sidecar spawned with `env` opens, or null when the guard
 * must leave the store alone.
 *
 * cowork-server's DatabaseSettings reads DATABASE_URI from its environment and
 * otherwise opens `<cowork_home()>/cowork.db`, where cowork_home() is
 * COWORK_HOME or ~/.cowork. The funnel's spawn environment already carries this
 * start's account root (sidecarEnvForSession) and organization stores
 * (orgStoreEnv), so reading that same object names the database this start's
 * sidecar opens and no other.
 *
 * The path comes from the spawn environment only: its DATABASE_URI, else its
 * COWORK_HOME, or ~/.cowork when COWORK_HOME is unset. When that environment
 * has no DATABASE_URI, the sidecar can still open another database in two
 * ways the guard never sees:
 * - DATABASE_URI_FILE in the spawn environment names a file that holds the
 *   URI, and cowork-server reads it ahead of every .env file
 *   (cowork/common/settings/secret_files.py).
 * - A .env file can set DATABASE_URI: `<COWORK_HOME>/.env`, a `.env` in the
 *   sidecar's working directory (the server checkout in a dev run), the `.env`
 *   that cowork/cli.py finds at or above the checkout's cowork/ folder, and
 *   `~/.anton/.env` when COWORK_HOME is unset.
 * In both cases this function still names `<COWORK_HOME>/cowork.db`, a file
 * the sidecar doesn't open. A failed start then restores nothing: the
 * sidecar's backup sits beside the database it opened, and the guard looks
 * only for a `<COWORK_HOME>/cowork.db.factory-backup` written at or after the
 * start. A successful start deletes `<COWORK_HOME>/cowork.db.factory-backup`,
 * the backup of a store that start didn't open, and leaves the opened
 * database's backup in place.
 *
 * Null for anything that is not a plain absolute SQLite path: another kind of
 * database, an in-memory one, a relative path (the sidecar resolves it against
 * its own working directory), or a URI with a query or percent-escapes, which
 * SQLAlchemy's make_url reads differently from the literal text. With null the
 * guard watches no file: a failed start restores nothing, and a successful
 * start deletes no backup.
 */
export function sidecarDatabasePath(env: NodeJS.ProcessEnv): string | null {
  const uri = env.DATABASE_URI;
  if (uri !== undefined) return sqliteFile(uri);
  const home = env.COWORK_HOME || path.join(os.homedir(), SIDECAR_DEFAULT_HOME_DIR);
  return path.isAbsolute(home) ? path.join(home, DATABASE_FILE) : null;
}

function sqliteFile(uri: string): string | null {
  if (!uri.startsWith(SQLITE_URI_PREFIX)) return null;
  const file = uri.slice(SQLITE_URI_PREFIX.length);
  return path.isAbsolute(file) && !/[?%]/.test(file) ? file : null;
}
