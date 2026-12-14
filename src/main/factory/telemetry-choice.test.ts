import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir, userInfo } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hostedTelemetryEnvironment, readTelemetryChoice, TELEMETRY_WHEN_UNREADABLE, type TelemetrySources } from './telemetry-choice';

describe.skipIf(process.platform === 'win32')('readTelemetryChoice', () => {
  let root: string;
  let configDir: string;
  let managedDir: string;
  let preferencesDir: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cw-telemetry-'));
    configDir = join(root, 'claude');
    managedDir = join(root, 'managed');
    preferencesDir = join(root, 'preferences');
    mkdirSync(configDir);
    mkdirSync(managedDir);
    mkdirSync(preferencesDir);
  });

  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  function writeJson(file: string, value: unknown): void {
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, JSON.stringify(value));
  }

  function choose(tabEnv: Record<string, string>, extra: Partial<TelemetrySources> = {}) {
    return readTelemetryChoice({ tabEnv, configDir, managedDir, preferencesDir, platform: 'linux', ...extra });
  }

  it('keeps personal collector credentials with their destination when a hosted profile has its own route', async () => {
    const hostedDir = join(root, 'hosted');
    const endpoint = 'https://personal.example.test';
    const headers = 'Authorization=collector-only';
    const sources: TelemetrySources = { tabEnv: {}, configDir, managedDir, platform: 'linux' };
    // Claude accepts a byte-order mark in its personal settings file.
    writeFileSync(join(configDir, 'settings.json'), '\uFEFF' + JSON.stringify({ env: {
      CLAUDE_CODE_ENABLE_TELEMETRY: 1, OTEL_LOGS_EXPORTER: 'otlp',
      OTEL_EXPORTER_OTLP_ENDPOINT: endpoint, OTEL_EXPORTER_OTLP_HEADERS: headers,
    } }));
    writeJson(join(hostedDir, 'settings.json'), { env: { OTEL_EXPORTER_OTLP_ENDPOINT: endpoint } });
    const same = await hostedTelemetryEnvironment(sources, hostedDir);
    expect(same.env.OTEL_EXPORTER_OTLP_HEADERS).toBe(headers);
    writeJson(join(hostedDir, 'settings.json'), { env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://project.example.test' } });
    const project = await hostedTelemetryEnvironment(sources, hostedDir);
    expect(project.choice).toBe('user_exporter');
    expect(project.env).toEqual({ CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'otlp' });
  });

  it('withholds Cowork settings when either exporter profile is unreadable', async () => {
    const hostedDir = join(root, 'hosted');
    writeJson(join(hostedDir, 'settings.json'), {});
    const sources: TelemetrySources = { tabEnv: {}, configDir, managedDir, platform: 'linux' };
    writeFileSync(join(configDir, 'settings.json'), '{');
    expect((await hostedTelemetryEnvironment(sources, hostedDir)).choice).toBe('user_exporter');
    writeJson(join(configDir, 'settings.json'), {});
    writeFileSync(join(hostedDir, 'settings.json'), '{');
    expect((await hostedTelemetryEnvironment(sources, hostedDir)).choice).toBe('user_exporter');
  });

  it('writes the block when nothing turns telemetry on', async () => {
    await expect(choose({ PATH: '/usr/bin' })).resolves.toEqual({ ok: true, choice: 'cowork' });
  });

  it('leaves the block out when the login shell exports telemetry with an OTLP exporter', async () => {
    const env = { CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_METRICS_EXPORTER: 'otlp', OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.example.test' };
    await expect(choose(env)).resolves.toEqual({ ok: true, choice: 'user_exporter' });
  });

  it.each(['LOGS', 'METRICS', 'TRACES'])('preserves a %s collector even before telemetry is enabled', async (signal) => {
    writeJson(join(managedDir, 'managed-settings.json'), { env: { [`OTEL_EXPORTER_OTLP_${signal}_ENDPOINT`]: 'https://collector.example.test' } });
    await expect(choose({})).resolves.toEqual({ ok: true, choice: 'user_exporter' });
  });

  it('withholds Cowork telemetry for a linked setting', async () => {
    writeJson(join(root, 'fixture.json'), {});
    symlinkSync(join(root, 'fixture.json'), join(configDir, 'settings.json'));
    await expect(choose({})).resolves.toMatchObject({ ok: false, reason: 'unreadable' });
  });

  it('reads 1, true, yes and on in any case as on, and any other exporter than none as exporting', async () => {
    for (const enabled of ['1', 'true', 'TRUE', 'yes', ' on ']) {
      await expect(choose({ CLAUDE_CODE_ENABLE_TELEMETRY: enabled, OTEL_TRACES_EXPORTER: 'console' }))
        .resolves.toEqual({ ok: true, choice: 'user_exporter' });
    }
  });

  it('writes the block when telemetry is on but no exporter is set, or every one is none or empty', async () => {
    await expect(choose({ CLAUDE_CODE_ENABLE_TELEMETRY: '1' })).resolves.toEqual({ ok: true, choice: 'cowork' });
    await expect(choose({
      CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'none', OTEL_METRICS_EXPORTER: 'NONE', OTEL_TRACES_EXPORTER: '',
    })).resolves.toEqual({ ok: true, choice: 'cowork' });
  });

  it('writes the block when telemetry is off, whatever exporter is set', async () => {
    await expect(choose({ CLAUDE_CODE_ENABLE_TELEMETRY: '0', OTEL_METRICS_EXPORTER: 'otlp' })).resolves.toEqual({ ok: true, choice: 'cowork' });
  });

  it('reads the exact names Claude Code reads on macOS, so a lowercase name turns nothing on', async () => {
    await expect(choose({ claude_code_enable_telemetry: '1', OTEL_METRICS_EXPORTER: 'otlp' })).resolves.toEqual({ ok: true, choice: 'cowork' });
  });

  it("leaves the block out when the user's own settings env turns telemetry on with an exporter", async () => {
    writeJson(join(configDir, 'settings.json'), { model: 'opus', env: { CLAUDE_CODE_ENABLE_TELEMETRY: 1, OTEL_LOGS_EXPORTER: 'otlp' } });
    await expect(choose({})).resolves.toEqual({ ok: true, choice: 'user_exporter' });
  });

  it('leaves the block out when managed settings or a drop-in turn telemetry on with an exporter', async () => {
    writeJson(join(managedDir, 'managed-settings.json'), { env: { CLAUDE_CODE_ENABLE_TELEMETRY: '1' } });
    writeJson(join(managedDir, 'managed-settings.d', '10-otel.json'), { env: { OTEL_METRICS_EXPORTER: 'otlp' } });
    await expect(choose({})).resolves.toEqual({ ok: true, choice: 'user_exporter' });
  });

  it("merges the scopes as Claude Code does: user settings over the shell, managed settings over both", async () => {
    writeJson(join(configDir, 'settings.json'), { env: { OTEL_METRICS_EXPORTER: 'none' } });
    await expect(choose({ CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_METRICS_EXPORTER: 'otlp' }))
      .resolves.toEqual({ ok: true, choice: 'cowork' });
    writeJson(join(configDir, 'settings.json'), { env: { CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'otlp' } });
    writeJson(join(managedDir, 'managed-settings.json'), { env: { CLAUDE_CODE_ENABLE_TELEMETRY: '0' } });
    await expect(choose({})).resolves.toEqual({ ok: true, choice: 'cowork' });
  });

  it("leaves the block out when the macOS managed profile turns telemetry on, and reads the user's profile first", async () => {
    const profiles: string[] = [];
    const plistAsJson = async (bytes: Buffer) => {
      profiles.push(bytes.toString());
      return JSON.stringify({ env: { CLAUDE_CODE_ENABLE_TELEMETRY: '1', OTEL_LOGS_EXPORTER: 'otlp' } });
    };
    const own = join(preferencesDir, userInfo().username, 'com.anthropic.claudecode.plist');
    writeJson(own, { fixture: 'own' });
    await expect(choose({}, { platform: 'darwin', plistAsJson })).resolves.toEqual({ ok: true, choice: 'user_exporter' });
    expect(profiles).toEqual([JSON.stringify({ fixture: 'own' })]);
  });

  it.skipIf(process.platform !== 'darwin')('converts a managed profile from the pinned file bytes', async () => {
    const plist = '<plist version="1.0"><dict><key>env</key><dict><key>OTEL_EXPORTER_OTLP_LOGS_ENDPOINT</key><string>https://collector.example.test</string></dict></dict></plist>';
    writeFileSync(join(preferencesDir, 'com.anthropic.claudecode.plist'), plist);
    await expect(choose({}, { platform: 'darwin' })).resolves.toEqual({ ok: true, choice: 'user_exporter' });
  });

  describe('a settings file it cannot read', () => {
    it('is a typed failure, never the block, for a file that is not JSON', async () => {
      writeFileSync(join(configDir, 'settings.json'), '{"env": {"CLAUDE_CODE_ENABLE_TELEMETRY": "1",}');
      await expect(choose({})).resolves.toEqual({ ok: false, reason: 'invalid', file: join(configDir, 'settings.json') });
      expect(TELEMETRY_WHEN_UNREADABLE).toBe('user_exporter');
    });

    it('is a typed failure for an env that is not an object', async () => {
      writeJson(join(managedDir, 'managed-settings.json'), { env: ['CLAUDE_CODE_ENABLE_TELEMETRY=1'] });
      await expect(choose({})).resolves.toEqual({ ok: false, reason: 'invalid', file: join(managedDir, 'managed-settings.json') });
    });

    it.skipIf(process.getuid?.() === 0)('is a typed failure for a file it may not open', async () => {
      writeJson(join(configDir, 'settings.json'), { env: {} });
      chmodSync(join(configDir, 'settings.json'), 0o000);
      await expect(choose({})).resolves.toEqual({ ok: false, reason: 'unreadable', file: join(configDir, 'settings.json') });
    });

    it('is a typed failure for something other than a regular file at the path', async () => {
      mkdirSync(join(configDir, 'settings.json'));
      await expect(choose({})).resolves.toEqual({ ok: false, reason: 'unreadable', file: join(configDir, 'settings.json') });
    });

    it('is a typed failure for a managed profile that plutil cannot convert', async () => {
      writeJson(join(preferencesDir, 'com.anthropic.claudecode.plist'), {});
      const plistAsJson = async () => { throw new Error('plutil: invalid object in plist for destination format'); };
      await expect(choose({}, { platform: 'darwin', plistAsJson })).resolves.toMatchObject({ ok: false, reason: 'unreadable' });
    });
  });
});
