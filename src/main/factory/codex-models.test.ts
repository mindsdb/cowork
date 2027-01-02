import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as cp from 'child_process';
import { homedir } from 'os';

/* child_process is mocked so nothing spawns; each test says what the run
   answers. */
vi.mock('child_process');
const uvPaths = vi.hoisted(() => ({
  lookUpOnPath: vi.fn(),
  getEnvPath: vi.fn(() => '/login/shell/bin:/usr/bin'),
  primeLoginShellPath: vi.fn(async () => {}),
}));
vi.mock('../uv-paths', () => uvPaths);

import { codexModelsFromCatalog, readCodexBundledModels } from './codex-models';

const CODEX = '/opt/homebrew/bin/codex';

type ExecCallback = (err: Error | null, stdout: string, stderr: string) => void;
interface ExecOptions {
  env: NodeJS.ProcessEnv; cwd: string; timeout: number; killSignal: string; maxBuffer: number; encoding: string;
}

/* An entry as `codex debug models --bundled` prints it on Codex 0.175.0,
   without the fields Cowork doesn't read. */
function entry(slug: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    slug,
    display_name: slug.toUpperCase(),
    description: 'A model.',
    default_reasoning_level: 'medium',
    supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(effort => ({ effort, description: effort })),
    visibility: 'list',
    priority: 1,
    base_instructions: 'You are Codex.'.repeat(1000),
    ...fields,
  };
}

const CATALOG = JSON.stringify({
  models: [
    entry('gpt-6.2-sol', { display_name: 'GPT-6.2-Sol', priority: 1 }),
    entry('gpt-6-astra', { display_name: 'GPT-6-Astra', priority: 5 }),
    entry('gpt-6.1-terra', { display_name: 'GPT-6.1 Terra', priority: 3 }),
    entry('gpt-6-luna', {
      display_name: 'GPT-6-Luna', priority: 7,
      supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max'].map(effort => ({ effort, description: effort })),
    }),
    entry('gpt-daybreak-blue-latest', { display_name: 'Daybreak Blue', visibility: 'hide', priority: 11 }),
    entry('codex-auto-review', { display_name: 'Codex Auto Review', visibility: 'hide', priority: 43 }),
  ],
});

