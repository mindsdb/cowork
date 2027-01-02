import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFactoryMemory } from './memory-reading';

const sysctl = vi.hoisted(() => vi.fn<(
  file: string, args: string[], options: object, done: (error: Error | null, stdout: string) => void,
) => void>());
vi.mock('node:child_process', () => ({ execFile: sysctl }));
const proc = vi.hoisted(() => vi.fn<(path: string) => Promise<string>>());
vi.mock('node:fs/promises', () => ({ readFile: proc }));

const swap = 'total = 1024.00M  used = 32.50M  free = 991.50M  (encrypted)';

describe('the Mac memory reading', () => {
  beforeEach(() => { sysctl.mockReset(); });

  it.each([['1', 'normal'], ['2', 'warning'], ['4', 'critical']])('reads pressure %s and the amount of swap in use', async (code, level) => {
    sysctl.mockImplementation((_file, _args, _options, done) => done(null, code + '\n' + swap + '\n'));
    await expect(readFactoryMemory('darwin')).resolves.toEqual({ level, swap: '32.50M' });
    expect(sysctl).toHaveBeenCalledExactlyOnceWith('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage'],
      expect.objectContaining({ timeout: 1000, killSignal: 'SIGKILL' }), expect.any(Function));
  });

  it.each(['3\n' + swap, '1\n', '2\nunparsed swap', '4\n' + swap + '\nextra', 'not a reading'])('drops malformed output %s', async (stdout) => {
    sysctl.mockImplementation((_file, _args, _options, done) => done(null, stdout));
    await expect(readFactoryMemory('darwin')).resolves.toBeNull();
  });

  it.each(['ETIMEDOUT', 'ENOENT'])('drops even complete output after %s', async (code) => {
    sysctl.mockImplementation((_file, _args, _options, done) => done(Object.assign(new Error(code), { code }), '1\n' + swap));
    await expect(readFactoryMemory('darwin')).resolves.toBeNull();
  });

  it('skips sysctl on other platforms', async () => {
    await expect(readFactoryMemory('win32')).resolves.toBeNull();
    expect(sysctl).not.toHaveBeenCalled();
  });
});

describe('the Linux memory reading', () => {
  const pressure = (some: string, full: string) =>
    `some avg10=${some} avg60=0.45 avg300=0.10 total=74331\nfull avg10=${full} avg60=0.20 avg300=0.05 total=61012\n`;
  const meminfo = 'MemTotal:       16266820 kB\nMemFree:          412344 kB\nSwapCached:         1024 kB\nSwapTotal:       2097148 kB\nSwapFree:        2063868 kB\n';
  const files = (memory: string | Error, info = meminfo) => proc.mockImplementation(async (path) => {
    if (path === '/proc/meminfo') return info;
    if (path !== '/proc/pressure/memory' || memory instanceof Error) throw memory;
    return memory;
  });
  beforeEach(() => { sysctl.mockReset(); proc.mockReset(); });

  it.each([
    ['0.00', '0.00', 'normal'], ['9.99', '4.10', 'normal'], ['10.00', '0.00', 'warning'], ['62.18', '9.99', 'warning'], ['62.18', '10.00', 'critical'],
  ])('reads some %s and full %s as %s, with the swap in use', async (some, full, level) => {
    files(pressure(some, full));
    await expect(readFactoryMemory('linux')).resolves.toEqual({ level, swap: '32.50M' });
    expect(sysctl).not.toHaveBeenCalled();
  });

  it('gives no reading without a pressure file or with one it cannot read', async () => {
    files(Object.assign(new Error('no such file'), { code: 'ENOENT' }));
    await expect(readFactoryMemory('linux')).resolves.toBeNull();
    files('some avg10=0.00 avg60=0.00 avg300=0.00 total=0\n');
    await expect(readFactoryMemory('linux')).resolves.toBeNull();
    files(pressure('0.00', '0.00'), 'MemTotal: 1 kB\n');
    await expect(readFactoryMemory('linux')).resolves.toBeNull();
  });
});
