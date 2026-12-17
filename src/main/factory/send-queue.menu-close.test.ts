import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import {
  ASK_OVER_TEXT_WORDS, SUGGESTION_TEXT, askOverTextScreen, fixtureScreen, inputScreen, suggestionScreen,
} from '../../../tests/helpers/claudeScreens';
import { FACTORY_TRAY_NOTES_PATH, type HostedTraySendAnswer, type SendRecordWrite } from '../../shared/factory-contract';
import type { ScreenRead, ScreenSnapshot } from './claude-screen';
import type { ClaudeHookSeen } from './cowork-hook';
import type { SidecarTarget } from './launch-client';
import type { InputHold, TypingTerminal } from './launcher';
import { createRedirectCounter, type RedirectCounter, type SendContext } from './redirects';
import {
  createSendQueue, SEND_QUEUE_INPUT_RECHECK_MS, SEND_QUEUE_POLL_MS, type RecordAnswer, type SendQueue, type SendQueueClock,
  type SendQueueSidecar, type SidecarAnswer,
} from './send-queue';
import type { TypingClock } from './terminal-typing';
import { createTrayTyping, createTypingTurns } from './tray-send';

/*
 * A Chat message queued while a menu shows in the writer's tab, through the
 * real prompt log (redirects.ts), the real tray typing and the real send
 * queue, over Claude Code's recorded screens. The user answers the
 * menu in the tab with keys other than a lone digit, Enter or Esc, and the
 * message types once the menu has closed and the box shows empty, within a
 * few of the queue's checks.
 */

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const TARGET: SidecarTarget = { origin: 'http://127.0.0.1:47311', headers: { Authorization: 'Bearer b-1' }, generation: 'gen-1' };
const ENTERED = '2026-12-16T15:00:01.000Z';
const START = Date.parse('2026-12-16T15:00:00.000Z');
const RECORD_ID = `rec_${'1'.padStart(32, '0')}`;
const TEXT = 'hand off without a draft PR';
const DOWN = '\x1b[B';
const DENIED: Partial<ClaudeHookSeen> = { source: 'user', reason: 'permission_denied', via: 'terminal' };

