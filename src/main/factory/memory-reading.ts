import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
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

/* The kernel's pressure file gives percentages of the last ten seconds
   (Documentation/accounting/psi.rst). `some` is the time at least one task
   waited for memory, and `full` the time every non-idle task waited at once,
   which the kernel calls thrashing when it lasts. A tenth of the time is past
   the short stalls of ordinary reclaim, so 10% of `some` is a warning, and
   10% of `full`, when nothing at all ran, is critical. */
const STALLED_PERCENT = 10;

function parseLinuxReading(pressure: string, meminfo: string): FactoryMemoryReading | null {
  const some = /^some avg10=(\d+(?:\.\d+)?) /m.exec(pressure)?.[1];
  const full = /^full avg10=(\d+(?:\.\d+)?) /m.exec(pressure)?.[1];
  const total = /^SwapTotal:\s+(\d+) kB$/m.exec(meminfo)?.[1];
  const free = /^SwapFree:\s+(\d+) kB$/m.exec(meminfo)?.[1];
  if (!some || !full || !total || !free) return null;
  const level = Number(full) >= STALLED_PERCENT ? 'critical' : Number(some) >= STALLED_PERCENT ? 'warning' : 'normal';
  return { level, swap: ((Number(total) - Number(free)) / 1024).toFixed(2) + 'M' };
}

/* A kernel without pressure tracking has no file, or one that can't be read. */
async function readLinuxMemory(): Promise<FactoryMemoryReading | null> {
  try {
    const [pressure, meminfo] = await Promise.all([readFile('/proc/pressure/memory', 'utf8'), readFile('/proc/meminfo', 'utf8')]);
    return parseLinuxReading(pressure, meminfo);
  } catch {
    return null;
  }
}

/** Each read is independent, so a failed refresh cannot retain stale pressure. */
export function readFactoryMemory(platform: NodeJS.Platform = process.platform): Promise<FactoryMemoryReading | null> {
  if (platform === 'linux') return readLinuxMemory();
  if (platform !== 'darwin') return Promise.resolve(null);
  return new Promise((resolve) => {
    execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage'],
      { timeout: 1_000, killSignal: 'SIGKILL', maxBuffer: 1024, encoding: 'utf8' },
      (error, stdout) => resolve(error ? null : parseMemoryReading(stdout)));
  });
}
