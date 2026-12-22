// Puts the persisted user Message's id, which arrives on `response.created`,
// onto the row the client appended optimistically when the message was sent.
//
// Until it lands that row has no id, and every consumer keyed on message id
// (turn delete, the localStorage step sidecar, the usage-notice anchor) is
// blind to the turn the user is actually looking at.
//
// Returns the same array when there is nothing to do, so a caller can use the
// identity to skip a state update.

type Message = {
  role: string;
  id?: string | null;
  _unsent?: boolean;
  _replyToUserId?: string;
  placeholder?: boolean;
};

// A send that never reached the server: a preflight with no provider appends
// the typed message locally and stops. The id belongs to a different row, and
// stamping it here would hand this one a delete affordance that cuts a real
// turn server-side. usageNoticePlacement excludes these for the same reason.
const isStampable = (m: Message) => m?.role === 'user' && !m?._unsent;

export function stampUserMessageId<T extends Message>(messages: T[], userMessageId?: string | null) {
  // Returned unchanged, not normalized to []: callers compare by identity to
  // decide whether to rebuild the task, and handing back a fresh array would
  // make every stream event look like a change.
  if (!Array.isArray(messages) || !userMessageId) return messages;
  const rows = messages;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (!isStampable(rows[i])) continue;
    // The newest stampable row already has an id: either this landed once
    // already, or a refetch supplied it. Either way there is nothing here to
    // fill in, and an older row is a different turn.
    if (rows[i].id != null) return rows;
    const next = rows.slice();
    next[i] = { ...next[i], id: userMessageId };
    return next;
  }
  return rows;
}

// A turn this window didn't send, such as a scheduled run opened before its
// prompt was saved, has no row for its question. Puts the saved one in, above
// the live rows, unless a row with its id is already there.
const isLiveRow = (m: Message) => m?.role === '_streaming' || (m?.role === 'activity' && m?.placeholder);

export function withTurnQuestion<T extends Message>(messages: T[], question?: T | null) {
  if (!Array.isArray(messages) || !question?.id) return messages;
  if (messages.some((m) => m?.id === question.id)) return messages;
  // Completion may have replaced the live row while the prompt was loading.
  const reply = messages.findIndex((m) => m?._replyToUserId === question.id);
  const index = reply >= 0 ? reply : messages.findIndex(isLiveRow);
  if (index < 0) return [...messages, question];
  return [...messages.slice(0, index), question, ...messages.slice(index)];
}
