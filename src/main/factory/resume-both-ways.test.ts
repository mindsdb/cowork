import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostedAgentInfo } from '../../shared/factory-launch';
import type { ResumeHold, ResumePreview, ResumeTarget } from '../../shared/factory-resume';
import { createAgentResume, type ResumeDependencies } from './agent-resume';
import type { TypingTerminal } from './launcher';
import { createRedirectCounter, type EditorMode, type RedirectCounter } from './redirects';
import { createTypingTurns } from './tray-send';

/*
 * Resume into a Claude Code tab, both ways: the user's keys, Cowork's stop
 * key and the writer's hooks go through the real key counter, the box shows
 * on a drawn screen, and the real resume types or refuses. The base column is
 * this grid's own run at 33375b9c1, where Resume let no screen answer for the
 * key log, in __fixtures__/resume-both-ways-33375b9c1.json.
 *
 * No case in HOLDS may type at the head, and every case in FREE must.
 * RESUME_BOTH_WAYS_CAPTURE=<file> writes a column.
 */

const SESSION = 'worker';
const INPUT = 'Continue from your resume card.';
const ESC = '\x1b';
const CTRL_C = '\x03';
const CTRL_U = '\x15';
const UP = '\x1b[A';
const DOWN = '\x1b[B';
const BACKSPACE = '\x7f';
const NORMAL_FOOTER = '  ⏸ manual mode on · ? for shortcuts';
const DIALOG_FOOTER = '  Esc to cancel';
const INSERT_FOOTER = '  -- INSERT --';

type ClaudeHookSeen = Parameters<RedirectCounter['claudeHook']>[1];
type Step =
  | { readonly user: string }
  | { readonly stop: string }
  | { readonly hook: Partial<ClaudeHookSeen> & Pick<ClaudeHookSeen, 'event'> }
  | { readonly wait: number };

interface Case {
  readonly steps: readonly Step[];
  /* What the box shows at the click, and `later` once it drew the last key. */
  readonly box?: string;
  readonly later?: { readonly afterMs: number; readonly box: string };
  /* A key of the user's while Resume waits. */
  readonly duringWait?: string;
  readonly footer?: string;
  readonly editorMode?: EditorMode;
  /* What Resume presses before it types. */
  readonly presses?: readonly string[];
}

const LONG_AGO = { wait: 60_000 } as const;
const QUESTION = { hook: { event: 'PermissionRequest', toolName: 'AskUserQuestion' } } as const;
const INTERRUPTED = { hook: { event: 'Interrupt', source: 'user', reason: 'stop' } } as const;

/* The box is empty, or holds only the text Resume types, and nothing covers it, so Resume brings the agent back. */
const FREE: Readonly<Record<string, Case>> = {
  'Stop now on a working agent': { steps: [{ stop: ESC }, INTERRUPTED, LONG_AGO] },
  'Stop now two seconds ago': { steps: [{ stop: ESC }, INTERRUPTED, { wait: 2_000 }] },
  'Stop now on an agent that waited on a question': { steps: [QUESTION, { stop: ESC }, INTERRUPTED, LONG_AGO] },
  'Force stop': { steps: [{ stop: ESC }, { wait: 10_000 }, { stop: CTRL_C }, INTERRUPTED, LONG_AGO] },
  'words typed after Stop now, then deleted': { steps: [{ stop: ESC }, INTERRUPTED, { user: 'ok' }, { user: BACKSPACE }, { user: BACKSPACE }, LONG_AGO] },
  'a history recall stepped back to empty': { steps: [{ stop: ESC }, INTERRUPTED, { user: UP }, { user: DOWN }, LONG_AGO] },
  'an Enter no hook confirmed, then a recall': { steps: [{ user: 'Write the plan' }, { user: '\r' }, { user: UP }, LONG_AGO] },
  'Stop now before the agent answered the last Resume': { steps: [{ stop: ESC }, INTERRUPTED, LONG_AGO], box: INPUT, presses: [CTRL_U] },
  'the same, when the last Resume typed its other text': { steps: [{ stop: ESC }, INTERRUPTED, LONG_AGO], box: 'continue', presses: [CTRL_U] },
  'no key at all, as after a plain Stop': { steps: [LONG_AGO] },
  'a command sent after Stop now': { steps: [{ stop: ESC }, INTERRUPTED, LONG_AGO, { user: '/model opus' }, { user: '\r' }, LONG_AGO] },
  'the same, typed key by key': { steps: [{ stop: ESC }, INTERRUPTED, LONG_AGO, ...[...'/cost'].map(user => ({ user })), { user: '\r' }, LONG_AGO] },
  'a shell command sent after Stop now': { steps: [{ stop: ESC }, INTERRUPTED, LONG_AGO, { user: '!git status' }, { user: '\r' }, LONG_AGO] },
  'a command sent after a plain Stop': { steps: [LONG_AGO, { user: '/model opus' }, { user: '\r' }, LONG_AGO] },
  'words cleared with Ctrl+C after a plain Stop': { steps: [LONG_AGO, { user: 'also check the tests' }, { user: CTRL_C }, LONG_AGO] },
  'a command cleared with Ctrl+C after Stop now': { steps: [{ stop: ESC }, INTERRUPTED, { user: '/model' }, { user: CTRL_C }, LONG_AGO] },
  'a command cleared with Ctrl+C after a plain Stop': { steps: [LONG_AGO, { user: '/model' }, { user: CTRL_C }, LONG_AGO] },
};

