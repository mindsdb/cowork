// The upload service refuses a report owned by another account with HTTP 409
// `artifact_owned_by_other_user`; cowork-server forwards the code and both
// request helpers put it on the thrown error as `code`. Every Share surface
// shows one fixed sentence for it.
import { describe, it, expect } from 'vitest';
import {
  OWNED_BY_OTHER_USER_CODE,
  OWNED_BY_OTHER_USER_MESSAGE,
  isOwnedByOtherUserError,
  isShareOrgRequiredError,
  isDatasourceApprovalError,
  pendingDatasourcesFromError,
  publishRefusalMessage,
  unapprovedDatasourcesNotice,
  publishFailure,
  DATASOURCE_APPROVAL_REQUIRED_CODE,
} from './publishErrors';
import { PUBLISH_SHELL_TOO_OLD_CODE, SHARE_ORG_REQUIRED_CODE } from '../../../lib/sharingContract';
import { readRefusalBody } from '../../../lib/httpRefusal';

function httpError(status, code, message = 'x') {
  return Object.assign(new Error(message), { status, code });
}

describe('isOwnedByOtherUserError', () => {
  it('pins the wire code and the user-facing sentence', () => {
    expect(OWNED_BY_OTHER_USER_CODE).toBe('artifact_owned_by_other_user');
    expect(OWNED_BY_OTHER_USER_MESSAGE).toBe('This artifact was published by another owner.');
  });

  it('recognises the code on a request error', () => {
    expect(isOwnedByOtherUserError(httpError(409, OWNED_BY_OTHER_USER_CODE))).toBe(true);
  });

  it('ignores a bare 409, other codes and plain errors', () => {
    expect(isOwnedByOtherUserError(httpError(409, null, 'Conflict'))).toBe(false);
    expect(isOwnedByOtherUserError(httpError(403, 'permission_denied'))).toBe(false);
    expect(isOwnedByOtherUserError(new Error('boom'))).toBe(false);
    expect(isOwnedByOtherUserError(undefined)).toBe(false);
  });
});

/* cowork-server answers a share with everyone that the caller may not make
   with 403 {"detail": "<reason>", "code": "share_org_required"}
   (cowork.services.publish.ShareOrgRequired.refusal); both request helpers
   put the reason on the thrown error as its message. */
describe('a refused share with everyone', () => {
  const REASON = 'Sharing an artifact with everyone in the organization needs the artifacts.share_org permission.';

  it("pins the wire code under cowork-server's name", () => {
    expect(SHARE_ORG_REQUIRED_CODE).toBe('share_org_required');
  });

  it('is recognized by its code alone', () => {
    expect(isShareOrgRequiredError(httpError(403, SHARE_ORG_REQUIRED_CODE, REASON))).toBe(true);
    expect(isShareOrgRequiredError(httpError(403, 'permission_denied', REASON))).toBe(false);
    expect(isShareOrgRequiredError(httpError(403, null, REASON))).toBe(false);
  });

  it('shows the reason as it is, once', () => {
    expect(publishRefusalMessage(httpError(403, SHARE_ORG_REQUIRED_CODE, REASON))).toBe(REASON);
    expect(publishRefusalMessage(httpError(409, OWNED_BY_OTHER_USER_CODE))).toBe(OWNED_BY_OTHER_USER_MESSAGE);
    expect(publishRefusalMessage(httpError(502, null, 'Publishing failed: upload timed out'))).toBeNull();
  });
});

describe('connection approval refusals', () => {
  const approval = Object.assign(new Error('m'), {
    code: 'datasource_approval_required',
    body: { detail: { pending: [{ engine: 'pg', name: 'a', label: 'pg/a' }] } },
  });

  it('reads the pending list from a 409', () => {
    expect(isDatasourceApprovalError(approval)).toBe(true);
    expect(pendingDatasourcesFromError(approval)).toEqual([{ engine: 'pg', name: 'a', label: 'pg/a' }]);
    expect(pendingDatasourcesFromError(new Error('x'))).toEqual([]);
  });

  it('words both refusals', () => {
    expect(publishRefusalMessage(approval)).toMatch(/haven't approved/);
    expect(publishRefusalMessage(Object.assign(new Error('x'), { code: PUBLISH_SHELL_TOO_OLD_CODE }))).toMatch(/Update the app/);
  });

  it('names connections published without credentials', () => {
    expect(unapprovedDatasourcesNotice({ unapprovedDatasources: [{ label: 'mysql/late' }] })).toMatch(/mysql\/late/);
    expect(unapprovedDatasourcesNotice({})).toBe('');
  });
});

// Analytics can only tell failures apart by what publishFailure returns, so
// every refusal the person is told about gets its own reason, and the rest
// carry the HTTP status. The message itself can hold names or emails and is
// never part of the answer.
describe('publishFailure', () => {
  it.each([
    ['another account published it', httpError(409, OWNED_BY_OTHER_USER_CODE), { reason: 'owned_by_other', status: 409 }],
    ['sharing with everyone is not allowed', httpError(403, SHARE_ORG_REQUIRED_CODE), { reason: 'share_org_not_allowed', status: 403 }],
    ['connections wait for review', httpError(409, DATASOURCE_APPROVAL_REQUIRED_CODE), { reason: 'datasource_review', status: 409 }],
    ['the app is too old to publish', Object.assign(new Error('unsupported'), { code: PUBLISH_SHELL_TOO_OLD_CODE }), { reason: 'app_too_old', status: null }],
    ['no MindsHub key is set', httpError(400, null, 'MINDS_API_KEY is not configured'), { reason: 'missing_key', status: 400 }],
    ['the request never got an answer', new TypeError('Failed to fetch'), { reason: 'no_response', status: null }],
    ['the request timed out', Object.assign(new Error('aborted'), { name: 'AbortError' }), { reason: 'no_response', status: null }],
    ['the request hit its time limit', Object.assign(new Error('timed out'), { name: 'TimeoutError' }), { reason: 'no_response', status: null }],
    ['the server failed', httpError(503, null, 'Service temporarily unavailable'), { reason: 'server_error', status: 503 }],
    ['the server failed at the first 5xx', httpError(500, null, 'Internal Server Error'), { reason: 'server_error', status: 500 }],
    ['the last 4xx is a refusal', httpError(499, null, 'Client Closed Request'), { reason: 'refused', status: 499 }],
    ['the server refused for another reason', httpError(422, 'some_code', 'bad path /Users/someone@example.com'), { reason: 'refused', status: 422 }],
    ['an error with no status', new Error('something odd'), { reason: 'error', status: null }],
    ['a thrown non-error', 'boom', { reason: 'error', status: null }],
  ])('%s', (_name, e, expected) => {
    expect(publishFailure(e)).toEqual(expected);
  });

  // cowork-server answers a publish with no key with a 400 whose detail is one
  // of these sentences and no code; read them the way the request helpers do.
  it.each([
    'Configure your provider API key in Settings before publishing',
    'Publishing requires an API key',
  ])('records the server refusal "%s" as missing_key', (sentence) => {
    const { message, code } = readRefusalBody(JSON.stringify({ detail: sentence }));
    expect(publishFailure(httpError(400, code, message))).toEqual({ reason: 'missing_key', status: 400 });
  });

  it('never carries the message', () => {
    const answer = publishFailure(httpError(422, 'x', 'shared with person@example.com'));
    expect(JSON.stringify(answer)).not.toMatch(/example\.com/);
  });
});
