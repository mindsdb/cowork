import { diagnostic } from '../shared/diagnostics';
// Resolving "who is this account" after an OAuth token exchange completes —
// needed as the OS keychain key and the vault record's display name. The
// response shape genuinely differs per provider (REST userinfo vs GraphQL),
// so this is the one piece of OAuth-builtin onboarding that can't be pure
// spec-JSON data — it's provider-specific code, not configuration. New
// OAuth-builtin connectors add one entry to FETCHERS below.

import { getServerPort } from './server-process';
import { authHeader } from './server-auth';

export interface OAuthIdentity {
  email: string;
  name?: string;
  reason?: string;
}

async function fetchGoogleIdentity(accessToken: string): Promise<OAuthIdentity> {
  const res = await fetch('https://www.googleapis.com/oauth2/v1/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) return { email: '' };
  const data = await res.json() as { email?: string };
  return { email: data.email || '' };
}

// Deliberately a separate request from fetchLinearIdentity's viewer query,
// not one combined query: unlike the viewer query (required — no identity,
// no connection), the workspace lookup is best-effort, so a
// broken/unverified `organization` field degrades to "no workspace split"
// instead of failing the whole connection. Mirrors cowork-server's
// _fetch_linear_workspace (oauth/google.py) and auth's counterpart.
async function fetchLinearWorkspace(accessToken: string): Promise<{ id: string; name: string }> {
  try {
    const res = await fetch('https://api.linear.app/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ query: 'query { organization { id name } }' }),
    });
    if (!res.ok) return { id: '', name: '' };
    const data = await res.json() as {
      data?: { organization?: { id?: string; name?: string } };
      errors?: unknown;
    };
    if (data.errors) return { id: '', name: '' };
    return { id: data.data?.organization?.id || '', name: data.data?.organization?.name || '' };
  } catch (err) {
    diagnostic("main.oauth-identity", "WARNING", "oauth_identity_could_not_fetch_linear_workspace_identity_falling_back_to_bare_email", '[oauth-identity] Could not fetch Linear workspace identity — falling back to bare email:', err);
    return { id: '', name: '' };
  }
}

// Unlike Google, a Linear account isn't one-account-one-email: the same
// email can belong to several workspaces. Folding the workspace id (from
// fetchLinearWorkspace, best-effort) into the returned identity — the same
// trick fetchSupabaseIdentity below uses for its own per-organization
// identity — means connecting a second workspace gets its own connection
// tile instead of silently overwriting the first.
async function fetchLinearIdentity(accessToken: string): Promise<OAuthIdentity> {
  const res = await fetch('https://api.linear.app/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: 'query { viewer { email name } }' }),
  });
  if (!res.ok) return { email: '' };
  const data = await res.json() as { data?: { viewer?: { email?: string; name?: string } } };
  const email = data.data?.viewer?.email || '';
  if (!email) return { email: '' };
  const workspace = await fetchLinearWorkspace(accessToken);
  return {
    email: workspace.id ? `${email}:${workspace.id}` : email,
    // Workspace name first, matching fetchSupabaseIdentity's
    // per-organization identity convention below — the tile shows the
    // workspace/org, not the connecting individual.
    name: workspace.name || data.data?.viewer?.name || undefined,
  };
}

async function fetchGithubIdentity(accessToken: string): Promise<OAuthIdentity> {
  const res = await fetch('https://api.github.com/user', {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/vnd.github+json',
    },
  });
  if (!res.ok) return { email: '' };
  const data = await res.json() as { email?: string; login?: string };
  // GitHub's email is frequently null (this app only requests `read:user`, not
  // `user:email`, and even then a user can keep it private) — `login` is
  // always present and unique, so it's the fallback identity, matching the
  // server-side _fetch_userinfo_github fallback.
  return { email: data.email || data.login || '' };
}