/* The FREE cases the base already resumed. */
const BASE_RESUMED = ['no key at all, as after a plain Stop', 'a command sent after a plain Stop'];

interface HeldCase extends Case {
  readonly reason: ResumeHold;
}

/* The user's text, a dialog, a command not sent, vim keys or a key still being
   drawn, so Resume types nothing and says which. */
const HOLDS: Readonly<Record<string, HeldCase>> = {
  'words typed after Stop now': { reason: 'unsent_text', steps: [{ stop: ESC }, INTERRUPTED, { user: 'also check the tests' }, LONG_AGO], box: 'also check the tests' },
  'words typed before Stop now': { reason: 'unsent_text', steps: [{ user: 'also check the tests' }, { stop: ESC }, INTERRUPTED, LONG_AGO], box: 'also check the tests' },
  'the prompt Stop now put back': { reason: 'unsent_text', steps: [{ stop: ESC }, INTERRUPTED, LONG_AGO], box: 'Write the plan' },
  'the words Resume types, with more after them': { reason: 'unsent_text', steps: [{ stop: ESC }, INTERRUPTED, { user: ' and check the tests' }, LONG_AGO], box: `${INPUT} and check the tests` },
  'a word the box draws late': { reason: 'unsent_text', steps: [{ stop: ESC }, INTERRUPTED, LONG_AGO, { user: UP }, { wait: 500 }], later: { afterMs: 1_700, box: 'Write the plan' } },
  'a key while Resume waits': { reason: 'terminal_busy', steps: [{ stop: ESC }, INTERRUPTED, { wait: 2_000 }], duringWait: 'w' },
  'a dialog on screen': { reason: 'terminal_busy', steps: [{ stop: ESC }, INTERRUPTED, LONG_AGO], footer: DIALOG_FOOTER },
  'a dialog the hooks still hold open': { reason: 'terminal_busy', steps: [{ stop: ESC }, QUESTION, LONG_AGO] },
  'a command not sent': { reason: 'unsent_text', steps: [{ stop: ESC }, INTERRUPTED, { user: '/model' }, LONG_AGO], box: '/model' },
  'a command its Enter left in the box': { reason: 'unsent_text', steps: [{ stop: ESC }, INTERRUPTED, { user: '/model' }, { user: '\r' }, LONG_AGO], box: '/model ' },
  'the picker a sent command opened': { reason: 'terminal_busy', steps: [{ stop: ESC }, INTERRUPTED, { user: '/model' }, { user: '\r' }, LONG_AGO], footer: DIALOG_FOOTER },
  'a slash typed after Stop now, then deleted': { reason: 'prompt_unknown', steps: [{ stop: ESC }, INTERRUPTED, { user: '/' }, { user: BACKSPACE }, LONG_AGO] },
  'words Ctrl+C left in the box': { reason: 'unsent_text', steps: [LONG_AGO, { user: 'also check the tests' }, { user: CTRL_C }, LONG_AGO], box: 'also check the tests' },
  'an open paste after a command, then Enter': { reason: 'terminal_busy', steps: [{ stop: ESC }, INTERRUPTED, { user: '/model' }, { user: '\x1b[200~half' }, { user: '\r' }, LONG_AGO] },
  'an open paste': { reason: 'terminal_busy', steps: [{ stop: ESC }, INTERRUPTED, { user: '\x1b[200~half' }, LONG_AGO] },
  'vim, left in normal mode': { reason: 'prompt_unknown', steps: [{ stop: ESC }, INTERRUPTED, LONG_AGO], editorMode: 'vim', footer: '' },
  'vim, back in insert mode': { reason: 'prompt_unknown', steps: [{ stop: ESC }, INTERRUPTED, { user: 'i' }, LONG_AGO], editorMode: 'vim', footer: INSERT_FOOTER },
};

