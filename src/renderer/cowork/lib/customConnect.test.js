import { describe, expect, it, vi } from 'vitest';

import {
  ADDRESS_FIELD,
  keySentAs,
  connectSpecFor,
  desktopOnlyOffer,
  mayConnectThroughChat,
  connectSuccessSubtitle,
  customConnectPayload,
  describeConnectFailure,
  isCustomConnectionRow,
  toCustomConnectSpec,
  toCustomConnectionRows,
} from './customConnect';
import { toCloudSpec } from './cloudConnectorSpec';
import githubForm from './__fixtures__/connectorSpecs/github.json';
import linearForm from './__fixtures__/connectorSpecs/linear.json';
import postgresForm from './__fixtures__/connectorSpecs/postgres.json';
import slackForm from './__fixtures__/connectorSpecs/slack.json';
import supabaseForm from './__fixtures__/connectorSpecs/supabase.json';

const SPEC = {
  form_id: 'acme_crm-connector',
  title: 'Connect Acme CRM',
  engine: 'acme_crm',
  _connector_id: 'acme_crm',
  fields: [
    { name: 'api_key', label: 'API key', type: 'password', secret: true, required: true, description: 'Use https://api.acme.example' },
  ],
};
const CHECK = { path: '/v1/me' };

describe('the custom connect form', () => {
  it('puts an empty API address with our own help before the template fields', () => {
    const spec = toCustomConnectSpec(SPEC, CHECK, 'Acme CRM');

    expect(spec.fields.map((f) => f.name)).toEqual([ADDRESS_FIELD, 'api_key']);
    const address = spec.fields[0];
    expect(address).toMatchObject({ label: 'API address', required: true, placeholder: '' });
    expect(address.default).toBeUndefined();
    expect(address.description).toMatch(/provider's documentation/);
    expect(address.description).toMatch(/^Only the host .* with no path or version\.$/);
    expect(spec.fields[1].description).toBe('Use https://api.acme.example');
    expect(spec.form_warning).toMatch(/Anton wrote the field names and help/);
    expect(spec._custom_connect).toEqual({ connectorId: 'acme_crm', label: 'Acme CRM', hasCheck: true });
    expect(spec.actions.map((a) => a.kind)).toEqual(['primary', 'cancel']);
  });

  it.each([
    [{ type: 'header', names: ['X-Api-Key'] }, 'Sent as the X-Api-Key header.'],
    [{ type: 'header', names: ['Authorization', 'X-Workspace'] }, 'Sent as the Authorization, X-Workspace headers.'],
    [{ type: 'basic', names: [] }, 'Sent as HTTP Basic sign-in.'],
    [{ type: 'query', names: ['access_key'] }, 'Sent in the request URL as access_key.'],
  ])('says where the key is sent for %j', (summary, sentence) => {
    expect(keySentAs(summary)).toBe(sentence);

    const spec = toCustomConnectSpec(SPEC, CHECK, 'Acme CRM', summary);

    expect(spec.form_warning).toBe(`Anton wrote the field names and help below. Check them against your provider before entering a key. ${sentence}`);
  });

  it.each([null, undefined, {}, { type: 'header', names: [] }, { type: 'query' }, { type: 'oauth', names: ['x'] }])(
    'adds nothing without a usable summary (%j)',
    (summary) => {
      expect(keySentAs(summary)).toBe('');
      expect(toCustomConnectSpec(SPEC, CHECK, 'Acme CRM', summary).form_warning).toBe(
        'Anton wrote the field names and help below. Check them against your provider before entering a key.',
      );
    },
  );

  it('keeps a field the template marks optional optional with Skip, and requires every other', () => {
    const spec = toCustomConnectSpec({
      ...SPEC,
      fields: [
        ...SPEC.fields,
        { name: 'workspace', label: 'Workspace', type: 'password', secret: true, required: false },
        { name: 'region', label: 'Region', type: 'text', secret: false },
      ],
    }, CHECK, 'Acme CRM');

    expect(spec.fields.map((f) => [f.name, f.required, f.skipable])).toEqual([
      [ADDRESS_FIELD, true, false],
      ['api_key', true, false],
      ['workspace', false, true],
      ['region', true, false],
    ]);
  });

  it('requires an optional field that is not secret', () => {
    const spec = toCustomConnectSpec({
      ...SPEC,
      fields: [{ name: 'workspace', label: 'Workspace', type: 'text', secret: false, required: false }],
    }, CHECK, 'Acme CRM');

    expect(spec.fields.find((f) => f.name === 'workspace')).toMatchObject({ required: true, skipable: false });
  });

  it('says nothing of the key when the template cannot be connected', () => {
    const spec = toCustomConnectSpec(SPEC, null, 'Acme CRM', { type: 'header', names: ['X-Api-Key'] });

    expect(spec.form_warning).not.toMatch(/Sent as/);
  });

  it('asks for nothing and says why when the template has no check', () => {
    const spec = toCustomConnectSpec(SPEC, null, 'Acme CRM');

    expect(spec.fields).toEqual([]);
    expect(spec.form_warning).toMatch(/no connection check, so it cannot be connected/);
    expect(spec.form_warning).toMatch(/if it takes none, Anton can use it without a connector/);
    expect(spec._custom_connect.hasCheck).toBe(false);
    expect(spec.actions).toEqual([{ id: 'cancel', label: 'Close', kind: 'cancel' }]);
  });
});

describe('the connect request', () => {
  it('sends the address apart and only the non-empty template values', () => {
    const values = { [ADDRESS_FIELD]: ' api.acme.example ', api_key: 'k', workspace: '' };

    expect(customConnectPayload(values, 'Acme')).toEqual({
      name: 'Acme', address: 'api.acme.example', values: { api_key: 'k' },
    });
  });

  it('leaves a blank value out of the payload', () => {
    const values = { [ADDRESS_FIELD]: 'api.acme.example', api_key: '   ' };

    expect(customConnectPayload(values, 'Acme').values).toEqual({});
  });

  it('keeps a template field whatever its name; the connection name travels apart', () => {
    const values = { [ADDRESS_FIELD]: 'api.acme.example', api_key: 'k', user_label: 'tenant-7' };

    expect(customConnectPayload(values, 'Acme').values).toEqual({ api_key: 'k', user_label: 'tenant-7' });
  });
});

describe('a refused connect', () => {
  it('shows no excerpt for a failed public check, even when the server sends one', () => {
    const err = Object.assign(new Error(''), {
      code: 'public_check_failed',
      body: { detail: { code: 'public_check_failed', provider_status: 500, excerpt: 'secret-looking body' } },
    });

    expect(describeConnectFailure(err)).not.toMatch(/It said/);
  });

  it('says the public check path did not answer and that no key was sent', () => {
    const err = Object.assign(new Error(''), {
      code: 'public_check_failed',
      body: { detail: { code: 'public_check_failed', provider_status: 404, excerpt: '' } },
    });

    expect(describeConnectFailure(err)).toBe(
      'The public check path did not answer, and no key was sent. Check the address, or connect with a key. The provider answered 404.',
    );
  });

  it('names a failed check and shows the provider status and excerpt as text', () => {
    const err = Object.assign(new Error(''), {
      code: 'authentication_failed',
      body: { detail: { code: 'authentication_failed', provider_status: 401, excerpt: '{"error":"bad key ***"}' } },
    });

    expect(describeConnectFailure(err)).toBe(
      'The provider refused these credentials. The provider answered 401. It said: {"error":"bad key ***"}',
    );
  });

  it('names a check path the provider does not have, and suggests the version', () => {
    const err = Object.assign(new Error(''), {
      code: 'check_path_not_found',
      body: { detail: { code: 'check_path_not_found', provider_status: 404, excerpt: '{"message":"Route not found"}' } },
    });

    expect(describeConnectFailure(err)).toBe(
      "The provider has no such path. The connector's paths may be missing a version such as /v2; ask Anton to build the connector again."
      + ' The provider answered 404. It said: {"message":"Route not found"}',
    );
  });

  it.each(['provider_error', 'check_not_protected'])('keeps the version hint off %s', (code) => {
    const err = Object.assign(new Error(''), { code, body: { detail: { provider_status: 500, excerpt: '' } } });

    expect(describeConnectFailure(err)).not.toMatch(/version/);
  });

  it('explains a check that ignores the key', () => {
    const err = Object.assign(new Error(''), { code: 'check_not_protected', body: { detail: { provider_status: 200, excerpt: '' } } });

    expect(describeConnectFailure(err)).toMatch(/^The check answered without your key.* The provider answered 200\.$/);
  });

  it("passes the server's own sentence through for a refusal before the check", () => {
    const err = Object.assign(new Error('The API address cannot include a path; type only the address, like api.example.com. If your provider\'s address includes a path or version such as /v2, ask Anton to build the connector again with it in the connector\'s paths.'), {
      code: 'invalid_address', body: { detail: { code: 'invalid_address', message: 'x' } },
    });

    expect(describeConnectFailure(err)).toBe('The API address cannot include a path; type only the address, like api.example.com. If your provider\'s address includes a path or version such as /v2, ask Anton to build the connector again with it in the connector\'s paths.');
  });

  it('falls back to a plain sentence', () => {
    expect(describeConnectFailure({})).toBe('Could not connect.');
  });
});

describe('stored custom connections', () => {
  it('read as custom rows the connections page renders', () => {
    const [row] = toCustomConnectionRows([
      { id: 7, connector_id: 'acme_crm', name: 'Acme', status: 'verified', template_missing: true, updated_at: '2026-11-09T10:00:00Z' },
      null,
    ]);

    expect(isCustomConnectionRow(row)).toBe(true);
    expect(row).toMatchObject({
      connectionId: 7, engine: 'acme_crm', name: 'Acme', custom: true, status: 'connected', templateMissing: true,
      updatedAt: '2026-11-09T10:00:00Z',
    });
    expect(toCustomConnectionRows('nope')).toEqual([]);
    expect(isCustomConnectionRow({ engine: 'gmail' })).toBe(false);
  });
});

describe('the form a picked connector opens', () => {
  const full = { id: 'acme_crm', custom: true, check: CHECK };

  it('is the custom connect form for a custom connector in cloud', () => {
    const spec = connectSpecFor({ full, baseSpec: SPEC, label: 'Acme CRM', orgMode: true });

    expect(spec._custom_connect).toMatchObject({ connectorId: 'acme_crm', hasCheck: true });
    expect(spec.fields[0].name).toBe(ADDRESS_FIELD);
  });

  it('carries the server summary of where the key is sent', () => {
    const withSummary = { ...full, auth_summary: { type: 'query', names: ['access_key'] } };

    const spec = connectSpecFor({ full: withSummary, baseSpec: SPEC, label: 'Acme CRM', orgMode: true });

    expect(spec.form_warning).toMatch(/Sent in the request URL as access_key\.$/);
  });

  it('is the spec as is on desktop, custom or not', () => {
    expect(connectSpecFor({ full, baseSpec: SPEC, label: 'Acme CRM', orgMode: false })).toBe(SPEC);
  });

  it('is the hosted shape for any other connector in cloud', () => {
    const base = { ...SPEC, methods: [{ id: 'm', fields: [], cloud: { available: true, fields: [] } }] };

    const spec = connectSpecFor({ full: { id: 'postgres' }, baseSpec: base, label: 'PostgreSQL', orgMode: true });

    expect(spec._cloud_datasource).toBe(true);
    expect(spec._custom_connect).toBeUndefined();
  });
});

// The forms below are copies of cowork-server's connector specs
// (cowork/services/connectors/specs/<id>.json, its `form`) at 7aefbd01.
describe('a built-in connector on the hosted Connect page', () => {
  const pick = (id, form, { orgMode = true, editingConnection = null, sharingOn = false } = {}) => connectSpecFor({
    full: { id }, baseSpec: { ...form, engine: id, _connector_id: id }, label: id, orgMode, editingConnection, sharingOn,
  });
  const ids = (spec) => spec.methods.map((m) => m.id);

  it.each([
    ['linear', linearForm, ['browser_oauth_builtin', 'oauth']],
    ['github', githubForm, ['browser_oauth_builtin', 'oauth']],
    ['slack', slackForm, ['browser_oauth_builtin', 'mcp', 'oauth']],
  ])('offers %s only its sign-in methods, never a token form the server refuses', (id, form, kept) => {
    const spec = pick(id, form);

    expect(ids(spec)).toEqual(kept);
    expect(spec._cloud_datasource).toBeUndefined();
  });

  it('keeps every method on desktop', () => {
    const base = { ...linearForm, engine: 'linear', _connector_id: 'linear' };

    expect(connectSpecFor({ full: { id: 'linear' }, baseSpec: base, label: 'Linear', orgMode: false })).toBe(base);
  });

  const editing = {
    datasourceId: 7, revision: 3, name: 'prod', hostMasked: 'db***om', port: 5432,
    database: 'appdb', dbSchema: null, username: 'dbuser', tlsMode: 'system',
  };

  it.each([
    ['postgres', 'new connection', postgresForm, null],
    ['postgres', 'edit', postgresForm, editing],
    ['supabase', 'new connection', supabaseForm, null],
    ['supabase', 'edit', supabaseForm, editing],
  ])('shapes the %s database form exactly as before (%s)', (id, _case, form, editingConnection) => {
    const base = { ...form, engine: id, _connector_id: id };

    const spec = pick(id, form, { editingConnection });

    expect(spec).toEqual(toCloudSpec(base, editingConnection));
    expect(spec._cloud_datasource).toBe(true);
    if (editingConnection) expect(spec._datasource_edit).toEqual({ id: 7, expectedRevision: 3 });
  });

  it('adds the budget limits to the database form only, never to the sign-in beside it', () => {
    const spec = pick('supabase', supabaseForm, { sharingOn: true });
    const signIns = spec.methods.filter((m) => m.oauth);
    const databaseForms = spec.methods.filter((m) => !m.oauth);

    expect(signIns).toEqual(supabaseForm.methods.filter((m) => m.oauth));
    expect(signIns.length).toBeGreaterThan(0);
    expect(databaseForms.length).toBeGreaterThan(0);
    for (const method of databaseForms) {
      expect(method.fields.map((f) => f.name)).toEqual(expect.arrayContaining(['max_concurrent', 'max_per_minute']));
    }
  });
});

describe('a connector whose form could not be loaded', () => {
  it('never falls back to a connect chat when it is a custom connector in cloud', () => {
    expect(mayConnectThroughChat({ orgMode: true, connector: { id: 'acme_crm', custom: true } })).toBe(false);
  });

  it('may still fall back for any other connector, and on desktop', () => {
    expect(mayConnectThroughChat({ orgMode: true, connector: { id: 'gmail' } })).toBe(true);
    expect(mayConnectThroughChat({ orgMode: false, connector: { id: 'acme_crm', custom: true } })).toBe(true);
  });
});

describe('the offer for a connector cloud does not run yet', () => {
  const HASDATA_CUSTOM = { id: 'hasdata_custom', label: 'HasData', custom: true };

  it("connects the member's own custom one first", () => {
    const connect = vi.fn();
    const build = vi.fn();
    const offer = desktopOnlyOffer({ connector: { id: 'hasdata', label: 'HasData' }, customMatch: HASDATA_CUSTOM, canBuild: true, connect, build });

    expect(offer.kind).toBe('connect');
    offer.onAccept();
    expect(connect).toHaveBeenCalledWith(HASDATA_CUSTOM);
    expect(build).not.toHaveBeenCalled();
  });

  it('offers to build one, naming the connector, when there is none', () => {
    const build = vi.fn();
    const offer = desktopOnlyOffer({ connector: { id: 'hasdata', label: 'HasData' }, customMatch: null, canBuild: true, connect: vi.fn(), build });

    expect(offer.kind).toBe('build');
    offer.onAccept();
    expect(build).toHaveBeenCalledWith('HasData');
  });

  it('offers nothing for SharePoint, which has its own form', () => {
    const custom = { id: 'sharepoint_custom', label: 'SharePoint', custom: true };
    expect(desktopOnlyOffer({ connector: { id: 'sharepoint', label: 'SharePoint' }, customMatch: custom, canBuild: true, connect: vi.fn(), build: vi.fn() })).toBeNull();
  });

  it('offers nothing when no custom one exists and none can be built', () => {
    expect(desktopOnlyOffer({ connector: { id: 'hasdata', label: 'HasData' }, customMatch: null, canBuild: false, connect: vi.fn(), build: vi.fn() })).toBeNull();
  });
});

describe('the success screen after a connect', () => {
  const basicSpec = toCustomConnectSpec({
    ...SPEC,
    fields: [
      { name: 'username', label: 'Username', type: 'password', secret: true, required: true },
      { name: 'password', label: 'Password', type: 'password', secret: true, required: false },
    ],
  }, CHECK, 'Acme CRM');

  it('keeps the plain message when a required secret was entered beside a skipped password', () => {
    expect(connectSuccessSubtitle(basicSpec, { username: 'u' }, ['password'])).toMatch(/your credentials are stored/);
  });

  it('keeps the plain message when a required org token was entered beside a skipped api key', () => {
    const spec = toCustomConnectSpec({
      ...SPEC,
      fields: [
        { name: 'org_token', label: 'Org token', type: 'password', secret: true, required: true },
        { name: 'api_key', label: 'API key', type: 'password', secret: true, required: false },
      ],
    }, CHECK, 'Acme CRM');

    expect(connectSuccessSubtitle(spec, { org_token: 't' }, ['api_key'])).toMatch(/your credentials are stored/);
  });

  it('counts a blank optional value as skipped', () => {
    const spec = toCustomConnectSpec({
      ...SPEC,
      fields: [{ name: 'api_key', label: 'API key', type: 'password', secret: true, required: false }],
    }, CHECK, 'Acme CRM');

    expect(connectSuccessSubtitle(spec, { api_key: '   ' }, [])).toMatch(/proved only that the API answers/);
  });

  const optionalSpec = toCustomConnectSpec({
    ...SPEC,
    fields: [{ name: 'api_key', label: 'API key', type: 'password', secret: true, required: false }],
  }, CHECK, 'Acme CRM');

  it('says the check proved only that the API answers when every optional field was skipped', () => {
    expect(connectSuccessSubtitle(optionalSpec, {}, ['api_key'])).toMatch(/proved only that the API answers, not that a key works/);
  });

  it('keeps the plain message when the optional key was entered', () => {
    expect(connectSuccessSubtitle(optionalSpec, { api_key: 'k' }, [])).toMatch(/your credentials are stored/);
  });

  it('keeps the plain message when only some optional fields were skipped', () => {
    const two = toCustomConnectSpec({
      ...SPEC,
      fields: [
        { name: 'api_key', label: 'API key', type: 'password', secret: true, required: false },
        { name: 'token', label: 'Token', type: 'password', secret: true, required: false },
      ],
    }, CHECK, 'Acme CRM');

    expect(connectSuccessSubtitle(two, { token: 't' }, ['api_key'])).toMatch(/your credentials are stored/);
  });

  it('keeps the plain message when the form had no optional field', () => {
    const required = toCustomConnectSpec(SPEC, CHECK, 'Acme CRM');

    expect(connectSuccessSubtitle(required, { api_key: 'k' }, [])).toMatch(/your credentials are stored/);
  });
});

describe('the budget limits on a database form', () => {
  const SPEC = { engine: 'postgres', methods: [{ id: 'host-port', cloud: { available: true, fields: [{ name: 'host' }] } }] };
  const names = (spec) => spec.methods[0].fields.map((f) => f.name);

  it('are on a new connection while sharing is on', () => {
    expect(names(connectSpecFor({ full: {}, baseSpec: SPEC, label: 'x', orgMode: true, sharingOn: true }))).toContain('max_concurrent');
    expect(names(connectSpecFor({ full: {}, baseSpec: SPEC, label: 'x', orgMode: true, sharingOn: false }))).not.toContain('max_concurrent');
  });

  it('are on an edit only for a connection you manage', () => {
    const edit = (editable) => connectSpecFor({
      full: {}, baseSpec: SPEC, label: 'x', orgMode: true, sharingOn: true,
      editingConnection: { datasourceId: 7, name: 'Sales', revision: 1, editable },
    });

    expect(names(edit(true))).toContain('max_per_minute');
    expect(names(edit(null))).not.toContain('max_per_minute');
  });
});
