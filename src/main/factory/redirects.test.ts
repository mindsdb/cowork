import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import { promptDigest } from '../../shared/claude-submit-text';
import type { TrayPart } from '../../shared/factory-contract';
import { KEY_ECHO_MS } from '../../shared/factory-send-queue';
import { clearServerCredentials, publishServerCredentials } from '../server-auth';
import { ASK_OVER_TEXT_WORDS, transcriptScreen } from '../../../tests/helpers/claudeScreens';
import type { ScreenSnapshot } from './claude-screen';
import type { ClaudeHookSeen, HookRunEnd } from './cowork-hook';
import {
  countTerminalInput,
  createRedirectCounter,
  forgetTerminalInput,
  mayTakeBack,
  type NotClearCause,
  type PromptContext,
  type PromptInput,
  type RecentPrompt,
  type RedirectCounter,
  type RedirectCounterDeps,
  type RedirectResult,
  type TakeBackKey,
} from './redirects';
import { RESTORE_WATCHES_MAX } from './restore-watch';
import { typeMessage, type TerminalWriteReceipt } from './terminal-typing';

interface RecordedCall {
  readonly url: string;
  readonly method: string;
  /* Header names as Headers reads them, in lower case. */
  readonly headers: Record<string, string>;
  readonly body: string;
}

const NOW = new Date('2026-12-03T15:04:05.678Z');
const ESC = '\x1b';
const UP = '\x1b[A';
const DOWN = '\x1b[B';
const LEFT = '\x1b[D';
const keys = (text: string): string[] => [...text];
const paste = (text: string): string => `\x1b[200~${text}\x1b[201~`;
const RECORDED: RedirectResult = { kind: 'recorded' };
const MARKER = 'zebrafjord';

/* A hook as the relay's tap hands it on, the writer's own, with no source,
   reason, via or tool unless the test names one. */