// PostHog's OAuth authorize/token endpoints are region-agnostic
// (oauth.posthog.com), but the resource API is split by region
// (us.posthog.com / eu.posthog.com) and a token issued for one region isn't
// guaranteed to be accepted by the other's host. Used by the identity fetch
// below, which tries US Cloud first (the default/most common case) and falls
// back to EU Cloud. Note: OAuth-connected PostHog accounts don't currently
// resolve a project_id (unlike the personal-API-key path) — there's no
// project-discovery step here.
export const POSTHOG_API_HOSTS = ['https://us.posthog.com', 'https://eu.posthog.com'] as const;

// Deliberately a separate request from fetchPostHogIdentity's user query,
// not one combined call: the organization lookup is best-effort, so an
// unexpected response shape degrades to "no organization split" instead of
// failing the whole PostHog connection. Mirrors cowork-server's
// _fetch_posthog_organization (oauth/google.py). Queries the SAME regional
// host the user lookup already succeeded against, for the reason
// fetchPostHogIdentity documents above.
//
// PostHog's consent screen lets a user select multiple organizations in a
// single authorization — unlike Linear, where one grant is exactly one
// workspace — so `name` joins every organization the token can see (e.g.
// "Acme, Other Org"), not just the first, so the tile accurately shows
// everything the connection actually covers. `id` still keys off the first
// organization only: it's used solely for dedup, and a full
// multi-organization-aware dedup key is a separate, not-yet-scoped
// improvement.
async function fetchPostHogOrganization(accessToken: string, apiHost: string): Promise<{ id: string; name: string }> {
  try {
    const res = await fetch(`${apiHost}/api/organizations/`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return { id: '', name: '' };
    const data = await res.json() as
      Array<{ id?: string; name?: string }> |
      { results?: Array<{ id?: string; name?: string }> };
    const organizations = Array.isArray(data) ? data : (data.results || []);
    if (organizations.length === 0) return { id: '', name: '' };
    const id = organizations[0].id || '';
    const name = organizations.map((org) => org.name || '').filter(Boolean).join(', ');
    return { id, name };
  } catch {
    return { id: '', name: '' };
  }
}

// Unlike Google, a PostHog account isn't one-account-one-email: the same
// email can belong to several organizations. Folding the organization id
// (from fetchPostHogOrganization, best-effort) into the returned identity —
// the same trick fetchSupabaseIdentity below uses for its own
// per-organization identity — means connecting a second organization gets
// its own connection tile instead of silently overwriting the first.
async function fetchPostHogIdentity(accessToken: string): Promise<OAuthIdentity> {
  for (const apiHost of POSTHOG_API_HOSTS) {
    const res = await fetch(`${apiHost}/api/users/@me/`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.ok) {
      const data = await res.json() as { email?: string; first_name?: string; last_name?: string };
      const email = data.email || '';
      const name = [data.first_name, data.last_name].filter(Boolean).join(' ');
      const organization = await fetchPostHogOrganization(accessToken, apiHost);
      return {
        email: organization.id ? `${email}:${organization.id}` : email,
        // Organization name first, matching fetchSupabaseIdentity's
        // per-organization identity convention below — the tile shows the
        // org, not the connecting individual.
        name: organization.name || name || undefined,
      };
    }
  }
  return { email: '' };
}
  
async function fetchSupabaseIdentity(accessToken: string): Promise<OAuthIdentity> {
  const headers = { Authorization: `Bearer ${accessToken}` };
  let organizations: Array<{ slug?: string; name?: string }> = [];
  let organizationError = '';

  const organizationsRes = await fetch('https://api.supabase.com/v1/organizations', { headers });
  if (organizationsRes.ok) {
    const data = await organizationsRes.json() as
      Array<{ slug?: string; name?: string }> |
      { organizations?: Array<{ slug?: string; name?: string }> };
    organizations = Array.isArray(data) ? data : (data.organizations || []);
  } else {
    organizationError = `organizations endpoint returned ${organizationsRes.status}`;
  }

  // Organization-scoped grants may reject the account-wide listing. The
  // projects endpoint remains available and includes organization_slug.
  if (!organizations.length) {
    const projectsRes = await fetch('https://api.supabase.com/v1/projects', { headers });
    if (projectsRes.ok) {
      const projects = await projectsRes.json() as Array<{
        organization_slug?: string;
        organization_name?: string;
      }>;
      organizations = projects
        .filter((project) => project.organization_slug)
        .map((project) => ({ slug: project.organization_slug, name: project.organization_name }));
    } else {
      return { email: '', reason: `Supabase lookup failed (${organizationError}; projects endpoint returned ${projectsRes.status}).` };
    }
  }

  const organization = organizations.find((item) => item.slug) || {};
  const slug = organization.slug || '';
  const name = organization.name || slug;
  return { email: slug ? `org:${slug}` : '', name };
}

// HubSpot's MCP Auth App issues a token that can only call HubSpot's remote
// MCP server, never a REST/GraphQL endpoint — Electron can't speak MCP
// itself (it's TypeScript, the client is Python), so unlike every other
// entry in FETCHERS, this calls cowork-server's own local identity-bridge
// endpoint instead of the provider directly. That endpoint calls anton's
// MCP client (get_user_details/get_organization_details) and returns the
// same {account_email, account_name} shape every other FETCHERS entry
// resolves to on its own.
async function fetchHubspotIdentity(accessToken: string): Promise<OAuthIdentity> {
  const res = await fetch(
    `http://127.0.0.1:${getServerPort()}/api/v1/connectors/oauth/hubspot/mcp/identity`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({ access_token: accessToken }),
    },
  );
  if (!res.ok) {
    const detail = await res.json().catch(() => ({})) as { detail?: string };
    return { email: '', reason: detail.detail || `HubSpot identity lookup failed (${res.status}).` };
  }
  const data = await res.json() as { account_email?: string; account_name?: string };
  return { email: data.account_email || '', name: data.account_name || undefined };
}

