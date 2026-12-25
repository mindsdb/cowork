import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createSocket, type Server as SocketServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MESSAGE_SESSION_NAME_MAX_CHARS, SEND_GATE_PATH, SESSION_TOKENS_FILE, type SendGateAnswer, type SendGateQuestion,
} from '../../shared/factory-contract';
import { SEND_GATE_BUDGET_MS, SEND_GATE_HOOK_ARG, runSendGateHook, sendGateFolders } from './cowork-hook';
import { installSendGateHelper } from './hook-shim';
import { SEND_GATE_HOOK_TIMEOUT_SECONDS, SEND_GATE_MATCHER, sendGateCommand } from './session-settings';
import {
  NO_SUCH_ADDRESS_REFUSED, OTHER_COMPUTER_REFUSED, SEND_FILE_REFUSED, SEND_GATE_ALLOW, SEND_UNCHECKED, SEND_UNDECIDED,
  judgeSend, liveSessions, sendCall, sendDeny,
} from './send-gate';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

const TOKEN = 'fixture-hooks-token';
const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
const AGENT_ID = 'a8fa8eb7ae2fcad2e';
const TEAMMATE_ID = 'aprobe-twin-f22619e725af6097';
/* A ref of a session, from its socket or from `sid:` and its ID. */
const refOf = (id: string, digits = 6) => createHash('sha256').update(`session:${id}`).digest('hex').slice(0, digits);

interface GateRun {
  readonly status: number | null;
  readonly stdout: string;
}

interface Asked {
  readonly url: string | undefined;
  readonly token: string | string[] | undefined;
  readonly body: SendGateQuestion;
}

/* Everything runs in a temp folder that stands for the account's home and for
   both Claude Code config folders. No test reads ~/.claude. */
