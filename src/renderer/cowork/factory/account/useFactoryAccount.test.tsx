import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FactoryAccountState } from '../../../../shared/factory-account';
import { host } from '../../../platform/host';
import { fakeFactoryAccount } from '../../../../../tests/helpers/factoryAccount';
import { factoryFooterReconnecting, factorySignedOut, setFactoryServiceAnswering, useFactoryAccessReturns, useFactoryAccount,
  useFactorySignedOut, type FactoryAccount } from './useFactoryAccount';
import { FactorySignInProvider, SignedOutInboxLine, SignInLine } from './FactorySignIn';

const { diagnostic } = vi.hoisted(() => ({ diagnostic: vi.fn() }));
vi.mock('../../../../shared/diagnostics', async (importActual) => ({
  ...await importActual<typeof import('../../../../shared/diagnostics')>(), diagnostic,
}));

function Probe() {
  return <p data-testid="account">{useFactoryAccount()}</p>;
}
const shown = () => screen.getByTestId('account').textContent;

describe("the window's Factory account state", () => {
  it('is unknown until main answers, then follows each push', async () => {
    const account = fakeFactoryAccount('signed_out');
    Object.assign(host, account.host);
    render(<Probe />);
    expect(shown()).toBe('unknown');
    expect(await screen.findByText('signed_out')).toBeTruthy();
    act(() => account.push('signed_in'));
    expect(shown()).toBe('signed_in');
  });

  it('keeps a push that lands before the read answers, over the older answer', async () => {
    let answer!: (state: FactoryAccountState) => void;
    const account = fakeFactoryAccount(null);
    Object.assign(host, account.host, {
      getFactoryAccountState: () => new Promise<FactoryAccountState>(resolve => { answer = resolve; }),
    });
    render(<Probe />);
    act(() => account.push('signed_in'));
    await act(async () => { answer('signed_out'); });
    expect(shown()).toBe('signed_in');
  });

  it('stays unknown where main gives no state, as on the web or an older shell', async () => {
    const account = fakeFactoryAccount(null);
    Object.assign(host, account.host);
    render(<Probe />);
    await act(async () => {});
    expect(account.host.getFactoryAccountState).toHaveBeenCalledOnce();
    expect(shown()).toBe('unknown');
  });

  it('logs a failed read and stays unknown', async () => {
    Object.assign(host, fakeFactoryAccount(null).host, {
      getFactoryAccountState: vi.fn(async () => { throw new Error('bridge gone'); }),
    });
    render(<Probe />);
    await act(async () => {});
    expect(shown()).toBe('unknown');
    expect(diagnostic).toHaveBeenCalledWith('renderer.factory', 'WARNING', 'factory_account_read_failed', expect.any(Error));
  });

  it('reads again for a reader that mounts after every earlier one left', async () => {
    const account = fakeFactoryAccount('signed_in');
    Object.assign(host, account.host);
    const first = render(<Probe />);
    expect(await screen.findByText('signed_in')).toBeTruthy();
    first.unmount();
    account.push('signed_out');
    render(<Probe />);
    expect(shown()).toBe('unknown');
    expect(await screen.findByText('signed_out')).toBeTruthy();
    expect(account.host.getFactoryAccountState).toHaveBeenCalledTimes(2);
  });
});

/* A read that failed while access was gone reads again on this count
   (useHostedPreflight, useStartPrefill). */
