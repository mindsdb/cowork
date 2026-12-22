// How the app connects the Use Case Gallery to Home: what the gallery's hook
// is told about the page, and the props Home gets from the gallery. Kept here
// so the wiring is the same in the app and in the tests that check it.
//
// What the two sides keep true, through the render-time checks in HomeView
// (seenUseCaseOpen, seenStartKey, seenStartPlaced) and useHomeGallery
// (seenHome):
// - Home's box and the gallery always name the same use case, so a start
//   picked in the gallery is the one the box shows, and the gallery never
//   offers starts for a use case the box no longer has.
// - A send, or leaving Home (or Home being rebuilt), starts the gallery's
//   place over: the box's use case doesn't survive either, so the gallery
//   mustn't bring it back.
// - "‹ Use cases" and the "Use Case Gallery" crumb clear only the use case
//   (and its start): text the person typed in the box stays.

/**
 * useHomeGallery's inputs from the app's page state.
 *
 * `homeInstance` changes when Home is rebuilt while it stays shown: below the
 * phone width the page is wrapped in the mobile shell, so crossing that width
 * (a window resized, a tablet turned) mounts a new Home whose box has no use
 * case (the text stays), and the gallery starts over with it.
 */
export function homeGalleryInputs({ route, workspaceMode, isMobile }: { route: string; workspaceMode: string; isMobile: boolean }) {
  return {
    onHome: route === 'home' && workspaceMode === 'cowork',
    homeShown: route === 'home',
    homeInstance: isMobile ? 'phone' : 'wide',
    wanted: route === 'artifacts',
  };
}

/** HomeView's props from the gallery's state. */
export function homeGalleryProps(gallery: {
  available: boolean;
  showFor: (modeId: string, options?: { start?: string | null; sample?: string | null; fromLink?: boolean }) => void;
  letLinkGo: () => void;
  failure: unknown;
  manifest: object | null;
  resetPlace: () => void;
  followMode: (modeId: string | null) => void;
  place: { mode: string | null };
  pickedStart: string | null;
  releaseStart: () => void;
  pickStart: (startId: string) => void;
  useCaseOpened: { modeId: string; n: number } | null;
}) {
  return {
    onShowUseCase: gallery.available ? gallery.showFor : null,
    onLinkLetGo: gallery.letLinkGo,
    galleryFailed: Boolean(gallery.failure) && !gallery.manifest,
    onUseCaseCleared: gallery.resetPlace,
    onUseCaseSelected: gallery.available ? gallery.followMode : null,
    useCaseStartMode: gallery.place.mode,
    useCaseStart: gallery.pickedStart,
    onReleaseUseCaseStart: gallery.releaseStart,
    onPickUseCaseStart: gallery.pickStart,
    useCaseOpenRequest: gallery.useCaseOpened,
  };
}
