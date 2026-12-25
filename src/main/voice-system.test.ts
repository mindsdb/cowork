import { describe, expect, it, vi } from 'vitest';
import { macScreenshotFolder, parseMacVolume, parseWinVolume, screenshotName, setVolume, takeScreenshot, volumeTarget, winVolumeScript, type SystemDeps } from './voice-system';

const deps = (over: Partial<SystemDeps>): SystemDeps => ({
  platform: 'darwin', execFile: vi.fn(), capture: vi.fn(async () => Buffer.from('png')), screenshotFolder: async () => '/Users/x/Desktop',
  writeNew: vi.fn(async () => undefined), join: (...p) => p.join('/'), now: () => new Date(2026, 11, 22, 5, 8, 1), ...over,
});

describe('step mode\'s system steps (voice-system.ts)', () => {
  it('a volume step is a notch from the level now; a level is clamped', () => {
    expect(volumeTarget({ step: 'up' }, 40)).toBe(46);
    expect(volumeTarget({ step: 'down' }, 3)).toBe(0);
    expect(volumeTarget({ level: 150 }, 40)).toBe(100);
    expect(volumeTarget({ mute: true }, 40)).toBeNull();
  });
  it('reads the level back on a Mac (osascript, execFile, no shell), and unmutes when turned up', async () => {
    let level = 40;
    let muted = true;
    const execFile = vi.fn(async (_f: string, args: string[]) => {
      const said = args.filter((a) => a !== '-e');
      for (const line of said) {
        const set = /set volume output volume (\d+)/.exec(line);
        if (set) level = Number(set[1]);
        if (line === 'set volume without output muted') muted = false;
        if (line === 'set volume with output muted') muted = true;
      }
      return { stdout: `output volume:${level}, input volume:75, alert volume:100, output muted:${muted}`, stderr: '' };
    });
    expect(await setVolume(deps({ execFile }), { step: 'up' })).toEqual({ ok: true, system: { volume: 46, muted: false } });
    expect(execFile.mock.calls.every(([file]) => file === 'osascript')).toBe(true);
    expect(await setVolume(deps({ execFile }), { mute: true })).toEqual({ ok: true, system: { volume: 46, muted: true } });
    expect(parseMacVolume('nothing')).toBeNull();
  });
  it('on a PC: PowerShell with Core Audio, only numbers in the script, the level read back', async () => {
    expect(winVolumeScript({ level: 50, mute: false })).toContain('[CoworkAudio]::Level = 0.50');
    expect(winVolumeScript({ level: 50, mute: false })).toContain('[CoworkAudio]::Muted = $false');
    expect(parseWinVolume('50 False')).toEqual({ volume: 50, muted: false });
    const execFile = vi.fn(async (_f: string, args: string[]) => ({ stdout: args.at(-1)!.includes('Level = 0.50') ? '50 False' : '20 False', stderr: '' }));
    expect(await setVolume(deps({ platform: 'win32', execFile }), { level: 50 })).toEqual({ ok: true, system: { volume: 50, muted: false } });
    expect(execFile.mock.calls[0][0]).toBe('powershell.exe');
  });
  it('a failure says so, never "Done"', async () => {
    const execFile = vi.fn(async () => { throw new Error('nope'); });
    expect(await setVolume(deps({ execFile }), { step: 'up' })).toEqual({ ok: false, error: "I couldn't change the volume." });
    expect(await setVolume(deps({ platform: 'linux' }), { step: 'up' })).toMatchObject({ ok: false });
  });
  it('a screenshot is saved as a new file where the OS keeps them, named as the OS names them', async () => {
    const writeNew = vi.fn(async () => undefined);
    expect(await takeScreenshot(deps({ writeNew }))).toEqual({ ok: true, system: { saved: 'Screenshot 2026-12-22 at 05.08.01.png', folder: '/Users/x/Desktop' } });
    expect(writeNew).toHaveBeenCalledWith('/Users/x/Desktop/Screenshot 2026-12-22 at 05.08.01.png', Buffer.from('png'));
    expect(screenshotName('win32', new Date(2026, 11, 22, 5, 8, 1))).toBe('Screenshot 2026-12-22 050801.png');
    expect(await takeScreenshot(deps({ capture: async () => null }))).toMatchObject({ ok: false, error: expect.stringContaining('Screen Recording') });
    expect(await takeScreenshot(deps({ writeNew: async () => { throw new Error('exists'); } }))).toMatchObject({ ok: false });
  });
  it('the Mac\'s screenshot place: the person\'s own, else the Desktop', async () => {
    const join = (...p: string[]) => p.join('/').replace(/\/+/g, '/');
    expect(await macScreenshotFolder(async () => ({ stdout: '~/Pictures/Shots\n', stderr: '' }), '/Users/x', join)).toBe('/Users/x/Pictures/Shots');
    expect(await macScreenshotFolder(async () => { throw new Error('unset'); }, '/Users/x', join)).toBe('/Users/x/Desktop');
  });
});
