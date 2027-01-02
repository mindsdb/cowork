import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WORK_ITEM_MODES, type WorkItemMode } from '../../../../shared/factory-contract';
import { WorkModeChip } from './ModeChip';

const NAMES: Record<WorkItemMode, string> = { manual: 'Manual', auto: 'Auto' };

describe('WorkModeChip', () => {
  it.each(WORK_ITEM_MODES)('draws %s with its icon and its word, and names it on hover and to a screen reader', mode => {
    const { container } = render(<WorkModeChip mode={mode} />);
    const chip = container.querySelector('.factory-chip')!;
    expect(chip).toHaveAttribute('title', `Mode: ${NAMES[mode]}`);
    expect(chip.querySelector('svg')).toHaveClass('factory-chip__icon');
    expect(screen.getByText(NAMES[mode])).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText(`Mode: ${NAMES[mode]}`)).toHaveClass('sr-only');
  });

  it('gives each mode its own icon', () => {
    const icons = WORK_ITEM_MODES.map(mode => render(<WorkModeChip mode={mode} />).container.querySelector('svg')!.innerHTML);
    expect(new Set(icons).size).toBe(WORK_ITEM_MODES.length);
  });
});
