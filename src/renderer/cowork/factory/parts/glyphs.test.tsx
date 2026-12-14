import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Icon } from '../../components/ui/Icon';
import { BookGlyph } from './glyphs';

describe('BookGlyph', () => {
  it('draws the board\'s book, a monochrome line glyph', () => {
    const { container } = render(<Icon of={BookGlyph} size={14} />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('width', '14');
    expect(svg).toHaveAttribute('stroke', 'currentColor');
    expect(svg).toHaveAttribute('fill', 'none');
    expect([...svg.querySelectorAll('path')].map(path => path.getAttribute('d'))).toEqual([
      'M4 19.5A2.5 2.5 0 0 1 6.5 17H20',
      'M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z',
    ]);
  });
});