function hook(event: string, more: Partial<ClaudeHookSeen> = {}): ClaudeHookSeen {
  return {
    event, notificationType: null, source: null, reason: null, via: null, toolName: null, toolUseId: null, toolCall: null, agentId: null,
    startedAt: 0, promptHead: null, ...more,
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function answered<T>(value: T): SidecarAnswer<T> {
  return { kind: 'answered', value, target: TARGET };
}

/* The writer's tab: its prompt log and tool marks are the real counter's,
   and its screen shows `shown` until Cowork's first write, then what
   `drawn` draws from Cowork's writes, or Cowork's words in an empty box. */
class MenuTab implements TypingTerminal {
  readonly harness = 'claude_code' as const;
  readonly written: string[] = [];
  shown: ScreenSnapshot;
  drawn: ((written: readonly string[]) => ScreenSnapshot) | null = null;
  constructor(private readonly counter: RedirectCounter, first: ScreenSnapshot) {
    this.shown = first;
  }
  async write(data: string) { this.written.push(data); return { writtenAt: ENTERED } as const; }
  async screen(): Promise<ScreenRead> {
    if (this.written.length === 0) return { kind: 'read', screen: this.shown };
    return { kind: 'read', screen: this.drawn ? this.drawn(this.written) : inputScreen(this.written.filter((data) => data !== '\r').join('')) };
  }
  promptInput(context: SendContext) { return this.counter.promptInput(SESSION, { ...context, permissionMode: null }); }
  watchTakeBack() { return () => {}; }
  watchRestore() { return () => {}; }
  submitHeld() { return this.counter.submitHeld(SESSION); }
  async editorMode() { return 'normal' as const; }
  running() { return true; }
  planGoCommand() { return null; }
  planGoTyped() {}
  inputMark() { return this.counter.inputMark(); }
  typedSince(mark: number) { return this.counter.keysSince(SESSION, mark); }
  stoppedSince(mark: number) { return this.counter.stopKeysSince(SESSION, mark); }
  userKeysSince(mark: number) { return this.counter.userKeysSince(SESSION, mark); }
  toolPending() { return this.counter.toolPending(SESSION); }
  async inputHold(): Promise<InputHold | null> { return null; }
}

/* Lets the queue's promise chains run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 30; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

/* The send queue's clock, whose timers run only as the test moves it on. */
class ManualClock implements SendQueueClock {
  at = START;
  private timers: Array<{ readonly at: number; readonly run: () => void }> = [];
  readonly now = () => this.at;
  readonly wall = () => new Date(this.at);
  readonly after = (ms: number, run: () => void) => {
    const timer = { at: this.at + ms, run };
    this.timers.push(timer);
    return () => { this.timers = this.timers.filter((pending) => pending !== timer); };
  };
  async advance(ms: number): Promise<void> {
    const end = this.at + ms;
    await settle();
    for (;;) {
      const next = this.timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.at = next.at;
      this.timers = this.timers.filter((timer) => timer !== next);
      next.run();
      await settle();
    }
    this.at = end;
    await settle();
  }
}

/* The sidecar answers every release and record write `to_type` with the
   writer idle, after a question the writer asked. */
class IdleSidecar implements SendQueueSidecar {
  private record(state: RecordAnswer['state']): RecordAnswer {
    return {
      state, reason: null, agentName: 'build-7', text: null, delivered: 'to_type', harness: 'claude_code', writerState: 'idle',
      askedSincePrompt: true, recentPrompts: [],
    };
  }
  async release() {
    const answer: HostedTraySendAnswer = {
      send_id: 'ts_1', session_id: SESSION, agent_name: 'build-7', harness: 'claude_code', delivered: 'to_type', reason: null,
      writer_state: 'idle', parts: [], inline: true, asked_since_prompt: true, recent_prompts: [],
    };
    return answered(answer);
  }
  async deliver() { return answered('returned' as const); }
  async editNotes() { return answered('queued' as const); }
  async writeRecord(_id: string, body: SendRecordWrite) { return answered(this.record(body.state === 'queued' ? 'queued' : body.state)); }
  async takeRecord() { return answered('removed' as const); }
  async resolveRecord() { return answered('resolved' as const); }
  async recordWords() { return answered(null); }
  async queuedSends() { return answered({ traySends: [], records: [], returned: [] }); }
}

interface Rig {
  readonly tab: MenuTab;
  readonly counter: RedirectCounter;
  readonly queue: SendQueue;
  readonly clock: ManualClock;
  /* A key the user pressed in the tab now. */
  key(data: string): Promise<void>;
  /* A hook the writer's Claude Code ran now. */
  hook(event: string, more?: Partial<ClaudeHookSeen>): void;
  held(): string;
}

async function rig(first: string | ScreenSnapshot): Promise<Rig> {
  const clock = new ManualClock();
  const counter = createRedirectCounter({
    fetch: async () => json(200, { recorded: true }), origin: () => 'http://127.0.0.1:26866', headers: () => ({ Authorization: 'Bearer s' }),
    now: () => new Date(clock.at), timeoutMs: 1_000,
  });
  const tab = new MenuTab(counter, typeof first === 'string' ? (await fixtureScreen(first)).screen : first);
  const sidecar = new IdleSidecar();
  let queue: SendQueue | null = null;
  const typingClock: TypingClock = { now: () => clock.at, sleep: async (ms) => { clock.at += ms; } };
  const typing = createTrayTyping({
    fetch: (async (input: RequestInfo | URL) => (new URL(String(input)).pathname === FACTORY_TRAY_NOTES_PATH
      ? json(200, { notes: [], writer: { session_id: SESSION, agent_name: 'build-7', harness: 'claude_code' }, returned: null })
      : json(404, {}))) as typeof fetch,
    sidecar: () => TARGET,
    terminal: () => tab,
    readAgent: async () => null,
    typingTurns: createTypingTurns(),
    clock: typingClock,
    wallClock: () => new Date(ENTERED),
    queue: {
      waiting: (sessionId) => queue!.waiting(sessionId),
      fence: () => queue!.fence(),
      join: (send, since) => queue!.join(send, since),
    },
  });
  queue = createSendQueue({
    sidecar, storeSidecar: () => sidecar, typing, terminal: () => tab, resumable: () => false, readAgent: async () => null, clock,
    scope: () => 'account:org', newRecordId: () => RECORD_ID, newAttemptId: () => `ra_${'1'.padStart(32, '0')}`, push: () => {},
  });
  counter.claudeHook(SESSION, hook('SessionStart', { source: 'startup' }));
  const made = queue;
  return {
    tab, counter, queue: made, clock,
    key: async (data) => { await counter.input(SESSION, data, { typedByCowork: false }); },
    hook: (event, more = {}) => { counter.claudeHook(SESSION, hook(event, more)); },
    held: () => {
      const item = made.snapshot().queues.flatMap((items) => items.items)[0];
      return item ? `held:${item.reason}` : 'left';
    },
  };
}

/* Queues the Chat message while the menu shows, and checks it waits. */
async function queueWhileOpen(r: Rig): Promise<void> {
  const outcome = await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT });
  expect(outcome).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
}

