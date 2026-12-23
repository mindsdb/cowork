import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { ProjectSkillSource, SkillLibraryItem } from './api';
import { ProjectSkillSelector } from './ProjectSkillSelector';

const SOURCE = 'src_team';
const CODING_PATH = 'standards/coding-standards.md';

function teamItem(name: string, path: string, fields: Partial<SkillLibraryItem> = {}): SkillLibraryItem {
  return {
    id: `${SOURCE}:${path}`, kind: 'skill', name, description: '', origin: 'team', source_id: SOURCE, source_name: 'team-guides', path,
    enabled: true, enabled_project_ids: [], ...fields,
  };
}
const REVIEW = teamItem('Review', 'review/SKILL.md');
const RELEASE = teamItem('Release', 'release/SKILL.md');
const CODING = teamItem('coding-standards.md', CODING_PATH, { kind: 'standard', standard: 'coding' });

function Picker({ items, initial, onChange }: {
  items: SkillLibraryItem[]; initial: ProjectSkillSource[]; onChange?: (sources: ProjectSkillSource[]) => void;
}) {
  const [selected, setSelected] = useState(initial);
  return <ProjectSkillSelector items={items} selected={selected} loading={false} error="" onOpenSkills={() => {}}
    onChange={(sources) => { onChange?.(sources); setSelected(sources); }} />;
}

describe("Code mode's project skill picker with a team source's standards", () => {
  it('lists no standard and counts none, saved or not', async () => {
    const user = userEvent.setup();
    render(<Picker items={[REVIEW, RELEASE, CODING]} initial={[{ source_id: SOURCE, enabled_paths: [REVIEW.path, CODING_PATH] }]} />);
    await user.click(screen.getByText('1 skill added', { selector: 'strong' }));
    expect(screen.getByRole('checkbox', { name: /^Review/ })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /^Release/ })).not.toBeChecked();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.queryByText(/coding-standards\.md/)).toBeNull();
    expect(screen.getByText('1 skill added', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('Review', { selector: 'small' })).toBeInTheDocument();
  });

  it('counts no standard while the library loads, or once it has failed to', () => {
    render(<Picker items={[]} initial={[{ source_id: SOURCE, enabled_paths: [REVIEW.path, CODING_PATH, 'standards/review-rules.md'] }]} />);
    expect(screen.getByText('1 skill added', { selector: 'strong' })).toBeInTheDocument();
  });

  it('reads as nothing chosen when only a standard is on', () => {
    render(<Picker items={[REVIEW, CODING]} initial={[{ source_id: SOURCE, enabled_paths: [CODING_PATH] }]} />);
    expect(screen.getByText('Choose skills', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('1 available')).toBeInTheDocument();
  });

  it('keeps a saved standard when it switches a skill on, and when it switches the last skill off', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Picker items={[REVIEW, CODING]} initial={[{ source_id: SOURCE, enabled_paths: [CODING_PATH] }]} onChange={onChange} />);
    await user.click(screen.getByText('Choose skills', { selector: 'strong' }));
    await user.click(screen.getByRole('checkbox', { name: /^Review/ }));
    expect(onChange).toHaveBeenLastCalledWith([{ source_id: SOURCE, enabled_paths: [CODING_PATH, REVIEW.path] }]);
    await user.click(screen.getByRole('checkbox', { name: /^Review/ }));
    expect(onChange).toHaveBeenLastCalledWith([{ source_id: SOURCE, enabled_paths: [CODING_PATH] }]);
  });
});
