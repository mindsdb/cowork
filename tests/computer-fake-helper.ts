/* A fake CoworkComputerHelper process for main's tests: it answers requests
   from `answer` and can emit events, exit, or stay silent. */
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import type { ChildProcess } from 'child_process';

export interface FakeHelper {
  child: ChildProcess;
  requests: Array<{ id: number; method: string; params: Record<string, unknown> }>;
  emit(event: Record<string, unknown>): void;
  exit(code?: number): void;
  args: string[];
}

export function fakeHelperSpawner(answer: (method: string, params: Record<string, unknown>) => unknown | Promise<unknown> = () => ({})) {
  const spawned: FakeHelper[] = [];
  const spawn = (_file: string, args: string[]): ChildProcess => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr, exitCode: null as number | null, kill: () => true }) as unknown as ChildProcess;
    const fake: FakeHelper = {
      child,
      args,
      requests: [],
      emit: (event) => stdout.write(`${JSON.stringify(event)}\n`),
      exit: (code = 1) => {
        (child as unknown as { exitCode: number }).exitCode = code;
        child.emit('exit', code, null);
      },
    };
    let buffer = '';
    stdin.setEncoding('utf8');
    stdin.on('data', (chunk: string) => {
      buffer += chunk;
      let at: number;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buffer.slice(0, at)) as { id: number; method: string; params: Record<string, unknown> };
        buffer = buffer.slice(at + 1);
        fake.requests.push(msg);
        void Promise.resolve(answer(msg.method, msg.params)).then((result) => {
          if (result === undefined) return;
          stdout.write(`${JSON.stringify({ id: msg.id, ok: true, result })}\n`);
        });
      }
    });
    spawned.push(fake);
    return child;
  };
  return { spawn, spawned };
}
