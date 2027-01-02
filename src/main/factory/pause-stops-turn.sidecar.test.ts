import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../server-process', () => ({ getServerOrigin: () => 'http://127.0.0.1:26866' }));

import { WRAP_UP_TEXT } from '../../shared/factory-contract';
import { createAgentStops, type ClaudeAgentRead, type StopTerminal } from './agent-stop';
import { CODEX_STOP_COMMAND } from './codex-args';
import { createTypingTurns } from './tray-send';

/*
 * A Pause in the middle of a turn, through desktop main's real stop code and
 * the paired sidecar's real stop routes, events and rows, for each kind of
 * agent. The key goes to the running turn at the click, and the agent is asked
 * for its note once that turn ended, whether the turn's end or the key's
 * receipt reaches the sidecar first. A sidecar or a desktop from before this
 * change sends nothing until the turn ends by itself.
 *
 * The test plays the harness: it holds the terminal, the agent list's row and
 * the cancel route, and reports each turn's start and end.
 */

const SIDECAR = process.env.FACTORY_SIDECAR_CHECKOUT;
type Harness = 'claude_code' | 'codex_tab' | 'codex_engine' | 'anton';
type Order = 'the end first' | 'the receipt first';

/* One JSON request a line, and one JSON answer a line in the same order. */
const SIDECAR_LINES = [
  'import json, os, sys',
  'from fastapi.testclient import TestClient',
  'from sqlmodel import Session, create_engine',
  'from cowork import app_secret',
  'from cowork.factory import events',
  'from cowork.factory.event_stream import append_event',
  'from cowork.factory.lineage import run_factory_migrations',
  'from cowork.factory.models import FactorySessionRow',
  'from cowork.server import create_app',
  'from tests._launch_handoff import GOOD, SECRET, TOKEN',
  'uri = os.environ["DATABASE_URI"]',
  'app_secret._handoff = app_secret.LaunchHandoff(**GOOD)',
  'run_factory_migrations(db_uri=uri)',
  'client = TestClient(create_app(), base_url="http://127.0.0.1", client=("127.0.0.1", 3456))',
  'headers = {"Authorization": f"Bearer {TOKEN}", app_secret.HEADER: SECRET}',
  'def answer(ask):',
  '    if "path" in ask:',
  '        reply = client.post(ask["path"], headers=headers, json=ask["body"])',
  '        return {"status": reply.status_code, "text": reply.text}',
  '    if "event" in ask:',
  '        kind = getattr(events, ask["event"])',
  '        source = events.STREAM_SOURCES.get(ask["harness"], "hook")',
  '        fields = dict(user_id="owner", project_id="project", session_id=ask["session"], harness=ask["harness"])',
  '        fields.update({"source": "launcher"} if ask["event"] == "SessionLaunching" else',
  '                      {} if ask["event"] == "ResumeCardWritten" else {"source": source, "harness_session_id": "conversation"})',
  '        append_event(db_uri=uri, event=kind.model_validate({"kind": kind.model_fields["kind"].default, **fields, "data": ask["data"]}))',
  '        return {}',
  '    with Session(create_engine(uri)) as db:',
  '        return db.get(FactorySessionRow, ask["session"]).projection',
  'print(json.dumps("ready"), flush=True)',
  'for line in sys.stdin:',
  '    print(json.dumps(answer(json.loads(line))), flush=True)',
];

let child: ChildProcessWithoutNullStreams | undefined;
let home: string | undefined;
let stderr = '';
const waiting: { resolve: (reply: unknown) => void; reject: (error: Error) => void }[] = [];

function nextLine<T>(): Promise<T> {
  return new Promise<T>((resolve, reject) => waiting.push({ resolve: resolve as (reply: unknown) => void, reject }));
}

function ask<T>(request: unknown): Promise<T> {
  const reply = nextLine<T>();
  child!.stdin.write(JSON.stringify(request) + '\n');
  return reply;
}

interface Row { state: string; line_code: string }

/* One agent inside its first turn, and what Cowork did to it. */
class Agent {
  readonly did: string[] = [];
  private turn = 1;
  private seq = 1;
  private status: 'busy' | 'idle' = 'busy';

  constructor(readonly session: string, readonly harness: Harness, readonly order: Order) {}

  event(event: string, data: Record<string, unknown>) {
    return ask({ event, session: this.session, harness: this.harness, data });
  }

  async start() {
    await this.event('SessionLaunching', { name: this.session, mode: 'manual', flow_agent: 'build',
      ...(this.harness === 'claude_code' && { launch_mode: 'own_login' }) });
    await this.starts('user', 'Run the login test 50 times');
  }

  starts(openedBy: 'user' | 'wrap_up', prompt: string) {
    const stream = this.harness === 'codex_engine' || this.harness === 'anton';
    return this.event('TurnStarted', { turn_index: this.turn, opened_by: openedBy, prompt,
      ...(stream && { engine_turn_id: `native-${this.session}-${this.turn}` }) });
  }

  async ends(reason: 'interrupt' | 'stop') {
    this.status = 'idle';
    await this.event('TurnEnded', { turn_index: this.turn, reason });
  }

  /* What the key does: it ends the turn, here before its receipt goes out. */
  async key(name: string) {
    this.did.push(name);
    if (this.order === 'the end first') await this.ends('interrupt');
  }

