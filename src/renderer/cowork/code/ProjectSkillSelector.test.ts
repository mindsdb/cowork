import { describe, expect, it } from 'vitest';

import type { ProjectSkillSource } from './api';
import { setSourceSkills, sourceSkillsState } from './ProjectSkillSelector';

const SOURCE = 'src_team';
const OTHER = 'src_other';
const LISTED = ['kickoff-ticket/SKILL.md', 'release-notes/SKILL.md', 'AGENTS.md'];
/* A path the Factory's list leaves out, which Code mode can still switch on. */
const WORKFLOW = '.github/workflows/lint.yml';
const OTHER_ON: ProjectSkillSource = { source_id: OTHER, enabled_paths: ['platform-guide/SKILL.md'] };

describe('sourceSkillsState', () => {
  it('reads off when none of the listed paths is on, even with the source saved for an unlisted one', () => {
    expect(sourceSkillsState([], SOURCE, LISTED)).toBe('off');
    expect(sourceSkillsState([OTHER_ON, { source_id: SOURCE, enabled_paths: [WORKFLOW] }], SOURCE, LISTED)).toBe('off');
  });

  it('reads on when every listed path is on', () => {
    expect(sourceSkillsState([{ source_id: SOURCE, enabled_paths: [...LISTED, WORKFLOW] }], SOURCE, LISTED)).toBe('on');
  });

  it('reads mixed when only some listed paths are on', () => {
    expect(sourceSkillsState([{ source_id: SOURCE, enabled_paths: [LISTED[1]] }], SOURCE, LISTED)).toBe('mixed');
  });

  it('reads off with no path listed', () => {
    expect(sourceSkillsState([{ source_id: SOURCE, enabled_paths: [WORKFLOW] }], SOURCE, [])).toBe('off');
  });

  it("reads another source's paths as none of this one's", () => {
    expect(sourceSkillsState([{ source_id: OTHER, enabled_paths: LISTED }], SOURCE, LISTED)).toBe('off');
  });
});

describe('setSourceSkills', () => {
  it('turns every listed path on, keeping the ones already on and other sources', () => {
    const selected: ProjectSkillSource[] = [OTHER_ON, { source_id: SOURCE, enabled_paths: [WORKFLOW, LISTED[1]] }];
    expect(setSourceSkills(selected, SOURCE, LISTED, true)).toEqual([
      OTHER_ON, { source_id: SOURCE, enabled_paths: [WORKFLOW, LISTED[1], LISTED[0], LISTED[2]] },
    ]);
  });

  it('adds the source when none of its paths was on', () => {
    expect(setSourceSkills([OTHER_ON], SOURCE, LISTED, true)).toEqual([OTHER_ON, { source_id: SOURCE, enabled_paths: LISTED }]);
  });

  it('turns only the listed paths off, so an unlisted saved path stays on', () => {
    const selected: ProjectSkillSource[] = [{ source_id: SOURCE, enabled_paths: [...LISTED, WORKFLOW] }, OTHER_ON];
    expect(setSourceSkills(selected, SOURCE, LISTED, false)).toEqual([{ source_id: SOURCE, enabled_paths: [WORKFLOW] }, OTHER_ON]);
  });

  it('drops a source left with no path', () => {
    const selected: ProjectSkillSource[] = [{ source_id: SOURCE, enabled_paths: [LISTED[0]] }, OTHER_ON];
    expect(setSourceSkills(selected, SOURCE, LISTED, false)).toEqual([OTHER_ON]);
  });

  it('changes nothing with no path listed', () => {
    const selected: ProjectSkillSource[] = [{ source_id: SOURCE, enabled_paths: [WORKFLOW] }];
    expect(setSourceSkills(selected, SOURCE, [], true)).toEqual(selected);
    expect(setSourceSkills(selected, SOURCE, [], false)).toEqual(selected);
    expect(setSourceSkills(selected, SOURCE, [], true)).not.toBe(selected);
  });

  it('returns a new list and leaves its input as it was', () => {
    const selected: ProjectSkillSource[] = [{ source_id: SOURCE, enabled_paths: [LISTED[0], WORKFLOW] }, OTHER_ON];
    const before = structuredClone(selected);
    const on = setSourceSkills(selected, SOURCE, LISTED, true);
    const off = setSourceSkills(selected, SOURCE, LISTED, false);
    expect(selected).toEqual(before);
    expect(on).not.toBe(selected);
    expect(off).not.toBe(selected);
    expect(on[0]).not.toBe(selected[0]);
    expect(off[0]).not.toBe(selected[0]);
  });
});