interface Outcome {
  readonly answer: string;
  readonly typed: readonly string[];
}

const target: ResumeTarget = {
  session_id: SESSION, project_id: 'my-project', work_item_id: 'work', name: SESSION, flow_agent: 'build', harness: 'claude_code',
  state: 'stopped', stopped_at: '2026-12-13T11:00:00Z', pid: null, launch_mode: 'own_login', conversation_empty: false, launch_seq: 12,
  hook_ready: true, harness_session_id: 'conversation', turn_seq: 19, input: INPUT, note: null,
};

async function play(counter: RedirectCounter, steps: readonly Step[], wait: (ms: number) => void): Promise<void> {
  for (const step of steps) {
    if ('wait' in step) wait(step.wait);
    else if ('user' in step) await counter.input(SESSION, step.user, { typedByCowork: false });
    else if ('stop' in step) await counter.input(SESSION, step.stop, { typedByCowork: true, asKey: true });
    else counter.claudeHook(SESSION, {
      notificationType: null, source: null, reason: null, via: null, toolName: null, toolUseId: null, toolCall: null, agentId: null,
      startedAt: 0, promptHead: null, permissionMode: null, peerPrompt: false, ...step.hook,
    });
  }
}

/* Resume's answer, what it typed and how long it waited, for one case. */
async function playResume({ steps, box = '', later, duringWait, footer = NORMAL_FOOTER, editorMode = 'normal' }: Case): Promise<{ outcome: Outcome; waitedMs: number }> {
  /* The typing's own clock is the real one, so this one runs with it, and the waits skip ahead. */
  let skipped = 100_000;
  const clock = () => skipped + performance.now();
  let turn = target.turn_seq;
  let sent = false;
  let input = box;
  const counter = createRedirectCounter({
    now: () => new Date(Date.parse('2026-12-13T10:58:00Z') + clock()), monotonicNow: clock, origin: () => 'http://127.0.0.1:26866',
    headers: () => ({}), fetch: async () => Response.json({ recorded: true }), timeoutMs: 1_000,
  });
  await play(counter, steps, ms => { skipped += ms; });
  const clickedAt = clock();
  let waitedMs = 0;
  let pressed = false;
  async function sleep(ms: number) {
    skipped += ms;
    waitedMs += ms;
    if (duringWait === undefined || pressed) return;
    pressed = true;
    await counter.input(SESSION, duringWait, { typedByCowork: false });
    input += duringWait;
  }
  const shown = () => (later && clock() - clickedAt >= later.afterMs && !sent && input === box ? later.box : input);
  const row = (text: string) => [{ text, dim: false }];
  const typed: string[] = [];
  const terminal = {
    harness: 'claude_code', running: () => true, inputHold: async () => null, submitHeld: () => counter.submitHeld(SESSION),
    editorMode: async () => editorMode, inputMark: () => counter.inputMark(), typedSince: (mark: number) => counter.keysSince(SESSION, mark),
    keyAgeMs: () => counter.keyAgeMs(SESSION), toolPending: () => counter.toolPending(SESSION),
    coworkWordsPressedOut: () => counter.coworkWordsPressedOut(SESSION),
    promptInput: (context: Parameters<TypingTerminal['promptInput']>[0]) => counter.promptInput(SESSION, { ...context, permissionMode: null }),
    screen: async () => ({ kind: 'read' as const, screen: { cols: 102, rows: [
      row('  ⎿  Interrupted · What should Claude do instead?'), [], row('─'.repeat(102)), row('❯ ' + shown()), row('─'.repeat(102)), row(footer), [],
    ] } }),
    write: async (data: string) => {
      typed.push(data);
      if (data === '\r') {
        sent = true;
        input = '';
        turn += 1;
      } else if (data === CTRL_U) input = '';
      else input += data;
      return { writtenAt: '2026-12-13T11:02:00Z' };
    },
  } satisfies Partial<TypingTerminal>;
  const preview: ResumePreview = { revision: 'v1', agent: target, coordinator: null };
  const deps: ResumeDependencies = {
    launcher: {
      resumeProcess: () => ({ info: { running: true, sessionId: SESSION, launchSeq: 12, harness: 'claude_code' } as HostedAgentInfo, relaunched: false, resumeSeq: 12 }),
      relaunch: vi.fn(), typingTerminal: () => terminal as unknown as TypingTerminal, endStopped: async () => 'ended',
    },
    connect: () => ({ origin: 'http://127.0.0.1:26866', headers: {}, generation: 'one', storeKey: 'u/o', current: () => true }),
    fetch: async request => {
      const url = new URL(String(request));
      if (url.pathname.endsWith('/receipt')) return new Response(null, { status: 204 });
      if (url.pathname.endsWith('/signal')) return Response.json({ ...target, turn_seq: turn, asked_since_prompt: false, recent_prompts: [] });
      return Response.json(preview);
    },
    turns: createTypingTurns(), missingTranscript: async () => false, stopPrevious: async () => true, deliverNonterminal: async () => null,
    launchContinuation: async () => null, now: clock, sleep,
  };
  const resume = createAgentResume(deps);
  await resume.previewStoppedAgent(SESSION);
  const result = await resume.continueStoppedAgent(SESSION, 'v1', []);
  return { outcome: { answer: result.ok ? 'resumed' : result.reason, typed }, waitedMs };
}

