import { afterEach, expect, it, vi } from 'vitest';
import type { TrayAnchor } from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { MalformedBody } from '../health/parseHelpers';
import { readPassageWriter } from './threadModel';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));

afterEach(() => { vi.resetAllMocks(); });

const anchor: TrayAnchor = { page_id: 'pg 1', version: 3, block_line: 3, quote: 'runs passed', end_quote: null, prefix: '', suffix: '' };
const signal = new AbortController().signal;

it.each(['plan-12', null])('asks who wrote the anchored words, on their page (%s)', async (session_id) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ session_id }));
  expect(await readPassageWriter(anchor, signal)).toBe(session_id);
  const [url, init] = vi.mocked(authFetch).mock.calls[0];
  expect(url).toBe('http://localhost/api/v1/factory/library/pages/pg%201/passage-writer');
  expect(init).toMatchObject({ method: 'POST', body: JSON.stringify(anchor) });
});

it.each([{}, { session_id: 7 }, { session_id: '' }, []])('refuses an answer that names no writer and no null (%o)', async (body) => {
  vi.mocked(authFetch).mockResolvedValue(Response.json(body));
  await expect(readPassageWriter(anchor, signal)).rejects.toThrow(MalformedBody);
});

it('never reads a refusal as words no agent wrote', async () => {
  vi.mocked(authFetch).mockResolvedValue(Response.json({ detail: 'not_found' }, { status: 404 }));
  await expect(readPassageWriter(anchor, signal)).rejects.toThrow();
});
