import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProcessRow } from '../server-os';
import { createAgentProcesses, type AgentProcessDeps } from './agent-processes';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function setUp(saved?: unknown, starts: Record<number, string | null> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cowork-agent-processes-'));
  dirs.push(dir);
  const file = path.join(dir, 'userData', 'factory-agent-processes.json');
  if (saved !== undefined) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(saved));
  }
  const tree = (pid: number, stat = 'S'): ProcessRow[] => [
    { pid, ppid: 1, pgid: pid, stat, startedAt: 'ps start' },
    { pid: pid + 1, ppid: pid, pgid: pid + 1, stat, startedAt: 'ps start' },
  ];
  const stats: Record<number, string> = {};
  const deps: AgentProcessDeps = {
    file,
    startedAt: vi.fn(async (pid: number) => starts[pid] ?? null),
    processTree: vi.fn(async (pid: number) => tree(pid, stats[pid])),
    endProcesses: vi.fn(async () => undefined),
  };
  const saved_ = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null);
  return { deps, file, stats, saved: saved_, tree };
}

describe("the record of the agents' CLIs and the start's sweep", () => {
  it('ends each CLI the last run left that runs with its recorded start, with its commands, and only those', async () => {
    const h = setUp([
      { pid: 100, startedAt: 'Wed Dec 16 11:49:24 2026', sessionId: 'build' },
      { pid: 200, startedAt: 'Wed Dec 16 11:49:25 2026', sessionId: 'plan' },
      { pid: 300, startedAt: 'Wed Dec 16 11:49:26 2026', sessionId: 'review' },
      { pid: 400, startedAt: 'Wed Dec 16 11:49:27 2026', sessionId: 'frozen' },
    ], {
      100: 'Wed Dec 16 11:49:24 2026',
      200: 'Wed Dec 16 12:00:00 2026', // The OS gave the pid to a later process.
      300: null, // Gone, or its start can't be read.
      400: 'Wed Dec 16 11:49:27 2026',
    });
    h.stats[400] = 'T+';
    const processes = createAgentProcesses(h.deps);
    const sweep = processes.sweep();
    expect(processes.sweep()).toBe(sweep);
    await sweep;
    expect(vi.mocked(h.deps.endProcesses).mock.calls).toEqual([
      [h.tree(100), 5_000],
      // A frozen writer acts on no other signal, and must not run again.
      [h.tree(400, 'T+'), 0],
    ]);
    expect(h.saved()).toBeNull();
  });

  it("keeps this run's CLIs on disk until each exits, readable by this user alone", async () => {
    const h = setUp(undefined, { 7: 'Wed Dec 16 13:00:00 2026', 8: 'Wed Dec 16 13:00:01 2026' });
    const processes = createAgentProcesses(h.deps);
    await processes.sweep();
    await processes.started(7, 'build');
    await processes.started(8, 'plan');
    expect(h.saved()).toEqual([
      { pid: 7, startedAt: 'Wed Dec 16 13:00:00 2026', sessionId: 'build' },
      { pid: 8, startedAt: 'Wed Dec 16 13:00:01 2026', sessionId: 'plan' },
    ]);
    if (process.platform !== 'win32') expect(fs.statSync(h.file).mode & 0o777).toBe(0o600);
    processes.exited(7);
    expect(h.saved()).toEqual([{ pid: 8, startedAt: 'Wed Dec 16 13:00:01 2026', sessionId: 'plan' }]);
    processes.exited(8);
    expect(h.saved()).toBeNull();
    expect(h.deps.endProcesses).not.toHaveBeenCalled();
  });

  it('records no CLI that exits while its start is read, nor one whose start cannot be read', async () => {
    const h = setUp(undefined, { 9: 'Wed Dec 16 13:00:00 2026' });
    let read: (value: string) => void = () => undefined;
    vi.mocked(h.deps.startedAt).mockImplementationOnce(() => new Promise(resolve => { read = resolve; }));
    const processes = createAgentProcesses(h.deps);
    const starting = processes.started(9, 'build');
    processes.exited(9);
    read('Wed Dec 16 13:00:00 2026');
    await starting;
    await processes.started(10, 'plan');
    expect(h.saved()).toBeNull();
  });

  it("leaves this run's CLIs out of its sweep, and sweeps the rows it can read of a record with one it can't", async () => {
    const h = setUp([{ pid: 100, startedAt: 'Wed Dec 16 11:49:24 2026', sessionId: 'build' }, { pid: 'x' }], {
      100: 'Wed Dec 16 11:49:24 2026', 5: 'Wed Dec 16 13:00:00 2026',
    });
    const processes = createAgentProcesses(h.deps);
    await processes.started(5, 'plan');
    await processes.sweep();
    expect(vi.mocked(h.deps.endProcesses).mock.calls.map(([tree]) => tree[0].pid)).toEqual([100]);
    expect(h.saved()).toEqual([{ pid: 5, startedAt: 'Wed Dec 16 13:00:00 2026', sessionId: 'plan' }]);
  });
});
