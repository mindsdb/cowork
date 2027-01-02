import { buildKind } from './cowork-home';
import { devRun } from './dev-run';
import { keychainServiceName } from './channels';

// keytar is a native module: an eager top-level import forces every consumer
// of this file (even one that never touches the keychain) to load that native
// binding at module-load time, which fails on Linux CI without libsecret.
// Load it lazily so importing this module (directly or transitively) stays
// safe everywhere; the native module only loads when a caller opens the store.
async function importKeytar() {
  return (await import('keytar')).default;
}

type Keytar = Awaited<ReturnType<typeof importKeytar>>;

const CHECK_SERVICE = keychainServiceName('cowork-store-check', buildKind(), devRun());

let loaded: Promise<Keytar> | null = null;
let opened: Promise<Keytar> | null = null;

/** keytar, imported once and shared, so calls that start together all use the same module. */
function loadKeytar(): Promise<Keytar> {
  loaded ??= importKeytar().catch((err: unknown) => {
    loaded = null;
    throw err;
  });
  return loaded;
}

/**
 * keytar, once the computer's password store is open.
 *
 * A Linux password store that doesn't exist yet, or is locked, asks the user
 * for its password. When several calls ask together it answers only the
 * first, and keytar waits for the others forever, each on one of the few
 * threads that all file access shares. So the first caller of a run writes one
 * entry, which asks at most once, and every other caller waits for it. A
 * cancel throws here, and for the rest of the run, without asking again.
 */
export async function openPasswordStore(): Promise<Keytar> {
  const keytar = await loadKeytar();
  if (process.platform !== 'linux') return keytar;
  opened ??= keytar.setPassword(CHECK_SERVICE, 'open', 'yes').then(() => keytar);
  return opened;
}
