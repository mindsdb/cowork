import { execFile } from 'node:child_process';
import type { MemoryLevel } from '../../shared/factory-contract';
import type { FactoryMemoryReading } from '../../shared/factory-launch';

const pressureLevels = new Map<string, MemoryLevel>([['1', 'normal'], ['2', 'warning'], ['4', 'critical']]);

/* sysctl -n prints the pressure code on one line and vm.swapusage on the next. */
function parseMemoryReading(stdout: string): FactoryMemoryReading | null {
  const lines = stdout.trim().split(/\r?\n/);
  if (lines.length !== 2) return null;
  const level = pressureLevels.get(lines[0].trim());
  const swap = /^\s*total\s*=\s*\d+(?:\.\d+)?[KMGT]?\s+used\s*=\s*(\d+(?:\.\d+)?[KMGT]?)\s+free\s*=\s*\d+(?:\.\d+)?[KMGT]?(?:\s+\(encrypted\))?\s*$/.exec(lines[1])?.[1];
  return level && swap ? { level, swap } : null;
}

/** Each read is independent, so a failed refresh cannot retain stale pressure. */
export function readFactoryMemory(platform: NodeJS.Platform = process.platform): Promise<FactoryMemoryReading | null> {
  if (platform !== 'darwin') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage'],
      { timeout: 1_000, killSignal: 'SIGKILL', maxBuffer: 1024, encoding: 'utf8' },
      (error, stdout) => resolve(error ? null : parseMemoryReading(stdout)));
  });
}
