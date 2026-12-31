// The MindsHub sign-in sequence behind MINDSHUB_FINALIZE, pulled out of app.ts
// so its order can be tested. app.ts wires the real calls in.

import { diagnostic } from '../shared/diagnostics';
import type { SelectedOrgResult } from './minds-auth';
import type { SignOutFlushWait } from './sign-out-restart';
import { logIfSlow } from './slow-step';

export interface FinalizeSignInDeps {
  selectOrganization: () => Promise<SelectedOrgResult>;
  /** The store root this session resolves to, whatever the sidecar is on. */
  sessionStoreRoot: () => string;
  isSidecarUp: () => boolean;
  /** `ensureSidecarOnCurrentAccountRoot`: false when it could not be moved. */
  moveSidecar: () => Promise<boolean>;
  /** Bounded wait for a sign-out's own sidecar restart. */
  awaitSignOutFlush: () => Promise<SignOutFlushWait>;
  commit: () => Promise<{ dataRootChanged: boolean }>;
  /** Whether this account has accepted the terms, so a reload enters the app. */
  hasTermsConsent: () => boolean;
  reloadWindows: () => void;
}

export type FinalizeSignInResult =
  | { ok: true; organization: SelectedOrgResult['organization'] }
  | { ok: false; reason: string };

/**
 * Select the organization, move the sidecar onto its stores, commit.
 *
 * The organization comes first because it is half of what decides the stores.
 * Moving the sidecar before it restarted the server once for the account and
 * again for the organization, with the person waiting out both.
 */
export async function finalizeSignIn(deps: FinalizeSignInDeps): Promise<FinalizeSignInResult> {
  const storesBefore = deps.sessionStoreRoot();
  let selected: SelectedOrgResult;
  let moved: boolean;
  try {
    selected = await logIfSlow('mindshub_finalize_slow_selecting_an_organization', deps.selectOrganization);
  } finally {
    // Even when the selection fails: the session is signed in by now, and must
    // not be left served by the previous account's database.
    moved = await moveOntoSessionStores(deps);
  }
  if (!moved) {
    diagnostic("main.app", "ERROR", "mindshub_finalize_could_not_move_the_sidecar_onto_this_account_root", '[mindshub:finalize] could not move the sidecar onto this account root');
    return { ok: false, reason: 'Could not open this account\'s data. Restart Cowork and try again.' };
  }
  if (!selected.token) {
    diagnostic("main.app", "ERROR", "mindshub_finalize_could_not_select_an_organization", '[mindshub:finalize] could not select an organization:', selected.error);
    return { ok: false, reason: selected.error || 'Could not select a MindsHub organization.' };
  }
  try {
    const { dataRootChanged } = await logIfSlow('mindshub_finalize_slow_committing_the_sign_in', deps.commit);
    // The renderer reloads itself for a change of account, but cannot see the
    // stores move to another organization. Not before the terms are accepted:
    // onboarding saves that once this returns, and a reload would drop the save
    // and send the person back to sign in.
    if ((dataRootChanged || deps.sessionStoreRoot() !== storesBefore) && deps.hasTermsConsent()) {
      deps.reloadWindows();
    }
  } catch (err) {
    diagnostic("main.app", "ERROR", "mindshub_finalize_commitmindssignin_failed", '[mindshub:finalize] commitMindsSignIn failed:', err);
    return { ok: false, reason: `Failed to save MindsHub settings: ${(err as Error | null)?.message || err}` };
  }
  // The organization the presented token names. The ranking asks for one and
  // the entitlement hunt can still move it, but never past an explicit pick, so
  // onboarding names this rather than what it requested.
  return { ok: true, organization: selected.organization };
}

async function moveOntoSessionStores(deps: FinalizeSignInDeps): Promise<boolean> {
  // A sign-out replies before its sidecar restart ends, so signing the next
  // person in can find it still running. A sidecar mid-start cannot be moved,
  // and that restart would also take down one this credential was pushed to.
  // Bounded: past the limit, the move below decides.
  if (await deps.awaitSignOutFlush() === 'timeout') {
    diagnostic("main.app", "WARNING", "mindshub_finalize_sign_out_sidecar_restart_still_running_continuing", '[mindshub:finalize] sign-out sidecar restart still running; continuing');
  }
  // With no sidecar up there is nothing to move: the commit starts one.
  if (!deps.isSidecarUp()) return true;
  return logIfSlow('mindshub_finalize_slow_moving_the_sidecar_onto_this_account_root', deps.moveSidecar);
}
