// Speech clips (macOS `say` -> 48 kHz mono 16-bit WAV), a timed wav for Chromium's fake capture,
// and the renderer-side "clip mic": getUserMedia answered by a WebAudio stream the driver plays clips into.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
// Generated speech, never committed: under the system's temp folder unless HARNESS_CLIPS says where.
export const CLIP_DIR = process.env.HARNESS_CLIPS || join(tmpdir(), 'cowork-voice-clips');
export const VOICE = process.env.HARNESS_VOICE || 'Samantha';
export const RATE = 48_000;

/** The wav for `text` (cached): its path and duration in ms. */
export async function clip(text) {
  mkdirSync(CLIP_DIR, { recursive: true });
  const name = createHash('sha1').update(`${VOICE}|${text}`).digest('hex').slice(0, 12);
  const wav = join(CLIP_DIR, `${name}.wav`);
  if (!existsSync(wav)) {
    const aiff = join(CLIP_DIR, `${name}.aiff`);
    await run('say', ['-v', VOICE, '-r', '185', '-o', aiff, '--', text]);
    await run('afconvert', ['-f', 'WAVE', '-d', `LEI16@${RATE}`, '-c', '1', aiff, wav]);
  }
  return { wav, ms: wavMs(readFileSync(wav)) };
}

/** PCM data chunk of a 16-bit mono wav, and its duration. */
function pcmOf(buf) {
  let off = 12;
  while (off < buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'data') return buf.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size % 2);
  }
  throw new Error('no data chunk');
}
export function wavMs(buf) { return Math.round((pcmOf(buf).length / 2 / RATE) * 1000); }

function wavOf(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/** A timeline wav for COWORK_VOICE_FAKE_MIC: [{at_ms, text}] placed from the start; returns {wav, cues}. */
export async function timeline(items, out) {
  const parts = [];
  let cursor = 0;
  const cues = [];
  for (const { at_ms: at, text } of items) {
    const c = await clip(text);
    const gap = Math.max(0, at - cursor);
    parts.push(Buffer.alloc(Math.round((gap / 1000) * RATE) * 2));
    parts.push(pcmOf(readFileSync(c.wav)));
    cues.push({ text, start_ms: cursor + gap, end_ms: cursor + gap + c.ms });
    cursor += gap + c.ms;
  }
  parts.push(Buffer.alloc(RATE * 2 * 2));
  writeFileSync(out, wavOf(Buffer.concat(parts)));
  return { wav: out, cues };
}

/** Renderer script: getUserMedia({audio}) answers with a fresh WebAudio stream; window.__harnessMic.play(b64) plays a clip into it. */
export const CLIP_MIC_SCRIPT = `(() => {
  if (window.__harnessMic) return 'already';
  const ctx = new AudioContext({ sampleRate: 48000 });
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  const mic = { ctx, dest: null, cache: new Map(), opened: 0 };
  navigator.mediaDevices.getUserMedia = async (c) => {
    if (!c || !c.audio || c.video) return orig(c);
    await ctx.resume();
    mic.dest = ctx.createMediaStreamDestination();
    // A faint noise floor so the stream is never digital silence.
    const noise = ctx.createBufferSource();
    const buf = ctx.createBuffer(1, 48000, 48000);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * 0.0005;
    noise.buffer = buf; noise.loop = true; noise.connect(mic.dest); noise.start();
    mic.opened = Date.now();
    return mic.dest.stream;
  };
  mic.play = async (key, b64) => {
    if (!mic.dest) return { error: 'mic not open' };
    await ctx.resume();
    let audio = mic.cache.get(key);
    if (!audio) {
      const bin = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      audio = await ctx.decodeAudioData(bin.buffer);
      mic.cache.set(key, audio);
    }
    const src = ctx.createBufferSource();
    src.buffer = audio;
    src.connect(mic.dest);
    const start = Date.now();
    await new Promise((r) => { src.onended = r; src.start(); });
    return { start, end: Date.now() };
  };
  window.__harnessMic = mic;
  return 'installed';
})()`;
