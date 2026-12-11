import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WORK_KINDS, type WorkKind } from '../../../../shared/factory-contract';
import { groups, type LibraryGroup } from '../library/pages';
import { LibraryKindChip, WorkKindChip } from './KindChip';

const PENDING_ICONS: readonly WorkKind[] = ['dependency_update', 'security', 'architecture'];
const ICONED_KINDS = WORK_KINDS.filter(kind => !PENDING_ICONS.includes(kind));

const WORK_KIND_NAMES: Record<WorkKind, string> = {
  feature: 'Feature', small_fix: 'Small fix', debug: 'Debug', pr_review: 'PR review', refactor: 'Refactor',
  tests: 'Tests', docs: 'Docs', dependency_update: 'Dependency update', security: 'Security', ops: 'Ops',
  architecture: 'Architecture', general: 'General',
};
const LIBRARY_GROUP_NAMES: Record<LibraryGroup, string> = {
  findings: 'Finding', plans: 'Plan', answers: 'Answer', projectNotes: 'Project notes', sources: 'Source',
};

/* The chip is the plain chip, with its icon in the muted ink and no color class. */
function expectPlainChipWithIcon(container: HTMLElement) {
  const chip = container.querySelector('.factory-chip');
  expect(chip?.className).toBe('factory-chip');
  const icon = chip?.querySelector('svg');
  expect(icon).not.toBeNull();
  expect(icon).toHaveClass('factory-chip__icon');
}

describe('WorkKindChip', () => {
  it('has nine kinds of work with an icon', () => {
    expect(ICONED_KINDS).toHaveLength(9);
  });

  it.each(ICONED_KINDS)('draws %s with its icon and its name', kind => {
    const { container } = render(<WorkKindChip kind={kind} />);
    expectPlainChipWithIcon(container);
    expect(screen.getByText(WORK_KIND_NAMES[kind])).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText(`Kind: ${WORK_KIND_NAMES[kind]}`)).toHaveClass('sr-only');
  });

  it.each(PENDING_ICONS)('draws %s with its name and no icon', kind => {
    const { container } = render(<WorkKindChip kind={kind} />);
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.getByText(`Kind: ${WORK_KIND_NAMES[kind]}`)).toBeInTheDocument();
  });
});

describe('LibraryKindChip', () => {
  it.each(groups)('draws %s with its icon and its name', group => {
    const { container } = render(<LibraryKindChip group={group} />);
    expectPlainChipWithIcon(container);
    expect(screen.getByText(`Kind: ${LIBRARY_GROUP_NAMES[group]}`)).toHaveClass('sr-only');
  });
});
