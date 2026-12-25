// A notice's title running into its body on one line, in the transcript and
// on the composer lip.

import type { ReactNode } from 'react';
import { endsSentence } from '../lib/endsSentence';

export default function NoticeText({ title, children }: { title?: string; children?: ReactNode }) {
  return (
    <>
      {title && <strong className="font-medium text-ink">{title}</strong>}
      {title && children && (endsSentence(title) ? ' ' : '. ')}
      {children && <span>{children}</span>}
    </>
  );
}
