import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { diagnostic } from '../../shared/diagnostics';
import type { ProcessRow } from '../server-os';

const LOGGER = 'main.factory.agent-processes';

/* How long a CLI the sweep ends gets to run its SessionEnd hooks, as a stop
   gives it (launcher.ts's claudeExitWaitMs). */
const SWEEP_GRACE_MS = 5_000;

/* One CLI this app started for a Factory agent: its pid, and its start as
   processStartedAt reads it, which tells it from a later process the OS gave
   the same pid. */
export interface AgentProcess {
  readonly pid: number;
  readonly startedAt: string;
  readonly sessionId: string;
}

export interface AgentProcessDeps {
  /* The record's file, in this app's userData. */
  readonly file: string;
  readonly startedAt: (pid: number) => Promise<string | null>;
  readonly processTree: (pid: number) => Promise<readonly ProcessRow[] | null>;
  readonly endProcesses: (tree: readonly ProcessRow[], graceMs?: number) => Promise<void>;
}

export interface AgentProcesses {
  /* Ends each CLI the last run recorded that still runs with its recorded
     start, and every process descended from it. The first call starts it,
     and every call answers the same promise, which never rejects. */
  sweep(): Promise<void>;
  /* Records a CLI this run started, once its start can be read. */
  started(pid: number, sessionId: string): Promise<void>;
  /* Drops an exited CLI from the record. */
  exited(pid: number): void;
}

function agentProcess(value: unknown): value is AgentProcess {
  if (typeof value !== 'object' || value === null) return false;
  const row = value as Record<string, unknown>;
  return typeof row.pid === 'number' && Number.isSafeInteger(row.pid) && row.pid > 1
    && typeof row.startedAt === 'string' && row.startedAt !== '' && typeof row.sessionId === 'string';
}

/*
 * The CLIs this app starts for Factory agents, kept on disk until each one
 * exits, so the next start ends the ones a crash or a kill left running: a
 * frozen writer whose app died sits stopped with no parent, holding its
 * folder, until something kills it. Only a recorded pid whose start still
 * matches gets a signal, so the user's own `claude` or `codex`, a pid the OS
 * gave a later process, and a second Cowork with its own userData stay. A
 * record whose start can't be read stays too.
 */
export function createAgentProcesses(deps: AgentProcessDeps): AgentProcesses {
  let records = load();
  const previous = [...records];
  /* The CLIs whose start is being read, and those of them that exited meanwhile. */
  const starting = new Set<number>();
  const exitedEarly = new Set<number>();
  let swept: Promise<void> | undefined;

  function load(): AgentProcess[] {
    try {
      const raw: unknown = JSON.parse(readFileSync(deps.file, 'utf8'));
      if (!Array.isArray(raw)) throw new Error('Expected an agent process list');
      const rows = raw.filter(agentProcess);
      if (rows.length !== raw.length) diagnostic(LOGGER, 'WARNING', 'invalid_factory_agent_process_record');
      return rows;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') diagnostic(LOGGER, 'WARNING', 'factory_agent_process_read_failed', error);
      return [];
    }
  }

  function save(): void {
    let temp: string | undefined;
    try {
      if (records.length === 0) {
        try { unlinkSync(deps.file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        return;
      }
      mkdirSync(path.dirname(deps.file), { recursive: true, mode: 0o700 });
      temp = deps.file + '.' + randomUUID();
      writeFileSync(temp, JSON.stringify(records), { mode: 0o600, flag: 'wx' });
      renameSync(temp, deps.file);
    } catch (error) {
      diagnostic(LOGGER, 'ERROR', 'factory_agent_process_write_failed', error);
      if (temp) {
        try { unlinkSync(temp); } catch { /* Creation may already have failed. */ }
      }
    }
  }

  async function end(record: AgentProcess): Promise<void> {
    if (await deps.startedAt(record.pid) !== record.startedAt) return;
    const tree = await deps.processTree(record.pid);
    if (!tree) return;
    const frozen = tree[0].stat.startsWith('T');
    diagnostic(LOGGER, 'INFO', 'factory_agent_process_swept', { session_id: record.sessionId, pid: record.pid, frozen, processes: tree.length });
    await deps.endProcesses(tree, frozen ? 0 : SWEEP_GRACE_MS);
  }

  return {
    sweep() {
      swept ??= Promise.allSettled(previous.map(end)).then(() => {
        records = records.filter(record => !previous.includes(record));
        save();
      });
      return swept;
    },
    async started(pid, sessionId) {
      starting.add(pid);
      const startedAt = await deps.startedAt(pid).finally(() => { starting.delete(pid); });
      if (exitedEarly.delete(pid) || startedAt === null) return;
      records = [...records.filter(record => record.pid !== pid), { pid, startedAt, sessionId }];
      save();
    },
    exited(pid) {
      if (starting.has(pid)) {
        exitedEarly.add(pid);
        return;
      }
      const left = records.filter(record => record.pid !== pid || previous.includes(record));
      if (left.length === records.length) return;
      records = left;
      save();
    },
  };
}
