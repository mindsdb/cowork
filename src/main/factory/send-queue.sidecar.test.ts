import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import { fixtureScreen, transcriptScreen } from '../../../tests/helpers/claudeScreens';
import { codexComposerShowing, codexFixtureScreen, codexPastedText } from '../../../tests/helpers/codexScreens';
import { SESSION, createRig, typedWithin, type Rig } from '../../../tests/helpers/sendQueueRig';
import { IDLE_WRITER, WRITER_ANSWERS_FILE, type WriterRow } from '../../../tests/helpers/writerAnswers';
import type { TraySendIpcRequest } from '../../shared/factory-tray';
import type { ScreenSnapshot } from './claude-screen';
import { SEND_QUEUE_POLL_MS } from './send-queue';
import type { TypingHarness } from './terminal-typing';

/*
 * A message to a hosted agent through the real send queue, the real tray
 * typing and the real prompt log, over recorded screens, with the sidecar
 * answering by the table both repositories hold (writerAnswers.ts), for both
 * harnesses. So what desktop main posts of the screen meets what the sidecar
 * does with it. send-queue.draft.test.ts holds the same for a user's draft
 * under an open ask.
 */

const TEXT = 'run only the unit tests';
const TRAY_REQUEST: TraySendIpcRequest = { pageId: 'pg_1', notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12, number: 1 }], sendAnyway: false };
const WORKING: WriterRow = { ...IDLE_WRITER, state: 'working' };
const WAITS_ON_USER: WriterRow = { ...IDLE_WRITER, state: 'needs_you', blocking_asks: 1 };
/* The watch of a tab whose hooks don't run: Claude Code's agent list still
   tells of it, and a Codex tab's telemetry does. */
const NO_HOOKS: Readonly<Record<TypingHarness, Pick<WriterRow, 'watch_level' | 'watch_cause'>>> = {
  claude_code: { watch_level: 'agent_list', watch_cause: 'no_hooks' },
  codex_tab: { watch_level: 'telemetry', watch_cause: 'no_hooks' },
};

/* The words of Cowork's that sit in the box: those since its last Enter or
   Ctrl+U. */
function wordsIn(written: readonly string[]): string {
  return written.slice(Math.max(written.lastIndexOf('\r'), written.lastIndexOf('\x15')) + 1).join('');
}

interface Screens {
  readonly idle: ScreenSnapshot;
  readonly running: ScreenSnapshot;
  readonly menu: ScreenSnapshot;
  readonly dialog: ScreenSnapshot;
  /* The box with Cowork's words, while a turn runs or not. */
  readonly typed: (running: boolean) => (written: readonly string[]) => ScreenSnapshot;
}

async function screensOf(harness: TypingHarness): Promise<Screens> {
  if (harness === 'codex_tab') {
    const shot = async (label: string) => (await codexFixtureScreen(`main-120x40.ansi#${label}`)).screen;
    const [idle, running] = [await shot('idle-empty'), await shot('working-empty')];
    return {
      idle, running, menu: await shot('model-menu'), dialog: await shot('exec-approval'),
      typed: (runs) => (written) => (codexPastedText(written) === '' ? (runs ? running : idle) : codexComposerShowing(runs ? running : idle, codexPastedText(written))),
    };
  }
  const shot = async (label: string) => (await fixtureScreen(label)).screen;
  return {
    idle: await shot('idle-empty'), running: await shot('running-empty'), menu: await shot('slash-menu'), dialog: await shot('bash-dialog'),
    typed: (runs) => (written) => transcriptScreen(runs ? ['✶ Tinkering… (9s · ↓ 81 tokens)'] : [], wordsIn(written), 120),
  };
}

/* The rig with the tab showing `first` and the writer's Agents row at
   `agent`. A Claude Code tab whose hooks run reported its start. */
async function rigOf(harness: TypingHarness, screens: Screens, first: 'idle' | 'running' | 'menu' | 'dialog', agent: WriterRow): Promise<Rig> {
  const r = createRig(screens[first], { harness, coworkWrites: true, monotonic: true });
  if (harness === 'claude_code' && agent.watch_cause !== 'no_hooks') r.hook('SessionStart', { source: 'startup' });
  r.sidecar.agent = agent;
  r.tab.drawn = screens.typed(first === 'running');
  return r;
}

const sendText = (r: Rig) => r.queue.type({ sessionId: SESSION, box: 'chat_view', text: TEXT });

