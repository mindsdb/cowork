import { untilServerStartSettles } from '../server-process';

/* How long a quit waits for the start it force-reaped. */
const START_SETTLE_CEILING_MS = 10_000;

/* Call in drainServerForQuit (app.ts) after forceReapServer. The reaped
   start's failure branch may still be restoring a factory backup
   (restore-guard.ts), so the quit waits for that start to settle, for at most
   START_SETTLE_CEILING_MS. Resolves at once when untilServerStartSettles()
   reports no start to wait for. */
export async function waitForReapedStartToSettle(): Promise<void> {
  const startSettles = untilServerStartSettles();
  if (startSettles === null) return;
  await Promise.race([startSettles, new Promise<void>((resolve) => setTimeout(resolve, START_SETTLE_CEILING_MS))]);
}
