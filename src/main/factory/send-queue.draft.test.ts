import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import { promptDigest } from '../../shared/claude-submit-text';
import type { TraySendIpcRequest } from '../../shared/factory-tray';
import { askOverTextScreen, fixtureScreen, inputScreen } from '../../../tests/helpers/claudeScreens';
import { codexComposerShowing, codexFixtureScreen, codexPastedText } from '../../../tests/helpers/codexScreens';
import { SESSION, TRAY_TEXT, createRig, type Rig } from '../../../tests/helpers/sendQueueRig';
import { IDLE_WRITER, type WriterRow } from '../../../tests/helpers/writerAnswers';
import type { ScreenSnapshot } from './claude-screen';
import { SEND_QUEUE_INPUT_RECHECK_MS, SEND_QUEUE_POLL_MS } from './send-queue';
import type { TypingHarness } from './terminal-typing';

/*
 * The user's unsent draft in the writer's tab, through the real prompt log
 * (redirects.ts), the real tray typing (tray-send.ts) and the real send
 * queue, in both harnesses, while the sidecar has the writer's ask open.
 * The posted screen shows text and nothing over the box, so the sidecar
 * releases the message and desktop main holds it for the draft, where the
 * window offers Send anyway. A held item keeps one reason from check to
 * check, and asks the sidecar no more than once per
 * SEND_QUEUE_INPUT_RECHECK_MS.
 */

const TEXT = 'run only the unit tests';
const DRAFT = 'use the staging key';
const WINDOW_MS = SEND_QUEUE_INPUT_RECHECK_MS * 4;
/* The writer's ask is open while its turn reads idle. */
const ASKING: WriterRow = { ...IDLE_WRITER, blocking_asks: 1 };

interface Tab {
  /* The tab with the user's draft in its box, and Cowork's words after it. */
  readonly draft: ScreenSnapshot;
  readonly drawn: (written: readonly string[]) => ScreenSnapshot;
  /* A dialog in the box's place. */
  readonly ask: ScreenSnapshot;
}

async function tabOf(harness: TypingHarness): Promise<Tab> {
  if (harness === 'codex_tab') {
    const idle = (await codexFixtureScreen('main-120x40.ansi#idle-empty')).screen;
    const showing = (text: string) => (text === '' ? idle : codexComposerShowing(idle, text));
    return {
      draft: showing(DRAFT), ask: (await codexFixtureScreen('main-120x40.ansi#exec-approval')).screen,
      drawn: (written) => showing(written.includes('\r') ? '' : DRAFT + codexPastedText(written)),
    };
  }
  return {
    draft: inputScreen(DRAFT, 120), ask: (await fixtureScreen('bash-dialog')).screen,
    drawn: (written) => inputScreen(written.includes('\r') ? '' : DRAFT + written.join(''), 120),
  };
}

/* A rig whose user typed a draft that shows in the tab, with the writer's
   ask open at the sidecar. */
async function draftRig(harness: TypingHarness): Promise<{ readonly r: Rig; readonly tab: Tab }> {
  const tab = await tabOf(harness);
  const r = createRig(tab.draft, { harness, coworkWrites: true, monotonic: true });
  r.hook('SessionStart', { source: 'startup' });
  await r.key(DRAFT);
  r.sidecar.agent = ASKING;
  r.tab.drawn = tab.drawn;
  return { r, tab };
}

/* Runs the queue's checks for `ms` and answers each hold the first item
   showed, in order, without repeats of the one before. */
async function holdsOver(r: Rig, ms: number): Promise<string[]> {
  const shown = [r.held()];
  const until = r.clock.at + ms;
  while (r.clock.at < until) {
    await r.clock.advance(SEND_QUEUE_POLL_MS / 2);
    if (r.held() !== shown[shown.length - 1]) shown.push(r.held());
  }
  return shown;
}

/* What the sidecar was asked while the queue's checks ran for WINDOW_MS. */
async function askedOver(r: Rig): Promise<{ readonly holds: string[]; readonly asked: number }> {
  const before = r.sidecar.posted.length;
  const holds = await holdsOver(r, WINDOW_MS);
  return { holds, asked: r.sidecar.posted.length - before };
}

