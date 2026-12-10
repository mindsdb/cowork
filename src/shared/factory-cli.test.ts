import { describe, expect, it } from 'vitest';
import { MIN_RECORDED_CLAUDE_CODE_VERSION, MIN_RECORDED_CODEX_VERSION, isOlderVersion } from './factory-cli';

describe('isOlderVersion', () => {
  it('answers false for an equal version', () => {
    expect(isOlderVersion('2.1.310', '2.1.310')).toBe(false);
    expect(isOlderVersion('0.173.0', '0.173.0')).toBe(false);
  });

  it('answers true for an older version, comparing each part as a number', () => {
    expect(isOlderVersion('2.1.309', '2.1.310')).toBe(true);
    expect(isOlderVersion('2.0.999', '2.1.0')).toBe(true);
    expect(isOlderVersion('0.99.0', '0.173.0')).toBe(true);
    expect(isOlderVersion('1.9.9', '10.0.0')).toBe(true);
  });

  it('answers false for a newer version, comparing each part as a number', () => {
    expect(isOlderVersion('2.1.1000', '2.1.310')).toBe(false);
    expect(isOlderVersion('2.2.0', '2.1.310')).toBe(false);
    expect(isOlderVersion('10.0.0', '9.99.99')).toBe(false);
  });

  it('reads a missing part as 0 when the part counts differ', () => {
    expect(isOlderVersion('2.1', '2.1.0')).toBe(false);
    expect(isOlderVersion('2.1.0', '2.1')).toBe(false);
    expect(isOlderVersion('2.1', '2.1.1')).toBe(true);
    expect(isOlderVersion('2.1.0.1', '2.1')).toBe(false);
    expect(isOlderVersion('2', '2.0.1')).toBe(true);
  });

  it('reads a prerelease as older than its own release and newer than the one before', () => {
    expect(isOlderVersion('0.173.0-alpha.1', '0.173.0')).toBe(true);
    expect(isOlderVersion('0.173.0-rc-1', '0.173.0')).toBe(true);
    expect(isOlderVersion('0.173.1-alpha.1', '0.173.0')).toBe(false);
    expect(isOlderVersion('0.172.9-beta.2', '0.173.0')).toBe(true);
    expect(isOlderVersion('0.173.0', '0.173.0-alpha.1')).toBe(false);
    expect(isOlderVersion('0.173.0-alpha.2', '0.173.0-alpha.1')).toBe(false);
  });
});

describe('the recorded-tab minimums', () => {
  it('pins the oldest Claude Code and Codex releases that record a tab in full', () => {
    expect(MIN_RECORDED_CLAUDE_CODE_VERSION).toBe('2.1.310');
    expect(MIN_RECORDED_CODEX_VERSION).toBe('0.173.0');
    expect(isOlderVersion('2.1.309', MIN_RECORDED_CLAUDE_CODE_VERSION)).toBe(true);
    expect(isOlderVersion('2.1.322', MIN_RECORDED_CLAUDE_CODE_VERSION)).toBe(false);
    expect(isOlderVersion('0.172.9', MIN_RECORDED_CODEX_VERSION)).toBe(true);
  });
});
