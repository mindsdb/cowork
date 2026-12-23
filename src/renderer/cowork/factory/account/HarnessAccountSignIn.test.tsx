import { act, render, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FactorySignInProvider } from './FactorySignIn';
import { antonSignInRoute, HarnessAccountProvider, useAntonSignInRoute, useHarnessAccountSignIn } from './HarnessAccountSignIn';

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