const resumeIn = async (one: Case): Promise<Outcome> => (await playResume(one)).outcome;

async function column(): Promise<Record<string, Outcome>> {
  const cells: Record<string, Outcome> = {};
  for (const [name, one] of Object.entries({ ...FREE, ...HOLDS })) cells[name] = await resumeIn(one);
  return cells;
}

const TYPED = [INPUT, '\r'];

describe('Resume into a Claude Code tab, both ways', () => {
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it.runIf(process.env.RESUME_BOTH_WAYS_CAPTURE)('captures a column', async () => {
    writeFileSync(process.env.RESUME_BOTH_WAYS_CAPTURE!, JSON.stringify(await column(), null, 2) + '\n');
  });

  it.each(Object.keys(FREE))('brings the agent back after %s', async name => {
    expect(await resumeIn(FREE[name])).toEqual({ answer: 'resumed', typed: [...FREE[name].presses ?? [], ...TYPED] });
  });

  it.each(Object.keys(HOLDS))('types nothing over %s', async name => {
    expect(await resumeIn(HOLDS[name])).toEqual({ answer: HOLDS[name].reason, typed: [] });
  });

  it('ends its wait at the first key that comes meanwhile', async () => {
    const { waitedMs } = await playResume(HOLDS['a key while Resume waits']);
    expect(waitedMs).toBeLessThanOrEqual(3_000);
  });

  it('loses no hold the base had, and frees only cases whose box holds nothing of the user\'s', async () => {
    const base = JSON.parse(readFileSync(join(__dirname, '__fixtures__', 'resume-both-ways-33375b9c1.json'), 'utf8')) as Record<string, Outcome>;
    const head = await column();
    expect(Object.keys(head)).toEqual(Object.keys(base));
    const freed = Object.keys(head).filter(name => base[name].typed.length === 0 && head[name].typed.length > 0);
    const newlyHeld = Object.keys(head).filter(name => base[name].typed.length > 0 && head[name].typed.length === 0);
    expect(newlyHeld).toEqual([]);
    expect(freed).toEqual(Object.keys(FREE).filter(name => !BASE_RESUMED.includes(name)));
  });
});
