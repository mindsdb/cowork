import { createContext, useContext } from 'react';
import type { InboxEntry, InboxSnapshot } from './inboxModel';

/* The Inbox's latest snapshot, for a view outside the Inbox that names an
   agent and its state, such as a Library page's Send menu. Null while the
   Inbox isn't mounted or hasn't loaded. */
const InboxSnapshotContext = createContext<InboxSnapshot | null>(null);
export const InboxSnapshotProvider = InboxSnapshotContext.Provider;
export function useInboxSnapshot(): InboxSnapshot | null {
  return useContext(InboxSnapshotContext);
}

/* The entries useFactoryInbox built from that snapshot (its `latest`), for a
   view outside the Inbox that shows a work item's standing, such as a Library
   group bar's dot. Empty while the Inbox isn't mounted or hasn't loaded. */
const InboxEntriesContext = createContext<readonly InboxEntry[]>([]);
export const InboxEntriesProvider = InboxEntriesContext.Provider;
export function useInboxEntries(): readonly InboxEntry[] {
  return useContext(InboxEntriesContext);
}
