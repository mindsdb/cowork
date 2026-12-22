import { useEffect, useState } from 'react';
import { host } from '../../../platform/host';

/*
 * The name an artifact frame mounts with. On a desktop shell that registers
 * artifact frames, a frame reaches only the server routes of the artifact its
 * name was registered for, and a frame with no name reaches none. The shell
 * reads the name once, when the frame is created, so a frame whose name
 * changes must be mounted anew: callers key the frame by its name.
 *
 * `url` is the frame's own address, or, for a srcdoc frame, the draft address
 * its relative files resolve against. The query and fragment don't change the
 * routes, so the name is kept per address without them, and the same page
 * loaded again keeps its frame's name. A name stays valid for this window's
 * own frames, so reusing it is safe.
 *
 * The name is undefined where there is nothing to register: the web, an
 * older shell, no URL, a URL off the local server, or one the shell grants
 * nothing.
 */

type FrameUrl = string | null | undefined;
type Entry = { done: boolean; name?: string; promise: Promise<string | undefined> };
const names = new Map<string, Entry>();

/* Only the local server's routes can be granted, and the renderer reaches
   it at 127.0.0.1, or at localhost through Vite in dev. */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

function registrationUrl(url: FrameUrl) {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (!LOCAL_HOSTS.has(parsed.hostname)) return '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.href;
  } catch {
    return '';
  }
}

function cached(url: FrameUrl) {
  const key = host.registersArtifactFrames ? registrationUrl(url) : '';
  if (!key) return null;
  const existing = names.get(key);
  if (existing) return existing;
  const entry: Entry = {
    done: false,
    name: undefined,
    promise: host.registerArtifactFrame(key).catch(() => null).then((name) => {
      entry.done = true;
      entry.name = name || undefined;
      return entry.name;
    }),
  };
  names.set(key, entry);
  return entry;
}

/** Resolves to the frame name for `url`, or undefined. Never rejects. */
export async function artifactFrameName(url: FrameUrl) {
  const entry = cached(url);
  return entry ? entry.promise : undefined;
}

/**
 * For a component that mounts the frame itself: `{ ready, name }`. Mount the
 * frame only once `ready` is true.
 */
export function useArtifactFrameName(url: FrameUrl) {
  const entry = cached(url);
  const ready = !entry || entry.done;
  const [, rerender] = useState(0);
  useEffect(() => {
    // The name may come back between this render and the effect: the
    // promise's callback still runs after it, so the frame mounts.
    if (ready) return undefined;
    let live = true;
    entry.promise.then(() => { if (live) rerender((n) => n + 1); });
    return () => { live = false; };
  }, [entry, ready]);
  return { ready, name: entry?.name };
}

/** Forgets every name (for tests). */
export function clearArtifactFrameNames() {
  names.clear();
}
