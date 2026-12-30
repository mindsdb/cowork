// Exercise the packaged app's actual CLI and its bundled relay client with a
// private fixture listener and account. No developer checkout or agent login
// is used by the hook process. Pass the .app on macOS, and the installed
// executable on Linux, where it also prints how long warm and cold hooks take.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { installHookShim, installCodexShellHelper, installSendGateHelper, packagedRelayClient } from '../dist/main/main/factory/hook-shim.js';
import { startHookRelay } from '../dist/main/main/factory/hook-relay.js';
import { LINUX_HOOK_SWITCHES } from '../dist/main/shared/factory-launch-checks.js';

const app = resolve(process.argv[2]);
const mac = process.platform === 'darwin';
const executable = mac ? join(app, 'Contents', 'MacOS', basename(app, '.app')) : app;
const client = packagedRelayClient(executable);
if (mac) assert.deepEqual(execFileSync('/usr/bin/lipo', ['-archs', client], { encoding: 'utf8' }).trim().split(/\s+/).sort(), ['arm64', 'x86_64']);

if (process.argv.includes('--signed')) {
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', client]);
  const team = file => /^TeamIdentifier=(.+)$/m.exec(spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', file], { encoding: 'utf8' }).stderr)?.[1];
  const appTeam = team(app);
  assert.ok(appTeam && appTeam !== 'not set');
  assert.equal(team(client), appTeam);
}

const home = await mkdtemp(mac ? '/private/tmp/cw-preview-' : '/tmp/cw-preview-');
const profile = join(home, '.cowork-preview');
const factory = join(profile, 'factory');
const session = join(factory, 'sessions', '88db0200-6383-4954-a8d2-23dd4d6b2bf4');
const token = 'fixture-preview-hook';
const permission = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny' } } };
const context = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'preview hook fixture' } };
const sendRefused = 'The preview fixture refuses this session.';
const observed = [];
// How long the stand-in may take to read the last hooks once they have ended.
const LATE_HOOKS_MS = 5_000;
const sendQuestions = [];
const server = createServer(async (request, response) => {
  const sendGate = request.url === '/api/v1/factory/hooks/send-gate';
  if ((!sendGate && request.url !== '/api/v1/factory/hooks') || request.headers['x-cowork-hook-token'] !== token) {
    response.writeHead(403).end();
    return;
  }
  const parts = [];
  for await (const part of request) parts.push(part);
  const event = JSON.parse(Buffer.concat(parts));
  if (sendGate) {
    sendQuestions.push(event);
    response.end(JSON.stringify({ decision: 'deny', reason: sendRefused, own_agent: false }));
    return;
  }
  observed.push(event.hook_event_name);
  response.end(JSON.stringify(event.hook_event_name === 'PermissionRequest' ? permission : context));
});

async function invoke(program, args, input, env) {
  const child = spawn(program, args, { env, stdio: ['pipe', 'pipe', 'inherit'], timeout: 10_000, killSignal: 'SIGKILL' });
  const closed = once(child, 'close');
  let output = '';
  child.stdout.setEncoding('utf8').on('data', piece => { output += piece; });
  child.stdin.end(JSON.stringify(input));
  assert.deepEqual(await closed, [0, null], args[0] + ' hook exit');
  return output;
}