/* Moves the queue's clock on until the message types, and answers how long
   that took, or null once `within` passed with nothing typed. */
async function typedWithin(r: Rig, within: number): Promise<number | null> {
  const from = r.clock.at;
  while (r.clock.at - from < within) {
    await r.clock.advance(SEND_QUEUE_POLL_MS / 4);
    if (r.tab.written.includes('\r')) return r.clock.at - from;
  }
  return null;
}

describe('a Chat message queued while a menu shows in the tab', () => {
  it('waits while the draft PR ask is open, then types once No, picked with Down, Down and Enter, closed it', async () => {
    const r = await rig('bash-dialog');
    try {
      r.hook('PermissionRequest', { toolName: 'mcp__cowork__pr_create_draft' });
      await queueWhileOpen(r);
      await r.key(DOWN);
      await r.clock.advance(SEND_QUEUE_POLL_MS * 5);
      await r.key(DOWN);
      await r.clock.advance(SEND_QUEUE_POLL_MS * 5);
      expect(r.held()).toBe('held:input_not_clear');
      expect(r.tab.written).toEqual([]);
      await r.key('\r');
      r.hook('Interrupt', DENIED);
      r.tab.shown = (await fixtureScreen('bash-dialog-rejected')).screen;
      expect(await typedWithin(r, 3_000)).not.toBeNull();
      expect(r.tab.written.join('')).toContain(TEXT);
      expect(r.held()).toBe('left');
    } finally {
      r.queue.stop();
    }
  });

  it('types at the first check once the box redraws empty, though a check found the menu still on screen after the answer', async () => {
    const r = await rig('bash-dialog');
    try {
      r.hook('PermissionRequest', { toolName: 'Bash' });
      await queueWhileOpen(r);
      await r.key(DOWN);
      await r.key('\r');
      r.hook('Interrupt', DENIED);
      await r.clock.advance(SEND_QUEUE_POLL_MS * 2);
      expect(r.tab.written).toEqual([]);
      r.tab.shown = (await fixtureScreen('bash-dialog-rejected')).screen;
      expect(await typedWithin(r, SEND_QUEUE_POLL_MS * 2)).not.toBeNull();
    } finally {
      r.queue.stop();
    }
  });

  /* The box redrew before the question's PostToolUse came, so a check holds
     the message on the prompt log after the user's last key. The hook's
     close counts as a key, so the next check reads the prompt again rather
     than trust the hold for SEND_QUEUE_INPUT_RECHECK_MS. */
  it("types within a check of an AskUserQuestion's PostToolUse that comes after the box redrew", async () => {
    const r = await rig('ask-dialog');
    try {
      r.hook('PermissionRequest', { toolName: 'AskUserQuestion' });
      await queueWhileOpen(r);
      await r.key(DOWN);
      await r.key('\r');
      r.tab.shown = (await fixtureScreen('ask-dialog-cancelled')).screen;
      await r.clock.advance(SEND_QUEUE_POLL_MS * 2);
      expect(r.tab.written).toEqual([]);
      r.hook('PostToolUse');
      const took = await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS);
      expect(took).not.toBeNull();
      expect(took!).toBeLessThanOrEqual(SEND_QUEUE_POLL_MS * 2);
    } finally {
      r.queue.stop();
    }
  });

  it('stays queued when words typed before the question drew show in the box after it closed', async () => {
    const r = await rig('ask-dialog');
    try {
      r.hook('PermissionRequest', { toolName: 'AskUserQuestion' });
      await queueWhileOpen(r);
      await r.key('use pnpm');
      await r.key(DOWN);
      await r.key('\r');
      r.hook('PostToolUse');
      r.tab.shown = (await fixtureScreen('words-after-reject')).screen;
      expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS + 5_000)).toBeNull();
      expect(r.tab.written).toEqual([]);
      expect(r.held()).toBe('held:input_not_clear');
    } finally {
      r.queue.stop();
    }
  });

  /* The prompt log follows the keys after the close, so the words are the
     user's draft at every check, which offers Send anyway. */
  it('holds as the user\'s draft when they type words after the menu closed', async () => {
    const r = await rig('bash-dialog');
    try {
      r.hook('PermissionRequest', { toolName: 'Bash' });
      await queueWhileOpen(r);
      await r.key(DOWN);
      await r.key('\r');
      r.hook('Interrupt', DENIED);
      await r.key('h');
      await r.key('i');
      r.tab.shown = inputScreen('hi');
      for (let check = 0; check < 4; check += 1) {
        await r.clock.advance(SEND_QUEUE_POLL_MS);
        expect(r.held()).toBe('held:unsent_text');
      }
      expect(r.tab.written).toEqual([]);
    } finally {
      r.queue.stop();
    }
  });

  it('stays queued after Ctrl+X in the menu, whose pending chord no screen shows', async () => {
    const r = await rig('bash-dialog');
    try {
      r.hook('PermissionRequest', { toolName: 'Bash' });
      await queueWhileOpen(r);
      await r.key('\x18');
      await r.key('\r');
      r.hook('Interrupt', DENIED);
      r.tab.shown = (await fixtureScreen('bash-dialog-rejected')).screen;
      expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS + 5_000)).toBeNull();
      expect(r.held()).toBe('held:input_not_clear');
    } finally {
      r.queue.stop();
    }
  });
});

