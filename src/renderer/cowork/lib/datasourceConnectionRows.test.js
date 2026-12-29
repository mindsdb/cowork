// Relay connections rendered by the card the connections page already uses.
//
// The card keys on (engine, name) and reads `status`, so a datasource row
// carries its connector id as the engine — the same form auth stores and the
// turn producer filters on — and its own id for the routes that take one.
// `verified` maps to the card's `connected`; nothing else is translated,
// because a status the card does not know should read as itself rather than
// as healthy.

import { describe, expect, it } from 'vitest';
import {
  datasourceAudienceChoice, isDatasourceRow, isSharedWithYouRow, toDatasourceRows, toSharedDatasourceRows,
} from './datasourceConnectionRows';

const VERIFIED = {
  id: 7, connector_id: 'postgres', method: 'host-port', name: 'Analytics',
  status: 'verified', credential_version: 2, revision: 6, host_masked: 'db.***.example.com',
  port: 5432, database: 'analytics', username: 'readonly', tls_mode: 'system',
};

describe('toDatasourceRows', () => {
  it('shapes a row the existing connection card can render', () => {
    const [row] = toDatasourceRows([VERIFIED]);

    expect(row.engine).toBe('postgres');
    expect(row.name).toBe('Analytics');
    expect(row.status).toBe('connected');
    expect(row.datasourceId).toBe(7);
    expect(isDatasourceRow(row)).toBe(true);
  });

  it('keeps a pending or failed status as itself rather than as healthy', () => {
    const rows = toDatasourceRows([
      { ...VERIFIED, id: 1, status: 'pending' },
      { ...VERIFIED, id: 2, status: 'failed', validation_error: 'password authentication failed' },
      { ...VERIFIED, id: 3, status: 'something_new' },
    ]);

    expect(rows.map((r) => r.status)).toEqual(['pending', 'failed', 'something_new']);
    expect(rows[1].validationError).toBe('password authentication failed');
  });

  it('carries the masked host and the revision an edit has to send, not the credential version', () => {
    const [row] = toDatasourceRows([VERIFIED]);

    expect(row.hostMasked).toBe('db.***.example.com');
    expect(row.revision).toBe(6);
    expect(row).not.toHaveProperty('credentialVersion');
    expect(row.database).toBe('analytics');
    expect(row.username).toBe('readonly');
    expect(row.tlsMode).toBe('system');
  });

  it('carries the schema when the connection names one', () => {
    const [named] = toDatasourceRows([{ ...VERIFIED, schema: 'sales_ops' }]);
    const [unnamed] = toDatasourceRows([VERIFIED]);

    expect(named.dbSchema).toBe('sales_ops');
    expect(unnamed.dbSchema).toBe('');
  });

  it('never carries a secret, because the relay never sends one', () => {
    const [row] = toDatasourceRows([{ ...VERIFIED, password: 'leaked' }]);

    expect(JSON.stringify(row)).not.toContain('leaked');
  });

  it('survives an empty or malformed answer', () => {
    expect(toDatasourceRows(null)).toEqual([]);
    expect(toDatasourceRows([null, 'x'])).toEqual([]);
  });
});

describe('isDatasourceRow', () => {
  it('tells a datasource row from an OAuth connection', () => {
    expect(isDatasourceRow({ engine: 'gmail', name: 'work' })).toBe(false);
    expect(isDatasourceRow(null)).toBe(false);
  });
});

const NOBODY = { org_allowed: false, allowed_team_ids: [], allowed_user_ids: [] };

describe('the fields sharing adds', () => {
  it('leaves every field the card read before as it was', () => {
    const withSharing = { ...VERIFIED, description: 'Orders', audience: NOBODY, editable: true, managed_by: 'person',
      max_concurrent: 2, max_per_minute: 60 };
    const [before] = toDatasourceRows([VERIFIED]);
    const [after] = toDatasourceRows([withSharing]);

    for (const [key, value] of Object.entries(before)) {
      if (['description', 'audience', 'editable', 'managedBy', 'maxConcurrent', 'maxPerMinute'].includes(key)) continue;
      expect(after[key]).toEqual(value);
    }
    expect(after).toMatchObject({ section: 'mine', description: 'Orders', editable: true, managedBy: 'person', maxConcurrent: 2, maxPerMinute: 60,
      audience: { orgAllowed: false, allowedTeamIds: [], allowedUserIds: [] } });
  });

  it('reads no audience as sharing off: no pill', () => {
    const [row] = toDatasourceRows([VERIFIED]);

    expect(row.audience).toBeNull();
    expect(row.editable).toBeNull();
    expect(datasourceAudienceChoice(row)).toBeNull();
  });

  it('names your own connection\'s audience', () => {
    const choice = (audience) => datasourceAudienceChoice(toDatasourceRows([{ ...VERIFIED, audience }])[0]);

    expect(choice(NOBODY)).toBe('private');
    expect(choice({ ...NOBODY, allowed_team_ids: ['t1'] })).toBe('specific');
    expect(choice({ ...NOBODY, allowed_user_ids: ['u2'] })).toBe('specific');
    expect(choice({ ...NOBODY, org_allowed: true })).toBe('org');
  });
});

describe('toSharedDatasourceRows', () => {
  const SHARED = { id: 69, connector_id: 'postgres', name: 'Sales', description: 'Orders', status: 'verified',
    audience: NOBODY, editable: false };

  it('is read-only, in its own section, and never "Only you"', () => {
    const [row] = toSharedDatasourceRows([SHARED]);

    expect(isDatasourceRow(row)).toBe(true);
    expect(isSharedWithYouRow(row)).toBe(true);
    expect(row).toMatchObject({ datasourceId: 69, engine: 'postgres', status: 'connected', section: 'shared_with_me',
      managed: true, editable: false });
    expect(datasourceAudienceChoice(row)).toBe('specific');
    expect(datasourceAudienceChoice(toSharedDatasourceRows([{ ...SHARED, audience: { ...NOBODY, org_allowed: true } }])[0]))
      .toBe('org');
  });

  it('carries no connection detail, even one a server sent', () => {
    const [row] = toSharedDatasourceRows([{ ...SHARED, host_masked: 'db.***', port: 5432, database: 'sales',
      username: 'reader', schema: 'public', tls_mode: 'system', max_concurrent: 2 }]);

    for (const key of ['hostMasked', 'port', 'database', 'username', 'dbSchema', 'tlsMode', 'method', 'revision']) {
      expect(row).not.toHaveProperty(key);
    }
  });

  it('is not one of your own rows', () => {
    expect(isSharedWithYouRow(toDatasourceRows([VERIFIED])[0])).toBe(false);
  });
});
