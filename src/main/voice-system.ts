/* Step-by-step mode's system steps (ENG-5770): the sound volume and a screenshot, on a Mac and on a PC. Each is said
 * from what is read back after it (the level, the file that was saved), never assumed. Do Not Disturb and notifications
 * have no API an app may use on either OS: the client says so and runs nothing. */
import type { ExecFile } from './computer-platform';

/** One volume step: up or down a notch, to a level (0-100), or muted / unmuted. */
export interface VolumeAsk { step?: 'up' | 'down'; level?: number; mute?: boolean }
export interface VolumeRead { volume: number; muted: boolean }
export interface SystemDeps {
  platform: NodeJS.Platform;
  execFile: ExecFile;
  /** The main display, as PNG bytes; null when the picture can't be taken (no screen-recording permission). */
  capture: () => Promise<Buffer | null>;
  /** Where the OS puts screenshots: the person's chosen place on a Mac (Desktop by default), Pictures\Screenshots on a PC. */
  screenshotFolder: () => Promise<string>;
  /** Writes a new file, never over one that is there (`wx`). */
  writeNew: (path: string, bytes: Buffer) => Promise<void>;
  join: (...parts: string[]) => string;
  now: () => Date;
}

/** A notch, as the volume keys move it (a sixteenth on a Mac; Windows' keys move 2, so a few of them). */
export const VOLUME_NOTCH = 6;
const clampLevel = (n: number) => Math.min(100, Math.max(0, Math.round(n)));

/** The level to set for a step, from the level now; null when the step only mutes or unmutes. */
export function volumeTarget(ask: VolumeAsk, now: number): number | null {
  if (typeof ask.level === 'number' && Number.isFinite(ask.level)) return clampLevel(ask.level);
  if (ask.step === 'up') return clampLevel(now + VOLUME_NOTCH);
  if (ask.step === 'down') return clampLevel(now - VOLUME_NOTCH);
  return null;
}

/** macOS: `get volume settings` → "output volume:40, input volume:75, alert volume:100, output muted:false". */
export function parseMacVolume(out: string): VolumeRead | null {
  const level = /output volume:(\d+)/.exec(out);
  const muted = /output muted:(true|false)/.exec(out);
  return level ? { volume: Number(level[1]), muted: muted?.[1] === 'true' } : null;
}

/* Windows: the default output's endpoint volume (Core Audio), through PowerShell. Only numbers go in. */
const WIN_AUDIO = `Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume { int a(); int b(); int c(); int d(); int SetMasterVolumeLevelScalar(float level, System.Guid ctx); int e(); int GetMasterVolumeLevelScalar(out float level); int f(); int g(); int h(); int i(); int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, System.Guid ctx); int GetMute(out bool mute); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice { int Activate(ref System.Guid id, int ctx, int p, out IAudioEndpointVolume v); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int a(); int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice d); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator { }
public static class CoworkAudio {
  static IAudioEndpointVolume V() { var e = (IMMDeviceEnumerator)(new MMDeviceEnumerator()); IMMDevice d; Marshal.ThrowExceptionForHR(e.GetDefaultAudioEndpoint(0, 1, out d)); var id = typeof(IAudioEndpointVolume).GUID; IAudioEndpointVolume v; Marshal.ThrowExceptionForHR(d.Activate(ref id, 23, 0, out v)); return v; }
  public static float Level { get { float l; Marshal.ThrowExceptionForHR(V().GetMasterVolumeLevelScalar(out l)); return l; } set { Marshal.ThrowExceptionForHR(V().SetMasterVolumeLevelScalar(value, System.Guid.Empty)); } }
  public static bool Muted { get { bool m; Marshal.ThrowExceptionForHR(V().GetMute(out m)); return m; } set { Marshal.ThrowExceptionForHR(V().SetMute(value, System.Guid.Empty)); } }
}
'@`;
/** The PowerShell for a PC: optionally a level and a mute set, then the read ("40 False"). */
export function winVolumeScript(set: { level?: number | null; mute?: boolean }): string {
  const lines = [WIN_AUDIO];
  if (typeof set.level === 'number') lines.push(`[CoworkAudio]::Level = ${(clampLevel(set.level) / 100).toFixed(2)}`);
  if (typeof set.mute === 'boolean') lines.push(`[CoworkAudio]::Muted = $${set.mute ? 'true' : 'false'}`);
  lines.push('Write-Output ("{0} {1}" -f [math]::Round([CoworkAudio]::Level * 100), [CoworkAudio]::Muted)');
  return lines.join('\n');
}
export function parseWinVolume(out: string): VolumeRead | null {
  const m = /(\d+)\s+(True|False)/i.exec(out);
  return m ? { volume: Number(m[1]), muted: m[2].toLowerCase() === 'true' } : null;
}

