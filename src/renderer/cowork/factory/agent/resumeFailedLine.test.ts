import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../platform/host', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../platform/host')>();
  return { ...actual, host: { ...actual.host, homeDir: '/Users/me' } };
});

import type { ResumeResult } from '../../../../shared/factory-launch';
import { sharedTranslator } from '../../../lib/i18n';
import { resumeFailedLine, startAgainFailedLine } from './resumeFailedLine';
import { resumeRefusal } from './useRelaunch';

const t = sharedTranslator('factory');
const line = (result: Exclude<ResumeResult, { readonly ok: true }>) => startAgainFailedLine(resumeRefusal(result), t);

describe('startAgainFailedLine', () => {
  /* Desktop main stops the waiting tab before the relaunch, so a refusal
     that names what to fix says so, as Resume's line does. */
  it('names the extra folder, the skill or the team skill sources that stopped the relaunch, as Resume does', () => {
    const refusals: Exclude<ResumeResult, { readonly ok: true }>[] = [
      { ok: false, reason: 'extra_folder_unavailable', folder: '/Users/me/notes' },
      { ok: false, reason: 'skill_unavailable', skill: { layer: 'yours', name: 'deploy' } },
      { ok: false, reason: 'skill_unavailable', skill: null },
      { ok: false, reason: 'team_sources_unreadable' },
      { ok: false, reason: 'skill_files_unsupported' },
      { ok: false, reason: 'library_folder_overlaps_config', overlap: { libraryFolder: '/Users/me/lib', configFolder: '/Users/me/.claude' } },
    ];
    for (const refusal of refusals) expect(line(refusal), refusal.reason).toBe(resumeFailedLine(resumeRefusal(refusal), t));
    expect(line(refusals[0])).toContain('~/notes');
  });

  it("keeps Start again's own lines, and says only that the agent didn't start for any other reason", () => {
    expect(line({ ok: false, reason: 'hooks_untrusted' })).toBe(t('agent.startAgainUntrusted'));
    expect(line({ ok: false, reason: 'relaunch_unanswered_version_mismatch' })).toBe(t('launch.refusals.sidecar_outdated'));
    expect(line({ ok: false, reason: 'not_found' })).toBe(t('agent.startAgainFailed'));
    expect(line({ ok: false, reason: 'skill_missing', slug: 'deploy', chain: [] })).toBe(t('agent.startAgainFailed'));
    expect(line({ ok: false, reason: 'extra_folder_unavailable', folder: null })).toBe(t('agent.startAgainFailed'));
  });
});
