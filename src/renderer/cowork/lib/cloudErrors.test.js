import { describe, it, expect } from 'vitest';
import {
  CLOUD_ERROR_KIND, CLOUD_STATE, asCloudError, cloudErrorKind, cloudStateFromProbe, isCloudAddressRefusal,
} from './cloudErrors';

const refusal = (status, code = null) => Object.assign(new Error('refused'), { status, code });

describe('cloud pass-through refusals (ENG-4938)', () => {
  it('maps each refusal the desktop server names', () => {
    expect(cloudErrorKind(refusal(404, 'cloud_unavailable'))).toBe(CLOUD_ERROR_KIND.UNAVAILABLE);
    expect(cloudErrorKind(refusal(404, 'cloud_route_not_allowed'))).toBe(CLOUD_ERROR_KIND.ROUTE_NOT_ALLOWED);
    expect(cloudErrorKind(refusal(409, 'cloud_sign_in_required'))).toBe(CLOUD_ERROR_KIND.SIGNED_OUT);
    expect(cloudErrorKind(refusal(502))).toBe(CLOUD_ERROR_KIND.UNREACHABLE);
    expect(cloudErrorKind(refusal(504))).toBe(CLOUD_ERROR_KIND.UNREACHABLE);
  });

  it('reads a fetch that never got an answer as unreachable', () => {
    expect(cloudErrorKind(new TypeError('Failed to fetch'))).toBe(CLOUD_ERROR_KIND.UNREACHABLE);
  });

  it("leaves the cloud's own refusals as they are", () => {
    expect(cloudErrorKind(refusal(422, 'bundle_refused'))).toBe(CLOUD_ERROR_KIND.REFUSED);
    expect(cloudErrorKind(refusal(409, 'stale_version'))).toBe(CLOUD_ERROR_KIND.REFUSED);
    expect(cloudErrorKind(null)).toBeNull();
  });

  it('never reads the sign-in refusal as the app session expiring (no 401)', () => {
    const err = asCloudError(refusal(409, 'cloud_sign_in_required'));
    expect(err.status).toBe(409);
    expect(err.cloudKind).toBe('signedOut');
    expect(err.message).toBe('refused');
  });

  it('turns a probe into the state cloud sections draw', () => {
    expect(cloudStateFromProbe(null)).toBe(CLOUD_STATE.READY);
    expect(cloudStateFromProbe(refusal(404, 'cloud_unavailable'))).toBe(CLOUD_STATE.UNAVAILABLE);
    // A desktop server older than the pass-through.
    expect(cloudStateFromProbe(refusal(404))).toBe(CLOUD_STATE.UNAVAILABLE);
    expect(cloudStateFromProbe(refusal(409, 'cloud_sign_in_required'))).toBe(CLOUD_STATE.SIGNED_OUT);
    expect(cloudStateFromProbe(refusal(502))).toBe(CLOUD_STATE.UNREACHABLE);
    expect(cloudStateFromProbe(new TypeError('offline'))).toBe(CLOUD_STATE.UNREACHABLE);
  });

  it("knows the cloud's own address refusal, on a connection or an error", () => {
    expect(isCloudAddressRefusal({ status: 'failed', validation_code: 'destination_forbidden' })).toBe(true);
    expect(isCloudAddressRefusal({ validationCode: 'destination_forbidden' })).toBe(true);
    expect(isCloudAddressRefusal(refusal(400, 'destination_forbidden'))).toBe(true);
    expect(isCloudAddressRefusal({ validation_code: 'authentication_failed' })).toBe(false);
    expect(isCloudAddressRefusal(null)).toBe(false);
  });
});