describe("the count of Factory's access coming back", () => {
  function Returns() {
    return <><p data-testid="account">{useFactoryAccount()}</p><p data-testid="returns">{useFactoryAccessReturns()}</p></>;
  }
  const returns = () => Number(screen.getByTestId('returns').textContent);

  it("moves when Cowork's service answers after a gap and when main says signed in after signed out, and at nothing else", async () => {
    const account = fakeFactoryAccount('signed_in');
    Object.assign(host, account.host);
    render(<Returns />);
    expect(await screen.findByText('signed_in')).toBeTruthy();
    const start = returns();

    act(() => setFactoryServiceAnswering(true));
    act(() => account.push('signed_in'));
    expect(returns()).toBe(start);

    act(() => setFactoryServiceAnswering(false));
    expect(returns()).toBe(start);
    act(() => setFactoryServiceAnswering(true));
    expect(returns()).toBe(start + 1);

    act(() => account.push('signed_out'));
    expect(returns()).toBe(start + 1);
    act(() => account.push('signed_in'));
    expect(returns()).toBe(start + 2);
  });

  it('stays put when main first answers signed in, after not known yet', async () => {
    const account = fakeFactoryAccount('signed_in');
    Object.assign(host, account.host);
    render(<Returns />);
    const start = returns();
    expect(await screen.findByText('signed_in')).toBeTruthy();
    expect(returns()).toBe(start);
  });
});

describe("the side bar footer's Reconnecting line", () => {
  const down = { stale: true, failed: false };
  const firstReadFailed = { stale: false, failed: true };
  const fine = { stale: false, failed: false };
  it.each<[string, { stale: boolean; failed: boolean }, boolean, FactoryAccount, boolean]>([
    ['a dropped stream while signed in', down, true, 'signed_in', true],
    ['a failed first read while signed in', firstReadFailed, true, 'signed_in', true],
    ['a dropped stream before main answers', down, true, 'unknown', true],
    ['a dropped stream while signed out', down, true, 'signed_out', false],
    ['a failed first read while signed out', firstReadFailed, true, 'signed_out', false],
    ["Cowork's service down while signed out", fine, false, 'signed_out', true],
    ["Cowork's service down while signed in", fine, false, 'signed_in', true],
    ['nothing wrong', fine, true, 'signed_in', false],
  ])('%s', (_case, load, serverOnline, account, reconnecting) => {
    expect(factoryFooterReconnecting(load, serverOnline, account)).toBe(reconnecting);
  });
});

describe('the signed-out rule every Sign in follows', () => {
  afterEach(() => { act(() => setFactoryServiceAnswering(true)); });

  it.each<[FactoryAccount, boolean, boolean]>([
    ['signed_out', true, true],
    ['signed_out', false, false],
    ['signed_in', true, false],
    ['signed_in', false, false],
    ['unknown', true, false],
    ['unknown', false, false],
  ])('reads %s with the service answering %s as signed out: %s', (account, answering, signedOut) => {
    expect(factorySignedOut(account, answering)).toBe(signedOut);
  });

  it("drops while Cowork's service doesn't answer and comes back once it does, while main still says signed out", async () => {
    const account = fakeFactoryAccount('signed_out');
    Object.assign(host, account.host);
    function SignedOutProbe() {
      return <p data-testid="signed-out">{String(useFactorySignedOut())}</p>;
    }
    render(<SignedOutProbe />);
    const signedOut = () => screen.getByTestId('signed-out').textContent;
    await waitFor(() => expect(signedOut()).toBe('true'));
    act(() => setFactoryServiceAnswering(false));
    expect(signedOut()).toBe('false');
    act(() => setFactoryServiceAnswering(true));
    expect(signedOut()).toBe('true');
    act(() => account.push('signed_in'));
    expect(signedOut()).toBe('false');
  });
});

describe("the signed-out lines' Sign in", () => {
  it("runs the sign-in App hands down, the newest one at each click", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<FactorySignInProvider signIn={first}><SignedOutInboxLine /></FactorySignInProvider>);
    expect(screen.getByRole('status').textContent).toContain('Signed out of Cowork. Sign in to see your work items.');
    rerender(<FactorySignInProvider signIn={second}><SignedOutInboxLine /></FactorySignInProvider>);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });

  it('offers no Sign in where the window cannot sign in', () => {
    render(<FactorySignInProvider><SignInLine text="Sign in to Cowork to create a work item." /></FactorySignInProvider>);
    expect(screen.getByRole('status').textContent).toBe('Sign in to Cowork to create a work item.');
    expect(screen.queryByRole('button')).toBeNull();
  });
});
