// The doc open beside a conversation: which one, how wide, and what the chat
// sends about it.
//
// A doc opens from its card in the chat, or by itself when the agent creates
// one in this conversation (or edits one, unless the person has a doc open or
// closed that one here). What the pane shows rides on the conversation's
// messages as its doc view (lib/docViewContext). With `enabled` false (a model
// comparison's pane, which has no right-hand column) no doc ever opens.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useConversationDocs } from './useConversationDocs';
import { askAgentAbout, clearDocView, setDocView } from '../../lib/docViewContext';

/** @typedef {{ taskId: string, projectRef: string, artifactId: string, title: string, tabId: string | null }} OpenDoc */

export function useDocBesideChat({ taskId, projectId, streaming, onSend, enabled = true }) {
  // {taskId, projectRef, artifactId, title, tabId}: tagged with its conversation, so
  // the render that switches conversations neither shows nor reports this
  // doc under the next one.
  const [openDoc, setDoc] = useState(/** @type {OpenDoc | null} */ (null));
  const doc = openDoc?.taskId === taskId ? openDoc : null;
  const [expanded, setExpanded] = useState(false);
  // null until the person drags the divider (docLayout holds the default).
  const [share, setShare] = useState(/** @type {number | null} */ (null));
  const [resizing, setResizing] = useState(false);
  // Docs the person closed here: the agent editing one again does not reopen it.
  const dismissed = useRef(new Set());
  // Docs whose creation already opened here. The stream replays recent events
  // on every (re)connect, which must not bring one back over the doc on screen.
  const announced = useRef(new Set());

  const docFor = (artifact, tabId = null) => ({
    taskId,
    projectRef: artifact.projectId || projectId || 'local',
    artifactId: artifact.id,
    title: artifact.title || '',
    tabId,
  });
  // `tabId`: the tab the doc opens on (its first when absent or gone).
  const open = (artifact, { tabId = null } = {}) => {
    if (!enabled || !artifact?.id) return;
    // Another doc: the one it replaces stops riding on this chat's messages now,
    // not once the new one has loaded (and so never, if it fails to).
    if (doc && doc.artifactId !== artifact.id) clearDocView(taskId);
    setDoc(docFor(artifact, tabId));
  };
  const close = () => {
    if (doc?.artifactId) dismissed.current.add(doc.artifactId);
    setDoc(null);
    setExpanded(false);
    clearDocView(taskId);
  };
  useEffect(() => {
    // Another conversation: its own doc, not this one's. The pane going away
    // reports nothing, so the doc stops riding on this one's messages here.
    setDoc(null);
    setExpanded(false);
    dismissed.current = new Set();
    announced.current = new Set();
    return () => clearDocView(taskId);
  }, [taskId]);

  // Only while a turn runs: the agent creates and edits docs inside turns, and
  // an idle chat should hold no stream open.
  useConversationDocs(taskId, {
    enabled: enabled && streaming,
    onCreated: (ev) => {
      if (!ev.artifactId || dismissed.current.has(ev.artifactId)) return;
      if (ev.replayed && announced.current.has(ev.artifactId)) return;
      announced.current.add(ev.artifactId);
      open({ ...(ev.card || {}), id: ev.artifactId, title: ev.title });
    },
    // The agent changing a doc (say, asked to from the library) brings it up
    // beside the chat, unless the person already has a doc open or closed this one.
    onUpdated: (ev) => {
      if (!ev.artifactId || dismissed.current.has(ev.artifactId)) return;
      const next = docFor({ ...(ev.card || {}), id: ev.artifactId, title: ev.title });
      // Read at update time: two events can land before the render that shows the first.
      setDoc((cur) => (cur?.taskId === taskId ? cur : next));
    },
  });

  // The request goes with its message (as onSend's options, through the
  // queue if a turn is running), naming the doc it was made in. [] for its
  // files: none of the composer's staged files are its own. Never the answer
  // to a question the agent is waiting on (skipPendingAnswer): it waits
  // behind that turn instead, as the artifact viewer's requests do. Answers
  // whether it was sent; `ask.onTurnEnd` is called once its own turn is over.
  const askAgent = (ask) => {
    if (!doc) return false;
    const { message, docRequest } = askAgentAbout({ artifactId: doc.artifactId, projectId: doc.projectRef }, ask);
    return onSend(message, [], { docRequest, skipPendingAnswer: true, onTurnEnd: ask.onTurnEnd });
  };

  // Stable per conversation: the pane re-reports its view whenever this
  // changes, and the chat re-renders on every streamed word.
  const onViewChange = useCallback((view) => setDocView(taskId, view), [taskId]);

  return {
    doc,
    open,
    close,
    expanded,
    toggleExpand: () => setExpanded((v) => !v),
    share,
    setShare,
    resizing,
    setResizing,
    onViewChange,
    askAgent: taskId && onSend ? askAgent : undefined,
  };
}
