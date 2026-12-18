import { describe, expect, it } from 'vitest';
import { isActingRole, isRiskyControl, isRiskyObjective } from './voice-risky-actions';

describe('isRiskyControl', () => {
  it('stops at the controls seen to misfire on a Mac: Zoom\'s Phone tab and a "Send me a copy" checkbox', () => {
    expect(isRiskyControl('AXButton', 'Phone, 4 of 6')).toBe(false);
    expect(isRiskyControl('AXCheckBox', 'Send me a copy')).toBe(false);
    expect(isRiskyControl('checkbox', 'Send me a copy')).toBe(false);
  });
  it('reads page roles as well as AX roles', () => {
    expect(isRiskyControl('button', 'Send')).toBe(true);
    expect(isRiskyControl('link', 'Buy now')).toBe(true);
    expect(isRiskyControl('textbox', 'Send')).toBe(false);
  });
});

describe('isActingRole', () => {
  it.each(['AXButton', 'AXLink', 'AXMenuItem', 'button', 'link', 'menuitem'])('%j acts', (role) => expect(isActingRole(role)).toBe(true));
  it.each(['AXTab', 'AXCheckBox', 'AXRow', 'AXTextField', ''])('%j selects', (role) => expect(isActingRole(role)).toBe(false));
});

describe('isRiskyObjective', () => {
  it.each(['start a Zoom call with Ana', 'send the email', 'Delete my account', 'Order one blue mug', 'Join a Zoom meeting'])('%j is', (text) => {
    expect(isRiskyObjective(text)).toBe(true);
  });
  it.each(['Open Zoom Phone', 'turn on dark mode', 'find the Q3 file', 'Callout'])('%j is not', (text) => {
    expect(isRiskyObjective(text)).toBe(false);
  });
});
