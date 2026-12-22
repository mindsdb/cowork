// The artifact viewer's layers (ENG-4227). There is one preview; Live edit
// (the code editor, `source` here), Comments (pins and the inbox) and Stats
// (viewer analytics, ENG-4455) are layers on it, at most one on at a time
// (switching one on switches the others off). Live edit and Comments are
// remembered on this device; Stats is not, since it loads the artifact's
// analytics and is opened on purpose. The quick-edit bar is no layer: it shows whenever it may. Storage
// can be unavailable (private mode, blocked site data), so every read and
// write is guarded and the defaults apply then: both off.

import { useCallback, useRef, useState } from 'react';

export const LAYERS_STORAGE_KEY = 'cowork.artifactViewer.layers.v1';
export const DEFAULT_LAYERS = Object.freeze({ source: false, comments: false, stats: false });
type Layer = keyof typeof DEFAULT_LAYERS;
type Layers = Record<Layer, boolean>;
const NAMES = Object.keys(DEFAULT_LAYERS) as Layer[];

function buildLayers(valueFor: (name: Layer) => boolean): Layers {
  const layers: Layers = { ...DEFAULT_LAYERS };
  for (const name of NAMES) layers[name] = valueFor(name);
  return layers;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

// Layers that are not remembered: they start off on every open.
const UNSAVED = new Set(['stats']);

function storageKey(userKey?: string) {
  return userKey ? `${LAYERS_STORAGE_KEY}:${userKey}` : LAYERS_STORAGE_KEY;
}

export function readLayers(userKey?: string): Layers {
  try {
    const raw = window.localStorage.getItem(storageKey(userKey));
    const saved: unknown = raw ? JSON.parse(raw) : null;
    if (!isRecord(saved)) return { ...DEFAULT_LAYERS };
    const layers = buildLayers((name) => {
      const value = saved[name];
      return !UNSAVED.has(name) && typeof value === 'boolean' ? value : DEFAULT_LAYERS[name];
    });
    // Saved before the two became exclusive: Live edit wins.
    if (layers.source && layers.comments) layers.comments = false;
    return layers;
  } catch {
    return { ...DEFAULT_LAYERS };
  }
}

function writeLayers(userKey: string, layers: Layers) {
  try {
    const saved = Object.fromEntries(Object.entries(layers).filter(([name]) => !UNSAVED.has(name)));
    window.localStorage.setItem(storageKey(userKey), JSON.stringify(saved));
  } catch { /* not remembered this time; the layers still switch */ }
}

/**
 * `setLayer(name, on, { remember: false })` switches a layer for this open
 * only (a host asking the viewer to open on Comments, say): nothing is saved,
 * and `restoreLayers()` puts back the remembered ones once the viewer closes.
 * A later switch the person makes is remembered as usual.
 * The user key keeps each person's layers separate on a shared device.
 */
export function useViewerLayers(userKey = '') {
  const [layers, setLayers] = useState(() => readLayers(userKey));
  // Whether the layers on screen differ from the saved ones for this open only.
  const unsavedRef = useRef(false);
  const setLayer = useCallback((name: Layer, on: boolean, { remember = true } = {}) => {
    if (!NAMES.includes(name)) return;
    setLayers((prev) => {
      if (prev[name] === !!on) return prev;
      // A switch that changes nothing leaves this open's state as it was.
      unsavedRef.current = !remember;
      const next = on
        ? buildLayers((other) => other === name)
        : { ...prev, [name]: false };
      if (remember) writeLayers(userKey, next);
      return next;
    });
  }, [userKey]);
  const restoreLayers = useCallback(() => {
    if (!unsavedRef.current) return;
    unsavedRef.current = false;
    setLayers(readLayers(userKey));
  }, [userKey]);
  return { layers, setLayer, restoreLayers };
}