function hookSeen(event: string, notificationType: string | null = null, more: Partial<ClaudeHookSeen> = {}): ClaudeHookSeen {
  return {
    event, notificationType, source: null, reason: null, via: null, toolName: null, toolUseId: null, toolCall: null, agentId: null,
    startedAt: 0, promptHead: null, permissionMode: null, peerPrompt: false, ...more,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function harness(
  answer: (call: RecordedCall) => Response = () => jsonResponse(200, { recorded: true }), now: () => Date = () => NOW, monotonicNow?: () => number,
) {
  const calls: RecordedCall[] = [];
  const deps: RedirectCounterDeps = {
    fetch: async (input, init) => {
      const call: RecordedCall = {
        url: String(input),
        method: init?.method ?? 'GET',
        headers: Object.fromEntries(new Headers(init?.headers).entries()),
        body: typeof init?.body === 'string' ? init.body : '',
      };
      calls.push(call);
      return answer(call);
    },
    origin: () => 'http://127.0.0.1:26866',
    headers: () => ({ Authorization: 'Bearer token', 'X-Cowork-Window-Proof': 'proof' }),
    now,
    ...(monotonicNow && { monotonicNow }),
    timeoutMs: 1_000,
  };
  const counter = createRedirectCounter(deps);
  /* Feeds the user's chunks one input call each, and gathers every result. */
  async function typeChunks(sessionId: string, ...chunks: string[]): Promise<RedirectResult[]> {
    const results: RedirectResult[] = [];
    for (const chunk of chunks) results.push(...await counter.input(sessionId, chunk, { typedByCowork: false }));
    return results;
  }
  return { calls, counter, typeChunks };
}

describe('what counts as a redirect', () => {
  it.each<[string, string[]]>([
    ['a typed line, then Enter', ['fix the failing test\r']],
    ['a line typed across several chunks', ['fi', 'x the ', 'test', '\r']],
    ['pasted text, then Enter', ['\x1b[200~use the staging database\x1b[201~', '\r']],
    ['a paste whose markers are split across chunks', ['\x1b[20', '0~pasted words\x1b[2', '01~', '\r']],
    ['blanks before the text', ['   go on\r']],
    ['a slash typed, removed, then text', ['/', '\x7f', 'go on\r']],
    ['text, then the Esc key that stops the agent, then Enter', ['try the other branch', '\x1b', '\r']],
    ['a line that goes on after Alt+Enter, then Enter', ['first part\x1b\rsecond part', '\r']],
    ['text left after one backspace', ['ab\x7f', '\r']],
    ['a line that goes on after a backslash and Enter, then Enter', ['first part\\\r', 'second part\r']],
    ['a backslash removed with backspace, then Enter', ['the path\\\x7f\r']],
    ['Up on a blank line, which recalls a prompt, then Enter', ['\x1b[A', '\r']],
    ['Up twice and Down once, which still recalls a prompt, then Enter', ['\x1b[A', '\x1b[A', '\x1b[B', '\r']],
  ])('posts once for %s', async (_name, chunks) => {
    const { calls, typeChunks } = harness();
    expect(await typeChunks('s1', ...chunks)).toEqual([RECORDED]);
    expect(calls).toHaveLength(1);
  });

  it('posts twice for two Enters in one chunk', async () => {
    const { calls, typeChunks } = harness();
    expect(await typeChunks('s1', 'one\rtwo\r')).toEqual([RECORDED, RECORDED]);
    expect(calls).toHaveLength(2);
  });

  it("keeps each session's line apart", async () => {
    const { calls, typeChunks } = harness();
    expect(await typeChunks('s1', 'half a line')).toEqual([]);
    expect(await typeChunks('s2', '\r')).toEqual([]);
    expect(calls).toHaveLength(0);

    expect(await typeChunks('s2', 'text in s2')).toEqual([]);
    expect(await typeChunks('s1', '\r')).toEqual([RECORDED]);
    expect(calls.map((call) => call.url)).toEqual(['http://127.0.0.1:26866/api/v1/factory/sessions/s1/redirects']);
  });
});

describe('what does not count', () => {
  it.each<[string, string[]]>([
    ['Enter alone', ['\r']],
    ['blanks, then Enter', ['   ', '\r']],
    ['cursor keys other than Up and Down, then Enter', ['\x1b[C\x1b[D\x1bOC\x1b[1;5A\x1b[H', '\r']],
    ['text cleared with a double Esc, then Enter', ['draft words', '\x1b', '\x1b', '\r']],
    ['text, then Alt+Enter as its own chunk', ['draft words', '\x1b\r']],
    ['text cleared with Ctrl-U, then Enter', ['draft words\x15', '\r']],
    ['text cleared with Ctrl-C, then Enter', ['draft words\x03\r']],
    ['text backspaced to empty, then Enter', ['abc', '\x7f\x7f\x08', '\r']],
    ['other control characters, then Enter', ['\x01\x02\x05\t\n\x17', '\r']],
    ['a slash command', ['/model opus\r']],
    ['a slash command after blanks', ['  /clear\r']],
    ['a \\r inside a bracketed paste', ['\x1b[200~first line\rsecond line\x1b[201~']],
    ['a CSI sequence split inside its parameters', ['\x1b[1;', '5A', '\r']],
    ['Alt+Enter, which adds a new line inside the prompt', ['add a test\x1b\r']],
    ['a backslash, then Enter, which adds a new line inside the prompt', ['add a test\\', '\r']],
  ])('posts nothing for %s', async (_name, chunks) => {
    const { calls, typeChunks } = harness();
    expect(await typeChunks('s1', ...chunks)).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('never posts for what Cowork typed, and a \\r in it ends the line', async () => {
    const { calls, counter, typeChunks } = harness();
    expect(await counter.input('s1', 'start line\r', { typedByCowork: true })).toEqual([]);
    expect(calls).toHaveLength(0);

    expect(await counter.input('s1', 'words from Cowork', { typedByCowork: true })).toEqual([]);
    expect(await typeChunks('s1', '\r')).toEqual([]);

    expect(await typeChunks('s1', 'half a user line')).toEqual([]);
    expect(await counter.input('s1', 'hello\r', { typedByCowork: true })).toEqual([]);
    expect(await typeChunks('s1', '\r')).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("keeps the user's line when Cowork's data holds no \\r", async () => {
    const { calls, counter, typeChunks } = harness();
    expect(await typeChunks('s1', 'my line')).toEqual([]);
    expect(await counter.input('s1', 'x', { typedByCowork: true })).toEqual([]);
    expect(await typeChunks('s1', '\r')).toEqual([RECORDED]);
    expect(calls).toHaveLength(1);
  });

  it("forget drops the session's line", async () => {
    const { calls, counter, typeChunks } = harness();
    expect(await typeChunks('s1', 'some text')).toEqual([]);
    counter.forget('s1');
    expect(await typeChunks('s1', '\r')).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

/* One step of what reaches the counter: the user's chunk, words or Enter a
   tray send typed, a stop key Cowork pressed, a hook of the writer's, the
   pty's answer that it never took Cowork's Enter, a prompt the Enter just
   before submitted, or time passing. Each step but a prompt or a pause comes
   STEP_MS after the one before. A prompt's hook reaches the sidecar HOOK_MS
   after the step before it, or `lateMs` when the step says, and Claude Code
   queued the prompt only when the step says so. A Stop, StopFailure or
   Interrupt hook ends the turn, which drains each queued prompt before it.
   A hook is the writer's own unless it names an agent, and a `peer` one's
   prompt starts as another session's message does. A `cols` step sets
   the terminal's width, as the launcher does at each resize. A `shows` step
   draws the rows above the input box that the screen at each later key
   shows; with none, the key's screen read gives nothing. A `pressedOut`
   step is the typing's word that Cowork's own Ctrl+U presses emptied the
   box (coworkWordsPressedOut). */
type PromptStep =
  | string
  | { readonly cowork: string }
  | { readonly stopKey: string }
  | {
    readonly hook: string; readonly notification?: string; readonly tool?: string; readonly call?: string; readonly source?: string;
    readonly reason?: string; readonly via?: string; readonly agent?: string; readonly peer?: boolean;
  }
  | { readonly shows: readonly string[] }
  | { readonly refused: true }
  | { readonly cols: number }
  | { readonly pressedOut: true }
  | { readonly prompt: string; readonly queued?: boolean; readonly lateMs?: number }
  | { readonly wait: number };

const STEP_MS = 100;
/* How long after its Enter a prompt's hook reaches the sidecar. */
const HOOK_MS = 40;
const PROMPT_CONTEXT: PromptContext = {
  askedSincePrompt: false, editorMode: 'normal', recentPrompts: [], permissionMode: null, screenIdleClear: false, screenGated: false,
  sinceMarkMs: null,
};
const ASKED: Partial<PromptContext> = { askedSincePrompt: true };
const VIM: Partial<PromptContext> = { editorMode: 'vim' };
const PRESSED_OUT = { pressedOut: true } as const;
/* Words wider than a row of the box at 120 columns, the counter's width
   until a resize, which wrap onto a second row there. */
const WRAPPED_WORDS = 'Reply with the single word QUEUED once the build finishes, and say nothing else about the build, its logs or its tests.';
const BYPASS: Partial<PromptContext> = { permissionMode: 'bypassPermissions' };
const REFUSED = { refused: true } as const;
const TURN_ENDS = new Set(['Stop', 'StopFailure', 'Interrupt']);
/* A permission dialog for a tool a key answers, and the ones that ask more
   than one question. */
const ASK_BASH = { hook: 'PermissionRequest', tool: 'Bash' } as const;
const ASK_QUESTIONS = { hook: 'PermissionRequest', tool: 'AskUserQuestion' } as const;
const ASK_PLAN = { hook: 'PermissionRequest', tool: 'ExitPlanMode' } as const;
const POST_TOOL = { hook: 'PostToolUse' } as const;
/* The screen at a key: a tool row after the latest prompt, its reply's
   first lines, or its spinner and nothing else. */
const TOOL_ROWS = { shows: ['❯ go on', '', '⏺ Bash(ls)', '  ⎿  README.md', ''] } as const;
const REPLY_ROWS = { shows: ['❯ use pnpm', '', '⏺ Switching the scripts to pnpm.', ''] } as const;
const SPINNER_ONLY = { shows: ['❯ use pnpm', '', '✻ Whirlpooling…', '  ⎿  Tip: Use /btw to ask a side question', ''] } as const;
const STOP = { hook: 'Stop' } as const;
/* The tap saw the writer's turn end, so the writer is idle. */
const IDLE = STOP;
/* The writer's turn starts: its prompt's UserPromptSubmit reaches the tap. */
const TURN = { hook: 'UserPromptSubmit' } as const;
/* Another session's message reaches the agent, as a prompt that starts so. */
const PEER = { hook: 'UserPromptSubmit', peer: true } as const;
const PEER_TEXT = '<cross-session-message from="uds:/tmp/cc-socks/1.sock">hello</cross-session-message>';
/* Claude Code's report that the user's Esc or Ctrl+C stopped the turn. */
const INTERRUPT = { hook: 'Interrupt', source: 'user', reason: 'stop', via: 'terminal' } as const;

/* Plays the steps through a counter and reads the prompt with the context,
   whose recent prompts are the steps' prompts, newest first. */
async function promptAfter(steps: readonly PromptStep[], context: Partial<PromptContext> = {}): Promise<PromptInput> {
  let now = NOW.getTime();
  const { calls, counter } = harness(undefined, () => new Date(now));
  let prompts: RecentPrompt[] = [];
  let shown: ScreenSnapshot | null = null;
  const keyScreen = () => Promise.resolve(shown);
  for (const step of steps) {
    if (typeof step !== 'string' && 'shows' in step) {
      shown = transcriptScreen(step.shows);
      continue;
    }
    if (typeof step !== 'string' && 'prompt' in step) {
      const at = new Date(now + (step.lateMs ?? HOOK_MS));
      prompts.unshift({ at, digest: promptDigest(step.prompt), queued: step.queued ?? false, drainedAt: null });
      continue;
    }
    if (typeof step !== 'string' && 'wait' in step) {
      now += step.wait;
      continue;
    }
    if (typeof step !== 'string' && 'cols' in step) {
      counter.resize('s1', step.cols);
      continue;
    }
    if (typeof step !== 'string' && 'pressedOut' in step) {
      counter.coworkWordsPressedOut('s1');
      continue;
    }
    now += STEP_MS;
    if (typeof step === 'string') await counter.input('s1', step, { typedByCowork: false, keyScreen: keyScreen() });
    else if ('cowork' in step) await counter.input('s1', step.cowork, { typedByCowork: true });
    else if ('stopKey' in step) await counter.input('s1', step.stopKey, { typedByCowork: true, asKey: true, keyScreen: keyScreen() });
    else if ('hook' in step) {
      counter.claudeHook('s1', hookSeen(step.hook, step.notification ?? null, {
        source: step.source ?? null, reason: step.reason ?? null, via: step.via ?? null, toolName: step.tool ?? null,
        toolCall: step.call ?? null, agentId: step.agent ?? null, permissionMode: null, peerPrompt: step.peer ?? false,
      }));
      if (TURN_ENDS.has(step.hook)) {
        prompts = prompts.map((prompt) => (prompt.queued && prompt.drainedAt === null && prompt.at.getTime() <= now
          ? { ...prompt, drainedAt: new Date(now) } : prompt));
      }
    } else counter.coworkEnterRefused('s1');
  }
  const read: PromptContext = { ...PROMPT_CONTEXT, ...context, recentPrompts: [...prompts, ...(context.recentPrompts ?? [])] };
  expect(counter.promptInput('s2', read)).toEqual({ kind: 'clear' });
  /* Reading the prompt never posts. */
  const before = calls.length;
  const input = counter.promptInput('s1', read);
  expect(calls).toHaveLength(before);
  return input;
}

/* What Cowork writes for `parts` in a Claude Code tab's empty box up to its
   Enter (terminal-typing.ts's typeMessage), under a screen that allows each
   write and stops the typing before Enter. */
async function coworkWrites(parts: readonly TrayPart[]): Promise<string[]> {
  const writes: string[] = [];
  let at = 0;
  await typeMessage({
    parts, harness: 'claude_code', boxBefore: 'empty', holdEnterUntil: 0, screenAllows: async (step) => step !== 'enter',
    target: {
      write: async (data) => {
        writes.push(data);
        return { writtenAt: NOW.toISOString() };
      },
      toolPending: () => false, inputMark: () => 0, typedSince: () => false,
    },
    clock: { now: () => at, sleep: async (ms) => { at += ms; } },
  });
  return writes;
}

describe('what the prompt holds for a tray send', () => {
  it.each<[string, PromptStep[], Partial<PromptContext>?]>([
    ['typed words', ['draft words']],
    ['a paste', [paste('page text')]],
    ['two lines with Ctrl+J', ['first', '\n', 'second']],
    ['a line ending in \\, then Enter, which adds a new line', ['line one\\', '\r']],
    ['blanks, then Enter, which sends nothing', ['   ', '\r']],
    ['a digit, then more words', ['1', 'now fix it']],
    ['Left on an empty line, then words', [LEFT, 'fix it']],
    ['two digits in one chunk', ['12'], ASKED],
    ['a lone digit with no ask since the prompt', ['2']],
    ['a digit joined with a focus report, with no ask since the prompt', ['\x1b[I1']],
    ['a digit typed into a dialog the writer answered in the window', [{ hook: 'PermissionRequest' }, '1', { hook: 'PostToolUse' }]],
    ['a digit onto words', ['fix ', '1'], ASKED],
    ['words Ctrl+C may have left', ['draft', '\x03']],
    ['words and Ctrl+C in one chunk', ['draft\x03']],
    ['words Ctrl+C may have left, then part backspaced', ['draft', '\x03', '\x7f\x7f']],
    ['words Ctrl+C may have left, then more words', ['draft', '\x03', 'more']],
    ['words, Ctrl+L, which only redraws the screen', ['draft', '\x0c']],
    ['a / typed and backspaced, then words', ['/', '\x7f', 'fix it']],
    ['words after a / command, then a prompt the writer reported', ['/review\r', 'go on\r', { prompt: 'go on' }, 'draft']],
    ["the user's words after Cowork's Enter", [{ cowork: 'fix the intro' }, { cowork: '\r' }, 'also']],
    ['Enter on words while a dialog was open, which answered it', ['draft', { hook: 'PermissionRequest' }, '\r', { hook: 'PostToolUse' }]],
    ['a lone Esc on words, which only interrupts', ['abc', ESC]],
    ['two Escs on words more than 1 s apart', ['abc', ESC, { wait: 901 }, ESC]],
    ['a lone Esc closing an @ mention\'s suggestions', ['check @src/ma', ESC]],
    ["a lone Esc closing a : token's emoji suggestions", ['see :smile', ESC]],
    ["a lone Esc closing a # token's channel suggestions", ['ping #general', ESC]],
  ])('is a draft: %s', async (_name, steps, context) => {
    expect(await promptAfter(steps, context)).toEqual({ kind: 'draft' });
  });

  it.each<[string, PromptStep[], NotClearCause, Partial<PromptContext>?]>([
    ['a paste still open', ['\x1b[200~page te'], 'paste_open'],
    ['a dialog a PermissionRequest hook opened', [{ hook: 'PermissionRequest' }], 'dialog'],
    ['a dialog an Elicitation hook opened', ['draft', { hook: 'Elicitation' }], 'dialog'],
    ['a permission notification', [{ hook: 'Notification', notification: 'permission_prompt' }], 'dialog'],
    ['an elicitation notification', [{ hook: 'Notification', notification: 'elicitation_dialog' }], 'dialog'],
    ['an elicitation URL notification', [{ hook: 'Notification', notification: 'elicitation_url_dialog' }], 'dialog'],
    ['a dialog with a digit typed, before its closing hook', [{ hook: 'PermissionRequest' }, '1'], 'dialog', ASKED],
    ['a ! line not yet sent', ['!git status'], 'command'],
    ['a lone !, which turns on shell mode', ['!'], 'command'],
    ['a ! line backspaced past its !, its shell mode unseen', ['!ls', '\x7f\x7f\x7f'], 'command'],
    ['a ! line emptied with Ctrl+W', ['!ls', '\x17'], 'command'],
    ['a pasted ! line', [paste('!npm test')], 'command'],
    ['a ! line sent', ['!git status\r'], 'command'],
    ['a ! typed after words Ctrl+C may have left', ['draft', '\x03', '!ls'], 'command'],
    ['a / command not yet sent', ['/review'], 'command'],
    ['a / command Ctrl+C interrupted', ['/review', '\x03'], 'command'],
    ['a / line whose first word is a path', ['/Users/me/notes.md is wrong'], 'command'],
    ['a / line after blanks', ['  /.env check'], 'command'],
    ['/model sent, its picker open', ['/model\r'], 'command'],
    ['/model sent across chunks', [...keys('/model'), '\r'], 'command'],
    ['/model closed with Esc', ['/model\r', '\x1b'], 'command'],
    ['/clear misspelled', ['/claer\r'], 'command'],
    ['/clear with words after it', ['/clear now\r'], 'command'],
    ['/clear with a cursor key inside', ['/cle', LEFT, 'ar\r'], 'command'],
    ['/clear pasted', [paste('/clear'), '\r'], 'command'],
    ['/clear typed after words Ctrl+C may have left', ['draft', '\x03', '/clear\r'], 'command'],
    ['/model, with a prompt the writer reported before its Enter', ['/model\r'], 'command',
      { recentPrompts: [{ at: NOW, digest: promptDigest('/model'), queued: false, drainedAt: null }] }],
    ['a / line sent, whose run never confirms', ['/review\r', { prompt: '/review' }], 'command'],
    ['/model, then an Enter whose text only an earlier prompt had', ['/model\r', 'go on\r'], 'command',
      { recentPrompts: [{ at: NOW, digest: promptDigest('go on'), queued: false, drainedAt: null }] }],
    ['a prompt Up recalled', [UP], 'recalled'],
    ['a prompt Ctrl+P recalled', ['\x10'], 'recalled'],
    ['a history entry Ctrl+N put over words', ['draft', '\x0e'], 'recalled'],
    ["a dialog's selection moved with Down", [DOWN, '3'], 'recalled', ASKED],
    ['Ctrl+R history search', ['\x12', 'dep'], 'recalled'],
    ['a draft Ctrl+U cleared, then Ctrl+_ undid it', ['draft', '\x15', '\x1f'], 'recalled'],
    ['a recalled line sent', [UP, '\r'], 'recalled'],
    ['queued messages Up took back', ['use pnpm\r', UP], 'taken_back'],
    ['Tab', ['fix', '\t'], 'menu'],
    ['Esc Esc on an empty line, the rewind list open', ['\x1b', '\x1b'], 'menu'],
    ['Esc Esc in one chunk on an empty line', ['\x1b\x1b'], 'menu'],
    ['Esc Esc on the line a submit emptied, 5 s on', ['fix it\r', { prompt: 'fix it' }, { wait: 5_000 }, '\x1b', '\x1b'], 'menu'],
    ["a stop Esc after the user's Esc on an empty line", ['\x1b', { stopKey: '\x1b' }], 'esc'],
    ['words Ctrl+C may have left, then Esc Esc', ['draft', '\x03', '\x1b', '\x1b'], 'menu'],
    ['Enter on a line whose last word holds @', ['check @src/ma', '\r'], 'menu'],
    ["an Esc closing an @ mention's suggestions, then Esc Esc", ['check @src/ma', '\x1b', '\x1b', '\x1b'], 'menu'],
    /* Claude Code 2.1.337's emoji list for a : token, and its Slack channel
       list for a # token, take Enter as a pick of the selected entry. */
    ['Enter on a line whose last word is a : token', ['see :smile', '\r'], 'menu'],
    ['Enter on a line whose last word is a # token', ['ping #general', '\r'], 'menu'],
    ['Enter on a : token on a later line', ['see', '\n', ':tada', '\r'], 'menu'],
    ["an Esc closing a : token's suggestions, then Esc Esc", ['see :smile', '\x1b', '\x1b', '\x1b'], 'menu'],
    ['a lone stop Esc', ['draft', { stopKey: '\x1b' }], 'esc'],
    ['words a stop Ctrl+C may have left', ['draft', { stopKey: '\x03' }], 'esc'],
    ['Ctrl+C on an empty line', ['\x03'], 'interrupt'],
    ['Ctrl+C twice on words', ['draft', '\x03', '\x03'], 'interrupt'],
    ['words Ctrl+C may have left, then a blank and Enter', ['draft', '\x03', ' ', '\r'], 'interrupt'],
    ['Esc Esc on words while the last submit may still be queued', ['use pnpm\r', 'draft', '\x1b', '\x1b'], 'taken_back'],
    ['Ctrl+C on words while the last submit may still be queued', ['use pnpm\r', 'draft', '\x03'], 'taken_back'],
    ["Ctrl+C on words while Cowork's submit may still be queued", [{ cowork: 'fix' }, { cowork: '\r' }, 'draft', '\x03'], 'taken_back'],
    ['Ctrl+S on words', ['draft', '\x13'], 'stash'],
    ['Ctrl+S on an empty line, which may bring a line back', ['\x13'], 'stash'],
    ['Ctrl+S, then a prompt, after which the stash comes back', ['draft', '\x13', 'go on\r', { prompt: 'go on' }], 'stash'],
    ['Ctrl+S, a prompt, then a prompt that sent the stash with more', ['draft', '\x13', 'go on\r', { prompt: 'go on' }, 'more\r', { prompt: 'draftmore' }], 'stash'],
    ['Ctrl+W', ['fix the', '\x17'], 'edit'],
    ['Ctrl+Y', ['fix', '\x19'], 'edit'],
    ['Ctrl+Backspace', ['fix the', '\x08'], 'edit'],
    ['the Delete key', ['fix', '\x1b[3~'], 'edit'],
    ['Left', ['fix', LEFT], 'edit'],
    ['Right', ['fix', '\x1b[C'], 'edit'],
    ['End', ['fix', '\x1b[F'], 'edit'],
    ['Left on words Ctrl+C may have left', ['draft', '\x03', LEFT], 'edit'],
    ['Left on an empty line, then words, then Left', [LEFT, 'fix', LEFT], 'edit'],
    ['Ctrl+Left on an empty line', ['\x1b[1;5D'], 'edit'],
    ['Home', ['fix', '\x1b[H'], 'edit'],
    ['an SS3 Home', ['fix', '\x1bOH'], 'edit'],
    ['Alt+B', ['fix', '\x1bb'], 'edit'],
    ['Alt+Enter', ['fix', '\x1b\r'], 'edit'],
    ['Alt+Backspace', ['fix it', '\x1b\x7f'], 'edit'],
    ['an Alt key whose introducer ends the chunk', ['fix', '\x1b['], 'edit'],
    ['Ctrl+A', ['fix', '\x01'], 'edit'],
    ['Backspace into a paste', [paste('page text'), '\x7f'], 'edit'],
    ['Ctrl+U into a paste', [paste('page\ntext'), '\x15'], 'edit'],
    /* Claude Code 2.1.337's Ctrl+U deletes one wrapped row: a live run at 120
       columns took four presses to clear a draft of four rows. */
    ['Ctrl+U on a line wider than the box at 120 columns', ['x'.repeat(111), '\x15'], 'edit'],
    ['Ctrl+U on a last line wider than the box, under a narrow one', ['fix', '\n', 'x'.repeat(111), '\x15'], 'edit'],
    ['Ctrl+U on a line of wide characters wider than the box', ['漢'.repeat(56), '\x15'], 'edit'],
    ['Ctrl+U on a line wider than the box after a resize to 40 columns', [{ cols: 40 }, 'x'.repeat(31), '\x15'], 'edit'],
    ["Backspace into Cowork's paste", [{ cowork: paste('page') }, '\x7f'], 'edit'],
    ["Cowork's words a stopped send left", [{ cowork: 'fix the intro' }], 'cowork_words'],
    ["Cowork's pasted words a stopped send left", [{ cowork: paste('page') }], 'cowork_words'],
    ["Cowork's words with the user's after them", [{ cowork: 'fix the intro' }, 'and more'], 'cowork_words'],
    ["Cowork's words, one Backspace", [{ cowork: 'fix the intro' }, '\x7f'], 'cowork_words'],
    ["Cowork's two lines, Ctrl+U on the second", [{ cowork: 'fix\nthe intro' }, '\x15'], 'cowork_words'],
    ["Cowork's two lines, Cowork's own Ctrl+U on the second", [{ cowork: 'fix\nthe intro' }, { cowork: '\x15' }], 'cowork_words'],
    /* The counter can't follow what the stop's Esc did, so the next send
       holds until a submit, whatever the box shows. */
    ["Cowork's words its stop key cut short, then Cowork's own Ctrl+U", [{ cowork: 'fix the intro' }, { stopKey: '\x1b' }, { cowork: '\x15' }], 'esc'],
    ["Cowork's words with the user's, all backspaced but one", [{ cowork: 'ab' }, 'cd', '\x7f\x7f\x7f'], 'cowork_words'],
    ["Cowork's words a Ctrl+C may have left", [{ cowork: 'fix' }, '\x03'], 'cowork_words'],
    ["Cowork's Enter the pty never took", [{ cowork: 'fix the intro' }, { cowork: '\r' }, REFUSED], 'cowork_words'],
    ["Cowork's Enter the pty never took, then Ctrl+U", [{ cowork: 'fix the intro' }, { cowork: '\r' }, REFUSED, '\x15'], 'cowork_words'],
    ["Cowork's two lines whose Enter the pty never took, then one Ctrl+U", [{ cowork: 'fix\nthe intro' }, { cowork: '\r' }, REFUSED, '\x15'], 'cowork_words'],
    ["Cowork's Enter the pty never took, then the user's Enter", [{ cowork: 'fix' }, { cowork: '\r' }, REFUSED, '\r'], 'cowork_words'],
    ["Cowork's Enter after the user's key", [{ cowork: 'fix' }, 'x', { cowork: '\r' }], 'cowork_words'],
    ['vim mode, Esc since the submit', ['fix it\r', { prompt: 'fix it' }, '\x1b'], 'vim_keys', VIM],
    ['vim mode, a stop key since the submit', ['fix it\r', { prompt: 'fix it' }, { stopKey: '\x1b' }], 'vim_keys', VIM],
    ['vim mode, Ctrl+L since the submit', ['fix it\r', { prompt: 'fix it' }, '\x0c'], 'vim_keys', VIM],
    ['vim mode, a submit the writer never reported', ['fix it\r'], 'vim_keys', VIM],
    ['an editor mode the config did not say, a key', ['x'], 'vim_keys', { editorMode: 'unknown' }],
  ])('is not clear: %s', async (_name, steps, cause, context) => {
    expect(await promptAfter(steps, context)).toEqual({ kind: 'not_clear', cause });
  });

  it.each<[string, PromptStep[], Partial<PromptContext>?]>([
    ['nothing typed', []],
    ['a line sent with Enter', ['fix it', '\r']],
    ['a line sent, its prompt reported', ['fix it\r', { prompt: 'fix it' }]],
    ['a paste sent', [paste('the failing test output'), '\r']],
    ['words cleared with Esc Esc at idle', [IDLE, 'draft', '\x1b', '\x1b']],
    ['words cleared with Esc Esc in one chunk at idle', [IDLE, 'draft', '\x1b\x1b']],
    ['a paste cleared with Esc Esc at idle', [IDLE, paste('a long draft'), '\x1b', '\x1b']],
    ['words cleared with Ctrl+U', ['draft', '\x15']],
    ['two lines cleared with Ctrl+U three times', ['fix', '\n', 'it', '\x15', '\x15', '\x15']],
    ['a line as wide as the box at 120 columns cleared with Ctrl+U', ['x'.repeat(110), '\x15']],
    ['a line of wide characters as wide as the box cleared with Ctrl+U', ['漢'.repeat(55), '\x15']],
    ['a line as wide as the box at 40 columns cleared with Ctrl+U', [{ cols: 40 }, 'x'.repeat(30), '\x15']],
    ['a wide line over a narrow one, both cleared with Ctrl+U at 200 columns', [{ cols: 200 }, 'x'.repeat(150), '\n', 'it', '\x15', '\x15', '\x15']],
    ['/clear sent', ['/clear', '\r']],
    ['/clear typed one key per chunk, then Enter', [...keys('/clear'), '\r']],
    ['/clear sent after blanks', ['  /clear\r']],
    ['/clear with a typo backspaced', ['/clr', '\x7f', 'ear\r']],
    ['/compact sent', ['/compact\r']],
    ['/compact sent with its focus', ['/compact keep the test notes\r']],
    ['a / typed and backspaced', ['/', '\x7f']],
    ['a lone Esc on an empty line, which only interrupts', [ESC]],
    ['/clear after a lone Esc', [ESC, '/clear\r']],
    ['a dialog answered with a lone digit', [{ hook: 'PermissionRequest' }, '2', { hook: 'PostToolUse' }], ASKED],
    ['a dialog answered with a digit joined with a focus report', ['\x1b[I1'], ASKED],
    ['a dialog answered with a digit before a focus report', ['1\x1b[O'], ASKED],
    ['focus reports', ['\x1b[I', '\x1b[O', '\x1b[12;40R']],
    ['a dialog its PostToolUse closed', [{ hook: 'PermissionRequest' }, { hook: 'PostToolUse' }]],
    ['a dialog its PostToolUseFailure closed', [{ hook: 'PermissionRequest' }, { hook: 'PostToolUseFailure' }]],
    ['a dialog its Stop closed', [{ hook: 'Elicitation' }, { hook: 'Stop' }]],
    ['a dialog its StopFailure closed', [{ hook: 'PermissionRequest' }, { hook: 'StopFailure' }]],
    ["a dialog the UserPromptSubmit of a prompt the user typed 2 s after it opened closed", [
      { hook: 'PermissionRequest' }, { wait: 1_900 }, 'go on\r', { prompt: 'go on' }, { hook: 'UserPromptSubmit' },
    ]],
    ['a dialog its SessionEnd closed', [{ hook: 'PermissionRequest' }, { hook: 'SessionEnd' }]],
    ['a notification of another type', [{ hook: 'Notification', notification: 'idle_prompt' }]],
    ['Enter on an empty line while a dialog was open', [{ hook: 'PermissionRequest' }, '\r', { hook: 'PostToolUse' }]],
    ['words Ctrl+C may have left, then Enter', ['draft', '\x03', '\r']],
    ['words Ctrl+C may have left, then Ctrl+U', ['draft', '\x03', '\x15']],
    ['words Ctrl+C may have left, then backspaced to an empty line', ['draft', '\x03', '\x7f'.repeat(5)]],
    ['Ctrl+L on an empty line', ['\x0c']],
    ['Left, Right, Home and End on an empty line', [LEFT, '\x1b[C', '\x1b[H', '\x1b[F', '\x1bOD']],
    ['a line sent, then Left and Right', ['fix it\r', LEFT, '\x1b[C']],
    ['Esc Esc on words after a submit the writer reported and its turn ended', ['use pnpm\r', { prompt: 'use pnpm' }, STOP, 'draft', '\x1b', '\x1b']],
    ['Ctrl+C and Ctrl+U on words after a submit the writer reported', ['use pnpm\r', { prompt: 'use pnpm' }, 'draft', '\x03', '\x15']],
    ["Cowork's words, then Cowork's Enter", [{ cowork: 'fix the intro' }, { cowork: '\r' }]],
    ["Cowork's words backspaced away", [{ cowork: 'fix the intro' }, '\x7f'.repeat(13)]],
    ["Cowork's words cleared with Ctrl+U", [{ cowork: 'fix the intro' }, '\x15']],
    ["Cowork's words cleared with Cowork's own Ctrl+U", [{ cowork: 'fix the intro' }, { cowork: '\x15' }]],
    ["Cowork's two lines cleared with Cowork's own Ctrl+U three times", [{ cowork: 'fix\nthe intro' }, { cowork: '\x15' }, { cowork: '\x15' }, { cowork: '\x15' }]],
    ["Cowork's two lines cleared with Ctrl+U three times", [{ cowork: 'fix\nthe intro' }, '\x15', '\x15', '\x15']],
    ["Cowork's words sent with the user's Enter", [{ cowork: 'fix the intro' }, '\r']],
    ["a draft sent with Cowork's words after it", ['also', { cowork: 'fix the intro' }, { cowork: '\r' }]],
    ["Cowork's Enter the pty never took, whose prompt the writer reported", [{ cowork: 'fix the intro' }, { cowork: '\r' }, REFUSED, { prompt: 'fix the intro' }]],
    ["Cowork's Enter the pty never took, then the user's prompt", [{ cowork: 'fix' }, { cowork: '\r' }, REFUSED, 'go on\r', { prompt: 'go on' }]],
    ['/model, a pick with Enter, then a prompt the writer reported', ['/model\r', '\r', 'go on\r', { prompt: 'go on' }]],
    ['a recalled line sent, then a prompt the writer reported', [UP, '\r', 'go on\r', { prompt: 'go on' }]],
    ['a prompt the writer reported, typed with a typo backspaced', ['/model\r', 'go onn', '\x7f', '\r', { prompt: 'go on' }]],
    ['a prompt the writer reported, typed over two lines', [UP, 'go', '\n', 'on\r', { prompt: 'go\non' }]],
    ['a prompt the writer reported, as it submits blanks and hidden characters', [UP, '  go​ on \r', { prompt: 'go on' }]],
    ['Enter on an @ mention whose prompt the writer reported', ['check @src/main.ts', '\r', { prompt: 'check @src/main.ts' }]],
    ['Enter on a : token whose prompt the writer reported', ['see :smile', '\r', { prompt: 'see :smile' }]],
    ['Enter on a time, where no : list opens', ['meet at 10:30', '\r']],
    ['Enter after C#, where no # list opens', ['written in C#', '\r']],
    ['Enter after :), which no emoji name matches', ['thanks :)', '\r']],
    ['Enter after a # that no channel name follows', ['item #!', '\r']],
    ['Ctrl+S, a prompt, then a prompt the writer reported', ['draft', '\x13', 'go on\r', { prompt: 'go on' }, '\x15', 'next\r', { prompt: 'next' }]],
    ['vim mode, nothing typed', [], VIM],
    ['vim mode, a submit the writer reported', ['fix it\r', { prompt: 'fix it' }], VIM],
    ["vim mode, Cowork's Enter last", ['x', { cowork: 'go' }, { cowork: '\r' }], VIM],
  ])('is clear: %s', async (_name, steps, context) => {
    expect(await promptAfter(steps, context)).toEqual({ kind: 'clear' });
  });

  /* Cowork types no leading line break into an empty box
     (terminal-typing.ts), the only box it presses Ctrl+U in, so Ctrl+U
     takes its words back out as it takes typed words: Cowork's three
     presses empty the line, and the user's two after them find it empty.
     The words typed whole with their line breaks read clear the same way.
     A paste of the line breaks would not: the user's first Ctrl+U after
     Cowork's would cut into it, and Claude Code may show a paste as one
     placeholder. */
  it("reads Cowork's words after line breaks clear once Cowork's three Ctrl+U and the user's two took them out", async () => {
    const written = await coworkWrites([{ kind: 'typed', text: '\n\nhello from cowork\nsecond line' }]);
    expect(written).toEqual(['hello from cowork\nsecond line']);
    const presses: PromptStep[] = [{ cowork: '\x15' }, { cowork: '\x15' }, { cowork: '\x15' }, '\x15', '\x15'];
    expect(await promptAfter([...written.map((cowork) => ({ cowork })), ...presses])).toEqual({ kind: 'clear' });
    expect(await promptAfter([{ cowork: '\n\nhello from cowork\nsecond line' }, ...presses])).toEqual({ kind: 'clear' });
    expect(await promptAfter([{ cowork: paste('\n\n') }, { cowork: 'hello from cowork\nsecond line' }, ...presses]))
      .toEqual({ kind: 'not_clear', cause: 'edit' });
  });

  /* Claude Code 2.1.337 takes `?` on an empty input for the shortcuts help, and
     a dialog takes a digit, so neither may reach the line. */
  it.each<[string, PromptStep[], PromptInput, Partial<PromptContext>?]>([
    ['? alone, then /model and Enter', ['?', '/model', '\r'], { kind: 'not_clear', cause: 'command' }],
    ['? alone, then /model typed one key per chunk', ['?', ...keys('/model'), '\r'], { kind: 'not_clear', cause: 'command' }],
    ['? alone, then ! and ls', ['?', '!', 'ls'], { kind: 'not_clear', cause: 'command' }],
    ['a lone digit with no hook seen, then /model and Enter', ['1', '/model\r'], { kind: 'not_clear', cause: 'command' }],
    ['two lone digits, then /model', ['1', '2', '/model'], { kind: 'not_clear', cause: 'command' }],
    ['a lone digit, blanks, then /model', ['1', ' /model'], { kind: 'not_clear', cause: 'command' }],
    ['words backspaced away, then ? alone and /config', ['x', '\x7f', '?', '/config\r'], { kind: 'not_clear', cause: 'command' }],
    ['a dialog answered with 1, then /model and Enter', [{ hook: 'PermissionRequest' }, '1', { hook: 'PostToolUse' }, '/model', '\r'], { kind: 'not_clear', cause: 'command' }],
    ['a dialog answered with 2, then ! and ls', [{ hook: 'PermissionRequest' }, '2', { hook: 'PostToolUse' }, '!', 'ls'], { kind: 'not_clear', cause: 'command' }],
    ['words Ctrl+C may have left, then a lone digit and /model', ['draft', '\x03', '1', '/model'], { kind: 'not_clear', cause: 'command' }],
    ['? alone, then Esc Esc', ['?', ESC, ESC], { kind: 'not_clear', cause: 'menu' }],
    ['?/model in one chunk, which Claude Code inserts, then Enter', ['?/model\r'], { kind: 'clear' }],
    ['? alone, then words', ['?', 'what changed'], { kind: 'draft' }],
    ['? alone, with an ask since the prompt', ['?'], { kind: 'draft' }, ASKED],
    ['a lone digit onto words that end in /', ['x/y', '\x7f', '1'], { kind: 'draft' }],
    ['a lone digit onto a pasted /', [paste('x/'), '1'], { kind: 'draft' }],
    ['a lone digit after a typo backspaced, with an ask since the prompt', ['fixx', '\x7f', '1'], { kind: 'draft' }, ASKED],
    ['a lone digit, then words, with an ask since the prompt', ['1', 'now fix it'], { kind: 'draft' }, ASKED],
    ['a lone digit after words Ctrl+C may have left, with an ask since the prompt', ['draft', '\x03', '1'], { kind: 'draft' }, ASKED],
  ])('reads a key Claude Code may not insert: %s', async (_name, steps, input, context) => {
    expect(await promptAfter(steps, context)).toEqual(input);
  });

  /* While a hook says a dialog is open, a digit, Enter or Esc alone answers it,
     and any other key may have gone to it. */
  it.each<[string, PromptStep[], PromptInput, Partial<PromptContext>?]>([
    ['a letter typed into a dialog', [{ hook: 'PermissionRequest' }, 'x', { hook: 'PostToolUse' }], { kind: 'not_clear', cause: 'dialog' }],
    ['a digit and a letter in one chunk', [{ hook: 'PermissionRequest' }, '1x', { hook: 'PostToolUse' }], { kind: 'not_clear', cause: 'dialog' }],
    ["Down on a dialog's selection, then a digit", [{ hook: 'PermissionRequest' }, DOWN, '3', { hook: 'PostToolUse' }], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    ['Enter joined with words in a dialog', [{ hook: 'PermissionRequest' }, 'ok\r', { hook: 'PostToolUse' }], { kind: 'not_clear', cause: 'dialog' }],
    ['a paste into a dialog', [{ hook: 'PermissionRequest' }, paste('only in tests'), { hook: 'PostToolUse' }], { kind: 'not_clear', cause: 'dialog' }],
    ['Esc answering a dialog after a submit no prompt confirms', ['use pnpm\r', { hook: 'PermissionRequest' }, ESC, { hook: 'PostToolUse' }], { kind: 'not_clear', cause: 'taken_back' }],
    /* An Esc that answers a dialog takes no queued prompt back: Claude Code
       2.1.337 sends the prompt to the model right after. */
    ['Esc answering a dialog while a queued prompt waits', [
      'use pnpm\r', { prompt: 'use pnpm', queued: true }, ASK_BASH, ESC, { hook: 'Interrupt', source: 'user', reason: 'permission_denied', via: 'terminal' },
    ], { kind: 'clear' }],
    ['Esc answering a dialog while a queued prompt waits, then Stop', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, { hook: 'PermissionRequest' }, ESC, STOP], { kind: 'clear' }],
    ['Esc Esc on words while a dialog was open, the first Esc its answer', ['draft', { hook: 'PermissionRequest' }, ESC, ESC, POST_TOOL], { kind: 'draft' }],
    ['a teammate permission notification', [{ hook: 'Notification', notification: 'worker_permission_prompt' }], { kind: 'not_clear', cause: 'dialog' }],
    ['Esc answering a dialog on words', ['draft', { hook: 'PermissionRequest' }, ESC, { hook: 'PostToolUse' }], { kind: 'draft' }],
    ['a digit answering a dialog on words', ['draft', { hook: 'PermissionRequest' }, '1', { hook: 'PostToolUse' }], { kind: 'draft' }, ASKED],
    ['a digit answering a dialog after a \\, then Enter, which adds a new line', ['draft\\', { hook: 'PermissionRequest' }, '1', { hook: 'PostToolUse' }, '\r'], { kind: 'draft' }],
    ['Enter answering a dialog on an empty line, then a digit for the next', [{ hook: 'PermissionRequest' }, '\r', { hook: 'PermissionRequest' }, '2', { hook: 'PostToolUse' }], { kind: 'clear' }, ASKED],
    ["a teammate permission ask answered with 1, then the lead's own PostToolUse", [
      { hook: 'Notification', notification: 'worker_permission_prompt' }, '1', { hook: 'PostToolUse' },
    ], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    ["a teammate permission ask answered with 1, then the lead's idle notification", [
      { hook: 'Notification', notification: 'worker_permission_prompt' }, '1', { wait: 60_000 }, { hook: 'Notification', notification: 'idle_prompt' },
    ], { kind: 'clear' }, ASKED],
  ])('reads a key while a dialog is open: %s', async (_name, steps, input, context) => {
    expect(await promptAfter(steps, context)).toEqual(input);
  });

  /* Claude Code's Backspace takes a whole grapheme. A `/` or `!` line after
     it names the hold, as a cause Send now never types over. */
  it.each<[string, PromptStep[], PromptInput]>([
    ['a thumbs up with a skin tone, Backspace', ['\u{1F44D}\u{1F3FD}', '\x7f'], { kind: 'not_clear', cause: 'edit' }],
    ['a flag, Backspace', ['\u{1F1FA}\u{1F1F8}', '\x7f'], { kind: 'not_clear', cause: 'edit' }],
    ['a thumbs up with a skin tone, Backspace, then /model', ['\u{1F44D}\u{1F3FD}', '\x7f', '/model\r'], { kind: 'not_clear', cause: 'command' }],
    ['a flag, Backspace, then !', ['\u{1F1FA}\u{1F1F8}', '\x7f', '!'], { kind: 'not_clear', cause: 'command' }],
    ['e and a combining acute, Backspace, then /config', ['é', '\x7f', '/config\r'], { kind: 'not_clear', cause: 'command' }],
    ['a family emoji joined with ZWJ, Backspace, then a ! line', ['\u{1F468}‍\u{1F469}‍\u{1F467}', '\x7f', '!rm -rf build'], { kind: 'not_clear', cause: 'command' }],
    ["a keycap 1, Backspace, on Cowork's words", [{ cowork: 'fix 1️⃣' }, '\x7f'], { kind: 'not_clear', cause: 'edit' }],
    ['a one-code-point emoji backspaced', ['\u{1F41B}', '\x7f'], { kind: 'clear' }],
    ['a one-code-point emoji backspaced, then words', ['fix \u{1F41B}', '\x7f', 'it'], { kind: 'draft' }],
    ['a run whose last cluster Backspace took, which a prompt confirms', ['/model\r', 'go on\u{1F44D}\u{1F3FD}', '\x7f', '\r', { prompt: 'go on' }], { kind: 'clear' }],
  ])('reads Backspace by grapheme: %s', async (_name, steps, input) => {
    expect(await promptAfter(steps)).toEqual(input);
  });

  /* A stop key Cowork pressed reads as `esc`, and never pairs with the user's
     Esc. */
  it.each<[string, PromptStep[], PromptInput]>([
    ["Cowork's words, then Esc Esc, which may open the rewind list", [{ cowork: 'fix the intro' }, ESC, ESC], { kind: 'not_clear', cause: 'cowork_words' }],
    ["Cowork's words after blanks, then Esc Esc", ['  ', { cowork: 'fix the intro' }, ESC, ESC], { kind: 'not_clear', cause: 'cowork_words' }],
    ["a stop Esc on held words, then the user's Esc", [{ cowork: 'fix' }, { stopKey: ESC }, ESC], { kind: 'not_clear', cause: 'esc' }],
    ["the user's Esc on held words, then a stop Esc", [{ cowork: 'fix' }, ESC, { stopKey: ESC }], { kind: 'not_clear', cause: 'esc' }],
    ["words, a stop Esc, then the user's Esc", ['also', { stopKey: ESC }, ESC], { kind: 'not_clear', cause: 'esc' }],
    ["words, the user's Esc, then a stop Esc", ['also check', ESC, { stopKey: ESC }], { kind: 'not_clear', cause: 'esc' }],
    ["the user's words and Cowork's, then Esc Esc at idle", [IDLE, 'also', { cowork: 'fix the intro' }, ESC, ESC], { kind: 'clear' }],
    ["the user's words and Cowork's, then Esc Esc with no turn end seen", ['also', { cowork: 'fix the intro' }, ESC, ESC], { kind: 'not_clear', cause: 'esc' }],
  ])('reads a stop key and Esc Esc on held words: %s', async (_name, steps, input) => {
    expect(await promptAfter(steps)).toEqual(input);
  });

  /* A submit whose prompt Claude Code queued under a running turn comes back
     with Up or Ctrl+P until the queue drains, judged by the key's own time
     against the drain plus TRAY_DRAIN_MARGIN_SECONDS. Esc and Ctrl+C take no
     queued prompt back: Claude Code 2.1.337 stops the turn and submits the
     queue at once. A submit no recent prompt confirms holds at any of them. */
  it.each<[string, PromptStep[], PromptInput]>([
    ['Esc 5 s after a queued prompt', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, { wait: 5_000 }, ESC], { kind: 'clear' }],
    ['Esc Esc on words after a queued prompt, the turn running', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, 'draft', ESC, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['Ctrl+C on words after a queued prompt', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, 'draft', '\x03'], { kind: 'draft' }],
    ['Up after a queued prompt', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, UP], { kind: 'not_clear', cause: 'taken_back' }],
    ['Ctrl+P after a queued prompt', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, '\x10'], { kind: 'not_clear', cause: 'taken_back' }],
    ['Esc after a submit no prompt confirms yet', ['use pnpm\r', ESC], { kind: 'not_clear', cause: 'taken_back' }],
    ['Esc Esc on words after a submit no prompt confirms yet', ['use pnpm\r', 'draft', ESC, ESC], { kind: 'not_clear', cause: 'taken_back' }],
    ['Ctrl+C on words after a submit no prompt confirms yet', ['use pnpm\r', 'draft', '\x03'], { kind: 'not_clear', cause: 'taken_back' }],
    ["Ctrl+C on words after Cowork's submit no prompt confirms yet", [{ cowork: 'fix' }, { cowork: '\r' }, 'draft', '\x03'], { kind: 'not_clear', cause: 'taken_back' }],
    ['a queued prompt, Esc 5 s on, then the turn ends', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, { wait: 5_000 }, ESC, INTERRUPT], { kind: 'clear' }],
    ['a queued prompt, Up, then the turn ends', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, UP, STOP], { kind: 'not_clear', cause: 'taken_back' }],
    ['a queued prompt, Ctrl+C on words, then the turn ends', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, 'draft', '\x03', INTERRUPT], { kind: 'draft' }],
    ['a queued prompt, Esc Esc on words, then a StopFailure', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, 'draft', ESC, ESC, { hook: 'StopFailure' }], { kind: 'not_clear', cause: 'esc' }],
    ['a queued prompt, the turn ends, then Esc', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, STOP, ESC], { kind: 'clear' }],
    ['a queued prompt, the turn ends, then Esc Esc on words', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, STOP, 'draft', ESC, ESC], { kind: 'clear' }],
    ['a queued prompt, the turn ends, then Ctrl+C on words', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, STOP, 'draft', '\x03'], { kind: 'draft' }],
    ['a queued prompt, the turn ends, then Up 2 s later', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, STOP, { wait: 1_900 }, UP], { kind: 'not_clear', cause: 'recalled' }],
    ['a queued prompt, the turn ends, then Up within 2 s', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, STOP, { wait: 1_899 }, UP], { kind: 'not_clear', cause: 'taken_back' }],
    ["Esc 5 s after Cowork's queued prompt", [
      { cowork: 'fix the intro' }, { cowork: '\r' }, { prompt: 'fix the intro', queued: true }, { wait: 5_000 }, ESC,
    ], { kind: 'clear' }],
    ["Up after Cowork's queued prompt", [{ cowork: 'fix the intro' }, { cowork: '\r' }, { prompt: 'fix the intro', queued: true }, UP], { kind: 'not_clear', cause: 'taken_back' }],
    ["Cowork's mid-turn send, the user's Esc 5 s on, then the turn ends", [
      { cowork: 'fix the intro' }, { cowork: '\r' }, { prompt: 'fix the intro', queued: true }, { wait: 5_000 }, ESC, INTERRUPT,
    ], { kind: 'clear' }],
    ["Cowork's mid-turn send, the turn ends, then the user's Esc", [
      { cowork: 'fix the intro' }, { cowork: '\r' }, { prompt: 'fix the intro', queued: true }, STOP, ESC,
    ], { kind: 'clear' }],
    ["a late prompt for the Enter before Cowork's, then /config", [
      'go on\r', { prompt: 'go on', lateMs: 1_000 }, { cowork: 'fix' }, { cowork: '\r' }, '/config\r', 'go on\r',
    ], { kind: 'not_clear', cause: 'command' }],
    ['Esc 5 s after a prompt Claude Code ran at once', ['use pnpm\r', { prompt: 'use pnpm' }, { wait: 5_000 }, ESC], { kind: 'clear' }],
    ['Up after a prompt Claude Code ran at once', ['use pnpm\r', { prompt: 'use pnpm' }, UP], { kind: 'not_clear', cause: 'recalled' }],
    ["Esc 5 s after Cowork's prompt Claude Code ran at once", [
      { cowork: 'fix the intro' }, { cowork: '\r' }, { prompt: 'fix the intro' }, { wait: 5_000 }, ESC,
    ], { kind: 'clear' }],
    ["Esc right after Cowork's prompt, before any hook of the writer's reached the tap", [
      { cowork: 'fix the intro' }, { cowork: '\r' }, { prompt: 'fix the intro' }, ESC,
    ], { kind: 'not_clear', cause: 'taken_back' }],
    ["Cowork's prompt after the Enter before it, then /config and a prompt", [
      'go on\r', { prompt: 'go on' }, { cowork: 'fix' }, { cowork: '\r' }, { prompt: 'fix' }, '/config\r', 'go on\r', { prompt: 'go on' },
    ], { kind: 'clear' }],
  ])('reads a queued prompt: %s', async (_name, steps, input) => {
    expect(await promptAfter(steps)).toEqual(input);
  });

  /* Shift+Tab (chat:cycleMode) and Ctrl+T (app:toggleTodos) leave the input as
     it is, and Ctrl+O (app:toggleTranscript) opens a view keys may go to. In
     a launch with bypassPermissions, Shift+Tab may open Claude Code's
     hookless "Switch to bypass permissions?" dialog. */
  it.each<[string, PromptStep[], PromptInput, Partial<PromptContext>?]>([
    ['Shift+Tab on an empty line', ['\x1b[Z'], { kind: 'clear' }],
    ['Shift+Tab twice, then words cleared with Ctrl+U', ['\x1b[Z', '\x1b[Z', 'draft', '\x15'], { kind: 'clear' }],
    ['Ctrl+T on an empty line', ['\x14'], { kind: 'clear' }],
    ['Shift+Tab on words', ['fix it', '\x1b[Z'], { kind: 'draft' }],
    ['Ctrl+T on words, then a submit', ['fix it', '\x14', '\r'], { kind: 'clear' }],
    ['Shift+Tab on an @ mention', ['check @src/ma', '\x1b[Z'], { kind: 'not_clear', cause: 'menu' }],
    ['Ctrl+T on an @ mention', ['check @src/ma', '\x14'], { kind: 'not_clear', cause: 'menu' }],
    ['Shift+Tab on a # token', ['ping #general', '\x1b[Z'], { kind: 'not_clear', cause: 'menu' }],
    ['Ctrl+T on a : token', ['see :smile', '\x14'], { kind: 'not_clear', cause: 'menu' }],
    ['Shift+Tab on a / line', ['/mod', '\x1b[Z'], { kind: 'not_clear', cause: 'command' }],
    ['Ctrl+O', ['\x0f'], { kind: 'not_clear', cause: 'edit' }],
    ['Shift+Tab on an empty line in a bypassPermissions launch', ['\x1b[Z'], { kind: 'not_clear', cause: 'menu' }, BYPASS],
    ['Shift+Tab on words in a bypassPermissions launch', ['fix it', '\x1b[Z'], { kind: 'not_clear', cause: 'menu' }, BYPASS],
    ['Shift+Tab in a bypassPermissions launch, then a prompt the writer reported', ['\x1b[Z', 'go on\r', { prompt: 'go on' }], { kind: 'clear' }, BYPASS],
    ['Ctrl+T on an empty line in a bypassPermissions launch', ['\x14'], { kind: 'clear' }, BYPASS],
    ['Shift+Tab on an empty line in an acceptEdits launch', ['\x1b[Z'], { kind: 'clear' }, { permissionMode: 'acceptEdits' }],
    ['Shift+Tab on an empty line in a plan launch', ['\x1b[Z'], { kind: 'clear' }, { permissionMode: 'plan' }],
    ['Shift+Tab, then words and a prompt the writer reported', ['/model\r', 'go', '\x1b[Z', ' on\r', { prompt: 'go on' }], { kind: 'clear' }],
    ['Ctrl+T, then words and a prompt the writer reported', ['/model\r', 'go', '\x14', ' on\r', { prompt: 'go on' }], { kind: 'clear' }],
  ])('reads a mode or view key: %s', async (_name, steps, input, context) => {
    expect(await promptAfter(steps, context)).toEqual(input);
  });

  /* Claude Code 2.1.337 reads a second Esc within 800 ms as Esc Esc. The
     counter reads two of the user's Escs less than DOUBLE_ESC_MS apart as Esc
     Esc, two more than SINGLE_ESC_MS apart as two lone Escs, and a pair in
     between as either: a menu on an empty line, and `esc` on a line with
     text, since Esc Esc may have cleared it or the rewind list may be open. */
  it.each<[string, PromptStep[], PromptInput]>([
    ['Esc, 600 ms, Esc on an empty line', [ESC, { wait: 500 }, ESC], { kind: 'not_clear', cause: 'menu' }],
    ['Esc, 450 ms, Esc on an empty line', [ESC, { wait: 350 }, ESC], { kind: 'not_clear', cause: 'menu' }],
    ['Esc, 1 s, Esc on an empty line', [ESC, { wait: 900 }, ESC], { kind: 'not_clear', cause: 'menu' }],
    ['Esc, just over 1 s, Esc on an empty line', [ESC, { wait: 901 }, ESC], { kind: 'clear' }],
    ['? alone, Esc, 600 ms, Esc', ['?', ESC, { wait: 500 }, ESC], { kind: 'not_clear', cause: 'menu' }],
    ['words, Esc, 600 ms, Esc', ['draft', ESC, { wait: 500 }, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['words, Esc, 600 ms, Esc, then !', ['draft', ESC, { wait: 500 }, ESC, '!'], { kind: 'not_clear', cause: 'command' }],
    ['words, Esc, 600 ms, Esc, then /model and Enter', ['draft', ESC, { wait: 500 }, ESC, '/model\r'], { kind: 'not_clear', cause: 'command' }],
    ['words, Esc, 600 ms, Esc, then a prompt the writer reported', ['draft', ESC, { wait: 500 }, ESC, 'go on\r', { prompt: 'go on' }], { kind: 'clear' }],
    ['words, Esc, just under 400 ms, Esc at idle', [IDLE, 'draft', ESC, { wait: 299 }, ESC], { kind: 'clear' }],
    ['words, Esc, 400 ms, Esc at idle', [IDLE, 'draft', ESC, { wait: 300 }, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['words, Esc, 600 ms, Esc at idle', [IDLE, 'draft', ESC, { wait: 500 }, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['words, Esc, 1 s, Esc at idle', [IDLE, 'draft', ESC, { wait: 900 }, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['words, Esc, just under 400 ms, Esc with no turn end seen', ['draft', ESC, { wait: 299 }, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['words, Esc, 400 ms, Esc', ['draft', ESC, { wait: 300 }, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['words, Esc, 1 s, Esc', ['draft', ESC, { wait: 900 }, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['words, Esc, just over 1 s, Esc', ['draft', ESC, { wait: 901 }, ESC], { kind: 'draft' }],
    ['a queued prompt, then Esc, 600 ms, Esc on words', ['use pnpm\r', { prompt: 'use pnpm', queued: true }, 'draft', ESC, { wait: 500 }, ESC], { kind: 'not_clear', cause: 'esc' }],
  ])('reads two Escs by the time between them: %s', async (_name, steps, input) => {
    expect(await promptAfter(steps)).toEqual(input);
  });

  /* The writer's turn, as its hooks reach the tap. Claude Code 2.1.337's
     first Esc while a turn runs stops it and is consumed, so a draft stays,
     and fires Interrupt in place of Stop. A lone Esc on an empty line that
     stops a turn that has shown nothing puts its prompt back in the input.
     Its rewind helper counts every Esc on an empty idle line whatever keys
     come between, and its draft helper pairs only Escs with no key between. */
  it.each<[string, PromptStep[], PromptInput]>([
    ['a draft, Esc, 200 ms, Esc while the writer works', [TURN, 'also update the docs', ESC, { wait: 100 }, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['a draft, Esc, its Interrupt, Esc while the writer works', [TURN, 'also update the docs', ESC, INTERRUPT, ESC], { kind: 'draft' }],
    ['a draft, Esc, its Interrupt, then Esc Esc, which clears the draft', [TURN, 'also update the docs', ESC, INTERRUPT, ESC, ESC], { kind: 'clear' }],
    ['a draft, Esc Esc at idle', [IDLE, 'also update the docs', ESC, ESC], { kind: 'clear' }],
    ['a draft, Esc Esc after a UserPromptSubmit that came at idle', [IDLE, 'draft', TURN, ESC, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['a draft, Esc at idle, a turn starts, then Esc 200 ms after the first, with no Interrupt yet', [IDLE, 'draft', ESC, TURN, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['a draft, Esc Esc after the turn ended', [TURN, POST_TOOL, STOP, 'draft', ESC, ESC], { kind: 'clear' }],
    ['a draft, Esc Esc after a StopFailure', [TURN, { hook: 'StopFailure' }, 'draft', ESC, ESC], { kind: 'clear' }],
    ["a draft, Esc Esc after a subagent's Stop", [TURN, { hook: 'Stop', agent: 'a1' }, 'draft', ESC, ESC], { kind: 'not_clear', cause: 'esc' }],
    ['Esc, x, Backspace, Esc on an empty line at idle', [IDLE, ESC, 'x', '\x7f', ESC], { kind: 'not_clear', cause: 'menu' }],
    ['Esc, Shift+Tab, Esc on an empty line at idle', [IDLE, ESC, '\x1b[Z', ESC], { kind: 'not_clear', cause: 'menu' }],
    ['Esc, Ctrl+L, Esc on an empty line at idle', [IDLE, ESC, '\x0c', ESC], { kind: 'not_clear', cause: 'menu' }],
    ['Esc, Left, Esc on an empty line at idle', [IDLE, ESC, LEFT, ESC], { kind: 'not_clear', cause: 'menu' }],
    ['Esc, x, Esc, which lands on words', [IDLE, ESC, 'x', ESC], { kind: 'draft' }],
    ['words, Esc, a letter, Esc at idle', [IDLE, 'abc', ESC, 'd', ESC], { kind: 'draft' }],
    ['words, Esc, Ctrl+L, Esc at idle', [IDLE, 'abc', ESC, '\x0c', ESC], { kind: 'draft' }],
    ['words, Esc, Ctrl+U, Esc at idle', [IDLE, 'abc', ESC, '\x15', ESC], { kind: 'clear' }],
    ['Esc, a dialog answered with Esc, Esc on an empty line at idle', [IDLE, ESC, ASK_BASH, ESC, ESC], { kind: 'not_clear', cause: 'menu' }],
    ['Esc, 600 ms, Esc on an empty line while the writer works, its Interrupt between', [TURN, POST_TOOL, TOOL_ROWS, ESC, INTERRUPT, { wait: 400 }, ESC], { kind: 'clear' }],
    ['Esc, 900 ms, Esc on an empty line while the writer works, its Interrupt between', [TURN, POST_TOOL, TOOL_ROWS, ESC, INTERRUPT, { wait: 700 }, ESC], { kind: 'clear' }],
    ['Esc, 600 ms, Esc on an empty line while the writer works, with no Interrupt', [TURN, POST_TOOL, TOOL_ROWS, ESC, { wait: 500 }, ESC], { kind: 'not_clear', cause: 'menu' }],
    ["Esc, 600 ms, Esc on an empty line, with a system's Interrupt between", [
      TURN, POST_TOOL, TOOL_ROWS, ESC, { hook: 'Interrupt', source: 'system', reason: 'other' }, { wait: 400 }, ESC,
    ], { kind: 'not_clear', cause: 'menu' }],
    ["Esc, 600 ms, Esc on an empty line, with a system's Interrupt for a stop between", [
      TURN, POST_TOOL, TOOL_ROWS, ESC, { hook: 'Interrupt', source: 'system', reason: 'stop', via: 'terminal' }, { wait: 400 }, ESC,
    ], { kind: 'not_clear', cause: 'menu' }],
    ["Esc, 600 ms, Esc on an empty line, with the user's Interrupt for another reason between", [
      TURN, POST_TOOL, TOOL_ROWS, ESC, { hook: 'Interrupt', source: 'user', reason: 'other', via: 'terminal' }, { wait: 400 }, ESC,
    ], { kind: 'not_clear', cause: 'menu' }],
    ['words, Esc at idle, a turn starts, Esc and its Interrupt, then Esc: the Interrupt claims the Esc that stopped the turn', [
      IDLE, 'draft', ESC, TURN, ESC, INTERRUPT, ESC,
    ], { kind: 'draft' }],
    ['words, Esc, 1.3 s, Esc and its Interrupt, then Esc: the Interrupt claims only a key less than 1 s before it', [
      TURN, POST_TOOL, 'draft', ESC, { wait: 1_200 }, ESC, INTERRUPT, ESC,
    ], { kind: 'draft' }],
    ["Esc, 600 ms, Esc on an empty line, with a client's Interrupt between", [
      TURN, POST_TOOL, TOOL_ROWS, ESC, { hook: 'Interrupt', source: 'user', reason: 'stop', via: 'client' }, { wait: 400 }, ESC,
    ], { kind: 'not_clear', cause: 'menu' }],
    ['a Bash ask denied with Esc, its Interrupt, Esc 600 ms later, then PostToolUseFailure', [
      ASK_BASH, ESC, { hook: 'Interrupt', source: 'user', reason: 'permission_denied', via: 'terminal' }, { wait: 400 }, ESC, { hook: 'PostToolUseFailure' },
    ], { kind: 'clear' }],
    ['a queued prompt folded at a tool step, then Esc 2 s later', [
      TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, POST_TOOL, TOOL_ROWS, { wait: 2_000 }, ESC, INTERRUPT,
    ], { kind: 'clear' }],
    ['Esc right after a prompt, before its turn showed anything', [IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, TURN, ESC], { kind: 'not_clear', cause: 'taken_back' }],
    ['Esc after a prompt whose turn ran a tool', [IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, TURN, POST_TOOL, TOOL_ROWS, ESC], { kind: 'clear' }],
    /* D13: Claude Code 2.1.337 put the prompt back at an Esc 50 to 300 ms
       after Enter in 8 live runs of 8, its prompt's hook before the Esc in
       some and after it in others. */
    ["Esc right after a prompt at idle, before its prompt's hook reached the tap", [
      IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, ESC, TURN, INTERRUPT,
    ], { kind: 'not_clear', cause: 'taken_back' }],
    ["Esc 4.9 s after a prompt at idle whose hook never reached the tap", [
      IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, { wait: 4_800 }, ESC,
    ], { kind: 'not_clear', cause: 'taken_back' }],
    ["Esc 5 s after a prompt at idle whose hook never reached the tap", [
      IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, { wait: 4_900 }, ESC,
    ], { kind: 'clear' }],
    ["words and Esc Esc right after a prompt at idle, before its hook: the first Esc stops the turn", [
      IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, 'draft', ESC, ESC,
    ], { kind: 'not_clear', cause: 'esc' }],
    /* The screen at the Esc says whether the turn showed something: a tool
       row or a streamed reply's first lines, which no hook reports. */
    ['Esc after a prompt whose turn shows a tool row', [IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, TURN, TOOL_ROWS, ESC], { kind: 'clear' }],
    ["Esc after a prompt whose reply shows its first lines", [IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, TURN, REPLY_ROWS, ESC], { kind: 'clear' }],
    ['Esc after a prompt whose turn shows only its spinner', [
      IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, TURN, SPINNER_ONLY, ESC,
    ], { kind: 'not_clear', cause: 'taken_back' }],
    /* A turn that ran a tool shows its row, yet a screen that couldn't be
       read says nothing, so the Esc holds the next send. */
    ["Esc after a prompt whose turn ran a tool, at a screen that couldn't be read", [
      IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, TURN, POST_TOOL, ESC,
    ], { kind: 'not_clear', cause: 'taken_back' }],
    ['Esc after a prompt whose rows scrolled off under its tool rows', [
      IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, TURN, POST_TOOL, { shows: ['     README.md', '⏺ Bash(ls docs)', '  ⎿  intro.md', ''] }, ESC,
    ], { kind: 'clear' }],
    /* No PostToolBatch hook reports a batch of denied calls, so the queue
       reads as the turn the end starts, which holds the send. */
    ['a queued prompt Claude Code folded at a batch of denied calls, the turn ends, then Esc', [
      TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, { hook: 'PostToolUseFailure' }, STOP, ESC,
    ], { kind: 'not_clear', cause: 'taken_back' }],
    ["a queued prompt the turn end ran as its own turn, which shows only its spinner, then Esc", [
      TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, STOP, SPINNER_ONLY, ESC,
    ], { kind: 'not_clear', cause: 'taken_back' }],
    ["a queued prompt the turn end ran as its own turn, whose reply shows, then Esc", [
      TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, STOP, REPLY_ROWS, ESC,
    ], { kind: 'clear' }],
    ["Esc after a prompt whose turn only a subagent's tool step came in", [
      IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, TURN, { hook: 'PostToolUse', agent: 'a1' }, ESC,
    ], { kind: 'not_clear', cause: 'taken_back' }],
    ['Esc on words right after a prompt', [IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, TURN, 'draft', ESC], { kind: 'draft' }],
    ["Esc right after Cowork's prompt at idle", [IDLE, { cowork: 'fix the intro' }, { cowork: '\r' }, { prompt: 'fix the intro' }, TURN, ESC], { kind: 'not_clear', cause: 'taken_back' }],
    ['Esc on a queued prompt while the turn before it works', [TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, ESC], { kind: 'clear' }],
    ['Esc on a queued prompt, its Interrupt, then Esc on the turn the queue started', [
      TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, ESC, INTERRUPT, { wait: 1_000 }, ESC,
    ], { kind: 'not_clear', cause: 'taken_back' }],
    ['a queued prompt the turn end ran as its own turn, then Esc', [TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, STOP, ESC], { kind: 'not_clear', cause: 'taken_back' }],
    ['a queued prompt the StopFailure ran as its own turn, then Esc', [
      TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, { hook: 'StopFailure' }, ESC,
    ], { kind: 'not_clear', cause: 'taken_back' }],
    ['a queued prompt folded at a tool step, the turn ends, then Esc', [
      TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, POST_TOOL, STOP, ESC,
    ], { kind: 'clear' }],
    ['a queued prompt folded at a failed tool step, the turn ends, then Esc', [
      TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, { hook: 'PostToolUseFailure' }, STOP, ESC,
    ], { kind: 'not_clear', cause: 'taken_back' }],
    /* Claude Code 2.1.355 runs a message's UserPromptSubmit as it folds the
       message into the running turn, so nothing waits for the turn's end. */
    ["another session's message folded at the last tool step, the turn ends, then Esc Esc on words", [
      TURN, POST_TOOL, PEER, STOP, 'draft', ESC, ESC,
    ], { kind: 'clear' }],
    ["another session's message folded at the last tool step, the turn ends, then Esc", [TURN, POST_TOOL, PEER, STOP, ESC], { kind: 'clear' }],
    ["another session's message folded in, the turn ends, a turn with no tool, then Esc Esc on words", [
      TURN, POST_TOOL, PEER, STOP, TURN, STOP, 'draft', ESC, ESC,
    ], { kind: 'clear' }],
    /* The hooks of a run recorded on Claude Code 2.1.355, in their order: a
       message sent while a permission dialog showed (cowork-server's
       tests/factory/fixtures/claude_2_1_355/dialog.jsonl). The Enter that
       answers the dialog submits no prompt. */
    ["a message sent while a dialog showed, in the recorded order of its hooks, then Esc Esc on words", [
      { hook: 'SessionStart', source: 'startup' }, TURN, { hook: 'PreToolUse', tool: 'Bash', call: 'call-1' },
      { hook: 'PermissionRequest', tool: 'Bash', call: 'call-1' }, { hook: 'Notification', notification: 'permission_prompt' }, '\r',
      { hook: 'PostToolUseFailure', call: 'call-1' }, PEER, STOP, 'draft', ESC, ESC,
    ], { kind: 'clear' }],
    ["words, another session's message at idle, then Esc Esc: the message started a turn", [
      IDLE, 'draft', PEER, ESC, ESC,
    ], { kind: 'not_clear', cause: 'esc' }],
    ["another session's message at idle, its turn ends, then Esc Esc on words", [IDLE, PEER, STOP, 'draft', ESC, ESC], { kind: 'clear' }],
    ["a queued prompt, another session's message, the turn ends, then Esc Esc on words: the queue runs as a turn", [
      TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, PEER, STOP, 'draft', ESC, ESC,
    ], { kind: 'not_clear', cause: 'esc' }],
    ["a prompt whose hook came, then another session's message, the turn ends, then Esc Esc on words", [
      TURN, 'use pnpm\r', { prompt: 'use pnpm', queued: true }, TURN, POST_TOOL, PEER, STOP, 'draft', ESC, ESC,
    ], { kind: 'clear' }],
    /* The user can paste such text, and Claude Code queues it as any prompt. */
    ["the user's Enter on a paste that starts as such a message, the turn ends, then Esc Esc on words", [
      TURN, paste(PEER_TEXT), '\r', { prompt: PEER_TEXT, queued: true }, PEER, STOP, 'draft', ESC, ESC,
    ], { kind: 'not_clear', cause: 'esc' }],
    ["Cowork's Enter on words that start as such a message, the turn ends, then Esc Esc on words", [
      TURN, { cowork: PEER_TEXT }, { cowork: '\r' }, { prompt: PEER_TEXT, queued: true }, PEER, STOP, 'draft', ESC, ESC,
    ], { kind: 'not_clear', cause: 'esc' }],
    ["an Enter 5 s before another session's message, the turn ends, then Esc Esc on words", [
      TURN, 'use pnpm\r', { prompt: 'use pnpm' }, { wait: 4_900 }, PEER, STOP, 'draft', ESC, ESC,
    ], { kind: 'clear' }],
    ["an Enter 4.9 s before another session's message, the turn ends, then Esc Esc on words", [
      TURN, 'use pnpm\r', { prompt: 'use pnpm' }, { wait: 4_800 }, PEER, STOP, 'draft', ESC, ESC,
    ], { kind: 'not_clear', cause: 'esc' }],
    ['Ctrl+C on an empty line right after a prompt', [IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, TURN, '\x03'], { kind: 'not_clear', cause: 'interrupt' }],
    ['a permission dialog of the turn, answered, then Esc', [IDLE, 'use pnpm\r', { prompt: 'use pnpm' }, TURN, ASK_BASH, TOOL_ROWS, '\r', ESC], { kind: 'clear' }],
  ])("reads Esc against the writer's turn: %s", async (_name, steps, input) => {
    expect(await promptAfter(steps)).toEqual(input);
  });

  /* A message sent while a dialog shows runs its hook once the user answered.
     The Enter that answered the dialog with typed words submitted no prompt,
     so the message isn't that Enter's. The key that allows a tool closes its
     dialog, so an Enter while that tool runs submits what the user typed. */
  it.each<[string, PromptStep[], PromptInput]>([
    ['an AskUserQuestion answered with words, then the message', [
      TURN, ASK_QUESTIONS, 'use pnpm', '\r', POST_TOOL, PEER, STOP, 'draft', ESC, ESC,
    ], { kind: 'clear' }],
    ['a Bash ask answered No with feedback, then the message', [
      TURN, ASK_BASH, DOWN, DOWN, '\t', 'use pnpm', '\r', PEER, STOP, 'draft', ESC, ESC,
    ], { kind: 'clear' }],
    ["a Bash ask allowed with 1, then the user's paste of such a message, which the Esc on the tool runs as a turn", [
      TURN, ASK_BASH, '1', TOOL_ROWS, paste(PEER_TEXT), '\r', { prompt: PEER_TEXT, queued: true }, PEER, ESC, INTERRUPT, { wait: 2_000 },
      'draft', ESC, ESC,
    ], { kind: 'not_clear', cause: 'esc' }],
  ])("reads Esc Esc on words after a dialog and another session's message: %s", async (_name, steps, input) => {
    expect(await promptAfter(steps, { screenGated: true })).toEqual(input);
  });

  /* The digit that answers a dialog leaves the run an Enter's digest reads,
     so the next prompt the user types confirms. */
  it.each<[string, PromptStep[], PromptInput]>([
    ['a Bash ask allowed with 1, a prompt after its tool ran, then Esc 5 s later', [
      ASK_BASH, '1', POST_TOOL, TOOL_ROWS, 'run the tests', '\r', { prompt: 'run the tests' }, { wait: 5_000 }, ESC,
    ], { kind: 'clear' }],
    ['a Bash ask allowed with Enter, a prompt after its tool ran, then Esc 5 s later', [
      ASK_BASH, '\r', POST_TOOL, TOOL_ROWS, 'run the tests', '\r', { prompt: 'run the tests' }, { wait: 5_000 }, ESC,
    ], { kind: 'clear' }],
    ['a Bash ask allowed with 1, a prompt typed while its tool runs, then Stop and Esc', [
      ASK_BASH, '1', 'run the tests', '\r', { prompt: 'run the tests', queued: true }, POST_TOOL, STOP, { wait: 5_000 }, ESC,
    ], { kind: 'clear' }],
    ['a Bash ask allowed with 1, a prompt typed while its tool runs, then Up after the drain', [
      ASK_BASH, '1', 'run the tests', '\r', { prompt: 'run the tests', queued: true }, POST_TOOL, STOP, { wait: 5_000 }, UP,
    ], { kind: 'not_clear', cause: 'recalled' }],
    ['a lone digit with no dialog open, then words and a prompt that holds the digit', [
      IDLE, '/model\r', '1', 'go on\r', { prompt: '1go on' }, { wait: 5_000 }, ESC,
    ], { kind: 'clear' }],
  ])('reads the prompt after a digit answered a dialog: %s', async (_name, steps, input) => {
    expect(await promptAfter(steps)).toEqual(input);
  });

  /* Stacked asks, and keys that come with others in their chunk. */
  it.each<[string, PromptStep[], PromptInput, Partial<PromptContext>?]>([
    ['a Bash ask and an AskUserQuestion, 1, 1, then words', [ASK_BASH, ASK_QUESTIONS, '1', '1', 'go'], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    ['an AskUserQuestion and a Bash ask, 1, then words', [ASK_QUESTIONS, ASK_BASH, '1', 'go'], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    ['a Bash ask, then 1 and Enter in one chunk', [ASK_BASH, '1\r'], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    ['a dialog open 5 s, a second one, then a prompt the user typed 100 ms later', [
      { hook: 'PermissionRequest' }, { wait: 5_000 }, { hook: 'PermissionRequest' }, 'go on\r', { prompt: 'go on' }, { hook: 'UserPromptSubmit' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ['/model, words, Ctrl+L, words, then a prompt the writer reported', ['/model\r', 'go', '\x0c', ' on\r', { prompt: 'go on' }], { kind: 'clear' }],
  ])('reads keys the round-5 survivors named: %s', async (_name, steps, input, context) => {
    expect(await promptAfter(steps, context)).toEqual(input);
  });

  /* A PermissionRequest for a tool other than AskUserQuestion or ExitPlanMode
     closes at the lone digit, Enter or Esc that answers it, and later keys go
     to the prompt while the tool runs. Every other dialog stays open until a
     hook closes it. */
  it.each<[string, PromptStep[], PromptInput, Partial<PromptContext>?]>([
    ['allowed with 1, then a draft while the tool runs', [ASK_BASH, '1', 'draft'], { kind: 'draft' }, ASKED],
    ['allowed with 1, then a draft, then the tool ends', [ASK_BASH, '1', 'draft', POST_TOOL], { kind: 'draft' }, ASKED],
    ['allowed with 1, then a draft cleared while the tool runs', [ASK_BASH, '1', 'draft', '\x15'], { kind: 'clear' }, ASKED],
    ['allowed with 1, then nothing while the tool runs', [ASK_BASH, '1'], { kind: 'clear' }, ASKED],
    ['allowed with Enter, then a draft while the tool runs', [ASK_BASH, '\r', 'draft'], { kind: 'draft' }],
    ['denied with Esc, then a draft', [ASK_BASH, ESC, 'draft'], { kind: 'draft' }],
    ['allowed with 1, then /model and Enter', [ASK_BASH, '1', '/model\r'], { kind: 'not_clear', cause: 'command' }, ASKED],
    ['allowed with 1, then /model, Enter, and the tool ends', [ASK_BASH, '1', '/model\r', POST_TOOL], { kind: 'not_clear', cause: 'command' }, ASKED],
    ['allowed with 1, then ! and ls', [ASK_BASH, '1', '!ls'], { kind: 'not_clear', cause: 'command' }, ASKED],
    ['allowed with 1, then Up', [ASK_BASH, '1', UP], { kind: 'not_clear', cause: 'recalled' }, ASKED],
    ['a letter into the dialog before any answer', [ASK_BASH, 'x', '1'], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    ['two asks open, one answered, then a letter', [ASK_BASH, { hook: 'PermissionRequest', tool: 'Edit' }, '1', 'x'], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    ['two asks open, both answered, then a draft', [ASK_BASH, { hook: 'PermissionRequest', tool: 'Edit' }, '1', '1', 'draft'], { kind: 'draft' }, ASKED],
    ['a permission notification reminding of the ask, then 1 and a draft', [ASK_BASH, { hook: 'Notification', notification: 'permission_prompt' }, '1', 'draft'], { kind: 'draft' }, ASKED],
    ['a permission notification alone, then 1 and a draft', [{ hook: 'Notification', notification: 'permission_prompt' }, '1', 'draft'], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    ['an ask with no tool named, then 1 and a draft', [{ hook: 'PermissionRequest' }, '1', 'draft'], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    ['AskUserQuestion with two questions, the first answered', [ASK_QUESTIONS, '1'], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    ['AskUserQuestion with two questions, both answered, then a letter', [ASK_QUESTIONS, '1', '2', 'x'], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    /* Claude Code 2.1.337 draws the dialog seconds after its hook and puts
       the keys typed before that in the prompt, so each digit may sit there. */
    ['AskUserQuestion answered, then its PostToolUse', [ASK_QUESTIONS, '1', '2', POST_TOOL], { kind: 'draft' }, ASKED],
    ['AskUserQuestion with one question answered, then its PostToolUse', [ASK_QUESTIONS, '1', POST_TOOL], { kind: 'clear' }, ASKED],
    ['ExitPlanMode answered with 1, then words', [ASK_PLAN, '1', 'go'], { kind: 'not_clear', cause: 'dialog' }, ASKED],
    ['an Elicitation answered with Enter, then words', [{ hook: 'Elicitation' }, '\r', 'go'], { kind: 'not_clear', cause: 'dialog' }],
    ['a teammate permission ask answered with 1, then words', [{ hook: 'Notification', notification: 'worker_permission_prompt' }, '1', 'go'], { kind: 'not_clear', cause: 'dialog' }, ASKED],
  ])('reads keys after a permission dialog: %s', async (_name, steps, input, context) => {
    expect(await promptAfter(steps, context)).toEqual(input);
  });

  /* A key alone in its chunk answers a dialog; with another key it may have
     gone to the dialog in another way. */
  it.each<[string, PromptStep[], PromptInput]>([
    ['two Enters in one chunk', [{ hook: 'PermissionRequest' }, '\r\r', POST_TOOL], { kind: 'not_clear', cause: 'dialog' }],
    ['Enter and a letter in one chunk', [{ hook: 'PermissionRequest' }, '\rx', POST_TOOL], { kind: 'not_clear', cause: 'dialog' }],
    ['Esc and a letter in one chunk', [{ hook: 'PermissionRequest' }, '\x1b\x1bx', POST_TOOL], { kind: 'not_clear', cause: 'dialog' }],
    ['Esc Esc in one chunk', [{ hook: 'PermissionRequest' }, '\x1b\x1b', POST_TOOL], { kind: 'not_clear', cause: 'dialog' }],
    ['Esc, then Esc and a focus report, in one chunk', [{ hook: 'PermissionRequest' }, '\x1b\x1b[I', POST_TOOL], { kind: 'not_clear', cause: 'dialog' }],
    ['Enter joined with a focus report', [{ hook: 'PermissionRequest' }, '\r\x1b[I', POST_TOOL], { kind: 'clear' }],
    ['Esc joined with a focus report', [{ hook: 'PermissionRequest' }, '\x1b[O\x1b', POST_TOOL], { kind: 'clear' }],
  ])('reads a dialog key by whether it came alone: %s', async (_name, steps, input) => {
    expect(await promptAfter(steps)).toEqual(input);
  });

  /* A key other than a lone digit, Enter or Esc went to the dialog, or
     reached the prompt before the dialog drew. Once the dialog closes, the
     screen shows what such a key left, so a send whose screen check follows
     the read leaves the rest to that check, and one with no screen check
     still holds. A control key the log can't follow holds either way. */
  const DENIED = { hook: 'Interrupt', source: 'user', reason: 'permission_denied', via: 'terminal' } as const;
  const ASK_DRAFT_PR = { hook: 'PermissionRequest', tool: 'mcp__cowork__pr_create_draft' } as const;
  /* The writer asked, so a digit the prompt may hold alone reads as clear. */
  const GATED: Partial<PromptContext> = { askedSincePrompt: true, screenGated: true };
  const DIALOG: PromptInput = { kind: 'not_clear', cause: 'dialog' };
  const CLEAR: PromptInput = { kind: 'clear' };
  it.each<[string, PromptStep[], PromptInput, PromptInput]>([
    ['the draft PR ask answered No with Down, Down, Enter', [ASK_DRAFT_PR, DOWN, DOWN, '\r', DENIED], CLEAR, DIALOG],
    ['a Bash ask answered with Up, Enter, the list wrapping to No', [ASK_BASH, UP, '\r', DENIED], CLEAR, DIALOG],
    ['a Bash ask answered Yes, always, with Down, Enter, while the tool runs', [ASK_BASH, DOWN, '\r'], CLEAR, DIALOG],
    ['a Bash ask answered No with feedback after Tab', [ASK_BASH, DOWN, DOWN, '\t', 'use pnpm', '\r', DENIED], CLEAR, DIALOG],
    ['an AskUserQuestion answered with Down, Enter, then its PostToolUse', [ASK_QUESTIONS, DOWN, '\r', POST_TOOL], CLEAR, DIALOG],
    ['an AskUserQuestion answered with a digit and words, then its PostToolUse', [ASK_QUESTIONS, '3', 'green', '\r', POST_TOOL], CLEAR, DIALOG],
    ['an ExitPlanMode ask answered with Down, Enter, then its PostToolUse', [ASK_PLAN, DOWN, '\r', POST_TOOL], CLEAR, DIALOG],
    ['an Elicitation answered with Down, Enter, then its PostToolUse', [{ hook: 'Elicitation' }, DOWN, '\r', POST_TOOL], CLEAR, DIALOG],
    ['Esc Esc in one chunk while an AskUserQuestion is open, then its Interrupt', [ASK_QUESTIONS, '\x1b\x1b', DENIED], CLEAR, DIALOG],
    /* No Esc is alone in its chunk, so the second chunk's pairs with the
       first's as Esc Esc. */
    ['Esc Esc in one chunk twice while an AskUserQuestion is open, then its Interrupt', [ASK_QUESTIONS, '\x1b\x1b', '\x1b\x1b', DENIED], CLEAR, DIALOG],
    ['an AskUserQuestion still open after Down', [ASK_QUESTIONS, DOWN], DIALOG, DIALOG],
    ['a Bash ask still open after Down', [ASK_BASH, DOWN], DIALOG, DIALOG],
    ['Ctrl+X in a Bash ask, then Enter', [ASK_BASH, '\x18', '\r', DENIED], DIALOG, DIALOG],
    ['Ctrl+S in a Bash ask, then Enter', [ASK_BASH, '\x13', '\r', DENIED], { kind: 'not_clear', cause: 'stash' }, { kind: 'not_clear', cause: 'stash' }],
    ['Down, Enter on a Bash ask, then Down', [ASK_BASH, DOWN, '\r', DENIED, DOWN], { kind: 'not_clear', cause: 'recalled' }, { kind: 'not_clear', cause: 'recalled' }],
    ['Down, Enter on a Bash ask, then a draft', [ASK_BASH, DOWN, '\r', DENIED, 'draft'], { kind: 'draft' }, DIALOG],
    ['Ctrl+R before the ask, then Down, Enter on it', ['\x12', ASK_BASH, DOWN, '\r', DENIED], { kind: 'not_clear', cause: 'recalled' }, { kind: 'not_clear', cause: 'recalled' }],
    ['Down, Enter on a Bash ask, then a prompt its hook confirms', [ASK_BASH, DOWN, '\r', DENIED, 'go on\r', { prompt: 'go on' }], CLEAR, CLEAR],
    /* The user's Ctrl+U may have gone to the dialog, so it leaves the line,
       even over Cowork's words. */
    ['a draft, then Ctrl+U in a Bash ask and Esc', ['draft', ASK_BASH, '\x15', ESC, DENIED], { kind: 'draft' }, DIALOG],
    ["Cowork's words, then the user's Ctrl+U in a Bash ask and Esc", [
      { cowork: 'fix the intro' }, ASK_BASH, '\x15', ESC, DENIED,
    ], { kind: 'not_clear', cause: 'cowork_words' }, DIALOG],
  ])('reads the keys a dialog took once it closes: %s', async (_name, steps, gated, ungated) => {
    expect(await promptAfter(steps, GATED)).toEqual(gated);
    expect(await promptAfter(steps, ASKED)).toEqual(ungated);
  });

  /* Claude Code 2.1.348 draws a Bash call's ask over a box that holds
     text, and Cowork's Ctrl+U goes into that box under the ask
     (claudeScreens.ts's askOverTextScreen), where tray-send.ts's
     pressOutCoworkWords presses it to take Cowork's words back out. The
     log cuts the words at it, so once the user's lone Esc answered the ask,
     the prompt reads clear, screen check or not. */
  it("reads the prompt clear once the user answered a Bash ask drawn over Cowork's words that its own Ctrl+U took back", async () => {
    const steps: PromptStep[] = [
      { hook: 'SessionStart', source: 'startup' }, { hook: 'PreToolUse', tool: 'Bash' }, { cowork: ASK_OVER_TEXT_WORDS }, { wait: 500 },
      ASK_BASH, { cowork: '\x15' }, { wait: 2_000 }, ESC, DENIED, { wait: 10_000 },
    ];
    expect(await promptAfter(steps, { screenGated: true, screenIdleClear: true, sinceMarkMs: 0 })).toEqual(CLEAR);
    expect(await promptAfter(steps)).toEqual(CLEAR);
  });

  /* Cowork's words wider than a row of the box wrap onto a second row, and
     Claude Code's Ctrl+U deletes only the row the cursor is on, so Cowork
     presses twice under the ask, and the log reads its presses as `edit`.
     Once the screen read after its last press shows the box empty, the
     typing says so (coworkWordsPressedOut), and the log drops Cowork's
     words and presses, so once the user's lone Esc answered the ask, the
     prompt reads clear, screen check or not. Presses that the typing never
     saw empty the box keep the hold. */
  it("reads the prompt clear once the user answered a Bash ask drawn over Cowork's words that wrapped past one row and its own presses took back", async () => {
    const pressed: PromptStep[] = [
      { hook: 'SessionStart', source: 'startup' }, { hook: 'PreToolUse', tool: 'Bash' }, { cowork: WRAPPED_WORDS }, { wait: 500 },
      ASK_BASH, { cowork: '\x15' }, { cowork: '\x15' },
    ];
    const answered: PromptStep[] = [{ wait: 2_000 }, ESC, DENIED, { wait: 10_000 }];
    const steps = [...pressed, PRESSED_OUT, ...answered];
    expect(await promptAfter(steps, { screenGated: true, screenIdleClear: true, sinceMarkMs: 0 })).toEqual(CLEAR);
    expect(await promptAfter(steps)).toEqual(CLEAR);
    expect(await promptAfter([...pressed, ...answered], { screenGated: true, screenIdleClear: true, sinceMarkMs: 0 }))
      .toEqual({ kind: 'not_clear', cause: 'edit' });
  });

  /* The user's own Ctrl+U on words that wrap past one row of the box reads
     as it did before Cowork's presses could empty the box: as `edit` outside
     a dialog, and inside one as a key the dialog may have taken. */
  const EDIT: PromptInput = { kind: 'not_clear', cause: 'edit' };
  const COWORK_WORDS: PromptInput = { kind: 'not_clear', cause: 'cowork_words' };
  it.each<[string, PromptStep[], PromptInput, PromptInput]>([
    ["the user's Ctrl+U on their own wrapped draft", [WRAPPED_WORDS, '\x15'], EDIT, EDIT],
    ["the user's Ctrl+U on Cowork's wrapped words", [{ cowork: WRAPPED_WORDS }, '\x15'], EDIT, EDIT],
    ["the user's wrapped draft, then their Ctrl+U in a Bash ask and Esc", [WRAPPED_WORDS, ASK_BASH, '\x15', ESC, DENIED], { kind: 'draft' }, DIALOG],
    ["Cowork's wrapped words, then the user's Ctrl+U in a Bash ask and Esc", [
      { cowork: WRAPPED_WORDS }, ASK_BASH, '\x15', ESC, DENIED,
    ], COWORK_WORDS, DIALOG],
    ["Cowork's wrapped words, its own Ctrl+U in a Bash ask, then the user's and Esc", [
      { cowork: WRAPPED_WORDS }, ASK_BASH, { cowork: '\x15' }, '\x15', ESC, DENIED,
    ], EDIT, EDIT],
  ])("reads the user's Ctrl+U on wrapped words as before: %s", async (_name, steps, gated, ungated) => {
    expect(await promptAfter(steps, GATED)).toEqual(gated);
    expect(await promptAfter(steps, ASKED)).toEqual(ungated);
  });

  /* The word that Cowork's presses emptied the box drops only Cowork's own
     words and presses, and only where no key of the user's came since the
     words. A cause or a dialog key of the user's from before Cowork's words
     stays, and a key of the user's after them keeps the log as it was. */
  it.each<[string, PromptStep[], PromptInput, PromptInput]>([
    ["Up before Cowork's wrapped words", [
      UP, { cowork: WRAPPED_WORDS }, ASK_BASH, { cowork: '\x15' }, { cowork: '\x15' }, PRESSED_OUT, ESC, DENIED,
    ], { kind: 'not_clear', cause: 'recalled' }, { kind: 'not_clear', cause: 'recalled' }],
    ["Down in a Bash ask before Cowork's wrapped words, then Enter on the ask", [
      ASK_BASH, DOWN, { cowork: WRAPPED_WORDS }, { cowork: '\x15' }, { cowork: '\x15' }, PRESSED_OUT, '\r', DENIED,
    ], CLEAR, DIALOG],
    ["the user's key in the ask between Cowork's wrapped words and its presses", [
      { cowork: WRAPPED_WORDS }, ASK_BASH, 'x', { cowork: '\x15' }, { cowork: '\x15' }, PRESSED_OUT, ESC, DENIED,
    ], EDIT, EDIT],
    ["the user's Ctrl+U in the ask between Cowork's presses", [
      { cowork: WRAPPED_WORDS }, ASK_BASH, { cowork: '\x15' }, '\x15', { cowork: '\x15' }, PRESSED_OUT, ESC, DENIED,
    ], EDIT, EDIT],
    /* Claude Code 2.1.337's ask hides the box, so the user answers it
       before Cowork presses. */
    ["the user's Esc that answered the ask before Cowork's press on its words", [
      { cowork: 'fix the intro' }, ASK_BASH, ESC, DENIED, { cowork: '\x15' }, PRESSED_OUT,
    ], CLEAR, CLEAR],
    ["the user's Esc that answered the ask before Cowork's presses on its wrapped words", [
      { cowork: WRAPPED_WORDS }, ASK_BASH, ESC, DENIED, { cowork: '\x15' }, { cowork: '\x15' }, PRESSED_OUT,
    ], EDIT, EDIT],
  ])("keeps what the user's keys made once Cowork's presses emptied the box: %s", async (_name, steps, gated, ungated) => {
    expect(await promptAfter(steps, GATED)).toEqual(gated);
    expect(await promptAfter(steps, ASKED)).toEqual(ungated);
  });

  /* The words its presses took back out no longer count toward the log's
     bound of 1,048,576 characters, so a long paste the user makes after them
     still reads as their draft. What the log keeps from before Cowork's
     words still counts: the user's words that their own Ctrl+U emptied the
     line of stay in the log, so a paste that fills the bound with them
     reads as their draft, and one a character longer as overflow. */
  it("counts only the user's paste toward the log's bound once Cowork's presses took its own long words back out", async () => {
    const typed: PromptStep[] = [{ cowork: 'x'.repeat(600_000) }, { cowork: '\x15' }];
    const pasted = paste('y'.repeat(600_000));
    expect(await promptAfter([...typed, PRESSED_OUT, pasted])).toEqual({ kind: 'draft' });
    expect(await promptAfter([...typed, pasted])).toEqual({ kind: 'not_clear', cause: 'overflow' });
    const kept = 'fix the intro';
    const before: PromptStep[] = [kept, '\x15', ...typed, PRESSED_OUT];
    expect(await promptAfter([...before, paste('y'.repeat(1_048_576 - kept.length))])).toEqual({ kind: 'draft' });
    expect(await promptAfter([...before, paste('y'.repeat(1_048_576 - kept.length + 1))])).toEqual({ kind: 'not_clear', cause: 'overflow' });
  });

  /* Enter on a / command may open its picker, and Esc Esc on an empty line
     the rewind list. No hook reports either, and the picker takes the keys
     after it until one closes it. A send whose screen check follows the read
     leaves the box to that check, which reads an open picker as blocked;
     one with no screen check still holds with the picker's cause. */
  const SCREEN_GATED: Partial<PromptContext> = { screenGated: true };
  const COMMAND: PromptInput = { kind: 'not_clear', cause: 'command' };
  const MENU: PromptInput = { kind: 'not_clear', cause: 'menu' };
  it.each<[string, PromptStep[], PromptInput, PromptInput]>([
    ['/model, its picker open', ['/model\r'], CLEAR, COMMAND],
    ['/model closed with Esc', ['/model\r', ESC], CLEAR, COMMAND],
    ['/model, a pick with Down and Enter', ['/model\r', DOWN, '\r'], CLEAR, COMMAND],
    ['/model, a pick with a digit', ['/model\r', '2'], CLEAR, COMMAND],
    ["/config, whose first Esc only leaves its search, closed with a second", ['/config\r', ESC, { wait: 1_000 }, ESC], CLEAR, COMMAND],
    ['/model, Esc, then a draft the screen shows', ['/model\r', ESC, 'draft'], CLEAR, COMMAND],
    ['/model, then Ctrl+R and a query the screen shows', ['/model\r', '\x12', 'dep'], CLEAR, COMMAND],
    ['Esc Esc on an empty line, the rewind list open', [ESC, ESC], CLEAR, MENU],
    ['the rewind list closed with Esc', [ESC, ESC, ESC], CLEAR, MENU],
    ['the rewind list, Up and Enter put a message back', [ESC, ESC, UP, '\r'], CLEAR, MENU],
    ['words Ctrl+C may have left, then Esc Esc', ['draft', '\x03', ESC, ESC], CLEAR, MENU],
    ['a submit no prompt confirmed, then /model and Esc Esc', ['use pnpm\r', '/model\r', ESC, ESC], CLEAR, COMMAND],
    ['/model, then Ctrl+X, whose pending chord no screen shows', ['/model\r', '\x18'], COMMAND, COMMAND],
    ['the rewind list, then Ctrl+X', [ESC, ESC, '\x18'], MENU, MENU],
    ["/model, Esc, then Cowork's words", ['/model\r', ESC, { cowork: 'fix the intro' }], { kind: 'not_clear', cause: 'cowork_words' }, COMMAND],
    ["/model, Esc, then Cowork's words that its own Ctrl+U took back", [
      '/model\r', ESC, { cowork: 'fix the intro' }, { cowork: '\x15' },
    ], CLEAR, COMMAND],
    ['/model, Esc, then a prompt the writer reported', ['/model\r', ESC, 'go on\r', { prompt: 'go on' }], CLEAR, CLEAR],
    ['the rewind list, Esc, then a prompt the writer reported', [ESC, ESC, ESC, 'go on\r', { prompt: 'go on' }], CLEAR, CLEAR],
  ])("reads the keys a picker may have taken by the screen check: %s", async (_name, steps, gated, ungated) => {
    expect(await promptAfter(steps, SCREEN_GATED)).toEqual(gated);
    expect(await promptAfter(steps)).toEqual(ungated);
  });

  it("reads Shift+Tab after a picker in a bypassPermissions launch as menu, screen or not", async () => {
    const steps: PromptStep[] = ['/model\r', ESC, '\x1b[Z'];
    expect(await promptAfter(steps, { ...SCREEN_GATED, ...BYPASS })).toEqual(MENU);
    expect(await promptAfter(steps, BYPASS)).toEqual(MENU);
  });

  /* Ctrl+R's history search shows its match in the box and takes text,
     Backspace and Ctrl+R as its query. Claude Code 2.1.348's Ctrl+C at idle
     puts back the line from before the search, while Esc and Tab keep the
     match and Enter submits it. Until a hook shows the writer idle, Ctrl+C
     may also stop a turn, so it keeps the hold. */
  const RECALLED: PromptInput = { kind: 'not_clear', cause: 'recalled' };
  it.each<[string, PromptStep[], PromptInput]>([
    ['the search left open', ['\x12', 'dep'], RECALLED],
    ['Ctrl+C on an empty line at idle', [IDLE, '\x12', 'dep', '\x03'], CLEAR],
    ['Ctrl+C before any hook showed the turn', ['\x12', 'dep', '\x03'], RECALLED],
    ['Ctrl+C in one chunk with the query', [IDLE, '\x12dep\x03'], CLEAR],
    ['Backspace and an older match, then Ctrl+C', [IDLE, '\x12', 'dep', '\x7f', '\x12', '\x03'], CLEAR],
    ['Ctrl+C over a draft, which comes back', [IDLE, 'draft', '\x12', 'dep', '\x03'], { kind: 'draft' }],
    ['Ctrl+C, then a prompt the writer reported', [IDLE, '\x12', 'dep', '\x03', 'go on\r', { prompt: 'go on' }], CLEAR],
    ['Ctrl+C, then Ctrl+C on the empty line', [IDLE, '\x12', 'dep', '\x03', '\x03'], { kind: 'not_clear', cause: 'interrupt' }],
    ['Esc, which keeps the match', ['\x12', 'dep', ESC], RECALLED],
    ['Tab, which keeps the match', ['\x12', 'dep', '\t'], RECALLED],
    ['Enter, which submits the match', ['\x12', 'dep', '\r'], RECALLED],
    ['Up in the search', [IDLE, '\x12', 'dep', UP, '\x03'], RECALLED],
    ['Ctrl+C while the writer works', ['fix it\r', { prompt: 'fix it' }, '\x12', 'dep', '\x03'], RECALLED],
    ['a dialog opening during the search', ['\x12', 'dep', ASK_BASH, '1', POST_TOOL], RECALLED],
  ])('follows the history search: %s', async (_name, steps, input) => {
    expect(await promptAfter(steps)).toEqual(input);
  });

  /* The dialog that holds another session's message. After the user's key,
     Claude Code sends no hook and no idle notification. */
  const REMINDER: PromptStep = { hook: 'Notification', notification: 'permission_prompt' };
  const GONE: Partial<PromptContext> = { screenGated: true, screenIdleClear: true, listedIdle: true, sinceMarkMs: 0 };
  it.each<[string, PromptStep[], Partial<PromptContext>, PromptInput]>([
    ['answered with Esc', [IDLE, REMINDER, ESC, { wait: 600_000 }], GONE, CLEAR],
    ['answered with a digit', [IDLE, REMINDER, '2', { wait: 600_000 }], GONE, CLEAR],
    ['answered with Down, Enter', [IDLE, REMINDER, DOWN, '\r', { wait: 600_000 }], GONE, CLEAR],
    ['with a screen that shows no clear box', [IDLE, REMINDER, ESC], { ...GONE, screenIdleClear: false }, DIALOG],
    ['with a writer that the agent list shows busy or waiting', [IDLE, REMINDER, ESC], { ...GONE, listedIdle: false }, DIALOG],
    ['with no read of the agent list', [IDLE, REMINDER, ESC], { ...GONE, listedIdle: undefined }, DIALOG],
    ["and then an ask of the writer's own", [IDLE, REMINDER, { wait: 5_000 }, ASK_BASH], GONE, DIALOG],
    ["that reminds of the writer's own ask", [ASK_BASH, { wait: 6_000 }, REMINDER], GONE, DIALOG],
  ])('reads a dialog that only a reminder reported, %s', async (_name, steps, context, input) => {
    expect(await promptAfter(steps, context)).toEqual(input);
  });

  it('reads every user key in vim mode as vim_keys after a dialog closes, screen or not', async () => {
    const steps: PromptStep[] = [ASK_BASH, DOWN, '\r', DENIED];
    expect(await promptAfter(steps, { ...GATED, editorMode: 'vim' })).toEqual({ kind: 'not_clear', cause: 'vim_keys' });
  });

  /* Claude Code runs UserPromptSubmit for the submit before a dialog, and for
     a task notification or a /loop fire with the same payload as the user's,
     so it closes the writer's own dialog only after an Enter the user typed
     at least DIALOG_PROMPT_GRACE_SECONDS after the dialog opened. A
     teammate's permission ask from its own pane closes at the lead's
     idle_prompt notification at least that long after it opened, and a
     dialog a hook that names an agent opened closes only at that agent's
     hooks. */
  it.each<[string, PromptStep[], PromptInput]>([
    ['a UserPromptSubmit 100 ms after the dialog opened', [{ hook: 'PermissionRequest' }, { hook: 'UserPromptSubmit' }], { kind: 'not_clear', cause: 'dialog' }],
    ['a UserPromptSubmit 5 s after the dialog opened with no Enter typed, as a task notification sends', [
      { hook: 'PermissionRequest' }, { wait: 5_000 }, { hook: 'UserPromptSubmit' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ['a UserPromptSubmit after an Enter typed just under 2 s after the dialog opened', [
      { hook: 'PermissionRequest' }, { wait: 1_799 }, 'go on\r', { prompt: 'go on' }, { hook: 'UserPromptSubmit' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ['a UserPromptSubmit 5 s after the dialog opened, after an Enter typed before it', [
      'go on\r', { prompt: 'go on' }, { hook: 'PermissionRequest' }, { wait: 5_000 }, { hook: 'UserPromptSubmit' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["a subagent's UserPromptSubmit after the user's Enter", [
      { hook: 'PermissionRequest' }, { wait: 5_000 }, 'go on\r', { prompt: 'go on' }, { hook: 'UserPromptSubmit', agent: 'a1' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["the user's prompt 5 s after a reminder of an open ask", [
      { hook: 'PermissionRequest' }, { wait: 5_000 }, { hook: 'Notification', notification: 'permission_prompt' }, 'go on\r', { prompt: 'go on' },
      { hook: 'UserPromptSubmit' },
    ], { kind: 'clear' }],
    ["a teammate's permission ask, then the lead's idle notification a minute later", [
      { hook: 'Notification', notification: 'worker_permission_prompt' }, { wait: 60_000 }, { hook: 'Notification', notification: 'idle_prompt' },
    ], { kind: 'clear' }],
    ["a teammate's permission ask, then the lead's idle notification 100 ms later", [
      { hook: 'Notification', notification: 'worker_permission_prompt' }, { hook: 'Notification', notification: 'idle_prompt' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["a teammate's permission ask, then the lead's idle notification just under 2 s later", [
      { hook: 'Notification', notification: 'worker_permission_prompt' }, { wait: 1_799 }, { hook: 'Notification', notification: 'idle_prompt' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    /* No PermissionRequest reports the dialog that holds another session's
       message, and no hook follows the user's deny of it at an idle agent.
       Claude Code sends the idle notification only while the user pressed no
       key since the turn's end. */
    ['a permission reminder alone, then an idle notification a minute later', [
      IDLE, { hook: 'Notification', notification: 'permission_prompt' }, { wait: 60_000 }, { hook: 'Notification', notification: 'idle_prompt' },
    ], { kind: 'clear' }],
    ['a permission reminder alone', [
      IDLE, { hook: 'Notification', notification: 'permission_prompt' }, { wait: 60_000 },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ['a permission reminder alone, then an idle notification just under 2 s later', [
      IDLE, { hook: 'Notification', notification: 'permission_prompt' }, { wait: 1_799 }, { hook: 'Notification', notification: 'idle_prompt' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["a PermissionRequest and its reminder, then an idle notification a minute later", [
      { hook: 'PermissionRequest' }, { wait: 6_000 }, { hook: 'Notification', notification: 'permission_prompt' }, { wait: 60_000 },
      { hook: 'Notification', notification: 'idle_prompt' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["a teammate's permission ask, then a draft and the lead's idle notification", [
      { hook: 'Notification', notification: 'worker_permission_prompt' }, { wait: 60_000 }, { hook: 'Notification', notification: 'idle_prompt' }, 'draft',
    ], { kind: 'draft' }],
    ["a teammate's permission ask, then the lead's PostToolUse, Stop and Interrupt", [
      { hook: 'Notification', notification: 'worker_permission_prompt' }, POST_TOOL, STOP, INTERRUPT,
    ], { kind: 'not_clear', cause: 'dialog' }],
    ['a PermissionRequest, then an idle notification', [{ hook: 'PermissionRequest' }, { wait: 60_000 }, { hook: 'Notification', notification: 'idle_prompt' }], { kind: 'not_clear', cause: 'dialog' }],
    ["an idle notification before a teammate's permission ask", [
      { hook: 'Notification', notification: 'idle_prompt' }, { hook: 'Notification', notification: 'worker_permission_prompt' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["a teammate's ask, a PermissionRequest, then an idle notification", [
      { hook: 'Notification', notification: 'worker_permission_prompt' }, { wait: 60_000 }, { hook: 'PermissionRequest' },
      { hook: 'Notification', notification: 'idle_prompt' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    /* Claude Code 2.1.337 draws an AskUserQuestion about 2.6 s after its
       PermissionRequest, and a prompt typed before that came before it. */
    ['an AskUserQuestion, then a prompt the user typed 2.2 s later', [
      ASK_QUESTIONS, { wait: 2_100 }, 'go on\r', { prompt: 'go on' }, { hook: 'UserPromptSubmit' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ['an AskUserQuestion, a prompt typed 2.2 s later, then its PostToolUse', [
      ASK_QUESTIONS, { wait: 2_100 }, 'go on\r', { prompt: 'go on' }, { hook: 'UserPromptSubmit' }, POST_TOOL,
    ], { kind: 'clear' }],
    ['an AskUserQuestion answered, a Bash ask, then a prompt the user typed 3 s later', [
      ASK_QUESTIONS, POST_TOOL, ASK_BASH, { wait: 2_900 }, 'go on\r', { prompt: 'go on' }, { hook: 'UserPromptSubmit' },
    ], { kind: 'clear' }],
    /* The grace runs from the latest dialog that opened. */
    ['a dialog closed, another opened, then the user typed a prompt 100 ms later', [
      { hook: 'PermissionRequest' }, POST_TOOL, { wait: 5_000 }, { hook: 'PermissionRequest' }, 'go on\r', { prompt: 'go on' }, { hook: 'UserPromptSubmit' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["a teammate's ask in the writer's process, then the writer's PostToolUse", [
      { hook: 'PermissionRequest', agent: 't1' }, POST_TOOL, { hook: 'PostToolUseFailure' }, STOP,
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["a teammate's ask in the writer's process, then its own PostToolUse", [{ hook: 'PermissionRequest', agent: 't1' }, { hook: 'PostToolUse', agent: 't1' }], { kind: 'clear' }],
    ["a subagent's ask, then its SubagentStop", [{ hook: 'PermissionRequest', agent: 'a1' }, { hook: 'SubagentStop', agent: 'a1' }], { kind: 'clear' }],
    ["a subagent's ask and the writer's, then the writer's PostToolUse", [
      { hook: 'PermissionRequest', agent: 'a1' }, { hook: 'PermissionRequest' }, POST_TOOL,
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["the writer's ask, then the user's Esc and its Interrupt", [
      { hook: 'PermissionRequest' }, ESC, { hook: 'Interrupt', source: 'user', reason: 'permission_denied', via: 'terminal' },
    ], { kind: 'clear' }],
    /* A tool's report names its call by its tool and input, as the
       PermissionRequest that asked for it does. */
    ["the writer's ask, then its own call's PostToolUse", [{ hook: 'PermissionRequest', call: 'c1' }, { hook: 'PostToolUse', call: 'c1' }], { kind: 'clear' }],
    ["the writer's ask, then its own call's PostToolUseFailure", [
      { hook: 'PermissionRequest', call: 'c1' }, { hook: 'PostToolUseFailure', call: 'c1' },
    ], { kind: 'clear' }],
    ["the writer's ask, then a sibling tool's PostToolUse", [{ hook: 'PermissionRequest', call: 'c1' }, { hook: 'PostToolUse', call: 'c2' }], { kind: 'not_clear', cause: 'dialog' }],
    ["the writer's ask, then a sibling tool's PostToolUseFailure", [
      { hook: 'PermissionRequest', call: 'c1' }, { hook: 'PostToolUseFailure', call: 'c2' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["the writer's ask, then a PostToolUse that names no call", [{ hook: 'PermissionRequest', call: 'c1' }, POST_TOOL], { kind: 'not_clear', cause: 'dialog' }],
    ["the writer's two parallel asks, then the first one's PostToolUse", [
      { hook: 'PermissionRequest', call: 'c1' }, { hook: 'PermissionRequest', call: 'c2' }, { hook: 'PostToolUse', call: 'c1' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["the writer's two parallel asks, then each one's report", [
      { hook: 'PermissionRequest', call: 'c1' }, { hook: 'PermissionRequest', call: 'c2' }, { hook: 'PostToolUse', call: 'c2' },
      { hook: 'PostToolUseFailure', call: 'c1' },
    ], { kind: 'clear' }],
    ["the writer's two parallel asks, then its Stop", [
      { hook: 'PermissionRequest', call: 'c1' }, { hook: 'PermissionRequest', call: 'c2' }, STOP,
    ], { kind: 'clear' }],
    ["a teammate's ask in the writer's process, then the writer's PostToolUse of the same call", [
      { hook: 'PermissionRequest', agent: 't1', call: 'c1' }, { hook: 'PostToolUse', call: 'c1' },
    ], { kind: 'not_clear', cause: 'dialog' }],
    ["an Elicitation, which names no call, then the writer's PostToolUse", [{ hook: 'Elicitation' }, { hook: 'PostToolUse', call: 'c2' }], { kind: 'clear' }],
    ["a teammate's ask in the writer's process and the writer's, then SessionEnd", [
      { hook: 'PermissionRequest', agent: 't1' }, { hook: 'Notification', notification: 'worker_permission_prompt' }, { hook: 'PermissionRequest' },
      { hook: 'SessionEnd' },
    ], { kind: 'clear' }],
  ])('reads which hook closes a dialog: %s', async (_name, steps, input) => {
    expect(await promptAfter(steps)).toEqual(input);
  });

  it('reads Up TRAY_DRAIN_MARGIN_SECONDS after the drain as after it', async () => {
    /* The Enter comes STEP_MS after NOW and Up STEP_MS after it. */
    const steps: PromptStep[] = ['use pnpm\r', UP];
    const drainedAt = (ms: number): Partial<PromptContext> => ({
      recentPrompts: [{
        at: new Date(NOW.getTime() + STEP_MS + HOOK_MS), digest: promptDigest('use pnpm'), queued: true, drainedAt: new Date(NOW.getTime() + ms),
      }],
    });
    expect(await promptAfter(steps, drainedAt(2 * STEP_MS - 2_000))).toEqual({ kind: 'not_clear', cause: 'recalled' });
    expect(await promptAfter(steps, drainedAt(2 * STEP_MS - 1_999))).toEqual({ kind: 'not_clear', cause: 'taken_back' });
  });

  it('pairs each recent prompt with one Enter, in order', async () => {
    const steps: PromptStep[] = ['/model\r', 'go on\r', 'go on\r', { prompt: 'go on' }, STOP, 'draft', '\x1b', '\x1b'];
    expect(await promptAfter(steps)).toEqual({ kind: 'not_clear', cause: 'taken_back' });
    expect(await promptAfter([...steps.slice(0, 4), { prompt: 'go on' }, ...steps.slice(4)])).toEqual({ kind: 'clear' });
  });

  it('reads the latest confirmed Enter as the clean point', async () => {
    expect(await promptAfter(['/model\r', 'go on\r', { prompt: 'go on' }, UP, 'more\r'])).toEqual({ kind: 'not_clear', cause: 'recalled' });
    expect(await promptAfter(['/model\r', 'go on\r', { prompt: 'go on' }, UP, 'more\r', { prompt: 'more' }])).toEqual({ kind: 'clear' });
  });

  it('reads the log past its bound as not clear until a confirmed submit', async () => {
    expect(await promptAfter(['\x0c'.repeat(5_000)])).toEqual({ kind: 'not_clear', cause: 'overflow' });
    expect(await promptAfter(['\x0c'.repeat(5_000), 'go on\r'])).toEqual({ kind: 'not_clear', cause: 'overflow' });
    expect(await promptAfter(['\x0c'.repeat(5_000), 'go on\r', { prompt: 'go on' }])).toEqual({ kind: 'clear' });
    expect(await promptAfter([paste('x'.repeat(1_100_000))])).toEqual({ kind: 'not_clear', cause: 'overflow' });
    expect(await promptAfter(['draft', '\x0c'.repeat(4_000)])).toEqual({ kind: 'draft' });
  });

  it("reads a writer factory-m0 froze as not clear until a confirmed submit, and keeps its take-back watches", async () => {
    let now = NOW;
    const { counter, typeChunks } = harness(undefined, () => now);
    const onKey = vi.fn<(key: TakeBackKey) => void>();
    counter.watchTakeBack('s1', onKey);
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    await counter.input('s1', '\r', { typedByCowork: true });
    const mark = counter.inputMark();
    await typeChunks('s1', 'x');
    counter.pause('s1');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual({ kind: 'not_clear', cause: 'paused' });
    expect(counter.keysSince('s1', mark)).toBe(true);
    await typeChunks('s1', UP);
    expect(kindsOf(onKey)).toEqual(['other', 'up']);
    now = new Date(NOW.getTime() + 1_000);
    await typeChunks('s1', '\x15\x15go on\r');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual({ kind: 'not_clear', cause: 'paused' });
    const confirmed = { ...PROMPT_CONTEXT, recentPrompts: [{ at: new Date(NOW.getTime() + 1_040), digest: promptDigest('go on'), queued: false, drainedAt: null }] };
    expect(counter.promptInput('s1', confirmed)).toEqual({ kind: 'clear' });
  });

  it("reads a thawed writer's pause as clear once the send's screen shows the box clear while the writer is idle, and nothing else", async () => {
    const { counter, typeChunks } = harness();
    const thawed = { ...PROMPT_CONTEXT, screenIdleClear: true };
    counter.pause('s1');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual({ kind: 'not_clear', cause: 'paused' });
    expect(counter.promptInput('s1', thawed)).toEqual({ kind: 'clear' });
    /* Keys after the pause still count on that screen, except a recalled
       key old enough to show there (below). */
    await typeChunks('s1', 'draft');
    expect(counter.promptInput('s1', thawed)).toEqual({ kind: 'draft' });
    await typeChunks('s1', '\x15');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual({ kind: 'not_clear', cause: 'paused' });
    /* A second freeze holds again until a screen read clears it. */
    counter.pause('s1');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual({ kind: 'not_clear', cause: 'paused' });
  });

  /* The folder trust dialog comes before Claude Code's SessionStart, and no
     hook reports it: Down moves its selection, and Enter answers it. */
  it.each(['startup', 'fork'])("reads the keys that answered the trust dialog as gone once the launch started (%s) and the screen shows the box clear while the writer is idle", async (source) => {
    const { counter, typeChunks } = harness();
    const idleClear = { ...PROMPT_CONTEXT, screenIdleClear: true };
    await typeChunks('s1', DOWN);
    await typeChunks('s1', '\r');
    expect(counter.promptInput('s1', idleClear)).toEqual({ kind: 'not_clear', cause: 'recalled' });
    counter.claudeHook('s1', hookSeen('SessionStart', null, { source }));
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual({ kind: 'not_clear', cause: 'recalled' });
    expect(counter.promptInput('s1', idleClear)).toEqual({ kind: 'clear' });
    /* Keys after the start still count on that screen, except a recalled
       key old enough to show there (below), and an Up of any age. */
    await typeChunks('s1', 'draft');
    expect(counter.promptInput('s1', idleClear)).toEqual({ kind: 'draft' });
    await typeChunks('s1', '\x15' + UP);
    expect(counter.promptInput('s1', idleClear)).toEqual({ kind: 'not_clear', cause: 'recalled' });
  });

  it.each([
    ['a /clear', { source: 'clear' }],
    ['a /compact', { source: 'compact' }],
    ["an agent's", { source: 'startup', agentId: 'agent-1' }],
  ])('keeps the keys before %s SessionStart standing when the screen reads the box clear', async (_name, more) => {
    const { counter, typeChunks } = harness();
    await typeChunks('s1', UP);
    counter.claudeHook('s1', hookSeen('SessionStart', null, more));
    expect(counter.promptInput('s1', { ...PROMPT_CONTEXT, screenIdleClear: true })).toEqual({ kind: 'not_clear', cause: 'recalled' });
  });

  it('keeps the keys that reached the pty before the pause standing when the screen reads the box clear', async () => {
    const { counter, typeChunks } = harness();
    await typeChunks('s1', 'draft');
    counter.pause('s1');
    expect(counter.promptInput('s1', { ...PROMPT_CONTEXT, screenIdleClear: true })).toEqual({ kind: 'draft' });
  });

  it('forgets the session at forget', async () => {
    const { counter, typeChunks } = harness();
    await typeChunks('s1', 'draft');
    counter.claudeHook('s1', hookSeen('PermissionRequest'));
    counter.forget('s1');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual({ kind: 'clear' });
  });

  it("keeps counting the user's lines while the prompt is not clear", async () => {
    const { calls, counter, typeChunks } = harness();
    expect(await typeChunks('s1', '/model\r', 'go on\r')).toEqual([RECORDED]);
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual({ kind: 'not_clear', cause: 'command' });
    expect(calls).toHaveLength(1);
  });

  it("never posts for Cowork's words, which only the prompt check reads", async () => {
    const { calls, counter, typeChunks } = harness();
    expect(await typeChunks('s1', 'draft', '\x03', '\r')).toEqual([]);
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    expect(await typeChunks('s1', '\r')).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('counts the draft a stop Ctrl+C left in the prompt when the user sends it', async () => {
    const { calls, counter, typeChunks } = harness();
    await typeChunks('s1', 'try the other branch');
    await counter.input('s1', '\x03', { typedByCowork: true, asKey: true });
    expect(await typeChunks('s1', '\r')).toEqual([RECORDED]);
    expect(calls).toHaveLength(1);
  });

  it("marks only Cowork's latest Enter as one the pty never took", async () => {
    const { counter, typeChunks } = harness();
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    await counter.input('s1', '\r', { typedByCowork: true });
    await typeChunks('s1', 'also');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual({ kind: 'draft' });
    counter.coworkEnterRefused('s1');
    await typeChunks('s1', '\x7f\x7f\x7f\x7f');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual({ kind: 'not_clear', cause: 'cowork_words' });
    counter.coworkEnterRefused('s2');
    expect(counter.promptInput('s2', PROMPT_CONTEXT)).toEqual({ kind: 'clear' });
  });

  it("reads only the session's own hooks", async () => {
    const { counter } = harness();
    counter.claudeHook('s1', hookSeen('PermissionRequest'));
    expect(counter.promptInput('s2', PROMPT_CONTEXT)).toEqual({ kind: 'clear' });
    counter.claudeHook('s2', hookSeen('PostToolUse'));
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual({ kind: 'not_clear', cause: 'dialog' });
  });
});

/* A Down, as CSI or SS3, a Ctrl+N or a Ctrl+_ draws what it recalled in
   the box, so a send's screen read that shows the box clear while the
   writer is idle, KEY_ECHO_MS or more after the key, shows it left nothing
   there. Ctrl+R opens a history search, which reads under its own rule. */
describe("a recalled key old enough to show on a send's screen read", () => {
  const CTRL_O = '\x0f';
  const CTRL_S = '\x13';
  const RECALLED: PromptInput = { kind: 'not_clear', cause: 'recalled' };
  const CLEAR: PromptInput = { kind: 'clear' };

  /* A counter whose monotonic clock starts at 0 and moves only as the test
     moves it, while its wall clock stands still. */
  function timed() {
    let at = 0;
    const { counter, typeChunks } = harness(undefined, () => NOW, () => at);
    return { counter, typeChunks, wait: (ms: number) => { at += ms; }, moveTo: (ms: number) => { at = ms; } };
  }

  /* A send's read on a screen that shows the box clear while the writer is
     idle, whose input mark came `sinceMarkMs` before it. */
  function idleClear(sinceMarkMs: number | null): PromptContext {
    return { ...PROMPT_CONTEXT, screenIdleClear: true, screenGated: true, sinceMarkMs };
  }

  it.each([
    ['Down', DOWN], ['Down as SS3', '\x1bOB'], ['Ctrl+N', '\x0e'], ['Ctrl+_', '\x1f'],
  ])('reads %s that came exactly 5 s before the mark as gone, and holds it 4.9 s before', async (_name, key) => {
    const aged = timed();
    await aged.typeChunks('s1', key);
    /* The mark came 1.5 s before the read, 5 s after the key. */
    aged.wait(6_500);
    expect(aged.counter.promptInput('s1', idleClear(1_500))).toEqual(CLEAR);
    const fresh = timed();
    await fresh.typeChunks('s1', key);
    fresh.wait(6_400);
    expect(fresh.counter.promptInput('s1', idleClear(1_500))).toEqual(RECALLED);
  });

  it.each([['Up', UP], ['Ctrl+P', '\x10']])('holds %s of any age, which may take a queued prompt back', async (_name, key) => {
    const { counter, typeChunks, wait } = timed();
    await typeChunks('s1', key);
    wait(60_000);
    expect(counter.promptInput('s1', idleClear(0))).toEqual(RECALLED);
  });

  /* Ctrl+R's history search is no key the rule covers: a search left open,
     one Esc closed on its match, and one Ctrl+C closed before any hook
     showed the turn each hold past KEY_ECHO_MS, where an old Down reads
     gone. */
  it.each<[string, string[]]>([
    ['left open', ['\x12', 'dep']], ['closed with Esc', ['\x12', 'dep', ESC]], ['closed with Ctrl+C', ['\x12', 'dep', '\x03']],
  ])('holds an old Ctrl+R search %s on a screen read that shows the box clear while the writer is idle', async (_name, keys) => {
    const { counter, typeChunks, wait } = timed();
    for (const key of keys) await typeChunks('s1', key);
    /* The mark came 1.5 s before the read, KEY_ECHO_MS after the last key. */
    wait(KEY_ECHO_MS + 1_500);
    expect(counter.promptInput('s1', idleClear(1_500))).toEqual(RECALLED);
    wait(60_000);
    expect(counter.promptInput('s1', idleClear(0))).toEqual(RECALLED);
  });

  it.each<[string, (t: ReturnType<typeof timed>) => Promise<void>, PromptInput]>([
    ['a second old Down', async (t) => { await t.typeChunks('s1', DOWN); }, CLEAR],
    ['a later Ctrl+S', async (t) => { await t.typeChunks('s1', CTRL_S); }, { kind: 'not_clear', cause: 'stash' }],
    ['a later Ctrl+O, an edit the counter cannot follow', async (t) => { await t.typeChunks('s1', CTRL_O); }, { kind: 'not_clear', cause: 'edit' }],
    ['a later Tab', async (t) => { await t.typeChunks('s1', '\t'); }, { kind: 'not_clear', cause: 'menu' }],
    ['a fresh Up', async (t) => { t.wait(9_000); await t.typeChunks('s1', UP); }, RECALLED],
    ['a fresh Down', async (t) => { t.wait(9_000); await t.typeChunks('s1', DOWN); }, RECALLED],
  ])('reads an old Down on its own, so %s after it still reads as itself', async (_name, after, expected) => {
    const t = timed();
    await t.typeChunks('s1', DOWN);
    t.wait(100);
    await after(t);
    /* The mark comes 10 s after the first Down, under 1 s after a fresh key. */
    t.moveTo(10_000);
    expect(t.counter.promptInput('s1', idleClear(0))).toEqual(expected);
  });

  it("holds an old Down when the send's screen read doesn't show the box clear while the writer is idle", async () => {
    const { counter, typeChunks, wait } = timed();
    await typeChunks('s1', DOWN);
    wait(60_000);
    expect(counter.promptInput('s1', { ...idleClear(0), screenIdleClear: false })).toEqual(RECALLED);
  });

  it.each([
    ['no mark', null], ['a mark from the future', -10_000], ['a mark of no time', NaN],
  ])('holds an old Down for a send with %s', async (_name, sinceMarkMs) => {
    const { counter, typeChunks, wait } = timed();
    await typeChunks('s1', DOWN);
    wait(60_000);
    expect(counter.promptInput('s1', idleClear(sinceMarkMs))).toEqual(RECALLED);
  });

  it('holds an old Down that a counter with no monotonic clock timed by nothing, whatever the wall clock read', async () => {
    let now = NOW;
    const { counter, typeChunks } = harness(undefined, () => now);
    await typeChunks('s1', DOWN);
    now = new Date(NOW.getTime() + 60_000);
    expect(counter.promptInput('s1', idleClear(0))).toEqual(RECALLED);
  });

  it.each<[string, (t: ReturnType<typeof timed>) => Promise<void>]>([
    ['came before it opened', async (t) => {
      await t.typeChunks('s1', DOWN);
      t.counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
    }],
    ['went to it', async (t) => {
      t.counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
      await t.typeChunks('s1', DOWN);
    }],
  ])('holds an old Down that %s while a dialog a hook opened is still open', async (_name, play) => {
    const t = timed();
    await play(t);
    t.wait(60_000);
    expect(t.counter.promptInput('s1', idleClear(0))).toEqual({ kind: 'not_clear', cause: 'dialog' });
    /* Once a hook closes the dialog, the Down holds nothing. */
    t.counter.claudeHook('s1', hookSeen('Stop'));
    expect(t.counter.promptInput('s1', idleClear(0))).toEqual(CLEAR);
  });

  /* Claude Code's folder trust dialog, answered with Down then Enter,
     comes before its SessionStart, which the counter never sees under the
     cold hook command. */
  it("reads the trust dialog's Down and Enter as gone with no launch start, once the Down is old enough", async () => {
    const { counter, typeChunks, wait } = timed();
    await typeChunks('s1', DOWN);
    wait(300);
    await typeChunks('s1', '\r');
    wait(4_000);
    expect(counter.promptInput('s1', idleClear(0))).toEqual(RECALLED);
    wait(1_000);
    expect(counter.promptInput('s1', idleClear(0))).toEqual(CLEAR);
    expect(counter.promptInput('s1', { ...idleClear(0), screenIdleClear: false })).toEqual(RECALLED);
  });

  it('reads a Down after the launch started as gone once it is old enough', async () => {
    const { counter, typeChunks, wait } = timed();
    counter.claudeHook('s1', hookSeen('SessionStart', null, { source: 'startup' }));
    await typeChunks('s1', DOWN);
    wait(5_000);
    expect(counter.promptInput('s1', idleClear(0))).toEqual(CLEAR);
  });
});

/* The user's Send now on an input_not_clear hold (SendContext.screenOverKeys):
   a send's screen read that shows the box clear while the writer is idle
   answers for the log's cause, once no key came in the tab within
   KEY_ECHO_MS before the send's input mark. A paste, a dialog, a `/` line
   and vim mode's keys still hold. */
describe("Send now's screen answer for the key log's hold", () => {
  const CLEAR: PromptInput = { kind: 'clear' };

  /* A counter whose monotonic clock starts at 0 and moves only as the test
     moves it, while its wall clock stands still. */
  function timed() {
    let at = 0;
    const { counter, typeChunks } = harness(undefined, () => NOW, () => at);
    return { counter, typeChunks, wait: (ms: number) => { at += ms; } };
  }

  /* Send now's read on a screen that shows the box clear while the writer
     is idle, whose input mark came `sinceMarkMs` before it. */
  function sendNow(sinceMarkMs: number | null, more: Partial<PromptContext> = {}): PromptContext {
    return { ...PROMPT_CONTEXT, screenIdleClear: true, screenGated: true, sinceMarkMs, screenOverKeys: true, ...more };
  }

  it.each<[string, string, PromptInput]>([
    ['an Up', UP, { kind: 'not_clear', cause: 'recalled' }],
    ['a Ctrl+P', '\x10', { kind: 'not_clear', cause: 'recalled' }],
    ['a Ctrl+S', '\x13', { kind: 'not_clear', cause: 'stash' }],
    ['a Ctrl+O', '\x0f', { kind: 'not_clear', cause: 'edit' }],
    ['a Tab', '\t', { kind: 'not_clear', cause: 'menu' }],
  ])('reads the prompt clear over %s 6 s before the mark, which holds every other send', async (_name, key, held) => {
    const { counter, typeChunks, wait } = timed();
    await typeChunks('s1', key);
    wait(6_000);
    expect(counter.promptInput('s1', sendNow(0))).toEqual(CLEAR);
    expect(counter.promptInput('s1', sendNow(0, { screenOverKeys: false }))).toEqual(held);
    expect(counter.promptInput('s1', { ...sendNow(0), screenOverKeys: undefined })).toEqual(held);
  });

  it('reads the prompt clear once the last key came exactly KEY_ECHO_MS before the mark, and holds it a moment less', async () => {
    const { counter, typeChunks, wait } = timed();
    await typeChunks('s1', UP);
    /* The mark came 1.5 s before the read. */
    wait(KEY_ECHO_MS + 1_400);
    expect(counter.promptInput('s1', sendNow(1_500))).toEqual({ kind: 'not_clear', cause: 'recalled' });
    wait(100);
    expect(counter.promptInput('s1', sendNow(1_500))).toEqual(CLEAR);
  });

  /* The log reads only its first cause, so a key after it is timed on its
     own. */
  it.each([
    ['a letter', 'x'], ['a Down', DOWN], ['an Enter', '\r'],
  ])('holds an old Up while %s came 1 s before the mark', async (_name, key) => {
    const { counter, typeChunks, wait } = timed();
    await typeChunks('s1', UP);
    wait(9_000);
    await typeChunks('s1', key);
    wait(1_000);
    expect(counter.promptInput('s1', sendNow(0))).toEqual({ kind: 'not_clear', cause: 'recalled' });
    wait(KEY_ECHO_MS - 1_000);
    expect(counter.promptInput('s1', sendNow(0))).toEqual(CLEAR);
  });

  it('holds while a stop key Cowork pressed for the user came within KEY_ECHO_MS before the mark', async () => {
    const { counter, wait } = timed();
    await counter.input('s1', '\x1b', { typedByCowork: true, asKey: true });
    wait(1_000);
    expect(counter.promptInput('s1', sendNow(0))).toEqual({ kind: 'not_clear', cause: 'esc' });
    wait(KEY_ECHO_MS);
    expect(counter.promptInput('s1', sendNow(0))).toEqual(CLEAR);
  });

  it.each<[string, (t: ReturnType<typeof timed>) => Promise<void>, Partial<PromptContext>, PromptInput]>([
    ['a paste that hasn’t ended', async (t) => { await t.typeChunks('s1', '\x1b[200~use the staging'); }, {},
      { kind: 'not_clear', cause: 'paste_open' }],
    ['a dialog a hook opened', async (t) => { t.counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'Bash' })); }, {},
      { kind: 'not_clear', cause: 'dialog' }],
    ['a `/` line', async (t) => { await t.typeChunks('s1', '/compact'); }, {}, { kind: 'not_clear', cause: 'command' }],
    ['vim mode’s keys', async (t) => { await t.typeChunks('s1', 'i'); }, VIM, { kind: 'not_clear', cause: 'vim_keys' }],
  ])('holds %s, whatever the screen shows', async (_name, play, more, held) => {
    const t = timed();
    await play(t);
    t.wait(60_000);
    expect(t.counter.promptInput('s1', sendNow(0, more))).toEqual(held);
  });

  /* A vim box reads clear only in insert mode, so a screen that shows it
     clear shows Cowork's stop key left insert mode on. A vim key of the
     user's holds wherever it came, before the stop key or after it. */
  describe('in vim mode, after a stop key Cowork pressed', () => {
    const pressed = (t: ReturnType<typeof timed>) => t.counter.input('s1', '\x1b', { typedByCowork: true, asKey: true });
    const HELD: PromptInput = { kind: 'not_clear', cause: 'vim_keys' };

    it.each<Partial<PromptContext>>([VIM, { editorMode: 'unknown' }])('reads the prompt clear once the key had time to show (%o)', async (mode) => {
      const t = timed();
      await pressed(t);
      t.wait(1_000);
      expect(t.counter.promptInput('s1', sendNow(0, mode))).toEqual({ kind: 'not_clear', cause: 'esc' });
      t.wait(KEY_ECHO_MS);
      expect(t.counter.promptInput('s1', sendNow(0, mode))).toEqual(CLEAR);
    });

    it('holds as one of vim’s keys while the screen does not show the box clear', async () => {
      const t = timed();
      await pressed(t);
      t.wait(60_000);
      expect(t.counter.promptInput('s1', sendNow(0, { ...VIM, screenIdleClear: false }))).toEqual(HELD);
    });

    it('holds as Cowork’s own key for a send the user did not press Send now for', async () => {
      const t = timed();
      await pressed(t);
      t.wait(60_000);
      expect(t.counter.promptInput('s1', sendNow(0, { ...VIM, screenOverKeys: false }))).toEqual({ kind: 'not_clear', cause: 'esc' });
    });

    it.each<[string, (t: ReturnType<typeof timed>) => Promise<unknown>]>([
      ['before it', async (t) => { await t.typeChunks('s1', 'i'); await pressed(t); }],
      ['after it', async (t) => { await pressed(t); await t.typeChunks('s1', 'i'); }],
      ['the user’s own Esc after it', async (t) => { await pressed(t); t.wait(5_000); await t.typeChunks('s1', ESC); }],
    ])('holds a vim key of the user’s that came %s', async (_name, play) => {
      const t = timed();
      await play(t);
      t.wait(60_000);
      expect(t.counter.promptInput('s1', sendNow(0, VIM))).toEqual(HELD);
    });
  });

  it('holds a draft the log follows, which Send anyway types after', async () => {
    const { counter, typeChunks, wait } = timed();
    await typeChunks('s1', 'my draft');
    wait(60_000);
    expect(counter.promptInput('s1', sendNow(0))).toEqual({ kind: 'draft' });
  });

  /* Cowork's own words, which no Enter sent, hold the log with no key of
     the user's. */
  it("holds when the send's screen read doesn't show the box clear while the writer is idle, though no key ever came", async () => {
    const { counter, wait } = timed();
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    wait(60_000);
    expect(counter.promptInput('s1', sendNow(0, { screenIdleClear: false }))).toEqual({ kind: 'not_clear', cause: 'cowork_words' });
    expect(counter.promptInput('s1', sendNow(0))).toEqual(CLEAR);
  });

  it.each([
    ['no mark', null], ['a mark from the future', -10_000], ['a mark of no time', NaN],
  ])('holds for a send with %s, though no key ever came', async (_name, sinceMarkMs) => {
    const { counter, wait } = timed();
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    wait(60_000);
    expect(counter.promptInput('s1', sendNow(sinceMarkMs))).toEqual({ kind: 'not_clear', cause: 'cowork_words' });
  });

  it('holds an old Up in a counter with no monotonic clock', async () => {
    let now = NOW;
    const { counter, typeChunks } = harness(undefined, () => now);
    await typeChunks('s1', UP);
    now = new Date(NOW.getTime() + 60_000);
    expect(counter.promptInput('s1', sendNow(0))).toEqual({ kind: 'not_clear', cause: 'recalled' });
  });

  type Timed = ReturnType<typeof timed>;
  type Step = (t: Timed) => Promise<void>;
  /* A cause the screen answers for: its name, the step that gives it, and
     the hold it gives. */
  type Forgiven = readonly [string, Step, PromptInput];
  const TAB: Forgiven = ['a Tab', async (t) => { await t.typeChunks('s1', '\t'); }, { kind: 'not_clear', cause: 'menu' }];
  const CTRL_O: Forgiven = ['a Ctrl+O', async (t) => { await t.typeChunks('s1', '\x0f'); }, { kind: 'not_clear', cause: 'edit' }];
  const AN_UP: Forgiven = ['an Up', async (t) => { await t.typeChunks('s1', UP); }, { kind: 'not_clear', cause: 'recalled' }];
  const CTRL_S: Forgiven = ['a Ctrl+S', async (t) => { await t.typeChunks('s1', '\x13'); }, { kind: 'not_clear', cause: 'stash' }];
  const REFUSED_ENTER: Forgiven = ["Cowork's Enter the pty refused", async (t) => {
    await t.counter.input('s1', 'fix the intro', { typedByCowork: true });
    await t.counter.input('s1', '\r', { typedByCowork: true });
    t.counter.coworkEnterRefused('s1');
  }, { kind: 'not_clear', cause: 'cowork_words' }];
  /* A held cause after a forgiven one: both names, both steps, the
     forgiven cause's hold, the held cause's answer, and the context. */
  type HeldAfter = [string, string, Step, PromptInput, Step, PromptInput, Partial<PromptContext>];
  function heldAfter([name, first, forgiven]: Forgiven, thenName: string, then: Step, answer: PromptInput, more: Partial<PromptContext> = {}): HeldAfter {
    return [name, thenName, first, forgiven, then, answer, more];
  }
  const COMMAND: PromptInput = { kind: 'not_clear', cause: 'command' };
  const DIALOG: PromptInput = { kind: 'not_clear', cause: 'dialog' };

  /* A cause the screen can't answer for names the hold wherever it came
     since the last clean point, in place of the forgiven cause before it,
     so every reader of the answer sees it: the typing's log line, the
     queue's item, and the window, which keeps Send now off for it. */
  it.each<HeldAfter>([
    ...[TAB, CTRL_O, AN_UP, CTRL_S, REFUSED_ENTER].map((forgiven) => heldAfter(forgiven, 'a `/` line', async (t) => {
      await t.typeChunks('s1', '/compact');
    }, COMMAND)),
    heldAfter(TAB, 'a `!` line', async (t) => { await t.typeChunks('s1', '!ls'); }, COMMAND),
    heldAfter(AN_UP, 'a pasted `/` line', async (t) => { await t.typeChunks('s1', paste('/model')); }, COMMAND),
    heldAfter(TAB, 'a paste that hasn’t ended', async (t) => { await t.typeChunks('s1', '\x1b[200~use the staging'); },
      { kind: 'not_clear', cause: 'paste_open' }),
    heldAfter(CTRL_O, 'a dialog a hook opened', async (t) => {
      t.counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
    }, DIALOG),
    heldAfter(CTRL_S, 'a dialog that took a Ctrl+X and closed', async (t) => {
      t.counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
      await t.typeChunks('s1', '\x18');
      t.counter.claudeHook('s1', hookSeen('Stop'));
    }, DIALOG),
    heldAfter(REFUSED_ENTER, 'vim mode’s keys', async (t) => { await t.typeChunks('s1', 'i'); }, { kind: 'not_clear', cause: 'vim_keys' }, VIM),
  ])('holds %s followed by %s, which names the hold', async (_name, _then, first, forgiven, then, answer, more) => {
    const t = timed();
    await first(t);
    t.wait(60_000);
    expect(t.counter.promptInput('s1', sendNow(0, more))).toEqual(CLEAR);
    expect(t.counter.promptInput('s1', { ...sendNow(0, more), screenOverKeys: false })).toEqual(forgiven);
    await then(t);
    t.wait(60_000);
    expect(t.counter.promptInput('s1', sendNow(0, more))).toEqual(answer);
    expect(t.counter.promptInput('s1', { ...sendNow(0, more), screenOverKeys: false })).toEqual(answer);
  });

  /* Ctrl+U may empty a `/` line, but the counter stopped following the
     line at the Tab, so the `/` names the hold. The same keys with words in
     place of the `/` line read clear for Send now. */
  it.each<[string, string, PromptInput, PromptInput]>([
    ['a `/` line', '/compact', COMMAND, COMMAND],
    ['words', 'abc', { kind: 'not_clear', cause: 'menu' }, CLEAR],
  ])('reads a Tab, then %s, then Ctrl+U', async (_name, line, held, answer) => {
    const t = timed();
    await t.typeChunks('s1', '\t', line, '\x15');
    t.wait(60_000);
    expect(t.counter.promptInput('s1', { ...sendNow(0), screenOverKeys: false })).toEqual(held);
    expect(t.counter.promptInput('s1', sendNow(0))).toEqual(answer);
  });

  /* The dropped keys may have left anything in the box, so Send now never
     types over an overflowed log; a confirmed submit is its next clean
     point. */
  it('holds an overflowed log until a confirmed submit, whatever the screen shows', async () => {
    const t = timed();
    const confirmed = { recentPrompts: [{ at: NOW, digest: promptDigest('go on'), queued: false, drainedAt: null }] };
    await t.typeChunks('s1', '\t', '\x0c'.repeat(5_000));
    t.wait(60_000);
    expect(t.counter.promptInput('s1', sendNow(0))).toEqual({ kind: 'not_clear', cause: 'overflow' });
    await t.typeChunks('s1', '\t');
    t.wait(60_000);
    expect(t.counter.promptInput('s1', sendNow(0))).toEqual({ kind: 'not_clear', cause: 'overflow' });
    await t.typeChunks('s1', 'go on', '\r', '\t');
    t.wait(60_000);
    expect(t.counter.promptInput('s1', sendNow(0, confirmed))).toEqual(CLEAR);
    expect(t.counter.promptInput('s1', { ...sendNow(0, confirmed), screenOverKeys: false })).toEqual({ kind: 'not_clear', cause: 'menu' });
  });

  /* The queue reads the age to keep Send now off while the typing's own
     read would hold (keyAgeMs). */
  it("answers the age of the last thing in the tab that Send now's screen answer waits after", async () => {
    const t = timed();
    expect(t.counter.keyAgeMs('s1')).toBe(Infinity);
    await t.typeChunks('s1', 'x');
    t.wait(1_000);
    expect(t.counter.keyAgeMs('s1')).toBe(1_000);
    expect(t.counter.keyAgeMs('s2')).toBe(Infinity);
    await t.counter.input('s1', 'fix the intro', { typedByCowork: true });
    t.wait(200);
    expect(t.counter.keyAgeMs('s1')).toBe(200);
    await t.counter.input('s1', ESC, { typedByCowork: true, asKey: true });
    t.wait(300);
    expect(t.counter.keyAgeMs('s1')).toBe(300);
    t.counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
    t.wait(400);
    expect(t.counter.keyAgeMs('s1')).toBe(400);
    t.counter.forget('s1');
    expect(t.counter.keyAgeMs('s1')).toBe(Infinity);
  });

  it('answers 0 for the age in a counter with no monotonic clock, whose screen answer never reads a prompt clear', async () => {
    const { counter, typeChunks } = harness();
    expect(counter.keyAgeMs('s1')).toBe(0);
    await typeChunks('s1', 'x');
    expect(counter.keyAgeMs('s1')).toBe(0);
  });

  /* A confirmed submit is a clean point, so a `/` line before it holds
     nothing after it. */
  it('reads the prompt clear over a Tab after a confirmed submit that followed a `/` line', async () => {
    const t = timed();
    const confirmed = { recentPrompts: [{ at: NOW, digest: promptDigest('go on'), queued: false, drainedAt: null }] };
    await t.typeChunks('s1', '\t', '/compact', '\x15', 'go on', '\r');
    t.wait(60_000);
    expect(t.counter.promptInput('s1', sendNow(0, confirmed))).toEqual(CLEAR);
    await t.typeChunks('s1', '\t');
    t.wait(60_000);
    expect(t.counter.promptInput('s1', sendNow(0, confirmed))).toEqual(CLEAR);
    expect(t.counter.promptInput('s1', { ...sendNow(0, confirmed), screenOverKeys: false })).toEqual({ kind: 'not_clear', cause: 'menu' });
  });

  /* Cowork's own words and Enter, and a hook that opens or closes a
     dialog, change the box as a key does, so Send now waits KEY_ECHO_MS
     after each. */
  it.each<[string, ((t: Timed) => void) | null, (t: Timed) => Promise<void>]>([
    ["Cowork's words", null, async (t) => { await t.counter.input('s1', 'fix the intro', { typedByCowork: true }); }],
    ["Cowork's Enter", null, async (t) => { await t.counter.input('s1', '\r', { typedByCowork: true }); }],
    ['a hook that opened a dialog a later hook closed as a key would', null, async (t) => {
      t.counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
      t.counter.claudeHook('s1', hookSeen('Stop'));
    }],
    ['a hook that closed a dialog no key closes', (t) => { t.counter.claudeHook('s1', hookSeen('Elicitation')); }, async (t) => {
      t.counter.claudeHook('s1', hookSeen('Stop'));
    }],
  ])('holds while %s came within KEY_ECHO_MS before the mark', async (_name, before, late) => {
    const t = timed();
    await t.typeChunks('s1', UP);
    before?.(t);
    t.wait(60_000);
    await late(t);
    t.wait(1_000);
    expect(t.counter.promptInput('s1', sendNow(0))).toEqual({ kind: 'not_clear', cause: 'recalled' });
    t.wait(KEY_ECHO_MS - 1_000);
    expect(t.counter.promptInput('s1', sendNow(0))).toEqual(CLEAR);
  });
});

/* The kinds of the keys a take-back watch got, in order. */
function kindsOf(onKey: MockInstance<(key: TakeBackKey) => void>): TakeBackKey['kind'][] {
  return onKey.mock.calls.map(([key]) => key.kind);
}

describe("the user's take-back keys", () => {
  /* A counter whose clock the test sets, with a watch on s1 that Cowork's
     Enter opened. */
  async function armed() {
    let now = NOW;
    const { counter, typeChunks } = harness(undefined, () => now);
    const onKey = vi.fn<(key: TakeBackKey) => void>();
    const unwatch = counter.watchTakeBack('s1', onKey);
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    await counter.input('s1', '\r', { typedByCowork: true });
    return { counter, typeChunks, onKey, unwatch, setNow: (at: Date) => { now = at; } };
  }

  /* TerminalView passes on the arrow keys xterm makes of a wheel over a
     program in the alternate buffer, several in one chunk. */
  it.each<[string, string]>([
    ['Up', `${UP}${UP}${UP}`],
    ['Up in application mode', '\x1bOA\x1bOA'],
  ])("calls the watch with up for each %s a wheel's chunk holds after Cowork's Enter", async (_name, chunk) => {
    const { typeChunks, onKey } = await armed();
    await typeChunks('s1', chunk);
    expect(kindsOf(onKey)).toEqual(chunk.startsWith(UP) ? ['up', 'up', 'up'] : ['up', 'up']);
  });

  /* Up and Ctrl+P take back what Claude Code still queues, so either counts
     whatever the turn, and the sidecar judges it against the queue's drain. */
  it.each<[string, string]>([
    ['Up', UP],
    ['Ctrl+P', '\x10'],
  ])("calls the watch with up, and the key's time, at each %s after Cowork's Enter", async (_name, chunk) => {
    const { typeChunks, onKey, setNow } = await armed();
    const at = new Date('2026-12-03T15:04:09.000Z');
    setNow(at);
    await typeChunks('s1', chunk);
    expect(onKey).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ at, kind: 'up' }));
    await typeChunks('s1', UP, '\x10');
    expect(kindsOf(onKey)).toEqual(['up', 'up', 'up']);
  });

  /* Claude Code 2.1.337 puts the prompt of a turn that has shown nothing yet
     back in an empty input when Esc or Ctrl+C stops it, and submits what its
     queue holds rather than taking it back. */
  it.each<[string, string | { readonly stopKey: string }, TakeBackKey['kind'][]]>([
    ['Esc', ESC, ['stop']],
    ['Esc Esc in one chunk', '\x1b\x1b', ['stop', 'stop']],
    ['Ctrl+C', '\x03', ['stop']],
    ["Cowork's stop Esc", { stopKey: ESC }, ['stop']],
    ["Cowork's stop Ctrl+C", { stopKey: '\x03' }, ['stop']],
  ])('calls the watch with stop at %s on an empty line that stops a turn Cowork\'s prompt started and that showed nothing yet', async (_name, key, kinds) => {
    const { counter, typeChunks, onKey } = await armed();
    counter.claudeHook('s1', hookSeen('UserPromptSubmit'));
    if (typeof key === 'string') await typeChunks('s1', key);
    else await counter.input('s1', key.stopKey, { typedByCowork: true, asKey: true });
    expect(kindsOf(onKey)).toEqual(kinds);
  });

  /* The hooks can't tell a turn that showed a reply from one that showed
     nothing, so the watch gets the screen right before the key, which the
     sender reads (tray-send.ts's takeBackEvidence). */
  it.each<[string, PromptStep[]]>([
    ['after a tool step of the turn', [{ hook: 'UserPromptSubmit' }, POST_TOOL, ESC]],
    ["after a subagent's prompt", [{ hook: 'UserPromptSubmit' }, POST_TOOL, { hook: 'UserPromptSubmit', agent: 'a1' }, ESC]],
  ])('calls the watch at Esc %s with the screen at the key', async (_name, steps) => {
    const { counter, onKey } = await armed();
    const shown = transcriptScreen(TOOL_ROWS.shows);
    for (const step of steps) {
      if (typeof step === 'string') await counter.input('s1', step, { typedByCowork: false, keyScreen: Promise.resolve(shown) });
      else if ('hook' in step) counter.claudeHook('s1', hookSeen(step.hook, null, { agentId: step.agent ?? null }));
    }
    expect(onKey).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'stop' }));
    await expect(onKey.mock.calls[0][0].screen).resolves.toBe(shown);
  });

  it.each<[string, PromptStep[]]>([
    ['after a permission dialog of the turn that a digit answered', [{ hook: 'UserPromptSubmit' }, ASK_BASH, '1', ESC]],
    ["while Cowork's prompt waits in the queue under the user's turn", [{ hook: 'UserPromptSubmit' }, { hook: 'UserPromptSubmit' }, ESC]],
    ['once the turn ended', [{ hook: 'UserPromptSubmit' }, STOP, ESC]],
    ['once an Interrupt ended the turn', [{ hook: 'UserPromptSubmit' }, { hook: 'Interrupt' }, ESC]],
    ['on words', [{ hook: 'UserPromptSubmit' }, 'draft', ESC]],
    ['Ctrl+C on words', [{ hook: 'UserPromptSubmit' }, 'draft', '\x03']],
  ])('calls the watch with other, never stop, at Esc %s', async (_name, steps) => {
    const { counter, typeChunks, onKey } = await armed();
    for (const step of steps) {
      if (typeof step === 'string') await typeChunks('s1', step);
      else if ('hook' in step) counter.claudeHook('s1', hookSeen(step.hook, null, { agentId: step.agent ?? null }));
    }
    expect(kindsOf(onKey)).toEqual(steps.filter((step) => typeof step === 'string').map(() => 'other'));
  });

  /* D13: Claude Code 2.1.337 put the prompt back at an Esc 50 to 300 ms
     after Enter in 8 live runs of 8, before or after its prompt's hook. */
  it.each<[string, string | { readonly stopKey: string }]>([
    ['Esc', ESC],
    ['Ctrl+C', '\x03'],
    ["Cowork's stop Esc", { stopKey: ESC }],
  ])("calls the watch, with the key's time, at %s after Cowork's Enter at idle and before the prompt's hook", async (_name, key) => {
    let now = NOW;
    const { counter, typeChunks } = harness(undefined, () => now);
    counter.claudeHook('s1', hookSeen('Stop'));
    const onKey = vi.fn();
    counter.watchTakeBack('s1', onKey);
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    await counter.input('s1', '\r', { typedByCowork: true });
    now = new Date(NOW.getTime() + 60);
    if (typeof key === 'string') await typeChunks('s1', key);
    else await counter.input('s1', key.stopKey, { typedByCowork: true, asKey: true });
    expect(onKey).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ at: now, kind: 'stop' }));
  });

  it.each<[string, number, PromptStep[]]>([
    ['5 s after the Enter', 5_000, []],
    ['once a turn end came', 0, [{ hook: 'Stop' }]],
  ])("calls the watch with other at Esc after Cowork's Enter at idle %s", async (_name, waitMs, steps) => {
    let now = NOW;
    const { counter, typeChunks } = harness(undefined, () => now);
    counter.claudeHook('s1', hookSeen('Stop'));
    const onKey = vi.fn<(key: TakeBackKey) => void>();
    counter.watchTakeBack('s1', onKey);
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    await counter.input('s1', '\r', { typedByCowork: true });
    for (const step of steps) if (typeof step !== 'string' && 'hook' in step) counter.claudeHook('s1', hookSeen(step.hook));
    now = new Date(NOW.getTime() + waitMs);
    await typeChunks('s1', ESC);
    expect(kindsOf(onKey)).toEqual(['other']);
  });

  /* Claude Code queued the prompt under the turn that runs, which only the
     screen's queued row shows before the prompt's own hook comes. */
  it("calls the watch at Esc after Cowork's Enter under the turn that runs, with the screen that shows the prompt queued", async () => {
    const { counter, typeChunks } = harness();
    counter.claudeHook('s1', hookSeen('UserPromptSubmit'));
    counter.claudeHook('s1', hookSeen('PostToolUse'));
    const onKey = vi.fn();
    counter.watchTakeBack('s1', onKey);
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    await counter.input('s1', '\r', { typedByCowork: true });
    const shown = transcriptScreen(['❯ go on', '', '⏺ Bash(ls)', '  ⎿  README.md', '', '❯ fix the intro', '  ⎿  Queued · ctrl+x ctrl+s to send now']);
    await counter.input('s1', ESC, { typedByCowork: false, keyScreen: Promise.resolve(shown) });
    expect(onKey).toHaveBeenCalledOnce();
    await expect(onKey.mock.calls[0][0].screen).resolves.toBe(shown);
    await typeChunks('s1', ESC);
    /* The first Esc ran the queue as a turn of its own, which the second may
       stop before it shows anything. */
    expect(onKey.mock.calls.map(([key]) => key.kind)).toEqual(['stop', 'stop']);
  });

  it("calls the watch at a drained prompt's stop: the queue drains into a turn of its own at the turn end", async () => {
    const { counter, typeChunks, onKey } = await armed();
    counter.claudeHook('s1', hookSeen('UserPromptSubmit'));
    counter.claudeHook('s1', hookSeen('UserPromptSubmit'));
    counter.claudeHook('s1', hookSeen('Stop'));
    await typeChunks('s1', ESC);
    expect(onKey).toHaveBeenCalledOnce();
  });

  it.each<[string, string]>([
    ['a letter', 'x'],
    ['Enter', '\r'],
    ['Down', DOWN],
    ['Left', LEFT],
    ['Alt+B', '\x1bb'],
    ['Shift+Tab', '\x1b[Z'],
    ['Ctrl+T', '\x14'],
    ['Tab', '\t'],
    ['a paste', paste('page text')],
  ])('calls the watch with other at %s', async (_name, chunk) => {
    const { counter, typeChunks, onKey } = await armed();
    counter.claudeHook('s1', hookSeen('UserPromptSubmit'));
    await typeChunks('s1', chunk);
    expect(kindsOf(onKey)).toEqual(['other']);
    await expect(onKey.mock.calls[0][0].screen).resolves.toBeNull();
  });

  /* A terminal's own reports hold no key, so they never move the box. */
  it.each<[string, string]>([
    ['a focus report', '\x1b[I'],
    ['a cursor position report', '\x1b[12;40R'],
  ])('never calls the watch at %s', async (_name, chunk) => {
    const { counter, typeChunks, onKey } = await armed();
    counter.claudeHook('s1', hookSeen('UserPromptSubmit'));
    await typeChunks('s1', chunk);
    expect(onKey).not.toHaveBeenCalled();
  });

  it("never calls the watch at Cowork's own data", async () => {
    const { counter, onKey } = await armed();
    counter.claudeHook('s1', hookSeen('UserPromptSubmit'));
    await counter.input('s1', paste('page'), { typedByCowork: true });
    await counter.input('s1', '\x1b', { typedByCowork: true });
    await counter.input('s1', '\x10', { typedByCowork: true });
    expect(onKey).not.toHaveBeenCalled();
  });

  it("waits for Cowork's Enter, so the user's Up or Enter before it never counts", async () => {
    const { counter, typeChunks } = harness();
    const onKey = vi.fn();
    counter.watchTakeBack('s1', onKey);
    await typeChunks('s1', UP, 'go on\r', UP);
    await counter.input('s1', 'fix', { typedByCowork: true });
    await typeChunks('s1', UP);
    expect(onKey).not.toHaveBeenCalled();
    await counter.input('s1', '\r', { typedByCowork: true });
    await typeChunks('s1', UP);
    expect(onKey).toHaveBeenCalledOnce();
  });

  /* The sender reads the box after each key, so a key that puts the
     message back after an earlier key's reads ended still shows. */
  it('calls the watch at every key from Cowork\'s Enter on, whatever Enters came since', async () => {
    const { counter, typeChunks, onKey } = await armed();
    await typeChunks('s1', UP, UP, '\r', 'go on\r', '\x10');
    expect(kindsOf(onKey)).toEqual(['up', 'up', 'other', 'other', 'up']);
    await counter.input('s1', 'more', { typedByCowork: true });
    await counter.input('s1', '\r', { typedByCowork: true });
    await typeChunks('s1', UP);
    expect(kindsOf(onKey)).toEqual(['up', 'up', 'other', 'other', 'up', 'up']);
  });

  it('reads the keys a chunk holds in their order, and a chunk with keys of no take-back kind once as other', async () => {
    const { typeChunks, onKey } = await armed();
    await typeChunks('s1', `x\r${UP}`, `${UP}x\r${UP}`, 'xy\r');
    expect(kindsOf(onKey)).toEqual(['up', 'up', 'up', 'other']);
  });

  /* A stop key past the prompt's hook wait on a turn no hook started may
     still have put the message back, which the sender's box reads find. */
  it("calls the watch with other at Cowork's stop key that stops nothing it can follow", async () => {
    let now = NOW;
    const { counter } = harness(undefined, () => now);
    const onKey = vi.fn<(key: TakeBackKey) => void>();
    counter.watchTakeBack('s1', onKey);
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    await counter.input('s1', '\r', { typedByCowork: true });
    now = new Date(NOW.getTime() + 5_000);
    await counter.input('s1', ESC, { typedByCowork: true, asKey: true });
    expect(kindsOf(onKey)).toEqual(['other']);
  });

  it("calls each armed watch of the session, and reads only the session's own keys", async () => {
    const { counter, typeChunks, onKey } = await armed();
    const second = vi.fn();
    counter.watchTakeBack('s1', second);
    const other = vi.fn();
    counter.watchTakeBack('s2', other);
    await counter.input('s2', '\r', { typedByCowork: true });
    await counter.input('s1', 'more', { typedByCowork: true });
    await counter.input('s1', '\r', { typedByCowork: true });
    await typeChunks('s1', UP);
    expect(onKey).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
  });

  /* A tab's sender keeps at most RESTORE_WATCHES_MAX take-back watches, one
     per send it follows, so each of them hears the tab's keys. */
  it(`keeps the ${RESTORE_WATCHES_MAX} newest watches of a session, as many as a tab's sends can follow`, async () => {
    const { counter, typeChunks } = harness();
    const watches = Array.from({ length: RESTORE_WATCHES_MAX + 1 }, () => vi.fn());
    for (const onKey of watches) counter.watchTakeBack('s1', onKey);
    await counter.input('s1', '\r', { typedByCowork: true });
    await typeChunks('s1', UP);
    expect(watches[0]).not.toHaveBeenCalled();
    for (const onKey of watches.slice(1)) expect(onKey).toHaveBeenCalledOnce();
  });

  it('calls no watch the sender dropped, the session forgot, or the session ended', async () => {
    const { counter, typeChunks, onKey, unwatch } = await armed();
    unwatch();
    await typeChunks('s1', UP);
    expect(onKey).not.toHaveBeenCalled();
    const kept = vi.fn();
    counter.watchTakeBack('s1', kept);
    await counter.input('s1', '\r', { typedByCowork: true });
    counter.forget('s1');
    await typeChunks('s1', UP);
    expect(kept).not.toHaveBeenCalled();
    const ended = vi.fn();
    counter.watchTakeBack('s1', ended);
    await counter.input('s1', '\r', { typedByCowork: true });
    counter.claudeHook('s1', hookSeen('SessionEnd'));
    await typeChunks('s1', UP);
    expect(ended).not.toHaveBeenCalled();
  });
});

describe("the window's held Enter", () => {
  it("is held from the attest's start until the user's Enter reaches the pty, or 1.7 s", async () => {
    let now = NOW.getTime();
    const { counter, typeChunks } = harness(undefined, () => new Date(now));
    expect(counter.submitHeld('s1')).toBe(false);
    counter.submitAttesting('s1');
    expect(counter.submitHeld('s1')).toBe(true);
    expect(counter.submitHeld('s2')).toBe(false);
    await typeChunks('s1', 'more words', UP);
    expect(counter.submitHeld('s1')).toBe(true);
    await typeChunks('s1', '\r');
    expect(counter.submitHeld('s1')).toBe(false);
    counter.submitAttesting('s1');
    now += 1_699;
    expect(counter.submitHeld('s1')).toBe(true);
    now += 1;
    expect(counter.submitHeld('s1')).toBe(false);
    counter.submitAttesting('s1');
    counter.forget('s1');
    expect(counter.submitHeld('s1')).toBe(false);
  });

  it("isn't released by Cowork's own Enter", async () => {
    const { counter } = harness();
    counter.submitAttesting('s1');
    await counter.input('s1', 'fix\r', { typedByCowork: true });
    await counter.input('s1', '\r', { typedByCowork: true, asKey: true });
    expect(counter.submitHeld('s1')).toBe(true);
  });
});

describe('a chunk that may take a message back', () => {
  it.each<[string, string, boolean]>([
    ['Up', UP, true],
    ['Up in application mode', '\x1bOA', true],
    ["a wheel's Ups", `${UP}${UP}${UP}`, true],
    ["a wheel's Ups in application mode", '\x1bOA\x1bOA', true],
    ['a wheel report with mouse reporting on', '\x1b[<64;10;5M', false],
    ['Ctrl+P', '\x10', true],
    ['Ctrl+C', '\x03', true],
    ['a lone Esc', ESC, true],
    ['Esc Esc', '\x1b\x1b', true],
    ['words then Esc', 'abc\x1b', true],
    ['Down', DOWN, false],
    ['Left', LEFT, false],
    ['Alt+B', '\x1bb', false],
    ['a focus report', '\x1b[I', false],
    ['a paste', paste('page text'), false],
    ['a letter', 'x', false],
  ])('%s: %s', (_name, chunk, takes) => {
    expect(mayTakeBack(chunk)).toBe(takes);
  });
});

describe('keys since a mark', () => {
  it.each<[string, string]>([
    ['a letter', 'a'],
    ['Enter', '\r'],
    ['the Esc key', '\x1b'],
    ['Esc Esc in one chunk', '\x1b\x1b'],
    ['an arrow', '\x1b[A'],
    ['an SS3 arrow', '\x1bOA'],
    ['Alt+B', '\x1bb'],
    ['Ctrl+C', '\x03'],
    ['Tab', '\t'],
    ['a paste', '\x1b[200~text\x1b[201~'],
    ['Shift+Tab', '\x1b[Z'],
    ['Ctrl+T', '\x14'],
    ['a function key', '\x1b[15~'],
  ])('counts %s', async (_name, chunk) => {
    const { counter, typeChunks } = harness();
    await typeChunks('s1', 'earlier');
    const mark = counter.inputMark();
    expect(counter.keysSince('s1', mark)).toBe(false);
    await typeChunks('s1', chunk);
    expect(counter.keysSince('s1', mark)).toBe(true);
    expect(counter.keysSince('s2', mark)).toBe(false);
  });

  it.each<[string, string]>([
    ['focus in', '\x1b[I'],
    ['focus out', '\x1b[O'],
    ['a cursor position report', '\x1b[12;40R'],
    ['primary device attributes', '\x1b[?62;22c'],
    ['secondary device attributes', '\x1b[>0;276;0c'],
    ['a mode report', '\x1b[?2004;1$y'],
    ['a window size report', '\x1b[8;50;120t'],
    ['an SGR mouse report', '\x1b[<0;10;5M'],
    ['an OSC color reply', '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\'],
    ['an OSC reply ended by BEL', '\x1b]10;rgb:ffff/ffff/ffff\x07'],
    ['a DCS reply', '\x1bP1$r0m\x1b\\'],
  ])('leaves out %s', async (_name, chunk) => {
    const { counter, typeChunks } = harness();
    const mark = counter.inputMark();
    await typeChunks('s1', chunk);
    expect(counter.keysSince('s1', mark)).toBe(false);
  });

  it('counts a stop key Cowork pressed for the user', async () => {
    const { calls, counter } = harness();
    const mark = counter.inputMark();
    expect(await counter.input('s1', '\x03', { typedByCowork: true, asKey: true })).toEqual([]);
    expect(counter.keysSince('s1', mark)).toBe(true);
    expect(counter.keysSince('s2', mark)).toBe(false);
    expect(calls).toHaveLength(0);
  });

  /* A send whose typing a key stopped tells Cowork's Stop from the user's
     key by it (tray-send.ts). */
  it("says Cowork's stop key went in since a mark, and never for the user's keys or Cowork's other writes", async () => {
    const { counter, typeChunks } = harness();
    const mark = counter.inputMark();
    await typeChunks('s1', ESC, '\x03');
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    await counter.input('s1', '\x15', { typedByCowork: true });
    expect(counter.stopKeysSince('s1', mark)).toBe(false);
    await counter.input('s1', ESC, { typedByCowork: true, asKey: true });
    expect(counter.stopKeysSince('s1', mark)).toBe(true);
    expect(counter.stopKeysSince('s2', mark)).toBe(false);
    expect(counter.stopKeysSince('s1', counter.inputMark())).toBe(false);
    counter.forget('s1');
    expect(counter.stopKeysSince('s1', mark)).toBe(false);
  });

  /* A send whose typing a dialog stopped tells the dialog from the user's
     key by it (tray-send.ts). */
  it("says the user pressed a key since a mark, and never for a dialog's open or close or Cowork's own keys", async () => {
    const { counter, typeChunks } = harness();
    const mark = counter.inputMark();
    counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'AskUserQuestion' }));
    counter.claudeHook('s1', hookSeen('PostToolUse'));
    await counter.input('s1', 'fix the intro', { typedByCowork: true });
    await counter.input('s1', ESC, { typedByCowork: true, asKey: true });
    await typeChunks('s1', '\x1b[I');
    expect(counter.keysSince('s1', mark)).toBe(true);
    expect(counter.userKeysSince('s1', mark)).toBe(false);
    await typeChunks('s1', 'a');
    expect(counter.userKeysSince('s1', mark)).toBe(true);
    expect(counter.userKeysSince('s2', mark)).toBe(false);
    expect(counter.userKeysSince('s1', counter.inputMark())).toBe(false);
    counter.forget('s1');
    expect(counter.userKeysSince('s1', mark)).toBe(false);
  });

  it.each<[string, string, string | null]>([
    ['a PermissionRequest hook', 'PermissionRequest', null],
    ['an Elicitation hook', 'Elicitation', null],
    ['a permission notification', 'Notification', 'permission_prompt'],
    ['an elicitation notification', 'Notification', 'elicitation_dialog'],
    ['an elicitation URL notification', 'Notification', 'elicitation_url_dialog'],
    ["a teammate's permission notification", 'Notification', 'worker_permission_prompt'],
  ])('counts a dialog %s opened', (_name, event, notificationType) => {
    const { counter } = harness();
    const mark = counter.inputMark();
    counter.claudeHook('s1', hookSeen(event, notificationType));
    expect(counter.keysSince('s1', mark)).toBe(true);
    expect(counter.keysSince('s2', mark)).toBe(false);
  });

  it.each<[string, string, string | null]>([
    ['a notification of another type', 'Notification', 'idle_prompt'],
    ['a notification with no type', 'Notification', null],
    ['a prompt hook', 'UserPromptSubmit', null],
  ])('leaves out %s', (_name, event, notificationType) => {
    const { counter } = harness();
    counter.claudeHook('s1', hookSeen('PermissionRequest'));
    const mark = counter.inputMark();
    counter.claudeHook('s1', hookSeen(event, notificationType));
    expect(counter.keysSince('s1', mark)).toBe(false);
  });

  /* A send queue trusts a hold until a key comes, so the close of a dialog
     that held the prompt until its hook reads the prompt again. */
  it.each<[string, string | null]>([
    ['an AskUserQuestion', 'AskUserQuestion'],
    ['an ExitPlanMode ask', 'ExitPlanMode'],
    ['a PermissionRequest whose tool the hook didn\'t name', null],
  ])('counts the hook that closes %s', (_name, toolName) => {
    const { counter } = harness();
    counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName }));
    const mark = counter.inputMark();
    counter.claudeHook('s1', hookSeen('PostToolUse'));
    expect(counter.keysSince('s1', mark)).toBe(true);
    expect(counter.keysSince('s2', mark)).toBe(false);
  });

  /* Its answering key closed it, and a typing that started after that key
     goes on through the tool's run. */
  it("leaves out the hook that closes a tool's ask a key answers", () => {
    const { counter } = harness();
    counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
    const mark = counter.inputMark();
    counter.claudeHook('s1', hookSeen('PostToolUse'));
    expect(counter.keysSince('s1', mark)).toBe(false);
  });

  it('counts the close only once the last open dialog closes', () => {
    const { counter } = harness();
    counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'AskUserQuestion', toolCall: 'c1' }));
    counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'AskUserQuestion', toolCall: 'c2' }));
    const mark = counter.inputMark();
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolCall: 'c1' }));
    expect(counter.keysSince('s1', mark)).toBe(false);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolCall: 'c2' }));
    expect(counter.keysSince('s1', mark)).toBe(true);
  });

  it("never counts Cowork's own chunks", async () => {
    const { counter } = harness();
    const mark = counter.inputMark();
    for (const chunk of ['fix it', '\x1b[200~page\x1b[201~', '\x1b', '\r']) {
      await counter.input('s1', chunk, { typedByCowork: true });
    }
    expect(counter.keysSince('s1', mark)).toBe(false);
    expect(counter.inputMark()).toBe(mark);
  });

  it("keeps a key after the mark when Cowork's Enter starts the line afresh", async () => {
    const { counter, typeChunks } = harness();
    const mark = counter.inputMark();
    await typeChunks('s1', 'x');
    await counter.input('s1', '\r', { typedByCowork: true });
    expect(counter.keysSince('s1', mark)).toBe(true);
  });

  it('reads a key before the mark as no key since', async () => {
    const { counter, typeChunks } = harness();
    await typeChunks('s1', 'x');
    const mark = counter.inputMark();
    await counter.input('s1', '\r', { typedByCowork: true });
    await typeChunks('s1', '\x1b[I');
    expect(counter.keysSince('s1', mark)).toBe(false);
  });
});

describe('privacy', () => {
  it('sends only the time, under the single key at, never the typed or pasted text', async () => {
    const { calls, typeChunks } = harness();
    const results = await typeChunks(
      's1',
      `please ${MARKER} the parser\r`,
      `\x1b[200~${MARKER} in a paste\x1b[201~`,
      '\r',
    );
    expect(results).toEqual([RECORDED, RECORDED]);
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.url).not.toContain(MARKER);
      expect(JSON.stringify(call.headers)).not.toContain(MARKER);
      expect(call.body).not.toContain(MARKER);
      expect(Object.keys(JSON.parse(call.body))).toEqual(['at']);
      expect(JSON.parse(call.body)).toEqual({ at: '2026-12-03T15:04:05.678Z' });
    }
  });
});

describe('transport', () => {
  it('posts JSON with the headers from deps', async () => {
    const { calls, typeChunks } = harness();
    await typeChunks('s1', 'go\r');
    expect(calls[0]).toEqual({
      url: 'http://127.0.0.1:26866/api/v1/factory/sessions/s1/redirects',
      method: 'POST',
      headers: { authorization: 'Bearer token', 'x-cowork-window-proof': 'proof', 'content-type': 'application/json' },
      body: '{"at":"2026-12-03T15:04:05.678Z"}',
    });
  });

  it('encodes the session id in the path', async () => {
    const { calls, typeChunks } = harness();
    await typeChunks('team/s 1', 'go\r');
    expect(calls[0].url).toBe('http://127.0.0.1:26866/api/v1/factory/sessions/team%2Fs%201/redirects');
  });

  it('answers not_recorded when the server drops the redirect', async () => {
    const { typeChunks } = harness(() => jsonResponse(200, { recorded: false }));
    expect(await typeChunks('s1', 'go\r')).toEqual([{ kind: 'not_recorded' }]);
  });

  it('answers failed for a rejected fetch, without throwing', async () => {
    const { typeChunks } = harness(() => { throw new TypeError('fetch failed'); });
    await expect(typeChunks('s1', 'go\r')).resolves.toEqual([{ kind: 'failed', status: 0, reason: 'server_unreachable' }]);
  });

  it('answers server_error for a 500, without throwing', async () => {
    const { typeChunks } = harness(() => jsonResponse(500, { detail: 'boom' }));
    await expect(typeChunks('s1', 'go\r')).resolves.toEqual([{ kind: 'failed', status: 500, reason: 'server_error' }]);
  });

  it('answers refused for a 403, without throwing', async () => {
    const { typeChunks } = harness(() => jsonResponse(403, { detail: 'window_proof_required' }));
    await expect(typeChunks('s1', 'go\r')).resolves.toEqual([{ kind: 'failed', status: 403, reason: 'refused' }]);
  });

  it('answers failed for an answer it cannot read', async () => {
    const { typeChunks } = harness(() => new Response('not json', { status: 200 }));
    await expect(typeChunks('s1', 'go\r')).resolves.toEqual([{ kind: 'failed', status: 200, reason: 'unexpected_answer' }]);
  });

  it('skips the post when no launch has published credentials', async () => {
    const calls: string[] = [];
    const counter = createRedirectCounter({
      fetch: async (input) => { calls.push(String(input)); return jsonResponse(200, { recorded: true }); },
      origin: () => 'http://127.0.0.1:26866',
      headers: () => ({}),
      now: () => NOW,
      timeoutMs: 1_000,
    });
    expect(await counter.input('s1', 'go\r', { typedByCowork: false }))
      .toEqual([{ kind: 'failed', status: 0, reason: 'no_credentials' }]);
    expect(calls).toEqual([]);
  });

  it('gives up on a post that outlasts the timeout', async () => {
    const counter = createRedirectCounter({
      /* Answers only when the post's signal aborts, as a hung sidecar does. */
      fetch: (_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      }),
      origin: () => 'http://127.0.0.1:26866',
      headers: () => ({ Authorization: 'Bearer token' }),
      now: () => NOW,
      timeoutMs: 20,
    });
    expect(await counter.input('s1', 'go\r', { typedByCowork: false }))
      .toEqual([{ kind: 'failed', status: 0, reason: 'server_unreachable' }]);
  });
});

describe('diagnostics', () => {
  let warn: MockInstance<typeof console.warn>;

  afterEach(() => {
    warn.mockRestore();
  });

  /* The JSON records diagnostic() wrote, one per failed post. */
  function records(): Record<string, unknown>[] {
    return warn.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
  }

  it.each<[string, () => Response, string, number | undefined]>([
    ['a 403', () => jsonResponse(403, { detail: 'window_proof_required' }), 'factory_redirect_refused', 403],
    ['a 500', () => jsonResponse(500, { detail: 'boom' }), 'factory_redirect_server_error', 500],
    ['an unreadable answer', () => new Response('not json', { status: 200 }), 'factory_redirect_answer_unreadable', undefined],
    ['a rejected fetch', () => { throw new TypeError('fetch failed'); }, 'factory_redirect_server_unreachable', undefined],
  ])('writes one record for %s, with no typed text', async (_name, answer, event, status) => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { typeChunks } = harness(answer);
    await typeChunks('s1', `please ${MARKER} the parser\r`);
    expect(records()).toHaveLength(1);
    expect(records()[0]).toMatchObject({ logger: 'main.factory.redirects', log_level: 'WARNING', event });
    expect(records()[0].status_code).toBe(status);
    expect(JSON.stringify(records())).not.toContain(MARKER);
  });

  it('writes one record for a post skipped without credentials', async () => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const counter = createRedirectCounter({
      fetch: async () => jsonResponse(200, { recorded: true }),
      origin: () => 'http://127.0.0.1:26866',
      headers: () => ({}),
      now: () => NOW,
      timeoutMs: 1_000,
    });
    await counter.input('s1', `${MARKER}\r`, { typedByCowork: false });
    expect(records().map((record) => record.event)).toEqual(['factory_redirect_not_sent_without_credentials']);
    expect(JSON.stringify(records())).not.toContain(MARKER);
  });
});

describe('countTerminalInput and forgetTerminalInput', () => {
  afterEach(() => {
    clearServerCredentials();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("posts to the server's origin with the launch's bearer token and window proof", async () => {
    publishServerCredentials({ authToken: 'launch-token', windowProof: 'launch-proof' });
    const fetchStub = vi.fn<typeof fetch>(async () => jsonResponse(200, { recorded: true }));
    vi.stubGlobal('fetch', fetchStub);
    expect(await countTerminalInput('module-1', 'check the logs\r', { typedByCowork: false })).toEqual([RECORDED]);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    const [url, init] = fetchStub.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:26866/api/v1/factory/sessions/module-1/redirects');
    expect(Object.fromEntries(new Headers(init?.headers).entries())).toEqual({
      authorization: 'Bearer launch-token',
      'x-cowork-window-proof': 'launch-proof',
      'content-type': 'application/json',
    });
  });

  it("drops a session's line on forgetTerminalInput", async () => {
    const fetchStub = vi.fn<typeof fetch>(async () => jsonResponse(200, { recorded: true }));
    vi.stubGlobal('fetch', fetchStub);
    expect(await countTerminalInput('module-2', 'some text', { typedByCowork: false })).toEqual([]);
    forgetTerminalInput('module-2');
    expect(await countTerminalInput('module-2', '\r', { typedByCowork: false })).toEqual([]);
    expect(fetchStub).not.toHaveBeenCalled();
  });

  it('answers failed when fetch throws at once, without throwing', async () => {
    publishServerCredentials({ authToken: 'launch-token', windowProof: 'launch-proof' });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    /* tests/setup-env.ts makes fetch throw synchronously unless a test stubs it. */
    await expect(countTerminalInput('module-3', 'go\r', { typedByCowork: false }))
      .resolves.toEqual([{ kind: 'failed', status: 0, reason: 'server_unreachable' }]);
  });
});

/*
 * The both-ways replay: realistic key sequences a user sends to a Claude Code
 * tab, one chunk per key or paste as xterm.js hands them to main, with what a
 * correct counter posts.
 * - count: the user sent the agent a line while it worked. One post, which the
 *   sidecar records.
 * - free: nothing reached the agent as a message. No post.
 * - ask_open: the Enter answers a permission or plan menu. The counter can't
 *   tell a menu from the prompt and posts, and the sidecar answers
 *   not_recorded because an ask is open (cowork-server's add_redirect in
 *   cowork/factory/records.py).
 * A case that sends more than one line names its posts. Cases from C27 and F30
 * on join keys into one chunk, as the renderer does while a write is in
 * flight, or follow Claude Code's queue, stash and kill keys.
 */
type ReplayChunk = string | { readonly cowork: string };

interface ReplayCase {
  readonly id: string;
  readonly kind: 'count' | 'free' | 'ask_open';
  readonly note: string;
  readonly chunks: readonly ReplayChunk[];
  /* How many posts the case makes, when not the kind's one or none. */
  readonly posts?: number;
}


const REPLAY: readonly ReplayCase[] = [
  { id: 'C1', kind: 'count', note: 'a typed line, one key per chunk', chunks: [...keys('use the other test file'), '\r'] },
  { id: 'C2', kind: 'count', note: 'a typo fixed with Backspace', chunks: [...keys('use teh'), '\x7f', '\x7f', '\x7f', ...keys('the file'), '\r'] },
  { id: 'C3', kind: 'count', note: 'a one-line bracketed paste, then Enter', chunks: [paste('fix the flaky login test'), '\r'] },
  { id: 'C4', kind: 'count', note: 'a three-line bracketed paste, then Enter', chunks: [paste('a\nb\nc'), '\r'] },
  { id: 'C5', kind: 'count', note: 'Esc to interrupt, then a typed line', chunks: [ESC, ...keys('stop, use pnpm'), '\r'] },
  { id: 'C6', kind: 'count', note: 'Alt+Enter adds a new line inside the prompt', chunks: [...keys('first'), '\x1b\r', ...keys('second'), '\r'] },
  { id: 'C7', kind: 'count', note: 'a backslash, then Enter, continues the prompt', chunks: [...keys('first\\'), '\r', ...keys('second'), '\r'] },
  { id: 'C8', kind: 'count', note: 'a Left arrow edit in the middle', chunks: [...keys('helo'), LEFT, 'l', '\r'] },
  { id: 'C9', kind: 'count', note: 'Up recalls the last prompt, Enter sends it', chunks: [UP, '\r'] },
  { id: 'C10', kind: 'count', note: 'Tab completes a file mention', chunks: [...keys('look at @src/ma'), '\t', '\r'] },
  { id: 'C11', kind: 'count', note: 'an emoji in the line', chunks: [...keys('fix 🐛 now'), '\r'] },
  { id: 'C12', kind: 'count', note: 'Ctrl-A to the line start, then more text', chunks: [...keys('tests'), '\x01', ...keys('run '), '\r'] },
  { id: 'C13', kind: 'count', note: 'a digit on a permission menu, then a typed line', chunks: ['1', ...keys('now fix the import'), '\r'] },
  { id: 'C14', kind: 'count', note: 'one Esc while working keeps the typed text', chunks: [...keys('abc'), ESC, '\r'] },
  { id: 'C15', kind: 'count', note: 'Esc, then a line that starts with O', chunks: [ESC, ...keys('OK go on'), '\r'] },
  { id: 'C16', kind: 'count', note: 'a, Alt+Enter, Backspace removes the new line, Enter', chunks: ['a', '\x1b\r', '\x7f', '\r'] },
  { id: 'C17', kind: 'count', note: 'Alt+Shift+P (ESC P), then a typed line', chunks: ['\x1bP', ...keys('go on'), '\r'] },
  { id: 'C18', kind: 'count', note: 'Alt+[ (ESC [), then a typed line', chunks: ['\x1b[', ...keys('go on'), '\r'] },
  { id: 'C19', kind: 'count', note: 'Alt+Shift+O (ESC O), then a typed line', chunks: ['\x1bO', ...keys('go on'), '\r'] },
  { id: 'C20', kind: 'count', note: 'a, Ctrl+J, Backspace removes the new line, Enter', chunks: ['a', '\n', '\x7f', '\r'] },
  { id: 'C21', kind: 'count', note: 'Ctrl-W removes the last word only', chunks: [...keys('one two'), '\x17', '\r'] },
  { id: 'C22', kind: 'count', note: 'a # line is a prompt', chunks: [...keys('# use pnpm here'), '\r'] },
  { id: 'C23', kind: 'count', note: 'Esc, a key, Esc is no double Esc', chunks: [...keys('abc'), ESC, 'd', ESC, '\r'] },
  { id: 'C24', kind: 'count', note: 'Up recalls a prompt, then typed text', chunks: [UP, ...keys(' and the docs'), '\r'] },
  { id: 'C25', kind: 'count', note: 'an OSC reply ended by BEL, then a typed line', chunks: ['\x1b]10;rgb:ffff/ffff/ffff\x07', ...keys('go on'), '\r'] },
  { id: 'C26', kind: 'count', note: 'SS3 Up (application cursor keys) recalls a prompt', chunks: ['\x1bOA', '\r'] },
  { id: 'C27', kind: 'count', note: 'a prompt that starts with a path', chunks: [...keys('/var/log/app.log shows 500s'), '\r'] },
  { id: 'C28', kind: 'count', note: 'a / then punctuation is a prompt', chunks: [...keys('/-- is a Lean comment'), '\r'] },
  { id: 'C29', kind: 'count', note: 'Ctrl+S stashes a draft, a line is sent, Ctrl+S restores the draft, Enter', chunks: [...keys('long draft'), '\x13', ...keys('use pnpm'), '\r', '\x13', '\r'], posts: 2 },
  { id: 'C30', kind: 'count', note: 'Ctrl-U removes only the last line of a two-line paste', chunks: [paste('line one\nline two'), '\x15', '\r'] },
  { id: 'C31', kind: 'count', note: 'Ctrl-U, then Ctrl-Y puts the line back', chunks: [...keys('use pnpm'), '\x15', '\x19', '\r'] },
  { id: 'C32', kind: 'count', note: 'Esc and a line that starts with P, joined in one chunk', chunks: ['\x1bPlease use pnpm\r'] },
  { id: 'C33', kind: 'count', note: 'Esc and a line joined in one chunk, then /clear is held', chunks: ['\x1bPgo on\r', ...keys('/clear'), '\r'] },
  { id: 'C34', kind: 'count', note: 'a recalled prompt, typed text, Ctrl-W removes only the typed word', chunks: [UP, ...keys(' now'), '\x17', '\r'] },
  { id: 'C35', kind: 'count', note: 'a sent line, then a different line typed and sent', chunks: [...keys('use pnpm'), '\r', ...keys('and yarn'), '\r'], posts: 2 },

  { id: 'F1', kind: 'free', note: 'Enter alone on an empty prompt', chunks: ['\r'] },
  { id: 'F2', kind: 'free', note: '/model', chunks: [...keys('/model'), '\r'] },
  { id: 'F3', kind: 'free', note: '/clear', chunks: [...keys('/clear'), '\r'] },
  { id: 'F4', kind: 'free', note: 'a permission menu answered with Enter', chunks: ['\r'] },
  { id: 'F8', kind: 'free', note: 'typed, Ctrl-U, Enter', chunks: [...keys('abc'), '\x15', '\r'] },
  { id: 'F9', kind: 'free', note: 'typed, Ctrl-C, Enter', chunks: [...keys('abc'), '\x03', '\r'] },
  { id: 'F10', kind: 'free', note: 'two words removed with Option+Backspace (ESC DEL)', chunks: [...keys('hello world'), '\x1b\x7f', '\x1b\x7f', '\r'] },
  { id: 'F11', kind: 'free', note: 'typed, Ctrl-W deletes the word, Enter', chunks: [...keys('abc'), '\x17', '\r'] },
  { id: 'F12', kind: 'free', note: 'Cowork types the start line', chunks: [{ cowork: 'start work on ENG-1\r' }] },
  { id: 'F13', kind: 'free', note: 'Cowork pre-fills, the user presses Enter', chunks: [{ cowork: 'continue from the note' }, '\r'] },
  { id: 'F14', kind: 'free', note: 'typed, a double Esc clears it, Enter', chunks: [...keys('abc'), ESC, ESC, '\r'] },
  { id: 'F15', kind: 'free', note: 'a ! shell line, held to the turn end', chunks: [...keys('!git status'), '\r'] },
  { id: 'F17', kind: 'free', note: 'typed, Ctrl+Backspace (BS) deletes the word, Enter', chunks: [...keys('abc'), '\b', '\r'] },
  { id: 'F18', kind: 'free', note: 'an OSC 11 theme reply, then /clear', chunks: ['\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\', ...keys('/clear'), '\r'] },
  { id: 'F19', kind: 'free', note: 'Option+Left (ESC b) on an empty prompt, Enter', chunks: ['\x1bb', '\r'] },
  { id: 'F20', kind: 'free', note: 'typed, Option+Right (ESC f), Backspace to empty, Enter', chunks: [...keys('ab'), '\x1bf', '\x7f', '\x7f', '\r'] },
  { id: 'F21', kind: 'free', note: 'an OSC reply split across two chunks, then /clear', chunks: ['\x1b]11;rgb:1e1e/', '1e1e/1e1e\x1b\\', ...keys('/clear'), '\r'] },
  { id: 'F22', kind: 'free', note: 'Up recalls a prompt, Ctrl-U clears it, Enter', chunks: [UP, '\x15', '\r'] },
  { id: 'F23', kind: 'free', note: 'Ctrl+J alone, then Enter', chunks: ['\n', '\r'] },
  { id: 'F24', kind: 'free', note: 'a ! line after leading blanks', chunks: [...keys('  !ls'), '\r'] },
  { id: 'F25', kind: 'free', note: 'two Ctrl-W across several blank runs empty the line', chunks: [...keys('one  two   '), '\x17', '\x17', '\r'] },
  { id: 'F26', kind: 'free', note: 'a DCS reply (DECRQSS), then /model', chunks: ['\x1bP1$r0m\x1b\\', ...keys('/model'), '\r'] },
  { id: 'F27', kind: 'free', note: 'typed, Ctrl+Alt+Backspace (ESC BS), Enter', chunks: [...keys('abc'), '\x1b\b', '\r'] },
  { id: 'F28', kind: 'free', note: 'a backslash and Enter on an empty prompt, then Enter', chunks: ['\\', '\r', '\r'] },
  { id: 'F29', kind: 'free', note: 'a recalled prompt cleared with a double Esc, Enter', chunks: [UP, ESC, ESC, '\r'] },
  { id: 'F6', kind: 'free', note: 'Down on a blank line moves to the panel below the prompt, Enter', chunks: [DOWN, '\r'] },
  { id: 'F30', kind: 'free', note: 'Up then Down back to the empty draft, Enter', chunks: [UP, DOWN, '\r'] },
  { id: 'F31', kind: 'free', note: 'a menu takes a digit, then /btw', chunks: ['1', ...keys('/btw what changed?'), '\r'] },
  { id: 'F32', kind: 'free', note: 'Ctrl+S stashes a draft, then a ! line', chunks: [...keys('long draft'), '\x13', ...keys('!git status'), '\r'] },
  { id: 'F33', kind: 'free', note: 'a typed draft, Esc Esc joined in one chunk, Enter', chunks: [...keys('abc'), '\x1b\x1b', '\r'] },
  { id: 'F34', kind: 'free', note: 'Ctrl-U on a recalled prompt with typed text, Enter', chunks: [UP, ...keys(' now'), '\x15', '\r'] },
  { id: 'F35', kind: 'free', note: '/add-dir with a path in its second word', chunks: [...keys('/add-dir src/lib'), '\r'] },
  { id: 'F36', kind: 'free', note: 'Ctrl-U, Ctrl-Y puts back /model', chunks: [...keys('/model'), '\x15', '\x19', '\r'] },

  { id: 'F5', kind: 'ask_open', note: 'a permission menu answered with 1, the next menu with Enter', chunks: ['1', '\r'] },
  { id: 'F7', kind: 'ask_open', note: 'a plan menu answered with 2, the next ask with Enter', chunks: ['2', '\r'] },
  { id: 'F16', kind: 'ask_open', note: 'Tab amends a permission answer, a comment, Enter', chunks: ['\t', ...keys('only in tests/'), '\r'] },
];

describe('the both-ways replay', () => {
  it.each(REPLAY.map((replay) => [`${replay.id} ${replay.kind}: ${replay.note}`, replay] as const))(
    '%s',
    async (_name, replay) => {
      const { calls, counter } = harness();
      for (const chunk of replay.chunks) {
        if (typeof chunk === 'string') await counter.input('s1', chunk, { typedByCowork: false });
        else await counter.input('s1', chunk.cowork, { typedByCowork: true });
      }
      expect(calls).toHaveLength(replay.posts ?? (replay.kind === 'free' ? 0 : 1));
    },
  );

  it('posts once for a queued line taken back with Up and sent again', async () => {
    const { calls, typeChunks } = harness();
    await typeChunks('s1', ...keys('use pnpm'), '\r', UP, ...keys(' and yarn'), '\r');
    expect(calls).toHaveLength(1);
  });

  it('posts nothing for a queued ! line taken back with Up and sent again', async () => {
    const { calls, typeChunks } = harness();
    await typeChunks('s1', ...keys('!npm test'), '\r', UP, '\r');
    expect(calls).toHaveLength(0);
  });

  it('keeps every id once', () => {
    const ids = REPLAY.map((replay) => replay.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

/* Cowork's Enter holds while a tool of the writer's is pending, since a lone
   Enter that reaches a permission dialog approves it (terminal-typing.ts). */
describe('the tool marks', () => {
  const pre = (toolUseId: string | null, agentId: string | null = null) => hookSeen('PreToolUse', null, { toolUseId, agentId, toolName: 'Bash' });

  it("marks a tool pending at its PreToolUse, the writer's or an agent's, until that call's end", () => {
    for (const end of ['PostToolUse', 'PostToolUseFailure', 'PermissionDenied']) {
      for (const agentId of [null, 'agent_a']) {
        const { counter } = harness();
        expect(counter.toolPending('s1')).toBe(false);
        counter.claudeHook('s1', pre('toolu_1', agentId));
        expect(counter.toolPending('s1')).toBe(true);
        expect(counter.toolPending('s2')).toBe(false);
        counter.claudeHook('s1', hookSeen(end, null, { toolUseId: 'toolu_other', agentId }));
        expect(counter.toolPending('s1')).toBe(true);
        counter.claudeHook('s1', hookSeen(end, null, { toolUseId: 'toolu_1', agentId }));
        expect(counter.toolPending('s1')).toBe(false);
      }
    }
  });

  /* Cowork's send gate runs beside the hook that marks the call, so the end
     it reports for a refused call may come first. */
  it.each(['PostToolUse', 'PostToolUseFailure', 'PermissionDenied'])("marks no call whose %s came before its PreToolUse, the writer's or an agent's", (end) => {
    for (const agentId of [null, 'agent_a']) {
      const { counter } = harness();
      counter.claudeHook('s1', hookSeen(end, null, { toolUseId: 'toolu_1', agentId }));
      /* Another call, and another session's call of the same id, still mark. */
      counter.claudeHook('s2', pre('toolu_1', agentId));
      expect(counter.toolPending('s2')).toBe(true);
      counter.claudeHook('s1', pre('toolu_1', agentId));
      expect(counter.toolPending('s1')).toBe(false);
      counter.claudeHook('s1', pre('toolu_2', agentId));
      expect(counter.toolPending('s1')).toBe(true);
    }
  });

  it("keeps a session's latest 64 ends that found no mark, and none past SessionEnd or once the session is forgotten", () => {
    const { counter } = harness();
    const ended = (toolUseId: string) => counter.claudeHook('s1', hookSeen('PermissionDenied', null, { toolUseId }));
    for (let call = 0; call <= 64; call += 1) ended(`toolu_${call}`);
    for (let call = 1; call <= 64; call += 1) counter.claudeHook('s1', pre(`toolu_${call}`));
    expect(counter.toolPending('s1')).toBe(false);
    counter.claudeHook('s1', pre('toolu_0'));
    expect(counter.toolPending('s1')).toBe(true);
    for (const clear of [() => counter.claudeHook('s1', hookSeen('SessionEnd')), () => counter.forget('s1')]) {
      ended('toolu_again');
      clear();
      counter.claudeHook('s1', pre('toolu_again'));
      expect(counter.toolPending('s1')).toBe(true);
      counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_again' }));
    }
  });

  /* The send gate reports no end for a send it allows, and Claude Code's own
     permission check may still ask about that one. */
  it('keeps the mark of an allowed SendMessage while its permission dialog may open, and past its open', () => {
    const { counter } = harness();
    counter.claudeHook('s1', hookSeen('PreToolUse', null, { toolUseId: 'toolu_1', toolCall: 'call-1', toolName: 'SendMessage' }));
    expect(counter.toolPending('s1')).toBe(true);
    counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolCall: 'call-1', toolName: 'SendMessage' }), new Promise(() => undefined));
    expect(counter.toolPending('s1')).toBe(true);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_1', toolCall: 'call-1' }));
    expect(counter.toolPending('s1')).toBe(false);
  });

  it('counts parallel calls, and calls whose hooks carry no id', () => {
    const { counter } = harness();
    counter.claudeHook('s1', pre('toolu_1'));
    counter.claudeHook('s1', pre('toolu_2', 'agent_a'));
    counter.claudeHook('s1', pre(null));
    counter.claudeHook('s1', pre(null));
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_1' }));
    expect(counter.toolPending('s1')).toBe(true);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_2', agentId: 'agent_a' }));
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: null }));
    expect(counter.toolPending('s1')).toBe(true);
    counter.claudeHook('s1', hookSeen('PostToolUseFailure', null, { toolUseId: null }));
    expect(counter.toolPending('s1')).toBe(false);
  });

  it('says whether a call that was pending at the ask still is, and not whether another one is', () => {
    const { counter } = harness();
    const none = counter.pendingTools('s1');
    counter.claudeHook('s1', pre('toolu_1'));
    counter.claudeHook('s1', pre(null));
    const both = counter.pendingTools('s1');
    expect(none.waiting()).toBe(false);
    expect(both.waiting()).toBe(true);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_1' }));
    expect(both.waiting()).toBe(true);
    /* A later call with no id of its own is another call. */
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: null }));
    counter.claudeHook('s1', pre(null));
    expect(counter.toolPending('s1')).toBe(true);
    expect(both.waiting()).toBe(false);
    const last = counter.pendingTools('s1');
    counter.forget('s1');
    expect(last.waiting()).toBe(false);
  });

  it("ends the writer's own pending calls with its turn, and neither a subagent's nor a later one", () => {
    const { counter } = harness();
    counter.claudeHook('s1', pre('toolu_1'));
    const writers = counter.pendingTools('s1');
    counter.claudeHook('s1', pre('toolu_2'));
    writers.writerTurnEnded();
    expect(writers.waiting()).toBe(false);
    expect(counter.toolPending('s1')).toBe(true);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_2' }));
    expect(counter.toolPending('s1')).toBe(false);
    counter.claudeHook('s1', hookSeen('PreToolUse', null, { toolUseId: 'toolu_3', agentId: 'agent_a' }));
    const subagents = counter.pendingTools('s1');
    subagents.writerTurnEnded();
    expect(subagents.waiting()).toBe(true);
  });

  it("knows a tab whose hooks reach desktop main from the launch's first hook to its end", () => {
    const { counter } = harness();
    expect(counter.hooksSeen('s1')).toBe(false);
    counter.claudeHook('s1', hookSeen('SessionStart', null));
    expect(counter.hooksSeen('s1')).toBe(true);
    expect(counter.hooksSeen('s2')).toBe(false);
    counter.forget('s1', '2.1.355');
    expect(counter.hooksSeen('s1')).toBe(false);
  });

  /* A background subagent or a teammate goes on after the writer's turn
     ends, and its tool can still open a dialog in the tab. */
  it.each(['Stop', 'StopFailure', 'Interrupt'])("clears only the writer's own marks at the writer's %s, so an agent's call stays pending", (event) => {
    const { counter } = harness();
    counter.claudeHook('s1', pre('toolu_1'));
    counter.claudeHook('s1', pre(null));
    counter.claudeHook('s1', pre('toolu_bg', 'bg_agent'));
    counter.claudeHook('s1', hookSeen(event));
    expect(counter.toolPending('s1')).toBe(true);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_bg', agentId: 'bg_agent' }));
    expect(counter.toolPending('s1')).toBe(false);
  });

  it.each(['Stop', 'StopFailure', 'Interrupt', 'SubagentStop'])("clears an agent's own marks at that agent's %s, and no one else's", (event) => {
    const { counter } = harness();
    counter.claudeHook('s1', pre('toolu_1'));
    counter.claudeHook('s1', pre('toolu_2', 'agent_a'));
    counter.claudeHook('s1', pre(null, 'agent_a'));
    counter.claudeHook('s1', pre('toolu_3', 'agent_b'));
    counter.claudeHook('s1', hookSeen(event, null, { agentId: 'agent_a' }));
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_3', agentId: 'agent_b' }));
    /* The writer's call is still pending. */
    expect(counter.toolPending('s1')).toBe(true);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_1' }));
    expect(counter.toolPending('s1')).toBe(false);
  });

  it("keeps the writer's marks at a SubagentStop that names no agent", () => {
    const { counter } = harness();
    counter.claudeHook('s1', pre('toolu_1'));
    counter.claudeHook('s1', hookSeen('SubagentStop'));
    expect(counter.toolPending('s1')).toBe(true);
  });

  it('clears every mark at SessionEnd and when the session is forgotten', () => {
    const { counter } = harness();
    counter.claudeHook('s1', pre('toolu_1'));
    counter.claudeHook('s1', hookSeen('SessionEnd'));
    expect(counter.toolPending('s1')).toBe(false);
    counter.claudeHook('s1', pre('toolu_2'));
    counter.forget('s1');
    expect(counter.toolPending('s1')).toBe(false);
  });

  it("makes a PreToolUse wait for Cowork's Enter on its way to the pty, until the pty host's receipt", async () => {
    const { counter } = harness();
    expect(counter.claudeHook('s1', pre('toolu_1'))).toBeNull();
    let receipt!: (value: TerminalWriteReceipt) => void;
    counter.coworkEnterSent('s1', new Promise<TerminalWriteReceipt>((resolve) => { receipt = resolve; }));
    expect(counter.claudeHook('s2', pre('toolu_2'))).toBeNull();
    expect(counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_1' }))).toBeNull();
    const wait = counter.claudeHook('s1', pre('toolu_3'));
    expect(wait).not.toBeNull();
    /* The tap marks the tool before the wait, so a later Enter holds. */
    expect(counter.toolPending('s1')).toBe(true);
    let answered = false;
    void wait?.then(() => { answered = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(answered).toBe(false);
    receipt(false);
    await wait;
    expect(answered).toBe(true);
    /* The Enter landed, so the next PreToolUse waits for nothing. */
    expect(counter.claudeHook('s1', pre('toolu_4'))).toBeNull();
  });

  it("answers a PreToolUse with the Enter's wait, and keeps its call's mark, when the hook's log throws", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      let clockBroken = false;
      const { counter } = harness(undefined, () => {
        if (clockBroken) throw new Error('clock gone');
        return NOW;
      });
      let receipt!: (value: TerminalWriteReceipt) => void;
      counter.coworkEnterSent('s1', new Promise<TerminalWriteReceipt>((resolve) => { receipt = resolve; }));
      clockBroken = true;
      const wait = counter.claudeHook('s1', pre('toolu_1'));
      clockBroken = false;
      expect(wait).not.toBeNull();
      expect(counter.toolPending('s1')).toBe(true);
      receipt(false);
      await expect(wait).resolves.toBeUndefined();
      expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)).event)).toEqual(['factory_redirect_hook_log_failed']);
    } finally {
      warn.mockRestore();
    }
  });

  it("answers the wait when the Enter's receipt rejects", async () => {
    const { counter } = harness();
    counter.coworkEnterSent('s1', Promise.reject(new Error('host gone')));
    await expect(counter.claudeHook('s1', pre('toolu_1'))).resolves.toBeUndefined();
  });

  /* Claude Code 2.1.337's PermissionRequest names no tool_use_id, so its
     call is matched by the tool call's digest, which its PreToolUse shares. */
  const asked = (toolCall: string, toolUseId: string | null = null) => hookSeen('PermissionRequest', null, { toolName: 'Bash', toolCall, toolUseId });
  const preOf = (toolUseId: string, toolCall: string, toolName = 'Bash', agentId: string | null = null) => (
    hookSeen('PreToolUse', null, { toolUseId, toolCall, toolName, agentId }));

  it.each<HookRunEnd>(['answered', 'cancelled'])("clears a call's mark once its ask closes (%s), with no end hook after it", async (end) => {
    const { counter } = harness();
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    counter.claudeHook('s1', preOf('toolu_2', 'call-2'));
    let close: (how: HookRunEnd) => void = () => undefined;
    counter.claudeHook('s1', asked('call-2'), new Promise<HookRunEnd>((resolve) => { close = resolve; }));
    await Promise.resolve();
    expect(counter.toolPending('s1')).toBe(true);
    close(end);
    await Promise.resolve();
    /* The other call's mark stays. */
    expect(counter.toolPending('s1')).toBe(true);
    counter.claudeHook('s1', asked('call-1'), Promise.resolve(end));
    await Promise.resolve();
    await Promise.resolve();
    expect(counter.toolPending('s1')).toBe(false);
  });

  it('keeps the mark of a call whose ask ended with no decision, which leaves its dialog to the user, or whose ask names another call', async () => {
    const { counter } = harness();
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    const ended = [
      counter.claudeHook('s1', asked('call-1'), Promise.resolve<HookRunEnd>('no_decision')),
      counter.claudeHook('s1', asked('call-9'), Promise.resolve<HookRunEnd>('cancelled')),
      counter.claudeHook('s1', asked('call-1', 'toolu_9'), Promise.resolve<HookRunEnd>('answered')),
    ];
    expect(ended).toEqual([null, null, null]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(counter.toolPending('s1')).toBe(true);
    /* An ask that names its tool_use_id is matched by it. */
    counter.claudeHook('s1', asked('call-9', 'toolu_1'), Promise.resolve<HookRunEnd>('answered'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(counter.toolPending('s1')).toBe(false);
  });

  const CLEAR: PromptInput = { kind: 'clear' };
  const DIALOG: PromptInput = { kind: 'not_clear', cause: 'dialog' };

  /* Opens an ask in the tab, and answers how its run through the relay ends. */
  function ask(counter: RedirectCounter, hook: ClaudeHookSeen): (how: HookRunEnd) => Promise<void> {
    let settle: (how: HookRunEnd) => void = () => undefined;
    counter.claudeHook('s1', hook, new Promise<HookRunEnd>((resolve) => { settle = resolve; }));
    return async (how) => {
      settle(how);
      await new Promise((resolve) => setTimeout(resolve, 0));
    };
  }

  /* A counter whose tab runs a Claude Code that applies the first answer to a
     permission at once. */
  function answersAtOnce() {
    const made = harness();
    made.counter.forget('s1', '2.1.350');
    return made;
  }

  /* Cowork's Inbox answers a permission through the hook, so no key closes
     its dialog: the answer does, and the prompt reads clear while the
     allowed tool runs. An ask with no decision leaves the dialog open. */
  it.each<[HookRunEnd, PromptInput]>([
    ['answered', CLEAR],
    ['cancelled', CLEAR],
    ['no_decision', DIALOG],
  ])("closes the dialog of an ask whose run ended %s, before the tool's report", async (end, input) => {
    const { counter } = answersAtOnce();
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    const close = ask(counter, asked('call-1'));
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(DIALOG);
    await close(end);
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(input);
  });

  /* Claude Code before 2.1.350 waits for every PermissionRequest hook before
     it applies an answer, so another hook of the user's can keep the dialog
     on screen after the Inbox's answer. */
  it.each<[string | null, PromptInput]>([
    ['2.1.350', CLEAR],
    ['2.2.0', CLEAR],
    ['2.1.349', DIALOG],
    ['2.1.337', DIALOG],
    [null, DIALOG],
  ])("closes an answered ask's dialog at the answer from Claude Code 2.1.350 on, and else at the tool's report (%s)", async (version, input) => {
    const { counter } = harness();
    counter.forget('s1', version);
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    const close = ask(counter, asked('call-1'));
    await close('answered');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(input);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_1', toolCall: 'call-1' }));
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(CLEAR);
  });

  it('closes the dialog of an ask Claude Code left before any answer in every version', async () => {
    const { counter } = harness();
    counter.forget('s1', '2.1.348');
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    await ask(counter, asked('call-1'))('cancelled');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(CLEAR);
  });

  it('reads Down and Enter in a dialog that outlives the Inbox answer as keys of the dialog, not of the prompt', async () => {
    const { counter, typeChunks } = harness();
    counter.forget('s1', '2.1.348');
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    await ask(counter, asked('call-1'))('answered');
    await typeChunks('s1', DOWN, '\r');
    expect(counter.promptInput('s1', { ...PROMPT_CONTEXT, screenGated: true })).toEqual(CLEAR);
  });

  it('forgets the version with the session, so the next launch starts with none', async () => {
    const { counter } = answersAtOnce();
    counter.forget('s1');
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    await ask(counter, asked('call-1'))('answered');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(DIALOG);
  });

  /* The agent runs one tool twice at once with the same input, and both
     calls ask. No PermissionRequest names its call, so only its own run
     tells the two apart. */
  it.each([['first', 0], ['second', 1]] as const)('closes only its own dialog when the %s of two identical asks is answered', async (_name, answered) => {
    const { counter } = answersAtOnce();
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    counter.claudeHook('s1', preOf('toolu_2', 'call-1'));
    const closes = [ask(counter, asked('call-1')), ask(counter, asked('call-1'))];
    await closes[answered]('answered');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(DIALOG);
    expect(counter.toolPending('s1')).toBe(true);
    /* The allowed twin's own report leaves the other's dialog open too. */
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: `toolu_${answered + 1}`, toolCall: 'call-1' }));
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(DIALOG);
    expect(counter.toolPending('s1')).toBe(true);
    await closes[1 - answered]('answered');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(CLEAR);
    expect(counter.toolPending('s1')).toBe(false);
  });

  it("closes only the reported call's dialog of two identical asks answered in the tab", async () => {
    const { counter } = harness();
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    counter.claudeHook('s1', preOf('toolu_2', 'call-1'));
    ask(counter, asked('call-1'));
    ask(counter, asked('call-1'));
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_1', toolCall: 'call-1' }));
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(DIALOG);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_2', toolCall: 'call-1' }));
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(CLEAR);
  });

  it.each([['first', 0], ['second', 1]] as const)('keeps the other dialog open when the %s of two asks for different calls is answered', async (_name, answered) => {
    const { counter } = answersAtOnce();
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    counter.claudeHook('s1', preOf('toolu_2', 'call-2'));
    const closes = [ask(counter, asked('call-1')), ask(counter, asked('call-2'))];
    await closes[answered]('answered');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(DIALOG);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: `toolu_${answered + 1}`, toolCall: `call-${answered + 1}` }));
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(DIALOG);
    await closes[1 - answered]('answered');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(CLEAR);
  });

  /* A key in the tab answers one of two open asks and the Inbox the other. */
  it('reads the prompt clear once the Inbox answered the first of two asks and a key the second', async () => {
    const { counter, typeChunks } = answersAtOnce();
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    counter.claudeHook('s1', preOf('toolu_2', 'call-2'));
    const closeFirst = ask(counter, asked('call-1'));
    ask(counter, asked('call-2'));
    await closeFirst('answered');
    await typeChunks('s1', '1');
    expect(counter.promptInput('s1', { ...PROMPT_CONTEXT, askedSincePrompt: true })).toEqual(CLEAR);
  });

  it('reads the prompt clear once a key answered the first of two asks and the Inbox the second', async () => {
    const { counter, typeChunks } = answersAtOnce();
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    counter.claudeHook('s1', preOf('toolu_2', 'call-2'));
    const closeFirst = ask(counter, asked('call-1'));
    const closeSecond = ask(counter, asked('call-2'));
    await typeChunks('s1', '1');
    expect(counter.promptInput('s1', { ...PROMPT_CONTEXT, askedSincePrompt: true })).toEqual(DIALOG);
    /* The hook of the ask the key answered goes on running, as a subagent's
       does, and its end then closes nothing more. */
    await closeSecond('answered');
    expect(counter.promptInput('s1', { ...PROMPT_CONTEXT, askedSincePrompt: true })).toEqual(CLEAR);
    await closeFirst('cancelled');
    expect(counter.promptInput('s1', { ...PROMPT_CONTEXT, askedSincePrompt: true })).toEqual(CLEAR);
  });

  it("keeps the writer's dialog open when a subagent's ask is answered, and the subagent's when the writer's is", async () => {
    for (const answered of [0, 1]) {
      const { counter } = answersAtOnce();
      counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
      counter.claudeHook('s1', preOf('toolu_2', 'call-1', 'Bash', 'agent_a'));
      const closes = [ask(counter, asked('call-1')), ask(counter, { ...asked('call-1'), agentId: 'agent_a' })];
      await closes[answered]('answered');
      expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(DIALOG);
      await closes[1 - answered]('answered');
      expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(CLEAR);
    }
  });

  /* A hook of the user's own that rewrites the tool's input gives the ask
     another digest than its PreToolUse's, so no mark matches it. */
  it("closes the dialog of an ask that matches no call's mark at the end of its own run", async () => {
    const { counter } = answersAtOnce();
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    const closeUnmarked = ask(counter, asked('call-9'));
    const closeMarked = ask(counter, asked('call-1'));
    await closeUnmarked('answered');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(DIALOG);
    await closeMarked('answered');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(CLEAR);
  });

  it("leaves a dialog open at the end of a run that isn't a permission ask's", async () => {
    const { counter } = answersAtOnce();
    await ask(counter, hookSeen('Elicitation'))('cancelled');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(DIALOG);
  });

  it.each(['AskUserQuestion', 'ExitPlanMode'])("counts one key at the Inbox's answer to an %s, and none at its later report", async (tool) => {
    const { counter } = answersAtOnce();
    counter.claudeHook('s1', preOf('toolu_1', 'call-1', tool));
    const close = ask(counter, { ...asked('call-1'), toolName: tool });
    const opened = counter.inputMark();
    await close('answered');
    expect(counter.keysSince('s1', opened)).toBe(true);
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(CLEAR);
    const closed = counter.inputMark();
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_1', toolCall: 'call-1' }));
    expect(counter.keysSince('s1', closed)).toBe(false);
  });

  it("closes nothing of a relaunch's when a run of the launch before it ends", async () => {
    const { counter } = answersAtOnce();
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    const closeOld = ask(counter, asked('call-1'));
    counter.forget('s1', '2.1.350');
    counter.claudeHook('s1', preOf('toolu_1', 'call-1'));
    const closeNew = ask(counter, asked('call-1'));
    await closeOld('answered');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(DIALOG);
    expect(counter.toolPending('s1')).toBe(true);
    await closeNew('answered');
    expect(counter.promptInput('s1', PROMPT_CONTEXT)).toEqual(CLEAR);
    expect(counter.toolPending('s1')).toBe(false);
  });

  /* Claude Code 2.1.337 goes on running a subagent's PermissionRequest hook
     after the user denies its dialog in the tab, so the ask closes at the
     agent's own turn end, where the counter closes the agent's dialogs. */
  it("clears a call's mark when the counter closes its dialog, at its agent's turn end", () => {
    const { counter } = harness();
    const running = new Promise<HookRunEnd>(() => undefined);
    counter.claudeHook('s1', preOf('toolu_1', 'call-1', 'Bash', 'agent_a'));
    counter.claudeHook('s1', preOf('toolu_2', 'call-1', 'Bash', 'agent_b'));
    counter.claudeHook('s1', hookSeen('PermissionRequest', null, { toolName: 'Bash', toolCall: 'call-1', agentId: 'agent_a' }), running);
    counter.claudeHook('s1', hookSeen('SubagentStop', null, { agentId: 'agent_a' }));
    /* The same call of another agent keeps its mark. */
    expect(counter.toolPending('s1')).toBe(true);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_2', agentId: 'agent_b' }));
    expect(counter.toolPending('s1')).toBe(false);
  });

  /* Claude Code 2.1.337 names its subagent tool Agent, with Task as its
     older name, and its SubagentStart carries the new agent's id and type,
     not the call that started it. */
  it.each(['Agent', 'Task'])("clears one pending %s call's mark at each SubagentStart, while the subagent's own tools keep their marks", (tool) => {
    const { counter } = harness();
    counter.claudeHook('s1', preOf('toolu_a', 'call-a', tool));
    counter.claudeHook('s1', preOf('toolu_b', 'call-b', tool));
    counter.claudeHook('s1', hookSeen('SubagentStart', null, { agentId: 'sub_1' }));
    counter.claudeHook('s1', preOf('toolu_c', 'call-c', 'Bash', 'sub_1'));
    counter.claudeHook('s1', hookSeen('SubagentStart', null, { agentId: 'sub_2' }));
    expect(counter.toolPending('s1')).toBe(true);
    counter.claudeHook('s1', hookSeen('PostToolUse', null, { toolUseId: 'toolu_c', agentId: 'sub_1' }));
    expect(counter.toolPending('s1')).toBe(false);
    /* A SubagentStart with no such call pending clears no other mark. */
    counter.claudeHook('s1', preOf('toolu_d', 'call-d'));
    counter.claudeHook('s1', hookSeen('SubagentStart', null, { agentId: 'sub_3' }));
    expect(counter.toolPending('s1')).toBe(true);
  });
});

/* A dialog Cowork's Enter may have answered: Claude Code makes a permission
   dialog live before it draws, and a lone Enter there approves it. */
describe("a dialog right after Cowork's Enter", () => {
  /* A session id as desktop main makes them, which the log keeps. */
  const SESSION = '0b0a8a52-4b1e-4c2d-9e3f-5a6b7c8d9e0f';
  let warn: MockInstance<typeof console.warn>;

  afterEach(() => {
    warn.mockRestore();
  });

  function records(): Record<string, unknown>[] {
    return warn.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>);
  }

  /* A counter on a clock the test moves, and Cowork's words and Enter as the
     launcher hands them over: the Enter on its way, then the pty host's
     receipt, by default one that says the host wrote it right then. */
  function clocked() {
    let at = NOW.getTime();
    const sending = harness(undefined, () => new Date(at));
    async function coworkSends(receipt: TerminalWriteReceipt = { writtenAt: new Date(at).toISOString() }): Promise<void> {
      await sending.counter.input(SESSION, 'fix the intro', { typedByCowork: true });
      const landed = Promise.resolve(receipt);
      sending.counter.coworkEnterSent(SESSION, landed);
      await sending.counter.input(SESSION, '\r', { typedByCowork: true });
      await landed;
      await Promise.resolve();
    }
    return { ...sending, advance: (ms: number) => { at += ms; }, coworkSends };
  }

  it('logs a PermissionRequest that lands within 150 ms after the Enter, with the session and tool', async () => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { counter, advance, coworkSends } = clocked();
    await coworkSends();
    advance(120);
    counter.claudeHook(SESSION, hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
    expect(records()).toEqual([expect.objectContaining({
      logger: 'main.factory.redirects', log_level: 'WARNING', event: 'factory_tray_enter_near_dialog_Bash', session_id: SESSION,
      duration_ms: 120,
    })]);
  });

  it('logs a dialog close that lands within 150 ms after the Enter, with the tool of the dialog that closed', async () => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { counter, advance, coworkSends } = clocked();
    counter.claudeHook(SESSION, hookSeen('PermissionRequest', null, { toolName: 'Edit', toolCall: 'call-1' }));
    advance(5_000);
    await coworkSends();
    advance(60);
    counter.claudeHook(SESSION, hookSeen('PostToolUse', null, { toolCall: 'call-1' }));
    expect(records().map((record) => [record.event, record.duration_ms])).toEqual([['factory_tray_enter_near_dialog_Edit', 60]]);
  });

  it("names an MCP tool's dialog as mcp, with no server name", async () => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { counter, coworkSends } = clocked();
    await coworkSends();
    counter.claudeHook(SESSION, hookSeen('PermissionRequest', null, { toolName: 'mcp__private-server__run' }));
    expect(records().map((record) => record.event)).toEqual(['factory_tray_enter_near_dialog_mcp']);
    expect(JSON.stringify(records())).not.toContain('private-server');
  });

  it('logs nothing for a dialog more than 150 ms after the Enter, or one before it', async () => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { counter, advance, coworkSends } = clocked();
    counter.claudeHook(SESSION, hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
    advance(1_000);
    await coworkSends();
    advance(151);
    counter.claudeHook(SESSION, hookSeen('Stop'));
    counter.claudeHook(SESSION, hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
    expect(records()).toEqual([]);
  });

  /* An Enter the host refused never reached the dialog, and one whose
     receipt never came has no time to measure from. */
  it.each<[string, TerminalWriteReceipt]>([['refused', false], ['never receipted', 'unknown']])(
    'logs nothing for a dialog right after an Enter the pty host %s',
    async (_name, receipt) => {
      warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const { counter, advance, coworkSends } = clocked();
      await coworkSends(receipt);
      advance(120);
      counter.claudeHook(SESSION, hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
      expect(records()).toEqual([]);
    },
  );

  it('measures from the time the pty host wrote the Enter, which its receipt gives', async () => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { counter, advance, coworkSends } = clocked();
    await coworkSends({ writtenAt: new Date(NOW.getTime() + 30).toISOString() });
    advance(120);
    counter.claudeHook(SESSION, hookSeen('PermissionRequest', null, { toolName: 'Bash' }));
    expect(records().map((record) => [record.event, record.duration_ms])).toEqual([['factory_tray_enter_near_dialog_Bash', 90]]);
  });
});