describe.each<[TypingHarness]>([['claude_code'], ['codex_tab']])("a message to a %s tab under the sidecar's own rule", (harness) => {
  it.each<[string, WriterRow, 'idle' | 'running', 'typed' | 'next_step']>([
    ['an open ask whose turn ended', { ...WAITS_ON_USER, idle_under_ask: true }, 'idle', 'typed'],
    ['an open ask whose turn runs', WAITS_ON_USER, 'running', 'next_step'],
    ['a background task', { ...IDLE_WRITER, state: 'waiting_outside' }, 'idle', 'typed'],
    ['a start', { ...IDLE_WRITER, state: 'starting', watch_level: 'none' }, 'idle', 'typed'],
    ['a watch below full', { ...IDLE_WRITER, ...NO_HOOKS[harness] }, 'idle', 'typed'],
    ['a usage limit whose reset time has passed', { ...IDLE_WRITER, state: 'limit_reached', limit: 'passed' }, 'idle', 'typed'],
    ['a running turn', WORKING, 'running', 'next_step'],
    ['a running turn the sidecar reads idle', IDLE_WRITER, 'running', 'next_step'],
  ])('types at once over a clear box with %s', async (_name, agent, turn, state) => {
    const screens = await screensOf(harness);
    const text = await rigOf(harness, screens, turn, agent);
    const tray = await rigOf(harness, screens, turn, agent);
    try {
      expect(await sendText(text)).toMatchObject({ kind: 'typed', state });
      expect(text.sidecar.posted).toEqual([{ session_id: SESSION, turn: turn === 'running' ? 'working' : 'idle', box: 'clear' }]);
      expect(text.tab.written.join('')).toContain(TEXT);
      expect(text.item()).toBeUndefined();
      expect(await tray.typing.send(TRAY_REQUEST)).toMatchObject({ kind: 'typed' });
      expect(tray.item()).toBeUndefined();
    } finally {
      text.queue.stop();
      tray.queue.stop();
    }
  });

  it.each<[string, WriterRow, 'menu' | 'dialog', 'input_not_clear' | 'needs_you']>([
    ['a menu over the box', IDLE_WRITER, 'menu', 'input_not_clear'],
    ["the agent's own dialog", WAITS_ON_USER, 'dialog', 'needs_you'],
  ])('waits under %s, which posts no clear box, and types once it closed', async (_name, agent, over, reason) => {
    const screens = await screensOf(harness);
    const r = await rigOf(harness, screens, over, agent);
    try {
      expect(await sendText(r)).toMatchObject({ kind: 'queued', reason });
      expect(r.sidecar.posted[0]?.box ?? null).toBeNull();
      await r.clock.advance(SEND_QUEUE_POLL_MS * 5);
      expect(r.held()).toBe(`held:${reason}`);
      expect(r.tab.written).toEqual([]);
      expect(await r.queue.act({ action: 'send_now', id: r.item()!.id })).not.toMatchObject({ kind: 'typed' });
      expect(r.tab.written).toEqual([]);
      /* The user closed it, and the sidecar's row hasn't moved yet. */
      r.tab.shown = screens.idle;
      expect(await typedWithin(r, SEND_QUEUE_POLL_MS * 20)).not.toBeNull();
      expect(r.held()).toBe('left');
    } finally {
      r.queue.stop();
    }
  });
});

/* A Claude Code permission dialog takes keys before it draws, and only the
   tool's PreToolUse hook warns of it. */
