import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WORK_KINDS, type WorkKind } from '../../../../shared/factory-contract';
import { groups, type LibraryGroup } from '../library/pages';
import { Chip } from './Chip';
import { LibraryKindChip, WorkKindChip } from './KindChip';
import { LIBRARY_KIND_ICONS, WORK_KIND_ICONS } from './kindIcons';

const WORK_KIND_NAMES: Record<WorkKind, string> = {
  feature: 'Feature', small_fix: 'Small fix', debug: 'Debug', pr_review: 'PR review', pr_fix: 'Fix my PR', refactor: 'Refactor',
  tests: 'Tests', docs: 'Docs', dependency_update: 'Dependency update', security: 'Security', ops: 'Ops',
  architecture: 'Architecture', general: 'General',
};
const LIBRARY_GROUP_NAMES: Record<LibraryGroup, string> = {
  findings: 'Finding', plans: 'Plan', answers: 'Answer', projectNotes: 'Project notes', sources: 'Source', images: 'Image',
};

/* The chip is the plain chip, with its icon in the muted ink and no color class. */
function expectPlainChipWithIcon(container: HTMLElement) {
  const chip = container.querySelector('.factory-chip');
  const plain = render(<Chip className="factory-kind-chip" />).container.firstElementChild;
  expect(chip?.className).toBe(plain?.className);
  const icon = chip?.querySelector('svg');
  expect(icon).not.toBeNull();
  expect(icon).toHaveClass('factory-chip__icon');
}

describe('WorkKindChip', () => {
  it.each(WORK_KINDS)('draws %s with its icon and its name', kind => {
    const { container } = render(<WorkKindChip kind={kind} />);
    expectPlainChipWithIcon(container);
    expect(screen.getByText(WORK_KIND_NAMES[kind])).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText(`Kind: ${WORK_KIND_NAMES[kind]}`)).toHaveClass('sr-only');
  });

  it('gives each of the thirteen kinds of work and the six Library kinds its own icon', () => {
    const icons = [...WORK_KINDS.map(kind => WORK_KIND_ICONS[kind]), ...groups.map(group => LIBRARY_KIND_ICONS[group])];
    expect(icons).toHaveLength(19);
    expect(new Set(icons).size).toBe(19);
  });
});

describe('LibraryKindChip', () => {
  it.each(groups)('draws %s with its icon and its name', group => {
    const { container } = render(<LibraryKindChip group={group} />);
    expectPlainChipWithIcon(container);
    expect(screen.getByText(`Kind: ${LIBRARY_GROUP_NAMES[group]}`)).toHaveClass('sr-only');
  });
});
