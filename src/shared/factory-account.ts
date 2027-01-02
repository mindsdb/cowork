/*
 * Whether the window's Factory has an account, as desktop main decides it.
 * Factory is signed in while main names a Factory account for the store the
 * session resolves to: the test that sets the sidecar's owner and that
 * stamps the signed-in assertion (factoryEditScope in
 * src/main/server-process.ts). Main answers the state on
 * IPC.FACTORY_ACCOUNT_STATE_GET and pushes each recomputation on
 * IPC.FACTORY_ACCOUNT_CHANGED (src/main/factory/account-state.ts).
 */
export const FACTORY_ACCOUNT_STATES = ['signed_in', 'signed_out'] as const;

export type FactoryAccountState = typeof FACTORY_ACCOUNT_STATES[number];

/* Whether `value` is a state this build knows. A shell older or newer than
   the window's UI can send something else, which the window reads as not
   known. */
export function isFactoryAccountState(value: unknown): value is FactoryAccountState {
  return FACTORY_ACCOUNT_STATES.some(state => state === value);
}
