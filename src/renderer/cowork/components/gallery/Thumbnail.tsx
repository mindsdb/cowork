import { useState } from 'react';

type ThumbnailProps = { src: string; className: string };

/** An example's picture, or a plain block where it can't load. */
export default function Thumbnail({ src, className }: ThumbnailProps) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span aria-hidden="true" className={`${className} bg-surface-3`} />;
  return <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className={`${className} object-cover bg-surface-3`} />;
}
