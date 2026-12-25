/*
 * The GitHub host each of the user's GitHub accounts reaches. The account's
 * saved base URL names it, read the way cowork-server's github_host
 * (cowork/coding/integrations.py) reads it: `base_url`, else `url`, else
 * github.com, and only an https URL names a host. Any host but github.com is
 * a GitHub Enterprise Server. The accounts list leaves the URL out, so each
 * account's own read (GET /connectors/connections/{engine}/{name}) gives it.
 */
import { fetchDatasources, fetchSavedConnection, type ConnectorConnection } from '../../api';

export const GITHUB_HOST = 'github.com';

/** The host a GitHub account's saved fields name, or null when its URL isn't https. */
export function githubConnectionHost(fields: Record<string, unknown> | undefined): string | null {
  try {
    const url = new URL(String(fields?.base_url || fields?.url || `https://${GITHUB_HOST}`));
    return url.protocol === 'https:' && url.hostname ? url.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** Each account's host, by account name. A failed read raises. */
export async function readGitHubHosts(accounts: readonly ConnectorConnection[],
  signal?: AbortSignal): Promise<Map<string, string | null>> {
  return new Map(await Promise.all(accounts.map(async account => {
    const saved = await fetchSavedConnection(account.engine, account.name, { signal });
    return [account.name, githubConnectionHost(saved.fields)] as const;
  })));
}

/** The user's GitHub accounts in Connect Apps and Data, one that needs a
    reconnect included. A failed read raises. */
export async function readGitHubAccounts(signal?: AbortSignal): Promise<ConnectorConnection[]> {
  return (await fetchDatasources({ signal })).connections.filter(account => account.engine === 'github');
}

/** The hosts the user's GitHub accounts reach, one that needs a reconnect
    included, as cowork-server's _github_hosts (cowork/factory/draft_prs.py)
    reads them. A failed read raises. */
export async function readGitHubAccountHosts(signal?: AbortSignal): Promise<Set<string>> {
  const hosts = await readGitHubHosts(await readGitHubAccounts(signal), signal);
  return new Set([...hosts.values()].filter((host): host is string => host !== null));
}
