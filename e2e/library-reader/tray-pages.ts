/* `?tray=1` answers the tray's note, send, Resolve and Back to tray routes
   here, as the sidecar does, so a highlight made in the real browser saves,
   lists and marks. Like the sidecar, the sends list holds only open sends
   unless `open` is false, which adds the resolved ones and, for each note
   still in the tray, the newest return of a message Cowork entered that
   carried it, and the notes list names the page's latest return that gave
   back a note still in the tray. `?tray=sends` starts with two sends from
   the page: an Answered one, and a newer one the sidecar returned with
   `not_delivered`, whose note is back in the tray. `&reason=` names another
   reason for that return, such as `input_not_clear` or `taken_back`.
   `&screen=` makes Send come back as a send desktop main's screen check
   held (tray-bridge.ts). `?tray=back` starts with an empty tray and two
   sends: an Answered one, and a newer one the writer reads at its next
   step, which carries two notes for Back to tray to return. `?tray=blocks`
   shows a page whose heading, list item, quote and table cell each wrap
   onto a second line, for the marks' numbers. `?tray=threads` starts with
   one answered send carrying passages on lines 11 and 15. The reader's
   saveVersion moves then removes the first passage. */
import {
  TRAY_OPEN_STATES,
  TRAY_REASONS,
  TRAY_REOPENABLE_REASONS,
  type TrayAnchor,
  type TrayNote,
  type TrayNoteCreate,
  type TrayNoteList,
  type TrayReason,
  type TrayReturned,
  type TraySendRow,
  type TraySendState,
  type TrayWriter,
} from '../../src/shared/factory-contract';

import type { FactoryTrayClient } from '../../src/shared/factory-tray';

export let deliveryBridge: FactoryTrayClient | null = null;

export interface TrayFixture {
  answer: (url: URL, init?: RequestInit) => Response | null;
  /* The page's markdown, when the fixture shows a page of its own. */
  body: string | null;
}

const PAGE_ID = 'page-findings';
const PROJECT_ID = 'project-alpha';
const WRITER = { session_id: 'session-1', agent_name: 'Start work', harness: 'claude_code' } as const;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function sendRow(sendId: string, state: TraySendState, minutes: number, more: Partial<TraySendRow> = {}): TraySendRow {
  const at = minutesAgo(minutes);
  return {
    send_id: sendId, page_id: PAGE_ID, project_id: PROJECT_ID, session_id: WRITER.session_id,
    agent_name: WRITER.agent_name, state, reason: null, note_count: 1, created_at: at, updated_at: at, read_at: null,
    answered_at: null, resolved_at: null, reply: null, answered_version: null, closed: state === 'resolved', notes: [],
    work_item_id: null, sent_notes: [], sent_message: null, ...more,
  };
}

/* The note the returned send carried, on Finding 2's paragraph (line 11 of version 3). */
const RETURNED_NOTE: TrayNote = {
  note_id: 'note-returned', page_id: PAGE_ID, project_id: PROJECT_ID, note: 'Is the hash read cached too?',
  created_at: minutesAgo(20),
  anchor: { page_id: PAGE_ID, version: 3, block_line: 11, quote: 'adds about 24 ms', end_quote: null, prefix: '', suffix: '' },
};

const ANSWERED = (): TraySendRow => sendRow('send-answered', 'answered', 12, {
  read_at: minutesAgo(11), answered_at: minutesAgo(9), reply: 'Keyed by hash now.', answered_version: 4,
});

function seededSends(reason: TrayReason): TraySendRow[] {
  const closed = !(TRAY_REOPENABLE_REASONS as readonly TrayReason[]).includes(reason);
  return [ANSWERED(), sendRow('send-returned', 'returned', 3, { reason, closed })];
}

/* The two notes `?tray=back`'s open send carries, on Finding 2's and
   Finding 3's paragraphs (lines 11 and 15 of version 3). */
const OPEN_NOTES: readonly TrayNote[] = [
  { ...RETURNED_NOTE, note_id: 'note-open-1' },
  {
    note_id: 'note-open-2', page_id: PAGE_ID, project_id: PROJECT_ID, note: null, created_at: minutesAgo(20),
    anchor: { page_id: PAGE_ID, version: 3, block_line: 15, quote: 'adds about 36 ms', end_quote: null, prefix: '', suffix: '' },
  },
];

/* The reason `&reason=` names, or `not_delivered`. */
function seededReason(params: URLSearchParams): TrayReason {
  const named = params.get('reason');
  if (named === null) return 'not_delivered';
  const reason = TRAY_REASONS.find(known => known === named);
  if (!reason) throw new Error(`No tray reason ${named}`);
  return reason;
}

/* The notes each seeded send carried. */
const SEEDED_CARRIED: Record<string, readonly string[]> = {
  'send-answered': ['note-answered'],
  'send-returned': [RETURNED_NOTE.note_id],
  'send-open': OPEN_NOTES.map(note => note.note_id),
};

