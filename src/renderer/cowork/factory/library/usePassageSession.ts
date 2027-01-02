/*
 * New session on the words selected in a work item's findings. The agent it
 * starts from is the one that wrote them, which the sidecar tells as the
 * selection's ⋯ menu opens, so a selection alone reads nothing.
 */
import { useEffect, useEffectEvent, useRef, useState } from 'react';

import type { TrayAnchor } from '../../../../shared/factory-contract';
import { useTranslation } from '../../../lib/i18n';
import type { FindingsSession, NewSession } from '../subSessions/newSession';
import { readPassageWriter } from './threadModel';

type WriterRead = { state: 'reading' } | { state: 'read'; sessionId: string | null } | { state: 'failed' };

/* `selected` answers the selected words' anchor, or null for words no stored
   version holds, which no agent wrote. `version` is the page's newest while the
   toolbar shows. A newer one can join under the open menu and change the words,
   so their writer is read again. */
export function usePassageSession(findings: FindingsSession | null, version: number | undefined, selected: () => TrayAnchor | null): {
  session: NewSession | null;
  readWriter: () => void;
} {
  const { t } = useTranslation('factoryAgents');
  const [writer, setWriter] = useState<WriterRead>({ state: 'reading' });
  const reading = useRef<AbortController | null>(null);
  const readAt = useRef<number | undefined>(undefined);
  useEffect(() => () => reading.current?.abort(), []);

  function readWriter() {
    if (!findings) return;
    reading.current?.abort();
    readAt.current = version;
    const anchor = selected();
    if (!anchor) return setWriter({ state: 'read', sessionId: null });
    const { signal } = reading.current = new AbortController();
    setWriter({ state: 'reading' });
    readPassageWriter(anchor, signal).then(
      sessionId => { if (!signal.aborted) setWriter({ state: 'read', sessionId }); },
      () => { if (!signal.aborted) setWriter({ state: 'failed' }); },
    );
  }

  const readAgain = useEffectEvent(readWriter);
  useEffect(() => {
    if (version === undefined) readAt.current = undefined;
    else if (readAt.current !== undefined && readAt.current !== version) readAgain();
  }, [version]);

  if (!findings) return { session: null, readWriter };
  const session = findings.from(writer.state === 'read' ? writer.sessionId : null);
  if (writer.state === 'reading') return { session: { ...session, busy: true }, readWriter };
  return { session: writer.state === 'failed' ? { ...session, offReason: t('session.start.writerUnread') } : session, readWriter };
}