/* Claude Code 2.1.349's pickers that no hook reports: a command's, which
   Enter on its / line opens, the rewind list, which Esc Esc on an empty line
   opens, and Ctrl+R's history search. The prompt log can't tell when one
   closed, so the message waits on the screen, which shows the picker open
   and then the box it left. */
describe('a Chat message queued while a picker no hook reports shows in the tab', () => {
  it("waits while /model's picker is open, then types once Esc closed it", async () => {
    const r = await rig('p349-model-picker');
    try {
      r.hook('Stop');
      await r.key('/model\r');
      await queueWhileOpen(r);
      await r.clock.advance(SEND_QUEUE_POLL_MS * 5);
      expect(r.held()).toBe('held:input_not_clear');
      await r.key('\x1b');
      r.tab.shown = (await fixtureScreen('p349-model-closed')).screen;
      expect(await typedWithin(r, SEND_QUEUE_POLL_MS * 3)).not.toBeNull();
      expect(r.tab.written.join('')).toContain(TEXT);
    } finally {
      r.queue.stop();
    }
  });

  it("waits through /config's first Esc, which only leaves its search, and types once the second closed it", async () => {
    const r = await rig('p349-config-open');
    try {
      r.hook('Stop');
      await r.key('/config\r');
      await queueWhileOpen(r);
      await r.key('\x1b');
      r.tab.shown = (await fixtureScreen('p349-config-esc-once')).screen;
      await r.clock.advance(SEND_QUEUE_POLL_MS * 5);
      expect(r.tab.written).toEqual([]);
      await r.key('\x1b');
      r.tab.shown = (await fixtureScreen('p349-config-closed')).screen;
      expect(await typedWithin(r, SEND_QUEUE_POLL_MS * 3)).not.toBeNull();
    } finally {
      r.queue.stop();
    }
  });

  it('waits while the rewind list is open, then types once Esc closed it', async () => {
    const r = await rig('p349-rewind-list');
    try {
      r.hook('Stop');
      await r.key('\x1b');
      await r.key('\x1b');
      await queueWhileOpen(r);
      await r.clock.advance(SEND_QUEUE_POLL_MS * 5);
      expect(r.tab.written).toEqual([]);
      await r.key('\x1b');
      r.tab.shown = (await fixtureScreen('p349-rewind-closed')).screen;
      expect(await typedWithin(r, SEND_QUEUE_POLL_MS * 3)).not.toBeNull();
    } finally {
      r.queue.stop();
    }
  });

  it('waits while the history search is open, then types once Ctrl+C put the empty line back', async () => {
    const r = await rig('p349-search-query');
    try {
      r.hook('Stop');
      await r.key('\x12');
      await r.key('probe5');
      await queueWhileOpen(r);
      await r.clock.advance(SEND_QUEUE_POLL_MS * 5);
      expect(r.tab.written).toEqual([]);
      await r.key('\x03');
      r.tab.shown = inputScreen('');
      expect(await typedWithin(r, SEND_QUEUE_POLL_MS * 3)).not.toBeNull();
    } finally {
      r.queue.stop();
    }
  });

  it('stays queued when Esc closed the history search and kept its match in the box', async () => {
    const r = await rig('p349-search-query');
    try {
      r.hook('Stop');
      await r.key('\x12');
      await r.key('probe5');
      await queueWhileOpen(r);
      await r.key('\x1b');
      r.tab.shown = (await fixtureScreen('p349-search-esc')).screen;
      expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS + 5_000)).toBeNull();
      expect(r.held()).toBe('held:input_not_clear');
    } finally {
      r.queue.stop();
    }
  });

  it("stays queued when the user typed words after /model's picker closed, which the screen shows", async () => {
    const r = await rig('p349-model-picker');
    try {
      r.hook('Stop');
      await r.key('/model\r');
      await queueWhileOpen(r);
      await r.key('\x1b');
      await r.key('h');
      await r.key('i');
      r.tab.shown = inputScreen('hi');
      expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS + 5_000)).toBeNull();
      expect(r.tab.written).toEqual([]);
      expect(r.held()).toBe('held:input_not_clear');
    } finally {
      r.queue.stop();
    }
  });
});

