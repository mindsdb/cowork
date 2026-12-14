import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import GalleryStarters, { starterEntries } from './GalleryStarters';

const entry = (id, title = id) => ({ id, title, thumbnail: `/${id}.png`, category: 'Work' });
const manifest = {
  entries: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => entry(id, `Example ${id}`)),
  sections: [{ category: 'Work', ids: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] }],
  startHere: ['g', 'c'],
};

describe('starterEntries (ENG-4923)', () => {
  it('leads with Start here, then the gallery order, six in all', () => {
    expect(starterEntries(manifest).map((e) => e.id)).toEqual(['g', 'c', 'a', 'b', 'd', 'e']);
  });

  it('offers nothing without a list', () => {
    expect(starterEntries(null)).toEqual([]);
  });
});

describe('GalleryStarters (ENG-4923)', () => {
  it('opens the example picked, and the whole gallery from +', () => {
    const onOpen = vi.fn();
    const onOpenAll = vi.fn();
    render(<GalleryStarters manifest={manifest} onOpen={onOpen} onOpenAll={onOpenAll} />);
    expect(screen.getByRole('heading', { name: 'Make something new' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Example g' }));
    expect(onOpen).toHaveBeenCalledWith(manifest.entries[6]);
    fireEvent.click(screen.getByRole('button', { name: 'All examples' }));
    expect(onOpenAll).toHaveBeenCalledOnce();
  });

  it('draws nothing when the gallery has no examples', () => {
    const { container } = render(<GalleryStarters manifest={{ entries: [], sections: [], startHere: [] }} onOpen={vi.fn()} onOpenAll={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
