import { useRef } from 'react';

import { MoreMenu } from '../../components/ui/MoreMenu';
import { useNewSession, useNewSessionItem } from './newSession';

/* The ⋯ at the end of an agent page's header, with New session. */
export function NewSessionMenu({ sessionId }: { sessionId: string }) {
  const place = useRef<HTMLSpanElement>(null);
  const session = useNewSession(sessionId);
  const item = useNewSessionItem(session, () => {
    if (place.current) session?.open(place.current.getBoundingClientRect(), null, { align: 'end' });
  });
  return item && <span ref={place} className="inline-flex"><MoreMenu items={[item]} /></span>;
}
