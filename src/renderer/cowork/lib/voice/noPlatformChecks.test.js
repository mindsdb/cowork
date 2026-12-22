// The voice agent is one agent on every OS (ENG-5822): the call, the widget's
// state, the speech arbiter, the narrator, pre-roll, the step loop, Ask
// before and the stuck ladder behave the same on a Mac and a PC. Only main's
// ComputerPlatform (src/main/computer-platform.ts) knows the OS. This test
// fails when a file here starts asking which OS it runs on.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = join(process.cwd(), 'src', 'renderer', 'cowork', 'lib', 'voice');

// What asking for the OS looks like: host.isMac() / getPlatform(), Node's
// process.platform, the browser's navigator.platform / userAgentData /
// userAgent, and the OS names themselves.
const PLATFORM_CHECK = /\bisMac\b|\bisWindows\b|\bisLinux\b|getPlatform\b|process\.platform|navigator\.(platform|userAgent|userAgentData)|['"](darwin|win32|linux|macos|windows)['"]/i;

const sources = readdirSync(DIR).filter((f) => /\.(js|jsx|ts|tsx)$/.test(f) && !/\.test\./.test(f));

describe('the renderer voice agent has no platform checks', () => {
  it('has sources to check', () => {
    expect(sources.length).toBeGreaterThan(10);
  });

  it.each(sources)('%s never asks which OS it runs on', (file) => {
    const lines = readFileSync(join(DIR, file), 'utf8').split('\n');
    const found = lines
      .map((line, i) => ({ line: line.trim(), at: i + 1 }))
      .filter(({ line }) => !line.startsWith('//') && !line.startsWith('*') && !line.startsWith('/*') && PLATFORM_CHECK.test(line))
      .map(({ line, at }) => `${file}:${at}: ${line}`);
    expect(found).toEqual([]);
  });

  it('catches a check when one is added', () => {
    expect(PLATFORM_CHECK.test("if (host.isMac()) speak('x');")).toBe(true);
    expect(PLATFORM_CHECK.test("const os = host.getPlatform() === 'win32';")).toBe(true);
    expect(PLATFORM_CHECK.test('if (navigator.platform.startsWith("Mac")) {}')).toBe(true);
    expect(PLATFORM_CHECK.test("speak('Opening Notes');")).toBe(false);
  });
});
