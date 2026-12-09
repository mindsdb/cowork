import { describe, expect, it, vi } from 'vitest';

import { codexLaunchConfig, readCodexLaunchConfig } from './codex-config';
import type { ConfigFiles } from './permission-keys';

describe('the [otel] back-off', () => {
  it('adds telemetry with no [otel] table', () => {
    expect(codexLaunchConfig('model = "gpt-6-astra"\n')?.userExporter).toBe(false);
  });

  it('adds telemetry when the exporter is "none"', () => {
    expect(codexLaunchConfig('[otel]\nexporter = "none"\n')?.userExporter).toBe(false);
  });

  it('backs off for the user’s own exporter', () => {
    expect(codexLaunchConfig('[otel]\nexporter = "otlp-http"\n')?.userExporter).toBe(true);
    expect(codexLaunchConfig('[otel.exporter.otlp-http]\nendpoint = "https://collector"\n')?.userExporter).toBe(true);
  });
});

describe('the Linear and GitHub servers', () => {
  const config = `
[mcp_servers.linear]
url = "https://mcp.linear.app/sse"
[mcp_servers.linear.tools.create_comment]
approval_mode = "approve"
[mcp_servers.linear.tools.get_issue]
approval_mode = "approve"

[mcp_servers.gh]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]

[mcp_servers.Tracker]
command = "/opt/GitHub/bin/mcp"

[mcp_servers.docs]
command = "docs-mcp"
`;

  it('finds a server by its name, url, command or arguments, in any case, with the tools its table names', () => {
    expect(codexLaunchConfig(config)?.askServers).toEqual([
      { name: 'Tracker', tools: [] },
      { name: 'gh', tools: [] },
      { name: 'linear', tools: ['create_comment', 'get_issue'] },
    ]);
  });

  it('reads nothing else from the file', () => {
    const read = codexLaunchConfig(`${config}\napproval_policy = "never"\n[profiles.x]\nmodel = "y"\n`);
    expect(Object.keys(read ?? {}).sort()).toEqual(['askServers', 'userExporter']);
  });
});

describe('reading config.toml', () => {
  function files(read: ConfigFiles['readText']): ConfigFiles {
    return { readText: vi.fn(read) };
  }

  it('reads $CODEX_HOME/config.toml, links followed and strict UTF-8, and never auth.json', async () => {
    const seen = files(async () => '');
    await readCodexLaunchConfig({ CODEX_HOME: '/Users/me/codex-a' }, '/Users/me', seen);
    expect(seen.readText).toHaveBeenCalledTimes(1);
    expect(seen.readText).toHaveBeenCalledWith('/Users/me/codex-a/config.toml', expect.any(Number), { followLinks: true, strictUtf8: true });
  });

  it('reads ~/.codex/config.toml when CODEX_HOME is unset', async () => {
    const seen = files(async () => '');
    await readCodexLaunchConfig({ HOME: '/Users/me' }, '/Users/me', seen);
    expect(seen.readText).toHaveBeenCalledWith('/Users/me/.codex/config.toml', expect.any(Number), expect.anything());
  });

  it('reads a missing file as empty', async () => {
    const missing = files(async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); });
    expect(await readCodexLaunchConfig({}, '/Users/me', missing)).toEqual({ userExporter: false, askServers: [] });
  });

  it('reads a file it can’t read or parse as null', async () => {
    expect(await readCodexLaunchConfig({}, '/Users/me', files(async () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); }))).toBeNull();
    expect(await readCodexLaunchConfig({}, '/Users/me', files(async () => '[otel\n'))).toBeNull();
  });
});