const RECHECKS = WINDOW_MS / SEND_QUEUE_INPUT_RECHECK_MS;

const TRAY_REQUEST: TraySendIpcRequest = { pageId: 'pg_1', notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12, number: 1 }], sendAnyway: false };

describe.each<[TypingHarness]>([['claude_code'], ['codex_tab']])("the user's draft in a %s tab under an open ask", (harness) => {
  it('holds a new text send as unsent text from check to check, and types it on Send anyway', async () => {
    const { r } = await draftRig(harness);
    try {
      expect(await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT })).toMatchObject({ kind: 'queued', reason: 'unsent_text' });
      expect(r.sidecar.posted[0]?.box).toBe('text');
      const { holds, asked } = await askedOver(r);
      expect(holds).toEqual(['held:unsent_text']);
      expect(asked).toBeLessThanOrEqual(RECHECKS);
      expect(r.tab.written).toEqual([]);
      expect(await r.queue.act({ action: 'send_anyway', id: r.item()!.id })).toMatchObject({ kind: 'typed' });
      expect(r.tab.written.join('')).toContain(TEXT);
      expect(r.item()).toBeUndefined();
    } finally {
      r.queue.stop();
    }
  });

  it('turns a queued text into unsent text once the ask closes over the draft, and keeps it there', async () => {
    const { r, tab } = await draftRig(harness);
    try {
      r.tab.shown = tab.ask;
      expect(await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT })).toMatchObject({ kind: 'queued', reason: 'needs_you' });
      expect(await holdsOver(r, SEND_QUEUE_POLL_MS * 4)).toEqual(['held:needs_you']);
      r.tab.shown = tab.draft;
      expect(await holdsOver(r, SEND_QUEUE_POLL_MS * 4)).toEqual(['held:needs_you', 'held:unsent_text']);
      const { holds, asked } = await askedOver(r);
      expect(holds).toEqual(['held:unsent_text']);
      expect(asked).toBeLessThanOrEqual(RECHECKS);
      expect(await r.queue.act({ action: 'send_anyway', id: r.item()!.id })).toMatchObject({ kind: 'typed' });
    } finally {
      r.queue.stop();
    }
  });

  it('holds a tray send as unsent text from check to check, and types it on Send anyway', async () => {
    const { r } = await draftRig(harness);
    try {
      expect(await r.typing.send(TRAY_REQUEST)).toMatchObject({ kind: 'queued', reason: 'unsent_text' });
      const { holds, asked } = await askedOver(r);
      expect(holds).toEqual(['held:unsent_text']);
      expect(asked).toBeLessThanOrEqual(RECHECKS);
      expect(r.tab.written).toEqual([]);
      expect(await r.queue.act({ action: 'send_anyway', id: 'ts_1' })).toMatchObject({ kind: 'typed' });
      expect(r.tab.written.join('')).toContain(TRAY_TEXT);
    } finally {
      r.queue.stop();
    }
  });

  it('types a held text without Send anyway once the user clears the draft', async () => {
    const { r } = await draftRig(harness);
    try {
      expect(await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT })).toMatchObject({ reason: 'unsent_text' });
      const empty = r.tab.drawn!(['\r']);
      await r.key('\x15');
      r.tab.shown = empty;
      r.tab.drawn = (written) => (written.includes('\r') ? empty
        : harness === 'codex_tab' ? codexComposerShowing(empty, codexPastedText(written)) : inputScreen(written.join(''), 120));
      expect(await holdsOver(r, SEND_QUEUE_POLL_MS * 4)).toEqual(['held:unsent_text', 'left']);
      expect(r.tab.written.join('')).toContain(TEXT);
    } finally {
      r.queue.stop();
    }
  });
});

/* A Codex tab's composer stands for its prompt, so only a Claude Code tab's
   screen and prompt log can disagree. */
