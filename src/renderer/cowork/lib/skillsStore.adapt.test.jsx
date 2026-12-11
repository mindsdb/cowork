import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  fetchSkills: vi.fn(),
  saveSkill: vi.fn(),
  deleteSkill: vi.fn(),
  setSkillSharing: vi.fn(),
  setSkillAccess: vi.fn(),
  setSkillEnabledForMe: vi.fn(),
  adaptSkill: vi.fn(),
  resetSkill: vi.fn(),
  keepMySkill: vi.fn(),
}));

vi.mock('../api', () => api);

import { adaptSkillAndSync, keepMySkillAndSync, resetSkillAndSync, useSkills } from './skillsStore';

const builtin = { label: 'kickoff-ticket', canAdapt: true };
const yours = { label: 'kickoff-ticket', adaptation: { form: 'copy', state: 'update_available', adaptedFrom: 'v1', current: 'v2' } };
const kept = { ...yours, adaptation: { ...yours.adaptation, state: 'up_to_date' } };

beforeEach(() => {
  vi.clearAllMocks();
});

/* Every caller of an adapt write (the editor, the Skills page's Reset, the
   Kinds pane's Keep mine, Got it and Reset) relies on the write itself to
   refresh the shared list, so each wrapper is tested here, at the write. */
describe.each([
  ['adaptSkillAndSync', () => adaptSkillAndSync('kickoff-ticket', { form: 'copy', declarative: 'Mine.' }), 'adaptSkill', [builtin], [yours]],
  ['resetSkillAndSync', () => resetSkillAndSync('kickoff-ticket'), 'resetSkill', [yours], [builtin]],
  ['keepMySkillAndSync', () => keepMySkillAndSync('kickoff-ticket'), 'keepMySkill', [yours], [kept]],
])('%s', (_name, write, call, before, after) => {
  it('writes, then refreshes the shared list every surface reads', async () => {
    api.fetchSkills.mockResolvedValueOnce({ skills: before });
    const { result } = renderHook(() => useSkills());
    await act(async () => { await result.current.reload(); });
    await waitFor(() => expect(result.current.skills).toEqual(before));

    api[call].mockResolvedValueOnce(after[0]);
    api.fetchSkills.mockResolvedValueOnce({ skills: after });
    let answer;
    await act(async () => { answer = await write(); });

    expect(answer).toEqual(after[0]);
    expect(api[call]).toHaveBeenCalledTimes(1);
    expect(api[call].mock.calls[0][0]).toBe('kickoff-ticket');
    expect(api[call].mock.invocationCallOrder[0]).toBeLessThan(api.fetchSkills.mock.invocationCallOrder.at(-1));
    expect(result.current.skills).toEqual(after);
  });

  it('re-throws a refusal and leaves the list as it was', async () => {
    api.fetchSkills.mockResolvedValueOnce({ skills: before });
    const { result } = renderHook(() => useSkills());
    await act(async () => { await result.current.reload(); });
    const reads = api.fetchSkills.mock.calls.length;

    api[call].mockRejectedValueOnce(new Error('refused'));
    await expect(write()).rejects.toThrow('refused');
    expect(api.fetchSkills).toHaveBeenCalledTimes(reads);
    expect(result.current.skills).toEqual(before);
  });
});

it('sends the adapt body as given', async () => {
  api.fetchSkills.mockResolvedValue({ skills: [] });
  api.adaptSkill.mockResolvedValue(yours);
  await adaptSkillAndSync('cowork-factory:kickoff-ticket', { form: 'thin', declarative: 'Body.' });
  expect(api.adaptSkill).toHaveBeenCalledExactlyOnceWith('cowork-factory:kickoff-ticket', { form: 'thin', declarative: 'Body.' });
});