/* cowork-server's _last_return in cowork/factory/tray.py: the page's
   newest send by updated_at that came back with a note still in the tray, or
   null when the tray is empty or no such send is left. */
function lastReturn(sends: readonly TraySendRow[], carried: Record<string, readonly string[]>,
  inTray: readonly TrayNote[]): TrayReturned | null {
  const held = new Set(inTray.map(note => note.note_id));
  const latest = sends.filter(send => send.state === 'returned' && send.reason !== null
    && (carried[send.send_id] ?? []).some(noteId => held.has(noteId)))
    .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at) || (a.send_id < b.send_id ? 1 : -1))[0];
  if (!latest || latest.reason === null) return null;
  return {
    send_id: latest.send_id, agent_name: latest.agent_name, reason: latest.reason, returned_at: latest.updated_at, note_count: latest.note_count,
  };
}

/* The returns of a message Cowork entered, so the writer may already hold
   its notes (cowork-server's _entered_return in cowork/factory/tray.py). The
   sidecar counts a not_delivered return only once desktop main reported
   the message written, which the seeded one stands for. */
const ENTERED_RETURNS: ReadonlySet<TrayReason> = new Set<TrayReason>([
  'taken_back', 'taken_back_by_user', 'stopped_by_hook', 'not_delivered',
]);

/* cowork-server's _sent_tab_returns: for each note still in the tray, the
   newest return of a message Cowork entered that carried it, by created_at. */
function sentTabReturns(sends: readonly TraySendRow[], carried: Record<string, readonly string[]>,
  inTray: readonly TrayNote[]): Set<string> {
  const newest = new Map<string, string>();
  sends.filter(send => send.state === 'returned' && send.reason !== null && ENTERED_RETURNS.has(send.reason))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.send_id < b.send_id ? -1 : 1))
    .forEach(send => (carried[send.send_id] ?? []).forEach(noteId => newest.set(noteId, send.send_id)));
  return new Set(inTray.flatMap(note => newest.get(note.note_id) ?? []));
}

/* Each block wraps onto a second line in the reader at the specs' 1280 px
   window, so a mark at a block's end sits below a line of the same block. */
const BLOCKS_BODY = [
  '# Where the planner spends its time',
  '## The planner reads the same file again on every turn of the session, which the cache was meant to stop',
  '- The first read of each turn opens the file again and hashes all of it before it looks at the cache, so the hash read costs about 30 ms on a large checkout\n- A short item.',
  '> The planner asked for the file again after the cache answered, which means the cache answered too late for the planner to use the copy it kept in memory',
  '| Read | What it costs |\n| --- | --- |\n| The planner\'s file read | Each read opens the file, hashes every byte of it and compares the hash with the cached one before it returns the cached copy |',
].join('\n\n');

