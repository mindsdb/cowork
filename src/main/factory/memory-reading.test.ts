import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFactoryMemory } from './memory-reading';

const sysctl = vi.hoisted(() => vi.fn<(
  file: string, args: string[], options: object, done: (error: Error | null, stdout: string) => void,
) => void>());
vi.mock('node:child_process', () => ({ execFile: sysctl }));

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
    await expect(readFactoryMemory('linux')).resolves.toBeNull();
    expect(sysctl).not.toHaveBeenCalled();
  });
});