describe('a running turn in a tab whose hooks run nowhere', () => {
  const HOOKLESS: WriterRow = { ...IDLE_WRITER, ...NO_HOOKS.claude_code };

  it.each<[string, WriterRow]>([
    ['the sidecar knows of', { ...HOOKLESS, state: 'working' }], ['only the screen shows', HOOKLESS],
    ['that runs before the sidecar named the cause', { ...IDLE_WRITER, state: 'starting', watch_level: 'none' }],
  ])("holds a message to a Claude Code tab for a turn %s, and types it once the turn ended", async (_name, agent) => {
    const screens = await screensOf('claude_code');
    const r = await rigOf('claude_code', screens, 'running', agent);
    try {
      expect(await sendText(r)).toMatchObject({ kind: 'queued', reason: 'no_input_state' });
      await r.clock.advance(SEND_QUEUE_POLL_MS * 5);
      expect(r.held()).toBe('held:no_input_state');
      expect(r.tab.written).toEqual([]);
      r.tab.shown = screens.idle;
      r.tab.drawn = screens.typed(false);
      r.sidecar.agent = HOOKLESS;
      expect(await typedWithin(r, SEND_QUEUE_POLL_MS * 2)).not.toBeNull();
      expect(r.held()).toBe('left');
    } finally {
      r.queue.stop();
    }
  });

  it("holds one for a turn that only the agent list's fresh read shows", async () => {
    const screens = await screensOf('claude_code');
    const r = await rigOf('claude_code', screens, 'idle', HOOKLESS);
    /* Auto mode's footer shows no idle sign, so the screen can't tell. */
    const empty = transcriptScreen([], '', 120);
    r.tab.shown = { ...empty, rows: [...empty.rows.slice(0, -1), [{ text: '  ⏵⏵ auto mode on (shift+tab to cycle)', dim: true }]] };
    r.tab.listed = { seq: 1, at: new Date(r.clock.at).toISOString(), turnIndex: 1, harnessSessionId: 'h-1', status: 'busy', waitingFor: null };
    try {
      expect(await sendText(r)).toMatchObject({ kind: 'queued', reason: 'no_input_state' });
      expect(r.sidecar.posted).toEqual([{ session_id: SESSION, turn: null, box: 'clear' }]);
      expect(r.tab.written).toEqual([]);
      r.tab.listed = { ...r.tab.listed, seq: 2, status: 'idle' };
      expect(await typedWithin(r, SEND_QUEUE_POLL_MS * 2)).not.toBeNull();
    } finally {
      r.queue.stop();
    }
  });

  it("types the user's Send now into the turn", async () => {
    const r = await rigOf('claude_code', await screensOf('claude_code'), 'running', { ...HOOKLESS, state: 'working' });
    try {
      await sendText(r);
      expect(await r.queue.act({ action: 'send_now', id: r.item()!.id })).toMatchObject({ kind: 'typed', state: 'next_step' });
      expect(r.held()).toBe('left');
    } finally {
      r.queue.stop();
    }
  });

  /* The turn started after the item's last check, so its button still
     offers Send anyway. */
  it.each<[string, (r: Rig) => Promise<unknown>]>([
    ['text', sendText], ['tray', (r) => r.typing.send(TRAY_REQUEST)],
  ])("types the user's Send anyway of a %s send after their draft into the turn, at the first click", async (_name, send) => {
    const r = await rigOf('claude_code', await screensOf('claude_code'), 'idle', HOOKLESS);
    const drafted = (rows: readonly string[]) => (written: readonly string[]) => transcriptScreen(rows, `my draft${wordsIn(written)}`, 120);
    r.tab.shown = drafted([])([]);
    await r.key('my draft');
    try {
      expect(await send(r)).toMatchObject({ kind: 'queued', reason: 'unsent_text' });
      const running = drafted(['✶ Tinkering… (9s · ↓ 81 tokens)']);
      Object.assign(r.tab, { shown: running([]), drawn: running });
      r.sidecar.agent = { ...HOOKLESS, state: 'working' };
      const before = r.tab.written.length;
      expect(await r.queue.act({ action: 'send_anyway', id: r.item()!.id })).toMatchObject({ kind: 'typed', state: 'next_step' });
      expect(r.tab.written.length).toBeGreaterThan(before);
      expect(r.held()).toBe('left');
    } finally {
      r.queue.stop();
    }
  });

  it('types into a Codex tab, which reports its dialog before the dialog takes a key', async () => {
    const r = await rigOf('codex_tab', await screensOf('codex_tab'), 'running', { ...WORKING, ...NO_HOOKS.codex_tab });
    try {
      expect(await sendText(r)).toMatchObject({ kind: 'typed', state: 'next_step' });
    } finally {
      r.queue.stop();
    }
  });
});

describe("a tool call that holds Cowork's Enter past its bound", () => {
  it.each<[string, (r: Rig) => Promise<unknown>]>([['text', sendText], ['tray', (r) => r.typing.send(TRAY_REQUEST)]])(
    "queues the %s send again, types nothing while the call waits, and types it once the call ran", async (_name, send) => {
      const r = await rigOf('claude_code', await screensOf('claude_code'), 'running', WORKING);
      r.hook('PreToolUse', { toolName: 'Bash', toolUseId: 'toolu_1' });
      try {
        expect(await send(r)).toMatchObject({ kind: 'queued', reason: 'input_not_clear' });
        const { length } = r.tab.written;
        expect(r.tab.written.at(-1)).toBe('\x15');
        expect(r.tab.written).not.toContain('\r');
        const asked = r.sidecar.posted.length;
        await r.clock.advance(SEND_QUEUE_POLL_MS * 30);
        expect(r.held()).toBe('held:input_not_clear');
        expect(r.item()).toMatchObject({ screen: 'tool_waits' });
        expect([r.tab.written.length, r.sidecar.posted.length]).toEqual([length, asked]);
        r.hook('PostToolUse', { toolName: 'Bash', toolUseId: 'toolu_1' });
        expect(await typedWithin(r, SEND_QUEUE_POLL_MS * 2)).not.toBeNull();
        expect(r.held()).toBe('left');
      } finally {
        r.queue.stop();
      }
    },
  );
});

/* scripts/factory_paired_contract.py names a cowork-server checkout, so the
   paired check fails where one side's copy of the table moves alone. */
it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)("holds the same table of answers as the paired sidecar's tests", () => {
  const theirs = readFileSync(join(process.env.FACTORY_SIDECAR_CHECKOUT!, 'tests', 'factory', 'fixtures', 'writer-answers.json'), 'utf8');
  expect(readFileSync(WRITER_ANSWERS_FILE, 'utf8')).toBe(theirs);
});
