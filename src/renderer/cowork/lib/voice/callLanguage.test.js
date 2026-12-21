import { describe, expect, it } from 'vitest';
import { createCallLanguage, detectLanguage } from './callLanguage';

// ENG-5836, the owner's 18:33 call: a German line in an English call; the prompts said "the person's language".
describe('the call language', () => {
  it('tells a language from a turn, and nothing from too little', () => {
    expect(detectLanguage('Go to the daily stats channel and tell me what happened')).toBe('en');
    expect(detectLanguage('Abre el canal de estadísticas por favor')).toBe('es');
    expect(detectLanguage('Öffne bitte den Kanal und zeig mir was neu ist')).toBe('de');
    expect(detectLanguage('Slack')).toBeNull();
    expect(detectLanguage('デイリーを開いて')).toBe('ja');
  });
  it("is the person's language once they speak, else the app's; one stray turn doesn't flip it", () => {
    let ui = 'es-ES';
    const lang = createCallLanguage({ locale: () => ui });
    expect(lang.tag()).toBe('es');
    ui = 'xx';
    expect(lang.name()).toBe('English');
    lang.heard('Go to the daily stats channel please');
    lang.heard('Scroll up a bit, it will say exactly that');
    lang.heard('Öffne bitte den Kanal und zeig mir was neu ist');
    expect(lang.tag()).toBe('en');
    lang.reset();
    lang.heard('Abre el canal de estadísticas por favor');
    expect(lang.name()).toBe('Spanish');
  });
});