  listed(): ClaudeAgentRead {
    return { seq: ++this.seq, turnIndex: this.turn, harnessSessionId: 'conversation', at: new Date().toISOString(), status: this.status, waitingFor: null };
  }

  async writesItsNote() {
    this.turn++;
    this.status = 'busy';
    await this.starts('wrap_up', WRAP_UP_TEXT);
    await this.event('ResumeCardWritten', { page_id: 'page-1', version: 1 });
    await this.ends('stop');
  }

  async reads() {
    const { state, line_code } = await ask<Row>({ session: this.session });
    return [state, line_code];
  }
}

function desktopFor(agent: Agent) {
  const tab = agent.harness === 'claude_code' || agent.harness === 'codex_tab' ? agent.harness : null;
  const press = async (key: string) => { await agent.key(key); return { writtenAt: new Date().toISOString() }; };
  const terminal: StopTerminal | null = tab && {
    harness: tab, ownTexts: [], waitOutLastKey: async () => undefined,
    writeKey: press, stopTurn: () => press('escape'),
    typePrompt: async (text) => { agent.did.push(text); return { kind: 'entered', writtenAt: new Date().toISOString() }; },
    endCommands: async () => { agent.did.push(CODEX_STOP_COMMAND); return { kind: 'entered', writtenAt: new Date().toISOString() }; },
  };
  const unused = () => { throw new Error('A Pause ends no process'); };
  return createAgentStops({
    connect: () => ({ origin: 'http://sidecar', headers: {}, generation: '1', storeKey: 'store', current: () => true }),
    terminal: () => terminal, claudeRow: () => agent.listed(), typingTurns: createTypingTurns(),
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      const body: unknown = JSON.parse(String(init?.body ?? '{}'));
      if (path.endsWith('/cancel')) { await agent.key('cancel'); return Response.json({ ok: true, status: 'stopping' }); }
      const { status, text } = await ask<{ status: number; text: string }>({ path, body });
      return new Response(status === 204 ? null : text, { status });
    },
    releaseStoppedWriter: unused, endClosedAgent: unused, endStopped: unused, endCoordinator: unused,
  });
}

describe.skipIf(!SIDECAR)('a Pause in the middle of a turn, with the paired sidecar', () => {
  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), 'pause-stops-turn-'));
    child = spawn('uv', ['run', '--locked', '--inexact', '--directory', SIDECAR!, 'python', '-c', SIDECAR_LINES.join('\n')], {
      env: { ...process.env, COWORK_HOME: home, DATABASE_URI: `sqlite:///${join(home, 'cowork.db')}`, COWORK_TENANCY_MODE: 'local',
        COWORK_REQUIRE_AUTH: 'true', COWORK_FACTORY_OWNER_USER_ID: 'owner' },
    });
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk).slice(-4000); });
    child.on('exit', (code) => { for (const { reject } of waiting.splice(0)) reject(new Error(`The sidecar ended with ${code}: ${stderr}`)); });
    createInterface({ input: child.stdout }).on('line', (line) => { waiting.shift()?.resolve(JSON.parse(line)); });
    expect(await nextLine()).toBe('ready');
  }, 90_000);

  afterAll(async () => {
    if (child && child.exitCode === null) {
      const ended = new Promise(resolve => child!.once('exit', resolve));
      child.stdin.end();
      await ended;
    }
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it.each<[Harness, Order]>([
    ['claude_code', 'the end first'], ['claude_code', 'the receipt first'], ['codex_tab', 'the end first'], ['codex_tab', 'the receipt first'],
    ['codex_engine', 'the end first'], ['codex_engine', 'the receipt first'], ['anton', 'the end first'], ['anton', 'the receipt first'],
  ])('stops the turn of a %s agent at once, then asks for its note, with %s', async (harness, order) => {
    const agent = new Agent(`${harness}-${order.split(' ')[1]}`, harness, order);
    const stops = desktopFor(agent);
    const key = harness === 'claude_code' || harness === 'codex_tab' ? 'escape' : 'cancel';
    try {
      await agent.start();
      await stops.stop(agent.session);
      expect(agent.did).toEqual([key]);
      if (order === 'the receipt first') {
        expect(await agent.reads()).toEqual(['stopping', 'stopping_turn']);
        await agent.ends('interrupt');
      }
      expect(await agent.reads()).toEqual(['stopping', 'stopping_wrap_up']);
      /* The sidecar itself gives a stream's agent the text, so desktop main types none there. Codex's Esc leaves the
         turn's commands running, so Cowork ends them before it asks for the note. */
      const typed = key === 'cancel' ? [] : harness === 'codex_tab' ? [CODEX_STOP_COMMAND, WRAP_UP_TEXT] : [WRAP_UP_TEXT];
      if (typed.length > 0) {
        await stops.ready();
        await vi.waitFor(() => expect(agent.did).toEqual([key, ...typed]));
        await stops.ready();
      }
      await agent.writesItsNote();
      expect(await agent.reads()).toEqual(['stopped', 'stopped_wrote_note']);
      expect(agent.did).toEqual([key, ...typed]);
    } finally {
      stops.clear();
    }
  }, 30_000);
});
