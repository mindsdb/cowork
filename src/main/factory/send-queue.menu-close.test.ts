import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import {
  ASK_OVER_TEXT_WORDS, BLOCK_CURSOR_RECORDINGS, SUGGESTION_TEXT, askOverTextScreen, blockCursorScreen, fixtureScreen, inputScreen, suggestionScreen,
  transcriptScreen,
} from '../../../tests/helpers/claudeScreens';
import { SESSION, createRig, typedWithin, type Rig } from '../../../tests/helpers/sendQueueRig';
import type { ScreenSnapshot } from './claude-screen';
import type { ClaudeHookSeen } from './cowork-hook';
import { SEND_QUEUE_INPUT_RECHECK_MS, SEND_QUEUE_POLL_MS } from './send-queue';

/*
 * A Chat message queued while a menu shows in the writer's tab, through the
 * real prompt log (redirects.ts), the real tray typing and the real send
 * queue, over Claude Code's recorded screens. The prompt log takes Cowork's
 * writes as desktop main hands them over (the rig's coworkWrites). The user
 * answers the menu in the tab with keys other than a lone digit, Enter or
 * Esc, and the message types once the menu has closed and the box shows
 * empty, within a few of the queue's checks.
 */

const TEXT = 'hand off without a draft PR';
const DOWN = '\x1b[B';
const DENIED: Partial<ClaudeHookSeen> = { source: 'user', reason: 'permission_denied', via: 'terminal' };

/* The rig (tests/helpers/sendQueueRig.ts) with the tab showing the
   recorded state `first`, or the screen `first`, after its writer's start,
   its prompt log taking each of Cowork's writes. */
async function rig(first: string | ScreenSnapshot): Promise<Rig> {
  const made = createRig(typeof first === 'string' ? (await fixtureScreen(first)).screen : first, { coworkWrites: true });
  made.hook('SessionStart', { source: 'startup' });
  return made;
}

/* Queues the Chat message while the menu shows, and checks it waits. */
async function queueWhileOpen(r: Rig): Promise<void> {
  const outcome = await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT });
  expect(outcome).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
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
   under the ask, which takes no answer until the box is sent or cleared.
   Cowork's Ctrl+U goes into that box, so the prompt log cuts Cowork's words
   at it, though the ask was open, and reads the box clear once the user
   answered the ask. */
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

  /* Words wider than a row of the box at 120 columns wrap onto more rows,
     and Claude Code's Ctrl+U deletes only the row the cursor is on, so
     Cowork presses once for each row, however many the words take, and the
     prompt log reads its presses as `edit`. Once the ask takes the box's
     place, the typing says its presses emptied the box, so the log drops
     Cowork's words and presses and reads the box clear once the user
     answered the ask. Claude Code wraps at spaces, so five URLs of 60
     characters take a row each, five rows for 304 characters that would
     fill three rows of 110, and so do five long paths in 318. */
  const TWO_ROWS = [
    'Reply with the single word QUEUED once the build finishes, and say nothing else about the build, its logs or', 'its tests.',
  ] as const;
  const THREE_ROWS = [
    TWO_ROWS[0],
    'its tests. Then list every change the release notes name for the send queue, and name each test that covers one',
    'of them, with the file it lives in.',
  ] as const;
  const URL_ROWS = [1, 2, 3, 4, 5].map((n) => `https://docs.example.com/cowork/releases/2026-12/note-${n}.html`);
  const PATH_ROWS = [
    'Read /home/dev/projects/cowork/src/main/factory/tray-send.test.ts,', '/home/dev/projects/cowork/src/main/factory/redirects.test.ts,',
    '/home/dev/projects/cowork/src/main/factory/agent-stop.test.ts,', '/home/dev/projects/cowork/src/main/factory/launcher.test.ts and',
    '/home/dev/projects/cowork/src/main/factory/send-queue.test.ts.',
  ];
  /* The ask's rows over the box that holds text, as tray-send.test.ts draws
     them. */
  const ASK_ROWS = [' Bash command', ' touch q4-ran.txt', ' Do you want to proceed?', '   1. Yes', '   2. No', '', '  Send or clear your message to answer · ctrl+s to stash', ''];
  it.each<[string, readonly string[]]>([
    ['two', TWO_ROWS],
    ['three', THREE_ROWS],
    ['five URL', URL_ROWS],
    ['five path', PATH_ROWS],
  ])('takes words that wrap over %s rows back out with a press for each row, and types once the user answered the ask', async (_count, rows) => {
    const words = rows.join(' ');
    const presses = rows.map(() => '\x15');
    const r = await rig('idle-empty');
    const cleared = await askOverTextScreen('cleared');
    const shownAs = (box: string) => (box === words ? rows.join('\n') : box);
    try {
      r.hook('PreToolUse', { toolName: 'Bash', toolUseId: 'toolu_1' });
      let phase: 'typing' | 'ask' | 'answered' = 'typing';
      let enterReads = 0;
      r.tab.drawn = (written) => {
        const box = written.slice(Math.max(written.lastIndexOf('\r'), written.lastIndexOf('\x15')) + 1).join('');
        if (phase === 'ask') {
          const left = rows.slice(0, rows.length - written.filter((data) => data === '\x15').length);
          return left.length > 0 ? transcriptScreen(ASK_ROWS, left.join('\n'), 120) : cleared;
        }
        /* The PermissionRequest hook comes a moment before the ask draws. */
        if (phase === 'typing' && box === words && (enterReads += 1) === 3) {
          r.hook('PermissionRequest', { toolName: 'Bash' });
          phase = 'ask';
        }
        return inputScreen(shownAs(box), 120);
      };
      const outcome = await r.queue.type({ sessionId: SESSION, box: 'dock', text: words });
      expect(outcome).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
      expect(r.tab.written).toEqual([words, ...presses]);
      expect(r.held()).toBe('held:input_not_clear');
      await r.clock.advance(SEND_QUEUE_POLL_MS * 3);
      expect(r.tab.written).toEqual([words, ...presses]);
      await r.key('\x1b');
      r.hook('Interrupt', DENIED);
      phase = 'answered';
      expect(await typedWithin(r, 3_000)).not.toBeNull();
      expect(r.tab.written).toEqual([words, ...presses, words, '\r']);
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
      await r.clock.advance(SEND_QUEUE_POLL_MS);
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
      await r.queue.act({ action: 'send_anyway', id: r.item()!.id });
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

/* Claude Code's own block cursor sits on the suggestion's first character,
   as one cell that isn't dim. The box is still empty, so the message types
   at once. The same character, typed by the user with the cursor on it,
   holds the message even when the prompt log saw no key. */
describe.each(BLOCK_CURSOR_RECORDINGS.map((recording) => [recording.name, recording] as const))(
  "a Chat message to a tab whose block cursor sits on the prompt suggestion, Claude Code %s",
  (_name, recording) => {
    it('types at once over the suggestion, and sends only the message', async () => {
      const r = await rig(await blockCursorScreen(recording, 'suggestion'));
      try {
        r.hook('Stop');
        const outcome = await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT });
        expect(outcome).not.toMatchObject({ kind: 'queued' });
        await r.clock.advance(SEND_QUEUE_POLL_MS);
        expect(r.tab.written.join('')).toBe(`${TEXT}\r`);
        expect(r.held()).toBe('left');
      } finally {
        r.queue.stop();
      }
    });

    it("holds the message over the suggestion's first character once typed, with the cursor on it and no key in the prompt log", async () => {
      const r = await rig(await blockCursorScreen(recording, 'home_first'));
      try {
        r.hook('Stop');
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
  },
);
