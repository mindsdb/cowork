import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { HarnessSignInState } from '../../../../shared/factory-cli';
import { isMindsBaseUrl } from '../../../../shared/minds-endpoint';
import { onMindsHubCredentialChanged } from '../../../platform/host';
import { fetchHealth, fetchSettings } from '../../api';
import type { AccountSessionRead } from '../../hooks/useAccountUser';
import { providerValueToType } from '../../lib/settingsTransform';
import { useFactorySignIn } from './FactorySignIn';
import type { FactoryAccount } from './useFactoryAccount';

interface ProviderSettings {
  planningProvider?: string;
  codingProvider?: string;
  routerProvider?: string;
  openaiBaseUrl?: string;
  mindsApiKey?: string;
  routing?: { routerProvider?: string } | null;
}

interface ProviderHealth {
  status?: string;
  provider?: string;
  config_ready?: boolean;
  org_mode?: boolean;
}

type AntonRoute = 'account' | 'account_or_key' | 'unknown';
interface HostedAccount {
  session: AccountSessionRead;
  factoryAccount: FactoryAccount;
  route: AntonRoute;
}

const HostedAccountContext = createContext<HostedAccount>({
  session: { state: 'unknown' }, factoryAccount: 'unknown', route: 'unknown',
});

function hostedProvider(provider: string | undefined, settings: ProviderSettings): boolean {
  const type = providerValueToType(provider);
  return type === 'minds-cloud' || (type === 'openai-compatible' && isMindsBaseUrl(settings.openaiBaseUrl ?? ''));
}

/** Health reports the resolved planning role. The settings routing report
 * supplies the resolved router. Identical preferred providers resolve the same
 * way for all roles. A distinct coding preference has no resolved value in
 * these reports, so it cannot confirm a hosted route. */
function antonOnMindsHub(settings: ProviderSettings, health: ProviderHealth): boolean {
  if (health.org_mode === true) return true;
  if (!hostedProvider(health.provider, settings)) return false;
  const planning = providerValueToType(settings.planningProvider);
  const coding = providerValueToType(settings.codingProvider);
  const router = providerValueToType(settings.routerProvider);
  if (!planning || !coding || !router) return false;
  const resolvedRouter = settings.routing?.routerProvider;
  const hostedRouter = resolvedRouter ? hostedProvider(resolvedRouter, settings) : router === planning;
  return hostedRouter && (coding === planning || coding === router);
}

export function antonSignInRoute(settings: ProviderSettings | null, health: ProviderHealth): AntonRoute {
  if (!settings?.routerProvider || health.status !== 'ok' || !antonOnMindsHub(settings, health)) return 'unknown';
  // A configured key can run this route even when the SSO session is absent.
  return settings.mindsApiKey || health.config_ready !== false ? 'account_or_key' : 'account';
}

/** Use the settings and health responses from the same App refresh or save.
 * A read from an earlier account, organization or refresh cannot supply the
 * next menu's status. This starts no request of its own; useAntonRouteReread
 * does, where App reads nothing. */
export function useAntonSignInRoute() {
  const generation = useRef(0);
  const [route, setRoute] = useState<AntonRoute>('unknown');
  const begin = useCallback(() => {
    const version = ++generation.current;
    return (settings: ProviderSettings | null, health: ProviderHealth) => {
      if (version === generation.current) setRoute(antonSignInRoute(settings, health));
    };
  }, []);
  const invalidate = useCallback(() => { generation.current++; setRoute('unknown'); }, []);
  return { route, begin, invalidate };
}

/** Reads the route again at the two changes App's own refresh doesn't follow:
 * another account or organization, whose route the last one's can't stand in
 * for, and a new MindsHub credential in the local server, such as none once
 * the session ends. The second usually lands after the first, and only then
 * does health answer for the new account. */
export function useAntonRouteReread({ begin, invalidate }: Pick<ReturnType<typeof useAntonSignInRoute>, 'begin' | 'invalidate'>,
  session: AccountSessionRead, scope: string): void {
  const lastScope = useRef<string | null>(null);
  const reread = useCallback(async () => {
    const record = begin();
    const [settings, health] = await Promise.all([fetchSettings(), fetchHealth()]);
    record(settings, health ?? {});
  }, [begin]);
  useLayoutEffect(() => {
    if (session.state === 'unknown') return;
    const changed = lastScope.current !== null && lastScope.current !== scope;
    lastScope.current = scope;
    if (!changed) return;
    invalidate();
    void reread();
  }, [session.state, scope, invalidate, reread]);
  useEffect(() => onMindsHubCredentialChanged(() => { void reread(); }), [reread]);
}

export function HarnessAccountProvider({ children, session, factoryAccount, route }: HostedAccount & { children: ReactNode }) {
  const value = useMemo(() => ({ session, factoryAccount, route }), [session, factoryAccount, route]);
  return <HostedAccountContext.Provider value={value}>{children}</HostedAccountContext.Provider>;
}

const unavailable = async () => { throw new Error('Sign-in unavailable'); };

/** The menu re-evaluates expiry when it opens, even after an idle window
 * missed a token refresh. The provider shares no credentials with the menu. */
export function useHarnessAccountSignIn(): {
  mindsHub: HarnessSignInState; anton: HarnessSignInState; signIn: () => Promise<void>;
} {
  const { session, factoryAccount, route } = useContext(HostedAccountContext);
  const signIn = useFactorySignIn();
  const [openedAt] = useState(() => Date.now());
  const expired = session.state === 'signed_in' && session.expiresAt <= openedAt;
  // A startup refresh failure can yield no access token while a session
  // still owns Factory. An observed logout, in contrast, is definitive.
  const state = session.state === 'no_access_token'
    ? (factoryAccount === 'signed_out' ? 'signed_out' : 'unknown') : session.state;
  const mindsHub = !signIn || expired ? 'unknown' : state;
  const anton = route === 'unknown' || (route === 'account_or_key' && mindsHub === 'signed_out') ? 'unknown' : mindsHub;
  return { mindsHub, anton, signIn: signIn ?? unavailable };
}
