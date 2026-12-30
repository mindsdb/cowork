import { useEffect, useState } from 'react';

type Source = Blob | string | null;
type Loader = (path: string) => Promise<Blob> | null | undefined;

// Keep the loader injectable so Markdown doesn't import the authenticated client.
export function useBlobImage(source: Source, load: Loader) {
  const [image, setImage] = useState({ source, load, src: '', failed: false });
  // Clear the old URL before paint, including when A → B → A reuses a revoked URL.
  if (image.source !== source || image.load !== load) {
    setImage({ source, load, src: '', failed: false });
  }

  useEffect(() => {
    if (source === null) return;
    let cancelled = false;
    let url = '';
    async function read() {
      const blob = typeof source === 'string' ? await load(source) : source;
      if (cancelled) return;
      if (blob) url = URL.createObjectURL(blob);
      setImage({ source, load, src: url, failed: !blob });
    }
    read().catch(() => {
      if (!cancelled) setImage({ source, load, src: '', failed: true });
    });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [source, load]);

  return { src: image.src, failed: source === null || image.failed };
}
