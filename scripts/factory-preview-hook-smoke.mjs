// Exercise the signed app's actual CLI and bundled relay client with a private
// fixture listener and account. No developer checkout or agent login is used
// by the hook process.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, join, resolve } from 'node:path';
import { installHookShim, installCodexShellHelper } from '../dist/main/main/factory/hook-shim.js';
import { startHookRelay } from '../dist/main/main/factory/hook-relay.js';

const app = resolve(process.argv[2]);
const executable = join(app, 'Contents', 'MacOS', basename(app, '.app'));
const client = join(app, 'Contents', 'Resources', 'factory', 'hook-relay-client');
assert.deepEqual(execFileSync('/usr/bin/lipo', ['-archs', client], { encoding: 'utf8' }).trim().split(/\s+/).sort(), ['arm64', 'x86_64']);

if (process.argv.includes('--signed')) {
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', client]);
  const team = file => /^TeamIdentifier=(.+)$/m.exec(spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', file], { encoding: 'utf8' }).stderr)?.[1];
  const appTeam = team(app);
  assert.ok(appTeam && appTeam !== 'not set');
  assert.equal(team(client), appTeam);
}

const home = await mkdtemp('/private/tmp/cw-preview-');
const profile = join(home, '.cowork-preview');
const factory = join(profile, 'factory');
const session = join(factory, 'sessions', '88db0200-6383-4954-a8d2-23dd4d6b2bf4');
const token = 'fixture-preview-hook';
const permission = { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny' } } };
const context = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'preview hook fixture' } };
const observed = [];
const server = createServer(async (request, response) => {
  if (request.url !== '/api/v1/factory/hooks' || request.headers['x-cowork-hook-token'] !== token) {
    response.writeHead(403).end();
    return;
  }
  const parts = [];
  for await (const part of request) parts.push(part);
  const event = JSON.parse(Buffer.concat(parts));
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
  assert.equal(await hook(['claude', session], { hook_event_name: 'UserPromptSubmit' }), '');
  assert.deepEqual(JSON.parse(await hook(['codex'], { hook_event_name: 'SessionStart' })), context);
  assert.equal(await invoke(join(profile, 'bin', 'cowork-codex-shell'), [], { tool_name: 'Bash', tool_input: { command: 'pwd' } }, agentEnv), '');

  let warmPermission = false;
  const relay = await startHookRelay(profile, client, (_session, hook) => { warmPermission ||= hook.event === 'PermissionRequest'; });
  try {
    installHookShim(profile, executable, entry, { client, socketPath: relay.socketPath });
    assert.deepEqual(JSON.parse(await hook(['claude', session], { hook_event_name: 'PermissionRequest' })), permission);
    assert.ok(warmPermission, 'the bundled native client delivered the permission request to the relay');
  } finally {
    await relay.stop();
  }
  // Simulate a relay vanishing after the shim checks it. The native client
  // falls back to the signed executable with the installing desktop's HOME.
  const fallback = await invoke(client, [relay.socketPath, executable, entry, 'claude', session], { hook_event_name: 'PermissionRequest' }, { HOME: home });
  assert.deepEqual(JSON.parse(fallback), permission);
  assert.deepEqual(observed, ['UserPromptSubmit', 'SessionStart', 'PermissionRequest', 'PermissionRequest']);
  console.log('Packaged Factory shims delivered progress, a permission decision through the native client and its fallback, and Codex startup context.');
} finally {
  if (server.listening) await new Promise(resolve => server.close(resolve));
  await rm(home, { recursive: true, force: true });
}
