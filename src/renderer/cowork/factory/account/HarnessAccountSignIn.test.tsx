import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccountSessionRead } from '../../hooks/useAccountUser';
import { FactorySignInProvider } from './FactorySignIn';
import { antonSignInRoute, HarnessAccountProvider, useAntonRouteReread, useAntonSignInRoute, useHarnessAccountSignIn } from './HarnessAccountSignIn';

const reads = vi.hoisted(() => ({ fetchSettings: vi.fn(), fetchHealth: vi.fn() }));
vi.mock('../../api', () => reads);
const credential = vi.hoisted(() => ({ changed: () => {}, stop: vi.fn() }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  onMindsHubCredentialChanged: (listener: () => void) => { credential.changed = listener; return credential.stop; },
}));

const roles = { planningProvider: 'minds-cloud', codingProvider: 'minds-cloud', routerProvider: 'minds-cloud' };
type AccountProps = Omit<ComponentProps<typeof HarnessAccountProvider>, 'children'>;
const signedOut: AccountProps = {
  session: { state: 'signed_out' },
  route: 'account',
  factoryAccount: 'signed_out',
};

function Rows() {
  const { mindsHub, anton, signIn } = useHarnessAccountSignIn();
  return <><p>{mindsHub} / {anton}</p>{mindsHub === 'signed_out' && <button onClick={signIn}>Sign in</button>}</>;
}

function show(props: AccountProps, signIn = vi.fn()) {
  return render(<FactorySignInProvider signIn={signIn}>
    <HarnessAccountProvider {...props}><Rows /></HarnessAccountProvider>
  </FactorySignInProvider>);
}

describe('the hosted harness sign-ins', () => {
  it('opens Cowork SSO for a confirmed signed-out account', async () => {
    const signIn = vi.fn();
    show(signedOut, signIn);
    expect(screen.getByText('signed_out / signed_out')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(signIn).toHaveBeenCalledOnce();
  });

  it('shows the active account on both rows when all Anton roles resolve to MindsHub', () => {
    show({ ...signedOut, session: { state: 'signed_in', expiresAt: Date.now() + 30_000 } });
    expect(screen.getByText('signed_in / signed_in')).toBeTruthy();
  });

  it('shows an observed logout even while Factory still has the previous owner and provider settings are pending', () => {
    show({ ...signedOut, factoryAccount: 'signed_in', route: 'unknown' });
    expect(screen.getByText('signed_out / unknown')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  it('keeps only Anton inconclusive when a MindsHub key could serve it without SSO', () => {
    show({ ...signedOut, route: 'account_or_key' });
    expect(screen.getByText('signed_out / unknown')).toBeTruthy();
  });

  it.each([
    { factoryAccount: 'signed_in', session: { state: 'no_access_token' } },
    { session: { state: 'unknown' } },
    { session: { state: 'signed_in', expiresAt: 1 } },
  ] satisfies Partial<AccountProps>[])('keeps an inconclusive session unknown (%j)', fields => {
    show({ ...signedOut, ...fields });
    expect(screen.getByText('unknown / unknown')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  const health = { status: 'ok', provider: 'minds_cloud', config_ready: false };
  it.each([
    { ...roles, codingProvider: 'anthropic' },
    { ...roles, routing: { routerProvider: 'openai' } },
    null,
  ])('keeps a mixed, provider-key or unresolved Anton route unknown (%j)', settings => {
    expect(antonSignInRoute(settings, health)).toBe('unknown');
  });

  it('ignores late answers across a scope change or a newer refresh', () => {
    const { result } = renderHook(useAntonSignInRoute);
    const first = result.current.begin();
    act(() => first(roles, health));
    expect(result.current.route).toBe('account');
    act(() => result.current.invalidate());
    act(() => first(roles, health));
    expect(result.current.route).toBe('unknown');
    const older = result.current.begin();
    const newest = result.current.begin();
    act(() => newest(roles, { ...health, config_ready: true }));
    act(() => older(roles, health));
    expect(result.current.route).toBe('account_or_key');
  });
});

describe("Anton's route after App's own reads", () => {
  const health = { status: 'ok', provider: 'minds_cloud', config_ready: true };
  const live: AccountSessionRead = { state: 'signed_in', expiresAt: Date.now() + 60_000 };
  beforeEach(() => {
    credential.stop.mockReset();
    reads.fetchSettings.mockReset().mockResolvedValue(roles);
    reads.fetchHealth.mockReset().mockResolvedValue(health);
  });

  /* App's wiring: one route, which its refresh records, and the re-read. */
  function useRoute({ session, scope }: { session: AccountSessionRead; scope: string }) {
    const anton = useAntonSignInRoute();
    useAntonRouteReread(anton, session, scope);
    return anton;
  }

  it('follows a session that ends while the app is open to a route that needs the account', async () => {
    const { result, rerender, unmount } = renderHook(useRoute, { initialProps: { session: { state: 'unknown' }, scope: 'signed-out' } as Parameters<typeof useRoute>[0] });
    rerender({ session: live, scope: 'u1:org' });
    // The first account names the scope. App's own refresh reads its route.
    expect(reads.fetchHealth).not.toHaveBeenCalled();
    act(() => result.current.begin()(roles, health));
    expect(result.current.route).toBe('account_or_key');
    // A silent refresh reads the token again and changes nothing.
    rerender({ session: { state: 'unknown' }, scope: 'u1:org' });
    rerender({ session: live, scope: 'u1:org' });
    expect(reads.fetchHealth).not.toHaveBeenCalled();
    expect(result.current.route).toBe('account_or_key');

    // The window hears of the logout before the local server drops the credential.
    rerender({ session: { state: 'signed_out' }, scope: 'signed-out' });
    expect(result.current.route).toBe('unknown');
    await waitFor(() => expect(result.current.route).toBe('account_or_key'));
    reads.fetchHealth.mockResolvedValue({ ...health, config_ready: false });
    await act(async () => credential.changed());
    expect(result.current.route).toBe('account');
    expect(reads.fetchSettings).toHaveBeenCalledTimes(2);
    unmount();
    expect(credential.stop).toHaveBeenCalledOnce();
  });

  it("drops the last account's late answer", async () => {
    let finish!: (value: typeof health) => void;
    reads.fetchHealth.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { result, rerender } = renderHook(useRoute, { initialProps: { session: live, scope: 'u1:org' } });
    act(() => credential.changed());
    reads.fetchHealth.mockResolvedValue({ ...health, config_ready: false });
    rerender({ session: live, scope: 'u2:org' });
    await waitFor(() => expect(result.current.route).toBe('account'));
    await act(async () => finish(health));
    expect(result.current.route).toBe('account');
  });
});
