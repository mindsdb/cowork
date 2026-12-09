// How the app connects the Use Case Gallery to Home: what the gallery's hook
// is told about the page, and the props Home gets from the gallery. Kept here
// so the wiring is the same in the app and in the tests that check it.

/**
 * useHomeGallery's inputs from the app's page state.
 *
 * `homeInstance` changes when Home is rebuilt while it stays shown: below the
 * phone width the page is wrapped in the mobile shell, so crossing that width
 * (a window resized, a tablet turned) mounts a new Home whose box has no use
 * case (the text stays), and the gallery starts over with it.
 */
export function homeGalleryInputs({ route, workspaceMode, isMobile }) {
  return {
    onHome: route === 'home' && workspaceMode === 'cowork',
    homeShown: route === 'home',
    homeInstance: isMobile ? 'phone' : 'wide',
    wanted: route === 'artifacts',
  };
}

/** HomeView's props from the gallery's state. */
export function homeGalleryProps(gallery) {
  return {
    onShowUseCase: gallery.available ? gallery.showFor : null,
    onUseCaseCleared: gallery.resetPlace,
    onUseCaseSelected: gallery.available ? gallery.followMode : null,
    useCaseStartMode: gallery.place.mode,
    useCaseStart: gallery.pickedStart,
    onReleaseUseCaseStart: gallery.releaseStart,
    onPickUseCaseStart: gallery.pickStart,
    useCaseOpenRequest: gallery.useCaseOpened,
  };
}