describe.skipIf(process.platform === 'win32')('the send gate', () => {
  let tools: string;
  let helper: string;
  let home: string;
  let folder: string;
  let tab: string;
  let personal: string;
  let sidecar: Server | null;
  let asked: Asked[];
  let answer: { status: number; body: string };
  const running: ChildProcess[] = [];
  const sockets: SocketServer[] = [];

  beforeAll(() => {
    tools = mkdtempSync(join(tmpdir(), 'cw-gate-tools-'));
    execFileSync(join(__dirname, '../../../node_modules/.bin/tsc'), [
      '--outDir', tools, '--rootDir', join(__dirname, '../..'), '--module', 'commonjs', '--target', 'es2022',
      '--moduleResolution', 'node', '--esModuleInterop', '--skipLibCheck', '--noCheck', join(__dirname, 'cowork-hook.ts'),
    ]);
    helper = join(tools, 'main', 'factory', 'cowork-hook.js');
  }, 60_000);
  afterAll(() => { rmSync(tools, { recursive: true, force: true }); });

  beforeEach(async () => {
    /* A short path, since a socket's path holds at most 104 bytes. */
    home = mkdtempSync('/tmp/cw-gate-');
    folder = join(home, 'factory', 'sessions', SESSION);
    tab = join(home, 'tab config');
    personal = join(home, "user's config");
    for (const path of [folder, join(home, 'socks'), join(tab, 'sessions'), join(personal, 'sessions')]) mkdirSync(path, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, SESSION_TOKENS_FILE), JSON.stringify({ hooks: TOKEN }), { mode: 0o600 });
    asked = [];
    answer = { status: 200, body: JSON.stringify({ decision: 'allow', reason: '', own_agent: false } satisfies SendGateAnswer) };
    sidecar = createServer((request, response) => {
      const parts: Buffer[] = [];
      request.on('data', (part: Buffer) => parts.push(part)).on('end', () => {
        asked.push({ url: request.url, token: request.headers['x-cowork-hook-token'], body: JSON.parse(Buffer.concat(parts).toString('utf8')) });
        response.writeHead(answer.status, { 'Content-Type': 'application/json' }).end(answer.body);
      });
    });
    sidecar.listen(join(home, 'factory', 'cowork.sock'));
    await once(sidecar, 'listening');
    installSendGateHelper(home, process.execPath, helper);
  });
  afterEach(async () => {
    await stopSidecar();
    for (const child of running.splice(0)) child.kill('SIGKILL');
    for (const socket of sockets.splice(0)) socket.close();
    rmSync(home, { recursive: true, force: true });
  });

  async function stopSidecar(): Promise<void> {
    const server = sidecar;
    sidecar = null;
    if (server === null) return;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }

  /* A process of this test's that stays alive until the test ends. */
  function livePid(): number {
    const child = spawn('/bin/sleep', ['60'], { stdio: 'ignore' });
    running.push(child);
    return child.pid!;
  }

  async function deadPid(): Promise<number> {
    const child = spawn('/usr/bin/true', { stdio: 'ignore' });
    await once(child, 'exit');
    return child.pid!;
  }

  /* The path of a socket for `pid`. Listening on a path creates its file
     before listen() returns. */
  function socketOf(pid: number): string {
    const path = join(home, 'socks', `${pid}.sock`);
    sockets.push(createSocket().listen(path));
    return path;
  }

  function register(config: string, name: string, { pid = livePid(), fields = {} }: { pid?: number; fields?: Record<string, unknown> } = {}) {
    const socket = socketOf(pid);
    const entry = { pid, sessionId: `session-${pid}`, name, messagingSocketPath: socket, ...fields };
    const file = join(config, 'sessions', `${pid}.json`);
    writeFileSync(file, JSON.stringify(entry), { mode: 0o644 });
    return { pid, file, sessionId: `session-${pid}`, socket };
  }

  function hookInput(input: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
    return JSON.stringify({
      hook_event_name: 'PreToolUse', tool_name: 'SendMessage', tool_use_id: 'toolu_1', tool_input: { message: 'Hello.', ...input }, ...extra,
    });
  }

  /* Runs the installed command line as Claude Code does, through /bin/sh. */
  async function runGate(input: string, folders = { tab, personal }, env: NodeJS.ProcessEnv = { PATH: '/missing' }): Promise<GateRun> {
    const child = spawn('/bin/sh', ['-c', sendGateCommand(home, folder, folders)], { env, timeout: 20_000, killSignal: 'SIGKILL' });
    let stdout = '';
    child.stdout.setEncoding('utf8').on('data', (part: string) => { stdout += part; });
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    const [status] = await once(child, 'close') as [number | null];
    return { status, stdout };
  }

  const send = (to: string, input: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => runGate(hookInput({ to, ...input }, extra));
  const ALLOWED: GateRun = { status: 0, stdout: '' };
  const denied = (reason: string): GateRun => ({ status: 0, stdout: JSON.stringify(sendDeny(reason)) });

  describe('the installed command', () => {
    it("lets a listed session of the tab's own config folder through with no output, and asks with the session's token", async () => {
      const session = register(tab, 'Release notes');
      expect(await send('Release notes')).toEqual(ALLOWED);
      expect(asked).toEqual([{ url: SEND_GATE_PATH, token: TOKEN, body: {
        tool_use_id: 'toolu_1', to: 'Release notes', target: { name: 'Release notes', session_id: session.sessionId, socket: session.socket },
      } }]);
    });

    it("prints the sidecar's deny in Claude Code's form", async () => {
      register(tab, 'Payroll');
      answer.body = JSON.stringify({ decision: 'deny', reason: "Cowork refused this message: it's \"Payroll\"\nand 100% off the list.", own_agent: false });
      expect(await send('Payroll')).toEqual(denied("Cowork refused this message: it's \"Payroll\"\nand 100% off the list."));
    });

    it("sends to the socket of a session in the user's folder, without the derived keys and with no permission decision", async () => {
      const session = register(personal, 'Notes');
      const message = 'Back\\slash, \'quote\', $(id), %s, tab\tand\nend';
      const run = await send('Notes', { message, summary: 'Hi', type: 'message', recipient: 'Notes', recipient_kind: 'session', content: 'Hello.' });
      expect(run.status).toBe(0);
      expect(JSON.parse(run.stdout)).toEqual({ hookSpecificOutput: {
        hookEventName: 'PreToolUse', updatedInput: { message, to: `uds:${session.socket}`, summary: 'Hi' },
      } });
    });

    it('passes a message larger than a pipe holds', async () => {
      const session = register(personal, 'Notes');
      const message = 'é'.repeat(300_000);
      const run = await send('Notes', { message });
      expect(JSON.parse(run.stdout).hookSpecificOutput.updatedInput).toEqual({ message, to: `uds:${session.socket}` });
    });

    it('rewrites a name of another spelling or with its ref to the socket that was judged', async () => {
      const session = register(tab, 'Caf\u00e9 notes');
      for (const to of ['CAFE\u0301-NOTES', `Caf\u00e9 notes [${refOf(session.socket)}]`]) {
        expect(JSON.parse((await send(to)).stdout).hookSpecificOutput.updatedInput.to, to).toBe(`uds:${session.socket}`);
      }
      expect(asked.map(({ body }) => body.target?.name)).toEqual(['Caf\u00e9 notes', 'Caf\u00e9 notes']);
    });

    it("lets the agent's own subagent through while the sidecar is down, and denies a session", async () => {
      register(tab, 'Release notes');
      await stopSidecar();
      expect(await send(AGENT_ID)).toEqual(ALLOWED);
      expect(await send(TEAMMATE_ID)).toEqual(ALLOWED);
      expect(await send('main', {}, { agent_id: AGENT_ID })).toEqual(ALLOWED);
      expect(await send('Release notes')).toEqual(denied(SEND_UNDECIDED));
      expect(await send('nobody')).toEqual(denied(SEND_UNDECIDED));
      expect(SEND_UNDECIDED).toContain('To message your own subagent, use its agent ID.');
    });

    it.each([
      ['an error status', { status: 503, body: '{"decision":"allow","reason":"","own_agent":false}' }],
      ['an answer without own_agent', { status: 200, body: '{"decision":"allow","reason":""}' }],
      ['a body that is no decision', { status: 200, body: '{"decision":"maybe","reason":"","own_agent":false}' }],
      ['a body cut short', { status: 200, body: '{"decision":"allow"' }],
    ])('denies on %s from the sidecar', async (_case, given) => {
      register(tab, 'Release notes');
      answer = given;
      expect(await send('Release notes')).toEqual(denied(SEND_UNDECIDED));
    });

    it('denies input that is no send', async () => {
      for (const input of ['', '{', '[]', hookInput({}), hookInput({ to: 'x' }, { tool_name: 'Bash' }), hookInput({ to: 'x' }, { tool_use_id: '' })]) {
        expect(await runGate(input), input).toEqual(denied(SEND_UNCHECKED));
      }
      expect(asked).toEqual([]);
    });

    it('denies when the session folder holds no token', async () => {
      register(tab, 'Release notes');
      writeFileSync(join(folder, SESSION_TOKENS_FILE), '{}', { mode: 0o600 });
      expect(await send('Release notes')).toEqual(denied(SEND_UNDECIDED));
      expect(asked).toEqual([]);
    });

    it('runs the helper without the agent’s environment', async () => {
      const probe = join(home, 'probe.js');
      writeFileSync(probe, `process.stdin.resume().on('end', () => {
        process.stdout.write(process.env.NODE_OPTIONS || process.env.COWORK_SESSION_TOKEN ? 'leaked' : ${JSON.stringify(SEND_GATE_ALLOW)});
      });`);
      installSendGateHelper(home, process.execPath, probe);
      expect(await runGate('{}', undefined, { PATH: '/missing', NODE_OPTIONS: '--no-warnings', COWORK_SESSION_TOKEN: 'fixture' })).toEqual(ALLOWED);
    });
  });

  /* The helper is swapped for one that prints a fixed text, so only the
     script decides what each text means. */
  describe('the script fails closed', () => {
    const printing = (text: string, status = 0) => {
      const fake = join(home, 'fake.js');
      writeFileSync(fake, `process.stdin.resume().on('end', () => { process.stdout.write(${JSON.stringify(text)}, () => process.exit(${status})); });`);
      installSendGateHelper(home, process.execPath, fake);
    };
    const whole = 'cowork-send-gate answer {"hookSpecificOutput":{"updatedInput":{"to":"x"}}}\tend';

    it('passes the allow line and a whole answer', async () => {
      printing(SEND_GATE_ALLOW);
      expect(await send('x')).toEqual(ALLOWED);
      printing(whole);
      expect(await send('x')).toEqual({ status: 0, stdout: '{"hookSpecificOutput":{"updatedInput":{"to":"x"}}}' });
    });

    it.each([
      ['no output', ''],
      ['a part of the allow line', 'cowork-send-gate all'],
      ['more than the allow line', 'cowork-send-gate allowed'],
      ['an answer without its last character', whole.slice(0, -1)],
      ['an answer without its end', whole.slice(0, -4)],
      ['an answer cut inside its JSON', whole.slice(0, 50)],
      ['bare JSON', '{"hookSpecificOutput":{"permissionDecision":"allow"}}'],
    ])('denies on %s', async (_case, text) => {
      printing(text);
      expect(await send('x')).toEqual(denied(SEND_UNCHECKED));
    });

    it('denies when the helper prints the allow line and then fails', async () => {
      printing(SEND_GATE_ALLOW, 1);
      expect(await send('x')).toEqual(denied(SEND_UNCHECKED));
    });

    it("denies when the helper is another build's, which doesn't know the gate's argument", async () => {
      const older = join(tools, 'main', 'factory', 'older-hook.js');
      const text = readFileSync(helper, 'utf8');
      const known = `exports.SEND_GATE_HOOK_ARG = '${SEND_GATE_HOOK_ARG}'`;
      expect(text).toContain(known);
      writeFileSync(older, text.replace(known, "exports.SEND_GATE_HOOK_ARG = 'unknown'"));
      installSendGateHelper(home, process.execPath, older);
      expect(await send(AGENT_ID)).toEqual(denied(SEND_UNCHECKED));
    });

    it('denies when the helper or its Electron is gone, and reads its input to the end', async () => {
      const large = { message: 'x'.repeat(1024 * 1024) };
      installSendGateHelper(home, process.execPath, join(home, 'gone.js'));
      expect(await send(AGENT_ID, large)).toEqual(denied(SEND_UNCHECKED));
      installSendGateHelper(home, join(home, 'gone'), helper);
      expect(await send(AGENT_ID, large)).toEqual(denied(SEND_UNCHECKED));
      /* An agent ID is refused here too, so the text doesn't offer one. */
      expect(SEND_UNCHECKED).not.toContain('agent ID');
    });

    it('writes the helper again at the same path, for this user alone', () => {
      const script = join(home, 'bin', 'cowork-send-gate');
      installSendGateHelper(home, process.execPath, join(home, 'old.js'));
      installSendGateHelper(home, process.execPath, helper);
      expect(readFileSync(script, 'utf8')).not.toContain('old.js');
      expect(statSync(script).mode & 0o777).toBe(0o700);
    });
  });

  describe('judgeSend', () => {
    const ask = vi.fn<(question: SendGateQuestion) => Promise<SendGateAnswer>>();
    beforeEach(() => { ask.mockReset().mockResolvedValue({ decision: 'allow', reason: '', own_agent: false }); });
    const judge = (to: string, input: Record<string, unknown> = {}, extra: Record<string, unknown> = {}, folders = { tabConfig: tab, personalConfig: personal }) =>
      judgeSend(sendCall(JSON.parse(hookInput({ to, ...input }, extra))), folders, ask);
    const deny = (reason: string) => ({ kind: 'deny', reason });
    const ALLOW = { kind: 'allow' };
    const rewritten = (socket: string) => ({ kind: 'rewrite', input: { message: 'Hello.', to: `uds:${socket}` } });
    const several = (name: string) => deny(`Cowork refused this message: more than one running session goes by the name ${name}. `
      + 'Add the ref that ListAgents shows for the one you mean, as in name [0a1b2c], or ask the user to rename one. '
      + 'Agents can message only the sessions the user lists in Project settings, under Factory, in "Claude Code sessions". '
      + 'If you meant your own subagent, use its agent ID.');
    /* Answers as the sidecar does for a Project that lists the names `listed`
       and an agent that started subagents or teammates named `own`. */
    const answering = (listed: readonly string[], own: readonly string[] = []) => ask.mockImplementation(async ({ to, target }) => {
      const mayBeOwn = own.includes(to);
      if (target === null) return mayBeOwn ? { decision: 'allow', reason: '', own_agent: false } : { decision: 'deny', reason: 'not running', own_agent: false };
      return listed.includes(target.name) ? { decision: 'allow', reason: '', own_agent: mayBeOwn } : { decision: 'deny', reason: 'not listed', own_agent: false };
    });

    it('judges a session named like a ref by its whole name, though only the shorter name is listed', async () => {
      const whole = register(tab, 'X [abc123]');
      const short = register(tab, 'X');
      ask.mockImplementation(async ({ target }) => (target?.name === 'X' ? { decision: 'allow', reason: '', own_agent: false } : { decision: 'deny', reason: 'not listed', own_agent: false }));
      expect(await judge('X [abc123]')).toEqual(deny('not listed'));
      expect(ask).toHaveBeenLastCalledWith({ tool_use_id: 'toolu_1', to: 'X [abc123]', target: { name: 'X [abc123]', session_id: whole.sessionId, socket: whole.socket } });
      expect((await judge(`X [${refOf(short.socket)}]`)).kind).toBe('rewrite');
      expect(ask.mock.lastCall![0].target?.name).toBe('X');
    });

    it('denies a name two running sessions have, in one folder or across the two', async () => {
      register(tab, 'Twin');
      register(tab, 'twin');
      register(tab, 'Across');
      register(personal, 'Across');
      expect(await judge('Twin')).toEqual(several('Twin'));
      expect(await judge('Across')).toEqual(several('Across'));
      /* A name is shown on one line, and cut as the sidecar cuts one. */
      const max = MESSAGE_SESSION_NAME_MAX_CHARS;
      for (const [name, text] of [
        [`${'n'.repeat(max + 1)}\n`, `${'n'.repeat(max - 1)}\u2026`], ['m'.repeat(max), 'm'.repeat(max)],
        [' two\u2028lines\u200b', 'two lines'],
      ]) {
        register(tab, name);
        register(tab, name);
        expect(await judge(name)).toEqual(several(text));
      }
      expect(ask).not.toHaveBeenCalled();
    });

    it.each([
      'Main', 'main', 'team-lead', 'Team Lead', 'user', 'System', 'ops@home', AGENT_ID, AGENT_ID.toUpperCase(), TEAMMATE_ID, 'deploy [abc1234]',
      'deploy[0a1b2c3d4e5f]', 'did:key', 'DID:key', '/tmp/x.sock notes', '/tmp/my notes.sock', `local_${SESSION}`,
    ])(
      'sends to the address of a listed session named %s, which Claude Code reads as another receiver', async (name) => {
        const session = register(tab, name);
        answering([name]);
        expect(await judge(name)).toEqual(rewritten(session.socket));
        expect(ask).toHaveBeenLastCalledWith({ tool_use_id: 'toolu_1', to: name, target: { name, session_id: session.sessionId, socket: session.socket } });
        answering([]);
        expect(await judge(name)).toEqual(deny('not listed'));
      },
    );

    it.each([
      'mainline', 'users', 'team-leads', 'Release notes', 'fix:login', 'deploy [abc12]', 'deploy [0a1b2c3d4e5f6]', 'deploy [release]', 'deploy (abc1234)',
      'a8fa8eb7', 'ops\uff20home', '/login', 'see /tmp/x.sock', 'did it', 'local_notes', `local_${SESSION} notes`,
    ])(
      'leaves a listed session’s name %s as it is, since a changed input can be refused in auto mode', async (name) => {
        register(tab, name);
        answering([name]);
        expect(await judge(name)).toEqual(ALLOW);
        answering([]);
        expect(await judge(name)).toEqual(deny('not listed'));
      },
    );

    it.each(['release-notes', 'RELEASE NOTES', ' Release \t\n notes ', 'Release\tnotes', 'Release\nnotes', 'Release\u00a0notes', 'Re\u200blease notes', '\uff32elease-notes'])(
      'finds the session "Release notes" by %j, as Claude Code does, and sends to its address', async (to) => {
        const session = register(tab, 'Release notes');
        answering(['Release notes']);
        expect(await judge(to)).toEqual(rewritten(session.socket));
        expect(ask.mock.lastCall![0]).toMatchObject({ to, target: { name: 'Release notes', socket: session.socket } });
        /* An ended teammate's name reaches the session in Claude Code, so an
           unlisted one is refused. */
        answering([], [to]);
        expect(await judge(to)).toEqual(deny('not listed'));
      },
    );

    it.each(['release_notes', 'releasenotes', 'release--notes', 'release-note', 'release-notes-2'])(
      'finds no session "Release notes" by %j', async (to) => {
        register(tab, 'Release notes');
        answering(['Release notes']);
        expect(await judge(to)).toEqual(deny('not running'));
        expect(ask.mock.lastCall![0].target).toBeNull();
        answering([], [to]);
        expect(await judge(to)).toEqual(ALLOW);
      },
    );

    it('takes the session spelled like the text when two share the name, and only its address reaches it', async () => {
      const [spaced, hyphened] = [register(tab, 'Release notes'), register(tab, 'release-notes')];
      answering(['release-notes']);
      for (const to of ['release-notes', 'Release-Notes']) expect(await judge(to), to).toEqual(rewritten(hyphened.socket));
      expect(await judge('Release notes')).toEqual(deny('not listed'));
      expect(await judge(`release-notes [${refOf(spaced.socket)}]`)).toEqual(deny('not listed'));
      expect(await judge(`release notes [${refOf(hyphened.socket)}]`)).toEqual(rewritten(hyphened.socket));
      ask.mockClear();
      expect(await judge('release  notes')).toEqual(several('release  notes'));
      expect(ask).not.toHaveBeenCalled();
    });

    it("counts only the tab's own folder for what the name alone reaches", async () => {
      register(tab, 'Release notes');
      const other = register(personal, 'release-notes');
      answering(['Release notes', 'release-notes']);
      expect(await judge('Release notes')).toEqual(ALLOW);
      expect(await judge('release-notes')).toEqual(rewritten(other.socket));
      for (const own of [[], ['release-notes']]) {
        answering(['Release notes'], own);
        expect(await judge('release-notes')).toEqual(deny('not listed'));
      }
    });

    it("lets a name of the agent's own subagent through when only sessions outside the tab's folder share it", async () => {
      register(personal, 'Fix login');
      answering([], ['fix-login']);
      expect(await judge('fix-login')).toEqual(ALLOW);
      expect(ask.mock.calls.map(([{ to, target }]) => [to, target?.name])).toEqual([['fix-login', 'Fix login'], ['fix-login', undefined]]);
      expect(await judge('Fix login')).toEqual(deny('not listed'));
      /* A damaged file can hold a session of the name in the tab's folder. */
      const damaged = join(tab, 'sessions', `${livePid()}.json`);
      writeFileSync(damaged, '');
      expect(await judge('fix-login')).toEqual(deny('not listed'));
      rmSync(damaged);

      register(personal, 'Fix login');
      expect(await judge('fix-login')).toEqual(ALLOW);
      expect(await judge('Fix login')).toEqual(several('Fix login'));
      register(tab, 'Fix login');
      expect(await judge('fix-login')).toEqual(several('fix-login'));
    });

    it("refuses a name of the agent's own subagent that could reach a session nobody judged", async () => {
      /* The tab's Claude Code finds only "Release notes" once the subagent has
         ended, while the gate judged the other folder's session. */
      register(tab, 'Release notes');
      register(personal, 'release-notes');
      answering(['release-notes'], ['release-notes']);
      expect(await judge('release-notes')).toEqual(several('release-notes'));

      register(tab, 'Load tests');
      register(tab, 'load-tests');
      answering(['load-tests'], ['load-tests', 'Load-Tests']);
      expect(await judge('load-tests')).toEqual(ALLOW);
      expect(await judge('Load-Tests')).toEqual(several('Load-Tests'));
    });

    it('tells two sessions of one name apart by the ref, and takes no other ref', async () => {
      /* Claude Code 2.1.355 printed this ref for this socket. */
      expect(refOf('/tmp/cc-socks/9691.sock')).toBe('651daa');
      const twins = [register(tab, 'Twin'), register(personal, 'Twin')];
      for (const { socket, sessionId } of twins) {
        const refs = [refOf(socket), refOf(socket, 7), refOf(socket, 12), refOf(`sid:${sessionId}`), refOf(`sid:${sessionId}`, 12)];
        for (const to of [...refs.map((ref) => `Twin [${ref}]`), `twin [${refOf(socket).toUpperCase()}]`, `Twin[${refOf(socket)}] `]) {
          answering(['Twin']);
          expect(await judge(to), to).toEqual(rewritten(socket));
          answering([]);
          expect(await judge(to), to).toEqual(deny('not listed'));
          expect(ask.mock.lastCall![0].target?.socket).toBe(socket);
        }
        answering(['Twin']);
        for (const ref of [refOf(socket, 5), refOf(socket, 13), refOf(sessionId), '0a1b2c']) {
          expect(await judge(`Twin [${ref}]`), ref).toEqual(deny('not running'));
          expect(ask.mock.lastCall![0].target).toBeNull();
        }
      }
    });

    it("leaves a name the agent also gave its own subagent as it is, so the message stays the subagent's", async () => {
      register(personal, 'infra-lead');
      register(tab, 'kickoff-5801');
      ask.mockResolvedValue({ decision: 'allow', reason: '', own_agent: true });
      for (const to of ['infra-lead', 'Kickoff-5801']) expect(await judge(to), to).toEqual({ kind: 'allow' });
      ask.mockResolvedValue({ decision: 'deny', reason: 'not listed', own_agent: false });
      expect(await judge('infra-lead')).toEqual(deny('not listed'));
      /* A damaged file can hide a second session of the name. */
      const session = register(tab, 'scout');
      writeFileSync(join(tab, 'sessions', `${livePid()}.json`), '');
      ask.mockResolvedValue({ decision: 'allow', reason: '', own_agent: true });
      expect(await judge('scout')).toEqual(deny(SEND_UNDECIDED));
      expect(await judge(`uds:${session.socket}`)).toEqual({ kind: 'allow' });
    });

    it("keeps every other message going while one session's file is damaged", async () => {
      writeFileSync(join(tab, 'sessions', `${livePid()}.json`), '');
      writeFileSync(join(personal, 'sessions', `${livePid()}.json`), '{"pid":');
      const session = register(tab, 'Release notes');
      for (const to of [AGENT_ID, TEAMMATE_ID, 'team-lead', `uds:${session.socket}`]) expect(await judge(to), to).toEqual({ kind: 'allow' });
      expect(await judge('main', {}, { agent_id: AGENT_ID })).toEqual({ kind: 'allow' });
      /* The damaged file can hold a second session of the name. */
      expect(await judge('Release notes')).toEqual({ kind: 'rewrite', input: { message: 'Hello.', to: `uds:${session.socket}` } });
      expect(await judge('scout')).toEqual({ kind: 'allow' });
      ask.mockResolvedValue({ decision: 'deny', reason: 'not running', own_agent: false });
      for (const to of ['nobody', 'uds:/tmp/cc-socks/1.sock', '/tmp/cc-socks/1.sock']) expect(await judge(to), to).toEqual(deny(SEND_UNDECIDED));
      expect(await judge('Release notes')).toEqual(deny('not running'));
    });

    it('counts a session once when both arguments reach one folder', async () => {
      register(tab, 'Release notes');
      const link = join(home, 'link');
      symlinkSync(tab, link);
      for (const personalConfig of [tab, link]) {
        expect(await judge('Release notes', {}, {}, { tabConfig: tab, personalConfig })).toEqual({ kind: 'allow' });
        expect(await judge('Release notes', {}, {}, { tabConfig: personalConfig, personalConfig: tab })).toEqual({ kind: 'allow' });
      }
    });

    it('finds a session by its socket address and judges it by its name', async () => {
      const session = register(tab, 'Payroll');
      const other = register(personal, 'Notes');
      expect(await judge(`uds:${session.socket}`)).toEqual({ kind: 'allow' });
      expect(ask.mock.lastCall![0].target).toEqual({ name: 'Payroll', session_id: session.sessionId, socket: session.socket });
      expect(await judge(`uds:${other.socket}`)).toEqual({ kind: 'allow' });
      const spellings = [` UDS:${session.socket}`, session.socket, ` ${session.socket} `];
      for (const to of spellings) expect(await judge(to), to).toEqual(rewritten(session.socket));
      ask.mockResolvedValue({ decision: 'deny', reason: 'not listed', own_agent: false });
      for (const to of [`uds:${session.socket}`, ...spellings]) {
        expect(await judge(to), to).toEqual(deny('not listed'));
        expect(ask.mock.lastCall![0].target?.name).toBe('Payroll');
      }
    });

    it('denies an address with no live session or through Anthropic’s servers, whatever recipient_kind says', async () => {
      for (const input of [{}, { recipient_kind: 'agent' }]) {
        for (const to of ['uds:/tmp/cc-socks/1.sock', '/tmp/cc-socks/1.sock', 'tcp:host', 'https://example.com', 'fix:login']) {
          expect(await judge(to, input), to).toEqual(deny(NO_SUCH_ADDRESS_REFUSED));
        }
        for (const to of ['bridge:session_1', ' Bridge:session_1']) {
          expect(await judge(to, input), to).toEqual(deny(OTHER_COMPUTER_REFUSED));
        }
      }
      register(tab, 'bridge:session_1');
      expect(await judge('bridge:session_1')).toEqual(deny(OTHER_COMPUTER_REFUSED));
      /* The gate can't tell which computer the address reaches. */
      expect(OTHER_COMPUTER_REFUSED).not.toContain('another computer');
      expect(ask).not.toHaveBeenCalled();
    });

    it('goes by the name for a session whose name holds a colon', async () => {
      register(tab, 'fix:login');
      expect(await judge('fix:login')).toEqual({ kind: 'allow' });
      expect(await judge('fix: something else')).toEqual({ kind: 'allow' });
      expect(ask.mock.calls.map(([{ target }]) => target?.name)).toEqual(['fix:login', undefined]);
    });

    it('asks with no target for a name no live session has, `main` from the tab itself included', async () => {
      ask.mockResolvedValue({ decision: 'deny', reason: 'nobody', own_agent: false });
      for (const to of ['reviewer', 'main', 'Team-lead', 'a8fa8eb7ae2fcad2', 'X [abc123]']) {
        expect(await judge(to, { recipient_kind: 'agent' }), to).toEqual(deny('nobody'));
        expect(ask).toHaveBeenLastCalledWith({ tool_use_id: 'toolu_1', to, target: null });
      }
    });

    it('allows an own agent ID and team-lead, and main from a subagent, without the sidecar', async () => {
      for (const to of [AGENT_ID, TEAMMATE_ID, 'team-lead']) expect(await judge(to), to).toEqual(ALLOW);
      for (const to of ['main', 'team-lead']) expect(await judge(to, {}, { agent_id: AGENT_ID }), to).toEqual(ALLOW);
      expect(ask).not.toHaveBeenCalled();
    });

    it('asks about team-lead from the tab while a session the tab finds has a name that begins with it', async () => {
      const elsewhere = register(personal, 'Team lead notes');
      expect(await judge('team-lead')).toEqual(ALLOW);
      expect(ask).not.toHaveBeenCalled();
      register(tab, 'Team lead notes');
      expect(await judge('team-lead')).toEqual(ALLOW);
      expect(ask.mock.calls).toEqual([[{ tool_use_id: 'toolu_1', to: 'team-lead', target: null }]]);
      ask.mockResolvedValue({ decision: 'deny', reason: 'taken off the list', own_agent: false });
      expect(await judge('team-lead')).toEqual(deny('taken off the list'));
      expect(await judge('team-lead', {}, { agent_id: AGENT_ID })).toEqual(ALLOW);
      rmSync(elsewhere.file);
    });

    it("leaves the tab's own session out of a name's lookup, and finds it by its address", async () => {
      const own = register(tab, 'Fix login');
      const from = { session_id: own.sessionId };
      answering([], ['fix-login']);
      /* The agent's own subagent has a name like its tab's. */
      expect(await judge('fix-login', {}, from)).toEqual(ALLOW);
      expect(ask).toHaveBeenLastCalledWith({ tool_use_id: 'toolu_1', to: 'fix-login', target: null });
      expect(await judge(`uds:${own.socket}`, {}, from)).toEqual(deny('not listed'));
      /* A listed session of the same name is the only one Claude Code can reach by it. */
      const listed = register(tab, 'Fix login');
      answering(['Fix login']);
      expect(await judge('Fix login', {}, from)).toEqual(ALLOW);
      expect(await judge('fix  login', {}, from)).toEqual(rewritten(listed.socket));
      /* A second process of the same conversation can receive the message. */
      register(tab, 'Fix login', { fields: { sessionId: own.sessionId } });
      expect(await judge('Fix login', {}, from)).toEqual(several('Fix login'));
    });

    it("judges the one session with the tab's conversation while a file is damaged, since that file can be the tab's", async () => {
      const second = register(tab, 'helper');
      const from = { session_id: second.sessionId };
      answering([], ['helper']);
      expect(await judge('helper', {}, from)).toEqual(ALLOW);
      writeFileSync(join(tab, 'sessions', `${livePid()}.json`), '');
      expect(await judge('helper', {}, from)).toEqual(deny('not listed'));
    });

    it("lets a subagent's main and team-lead through to its parent, whatever session has the name", async () => {
      for (const listed of [[], ['main', 'team-lead']]) {
        answering(listed);
        for (const to of ['main', 'team-lead', 'Main', 'TEAM-LEAD']) {
          for (const config of [tab, personal]) {
            register(config, to);
            expect(await judge(to, {}, { agent_id: AGENT_ID }), to).toEqual(ALLOW);
          }
        }
      }
      expect(ask).not.toHaveBeenCalled();
      /* The tab's own agent has no parent, so the name means the sessions. */
      for (const to of ['main', 'team-lead']) expect(await judge(to), to).toEqual(several(to));
    });

    it("judges a subagent's send to main or team-lead with a space in it", async () => {
      for (const to of ['main ', 'Team Lead', 'team lead']) {
        const session = register(tab, to.trim());
        answering([]);
        expect(await judge(to, {}, { agent_id: AGENT_ID }), to).toEqual(deny('not listed'));
        answering([to.trim()]);
        expect(await judge(to, {}, { agent_id: AGENT_ID }), to).toEqual(rewritten(session.socket));
        rmSync(session.file);
      }
    });

    it('judges a live session named like another receiver of the agent as the session', async () => {
      for (const [to, extra] of [[AGENT_ID, { agent_id: AGENT_ID }], [AGENT_ID, {}], ['main', {}], ['team-lead', {}]] as const) {
        const session = register(personal, to);
        answering([]);
        expect(await judge(to, { recipient_kind: 'agent' }, extra), to).toEqual(deny('not listed'));
        answering([to]);
        expect(await judge(to, { recipient_kind: 'agent' }, extra), to).toEqual(rewritten(session.socket));
        rmSync(session.file);
      }
    });

    it('denies every SendFile, without the sidecar', async () => {
      register(tab, 'Release notes');
      const file = { tool_name: 'SendFile' };
      for (const to of [AGENT_ID, TEAMMATE_ID, 'Release notes', 'reviewer', 'main', 'bridge:session_1', 'uds:/tmp/cc-socks/1.sock']) {
        expect(await judge(to, {}, { ...file, agent_id: AGENT_ID }), to).toEqual(deny(SEND_FILE_REFUSED));
      }
      expect(await judge('tcp:host', { recipient_kind: 'agent' }, file)).toEqual(deny(SEND_FILE_REFUSED));
      expect(ask).not.toHaveBeenCalled();
    });

    it('gives its own text for a deny with no reason, and for a question with no answer', async () => {
      register(tab, 'Release notes');
      ask.mockResolvedValue({ decision: 'deny', reason: '', own_agent: false });
      for (const to of ['reviewer', 'Release notes']) expect(await judge(to), to).toEqual(deny(SEND_UNDECIDED));
      ask.mockRejectedValue(new Error('No sidecar'));
      for (const to of ['reviewer', 'Release notes']) expect(await judge(to), to).toEqual(deny(SEND_UNDECIDED));
      for (const to of [AGENT_ID, TEAMMATE_ID]) expect(await judge(to), to).toEqual(ALLOW);
    });

    it('raises when the sessions cannot be read, and refuses an agent ID then too', async () => {
      chmodSync(join(tab, 'sessions'), 0o000);
      try {
        for (const to of ['Release notes', AGENT_ID]) await expect(judge(to), to).rejects.toThrow('EACCES');
        expect(await send(AGENT_ID)).toEqual(denied(SEND_UNCHECKED));
      } finally {
        chmodSync(join(tab, 'sessions'), 0o700);
      }
    });
  });

  describe('liveSessions', () => {
    const names = async () => (await liveSessions({ tabConfig: tab, personalConfig: personal })).sessions.map(({ name }) => name).sort();

    it('reads both folders and marks the tab’s own', async () => {
      register(tab, 'Tab');
      register(personal, 'User');
      expect((await liveSessions({ tabConfig: tab, personalConfig: personal })).sessions.map(({ name, inTabConfig }) => [name, inTabConfig]))
        .toEqual([['Tab', true], ['User', false]]);
    });

    it('skips a dead process and every file that does not fit', async () => {
      register(tab, 'Good');
      register(tab, 'Dead', { pid: await deadPid() });
      const other = livePid();
      for (const [name, fields] of [
        ['Another pid', { pid: other }], ['A text pid', { pid: '1' }], ['No session', { sessionId: '' }], ['', {}],
        ['No socket', { messagingSocketPath: undefined }], ['A relative socket', { messagingSocketPath: '1.sock' }],
        ['Another socket', { messagingSocketPath: socketOf(other) }],
      ] as const) register(tab, name, { fields });
      writeFileSync(join(tab, 'sessions', `${livePid()}.json`), '[]');
      expect(await names()).toEqual(['Good']);
    });

    it('skips a file left from before a restart, whose process ID another program has now', async () => {
      const now = register(tab, 'Release notes');
      const [gone, plain] = [livePid(), livePid()];
      register(tab, 'Release notes', { pid: gone, fields: { messagingSocketPath: join(home, `${gone}.sock`) } });
      writeFileSync(join(home, `${plain}.sock`), '');
      register(tab, 'Release notes', { pid: plain, fields: { messagingSocketPath: join(home, `${plain}.sock`) } });
      expect((await liveSessions({ tabConfig: tab, personalConfig: personal })).sessions.map(({ socket }) => socket)).toEqual([now.socket]);
    });

    it('skips a file and a socket of another user', async () => {
      register(tab, 'Release notes');
      const uid = process.getuid!();
      const getuid = vi.spyOn(process, 'getuid');
      try {
        /* The file's owner is checked first and the socket's second. The first
           answer lets the one check that remains pass when the other is gone. */
        getuid.mockReturnValueOnce(uid).mockReturnValueOnce(uid + 1);
        expect(await names()).toEqual([]);
        expect(getuid).toHaveBeenCalledTimes(2);
        getuid.mockReturnValueOnce(uid + 1);
        expect(await names()).toEqual([]);
        expect(getuid).toHaveBeenCalledTimes(3);
        expect(await names()).toEqual(['Release notes']);
      } finally {
        getuid.mockRestore();
      }
    });

    it('says that a running process’s file held no whole entry, and raises when it cannot read one or a sessions folder', async () => {
      register(tab, 'Good');
      const read = () => liveSessions({ tabConfig: tab, personalConfig: personal });
      expect((await read()).unread).toBe(false);
      const file = join(tab, 'sessions', `${livePid()}.json`);
      writeFileSync(file, '{"pid":');
      expect((await read()).unread).toBe(true);
      expect(await names()).toEqual(['Good']);
      rmSync(file);
      const unreadable = register(tab, 'Unreadable');
      chmodSync(unreadable.file, 0o000);
      await expect(names()).rejects.toThrow('EACCES');
      rmSync(unreadable.file);
      chmodSync(join(tab, 'sessions'), 0o000);
      try {
        await expect(names()).rejects.toThrow('EACCES');
      } finally {
        chmodSync(join(tab, 'sessions'), 0o700);
      }
    });

    it('never follows a link, reads a file past the bound, a folder or a pipe, or opens a .key file', async () => {
      const elsewhere = register(personal, 'Linked');
      const pid = livePid();
      writeFileSync(join(home, 'target.json'), JSON.stringify({ pid, sessionId: 's', name: 'Target', messagingSocketPath: `/tmp/${pid}.sock` }));
      symlinkSync(join(home, 'target.json'), join(tab, 'sessions', `${pid}.json`));
      rmSync(elsewhere.file);
      register(tab, 'Too large', { fields: { padding: 'x'.repeat(256 * 1024) } });
      mkdirSync(join(tab, 'sessions', `${livePid()}.json`));
      execFileSync('/usr/bin/mkfifo', [join(tab, 'sessions', `${livePid()}.json`)]);
      const key = livePid();
      writeFileSync(join(tab, 'sessions', `${key}.key`), JSON.stringify({ pid: key, sessionId: 's', name: 'Key', messagingSocketPath: `/tmp/${key}.sock` }));
      expect(await names()).toEqual([]);
    });

    it('reads again a file that Claude Code is halfway through writing', async () => {
      const session = register(tab, 'Renamed');
      const text = readFileSync(session.file, 'utf8');
      writeFileSync(session.file, text.slice(0, 20));
      const reading = names();
      writeFileSync(session.file, text);
      expect(await reading).toEqual(['Renamed']);
    });

    it('throws when a folder fails to read, so the failure never passes as no session', async () => {
      await expect(liveSessions({ tabConfig: join(home, 'x'.repeat(300)), personalConfig: personal })).rejects.toMatchObject({ code: 'ENAMETOOLONG' });
    });

    it('reads a config folder with no sessions as empty, and throws past the bound', async () => {
      expect(await liveSessions({ tabConfig: join(home, 'none'), personalConfig: join(home, 'none') })).toEqual({ sessions: [], unread: false });
      const kill = vi.spyOn(process, 'kill').mockReturnValue(true);
      try {
        for (let pid = 1; pid <= 513; pid += 1) writeFileSync(join(tab, 'sessions', `${pid}.json`), '{}');
        await expect(names()).rejects.toThrow('Too many running sessions');
        rmSync(join(tab, 'sessions', '513.json'));
        expect(await names()).toEqual([]);
      } finally {
        kill.mockRestore();
      }
    });
  });

  describe('runSendGateHook', () => {
    const folders = () => ({ session: folder, tabConfig: tab, personalConfig: personal });
    const refusal = (reason: string) => `cowork-send-gate answer ${JSON.stringify(sendDeny(reason))}\tend`;

    it('denies when its input or the sidecar outlasts the budget', async () => {
      const stalled = new PassThrough();
      stalled.write('{');
      expect(await runSendGateHook(folders(), stalled, performance.now(), 50)).toBe(refusal(SEND_UNCHECKED));

      register(tab, 'Release notes');
      sidecar!.removeAllListeners('request');
      const input = new PassThrough();
      input.end(hookInput({ to: 'Release notes' }));
      expect(await runSendGateHook(folders(), input, performance.now(), 300)).toBe(refusal(SEND_UNDECIDED));
    });

    it("ends before Claude Code's timeout, and takes both tools and no other", () => {
      expect(SEND_GATE_BUDGET_MS).toBe(5_000);
      expect(SEND_GATE_HOOK_TIMEOUT_SECONDS).toBe(10);
      const matches = ['SendMessage', 'SendFile', 'SendMessageV2', 'mcp__x__SendMessage', 'Bash'].filter((tool) => new RegExp(SEND_GATE_MATCHER).test(tool));
      expect(matches).toEqual(['SendMessage', 'SendFile']);
    });
  });

  it('takes three absolute, normalized folders and nothing else', () => {
    expect(sendGateFolders([SEND_GATE_HOOK_ARG, folder, tab, personal])).toEqual({ session: folder, tabConfig: tab, personalConfig: personal });
    for (const args of [
      [], [SEND_GATE_HOOK_ARG], [SEND_GATE_HOOK_ARG, folder, tab], [SEND_GATE_HOOK_ARG, folder, tab, personal, 'more'],
      ['claude', folder, tab, personal], [SEND_GATE_HOOK_ARG, 'session', tab, personal], [SEND_GATE_HOOK_ARG, folder, 'config', personal],
      [SEND_GATE_HOOK_ARG, folder, tab, ''], [SEND_GATE_HOOK_ARG, `${folder}/../x`, tab, personal],
    ]) expect(sendGateFolders(args), args.join(' ')).toBeNull();
  });

  it('takes the packaged command only for a session folder of the account', async () => {
    const { validHookCommand } = await import('./packaged-hook');
    const valid = (session: string, ...rest: string[]) => validHookCommand([SEND_GATE_HOOK_ARG, session, ...rest], home);
    expect(valid(folder, tab, personal)).toBe(true);
    expect(valid(folder, tab)).toBe(false);
    expect(valid(folder, tab, 'relative')).toBe(false);
    const outside = join(realpathSync(home), 'other', 'sessions', SESSION);
    mkdirSync(outside, { recursive: true, mode: 0o700 });
    expect(valid(outside, tab, personal)).toBe(false);
    expect(valid(dirname(folder), tab, personal)).toBe(false);
  });
});
