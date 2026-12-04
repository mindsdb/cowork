// Which of a connector's built-in sign-ins a desktop OAuth flow runs.
//
// A connector can declare two sign-ins under the same label, e.g. Slack's
// `mcp` and its REST `browser_oauth_builtin`, and the server hides the one
// that is switched off. A token refresh names the method its connection was
// made with; a new connection, or a reconnect, takes the one the server shows.

const SIGN_IN_METHOD_IDS = new Set(['browser_oauth_builtin', 'mcp']);

/** The `oauth` block of a connector spec's sign-in method. */
export interface SpecOAuthBlock {
  auth_url?: string;
  token_url?: string;
  revoke_url?: string;
  scopes?: string[];
  extra_auth_params?: Record<string, string>;
  redirect_port?: number;
  redirect_host?: '127.0.0.1' | 'localhost' | '::1';
  // Checked at use (relayRedirectUri): the spec is server data, so it is
  // typed as what may arrive, not as what is valid.
  redirect_relay_path?: unknown;
  token_auth_style?: 'body' | 'basic';
  supports_refresh?: boolean;
  supports_revoke?: boolean;
  refresh_token_optional?: boolean;
}

export interface SignInMethod {
  id?: string;
  hidden?: boolean;
  oauth?: SpecOAuthBlock;
  fields?: Array<{ name?: unknown }>;
}

export function pickSignInMethod(methods: unknown, wanted?: string): SignInMethod | undefined {
  const signIns = (Array.isArray(methods) ? methods : []).filter(
    (m: unknown): m is SignInMethod => {
      const id = (m as { id?: unknown } | null)?.id;
      return Boolean(m) && typeof id === 'string' && SIGN_IN_METHOD_IDS.has(id);
    },
  );
  if (wanted) {
    const named = signIns.find((m) => m.id === wanted);
    if (named) return named;
  }
  return signIns.find((m) => !m.hidden) ?? signIns[0];
}

/** The sign-in in a spec served by `GET /connectors/specs/{engine}`. */
export function signInMethodForSpec(spec: unknown, wanted?: string): SignInMethod | undefined {
  return pickSignInMethod((spec as { form?: { methods?: unknown } } | null)?.form?.methods, wanted);
}
