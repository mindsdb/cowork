#!/usr/bin/env node
/* A stand-in for Claude Code in a lag measurement run. Factory launches it as
   `claude` with a real launch's arguments, and it makes the load a working
   agent makes, with no model calls:

   - the terminal: a working status line redrawn every STATUS_MS, and a block
     of tool output at each tool step;
   - hooks: SessionStart once, then per turn UserPromptSubmit, a PreToolUse and
     PostToolUse pair per tool step, and Stop, each through the launch's own
     hook command with the JSON on stdin, as Claude Code runs it;
   - telemetry: an OTLP `api_request` log per model call and a `tool_result`
     log per tool step, to the endpoint the launch's settings name.

   A turn works for WORK_S seconds and then idles for IDLE_S, so a run of six
   agents mixes busy and idle ones as the Preview does. The rates come from
   the Preview's own event log on 17 Dec, 17:20 to 17:50 UTC: about 0.8
   events a second across seven sessions, mostly tool steps.

   `claude --version` prints the version in STANDIN_CLAUDE_VERSION, and
   `claude agents --json` lists every stand-in that runs, from the pid files
   each one writes into STANDIN_DIR. */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

const VERSION = process.env.STANDIN_CLAUDE_VERSION ?? '2.1.352';
const DIR = process.env.STANDIN_DIR ?? '/tmp/standin-claude';
const STATUS_MS = Number(process.env.STANDIN_STATUS_MS ?? 100);
const WORK_S = Number(process.env.STANDIN_WORK_S ?? 60);
const IDLE_S = Number(process.env.STANDIN_IDLE_S ?? 30);
const TOOL_EVERY_S = Number(process.env.STANDIN_TOOL_EVERY_S ?? 10);
const MODEL = 'claude-opus-5-5';

const args = process.argv.slice(2);

if (args[0] === '--version' || args[0] === '-v') {
  process.stdout.write(`${VERSION} (Claude Code)\n`);
  process.exit(0);
}

if (args[0] === 'agents') {
  const rows = [];
  for (const name of safeList(DIR)) {
    try {
      const row = JSON.parse(readFileSync(join(DIR, name), 'utf8'));
      process.kill(row.pid, 0);
      rows.push(row);
    } catch { /* a stand-in that ended */ }
  }
  process.stdout.write(JSON.stringify(rows) + '\n');
  process.exit(0);
}

function safeList(dir) {
  try { return readdirSync(dir).filter(name => name.endsWith('.json')); } catch { return []; }
}

function argValue(name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

const sessionId = argValue('--session-id') ?? argValue('--resume') ?? randomUUID();
const settingsFile = argValue('--settings');
const settings = settingsFile ? JSON.parse(readFileSync(settingsFile, 'utf8')) : {};
const env = settings.env ?? {};
const cwd = process.cwd();
const transcript = join(DIR, `${sessionId}.jsonl`);
mkdirSync(DIR, { recursive: true });
writeFileSync(transcript, '');

function writeRow(status) {
  writeFileSync(join(DIR, `${process.pid}.json`), JSON.stringify({ pid: process.pid, status, waitingFor: null, sessionId }));
}

function hookCommands(event) {
  const matchers = settings.hooks?.[event] ?? [];
  return matchers.flatMap(matcher => (matcher.hooks ?? [])
    .filter(hook => hook.type === 'command' && typeof hook.command === 'string' && !hook.asyncRewake)
    .map(hook => hook.command));
}

/* Each hook command runs in a shell with the event's JSON on stdin, as
   Claude Code runs it; the stand-in waits for it, as Claude Code does. */
function runHook(event, extra) {
  const body = JSON.stringify({
    session_id: sessionId, transcript_path: transcript, cwd, hook_event_name: event,
    permission_mode: 'default', model: MODEL, ...extra,
  });
  return Promise.all(hookCommands(event).map(command => new Promise((done) => {
    const child = spawn('/bin/sh', ['-c', command], { stdio: ['pipe', 'ignore', 'ignore'], env: process.env });
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.on('exit', () => { clearTimeout(timer); done(); });
    child.on('error', () => { clearTimeout(timer); done(); });
    child.stdin.end(body);
  })));
}

let sequence = 0;
function otlp(name, attributes) {
  const endpoint = env.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT;
  const header = env.OTEL_EXPORTER_OTLP_LOGS_HEADERS;
  if (!endpoint || !header) return;
  const at = new Date();
  const values = { 'event.name': name, 'event.timestamp': at.toISOString(), 'event.sequence': ++sequence, ...attributes };
  const record = {
    timeUnixNano: String(at.getTime() * 1e6), observedTimeUnixNano: String(at.getTime() * 1e6),
    attributes: Object.entries(values).map(([key, value]) => ({
      key, value: typeof value === 'number' ? (Number.isInteger(value) ? { intValue: value } : { doubleValue: value }) : { stringValue: String(value) },
    })),
  };
  const [headerName, ...rest] = header.split('=');
  void fetch(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json', [headerName]: rest.join('=') },
    body: JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [record] }] }] }),
  }).catch(() => {});
}

