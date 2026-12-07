// The ways to begin with a use case, offered in the Use Case Gallery when it
// is opened on that use case.
import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import GalleryColumn from './GalleryColumn';
import { ALL_CATEGORIES } from './galleryFilter';
import { readGalleryManifest } from './galleryManifest';
import { changeLocale } from '../../../lib/i18n';

const manifest = readGalleryManifest({
  version: 1,
  sections: [{ category: 'Presentations', line: '', ids: ['turn-a-report-into-a-presentation'] }],
  startHere: [],
  entries: [{
    id: 'turn-a-report-into-a-presentation', mode: 'slides', title: 'Turn a report into a presentation', category: 'Presentations',
    badge: 'Slides', start: 'fill', thumbnail: '/gallery-examples/thumbs/r.webp', example: { src: '/gallery-examples/r.html' },
  }],
}, 'https://console.example.test/gallery-examples/manifest.json');

function OnUseCase({ mode = 'slides', picked = null, onPickStart = vi.fn(), ...props }) {
  const [place, setPlace] = useState({ query: '', category: ALL_CATEGORIES, mode, openId: null, openedFrom: null });
  return (
    <GalleryColumn
      manifest={manifest} place={place} onPlaceChange={setPlace} onHide={vi.fn()} onStart={vi.fn()}
      pickedStart={picked} onPickStart={onPickStart} {...props}
    />
  );
}

const starts = () => screen.getByRole('radiogroup', { name: 'How do you want to start?' });

describe('Use case starts in the gallery', () => {
  it('shows the intro, then the three starts, then the finished example and the sample prompts', () => {
    render(<OnUseCase />);
    const group = starts();
    expect(within(group).getAllByRole('radio').map((r) => r.textContent)).toEqual([
      'Make a new deckFrom an idea or a few notes',
      'Improve my deckRedesign, shorten or add speaker notes',
      'Turn a document into slidesFrom a report, doc or article',
    ]);
    // None is picked until the person picks one.
    expect(within(group).getAllByRole('radio').every((r) => r.getAttribute('aria-checked') === 'false')).toBe(true);
    const intro = screen.getByText('Ideas to get you started with Slides.');
    const example = document.querySelector('[data-entry-id="turn-a-report-into-a-presentation"]');
    const sample = document.querySelector('[data-entry-id^="sample:slides:"]');
    const follows = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(intro, group)).toBe(true);
    expect(follows(group, example)).toBe(true);
    expect(follows(group, sample)).toBe(true);
  });

  it('shows the start that came picked', () => {
    render(<OnUseCase picked="improve" />);
    expect(within(starts()).getByRole('radio', { name: /Improve my deck/ })).toHaveAttribute('aria-checked', 'true');
    expect(within(starts()).getByRole('radio', { name: /Make a new deck/ })).toHaveAttribute('aria-checked', 'false');
  });

  it('hands each pick to Home', async () => {
    const onPickStart = vi.fn();
    render(<OnUseCase onPickStart={onPickStart} />);
    const user = userEvent.setup();
    await user.click(within(starts()).getByRole('radio', { name: /Turn a document into slides/ }));
    expect(onPickStart).toHaveBeenLastCalledWith('document');
    await user.click(within(starts()).getByRole('radio', { name: /Make a new deck/ }));
    expect(onPickStart).toHaveBeenLastCalledWith('make');
  });

  it('offers no starts on a use case that has none, or on every use case', () => {
    const { unmount } = render(<OnUseCase mode="spreadsheet" />);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    unmount();
    render(<OnUseCase mode={null} />);
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('steps aside while the person searches', async () => {
    render(<OnUseCase />);
    await userEvent.setup().type(screen.getByRole('searchbox', { name: 'Search examples' }), 'report');
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('reads in the person\'s language', async () => {
    await act(async () => { await changeLocale('es'); });
    try {
      render(<OnUseCase />);
      const group = screen.getByRole('radiogroup', { name: '¿Cómo quieres empezar?' });
      expect(within(group).getByRole('radio', { name: /Mejorar mi presentación/ })).toBeInTheDocument();
    } finally {
      await act(async () => { await changeLocale('en'); });
    }
  });
});
