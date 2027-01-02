import { describe, expect, it, vi } from 'vitest';
import { countKindOverrides, listKindPicks, removeKindPick, saveDefaultPick, type KindPickRow } from './api';

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('../../api', () => ({ BASE: 'http://127.0.0.1:26866/api/v1', authFetch }));

const own: KindPickRow = {
  id: 'own', owner_user_id: 'alex', work_kind: 'refactor', project_id: null,
  harness: 'claude_code', launch_mode: 'own_login', model: 'sonnet', effort: 'high', ultracode: false, mode: 'manual',
};

describe('Factory pick settings', () => {
  it('counts effective changes in the chosen project, including an override when no personal row exists', () => {
    const local = { ...own, id: 'project', project_id: 'alpha' };
    expect(countKindOverrides([own, local], 'alpha')).toBe(0);
    expect(countKindOverrides([own, { ...local, mode: 'auto' }], 'alpha')).toBe(1);
    expect(countKindOverrides([local], 'alpha')).toBe(1);
    expect(countKindOverrides([own, local], 'beta')).toBe(0);
  });

  it('reads the stored family beside its displayed version and leaves a pin alone', async () => {
    const hub = { ...own, launch_mode: 'mindshub', model: 'claude-sonnet-5-5' };
    const rows = [{ ...hub, model_alias: 'sonnet' }, { ...hub, id: 'project', project_id: 'alpha', model_alias: null }];
    authFetch.mockResolvedValueOnce(Response.json(rows));
    expect(await listKindPicks('alpha')).toEqual(rows);
  });

  it('addresses just the selected scope and reads the stored values', async () => {
    authFetch.mockResolvedValueOnce(Response.json([own]));
    expect(await listKindPicks(null)).toEqual([own]);
    expect(authFetch.mock.lastCall?.[0]).toBe('http://127.0.0.1:26866/api/v1/factory/kind-of-work');
    authFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await removeKindPick('refactor', 'alpha');
    expect(authFetch.mock.lastCall?.[0]).toBe('http://127.0.0.1:26866/api/v1/factory/kind-of-work/refactor?project_id=alpha');
    const pick = { model: null, effort: 'low', ultracode: false };
    authFetch.mockResolvedValueOnce(Response.json({ harness: 'codex', ...pick }));
    expect(await saveDefaultPick('codex', pick)).toEqual({ harness: 'codex', ...pick });
    expect(authFetch.mock.lastCall?.[0]).toBe('http://127.0.0.1:26866/api/v1/factory/default-picks/codex');
  });
});