/* Claude Code 2.1.348 opens a Bash call's ask over the Chat message whose
   Enter held for that call, as a live run saw it: the box keeps the words
   under the ask, which takes no answer until the box is sent or cleared. */
describe('a Chat message typed while a tool call is on its way to its ask', () => {
  it('takes the words back out when the ask opens over them, waits again, and types once the user answered the ask', async () => {
    const r = await rig('idle-empty');
    const overWords = await askOverTextScreen('words');
    const cleared = await askOverTextScreen('cleared');
    try {
      r.hook('PreToolUse', { toolName: 'Bash', toolUseId: 'toolu_1' });
      let phase: 'typing' | 'ask' | 'answered' = 'typing';
      let enterReads = 0;
      r.tab.drawn = (written) => {
        const box = written.slice(Math.max(written.lastIndexOf('\r'), written.lastIndexOf('\x15')) + 1).join('');
        if (phase === 'ask') return written.at(-1) === '\x15' ? cleared : overWords;
        /* The PermissionRequest hook comes a moment before the ask draws. */
        if (phase === 'typing' && box === ASK_OVER_TEXT_WORDS && (enterReads += 1) === 3) {
          r.hook('PermissionRequest', { toolName: 'Bash' });
          phase = 'ask';
        }
        return inputScreen(box, 120);
      };
      const outcome = await r.queue.type({ sessionId: SESSION, box: 'dock', text: ASK_OVER_TEXT_WORDS });
      expect(outcome).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
      expect(r.tab.written).toEqual([ASK_OVER_TEXT_WORDS, '\x15']);
      expect(r.held()).toBe('held:input_not_clear');
      await r.clock.advance(SEND_QUEUE_POLL_MS * 3);
      expect(r.tab.written).toEqual([ASK_OVER_TEXT_WORDS, '\x15']);
      await r.key('\x1b');
      r.hook('Interrupt', DENIED);
      phase = 'answered';
      expect(await typedWithin(r, 3_000)).not.toBeNull();
      expect(r.tab.written).toEqual([ASK_OVER_TEXT_WORDS, '\x15', ASK_OVER_TEXT_WORDS, '\r']);
      expect(r.held()).toBe('left');
    } finally {
      r.queue.stop();
    }
  });
});

