import { createContext, useContext } from 'react';
import type { InboxSnapshot } from './inboxModel';

/* The Inbox's latest snapshot, for a view outside the Inbox that names an
   agent and its state, such as a Library page's Send menu. Null while the
   Inbox isn't mounted or hasn't loaded. */
const InboxSnapshotContext = createContext<InboxSnapshot | null>(null);
export const InboxSnapshotProvider = InboxSnapshotContext.Provider;
export function useInboxSnapshot(): InboxSnapshot | null {
  return useContext(InboxSnapshotContext);
}
