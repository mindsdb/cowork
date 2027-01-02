import userEvent from '@testing-library/user-event';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  TRAY_OPEN_STATES,
  type TrayAnchor,
  type TrayAttentionReason,
  type TrayNote,
  type TrayNoteCreate,
  type TrayReason,
  type TrayReopenOff,
  type TrayReturned,
  type TraySendRow,
  type TraySendState,
  type TrayWriter,
  type CoordinatorLifecycle,
  type FactoryCoordinatorSession,
} from '../../../../shared/factory-contract';
import type { FactorySendQueueBridge, SendQueueSnapshot } from '../../../../shared/factory-send-queue';
import type {
  InputHoldCause, ScreenBlocker, SendNowOff, TrayReopenCheckIpcRequest, TrayReopenCheckOutcome, TrayReopenIpcRequest, TrayReopenOutcome,
  TrayReopenSendIpcRequest, TrayReopenSendOutcome, TrayRetryIpcRequest, TrayRetryOutcome, TraySendIpcRequest, TraySendOutcome,
  TrayTransferIpcRequest,
} from '../../../../shared/factory-tray';
import { WORKTREE_UNREACHABLE, type WorktreeAuthority, type WorktreeCall } from '../../../../shared/factory-worktree';
import { openMore, pickMore } from '../asks/askRowsTesting';
import { SUPPORTED_LOCALES, type SupportedLocale } from '../../../../shared/i18n/locales';
import type { FactoryHealthBridge } from '../../../../shared/factory-cli';
import { closeQueuedMenu, openQueuedMenu, pickQueuedAction, queuedActions, queuedMore } from '../../../../../tests/helpers/queuedActions';
import { expectTurnedOn } from '../../../../../tests/helpers/turnedOff';

vi.mock('../../lib/skillsStore', () => ({ useSkillNames: () => new Set() }));
vi.mock('./mermaid/bundle', () => ({ loadMermaidBundle: () => new Promise(() => {}) }));
vi.mock('../capture/captureStore', async importOriginal => ({
  ...await importOriginal<typeof import('../capture/captureStore')>(), openCapture: vi.fn(),
}));
/* What the page's open edit answers a send with, or null with no edit open. */
const openEdit = vi.hoisted(() => ({ left: null as StoredEdit | null }));
vi.mock('./PageEditor', async importOriginal => {
  const original = await importOriginal<typeof import('./PageEditor')>();
  return {
    ...original, hasOpenPageEdit: (id: string) => openEdit.left !== null || original.hasOpenPageEdit(id),
    storeOpenPageEdit: async (id: string) => openEdit.left ?? original.storeOpenPageEdit(id),
  };
});
vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));
/* The coordinator as the Start box reads it, and the bring a send to it
   runs. Null reads as a shell that runs no Claude Code tab, as in the web build. */
const coordinatorBring = vi.hoisted(() => ({
  read: null as import('../coordinator/coordinatorOnStart').CoordinatorRead | null,
  bring: vi.fn<(projectId: string) => Promise<import('../coordinator/coordinatorOnStart').SendBring>>(),
  reload: vi.fn(),
  /* The project each render asked the read for: null reads nothing. */
  projects: [] as (string | null)[],
  /* The rest revision each render passed: a change reads again. */
  rests: [] as (string | null | undefined)[],
}));
vi.mock('../coordinator/coordinatorOnStart', async importOriginal => ({
  ...await importOriginal<typeof import('../coordinator/coordinatorOnStart')>(),
  useCoordinatorOnStart: (projectId: string | null, rest?: string | null) => {
    coordinatorBring.projects.push(projectId);
    coordinatorBring.rests.push(rest);
    return { read: projectId === null ? null : coordinatorBring.read, reload: coordinatorBring.reload, confirm: vi.fn() };
  },
  bringCoordinatorForSend: coordinatorBring.bring,
}));
/* The project's coordinator as the sidecar lists it, Stopped by default. */
function coordinatorSession(more: Partial<FactoryCoordinatorSession> = {}): FactoryCoordinatorSession {
  return { session_id: 'coord-auth', name: 'coord-auth', state: 'stopped', launched_at: '2026-12-05T21:00:00Z', launch_seq: 1,
    harness: 'claude_code', left_stopped: false, ...more };
}
/* What desktop main answers for a send its queue holds until the coordinator takes text. */
const QUEUED: TraySendOutcome = { kind: 'queued', sendId: 's1', agentName: 'Coordinator', reason: 'no_input_state' };
/* A Replace card past its offer: the coordinator writes its note and stops. */
const REPLACING: CoordinatorLifecycle = { session_id: 'coord-auth', ask_id: 'replace-ask', kind: 'coordinator_replace', stage: 'writing',
  stopped_at: null, note: null };
const requestResume = vi.hoisted(() => vi.fn<(id: string, options: { origin: string }) => Promise<boolean>>());
vi.mock('../resume/AgentResume', () => ({ useAgentResume: () => ({ requestResume, popover: null, pending: false }) }));
const trayTransfer = vi.hoisted(() => vi.fn<(request: TrayTransferIpcRequest) => Promise<TrayRetryOutcome>>());
const traySend = vi.hoisted(() => vi.fn<(request: TraySendIpcRequest) => Promise<TraySendOutcome>>());
const trayRetry = vi.hoisted(() => vi.fn<(request: TrayRetryIpcRequest) => Promise<TrayRetryOutcome>>());
const trayReopen = vi.hoisted(() => vi.fn<(request: TrayReopenIpcRequest) => Promise<TrayReopenOutcome>>());
const trayReopenSend = vi.hoisted(() => vi.fn<(request: TrayReopenSendIpcRequest) => Promise<TrayReopenSendOutcome>>());
/* Desktop main's check of a writer's conversation before a Reopen's go,
   which finds it unless a test says otherwise. */
const trayReopenCheck = vi.hoisted(() => vi.fn<(request: TrayReopenCheckIpcRequest) => Promise<TrayReopenCheckOutcome>>());
/* factory-m0's folder authority read, which the tray makes for a writer that
   writes code. Each test starts with Cowork unreachable, which pauses no
   writer, as the window outside Electron answers it. */
const worktreeAuthority = vi.hoisted(() => vi.fn<(sessionId: string) => Promise<WorktreeCall<WorktreeAuthority>>>());
/* The CLI version read, none unless a test gives one, as in the web build. */
const health = vi.hoisted(() => ({ bridge: null as FactoryHealthBridge | null }));
vi.mock('../../../platform/host', async importOriginal => {
  const host = await importOriginal<typeof import('../../../platform/host')>();
  return {
    ...host, host: { ...host.host, get factoryHealth() { return health.bridge; } }, factoryTray: {
      send: traySend, retry: trayRetry, transfer: trayTransfer, reopen: trayReopen, reopenSend: trayReopenSend, reopenCheck: trayReopenCheck,
    },
    factoryLaunch: { ...host.factoryLaunch, worktreeAuthority },
  };
});

import { authFetch } from '../../api';
import { changeLocale } from '../../../lib/i18n';
import { openCapture } from '../capture/captureStore';
import type { WatchLevel } from '../health/snapshot';
import { dateTitle } from '../inbox/inboxLabels';
import { WATCH_CAUSES, type AgentGroup, type InboxSnapshot, type WatchCause } from '../inbox/inboxModel';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { createSendQueueStore, SendQueueStoreProvider, type SendQueueStore } from '../queue/sendQueueStore';
import type { StoredEdit } from './PageEditor';
import { LibraryPage } from './LibraryPage';
import { WorkspaceViewShownContext } from '../workspace/workspaceViewContext';
import type { LibraryThread } from './threadModel';
import type { PageDetail, PageSummary } from './pages';
import { offsetsToRange } from './traySelection';
import { readRenderedSegments } from './anchorResolver';
import { TRAY_MARK } from './trayMarks';
import { onOpenFactoryAgentPage } from '../agent/agentPage';
import { readComposerDraft, resetComposerDrafts, writeComposerDraft } from '../../code/composerDrafts';
import { clearDraft, getDraft, setDraft } from '../../lib/draftStore';
import { forgetTrayReopenDraftsInMemory, resetTrayReopenDrafts, trayReopenDraft } from './trayReopenDrafts';

const MINUTE = 60_000;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));
const noop = () => {};

const BODY = '# Login flake\n\n17 of 20 runs passed. Every failure follows a login response.\n\nPart b is done.\n';

const SUMMARY: PageSummary = {
  page_id: 'pg', project_id: 'auth', project_name: 'Auth', kind: 'findings', title: 'Login flake',
  path: 'findings/login-flake.md', work_item_id: 'w1', work_item_title: 'Fix the flaky login test',
  writer_session_id: 'build-1', writer_flow_agent: 'build', read_at: null, asked: null, head_version: 3,
  updated_at: '2026-12-05T22:00:00Z', trashed_at: null, file_missing: false,
};

// These tests make real DOM ranges in the read-only reader. The live
// editor's CodeMirror selections are exercised in library-selection.
function detail(summary: PageSummary = SUMMARY, version = summary.head_version, body = BODY): PageDetail {
  return { ...summary, head_version: version, version, body_markdown: body, file_state: 'unreadable' };
}

function anchor(quote: string, blockLine: number, more: Partial<TrayAnchor> = {}): TrayAnchor {
  return { page_id: 'pg', version: 3, block_line: blockLine, quote, end_quote: null, prefix: '', suffix: '', ...more };
}

function note(id: string, at: TrayAnchor, text: string | null = null): TrayNote {
  return { note_id: id, page_id: at.page_id, project_id: 'auth', anchor: at, note: text, created_at: '2026-12-05T22:00:00Z' };
}

function marginReplyThread(sendId: string): LibraryThread {
  return {
    page_id: 'pg', thread_id: 'th_private', anchor: RUNS.anchor, state: 'open', revision: 1, to: 'writer',
    entries: [], send_ids: [sendId], resolve_wait: null,
  };
}

/* A send made `minutesAgo` minutes ago. Each row in a list gets its own
   age, so the Sent tab's newest-first order is the test's choice. */
function sendRow(id: string, state: TraySendState, minutesAgo = 2, more: Partial<TraySendRow> = {}): TraySendRow {
  const at = new Date(Date.now() - minutesAgo * MINUTE).toISOString();
  return {
    send_id: id, page_id: 'pg', project_id: 'auth', session_id: 'build-1', agent_name: 'build-1', state, reason: null,
    note_count: 2, created_at: at, updated_at: at, read_at: null, answered_at: null, resolved_at: null, reply: null,
    answered_version: null, closed: state === 'resolved', notes: [], work_item_id: null, sent_notes: [], sent_message: null, ...more,
  };
}

const RUNS = note('n1', anchor('runs passed', 3), 'Is this only on staging?');
const PART = note('n2', anchor('Part b', 5));
/* Its passage is gone, but its context is still on the page. */
const CHANGED = note('n3', anchor('no longer here', 3, { prefix: 'Login flake 17 of 20 runs passed' }));

const START_WORK: TrayWriter = { session_id: 'build-1', agent_name: 'build-1', harness: 'claude_code' };

/* The not_delivered reason, as a swept send shows it. */
const LOST = 'Build may not have read Cowork’s message: its session ended or restarted first, or Cowork lost track of '
  + 'the send. Check its tab first, if it’s open, and send your notes again only if the message isn’t there.';
/* The Sent tab's row for that send. */
const LOST_ROW = 'Build may not have read Cowork’s message: its session ended or restarted first, or Cowork lost '
  + 'track of the send. Your notes are back in the tray.';
/* The input_not_clear reason, for a hold of the key counter or the sidecar,
   or a screen that showed text in the input. */
const NOT_CLEAR = 'Not sent: in Build’s tab, close any menu or dialog, press Ctrl+U at least once and until the input is '
  + 'empty, Backspace once, and send a message. In vim, do it all in insert mode, after G then A. Then send your notes again.';
/* The no_input_state reason, for a writer Cowork watches in full or below
   full with no named cause. */
const NO_INPUT_STATE = 'Not sent: Build can’t take input right now. It may be starting, pausing, stopping, busy, or at a usage limit. '
  + 'Send your notes again when it’s idle.';
/* The needs_you reason, from the sidecar or desktop main's agent list. */
const NEEDS_YOU = 'Not sent: Build needs you. Answer its ask, then send your notes again.';
/* The writer_paused reason, for a writer factory-m0 paused, whether the tray
   or desktop main held the send. */
const PAUSED = 'Not sent: Build takes no input until Cowork confirms it holds its branch’s folder. In its tab, press '
  + 'Resume agent if it shows, or wait while it reconnects. Then send your notes again.';
/* The tab_gone reason, for a writer whose terminal is gone. */
const TAB_GONE = 'Not sent: Build’s terminal is gone';
/* The open_sends_limit reason, from desktop main. */
const OPEN_SENDS_LIMIT = 'Not sent: Build has too many open sends. Under Sent in Comments and notes on the pages you sent them '
  + 'from, press Resolve or Back to tray on some, then send your notes again.';
/* The stopped_by_hook reason, the same in the Notes tab and on the Sent
   tab's row for that send. */
const STOPPED_BY_HOOK = 'A hook of yours stopped Build before it answered. It still has Cowork’s message and may act on these '
  + 'notes, now back in the tray. If you send them again, it may get them twice.';
/* A send whose typing stopped because the input didn't match what Cowork
   had typed so far (input_not_clear, detail screen, no blocker, leftover). */
const OTHER_WORDS = 'Not sent: Build’s input didn’t match what Cowork typed. Copy any words of yours there, press Ctrl+U at '
  + 'least once until it’s empty, and send a message, in vim after G then A. Then send your notes again.';
/* The screen check's hold while Claude Code runs UserPromptSubmit hooks. */
const PROMPT_HOOKS = 'Not sent: Build is still running UserPromptSubmit hooks for a message. Once they end, send or delete any '
  + 'message that came back into its input. Then send your notes again.';
/* The taken_back_by_user reason, in the Notes tab and on the send's row,
   as the R8-Tray-Back board draws it. */
const TOOK_BACK = 'You took these notes back from Build. If Build already read Cowork’s message, it may get them twice.';

/* The folder authority read for a writer that holds its folder or one
   factory-m0 paused, as while another agent's Start has its folder. */
function authority(authorized: boolean): WorktreeCall<WorktreeAuthority> {
  return {
    kind: 'ok',
    value: {
      authorized, held_by: authorized ? null : 'Debug', holder_session_id: authorized ? null : 'debug-1', holder_busy: false,
      holder_background: false, holder_state_since: null,
    },
  };
}
const HOLDS = authority(true);
const FROZEN = authority(false);
const REFUSED: WorktreeCall<WorktreeAuthority> = { kind: 'refused', status: 409, error: 'worktree_not_acquired', detail: null };
/* A failed send's words, true whether the sidecar made no send or holds the
   notes in a `sending` send until its sweep, and while Cowork reconnects. */
const FAILED = 'Cowork couldn’t send your notes. If they left the tray, they come back about 2 minutes after the send, '
  + 'or once Cowork reconnects if that takes longer.';

/* The returns cowork-server's sends list keeps for the Sent tab while their
   notes are back in the tray: the ones whose message Cowork typed and
   entered, and the ones the user took back with Back to tray. */
const SENT_ROW_REASONS: readonly TrayReason[] = ['taken_back', 'stopped_by_hook', 'not_delivered', 'taken_back_by_user'];

interface Sidecar {
  threads: LibraryThread[];
  pages: Record<string, PageDetail>;
  notes: TrayNote[];
  sends: TraySendRow[];
  /* What the notes list names as the page's writer and its latest return. */
  writer: TrayWriter | null;
  coordinator: TrayWriter | null;
  size: { length: number; limit: number };
  preview?: (body: { notes: { resolved_version: number }[] }) => Response;
  returned: TrayReturned | null;
  notesStatus: number;
  sendsStatus: number;
  /* While set, a list read waits for it, then answers the rows it read when
     the request arrived, as a server does. */
  notesWait: Promise<void> | null;
  sendsWait: Promise<void> | null;
  /* Each note create that made a note. As cowork-server's create_note
     does, a repeat of a request_id answers the note it made while that note
     is in the tray, and makes a new note once it left. */
  created: TrayNoteCreate[];
  /* The notes each send carries, which the sweep puts back in the tray. */
  carried: Record<string, TrayNote[]>;
  /* False when the sidecar's sweep fails, so a lost send stays `sending`. */
  sweeps: boolean;
  removed: string[];
  resolved: string[];
  /* Each Back to tray the sidecar took, and the status it answers one
     with: 200 takes the send back, as take_back_send does. */
  takenBack: string[];
  takeBackStatus: number;
  /* While set, a Back to tray waits for it before it answers. */
  takeBackWait: Promise<void> | null;
  reads: { notes: number; sends: number; page: number };
  /* Each sends read's query. */
  sendQueries: URLSearchParams[];
}

function sidecar(seed: Partial<Sidecar> = {}): Sidecar {
  const state: Sidecar = {
    pages: { pg: detail() }, notes: [], sends: [], threads: [], writer: START_WORK, coordinator: null, size: { length: 100, limit: 200000 }, returned: null, notesStatus: 200, sendsStatus: 200,
    notesWait: null, sendsWait: null, created: [], carried: {}, sweeps: true, removed: [], resolved: [], takenBack: [],
    takeBackStatus: 200, takeBackWait: null, reads: { notes: 0, sends: 0, page: 0 }, sendQueries: [], ...seed,
  };
  const made = new Map<string, TrayNote>();
  /* cowork-server's _return_lost_sends: a list read returns each send
     still `sending`, and each `typed` send no prompt holds, 120 s after its
     last change, with `not_delivered`. A `typed` row here is one no prompt
     holds, since a prompt moves it on. */
  function sweep(pageId: string | null) {
    if (!state.sweeps) return;
    const now = Date.now();
    state.sends = state.sends.map(row => {
      const lost = row.state === 'sending' || row.state === 'typed';
      if (row.page_id !== pageId || !lost || now - Date.parse(row.updated_at) <= 120_000) return row;
      const at = new Date(now).toISOString();
      state.notes = [...state.notes, ...(state.carried[row.send_id] ?? [])];
      state.returned = { send_id: row.send_id, agent_name: row.agent_name, reason: 'not_delivered', returned_at: at, note_count: row.note_count };
      return { ...row, state: 'returned', reason: 'not_delivered', updated_at: at };
    });
  }
  vi.mocked(authFetch).mockImplementation(async (input, options = {}) => {
    const url = new URL(String(input));
    const method = options.method ?? 'GET';
    const path = url.pathname;
    if (method === 'GET' && /\/factory\/library\/pages\/[^/]+\/threads$/.test(path)) return json(state.threads);
    if (path === '/api/v1/factory/library/tray/preview' && method === 'POST') return state.preview?.(JSON.parse(String(options.body))) ?? json(state.size);
    if (path === '/api/v1/factory/library/tray/notes' && method === 'GET') {
      state.reads.notes += 1;
      sweep(url.searchParams.get('page_id'));
      const pageId = url.searchParams.get('page_id');
      const body = { notes: state.notes.filter(row => row.page_id === pageId), writer: state.writer, coordinator: state.coordinator, returned: state.returned };
      await state.notesWait;
      if (state.notesStatus !== 200) return json({}, state.notesStatus);
      return json(body);
    }
    if (path === '/api/v1/factory/library/tray/notes' && method === 'POST') {
      const body: TrayNoteCreate = JSON.parse(String(options.body));
      const again = made.get(body.request_id);
      if (again && state.notes.some(row => row.note_id === again.note_id)) return json(again, 201);
      state.created.push(body);
      const saved = note('new-' + state.created.length, body.anchor as TrayAnchor, body.note);
      made.set(body.request_id, saved);
      state.notes.push(saved);
      return json(saved, 201);
    }
    const removing = path.match(/\/tray\/notes\/([^/]+)$/);
    if (removing && method === 'DELETE') {
      const id = decodeURIComponent(removing[1]);
      state.removed.push(id);
      state.notes = state.notes.filter(row => row.note_id !== id);
      return new Response(null, { status: 204 });
    }
    if (path === '/api/v1/factory/library/tray/sends') {
      state.reads.sends += 1;
      state.sendQueries.push(url.searchParams);
      const pageId = url.searchParams.get('page_id');
      sweep(pageId);
      /* The sidecar's default lists open sends only. `open=false` adds the
         resolved ones, and each returned send of SENT_ROW_REASONS while a
         note it carried is in the tray and no newer send carried any of its
         notes. No other returned send is listed. */
      const openOnly = url.searchParams.get('open') !== 'false';
      const newerCarried = (row: TraySendRow, noteId: string) => state.sends.some(other => other.page_id === row.page_id
        && Date.parse(other.created_at) > Date.parse(row.created_at)
        && (state.carried[other.send_id] ?? []).some(carried => carried.note_id === noteId));
      const carriedBy = (row: TraySendRow) => state.carried[row.send_id] ?? [];
      const backInTray = (row: TraySendRow) => !carriedBy(row).some(carried => newerCarried(row, carried.note_id))
        && carriedBy(row).some(carried => state.notes.some(inTray => inTray.note_id === carried.note_id));
      const closedListed = (row: TraySendRow) => row.state === 'resolved'
        || (row.state === 'returned' && row.reason !== null && SENT_ROW_REASONS.includes(row.reason) && backInTray(row));
      const rows = state.sends.filter(row => row.page_id === pageId
        && ((TRAY_OPEN_STATES as readonly TraySendState[]).includes(row.state) || (!openOnly && closedListed(row))));
      await state.sendsWait;
      if (state.sendsStatus !== 200) return json({}, state.sendsStatus);
      return json({ sends: rows });
    }
    const resolving = path.match(/\/tray\/sends\/([^/]+)\/resolve$/);
    if (resolving && method === 'POST') {
      const id = decodeURIComponent(resolving[1]);
      state.resolved.push(id);
      state.sends = state.sends.map(row => row.send_id === id ? { ...row, state: 'resolved', closed: true,
        reopen: undefined, reopen_message: undefined, resolved_at: new Date().toISOString() } : row);
      return json({}, 200);
    }
    /* take_back_send: an open send desktop main is done with comes back to
       the tray with taken_back_by_user, closed for good, and its notes with
       it. The sidecar refuses one still sending, and one no longer open. */
    const takingBack = path.match(/\/tray\/sends\/([^/]+)\/take_back$/);
    if (takingBack && method === 'POST') {
      const id = decodeURIComponent(takingBack[1]);
      await state.takeBackWait;
      if (state.takeBackStatus !== 200) return json({ detail: 'send_not_open' }, state.takeBackStatus);
      const row = state.sends.find(send => send.send_id === id);
      if (!row || !(TRAY_OPEN_STATES as readonly TraySendState[]).includes(row.state)) return json({ detail: 'send_not_open' }, 409);
      if (row.state === 'sending') return json({ detail: 'delivery_pending' }, 409);
      const at = new Date().toISOString();
      state.takenBack.push(id);
      if (row.thread_id) {
        state.threads = state.threads.map(thread => thread.thread_id === row.thread_id ? {
          ...thread, returned: [{ send_id: id, request_id: 'req', reason: 'taken_back_by_user', agent_name: 'Build' }],
        } : thread);
      } else {
        state.notes = [...state.notes, ...(state.carried[id] ?? [])];
        state.returned = { send_id: id, agent_name: row.agent_name, reason: 'taken_back_by_user', returned_at: at, note_count: row.note_count };
      }
      state.sends = state.sends.map(send => send.send_id === id
        ? { ...send, state: 'returned', reason: 'taken_back_by_user', closed: true, reopen: undefined, reopen_message: undefined, updated_at: at } : send);
      return json({}, 200);
    }
    const reading = path.match(/\/factory\/library\/pages\/([^/]+)$/);
    if (reading) {
      state.reads.page += 1;
      const page = state.pages[decodeURIComponent(reading[1])];
      return page ? json(page) : json({}, 404);
    }
    return json({ detail: 'not_found' }, 404);
  });
  return state;
}

/* cowork-server's _GROUPS in cowork/factory/session_state.py. */
const GROUPS: Record<string, AgentGroup> = {
  starting: 'working', working: 'working', stopping: 'working', limit_reached: 'working',
  needs_you: 'needs_you', waiting_on_trust: 'needs_you', waiting_on_approval: 'needs_you',
  idle: 'idle', waiting_outside: 'idle', stopped: 'stopped', failed: 'stopped', interrupted: 'stopped', done: 'ended',
};

/* The Inbox snapshot with the writer at `state`, or without the writer,
   and an open ask of each kind in `asks` from the writer. */
function snapshot(state: string | null, watch: WatchLevel = 'full', harness = 'claude_code', cause: WatchCause | null = null,
  flowAgent = 'build', asks: readonly string[] = [], line: object = {}): InboxSnapshot {
  const sessions = state === null ? [] : [{
    session_id: 'build-1', project_id: 'auth', work_item_id: 'w1', name: 'build-1', harness, flow_agent: flowAgent, pick: null, state,
    state_since: new Date(Date.now() - 3 * MINUTE).toISOString(), group: GROUPS[state], watch_level: watch, watch_cause: cause, stop_pending: null, line_code: null,
    line_args: { until: null }, ...line,
  }];
  const openAsks = asks.map((kind, index) => ({ ask_id: `ask-${index}`, kind, state: 'open', session_id: 'build-1' }));
  return { epoch: 1, as_of_seq: 1, open_asks: openAsks, sessions, work_items: [] } as unknown as InboxSnapshot;
}

/* Desktop main's send queue, as a test drives it: `act` answers each
   action, and `push` hands the window a new snapshot. */
function queueBridge(initial: SendQueueSnapshot = { queues: [], returned: [] }) {
  let listener: ((snapshot: SendQueueSnapshot) => void) | null = null;
  const bridge = {
    type: vi.fn<FactorySendQueueBridge['type']>(async () => ({ kind: 'failed', failure: 'unavailable' })),
    act: vi.fn<FactorySendQueueBridge['act']>(async () => ({ kind: 'failed', failure: 'unavailable' })),
    snapshot: vi.fn(async () => initial),
    onChanged: (next: (snapshot: SendQueueSnapshot) => void) => {
      listener = next;
      return () => { listener = null; };
    },
  };
  return { bridge, push: (snapshot: SendQueueSnapshot) => act(() => listener?.(snapshot)) };
}

interface ShowOptions {
  summary?: PageSummary;
  opened?: PageDetail;
  connected?: boolean;
  changed?: number;
  inbox?: InboxSnapshot | null;
  /* The window's send queue store, a quiet one of the test's own by default. */
  queue?: SendQueueStore;
  /* False for a page the workspace keeps mounted while another view shows. */
  shown?: boolean;
}

function page({ summary = SUMMARY, opened = detail(summary), connected = true, changed = 0, inbox = snapshot('idle'), queue, shown = true }: ShowOptions = {}) {
  return <WorkspaceViewShownContext.Provider value={shown}><SendQueueStoreProvider value={queue ?? null}>
    <InboxSnapshotProvider value={inbox}>
      <LibraryPage summary={summary} listed connected={connected} opened={opened} trayChanged={changed}
        onLinkedPage={noop} onDisplayed={noop} onMarkUnread={noop} markDisabled={false} markError={null} />
    </InboxSnapshotProvider>
  </SendQueueStoreProvider></WorkspaceViewShownContext.Provider>;
}

async function show(options: ShowOptions = {}) {
  const shown = { queue: createSendQueueStore(queueBridge().bridge), ...options };
  const view = render(page(shown));
  await settle();
  return { ...view, again: (next: ShowOptions) => view.rerender(page({ ...shown, ...next })) };
}

/* The right panel's toggle, and its Comments and notes card, which holds the tray. */
const panelToggle = () => screen.getByRole('button', { name: 'Details' });
const trayCard = () => screen.getByRole('group', { name: 'Comments and notes' });
const tray = () => within(trayCard());

/* The right panel shows as the page opens, so the tray is there already. */
async function openTray() {
  await settle();
  return tray();
}

/* The tray's counts: its notes beside the card's title, and beside Sent the
   rows its tab lists outside Resolved, returned sends included. Sent shows
   no fold and so no count with nothing sent. A count missing where it
   belongs fails the test rather than reading as 0. */
function trayCounts() {
  const card = trayRoot().closest('.factory-panel-card')!;
  const notes = card.querySelector('.factory-panel-card__count');
  if (!notes) throw new Error('The Comments and notes card shows no count of its notes');
  const fold = card.querySelector('[data-tray-sent]');
  const sent = fold?.querySelector('.library-tray-count');
  if (fold && !sent) throw new Error('Sent shows no count of the sends it lists');
  return { notes: Number(notes.textContent), sent: sent ? Number(sent.textContent) : 0 };
}

/* The Sent fold and its toggle, in any locale. */
const sentFold = () => trayRoot().querySelector<HTMLElement>('[data-tray-sent]')!;
const sentToggle = () => sentFold().querySelector<HTMLElement>('button[aria-expanded]')!;
/* The tray in any locale, which the card's title names only in English. */
const trayRoot = () => document.querySelector<HTMLElement>('[data-tray]')!;
/* The title of the notes in the tray, which takes focus once notes come back. */
const notesHead = () => trayRoot().querySelector<HTMLElement>('[data-tray-notes]')!;

/* Folds Sent away, so the notes show alone, as the Notes tab showed them. */
function foldSent() {
  if (sentFold() && sentToggle().getAttribute('aria-expanded') === 'true') fireEvent.click(sentToggle());
}

/* The notes show alone, with Sent folded or not there, and the card counts
   `count` of them. */
function expectNotes(count: number) {
  if (sentFold()) expect(sentToggle()).toHaveAttribute('aria-expanded', 'false');
  expect(trayCounts().notes).toBe(count);
}

/* The Sent fold's rows, apart from the notes above them. */
const sentList = () => within(sentFold());

function readerPane(container: HTMLElement): HTMLElement {
  return container.querySelector('.library-reader') as HTMLElement;
}

/* Selects `quote` in the page's text. The reader's column holds the page's
   header and then the text, so the header's words never match. */
function select(container: HTMLElement, quote: string, pane = readerPane(container)) {
  const body = pane.querySelector('.library-reader-column')!.lastElementChild as HTMLElement;
  const { rendered, segments } = readRenderedSegments(body);
  const start = rendered.text.indexOf(quote);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(offsetsToRange(segments, { start, end: start + quote.length })!);
}

/* A promise and the function that settles it. */
function later<T = void>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle: (value: T) => void = () => {};
  const promise = new Promise<T>(resolve => { settle = resolve; });
  return { promise, settle };
}

beforeEach(() => {
  coordinatorBring.read = null;
  coordinatorBring.projects = [];
  coordinatorBring.rests = [];
  coordinatorBring.bring.mockReset().mockResolvedValue('ready');
  requestResume.mockReset().mockResolvedValue(true);
  traySend.mockReset();
  trayRetry.mockReset();
  trayTransfer.mockReset();
  trayReopenCheck.mockReset().mockResolvedValue({ kind: 'checked' });
  worktreeAuthority.mockReset();
  worktreeAuthority.mockResolvedValue(WORKTREE_UNREACHABLE);
});
afterEach(() => {
  vi.resetAllMocks();
  health.bridge = null;
  window.getSelection()?.removeAllRanges();
});

const HIGHLIGHT_KEYS = '{Meta>}{Shift>}h{/Shift}{/Meta}';
const NOTE_KEYS = '{Meta>}{Shift>}n{/Shift}{/Meta}';

describe('the Comments and notes card', () => {
  it('counts the notes beside its title and the open sends beside Sent, and lists the notes with Sent folded', async () => {
    sidecar({ notes: [RUNS, PART], sends: [sendRow('s1', 'typed', 1)] });
    await show();
    const panel = await openTray();
    expect(trayCounts()).toEqual({ notes: 2, sent: 1 });
    /* The title of the notes is a label like the card's own title, not a
       heading under the card. */
    expect(notesHead()).toHaveTextContent('Notes in the tray');
    expect(panel.queryByRole('heading', { name: 'Notes in the tray' })).toBeNull();
    expectNotes(2);
    expect(panel.getByRole('button', { name: 'Sent 1' })).toBeInTheDocument();
  });

  it('counts every anchored thread once alongside the notes, including threads under Sent', async () => {
    const root: LibraryThread = {
      page_id: 'pg', thread_id: 's1', anchor: anchor('17 of 20 runs', 3), state: 'open', revision: 1, to: 'writer',
      send_ids: ['s1', 's2'], entries: [], resolve_wait: null,
    };
    sidecar({ notes: [RUNS], sends: [sendRow('s1', 'answered'), sendRow('s2', 'answered')], threads: [
      root, { ...root, thread_id: 'comment', send_ids: [], state: 'resolved' },
    ] });
    await show();
    await waitFor(() => expect(trayCounts()).toEqual({ notes: 3, sent: 2 }));
  });

  it('counts the open sends, an Answered one included, when the page has no notes', async () => {
    sidecar({ sends: [sendRow('s1', 'answered', 3), sendRow('s2', 'resolved', 2), sendRow('s3', 'returned', 1, { reason: 'needs_you' })] });
    await show();
    expect(trayCounts()).toEqual({ notes: 0, sent: 1 });
  });

  it('counts nothing with neither notes nor open sends', async () => {
    sidecar({ sends: [sendRow('s2', 'resolved')] });
    await show();
    expect(trayCounts()).toEqual({ notes: 0, sent: 0 });
  });

  it('closes and opens with the right panel, and ] inside the tray closes it and returns focus to the toggle', async () => {
    sidecar({ notes: [RUNS] });
    await show();
    expect(panelToggle()).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(panelToggle());
    expect(screen.queryByRole('group', { name: 'Comments and notes' })).toBeNull();
    expect(panelToggle()).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(panelToggle());
    await openTray();
    const head = notesHead();
    head.focus();
    fireEvent.keyDown(head, { key: ']' });
    expect(screen.queryByRole('complementary', { name: 'Details' })).toBeNull();
    expect(panelToggle()).toHaveFocus();
  });

  /* German, Italian and Spanish Mac layouts type ] with Option, and French
     with Option and Shift, so Chromium reports key ']' with altKey set. */
  it('closes with ] typed with Option inside the tray, but not with Cmd or Ctrl', async () => {
    sidecar({ notes: [RUNS] });
    await show();
    await openTray();
    const head = notesHead();
    head.focus();
    fireEvent.keyDown(head, { key: ']', metaKey: true });
    fireEvent.keyDown(head, { key: ']', ctrlKey: true, altKey: true });
    expect(screen.getByRole('complementary', { name: 'Details' })).toBeInTheDocument();
    fireEvent.keyDown(head, { key: ']', altKey: true, shiftKey: true });
    expect(screen.queryByRole('complementary', { name: 'Details' })).toBeNull();
    expect(panelToggle()).toHaveFocus();
  });

  /* The toggle sits in the pills row above the reader, so a plain focus()
     could scroll the page's view. */
  it('gives focus back to the toggle without scrolling when ] closes the tray', async () => {
    sidecar({ notes: [RUNS] });
    await show();
    await openTray();
    const focus = vi.spyOn(panelToggle(), 'focus');
    const head = notesHead();
    head.focus();
    fireEvent.keyDown(head, { key: ']' });
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(panelToggle()).toHaveFocus();
  });

  it('lists each note under Notes in the tray, sends them with Send to Build, and folds the send under Sent', async () => {
    const state = sidecar({ notes: [RUNS], carried: { s1: [RUNS] } });
    traySend.mockImplementation(async () => {
      state.notes = [];
      state.sends = [sendRow('s1', 'typed', 0, { note_count: 1 })];
      return { kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' };
    });
    await show();
    const panel = await openTray();
    expect(notesHead()).toHaveTextContent('Notes in the tray');
    expect(panel.getByRole('listitem')).toHaveTextContent('Is this only on staging?');
    fireEvent.click(panel.getByRole('button', { name: 'Send to Build' }));
    await settle();
    expect(traySend).toHaveBeenCalledTimes(1);
    const sent = panel.getByRole('button', { name: 'Sent 1' });
    expect(sent).toHaveAttribute('aria-expanded', 'true');
    expect(sentList().getByRole('listitem')).toHaveAttribute('data-send-id', 's1');
    fireEvent.click(sent);
    expect(sent).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(sentList().queryByRole('listitem')).toBeNull());
    expect(trayCounts()).toEqual({ notes: 0, sent: 1 });
  });

  it('stays while the page shows Markdown, with the notes and the other cards', async () => {
    sidecar({ notes: [RUNS] });
    await show({ opened: { ...detail(), file_state: 'ok' } });
    fireEvent.click(await screen.findByRole('button', { name: 'View Markdown' }));
    await settle();
    const panel = screen.getByRole('complementary', { name: 'Details' });
    expect(within(within(panel).getByRole('group', { name: 'Comments and notes' })).getByText('1 note on this page')).toBeInTheDocument();
    expect(within(panel).getByRole('group', { name: 'Properties' })).toBeInTheDocument();
    expect(within(panel).getByRole('group', { name: 'Activity' })).toBeInTheDocument();
  });
});

describe('the Notes tab', () => {
  it('shows placeholder rows while the notes first load', async () => {
    let release = noop;
    sidecar({ notesWait: new Promise<void>(resolve => { release = resolve; }), notes: [RUNS] });
    await show();
    const panel = await openTray();
    expect(panel.getAllByTestId('tray-placeholder')).toHaveLength(3);
    expect(panel.getByRole('status')).toHaveTextContent('Loading your notes…');
    await act(async () => { release(); });
    await settle();
    expect(panel.queryAllByTestId('tray-placeholder')).toHaveLength(0);
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
  });

  it('says how to add a note when the page has none', async () => {
    sidecar();
    await show();
    const panel = await openTray();
    expect(panel.getByText('No notes yet.')).toBeInTheDocument();
    expect(panel.getByText(/^Select text on the page, then press (⌘⇧|Ctrl\+Shift\+)H to highlight or (⌘⇧|Ctrl\+Shift\+)N to note\.$/)).toBeInTheDocument();
    expect(panel.getByRole('button', { name: /^Send/ })).toBeDisabled();
  });

  it('offers Retry when the notes fail to load, and Retry loads them', async () => {
    const state = sidecar({ notes: [RUNS], notesStatus: 500 });
    await show();
    const panel = await openTray();
    expect(panel.getByRole('alert')).toHaveTextContent('Couldn’t load your notes.');
    state.notesStatus = 200;
    fireEvent.click(panel.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(panel.queryByRole('alert')).toBeNull();
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
  });

  it('shows the load error for a notes row the contract doesn’t allow, as one without an anchor', async () => {
    const unanchored = Object.fromEntries(Object.entries(RUNS).filter(([key]) => key !== 'anchor'));
    sidecar({ notes: [unanchored as unknown as TrayNote, PART] });
    await show();
    const panel = await openTray();
    expect(panel.getByRole('alert')).toHaveTextContent('Couldn’t load your notes.');
  });

  it('numbers each row and shows its quote in its words, its file:line, its note and Remove', async () => {
    const state = sidecar({ notes: [RUNS, PART, CHANGED] });
    await show();
    const panel = await openTray();
    expect(panel.getByText('3 notes on this page')).toBeInTheDocument();
    const rows = panel.getAllByRole('listitem');
    expect(rows.map(row => row.querySelector('.library-tray-number')?.textContent)).toEqual(['1', '2', '3']);
    expect(within(rows[0]).getByText('runs passed').tagName).toBe('STRONG');
    expect(rows[0]).toHaveTextContent('17 of 20 runs passed. Every failure follows a login response.');
    expect(rows[0]).toHaveTextContent('login-flake.md:3');
    expect(rows[0]).toHaveTextContent('Is this only on staging?');
    expect(rows[1]).toHaveTextContent('login-flake.md:5');
    expect(rows[2]).toHaveTextContent('The passage changed, so this note stays out of Send until you remove it.');
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Remove note 2' }));
    await settle();
    expect(state.removed).toEqual(['n2']);
    expect(panel.getByText('2 notes on this page')).toBeInTheDocument();
    expect(trayCounts().notes).toBe(2);
  });

  it('makes a to-do from a row with its passage, its note and its shown line, and keeps the row in the tray', async () => {
    const state = sidecar({ notes: [RUNS, PART] });
    await show();
    const panel = await openTray();
    const rows = panel.getAllByRole('listitem');
    const make = within(rows[0]).getByRole('button', { name: 'Make a to-do from note 1' });
    expect(make).toHaveTextContent('Make a to-do');
    expect(make.nextElementSibling).toBe(within(rows[0]).getByRole('button', { name: 'Remove note 1' }));
    fireEvent.click(make);
    expect(openCapture).toHaveBeenCalledExactlyOnceWith({
      quote: 'runs passed', note: 'Is this only on staging?', origin: { page_id: 'pg', session_id: null, url: null, line: 3 },
    });
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Make a to-do from note 2' }));
    expect(openCapture).toHaveBeenLastCalledWith({
      quote: 'Part b', note: null, origin: { page_id: 'pg', session_id: null, url: null, line: 5 },
    });
    await settle();
    expect(state.removed).toEqual([]);
    expect(panel.getByText('2 notes on this page')).toBeInTheDocument();
    expect(panel.getAllByRole('listitem')).toHaveLength(2);
  });

  it('makes a to-do from the whole of a long passage the reader finds, and marks the cut in a held one', async () => {
    const long = note('n4', anchor('17 of 20', 3, { end_quote: 'login response' }));
    const held = note('n5', anchor('Nothing here', 3, { end_quote: 'matches any more', prefix: 'Login flake 17 of 20 runs passed' }));
    sidecar({ notes: [long, held] });
    await show();
    const panel = await openTray();
    const rows = panel.getAllByRole('listitem');
    expect(within(rows[0]).getByText('17 of 20…login response').tagName).toBe('STRONG');
    fireEvent.click(within(rows[0]).getByRole('button', { name: 'Make a to-do from note 1' }));
    expect(openCapture).toHaveBeenLastCalledWith(expect.objectContaining({
      quote: '17 of 20 runs passed. Every failure follows a login response',
    }));
    fireEvent.click(within(rows[1]).getByRole('button', { name: 'Make a to-do from note 2' }));
    expect(openCapture).toHaveBeenLastCalledWith(expect.objectContaining({ quote: 'Nothing here […] matches any more' }));
  });

  it('keeps the notes it last loaded while Cowork reconnects, and Send and Cmd+Enter wait', async () => {
    sidecar({ notes: [RUNS] });
    /* The line names the minute the notes loaded, which the check below
       reads later; a minute's edge between the two would fail it. */
    const clock = (at: number) => new Date(at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });
    const before = Date.now();
    const view = await show();
    const panel = await openTray();
    view.again({ connected: false });
    await settle();
    const minutes = new Set([clock(before), clock(Date.now())]);
    expect([...minutes].map(time => `Reconnecting… your notes as of ${time}`)).toContain(panel.getByRole('status').textContent);
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(panel.getByText('Send waits until Cowork reconnects.')).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: /^Send/ })).toBeNull();
    readerPane(view.container).focus();
    fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
    fireEvent.keyDown(notesHead(), { key: 'Enter', metaKey: true });
    await settle();
    expect(traySend).not.toHaveBeenCalled();
    view.again({ connected: true });
    await settle();
    expect(panel.queryByText(/Reconnecting/)).toBeNull();
    expect(panel.getByRole('button', { name: /^Send/ })).toBeEnabled();
  });

  it('adds a highlight from the reader with ⌘⇧H, marks it and counts it', async () => {
    const user = userEvent.setup();
    const state = sidecar();
    const view = await show();
    readerPane(view.container).focus();
    select(view.container, 'Every failure');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(state.created).toEqual([{
      page_id: 'pg', note: null, request_id: expect.any(String),
      anchor: expect.objectContaining({ page_id: 'pg', version: 3, block_line: 3, quote: 'Every failure' }),
    }]);
    expect(trayCounts().notes).toBe(1);
    expect(view.container.querySelector('[data-line="3"]')).toHaveClass(TRAY_MARK);
  });

  it('adds a note from the note box', async () => {
    const user = userEvent.setup();
    const state = sidecar();
    const view = await show();
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(NOTE_KEYS);
    await user.type(screen.getByRole('textbox', { name: 'Note' }), 'Make it 100, and on CI too.');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    await settle();
    expect(state.created[0]).toMatchObject({ note: 'Make it 100, and on CI too.', anchor: { quote: 'Part b', version: 3 } });
    const panel = await openTray();
    expect(panel.getByText('Make it 100, and on CI too.')).toBeInTheDocument();
  });

  it('reads the notes and sends again when a send from the page changes', async () => {
    const state = sidecar({ notes: [RUNS] });
    const view = await show();
    const before = { ...state.reads };
    view.again({ changed: 1 });
    await settle();
    expect(state.reads.notes).toBe(before.notes + 1);
    expect(state.reads.sends).toBe(before.sends + 1);
  });

  it('keeps a new highlight when a notes read that started before it answers after it', async () => {
    const user = userEvent.setup();
    const state = sidecar({ notes: [RUNS] });
    const view = await show();
    const stale = later();
    state.notesWait = stale.promise;
    view.again({ changed: 1 });
    await settle();
    state.notesWait = null;
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    await act(async () => { stale.settle(); });
    await settle();
    expect(state.notes).toHaveLength(2);
    expect(trayCounts().notes).toBe(2);
  });

  it('keeps a removed note out when a notes read that started before the remove answers after it', async () => {
    const state = sidecar({ notes: [RUNS, PART] });
    const view = await show();
    const panel = await openTray();
    const stale = later();
    state.notesWait = stale.promise;
    view.again({ changed: 1 });
    await settle();
    state.notesWait = null;
    fireEvent.click(panel.getByRole('button', { name: 'Remove note 2' }));
    await settle();
    await act(async () => { stale.settle(); });
    await settle();
    expect(state.notes).toEqual([RUNS]);
    expect(trayCounts().notes).toBe(1);
  });

  it('moves focus after Remove to the next row’s Remove, then to the count line', async () => {
    const user = userEvent.setup();
    sidecar({ notes: [RUNS, PART, CHANGED] });
    await show();
    const panel = await openTray();
    await user.click(panel.getByRole('button', { name: 'Remove note 1' }));
    await settle();
    /* The row that followed is now row 1. */
    expect(panel.getAllByRole('listitem')[0]).toHaveTextContent('login-flake.md:5');
    expect(panel.getByRole('button', { name: 'Remove note 1' })).toHaveFocus();
    await user.click(panel.getByRole('button', { name: 'Remove note 2' }));
    await settle();
    expect(panel.getByText('1 note on this page')).toHaveFocus();
    await user.click(panel.getByRole('button', { name: 'Remove note 1' }));
    await settle();
    expect(panel.getByText('No notes yet.')).toHaveFocus();
  });

  it('turns h, n, the selection toolbar and Remove off while Cowork reconnects', async () => {
    const user = userEvent.setup();
    const state = sidecar({ notes: [RUNS] });
    const view = await show({ connected: false });
    const panel = await openTray();
    expect(panel.getByRole('button', { name: 'Remove note 1' })).toBeDisabled();
    readerPane(view.container).focus();
    await act(async () => {
      select(view.container, 'Part b');
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull();
    await user.keyboard('hn');
    await settle();
    expect(state.created).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(window.getSelection()?.toString()).toBe('Part b');
  });

  it('clears the selection only once the highlight is saved, and keeps it when the save fails', async () => {
    const user = userEvent.setup();
    const state = sidecar();
    const view = await show();
    const saving = later();
    const fetch = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (input, options = {}) => {
      if (options.method === 'POST') {
        await saving.promise;
        return json({}, 503);
      }
      return fetch(input, options);
    });
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    expect(window.getSelection()?.toString()).toBe('Part b');
    await act(async () => { saving.settle(); });
    await settle();
    expect(state.created).toEqual([]);
    expect(window.getSelection()?.toString()).toBe('Part b');
    expect(tray().getByRole('alert')).toHaveTextContent('Couldn’t save your note.');
  });

  /* Holds each note create until `release`, and records every create that
     reached the sidecar. */
  function holdCreates(release: Promise<void>, answer: (saved: Response) => Response = saved => saved) {
    const posts: TrayNoteCreate[] = [];
    const fetch = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (input, options = {}) => {
      if (options.method !== 'POST') return fetch(input, options);
      posts.push(JSON.parse(String(options.body)));
      await release;
      return answer(await fetch(input, options));
    });
    return posts;
  }

  it('saves a highlight once when h and the toolbar’s Highlight are pressed again while it saves', async () => {
    const user = userEvent.setup();
    const state = sidecar();
    const view = await show();
    const saving = later();
    const posts = holdCreates(saving.promise);
    readerPane(view.container).focus();
    await act(async () => {
      select(view.container, 'Part b');
      document.dispatchEvent(new Event('selectionchange'));
    });
    await user.keyboard(HIGHLIGHT_KEYS);
    await user.keyboard(HIGHLIGHT_KEYS);
    fireEvent.click(within(screen.getByRole('toolbar', { name: 'Selection' })).getByRole('button', { name: /Highlight/ }));
    await settle();
    expect(posts).toHaveLength(1);
    await act(async () => { saving.settle(); });
    await settle();
    expect(state.created).toHaveLength(1);
    expect(trayCounts().notes).toBe(1);
    expect(window.getSelection()?.isCollapsed).toBe(true);
  });

  it('saves a highlight again under the same request_id after a lost answer, so the sidecar keeps one note', async () => {
    const user = userEvent.setup();
    const state = sidecar();
    const view = await show();
    let lose = true;
    /* The first create saves on the sidecar, and its answer never arrives. */
    const posts = holdCreates(Promise.resolve(), saved => {
      if (!lose) return saved;
      lose = false;
      return json({}, 504);
    });
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(tray().getByRole('alert')).toHaveTextContent('Couldn’t save your note.');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(posts).toHaveLength(2);
    expect(posts[1].request_id).toBe(posts[0].request_id);
    expect(state.created).toHaveLength(1);
    expect(trayCounts().notes).toBe(1);
    /* Once saved, the same passage highlighted again is a new note. */
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(posts[2].request_id).not.toBe(posts[0].request_id);
  });

  /* Loses the first create's answer: the sidecar makes the note, and the
     window gets a 504. */
  function loseFirstAnswer() {
    let lose = true;
    return holdCreates(Promise.resolve(), saved => {
      if (!lose) return saved;
      lose = false;
      return json({}, 504);
    });
  }

  it('keeps the request_id after a lost answer even once a reconnect’s notes list shows the note, so the sidecar keeps one note', async () => {
    const user = userEvent.setup();
    const state = sidecar();
    const view = await show();
    const posts = loseFirstAnswer();
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(tray().getByRole('alert')).toHaveTextContent('Couldn’t save your note.');
    view.again({ connected: false });
    await settle();
    view.again({ connected: true });
    await settle();
    expect(trayCounts().notes).toBe(1);
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(posts).toHaveLength(2);
    expect(posts[1].request_id).toBe(posts[0].request_id);
    expect(state.created).toHaveLength(1);
    expect(trayCounts().notes).toBe(1);
  });

  it('keeps the request_id through a notes list that answered before a slow create made its note', async () => {
    const user = userEvent.setup();
    const state = sidecar();
    const view = await show();
    /* The window gives up on the first create, and the sidecar makes its note later. */
    const posts: TrayNoteCreate[] = [];
    const late: { create: () => Promise<Response> } = { create: () => Promise.reject(new Error('no create yet')) };
    const fetch = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (input, options = {}) => {
      if (options.method !== 'POST') return fetch(input, options);
      posts.push(JSON.parse(String(options.body)));
      if (posts.length > 1) return fetch(input, options);
      late.create = () => fetch(input, options);
      return json({}, 504);
    });
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(tray().getByRole('alert')).toHaveTextContent('Couldn’t save your note.');
    view.again({ changed: 1 });
    await settle();
    expect(trayCounts()).toEqual({ notes: 0, sent: 0 });
    await act(async () => { await late.create(); });
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(posts[1].request_id).toBe(posts[0].request_id);
    expect(state.created).toHaveLength(1);
    expect(trayCounts().notes).toBe(1);
  });

  it('saves under the same request_id after a send took the note a lost answer made, and the sidecar makes a new note', async () => {
    const user = userEvent.setup();
    const state = sidecar();
    traySend.mockImplementation(async request => {
      state.notes = state.notes.filter(row => !request.notes.some(sent => sent.note_id === row.note_id));
      state.sends = [sendRow('s1', 'typed', 0, { note_count: 1 })];
      return { kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' };
    });
    const view = await show();
    const posts = loseFirstAnswer();
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(tray().getByRole('alert')).toHaveTextContent('Couldn’t save your note.');
    /* A tray_send.changed reads the notes again, and the note the lost answer made shows. */
    view.again({ changed: 1 });
    await settle();
    expect(trayCounts().notes).toBe(1);
    fireEvent.click(tray().getByRole('button', { name: /^Send/ }));
    await settle();
    expect(trayCounts()).toEqual({ notes: 0, sent: 1 });
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(posts).toHaveLength(2);
    expect(posts[1].request_id).toBe(posts[0].request_id);
    expect(state.created).toHaveLength(2);
    expect(trayCounts().notes).toBe(1);
  });

  it('keeps the request_id when the user leaves the page and comes back', async () => {
    const user = userEvent.setup();
    const other: PageSummary = { ...SUMMARY, page_id: 'pg2', title: 'Second page', path: 'findings/second.md' };
    const state = sidecar({ pages: { pg: detail(), pg2: detail(other) } });
    const view = await show();
    const posts = loseFirstAnswer();
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    view.again({ summary: other });
    await settle();
    view.again({ summary: SUMMARY });
    await settle();
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(posts[1].request_id).toBe(posts[0].request_id);
    expect(state.created).toHaveLength(1);
  });

  it('joins a highlight that is still saving when a notes list loads meanwhile', async () => {
    const user = userEvent.setup();
    const state = sidecar();
    const view = await show();
    const saving = later();
    const posts = holdCreates(saving.promise);
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    view.again({ changed: 1 });
    await settle();
    expect(state.reads.notes).toBe(2);
    readerPane(view.container).focus();
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(posts).toHaveLength(1);
    await act(async () => { saving.settle(); });
    await settle();
    expect(state.created).toHaveLength(1);
    expect(trayCounts().notes).toBe(1);
  });

  it('saves a note apart from a highlight of the same passage that is still saving', async () => {
    const user = userEvent.setup();
    const state = sidecar();
    const view = await show();
    const saving = later();
    const posts = holdCreates(saving.promise);
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    await user.keyboard(NOTE_KEYS);
    await user.type(screen.getByRole('textbox', { name: 'Note' }), 'Why only here?');
    await user.click(screen.getByRole('button', { name: 'Add note' }));
    await settle();
    expect(posts.map(post => post.note)).toEqual([null, 'Why only here?']);
    await act(async () => { saving.settle(); });
    await settle();
    expect(state.created.map(create => create.note)).toEqual([null, 'Why only here?']);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trayCounts().notes).toBe(2);
  });

  function twoPanes() {
    return render(<InboxSnapshotProvider value={snapshot('idle')}>
      {[0, 1].map(pane => <LibraryPage key={pane} summary={SUMMARY} listed connected opened={detail()}
        onLinkedPage={noop} onDisplayed={noop} onMarkUnread={noop} markDisabled={false} markError={null} />)}
    </InboxSnapshotProvider>);
  }

  /* Each pane's notes count, beside its Comments and notes title. */
  const trayLabels = () => screen.getAllByRole('group', { name: 'Comments and notes' })
    .map(card => card.querySelector('.factory-panel-card__count')!.textContent);

  it('reads its notes again when another pane on the same page adds one', async () => {
    const user = userEvent.setup();
    sidecar();
    const view = twoPanes();
    await settle();
    const [left] = Array.from(view.container.querySelectorAll<HTMLElement>('.library-reader'));
    left.focus();
    select(view.container, 'Part b', left);
    await user.keyboard(HIGHLIGHT_KEYS);
    await settle();
    expect(trayLabels()).toEqual(['1', '1']);
  });

  it('reads its notes again when another pane on the same page removes one', async () => {
    sidecar({ notes: [RUNS, PART] });
    twoPanes();
    await settle();
    expect(trayLabels()).toEqual(['2', '2']);
    fireEvent.click(within(screen.getAllByRole('group', { name: 'Comments and notes' })[0])
      .getByRole('button', { name: 'Remove note 2' }));
    await settle();
    expect(trayLabels()).toEqual(['1', '1']);
  });
});

describe('the page’s writer', () => {
  /* Sends Cmd+Enter's notes from the reader. */
  async function sendFromReader(container: HTMLElement) {
    readerPane(container).focus();
    fireEvent.keyDown(readerPane(container), { key: 'Enter', metaKey: true });
    await settle();
  }

  /* R8-Reader-Linear-v3 draws the tray's head with Send to the writer and
     no writer picker under the notes. */
  it('draws no writer picker, and Send names the writer', async () => {
    sidecar({ notes: [RUNS] });
    await show();
    const panel = await openTray();
    expect(panel.queryByRole('combobox')).toBeNull();
    expect(panel.queryByText('To', { exact: true })).toBeNull();
    expect(trayRoot().querySelector('.library-tray-footer')).toBeNull();
    expect(panel.getByRole('button', { name: /^Send/ })).toHaveTextContent(/^Send to Build$/);
  });

  it('resumes the writer’s stopped project coordinator first, and only at Send', async () => {
    const inbox = snapshot('stopped');
    const worker = inbox.sessions[0];
    const coordinator = { ...worker, session_id: 'coord', name: 'coordinator', flow_agent: 'coordinator', work_item_id: null };
    sidecar({ notes: [RUNS] });
    await show({ inbox: { ...inbox, sessions: [coordinator, worker] } });
    const panel = await openTray();
    expect(requestResume).not.toHaveBeenCalled();
    expect(traySend).not.toHaveBeenCalled();
    requestResume.mockResolvedValueOnce(false);
    await userEvent.click(panel.getByRole('button', { name: /^Send/ }));
    expect(requestResume).toHaveBeenCalledExactlyOnceWith('build-1', expect.objectContaining({ expectedCoordinator: 'coord' }));
  });

  it.each(['reader shortcut', 'Send button'])('holds a %s send until the stopped writer’s reviewed turn is acknowledged', async action => {
    const resume = later<boolean>();
    requestResume.mockReturnValue(resume.promise);
    traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' });
    sidecar({ notes: [RUNS] });
    const view = await show({ inbox: snapshot('stopped') });
    if (action === 'reader shortcut') {
      readerPane(view.container).focus();
      fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
    } else {
      const panel = await openTray();
      fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    }
    await waitFor(() => expect(requestResume).toHaveBeenCalledExactlyOnceWith('build-1', expect.objectContaining({ origin: 'send', expectedCoordinator: null })));
    expect(traySend).not.toHaveBeenCalled();
    act(() => { resume.settle(true); });
    await waitFor(() => expect(traySend).toHaveBeenCalledOnce());
    expect(traySend.mock.calls[0][0]).toMatchObject({ pageId: 'pg', notes: [{ note_id: RUNS.note_id }] });
  });

  it('keeps the notes when the store disconnects while the writer resumes', async () => {
    const resume = later<boolean>();
    requestResume.mockReturnValue(resume.promise);
    sidecar({ notes: [RUNS] });
    const view = await show({ inbox: snapshot('stopped') });
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await waitFor(() => expect(requestResume).toHaveBeenCalledOnce());
    view.again({ connected: false });
    await settle();
    act(() => { resume.settle(true); });
    await settle();
    expect(requestResume).toHaveBeenCalledOnce();
    expect(traySend).not.toHaveBeenCalled();
  });

  it.each([
    ['a known hook restriction', snapshot('stopped', 'agent_list', 'claude_code', 'trust_declined')],
    ['an unanswered ask', snapshot('stopped', 'full', 'claude_code', null, 'build', ['permission'])],
  ] as const)('uses the normal queue when a stopped writer has %s', async (_, inbox) => {
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'queued', sendId: 's1', agentName: 'build-1', reason: 'needs_you' });
    await show({ inbox });
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(requestResume).not.toHaveBeenCalled();
    expect(traySend).toHaveBeenCalledOnce();
  });

  it('keeps the notes in the tray after an unacknowledged resume', async () => {
    requestResume.mockResolvedValue(false);
    sidecar({ notes: [RUNS] });
    await show({ inbox: snapshot('stopped') });
    const panel = await openTray();
    await userEvent.click(panel.getByRole('button', { name: /^Send/ }));
    expect(requestResume).toHaveBeenCalledOnce();
    expect(traySend).not.toHaveBeenCalled();
    expect(trayCounts().notes).toBe(1);
  });

  /* HostedAgentTerminal makes the writer's tab read-only for the same
     answers. A read that can't reach Cowork pauses no writer here, since
     desktop main reads the folder again before it types. */
  it.each([
    ['answers the writer doesn’t hold its folder', FROZEN, true],
    ['refuses the read', REFUSED, true],
    ['answers the writer holds its folder', HOLDS, false],
    ['can’t be reached', WORKTREE_UNREACHABLE, false],
  ] as const)('reads a code writer’s folder while the tray shows, and holds a Send when the sidecar %s', async (_, call, paused) => {
    worktreeAuthority.mockResolvedValue(call);
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' });
    const view = await show({ inbox: snapshot('idle') });
    const panel = await openTray();
    expect(worktreeAuthority).toHaveBeenCalledWith('build-1');
    expect(panel.getByRole('button', { name: /^Send/ })).toBeEnabled();
    await sendFromReader(view.container);
    expect(traySend).toHaveBeenCalledTimes(paused ? 0 : 1);
    if (paused) expect(panel.getByRole('status').textContent).toBe(PAUSED);
  });

  it.each([
    ['debug', 'working', 'full'], ['review', 'needs_you', 'full'], ['build', 'starting', 'full'], ['build', 'stopped', 'full'],
    ['build', 'idle', 'agent_list'],
  ] as const)('holds a Send to a %s writer at %s with watch level %s while factory-m0 holds its input', async (role, state, watch) => {
    worktreeAuthority.mockResolvedValue(FROZEN);
    sidecar({ notes: [RUNS] });
    const view = await show({ inbox: snapshot(state, watch, 'claude_code', null, role) });
    const panel = await openTray();
    await sendFromReader(view.container);
    expect(traySend).not.toHaveBeenCalled();
    expect(panel.getByRole('status')).toHaveTextContent('takes no input until Cowork confirms it holds its branch’s folder');
  });

  it.each([
    ['a writer that writes no code', snapshot('idle', 'full', 'claude_code', null, 'plan')],
    ['an interrupted writer', snapshot('interrupted')],
    ['a writer whose terminal ended', snapshot('done')],
    ['a writer that ended below full watch', snapshot('done', 'agent_list', 'claude_code', 'sidecar_restarted')],
    ['a writer that failed below full watch', snapshot('failed', 'agent_list', 'claude_code', 'trust_declined')],
    ['a writer interrupted below full watch', snapshot('interrupted', 'none')],
    ['a writer the snapshot doesn’t list', snapshot(null)],
  ] as const)('reads no folder for %s, whatever the read would say', async (_, inbox) => {
    worktreeAuthority.mockResolvedValue(FROZEN);
    sidecar({ notes: [RUNS] });
    await show({ inbox });
    await openTray();
    expect(worktreeAuthority).not.toHaveBeenCalled();
  });

  it('reads no folder while the tray is closed, and reads it as the tray shows', async () => {
    worktreeAuthority.mockResolvedValue(FROZEN);
    sidecar({ notes: [RUNS] });
    const view = await show();
    expect(worktreeAuthority).toHaveBeenCalledTimes(1);
    fireEvent.click(panelToggle());
    worktreeAuthority.mockClear();
    view.again({ changed: 1 });
    await settle();
    expect(worktreeAuthority).not.toHaveBeenCalled();
    fireEvent.click(panelToggle());
    await openTray();
    expect(worktreeAuthority).toHaveBeenCalledTimes(1);
  });

  it('names a writer the Inbox snapshot doesn’t list by its handle, and keeps Send on', async () => {
    sidecar({ notes: [RUNS] });
    await show({ inbox: snapshot(null) });
    const panel = await openTray();
    expect(panel.getByRole('button', { name: /^Send/ })).toHaveTextContent(/^Send to build-1$/);
    expect(panel.getByRole('button', { name: /^Send/ })).toBeEnabled();
  });

  it('reads the writer’s handle and harness from the notes list, not from the page, while the snapshot doesn’t list it', async () => {
    sidecar({ notes: [RUNS], writer: { session_id: 'build-1', agent_name: 'review-3', harness: 'claude_code' } });
    await show({ summary: { ...SUMMARY, writer_flow_agent: null, writer_name: 'Byline name' }, inbox: snapshot(null) });
    const panel = await openTray();
    expect(panel.getByRole('button', { name: /^Send/ })).toHaveTextContent(/^Send to review-3$/);
  });

  /* Two Build agents, build-1 and build-2, both read "Build", as their tabs do. */
  it('names the writer as its tab does', async () => {
    sidecar({ notes: [RUNS] });
    await show();
    const panel = await openTray();
    expect(panel.getByRole('button', { name: /^Send/ })).toHaveTextContent(/^Send to Build$/);
    expect(trayCard()).not.toHaveTextContent('build-1');
  });

  it.each(['user_story', 'findings'] as const)('turns Send and Cmd+Enter off for a user-added %s page with no writer, and says why', async kind => {
    const summary = { ...SUMMARY, kind, writer_session_id: null, writer_flow_agent: null };
    sidecar({ pages: { pg: detail(summary) }, notes: [RUNS], writer: null });
    const view = await show({ summary });
    const panel = await openTray();
    expect(panel.getByText('No agent wrote this page. You added it, so notes go to the coordinator.')).toBeInTheDocument();
    expect(panel.getByRole('button', { name: /^Send/ })).toBeDisabled();
    await sendFromReader(view.container);
    expect(traySend).not.toHaveBeenCalled();
  });

  it('keeps a seeded findings document unattributed and addresses notes to its first contributor', async () => {
    const summary = { ...SUMMARY, writer_session_id: null, writer_flow_agent: null, head_version: 1 };
    const seeded = { ...detail(summary, 1, '## Findings\n'), is_findings_document: true };
    const store = sidecar({ pages: { pg: seeded }, writer: null });
    const view = await show({ summary, opened: seeded });
    const panel = await openTray();
    expect(await panel.findByText('No notes yet.')).toBeVisible();
    expect(panel.queryByText(/You added it/)).toBeNull();

    store.writer = START_WORK;
    const contributed = { ...seeded, version: 2, head_version: 2, body_markdown: BODY };
    store.notes = [note('n1', anchor('runs passed', 3, { version: 2 }))];
    store.pages.pg = contributed;
    view.again({ summary: contributed, opened: contributed, changed: 1 });
    expect(await panel.findByRole('button', { name: 'Send to Build' })).toBeEnabled();
    expect(panel.queryByText(/You added it/)).toBeNull();
  });

  it('preserves the byline when the recorded writer no longer has a launch', async () => {
    sidecar({ notes: [RUNS], writer: null });
    await show({ opened: { ...detail(), writer_context: 'ended' } });
    const panel = await openTray();
    expect(panel.queryByText(/No agent wrote this page/)).toBeNull();
    expect(screen.getByText('Build ended: notes go to the coordinator')).toBeInTheDocument();
    fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
    expect(panel.getByRole('radio', { name: /^Build/ })).toHaveAttribute('aria-disabled', 'true');
    expect(panel.getByRole('button', { name: /^Send/ })).toBeDisabled();
  });

  it.each(['codex_tab', 'codex_engine', 'anton'] as const)(
    'delivers to a %s writer by default', async harness => {
      sidecar({ notes: [RUNS], writer: { ...START_WORK, harness } });
      traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'Build', state: 'typed' });
      const view = await show();
      const panel = await openTray();
      await waitFor(() => expect(panel.getByRole('button', { name: 'Send to Build' })).toBeEnabled());
      await sendFromReader(view.container);
      expect(traySend).toHaveBeenCalledWith(expect.objectContaining({ to: 'writer', intent: 'discuss', summary: null }));
    });

  const coordinator: TrayWriter = { session_id: 'coord-auth', harness: 'claude_code', agent_name: 'Coordinator', state: 'idle' };
  it.each([true, false])('selects only the coordinator on a page with an ended or absent writer (ended: %s)', async ended => {
    sidecar({ notes: [RUNS], writer: ended ? { ...START_WORK, state: 'done' } : null, coordinator });
    const view = await show({ inbox: snapshot(ended ? 'done' : null),
      summary: ended ? SUMMARY : { ...SUMMARY, writer_session_id: null, writer_flow_agent: null } });
    const panel = await openTray();
    expect(panel.getByRole('button', { name: 'Send to Coordinator' })).toBeEnabled();
    fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
    expect(panel.getByRole('radio', { name: /^Coordinator/ })).toBeChecked();
    const writer = panel.queryByRole('radio', { name: /^Build/ });
    if (ended) expect(writer).not.toHaveAttribute('aria-disabled');
    else expect(writer).toBeNull();
    traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'Coordinator', state: 'typed' });
    await sendFromReader(view.container);
    expect(traySend).toHaveBeenCalledWith(expect.objectContaining({ to: 'coordinator' }));
  });

  it('skips CLI lookups in the send menu and Sent when the writer is live and no send waits to reopen it', async () => {
    const cliVersions = vi.fn(async () => ({ claude: { kind: 'failed' }, codex: { kind: 'failed' } }));
    health.bridge = { cliVersions } as unknown as FactoryHealthBridge;
    sidecar({ notes: [RUNS], sends: [sendRow('s1', 'typed', 1, { harness: 'claude_code' })] });
    await show({ inbox: snapshot('idle') });
    const panel = await openTray();
    fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
    fireEvent.click(panel.getByRole('button', { name: 'Sent 1' }));
    await settle();
    expect(panel.getByText('Typed into Build')).toBeInTheDocument();
    expect(cliVersions).not.toHaveBeenCalled();
  });

  /* The notes type as soon as the writer's input box shows clear, with its
     ask still open or its watch still below full, so the line promises no
     wait for either. */
  it.each([
    ['needs_you', snapshot('needs_you'), 'Needs you. Your notes go in once its input is free.'],
    ['working with an open ask', snapshot('working', 'full', 'claude_code', null, 'build', ['sign_off']),
      'Needs you. Your notes go in once its input is free.'],
    ['idle below full watch', snapshot('idle', 'agent_list', 'claude_code', 'no_hooks'), 'Your notes go in once its input is free.'],
  ] as const)('says a writer that is %s gets the notes once its input is free', async (_name, inbox, line) => {
    sidecar({ notes: [RUNS] });
    await show({ inbox });
    const panel = await openTray();
    fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
    expect(panel.getByText('The agent on Fix the flaky login test that wrote this page. ' + line)).toBeInTheDocument();
  });

  const HARNESS_MISSING = 'Build’s harness isn’t on this laptop, so it can’t reopen.';
  it.each([
    ['claude_code', 'claude', true], ['codex_tab', 'codex', true], ['claude_code', 'codex', false], ['codex_engine', 'codex', false],
    ['anton', 'claude', false],
  ] as const)("says an ended %s writer's notes wait for the approval, or in its place that it can't reopen while %s isn't on this laptop (%s)",
    async (harness, missing, says) => {
      const read = { kind: 'version', version: '1.0.0', path: '/usr/local/bin/cli' } as const;
      health.bridge = { cliVersions: vi.fn(async () => ({ claude: read, codex: read, [missing]: { kind: 'not_installed' } })) } as unknown as FactoryHealthBridge;
      sidecar({ notes: [RUNS], writer: { ...START_WORK, harness, state: 'done' }, coordinator });
      await show({ inbox: snapshot('done', 'full', harness) });
      const panel = await openTray();
      fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
      const writer = panel.getByRole('radio', { name: /^Build/ });
      await settle();
      if (says) {
        await waitFor(() => expect(writer).toHaveTextContent(`${HARNESS_MISSING} Send your notes to the coordinator.`));
        expect(writer).not.toHaveTextContent('wait for your approval');
      } else {
        expect(writer).toHaveTextContent('Ended. Your notes wait for your approval to reopen it.');
        expect(writer).not.toHaveTextContent('harness isn’t on this laptop');
      }
    });

  /* A usage limit or a stop under way holds the notes even over a free
     input, and an agent Cowork watches below full doesn't. */
  it.each([
    ['limit_reached', 'full', 'Your notes wait until it can take input.'],
    ['stopping', 'full', 'Your notes wait until it can take input.'],
    ['idle', 'none', 'Your notes go in once its input is free.'],
  ] as const)('says what the notes wait for at a writer that reads %s at watch level %s', async (state, watch, line) => {
    sidecar({ notes: [RUNS], writer: { ...START_WORK, state }, coordinator });
    await show({ inbox: snapshot(state, watch) });
    const panel = await openTray();
    fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
    expect(panel.getByRole('radio', { name: /^Build/ })).toHaveTextContent(line);
  });

  /* The sidecar's table (writer-answers.json) types over a free box once a
     limit's reset time passed or a turn left a Stop on an idle row, and
     holds for the others but a Codex turn. */
  const AT = (offset: number) => ({ line_args: { until: new Date(Date.now() + offset).toISOString() } });
  it.each<[string, InboxSnapshot, string]>([
    ['a usage limit that has reset', snapshot('limit_reached', 'full', 'codex_tab', null, 'build', [], AT(-MINUTE)), 'Your notes go in once its input is free.'],
    ['a usage limit still ahead', snapshot('limit_reached', 'full', 'codex_tab', null, 'build', [], AT(30 * MINUTE)), 'Your notes wait until it can take input.'],
    ['a Stop that waits on a limit that has reset',
      snapshot('limit_reached', 'full', 'codex_tab', null, 'build', [], { ...AT(-MINUTE), stop_pending: 'now' }), 'Your notes wait until it can take input.'],
    ['a Stop with a wrap-up that waits on a limit that has reset',
      snapshot('limit_reached', 'full', 'claude_code', null, 'build', [], { ...AT(-MINUTE), stop_pending: 'wrap_up' }), 'Your notes wait until it can take input.'],
    ['a Stop with a wrap-up that waits on background tasks',
      snapshot('waiting_outside', 'full', 'claude_code', null, 'build', [], { stop_pending: 'wrap_up' }), 'Your notes wait until it can take input.'],
    ['a Stop that waits on the tool the user allowed',
      snapshot('working', 'full', 'claude_code', null, 'build', [], { stop_pending: 'now' }), 'Your notes wait until it can take input.'],
    ['a Stop that waits on the open ask',
      snapshot('needs_you', 'full', 'claude_code', null, 'build', ['question'], { stop_pending: 'now' }), 'Your notes wait until it can take input.'],
    ['a Stop with a wrap-up that waits on the open ask',
      snapshot('needs_you', 'full', 'claude_code', null, 'build', ['question'], { stop_pending: 'wrap_up' }), 'Your notes wait until it can take input.'],
    ['an open ask', snapshot('needs_you', 'full', 'claude_code', null, 'build', ['question']), 'Your notes go in once its input is free.'],
    ['a Stop left on an idle agent Cowork watches below full',
      snapshot('idle', 'agent_list', 'claude_code', 'no_hooks', 'build', [], { stop_pending: 'now' }), 'Your notes go in once its input is free.'],
    ['a tab that waits on trust', snapshot('waiting_on_trust', 'agent_list'), 'Your notes wait until it can take input.'],
    ['a tab that waits on its setup', snapshot('waiting_on_setup', 'agent_list'), 'Your notes wait until it can take input.'],
    ['a tab that waits on its approval', snapshot('waiting_on_approval', 'agent_list'), 'Your notes wait until it can take input.'],
    ['a running turn with no hooks', snapshot('working', 'agent_list', 'claude_code', 'no_hooks'), 'Your notes wait until it can take input.'],
    ['a running Codex turn with no hooks', snapshot('working', 'telemetry', 'codex_tab', 'no_hooks'), 'Your notes go in once its input is free.'],
  ])('says what the notes wait for at %s', async (_name, inbox, line) => {
    const { state, harness } = inbox.sessions[0];
    sidecar({ notes: [RUNS], writer: { ...START_WORK, state, harness } as TrayWriter, coordinator });
    await show({ inbox });
    const panel = await openTray();
    fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
    expect(panel.getByRole('radio', { name: /^Build/ })).toHaveTextContent(line);
  });

  it.each(['limit_reached', 'stopping'] as const)('reads a %s writer from the notes list while the Inbox lists no such agent', async state => {
    sidecar({ notes: [RUNS], writer: { ...START_WORK, state }, coordinator });
    await show({ inbox: snapshot(null) });
    const panel = await openTray();
    fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
    expect(panel.getByRole('radio', { name: new RegExp(`^${START_WORK.agent_name}`) })).toHaveTextContent('Your notes wait until it can take input.');
  });

  it("says an ended writer can't reopen while its CLI isn't on this laptop, naming no coordinator in a project that has none", async () => {
    const read = { kind: 'version', version: '1.0.0', path: '/usr/local/bin/cli' } as const;
    health.bridge = { cliVersions: vi.fn(async () => ({ claude: { kind: 'not_installed' }, codex: read })) } as unknown as FactoryHealthBridge;
    sidecar({ notes: [RUNS], writer: { ...START_WORK, state: 'done' } });
    await show({ inbox: snapshot('done') });
    const panel = await openTray();
    fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
    const writer = panel.getByRole('radio', { name: /^Build/ });
    await waitFor(() => expect(writer).toHaveTextContent(HARNESS_MISSING));
    expect(writer).not.toHaveTextContent(/coordinator/i);
    expect(writer).not.toHaveTextContent('wait for your approval');
  });

  it.each([
    ['same', 'Same context'],
    ['restarted', 'Build restarted since it wrote this'],
    ['ended', 'Build ended: notes go to the coordinator'],
  ] as const)('shows the saved writer’s %s context at the foot of the page', async (context, line) => {
    sidecar({ notes: [RUNS], coordinator });
    await show({ opened: { ...detail(), writer_context: context } });
    /* The class that lets the sentence wrap inside the Properties card. */
    expect(screen.getByText(line)).toHaveClass('library-props__sentence');
  });

  it('keeps Send on while the context is unknown, and reads it again on Retry', async () => {
    sidecar({ notes: [RUNS], pages: { pg: { ...detail(), writer_context: 'same' } } });
    await show({ opened: { ...detail(), writer_context: 'unknown' } });
    const panel = await openTray();
    expect(panel.getByRole('button', { name: 'Send to Build' })).toBeEnabled();
    const message = screen.getByText('Couldn’t check the writer’s context. Send stays on.');
    expect(message).toHaveClass('library-props__sentence');
    fireEvent.click(within(message).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Same context')).toBeInTheDocument();
  });

  it('shows the last check time while the page reconnects', async () => {
    sidecar({ notes: [RUNS] });
    await show({ connected: false, opened: { ...detail(), writer_context: 'same' } });
    expect(screen.getByText(/Reconnecting… as of/)).toBeInTheDocument();
  });

  it('sends the explicitly chosen recipient, intent and summary from the reader shortcut', async () => {
    sidecar({ notes: [RUNS], coordinator });
    traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'Coordinator', state: 'typed' });
    const view = await show();
    const panel = await openTray();
    fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
    expect(panel.getByRole('radio', { name: /The agent on Fix the flaky login test/ })).toBeChecked();
    fireEvent.click(panel.getByRole('radio', { name: /^Coordinator/ }));
    fireEvent.click(panel.getByRole('radio', { name: 'New work item from these notes' }));
    fireEvent.change(panel.getByRole('textbox', { name: 'Add a summary (optional)' }), { target: { value: 'Check the race' } });
    await sendFromReader(view.container);
    expect(traySend).toHaveBeenCalledWith(expect.objectContaining({ to: 'coordinator', intent: 'start_line', summary: 'Check the race' }));
  });

  it("names the recipient's and the request's choices, and moves each with the arrow keys", async () => {
    sidecar({ notes: [RUNS], coordinator });
    traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'Coordinator', state: 'typed' });
    const view = await show();
    const panel = await openTray();
    const user = userEvent.setup();
    await user.click(panel.getByText('Recipient', { selector: 'summary' }));
    const recipients = within(panel.getByRole('radiogroup', { name: 'Recipient' }));
    expect(recipients.getAllByRole('radio')).toHaveLength(2);
    act(() => recipients.getByRole('radio', { name: /^Build/ }).focus());
    await user.keyboard('{ArrowDown}');
    expect(recipients.getByRole('radio', { name: /^Coordinator/ })).toBeChecked();
    const intents = within(panel.getByRole('radiogroup', { name: 'What to ask' }));
    act(() => intents.getByRole('radio', { name: 'Discuss' }).focus());
    await user.keyboard('{ArrowRight}');
    expect(intents.getByRole('radio', { name: 'New work item from these notes' })).toBeChecked();
    await sendFromReader(view.container);
    expect(traySend).toHaveBeenCalledWith(expect.objectContaining({ to: 'coordinator', intent: 'start_line' }));
  });

  describe('a send to a coordinator that isn’t running', () => {
    const WRITERLESS = { ...SUMMARY, writer_session_id: null, writer_flow_agent: null };
    const NOTICE = 'The Auth project’s coordinator isn’t running. Send starts it, and your notes go to it once it’s ready.';

    /* The coordinator's exit reaches the window before the sidecar records
       it; the snapshot moves once the sidecar has, and the read follows it. */
    it('reads the coordinator again when the snapshot shows it come to rest, and not on its working turns', async () => {
      const inbox = snapshot('working', 'full', 'claude_code', null, 'coordinator');
      const coordinator = { ...inbox.sessions[0], session_id: 'coord-auth', name: 'coord-auth', work_item_id: null };
      sidecar({ notes: [RUNS], writer: null });
      const view = await show({ summary: WRITERLESS, inbox: { ...inbox, sessions: [coordinator] } });
      expect(coordinatorBring.rests.at(-1)).toBe('coord-auth:false');
      view.again({ inbox: { ...inbox, sessions: [{ ...coordinator, state: 'idle', group: GROUPS.idle }] } });
      await settle();
      expect(coordinatorBring.rests.at(-1)).toBe('coord-auth:false');
      view.again({ inbox: { ...inbox, sessions: [{ ...coordinator, state: 'failed', group: GROUPS.failed }] } });
      await settle();
      expect(coordinatorBring.rests.at(-1)).toBe('coord-auth:true');
    });

    it('says so under the head, and its primary Send starts the coordinator, then sends once', async () => {
      coordinatorBring.read = { step: { kind: 'start' }, coordinator: null };
      sidecar({ notes: [RUNS], writer: null, coordinator: null });
      await show({ summary: WRITERLESS });
      const panel = await openTray();
      expect(panel.getByRole('status')).toHaveTextContent(NOTICE);
      expect(panel.queryByText('No coordinator runs for this Cowork project.')).toBeNull();
      const send = panel.getByRole('button', { name: 'Start coordinator and send' });
      expect(send).toBeEnabled();
      expect(send).toHaveClass('primary');
      fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
      const option = panel.getByRole('radio', { name: /^Coordinator.*It isn’t running, so Send starts it first\./ });
      expect(option).toBeChecked();
      expect(option).not.toHaveAttribute('aria-disabled');
      traySend.mockImplementation(async () => {
        expect(coordinatorBring.bring).toHaveBeenCalledTimes(1);
        return QUEUED;
      });
      fireEvent.click(send);
      await waitFor(() => expect(traySend).toHaveBeenCalledTimes(1));
      expect(coordinatorBring.bring).toHaveBeenCalledExactlyOnceWith('auth', {}, expect.any(AbortSignal));
      expect(traySend).toHaveBeenCalledWith(expect.objectContaining({ to: 'coordinator' }));
      expect(requestResume).not.toHaveBeenCalled();
      expect(coordinatorBring.reload).toHaveBeenCalled();
    });

    it('resumes a stopped coordinator through the same start, never through a second Resume', async () => {
      const stopped: TrayWriter = { session_id: 'coord-auth', harness: 'claude_code', agent_name: 'Coordinator', state: 'stopped' };
      coordinatorBring.read = { step: { kind: 'resume', session: coordinatorSession() }, coordinator: coordinatorSession() };
      sidecar({ notes: [RUNS], writer: null, coordinator: stopped });
      await show({ summary: WRITERLESS });
      const panel = await openTray();
      traySend.mockResolvedValue(QUEUED);
      fireEvent.click(panel.getByRole('button', { name: 'Start coordinator and send' }));
      await waitFor(() => expect(traySend).toHaveBeenCalledTimes(1));
      expect(coordinatorBring.bring).toHaveBeenCalledTimes(1);
      expect(requestResume).not.toHaveBeenCalled();
    });

    it('keeps the notes in the tray and says why when the coordinator doesn’t start', async () => {
      coordinatorBring.read = { step: { kind: 'start' }, coordinator: null };
      coordinatorBring.bring.mockResolvedValue('failed');
      sidecar({ notes: [RUNS], writer: null, coordinator: null });
      await show({ summary: WRITERLESS });
      const panel = await openTray();
      fireEvent.click(panel.getByRole('button', { name: 'Start coordinator and send' }));
      expect(await panel.findByRole('alert')).toHaveTextContent(
        'The coordinator didn’t start, so your notes stay in the tray. Open the coordinator’s page to start it.');
      expect(traySend).not.toHaveBeenCalled();
      expect(panel.getByRole('button', { name: 'Start coordinator and send' })).toBeEnabled();
    });

    it('keeps the notes in the tray and says so when the started coordinator doesn’t show in time', async () => {
      coordinatorBring.read = { step: { kind: 'start' }, coordinator: null };
      coordinatorBring.bring.mockResolvedValue('starting');
      sidecar({ notes: [RUNS], writer: null, coordinator: null });
      await show({ summary: WRITERLESS });
      const panel = await openTray();
      fireEvent.click(panel.getByRole('button', { name: 'Start coordinator and send' }));
      expect(await panel.findByRole('alert')).toHaveTextContent(
        'The coordinator is still starting, so your notes stay in the tray. Send again once it’s ready.');
      expect(traySend).not.toHaveBeenCalled();
    });

    it('holds Send to the coordinator while its Replace card is past the offer, and points to its page', async () => {
      const working = coordinatorSession({ state: 'working' });
      coordinatorBring.read = { step: null, coordinator: working, lifecycle: REPLACING };
      sidecar({ notes: [RUNS], writer: null, coordinator: { session_id: 'coord-auth', harness: 'claude_code', agent_name: 'Coordinator', state: 'working' } });
      await show({ summary: WRITERLESS });
      const panel = await openTray();
      expect(panel.getByRole('status')).toHaveTextContent(
        'The Auth project’s coordinator is being replaced. Finish the replacement on the coordinator’s page, then send.');
      expect(panel.getByRole('button', { name: 'Send to Coordinator' })).toBeDisabled();
      fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
      expect(panel.getByRole('radio', { name: /^Coordinator.*It’s being replaced, so Send waits until you finish the replacement on its page\./ }))
        .toBeChecked();
      expect(coordinatorBring.bring).not.toHaveBeenCalled();
    });

    it('holds Send, and starts nothing, while a Replace card holds a coordinator that isn’t running', async () => {
      coordinatorBring.read = { step: { kind: 'resume', session: coordinatorSession() }, coordinator: coordinatorSession(),
        lifecycle: { ...REPLACING, stage: 'review' } };
      sidecar({ notes: [RUNS], writer: null, coordinator: { session_id: 'coord-auth', harness: 'claude_code', agent_name: 'Coordinator', state: 'stopped' } });
      await show({ summary: WRITERLESS });
      const panel = await openTray();
      expect(panel.queryByRole('button', { name: 'Start coordinator and send' })).toBeNull();
      expect(panel.queryByText(NOTICE)).toBeNull();
      expect(panel.getByRole('status')).toHaveTextContent('is being replaced');
    });

    it('reads the coordinator only while the page shows, so a kept page reads nothing on focus', async () => {
      coordinatorBring.read = { step: { kind: 'start' }, coordinator: null };
      sidecar({ notes: [RUNS], writer: null, coordinator: null });
      const view = await show({ summary: WRITERLESS, shown: false });
      expect(coordinatorBring.projects.length).toBeGreaterThan(0);
      expect(coordinatorBring.projects.every(project => project === null)).toBe(true);
      view.again({ shown: true });
      await settle();
      expect(coordinatorBring.projects.at(-1)).toBe('auth');
      expect((await openTray()).getByRole('button', { name: 'Start coordinator and send' })).toBeEnabled();
    });

    it('names the coordinator on its primary Send once it runs, with no notice', async () => {
      coordinatorBring.read = { step: null, coordinator: null };
      sidecar({ notes: [RUNS], writer: null, coordinator: { session_id: 'coord-auth', harness: 'claude_code', agent_name: 'Coordinator', state: 'idle' } });
      await show({ summary: WRITERLESS });
      const panel = await openTray();
      expect(panel.getByRole('button', { name: 'Send to Coordinator' })).toHaveClass('primary');
      expect(panel.queryByText(NOTICE)).toBeNull();
    });
  });

  it('keeps a recipient that can take no notes off, by a click and by the arrow keys', async () => {
    sidecar({ notes: [RUNS] });
    await show();
    const panel = await openTray();
    const user = userEvent.setup();
    await user.click(panel.getByText('Recipient', { selector: 'summary' }));
    const missing = panel.getByRole('radio', { name: /^Coordinator.*No coordinator runs for this Cowork project/ });
    expect(missing).toHaveAttribute('aria-disabled', 'true');
    await user.click(missing);
    expect(missing).not.toBeChecked();
    act(() => panel.getByRole('radio', { name: /^Build/ }).focus());
    await user.keyboard('{ArrowDown}');
    expect(missing).not.toBeChecked();
    expect(panel.getByRole('radio', { name: /^Build/ })).toBeChecked();
  });

  it('holds every choice while a send goes out, and gives them back once it ends', async () => {
    sidecar({ notes: [RUNS], coordinator });
    let finish!: (outcome: TraySendOutcome) => void;
    traySend.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const view = await show();
    const panel = await openTray();
    const user = userEvent.setup();
    await user.click(panel.getByText('Recipient', { selector: 'summary' }));
    await sendFromReader(view.container);
    const choices = panel.getAllByRole('radio');
    expect(choices).toHaveLength(4);
    for (const choice of choices) expect(choice).toHaveAttribute('aria-disabled', 'true');
    await user.click(panel.getByRole('radio', { name: /^Coordinator/ }));
    await user.click(panel.getByRole('radio', { name: 'New work item from these notes' }));
    expect(panel.getByRole('radio', { name: /^Build/ })).toBeChecked();
    expect(panel.getByRole('radio', { name: 'Discuss' })).toBeChecked();
    await act(async () => finish({ kind: 'failed', failure: 'page_check_failed' }));
    for (const choice of panel.getAllByRole('radio')) expect(choice).not.toHaveAttribute('aria-disabled');
  });

  /* happy-dom does no layout, so this pins what lets the line wrap: a column
     no wider than the note, at each grid around it, and a break in a word. */
  it("wraps a long file name inside the note, with the note inside the tray's list", async () => {
    sidecar({ notes: [RUNS] });
    const file = '2026-12-16-login-flake-pg_032506cbab274eff96cc890b49e2957a.md';
    await show({ summary: { ...SUMMARY, path: 'findings/' + file } });
    const panel = await openTray();
    const line = panel.getByText(new RegExp('^' + file + ':\\d+$'));
    expect(line).toHaveClass('break-words');
    expect(line.parentElement).toHaveClass('grid', 'min-w-0', 'grid-cols-1');
    expect(line.closest('ol')).toHaveClass('grid', 'grid-cols-1');
  });

  it('opens a fresh batch on the live writer with Discuss and an empty summary', async () => {
    const state = sidecar({ notes: [RUNS], coordinator });
    traySend.mockImplementation(async () => {
      state.notes = [];
      return { kind: 'typed', sendId: 's1', agentName: 'Coordinator', state: 'typed' };
    });
    const view = await show();
    const panel = await openTray();
    fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
    fireEvent.click(panel.getByRole('radio', { name: /^Coordinator/ }));
    fireEvent.click(panel.getByRole('radio', { name: 'New work item from these notes' }));
    fireEvent.change(panel.getByRole('textbox', { name: 'Add a summary (optional)' }), { target: { value: 'First batch' } });
    await sendFromReader(view.container);
    await waitFor(() => expect(panel.queryByRole('textbox', { name: 'Add a summary (optional)' })).toBeNull());
    state.notes = [PART];
    view.again({ changed: 1 });
    await waitFor(() => expect(panel.getByRole('button', { name: 'Send to Build' })).toBeEnabled());
    expect(panel.getByRole('radio', { name: 'Discuss' })).toBeChecked();
    expect(panel.getByRole('textbox', { name: 'Add a summary (optional)' })).toHaveValue('');
  });

  it.each([['codex_engine', 200000], ['codex_tab', 1048576]] as const)(
    'admits an exact-limit %s send and refuses the next character in the picker', async (harness, limit) => {
      const state = sidecar({ notes: [RUNS], writer: { ...START_WORK, harness }, size: { length: limit, limit } });
      const view = await show();
      const panel = await openTray();
      const send = panel.getByRole('button', { name: 'Send to Build' });
      await waitFor(() => expect(send).toBeEnabled());
      state.size = { length: limit + 1, limit };
      fireEvent.change(panel.getByRole('textbox', { name: 'Add a summary (optional)' }), { target: { value: 'x' } });
      await waitFor(() => expect(panel.getByRole('status')).toHaveTextContent(/The message is/));
      expect(send).toBeDisabled();
      await sendFromReader(view.container);
      expect(traySend).not.toHaveBeenCalled();
    });
});

describe('Send', () => {
  describe('while the page has an open edit', () => {
    afterEach(() => { openEdit.left = null; });
    const stored = (body: string): StoredEdit => ({ save: 'saved', stored: { version: 4, body } });

    it('sends each note at its line in the version the save made', async () => {
      sidecar({ notes: [RUNS] });
      traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' });
      await show();
      const panel = await openTray();
      openEdit.left = stored('A new first line.\n\n' + BODY);
      fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
      await settle();
      expect(traySend.mock.calls[0][0].notes).toEqual([{ note_id: 'n1', resolved_version: 4, line: 5, number: 1 }]);
    });

    it('keeps back a note whose words the save took away', async () => {
      sidecar({ notes: [RUNS, PART] });
      traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' });
      await show();
      const panel = await openTray();
      openEdit.left = stored('Part b is done.\n');
      fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
      await settle();
      expect(traySend.mock.calls[0][0].notes).toEqual([{ note_id: 'n2', resolved_version: 4, line: 1, number: 2 }]);
    });

    it('says so and sends nothing when the save took away every note’s words', async () => {
      sidecar({ notes: [RUNS] });
      await show();
      const panel = await openTray();
      openEdit.left = stored('Part b is done.\n');
      fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
      await settle();
      expect(panel.getByRole('alert')).toHaveTextContent('These notes’ words changed on the page, so nothing was sent.');
      expect(traySend).not.toHaveBeenCalled();
    });

    it('sends a note on the page’s own file card, whatever words its link has', async () => {
      sidecar({ notes: [PART] });
      traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' });
      await show();
      const panel = await openTray();
      openEdit.left = { ...stored('New.\n\n[The raw sheet](project-file:Part) b is done.\n'), attachmentName: 'Part' };
      fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
      await settle();
      expect(traySend.mock.calls[0][0].notes).toEqual([{ note_id: 'n2', resolved_version: 4, line: 3, number: 1 }]);
    });

    it.each([
      ['clash', 'A newer version of this page clashes with your draft, so nothing was sent. Choose which text stays, then send again.'],
      ['newer', 'A newer version of this page isn’t merged into your draft yet, so nothing was sent. Check the draft, then send again.'],
      ['failed', 'The page didn’t save, so nothing was sent. Save it, then send again.'],
    ] as const)('sends nothing when the save leaves %s, says so, and sends once the page is stored', async (save, words) => {
      sidecar({ notes: [RUNS] });
      traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' });
      await show();
      const panel = await openTray();
      openEdit.left = { save, stored: null };
      fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
      await settle();
      expect(panel.getByText(words)).toBeInTheDocument();
      expect(traySend).not.toHaveBeenCalled();
      openEdit.left = stored(BODY);
      fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
      await settle();
      expect(traySend).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['clash', 'A newer version of this page clashes with your draft, so nothing was sent.'],
      ['newer', 'A newer version of this page isn’t merged into your draft yet, so nothing was sent.'],
    ] as const)('holds a Retry back with the reason on its row when the save leaves %s', async (save, words) => {
      sidecar({ sends: [sendRow('s1', 'needs_attention', 1, { reason: 'typed_not_sent' })] });
      await show();
      const panel = await openTray();
      fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
      openEdit.left = { save, stored: null };
      fireEvent.click(panel.getByRole('button', { name: 'Retry' }));
      await settle();
      expect(panel.getByRole('alert')).toHaveTextContent(words);
      expect(trayRetry).not.toHaveBeenCalled();
      expect(panel.getByRole('button', { name: 'Retry' })).toBeEnabled();
    });
  });

  it('sends each note the reader found on the head, holds back a changed one, and moves the sent notes and focus out', async () => {
    const user = userEvent.setup();
    const state = sidecar({ notes: [RUNS, CHANGED] });
    traySend.mockImplementation(async request => {
      state.notes = state.notes.filter(row => !request.notes.some(sent => sent.note_id === row.note_id));
      state.sends = [sendRow('s1', 'typed', 1, { note_count: 1 })];
      return { kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' };
    });
    await show();
    const panel = await openTray();
    await user.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(traySend).toHaveBeenCalledWith({ harness: 'claude_code', pageId: 'pg', notes: [{ note_id: 'n1', resolved_version: 3, line: 3, number: 1 }], sendAnyway: false, to: 'writer', intent: 'discuss', summary: null });
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveFocus();
    expect(panel.getByText('Typed into Build')).toBeInTheDocument();
    foldSent();
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(trayCounts().notes).toBe(1);
  });

  it('numbers each sent note as the Notes tab does, counting a note it holds back', async () => {
    sidecar({ notes: [CHANGED, RUNS, PART] });
    traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(traySend.mock.calls[0][0].notes).toEqual([
      { note_id: 'n1', resolved_version: 3, line: 3, number: 2 },
      { note_id: 'n2', resolved_version: 3, line: 5, number: 3 },
    ]);
  });

  it('sends once when Send fires twice before the tray renders again', async () => {
    sidecar({ notes: [RUNS] });
    const typing = later<TraySendOutcome>();
    traySend.mockReturnValue(typing.promise);
    await show();
    const panel = await openTray();
    const send = panel.getByRole('button', { name: /^Send/ });
    act(() => {
      send.click();
      send.click();
    });
    await act(async () => { typing.settle({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' }); });
    await settle();
    expect(traySend).toHaveBeenCalledTimes(1);
  });

  it('sends with Cmd+Enter from the reader, and leaves focus in the reader', async () => {
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'next_step' });
    const view = await show();
    await openTray();
    readerPane(view.container).focus();
    fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
    await settle();
    expect(traySend).toHaveBeenCalledTimes(1);
    expect(readerPane(view.container)).toHaveFocus();
  });

  it.each([
    ['closed', false],
    ['on the Sent tab', true],
  ])('opens the tray on Notes with the reason when Cmd+Enter from the reader comes back, the tray %s', async (_, onSent) => {
    /* Sent shows once the page has a send, so the tray on Sent needs an earlier one. */
    sidecar({ notes: [RUNS], sends: onSent ? [sendRow('s0', 'typed', 5)] : [] });
    traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'needs_you', staleNoteIds: [] });
    const view = await show();
    if (onSent) fireEvent.click((await openTray()).getByRole('button', { name: /^Sent/ }));
    else {
      fireEvent.click(panelToggle());
      expect(screen.queryByRole('group', { name: 'Comments and notes' })).toBeNull();
    }
    readerPane(view.container).focus();
    fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
    await settle();
    expect(panelToggle()).toHaveAttribute('aria-expanded', 'true');
    expectNotes(1);
    expect(tray().getByText(NEEDS_YOU)).toBeInTheDocument();
  });

  it('opens the tray on Notes when Cmd+Enter from the reader fails', async () => {
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'failed', failure: 'unavailable' });
    const view = await show();
    readerPane(view.container).focus();
    fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
    await settle();
    expect(tray().getByText(FAILED)).toBeInTheDocument();
  });

  it('opens the tray on Sent when Cmd+Enter from the reader types the notes, and leaves focus in the reader', async () => {
    const state = sidecar({ notes: [RUNS] });
    traySend.mockImplementation(async () => {
      state.notes = [];
      state.sends = [sendRow('s1', 'typed', 0, { note_count: 1 })];
      return { kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' };
    });
    const view = await show();
    readerPane(view.container).focus();
    fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
    await settle();
    expect(tray().getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(tray().getByText('Typed into Build')).toBeInTheDocument();
    expect(readerPane(view.container)).toHaveFocus();
  });

  /* A Remove of a note the send carries would fail the send, or fail with
     the note on its way to the writer. A note the send held back stays
     removable. */
  it('turns Remove off for the notes a send carries while it goes out, and keeps it on for a note it held back', async () => {
    sidecar({ notes: [RUNS, CHANGED] });
    const typing = later<TraySendOutcome>();
    traySend.mockReturnValue(typing.promise);
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('button', { name: 'Remove note 1' })).toBeDisabled();
    expect(panel.getByRole('button', { name: 'Remove note 2' })).toBeEnabled();
    await act(async () => { typing.settle({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'needs_you', staleNoteIds: [] }); });
    await settle();
    expect(panel.getByRole('button', { name: 'Remove note 1' })).toBeEnabled();
  });

  it.each([
    ['a Mac', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/537.36', '⌘↵'],
    ['Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Ctrl+↵'],
  ])('names the writer on Send, and shows Send’s key as %s names it in its tooltip', async (_, agent, key) => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(agent);
    try {
      sidecar({ notes: [RUNS] });
      await show();
      const panel = await openTray();
      const send = panel.getByRole('button', { name: /^Send/ });
      expect(send.textContent).toBe('Send to Build');
      expect(send).toHaveAttribute('title', key);
    } finally {
      userAgent.mockRestore();
    }
  });

  /* needs_you and no_input_state also come from desktop main, when the
     agent list's fresh read finds the writer waiting on the user, or busy
     while the sidecar answered it idle. */
  const reasons: [TrayReason, string][] = [
    ['needs_you', NEEDS_YOU],
    ['unsent_text', 'Build may have your unsent text or an open menu'],
    ['input_not_clear', NOT_CLEAR],
    ['not_delivered', LOST],
    ['stopped', 'Not sent: Build is paused or stopped'],
    ['no_input_state', NO_INPUT_STATE],
    ['tab_gone', TAB_GONE],
    ['writer_paused', PAUSED],
    ['open_sends_limit', OPEN_SENDS_LIMIT],
    ['no_writer', 'Not sent: no agent wrote this page'],
    ['harness_not_supported', 'Not sent: tray sends to Build’s harness arrive in a later build'],
  ];

  it.each(reasons)('keeps the notes and says why when the send comes back %s', async (reason, words) => {
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'returned', sendId: null, agentName: reason === 'no_writer' ? null : 'build-1', reason, draftSessionId: reason === 'unsent_text' ? 'build-1' : undefined, staleNoteIds: [] });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByText(words)).toBeInTheDocument();
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Send anyway' }) !== null).toBe(reason === 'unsent_text');
  });

  it('holds the notes with writer_paused for a writer factory-m0 paused, reads the folder at Send, and never types', async () => {
    worktreeAuthority.mockResolvedValue(FROZEN);
    sidecar({ notes: [RUNS], sends: [sendRow('s0', 'typed', 5)] });
    const view = await show();
    const panel = await openTray();
    fireEvent.click(panel.getByText('Recipient', { selector: 'summary' }));
    expect(panel.getByRole('radio', { name: /Build takes no input until/ })).toBeChecked();
    fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
    readerPane(view.container).focus();
    fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
    await settle();
    expect(traySend).not.toHaveBeenCalled();
    expect(panel.getByRole('status').textContent).toBe(PAUSED);
    expectNotes(1);
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
    /* The menu's read, the read at Send, and the menu's read again. */
    expect(worktreeAuthority).toHaveBeenCalledTimes(3);
  });

  it('holds once when Send fires twice for a paused writer', async () => {
    worktreeAuthority.mockResolvedValue(FROZEN);
    sidecar({ notes: [RUNS] });
    await show();
    const panel = await openTray();
    const send = panel.getByRole('button', { name: /^Send/ });
    act(() => {
      send.click();
      send.click();
    });
    await settle();
    expect(worktreeAuthority).toHaveBeenCalledTimes(3);
    expect(traySend).not.toHaveBeenCalled();
  });

  it('resumes a stopped writer when its branch’s folder becomes available at Send', async () => {
    worktreeAuthority.mockResolvedValue(FROZEN);
    sidecar({ notes: [RUNS] });
    requestResume.mockResolvedValue(false);
    await show({ inbox: snapshot('stopped') });
    const panel = await openTray();
    worktreeAuthority.mockResolvedValue(HOLDS);
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(requestResume).toHaveBeenCalledOnce();
    expect(traySend).not.toHaveBeenCalled();
  });

  it('sends to a writer the user resumed after the tray read its folder', async () => {
    worktreeAuthority.mockResolvedValue(FROZEN);
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' });
    await show();
    const panel = await openTray();
    worktreeAuthority.mockResolvedValue(HOLDS);
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(traySend).toHaveBeenCalledTimes(1);
    expect(panel.queryByRole('status')).toBeNull();
  });

  it.each([
    ['can’t reach Cowork', () => worktreeAuthority.mockResolvedValue(WORKTREE_UNREACHABLE)],
    ['throws', () => worktreeAuthority.mockRejectedValue(new Error('bridge gone'))],
  ] as const)('leaves the send to desktop main when the read at Send %s', async (_, atSend) => {
    worktreeAuthority.mockResolvedValue(FROZEN);
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'writer_paused', staleNoteIds: [] });
    await show();
    const panel = await openTray();
    atSend();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(traySend).toHaveBeenCalledTimes(1);
    expect(panel.getByRole('status').textContent).toBe(PAUSED);
  });

  it('sends with Cmd+Enter while the tray is closed without a folder read, and shows desktop main’s writer_paused', async () => {
    worktreeAuthority.mockResolvedValue(FROZEN);
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'writer_paused', staleNoteIds: [] });
    const view = await show();
    fireEvent.click(panelToggle());
    readerPane(view.container).focus();
    fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
    await settle();
    expect(traySend).toHaveBeenCalledTimes(1);
    /* The send's outcome opens the tray where it says why. */
    expect(panelToggle()).toHaveAttribute('aria-expanded', 'true');
    expect(tray().getByRole('status').textContent).toBe(PAUSED);
  });

  it.each([
    ['the menu words for a dialog', { detail: 'screen', screen: 'dialog' }, 'Not sent: Cowork saw a menu or dialog in Build’s '
      + 'tab. Close it, press Ctrl+U until the input is empty, then send your notes again. If none shows, Cowork can’t read '
      + 'this tab yet.'],
    ['the mode words for shell mode', { detail: 'screen', screen: 'mode' }, 'Not sent: Build’s input is in shell mode. '
      + 'Press Ctrl+U at least once and until the input is empty, then Backspace once. In vim, press G then A first, and send '
      + 'a message last. Then send your notes again.'],
    ['the insert words for a vim footer with no -- INSERT --', { detail: 'screen', screen: 'insert_unseen' }, 'Not sent: no vim '
      + '-- INSERT -- shows under Build’s input. Press G then A, Ctrl+U at least once until it’s empty, and send a message. '
      + 'Then send your notes again. If it never shows, Cowork can’t type there.'],
    ['the interrupt words for an Enter that would stop the turn', { detail: 'screen', screen: 'interrupting_enter' }, 'Not sent: '
      + 'Build is working, and Enter in its tab would stop its turn. If Cowork’s words show at the end of its input, delete '
      + 'them and keep your draft. Send your notes again when Build is idle.'],
    ['the restart words for a tab with no screen copy', { detail: 'screen', screen: 'no_mirror' }, 'Not sent: Cowork can’t read '
      + 'Build’s tab, so it can’t check the input. Restart Build, then send your notes again. If that doesn’t help, '
      + 'restart Cowork.'],
    ['the restart words for a dropped screen copy', { detail: 'screen', screen: 'mirror_dropped' }, 'Not sent: Cowork lost its '
      + 'copy of Build’s screen, so it can’t check the input. Restart Build, then send your notes again.'],
    ['the restart words for a gone tab process', { detail: 'screen', screen: 'host_gone' }, 'Not sent: the process behind '
      + 'Build’s tab stopped. Restart Build, then send your notes again.'],
    ['the input box words for a screen it can’t read', { detail: 'screen', screen: 'unrecognized' }, 'Not sent: Cowork can’t '
      + 'find the input box in Build’s tab. Answer or close what shows in its place, then send your notes again. If the '
      + 'input box shows, Cowork can’t read this tab yet.'],
    ['the words for a screen that gave no answer in time', { detail: 'screen', screen: 'unread' }, 'Not sent: Cowork couldn’t '
      + 'read Build’s tab in time. Send your notes again in a moment.'],
    ['the hooks words for Claude Code’s UserPromptSubmit row', { detail: 'screen', screen: 'prompt_hooks' }, PROMPT_HOOKS],
    ['input_not_clear’s words for an input that holds text', { detail: 'screen' }, NOT_CLEAR],
    ['input_not_clear’s words for the esc hint, over an input that holds text', { detail: 'screen', screen: 'esc_hint' }, NOT_CLEAR],
  ] as const)('shows %s when the screen check held the send', async (_, held, words) => {
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'input_not_clear', staleNoteIds: [], ...held });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('status').textContent).toBe(words);
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
  });

  it('keeps the reason’s own words when a screen blocker comes with another reason', async () => {
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({
      kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'unsent_text', draftSessionId: 'build-1', staleNoteIds: [], detail: 'screen', screen: 'menu',
    });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('status')).toHaveTextContent('Build may have your unsent text or an open menu');
    expect(panel.getByRole('button', { name: 'Send anyway' })).toBeInTheDocument();
  });

  const STOPPED_CLEARED = 'Not sent: Build was stopped while Cowork typed, and none of Cowork’s words stayed in its input. '
    + 'Send Build a message in its tab, in vim after G, A and one Ctrl+U, then send your notes again.';
  const STOPPED_LEFTOVER = 'Not sent: Build was stopped while Cowork typed, and some of Cowork’s words may be in its input. '
    + 'There, press Ctrl+U at least once until it’s empty, and send a message, in vim after G then A. Then send your notes again.';
  const SHELL_MODE = 'Not sent: Build’s input is in shell mode. Press Ctrl+U at least once and until the input is empty, then '
    + 'Backspace once. In vim, press G then A first, and send a message last. Then send your notes again.';

  /* A send whose typing stopped part way: the stop words when Cowork's own
     Stop cut it short, and else words that empty the input whenever
     Cowork's words may be left in it. A gone tab leaves nothing to empty. */
  it.each([
    ['the stop words with nothing left, for a stop Cowork cleared', { reason: 'not_delivered', detail: 'stopped' }, STOPPED_CLEARED],
    ['the stop words with words left, for a stop that left them', { reason: 'input_not_clear', detail: 'stopped', leftover: true },
      STOPPED_LEFTOVER],
    ['the stop words, whatever reason the sidecar gives', { reason: 'taken_back', detail: 'stopped' }, STOPPED_CLEARED],
    ['the gone tab’s words for a stop whose tab is gone', { reason: 'tab_gone', detail: 'stopped' }, TAB_GONE],
    ['the gone tab’s words for words left in a tab that is gone', { reason: 'tab_gone', leftover: true }, TAB_GONE],
    ['input_not_clear’s words for words left when the user’s key stopped the typing', { reason: 'input_not_clear', leftover: true },
      NOT_CLEAR],
    ['input_not_clear’s words for words left under another reason', { reason: 'not_delivered', leftover: true }, NOT_CLEAR],
    ['input_not_clear’s words for words left with Send anyway’s reason', { reason: 'unsent_text', leftover: true }, NOT_CLEAR],
    ['the other words’ steps for a typing the input stopped matching, as when a hook put a prompt back', {
      reason: 'input_not_clear', detail: 'screen', leftover: true,
    }, OTHER_WORDS],
    ['input_not_clear’s words for words left when a screen blocker that doesn’t empty the input stopped the typing', {
      reason: 'input_not_clear', detail: 'screen', screen: 'menu', leftover: true,
    }, NOT_CLEAR],
    ['the stop words, not the other words, for a stop Cowork’s Stop cut short', {
      reason: 'input_not_clear', detail: 'stopped', leftover: true,
    }, STOPPED_LEFTOVER],
    ['the mode words for words left in shell mode', {
      reason: 'input_not_clear', detail: 'screen', screen: 'mode', leftover: true,
    }, SHELL_MODE],
  ] as const)('shows %s, with no Send anyway', async (_, returned, words) => {
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', staleNoteIds: [], ...returned });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('status').textContent).toBe(words);
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
  });

  it.each(SCREEN_HOLDS)('keeps the words for %s only if they empty the input when Cowork’s words may be left', async (blocker, kind) => {
    const catalog = await factoryCatalog('en');
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({
      kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'input_not_clear', staleNoteIds: [], detail: 'screen',
      screen: blocker, leftover: true,
    });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    const clears = kind !== null && CLEARS_LEFTOVER.includes(blocker);
    const words = clears ? catalog.tray.screen[kind].replaceAll('{agent}', 'Build') : NOT_CLEAR;
    expect(panel.getByRole('status').textContent).toBe(words);
  });

  /* The sidecar holds every send to a writer it watches below full. After
     its restart, the words name the step that brings the writer's next hook
     by what its Agents row shows, and never one that types into an ask or
     starts a turn the user didn't mean. */
  const RESTARTED = 'Not sent: Cowork restarted while Build ran and can’t tell yet if it takes input. Once Build is idle '
    + 'in its tab with no dialog, send it a message there, then send your notes again.';
  const RESTARTED_ASK = 'Not sent: Cowork restarted while Build ran, and Build needs you. Answer its ask, then send '
    + 'your notes again.';
  const RESTARTED_WORKING = 'Not sent: Cowork restarted while Build ran, and Build is working. Send your notes again once '
    + 'its turn ends.';
  const restarted = (state: string | null) => snapshot(state, 'agent_list', 'claude_code', 'sidecar_restarted');
  const UNTRUSTED = 'Not sent: Cowork can’t tell when Build can take input: its folder isn’t trusted. Restart Build '
    + 'once that’s fixed, then send your notes again.';
  it.each([
    ['a message once it’s idle, for a restarted writer whose row reads idle', restarted('idle'), RESTARTED],
    ['an answer, for a restarted writer whose row waits for one', restarted('needs_you'), RESTARTED_ASK],
    ['an answer, for a restarted writer whose row waits on trust', restarted('waiting_on_trust'), RESTARTED_ASK],
    ['an answer, for a restarted writer whose row waits on approval', restarted('waiting_on_approval'), RESTARTED_ASK],
    ['the turn’s end, for a restarted writer whose row reads working', restarted('working'), RESTARTED_WORKING],
    ['an answer, for a restarted writer whose row reads working with an open ask',
      snapshot('working', 'agent_list', 'claude_code', 'sidecar_restarted', 'build', ['question']), RESTARTED_ASK],
    ['an answer, for a restarted writer whose row reads idle with an open ask',
      snapshot('idle', 'agent_list', 'claude_code', 'sidecar_restarted', 'build', ['plan_review']), RESTARTED_ASK],
    ['the turn’s end, for a restarted writer whose open card blocks nothing',
      snapshot('working', 'agent_list', 'claude_code', 'sidecar_restarted', 'build', ['rule_proposal']), RESTARTED_WORKING],
    ['the reason’s words for a restarted writer whose row reads starting', restarted('starting'), NO_INPUT_STATE],
    ['the reason’s words for a restarted writer at its usage limit', restarted('limit_reached'), NO_INPUT_STATE],
    ['the reason’s words for a restarted writer whose row reads stopped', restarted('stopped'), NO_INPUT_STATE],
    ['the reason’s words for a restarted writer whose row reads interrupted', restarted('interrupted'), NO_INPUT_STATE],
    ['the cause and a restart for any other cause', snapshot('working', 'agent_list', 'claude_code', 'trust_declined'), UNTRUSTED],
    ['the reason’s words below full with no named cause', snapshot('starting', 'none'), NO_INPUT_STATE],
    ['the reason’s words at full watch', snapshot('limit_reached', 'full'), NO_INPUT_STATE],
    /* The answer names the writer by its handle alone, and the snapshot
       lists no session whose title the tray could give it. */
    ['the reason’s words, with its handle, for a writer the snapshot doesn’t list', snapshot(null),
      NO_INPUT_STATE.replace('Build', 'build-1')],
  ] as const)('shows %s when a send comes back no_input_state', async (_, inbox, words) => {
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'no_input_state', staleNoteIds: [] });
    await show({ inbox });
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('status').textContent).toBe(words);
  });

  it.each(WATCH_CAUSES.filter(cause => cause !== 'sidecar_restarted'))(
    'names the Agents row’s words for %s when a send comes back no_input_state', async cause => {
      const causeWords = (await agentsCatalog('en')).watch.causes[cause];
      sidecar({ notes: [RUNS] });
      traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'no_input_state', staleNoteIds: [] });
      await show({ inbox: snapshot('idle', 'agent_list', 'claude_code', cause) });
      const panel = await openTray();
      fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
      await settle();
      expect(panel.getByRole('status').textContent).toBe(`Not sent: Cowork can’t tell when Build can take input: ${causeWords}. `
        + 'Restart Build once that’s fixed, then send your notes again.');
    });

  it('names the watch cause for a no_input_state return the notes list gives, and only for that reason', async () => {
    const inbox = snapshot('idle', 'agent_list', 'claude_code', 'sidecar_restarted');
    sidecar({
      notes: [RUNS],
      returned: { send_id: 's0', agent_name: 'build-1', reason: 'no_input_state', returned_at: '2026-12-05T22:00:00Z', note_count: 1 },
    });
    const view = await show({ inbox });
    const panel = await openTray();
    expect(panel.getByRole('status').textContent).toBe(RESTARTED);
    traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'needs_you', staleNoteIds: [] });
    readerPane(view.container).focus();
    fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
    await settle();
    expect(panel.getByRole('status').textContent).toBe(NEEDS_YOU);
  });

  it('sends again with sendAnyway after unsent text in the writer’s tab', async () => {
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValueOnce({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'unsent_text', draftSessionId: 'build-1', staleNoteIds: [] })
      .mockResolvedValueOnce({ kind: 'typed', sendId: 's2', agentName: 'build-1', state: 'typed' });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    fireEvent.click(panel.getByRole('button', { name: 'Send anyway' }));
    await settle();
    expect(traySend.mock.calls[1][0]).toMatchObject({ sendAnyway: true, confirmedSessionId: 'build-1' });
  });

  it('re-places a stale Codex preview on the new head before enabling Send', async () => {
    const versions: number[] = [];
    sidecar({ notes: [RUNS], writer: { ...START_WORK, harness: 'codex_tab' }, pages: { pg: detail(SUMMARY, 4) },
      preview: body => {
        const version = body.notes[0].resolved_version;
        versions.push(version);
        return version === 3 ? new Response(JSON.stringify({ notes: ['n1'] }), { status: 422, headers: { 'X-Cowork-Reason': 'stale_passage' } })
          : json({ length: 200, limit: 1048576 });
      } });
    await show({ opened: detail(SUMMARY, 3) });
    const panel = await openTray();
    await waitFor(() => expect(versions).toContain(4));
    expect(versions[0]).toBe(3);
    await waitFor(() => expect(panel.getByRole('button', { name: 'Send to Build' })).toBeEnabled());
  });

  it('reads the notes and the page again after stale_passage, and marks the stale notes until a newer version places them', async () => {
    const state = sidecar({ notes: [RUNS, PART] });
    traySend.mockResolvedValue({ kind: 'returned', sendId: null, agentName: null, reason: 'stale_passage', staleNoteIds: ['n1'] });
    await show();
    const panel = await openTray();
    const before = { ...state.reads };
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByText('Not sent: the page changed since you noted some passages. Check the marked notes, then send again.'))
      .toBeInTheDocument();
    expect(state.reads.notes).toBeGreaterThan(before.notes);
    expect(state.reads.page).toBeGreaterThan(before.page);
    const rows = panel.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('The page changed after you sent. Check this passage, then send again.');
    expect(rows[1]).not.toHaveTextContent('The page changed after you sent.');
    traySend.mockClear();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(traySend.mock.calls[0][0].notes.map(sent => sent.note_id)).toEqual(['n2']);
  });

  it('says Cowork couldn’t send, and reads the notes and sends again, when desktop main fails', async () => {
    const state = sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'failed', failure: 'unavailable' });
    await show();
    const panel = await openTray();
    const before = { ...state.reads };
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByText(FAILED)).toBeInTheDocument();
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(state.reads.notes).toBe(before.notes + 1);
    expect(state.reads.sends).toBe(before.sends + 1);
  });

  it('says Cowork couldn’t check the page’s file when the sidecar refuses the send with page_check_failed', async () => {
    sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'failed', failure: 'page_check_failed' });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('status')).toHaveTextContent(/^Not sent: Cowork couldn’t check this page’s file for an outside edit\.$/);
    expect(panel.queryByText(FAILED)).toBeNull();
    expect(panel.queryByRole('button', { name: /^(Retry|Send anyway)$/ })).toBeNull();
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
  });

  it('takes the last answer and its Send anyway away while the next send goes out, and leaves none once it is typed', async () => {
    const state = sidecar({ notes: [RUNS] });
    const typing = later<TraySendOutcome>();
    traySend.mockResolvedValueOnce({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'unsent_text', draftSessionId: 'build-1', staleNoteIds: [] })
      .mockReturnValueOnce(typing.promise);
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    const unsent = 'Build may have your unsent text or an open menu';
    expect(panel.getByText(unsent)).toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: 'Send anyway' }));
    await settle();
    expect(panel.getByRole('button', { name: 'Sending…' })).toBeDisabled();
    expect(panel.queryByText(unsent)).toBeNull();
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
    await act(async () => {
      state.notes = [];
      state.sends = [sendRow('s2', 'typed', 0, { note_count: 1 })];
      typing.settle({ kind: 'typed', sendId: 's2', agentName: 'build-1', state: 'typed' });
    });
    await settle();
    foldSent();
    expect(panel.queryByText(unsent)).toBeNull();
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
  });

  it('keeps the notes list’s older reason hidden after a typed send whose notes read fails', async () => {
    const state = sidecar({
      notes: [RUNS, CHANGED],
      returned: { send_id: 's0', agent_name: 'build-1', reason: 'stopped', returned_at: '2026-12-05T22:00:00Z', note_count: 1 },
    });
    traySend.mockImplementation(async () => {
      state.notes = [CHANGED];
      state.sends = [sendRow('s1', 'typed', 0, { note_count: 1 })];
      state.notesStatus = 503;
      return { kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' };
    });
    await show();
    const panel = await openTray();
    expect(panel.getByText('Not sent: Build is paused or stopped')).toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(state.reads.notes).toBeGreaterThan(1);
    foldSent();
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(panel.queryByText('Not sent: Build is paused or stopped')).toBeNull();
  });

  const UNSENT = 'Build may have your unsent text or an open menu';

  it('drops its answer and Send anyway once the sidecar reads the returned send and takes its note out of the tray', async () => {
    const state = sidecar({ notes: [RUNS] });
    traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'unsent_text', draftSessionId: 'build-1', staleNoteIds: [] });
    const view = await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByText(UNSENT)).toBeInTheDocument();
    /* The user submits what the send left in the writer's input. */
    state.notes = [];
    state.sends = [sendRow('s1', 'read', 0, { note_count: 1, read_at: new Date().toISOString() })];
    view.again({ changed: 1 });
    await settle();
    expect(trayCounts()).toEqual({ notes: 0, sent: 1 });
    expect(panel.queryByText(UNSENT)).toBeNull();
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
  });

  it.each(['read', 'answered', 'resolved', 'typed', 'next_step'] as const)(
    'drops its answer once the sends list shows the returned send %s, even when the notes read after it fails', async moved => {
      const state = sidecar({ notes: [RUNS] });
      traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'unsent_text', draftSessionId: 'build-1', staleNoteIds: [] });
      const view = await show();
      const panel = await openTray();
      fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
      await settle();
      expect(panel.getByText(UNSENT)).toBeInTheDocument();
      state.notes = [];
      state.notesStatus = 503;
      state.sends = [sendRow('s1', moved, 0, { note_count: 1, read_at: new Date().toISOString() })];
      view.again({ changed: 1 });
      await settle();
      /* The failed read keeps the list it had. */
      expect(panel.getByText('1 note on this page')).toBeInTheDocument();
      expect(panel.queryByText(UNSENT)).toBeNull();
      expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
    });

  it('keeps its answer when a sends list read during the send still shows the send sending', async () => {
    const state = sidecar({ notes: [RUNS] });
    const typing = later<TraySendOutcome>();
    traySend.mockReturnValue(typing.promise);
    const view = await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    /* The sidecar made s1 and took the note, and its tray_send.changed reads both lists. */
    state.notes = [];
    state.sends = [sendRow('s1', 'sending', 0, { note_count: 1 })];
    view.again({ changed: 1 });
    await settle();
    /* The send comes back, and the sends read after it is slow. */
    state.notes = [RUNS];
    state.sends = [];
    state.sendsWait = new Promise<void>(() => {});
    await act(async () => {
      typing.settle({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'unsent_text', draftSessionId: 'build-1', staleNoteIds: [] });
    });
    await settle();
    expect(panel.getByText(UNSENT)).toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'Send anyway' })).toBeEnabled();
  });

  it('keeps its answer while one of the send’s notes is in the tray, and drops it once the last one is removed', async () => {
    sidecar({ notes: [RUNS, PART] });
    traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'unsent_text', draftSessionId: 'build-1', staleNoteIds: [] });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    fireEvent.click(panel.getByRole('button', { name: 'Remove note 1' }));
    await settle();
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(panel.getByText(UNSENT)).toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: 'Remove note 1' }));
    await settle();
    expect(panel.getByText('No notes yet.')).toBeInTheDocument();
    expect(panel.queryByText(UNSENT)).toBeNull();
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
  });

  it('drops its answer once the send’s notes left the tray, though the tray holds a note the send held back', async () => {
    sidecar({ notes: [RUNS, CHANGED] });
    traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'unsent_text', draftSessionId: 'build-1', staleNoteIds: [] });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(traySend.mock.calls[0][0].notes.map(sent => sent.note_id)).toEqual(['n1']);
    expect(panel.getByText(UNSENT)).toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: 'Remove note 1' }));
    await settle();
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(panel.queryByText(UNSENT)).toBeNull();
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
  });

  it('keeps the failed words while a sending send may hold the notes, and drops them once that send moves on', async () => {
    const state = sidecar({ notes: [RUNS] });
    traySend.mockImplementation(async () => {
      /* The sidecar took the note into s1, and desktop main lost track of the send. */
      state.notes = [];
      state.sends = [sendRow('s1', 'sending', 0, { note_count: 1 })];
      state.carried = { s1: [RUNS] };
      return { kind: 'failed', failure: 'unavailable' };
    });
    const view = await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByText('No notes yet.')).toBeInTheDocument();
    expect(panel.getByText(FAILED)).toBeInTheDocument();
    /* The writer read the message after all. */
    state.sends = [sendRow('s1', 'read', 0, { note_count: 1, read_at: new Date().toISOString() })];
    view.again({ changed: 1 });
    await settle();
    expect(panel.queryByText(FAILED)).toBeNull();
  });

  it('keeps the failed words while the page’s sends haven’t loaded and the notes are out of the tray', async () => {
    const state = sidecar({ notes: [RUNS], sendsStatus: 503 });
    traySend.mockImplementation(async () => {
      state.notes = [];
      return { kind: 'failed', failure: 'unavailable' };
    });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByText('No notes yet.')).toBeInTheDocument();
    expect(panel.getByText(FAILED)).toBeInTheDocument();
  });

  it('keeps a send in flight to its own page, and shows its late answer when the user comes back', async () => {
    const other: PageSummary = { ...SUMMARY, page_id: 'pg2', title: 'Second page', path: 'findings/second.md' };
    sidecar({ pages: { pg: detail(), pg2: detail(other) }, notes: [RUNS, note('m1', anchor('Part b', 5, { page_id: 'pg2' }))] });
    const typing = later<TraySendOutcome>();
    traySend.mockReturnValueOnce(typing.promise)
      .mockResolvedValueOnce({ kind: 'typed', sendId: 's2', agentName: 'build-1', state: 'typed' });
    const view = await show();
    fireEvent.click((await openTray()).getByRole('button', { name: /^Send/ }));
    await settle();
    expect(tray().getByRole('button', { name: 'Sending…' })).toBeDisabled();
    view.again({ summary: other });
    await settle();
    expect(tray().getByText('second.md:5')).toBeInTheDocument();
    fireEvent.click(tray().getByRole('button', { name: /^Send/ }));
    await settle();
    expect(traySend.mock.calls.map(([request]) => request.pageId)).toEqual(['pg', 'pg2']);
    await act(async () => {
      typing.settle({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'unsent_text', draftSessionId: 'build-1', staleNoteIds: [] });
    });
    await settle();
    expect(tray().queryByText('Build may have your unsent text or an open menu')).toBeNull();
    view.again({ summary: SUMMARY });
    await settle();
    expect(tray().getByText('Build may have your unsent text or an open menu')).toBeInTheDocument();
    expect(tray().getByRole('button', { name: 'Send anyway' })).toBeEnabled();
  });

  it('shows why the page’s last send came back after a reload, with no live answer and no Send anyway', async () => {
    sidecar({
      notes: [RUNS],
      returned: { send_id: 's1', agent_name: 'build-1', reason: 'unsent_text', returned_at: '2026-12-05T22:00:00Z', note_count: 1 },
    });
    await show();
    const panel = await openTray();
    expect(panel.getByText('Build may have your unsent text or an open menu')).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
  });

  it('puts a live answer in place of the reason the notes list gives', async () => {
    const state = sidecar({
      notes: [RUNS],
      returned: { send_id: 's0', agent_name: 'build-1', reason: 'stopped', returned_at: '2026-12-05T22:00:00Z', note_count: 1 },
    });
    traySend.mockImplementation(async () => {
      state.returned = { send_id: 's1', agent_name: 'build-1', reason: 'needs_you', returned_at: new Date().toISOString(), note_count: 1 };
      return { kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'input_not_clear', staleNoteIds: [] };
    });
    await show();
    const panel = await openTray();
    expect(panel.getByText('Not sent: Build is paused or stopped')).toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.queryByText('Not sent: Build is paused or stopped')).toBeNull();
    expect(panel.getByText(/^Not sent: in Build’s tab, close any menu/)).toBeInTheDocument();
  });

  it('shows the reason the notes list gives when a typed send comes back later', async () => {
    const state = sidecar({ notes: [RUNS] });
    traySend.mockImplementation(async () => {
      /* Enter went in, but the delivery post failed, so the sidecar keeps the send `sending`. */
      state.notes = [];
      state.sends = [sendRow('s1', 'sending', 0, { note_count: 1 })];
      return { kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' };
    });
    const view = await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByText('Sending…')).toBeInTheDocument();
    /* The sidecar's sweep returns the send, and its tray_send.changed reaches the page. */
    state.notes = [RUNS];
    state.sends = [sendRow('s1', 'returned', 0, { note_count: 1, reason: 'not_delivered' })];
    state.returned = { send_id: 's1', agent_name: 'build-1', reason: 'not_delivered', returned_at: new Date().toISOString(), note_count: 1 };
    view.again({ changed: 1 });
    await settle();
    foldSent();
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(panel.getByText(LOST)).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
  });

  it('puts a newer return the notes list names in place of this window’s answer', async () => {
    const state = sidecar({ notes: [RUNS] });
    traySend.mockImplementation(async () => {
      state.returned = { send_id: 's1', agent_name: 'build-1', reason: 'unsent_text', returned_at: new Date().toISOString(), note_count: 1 };
      return { kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'unsent_text', draftSessionId: 'build-1', staleNoteIds: [] };
    });
    const view = await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByText('Build may have your unsent text or an open menu')).toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'Send anyway' })).toBeEnabled();
    /* Another pane's send from the page came back since. */
    state.returned = { send_id: 's2', agent_name: 'build-1', reason: 'stopped', returned_at: new Date().toISOString(), note_count: 1 };
    view.again({ changed: 1 });
    await settle();
    expect(panel.getByText('Not sent: Build is paused or stopped')).toBeInTheDocument();
    expect(panel.queryByText('Build may have your unsent text or an open menu')).toBeNull();
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
  });

  it.each([
    ['desktop main fails', { kind: 'failed', failure: 'unavailable' }, FAILED],
    ['the sidecar refuses a stale passage', { kind: 'returned', sendId: null, agentName: null, reason: 'stale_passage', staleNoteIds: ['n1'] },
      'Not sent: the page changed since you noted some passages. Check the marked notes, then send again.'],
  ] as [string, TraySendOutcome, string][])('keeps this window’s answer over an older return the notes list still names when %s',
    async (_, outcome, words) => {
      sidecar({
        notes: [RUNS],
        returned: { send_id: 's0', agent_name: 'build-1', reason: 'stopped', returned_at: '2026-12-05T22:00:00Z', note_count: 1 },
      });
      traySend.mockResolvedValue(outcome);
      await show();
      const panel = await openTray();
      expect(panel.getByText('Not sent: Build is paused or stopped')).toBeInTheDocument();
      fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
      await settle();
      expect(panel.getByText(words)).toBeInTheDocument();
      expect(panel.queryByText('Not sent: Build is paused or stopped')).toBeNull();
    });

  it('hides the notes list’s reason while a send from the page is in flight', async () => {
    sidecar({
      notes: [RUNS],
      returned: { send_id: 's0', agent_name: 'build-1', reason: 'stopped', returned_at: '2026-12-05T22:00:00Z', note_count: 1 },
    });
    const typing = later<TraySendOutcome>();
    traySend.mockReturnValue(typing.promise);
    await show();
    const panel = await openTray();
    expect(panel.getByText('Not sent: Build is paused or stopped')).toBeInTheDocument();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('button', { name: 'Sending…' })).toBeDisabled();
    expect(panel.queryByText('Not sent: Build is paused or stopped')).toBeNull();
    await act(async () => { typing.settle({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' }); });
    await settle();
  });

  it('hides the notes list’s reason once the tray holds no notes', async () => {
    sidecar({ returned: { send_id: 's1', agent_name: 'build-1', reason: 'not_delivered', returned_at: '2026-12-05T22:00:00Z', note_count: 1 } });
    await show();
    const panel = await openTray();
    expect(panel.getByText('No notes yet.')).toBeInTheDocument();
    expect(panel.queryByText(LOST)).toBeNull();
  });

  it('keeps the stale marks of an earlier answer while the next send goes out', async () => {
    const state = sidecar({ notes: [RUNS, PART] });
    traySend.mockResolvedValueOnce({ kind: 'returned', sendId: null, agentName: null, reason: 'stale_passage', staleNoteIds: ['n1'] })
      .mockImplementationOnce(async request => {
        state.notes = state.notes.filter(row => !request.notes.some(sent => sent.note_id === row.note_id));
        return { kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' };
      });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(traySend.mock.calls[1][0].notes.map(sent => sent.note_id)).toEqual(['n2']);
    foldSent();
    expect(panel.getAllByRole('listitem')[0]).toHaveTextContent('The page changed after you sent. Check this passage, then send again.');
  });

  it('marks the notes of two stale answers on the same version', async () => {
    sidecar({ notes: [RUNS, PART] });
    traySend.mockResolvedValueOnce({ kind: 'returned', sendId: null, agentName: null, reason: 'stale_passage', staleNoteIds: ['n1'] })
      .mockResolvedValueOnce({ kind: 'returned', sendId: null, agentName: null, reason: 'stale_passage', staleNoteIds: ['n2'] });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(traySend.mock.calls[1][0].notes.map(sent => sent.note_id)).toEqual(['n2']);
    const rows = panel.getAllByRole('listitem');
    expect(rows.map(row => row.textContent?.includes('The page changed after you sent.'))).toEqual([true, true]);
    expect(panel.getByRole('button', { name: /^Send/ })).toBeDisabled();
  });
});

interface FactoryCatalog {
  tray: {
    reasons: Record<string, string>; screen: Record<ScreenWords, string>; sendAnyway: string;
    sent: { notDelivered: string; takeBack: string; resolve: string };
    watch: Record<WatchWords, string>; stopped: Record<StoppedWords, string>; sentTab: string;
    writer: Record<string, string>; failures: Record<string, string>;
  };
  worktree: Record<string, string> & { resume: string };
  asks: { needsYou: string };
  launch: { refusals: Record<string, string> };
}

/* Words as Testing Library's text matchers read them, which take each run of
   whitespace, French's narrow no-break space too, as one space. */
const asRead = (text: string) => text.replace(/\s+/g, ' ');

const factoryCatalog = async (locale: string) =>
  (await import(`../../../../shared/i18n/locales/${locale}/factory.json`)).default as FactoryCatalog;
/* The Library page's name for the right panel's card that holds the tray. */
const pageViewCatalog = async (locale: string) =>
  ((await import(`../../../../shared/i18n/locales/${locale}/factoryLibrary.json`)).default as
    { pageView: { comments: string } }).pageView;
/* The writer's name in `locale`: the title its tab shows, the Inbox's
   label for a Build agent (agentTitle). */
const writerTitle = async (locale: string) =>
  ((await import(`../../../../shared/i18n/locales/${locale}/factoryInbox.json`)).default as { agents: Record<string, string> }).agents.build;
const agentsCatalog = async (locale: string) =>
  (await import(`../../../../shared/i18n/locales/${locale}/factoryAgents.json`)).default as {
    watch: { causes: Record<WatchCause, string> };
  };

/* The words desktop main's screen check holds a send with, by what it saw:
   TrayPanel's SCREEN_WORDS, for every blocker the type names. An "esc again
   to clear" hint takes input_not_clear's own words, and so would a tool
   call's wait, which always queues the send again. otherWords is for a
   typing the check stopped with no blocker, since the input didn't hold
   what Cowork had typed. */
type ScreenWords =
  | 'menuOrDialog' | 'mode' | 'unrecognized' | 'unread' | 'insertUnseen' | 'interruptingEnter' | 'promptHooks' | 'noMirror'
  | 'mirrorDropped' | 'hostGone' | 'otherWords';
const SCREEN_HOLD_WORDS: Record<ScreenBlocker, ScreenWords | null> = {
  dialog: 'menuOrDialog', menu: 'menuOrDialog', mode: 'mode', unrecognized: 'unrecognized', unread: 'unread', esc_hint: null,
  insert_unseen: 'insertUnseen', interrupting_enter: 'interruptingEnter', prompt_hooks: 'promptHooks', no_mirror: 'noMirror',
  mirror_dropped: 'mirrorDropped', host_gone: 'hostGone', tool_waits: null,
};
const SCREEN_HOLDS = Object.entries(SCREEN_HOLD_WORDS) as [ScreenBlocker, ScreenWords | null][];
/* The screen holds whose words empty the input or restart the agent, which
   stand when Cowork's words may be left in the input (TrayPanel's
   CLEARS_LEFTOVER). Any other takes input_not_clear's words then. */
const CLEARS_LEFTOVER: readonly ScreenBlocker[] = ['mode', 'insert_unseen', 'interrupting_enter', 'no_mirror', 'mirror_dropped', 'host_gone'];

/* no_input_state's words for a writer Cowork watches below full: a sidecar
   restart, by what the writer's row shows, or any other named cause. */
type WatchWords = 'restarted' | 'restartedAsk' | 'restartedWorking' | 'hooks';
/* The words for a send Cowork's Stop cut short: with none of Cowork's words
   left in the input, or with some that may be. */
type StoppedWords = 'cleared' | 'leftover';

/* The phrases each locale's words for the newer reasons must keep, in that
   locale's own words, so a translation can't drop a step or the hedge and
   pass on a new lock alone. */
interface ReasonPhrases {
  /* input_not_clear and the screen words open with the locale's "Not sent".
     taken_back and not_delivered never say it: Cowork may have typed and
     submitted their message. */
  notSent: string;
  /* taken_back and not_delivered: the writer may not have read the message. */
  hedge: string;
  /* taken_back: the message came back into the input, or the turn stopped,
     and the notes are back in the tray. */
  cameBack: string;
  turnStopped: string;
  notesBack: string;
  /* not_delivered: the writer's session ended or restarted, or Cowork lost
     track of the send. The message may still wait in the writer's queue, so
     the user looks in the writer's tab first, if it is open, and sends the
     notes again only if the message isn't there. */
  session: string;
  lostTrack: string;
  lookFirst: string;
  ifOpen: string;
  onlyIfAbsent: string;
  /* input_not_clear's steps: close a menu or dialog, press Ctrl+U at least
     once and until the input is empty, Backspace once to leave shell mode,
     send a message, and in vim all of it in insert mode entered at the
     input's end with G then A, so Ctrl+U empties it; then send the notes
     again. The vim words are the whole sentence, or the clause where the
     locale joins it to the steps. */
  menu: string;
  clear: string;
  shellMode: string;
  message: string;
  vim: string;
  again: string;
  /* "At least once" for Ctrl+U, in every vim step that empties the input.
     In vim the key counter reads the G and A as text in the input, which
     only a Ctrl+U after them clears, so an input that is already empty
     still takes one press. */
  atLeastOnce: RegExp;
  /* The mode words' steps for shell mode, in the order they must come:
     empty the input first, since one Backspace on a line with text deletes a
     character and stays in shell mode, then one Backspace, which leaves it. */
  modeOrder: readonly [string, string];
  /* needs_you and no_input_state, which the sidecar and desktop main's agent
     list both return: what holds the send, what may cause it, and the step
     that releases it. */
  needsYou: readonly string[];
  noInputState: readonly string[];
  /* Each screen word set: what Cowork saw, its step, and, where the step
     can't release the hold, that Cowork can't read the tab yet. The mode
     words empty the input before the Backspace that leaves shell mode, and
     in vim start with G then A and end with a message, which the counter
     needs to see before it reads the input as clear. A screen that gave no
     answer in time asks for a send again in a moment. A tab Cowork can't
     read until a restart asks for the restart. */
  screen: Record<ScreenWords, readonly string[]>;
  /* The watch words: what Cowork can't tell, and the step that ends it.
     After a sidecar restart that is a message once the tab shows the writer
     idle with no dialog, an answer to its open ask, or the end of its turn,
     and for any other cause a restart of the agent once it is fixed. */
  watch: Record<WatchWords, readonly string[]>;
  /* writer_paused: the writer takes no input until Cowork confirms it holds
     its branch's folder, true whether factory-m0 froze its tab, its folder
     authority says no, or the authority didn't answer, and the steps in its
     tab: Resume agent's own label (worktree.resume), or a wait while it
     reconnects, then the notes again. */
  writerPaused: readonly string[];
  /* tab_gone: the writer's terminal is gone. */
  tabGone: string;
  /* taken_back_by_user: the user took the notes back, and the writer may
     get them twice if it already read the message. */
  tookBack: readonly string[];
  /* stopped_by_hook: a hook of the user's stopped the writer before it
     answered, the writer still has the message and may act on the notes,
     the notes are back in the tray, and a second send may give the writer
     them twice. Its Sent row says the same. */
  stoppedByHook: readonly string[];
  /* open_sends_limit: the writer has too many open sends, and the step,
     Resolve or Back to tray in the Sent tab of the pages they came from,
     then the notes. The test adds each label in the locale's own words. */
  openSendsLimit: readonly string[];
  /* The stop words: what happened, whether Cowork's words may be in the
     input, the message the key counter needs after the stop key, and in vim
     the keys before it. */
  stopped: Record<StoppedWords, readonly string[]>;
}

const PHRASES: Record<SupportedLocale, ReasonPhrases> = {
  en: {
    notSent: 'Not sent', hedge: 'may not have read', cameBack: 'came back into the input', turnStopped: 'the turn stopped',
    notesBack: 'Your notes are back in the tray.', session: 'session ended or restarted', lostTrack: 'Cowork lost track',
    lookFirst: 'Check its tab first', ifOpen: 'if it’s open', onlyIfAbsent: 'send your notes again only if the message isn’t there',
    menu: 'close any menu or dialog', clear: 'press Ctrl+U at least once and until the input is empty',
    shellMode: 'Backspace once', message: 'send a message',
    vim: 'In vim, do it all in insert mode, after G then A.', again: 'Then send your notes again.', atLeastOnce: /at least once/,
    modeOrder: ['Press Ctrl+U at least once and until the input is empty', 'then Backspace once'],
    needsYou: ['Answer its ask, then send your notes again.'],
    noInputState: ['can’t take input right now', 'starting, pausing, stopping, busy, or at a usage limit', 'Send your notes again when it’s idle.'],
    screen: {
      menuOrDialog: ['Cowork saw a menu or dialog', 'Close it', 'press Ctrl+U until the input is empty',
        'send your notes again', 'If none shows, Cowork can’t read this tab yet.'],
      mode: ['in shell mode', 'Press Ctrl+U at least once and until the input is empty', 'then Backspace once',
        'In vim, press G then A first', 'send a message last', 'Then send your notes again.'],
      unrecognized: ['Cowork can’t find the input box', 'Answer or close what shows in its place', 'send your notes again',
        'If the input box shows, Cowork can’t read this tab yet.'],
      unread: ['Cowork couldn’t read', 'in time', 'Send your notes again in a moment.'],
      insertUnseen: ['no vim -- INSERT -- shows', 'Press G then A', 'Ctrl+U at least once until it’s empty', 'send a message',
        'Then send your notes again.', 'If it never shows, Cowork can’t type there.'],
      interruptingEnter: ['is working', 'Enter in its tab would stop its turn', 'If Cowork’s words show at the end of its input',
        'delete them and keep your draft', 'Send your notes again when {agent} is idle.'],
      noMirror: ['Cowork can’t read', 'can’t check the input', 'Restart {agent}', 'send your notes again',
        'If that doesn’t help, restart Cowork.'],
      mirrorDropped: ['Cowork lost its copy of', 'can’t check the input', 'Restart {agent}', 'send your notes again'],
      hostGone: ['the process behind {agent}’s tab stopped', 'Restart {agent}', 'send your notes again'],
      promptHooks: ['is still running UserPromptSubmit hooks', 'Once they end', 'send or delete any message that came back into its input',
        'Then send your notes again.'],
      otherWords: ['’s input didn’t match what Cowork typed', 'Copy any words of yours there', 'press Ctrl+U at least once until it’s empty',
        'send a message', 'in vim after G then A', 'Then send your notes again.'],
    },
    watch: {
      restarted: ['Cowork restarted while {agent} ran', 'can’t tell yet', 'Once {agent} is idle in its tab with no dialog',
        'send it a message there', 'send your notes again'],
      restartedAsk: ['Cowork restarted while {agent} ran', 'Answer its ask', 'send your notes again'],
      restartedWorking: ['Cowork restarted while {agent} ran', 'is working', 'once its turn ends'],
      hooks: ['Cowork can’t tell when {agent} can take input', '{cause}', 'Restart {agent} once that’s fixed', 'send your notes again'],
    },
    writerPaused: ['takes no input until Cowork confirms it holds its branch’s folder', 'In its tab', 'wait while it reconnects',
      'send your notes again'],
    tabGone: '{agent}’s terminal is gone',
    tookBack: ['You took these notes back from {agent}', 'If {agent} already read Cowork’s message', 'it may get them twice'],
    stoppedByHook: ['A hook of yours stopped {agent} before it answered', 'It still has Cowork’s message', 'may act on these notes',
      'now back in the tray', 'it may get them twice'],
    openSendsLimit: ['has too many open sends', 'on the pages you sent them from', 'send your notes again'],
    stopped: {
      cleared: ['was stopped while Cowork typed', 'none of Cowork’s words stayed', 'Send {agent} a message in its tab',
        'in vim after G, A and one Ctrl+U', 'send your notes again'],
      leftover: ['was stopped while Cowork typed', 'some of Cowork’s words may be in its input',
        'press Ctrl+U at least once until it’s empty', 'send a message', 'in vim after G then A', 'Then send your notes again.'],
    },
  },
  de: {
    notSent: 'Nicht gesendet', hedge: 'vielleicht nicht gelesen', cameBack: 'zurück in die Eingabe',
    turnStopped: 'der Schritt endete', notesBack: 'Ihre Notizen sind wieder in der Ablage.',
    session: 'Sitzung endete oder startete neu', lostTrack: 'aus den Augen', lookFirst: 'Prüfen Sie zuerst seinen Tab',
    ifOpen: 'falls offen', onlyIfAbsent: 'senden Sie nur neu, wenn sie dort fehlt',
    menu: 'Schließen Sie in {agent} Menüs und Dialoge', clear: 'leeren Sie die Eingabe mit mindestens einem Ctrl+U',
    shellMode: 'einmal Rücktaste', message: 'schicken Sie eine Nachricht',
    vim: 'in vim alles nach G und A im Einfügemodus', again: 'Neu senden.', atLeastOnce: /mindestens ein(?:mal|em)\b/,
    modeOrder: ['Leeren Sie sie mit mindestens einem Ctrl+U', 'dann einmal die Rücktaste'],
    needsYou: ['Beantworten Sie seine Anfrage und senden Sie die Notizen dann neu.'],
    noInputState: ['kann gerade keine Eingabe annehmen', 'startet vielleicht, pausiert, stoppt, ist beschäftigt oder am Nutzungslimit',
      'Senden Sie die Notizen neu, wenn er inaktiv ist.'],
    screen: {
      menuOrDialog: ['ein Menü oder einen Dialog', 'Schließen Sie, was offen ist', 'leeren Sie die Eingabe mit Ctrl+U',
        'senden Sie dann neu', 'Ist nichts offen, kann Cowork den Tab noch nicht lesen.'],
      mode: ['im Shell-Modus', 'Leeren Sie sie mit mindestens einem Ctrl+U', 'dann einmal die Rücktaste',
        'In vim zuerst G und A', 'zuletzt eine Nachricht', 'Senden Sie dann neu.'],
      unrecognized: ['findet das Eingabefeld', 'Beantworten oder schließen Sie, was an seiner Stelle steht',
        'senden Sie dann neu', 'Ist das Eingabefeld zu sehen, kann Cowork den Tab noch nicht lesen.'],
      unread: ['konnte den Tab', 'nicht rechtzeitig lesen', 'Senden Sie die Notizen gleich noch einmal.'],
      insertUnseen: ['fehlt -- INSERT -- von vim', 'Drücken Sie G und A', 'leeren Sie sie mit mindestens einem Ctrl+U',
        'schicken Sie eine Nachricht', 'senden Sie neu', 'Fehlt es immer, kann Cowork nicht tippen.'],
      interruptingEnter: ['arbeitet', 'Enter in seinem Tab bräche seinen Schritt ab', 'Stehen Worte von Cowork am Ende der Eingabe',
        'löschen Sie sie und behalten Sie Ihren Entwurf', 'Senden Sie neu, wenn {agent} inaktiv ist.'],
      noMirror: ['kann den Tab von {agent} nicht lesen', 'die Eingabe nicht prüfen', 'Starten Sie {agent} neu',
        'senden Sie die Notizen dann neu', 'Hilft das nicht, starten Sie Cowork neu.'],
      mirrorDropped: ['hat seine Kopie des Bildschirms', 'die Eingabe nicht prüfen', 'Starten Sie {agent} neu',
        'senden Sie die Notizen dann neu'],
      hostGone: ['Der Prozess hinter dem Tab von {agent}', 'wurde beendet', 'Starten Sie {agent} neu', 'senden Sie die Notizen dann neu'],
      promptHooks: ['führt noch UserPromptSubmit-Hooks', 'Senden oder löschen Sie danach jede Nachricht, die in seine Eingabe zurückkam',
        'Senden Sie die Notizen dann neu.'],
      otherWords: ['passte nicht zu Coworks Text', 'Kopieren Sie Ihre Worte', 'mindestens einem Ctrl+U',
        'schicken Sie eine Nachricht', 'in vim nach G und A', 'Senden Sie dann neu.'],
    },
    watch: {
      restarted: ['Cowork startete neu, während {agent} lief', 'weiß noch nicht', 'Ist {agent} in seinem Tab inaktiv, ohne offenen Dialog',
        'schicken Sie ihm dort eine Nachricht', 'senden Sie dann neu'],
      restartedAsk: ['Cowork startete neu, während {agent} lief', 'Beantworten Sie seine Anfrage',
        'senden Sie die Notizen dann neu'],
      restartedWorking: ['Cowork startete neu, während {agent} lief', '{agent} arbeitet', 'sobald sein Schritt endet'],
      hooks: ['Cowork erkennt nicht, wann {agent} Eingaben annimmt', '{cause}', 'Starten Sie {agent} neu, sobald das behoben ist',
        'senden Sie die Notizen dann neu'],
    },
    writerPaused: ['nimmt keine Eingaben an, bis Cowork bestätigt', 'Ordner seines Branches', 'in seinem Tab',
      'warten Sie auf die Verbindung', 'Senden Sie dann neu'],
    tabGone: 'Das Terminal von {agent} ist nicht mehr da',
    tookBack: ['Sie haben diese Notizen von {agent} zurückgeholt', 'Falls {agent} Coworks Nachricht schon gelesen hat',
      'vielleicht doppelt'],
    stoppedByHook: ['Ein Hook von Ihnen hat {agent} vor der Antwort gestoppt', 'Er hat Coworks Nachricht noch',
      'reagiert vielleicht auf diese Notizen', 'wieder in der Ablage', 'vielleicht doppelt'],
    openSendsLimit: ['hat zu viele offene Sendungen', 'auf den Seiten der Sendungen', 'senden Sie dann neu'],
    stopped: {
      cleared: ['wurde gestoppt, als Cowork tippte', 'kein Wort von Cowork blieb', 'Schicken Sie {agent} in seinem Tab eine Nachricht',
        'in vim nach G, A und einmal Ctrl+U', 'Senden Sie dann neu'],
      leftover: ['wurde gestoppt, als Cowork tippte', 'Coworks Worte sind vielleicht in der Eingabe', 'mit mindestens einem Ctrl+U',
        'schicken Sie eine Nachricht', 'in vim nach G und A', 'Senden Sie dann neu.'],
    },
  },
  es: {
    notSent: 'No enviado', hedge: 'no haya leído', cameBack: 'volvió a la entrada', turnStopped: 'el turno se detuvo',
    notesBack: 'Tus notas están otra vez en la bandeja.', session: 'sesión terminó o se reinició',
    lostTrack: 'perdió el rastro', lookFirst: 'Mira primero su pestaña', ifOpen: 'si sigue abierta',
    onlyIfAbsent: 'reenvía tus notas solo si el mensaje no está', menu: 'cierra menús y diálogos',
    clear: 'pulsa Ctrl+U al menos una vez y hasta vaciar la entrada', shellMode: 'luego un Retroceso',
    message: 'envía un mensaje', vim: 'En vim, tras G y A, todo en modo de inserción.', again: 'Luego reenvía tus notas.',
    atLeastOnce: /al menos una vez/,
    modeOrder: ['Pulsa Ctrl+U al menos una vez y hasta vaciarla', 'y luego un Retroceso'],
    needsYou: ['Responde a su solicitud y luego reenvía tus notas.'],
    noInputState: ['no puede recibir entradas ahora', 'iniciándose, pausándose, deteniéndose, ocupado o en un límite de uso',
      'Reenvía tus notas cuando esté inactivo.'],
    screen: {
      menuOrDialog: ['Cowork vio un menú o un diálogo', 'Ciérralo', 'pulsa Ctrl+U hasta vaciar la entrada', 'reenvía tus notas',
        'Si no hay ninguno, Cowork aún no puede leer esta pestaña.'],
      mode: ['en modo shell', 'Pulsa Ctrl+U al menos una vez y hasta vaciarla', 'y luego un Retroceso',
        'En vim, pulsa antes G y luego A', 'al final envía un mensaje', 'Luego reenvía tus notas.'],
      unrecognized: ['no encuentra el cuadro de entrada', 'Responde o cierra lo que aparece en su lugar', 'reenvía tus notas',
        'Si el cuadro se ve, Cowork aún no puede leer esta pestaña.'],
      unread: ['no pudo leer a tiempo', 'Reenvía tus notas en un momento.'],
      insertUnseen: ['no se ve el -- INSERT -- de vim', 'Pulsa G y luego A', 'Ctrl+U al menos una vez hasta vaciarla', 'envía un mensaje',
        'Luego reenvía tus notas.', 'Si nunca aparece, Cowork no puede escribir ahí.'],
      interruptingEnter: ['está trabajando', 'Enter en su pestaña detendría su turno', 'Si al final de la entrada hay palabras de Cowork',
        'bórralas y conserva tu borrador', 'Reenvía tus notas cuando {agent} esté inactivo.'],
      noMirror: ['no puede leer la pestaña de {agent}', 'no puede revisar la entrada', 'Reinicia {agent}', 'reenvía tus notas',
        'Si no sirve, reinicia Cowork.'],
      mirrorDropped: ['perdió su copia de la pantalla', 'no puede revisar la entrada', 'Reinicia {agent}', 'reenvía tus notas'],
      hostGone: ['el proceso detrás de la pestaña de {agent}', 'se detuvo', 'Reinicia {agent}', 'reenvía tus notas'],
      promptHooks: ['aún ejecuta hooks UserPromptSubmit', 'Cuando terminen', 'envía o borra cualquier mensaje que haya vuelto a su entrada',
        'Luego reenvía tus notas.'],
      otherWords: ['no coincidía con lo que escribió Cowork', 'Copia tus palabras', 'vacíala con Ctrl+U, al menos una vez', 'envía un mensaje',
        'en vim tras G y A', 'Luego reenvía tus notas.'],
    },
    watch: {
      restarted: ['Cowork se reinició mientras {agent} se ejecutaba', 'aún no sabe',
        'Cuando {agent} esté inactivo en su pestaña, sin diálogos', 'envíale un mensaje allí', 'reenvía tus notas'],
      restartedAsk: ['Cowork se reinició mientras {agent} se ejecutaba', 'Responde a su solicitud', 'reenvía tus notas'],
      restartedWorking: ['Cowork se reinició mientras {agent} se ejecutaba', 'está trabajando', 'cuando termine su turno'],
      hooks: ['Cowork no sabe cuándo {agent} puede recibir entradas', '{cause}', 'Reinicia {agent} cuando eso se resuelva',
        'reenvía tus notas'],
    },
    writerPaused: ['no recibe entradas hasta que Cowork confirme', 'la carpeta de su rama', 'En su pestaña', 'espera a que se reconecte',
      'reenvía tus notas'],
    tabGone: 'el terminal de {agent} ya no está',
    tookBack: ['Recuperaste estas notas de {agent}', 'Si {agent} ya leyó el mensaje de Cowork', 'recibirlas dos veces'],
    stoppedByHook: ['Un hook tuyo detuvo a {agent} antes de que respondiera', 'Aún tiene el mensaje de Cowork',
      'puede actuar sobre estas notas', 'volvieron a la bandeja', 'puede recibirlas dos veces'],
    openSendsLimit: ['tiene demasiados envíos abiertos', 'de las páginas desde las que los enviaste', 'reenvía tus notas'],
    stopped: {
      cleared: ['se detuvo mientras Cowork escribía', 'no quedó ninguna palabra de Cowork', 'Envía un mensaje a {agent} en su pestaña',
        'en vim tras G, A y un Ctrl+U', 'reenvía tus notas'],
      leftover: ['se detuvo mientras Cowork escribía', 'puede haber palabras de Cowork en la entrada', 'Vacíala con Ctrl+U, al menos una vez',
        'envía un mensaje', 'en vim tras G y A', 'Luego reenvía tus notas.'],
    },
  },
  fr: {
    notSent: 'Non envoyé', hedge: 'n’a peut-être pas lu', cameBack: 'revenu dans la saisie',
    turnStopped: 'le tour s’est arrêté', notesBack: 'Vos notes sont de retour dans le panier.',
    session: 'session a pris fin ou redémarré', lostTrack: 'perdu la trace', lookFirst: 'Voyez d’abord son onglet',
    ifOpen: 's’il est ouvert', onlyIfAbsent: 'ne renvoyez vos notes que si le message n’y est pas',
    menu: 'fermez menus et dialogues', clear: 'videz la saisie avec Ctrl+U, au moins une fois',
    shellMode: 'faites un Retour arrière', message: 'envoyez un message',
    vim: 'Dans vim, tout en mode insertion après G et A.', again: 'Puis renvoyez vos notes.', atLeastOnce: /au moins une fois/,
    modeOrder: ['Videz-la avec Ctrl+U, au moins une fois', 'puis faites un Retour arrière'],
    needsYou: ['Répondez à sa demande, puis renvoyez vos notes.'],
    noInputState: ['ne peut pas recevoir de saisie', 'démarre peut-être, se met en pause, s’arrête, est occupé ou a atteint une limite d’usage',
      'Renvoyez vos notes quand il sera inactif.'],
    screen: {
      menuOrDialog: ['Cowork a vu un menu ou un dialogue', 'Fermez-le', 'appuyez sur Ctrl+U jusqu’à vider la saisie',
        'renvoyez vos notes', 'S’il n’y en a aucun, Cowork ne sait pas encore lire cet onglet.'],
      mode: ['en mode shell', 'Videz-la avec Ctrl+U, au moins une fois', 'puis faites un Retour arrière',
        'Dans vim, tapez d’abord G puis A', 'envoyez enfin un message', 'Puis renvoyez vos notes.'],
      unrecognized: ['ne trouve pas la zone de saisie', 'Répondez à ce qui s’affiche à sa place ou fermez-le', 'renvoyez vos notes',
        'Si la zone de saisie s’affiche, Cowork ne sait pas encore lire cet onglet.'],
      unread: ['n’a pas pu lire', 'à temps', 'Renvoyez vos notes dans un instant.'],
      insertUnseen: ['aucun -- INSERT -- de vim', 'Tapez G puis A', 'videz-la avec Ctrl+U, au moins une fois', 'envoyez un message',
        'Puis renvoyez vos notes.', 'S’il n’apparaît jamais, Cowork ne peut pas y taper.'],
      interruptingEnter: ['travaille', 'Entrée dans son onglet arrêterait son tour', 'Si des mots de Cowork finissent la saisie',
        'effacez-les et gardez votre brouillon', 'Renvoyez vos notes quand {agent} sera inactif.'],
      noMirror: ['ne peut pas lire l’onglet de {agent}', 'ne peut pas vérifier la saisie', 'Redémarrez {agent}', 'renvoyez vos notes',
        'Si cela ne suffit pas, redémarrez Cowork.'],
      mirrorDropped: ['a perdu sa copie de l’écran', 'ne peut pas vérifier la saisie', 'Redémarrez {agent}', 'renvoyez vos notes'],
      hostGone: ['le processus derrière l’onglet de {agent}', 's’est arrêté', 'Redémarrez {agent}', 'renvoyez vos notes'],
      promptHooks: ['exécute encore des hooks UserPromptSubmit', 'Quand ils finissent', 'envoyez ou supprimez tout message revenu dans sa saisie',
        'Puis renvoyez vos notes.'],
      otherWords: ['ne correspondait pas à ce que Cowork a tapé', 'Copiez vos mots', 'videz la saisie avec Ctrl+U, au moins une fois',
        'envoyez un message', 'dans vim après G et A', 'Puis renvoyez vos notes.'],
    },
    watch: {
      restarted: ['Cowork a redémarré pendant que {agent} tournait', 'ne sait pas encore',
        'Quand {agent} est inactif dans son onglet, sans dialogue', 'envoyez-lui un message', 'renvoyez vos notes'],
      restartedAsk: ['Cowork a redémarré pendant que {agent} tournait', 'Répondez à sa demande', 'renvoyez vos notes'],
      restartedWorking: ['Cowork a redémarré pendant que {agent} tournait', 'travaille', 'une fois son tour terminé'],
      hooks: ['Cowork ne peut pas savoir quand {agent} peut recevoir une saisie', '{cause}', 'Redémarrez {agent} une fois ce point réglé',
        'renvoyez vos notes'],
    },
    writerPaused: ['ne reçoit rien tant que Cowork ne confirme pas', 'le dossier de sa branche', 'Dans son onglet',
      'attendez la reconnexion', 'renvoyez vos notes'],
    tabGone: 'le terminal de {agent} n’existe plus',
    tookBack: ['Vous avez repris ces notes à {agent}', 'Si {agent} a déjà lu le message de Cowork', 'de les recevoir deux fois'],
    stoppedByHook: ['Un de vos hooks a arrêté {agent} avant sa réponse', 'Il a toujours le message de Cowork', 'peut agir sur ces notes',
      'revenues dans le panier', 'les recevoir deux fois'],
    openSendsLimit: ['a trop d’envois ouverts', 'des pages d’où vous les avez envoyés', 'renvoyez vos notes'],
    stopped: {
      cleared: ['a été arrêté pendant que Cowork tapait', 'aucun mot de Cowork n’est resté', 'Envoyez un message à {agent} dans son onglet',
        'dans vim après G, A et un Ctrl+U', 'renvoyez vos notes'],
      leftover: ['a été arrêté pendant que Cowork tapait', 'des mots de Cowork restent peut-être',
        'Videz la saisie avec Ctrl+U, au moins une fois', 'envoyez un message', 'dans vim après G et A', 'Puis renvoyez vos notes.'],
    },
  },
  it: {
    notSent: 'Non inviato', hedge: 'potrebbe non aver letto', cameBack: 'tornato nell’input',
    turnStopped: 'il turno si è fermato', notesBack: 'Le tue note sono di nuovo nel vassoio.',
    session: 'sessione è finita o si è riavviata', lostTrack: 'perso traccia', lookFirst: 'Guarda prima nella sua scheda',
    ifOpen: 'se è aperta', onlyIfAbsent: 'reinvia le note solo se il messaggio non c’è',
    menu: 'chiudi menu e dialoghi', clear: 'premi Ctrl+U almeno una volta e finché l’input è vuoto',
    shellMode: 'poi Backspace', message: 'invia un messaggio',
    vim: 'In vim, dopo G e A, tutto in modalità inserimento.', again: 'Poi reinvia le note.', atLeastOnce: /almeno una volta/,
    modeOrder: ['Premi Ctrl+U almeno una volta e finché è vuoto', 'poi Backspace una volta'],
    needsYou: ['Rispondi alla sua richiesta, poi reinvia le note.'],
    noInputState: ['non può ricevere input adesso', 'si sta avviando, sta andando in pausa, si sta fermando, è occupato o ha raggiunto un limite d’uso',
      'Reinvia le note quando è inattivo.'],
    screen: {
      menuOrDialog: ['Cowork ha visto un menu o un dialogo', 'Chiudilo', 'premi Ctrl+U finché l’input è vuoto', 'reinvia le note',
        'Se non ce n’è nessuno, Cowork non sa ancora leggere questa scheda.'],
      mode: ['in modalità shell', 'Premi Ctrl+U almeno una volta e finché è vuoto', 'poi Backspace una volta',
        'In vim premi prima G poi A', 'alla fine invia un messaggio', 'Poi reinvia le note.'],
      unrecognized: ['non trova la casella di input', 'Rispondi o chiudi ciò che appare al suo posto', 'reinvia le note',
        'Se la casella si vede, Cowork non sa ancora leggere questa scheda.'],
      unread: ['non è riuscito a leggere in tempo', 'Reinvia le note tra un momento.'],
      insertUnseen: ['nessun -- INSERT -- di vim', 'Premi G poi A', 'Ctrl+U almeno una volta finché è vuoto', 'invia un messaggio',
        'Poi reinvia le note.', 'Se non compare mai, Cowork non può scriverci.'],
      interruptingEnter: ['sta lavorando', 'Invio nella sua scheda fermerebbe il suo turno', 'Se alla fine dell’input ci sono parole di Cowork',
        'cancellale e tieni la tua bozza', 'Reinvia le note quando {agent} è inattivo.'],
      noMirror: ['non riesce a leggere la scheda di {agent}', 'non può controllare l’input', 'Riavvia {agent}', 'reinvia le note',
        'Se non basta, riavvia Cowork.'],
      mirrorDropped: ['ha perso la sua copia dello schermo', 'non può controllare l’input', 'Riavvia {agent}', 'reinvia le note'],
      hostGone: ['il processo dietro la scheda di {agent}', 'si è fermato', 'Riavvia {agent}', 'reinvia le note'],
      promptHooks: ['sta ancora eseguendo hook UserPromptSubmit', 'Quando finiscono', 'invia o elimina ogni messaggio tornato nel suo input',
        'Poi reinvia le note.'],
      otherWords: ['non corrispondeva a ciò che Cowork ha scritto', 'Copia le tue parole', 'premi Ctrl+U almeno una volta finché è vuoto',
        'invia un messaggio', 'in vim dopo G e A', 'Poi reinvia le note.'],
    },
    watch: {
      restarted: ['Cowork si è riavviato mentre {agent} era in esecuzione', 'non sa ancora',
        'Quando {agent} è inattivo nella sua scheda, senza dialoghi', 'inviagli lì un messaggio', 'reinvia le note'],
      restartedAsk: ['Cowork si è riavviato mentre {agent} era in esecuzione', 'Rispondi alla sua richiesta', 'reinvia le note'],
      restartedWorking: ['Cowork si è riavviato mentre {agent} era in esecuzione', 'sta lavorando', 'quando il suo turno finisce'],
      hooks: ['Cowork non sa quando {agent} può ricevere input', '{cause}', 'Riavvia {agent} quando è risolto', 'reinvia le note'],
    },
    writerPaused: ['non riceve input finché Cowork non conferma', 'la cartella del suo branch', 'Nella sua scheda',
      'attendi la riconnessione', 'reinvia le note'],
    tabGone: 'il terminale di {agent} non c’è più',
    tookBack: ['Hai ripreso queste note da {agent}', 'Se {agent} ha già letto il messaggio di Cowork', 'riceverle due volte'],
    stoppedByHook: ['Un tuo hook ha fermato {agent} prima che rispondesse', 'Ha ancora il messaggio di Cowork', 'potrebbe agire su queste note',
      'tornate nel vassoio', 'riceverle due volte'],
    openSendsLimit: ['ha troppi invii aperti', 'delle pagine da cui li hai inviati', 'reinvia le note'],
    stopped: {
      cleared: ['è stato fermato mentre Cowork scriveva', 'non è rimasta nessuna parola di Cowork',
        'Invia un messaggio a {agent} nella sua scheda', 'in vim dopo G, A e un Ctrl+U', 'reinvia le note'],
      leftover: ['è stato fermato mentre Cowork scriveva', 'potrebbero esserci parole di Cowork', 'premi Ctrl+U almeno una volta finché è vuoto',
        'invia un messaggio', 'in vim dopo G e A', 'Poi reinvia le note.'],
    },
  },
  ja: {
    notSent: '未送信', hedge: '読んでいない可能性があります', cameBack: '入力に戻った', turnStopped: 'ターンが止まりました',
    notesBack: 'メモはトレイに戻りました。', session: 'セッションが終了または再起動', lostTrack: '見失いました',
    lookFirst: 'まず確認し', ifOpen: 'タブが開いていれば', onlyIfAbsent: 'メッセージがない場合だけメモを送り直してください。',
    menu: 'メニューやダイアログを閉じ', clear: 'Ctrl+U を 1 回以上、入力が空になるまで押し', shellMode: 'Backspace を 1 回押して',
    message: 'メッセージを送って', vim: 'vim では G、A の後すべて挿入モードで行います。', again: 'その後メモを送り直してください。',
    atLeastOnce: /1 回以上/,
    modeOrder: ['Ctrl+U を 1 回以上、入力が空になるまで押し', 'Backspace を 1 回押します'],
    needsYou: ['リクエストに回答してから、メモを送り直してください。'],
    noInputState: ['今は入力を受け付けられません', '起動、一時停止、停止の途中か、作業中、または利用上限', '待機中になったら、メモを送り直してください。'],
    screen: {
      menuOrDialog: ['メニューかダイアログを検出しました', 'それを閉じ', '入力が空になるまで Ctrl+U を押して', 'メモを送り直してください。',
        '何も表示されていない場合、Cowork はまだこのタブを読み取れません。'],
      mode: ['シェルモード', 'Ctrl+U を 1 回以上、入力が空になるまで押し', 'Backspace を 1 回押します', 'vim では先に G、A を押し',
        '最後にメッセージを送ります', 'その後メモを送り直してください。'],
      unrecognized: ['入力欄を見つけられません', '代わりに表示されているものに答えるか閉じて', 'メモを送り直してください。',
        '入力欄が表示されている場合、Cowork はまだこのタブを読み取れません。'],
      unread: ['時間内に読み取れませんでした', '少し待ってからメモを送り直してください。'],
      insertUnseen: ['vim の -- INSERT -- が見えません', 'G、A の後', 'Ctrl+U を 1 回以上、空になるまで押し', 'メッセージを送ってから',
        'メモを送り直してください。', '表示されないままなら、Cowork は入力できません。'],
      interruptingEnter: ['作業中', 'タブで Enter を押すとターンが止まります', '入力の末尾に Cowork の文字があれば', '消し、下書きは残してください',
        '{agent} が待機中になったら、メモを送り直してください。'],
      noMirror: ['{agent} のタブを読み取れない', '入力を確認できません', '{agent} を再起動してから', 'メモを送り直してください。',
        '直らない場合は Cowork を再起動してください。'],
      mirrorDropped: ['画面のコピーを失った', '入力を確認できません', '{agent} を再起動してから', 'メモを送り直してください。'],
      hostGone: ['{agent} のタブを動かすプロセス', '止まりました', '{agent} を再起動してから', 'メモを送り直してください。'],
      promptHooks: ['UserPromptSubmit フックを実行中です', '終わったら、入力に戻ったメッセージを送信するか削除してください', 'メモを送り直してください。'],
      otherWords: ['Cowork の入力した内容と一致しませんでした', '自分の文字をコピーし', 'Ctrl+U を 1 回以上、空になるまで押し', 'メッセージを送ってから',
        '(vim では G、A の後)', 'メモを送り直してください。'],
    },
    watch: {
      restarted: ['{agent} の実行中に Cowork が再起動した', 'まだ分かりません', '{agent} がタブで待機中でダイアログがなければ',
        'そこでメッセージを送ってから', 'メモを送り直してください。'],
      restartedAsk: ['{agent} の実行中に Cowork が再起動し', 'リクエストに回答してから', 'メモを送り直してください。'],
      restartedWorking: ['{agent} の実行中に Cowork が再起動し', '作業中です', 'ターンが終わったら'],
      hooks: ['{agent} がいつ入力を受け付けられるか Cowork には分かりません', '{cause}', '解決したら {agent} を再起動し',
        'メモを送り直してください。'],
    },
    writerPaused: ['Cowork が確認するまで', 'ブランチのフォルダー', '入力を受け付けません', '再接続中なら待って', 'メモを送り直してください。'],
    tabGone: '{agent} のターミナルはもうありません',
    tookBack: ['これらのメモを {agent} から取り戻しました', '{agent} がすでに Cowork のメッセージを読んでいた場合', '二重に受け取る'],
    stoppedByHook: ['あなたのフックが応答前に {agent} を止めました', 'Cowork のメッセージを持ったままで', 'メモに対応するかもしれません',
      'メモはトレイに戻りました', '二重に届く可能性があります'],
    openSendsLimit: ['未解決の送信が多すぎます', '送信元のページの', 'メモを送り直してください。'],
    stopped: {
      cleared: ['Cowork の入力中に {agent} が停止され', 'Cowork の文字は入力に残っていません', '{agent} のタブでメッセージを送って',
        'vim では G、A、Ctrl+U 1 回の後', 'メモを送り直してください。'],
      leftover: ['Cowork の入力中に {agent} が停止され', 'Cowork の文字が残っているかもしれません', 'Ctrl+U を 1 回以上、空になるまで押し',
        'メッセージを送って', 'vim では G、A の後', 'メモを送り直してください。'],
    },
  },
  ko: {
    notSent: '보내지 않음', hedge: '읽지 않았을 수 있습니다', cameBack: '입력으로 돌아왔거나', turnStopped: '턴이 멈췄습니다',
    notesBack: '메모가 트레이로 돌아왔습니다.', session: '세션이 끝났거나 다시 시작되었거나', lostTrack: '놓쳤습니다',
    lookFirst: '먼저 확인하고', ifOpen: '탭이 열려 있으면', onlyIfAbsent: '메시지가 없을 때만 메모를 다시 보내세요.',
    menu: '메뉴나 대화 상자를 닫고', clear: 'Ctrl+U를 한 번 이상 입력이 빌 때까지 누른', shellMode: 'Backspace를 한 번 누르고',
    message: '메시지를 보내세요', vim: 'vim에서는 G, A를 누른 뒤 모두 삽입 모드에서 하세요.', again: '그런 다음 메모를 다시 보내세요.',
    atLeastOnce: /한 번 이상/,
    modeOrder: ['Ctrl+U를 한 번 이상 입력이 빌 때까지 누른 뒤', 'Backspace를 한 번 누르세요'],
    needsYou: ['요청에 응답한 뒤 메모를 다시 보내세요.'],
    noInputState: ['지금 입력을 받을 수 없습니다', '시작하거나 일시 중지하거나 중지하는 중이거나, 바쁘거나, 사용 한도에', '유휴 상태가 되면 메모를 다시 보내세요.'],
    screen: {
      menuOrDialog: ['메뉴나 대화 상자를 보았습니다', '닫고', '입력이 빌 때까지 Ctrl+U를 누른', '메모를 다시 보내세요.',
        '아무것도 없다면 Cowork가 아직 이 탭을 읽을 수 없습니다.'],
      mode: ['셸 모드', 'Ctrl+U를 한 번 이상 입력이 빌 때까지 누른 뒤', 'Backspace를 한 번 누르세요', 'vim에서는 먼저 G, A를 누르고',
        '마지막에 메시지를 보내세요', '그런 다음 메모를 다시 보내세요.'],
      unrecognized: ['입력 상자를 찾지 못했습니다', '그 자리에 표시된 것에 답하거나 닫은', '메모를 다시 보내세요.',
        '입력 상자가 보이면 Cowork가 아직 이 탭을 읽을 수 없습니다.'],
      unread: ['제때 읽지 못했습니다', '잠시 후 메모를 다시 보내세요.'],
      insertUnseen: ['vim의 -- INSERT --가 보이지 않습니다', 'G, A를 누르고', 'Ctrl+U를 한 번 이상 빌 때까지 누른 뒤', '메시지를 보내고',
        '메모를 다시 보내세요.', '끝내 보이지 않으면 Cowork는 입력할 수 없습니다.'],
      interruptingEnter: ['작업 중이라', '탭에서 Enter를 누르면 턴이 멈춥니다', '입력 끝에 Cowork의 글자가 있으면', '지우고 초안은 남겨 두세요',
        '유휴 상태가 되면 메모를 다시 보내세요.'],
      noMirror: ['{agent} 탭을 읽을 수 없어', '입력을 확인할 수 없습니다', '{agent}을(를) 다시 시작한 뒤', '메모를 다시 보내세요.',
        '그래도 안 되면 Cowork를 다시 시작하세요.'],
      mirrorDropped: ['화면의 사본을 잃어', '입력을 확인할 수 없습니다', '{agent}을(를) 다시 시작한 뒤', '메모를 다시 보내세요.'],
      hostGone: ['{agent}의 탭을 실행하는 프로세스', '멈췄습니다', '{agent}을(를) 다시 시작한 뒤', '메모를 다시 보내세요.'],
      promptHooks: ['UserPromptSubmit 훅을 실행 중입니다', '끝나면 입력으로 돌아온 메시지를 보내거나 지우세요', '메모를 다시 보내세요.'],
      otherWords: ['Cowork가 입력한 내용과 달랐습니다', '내 글자를 복사해 두고', 'Ctrl+U를 한 번 이상 빌 때까지 누르고', '메시지를 보내세요',
        '(vim에서는 G, A 후)', '그런 다음 메모를 다시 보내세요.'],
    },
    watch: {
      restarted: ['{agent}이(가) 실행 중일 때 Cowork가 다시 시작되어', '아직 알 수 없습니다',
        '{agent} 탭이 유휴 상태이고 열린 대화 상자가 없으면', '거기서 메시지를 보낸 뒤', '메모를 다시 보내세요.'],
      restartedAsk: ['{agent}이(가) 실행 중일 때 Cowork가 다시 시작되었고', '요청에 응답한 뒤', '메모를 다시 보내세요.'],
      restartedWorking: ['{agent}이(가) 실행 중일 때 Cowork가 다시 시작되었고', '작업 중입니다', '턴이 끝나면'],
      hooks: ['Cowork가 {agent}이(가) 언제 입력을 받을 수 있는지 알 수 없습니다', '{cause}', '해결되면 {agent}을(를) 다시 시작하고',
        '메모를 다시 보내세요.'],
    },
    writerPaused: ['Cowork가 확인할 때까지', '브랜치 폴더', '입력을 받지 않습니다', '다시 연결 중이면 기다린 뒤', '메모를 다시 보내세요.'],
    tabGone: '{agent}의 터미널이 사라졌습니다',
    tookBack: ['{agent}에서 이 메모를 되가져왔습니다', '{agent}이(가) 이미 Cowork의 메시지를 읽었다면', '두 번 받을 수 있습니다'],
    stoppedByHook: ['설정한 훅 중 하나가 응답 전에 {agent}을(를) 멈췄습니다', 'Cowork의 메시지를 아직 갖고 있어', '이 메모대로 작업할 수 있습니다',
      '메모는 트레이로 돌아왔지만', '두 번 받을 수 있습니다'],
    openSendsLimit: ['열린 보낸 항목이 너무 많습니다', '보낸 페이지의', '메모를 다시 보내세요.'],
    stopped: {
      cleared: ['Cowork가 입력하는 중에 {agent}이(가) 중지되었고', 'Cowork의 글자는 입력에 남지 않았습니다', '{agent} 탭에서 메시지를 보낸 뒤',
        'vim에서는 G, A, Ctrl+U 한 번 후', '메모를 다시 보내세요.'],
      leftover: ['Cowork가 입력하는 중에 {agent}이(가) 중지되어', 'Cowork의 글자가 입력에 남았을 수 있습니다',
        'Ctrl+U를 한 번 이상 빌 때까지 누르고', '메시지를 보내세요', 'vim에서는 G, A 후', '그런 다음 메모를 다시 보내세요.'],
    },
  },
  'pt-BR': {
    notSent: 'Não enviado', hedge: 'pode não ter lido', cameBack: 'voltou para a entrada', turnStopped: 'o turno parou',
    notesBack: 'Suas notas estão de volta na bandeja.', session: 'sessão dele terminou ou reiniciou',
    lostTrack: 'perdeu o controle', lookFirst: 'Veja antes a aba dele', ifOpen: 'se estiver aberta',
    onlyIfAbsent: 'reenvie as notas só se a mensagem não estiver lá', menu: 'feche menus e diálogos',
    clear: 'aperte Ctrl+U ao menos uma vez e até esvaziar a entrada', shellMode: 'depois Backspace',
    message: 'envie uma mensagem', vim: 'No vim, após G e A, tudo no modo inserção.', again: 'Depois reenvie as notas.',
    atLeastOnce: /ao menos uma vez/,
    modeOrder: ['Aperte Ctrl+U ao menos uma vez e até esvaziá-la', 'e depois Backspace uma vez'],
    needsYou: ['Responda à solicitação dele e depois reenvie as notas.'],
    noInputState: ['não pode receber entradas agora', 'iniciando, pausando, parando, ocupado ou num limite de uso',
      'Reenvie as notas quando ele estiver ocioso.'],
    screen: {
      menuOrDialog: ['o Cowork viu um menu ou diálogo', 'Feche-o', 'pressione Ctrl+U até esvaziar a entrada', 'reenvie as notas',
        'Se não houver nenhum, o Cowork ainda não consegue ler esta aba.'],
      mode: ['no modo shell', 'Aperte Ctrl+U ao menos uma vez e até esvaziá-la', 'e depois Backspace uma vez',
        'No vim, aperte antes G e A', 'no fim envie uma mensagem', 'Depois reenvie as notas.'],
      unrecognized: ['não encontra a caixa de entrada', 'Responda ou feche o que aparece no lugar dela', 'reenvie as notas',
        'Se a caixa aparecer, o Cowork ainda não consegue ler esta aba.'],
      unread: ['não conseguiu ler', 'a tempo', 'Reenvie as notas daqui a pouco.'],
      insertUnseen: ['o -- INSERT -- do vim não aparece', 'Aperte G e A', 'Ctrl+U ao menos uma vez até esvaziar a entrada',
        'envie uma mensagem', 'Depois reenvie as notas.', 'Se nunca aparecer, o Cowork não digita ali.'],
      interruptingEnter: ['está trabalhando', 'Enter na aba dele interromperia o turno', 'Se houver palavras do Cowork no fim da entrada',
        'apague-as e mantenha seu rascunho', 'Reenvie as notas quando {agent} estiver ocioso.'],
      noMirror: ['não consegue ler a aba de {agent}', 'não pode conferir a entrada', 'Reinicie {agent}', 'reenvie as notas',
        'Se não resolver, reinicie o Cowork.'],
      mirrorDropped: ['perdeu sua cópia da tela', 'não pode conferir a entrada', 'Reinicie {agent}', 'reenvie as notas'],
      hostGone: ['o processo por trás da aba de {agent}', 'parou', 'Reinicie {agent}', 'reenvie as notas'],
      promptHooks: ['ainda está executando hooks UserPromptSubmit', 'Quando terminarem', 'envie ou apague qualquer mensagem que voltou para a entrada dele',
        'Depois reenvie as notas.'],
      otherWords: ['não correspondia ao que o Cowork digitou', 'Copie suas palavras', 'esvazie-a com Ctrl+U, ao menos uma vez', 'envie uma mensagem',
        'no vim após G e A', 'Depois reenvie as notas.'],
    },
    watch: {
      restarted: ['o Cowork reiniciou enquanto {agent} rodava', 'ainda não sabe', 'Com {agent} ocioso na aba dele e sem diálogos',
        'envie uma mensagem ali', 'reenvie as notas'],
      restartedAsk: ['o Cowork reiniciou enquanto {agent} rodava', 'Responda à solicitação dele', 'reenvie as notas'],
      restartedWorking: ['o Cowork reiniciou enquanto {agent} rodava', 'está trabalhando', 'quando o turno dele terminar'],
      hooks: ['o Cowork não sabe quando {agent} pode receber entradas', '{cause}', 'Reinicie {agent} quando isso for resolvido',
        'reenvie as notas'],
    },
    writerPaused: ['não recebe entradas até o Cowork confirmar', 'a pasta da sua branch', 'Na aba dele', 'aguarde a reconexão',
      'reenvie as notas'],
    tabGone: 'o terminal de {agent} não existe mais',
    tookBack: ['Você pegou estas notas de volta de {agent}', 'Se {agent} já leu a mensagem do Cowork', 'recebê-las duas vezes'],
    stoppedByHook: ['Um hook seu parou {agent} antes da resposta', 'Ele ainda tem a mensagem do Cowork', 'pode agir com base nestas notas',
      'voltaram para a bandeja', 'recebê-las duas vezes'],
    openSendsLimit: ['tem envios abertos demais', 'das páginas de onde você os enviou', 'reenvie as notas'],
    stopped: {
      cleared: ['foi parado enquanto o Cowork digitava', 'nenhuma palavra do Cowork ficou', 'Envie uma mensagem a {agent} na aba dele',
        'no vim após G, A e um Ctrl+U', 'reenvie as notas'],
      leftover: ['foi parado enquanto o Cowork digitava', 'pode haver palavras do Cowork na entrada', 'Esvazie-a com Ctrl+U, ao menos uma vez',
        'envie uma mensagem', 'no vim após G e A', 'Depois reenvie as notas.'],
    },
  },
  'zh-CN': {
    notSent: '未发送', hedge: '可能没有读到', cameBack: '回到了输入中', turnStopped: '停止了', notesBack: '你的笔记已回到托盘。',
    session: '会话先结束或重启了', lostTrack: '跟丢了', lookFirst: '请先在那里查看', ifOpen: '如果它的标签页还开着',
    onlyIfAbsent: '只有找不到这条消息时才重新发送你的笔记。', menu: '关闭菜单或对话框', clear: '按 Ctrl+U 至少一次、直到输入为空',
    shellMode: '再按一次 Backspace 键', message: '发一条消息', vim: '在 vim 中，先按 G 再按 A，全程保持插入模式。',
    again: '之后再发送你的笔记。', atLeastOnce: /至少一次/,
    modeOrder: ['按 Ctrl+U 至少一次、直到输入为空', '再按一次 Backspace 键'],
    needsYou: ['请先答复它的请求，再重新发送你的笔记。'],
    noInputState: ['现在无法接收输入', '正在启动、暂停、停止、忙碌，或已达到用量上限', '等它空闲后，再重新发送你的笔记。'],
    screen: {
      menuOrDialog: ['看到了菜单或对话框', '请关闭它', '反复按 Ctrl+U 直到输入为空', '重新发送你的笔记',
        '如果什么也没有显示，说明 Cowork 还读不懂这个标签页。'],
      mode: ['shell 模式', '按 Ctrl+U 至少一次、直到输入为空', '再按一次 Backspace 键', '在 vim 中先按 G 再按 A', '最后发一条消息',
        '之后再发送你的笔记。'],
      unrecognized: ['找不到输入框', '请回答或关闭显示在它位置上的内容', '重新发送你的笔记', '如果输入框正常显示，说明 Cowork 还读不懂这个标签页。'],
      unread: ['没能及时读取', '请稍后重新发送你的笔记。'],
      insertUnseen: ['看不到 vim 的 -- INSERT --', '先按 G 再按 A', '按 Ctrl+U 至少一次直到输入为空', '发一条消息', '之后再发送你的笔记。',
        '如果它始终不出现，Cowork 就无法在那里输入。'],
      interruptingEnter: ['正在工作', '在它的标签页按 Enter 会中断它的回合', '如果输入末尾有 Cowork 的文字', '请删掉它们并保留你的草稿',
        '等 {agent} 空闲后再重新发送你的笔记。'],
      noMirror: ['无法读取 {agent} 的标签页', '无法检查输入', '请重启 {agent}', '重新发送你的笔记', '如果仍不行，请重启 Cowork。'],
      mirrorDropped: ['丢失了 {agent} 屏幕的副本', '无法检查输入', '请重启 {agent}', '重新发送你的笔记'],
      hostGone: ['运行 {agent} 标签页的进程已停止', '请重启 {agent}', '重新发送你的笔记'],
      promptHooks: ['仍在为一条消息运行 UserPromptSubmit 钩子', '结束后，请发送或删除回到其输入中的消息', '之后再发送你的笔记。'],
      otherWords: ['的输入与 Cowork 输入的内容不符', '请复制你自己的文字', '按 Ctrl+U 至少一次直到输入为空', '并发一条消息',
        '（vim 中先按 G 再按 A）', '之后再发送你的笔记。'],
    },
    watch: {
      restarted: ['{agent} 运行期间 Cowork 重启了', '还无法判断', '等 {agent} 在其标签页中空闲且没有打开的对话框时', '请在那里发一条消息',
        '重新发送你的笔记'],
      restartedAsk: ['{agent} 运行期间 Cowork 重启了', '请先答复它的请求', '重新发送你的笔记'],
      restartedWorking: ['{agent} 运行期间 Cowork 重启了', '正在工作', '等它的回合结束后'],
      hooks: ['Cowork 无法判断 {agent} 何时能接收输入', '{cause}', '解决后请重启 {agent}', '重新发送你的笔记'],
    },
    writerPaused: ['在 Cowork 确认', '分支的文件夹', '不接收输入', '如果正在重新连接，请等待', '重新发送你的笔记'],
    tabGone: '{agent} 的终端已不存在',
    tookBack: ['你已从 {agent} 取回这些笔记', '如果 {agent} 已经读过 Cowork 的消息', '可能会收到两次'],
    stoppedByHook: ['你的某个钩子在 {agent} 回答前让它停了下来', '仍持有 Cowork 的消息', '可能会按这些笔记行事', '笔记已回到托盘', '收到两次'],
    openSendsLimit: ['的未结发送过多', '请在发出它们的页面上', '重新发送你的笔记'],
    stopped: {
      cleared: ['Cowork 输入时 {agent} 被停止了', '输入中没有留下 Cowork 的文字', '请在 {agent} 的标签页中发一条消息',
        'vim 中先按 G、A 和一次 Ctrl+U', '重新发送你的笔记'],
      leftover: ['Cowork 输入时 {agent} 被停止了', '输入中可能还留有 Cowork 的文字', '按 Ctrl+U 至少一次直到输入为空', '发一条消息',
        'vim 中先按 G 再按 A', '之后再发送你的笔记。'],
    },
  },
};

/* taken_back names no key in any locale: the sidecar can't tell which key
   took the message back. SHOWN_KEY_NAMES are the key names Claude Code shows,
   in either case, which every locale writes as they are. KEY_NAMES are each
   locale's own words for a key, an arrow, Enter, Esc and Control, spelled
   out or as German's Strg, and its word for Up used alone, as on a key or in
   "Up arrow". A key's name that ends in the locale's word for key, as de
   Rücktaste, ko 방향키 or zh-CN 上键, matches that word. */
const SHOWN_KEY_NAMES = /ctrl|\besc(?:ape)?\b|[↑⌃⎋]/i;
const KEY_NAMES: Record<SupportedLocale, RegExp> = {
  en: /\b[Kk]eys?\b|\b[Aa]rrows?\b|\bEnter\b|\bUp\b|\bControl\b/,
  de: /Strg|Steuerung|Taste|Pfeil/i,
  es: /tecla|flecha|\bintro\b|\bcontrol\b|\barriba\b/i,
  fr: /touche|flèche|Échap|\bcontr[ôo]le\b|\bhaut\b/i,
  it: /\btast[oi]\b|frecc|\bcontrol(?:lo)?\b|\bsu\b/i,
  ja: /キー|矢印|エスケープ|エンター|コントロール/,
  ko: /키|화살표|이스케이프|엔터|컨트롤/,
  'pt-BR': /tecla|\bsetas?\b|\bcontrol\b|\bcima\b/i,
  'zh-CN': /键|箭头|向上|控制/,
};
/* A take-back named in each locale's own words, with each locale's Control
   spelled out and its Up used alone, which the key-name checks above must
   catch wherever a translation puts it in taken_back. */
const PLANTED_KEY_NAMES: Record<SupportedLocale, readonly string[]> = {
  en: ['after Control+P', 'after Up', 'with the Up arrow'],
  de: ['mit Strg+P', 'mit Steuerung+P', 'mit der Pfeiltaste nach oben'],
  es: ['con Control+P', 'con Arriba', 'con la flecha arriba'],
  fr: ['après Contrôle+P', 'après Haut', 'avec la flèche du haut'],
  it: ['con Control+P', 'con Controllo+P', 'con Su', 'con la freccia su'],
  ja: ['コントロール+P で', '上矢印で', '上キーで'],
  ko: ['컨트롤+P로', '위쪽 화살표로', '위쪽 키로'],
  'pt-BR': ['com Control+P', 'com a seta para cima', 'com Cima'],
  'zh-CN': ['按向上后', '按上键后', '按控制+P 后'],
};
/* input_not_clear and the screen words never ask for Esc, which leaves vim's
   insert mode and stops a working writer's turn, and pressed twice on an
   empty input opens the rewind list, or for Ctrl+C, which exits Claude Code
   when pressed twice, however a locale writes either. */
const UNSAFE_CLEAR_KEYS = /\besc(?:ape)?\b|[ée]chap|エスケープ|이스케이프|(?:ctrl|strg|control)\s*[+-]\s*c\b/iu;
/* Each locale's way to name Esc or Ctrl+C, which UNSAFE_CLEAR_KEYS must
   catch wherever a translation puts it. */
const PLANTED_UNSAFE_KEYS: Record<SupportedLocale, readonly string[]> = {
  en: ['Or press Esc twice.', 'Or press Ctrl+C.', 'Or press Ctrl-C.'],
  de: ['Oder drücken Sie zweimal Strg+C.', 'Oder drücken Sie Esc.'],
  es: ['O pulsa esc esc.', 'O pulsa Control+C.'],
  fr: ['Ou appuyez deux fois sur Echap.', 'Ou appuyez sur Échap.', 'Ou faites Ctrl+C.'],
  it: ['Oppure premi Ctrl-C.', 'Oppure premi Esc.'],
  ja: ['または Esc を 2 回押してください。', 'またはエスケープを押してください。', 'または Ctrl+C を押してください。'],
  ko: ['또는 Esc를 두 번 누르세요.', '또는 이스케이프를 누르세요.', '또는 Ctrl+C를 누르세요.'],
  'pt-BR': ['Ou pressione Esc duas vezes.', 'Ou pressione Ctrl+C.'],
  'zh-CN': ['或按两次 Esc。', '或按 Ctrl+C。'],
};

/* German addresses the user with Sie (docs/i18n/glossary.md): no du, no
   dein, and no du imperative, with its -e or without, as the Factory's
   words used them. A stem that is also a German noun, as Start, Antwort,
   Versuch or Speicher, counts only with its -e. JavaScript's \b reads ß
   and umlauts as word ends, so letters bound each form instead, with digits
   and _, so a variable's name such as CLAUDE_CONFIG_DIR says no dir. */
const GERMAN_DU_FORMS = [
  'du', 'dich', 'dir', 'dein\\p{L}*', 'schlie(?:ß|ss)e?', 'drücke?', 'schicke?', 'prüfe?', 'lösche?', 'markiere?', 'wähle?', 'klicke?',
  'hole?', 'füge?', 'entferne?', 'kopiere?', 'gehe?', 'mache?', 'bestätige?', 'setze?', 'behalte?', 'öffne', 'tippe', 'warte',
  'ändere', 'erledige', 'speichere', 'versuche', 'leere', 'sende', 'starte', 'antworte', 'beantworte',
];
const GERMAN_DU = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${GERMAN_DU_FORMS.join('|')})(?![\\p{L}\\p{N}_])`, 'iu');
/* The du forms the German tray said before it took Sie, which GERMAN_DU must
   catch, and Sie forms it must pass. */
const PLANTED_DU = [
  'Schließ in Start work Menüs und Dialoge', 'drück Ctrl+U mindestens einmal', 'schick eine Nachricht', 'Sende dann neu.',
  'Prüf zuerst seinen Tab', 'Deine Notizen sind wieder in der Ablage.', 'wartet auf deine Antwort', 'Antworte, dann sende',
  'lösch sie und behalte deinen Entwurf', 'Setze diesen Agenten fort', 'Versuche es erneut', 'Öffne die Anfrage erneut',
  'Wähle zuerst ein Repository aus', 'Leere sie', 'Starte Start work neu',
  'Markiere Text auf der Seite und drücke h zum Hervorheben oder n für eine Notiz.', 'Starte, sobald er inaktiv ist.',
  'Klicke auf Agent fortsetzen', 'Warte, bis er inaktiv ist', 'Ändere den Hook', 'Erledige einige im Tab', 'Speichere zuerst',
  'Prüfe die Datei', 'Lösche sie', 'Schließe den Dialog', 'Wähle Worktree', 'Hole sie zurück', 'Öffne die Anfrage',
];
const PLANTED_SIE = [
  'Schließen Sie in Start work Menüs und Dialoge', 'Drücken Sie G und A', 'schicken Sie eine Nachricht', 'Senden Sie dann neu.',
  'Ihre Notizen', 'Cowork startete neu', 'Ablage-Sendungen', 'Starten Sie Start work neu', 'Setzen Sie fort', 'Leeren Sie sie',
  'Markieren Sie Text auf der Seite und drücken Sie h zum Hervorheben oder n für eine Notiz.', 'Starten Sie, sobald er inaktiv ist.',
  'Start hält ihn an', 'wartet auf Ihre Antwort', 'Erneuter Versuch', 'im Speicher', 'Klicken Sie auf „Agent fortsetzen“',
  'Ändern Sie den Hook', 'Erledigen Sie einige', 'Zurück in die Ablage',
  'setzen Sie CLAUDE_CONFIG_DIR in Ihrer Shell auf einen anderen Ordner',
];

describe('the German tray’s address', () => {
  it('catches every du form the tray used, and passes Sie', () => {
    for (const planted of PLANTED_DU) expect(planted, planted).toMatch(GERMAN_DU);
    for (const planted of PLANTED_SIE) expect(planted, planted).not.toMatch(GERMAN_DU);
  });

  it('says Sie in every German Factory string, the tray’s, the folder’s and Start’s refusals among them', async () => {
    const catalog = (await import('../../../../shared/i18n/locales/de/factory.json')).default as Record<string, unknown>;
    const strings = (node: unknown, at: string): [string, string][] => typeof node === 'string' ? [[at, node]]
      : Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => strings(value, `${at}.${key}`));
    const library = (await import('../../../../shared/i18n/locales/de/factoryLibrary.json')).default;
    const said = [
      ...strings(catalog, 'factory'),
      ...strings(library.traySent, 'factoryLibrary.traySent'),
      ...strings(library.trayDelivery, 'factoryLibrary.trayDelivery'),
    ];
    expect(said.filter(([at]) => /^factory\.(?:tray|worktree|launch\.refusals)\./.test(at)).length).toBeGreaterThan(140);
    expect(said.filter(([, words]) => GERMAN_DU.test(words))).toEqual([]);
  });
});

/* pt-BR says "a branch", as factory-m0's branch words do ("Nome da
   branch", "criar a branch"): a feminine article, contraction, pronoun or
   adjective right before it, and no masculine one. */
const FEMININE_BRANCH = /(?<![\p{L}])(?:a|da|na|pela|uma|desta|dessa|nesta|nessa|esta|essa|sua|própria)\s+branch/iu;
const MASCULINE_BRANCH = /(?<![\p{L}])(?:o|do|no|pelo|um|deste|desse|neste|nesse|este|esse|seu|próprio)\s+branch/iu;

describe('the pt-BR words for a branch’s folder', () => {
  it('tells a feminine branch from a masculine one', () => {
    for (const planted of ['na pasta desta branch', 'a pasta da branch', 'sua própria branch', 'Nome da branch']) {
      expect(planted, planted).toMatch(FEMININE_BRANCH);
      expect(planted, planted).not.toMatch(MASCULINE_BRANCH);
    }
    for (const planted of ['na pasta deste branch', 'a pasta do seu branch', 'o branch base', 'um branch']) {
      expect(planted, planted).toMatch(MASCULINE_BRANCH);
      expect(planted, planted).not.toMatch(FEMININE_BRANCH);
    }
  });

  it('says “a branch”, factory-m0’s gender, in every tray string and in its own branch words', async () => {
    const catalog = await factoryCatalog('pt-BR');
    const strings = (node: unknown, at: string): [string, string][] => typeof node === 'string' ? [[at, node]]
      : Object.entries(node as Record<string, unknown>).flatMap(([key, value]) => strings(value, `${at}.${key}`));
    const tray = strings(catalog.tray, 'tray').filter(([, words]) => /branch/i.test(words));
    expect(tray.map(([at]) => at).sort()).toEqual(['tray.reasons.writer_paused']);
    for (const [at, words] of tray) {
      expect(words, at).toMatch(FEMININE_BRANCH);
      expect(words, at).not.toMatch(MASCULINE_BRANCH);
    }
    /* The Start check's folder words (WorktreeCheck) keep factory-m0's own text. */
    for (const key of ['busy', 'idle', 'resumeHolder']) expect(catalog.worktree[key], key).toMatch(/pasta desta branch/);
  });
});

describe('the tray’s newer reasons', () => {
  afterEach(async () => { await changeLocale('en'); });

  it.each(SUPPORTED_LOCALES)('names each step of input_not_clear in %s, and no unsafe key', async locale => {
    const words = (await factoryCatalog(locale)).tray.reasons.input_not_clear;
    const phrases = PHRASES[locale];
    expect(words.startsWith(phrases.notSent)).toBe(true);
    for (const phrase of ['{agent}', phrases.menu, phrases.clear, phrases.shellMode, phrases.message, phrases.vim, phrases.again]) {
      expect(words).toContain(phrase);
    }
    expect(words).not.toMatch(UNSAFE_CLEAR_KEYS);
  });

  it.each(SUPPORTED_LOCALES)('names what the screen check saw and its step in %s, and no unsafe key', async locale => {
    const screen = (await factoryCatalog(locale)).tray.screen;
    const phrases = PHRASES[locale];
    expect(Object.keys(screen).sort()).toEqual([
      'hostGone', 'insertUnseen', 'interruptingEnter', 'menuOrDialog', 'mirrorDropped', 'mode', 'noMirror', 'otherWords',
      'promptHooks', 'unread', 'unrecognized',
    ]);
    for (const [kind, words] of Object.entries(screen) as [ScreenWords, string][]) {
      expect(words.startsWith(phrases.notSent)).toBe(true);
      for (const phrase of ['{agent}', ...phrases.screen[kind]]) expect(words).toContain(phrase);
      expect(words).not.toMatch(UNSAFE_CLEAR_KEYS);
    }
  });

  it.each(SUPPORTED_LOCALES)('names what Cowork can’t tell and the step that ends it in %s, and no unsafe key', async locale => {
    const { watch } = (await factoryCatalog(locale)).tray;
    const phrases = PHRASES[locale];
    expect(Object.keys(watch).sort()).toEqual(['hooks', 'restarted', 'restartedAsk', 'restartedWorking']);
    for (const [kind, words] of Object.entries(watch) as [WatchWords, string][]) {
      expect(words.startsWith(phrases.notSent)).toBe(true);
      for (const phrase of ['{agent}', ...phrases.watch[kind]]) expect(words).toContain(phrase);
      expect(words).not.toMatch(UNSAFE_CLEAR_KEYS);
    }
  });

  it.each(SUPPORTED_LOCALES)('names what a stop left in the input and its steps in %s, and no unsafe key', async locale => {
    const { stopped } = (await factoryCatalog(locale)).tray;
    const phrases = PHRASES[locale];
    expect(Object.keys(stopped).sort()).toEqual(['cleared', 'leftover']);
    for (const [kind, words] of Object.entries(stopped) as [StoppedWords, string][]) {
      expect(words.startsWith(phrases.notSent)).toBe(true);
      for (const phrase of ['{agent}', ...phrases.stopped[kind]]) expect(words).toContain(phrase);
      expect(words).not.toMatch(UNSAFE_CLEAR_KEYS);
    }
  });

  /* In vim the key counter reads G and A as text in the input, so a step
     that says "until the input is empty" alone lets the user skip Ctrl+U on
     an input that was already empty, and the counter holds the next send. */
  it.each(SUPPORTED_LOCALES)('asks in %s for Ctrl+U at least once in each step that empties the input in vim', async locale => {
    const { reasons, screen: screenWords, stopped } = (await factoryCatalog(locale)).tray;
    for (const words of [reasons.input_not_clear, screenWords.mode, screenWords.insertUnseen, screenWords.otherWords, stopped.leftover]) {
      expect(words).toMatch(PHRASES[locale].atLeastOnce);
    }
  });

  it.each(SUPPORTED_LOCALES)('asks in %s to empty a shell line before the Backspace that leaves shell mode', async locale => {
    const { mode } = (await factoryCatalog(locale)).tray.screen;
    const [empty, backspace] = PHRASES[locale].modeOrder;
    expect(mode.indexOf(empty)).toBeGreaterThan(-1);
    expect(mode.indexOf(backspace)).toBeGreaterThan(mode.indexOf(empty));
  });

  it.each(SUPPORTED_LOCALES)('names the step that releases needs_you and no_input_state in %s', async locale => {
    const { needs_you: needsYou, no_input_state: noInputState } = (await factoryCatalog(locale)).tray.reasons;
    const phrases = PHRASES[locale];
    for (const [words, steps] of [[needsYou, phrases.needsYou], [noInputState, phrases.noInputState]] as const) {
      expect(words.startsWith(phrases.notSent)).toBe(true);
      for (const phrase of ['{agent}', ...steps]) expect(words).toContain(phrase);
      expect(words).not.toMatch(UNSAFE_CLEAR_KEYS);
    }
  });

  /* The ask card announces an open ask as "{agent} needs you" (asks.needsYou),
     so the tray says the writer waits on the user in the same words. */
  it.each(SUPPORTED_LOCALES)('says needs_you in %s in the ask card’s own words in the Notes tab', async locale => {
    const catalog = await factoryCatalog(locale);
    expect(catalog.tray.reasons.needs_you).toContain(catalog.asks.needsYou);
    expect(catalog.tray.watch.restartedAsk).toContain(catalog.asks.needsYou);
  });

  it.each(SUPPORTED_LOCALES)('says in %s that the writer’s terminal is gone for tab_gone', async locale => {
    const catalog = await factoryCatalog(locale);
    const phrases = PHRASES[locale];
    expect(catalog.tray.reasons.tab_gone.startsWith(phrases.notSent)).toBe(true);
    expect(catalog.tray.reasons.tab_gone).toContain(phrases.tabGone);
  });

  it.each(SUPPORTED_LOCALES)('names taken_back_by_user’s return and its risk in %s, and no “not sent”', async locale => {
    const catalog = await factoryCatalog(locale);
    const words = catalog.tray.reasons.taken_back_by_user;
    const phrases = PHRASES[locale];
    for (const phrase of phrases.tookBack) expect(words).toContain(phrase);
    expect(words.toLocaleLowerCase(locale)).not.toContain(phrases.notSent.toLocaleLowerCase(locale));
    if (locale === 'en') {
      expect(words).toBe('You took these notes back from {agent}. If {agent} already read Cowork’s message, it may get them twice.');
      expect(catalog.tray.sent.takeBack).toBe('Back to tray');
    }
  });

  /* Claude Code keeps a prompt a UserPromptSubmit hook stopped in the
     writer's conversation, so the writer may act on the notes, and Cowork
     typed and entered the message, so the words never say "not sent". */
  it.each(SUPPORTED_LOCALES)('says in %s that a hook stopped the writer before it answered, in the one key the Notes tab and the Sent row share', async locale => {
    const catalog = await factoryCatalog(locale);
    const phrases = PHRASES[locale];
    const words = catalog.tray.reasons.stopped_by_hook;
    expect(catalog.tray.sent).not.toHaveProperty('stoppedByHook');
    for (const phrase of ['{agent}', ...phrases.stoppedByHook]) expect(words).toContain(phrase);
    expect(words.toLocaleLowerCase(locale)).not.toContain(phrases.notSent.toLocaleLowerCase(locale));
    expect(words).not.toMatch(UNSAFE_CLEAR_KEYS);
    if (locale === 'en') expect(words).not.toMatch(/didn’t get|change that hook/i);
  });

  it.each(SUPPORTED_LOCALES)('points open_sends_limit to Resolve or Back to tray under Sent in the Comments and notes card in %s', async locale => {
    const catalog = await factoryCatalog(locale);
    const pageView = await pageViewCatalog(locale);
    const words = catalog.tray.reasons.open_sends_limit;
    const phrases = PHRASES[locale];
    expect(words.startsWith(phrases.notSent)).toBe(true);
    expect(words).not.toMatch(/Sent tab/);
    for (const phrase of ['{agent}', catalog.tray.sentTab, pageView.comments, catalog.tray.sent.resolve, catalog.tray.sent.takeBack,
      ...phrases.openSendsLimit]) {
      expect(words).toContain(phrase);
    }
  });

  it.each(SUPPORTED_LOCALES)('names writer_paused’s hold, Resume agent’s own label and the wait in %s', async locale => {
    const catalog = await factoryCatalog(locale);
    const words = catalog.tray.reasons.writer_paused;
    const phrases = PHRASES[locale];
    expect(words.startsWith(phrases.notSent)).toBe(true);
    for (const phrase of ['{agent}', catalog.worktree.resume, ...phrases.writerPaused]) expect(words).toContain(phrase);
    expect(words).not.toMatch(UNSAFE_CLEAR_KEYS);
  });

  it.each(SUPPORTED_LOCALES)('catches Esc and Ctrl+C in %s, however the locale writes them', locale => {
    for (const planted of PLANTED_UNSAFE_KEYS[locale]) expect(planted).toMatch(UNSAFE_CLEAR_KEYS);
  });

  it.each(SUPPORTED_LOCALES)('hedges taken_back and not_delivered in %s, names each cause, and claims no key and no “not sent”', async locale => {
    const { taken_back: takenBack, not_delivered: notDelivered } = (await factoryCatalog(locale)).tray.reasons;
    const phrases = PHRASES[locale];
    for (const phrase of ['{agent}', phrases.hedge, phrases.cameBack, phrases.turnStopped, phrases.notesBack]) {
      expect(takenBack).toContain(phrase);
    }
    expect(takenBack).not.toMatch(SHOWN_KEY_NAMES);
    expect(takenBack).not.toMatch(KEY_NAMES[locale]);
    for (const phrase of ['{agent}', phrases.hedge, phrases.session, phrases.lostTrack, phrases.lookFirst, phrases.ifOpen,
      phrases.onlyIfAbsent]) {
      expect(notDelivered).toContain(phrase);
    }
    for (const words of [takenBack, notDelivered]) {
      expect(words.toLocaleLowerCase(locale)).not.toContain(phrases.notSent.toLocaleLowerCase(locale));
    }
  });

  it.each(SUPPORTED_LOCALES)('names not_delivered’s causes on its Sent row in %s, with the notes back and no step', async locale => {
    const row = (await factoryCatalog(locale)).tray.sent.notDelivered;
    const phrases = PHRASES[locale];
    for (const phrase of ['{agent}', phrases.hedge, phrases.session, phrases.lostTrack, phrases.notesBack]) expect(row).toContain(phrase);
    expect(row).not.toContain(phrases.onlyIfAbsent);
    expect(row.toLocaleLowerCase(locale)).not.toContain(phrases.notSent.toLocaleLowerCase(locale));
  });

  it.each(SUPPORTED_LOCALES)('catches a key named in %s’s own words in taken_back', locale => {
    for (const planted of PLANTED_KEY_NAMES[locale]) {
      expect(planted, planted).toMatch(new RegExp(`${KEY_NAMES[locale].source}|${SHOWN_KEY_NAMES.source}`, KEY_NAMES[locale].flags));
    }
  });

  it.each(SUPPORTED_LOCALES)('reads input_not_clear and not_delivered in %s, with the agent’s name and no Send anyway', async locale => {
    const catalog = await factoryCatalog(locale);
    const title = await writerTitle(locale);
    sidecar({
      notes: [RUNS],
      returned: { send_id: 's0', agent_name: 'build-1', reason: 'not_delivered', returned_at: '2026-12-05T22:00:00Z', note_count: 1 },
    });
    traySend.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'input_not_clear', staleNoteIds: [] });
    const view = await show();
    await openTray();
    await act(async () => { await changeLocale(locale); });
    const panel = within(document.querySelector<HTMLElement>('[data-tray]')!);
    const words = (reason: string) => catalog.tray.reasons[reason].replaceAll('{agent}', title);
    expect(catalog.tray.reasons.not_delivered).toContain('{agent}');
    expect(catalog.tray.reasons.input_not_clear).toContain('{agent}');
    expect(panel.getByText(asRead(words('not_delivered')))).toBeInTheDocument();
    readerPane(view.container).focus();
    fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
    await settle();
    expect(panel.getByText(asRead(words('input_not_clear')))).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: catalog.tray.sendAnyway })).toBeNull();
  });

  it.each(SUPPORTED_LOCALES.flatMap(locale => SCREEN_HOLDS.map(([blocker, kind]) => [locale, blocker, kind] as const)))(
    'reads a send the screen check held in %s, for %s, with its words and no Send anyway', async (locale, blocker, kind) => {
      const catalog = await factoryCatalog(locale);
      const title = await writerTitle(locale);
      sidecar({ notes: [RUNS] });
      traySend.mockResolvedValue({
        kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'input_not_clear', staleNoteIds: [], detail: 'screen',
        screen: blocker,
      });
      const view = await show();
      await openTray();
      await act(async () => { await changeLocale(locale); });
      const panel = within(document.querySelector<HTMLElement>('[data-tray]')!);
      readerPane(view.container).focus();
      fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
      await settle();
      const words = (kind ? catalog.tray.screen[kind] : catalog.tray.reasons.input_not_clear).replaceAll('{agent}', title);
      expect(panel.getByRole('status').textContent).toBe(words);
      expect(panel.queryByRole('button', { name: catalog.tray.sendAnyway })).toBeNull();
    });

  it.each(SUPPORTED_LOCALES)('reads the watch and stop words in %s, with the agent’s name and the Agents row’s cause', async locale => {
    const catalog = await factoryCatalog(locale);
    const title = await writerTitle(locale);
    const cause = (await agentsCatalog(locale)).watch.causes.trust_declined;
    sidecar({ notes: [RUNS] });
    const returned = { kind: 'returned', sendId: 's1', agentName: 'build-1', staleNoteIds: [] } as const;
    traySend.mockResolvedValueOnce({ ...returned, reason: 'no_input_state' })
      .mockResolvedValueOnce({ ...returned, reason: 'input_not_clear', detail: 'stopped', leftover: true })
      .mockResolvedValueOnce({ ...returned, reason: 'not_delivered', detail: 'stopped' });
    const view = await show({ inbox: snapshot('idle', 'agent_list', 'claude_code', 'trust_declined') });
    await openTray();
    await act(async () => { await changeLocale(locale); });
    const panel = within(document.querySelector<HTMLElement>('[data-tray]')!);
    const words = (text: string) => text.replaceAll('{agent}', title);
    async function send() {
      readerPane(view.container).focus();
      fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
      await settle();
    }
    await send();
    expect(panel.getByRole('status').textContent).toBe(words(catalog.tray.watch.hooks).replace('{cause}', cause));
    view.again({ inbox: snapshot('idle', 'agent_list', 'claude_code', 'sidecar_restarted') });
    await settle();
    expect(panel.getByRole('status').textContent).toBe(words(catalog.tray.watch.restarted));
    view.again({ inbox: snapshot('needs_you', 'agent_list', 'claude_code', 'sidecar_restarted') });
    await settle();
    expect(panel.getByRole('status').textContent).toBe(words(catalog.tray.watch.restartedAsk));
    view.again({ inbox: snapshot('working', 'agent_list', 'claude_code', 'sidecar_restarted') });
    await settle();
    expect(panel.getByRole('status').textContent).toBe(words(catalog.tray.watch.restartedWorking));
    await send();
    expect(panel.getByRole('status').textContent).toBe(words(catalog.tray.stopped.leftover));
    await send();
    expect(panel.getByRole('status').textContent).toBe(words(catalog.tray.stopped.cleared));
  });

  it.each(SUPPORTED_LOCALES)('holds a send to a paused writer in %s with writer_paused’s words', async locale => {
    const catalog = await factoryCatalog(locale);
    const title = await writerTitle(locale);
    worktreeAuthority.mockResolvedValue(FROZEN);
    sidecar({ notes: [RUNS] });
    const view = await show();
    await openTray();
    await act(async () => { await changeLocale(locale); });
    const panel = within(document.querySelector<HTMLElement>('[data-tray]')!);
    readerPane(view.container).focus();
    fireEvent.keyDown(readerPane(view.container), { key: 'Enter', metaKey: true });
    await settle();
    expect(traySend).not.toHaveBeenCalled();
    expect(panel.getByRole('status').textContent).toBe(catalog.tray.reasons.writer_paused.replaceAll('{agent}', title));
  });

  it.each(SUPPORTED_LOCALES)('reads taken_back in %s in the Notes tab and on the send’s row in the Sent tab', async locale => {
    const catalog = await factoryCatalog(locale);
    const title = await writerTitle(locale);
    sidecar({
      notes: [RUNS],
      returned: { send_id: 's1', agent_name: 'build-1', reason: 'taken_back', returned_at: new Date().toISOString(), note_count: 1 },
    });
    await show();
    await openTray();
    await act(async () => { await changeLocale(locale); });
    const panel = within(document.querySelector<HTMLElement>('[data-tray]')!);
    const words = catalog.tray.reasons.taken_back.replaceAll('{agent}', title);
    expect(catalog.tray.reasons.taken_back).toContain('{agent}');
    expect(panel.getByRole('status').textContent).toBe(words);
    expect(panel.queryByRole('button', { name: catalog.tray.sendAnyway })).toBeNull();
    fireEvent.click(panel.getByRole('button', { name: `${catalog.tray.sentTab} 1` }));
    expect(sentList().getByRole('listitem')).toHaveTextContent(asRead(words));
  });
});

describe('a send the user takes back', () => {
  const TAKEN_BACK = 'Build may not have read Cowork’s message: it came back into the input, or the turn stopped '
    + 'before Build acted on it. Your notes are back in the tray.';
  const NEXT_STEP = 'Build reads it at its next step';

  /* Desktop main types the send while the writer works, so it waits in
     Claude Code's queue. The user's Up then takes it back into the input,
     and the sidecar returns the send with taken_back and its tray_send.changed
     reaches the page. `sendsStatus` answers the sends read after the return. */
  async function takeBack(sendsStatus = 200) {
    const state = sidecar({ notes: [RUNS], carried: { s1: [RUNS] } });
    traySend.mockImplementation(async () => {
      state.notes = [];
      state.sends = [sendRow('s1', 'next_step', 0, { note_count: 1 })];
      return { kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'next_step' };
    });
    const view = await show({ inbox: snapshot('working') });
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByText(NEXT_STEP)).toBeInTheDocument();
    state.notes = [RUNS];
    state.sends = [sendRow('s1', 'returned', 0, { note_count: 1, reason: 'taken_back' })];
    state.returned = { send_id: 's1', agent_name: 'build-1', reason: 'taken_back', returned_at: new Date().toISOString(), note_count: 1 };
    state.sendsStatus = sendsStatus;
    view.again({ changed: 1 });
    await settle();
    return { state, view, panel };
  }

  it('shows the send as taken back in the Sent tab, and the notes back in the Notes tab with the same words', async () => {
    const { panel } = await takeBack();
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(panel.queryByText(NEXT_STEP)).toBeNull();
    const row = sentList().getByRole('listitem');
    expect(row).toHaveAttribute('data-send-id', 's1');
    expect(row).toHaveAttribute('data-returned', 'taken_back');
    expect(row).toHaveTextContent(/^To Build· 1 notejust now/);
    expect(row).toHaveTextContent(TAKEN_BACK);
    expect(within(row).queryByRole('button', { name: 'Resolve' })).toBeNull();
    expect(trayCounts().notes).toBe(1);
    foldSent();
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(panel.getByRole('status')).toHaveTextContent(TAKEN_BACK);
    expect(panel.queryByRole('button', { name: 'Send anyway' })).toBeNull();
  });

  it('shows and counts the send once when the sends read after the return fails, with no Resolve', async () => {
    const { panel } = await takeBack(503);
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'true');
    const row = sentList().getByRole('listitem');
    expect(row).toHaveAttribute('data-send-id', 's1');
    expect(row).toHaveTextContent(TAKEN_BACK);
    expect(panel.queryByText(NEXT_STEP)).toBeNull();
    expect(panel.queryByRole('button', { name: 'Resolve' })).toBeNull();
  });

  it('lists a send taken back while the next send from the page is in flight below that send, as the sends list holds it', async () => {
    const state = sidecar({ notes: [RUNS], sends: [sendRow('s0', 'next_step', 1, { note_count: 1 })], carried: { s0: [PART] } });
    const typing = later<TraySendOutcome>();
    traySend.mockReturnValue(typing.promise);
    const view = await show({ inbox: snapshot('working') });
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    /* While Cowork types the next send, the user's Up takes the earlier one
       back, and the sidecar returns its note to the tray. The next send
       carries a different note, so the sends list holds the earlier one. */
    state.notes = [PART];
    state.sends = [sendRow('s0', 'returned', 1, { note_count: 1, reason: 'taken_back' }), sendRow('s1', 'sending', 0, { note_count: 1 })];
    state.returned = { send_id: 's0', agent_name: 'build-1', reason: 'taken_back', returned_at: new Date().toISOString(), note_count: 1 };
    view.again({ changed: 1 });
    await settle();
    fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
    const ids = () => sentList().getAllByRole('listitem').map(row => row.dataset.sendId);
    expect(ids()).toEqual(['s1', 's0']);
    expect(sentList().getAllByRole('listitem')[1]).toHaveTextContent(TAKEN_BACK);
    expect(panel.getAllByText(TAKEN_BACK)).toHaveLength(1);
    state.sends = [state.sends[0], sendRow('s1', 'typed', 0, { note_count: 1 })];
    await act(async () => { typing.settle({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' }); });
    await settle();
    expect(ids()).toEqual(['s1', 's0']);
    expect(sentList().getAllByRole('listitem')[1]).toHaveTextContent(TAKEN_BACK);
  });

  it('hides the return the notes list names while the next send from the page is in flight, when the sends list lacks its send', async () => {
    const state = sidecar({ notes: [RUNS] });
    const typing = later<TraySendOutcome>();
    traySend.mockReturnValue(typing.promise);
    const view = await show({ inbox: snapshot('working') });
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    /* Another window's send s0 comes back to the tray while every sends
       read here fails, so the sends list from before s0 lacks it while the
       notes list names its return. */
    state.notes = [PART];
    state.carried = { s0: [PART] };
    state.sends = [sendRow('s0', 'returned', 1, { note_count: 1, reason: 'taken_back' })];
    state.returned = { send_id: 's0', agent_name: 'build-1', reason: 'taken_back', returned_at: new Date().toISOString(), note_count: 1 };
    state.sendsStatus = 503;
    view.again({ changed: 1 });
    await settle();
    expect(panel.queryByRole('button', { name: /^Sent/ })).toBeNull();
    expect(panel.queryByText(TAKEN_BACK)).toBeNull();
    await act(async () => { typing.settle({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' }); });
    await settle();
    expect(sentList().getAllByRole('listitem')[0]).toHaveAttribute('data-send-id', 's0');
    expect(sentList().getAllByRole('listitem')[0]).toHaveTextContent(TAKEN_BACK);
  });

  it('keeps the row hidden after a send that started while the notes list named the return, though a note it gave back stays', async () => {
    /* The taken-back send carried two notes. The page changed since, so the
       next send takes only the one the reader still finds, and the sidecar
       keeps naming the taken-back send for the note it held back. */
    const state = sidecar({
      notes: [RUNS, CHANGED],
      returned: { send_id: 's1', agent_name: 'build-1', reason: 'taken_back', returned_at: new Date().toISOString(), note_count: 1 },
    });
    traySend.mockImplementation(async () => {
      state.notes = [CHANGED];
      state.sends = [sendRow('s2', 'typed', 0, { note_count: 1 })];
      return { kind: 'typed', sendId: 's2', agentName: 'build-1', state: 'typed' };
    });
    await show();
    const panel = await openTray();
    expect(panel.getByRole('status')).toHaveTextContent(TAKEN_BACK);
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(traySend.mock.calls[0][0].notes.map(sent => sent.note_id)).toEqual(['n1']);
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(sentList().getByRole('listitem')).toHaveAttribute('data-send-id', 's2');
    expect(panel.queryByText(TAKEN_BACK)).toBeNull();
    foldSent();
    expect(panel.queryByText(TAKEN_BACK)).toBeNull();
  });

  it('lists the send as open when the sends list holds it open and the tray no longer shows its return', async () => {
    /* The notes list names s1's return when the next send starts, so the tray
       hides that return from then on. The user then submits the message that
       came back into the input, the sidecar reads s1 again, and the notes read
       after that fails, so the notes list still names s1. The Sent tab shows
       s1 as the sends list holds it, so the send never drops out of the tray. */
    const state = sidecar({
      notes: [RUNS, CHANGED],
      returned: { send_id: 's1', agent_name: 'build-1', reason: 'taken_back', returned_at: new Date().toISOString(), note_count: 1 },
    });
    traySend.mockImplementation(async () => {
      state.notes = [CHANGED];
      state.sends = [sendRow('s2', 'typed', 0, { note_count: 1 })];
      return { kind: 'typed', sendId: 's2', agentName: 'build-1', state: 'typed' };
    });
    const view = await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'true');
    state.notes = [];
    state.returned = null;
    state.notesStatus = 503;
    state.sends = [sendRow('s1', 'read', 1, { note_count: 2, read_at: new Date().toISOString() }), state.sends[0]];
    view.again({ changed: 1 });
    await settle();
    expect(sentList().getAllByRole('listitem').map(row => row.dataset.sendId)).toEqual(['s2', 's1']);
    expect(panel.getByText('Build is working on your notes')).toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'Sent 2' })).toBeInTheDocument();
    expect(panel.queryByText(TAKEN_BACK)).toBeNull();
  });

  it('drops the row and the words once the user submits the message after all and the sidecar reads the send', async () => {
    const { state, view, panel } = await takeBack();
    state.notes = [];
    state.sends = [sendRow('s1', 'read', 0, { note_count: 1, read_at: new Date().toISOString() })];
    state.returned = null;
    view.again({ changed: 2 });
    await settle();
    expect(panel.queryByText(TAKEN_BACK)).toBeNull();
    expect(panel.getByRole('listitem')).toHaveTextContent(/Build is working on your notes/);
    foldSent();
    expect(panel.getByText('No notes yet.')).toBeInTheDocument();
    expect(panel.queryByRole('status')).toBeNull();
  });

  it('drops the row once the next send from the page takes the notes, even when the notes read after it fails', async () => {
    const { state, panel } = await takeBack();
    traySend.mockImplementation(async () => {
      state.notes = [];
      state.notesStatus = 503;
      state.sends = [sendRow('s2', 'typed', 0, { note_count: 1 })];
      return { kind: 'typed', sendId: 's2', agentName: 'build-1', state: 'typed' };
    });
    foldSent();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(sentList().getByRole('listitem')).toHaveAttribute('data-send-id', 's2');
    expect(panel.queryByText(TAKEN_BACK)).toBeNull();
  });

  it('shows the send’s row for a not_delivered return the notes list names, with its words', async () => {
    sidecar({
      notes: [RUNS],
      returned: { send_id: 's1', agent_name: 'build-1', reason: 'not_delivered', returned_at: new Date().toISOString(), note_count: 1 },
    });
    await show();
    const panel = await openTray();
    expect(panel.getByRole('status')).toHaveTextContent(LOST);
    fireEvent.click(panel.getByRole('button', { name: 'Sent 1' }));
    expect(panel.queryByText('Nothing sent yet.')).toBeNull();
    const row = sentList().getByRole('listitem');
    expect(row).toHaveAttribute('data-send-id', 's1');
    expect(row).toHaveTextContent(/^To Build· 1 notejust now/);
    const returnedAt = row.querySelector('time')!;
    expect(returnedAt).toHaveAttribute('title', dateTitle(returnedAt.dateTime, 'en'));
    expect(row).toHaveTextContent(LOST_ROW);
    expect(row).toHaveAttribute('data-attention', '');
    expect(within(row).queryByRole('button', { name: 'Resolve' })).toBeNull();
  });

  it('shows the send’s row for a stopped_by_hook return the notes list names, in the Notes tab’s words', async () => {
    sidecar({
      notes: [RUNS],
      returned: { send_id: 's1', agent_name: 'build-1', reason: 'stopped_by_hook', returned_at: new Date().toISOString(), note_count: 1 },
    });
    await show();
    const panel = await openTray();
    expect(panel.getByRole('status').textContent).toBe(STOPPED_BY_HOOK);
    fireEvent.click(panel.getByRole('button', { name: 'Sent 1' }));
    const row = sentList().getByRole('listitem');
    expect(row).toHaveAttribute('data-send-id', 's1');
    expect(row).toHaveTextContent(/^To Build· 1 notejust now/);
    expect(row).toHaveTextContent(STOPPED_BY_HOOK);
    expect(row).toHaveAttribute('data-attention', '');
    expect(within(row).queryByRole('button')).toBeNull();
  });

  it.each(['input_not_clear', 'unsent_text', 'needs_you', 'stopped', 'writer_paused', 'open_sends_limit'] as const)(
    'shows no Sent row for a return the notes list names with %s, which held the send before Enter', async reason => {
      sidecar({
        notes: [RUNS],
        returned: { send_id: 's1', agent_name: 'build-1', reason, returned_at: new Date().toISOString(), note_count: 1 },
      });
      await show();
      const panel = await openTray();
      expect(panel.queryByRole('button', { name: /^Sent/ })).toBeNull();
      expect(sentFold()).toBeNull();
    });
});

describe('the Sent tab’s returned sends', () => {
  const words = async (key: (catalog: FactoryCatalog) => string) => key(await factoryCatalog('en')).replaceAll('{agent}', 'Build');
  const ids = () => sentList().getAllByRole('listitem').map(row => row.dataset.sendId);
  const rowOf = (id: string) =>
    sentList().getAllByRole('listitem').find(row => row.dataset.sendId === id) as HTMLElement;

  /* Four sends of one page, three of which came back for different reasons
     before the user read the tray, each with its note back in the tray, and
     one the writer still works on. The notes list names only the newest
     return. */
  function fourSends() {
    const at = new Date().toISOString();
    return sidecar({
      notes: [RUNS, PART, CHANGED],
      sends: [
        sendRow('s1', 'returned', 4, { reason: 'stopped_by_hook', note_count: 1, closed: true }),
        sendRow('s2', 'returned', 3, { reason: 'not_delivered', note_count: 1, closed: true }),
        sendRow('s3', 'read', 2, { note_count: 1, read_at: at }),
        sendRow('s4', 'returned', 1, { reason: 'taken_back', note_count: 1 }),
      ],
      carried: { s1: [RUNS], s2: [PART], s4: [CHANGED] },
      returned: { send_id: 's4', agent_name: 'build-1', reason: 'taken_back', returned_at: at, note_count: 1 },
    });
  }

  it('draws each send that came back with its own words and no buttons, among the open sends, newest first', async () => {
    fourSends();
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: 'Sent 4' }));
    expect(ids()).toEqual(['s4', 's3', 's2', 's1']);
    expect(rowOf('s4')).toHaveTextContent(await words(catalog => catalog.tray.reasons.taken_back));
    expect(rowOf('s2')).toHaveTextContent(LOST_ROW);
    expect(rowOf('s1')).toHaveTextContent(STOPPED_BY_HOOK);
    for (const id of ['s1', 's2', 's4']) {
      expect(rowOf(id)).toHaveTextContent(/^To Build· 1 note\d+ min ago/);
      expect(rowOf(id)).toHaveAttribute('data-attention', '');
      expect(within(rowOf(id)).queryByRole('button')).toBeNull();
    }
    expect(within(rowOf('s3')).getByRole('button', { name: 'Resolve' })).toBeEnabled();
    expect(trayCounts().notes).toBe(3);
  });

  /* The number beside Sent counts every row the tab lists outside Resolved,
     so five open sends and one that came back read 6, and the resolved one
     counts only under Resolved. */
  it('counts a returned send’s row beside Sent with the open sends, and the resolved one only under Resolved', async () => {
    const at = new Date().toISOString();
    sidecar({
      notes: [RUNS],
      sends: [
        sendRow('s1', 'typed', 1), sendRow('s2', 'next_step', 2), sendRow('s3', 'read', 3, { read_at: at }),
        sendRow('s4', 'answered', 4), sendRow('s5', 'finished_unanswered', 5),
        sendRow('s6', 'returned', 6, { reason: 'not_delivered', note_count: 1, closed: true }),
        sendRow('s7', 'resolved', 7, { resolved_at: at }),
      ],
      carried: { s6: [RUNS] },
    });
    await show();
    const panel = await openTray();
    expect(trayCounts()).toEqual({ notes: 1, sent: 6 });
    fireEvent.click(panel.getByRole('button', { name: 'Sent 6' }));
    const open = Array.from(sentFold().querySelector('[data-open-sends]')!.children, row => (row as HTMLElement).dataset.sendId);
    expect(open).toEqual(['s1', 's2', 's3', 's4', 's5', 's6']);
    expect(rowOf('s6')).toHaveTextContent(LOST_ROW);
    expect(panel.getByRole('button', { name: 'Resolved (1)' })).toBeInTheDocument();
  });

  it('drops a returned send’s row once the user removes its notes from the tray', async () => {
    fourSends();
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: 'Sent 4' }));
    expect(ids()).toEqual(['s4', 's3', 's2', 's1']);
    foldSent();
    fireEvent.click(panel.getByRole('button', { name: 'Remove note 1' }));
    await settle();
    fireEvent.click(panel.getByRole('button', { name: 'Sent 3' }));
    expect(ids()).toEqual(['s4', 's3', 's2']);
  });

  it('drops a returned send’s row once a newer send carries its notes, and keeps one whose notes stay', async () => {
    const state = fourSends();
    traySend.mockImplementation(async request => {
      const sent = state.notes.filter(row => request.notes.some(note => note.note_id === row.note_id));
      state.notes = state.notes.filter(row => !sent.includes(row));
      state.carried = { ...state.carried, s5: sent };
      state.sends = [...state.sends, sendRow('s5', 'typed', 0, { note_count: sent.length })];
      return { kind: 'typed', sendId: 's5', agentName: 'build-1', state: 'typed' };
    });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: 'Sent 4' }));
    expect(ids()).toEqual(['s4', 's3', 's2', 's1']);
    foldSent();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    /* The page changed under s4's note, so the send held it back. */
    expect(traySend.mock.calls[0][0].notes.map(note => note.note_id)).toEqual(['n1', 'n2']);
    expect(panel.getByRole('button', { name: 'Sent 3' })).toHaveAttribute('aria-expanded', 'true');
    expect(ids()).toEqual(['s5', 's4', 's3']);
  });

  it('keeps its own answer’s words when the sends list names the same return', async () => {
    const state = sidecar({ notes: [RUNS] });
    traySend.mockImplementation(async () => {
      const at = new Date().toISOString();
      state.sends = [sendRow('s1', 'returned', 0, { reason: 'not_delivered', note_count: 1, closed: true })];
      state.carried = { s1: [RUNS] };
      state.returned = { send_id: 's1', agent_name: 'build-1', reason: 'not_delivered', returned_at: at, note_count: 1 };
      return { kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'not_delivered', staleNoteIds: [], detail: 'stopped' };
    });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('status').textContent).toBe(await words(catalog => catalog.tray.stopped.cleared));
    fireEvent.click(panel.getByRole('button', { name: 'Sent 1' }));
    expect(sentList().getByRole('listitem')).toHaveTextContent(LOST_ROW);
  });
});

/* The labels in a Sent row's ⋯ menu. */
const moreOf = async (row: HTMLElement) => (await openMore(row)).getAllByRole('menuitem').map(item => item.textContent);

describe('Back to tray', () => {
  afterEach(async () => { await changeLocale('en'); });

  /* The Sent tab of a page with `sends`, whose s1 carries two notes the
     sidecar returns to the tray when the user takes it back. */
  async function sentWith(sends: TraySendRow[], seed: Partial<Sidecar> = {}) {
    const state = sidecar({ sends, carried: { s1: [RUNS, PART] }, ...seed });
    const view = await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
    return { state, view, panel };
  }
  const rowOf = (id: string) =>
    sentList().getAllByRole('listitem').find(row => row.dataset.sendId === id) as HTMLElement;

  it.each(['typed', 'next_step', 'read', 'answered'] as const)('offers Back to tray after Resolve on a %s send', async sendState => {
    const { panel } = await sentWith([sendRow('s1', sendState, 1, { read_at: new Date().toISOString() })]);
    const buttons = within(panel.getByRole('listitem')).getAllByRole('button');
    expect(buttons.map(button => button.textContent)).toEqual(['Resolve', 'Back to tray']);
    expect(buttons[1]).toBeEnabled();
    expect(buttons[1]).toHaveClass('btn', 'default', 'sm');
    expect(buttons[1].parentElement).toBe(buttons[0].parentElement);
    expect(buttons[1].parentElement).toHaveClass('flex', 'gap-1.5');
    expect(buttons[1].parentElement).not.toHaveClass('flex-wrap');
  });

  it('withdraws a private reply from Sent and focuses its margin thread', async () => {
    const thread = marginReplyThread('s1');
    const { panel, state } = await sentWith([sendRow('s1', 'read', 1, { thread_id: thread.thread_id })], { threads: [thread] });
    fireEvent.click(panel.getByRole('button', { name: 'Withdraw reply' }));
    const card = await screen.findByRole('article', { name: thread.anchor.quote });
    await waitFor(() => expect(card).toHaveFocus());
    expect(await within(card).findByText('You withdrew this reply. Build may already have read it.')).toBeVisible();
    expect(state.notes).toEqual([]);
  });

  it('offers no Back to tray on a send still being typed or a resolved one, nor while Cowork reconnects', async () => {
    const { view, panel } = await sentWith([
      sendRow('s1', 'sending', 0.5), sendRow('s2', 'typed', 1), sendRow('s3', 'resolved', 3, { resolved_at: new Date().toISOString() }),
    ]);
    expect(within(rowOf('s1')).queryByRole('button')).toBeNull();
    expect(within(rowOf('s2')).getByRole('button', { name: 'Back to tray' })).toBeEnabled();
    fireEvent.click(panel.getByRole('button', { name: /Resolved/ }));
    expect(within(rowOf('s3')).queryByRole('button')).toBeNull();
    view.again({ connected: false });
    await settle();
    expect(panel.queryByRole('button', { name: 'Back to tray' })).toBeNull();
  });

  it('takes the notes back, shows the Notes tab with the return first in its footer, and keeps the send in the Sent tab', async () => {
    const user = userEvent.setup();
    const { state, panel } = await sentWith([sendRow('s1', 'next_step', 1)]);
    expect(trayCounts()).toEqual({ notes: 0, sent: 1 });
    await user.click(panel.getByRole('button', { name: 'Back to tray' }));
    await settle();
    expect(state.takenBack).toEqual(['s1']);
    expectNotes(2);
    expect(notesHead()).toHaveFocus();
    const notice = panel.getByRole('status');
    expect(notice.textContent).toBe(TOOK_BACK);
    expect(notice.parentElement).toHaveClass('library-tray-footer');
    expect(notice.parentElement!.firstElementChild).toBe(notice);
    expect(panel.getByText('2 notes on this page')).toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'Sent 1' })).toBeInTheDocument();
    expect(trayCounts().notes).toBe(2);
    fireEvent.click(panel.getByRole('button', { name: 'Sent 1' }));
    const row = sentList().getByRole('listitem');
    expect(row).toHaveAttribute('data-send-id', 's1');
    expect(row).toHaveTextContent(/^To Build· 2 notes1 min ago/);
    expect(row).toHaveTextContent(TOOK_BACK);
    expect(within(row).queryByRole('button')).toBeNull();
  });

  it('keeps the row where it was among the open sends, which keep their own buttons, and counts it with them', async () => {
    const { panel } = await sentWith([sendRow('s0', 'typed', 0.5), sendRow('s1', 'read', 1), sendRow('s2', 'answered', 2)]);
    fireEvent.click(within(rowOf('s1')).getByRole('button', { name: 'Back to tray' }));
    await settle();
    fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
    expect(sentList().getAllByRole('listitem').map(row => row.dataset.sendId)).toEqual(['s0', 's1', 's2']);
    expect(rowOf('s1')).toHaveAttribute('data-returned', 'taken_back_by_user');
    expect(rowOf('s1')).toHaveAttribute('data-attention', '');
    expect(rowOf('s1')).toHaveTextContent(TOOK_BACK);
    for (const id of ['s0', 's2']) expect(rowOf(id)).not.toHaveAttribute('data-attention');
    expect(within(rowOf('s0')).getByRole('button', { name: 'Back to tray' })).toBeEnabled();
    expect(within(rowOf('s2')).getByRole('button', { name: 'Resolve' })).toBeEnabled();
    expect(panel.getByRole('button', { name: 'Sent 3' })).toBeInTheDocument();
  });

  it('moves focus after Resolve past a taken-back row to the next open send’s Resolve', async () => {
    const user = userEvent.setup();
    const { panel } = await sentWith([sendRow('s0', 'typed', 0.5), sendRow('s1', 'read', 1), sendRow('s2', 'answered', 2)]);
    fireEvent.click(within(rowOf('s1')).getByRole('button', { name: 'Back to tray' }));
    await settle();
    fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
    await user.click(within(rowOf('s0')).getByRole('button', { name: 'Resolve' }));
    await settle();
    expect(within(rowOf('s2')).getByRole('button', { name: 'Resolve' })).toHaveFocus();
  });

  it('turns the row’s Resolve and Back to tray off while the sidecar takes the send back', async () => {
    const taking = later();
    const { panel } = await sentWith([sendRow('s1', 'typed', 1)], { takeBackWait: taking.promise });
    fireEvent.click(panel.getByRole('button', { name: 'Back to tray' }));
    await settle();
    expect(panel.getByRole('button', { name: 'Back to tray' })).toBeDisabled();
    expect(panel.getByRole('button', { name: 'Resolve' })).toBeDisabled();
    await act(async () => { taking.settle(); });
    await settle();
    expectNotes(2);
  });

  it('says it couldn’t take the notes back when the sidecar refuses, stays on the Sent tab and reads the sends again', async () => {
    const { state, panel } = await sentWith([sendRow('s1', 'answered', 1)]);
    /* Another window resolved the send meanwhile, so the sidecar refuses it as no longer open. */
    state.sends = [sendRow('s1', 'resolved', 1, { resolved_at: new Date().toISOString() })];
    const reads = state.reads.sends;
    fireEvent.click(panel.getByRole('button', { name: 'Back to tray' }));
    await settle();
    expect(state.takenBack).toEqual([]);
    expect(panel.getByRole('alert')).toHaveTextContent('Couldn’t take the notes back to the tray.');
    expect(panel.getByRole('button', { name: 'Sent 0' })).toHaveAttribute('aria-expanded', 'true');
    expect(state.reads.sends).toBeGreaterThan(reads);
    expect(panel.queryByRole('button', { name: 'Back to tray' })).toBeNull();
    expect(trayCounts()).toEqual({ notes: 0, sent: 0 });
  });

  /* A key or a stop returned the send before the user pressed Back to
     tray, so the sidecar refuses it, and the reread shows the send came
     back: the alert goes, and the send's return shows as the notes list
     names it. */
  it('clears its alert once the sends read again shows the refused send came back', async () => {
    const { state, panel } = await sentWith([sendRow('s1', 'typed', 1)]);
    const at = new Date().toISOString();
    state.notes = [RUNS, PART];
    state.returned = { send_id: 's1', agent_name: 'build-1', reason: 'taken_back', returned_at: at, note_count: 1 };
    state.sends = state.sends.map(send => ({ ...send, state: 'returned', reason: 'taken_back', updated_at: at }));
    const reads = { ...state.reads };
    fireEvent.click(panel.getByRole('button', { name: 'Back to tray' }));
    await settle();
    expect(state.takenBack).toEqual([]);
    expect(state.reads.notes).toBeGreaterThan(reads.notes);
    expect(state.reads.sends).toBeGreaterThan(reads.sends);
    expect(panel.queryByRole('alert')).toBeNull();
    const row = sentList().getByRole('listitem');
    expect(row).toHaveAttribute('data-send-id', 's1');
    expect(row).toHaveAttribute('data-attention', '');
    expect(row).toHaveTextContent('Build may not have read');
    expect(trayCounts().notes).toBe(2);
  });

  /* The sends read after the refusal fails, so the Sent tab's list still
     holds the send open, but the notes read names its return: the tray
     shows the send came back, and the alert goes. */
  it('clears its alert once the tray shows the refused send returned, though the sends list still holds it open', async () => {
    const { state, panel } = await sentWith([sendRow('s1', 'typed', 1)]);
    state.takeBackStatus = 409;
    state.notes = [RUNS, PART];
    state.returned = { send_id: 's1', agent_name: 'build-1', reason: 'taken_back', returned_at: new Date().toISOString(), note_count: 2 };
    state.sendsStatus = 503;
    fireEvent.click(panel.getByRole('button', { name: 'Back to tray' }));
    await settle();
    expect(panel.queryByRole('alert')).toBeNull();
    expect(trayCounts().notes).toBe(2);
  });

  it('keeps its alert while the sends read again still lists the refused send open', async () => {
    const { state, panel } = await sentWith([sendRow('s1', 'typed', 1)]);
    state.takeBackStatus = 409;
    fireEvent.click(panel.getByRole('button', { name: 'Back to tray' }));
    await settle();
    expect(panel.getByRole('alert')).toHaveTextContent('Couldn’t take the notes back to the tray.');
    expect(within(panel.getByRole('listitem')).getByRole('button', { name: 'Back to tray' })).toBeEnabled();
  });

  it('lists a send taken back elsewhere with its words when the sends read after it fails', async () => {
    const { state, view, panel } = await sentWith([sendRow('s1', 'typed', 1)]);
    /* Another pane took s1 back, and this pane's sends read after the change fails. */
    state.notes = [RUNS, PART];
    state.returned = { send_id: 's1', agent_name: 'build-1', reason: 'taken_back_by_user', returned_at: new Date().toISOString(), note_count: 1 };
    state.sendsStatus = 503;
    view.again({ changed: 1 });
    await settle();
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'true');
    const row = sentList().getByRole('listitem');
    expect(row).toHaveAttribute('data-send-id', 's1');
    expect(row).toHaveTextContent(TOOK_BACK);
    expect(within(row).queryByRole('button')).toBeNull();
  });

  it('shows the return after Back to tray on a send the notes list named when the last Send started', async () => {
    /* s1 came back into the input earlier, so the notes list named it when
       the next Send started, and then the user submitted it after all. */
    const now = new Date().toISOString();
    const state = sidecar({
      notes: [RUNS, CHANGED], sends: [sendRow('s1', 'read', 3, { note_count: 1, read_at: now })], carried: { s1: [PART] },
      returned: { send_id: 's1', agent_name: 'build-1', reason: 'taken_back', returned_at: now, note_count: 1 },
    });
    traySend.mockImplementation(async () => {
      state.notes = [CHANGED];
      state.sends = [...state.sends, sendRow('s2', 'typed', 0, { note_count: 1 })];
      return { kind: 'typed', sendId: 's2', agentName: 'build-1', state: 'typed' };
    });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    fireEvent.click(within(rowOf('s1')).getByRole('button', { name: 'Back to tray' }));
    await settle();
    expectNotes(2);
    expect(panel.getByRole('status').textContent).toBe(TOOK_BACK);
  });

  it.each(SUPPORTED_LOCALES)('labels Back to tray and reads its return in %s, in the Notes tab and on the send’s row', async locale => {
    const catalog = await factoryCatalog(locale);
    const title = await writerTitle(locale);
    sidecar({ sends: [sendRow('s1', 'typed', 1)], carried: { s1: [RUNS] } });
    await show();
    await openTray();
    await act(async () => { await changeLocale(locale); });
    const panel = within(document.querySelector<HTMLElement>('[data-tray]')!);
    fireEvent.click(panel.getByRole('button', { name: `${catalog.tray.sentTab} 1` }));
    const buttons = within(sentList().getByRole('listitem')).getAllByRole('button');
    expect(buttons.map(button => button.textContent)).toEqual([catalog.tray.sent.resolve, catalog.tray.sent.takeBack]);
    fireEvent.click(buttons[1]);
    await settle();
    const words = catalog.tray.reasons.taken_back_by_user.replaceAll('{agent}', title);
    expectNotes(1);
    expect(panel.getByRole('status').textContent).toBe(words);
    fireEvent.click(panel.getByRole('button', { name: `${catalog.tray.sentTab} 1` }));
    expect(sentList().getByRole('listitem')).toHaveTextContent(asRead(words));
  });

  it.each(SUPPORTED_LOCALES)('says in %s that Back to tray failed', async locale => {
    const catalog = await factoryCatalog(locale);
    const state = sidecar({ sends: [sendRow('s1', 'typed', 1)] });
    await show();
    await openTray();
    await act(async () => { await changeLocale(locale); });
    const panel = within(document.querySelector<HTMLElement>('[data-tray]')!);
    fireEvent.click(panel.getByRole('button', { name: `${catalog.tray.sentTab} 1` }));
    state.takeBackStatus = 503;
    fireEvent.click(panel.getByRole('button', { name: catalog.tray.sent.takeBack }));
    await settle();
    expect(panel.getByRole('alert').textContent).toBe(catalog.tray.failures.takeBack);
  });
});

describe('the Sent tab', () => {
  async function sentTab(seed: Partial<Sidecar>, inbox: InboxSnapshot | null = snapshot('idle')) {
    const state = sidecar(seed);
    const view = await show({ inbox });
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
    return { state, view, panel };
  }

  /* A page with nothing sent shows no "Sent 0" fold, while its sends load
     or once they answer. */
  it('shows no Sent fold while the sends first load, nor once they answer with nothing sent', async () => {
    let release = noop;
    sidecar({ notes: [RUNS], sendsWait: new Promise<void>(resolve => { release = resolve; }) });
    await show();
    const panel = await openTray();
    expect(panel.queryByRole('button', { name: /^Sent/ })).toBeNull();
    await act(async () => { release(); });
    await settle();
    expect(panel.queryByRole('button', { name: /^Sent/ })).toBeNull();
    expect(sentFold()).toBeNull();
    expect(trayCounts()).toEqual({ notes: 1, sent: 0 });
  });

  it('shows the Sent fold once a note is sent, and keeps it once folded', async () => {
    const state = sidecar({ notes: [RUNS] });
    traySend.mockImplementation(async () => {
      state.notes = [];
      state.sends = [sendRow('s1', 'typed', 0, { note_count: 1 })];
      return { kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' };
    });
    await show();
    const panel = await openTray();
    expect(sentFold()).toBeNull();
    await userEvent.setup().click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveFocus();
    expect(sentList().getByRole('listitem')).toHaveTextContent('Typed into Build');
    foldSent();
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('offers Retry when the sends fail to load', async () => {
    const { state, panel } = await sentTab({ sendsStatus: 503, sends: [sendRow('s1', 'typed', 1)] });
    expect(panel.getByRole('alert')).toHaveTextContent('Couldn’t load your sends.');
    state.sendsStatus = 200;
    fireEvent.click(panel.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(panel.getByText('Typed into Build')).toBeInTheDocument();
  });

  /* The Terminal's queue and End agent's confirm say "Build", so a send's
     row does too, and keeps the handle the sidecar names only while the
     Inbox snapshot doesn't list the agent. */
  it('names a send’s agent as its tab does, and by its handle while the Inbox snapshot doesn’t list it', async () => {
    const listed = await sentTab({ sends: [sendRow('s1', 'next_step', 1, { note_count: 1 })] });
    expect(listed.panel.getByRole('listitem')).toHaveTextContent(/^To Build· 1 note1 min agoBuild reads it at its next step/);
    listed.view.unmount();
    const { panel } = await sentTab({ sends: [sendRow('s1', 'next_step', 1, { note_count: 1 })] }, null);
    expect(panel.getByRole('listitem')).toHaveTextContent(/^To build-1· 1 note1 min agobuild-1 reads it at its next step/);
  });

  it('shows the load error for a sends row the contract doesn’t allow, as one without its note count', async () => {
    const uncounted = Object.fromEntries(Object.entries(sendRow('s1', 'typed', 1)).filter(([key]) => key !== 'note_count'));
    const { panel } = await sentTab({ sends: [uncounted as unknown as TraySendRow] });
    expect(panel.getByRole('alert')).toHaveTextContent('Couldn’t load your sends.');
  });

  it('reads each send’s state, with the writer’s minutes while it works on the notes, newest first', async () => {
    const read = new Date(Date.now() - 3 * MINUTE).toISOString();
    const { panel } = await sentTab({
      sends: [
        sendRow('s4', 'read', 4, { read_at: read }), sendRow('s1', 'sending', 1), sendRow('s5', 'answered', 5, { note_count: 1 }),
        sendRow('s3', 'next_step', 3), sendRow('s2', 'typed', 1.5),
      ],
    }, snapshot('working'));
    expect(panel.getByText('Typed into Build')).toBeInTheDocument();
    expect(panel.getByText('Build reads it at its next step')).toBeInTheDocument();
    expect(panel.getByText('Build is working on your notes · 3 min')).toBeInTheDocument();
    expect(panel.getByText('Answered')).toBeInTheDocument();
    const rows = panel.getAllByRole('listitem');
    expect(rows.map(row => row.dataset.sendId)).toEqual(['s1', 's2', 's3', 's4', 's5']);
    expect(rows[0]).toHaveTextContent('Sending…');
    expect(rows[0]).toHaveTextContent('To Build· 2 notes1 min ago');
    expect(rows.at(-1)).toHaveTextContent('To Build· 1 note5 min ago');
    const sentAt = rows[0].querySelector('time')!;
    expect(sentAt).toHaveAttribute('title', dateTitle(sentAt.dateTime, 'en'));
  });

  it('shows the stored answer in its own row and opens the thread even when only a version answered', async () => {
    const passages = [{ note_id: RUNS.note_id, anchor: RUNS.anchor, resolved_version: 3, line: 3, number: 1 }];
    const { panel } = await sentTab({
      sends: [
        sendRow('with-reply', 'answered', 1, { passages, reply: '**The fixture resets the clock.**', answered_version: 5 }),
        sendRow('with-version', 'answered', 2, { passages, answered_version: 4 }),
        sendRow('no-passages', 'answered', 3, { reply: 'A retained reply without a passage.' }),
        sendRow('still-working', 'read', 4, { passages }),
      ],
    });
    const [answer, version, historical, working] = panel.getAllByRole('listitem');
    expect(within(answer).getByText('The fixture resets the clock.').tagName).toBe('STRONG');
    expect(within(answer).getByRole('button', { name: 'Open the thread' })).toBeEnabled();
    expect(within(answer).getByText('Build saved version 5')).toBeInTheDocument();
    expect(within(version).getByText('Build saved version 4')).toBeInTheDocument();
    expect(within(version).getByRole('button', { name: 'Open the thread' })).toBeEnabled();
    expect(historical).not.toHaveTextContent('A retained reply without a passage.');
    expect(within(historical).queryByRole('button', { name: 'Open the thread' })).toBeNull();
    expect(within(working).queryByRole('button', { name: 'Open the thread' })).toBeNull();
  });

  /* The panel stays open, so the user can open the next send's thread
     from the same list. */
  it('keeps the right panel open when Open the thread shows the send in the text', async () => {
    const passages = [{ note_id: RUNS.note_id, anchor: RUNS.anchor, resolved_version: 3, line: 3, number: 1 }];
    const { panel } = await sentTab({
      sends: [sendRow('with-reply', 'answered', 1, { passages, reply: 'The fixture resets the clock.', answered_version: 5 })],
    });
    fireEvent.click(panel.getByRole('button', { name: 'Open the thread' }));
    await settle();
    expect(screen.getByRole('complementary', { name: 'Details' })).toBeInTheDocument();
    expect(panelToggle()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('tab', { name: 'Page' })).toHaveAttribute('aria-selected', 'true');
  });

  it('reads a read send as working, with no minutes, once the writer stops working', async () => {
    const { panel } = await sentTab({ sends: [sendRow('s4', 'read', 2, { read_at: new Date().toISOString() })] }, snapshot('idle'));
    expect(panel.getByText('Build is working on your notes')).toBeInTheDocument();
  });

  it('asks the sidecar for the page’s sends with open=false, so resolved sends list too', async () => {
    const { state } = await sentTab({ sends: [sendRow('s5', 'resolved', 2, { resolved_at: new Date().toISOString() })] });
    expect(state.sendQueries.length).toBeGreaterThan(0);
    expect(state.sendQueries.every(query => query.get('open') === 'false' && query.get('page_id') === 'pg')).toBe(true);
  });

  it('resolves an Answered send, which folds under Resolved and stops counting', async () => {
    const { state, panel } = await sentTab({ sends: [sendRow('s5', 'answered')] });
    expect(trayCounts()).toEqual({ notes: 0, sent: 1 });
    fireEvent.click(panel.getByRole('button', { name: 'Resolve' }));
    await settle();
    expect(state.resolved).toEqual(['s5']);
    expect(panel.queryByText('Answered')).toBeNull();
    expect(panel.getByRole('button', { name: /Resolved/ })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(panel.getByRole('button', { name: /Resolved/ }));
    expect(panel.getByRole('listitem')).toHaveAttribute('data-send-id', 's5');
    expect(panel.getByRole('button', { name: 'Sent 0' })).toBeInTheDocument();
    expect(trayCounts()).toEqual({ notes: 0, sent: 0 });
  });

  it.each(['typed', 'next_step', 'read', 'answered'] as const)('offers Resolve on a %s send', async state => {
    const { panel } = await sentTab({ sends: [sendRow('s1', state, 1, { read_at: new Date().toISOString() })] });
    expect(panel.getByRole('button', { name: 'Resolve' })).toBeEnabled();
  });

  it('drops a send the notes list names as returned from the open sends when the sends read after the return fails', async () => {
    const { state, view, panel } = await sentTab({ sends: [sendRow('s1', 'sending', 0, { note_count: 1 })] });
    expect(panel.getByText('Sending…')).toBeInTheDocument();
    /* Cowork lost track of the send, so the sidecar returned it, and the sends read after that fails. */
    state.sendsStatus = 503;
    state.notes = [RUNS];
    state.returned = { send_id: 's1', agent_name: 'build-1', reason: 'not_delivered', returned_at: new Date().toISOString(), note_count: 1 };
    view.again({ changed: 1 });
    await settle();
    expect(panel.getByRole('button', { name: 'Sent 1' })).toBeInTheDocument();
    expect(panel.queryByText('Sending…')).toBeNull();
    expect(panel.queryByText('Nothing sent yet.')).toBeNull();
    const row = sentList().getByRole('listitem');
    expect(row).toHaveAttribute('data-send-id', 's1');
    expect(row).toHaveTextContent(LOST_ROW);
    expect(trayCounts().notes).toBe(1);
  });

  it('offers no Resolve on a send still being typed', async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'sending', 1)] });
    expect(panel.getByText('Sending…')).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Resolve' })).toBeNull();
  });

  it('moves focus after Resolve to the next open send’s Resolve, then to the Sent tab', async () => {
    const user = userEvent.setup();
    const { panel } = await sentTab({
      sends: [sendRow('s1', 'answered', 0.25), sendRow('s2', 'typed', 0.5), sendRow('s3', 'sending', 0.75)],
    });
    const first = panel.getAllByRole('button', { name: 'Resolve' });
    expect(first).toHaveLength(2);
    await user.click(first[0]);
    await settle();
    const next = panel.getByRole('button', { name: 'Resolve' });
    expect(next.closest('[data-send-id]')).toHaveAttribute('data-send-id', 's2');
    expect(next).toHaveFocus();
    await user.click(next);
    await settle();
    expect(panel.queryByRole('button', { name: 'Resolve' })).toBeNull();
    expect(panel.getByRole('button', { name: /^Sent/ })).toHaveFocus();
  });

  it('keeps its sends while Cowork reconnects, and holds Resolve back', async () => {
    const { view, panel } = await sentTab({ sends: [sendRow('s5', 'answered')] });
    view.again({ connected: false });
    await settle();
    expect(sentList().getByRole('status')).toHaveTextContent(/^Reconnecting… your sends as of /);
    expect(panel.getByText('Answered')).toBeInTheDocument();
    expect(panel.queryByRole('button', { name: 'Resolve' })).toBeNull();
  });
});

describe('a send the sidecar sweeps', () => {
  const aged = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

  it('reads both lists again once a sending send is due for the sweep, and shows the notes it returned', async () => {
    sidecar({ sends: [sendRow('s1', 'sending', 2, { note_count: 1, updated_at: aged(118) })], carried: { s1: [RUNS] } });
    await show();
    expect(trayCounts()).toEqual({ notes: 0, sent: 1 });
    const panel = await openTray();
    await waitFor(() => expect(panel.getByText(LOST)).toBeInTheDocument(), { timeout: 15_000 });
    expect(panel.getByText('1 note on this page')).toBeInTheDocument();
    expect(trayCounts().notes).toBe(1);
  }, 30_000);

  it('reads them again every 10 s while the send stays sending past its sweep, until the sweep returns it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    try {
      /* The sidecar's sweep finds the writer lock busy, so the send stays `sending`. */
      const state = sidecar({
        sends: [sendRow('s1', 'sending', 3, { note_count: 1, updated_at: aged(120.5) })], carried: { s1: [RUNS] }, sweeps: false,
      });
      await show();
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      expect(state.reads).toMatchObject({ notes: 2, sends: 2 });
      await act(() => vi.advanceTimersByTimeAsync(8_000));
      expect(state.reads).toMatchObject({ notes: 2, sends: 2 });
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(state.reads).toMatchObject({ notes: 3, sends: 3 });
      expect(trayCounts()).toEqual({ notes: 0, sent: 1 });
      state.sweeps = true;
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(state.reads).toMatchObject({ notes: 4, sends: 4 });
      expect(trayCounts().notes).toBe(1);
      const panel = await openTray();
      expect(panel.getByText(LOST)).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(state.reads).toMatchObject({ notes: 4, sends: 4 });
    } finally {
      vi.useRealTimers();
    }
  });

  /* A typed send no prompt holds moves to needs_attention by the sidecar's
     own check, whose event brings it, so the tray reads nothing for it. */
  it.each(['typed', 'next_step', 'read', 'answered'] as const)('reads nothing more for a %s send, which the sweep never returns', async state => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    try {
      const sidecarState = sidecar({ sends: [sendRow('s1', state, 2, { note_count: 1, updated_at: aged(200) })] });
      await show();
      expect(sidecarState.reads).toMatchObject({ notes: 1, sends: 1 });
      await act(() => vi.advanceTimersByTimeAsync(130_000));
      expect(sidecarState.reads).toMatchObject({ notes: 1, sends: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['closes', 'changes'])('drops the sweep’s read when the page %s before it', async how => {
    const other: PageSummary = { ...SUMMARY, page_id: 'pg2', title: 'Second page', path: 'findings/second.md' };
    sidecar({ pages: { pg: detail(), pg2: detail(other) }, sends: [sendRow('s1', 'sending', 2, { updated_at: aged(60) })] });
    const set = vi.spyOn(window, 'setTimeout');
    const clear = vi.spyOn(window, 'clearTimeout');
    try {
      const view = await show();
      const due = set.mock.calls.findIndex(([, delay]) => (delay ?? 0) > 30_000);
      expect(due).toBeGreaterThanOrEqual(0);
      const timer = set.mock.results[due].value;
      expect(clear).not.toHaveBeenCalledWith(timer);
      if (how === 'closes') view.unmount();
      else view.again({ summary: other });
      await settle();
      expect(clear).toHaveBeenCalledWith(timer);
    } finally {
      set.mockRestore();
      clear.mockRestore();
    }
  });
});

describe('the tray, when its page changes', () => {
  it('shows the new page’s notes, never a late answer for the old page', async () => {
    let release = noop;
    const other: PageSummary = { ...SUMMARY, page_id: 'pg2', title: 'Second page', path: 'findings/second.md' };
    const state = sidecar({
      pages: { pg: detail(), pg2: detail(other) },
      notes: [RUNS, note('m1', anchor('Part b', 5, { page_id: 'pg2' }))],
      notesWait: new Promise<void>(resolve => { release = resolve; }),
    });
    const view = await show();
    await openTray();
    state.notesWait = null;
    view.again({ summary: other });
    await settle();
    await act(async () => { release(); });
    await settle();
    expect(tray().getByText('1 note on this page')).toBeInTheDocument();
    expect(tray().getByText('second.md:5')).toBeInTheDocument();
    expect(tray().queryByText('login-flake.md:3')).toBeNull();
  });

  it('opens the tray for a failed highlight only while it still shows the highlight’s page', async () => {
    const user = userEvent.setup();
    const other: PageSummary = { ...SUMMARY, page_id: 'pg2', title: 'Second page', path: 'findings/second.md' };
    sidecar({ pages: { pg: detail(), pg2: detail(other) } });
    const view = await show();
    const saving = later();
    const fetch = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (input, options = {}) => {
      if (options.method === 'POST') {
        await saving.promise;
        return json({}, 503);
      }
      return fetch(input, options);
    });
    readerPane(view.container).focus();
    select(view.container, 'Part b');
    await user.keyboard(HIGHLIGHT_KEYS);
    view.again({ summary: other });
    await settle();
    await act(async () => { saving.settle(); });
    await settle();
    expect(screen.queryByRole('complementary', { name: 'Tray' })).toBeNull();
  });
});

describe('a tray on its page', () => {
  it('renders no tray outside a Library page’s reader', async () => {
    sidecar({ notes: [RUNS] });
    await show();
    await waitFor(() => expect(trayCounts().notes).toBe(1));
    expect(document.querySelectorAll('[data-reader-tray]')).toHaveLength(1);
  });
});

describe('a queued send in the Sent tab', () => {
  const QUEUED_AT = '2026-12-09T10:00:00Z';
  /* s1 waits in desktop main's queue with RUNS and PART, as the sends list
     holds a queued send's notes. */
  const NOTES = [
    { note_id: 'n1', anchor: RUNS.anchor, note: RUNS.note, line: 3 },
    { note_id: 'n2', anchor: PART.anchor, note: null, line: 5 },
  ];
  const queued = (reason: TrayReason) => sendRow('s1', 'queued', 1, { reason, notes: NOTES });
  function queueOf(reason: TrayReason, screen?: ScreenBlocker, cause?: InputHoldCause, off?: SendNowOff): SendQueueSnapshot {
    return {
      queues: [{
        sessionId: 'build-1', agentName: 'build-1', items: [{
          kind: 'tray', id: 's1', sessionId: 'build-1', agentName: 'build-1', pageId: 'pg', noteCount: 2,
          reason: reason as never, queuedAt: QUEUED_AT, ...(screen ? { screen } : {}), ...(cause ? { cause } : {}),
          ...(off ? { sendNowOff: off } : {}),
        }],
      }],
      returned: [],
    };
  }
  async function sentWith(
    reason: TrayReason, seed: Partial<Sidecar> = {}, screen?: ScreenBlocker, inbox = snapshot('idle'), cause?: InputHoldCause,
    off?: SendNowOff,
  ) {
    const state = sidecar({ sends: [queued(reason)], carried: { s1: [RUNS, PART] }, ...seed });
    const queue = queueBridge(queueOf(reason, screen, cause, off));
    const view = await show({ queue: createSendQueueStore(queue.bridge), inbox });
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
    await settle();
    const row = () => sentList().getAllByRole('listitem').find(item => item.dataset.sendId === 's1') as HTMLElement;
    return { state, queue, panel, row, view };
  }
  const buttons = (row: HTMLElement) => within(row).getAllByRole('button').map(button => button.textContent);

  it('reads Queued with its reason on one line, counts as sent, and offers the queue’s actions in place of Resolve and Back to tray', async () => {
    const { panel, row } = await sentWith('needs_you');
    expect(trayCounts()).toEqual({ notes: 0, sent: 1 });
    expect(panel.getByRole('button', { name: 'Sent 1' })).toBeInTheDocument();
    expect(row()).toHaveTextContent(/^To Build· 2 notes1 min ago/);
    expect(within(row()).getByText('Queued: waits for your answer in Build')).toBeInTheDocument();
    expect(await queuedActions(row())).toEqual(['Send now', 'Edit', 'Remove']);
    const sendNow = within(row()).getByRole('button', { name: 'Send now' });
    expect(sendNow).toBeDisabled();
    /* No dialog shows in the tab, so no line says one keeps Send now off. */
    expect(sendNow).not.toHaveAccessibleDescription();
  });

  it.each([
    ['no_input_state', 'waits until Build can take text', ['Send now', 'Edit', 'Remove'], true],
    ['stopped', 'waits until Build resumes', ['Send now', 'Edit', 'Remove'], false],
    ['writer_paused', 'waits while Factory holds Build back', ['Send now', 'Edit', 'Remove'], false],
    ['unsent_text', 'Build may have your unsent text or an open menu: Send anyway, or Copy as Markdown.',
      ['Send anyway', 'Copy as Markdown', 'Edit', 'Remove'], null],
    ['input_not_clear', 'Build’s input holds a menu, a command or a paste. This types once it clears, or Copy as Markdown.',
      ['Send now', 'Copy as Markdown', 'Edit', 'Remove'], false],
  ] as const)('reads %s’s line and offers its actions', async (reason, line, offered, sendNowOn) => {
    const { row } = await sentWith(reason);
    expect(within(row()).getByText('Queued: ' + line)).toBeInTheDocument();
    expect(await queuedActions(row())).toEqual(offered);
    if (sendNowOn !== null) expect(within(row()).getByRole('button', { name: 'Send now' }).hasAttribute('disabled')).toBe(!sendNowOn);
  });

  /* Below full watch the send waits for the turn's end, or after a sidecar
     restart for the tab to read idle, in the writer row's own cause words. */
  it.each([
    ['a watch cause', snapshot('idle', 'agent_list', 'claude_code', 'no_hooks'), 'Waits until Build’s turn ends.'],
    ['a sidecar restart', snapshot('working', 'none', 'claude_code', 'sidecar_restarted'),
      'Waits until Build is idle in its tab with no dialog: Cowork restarted while it ran.'],
    ['full watch', snapshot('working', 'full', 'claude_code', 'no_hooks'), 'waits until Build can take text'],
  ] as const)('says why a no_input_state send waits, with %s', async (_label, inbox, line) => {
    const { row } = await sentWith('no_input_state', {}, undefined, inbox);
    expect(within(row()).getByText('Queued: ' + line)).toBeInTheDocument();
    expect(within(row()).getByRole('button', { name: 'Send now' })).toBeEnabled();
  });

  it.each(['input_not_clear', 'needs_you', 'no_input_state'] as const)(
    'keeps a %s send’s Send now off with its line, and offers Copy as Markdown, while the screen check saw a dialog', async reason => {
    const { row } = await sentWith(reason, {}, 'dialog');
    expect(await queuedActions(row())).toEqual(['Send now', 'Copy as Markdown', 'Edit', 'Remove']);
    const sendNow = within(row()).getByRole('button', { name: 'Send now' });
    expect(sendNow).toBeDisabled();
    expect(within(row()).getByText('Send now stays off while a permission or trust dialog is open.')).toBeVisible();
    expect(sendNow).toHaveAccessibleDescription('Send now stays off while a permission or trust dialog is open.');
    expect(within(row()).getByText('Queued: Waits until the dialog in Build’s tab closes. Answer or close it there, or Copy as Markdown.'))
      .toBeInTheDocument();
  });

  /* The key counter held the send for a cause a clear screen can answer
     for, so the line names Send now, which types it once the tab's screen
     reads the box clear while the writer is idle and no key came for 5 s.
     Text in the box, a writer not known idle or a key under 5 s old keeps
     it off, with a line under its buttons that says why; the one for a
     recent key names KEY_ECHO_MS in seconds. A cause it never types over
     keeps it off with the held line, which an empty box doesn't clear, and
     a dialog cause with no dialog on the screen says under them that Send
     now stays off until Cowork can follow the input again. */
  const SEND_NOW_LINE = 'Cowork can’t tell what a key left in Build’s input. If the input is empty, Send now types this. If not, use '
    + 'Copy as Markdown.';
  const HELD_LINE = 'Cowork can’t follow what’s in Build’s input. This types once Cowork can follow it again, as after you send a '
    + 'message in Build’s tab. Or use Copy as Markdown.';
  it.each([
    ['recalled', undefined, SEND_NOW_LINE, true, null],
    ['command', undefined, HELD_LINE, false, null],
    ['overflow', undefined, HELD_LINE, false, null],
    ['command', 'box_text', HELD_LINE, false, null],
    ['dialog', undefined, HELD_LINE, false, 'Send now stays off until Cowork can follow Build’s input again.'],
    ['recalled', 'box_text', SEND_NOW_LINE, false, 'Send now stays off while Build’s input shows text.'],
    ['recalled', 'writer_busy', SEND_NOW_LINE, false, 'Send now stays off until Build is idle.'],
    ['menu', 'recent_key', SEND_NOW_LINE, false, 'Send now stays off for 5 seconds after a key in Build’s tab.'],
  ] as const)('reads an input_not_clear send the key counter held for %s, with %s, with its line and Send now', async (cause, off, line, on, offLine) => {
    const { row } = await sentWith('input_not_clear', {}, undefined, snapshot('idle'), cause, off);
    expect(within(row()).getByText('Queued: ' + line)).toBeInTheDocument();
    expect(await queuedActions(row())).toEqual(['Send now', 'Copy as Markdown', 'Edit', 'Remove']);
    const sendNow = within(row()).getByRole('button', { name: 'Send now' });
    expect(sendNow.hasAttribute('disabled')).toBe(!on);
    if (offLine) {
      const off = within(row()).getByText(offLine);
      expect(off).toBeVisible();
      expect(sendNow).toHaveAccessibleDescription(offLine);
      /* A row of the send's own, right under its buttons, out of their row. */
      expect(off.parentElement).toBe(row());
      expect(off.previousElementSibling).toContainElement(sendNow);
    } else {
      expect(within(row()).queryByText(/^Send now stays off/)).toBeNull();
      expect(sendNow).not.toHaveAccessibleDescription();
    }
  });

  it('says a hold that lasts until the writer restarts, from the screen check', async () => {
    const { row } = await sentWith('input_not_clear', {}, 'no_mirror');
    expect(within(row()).getByText('Queued: Waits until Build restarts: Cowork can’t read its tab. Restart Build, or Copy as Markdown.'))
      .toBeInTheDocument();
    expect(within(row()).queryByText(/This types once it clears/)).toBeNull();
  });

  /* A release check moves the send to `sending` until desktop main holds it
     again. While the queue's snapshot holds it, the row stays Queued with
     its line and buttons, and an open editor keeps the user's words. */
  it('keeps a send the queue holds Queued, with its open editor, while the sends list says sending', async () => {
    const user = userEvent.setup();
    const { state, queue, row, view } = await sentWith('needs_you');
    await pickQueuedAction(row(), 'Edit');
    await user.type(within(row()).getByRole('textbox', { name: 'Words of note 2' }), 'Check part b');
    state.sends = [sendRow('s1', 'sending', 1, { notes: [] })];
    view.again({ changed: 1 });
    await settle();
    expect(state.reads.sends).toBeGreaterThan(1);
    expect(within(row()).getByText('Queued: waits for your answer in Build')).toBeInTheDocument();
    expect(within(row()).queryByText('Sending…')).toBeNull();
    expect(within(row()).getByRole('textbox', { name: 'Words of note 1' })).toHaveValue('Is this only on staging?');
    expect(within(row()).getByRole('textbox', { name: 'Words of note 2' })).toHaveValue('Check part b');
    state.sends = [queued('needs_you')];
    view.again({ changed: 2 });
    await settle();
    queue.bridge.act.mockImplementation(async action => (action.action === 'edit_notes' ? { kind: 'edited' } : { kind: 'edit_held' }));
    await user.click(within(row()).getByRole('button', { name: 'Save' }));
    await settle();
    expect(queue.bridge.act.mock.calls.map(([action]) => action.action)).toEqual(['edit_begin', 'edit_notes', 'edit_end']);
    expect(queue.bridge.act).toHaveBeenCalledWith({ action: 'edit_notes', id: 's1', notes: [{ noteId: 'n2', note: 'Check part b' }] });
  });

  it('copies the notes it read queued while the sends list says sending', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const { state, row, view } = await sentWith('unsent_text');
      state.sends = [sendRow('s1', 'sending', 1, { notes: [] })];
      view.again({ changed: 1 });
      await settle();
      await pickQueuedAction(row(), 'Copy as Markdown');
      await settle();
      expect(writeText).toHaveBeenCalledWith(
        '> runs passed\n\nIs this only on staging?\n\n[Line 3](library:pg#L3)\n\n> Part b\n\n[Line 5](library:pg#L5)');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  /* A release types the send now: the row reads Sending… with no action,
     and an editor the user opened before keeps the user's words. */
  it('reads Sending… with no action while the queue types the send', async () => {
    const { state, queue, row, view } = await sentWith('needs_you');
    const typingNow = queueOf('needs_you');
    state.sends = [sendRow('s1', 'sending', 1, { notes: [] })];
    view.again({ changed: 1 });
    await queue.push({ ...typingNow, queues: [{ ...typingNow.queues[0], items: [{ ...typingNow.queues[0].items[0], typing: true }] }] });
    await settle();
    expect(within(row()).getByText('Sending…')).toBeInTheDocument();
    expect(within(row()).queryByText(/^Queued/)).toBeNull();
    expect(within(row()).queryByText(/Waits for your answer/)).toBeNull();
    expect(within(row()).queryByRole('button')).toBeNull();
  });

  it('keeps an editor open before the typing, with no other action, while the queue types the send', async () => {
    const user = userEvent.setup();
    const { state, queue, row, view } = await sentWith('needs_you');
    await pickQueuedAction(row(), 'Edit');
    await user.type(within(row()).getByRole('textbox', { name: 'Words of note 2' }), 'Check part b');
    const typingNow = queueOf('needs_you');
    state.sends = [sendRow('s1', 'sending', 1, { notes: [] })];
    view.again({ changed: 1 });
    await queue.push({ ...typingNow, queues: [{ ...typingNow.queues[0], items: [{ ...typingNow.queues[0].items[0], typing: true }] }] });
    await settle();
    expect(within(row()).getByText('Sending…')).toBeInTheDocument();
    expect(within(row()).getByRole('textbox', { name: 'Words of note 2' })).toHaveValue('Check part b');
    expect(buttons(row())).toEqual(['Save', 'Cancel']);
  });

  it('reads Sending… for a sending send the queue doesn’t hold', async () => {
    const { state, queue, row, view } = await sentWith('needs_you');
    await queue.push({ queues: [], returned: [] });
    state.sends = [sendRow('s1', 'sending', 1, { notes: [] })];
    view.again({ changed: 1 });
    await settle();
    expect(within(row()).getByText('Sending…')).toBeInTheDocument();
    expect(within(row()).queryByRole('button')).toBeNull();
  });

  it('gives focus back to the ⋯ button when its editor closes on Cancel', async () => {
    const user = userEvent.setup();
    const { queue, row } = await sentWith('needs_you');
    await pickQueuedAction(row(), 'Edit');
    await user.click(within(row()).getByRole('button', { name: 'Cancel' }));
    expect(within(row()).queryByRole('textbox')).toBeNull();
    expect(queuedMore(row())).toHaveFocus();
    expect(queue.bridge.act.mock.calls).toEqual([[{ action: 'edit_begin', id: 's1' }], [{ action: 'edit_end', id: 's1' }]]);
  });

  it('sends now through the queue and shows a dialog’s refusal under the row', async () => {
    const user = userEvent.setup();
    const { queue, row } = await sentWith('no_input_state');
    queue.bridge.act.mockResolvedValueOnce({ kind: 'refused', refusal: 'dialog_open' });
    await user.click(within(row()).getByRole('button', { name: 'Send now' }));
    await settle();
    expect(queue.bridge.act).toHaveBeenCalledWith({ action: 'send_now', id: 's1' });
    expect(within(row()).getByRole('status')).toHaveTextContent('Send now stays off while a permission or trust dialog is open.');
  });

  it('copies the notes as Markdown with their quotes and line links, and types nothing', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const { queue, row } = await sentWith('unsent_text');
      await pickQueuedAction(row(), 'Copy as Markdown');
      await settle();
      expect(writeText).toHaveBeenCalledWith(
        '> runs passed\n\nIs this only on staging?\n\n[Line 3](library:pg#L3)\n\n> Part b\n\n[Line 5](library:pg#L5)');
      expect(within(row()).getByRole('status')).toHaveTextContent('Copied as Markdown.');
      expect(queue.bridge.act).not.toHaveBeenCalled();
      expect(queue.bridge.type).not.toHaveBeenCalled();
      expect(traySend).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('edits each note’s own words under its quote, and sends only the changed notes', async () => {
    const user = userEvent.setup();
    const { state, queue, row } = await sentWith('needs_you');
    await pickQueuedAction(row(), 'Edit');
    const first = within(row()).getByRole('textbox', { name: 'Words of note 1' });
    const second = within(row()).getByRole('textbox', { name: 'Words of note 2' });
    expect(first).toHaveValue('Is this only on staging?');
    expect(first).toHaveFocus();
    expect(second).toHaveValue('');
    expect(within(row()).getByText('runs passed').tagName).toBe('Q');
    expect(within(row()).getByText('Part b').tagName).toBe('Q');
    await user.type(second, 'Check part b');
    queue.bridge.act.mockResolvedValueOnce({ kind: 'edited' });
    const reads = state.reads.sends;
    await user.click(within(row()).getByRole('button', { name: 'Save' }));
    await settle();
    expect(queue.bridge.act).toHaveBeenCalledWith({ action: 'edit_notes', id: 's1', notes: [{ noteId: 'n2', note: 'Check part b' }] });
    expect(within(row()).queryByRole('textbox')).toBeNull();
    expect(state.reads.sends).toBeGreaterThan(reads);
  });

  it('keeps the editor open with its line when the queue refuses the edit', async () => {
    const user = userEvent.setup();
    const { queue, row } = await sentWith('needs_you');
    await pickQueuedAction(row(), 'Edit');
    await user.clear(within(row()).getByRole('textbox', { name: 'Words of note 1' }));
    queue.bridge.act.mockResolvedValueOnce({ kind: 'refused', refusal: 'not_queued' });
    await user.click(within(row()).getByRole('button', { name: 'Save' }));
    await settle();
    expect(queue.bridge.act).toHaveBeenCalledWith({ action: 'edit_notes', id: 's1', notes: [{ noteId: 'n1', note: null }] });
    expect(within(row()).getByRole('textbox', { name: 'Words of note 1' })).toHaveValue('');
    expect(within(row()).getByRole('status')).toHaveTextContent('This already left the queue.');
  });

  it('brings the notes back to the tray on Remove, with its line, and shows the Notes tab', async () => {
    const { state, queue, panel, row } = await sentWith('needs_you');
    queue.bridge.act.mockImplementationOnce(async () => {
      const at = new Date().toISOString();
      state.notes = [RUNS, PART];
      state.returned = { send_id: 's1', agent_name: 'build-1', reason: 'removed_by_user', returned_at: at, note_count: 1 };
      state.sends = state.sends.map(send => ({ ...send, state: 'returned', reason: 'removed_by_user', closed: true, notes: [] }));
      return { kind: 'removed', text: null };
    });
    await pickQueuedAction(row(), 'Remove');
    await queue.push({ queues: [], returned: [] });
    await settle();
    expect(queue.bridge.act).toHaveBeenCalledWith({ action: 'remove', id: 's1', sessionId: 'build-1' });
    expectNotes(2);
    expect(notesHead()).toHaveFocus();
    expect(panel.getByRole('status')).toHaveTextContent('Removed from the queue. Your notes are back in the tray.');
    expect(trayCounts().notes).toBe(2);
  });

  it('opens the originating thread when a queued margin reply is removed', async () => {
    const thread = marginReplyThread('s1');
    const { row, queue, state } = await sentWith('needs_you', {
      sends: [{ ...queued('needs_you'), thread_id: thread.thread_id }], threads: [thread],
    });
    queue.bridge.act.mockImplementationOnce(async () => {
      state.sends = [];
      state.threads = [{ ...thread, returned: [{ send_id: 's1', request_id: 'req', reason: 'removed_by_user', agent_name: 'Build' }] }];
      return { kind: 'removed', text: null };
    });
    await pickQueuedAction(row(), 'Remove');
    const card = await screen.findByRole('article', { name: thread.anchor.quote });
    await waitFor(() => expect(card).toHaveFocus());
    expect(await within(card).findByText('You removed this reply from the queue.')).toBeVisible();
  });

  /* Desktop main gives a queued send back at the first sidecar ready of an
     app run, and when Cowork signs out or switches accounts. The notes list
     names the return, so the Notes tab says why the notes came back. The
     Sent tab lists no row for it, since Cowork never typed it. */
  it.each([
    ['restarted', 'Cowork restarted before this was sent.'],
    ['switched_accounts', 'Cowork switched accounts before this was sent.'],
  ] as const)('says why the notes came back when desktop main gave the queued send back with %s', async (reason, words) => {
    const { state, queue, panel, view } = await sentWith('needs_you');
    expect(panel.getByText('Queued: waits for your answer in Build')).toBeInTheDocument();
    const at = new Date().toISOString();
    state.notes = [RUNS, PART];
    state.returned = { send_id: 's1', agent_name: 'build-1', reason, returned_at: at, note_count: 1 };
    state.sends = state.sends.map(send => ({ ...send, state: 'returned', reason, updated_at: at, notes: [] }));
    state.carried = {};
    await queue.push({ queues: [], returned: [] });
    view.again({ changed: 1 });
    await settle();
    expect(panel.queryByText(/^Queued/)).toBeNull();
    expect(panel.queryAllByRole('listitem').filter(item => item.dataset.sendId === 's1')).toEqual([]);
    foldSent();
    await settle();
    expect(panel.getByRole('status').textContent).toBe(words);
    expect(trayCounts().notes).toBe(2);
  });

  it.each([
    ['restarted', 'Cowork restarted before this was sent.'],
    ['switched_accounts', 'Cowork switched accounts before this was sent.'],
  ] as const)('says why the notes came back on a page opened after desktop main gave a queued send back with %s', async (reason, words) => {
    const at = new Date().toISOString();
    sidecar({
      notes: [RUNS, PART], sends: [sendRow('s1', 'returned', 1, { reason, updated_at: at })],
      returned: { send_id: 's1', agent_name: 'build-1', reason, returned_at: at, note_count: 1 },
    });
    await show();
    const panel = await openTray();
    expect(panel.getByRole('status').textContent).toBe(words);
    /* Sent lists no row for the send, so it shows no fold. */
    expect(panel.queryByRole('button', { name: /^Sent/ })).toBeNull();
  });

  it('reads the sends list’s reason while the queue’s snapshot doesn’t hold the send', async () => {
    const state = sidecar({ sends: [queued('stopped')] });
    await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
    await settle();
    expect(state.sends).toHaveLength(1);
    expect(panel.getByText('Queued: waits until Build resumes')).toBeInTheDocument();
    expect(await queuedActions(sentList().getByRole('listitem'))).toEqual(['Send now', 'Edit', 'Remove']);
  });

  it('moves the notes and focus to the Sent tab when a send is queued', async () => {
    const user = userEvent.setup();
    const state = sidecar({ notes: [RUNS, PART] });
    traySend.mockImplementation(async () => {
      state.notes = [];
      state.sends = [queued('needs_you')];
      return { kind: 'queued', sendId: 's1', agentName: 'build-1', reason: 'needs_you' };
    });
    await show();
    const panel = await openTray();
    await user.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveFocus();
    expect(panel.getByText('Queued: waits for your answer in Build')).toBeInTheDocument();
  });

  it('moves the notes and focus under Sent when the sidecar flags a send whose terminal went away', async () => {
    const user = userEvent.setup();
    const state = sidecar({ notes: [RUNS, PART] });
    traySend.mockImplementation(async () => {
      state.notes = [];
      state.carried = { s1: [RUNS, PART] };
      state.sends = [sendRow('s1', 'needs_attention', 0, { note_count: 2, reason: 'tab_gone' })];
      return { kind: 'attention', sendId: 's1', agentName: 'build-1', reason: 'tab_gone' };
    });
    await show();
    const panel = await openTray();
    await user.click(panel.getByRole('button', { name: /^Send/ }));
    await settle();
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveAttribute('aria-expanded', 'true');
    expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveFocus();
    expect(panel.getByText(/its terminal is gone/)).toBeInTheDocument();
    expect(panel.queryByRole('status')).toBeNull();
  });
});

describe('a send that stalled after it left the tray', () => {
  async function sentTab(seed: Partial<Sidecar>) {
    const state = sidecar(seed);
    const view = await show();
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
    return { state, view, panel };
  }
  const rowOf = (panel: ReturnType<typeof tray>, id: string) =>
    panel.getAllByRole('listitem').find(row => row.dataset.sendId === id) as HTMLElement;
  const buttonsOf = (row: HTMLElement) => within(row).queryAllByRole('button').map(button => button.textContent);

  it.each<[TrayAttentionReason, string]>([
    ['typed_not_sent', 'typed, not sent'],
    ['queued_too_long', 'queued for 10 minutes'],
    ['tab_gone', 'its terminal is gone'],
    ['writer_stopped', 'Build was paused or stopped'],
    ['writer_interrupted', 'Build was interrupted'],
    ['writer_failed', 'Build failed'],
    ['writer_limited', 'Build hit a usage limit'],
    ['turn_error', 'Build’s turn ended with an error'],
    ['writer_ended', 'Build ended'],
    ['reopen_unconfirmed', 'Build reopened but didn’t read your notes'],
  ])('reads "Needs attention" with its %s words, in the amber tone, and offers Retry, Resolve and Back to tray', async (reason, words) => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'needs_attention', 1, { reason })] });
    const row = rowOf(panel, 's1');
    expect(row).toHaveTextContent(`Needs attention: ${words}`);
    expect(within(row).getByText(`Needs attention: ${words}`)).toHaveClass('text-warning-text');
    expect(row).toHaveAttribute('data-attention', '');
    expect(buttonsOf(row)).toEqual(['Retry', 'Resolve', '']);
    expect(await moreOf(row)).toEqual(['Back to tray']);
    expect(within(row).getByRole('button', { name: 'Retry' })).toHaveClass('btn', 'default', 'sm');
  });

  it('reads "finished without answering" in the plain tone, and offers Ask again, Resolve and Back to tray', async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'finished_unanswered', 1)] });
    const row = rowOf(panel, 's1');
    const line = within(row).getByText('Build finished without answering');
    expect(line).toHaveClass('text-ink-2');
    expect(line).not.toHaveClass('text-warning-text');
    expect(buttonsOf(row)).toEqual(['Ask again', 'Resolve', '']);
    expect(await moreOf(row)).toEqual(['Back to tray']);
    expect(within(row).getByRole('button', { name: 'Ask again' })).toHaveClass('btn', 'default', 'sm');
  });

  it('counts both under Sent with no notes, and neither once both are resolved', async () => {
    const { panel } = await sentTab({
      sends: [sendRow('s1', 'needs_attention', 1, { reason: 'typed_not_sent' }), sendRow('s2', 'finished_unanswered', 2)],
    });
    expect(panel.getByRole('button', { name: 'Sent 2' })).toBeInTheDocument();
    expect(trayCounts()).toEqual({ notes: 0, sent: 2 });
    fireEvent.click(within(rowOf(panel, 's1')).getByRole('button', { name: 'Resolve' }));
    await settle();
    fireEvent.click(within(rowOf(panel, 's2')).getByRole('button', { name: 'Resolve' }));
    await settle();
    expect(panel.getByRole('button', { name: 'Sent 0' })).toBeInTheDocument();
    expect(trayCounts()).toEqual({ notes: 0, sent: 0 });
    expect(panel.getByRole('button', { name: 'Resolved (2)' })).toBeInTheDocument();
  });

  it.each(['idle', 'done'] as const)('checks whether the writer of a stalled send is still running (%s)', async state => {
    sidecar({
      sends: [sendRow('s1', 'needs_attention', 1, { reason: 'tab_gone' })],
      coordinator: { session_id: 'coord-auth', harness: 'anton', agent_name: 'Coordinator', state: 'idle' },
    });
    await show({ inbox: snapshot(state) });
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
    expect(await moreOf(rowOf(panel, 's1'))).toEqual(state === 'done' ? ['Send to the coordinator', 'Back to tray'] : ['Back to tray']);
  });

  it('starts a coordinator that isn’t running before it moves a stalled send to it', async () => {
    coordinatorBring.read = { step: { kind: 'start' }, coordinator: null };
    const { panel } = await sentTab({ sends: [sendRow('s1', 'needs_attention', 1, { reason: 'writer_ended', to: 'writer' })], coordinator: null });
    trayTransfer.mockResolvedValue(QUEUED);
    await pickMore('Send to the coordinator', rowOf(panel, 's1'));
    await waitFor(() => expect(trayTransfer).toHaveBeenCalledTimes(1));
    expect(coordinatorBring.bring).toHaveBeenCalledExactlyOnceWith('auth', {}, expect.any(AbortSignal));
  });

  it('says on the row that the coordinator starts, since the ⋯ menu closed on the move, and why each action waits', async () => {
    coordinatorBring.read = { step: { kind: 'start' }, coordinator: null };
    let started: (outcome: 'ready') => void = () => {};
    coordinatorBring.bring.mockReturnValue(new Promise(resolve => { started = resolve; }));
    trayTransfer.mockResolvedValue(QUEUED);
    const { panel } = await sentTab({ sends: [sendRow('s1', 'needs_attention', 1, { reason: 'writer_ended', to: 'writer' })], coordinator: null });
    const row = rowOf(panel, 's1');
    expect(within(row).queryByText('Starting the coordinator…')).toBeNull();
    await pickMore('Send to the coordinator', row);
    expect(await within(row).findByText('Starting the coordinator…')).toBeVisible();
    const items = (await openMore(row)).getAllByRole('menuitem');
    expect(items.map(item => item.textContent)).toEqual(['Starting the coordinator…', 'Back to tray'].map(label => label + 'Waits for the last action to finish.'));
    await userEvent.keyboard('{Escape}');
    await act(async () => { started('ready'); });
    await waitFor(() => expect(trayTransfer).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(within(rowOf(panel, 's1')).queryByText('Starting the coordinator…')).toBeNull());
  });

  it('keeps a stalled send in place and says why when the coordinator it moves to doesn’t start', async () => {
    coordinatorBring.read = { step: { kind: 'start' }, coordinator: null };
    coordinatorBring.bring.mockResolvedValue('failed');
    const { panel } = await sentTab({ sends: [sendRow('s1', 'needs_attention', 1, { reason: 'writer_ended', to: 'writer' })], coordinator: null });
    await pickMore('Send to the coordinator', rowOf(panel, 's1'));
    expect(await within(rowOf(panel, 's1')).findByRole('alert')).toHaveTextContent(
      'The coordinator didn’t start, so this send stays here. Open the coordinator’s page to start it.');
    expect(trayTransfer).not.toHaveBeenCalled();
  });

  it('says the coordinator is still starting when a move’s start doesn’t show in time', async () => {
    coordinatorBring.read = { step: { kind: 'start' }, coordinator: null };
    coordinatorBring.bring.mockResolvedValue('starting');
    const { panel } = await sentTab({ sends: [sendRow('s1', 'needs_attention', 1, { reason: 'writer_ended', to: 'writer' })], coordinator: null });
    await pickMore('Send to the coordinator', rowOf(panel, 's1'));
    expect(await within(rowOf(panel, 's1')).findByRole('alert')).toHaveTextContent(
      'The coordinator is still starting, so this send stays here. Try again once it’s ready.');
    expect(trayTransfer).not.toHaveBeenCalled();
  });

  it('offers no move to the coordinator while its Replace card is past the offer', async () => {
    coordinatorBring.read = { step: null, coordinator: coordinatorSession({ state: 'working' }), lifecycle: REPLACING };
    const { panel } = await sentTab({
      sends: [sendRow('s1', 'needs_attention', 1, { reason: 'writer_ended', to: 'writer' })],
      coordinator: { session_id: 'coord-auth', harness: 'claude_code', agent_name: 'Coordinator', state: 'working' },
    });
    expect(within(rowOf(panel, 's1')).queryByRole('button', { name: 'Send to the coordinator' })).toBeNull();
  });

  describe('a Retry to a coordinator that stopped', () => {
    const stalled = sendRow('s1', 'needs_attention', 1, { to: 'coordinator', session_id: 'coord-auth', agent_name: 'Coordinator', reason: 'tab_gone' });
    const stopped: TrayWriter = { session_id: 'coord-auth', harness: 'claude_code', agent_name: 'Coordinator', state: 'stopped' };

    it('resumes that coordinator first, then retries to it', async () => {
      coordinatorBring.read = { step: { kind: 'resume', session: coordinatorSession() }, coordinator: coordinatorSession() };
      const { panel } = await sentTab({ sends: [stalled], coordinator: stopped });
      trayRetry.mockImplementation(async () => {
        expect(coordinatorBring.bring).toHaveBeenCalledTimes(1);
        return QUEUED;
      });
      fireEvent.click(within(rowOf(panel, 's1')).getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(trayRetry).toHaveBeenCalledTimes(1));
      expect(trayRetry).toHaveBeenCalledWith(expect.objectContaining({ sendId: 's1', sessionId: 'coord-auth' }));
      expect(coordinatorBring.bring).toHaveBeenCalledExactlyOnceWith('auth', {}, expect.any(AbortSignal));
    });

    it('keeps the send and says why when the resume doesn’t go', async () => {
      coordinatorBring.read = { step: { kind: 'resume', session: coordinatorSession() }, coordinator: coordinatorSession() };
      coordinatorBring.bring.mockResolvedValue('failed');
      const { panel } = await sentTab({ sends: [stalled], coordinator: stopped });
      fireEvent.click(within(rowOf(panel, 's1')).getByRole('button', { name: 'Retry' }));
      expect(await within(rowOf(panel, 's1')).findByRole('alert')).toHaveTextContent(
        'The coordinator didn’t start, so this send stays here. Open the coordinator’s page to start it.');
      expect(trayRetry).not.toHaveBeenCalled();
    });

    it('retries without a resume when the read would start a new coordinator', async () => {
      coordinatorBring.read = { step: { kind: 'start' }, coordinator: null };
      const { panel } = await sentTab({ sends: [stalled], coordinator: null });
      trayRetry.mockResolvedValue(QUEUED);
      fireEvent.click(within(rowOf(panel, 's1')).getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(trayRetry).toHaveBeenCalledTimes(1));
      expect(coordinatorBring.bring).not.toHaveBeenCalled();
    });
  });

  describe('a queued send that waits for its stopped coordinator', () => {
    const queued = sendRow('s1', 'queued', 1, { to: 'coordinator', session_id: 'coord-auth', agent_name: 'Coordinator', reason: 'stopped' });
    const stopped: TrayWriter = { session_id: 'coord-auth', harness: 'claude_code', agent_name: 'Coordinator', state: 'stopped' };

    it('offers Resume Coordinator, which resumes it and leaves the send in its queue', async () => {
      coordinatorBring.read = { step: { kind: 'resume', session: coordinatorSession() }, coordinator: coordinatorSession() };
      const { panel } = await sentTab({ sends: [queued], coordinator: stopped });
      fireEvent.click(within(rowOf(panel, 's1')).getByRole('button', { name: 'Resume Coordinator' }));
      await waitFor(() => expect(coordinatorBring.bring).toHaveBeenCalledExactlyOnceWith('auth', {}, expect.any(AbortSignal)));
      expect(trayRetry).not.toHaveBeenCalled();
      expect(traySend).not.toHaveBeenCalled();
    });

    it('offers no Resume for a send to an earlier coordinator, or while the coordinator runs', async () => {
      coordinatorBring.read = { step: { kind: 'resume', session: coordinatorSession({ session_id: 'coord-new' }) },
        coordinator: coordinatorSession({ session_id: 'coord-new' }) };
      const { panel, view } = await sentTab({ sends: [queued], coordinator: stopped });
      expect(within(rowOf(panel, 's1')).queryByRole('button', { name: 'Resume Coordinator' })).toBeNull();
      view.unmount();
      coordinatorBring.read = { step: null, coordinator: coordinatorSession({ state: 'idle' }) };
      const again = await sentTab({ sends: [queued], coordinator: stopped });
      expect(within(rowOf(again.panel, 's1')).queryByRole('button', { name: 'Resume Coordinator' })).toBeNull();
    });

    /* A coordinator that exited at its folder-trust prompt before it ever
       ran leaves the sidecar no coordinator, so the queue never types the
       send; nor does it for an earlier coordinator another one replaced. */
    it.each([
      ['no coordinator', null],
      ['another coordinator', coordinatorSession({ session_id: 'coord-new' })],
    ])('says the send can’t reach its coordinator when the read lists %s, and points to Remove', async (_label, listed) => {
      coordinatorBring.read = { step: listed ? { kind: 'resume', session: listed } : { kind: 'start' }, coordinator: listed, lifecycle: null };
      const { panel } = await sentTab({ sends: [queued], coordinator: null });
      const row = rowOf(panel, 's1');
      expect(within(row).getByText(
        'Coordinator ended before it took these notes, so this send can’t reach it. Remove puts them back in the tray to send again.')).toBeVisible();
      expect(within(row).queryByText('Queued: waits until Coordinator resumes')).toBeNull();
      expect(within(row).queryByRole('button', { name: 'Resume Coordinator' })).toBeNull();
      expectTurnedOn(within(await openQueuedMenu(row)).getByRole('menuitem', { name: 'Remove' }));
      await closeQueuedMenu();
      expect(row).toHaveAttribute('data-attention', '');
    });

    it('keeps the queue’s line while the read lists the send’s own coordinator, or when the read failed', async () => {
      coordinatorBring.read = { step: { kind: 'resume', session: coordinatorSession() }, coordinator: coordinatorSession(), lifecycle: null };
      const { panel, view } = await sentTab({ sends: [queued], coordinator: stopped });
      expect(within(rowOf(panel, 's1')).getByText('Queued: waits until Coordinator resumes')).toBeVisible();
      expect(rowOf(panel, 's1')).not.toHaveAttribute('data-attention');
      view.unmount();
      /* A failed read answers no coordinator and carries no lifecycle. */
      coordinatorBring.read = { step: null, coordinator: null };
      const again = await sentTab({ sends: [queued], coordinator: null });
      expect(within(rowOf(again.panel, 's1')).getByText('Queued: waits until Coordinator resumes')).toBeVisible();
    });
  });

  it('moves a stalled writer send only on the explicit coordinator action', async () => {
    const { state, panel } = await sentTab({
      sends: [sendRow('s1', 'needs_attention', 1, { reason: 'writer_ended', to: 'writer' })],
      coordinator: { session_id: 'coord-auth', harness: 'anton', agent_name: 'Coordinator', state: 'idle' },
    });
    expect(trayTransfer).not.toHaveBeenCalled();
    trayTransfer.mockImplementation(async () => {
      state.sends = [sendRow('s1', 'read', 0, { to: 'coordinator', session_id: 'coord-auth' })];
      return { kind: 'typed', sendId: 's1', agentName: 'Coordinator', state: 'read' };
    });
    /* From the keyboard: ⋯, then its first item. */
    within(rowOf(panel, 's1')).getByRole('button', { name: 'More actions' }).focus();
    await userEvent.setup().keyboard('{Enter}');
    await screen.findByRole('menu');
    await userEvent.setup().keyboard('{Enter}');
    await waitFor(() => expect(within(rowOf(panel, 's1')).getByRole('button', { name: 'Resolve' })).toHaveFocus());
    expect(trayTransfer).toHaveBeenCalledExactlyOnceWith({ harness: 'anton', sendId: 's1', pageId: 'pg', noteCount: 2, notes: [] });
    expect(trayRetry).not.toHaveBeenCalled();
    expect(traySend).not.toHaveBeenCalled();
  });

  it('recovers a transferred row from Sent even when the coordinator needs attention', async () => {
    const { state, panel } = await sentTab({
      sends: [sendRow('s1', 'needs_attention', 1, { reason: 'writer_ended' })],
      coordinator: { session_id: 'coord-auth', harness: 'anton', agent_name: 'Coordinator', state: 'idle' },
    });
    const before = state.reads.sends;
    trayTransfer.mockImplementation(async () => {
      state.sends = [sendRow('s1', 'needs_attention', 0, {
        to: 'coordinator', session_id: 'coord-auth', agent_name: 'Coordinator', reason: 'turn_error',
      })];
      return { kind: 'already_transferred' };
    });
    /* From the keyboard: ⋯, then its first item. */
    within(rowOf(panel, 's1')).getByRole('button', { name: 'More actions' }).focus();
    await userEvent.setup().keyboard('{Enter}');
    await screen.findByRole('menu');
    await userEvent.setup().keyboard('{Enter}');
    const row = within(rowOf(panel, 's1'));
    expect(await row.findByText(/Coordinator’s turn ended with an error/)).toBeInTheDocument();
    await waitFor(() => expect(row.getByRole('button', { name: 'Resolve' })).toHaveFocus());
    expect(row.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(row.queryByRole('alert')).toBeNull();
    expect(state.reads.sends).toBeGreaterThan(before);
  });

  it('keeps the native waiting reason and Anton chat acknowledgement in the Sent list', async () => {
    const { panel } = await sentTab({ sends: [
      sendRow('engine', 'next_step', 0, { reason: 'needs_you', harness: 'codex_engine' }),
      sendRow('chat', 'read', 0, { harness: 'anton' }),
    ] });
    expect(rowOf(panel, 'engine')).toHaveTextContent('Waiting for your answer in Build.');
    expect(rowOf(panel, 'chat')).toHaveTextContent('Typed into Anton’s chat');
  });

  it('retries once through desktop main with the send, its writer and its note count, and lists the send as typed', async () => {
    const { state, panel } = await sentTab({ sends: [sendRow('s1', 'needs_attention', 1, { reason: 'typed_not_sent', note_count: 3 })] });
    trayRetry.mockImplementation(async () => {
      state.sends = state.sends.map(send => ({ ...send, state: 'typed', reason: null }));
      return { kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' };
    });
    fireEvent.click(panel.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(trayRetry).toHaveBeenCalledTimes(1);
    expect(trayRetry).toHaveBeenCalledWith({ harness: 'claude_code', sendId: 's1', sessionId: 'build-1', pageId: 'pg', noteCount: 3, notes: [] });
    const row = rowOf(panel, 's1');
    expect(row).toHaveTextContent('Typed into Build');
    expect(buttonsOf(row)).toEqual(['Resolve', 'Back to tray']);
    expect(panel.queryByRole('alert')).toBeNull();
  });

  it('retries with each passage where the reader finds it on a version saved since the send', async () => {
    /* The send carried "Part b" from version 2's line 3; the reader shows version 3, where it sits on line 5. */
    const passage = { note_id: 'n2', number: 1, resolved_version: 2, line: 3, anchor: anchor('Part b', 3, { version: 2 }) };
    const { panel } = await sentTab({ sends: [sendRow('s1', 'needs_attention', 1, { reason: 'typed_not_sent', note_count: 1, passages: [passage] })] });
    trayRetry.mockResolvedValue({ kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' });
    fireEvent.click(panel.getByRole('button', { name: 'Retry' }));
    await settle();
    expect(trayRetry).toHaveBeenCalledWith({
      harness: 'claude_code', sendId: 's1', sessionId: 'build-1', pageId: 'pg', noteCount: 1, notes: [{ note_id: 'n2', resolved_version: 3, line: 5 }],
    });
  });

  it('shows the refusal of a send that can’t go again, with no Retry after it', async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'finished_unanswered', 1)] });
    trayRetry.mockResolvedValue({ kind: 'not_retryable' });
    fireEvent.click(panel.getByRole('button', { name: 'Ask again' }));
    await settle();
    const row = rowOf(panel, 's1');
    expect(within(row).getByRole('alert')).toHaveTextContent('This send can’t go again. Resolve it, or bring its notes back to the tray.');
    expect(buttonsOf(row)).toEqual(['Resolve', 'Back to tray']);
  });

  it('keeps Retry after a retry that didn’t reach the sidecar, with its alert', async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'needs_attention', 1, { reason: 'tab_gone' })] });
    trayRetry.mockResolvedValue({ kind: 'failed', failure: 'unavailable' });
    fireEvent.click(panel.getByRole('button', { name: 'Retry' }));
    await settle();
    const row = rowOf(panel, 's1');
    expect(within(row).getByRole('alert')).toHaveTextContent('Couldn’t send it again. Try again in a moment.');
    expect(buttonsOf(row)).toEqual(['Retry', 'Resolve', '']);
    expect(await moreOf(row)).toEqual(['Back to tray']);
  });

  it('shows a retry the sidecar gives back in the tray with its reason, and focuses the notes', async () => {
    const passages = [{ note_id: RUNS.note_id, anchor: RUNS.anchor, resolved_version: 3, line: 3, number: 1 }];
    const { state, panel } = await sentTab({ sends: [sendRow('s1', 'needs_attention', 1, { reason: 'typed_not_sent', note_count: 1, passages })] });
    trayRetry.mockImplementation(async () => {
      state.notes = [RUNS];
      state.sends = state.sends.map(send => ({ ...send, state: 'returned', reason: 'tab_gone' }));
      return { kind: 'returned', sendId: 's1', agentName: 'build-1', reason: 'tab_gone', staleNoteIds: [] };
    });
    await userEvent.setup().click(panel.getByRole('button', { name: 'Retry' }));
    await settle();
    expectNotes(1);
    expect(notesHead()).toHaveFocus();
    expect(panel.getByText(TAB_GONE, { exact: false })).toBeInTheDocument();
  });

  it('counts the notes a returned row gave back, as a sent row does', async () => {
    const { panel } = await sentTab({
      notes: [RUNS, PART],
      returned: { send_id: 's9', agent_name: 'build-1', reason: 'taken_back_by_user', returned_at: new Date().toISOString(), note_count: 2 },
    });
    expect(rowOf(panel, 's9')).toHaveTextContent(/^To Build· 2 notes/);
  });
});

describe('a Proposed send, whose writer ended', () => {
  const REOPEN = { ask_id: 'ask-reopen', opened_seq: 3, go: 'open' } as const;
  const COORDINATOR = { session_id: 'coord-auth', harness: 'anton', agent_name: 'Coordinator', state: 'idle' } as const;
  const PROPOSED = 'Proposed: Build ended, so your notes wait for your approval to reopen it';
  /* The message a Codex · MindsHub or Anton writer's composer Send delivers
     (TraySendRow.reopen_message). */
  const REOPEN_MESSAGE = 'Notes on Login flake (s1):\n> runs passed\nIs this only on staging?\n\nReply here.';
  const rowOf = (panel: ReturnType<typeof tray>, id: string) =>
    panel.getAllByRole('listitem').find(row => row.dataset.sendId === id) as HTMLElement;
  const buttonsOf = (row: HTMLElement) => within(row).queryAllByRole('button').map(button => button.textContent);
  /* The writer's Agents row, ended, on its newest launch. */
  function ended(harness = 'claude_code'): InboxSnapshot {
    const shown = snapshot('done', 'full', harness);
    return { ...shown, sessions: shown.sessions.map(session => ({ ...session, launch_seq: 41 })) };
  }
  /* The go's route, which answers each post with `reply`, beside the
     sidecar's other routes. */
  function goRoute(reply: () => Response | Promise<Response> = () => json({ ask_id: REOPEN.ask_id, state: 'answered', sent_at: new Date().toISOString() })) {
    const base = vi.mocked(authFetch).getMockImplementation()!;
    const posted: unknown[] = [];
    vi.mocked(authFetch).mockImplementation(async (input, options = {}) => {
      if (new URL(String(input)).pathname === `/api/v1/factory/asks/${REOPEN.ask_id}/answer`) {
        posted.push(JSON.parse(String(options.body)));
        return reply();
      }
      return base(input, options);
    });
    return posted;
  }
  async function sentTab(seed: Partial<Sidecar>, inbox = ended()) {
    const state = sidecar({ coordinator: COORDINATOR, ...seed });
    await show({ inbox });
    const panel = await openTray();
    fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
    return { state, panel };
  }
  afterEach(() => {
    resetTrayReopenDrafts();
    resetComposerDrafts();
  });

  it.each([
    ['claude_code', true, FROZEN], ['codex_engine', true, FROZEN], ['anton', true, FROZEN],
    ['claude_code', false, FROZEN], ['codex_engine', false, FROZEN], ['claude_code', false, HOLDS],
  ] as const)('offers Reopen for a stopped %s writer of a Done item (closed when shown: %s, authority: %o)', async (harness, initiallyClosed, authority) => {
    const writer = { ...START_WORK, harness, state: 'stopped' as const, closed_item_reopen: initiallyClosed };
    const state = sidecar({ notes: [RUNS], writer, coordinator: COORDINATOR });
    worktreeAuthority.mockResolvedValue(authority);
    traySend.mockImplementationOnce(async () => {
      state.notes = [];
      state.sends = [sendRow('s1', 'proposed', 0, { reopen: REOPEN, harness, note_count: 1 })];
      return { kind: 'proposed', sendId: 's1', agentName: 'build-1', harness, reopen: REOPEN };
    });
    await show({ inbox: snapshot('stopped', 'full', harness) });
    const panel = await openTray();
    const send = panel.getByRole('button', { name: 'Send to Build' });
    await waitFor(() => expect(send).toBeEnabled());
    state.writer = { ...writer, closed_item_reopen: true };
    fireEvent.click(send);
    await waitFor(() => expect(panel.getByRole('button', { name: 'Reopen Build' })).toBeEnabled());
    expect(traySend).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pageId: 'pg', to: 'writer', harness }));
    expect(requestResume).not.toHaveBeenCalled();
    expect(trayReopen).not.toHaveBeenCalled();
    expect(trayReopenSend).not.toHaveBeenCalled();
  });

  it('leaves a stopped writer alone if the latest recipient read fails before Resume', async () => {
    const state = sidecar({ notes: [RUNS], writer: { ...START_WORK, state: 'stopped', closed_item_reopen: false } });
    requestResume.mockResolvedValue(false);
    await show({ inbox: snapshot('stopped') });
    const panel = await openTray();
    state.notesStatus = 503;
    fireEvent.click(panel.getByRole('button', { name: 'Send to Build' }));
    await settle();
    expect(requestResume).not.toHaveBeenCalled();
    expect(traySend).not.toHaveBeenCalled();
    expectNotes(1);
  });

  it.each<[string, (panel: ReturnType<typeof tray>) => unknown]>([
    ['Reopen Build', panel => fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }))],
    ['Send to the coordinator', panel => pickMore('Send to the coordinator', rowOf(panel, 's1'))],
  ])('holds %s back while the draft clashes with a newer version, with the reason on its row', async (_, press) => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    const posted = goRoute();
    openEdit.left = { save: 'clash', stored: null };
    onTestFinished(() => { openEdit.left = null; });
    await press(panel);
    expect(await within(rowOf(panel, 's1')).findByRole('alert')).toHaveTextContent('A newer version of this page clashes with your draft, so nothing was sent.');
    expect(posted).toEqual([]);
    expect(trayReopen).not.toHaveBeenCalled();
    expect(trayTransfer).not.toHaveBeenCalled();
    expect(panel.getByRole('button', { name: 'Reopen Build' })).toBeEnabled();
  });

  it.each(['go', 'launch'] as const)('keeps the coordinator available if the checkout disappears at %s', async (at) => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    if (at === 'go') goRoute(() => json({ detail: 'checkout_unavailable' }, 409));
    else {
      goRoute();
      trayReopen.mockResolvedValueOnce({ kind: 'reopen_refused', reason: 'checkout_unavailable' });
    }
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    const row = within(rowOf(panel, 's1'));
    expect(await row.findByRole('alert')).toHaveTextContent('Build’s saved working folder is unavailable. Send your notes to the coordinator.');
    expect(row.queryByRole('button', { name: 'Reopen Build' })).toBeNull();
    expect(row.getByRole('button', { name: 'Send to the coordinator' })).toBeEnabled();
    if (at === 'go') expect(trayReopen).not.toHaveBeenCalled();
    const reopen = (await openMore(rowOf(panel, 's1'))).getByRole('menuitem', { name: /^Reopen Build/ });
    expect(reopen).toHaveAttribute('aria-disabled', 'true');
    expect(reopen).toHaveTextContent('Reopen BuildBuild’s saved working folder is unavailable. Send your notes to the coordinator.');
  });

  it('moves focus to Sent when Send proposes reopening the writer', async () => {
    const state = sidecar({ notes: [RUNS], writer: { ...START_WORK, state: 'done' } });
    traySend.mockImplementationOnce(async () => {
      state.notes = [];
      state.sends = [sendRow('s1', 'proposed', 0, { reopen: REOPEN, harness: 'claude_code', note_count: 1 })];
      return { kind: 'proposed', sendId: 's1', agentName: 'build-1', harness: 'claude_code', reopen: REOPEN };
    });
    await show({ inbox: ended() });
    const panel = await openTray();
    const user = userEvent.setup();
    await user.click(panel.getByText('Recipient', { selector: 'summary' }));
    await user.click(panel.getByRole('radio', { name: /^Build/ }));
    const send = panel.getByRole('button', { name: 'Send to Build' });
    await waitFor(() => expect(send).toBeEnabled());
    await user.click(send);
    await waitFor(() => expect(panel.getByRole('button', { name: 'Sent 1' })).toHaveFocus());
    expect(rowOf(panel, 's1')).toHaveTextContent(PROPOSED);
  });

  it('moves focus from Retry to Reopen when the writer ended before the retry', async () => {
    const { state, panel } = await sentTab({ sends: [sendRow('s1', 'needs_attention', 1, { reason: 'typed_not_sent' })] });
    trayRetry.mockImplementationOnce(async () => {
      state.sends = [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })];
      return { kind: 'proposed', sendId: 's1', agentName: 'build-1', harness: 'claude_code', reopen: REOPEN };
    });
    await userEvent.setup().click(panel.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(panel.getByRole('button', { name: 'Reopen Build' })).toHaveFocus());
  });

  it('reads "Proposed: ..." in the amber tone with the attention border, and offers Reopen <agent>, Send to the coordinator, Resolve and Back to tray', async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN })] });
    const row = rowOf(panel, 's1');
    expect(within(row).getByText(PROPOSED)).toHaveClass('text-warning-text');
    expect(row).toHaveAttribute('data-attention', '');
    expect(buttonsOf(row)).toEqual(['Reopen Build', 'Resolve', '']);
    expect(await moreOf(row)).toEqual(['Send to the coordinator', 'Back to tray']);
    expect(within(row).getByRole('button', { name: 'Reopen Build' })).toHaveClass('btn', 'default', 'sm');
    expect(panel.getByRole('button', { name: 'Sent 1' })).toBeInTheDocument();
  });

  it.each(['Resolve', 'Back to tray'])('%s closes a Proposed send without approval, reopen or transfer', async action => {
    const { state, panel } = await sentTab({
      sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, note_count: 1 })], carried: { s1: [RUNS] },
    });
    const posted = goRoute();
    if (action === 'Resolve') fireEvent.click(within(rowOf(panel, 's1')).getByRole('button', { name: action }));
    else await pickMore(action, rowOf(panel, 's1'));
    await waitFor(() => expect(action === 'Resolve' ? state.resolved : state.takenBack).toEqual(['s1']));
    await settle();
    expect(document.querySelector('[data-open-sends] [data-send-id="s1"]')).toBeNull();
    expect(panel.queryByText(PROPOSED)).toBeNull();
    expect(posted).toEqual([]);
    expect(trayReopenCheck).not.toHaveBeenCalled();
    expect(trayReopen).not.toHaveBeenCalled();
    expect(trayReopenSend).not.toHaveBeenCalled();
    expect(trayTransfer).not.toHaveBeenCalled();
  });

  it('posts one go and reopens once when two clicks arrive before the go answers', async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    const go = later<Response>();
    const posted = goRoute(() => go.promise);
    trayReopen.mockResolvedValueOnce({ kind: 'reopened' });
    const reopen = panel.getByRole('button', { name: 'Reopen Build' });
    act(() => {
      reopen.click();
      reopen.click();
    });
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(trayReopen).not.toHaveBeenCalled();
    await act(async () => { go.settle(json({ ask_id: REOPEN.ask_id, state: 'answered', sent_at: new Date().toISOString() })); });
    await waitFor(() => expect(trayReopen).toHaveBeenCalledTimes(1));
    expect(posted).toEqual([{ decision: 'reopen', opened_seq: 3 }]);
    expect(trayReopenCheck).toHaveBeenCalledTimes(1);
  });

  it('says which Anton needs updating when the go is refused before opening the composer', async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'anton' })] }, ended('anton'));
    const posted = goRoute(() => json({ detail: 'anton_too_old' }, 409));
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    expect(await within(rowOf(panel, 's1')).findByRole('alert')).toHaveTextContent(
      'The Anton in Cowork’s service can’t run Factory agents. Update it in Settings › Backend, then try again.');
    expect(posted).toHaveLength(1);
    expect(trayReopenDraft('build-1')).toBeNull();
    expect(trayReopenSend).not.toHaveBeenCalled();
  });

  const TRANSCRIPT_GONE = 'Build’s transcript is gone. Reopen checks again once it’s back, or send your notes to the coordinator.';
  it("keeps Reopen on beside its reason while the sidecar marked the writer's transcript gone, so Reopen checks it again, and keeps Send to the coordinator",
    async () => {
      const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: { ...REOPEN, off: 'transcript_missing' } })] });
      const row = rowOf(panel, 's1');
      expect(within(row).getByRole('button', { name: 'Reopen Build' })).toBeEnabled();
      expect(within(row).getByText(TRANSCRIPT_GONE)).toHaveAttribute('data-reopen-off', 'transcript_missing');
      expect(await moreOf(row)).toContain('Send to the coordinator');
    });

  it('offers only Resolve and Back to tray as alternatives to Reopen when the project has no coordinator', async () => {
    const { panel } = await sentTab({
      coordinator: null, sends: [sendRow('s1', 'proposed', 1, { reopen: { ...REOPEN, off: 'transcript_missing' }, harness: 'claude_code' })],
    });
    const row = rowOf(panel, 's1');
    expect(row).toHaveTextContent('Build’s transcript is gone. Reopen checks again once it’s back. Resolve it, or bring its notes back to the tray.');
    expect(row).not.toHaveTextContent(/coordinator/i);
    expect(await moreOf(row)).toEqual(['Back to tray']);
    await userEvent.keyboard('{Escape}');
    goRoute(() => json({ reason: 'moved_on' }, 409));
    fireEvent.click(within(row).getByRole('button', { name: 'Reopen Build' }));
    expect(await within(row).findByRole('alert')).toHaveTextContent('This send can’t reopen Build. Resolve it, or bring its notes back to the tray.');
    expect(row).not.toHaveTextContent(/coordinator/i);
    expect(row).not.toHaveAttribute('data-transferable');
  });

  it('shows the missing transcript without an alert when it disappeared after the check and the go', async () => {
    const { state, panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    const posted = goRoute();
    trayReopen.mockImplementationOnce(async () => {
      state.sends = [sendRow('s1', 'proposed', 1, {
        reopen: { ...REOPEN, go: 'recorded', off: 'transcript_missing' }, harness: 'claude_code',
      })];
      return { kind: 'transcript_missing' };
    });
    panel.getByRole('button', { name: 'Reopen Build' }).focus();
    await userEvent.setup().keyboard('{Enter}');
    await waitFor(() => expect(rowOf(panel, 's1')).toHaveTextContent(TRANSCRIPT_GONE));
    expect(posted).toHaveLength(1);
    const row = within(rowOf(panel, 's1'));
    expect(row.queryByRole('alert')).toBeNull();
    expect(row.getByRole('button', { name: 'Reopen Build' })).toBeEnabled();
    await waitFor(() => expect(row.getByRole('button', { name: 'Resolve' })).toHaveFocus());
    expect(await moreOf(rowOf(panel, 's1'))).toContain('Send to the coordinator');
  });

  it("turns Reopen off for a writer whose CLI isn't on this laptop, over a transcript the sidecar marked gone", async () => {
    const read = { kind: 'version', version: '1.0.0', path: '/usr/local/bin/cli' } as const;
    health.bridge = { cliVersions: vi.fn(async () => ({ claude: { kind: 'not_installed' }, codex: read })) } as unknown as FactoryHealthBridge;
    const { panel } = await sentTab({
      sends: [sendRow('s1', 'proposed', 1, { reopen: { ...REOPEN, off: 'transcript_missing' }, harness: 'claude_code' })],
    });
    const row = rowOf(panel, 's1');
    await settle();
    await waitFor(() => expect(within(row).queryByRole('button', { name: 'Reopen Build' })).toBeNull());
    expect(row).toHaveTextContent('Build’s harness isn’t on this laptop, so it can’t reopen.');
    expect(row).not.toHaveTextContent(TRANSCRIPT_GONE);
  });

  it("checks the writer's transcript before the go, and records no go while it's gone, so the row shows why", async () => {
    const { state, panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    const posted = goRoute();
    trayReopenCheck.mockImplementationOnce(async () => {
      state.sends = [sendRow('s1', 'proposed', 1, { reopen: { ...REOPEN, off: 'transcript_missing' }, harness: 'claude_code' })];
      return { kind: 'transcript_missing' };
    });
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    await waitFor(() => expect(rowOf(panel, 's1')).toHaveTextContent(TRANSCRIPT_GONE));
    expect(trayReopenCheck).toHaveBeenCalledExactlyOnceWith({ harness: 'claude_code', sessionId: 'build-1', launchSeq: 41 });
    expect(posted).toEqual([]);
    expect(trayReopen).not.toHaveBeenCalled();
    expect(within(rowOf(panel, 's1')).queryByRole('alert')).toBeNull();
    expect(within(rowOf(panel, 's1')).getByRole('button', { name: 'Reopen Build' })).toBeEnabled();
  });

  it("records no go and says to try again when the check got no answer", async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    const posted = goRoute();
    trayReopenCheck.mockResolvedValueOnce({ kind: 'not_reopened', reason: 'unavailable' });
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    expect(await within(rowOf(panel, 's1')).findByRole('alert')).toHaveTextContent('Couldn’t reopen Build. Try again in a moment.');
    expect(posted).toEqual([]);
    expect(trayReopen).not.toHaveBeenCalled();
    expect(within(rowOf(panel, 's1')).getByRole('button', { name: 'Reopen Build' })).toBeEnabled();
  });

  it("records the go again once the check finds a transcript the sidecar marked gone, which clears the mark, then reopens", async () => {
    const reopen = { ...REOPEN, go: 'recorded', off: 'transcript_missing' } as const;
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen, harness: 'claude_code' })] });
    const posted = goRoute();
    const postedAt: Record<string, number> = {};
    trayReopenCheck.mockImplementationOnce(async () => { postedAt.check = posted.length; return { kind: 'checked' }; });
    trayReopen.mockImplementationOnce(async () => { postedAt.reopen = posted.length; return { kind: 'reopened' }; });
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    await waitFor(() => expect(trayReopen).toHaveBeenCalledTimes(1));
    expect(postedAt).toEqual({ check: 0, reopen: 1 });
    expect(posted).toEqual([{ decision: 'reopen', opened_seq: 3 }]);
  });

  it.each<[TrayReopenOff, string]>([
    ['work_item_closed', 'Its work item is closed, so Build can’t reopen.'],
    ['task_deleted', 'Build’s Code task was deleted, so it can’t reopen.'],
    ['chat_deleted', 'Build’s chat was deleted, so it can’t reopen.'],
    ['coordinator_replaced', 'A newer coordinator replaced Build, so it can’t reopen.'],
    ['conversation_unknown', 'Cowork never learned Build’s Codex conversation, so it can’t reopen.'],
    ['branch_folder_removed', 'Build’s branch folder was removed, so it can’t reopen.'],
    ['checkout_unavailable', 'Build’s saved working folder is unavailable.'],
    ['branch_held', 'Review holds Build’s branch, so Build can’t reopen.'],
  ])("turns Reopen off with its reason while the sidecar says %s, and keeps Send to the coordinator", async (off, words) => {
    const reopen = { ...REOPEN, go: 'recorded', off, ...(off === 'branch_held' && { held_by: 'Review' }) } as const;
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen })] });
    const row = rowOf(panel, 's1');
    expect(within(row).getByText(`${words} Send your notes to the coordinator.`)).toHaveAttribute('data-reopen-off', off);
    /* The way on that works takes Reopen's place, and ⋯ keeps Reopen with its reason. */
    expect(buttonsOf(row)).toEqual(['Send to the coordinator', 'Resolve', '']);
    const item = (await openMore(row)).getByRole('menuitem', { name: /^Reopen Build/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent(words);
  });

  it('names the agent that holds the writer’s branch by its kind when the Inbox lists it', async () => {
    const shown = ended();
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: { ...REOPEN, go: 'recorded', off: 'branch_held', held_by: 'review-8cb51212' } })] },
      { ...shown, sessions: [...shown.sessions, { ...shown.sessions[0], session_id: 'review-1', name: 'review-8cb51212', flow_agent: 'review' }] });
    expect(rowOf(panel, 's1')).toHaveTextContent('Review holds Build’s branch, so Build can’t reopen.');
  });

  it("says another agent holds the writer's branch when the sidecar names no holder", async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: { ...REOPEN, go: 'recorded', off: 'branch_held', held_by: null } })] });
    const row = rowOf(panel, 's1');
    expect(within(row).queryByRole('button', { name: 'Reopen Build' })).toBeNull();
    expect(row).toHaveTextContent('Another agent holds Build’s branch, so Build can’t reopen. Send your notes to the coordinator.');
    expect(row).not.toHaveTextContent('Review');
  });

  it.each([
    ['claude_code', 'claude', true], ['codex_tab', 'codex', true], ['claude_code', 'codex', false], ['codex_engine', 'codex', false],
  ] as const)("turns a %s writer's Reopen off while %s isn't on this laptop (%s), and keeps Send to the coordinator",
    async (harness, missing, off) => {
      const read = { kind: 'version', version: '1.0.0', path: '/usr/local/bin/cli' } as const;
      health.bridge = { cliVersions: vi.fn(async () => ({ claude: read, codex: read, [missing]: { kind: 'not_installed' } })) } as unknown as FactoryHealthBridge;
      const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness })] });
      const row = rowOf(panel, 's1');
      await settle();
      const words = 'Build’s harness isn’t on this laptop, so it can’t reopen. Send your notes to the coordinator.';
      if (off) {
        await waitFor(() => expect(buttonsOf(row)).toEqual(['Send to the coordinator', 'Resolve', '']));
        expect(row).toHaveTextContent(words);
      } else {
        expect(within(row).getByRole('button', { name: 'Reopen Build' })).toBeEnabled();
        expect(row).not.toHaveTextContent(words);
        expect(await moreOf(row)).toContain('Send to the coordinator');
      }
    });

  it('reads "Reopening <agent>…" with no Reopen and no Send to the coordinator once a reopen used the go', async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: { ...REOPEN, go: 'used' } })] });
    const row = rowOf(panel, 's1');
    expect(row).toHaveTextContent('Reopening Build…');
    expect(row).not.toHaveTextContent(PROPOSED);
    expect(buttonsOf(row)).toEqual(['Resolve', 'Back to tray']);
  });

  it("says the send can't reopen, not to try again, when the reopen's answer was lost after it used the go", async () => {
    const { state, panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    goRoute();
    trayReopen.mockImplementationOnce(async () => {
      state.sends = [sendRow('s1', 'proposed', 1, { reopen: { ...REOPEN, go: 'used' }, harness: 'claude_code' })];
      return { kind: 'not_reopened', reason: 'relaunch_unanswered_timeout' };
    });
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    await waitFor(() => expect(rowOf(panel, 's1')).toHaveTextContent('Reopening Build…'));
    const alert = await within(rowOf(panel, 's1')).findByRole('alert');
    expect(alert).toHaveTextContent('This send can’t reopen Build.');
    expect(alert).not.toHaveTextContent('Try again in a moment.');
    expect(within(rowOf(panel, 's1')).queryByRole('button', { name: 'Reopen Build' })).toBeNull();
  });

  it("posts the go, then reopens a Claude Code writer through desktop main on its newest launch, with each passage where the reader finds it",
    async () => {
    /* The send carried "Part b" from version 2's line 3; the reader shows version 3, where it sits on line 5. */
    const passage = { note_id: 'n2', number: 1, resolved_version: 2, line: 3, anchor: anchor('Part b', 3, { version: 2 }) };
    const { state, panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code', passages: [passage] })] });
    const posted = goRoute();
    let postedAtReopen = 0;
    trayReopen.mockImplementation(async () => {
      postedAtReopen = posted.length;
      state.sends = [sendRow('s1', 'proposed', 1, { reopen: { ...REOPEN, go: 'used' }, harness: 'claude_code' })];
      return { kind: 'reopened' };
    });
    panel.getByRole('button', { name: 'Reopen Build' }).focus();
    await userEvent.setup().keyboard('{Enter}');
    await waitFor(() => expect(rowOf(panel, 's1')).toHaveTextContent('Reopening Build…'));
    expect(trayReopenCheck).toHaveBeenCalledExactlyOnceWith({ harness: 'claude_code', sessionId: 'build-1', launchSeq: 41 });
    expect(postedAtReopen).toBe(1);
    await waitFor(() => expect(within(rowOf(panel, 's1')).getByRole('button', { name: 'Resolve' })).toHaveFocus());
    expect(posted).toEqual([{ decision: 'reopen', opened_seq: 3 }]);
    expect(trayReopen).toHaveBeenCalledExactlyOnceWith({
      harness: 'claude_code', sendId: 's1', sessionId: 'build-1', pageId: 'pg', noteCount: 2, notes: [{ note_id: 'n2', resolved_version: 3, line: 5 }],
      launchSeq: 41,
    });
  });

  /* The page changed after the reader found the notes again, so the
     reopen route returned the send to the tray with the notes it named,
     and used no go. */
  it("marks the notes the hosted reopen named stale when the sidecar returned the send to the tray", async () => {
    const passage = { note_id: 'n1', number: 1, resolved_version: 3, line: 3, anchor: RUNS.anchor };
    const { state, panel } = await sentTab({
      sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code', note_count: 1, passages: [passage] })],
    });
    goRoute();
    trayReopen.mockImplementationOnce(async () => {
      state.sends = [sendRow('s1', 'returned', 1, { reason: 'stale_passage', harness: 'claude_code', note_count: 1 })];
      state.notes = [RUNS];
      return { kind: 'returned', sendId: 's1', agentName: null, reason: 'stale_passage', staleNoteIds: ['n1'] };
    });
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    await waitFor(() => expect(panel.getAllByRole('listitem')[0])
      .toHaveTextContent('The page changed after you sent. Check this passage, then send again.'));
    expect(trayReopen.mock.calls[0][0].notes).toEqual([{ note_id: 'n1', resolved_version: 3, line: 3 }]);
  });

  it('shows the notes typed into a writer whose tab is live again, which takes them as a Retry does', async () => {
    const { state, panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    goRoute();
    trayReopen.mockImplementation(async () => {
      state.sends = [sendRow('s1', 'typed', 0, { harness: 'claude_code' })];
      return { kind: 'typed', sendId: 's1', agentName: 'build-1', state: 'typed' };
    });
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    await waitFor(() => expect(rowOf(panel, 's1')).toHaveTextContent('Typed into Build'));
    expect(rowOf(panel, 's1')).not.toHaveAttribute('data-attention');
    expect(within(rowOf(panel, 's1')).queryByRole('alert')).toBeNull();
  });

  it('posts the recorded go again after the check, as after a reopen whose launch failed', async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: { ...REOPEN, go: 'recorded' }, harness: 'codex_tab' })] },
      ended('codex_tab'));
    const posted = goRoute();
    trayReopen.mockResolvedValue({ kind: 'reopened' });
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    await waitFor(() => expect(trayReopen).toHaveBeenCalledTimes(1));
    expect(trayReopenCheck).toHaveBeenCalledExactlyOnceWith({ harness: 'codex_tab', sessionId: 'build-1', launchSeq: 41 });
    expect(posted).toEqual([{ decision: 'reopen', opened_seq: 3 }]);
    expect(trayReopen.mock.calls[0][0]).toMatchObject({ harness: 'codex_tab', launchSeq: 41 });
  });

  it("keeps the row's Reopen with an alert when the reopen didn't go, and takes it away when the go was refused for good", async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    goRoute();
    trayReopen.mockResolvedValueOnce({ kind: 'not_reopened', reason: 'restore_checkout_failed' });
    const user = userEvent.setup();
    panel.getByRole('button', { name: 'Reopen Build' }).focus();
    await user.keyboard('{Enter}');
    expect(await within(rowOf(panel, 's1')).findByRole('alert')).toHaveTextContent('Couldn’t reopen Build. Try again in a moment.');
    expect(within(rowOf(panel, 's1')).getByRole('button', { name: 'Reopen Build' })).toBeEnabled();
    await waitFor(() => expect(within(rowOf(panel, 's1')).getByRole('button', { name: 'Reopen Build' })).toHaveFocus());
    goRoute(() => json({ reason: 'moved_on' }, 409));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(within(rowOf(panel, 's1')).getByRole('alert')).toHaveTextContent(
      'This send can’t reopen Build. Send it to the coordinator, resolve it, or bring its notes back to the tray.'));
    expect(within(rowOf(panel, 's1')).queryByRole('button', { name: 'Reopen Build' })).toBeNull();
    await waitFor(() => expect(within(rowOf(panel, 's1')).getByRole('button', { name: 'Resolve' })).toHaveFocus());
    expect(trayReopen).toHaveBeenCalledTimes(1);
  });

  it.each(['reopen_unavailable', 'go_used', 'branch_not_held'] as const)(
    "takes the row's Reopen away with an alert when desktop main's reopen was refused with %s, and keeps Send to the coordinator",
    async reason => {
      const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
      const posted = goRoute();
      trayReopen.mockResolvedValueOnce({ kind: 'reopen_refused', reason });
      fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
      expect(await within(rowOf(panel, 's1')).findByRole('alert')).toHaveTextContent(
        'This send can’t reopen Build. Send it to the coordinator, resolve it, or bring its notes back to the tray.');
      const row = rowOf(panel, 's1');
      expect(within(row).queryByRole('button', { name: 'Reopen Build' })).toBeNull();
      expect(within(row).getByRole('button', { name: 'Send to the coordinator' })).toBeEnabled();
      expect(posted).toEqual([{ decision: 'reopen', opened_seq: 3 }]);
      expect(trayReopen).toHaveBeenCalledTimes(1);
    });

  it.each([
    ['hooks_untrusted', 'Codex doesn’t trust Cowork’s hooks yet, so Build didn’t reopen. Trust them in Codex’s /hooks, then click Reopen Build again.'],
    ['hooks_not_listed', 'Codex’s hooks are turned off or not loaded, so Build didn’t reopen.'],
    ['hooks_unread', 'Cowork couldn’t ask Codex whether it trusts Cowork’s hooks, so Build didn’t reopen.'],
  ] as const)("says to trust Cowork's hooks and keeps Reopen when a Codex tab's reopen stopped with %s", async (reason, words) => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'codex_tab' })] }, ended('codex_tab'));
    goRoute();
    trayReopen.mockResolvedValueOnce({ kind: 'not_reopened', reason });
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    const alert = await within(rowOf(panel, 's1')).findByRole('alert');
    expect(alert).toHaveTextContent(words);
    expect(alert).toHaveTextContent('/hooks');
    expect(alert).not.toHaveTextContent('Try again in a moment.');
    expect(within(rowOf(panel, 's1')).getByRole('button', { name: 'Reopen Build' })).toBeEnabled();
  });

  it("names the window's proof and keeps Reopen when the go's route refused it", async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    goRoute(() => json({ detail: 'window_proof_required' }, 403));
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    const alert = await within(rowOf(panel, 's1')).findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t reopen Build: this window can’t prove it may write.');
    expect(alert).not.toHaveTextContent('Try again in a moment.');
    expect(within(rowOf(panel, 's1')).getByRole('button', { name: 'Reopen Build' })).toBeEnabled();
    expect(trayReopen).not.toHaveBeenCalled();
  });

  it("takes the row's Reopen away when the go's route no longer knows the ask", async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    goRoute(() => json({ detail: 'Ask not found' }, 404));
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    expect(await within(rowOf(panel, 's1')).findByRole('alert')).toHaveTextContent('This send can’t reopen Build.');
    expect(within(rowOf(panel, 's1')).queryByRole('button', { name: 'Reopen Build' })).toBeNull();
    expect(trayReopen).not.toHaveBeenCalled();
  });

  it.each([
    ['an extra folder', { kind: 'not_reopened', reason: 'extra_folder_unavailable', folder: '/Users/me/factory-notes' },
      ['An extra folder isn’t available: /Users/me/factory-notes', 'Build can’t start while this folder is missing or can’t be used.']],
    ['a missing skill', { kind: 'not_reopened', reason: 'skill_missing', slug: 'review-rules', chain: ['findings-format', 'review-rules'] },
      ['A required skill is missing: review-rules', 'Build’s skill requires review-rules, and this project’s Skills library doesn’t have it.']],
    ['a skill the reopen send route refused', { kind: 'reopen_refused', reason: 'skill_unavailable' },
      ['Build can\'t start: a skill it uses from your Skills library']],
  ] as const)("names %s that stopped the reopen with the agent page's words, and keeps Reopen", async (_, outcome, words) => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
    goRoute();
    trayReopen.mockResolvedValueOnce(outcome);
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    const alert = await within(rowOf(panel, 's1')).findByRole('alert');
    for (const line of words) expect(alert).toHaveTextContent(line);
    expect(alert).not.toHaveTextContent('Try again in a moment.');
    expect(within(rowOf(panel, 's1')).getByRole('button', { name: 'Reopen Build' })).toBeEnabled();
  });

  /* The writer's Claude Code config folder sits inside a Project's Library
     folder, so desktop main stopped the reopen. The stop keeps the writer
     restorable, and the sidecar moves the send to Needs attention at its
     quitting receipt. */
  const NOTES_OVERLAP = { libraryFolder: '/Users/me/notes', configFolder: '/Users/me/notes/claude' };
  const NOTES_OVERLAP_LINE = 'An agent keeps its settings in /Users/me/notes/claude, which is, holds or sits inside /Users/me/notes, a Project’s '
    + 'Library folder, so the agent would write its own files there. If your shell sets CLAUDE_CONFIG_DIR, CLAUDE_CODE_PLUGIN_CACHE_DIR or '
    + 'CODEX_HOME to /Users/me/notes/claude, set it to a folder outside /Users/me/notes that doesn’t hold it either, then try again. '
    + 'Otherwise, delete the Project whose Library folder is /Users/me/notes.';
  it.each([
    ['still Proposed', sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' }), PROPOSED, 'Reopen Build'],
    ['moved to Needs attention', sendRow('s1', 'needs_attention', 1, { reason: 'writer_interrupted', harness: 'claude_code' }),
      'Needs attention: Build was interrupted', 'Retry'],
  ] as const)("names both folders in the row's alert when a Library folder over the writer's config folder stopped the reopen, with the send %s",
    async (_, after, line, action) => {
      const { state, panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'claude_code' })] });
      goRoute();
      trayReopen.mockImplementationOnce(async () => {
        state.sends = [after];
        return { kind: 'not_reopened', reason: 'library_folder_overlaps_config', overlap: NOTES_OVERLAP };
      });
      fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
      await waitFor(() => expect(rowOf(panel, 's1')).toHaveTextContent(line));
      // The row's line can land a render before its alert does.
      const alert = await within(rowOf(panel, 's1')).findByRole('alert');
      expect(alert).toHaveTextContent(NOTES_OVERLAP_LINE);
      expect(alert).not.toHaveTextContent('Try again in a moment.');
      expect(within(rowOf(panel, 's1')).getByRole('button', { name: action })).toBeEnabled();
    });

  it('names the writer and files before reopening from a thread and treats cancellation as complete', async () => {
    const thread = marginReplyThread('s1');
    const files = [{ kind: 'mention' as const, path: '/notes.txt', name: 'notes.txt' }];
    writeComposerDraft('build-1', { prompt: 'Unsent message', attachments: files });
    await sentTab({ threads: [thread], sends: [sendRow('s1', 'proposed', 1, {
      thread_id: thread.thread_id, harness: 'codex_engine', reopen: REOPEN,
    })] }, ended('codex_engine'));
    const card = await screen.findByRole('article', { name: thread.anchor.quote });
    fireEvent.click(within(card).getByRole('button', { name: 'Reopen Build' }));
    const modal = await screen.findByRole('dialog');
    expect(modal).toHaveTextContent('Replace your unsent message to Build and remove its attached files?');
    fireEvent.click(within(modal).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Reopen Build' })).toBeEnabled());
    expect(within(card).queryByRole('alert')).toBeNull();
    expect(readComposerDraft('build-1')).toMatchObject({ prompt: 'Unsent message', attachments: files });
    expect(trayReopenDraft('build-1')).toBeNull();
  });

  it.each(['codex_engine', 'anton'] as const)(
    "opens a %s writer on its Chat with the message its Send delivers bound to its composer after the go, and sends nothing",
    async (harness) => {
      const opened: unknown[] = [];
      const stop = onOpenFactoryAgentPage(target => { opened.push(target); });
      const passage = { note_id: 'n1', number: 1, resolved_version: 3, line: 3, anchor: RUNS.anchor };
      const sent = sendRow('s1', 'proposed', 1, {
        reopen: REOPEN, harness, note_count: 1, sent_notes: [{ ...RUNS, line: 3 }], passages: [passage], reopen_message: REOPEN_MESSAGE,
      });
      const { panel } = await sentTab({ sends: [sent] }, ended(harness));
      const posted = goRoute();
      fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
      await waitFor(() => expect(opened).toEqual(['build-1']));
      stop();
      expect(posted).toEqual([{ decision: 'reopen', opened_seq: 3 }]);
      const bound = trayReopenDraft('build-1');
      expect(bound).toMatchObject({
        sessionId: 'build-1', sendId: 's1', pageId: 'pg', noteCount: 1, harness, text: REOPEN_MESSAGE,
        notes: [{ note_id: 'n1', resolved_version: 3, line: 3 }],
      });
      if (harness === 'codex_engine') expect(readComposerDraft('build-1')?.prompt).toBe(REOPEN_MESSAGE);
      else expect(getDraft('build-1')).toBe(REOPEN_MESSAGE);
      expect(trayReopen).not.toHaveBeenCalled();
      expect(trayReopenSend).not.toHaveBeenCalled();
      expect(trayReopenCheck).not.toHaveBeenCalled();
    },
  );

  it.each(['codex_engine', 'anton'] as const)(
    "asks before the notes replace a %s writer's unsent draft: No posts no go and keeps the draft, Confirm binds the notes",
    async (harness) => {
      if (harness === 'codex_engine') writeComposerDraft('build-1', { prompt: 'my own words', attachments: [] });
      else setDraft('build-1', 'my own words');
      const opened: unknown[] = [];
      const stop = onOpenFactoryAgentPage(target => { opened.push(target); });
      const sent = sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness, note_count: 1, sent_notes: [{ ...RUNS, line: 3 }] });
      const { panel } = await sentTab({ sends: [sent] }, ended(harness));
      const posted = goRoute();
      const draft = () => (harness === 'codex_engine' ? readComposerDraft('build-1')?.prompt : getDraft('build-1'));
      fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
      const asked = await screen.findByRole('dialog');
      expect(asked).toHaveTextContent('Replace your unsent message to Build with these notes?');
      fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(posted).toEqual([]);
      expect(trayReopenDraft('build-1')).toBeNull();
      expect(draft()).toBe('my own words');
      expect(opened).toEqual([]);

      fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
      fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm' }));
      await waitFor(() => expect(opened).toEqual(['build-1']));
      stop();
      expect(posted).toEqual([{ decision: 'reopen', opened_seq: 3 }]);
      expect(draft()).toBe(trayReopenDraft('build-1')?.text);
      clearDraft('build-1');
    },
  );

  it.each([
    ['codex_engine', 'Resolve'], ['codex_engine', 'Back to tray'], ['codex_engine', 'Send to the coordinator'],
    ['anton', 'Resolve'], ['anton', 'Back to tray'], ['anton', 'Send to the coordinator'],
  ] as const)("takes the bound notes out of the composer of the writer (%s) once %s moved the send", async (harness, action) => {
    const stop = onOpenFactoryAgentPage(() => {});
    const sent = sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness, note_count: 1, sent_notes: [{ ...RUNS, line: 3 }] });
    const { state, panel } = await sentTab({ sends: [sent] }, ended(harness));
    goRoute();
    trayTransfer.mockImplementation(async () => {
      state.sends = [sendRow('s1', 'read', 0, { to: 'coordinator', session_id: 'coord-auth' })];
      return { kind: 'typed', sendId: 's1', agentName: 'Coordinator', state: 'read' };
    });
    const draft = () => (harness === 'codex_engine' ? readComposerDraft('build-1')?.prompt ?? '' : getDraft('build-1'));
    fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
    await waitFor(() => expect(trayReopenDraft('build-1')).not.toBeNull());
    stop();
    expect(draft()).toBe(trayReopenDraft('build-1')?.text);
    if (action === 'Resolve') fireEvent.click(within(rowOf(panel, 's1')).getByRole('button', { name: action }));
    else await pickMore(action, rowOf(panel, 's1'));
    await waitFor(() => expect(trayReopenDraft('build-1')).toBeNull());
    expect(draft()).toBe('');
  });

  it.each(['codex_engine', 'anton'] as const)(
    "keeps the bound notes in the composer of the writer (%s) when the sidecar refuses Send to the coordinator and the send stays Proposed",
    async (harness) => {
      const stop = onOpenFactoryAgentPage(() => {});
      const sent = sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness, note_count: 1, sent_notes: [{ ...RUNS, line: 3 }] });
      const { panel } = await sentTab({ sends: [sent] }, ended(harness));
      goRoute();
      trayTransfer.mockResolvedValue({ kind: 'returned', sendId: 's1', agentName: null, reason: 'no_coordinator', staleNoteIds: [] });
      const draft = () => (harness === 'codex_engine' ? readComposerDraft('build-1')?.prompt ?? '' : getDraft('build-1'));
      fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
      await waitFor(() => expect(trayReopenDraft('build-1')).not.toBeNull());
      stop();
      const bound = trayReopenDraft('build-1')?.text;
      await pickMore('Send to the coordinator', rowOf(panel, 's1'));
      await waitFor(() => expect(trayTransfer).toHaveBeenCalledOnce());
      // The outcome shows in the Notes tab, after the release would have run.
      await waitFor(() => expect(panel.getByRole('button', { name: /^Sent/ })).toHaveAttribute('aria-expanded', 'false'));
      expect(trayReopenDraft('build-1')).toMatchObject({ sendId: 's1', text: bound });
      expect(draft()).toBe(bound);
      clearDraft('build-1');
    },
  );

  /* Send to the coordinator moved the send, so it names the coordinator's
     session, and its answer came after: the Codex · MindsHub coordinator's
     queue was full, which returns the send in a return the Sent tab doesn't
     list, or desktop main got no answer. */
  const MOVED: readonly [string, TraySendRow, TrayRetryOutcome][] = [
    ['queue_full', sendRow('s1', 'returned', 1, { to: 'coordinator', session_id: 'coord-auth', reason: 'queue_full' }),
      { kind: 'returned', sendId: 's1', agentName: null, reason: 'queue_full', staleNoteIds: [] }],
    ['no answer', sendRow('s1', 'queued', 1, { to: 'coordinator', session_id: 'coord-auth' }), { kind: 'failed', failure: 'unavailable' }],
  ];
  it.each((['codex_engine', 'anton'] as const).flatMap(harness => MOVED.map(([answer, moved, outcome]) => [harness, answer, moved, outcome] as const)))(
    "takes the bound notes out of the composer of the writer (%s) once the next sends read no longer lists the send as Proposed, after a Send to the coordinator that moved it answered %s",
    async (harness, _answer, moved, outcome) => {
      const stop = onOpenFactoryAgentPage(() => {});
      const sent = sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness, note_count: 1, sent_notes: [{ ...RUNS, line: 3 }] });
      const { state, panel } = await sentTab({ sends: [sent] }, ended(harness));
      goRoute();
      trayTransfer.mockImplementation(async () => {
        state.sends = [moved];
        return outcome;
      });
      const draft = () => (harness === 'codex_engine' ? readComposerDraft('build-1')?.prompt ?? '' : getDraft('build-1'));
      fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
      await waitFor(() => expect(trayReopenDraft('build-1')).not.toBeNull());
      stop();
      expect(draft()).toBe(trayReopenDraft('build-1')?.text);
      const reads = state.reads.sends;
      await pickMore('Send to the coordinator', rowOf(panel, 's1'));
      await waitFor(() => expect(trayReopenDraft('build-1')).toBeNull());
      expect(state.reads.sends).toBeGreaterThan(reads);
      expect(draft()).toBe('');
    },
  );

  it("takes the bound notes out of the writer's composer once a sends read shows the send moved to the coordinator, after a reload kept only the draft store",
    async () => {
      const stop = onOpenFactoryAgentPage(() => {});
      const sent = sendRow('s1', 'proposed', 1, { reopen: REOPEN, harness: 'anton', note_count: 1, sent_notes: [{ ...RUNS, line: 3 }] });
      const state = sidecar({ coordinator: COORDINATOR, sends: [sent] });
      const view = await show({ inbox: ended('anton') });
      const panel = await openTray();
      fireEvent.click(panel.getByRole('button', { name: /^Sent/ }));
      goRoute();
      fireEvent.click(panel.getByRole('button', { name: 'Reopen Build' }));
      await waitFor(() => expect(trayReopenDraft('build-1')).not.toBeNull());
      stop();
      expect(getDraft('build-1')).toBe(trayReopenDraft('build-1')?.text);
      forgetTrayReopenDraftsInMemory();
      /* Another window sent the notes to the coordinator, and its tray_send.changed reaches the page. */
      state.sends = [sendRow('s1', 'read', 1, { to: 'coordinator', session_id: 'coord-auth' })];
      view.again({ changed: 1 });
      await waitFor(() => expect(getDraft('build-1')).toBe(''));
      expect(trayReopenDraft('build-1')).toBeNull();
    });

  it('shows the load error for a reopen message on a send that is not Proposed', async () => {
    const { panel } = await sentTab({ sends: [sendRow('s1', 'typed', 1, { reopen_message: REOPEN_MESSAGE })] });
    expect(panel.getByRole('alert')).toHaveTextContent('Couldn’t load your sends.');
  });

  it('sends a Proposed send to the coordinator on its explicit action', async () => {
    const { state, panel } = await sentTab({ sends: [sendRow('s1', 'proposed', 1, { reopen: REOPEN })] });
    trayTransfer.mockImplementation(async () => {
      state.sends = [sendRow('s1', 'read', 0, { to: 'coordinator', session_id: 'coord-auth' })];
      return { kind: 'typed', sendId: 's1', agentName: 'Coordinator', state: 'read' };
    });
    await pickMore('Send to the coordinator', rowOf(panel, 's1'));
    await waitFor(() => expect(trayTransfer).toHaveBeenCalledExactlyOnceWith({ harness: 'anton', sendId: 's1', pageId: 'pg', noteCount: 2, notes: [] }));
    expect(trayReopen).not.toHaveBeenCalled();
  });
});
