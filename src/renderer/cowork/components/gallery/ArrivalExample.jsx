import { useEffect, useState } from 'react';
import { host } from '../../../platform/host';
import { PLATFORM_UI } from '../../../lib/deployment';
import { MINDS_CONSOLE_URL } from '../../../lib/mindsUrls';
import { finishedEntries } from './galleryFilter';
import { fetchGalleryManifest } from './galleryManifest';
import Thumbnail from './Thumbnail';

/**
 * The picture of the example a website link came for, above Home's box on a
 * phone, where the gallery that shows it elsewhere isn't offered. The example
 * is already in the box, so nothing shows while the list loads, if it can't,
 * or if it doesn't have this example yet.
 */
export default function ArrivalExample({ mode, sample, className = '', consoleUrl = MINDS_CONSOLE_URL }) {
  const [entry, setEntry] = useState(null);
  const modeId = mode?.id;
  useEffect(() => {
    // A self-hosted web build has no console to read the examples from.
    if (!modeId || (host.isWeb && !PLATFORM_UI)) return undefined;
    let gone = false;
    fetchGalleryManifest(consoleUrl, undefined, { surface: host.isWeb ? 'web' : 'desktop' }).then(({ manifest }) => {
      if (!gone) setEntry(finishedEntries(manifest, modeId).find((e) => e.sample === sample) ?? null);
    });
    return () => { gone = true; };
  }, [modeId, sample, consoleUrl]);
  if (!entry) return null;
  return (
    <div className={className} data-testid="arrival-example">
      <Thumbnail src={entry.thumbnail} className="block w-full h-[178px] rounded-lg border border-line" />
    </div>
  );
}
