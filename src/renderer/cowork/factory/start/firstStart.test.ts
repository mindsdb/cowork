import { expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { readFirstStart, readLaunchOpening } from './firstStart';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: '' }));

it('recognizes an approved hosted hand-off with a reserved session before spawn', async () => {
  const record = { work_item_id: 'wi_12', ask_id: 'ask', opened_seq: 12, original_opening: false, state: 'approved',
    pick: { model: null, effort: null, ultracode: false }, work_kind: 'general', flow_agent: 'answer',
    start_line: 'Read the report.', session_id: 'reserved-session' };
  const signal = new AbortController().signal;
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(record));
  expect(await readLaunchOpening('wi_12', signal, 'ask')).toEqual(record);

  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...record, state: 'open' }));
  await expect(readLaunchOpening('wi_12', signal)).rejects.toThrow();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...record, pick: { ...record.pick, harness: 'codex_engine' } }));
  await expect(readLaunchOpening('wi_12', signal)).rejects.toThrow();

  const first = { ...record, flow_agent: 'start_work', start_line: undefined };
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(first));
  await expect(readFirstStart('wi_12', signal)).rejects.toThrow();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json({ ...first, session_id: null }));
  expect(await readFirstStart('wi_12', signal)).toMatchObject({ state: 'approved', session_id: null });
});