const SPINNER = ['·', '✢', '✳', '✶', '✻', '✽'];
let frame = 0;
let working = false;
let tokens = 0;

/* Output knobs, reread each second from $STANDIN_DIR/knobs.json so a run
   can change them without relaunching the agents: statusMs is the redraw
   interval, and repaintLines is how many lines above the status line each
   redraw rewrites, as Claude Code's TUI repaints a streaming reply. */
let knobs = { statusMs: STATUS_MS, repaintLines: 0 };
setInterval(() => {
  try { knobs = { ...knobs, ...JSON.parse(readFileSync(join(DIR, 'knobs.json'), 'utf8')) }; } catch { /* no knobs file */ }
}, 1000);
let streamed = 0;

/* A redraw of the status line, as Claude Code's TUI repaints it while it
   works: move to the line, clear it, draw the spinner and the counters. */
function drawStatus() {
  if (!working) return;
  frame += 1;
  tokens += 7;
  if (knobs.repaintLines > 0) {
    streamed += 1;
    const rows = [];
    for (let i = 0; i < knobs.repaintLines; i += 1) rows.push(`\x1b[2K  The reply streams line ${i} of ${knobs.repaintLines}, update ${streamed}, with **bold** and \`code\` spans as Ink draws them.`);
    process.stdout.write(`\r\x1b[${knobs.repaintLines}A${rows.join('\n')}\n`);
  }
  process.stdout.write(`\r\x1b[2K\x1b[38;5;174m${SPINNER[frame % SPINNER.length]}\x1b[0m Working… \x1b[2m(${Math.floor(frame * STATUS_MS / 1000)}s · ↓ ${tokens} tokens · esc to interrupt)\x1b[0m`);
}

function toolOutput() {
  const lines = [];
  for (let i = 0; i < 24; i += 1) lines.push(`  ⎿  ${'src/renderer/cowork/factory/'.padEnd(40, '·')} line ${i} of a tool's output, as a Read or Bash step prints it`);
  process.stdout.write(`\r\x1b[2K⏺ Read(src/renderer/cowork/factory/inbox/WorkItemPage.tsx)\n${lines.join('\n')}\n`);
}

async function toolStep(promptId) {
  const toolUseId = `toolu_${randomUUID().replaceAll('-', '').slice(0, 24)}`;
  const toolInput = { file_path: join(cwd, 'README.md') };
  await runHook('PreToolUse', { prompt_id: promptId, tool_name: 'Read', tool_input: toolInput, tool_use_id: toolUseId });
  toolOutput();
  otlp('api_request', {
    'prompt.id': promptId, model: MODEL, input_tokens: 1200, output_tokens: 300, cache_read_tokens: 40000,
    cache_creation_tokens: 0, cost_usd: 0.021, duration_ms: 2400, request_id: `req_${randomUUID()}`, speed: 'normal',
  });
  await runHook('PostToolUse', {
    prompt_id: promptId, tool_name: 'Read', tool_input: toolInput, tool_use_id: toolUseId,
    tool_response: { type: 'text', file: { filePath: toolInput.file_path, numLines: 24 } },
  });
  otlp('tool_result', { 'prompt.id': promptId, tool_name: 'Read', success: 'true', duration_ms: 12 });
}

const sleep = ms => new Promise(done => setTimeout(done, ms));

async function turn() {
  const promptId = randomUUID();
  working = true;
  writeRow('busy');
  await runHook('UserPromptSubmit', { prompt_id: promptId, prompt: 'Keep working on the task.' });
  const end = Date.now() + WORK_S * 1000;
  while (Date.now() < end) {
    await sleep(TOOL_EVERY_S * 1000 * (0.6 + Math.random() * 0.8));
    await toolStep(promptId);
  }
  working = false;
  process.stdout.write('\r\x1b[2K⏺ Done for this turn.\n\n> ');
  await runHook('Stop', { prompt_id: promptId, stop_hook_active: false });
  writeRow('idle');
  await sleep(IDLE_S * 1000);
}

function stop() {
  rmSync(join(DIR, `${process.pid}.json`), { force: true });
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.on('SIGHUP', stop);
process.stdin.on('data', () => {});
if (process.stdin.isTTY) process.stdin.setRawMode(true);

writeRow('idle');
appendFileSync(transcript, `${JSON.stringify({ type: 'permission-mode', permissionMode: 'default', sessionId })}\n`);
process.stdout.write(`\x1b[2J\x1b[H ✻ Claude Code (stand-in)\n${'\n'.repeat(60)}`);
await runHook('SessionStart', { source: args.includes('--resume') ? 'resume' : 'startup' });
(function tick() { drawStatus(); setTimeout(tick, knobs.statusMs); })();
/* Each agent starts its first turn at its own moment, so six of them don't
   run in step. */
await sleep(Math.random() * IDLE_S * 1000);
for (;;) await turn();
