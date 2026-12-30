// A doc over plain requests, for when the realtime connection can't be had: the
// same edits and the same answers. The doc's event stream only says that there is
// something to ask for. One request at a time, so no answer overtakes another.

const RETRY_MS = [1000, 2000, 4000, 8000];
// A change whose event was lost is found within this.
export const POLL_MS = 20_000;

/**
 * `api`: { followDoc, fetchDocChanges, postDocOps } (docApi). `state()` is which
 * doc the editor has now. `on` as liveTransport's, and `unreachable()` when a
 * request got no answer and is tried again, `off()` when the server doesn't edit
 * together any more.
 */
export function createHttpTransport({ projectRef, artifactId, clientId, api, state, on }) {
  let stopStream = /** @type {(() => void) | null} */ (null);
  let busy = false;
  let wanted = false; // there may be something new to ask for
  let edit = null; // to be sent before asking
  let failures = 0;
  let timer = /** @type {ReturnType<typeof setTimeout> | null} */ (null);
  let closed = false;

  const later = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(ask, ms);
  };

  /** What to tell of a request that failed: a refusal has a code of the server's own. */
  function failed(e, sent) {
    const { status } = e;
    if (sent && status >= 400 && status < 500 && status !== 408 && status !== 429) {
      if (edit === sent) edit = null;
      // `permission_denied`: they may change no artifacts here any more, this doc with them.
      const code = e.code === 'permission_denied' ? 'forbidden' : e.code;
      on.refused(sent.seq, code || (status === 413 ? 'too_big' : status === 403 ? 'forbidden' : status === 404 ? 'no_doc' : 'bad_op'));
      if (stopStream && !closed) later(wanted ? 0 : POLL_MS);
      return;
    }
    if (status === 404) {
      on.closed('gone');
      return;
    }
    // Sent again under its number: one that did land is not applied twice.
    on.unreachable();
    failures += 1;
    later(RETRY_MS[Math.min(failures, RETRY_MS.length) - 1]);
  }

  async function run() {
    if (busy || closed || !(edit || wanted)) return;
    busy = true;
    clearTimeout(timer);
    const sent = edit;
    if (!sent) wanted = false;
    let answer = null;
    let error = null;
    try {
      answer = sent
        ? await api.postDocOps(projectRef, artifactId, { ...sent, clientId })
        : await api.fetchDocChanges(projectRef, artifactId, clientId, state());
    } catch (e) {
      error = e;
    }
    busy = false;
    if (closed) return;
    if (error) {
      if (!sent) wanted = true;
      failed(error, sent);
      return;
    }
    failures = 0;
    // The next one may have come meanwhile, this one having been heard of another way.
    if (edit === sent) edit = null;
    if (stopStream) later(POLL_MS);
    if (answer.coedit === false) on.off();
    else on.answered(sent ? withUndo(answer, sent) : answer);
    run();
  }
  function ask() {
    wanted = true;
    run();
  }

  return {
    /** Follow the doc from `state()` on. */
    open() {
      stopStream ??= api.followDoc(projectRef, artifactId, {
        onEvent: (ev) => {
          if (ev.type === 'doc.published') on.published();
          else ask();
        },
        onReconnect: ask,
      });
      ask();
    },
    send(next) {
      edit = next;
      run();
      return true;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      stopStream?.();
    },
  };
}

/** The answer to an edit has its undo beside the batches; the realtime connection puts it in them. */
function withUndo({ undo, ...answer }, { seq }) {
  if (!undo || !answer.batches) return answer;
  const mine = (e) => (e.own && e.seq === seq ? { ...e, undo } : e);
  return { ...answer, batches: answer.batches.map((b) => ({ ...b, edits: b.edits.map(mine) })) };
}
