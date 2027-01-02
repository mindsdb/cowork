import { describe, expect, it, vi } from 'vitest';
import type { ClaudeHookSeen } from './cowork-hook';
import { claudeHookSeen, listenToClaudeHooks } from './hook-taps';

const HOOK: ClaudeHookSeen = {
  event: 'UserPromptSubmit', notificationType: null, source: null, reason: null, via: null, toolName: null, toolUseId: null,
  toolCall: null, agentId: null, startedAt: 1_000, promptHead: 'snda', permissionMode: null, peerPrompt: false,
};

describe("the relay's hook listeners", () => {
  it('hands each hook to every listener until its removal, past a listener that throws', () => {
    const failing = vi.fn(() => { throw new Error('listener failed'); });
    const listener = vi.fn();
    const unlistenFailing = listenToClaudeHooks(failing);
    const unlisten = listenToClaudeHooks(listener);
    expect(() => claudeHookSeen('s1', HOOK)).not.toThrow();
    expect(listener).toHaveBeenCalledExactlyOnceWith('s1', HOOK);
    unlisten();
    unlistenFailing();
    claudeHookSeen('s1', HOOK);
    expect(listener).toHaveBeenCalledOnce();
    expect(failing).toHaveBeenCalledOnce();
  });
});
