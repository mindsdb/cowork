import { afterEach, describe, expect, it } from 'vitest';
import type { FlowAgent } from '../../../../shared/factory-contract';
import { SUPPORTED_LOCALES } from '../../../../shared/i18n/locales';
import { changeLocale, sharedTranslator } from '../../../lib/i18n';
import { agent, snapshot } from '../inbox/inboxFixtures';
import type { Translate } from '../inbox/inboxLabels';
import { sendBackWords, stopHereConfirmed } from './SignOffControls';

describe('sendBackWords', () => {
  const t = sharedTranslator('factory');
  /* Each sign-off beside the stage its Send back runs again, as the sidecar names them (`then.send_back_to`). */
  const SEND_BACKS: [FlowAgent, FlowAgent][] = [['start_work', 'start_work'], ['build', 'build'], ['debug', 'debug'], ['review', 'review'], ['review', 'build'], ['review', 'debug']];
  /* German and French quote a stage's name, so it never reads as the common noun. French keeps the quotes on the name's
     line with U+202F. */
  const named = (locale: string, name: string) => locale === 'de' ? `„${name}“` : locale === 'fr' ? `«\u202f${name}\u202f»` : name;
  afterEach(async () => { await changeLocale('en'); });

  it("says Plan's new run revises the draft, and names every word for Plan", () => {
    expect(sendBackWords(t, 'start_work', 'start_work')).toEqual({
      open: 'Send back to Plan', note: 'Note for Plan’s new run', placeholder: 'What should Plan change?',
      keeps: 'Plan starts a new run and revises this draft with your note.', send: 'Run Plan again',
    });
  });

  it('says a stage that wrote code keeps its commits, and that a later stage runs again too', () => {
    const keeps = 'Build starts a new run on this branch. It keeps the commits and plans again before it codes.';
    const words = { open: 'Send back to Build', note: 'Note for Build’s new run', placeholder: 'What should Build change?', send: 'Run Build again' };
    expect(sendBackWords(t, 'build', 'build')).toEqual({ ...words, keeps });
    expect(sendBackWords(t, 'review', 'build')).toEqual({ ...words, keeps: keeps + ' Review runs again after you sign off Build.' });
  });

  it("takes each stage's name from its own label, so a renamed stage renames every word", () => {
    const names: Record<string, string> = { 'writers.build': 'Make', 'writers.review': 'Check' };
    const renamed: Translate = (key, vars) => names[key] ?? t(key, vars);
    const words = sendBackWords(renamed, 'review', 'build');
    for (const text of Object.values(words)) expect(text).toContain('Make');
    expect(words.keeps).toContain('Check');
    expect(Object.values(words).join(' ')).not.toMatch(/Build|Review/);
  });

  it.each(SUPPORTED_LOCALES)('names the stage in every word, and sends with other words than it opens with, in %s', async locale => {
    await changeLocale(locale);
    for (const [flowAgent, sendBackTo] of SEND_BACKS) {
      const name = named(locale, t('writers.' + sendBackTo, { ns: 'factoryLibrary' }));
      const words = sendBackWords(t, flowAgent, sendBackTo);
      for (const text of Object.values(words)) expect(text).toContain(name);
      expect(words.send).not.toBe(words.open);
      if (flowAgent !== sendBackTo) expect(words.keeps).toContain(named(locale, t('writers.' + flowAgent, { ns: 'factoryLibrary' })));
    }
  });
});

describe('stopHereConfirmed', () => {
  const item = 'item-12';

  it("covers the signed-off agent and its stage's earlier attempts on the work item, and no other agent", () => {
    const sessions = [
      agent('plan-1', item, { flow_agent: 'start_work', name: 'Plan', state: 'idle' }),
      agent('plan-2', item, { flow_agent: 'start_work', name: 'Plan 2' }),
      agent('build-1', item, { flow_agent: 'build' }),
      agent('plan-other', 'item-14', { flow_agent: 'start_work', name: 'Plan' }),
    ];
    expect(stopHereConfirmed(snapshot({ sessions }), 'sign-off-12', item, 'start_work', 'plan-2'))
      .toEqual({ ask_id: 'sign-off-12', session_ids: ['plan-2', 'plan-1'] });
  });

  it('keeps the signed-off agent before the snapshot lists it', () => {
    expect(stopHereConfirmed(null, 'sign-off-12', item, 'start_work', 'plan-2')).toEqual({ ask_id: 'sign-off-12', session_ids: ['plan-2'] });
  });
});
