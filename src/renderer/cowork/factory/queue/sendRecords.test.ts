import { afterEach, describe, expect, it, vi } from 'vitest';
import { FACTORY_SEND_RECORDS_PATH, type SendRecordRow } from '../../../../shared/factory-contract';
import { listSendRecords, sendRecordOf } from './sendRecords';

const REC = 'rec_' + 'a'.repeat(32);

const row: SendRecordRow = {
  record_id: REC, session_id: 'coord-1', agent_name: 'coord-general', box: 'dock', state: 'needs_attention',
  reason: 'writer_stopped', text: 'Which items wait on review?', created_at: '2026-12-13T10:00:00Z',
  updated_at: '2026-12-13T10:05:00Z', written_at: '2026-12-13T10:00:02Z', taken_at: null, read_at: '2026-12-13T10:00:03Z',
  answered_at: null, resolved_at: null,
};

afterEach(() => { vi.unstubAllGlobals(); });

describe('a send record row', () => {
  it('reads every field the contract names', () => {
    expect(sendRecordOf({ ...row, extra: 1 })).toEqual(row);
  });

  it.each<[string, Record<string, unknown>]>([
    ['an id that isn’t a record id', { record_id: 'rec_1' }],
    ['a box Cowork doesn’t send from', { box: 'mail_delivery' }],
    ['a state the contract doesn’t name', { state: 'working' }],
    ['a reason the contract doesn’t name', { reason: 'tab_gone' }],
    ['empty text', { text: '' }],
    ['a missing read time', { read_at: undefined }],
  ])('refuses %s', (_name, change) => {
    expect(() => sendRecordOf({ ...row, ...change })).toThrow();
  });
});

describe('the records read', () => {
  it('asks for the session’s records and keeps only that session’s', async () => {
    const fetch = vi.fn<(url: RequestInfo | URL) => Promise<Response>>(async () => new Response(JSON.stringify({
      records: [row, { ...row, record_id: 'rec_' + 'b'.repeat(32), session_id: 'build-1' }],
    })));
    vi.stubGlobal('fetch', fetch);
    const records = await listSendRecords('coord-1', new AbortController().signal);
    const url = new URL(String(fetch.mock.calls[0][0]));
    expect(url.pathname).toBe(FACTORY_SEND_RECORDS_PATH);
    expect([...url.searchParams]).toEqual([['session_id', 'coord-1']]);
    expect(records).toEqual([row]);
  });

  it('throws on a refusal, so the box keeps what it shows', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
    await expect(listSendRecords('coord-1', new AbortController().signal)).rejects.toThrow();
  });
});
