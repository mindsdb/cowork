import { describe, it, expect, vi, beforeEach } from 'vitest';

const findOnPathMock = vi.hoisted(() => vi.fn());
vi.mock('./uv-paths', () => ({
  findOnPath: findOnPathMock,
}));

import { detectClaudeCode } from './coding-mode';

describe('detectClaudeCode', () => {
  beforeEach(() => findOnPathMock.mockReset());

  it('reports installed with the resolved path when found', async () => {
    findOnPathMock.mockResolvedValue('/usr/local/bin/claude');
    await expect(detectClaudeCode()).resolves.toEqual({
      installed: true,
      path: '/usr/local/bin/claude',
    });
  });

  it('reports not installed when absent from PATH', async () => {
    findOnPathMock.mockResolvedValue(null);
    await expect(detectClaudeCode()).resolves.toEqual({ installed: false, path: null });
  });
});