export function trayFixture(params: URLSearchParams): TrayFixture | null {
  if (!params.has('tray')) return null;
  const delivery = params.get('tray') === 'delivery';
  const missingCheckout = delivery && params.get('checkout') === 'missing';
  const seeded = params.get('tray') === 'sends';
  const back = params.get('tray') === 'back';
  const thread = params.get('tray') === 'threads';
  const notes: TrayNote[] = seeded || (delivery && !missingCheckout) ? [RETURNED_NOTE] : [];
  let sends: TraySendRow[] = seeded ? seededSends(seededReason(params))
    : back ? [ANSWERED(), sendRow('send-open', 'next_step', 2, { note_count: OPEN_NOTES.length })] : [];
  if (delivery) {
    const proposal = 'Cache the planner’s file hashes for the duration of each turn.';
    const answered = sendRow('send-answered', 'answered', 10, {
      intent: 'start_line', reply: proposal, answered_at: minutesAgo(9),
    });
    sends = missingCheckout ? [sendRow('send-proposed', 'proposed', 1, {
      to: 'writer', harness: 'codex_engine', reason: 'checkout_unavailable',
      reopen: { ask_id: 'reopen-writer', opened_seq: 4, go: 'open', off: 'checkout_unavailable' },
    })] : [answered, sendRow('send-stalled', 'needs_attention', 4, { to: 'writer', reason: 'writer_ended' })];
    deliveryBridge = {
      send: async request => {
        const agent = request.to === 'coordinator' ? 'Coordinator' : WRITER.agent_name;
        sends.push(sendRow('send-new', 'read', 0, {
          to: request.to, intent: request.intent, agent_name: agent,
          session_id: request.to === 'coordinator' ? 'session-coordinator' : WRITER.session_id,
        }));
        notes.splice(0, notes.length);
        return { kind: 'typed', sendId: 'send-new', agentName: agent, state: 'read' };
      },
      transfer: async request => {
        sends = sends.map(row => row.send_id === request.sendId ? {
          ...row, state: 'read', to: 'coordinator', reason: null, agent_name: 'Coordinator', session_id: 'session-coordinator',
        } : row);
        return { kind: 'typed', sendId: request.sendId, agentName: 'Coordinator', state: 'read' };
      },
      retry: async () => ({ kind: 'not_retryable' }),
      reopen: async () => ({ kind: 'reopen_refused', reason: 'reopen_unavailable' }),
      reopenSend: async () => ({ kind: 'reopen_refused', reason: 'reopen_unavailable' }),
      reopenCheck: async () => ({ kind: 'checked' }),
    };
  }
  if (thread) {
    sends = [sendRow('send-answered', 'answered', 12, {
      note_count: OPEN_NOTES.length, read_at: minutesAgo(11), answered_at: minutesAgo(9), answered_version: 3,
      reply: params.has('markup')
        ? ['The read takes **24 ms**. <b>Raw markup</b>', '<form><input /></form>', '```chartjs', '{}', '```'].join('\n\n')
        : 'The planner hashes both files again on every turn. Caching the hash removes the extra read.',
    })];
  }
  const carried = thread ? { 'send-answered': OPEN_NOTES.map(note => note.note_id) }
    : seeded || back ? SEEDED_CARRIED : {};
  function answer(url: URL, init?: RequestInit): Response | null {
    const pageId = url.searchParams.get('page_id');
    const method = init?.method ?? 'GET';
    if (delivery && url.pathname.endsWith('/factory/library/tray/preview') && method === 'POST') {
      return Response.json({ length: params.has('oversize') ? 200001 : 426, limit: 200000 });
    }
    if (url.pathname.endsWith('/factory/library/tray/notes')) {
      if (method !== 'POST') {
        const inTray = notes.filter(row => row.page_id === pageId);
        const writer: TrayWriter = delivery ? {
          ...WRITER, harness: 'codex_engine', state: missingCheckout ? 'stopped' : 'idle', closed_item_reopen: missingCheckout,
        } : WRITER;
        const list: TrayNoteList = {
          notes: inTray, writer, coordinator: delivery ? {
            session_id: 'session-coordinator', agent_name: 'Coordinator', state: 'working', harness: 'anton',
          } : null, returned: lastReturn(sends.filter(row => row.page_id === pageId), carried, inTray),
        };
        return Response.json(list);
      }
      const body = JSON.parse(String(init?.body)) as TrayNoteCreate;
      const saved: TrayNote = {
        note_id: 'note-' + (notes.length + 1), page_id: body.page_id, project_id: PROJECT_ID,
        anchor: body.anchor as TrayAnchor, note: body.note, created_at: new Date().toISOString(),
      };
      notes.push(saved);
      return Response.json(saved, { status: 201 });
    }
    if (url.pathname.endsWith('/factory/library/tray/sends')) {
      const openOnly = url.searchParams.get('open') !== 'false';
      const pageSends = sends.filter(row => row.page_id === pageId);
      const returns = sentTabReturns(pageSends, carried, notes.filter(row => row.page_id === pageId));
      const closedListed = (row: TraySendRow) => row.state === 'resolved' || returns.has(row.send_id);
      const listed = pageSends.filter(row =>
        (TRAY_OPEN_STATES as readonly TraySendState[]).includes(row.state) || (!openOnly && closedListed(row)));
      if (openOnly || !thread) return Response.json({ sends: listed });
      return Response.json({ sends: listed.map(row => ({
        ...row,
        passages: row.state === 'returned' ? [] : OPEN_NOTES.map(({ note_id, anchor }, index) => ({
          note_id, anchor, resolved_version: 3, line: anchor.block_line, number: index + 1,
        })),
      })) });
    }
    /* take_back_send: an open send past `sending` comes back with
       taken_back_by_user, closed for good, and its notes go back in the tray. */
    const takingBack = url.pathname.match(/\/factory\/library\/tray\/sends\/([^/]+)\/take_back$/);
    if (takingBack && method === 'POST') {
      const sendId = decodeURIComponent(takingBack[1]);
      const row = sends.find(send => send.send_id === sendId);
      if (!row || row.state === 'sending' || !(TRAY_OPEN_STATES as readonly TraySendState[]).includes(row.state)) {
        return Response.json({ detail: row?.state === 'sending' ? 'delivery_pending' : 'send_not_open' }, { status: 409 });
      }
      const at = new Date().toISOString();
      sends = sends.map(send => send.send_id === sendId
        ? { ...send, state: 'returned', reason: 'taken_back_by_user', closed: true, updated_at: at } : send);
      notes.push(...OPEN_NOTES.filter(note => (carried[sendId] ?? []).includes(note.note_id)));
      return Response.json({});
    }
    const resolving = url.pathname.match(/\/factory\/library\/tray\/sends\/([^/]+)\/resolve$/);
    if (resolving && method === 'POST') {
      const sendId = decodeURIComponent(resolving[1]);
      const at = new Date().toISOString();
      sends = sends.map(row => row.send_id === sendId ? { ...row, state: 'resolved', resolved_at: at, updated_at: at } : row);
      return Response.json({});
    }
    return null;
  }
  return { answer, body: params.get('tray') === 'blocks' ? BLOCKS_BODY : null };
}
