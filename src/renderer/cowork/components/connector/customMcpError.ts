import type { TFunction } from 'i18next';
import { CUSTOM_MCP_REDIRECT_URI } from '../../../../shared/custom-mcp';

// A copy of auth's MAX_SWITCHED_ON_TOOLS: one member's switched-on tools across their servers; auth enforces it.
export const CUSTOM_MCP_TOOL_LIMIT = 100;

/** The message for a refused connect, by the code main answered. */
export function connectErrorMessage(t: TFunction<'library'>, result: { code: string; reason?: string }): string {
  switch (result.code) {
    case 'invalid_url':
    case 'not_https':
      return t('customMcp.error.invalidUrl');
    case 'invalid_request':
      return t('customMcp.error.invalidRequest', { reason: result.reason || '' });
    case 'not_public':
    case 'refused_address':
      return t('customMcp.error.notPublic');
    case 'unresolved':
      return t('customMcp.error.unresolved');
    case 'proxy_network':
      return t('customMcp.error.proxyNetwork');
    case 'needs_client_id':
      return t('customMcp.error.needsClientId');
    case 'timeout':
      return t('customMcp.error.timeout');
    case 'stopped_waiting':
      return t('customMcp.error.stoppedWaiting');
    case 'grant_refused':
    case 'login_failed':
      return t('customMcp.error.loginFailed', { reason: result.reason || '' });
    case 'client_refused':
      return t('customMcp.error.clientRefused', { redirectUri: CUSTOM_MCP_REDIRECT_URI });
    case 'login_cancelled':
      return t('customMcp.error.loginCancelled');
    case 'login_timed_out':
      return t('customMcp.error.loginTimedOut');
    case 'login_refused':
      return t('customMcp.error.loginRefused');
    case 'login_denied':
      return t('customMcp.error.loginDenied');
    case 'login_unavailable':
      return t('customMcp.error.loginUnavailable');
    case 'unavailable':
      return t('customMcp.error.unavailable');
    case 'keychain_unavailable':
      return t('customMcp.error.keychain');
    case 'server_changed':
      return t('customMcp.error.serverChanged');
    case 'token_rejected':
      return t('customMcp.error.tokenRejected');
    case 'unreachable':
      return t('customMcp.error.unreachable');
    case 'not_mcp':
      return t('customMcp.error.notMcp');
    case 'not_handed_over':
      return t('customMcp.error.notHandedOver');
    case 'custom_connection_missing':
      return t('customMcp.error.missing');
    case 'custom_connection_unreadable':
      return t('customMcp.error.unreadable');
    case 'port':
      return t('customMcp.error.port');
    case 'listing_too_large':
      return t('customMcp.error.listingTooLarge');
    case 'unreadable_response':
      return t('customMcp.error.unreadableResponse');
    case 'insecure_login_url':
      return t('customMcp.error.insecureLoginUrl');
    case 'popup_blocked':
      return t('customMcp.error.popupBlocked');
    case 'stale_revision':
      return t('customMcp.error.staleRevision');
    case 'refused':
      return t('customMcp.error.refused');
    case 'login_not_yours':
      return t('customMcp.error.loginNotYours');
    case 'wrong_organization':
      return t('customMcp.error.wrongOrganization');
    case 'expired':
      return t('customMcp.error.expired');
    case 'moved':
      return t('customMcp.error.moved');
    case 'too_many_tools':
      return t('customMcp.error.tooManyTools', { limit: CUSTOM_MCP_TOOL_LIMIT });
    default:
      return t('customMcp.error.generic', { reason: result.reason || result.code });
  }
}