/* Claude Code 2.1.350 draws a prompt suggestion, dim, in the empty box after
   a turn. The box is empty, so a Chat message types at once, and only the
   message goes: Cowork never sends the Tab that would take the suggestion. */
describe("a Chat message to a Claude Code 2.1.350 tab that shows its prompt suggestion", () => {
  it('types at once over the suggestion, and sends only the message', async () => {
    const r = await rig(await suggestionScreen('120x32', 'suggestion'));
    try {
      r.hook('Stop');
      const outcome = await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT });
      expect(outcome).not.toMatchObject({ kind: 'queued' });
      expect(await typedWithin(r, SEND_QUEUE_POLL_MS)).not.toBeNull();
      expect(r.tab.written.join('')).toBe(`${TEXT}\r`);
      expect(r.tab.written.join('')).not.toContain(SUGGESTION_TEXT);
      expect(r.held()).toBe('left');
    } finally {
      r.queue.stop();
    }
  });

  it('waits while the file list that @ opened shows, types nothing on Send anyway, and types once Ctrl+U closed it', async () => {
    const r = await rig(await suggestionScreen('120x32', 'suggestion'));
    try {
      r.hook('Stop');
      await r.key('@');
      r.tab.shown = await suggestionScreen('120x32', 'at_menu');
      const outcome = await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT });
      expect(outcome).toMatchObject({ kind: 'queued' });
      await r.clock.advance(SEND_QUEUE_POLL_MS * 5);
      expect(r.held()).toMatch(/^held:/);
      await r.queue.act({ action: 'send_anyway', id: RECORD_ID });
      await r.clock.advance(SEND_QUEUE_POLL_MS);
      expect(r.tab.written).toEqual([]);
      expect(r.held()).toMatch(/^held:/);
      await r.key('\x15');
      r.tab.shown = await suggestionScreen('120x32', 'at_cleared');
      expect(await typedWithin(r, SEND_QUEUE_INPUT_RECHECK_MS + 5_000)).not.toBeNull();
      expect(r.tab.written.join('')).toBe(`${TEXT}\r`);
    } finally {
      r.queue.stop();
    }
  });

  it('holds the suggestion that Tab took into the box', async () => {
    const r = await rig(await suggestionScreen('120x32', 'suggestion'));
    try {
      r.hook('Stop');
      await r.key('\t');
      r.tab.shown = await suggestionScreen('120x32', 'tab_accepted');
      const outcome = await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT });
      expect(outcome).toMatchObject({ kind: 'queued' });
      for (let check = 0; check < 4; check += 1) {
        await r.clock.advance(SEND_QUEUE_POLL_MS);
        expect(r.held()).toBe('held:input_not_clear');
      }
      expect(r.tab.written).toEqual([]);
    } finally {
      r.queue.stop();
    }
  });
});
