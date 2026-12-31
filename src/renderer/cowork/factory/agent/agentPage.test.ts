import { describe, expect, it } from 'vitest';
import { modelName } from './agentPage';

describe('modelName', () => {
  it('names a Claude id without "Claude "', () => {
    expect(modelName('claude-haiku-5-5')).toBe('Haiku 5.5');
  });

  it("names Claude Code's model aliases as words", () => {
    expect(['fable', 'opus', 'sonnet', 'haiku'].map(modelName)).toEqual(['Fable', 'Opus', 'Sonnet', 'Haiku']);
  });
});
