// An image in a document whose own folder the host serves (the artifact
// viewer). `loadImage` fetches the file and this shows it from a blob: URL,
// since the desktop shell's CSP refuses an image from the API server and an
// org deployment's drafts route needs a bearer an <img> can't send. A remote
// http(s) image renders as written, and the shell's CSP decides it. A path
// the loader refuses, or a file it can't load, shows the alt text in the
// image's place instead of a broken-image icon.

import { useBlobImage } from '../../hooks/useBlobImage';

const REMOTE_IMAGE_RE = /^https?:\/\//i;

/* An image shown as its alt text: one this component couldn't load, and a
   Library reader image with no file to show (factory/library/LibraryImage.tsx). */
export function ImageAlt({ alt = '', title, className = '' }: { alt?: string; title?: string; className?: string }) {
  return alt ? (
    <span role="img" aria-label={alt} title={title} className={`italic text-ink-3 ${className}`.trim()}>{alt}</span>
  ) : null;
}

type MarkdownImageProps = {
  src?: string;
  alt?: string;
  title?: string;
  loadImage: (src: string) => Promise<Blob> | null | undefined;
};

export function MarkdownImage({ src = '', alt = '', title, loadImage }: MarkdownImageProps) {
  const remote = REMOTE_IMAGE_RE.test(src);
  const { src: objectUrl, failed } = useBlobImage(remote ? null : src, loadImage);

  if (remote) return <img src={src} alt={alt} title={title} />;
  if (failed) return <ImageAlt alt={alt} title={title} />;
  return objectUrl ? <img src={objectUrl} alt={alt} title={title} /> : null;
}
