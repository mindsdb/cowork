import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { HistoricalPage } from './HistoricalPage';
import type { PageVersionDetail } from './pages';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));
vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));
afterEach(() => vi.resetAllMocks());

const page = { pageId: 'p1', version: 3, title: 'Login flake' };
const versionPath = 'http://localhost/api/v1/factory/library/pages/p1/versions/3';

function revision(body: string, overrides: Partial<PageVersionDetail> = {}) {
  const detail: PageVersionDetail = {
    page_id: page.pageId, version: page.version, base_version: 2, sha256: 'sha3',
    actor: { kind: 'session', id: 'writer' }, actor_name: 'Build', actor_flow_agent: 'build',
    created_at: '2026-12-06T10:00:00Z',
    restored_from: null, summary: null, body_markdown: body, ...overrides,
  };
  return new Response(JSON.stringify(detail));
}

it('reads the requested revision and renders its Markdown without interactive charts or forms', async () => {
  const text = ['This is the **older passage**. [Another page](library:p2)', '', '```chartjs', '{"type":"pie"}', '```', '',
    '```data-vault-form', '{"title":"Example"}', '```'].join('\n');
  vi.mocked(authFetch).mockResolvedValueOnce(revision(text));
  render(<HistoricalPage {...page} onClose={vi.fn()} />);
  const dialog = await screen.findByRole('dialog', { name: page.title });
  expect((await within(dialog).findByText('older passage')).tagName).toBe('STRONG');
  expect(within(dialog).getByText('Version 3')).toBeInTheDocument();
  expect(within(dialog).getByText('{"type":"pie"}').closest('code')).toBeInTheDocument();
  expect(within(dialog).getByText('{"title":"Example"}').closest('code')).toBeInTheDocument();
  expect(dialog.querySelector('canvas, iframe, form')).toBeNull();
  fireEvent.click(within(dialog).getByText('Another page'));
  expect(authFetch).toHaveBeenCalledTimes(1);
  expect(within(dialog).getByText('older passage')).toBeInTheDocument();
  expect(authFetch).toHaveBeenCalledWith(versionPath, expect.objectContaining({ signal: expect.anything() }));
});

it.each([[true, 2], [false, 1]])('marks the questions the sidecar reads, on shared findings = %s', async (sharedFindings, questions) => {
  vi.mocked(authFetch).mockResolvedValueOnce(revision('## Needs your word\n\n- [q1] One?\n\n* [q2] Two?\n'));
  render(<HistoricalPage {...page} sharedFindings={sharedFindings} onClose={vi.fn()} />);
  const dialog = await screen.findByRole('dialog', { name: page.title });
  await within(dialog).findByText('One?');
  expect(dialog.querySelectorAll('li[data-needs-word="open"]')).toHaveLength(questions);
});

it.each([
  ['missing revision', () => new Response(null, { status: 404 })],
  ['different revision', () => revision('Unrelated text', { version: 4 })],
  ['different page', () => revision('Unrelated text', { page_id: 'p2' })],
] as const)('retries the same revision after a %s response', async (_reason, failed) => {
  vi.mocked(authFetch).mockResolvedValueOnce(failed()).mockResolvedValueOnce(revision('Original text'));
  render(<HistoricalPage {...page} onClose={vi.fn()} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load this page.');
  expect(screen.queryByText('Unrelated text')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('Original text')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(vi.mocked(authFetch).mock.calls.map(([url]) => url)).toEqual([versionPath, versionPath]);
});

it('aborts a pending read when the person closes the dialog', async () => {
  let release!: (value: Response) => void;
  vi.mocked(authFetch).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  function Host() {
    const [open, setOpen] = useState(true);
    return open ? <HistoricalPage {...page} onClose={() => setOpen(false)} /> : null;
  }
  render(<Host />);
  expect(await screen.findByRole('status')).toHaveTextContent('Loading');
  const signal = vi.mocked(authFetch).mock.calls[0][1]?.signal;
  expect(signal?.aborted).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(signal?.aborted).toBe(true);
  await act(async () => release(revision('Late reply')));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('Late reply')).toBeNull();
});
