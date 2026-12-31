// The call's one language (ENG-5836, the owner's 18:33 call: a German line in an English call). The
// prompts said "in the person's language" and nothing told GPT-Live which: it guessed. The language is
// detected from what the person says (most of their recent turns), else the app's language, and every
// templated line names it ("in English"), as does every plan request (draft.11 `given.language`).

import i18n from '../../../lib/i18n';

// Words common in each language and rare in the others (lower case, whole words).
const MARKERS = {
  en: 'the and you what is are to of it this that my please can could go open show me do how where which with for in on'.split(' '),
  es: 'el la los las que qué de por favor puedes abre abrir muestra dónde donde cómo como es está y en mi un una con para canal'.split(' '),
  pt: 'o os as que de por favor você pode abra abrir mostra onde como é está e em meu minha um uma com para não'.split(' '),
  de: 'der die das und ist nicht ich du bitte kannst öffne öffnen zeig wo wie mein ein eine mit für im auf was'.split(' '),
  fr: 'le la les et est pas je tu vous peux ouvre ouvrir montre où comment mon ma un une avec pour dans sur que quoi'.split(' '),
  it: 'il lo la gli le e è non io tu puoi apri aprire mostra dove come mio mia un una con per nel sul che cosa'.split(' '),
};
const NAMES: Partial<Record<string, string>> = { en: 'English', es: 'Spanish', pt: 'Portuguese', de: 'German', fr: 'French', it: 'Italian', ja: 'Japanese', ko: 'Korean', zh: 'Chinese' };
// Turns weighed, newest last, and how many words a turn needs to count.
const TURNS = 6;
const MIN_WORDS = 3;

/** The language of one stretch of speech (a BCP-47 primary tag), or null when it can't tell. */
export function detectLanguage(text: string) {
  const s = String(text || '');
  if (/[\p{Script=Hangul}]/u.test(s)) return 'ko';
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(s)) return 'ja';
  if (/[\p{Script=Han}]/u.test(s)) return 'zh';
  const words = s.toLowerCase().split(/[^\p{L}']+/u).filter(Boolean);
  if (words.length < MIN_WORDS) return null;
  let best = null;
  let bestScore = 0;
  let second = 0;
  for (const [tag, list] of Object.entries(MARKERS)) {
    const score = words.filter((w) => list.includes(w)).length;
    if (score > bestScore) { second = bestScore; bestScore = score; best = tag; } else if (score > second) second = score;
  }
  // A clear lead only: "open Slack please" is English, "Slack" alone is nobody's.
  return bestScore >= 2 && bestScore > second ? best : null;
}

const primary = (tag: string) => String(tag || '').toLowerCase().split(/[-_]/)[0];

/** The call's language: what the person speaks, else the app's. */
export function createCallLanguage({ locale = () => i18n?.language || 'en' } = {}) {
  let turns: string[] = [];
  return {
    /** A finished turn of the person's speech. */
    heard(text: string) {
      const tag = detectLanguage(text);
      if (tag) turns = [...turns, tag].slice(-TURNS);
    },
    /** The language's tag (en, es, …). */
    tag() {
      if (turns.length) {
        const counts = new Map<string, number>();
        turns.forEach((t, i) => counts.set(t, (counts.get(t) || 0) + 1 + i / 100));
        return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
      }
      const ui = primary(locale());
      return NAMES[ui] ? ui : 'en';
    },
    /** Its name, in English, for the lines GPT-Live reads ("Spanish"). */
    name() {
      return NAMES[this.tag()] || 'English';
    },
    reset() {
      turns = [];
    },
  };
}

// The one for the running call: the lines and the plan requests read it.
export const callLanguage = createCallLanguage();
/** "in Spanish": what a templated line says instead of "in the person's language". */
export const inCallLanguage = () => `in ${callLanguage.name()}`;
