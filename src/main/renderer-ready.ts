// Boot waits for one usable renderer. Dock activation may replace the
// window before it loads or during the delay for renderer initialization.
type Renderer = {
  isLoading(): boolean;
  isDestroyed(): boolean;
  once(event: 'did-finish-load', listener: () => void): unknown;
};

export function createRendererReady() {
  let resolve!: () => void;
  const ready = new Promise<void>((done) => { resolve = done; });
  let settled = false;
  let generation = 0;

  function watch(renderer: Renderer) {
    if (settled) return;
    const current = ++generation;
    const loaded = () => {
      setTimeout(() => {
        if (current !== generation || renderer.isDestroyed()) return;
        settled = true;
        resolve();
      }, 1500);
    };
    if (renderer.isLoading()) renderer.once('did-finish-load', loaded);
    else loaded();
  }

  return { ready, watch };
}
