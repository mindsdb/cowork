import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codexHookDefinitions, codexShellHookCommand } from './codex-args';
import { hookTrustFromList, readCodexHookTrust } from './codex-hook-trust';

const HOME = '/Users/me/.cowork/accounts/a1';
const SHELL = codexShellHookCommand(HOME);

/* A hook as Codex 0.175.0's `hooks/list` lists it, without the fields the
   trust doesn't read. */
function hook(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: '/session-flags/config.toml:pre_tool_use:1:0', eventName: 'preToolUse', matcher: '^Bash$', handlerType: 'command',
    command: SHELL, source: 'sessionFlags', trustStatus: 'trusted', enabled: true, currentHash: 'sha256:00',
    ...fields,
  };
}

function listed(...hooks: Record<string, unknown>[]): unknown {
  return { data: [{ cwd: '/Users/me', errors: [], warnings: [], hooks }] };
}

const OTHER = hook({ key: '/session-flags/config.toml:pre_tool_use:0:0', matcher: '^mcp__', command: `'${HOME}/bin/cowork-hook' codex` });

describe('hookTrustFromList', () => {
  it('trusts Cowork’s hooks when each is trusted and enabled and the shell check is among them', () => {
    expect(hookTrustFromList(listed(OTHER, hook()), SHELL)).toBe('trusted');
  });

  it.each([
    ['untrusted', { trustStatus: 'untrusted' }],
    ['modified since the user trusted it', { trustStatus: 'modified' }],
    ['turned off', { enabled: false }],
  ])('says untrusted when one of them is %s', (_case, fields) => {
    expect(hookTrustFromList(listed(OTHER, hook(fields)), SHELL)).toBe('untrusted');
    expect(hookTrustFromList(listed({ ...OTHER, ...fields }, hook()), SHELL)).toBe('untrusted');
  });

  it('reads only the hooks Cowork passed: the user’s own untrusted hook doesn’t count', () => {
    const own = hook({ source: 'user', trustStatus: 'untrusted', matcher: '.*', command: 'my-hook' });
    expect(hookTrustFromList(listed(own, OTHER, hook()), SHELL)).toBe('trusted');
  });

  it.each([
    ['missing', listed(OTHER)],
    ['another command', listed(OTHER, hook({ command: `'/Users/other/.cowork/bin/cowork-codex-shell'` }))],
    ['another matcher', listed(OTHER, hook({ matcher: 'Bash' }))],
    ['the user’s own', listed(OTHER, hook({ source: 'user' }))],
  ])('says not listed when the shell check is %s, as when Codex’s hooks are turned off', (_case, result) => {
    expect(hookTrustFromList(result, SHELL)).toBe('not_listed');
  });

  it('says not listed for an answer that lists no hook at all', () => {
    expect(hookTrustFromList({ data: [] }, SHELL)).toBe('not_listed');
    expect(hookTrustFromList(listed(), SHELL)).toBe('not_listed');
  });

  it.each([
    ['no data', {}],
    ['a hook of another shape', listed(hook({ enabled: 'yes' }))],
    ['an entry with no hooks', { data: [{ cwd: '/Users/me' }] }],
    ['null', null],
  ])('can’t say for an answer with %s', (_case, result) => {
    expect(hookTrustFromList(result, SHELL)).toBe('unread');
  });
});

/* A codex that speaks just enough of `codex app-server`'s stdio JSON-RPC:
   it records its argv, working folder and FAKE_MARK, then answers per
   FAKE_MODE. */
const FAKE_CODEX = `#!${process.execPath}
const { writeFileSync } = require('node:fs');
writeFileSync(process.env.FAKE_RECORD, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), mark: process.env.FAKE_MARK }));
const mode = process.env.FAKE_MODE;
if (mode === 'exit') process.exit(3);
let buffered = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffered += chunk;
  let at;
  while ((at = buffered.indexOf('\\n')) >= 0) {
    const message = JSON.parse(buffered.slice(0, at));
    buffered = buffered.slice(at + 1);
    if (mode === 'hang') continue;
    if (message.id === 1) process.stdout.write('not json\\n' + JSON.stringify({ id: 1, result: { userAgent: 'fake' } }) + '\\n');
    if (message.method === 'initialized') process.stdout.write(JSON.stringify({ method: 'some/notification', params: {} }) + '\\n');
    if (message.id === 2) {
      if (message.params.cwds.length !== 1) process.exit(4);
      const answer = mode === 'error' ? { id: 2, error: { code: -32601, message: 'no such method' } } : { id: 2, result: JSON.parse(process.env.FAKE_RESULT) };
      const line = JSON.stringify(answer) + '\\n';
      /* In two writes, as a pipe may deliver it. */
      process.stdout.write(line.slice(0, 20));
      setTimeout(() => process.stdout.write(line.slice(20)), 20);
    }
  }
});
`;

describe('readCodexHookTrust', () => {
  let dir: string;
  let codexPath: string;
  let record: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'codex-hook-trust-'));
    codexPath = join(dir, 'codex');
    record = join(dir, 'record.json');
    await writeFile(codexPath, FAKE_CODEX);
    await chmod(codexPath, 0o755);
  });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  /* The account home is the temporary folder, where the read runs. */
  const trusted = () => listed(OTHER, hook({ command: codexShellHookCommand(dir) }));
  function env(mode: string, result: unknown = trusted()): Record<string, string> {
    return { FAKE_MODE: mode, FAKE_RESULT: JSON.stringify(result), FAKE_RECORD: record, FAKE_MARK: 'tab env' };
  }

  it('asks the tab’s codex, in its environment and with the launch’s hook definitions, and reads its answer', async () => {
    expect(await readCodexHookTrust({ codexPath, env: env('answer'), accountHome: dir })).toBe('trusted');
    const seen = JSON.parse(await readFile(record, 'utf8')) as { argv: string[]; cwd: string; mark: string };
    expect(seen.argv).toEqual(['app-server', ...codexHookDefinitions(dir)]);
    expect(seen.mark).toBe('tab env');
    expect(await realpath(seen.cwd)).toBe(await realpath(dir));
    const untrusted = listed(OTHER, hook({ command: codexShellHookCommand(dir), trustStatus: 'untrusted' }));
    expect(await readCodexHookTrust({ codexPath, env: env('answer', untrusted), accountHome: dir })).toBe('untrusted');
    /* Another home's shell check isn't this one's. */
    expect(await readCodexHookTrust({ codexPath, env: env('answer', listed(OTHER, hook())), accountHome: dir })).toBe('not_listed');
  });

  it.each(['exit', 'error'])('can’t say when codex answers with %s', async (mode) => {
    expect(await readCodexHookTrust({ codexPath, env: env(mode), accountHome: dir })).toBe('unread');
  });

  it('can’t say when codex never answers, past the timeout', async () => {
    expect(await readCodexHookTrust({ codexPath, env: env('hang'), accountHome: dir }, 300)).toBe('unread');
  });

  it('can’t say when there is no codex at the path, or no Cowork home to run it in', async () => {
    expect(await readCodexHookTrust({ codexPath: join(dir, 'gone'), env: env('answer'), accountHome: dir })).toBe('unread');
    expect(await readCodexHookTrust({ codexPath, env: env('answer'), accountHome: join(dir, 'gone') })).toBe('unread');
  });
});
