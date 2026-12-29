import { describe, expect, it } from 'vitest';
import { TRAY_CODEX_TAB_PROMPT_MAX_BYTES } from './factory-contract';
import { startLineForHarness, validHandoffStartLine, type StartLineHeads } from './factory-start-line';

/* A hand-off's opening words as the sidecar writes them: Claude Code's and
   the Codex engine's name the agent's skills, and a Codex tab's name none.
   The paired test in factory-contract.test.ts reads the sidecar's own. */
const CLAUDE = 'Answer on work item 3f9a1c2e (general). Read it with work_item_get for 3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f, and load your '
  + 'Factory skills general and '
  + 'answer-question (in Claude Code, cowork-factory:general and cowork-factory:answer-question) and follow them.';
const CODEX = 'Answer on work item 3f9a1c2e (general). Read it with work_item_get for 3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f.';
const HEADS: StartLineHeads = { claude_code: CLAUDE, codex_engine: CLAUDE, codex_tab: CODEX };
const NOTE = '\nCheck the release notes first.';

describe("a start line on the card's picked harness", () => {
  it.each([
    ['claude_code', 'codex_tab', CLAUDE + NOTE, CODEX + NOTE],
    ['codex_tab', 'claude_code', CODEX + NOTE, CLAUDE + NOTE],
    ['codex_tab', 'codex_engine', CODEX, CLAUDE],
    ['claude_code', 'codex_engine', CLAUDE + NOTE, CLAUDE + NOTE],
  ] as const)('puts the words for %s in place of those for %s and keeps the rest', (from, to, line, expected) => {
    expect(startLineForHarness(line, HEADS, from, to)).toBe(expected);
  });

  it('keeps the edit after the opening words through a switch and back', () => {
    const edited = CLAUDE + NOTE + ' Then run the tests.';
    const onCodex = startLineForHarness(edited, HEADS, 'claude_code', 'codex_tab');
    expect(onCodex).toBe(CODEX + NOTE + ' Then run the tests.');
    expect(startLineForHarness(onCodex, HEADS, 'codex_tab', 'claude_code')).toBe(edited);
  });

  it.each([
    ['whose opening the user rewrote', 'Answer the question in work item 3f9a1c2e, and load your docs skill.', HEADS],
    ['with no opening words to swap', CLAUDE + NOTE, undefined],
    ["with no words for the picked harness", CLAUDE + NOTE, { claude_code: CLAUDE }],
  ])('keeps a line %s as written', (_label, line, heads) => {
    expect(startLineForHarness(line, heads, 'claude_code', 'codex_tab')).toBe(line);
  });
});

describe('a start line too long for one argument', () => {
  /* Three bytes of UTF-8 for each character, so the limit counts bytes. */
  const atLimit = '注'.repeat(TRAY_CODEX_TAB_PROMPT_MAX_BYTES / 3);

  it.each([
    ['claude_code', false],
    ['codex_tab', false],
    ['codex_engine', true],
    ['anton', true],
  ] as const)('on %s: valid is %s', (harness, valid) => {
    expect(validHandoffStartLine(atLimit, harness)).toBe(true);
    expect(validHandoffStartLine(`${atLimit}a`, harness)).toBe(valid);
  });
});
