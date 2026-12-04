import { describe, expect, it } from 'vitest';
import { carryToCode, codeDraftText, noteCodeDraft, takeCarriedToCode } from './modeSwitchDraft';

describe('words carried across the Cowork | Compare | Code switch (ENG-5106)', () => {
  it("hands New task's words to Code's box once", () => {
    carryToCode('Fix the login bug');
    expect(takeCarriedToCode()).toBe('Fix the login bug');
    expect(takeCarriedToCode()).toBe('');
  });

  it("remembers what Code's box holds, to carry back", () => {
    noteCodeDraft('Add a test');
    expect(codeDraftText()).toBe('Add a test');
    noteCodeDraft(undefined);
    expect(codeDraftText()).toBe('');
  });

  it('carries nothing that is not text', () => {
    carryToCode(null);
    expect(takeCarriedToCode()).toBe('');
  });
});
