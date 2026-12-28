import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  __resetModeSwitchDraftForTests, carryToCode, codeDraftText, noteCodeDraft, takeCarriedToCode,
} from './modeSwitchDraft';

beforeEach(() => { __resetModeSwitchDraftForTests(); });

describe('words carried across the Cowork | Compare | Code switch (ENG-5106)', () => {
  it("holds New task's words until Code's box opens, then hands them over once", () => {
    carryToCode('Fix the login bug');
    const take = vi.fn();
    const stop = takeCarriedToCode(take);
    expect(take).toHaveBeenCalledWith('Fix the login bug');
    stop();
    const again = vi.fn();
    takeCarriedToCode(again);
    expect(again).not.toHaveBeenCalled();
  });

  it("hands every later switch's words to a Code box that stays open", () => {
    const take = vi.fn();
    takeCarriedToCode(take);
    carryToCode('First');
    carryToCode('Second');
    expect(take.mock.calls).toEqual([['First'], ['Second']]);
  });

  it("leaves Code's box alone when New task is empty", () => {
    const take = vi.fn();
    takeCarriedToCode(take);
    carryToCode('   ');
    carryToCode(null);
    expect(take).not.toHaveBeenCalled();
  });

  it("remembers what Code's box holds, to carry back", () => {
    noteCodeDraft('Add a test');
    expect(codeDraftText()).toBe('Add a test');
    noteCodeDraft(undefined);
    expect(codeDraftText()).toBe('');
  });
});