try {
  await mkdir(session, { recursive: true, mode: 0o700 });
  await writeFile(join(session, 'tokens.json'), JSON.stringify({ hooks: token }), { mode: 0o600 });
  server.listen(join(factory, 'cowork.sock'));
  await once(server, 'listening');
  process.env.HOME = home; // The desktop installing the helpers owns this profile.
  const agentEnv = { HOME: join(home, 'agent-home'), COWORK_HOOK_TOKEN: token };
  const entry = '--cowork-factory-hook';
  const hook = (args, input) => invoke(join(profile, 'bin', 'cowork-hook'), args, input, agentEnv);
  installHookShim(profile, executable, entry);
  installCodexShellHelper(profile, executable, entry);
  installSendGateHelper(profile, executable, entry);
  assert.equal(await hook(['claude', session], { hook_event_name: 'UserPromptSubmit' }), '');
  assert.deepEqual(JSON.parse(await hook(['codex'], { hook_event_name: 'SessionStart' })), context);
  assert.equal(await invoke(join(profile, 'bin', 'cowork-codex-shell'), [], { tool_name: 'Bash', tool_input: { command: 'pwd' } }, agentEnv), '');

  // The gate answers its own refusal when the app never starts, so the
  // sidecar's words prove that the signed app ran it.
  const claudeConfig = join(home, 'agent-home', '.claude');
  const send = to => invoke(join(profile, 'bin', 'cowork-send-gate'), [session, claudeConfig, claudeConfig], {
    hook_event_name: 'PreToolUse', tool_name: 'SendMessage', tool_use_id: 'toolu_preview', tool_input: { to, message: 'preview hook fixture' },
  }, agentEnv);
  assert.equal(await send('a8fa8eb7ae2fcad2e'), '', 'an agent ID goes through with no refusal');
  assert.deepEqual(sendQuestions, [], 'the gate allows an agent ID without the sidecar');
  assert.deepEqual(JSON.parse(await send('preview-no-such-session')), {
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: sendRefused },
  });
  assert.deepEqual(sendQuestions, [{ tool_use_id: 'toolu_preview', to: 'preview-no-such-session', target: null }]);

  const expected = ['UserPromptSubmit', 'SessionStart'];
  if (!mac) {
    assert.deepEqual(JSON.parse(await hook(['claude', session], { hook_event_name: 'PermissionRequest' })), permission);
    expected.push('PermissionRequest');
    await timeHooks('Each cold hook starts the app');
  }
  await checkRelay();
  assert.deepEqual(observed, expected);
  console.log('Packaged Factory shims delivered progress, a permission decision through the native client and its fallback, Codex startup context, and the send gate\'s answers.');

  async function timeHooks(form) {
    const timed = async () => {
      const start = performance.now();
      await hook(['claude', session], { hook_event_name: 'UserPromptSubmit' });
      expected.push('UserPromptSubmit');
      return Math.round(performance.now() - start);
    };
    const report = (times, how) => {
      times.sort((a, b) => a - b);
      console.log(`${form}: ${times.length} ${how} took a median of ${times[times.length / 2]} ms and at most ${times.at(-1)} ms.`);
    };
    const inTurn = [];
    for (let run = 0; run < 20; run++) inTurn.push(await timed());
    report(inTurn, 'in turn');
    // As when many agents work at once, on a computer with few cores.
    report(await Promise.all(Array.from({ length: 20 }, timed)), 'at once');
    await allObserved(form);
  }

  // A progress hook gives up 2.5 s after its process starts and exits 0
  // (cowork-hook.ts's OBSERVATION_DEADLINE_MS). On a busy computer its request
  // may still wait for the stand-in then, which reads it a moment later. A hook
  // that took the whole 2.5 s to start sent nothing, so it never arrives.
  async function allObserved(form) {
    const end = performance.now() + LATE_HOOKS_MS;
    while (observed.length < expected.length && performance.now() < end) await sleep(50);
    assert.equal(observed.length, expected.length,
      `${form}: ${observed.length} of ${expected.length} hooks reached the sidecar, ${LATE_HOOKS_MS / 1000} s after the last one ended. A hook that takes 2.5 s to start sends nothing.`);
  }

  async function checkRelay() {
    let warmPermission = false;
    const relay = await startHookRelay(profile, client, (_session, hook) => { warmPermission ||= hook.event === 'PermissionRequest'; });
    try {
      installHookShim(profile, executable, entry, { client, socketPath: relay.socketPath });
      assert.deepEqual(JSON.parse(await hook(['claude', session], { hook_event_name: 'PermissionRequest' })), permission);
      expected.push('PermissionRequest');
      assert.ok(warmPermission, 'the bundled native client delivered the permission request to the relay');
      if (!mac) await timeHooks('Each warm hook goes through the relay');
    } finally {
      await relay.stop();
    }
    // Simulate a relay vanishing after the shim checks it. The native client
    // falls back to the installed app with the installing desktop's HOME.
    const switches = mac ? [] : LINUX_HOOK_SWITCHES;
    const fallback = await invoke(client, [relay.socketPath, executable, entry, ...switches, 'claude', session], { hook_event_name: 'PermissionRequest' }, { HOME: home });
    assert.deepEqual(JSON.parse(fallback), permission);
    expected.push('PermissionRequest');
  }
} finally {
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(home, { recursive: true, force: true });
}
