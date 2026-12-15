// The cloud datasource relay client.
//
// Every call here is org-mode only: the server's routes answer 404 outside it
// by design, so an ungated call would put an error banner on the desktop
// connections page. The relay also answers with an object detail
// (`{code, message}`) rather than the string or list shape every other
// endpoint uses, and the form has to show that message and branch on that
// code — a stale-version conflict is only distinguishable by it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const hostMock = vi.hoisted(() => ({
  isWeb: true,
  isElectron: false,
  getApiOrigin: () => 'http://127.0.0.1:26866',
  getAccessToken: vi.fn(async () => null),
}));
vi.mock('../platform/host', async (importOriginal) => ({
  ...(await importOriginal()),
  host: hostMock,
}));
vi.mock('./lib/analytics', () => ({ setAntonInstallId: vi.fn() }));

import {
  listDatasourceConnections,
  listSharedDatasourceConnections,
  shareDatasourceConnection,
  fetchOrgConnectionSharing,
  setOrgConnectionSharing,
  createDatasourceConnection,
  getDatasourceConnection,
  editDatasourceConnection,
  deleteDatasourceConnection,
  retryDatasourceValidation,
} from './api';
import { setOrgMode } from '../lib/orgMode';

const res = (body, { ok = true, status = 200 } = {}) => ({
  ok,
  status,
  headers: { get: () => 'application/json' },
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const VERIFIED = {
  id: 7,
  connector_id: 'postgres',
  method: 'host-port',
  name: 'analytics',
  status: 'verified',
  credential_version: 3,
  revision: 6,
  host_masked: 'db.***.example.com',
  port: 5432,
  database: 'analytics',
  username: 'readonly',
  tls_mode: 'system',
};

function lastCall() {
  const [url, init] = global.fetch.mock.calls.at(-1);
  return { url, init, body: init?.body ? JSON.parse(init.body) : undefined };
}

beforeEach(() => {
  setOrgMode(true);
  global.fetch = vi.fn(async () => res(VERIFIED));
});

afterEach(() => {
  setOrgMode(false);
  vi.restoreAllMocks();
});

describe('the datasource relay calls', () => {
  it('lists from the relay, not the OAuth connection route', async () => {
    global.fetch = vi.fn(async () => res([VERIFIED]));
    const rows = await listDatasourceConnections();

    expect(rows).toEqual([VERIFIED]);
    const { url, init } = lastCall();
    expect(url).toBe('http://127.0.0.1:26866/api/v1/connectors/datasources/');
    expect(init.method ?? 'GET').toBe('GET');
  });

  it('creates with the structured body the relay validates', async () => {
    const payload = {
      connector_id: 'postgres',
      method: 'host-port',
      name: 'analytics',
      input_mode: 'structured',
      host: 'db.example.com',
      port: 5432,
      database: 'analytics',
      username: 'readonly',
      password: 'secret',
      tls: { mode: 'system', ca_pem: null },
    };
    await createDatasourceConnection(payload);

    const { url, init, body } = lastCall();
    expect(url).toBe('http://127.0.0.1:26866/api/v1/connectors/datasources/');
    expect(init.method).toBe('POST');
    expect(body).toEqual(payload);
  });

  it('reads and deletes one connection by id', async () => {
    await getDatasourceConnection(7);
    expect(lastCall().url).toBe('http://127.0.0.1:26866/api/v1/connectors/datasources/7');

    global.fetch = vi.fn(async () => ({ ok: true, status: 204, headers: { get: () => null } }));
    await deleteDatasourceConnection(7);
    expect(lastCall().init.method).toBe('DELETE');
  });

  it('sends the revision it believes it is editing, and not the credential version', async () => {
    await editDatasourceConnection(7, { connector_id: 'postgres', password: 'new' }, 6);

    const { url, init, body } = lastCall();
    expect(url).toBe('http://127.0.0.1:26866/api/v1/connectors/datasources/7');
    expect(init.method).toBe('PATCH');
    expect(body.expected_revision).toBe(6);
    expect(body).not.toHaveProperty('expected_version');
  });

  it('retries a failed validation on its own route', async () => {
    await retryDatasourceValidation(7);

    const { url, init } = lastCall();
    expect(url).toBe('http://127.0.0.1:26866/api/v1/connectors/datasources/7/validation-retry');
    expect(init.method).toBe('POST');
  });

  it('refuses to call the relay outside org mode', async () => {
    setOrgMode(false);

    await expect(listDatasourceConnections()).rejects.toThrow(/cloud-only/i);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('the relay error shape', () => {
  it('surfaces the message and keeps the code, instead of [object Object]', async () => {
    global.fetch = vi.fn(async () =>
      res({ detail: { code: 'invalid_connection', message: 'host must be reachable from the internet' } }, { ok: false, status: 400 }),
    );

    const error = await createDatasourceConnection({ connector_id: 'postgres' }).catch((e) => e);

    expect(error.message).toBe('host must be reachable from the internet');
    expect(error.code).toBe('invalid_connection');
    expect(error.status).toBe(400);
  });

  it('carries the code an edit conflict is only distinguishable by', async () => {
    global.fetch = vi.fn(async () =>
      res({ detail: { code: 'stale_version', message: 'this connection changed since you opened it' } }, { ok: false, status: 409 }),
    );

    const error = await editDatasourceConnection(7, {}, 2).catch((e) => e);

    expect(error.code).toBe('stale_version');
    expect(error.message).toBe('this connection changed since you opened it');
  });

  it('leaves the string and list detail shapes exactly as they were', async () => {
    global.fetch = vi.fn(async () => res({ detail: 'plain string detail' }, { ok: false, status: 400 }));
    await expect(listDatasourceConnections()).rejects.toThrow('plain string detail');

    global.fetch = vi.fn(async () =>
      res({ detail: [{ msg: 'field required' }, { msg: 'too long' }] }, { ok: false, status: 422 }),
    );
    await expect(listDatasourceConnections()).rejects.toThrow('field required, too long');
  });
});

describe('the connections shared with the caller', () => {
  const ABILITY = { can_share: true, shares_to_admins: false, members_can_share: true };

  it('reads the shared route and whether the caller may share', async () => {
    const item = { id: 69, connector_id: 'postgres', name: 'Sales', status: 'verified' };
    global.fetch = vi.fn(async () => res({ shared_with_you: [item], sharing: ABILITY }));

    expect(await listSharedDatasourceConnections()).toEqual({ sharedWithYou: [item], sharing: ABILITY });
    expect(lastCall().url).toBe('http://127.0.0.1:26866/api/v1/connectors/datasources/shared');
  });

  it('reads a server without the route as nothing shared and no Share button', async () => {
    global.fetch = vi.fn(async () => res({ detail: 'Not Found' }, { ok: false, status: 404 }));

    expect(await listSharedDatasourceConnections()).toEqual({ sharedWithYou: [], sharing: null });
  });

  it('reads any other failure the same way', async () => {
    global.fetch = vi.fn(async () => { throw new TypeError('network'); });

    expect(await listSharedDatasourceConnections()).toEqual({ sharedWithYou: [], sharing: null });
  });

  it('asks nothing on desktop', async () => {
    setOrgMode(false);

    expect(await listSharedDatasourceConnections()).toEqual({ sharedWithYou: [], sharing: null });
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('sharing a connection', () => {
  it('replaces the whole audience, with the name and description they will see', async () => {
    await shareDatasourceConnection(7, { orgAllowed: false, allowedTeamIds: ['t1'], allowedUserIds: ['u2'],
      name: 'Sales', description: 'Orders' });

    const { url, init, body } = lastCall();
    expect(url).toBe('http://127.0.0.1:26866/api/v1/connectors/datasources/7/sharing');
    expect(init.method).toBe('PUT');
    expect(body).toEqual({ org_allowed: false, allowed_team_ids: ['t1'], allowed_user_ids: ['u2'],
      name: 'Sales', description: 'Orders' });
  });

  it('sends no name or description when it changes only who may use it', async () => {
    await shareDatasourceConnection(7, { orgAllowed: false, allowedTeamIds: [], allowedUserIds: [] });

    expect(lastCall().body).toEqual({ org_allowed: false, allowed_team_ids: [], allowed_user_ids: [] });
  });

  it('keeps auth\'s code on a refusal', async () => {
    global.fetch = vi.fn(async () => res({ detail: { code: 'sharing_disabled', message: 'no' } }, { ok: false, status: 403 }));

    const error = await shareDatasourceConnection(7, { orgAllowed: true, allowedTeamIds: [], allowedUserIds: [] })
      .catch((e) => e);
    expect(error.code).toBe('sharing_disabled');
  });
});

describe('the organization switch', () => {
  it('reads the switch and how many connections it would stop', async () => {
    global.fetch = vi.fn(async () => res({ members_can_share_connections: true, member_shared_connections: 4 }));

    expect(await fetchOrgConnectionSharing()).toEqual({ membersCanShare: true, memberSharedConnections: 4 });
    expect(lastCall().url).toBe('http://127.0.0.1:26866/api/v1/connectors/datasources/org-sharing');
  });

  it.each([
    ['a 404 (no switch)', () => res({ detail: 'Not Found' }, { ok: false, status: 404 })],
    ['a 403 (not an admin)', () => res({ detail: 'Forbidden' }, { ok: false, status: 403 })],
    ['an answer without the switch', () => res({})],
  ])('reads %s as no switch to show', async (_, answer) => {
    global.fetch = vi.fn(async () => answer());

    expect(await fetchOrgConnectionSharing()).toBeNull();
  });

  it('sets the switch', async () => {
    await setOrgConnectionSharing(false);

    const { url, init, body } = lastCall();
    expect(url).toBe('http://127.0.0.1:26866/api/v1/connectors/datasources/org-sharing');
    expect(init.method).toBe('PUT');
    expect(body).toEqual({ members_can_share_connections: false });
  });
});