// Notion's token is likewise MCP-only, so this goes through the same
// identity bridge as HubSpot. The workspace id and name exist only in the
// code-exchange response, so they arrive here via `extra` and are forwarded
// for the bridge to build the per-workspace identity.
async function fetchNotionIdentity(accessToken: string, extra?: OAuthExtra): Promise<OAuthIdentity> {
  if (typeof extra?.workspace_id !== 'string') {
    // Without it the identity is the bare email, so two workspaces under one
    // email would share a keychain entry and a refresh loop.
    diagnostic('main.oauth-identity', 'WARNING', 'notion_token_response_has_no_workspace_id', '[oauth-identity] Notion token response has no workspace_id');
  }
  const res = await fetch(
    `http://127.0.0.1:${getServerPort()}/api/v1/connectors/oauth/notion/mcp/identity`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({
        access_token: accessToken,
        workspace_id: typeof extra?.workspace_id === 'string' ? extra.workspace_id : undefined,
        workspace_name: typeof extra?.workspace_name === 'string' ? extra.workspace_name : undefined,
      }),
    },
  );
  if (!res.ok) {
    const detail = await res.json().catch(() => ({})) as { detail?: string };
    return { email: '', reason: detail.detail || `Notion identity lookup failed (${res.status}).` };
  }
  const data = await res.json() as { account_email?: string; account_name?: string };
  return { email: data.account_email || '', name: data.account_name || undefined };
}

/** The fields this module reads from Slack's auth.test and users.info. */
interface SlackResponse {
  ok?: unknown;
  error?: unknown;
  user_id?: unknown;
  team_id?: unknown;
  team?: unknown;
  user?: { profile?: { email?: unknown } };
}

