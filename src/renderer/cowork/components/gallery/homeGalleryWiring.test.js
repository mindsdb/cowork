// The app's wiring of the gallery to Home: which page states start the
// gallery over, and which of its functions Home's props call.
import { describe, it, expect } from 'vitest';
import { homeGalleryInputs, homeGalleryProps } from './homeGalleryWiring';

describe('homeGalleryInputs', () => {
  it('says Home is shown on the home route in either workspace, and offered on it only in Cowork', () => {
    expect(homeGalleryInputs({ route: 'home', workspaceMode: 'cowork', isMobile: false }))
      .toMatchObject({ onHome: true, homeShown: true, wanted: false });
    expect(homeGalleryInputs({ route: 'home', workspaceMode: 'code', isMobile: false }))
      .toMatchObject({ onHome: false, homeShown: true });
    expect(homeGalleryInputs({ route: 'task', workspaceMode: 'cowork', isMobile: false }))
      .toMatchObject({ onHome: false, homeShown: false, wanted: false });
    expect(homeGalleryInputs({ route: 'artifacts', workspaceMode: 'cowork', isMobile: false }))
      .toMatchObject({ homeShown: false, wanted: true });
  });

  it('gives Home a different instance on each side of the phone width, and the same one otherwise', () => {
    const wide = homeGalleryInputs({ route: 'home', workspaceMode: 'cowork', isMobile: false }).homeInstance;
    const phone = homeGalleryInputs({ route: 'home', workspaceMode: 'cowork', isMobile: true }).homeInstance;
    expect(phone).not.toBe(wide);
    expect(homeGalleryInputs({ route: 'home', workspaceMode: 'code', isMobile: false }).homeInstance).toBe(wide);
  });
});

describe('homeGalleryProps', () => {
  const gallery = (available) => ({
    available,
    showFor: () => 'showFor',
    resetPlace: () => 'resetPlace',
    clearMode: () => 'clearMode',
    followMode: () => 'followMode',
    releaseStart: () => 'releaseStart',
    place: { mode: 'slides' },
    pickedStart: 'make',
    useCaseOpened: { modeId: 'slides', n: 1 },
  });

  it('starts the gallery over when a use case leaves the box, rather than only clearing its use case', () => {
    const g = gallery(true);
    expect(homeGalleryProps(g).onUseCaseCleared).toBe(g.resetPlace);
  });

  it('opens and follows the gallery only once its list is available', () => {
    const ready = gallery(true);
    expect(homeGalleryProps(ready)).toMatchObject({ onShowUseCase: ready.showFor, onUseCaseSelected: ready.followMode });
    expect(homeGalleryProps(gallery(false))).toMatchObject({ onShowUseCase: null, onUseCaseSelected: null });
  });

  it('hands Home the gallery\'s use case, start and open requests', () => {
    const g = gallery(true);
    expect(homeGalleryProps(g)).toMatchObject({
      useCaseStartMode: 'slides', useCaseStart: 'make', onReleaseUseCaseStart: g.releaseStart, useCaseOpenRequest: g.useCaseOpened,
    });
  });
});
