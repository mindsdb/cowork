import { describe, it, expect } from 'vitest';
import {
  CONNECTOR_LOCATION, cloudDisabledReasonKey, cloudTargetSpec, offersLocationChoice, specForLocation,
} from './connectorLocation';

const postgres = {
  form_id: 'pg',
  engine: 'postgres',
  _connector_id: 'postgres',
  methods: [{
    id: 'host-port',
    label: 'Host and port',
    fields: [{ name: 'host', label: 'Host (localhost is fine)' }],
    cloud: { available: true, fields: [{ name: 'host', label: 'Public host' }], description: 'Reachable from the internet.' },
  }],
};
const linear = { form_id: 'lin', engine: 'linear', methods: [{ id: 'browser_oauth_builtin', oauth: { service_id: 'linear' }, fields: [] }] };
const capabilities = { manifestVersion: 1, datasources: { postgres: { methods: { 'host-port': { available: true } } } } };

describe('Local or Cloud? for a connector (ENG-4938)', () => {
  it('asks for database and API-key connectors only, never OAuth ones', () => {
    expect(offersLocationChoice(postgres)).toBe(true);
    expect(offersLocationChoice({ engine: 'stripe', fields: [{ name: 'api_key', secret: true }] })).toBe(true);
    expect(offersLocationChoice(linear)).toBe(false);
    expect(offersLocationChoice({ ...postgres, custom: true })).toBe(false);
    expect(offersLocationChoice(null)).toBe(false);
  });

  it("builds the cloud's form from the cloud's own spec, saving through the pass-through", () => {
    const cloud = cloudTargetSpec(postgres);
    expect(cloud._cloud_target).toBe(true);
    expect(cloud._cloud_datasource).toBe(true);
    expect(cloud.methods[0].fields).toEqual([{ name: 'host', label: 'Public host' }]);
  });

  it('has no cloud form where the cloud offers no method, or only OAuth', () => {
    expect(cloudTargetSpec({ ...postgres, methods: [{ ...postgres.methods[0], cloud: { available: false } }] })).toBeNull();
    expect(cloudTargetSpec(linear)).toBeNull();
  });

  it('enables Cloud only for types the capabilities list as available', () => {
    const cloudSpec = cloudTargetSpec(postgres);
    expect(cloudDisabledReasonKey({ cloudState: 'ready', capabilities, connectorId: 'postgres', cloudSpec })).toBe('');
    expect(cloudDisabledReasonKey({ cloudState: 'ready', capabilities, connectorId: 'mysql', cloudSpec })).toBe('notInCloud');
    expect(cloudDisabledReasonKey({
      cloudState: 'ready',
      capabilities: { datasources: { postgres: { methods: { 'host-port': { available: false } } } } },
      connectorId: 'postgres',
      cloudSpec,
    })).toBe('notInCloud');
    expect(cloudDisabledReasonKey({ cloudState: 'ready', capabilities, connectorId: 'postgres', cloudSpec: null })).toBe('notInCloud');
    expect(cloudDisabledReasonKey({ cloudState: 'signedOut', capabilities: null, connectorId: 'postgres', cloudSpec: null })).toBe('signInFirst');
    expect(cloudDisabledReasonKey({ cloudState: 'unreachable', capabilities: null, connectorId: 'postgres', cloudSpec: null })).toBe('unreachable');
  });

  it('switches the form between the two sides, keeping both', () => {
    const choice = { local: postgres, cloud: cloudTargetSpec(postgres), disabledReasonKey: '' };
    const onCloud = specForLocation(choice, CONNECTOR_LOCATION.CLOUD);
    expect(onCloud._cloud_target).toBe(true);
    expect(onCloud._location_choice.location).toBe('cloud');
    const back = specForLocation(onCloud._location_choice, CONNECTOR_LOCATION.LOCAL);
    expect(back._cloud_target).toBeUndefined();
    expect(back.methods[0].fields[0].label).toBe('Host (localhost is fine)');
    expect(back.form_id).toBe('pg');
  });

  it('stays on This computer when Cloud is disabled', () => {
    const choice = { local: postgres, cloud: null, disabledReasonKey: 'notInCloud' };
    expect(specForLocation(choice, CONNECTOR_LOCATION.CLOUD)._location_choice.location).toBe('local');
  });
});