// Slack answers failures with HTTP 200 and {"ok": false, "error": ...}.
async function slackApi(method: string, accessToken: string, query = ''): Promise<SlackResponse> {
  const res = await fetch(`https://slack.com/api/${method}${query}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await res.json().catch(() => ({})) as SlackResponse;
  if (!res.ok || data.ok !== true) {
    throw new Error(`Slack ${method} failed: ${data.error || res.status}`);
  }
  return data;
}

// One person can be in several workspaces, so the identity is
// `<email>:<team_id>` (one connection per workspace) and the tile shows the
// workspace name. Same shape as cowork-server's _fetch_userinfo_slack.
async function fetchSlackIdentity(accessToken: string): Promise<OAuthIdentity> {
  let who: SlackResponse;
  let user: SlackResponse;
  let userId: string;
  try {
    who = await slackApi('auth.test', accessToken);
    userId = String(who.user_id || '').trim();
    if (!userId) return { email: '', reason: 'Slack returned no user for this token.' };
    user = await slackApi('users.info', accessToken, `?${new URLSearchParams({ user: userId })}`);
  } catch (err) {
    return { email: '', reason: err instanceof Error ? err.message : 'Slack identity lookup failed.' };
  }
  const teamId = String(who.team_id || '').trim();
  const teamName = String(who.team || '').trim();
  const person = String(user.user?.profile?.email || '').trim() || userId;
  return { email: teamId ? `${person}:${teamId}` : person, name: teamName || person };
}

/** Non-token fields of a provider's code-exchange response (e.g. Notion's
 * workspace_id), for fetchers that need them. */
export type OAuthExtra = Record<string, unknown>;

const FETCHERS: Record<string, (accessToken: string, extra?: OAuthExtra) => Promise<OAuthIdentity>> = {
  google_drive: fetchGoogleIdentity,
  google_calendar: fetchGoogleIdentity,
  gmail: fetchGoogleIdentity,
  google_ads: fetchGoogleIdentity,
  google_analytics_4: fetchGoogleIdentity,
  linear: fetchLinearIdentity,
  github: fetchGithubIdentity,
  posthog: fetchPostHogIdentity,
  supabase: fetchSupabaseIdentity,
  hubspot: fetchHubspotIdentity,
  notion: fetchNotionIdentity,
  slack: fetchSlackIdentity,
};

export async function fetchAccountIdentity(
  engine: string, accessToken: string, extra?: OAuthExtra,
): Promise<OAuthIdentity> {
  const fetcher = FETCHERS[engine] || fetchGoogleIdentity;
  try {
    return await fetcher(accessToken, extra);
  } catch {
    return { email: '' };
  }
}

export async function fetchAccountEmail(engine: string, accessToken: string): Promise<string> {
  const { email } = await fetchAccountIdentity(engine, accessToken);
  return email;
}

export interface RevokeRequest {
  headers: Record<string, string>;
  body: string;
}

// engine -> custom revoke request builder, for providers whose revoke
// endpoint doesn't fit the generic RFC-7009 form-body shape (a bare
// `token=<refresh_token>` POST) every other connector uses. Mirrors
// cowork-server's `_REVOKE_HANDLERS` (oauth/google.py) — kept here rather
// than in the spec JSON because the request shape is genuinely
// provider-specific code, the same reasoning FETCHERS above already
// documents for identity resolution.
const REVOKE_REQUEST_BUILDERS: Record<
  string,
  (refreshToken: string, clientId: string, clientSecret: string) => RevokeRequest
> = {
  // Supabase's /v1/oauth/revoke takes a JSON body naming client_id,
  // client_secret, and specifically refresh_token — not the generic
  // form-encoded `token` param. Revoking only an access_token isn't
  // supported and wouldn't remove mindshub from the user's Supabase-side
  // Authorized Apps list, since that reflects the underlying grant.
  supabase: (refreshToken, clientId, clientSecret) => ({
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken }),
  }),
  // A public client: Notion rejects a revoke without client_id (401
  // invalid_client) and leaves the grant live.
  notion: (refreshToken, clientId) => ({
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshToken, client_id: clientId }).toString(),
  }),
};

/** Request body/headers to POST to a connector's revoke_url. Falls back to
 * the generic RFC-7009 shape (`token=<refresh_token>`, form-encoded) for any
 * engine without a custom builder above. */
export function buildRevokeRequest(
  engine: string, refreshToken: string, clientId: string, clientSecret: string,
): RevokeRequest {
  const builder = REVOKE_REQUEST_BUILDERS[engine];
  if (builder) return builder(refreshToken, clientId, clientSecret);
  return {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: refreshToken }).toString(),
  };
}