const LISTED = [
  { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  { id: 'gpt-6-astra', name: 'GPT-6-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
  { id: 'gpt-6-luna', name: 'GPT-6-Luna', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
];

describe('codexModelsFromCatalog', () => {
  it("lists the models Codex's picker shows, in Codex's priority order, with each one's efforts", () => {
    expect(codexModelsFromCatalog(CATALOG)).toEqual(LISTED);
  });

  it('keeps the printed order for equal priorities, and puts an entry with no number last', () => {
    const catalog = JSON.stringify({ models: [
      entry('gpt-c', { priority: 'first' }), entry('gpt-b', { priority: 2 }), entry('gpt-a', { priority: 2 }), entry('gpt-d', { priority: 1 }),
    ] });
    expect(codexModelsFromCatalog(catalog)?.map(({ id }) => id)).toEqual(['gpt-d', 'gpt-b', 'gpt-a', 'gpt-c']);
  });

  it('leaves out an entry the launch would refuse or that lacks the fields Codex prints, and keeps the rest', () => {
    const catalog = JSON.stringify({ models: [
      entry('-m'), entry('gpt x'), entry(''), { ...entry('gpt-no-levels'), supported_reasoning_levels: undefined },
      { ...entry('gpt-no-visibility'), visibility: undefined }, null, 'gpt-6', [entry('gpt-nested')],
      entry('gpt-6-sol'),
    ] });
    expect(codexModelsFromCatalog(catalog)?.map(({ id }) => id)).toEqual(['gpt-6-sol']);
  });

  it("drops effort levels Cowork doesn't pass to Codex, and names a model by its id when Codex gives no name", () => {
    const catalog = JSON.stringify({ models: [entry('gpt-6-sol', {
      display_name: ' ',
      supported_reasoning_levels: [{ effort: 'ultra' }, { effort: 'extreme' }, { effort: 'low' }, null, 'high', { effort: 3 }],
    })] });
    expect(codexModelsFromCatalog(catalog)).toEqual([{ id: 'gpt-6-sol', name: 'gpt-6-sol', efforts: ['low', 'ultra'] }]);
  });

  it('lists a model once when the catalog repeats its id', () => {
    const catalog = JSON.stringify({ models: [entry('gpt-6-sol', { display_name: 'First', priority: 2 }), entry('gpt-6-sol', { display_name: 'Second', priority: 1 })] });
    expect(codexModelsFromCatalog(catalog)).toEqual([{ id: 'gpt-6-sol', name: 'Second', efforts: LISTED[0].efforts }]);
  });

  it('answers an empty list for a catalog with no listed model', () => {
    expect(codexModelsFromCatalog('{"models": []}')).toEqual([]);
    expect(codexModelsFromCatalog(JSON.stringify({ models: [entry('gpt-hidden', { visibility: 'hide' })] }))).toEqual([]);
  });

  it.each([
    ['text that is not JSON', 'error: unrecognized subcommand'],
    ['an empty output', ''],
    ['a list', '[]'],
    ['no models field', '{}'],
    ['a null models field', '{"models": null}'],
    ['a models object', '{"models": {}}'],
  ])('answers null for %s', (_label, stdout) => {
    expect(codexModelsFromCatalog(stdout)).toBeNull();
  });
});

describe('readCodexBundledModels', () => {
  function onPath(found: 'found' | 'not_found' | 'failed' = 'found'): void {
    uvPaths.lookUpOnPath.mockImplementation(async (cmd: string) => {
      if (cmd !== 'codex') return { kind: 'not_found' };
      return found === 'found' ? { kind: 'found', path: CODEX } : { kind: found };
    });
  }

  const stdin = { end: vi.fn() };

  function runs(answer: { stdout: string } | { error: Error }): void {
    vi.mocked(cp.execFile).mockImplementation(((file: string, _args: string[], _options: ExecOptions, callback: ExecCallback) => {
      if (file !== CODEX) throw new Error(`unexpected run of ${file}`);
      if ('error' in answer) callback(answer.error, '', '');
      else callback(null, answer.stdout, '');
      return { stdin } as never;
    }) as never);
  }

  function theRun(): { file: string; args: string[]; options: ExecOptions } {
    const calls = vi.mocked(cp.execFile).mock.calls;
    expect(calls).toHaveLength(1);
    const [file, args, options] = calls[0];
    return { file, args: args as string[], options: options as unknown as ExecOptions };
  }

  beforeEach(() => {
    vi.mocked(cp.execFile).mockReset();
    uvPaths.lookUpOnPath.mockReset();
    uvPaths.primeLoginShellPath.mockClear();
    stdin.end.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('answers the listed models of the codex on the login shell PATH', async () => {
    onPath();
    runs({ stdout: CATALOG });

    await expect(readCodexBundledModels()).resolves.toEqual({ kind: 'models', models: LISTED });
    expect(uvPaths.primeLoginShellPath).toHaveBeenCalled();
  });

  it('runs only `codex debug models --bundled`, which reads no sign-in, from the home folder with stdin closed', async () => {
    onPath();
    runs({ stdout: CATALOG });

    await readCodexBundledModels();

    const { file, args, options } = theRun();
    expect(file).toBe(CODEX);
    expect(args).toEqual(['debug', 'models', '--bundled']);
    expect(options.cwd).toBe(homedir());
    expect(stdin.end).toHaveBeenCalledOnce();
  });

  it('runs for 10 s at most, killed with SIGKILL, room for the whole catalog, in the app-stripped environment', async () => {
    vi.stubEnv('COWORK_PROBE_SETTING', 'app-only');
    vi.stubEnv('CODEX_HOME', '/Users/someone/.codex');
    onPath();
    runs({ stdout: CATALOG });

    await readCodexBundledModels();

    const { options } = theRun();
    expect(options.timeout).toBe(10_000);
    expect(options.killSignal).toBe('SIGKILL');
    /* Codex 0.175.0 prints about 900 KB. */
    expect(options.maxBuffer).toBeGreaterThanOrEqual(4 * 1024 * 1024);
    expect(options.encoding).toBe('utf8');
    expect(options.env.PATH).toBe('/login/shell/bin:/usr/bin');
    expect(options.env.COWORK_PROBE_SETTING).toBeUndefined();
    expect(options.env.CODEX_HOME).toBe('/Users/someone/.codex');
  });

  it('answers not_installed when the PATH lookup does not find codex, and runs nothing', async () => {
    onPath('not_found');
    runs({ stdout: CATALOG });

    await expect(readCodexBundledModels()).resolves.toEqual({ kind: 'not_installed' });
    expect(cp.execFile).not.toHaveBeenCalled();
  });

  it('answers failed, not not_installed, when the PATH lookup itself fails, and runs nothing', async () => {
    onPath('failed');
    runs({ stdout: CATALOG });

    await expect(readCodexBundledModels()).resolves.toEqual({ kind: 'failed' });
    expect(cp.execFile).not.toHaveBeenCalled();
  });

  it.each([
    ['an older Codex without the command exits with an error', { error: Object.assign(new Error('Command failed'), { code: 2 }) }],
    ['the run times out', { error: Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGKILL', code: null }) }],
    ['the output is past the buffer', { error: Object.assign(new Error('stdout maxBuffer length exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }) }],
    ['the output is not a catalog', { stdout: 'Usage: codex debug models [OPTIONS]\n' }],
  ])('answers failed when %s', async (_label, answer) => {
    onPath();
    runs(answer);

    await expect(readCodexBundledModels()).resolves.toEqual({ kind: 'failed' });
  });
});