/** The volume step, then the level read back. */
export async function setVolume(deps: SystemDeps, ask: VolumeAsk): Promise<{ ok: true; system: VolumeRead } | { ok: false; error: string }> {
  try {
    if (deps.platform === 'darwin') {
      const read = async () => parseMacVolume((await deps.execFile('osascript', ['-e', 'get volume settings'], { timeout: 5_000 })).stdout);
      const before = await read();
      if (!before) return { ok: false, error: "I couldn't read the volume." };
      const level = volumeTarget(ask, before.volume);
      // Turning it up or setting a level unmutes, as the keys do.
      if (level !== null) await deps.execFile('osascript', ['-e', `set volume output volume ${level}`, ...(ask.step !== 'down' && before.muted ? ['-e', 'set volume without output muted'] : [])], { timeout: 5_000 });
      if (typeof ask.mute === 'boolean') await deps.execFile('osascript', ['-e', ask.mute ? 'set volume with output muted' : 'set volume without output muted'], { timeout: 5_000 });
      const after = await read();
      return after ? { ok: true, system: after } : { ok: false, error: "I couldn't read the volume." };
    }
    if (deps.platform === 'win32') {
      const run = async (script: string) => parseWinVolume((await deps.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { timeout: 15_000 })).stdout);
      const needsNow = ask.step !== undefined && typeof ask.level !== 'number';
      const before = needsNow ? await run(winVolumeScript({})) : null;
      if (needsNow && !before) return { ok: false, error: "I couldn't read the volume." };
      const level = volumeTarget(ask, before?.volume ?? 0);
      const after = await run(winVolumeScript({ level, ...(typeof ask.mute === 'boolean' ? { mute: ask.mute } : level !== null && ask.step !== 'down' ? { mute: false } : {}) }));
      return after ? { ok: true, system: after } : { ok: false, error: "I couldn't read the volume." };
    }
    return { ok: false, error: 'That only works in the desktop app on a Mac or a PC.' };
  } catch {
    return { ok: false, error: "I couldn't change the volume." };
  }
}

const pad = (n: number) => String(n).padStart(2, '0');
/** The file name the OS itself would give: "Screenshot 2026-12-22 at 05.08.01.png" on a Mac, "Screenshot 2026-12-22 050801.png" on a PC. */
export function screenshotName(platform: NodeJS.Platform, at: Date): string {
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  return platform === 'darwin'
    ? `Screenshot ${day} at ${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}.png`
    : `Screenshot ${day} ${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}.png`;
}

/** The main display saved as a new file where the OS keeps screenshots: its folder and name, for the line. */
export async function takeScreenshot(deps: SystemDeps): Promise<{ ok: true; system: { saved: string; folder: string } } | { ok: false; error: string }> {
  if (deps.platform !== 'darwin' && deps.platform !== 'win32') return { ok: false, error: 'That only works in the desktop app on a Mac or a PC.' };
  const bytes = await deps.capture().catch(() => null);
  if (!bytes?.length) return { ok: false, error: deps.platform === 'darwin' ? "I couldn't take the screenshot: Cowork needs Screen Recording in Privacy & Security." : "I couldn't take the screenshot." };
  try {
    const folder = await deps.screenshotFolder();
    const name = screenshotName(deps.platform, deps.now());
    await deps.writeNew(deps.join(folder, name), bytes);
    return { ok: true, system: { saved: name, folder } };
  } catch {
    return { ok: false, error: "I took the screenshot but couldn't save it." };
  }
}

/** macOS: the person's screenshot place (`defaults read com.apple.screencapture location`), else the Desktop. */
export async function macScreenshotFolder(execFile: ExecFile, home: string, join: (...p: string[]) => string): Promise<string> {
  const said = await execFile('defaults', ['read', 'com.apple.screencapture', 'location'], { timeout: 3_000 }).then((r) => r.stdout.trim()).catch(() => '');
  const place = said.startsWith('~') ? join(home, said.slice(1)) : said;
  return place && place.startsWith('/') ? place : join(home, 'Desktop');
}