describe('a Claude Code tab whose screen and prompt log disagree', () => {
  it('keeps a message as input_not_clear where the screen shows text the prompt log never saw', async () => {
    const r = createRig(inputScreen(DRAFT, 120), { coworkWrites: true, monotonic: true });
    r.hook('SessionStart', { source: 'startup' });
    try {
      expect(await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT })).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
      const { holds, asked } = await askedOver(r);
      expect(holds).toEqual(['held:input_not_clear']);
      expect(asked).toBeLessThanOrEqual(RECHECKS);
      expect(r.tab.written).toEqual([]);
    } finally {
      r.queue.stop();
    }
  });

  it('keeps a message as unsent text where the prompt log reads a draft the screen shows none of', async () => {
    const r = createRig(inputScreen('', 120), { coworkWrites: true, monotonic: true });
    r.hook('SessionStart', { source: 'startup' });
    await r.key(DRAFT);
    try {
      expect(await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT })).toMatchObject({ kind: 'queued', reason: 'unsent_text' });
      const { holds, asked } = await askedOver(r);
      expect(holds).toEqual(['held:unsent_text']);
      expect(asked).toBeLessThanOrEqual(RECHECKS);
      expect(r.tab.written).toEqual([]);
    } finally {
      r.queue.stop();
    }
  });

  /* The user submits a prompt, presses Esc once its turn ended and types a
     draft. Only the sidecar's recent prompts confirm that Enter, so without
     them the Esc may have put the prompt back. */
  it.each([['before the message', false], ['while a dialog holds the message', true]])(
    'keeps a draft typed after a prompt and an Esc as unsent text, typed %s', async (_name, queuedFirst) => {
      const { ask } = await tabOf('claude_code');
      const r = createRig(queuedFirst ? ask : inputScreen(DRAFT, 120), { coworkWrites: true, monotonic: true });
      r.hook('SessionStart', { source: 'startup' });
      const send = () => r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT });
      try {
        if (queuedFirst) {
          expect(await send()).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
          await r.clock.advance(SEND_QUEUE_POLL_MS * 2);
        }
        await r.key('go on');
        await r.clock.advance(100);
        await r.key('\r');
        r.sidecar.recentPrompts = [{ at: new Date(r.clock.at + 40).toISOString(), digest: promptDigest('go on'), queued: false, drained_at: null }];
        r.hook('UserPromptSubmit');
        await r.clock.advance(2_000);
        r.hook('Stop');
        await r.clock.advance(2_000);
        await r.key('\x1b');
        await r.clock.advance(2_000);
        await r.key(DRAFT);
        r.tab.shown = inputScreen(DRAFT, 120);
        if (queuedFirst) await r.clock.advance(SEND_QUEUE_INPUT_RECHECK_MS + SEND_QUEUE_POLL_MS);
        else await send();
        expect(r.held()).toBe('held:unsent_text');
        const { holds, asked } = await askedOver(r);
        expect(holds).toEqual(['held:unsent_text']);
        expect(asked).toBeLessThanOrEqual(RECHECKS);
        expect(r.tab.written).toEqual([]);
      } finally {
        r.queue.stop();
      }
    },
  );

  it('holds a message for a dialog over the draft as the ask, and offers Send anyway only once it closes', async () => {
    const r = createRig(await askOverTextScreen('words'), { coworkWrites: true, monotonic: true });
    r.hook('SessionStart', { source: 'startup' });
    r.sidecar.agent = ASKING;
    await r.key(DRAFT);
    try {
      expect(await r.queue.type({ sessionId: SESSION, box: 'dock', text: TEXT })).toMatchObject({ kind: 'queued', reason: 'needs_you' });
      expect(await holdsOver(r, WINDOW_MS)).toEqual(['held:needs_you']);
      r.tab.shown = inputScreen(DRAFT, 120);
      expect(await holdsOver(r, SEND_QUEUE_POLL_MS * 4)).toEqual(['held:needs_you', 'held:unsent_text']);
    } finally {
      r.queue.stop();
    }
  });
});
