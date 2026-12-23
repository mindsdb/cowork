import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { STEP_MACROS, WIDGET_MACROS, META_MACROS, check, createStepMemory, namedTarget, namesApp, stepApp, eventOpen, joinHighlighted, joinSpelled, nameFit, nameJoined, nameKey, nameTokens, placeShown, sameName, matchName, paletteOpen, resolvePick, runStep, screenFromGiven, soundKey, terminalRunning, typePayload, scrollContinuation, widgetLabel, withoutWhere } from './stepMacros';

const CONTRACT = JSON.parse(readFileSync(join(__dirname, '../../../../../tests/voice-computer/recorded/step_macros.json'), 'utf8'));

describe('step-macros.1, the contract with the server\'s picker', () => {
  it('every macro the contract names has a runner here, and no other', () => {
    expect(Object.keys(CONTRACT.macros).sort()).toEqual([...Object.keys(STEP_MACROS), ...WIDGET_MACROS].sort());
    expect(Object.keys(CONTRACT.meta).sort()).toEqual([...META_MACROS].sort());
  });
  it('no step carries a lane: run_actions runs them all in front of the person', () => {
    const ctx = { os: 'mac', app: 'Slack', screen: { elements: [] }, memory: {} };
    for (const [name, def] of Object.entries(STEP_MACROS)) {
      const p = { app: 'Slack', text: 'x', name: 'x', label: 'x', op: 'new', state: 'minimize', where: 'left', dir: 'down', amount: 'page', path: ['File'], combo: 'tab', button: 'ok', what: 'window', kind: 'all_windows', n: 2 };
      for (const a of def.steps(p, ctx)) expect(a.lane, name).toBeUndefined();
    }
  });
});

describe('spelling and names', () => {
  it.each([['M I N U R A', 'MINURA'], ['em eye en you ar ay', 'MINURA'], ["no, it's M-I-N-U-R-A", 'MINURA'], ['type hello', null], ['A B', null]])('"%s"', (said, want) => expect(joinSpelled(said)).toBe(want));
  it('a misheard name finds the shown one by sound; a confirmed one wins', () => {
    expect(soundKey('Menorah')).toBe(soundKey('Minura'));
    expect(matchName('Menorah', ['general', 'Minura Example', 'acme_daily_stats'])?.name).toBe('Minura Example');
    expect(matchName('budget', ['general', 'Minura Example'])).toBeNull();
  });
});

describe('call memory: it, corrections, again', () => {
  it('"type it" is the last value; a spelling replaces it; a correction reruns the last macro with it', () => {
    const memory = createStepMemory();
    memory.value('Menorah');
    expect(resolvePick({ macro: 'type_text', params: { text: 'it' } }, memory)).toMatchObject({ macro: 'type_text', params: { text: 'Menorah' } });
    memory.set({ last_macro: { macro: 'search', params: { text: 'Menorah' } } });
    expect(resolvePick({ macro: 'correct', params: {}, spelled: 'MINURA' }, memory)).toMatchObject({ macro: 'search', params: { text: 'MINURA', replaces: true } });
    expect(resolvePick({ macro: 'repeat', params: { scale: 'same' } }, memory)).toMatchObject({ macro: 'search' });
    expect(resolvePick({ macro: 'yes', params: {} }, memory)).toEqual({ say: "There's nothing waiting for a yes." });
  });
});

describe('runStep', () => {
  const world = () => {
    const s = { app: 'Electron', window: 'Cowork', elements: [{ n: 1, role: 'searchfield', name: 'Search', value: '', focused: true }] };
    return {
      s,
      see: vi.fn(async () => JSON.parse(JSON.stringify(s))),
      act: vi.fn(async (actions) => {
        for (const a of actions) {
          if (a.kind === 'app.front') { s.app = a.args.name; s.window = 'general'; }
          if (a.kind === 'key.type') s.elements[0].value += a.args.text;
          if (a.kind === 'key.press' && /\+a$/.test(a.args.combo)) s.elements[0].value = '';
        }
        return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
      }),
      widget: vi.fn(async () => ({ handled: true, ok: true, line: 'Closed "Acme".' })),
    };
  };
  it('brings the place up first when our own window is in front, then types, and says what the field shows', async () => {
    const w = world();
    const memory = createStepMemory();
    memory.place({ app: 'Slack' });
    const out = await runStep({ macro: 'type_text', params: { text: 'hello' } }, { ...w, memory });
    expect(w.act.mock.calls[0][0]).toEqual([{ id: 'p1', kind: 'app.front', target: { app: 'Slack' }, args: { name: 'Slack' } }]);
    expect(out).toMatchObject({ ok: true, line: 'Search says "hello".' });
    // "Type it" again replaces what we typed.
    const again = await runStep({ macro: 'correct', params: {}, spelled: 'MINURA' }, { ...w, memory });
    expect(again).toMatchObject({ ok: true, line: 'Search says "MINURA".' });
    expect(w.s.elements[0].value).toBe('MINURA');
  });
  it('never passes the background lane; widgets go to main\'s widget commands', async () => {
    const w = world();
    const memory = createStepMemory();
    await runStep({ macro: 'app_open', params: { app: 'Slack' } }, { ...w, memory });
    for (const [actions] of w.act.mock.calls) for (const a of actions) expect(a.lane ?? 'fg').toBe('fg');
    // An open is main's bring-to-front (its real window, else opened), the app its target.
    expect(w.act.mock.calls.flatMap(([actions]) => actions).find((a) => a.kind === 'app.front')).toMatchObject({ target: { app: 'Slack' } });
    expect(await runStep({ macro: 'widget_close', params: { title: 'Acme' } }, { ...w, memory })).toMatchObject({ ok: true, line: 'Closed "Acme".' });
    expect(w.widget).toHaveBeenCalledWith('widget_op', { tool: 'widget_close', title: 'Acme' });
  });
});

describe('safety and saying only what was seen', () => {
  const chat = (composer = 'see you at 3') => {
    const s = {
      app: 'Slack', window: 'Slack – acme-example',
      elements: [{ role: 'heading', name: 'Dana Example' }, { role: 'textarea', name: 'composer', value: composer, focused: true }, { role: 'button', name: 'Send' }],
      windows: [{ id: 1, app: 'Slack', title: 'Slack – acme-example' }, { id: 2, app: 'Google Chrome', title: 'Docs' }],
    };
    return {
      s,
      see: vi.fn(async () => JSON.parse(JSON.stringify(s))),
      act: vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done', ...(a.kind === 'clip.read' ? { clip: { chars: 12, sig: a.id === 'clip_before' ? 'aa' : 'bb' } } : {}) })) })),
      permit: vi.fn(),
    };
  };
  it('any step that would post a written message asks first, whatever macro was picked', async () => {
    for (const pick of [{ macro: 'click', params: { label: 'Send' } }, { macro: 'press_keys', params: { combo: 'return' } }, { macro: 'submit', params: {} }]) {
      const w = chat();
      const out = await runStep(pick, { ...w, memory: createStepMemory() });
      expect(out).toMatchObject({ asks: true, line: 'Send "see you at 3" to Dana Example?' });
      expect(w.act).not.toHaveBeenCalled();
    }
    // Text the steps would type into the message box, then Return, is a send too.
    const w = chat('');
    expect(await runStep({ macro: 'type_text', params: { text: 'hi\n' } }, { ...w, memory: createStepMemory() })).toMatchObject({ asks: true });
  });
  it('a send puts the draft in the message box first, in view, then asks once; only the yes posts it', async () => {
    const w = chat('');
    w.s.elements = [{ n: 1, role: 'heading', name: 'Dana Example' }, { n: 2, role: 'textarea', name: 'composer', value: '', focused: true }, { n: 3, role: 'button', name: 'Send' }];
    w.act.mockImplementation(async (actions) => {
      for (const a of actions) if (a.kind === 'key.type') w.s.elements[1].value = (w.s.elements[1].value || '') + a.args.text;
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    });
    w.voiceAsk = vi.fn();
    const memory = createStepMemory();
    const asked = await runStep({ macro: 'type_text', params: { text: 'see you at 3\n' } }, { ...w, memory });
    // Typed without the Return: the draft is on screen, under the conversation's name, and nothing was posted.
    expect(w.act.mock.calls.flat(2).map((a) => a.kind)).toEqual(['key.type']);
    expect(w.act.mock.calls[0][0][0].args.text).toBe('see you at 3');
    expect(asked).toMatchObject({ asks: true, line: 'Send "see you at 3" to Dana Example?', record: { macro: 'confirm', params: { action: 'send', to: 'Dana Example', text: 'see you at 3' } } });
    // Main holds the question for the message box the yes posts from (Return): the spoken yes is the only confirmation.
    expect(w.voiceAsk).toHaveBeenCalledWith('c2');
    // Yes: Return in the box, with the person's yes passed to main.
    const sent = await runStep({ macro: 'yes', params: {} }, { ...w, memory });
    expect(w.permit).toHaveBeenCalledWith('send');
    expect(w.act.mock.calls[1][0].map((a) => a.args?.combo)).toEqual(['return']);
    expect(sent.record.macro).toBe('submit');
  });
  it("an event editor in view tells the picker its title and the guests it lists (never the suggestions)", () => {
    const screen = { app: 'Chrome', elements: [
      { n: 1, role: 'textfield', name: 'Add title', value: 'Planning' }, { n: 2, role: 'textfield', name: 'Add guests', value: 'mi' },
      { n: 3, role: 'option', name: 'Miranda Sample <miranda@example.com>' }, { n: 4, role: 'statictext', name: 'Minura Testperson' },
      { n: 5, role: 'textfield', name: 'Add location' }, { n: 6, role: 'statictext', name: 'Standup' }] };
    expect(eventOpen(screen)).toEqual({ title: 'Planning', guests: ['Minura Testperson'] });
    expect(createStepMemory().request('save it', screen).context.event).toEqual({ title: 'Planning', guests: ['Minura Testperson'] });
    expect(eventOpen({ elements: [{ role: 'textfield', name: 'Search' }] })).toBeNull();
  });
  it('joins a list name split by the typed letters, and tells a place by its title or header', () => {
    expect(joinHighlighted(['Mi', 'ndsHub Daily Stats', 'Mi', 'randa Sample', 'Other'], 'Mi')).toEqual(['MindsHub Daily Stats', 'Miranda Sample', 'Other']);
    expect(joinHighlighted(['Mint team', 'Other'], 'Mi')).toEqual(['Mint team', 'Other']);
    expect(placeShown({ window: 'acmehub-daily-stats (Channel) - Example Co - Slack', elements: [] }, 'Acme Hub daily stats channel')).toBe(true);
    expect(placeShown({ window: 'Dana Example (DM) - Example Co - Slack', elements: [] }, 'Acme Hub daily stats')).toBe(false);
  });
  // The shared name rule, as the server's voice_step name_key / same_name has it.
  it('one name however it is joined: the server\'s name key', () => {
    expect(nameJoined('acmehub_daily_stats')).toBe('acmehubdailystats');
    for (const said of ['AcmeHub Daily Stats', 'Acme Hub daily stats', 'acmehub-daily-stats', 'acmehub.daily/stats', '#acmehub_daily_stats', 'acmehub·daily·stats', 'acmehub_daily_stats (Channel)', 'Ácmehub  daily stats']) {
      expect(sameName(said, 'acmehub_daily_stats'), said).toBe(true);
      expect(nameFit(said, 'acmehub_daily_stats'), said).toBeGreaterThanOrEqual(0.99);
    }
    expect(nameTokens("Dana's room - !")).toEqual(["dana's", 'room']);
    expect(nameKey('@Straße_Team (Private channel)')).toBe('strasse team');
    expect(sameName('', '')).toBe(false);
    expect(sameName('acmehub daily', 'acmehub_daily_stats')).toBe(false);
    expect(placeShown({ window: 'acmehub_daily_stats (Channel) - Example Co - Slack', elements: [] }, 'AcmeHub Daily Stats')).toBe(true);
    expect(check('open_place', { name: 'AcmeHub Daily Stats' }, { results: [{ status: 'done' }] }, { elements: [] }, { window: 'Slack', elements: [{ role: 'heading', name: '# acmehub_daily_stats' }] }, {}).ok).toBe(true);
  });
  // The owner's 02:36 call (made-up names): "go to AcmeHub Daily Stats" with "acmehub_daily_stats" in the sidebar.
  it('replay 02:36: a place in the sidebar by the same name is clicked there, never looked up in the switcher', async () => {
    const world = { open: 'example-leads' };
    const see = async () => ({ app: 'Slack', window: `${world.open} (Channel) - Example Co - Slack`, elements: [
      { n: 1, role: 'row', name: 'example-leads', area: 'sidebar' }, { n: 2, role: 'row', name: 'acmehub_daily_stats', area: 'sidebar' }], windows: [] });
    const acts = [];
    // Main's one press path opens it (its check, and its pointer click when the press changed nothing: computer-nav).
    const act = vi.fn(async (actions) => { acts.push(...actions); for (const a of actions) if (a.kind === 'element.press' && a.target?.label) world.open = a.target.label; return { results: actions.map((a) => ({ id: a.id, status: 'done', verified: true })) }; });
    for (const pick of [{ macro: 'name_lookup', params: { heard: 'AcmeHub Daily Stats' } }, { macro: 'open_place', params: { name: 'AcmeHub Daily Stats', via: 'memory' } }]) {
      world.open = 'example-leads'; acts.length = 0;
      const res = await runStep(pick, { memory: createStepMemory(), see, act, os: 'mac', app: 'Slack' });
      expect(res, pick.macro).toMatchObject({ ok: true });
      expect(acts.some((a) => a.kind === 'key.shortcut' || a.kind === 'key.type'), pick.macro).toBe(false);
      expect(acts[0]).toMatchObject({ kind: 'element.press', target: { label: 'acmehub_daily_stats' } });
      // One press from here, never a second "pointer click" by label (main made that a press again).
      expect(acts.filter((a) => a.kind === 'pointer.click')).toEqual([]);
    }
  });
  it('a delete asked about names the one item on screen the words point to, by its own name', async () => {
    const w = chat('');
    w.s.elements = [{ n: 1, role: 'button', name: 'Launch go/no-go, 4:00 PM, December 24, 2026' }, { n: 2, role: 'button', name: 'Standup, 9:00 AM, December 24, 2026' }];
    expect(await runStep({ macro: 'confirm', params: { action: 'delete', target: 'go no go meeting' } }, { ...w, memory: createStepMemory() })).toMatchObject({ asks: true, line: 'Delete "Launch go/no-go"? Say yes to go ahead.', params: { target: 'Launch go/no-go' } });
    expect(w.act).not.toHaveBeenCalled();
  });
  it('"send see you at three" with an empty message box puts the words there first, then asks once; no keeps the draft', async () => {
    const numbered = (value) => [{ n: 1, role: 'heading', name: 'Dana Example' }, { n: 2, role: 'textarea', name: 'composer', ...(value ? { value } : {}), focused: true }, { n: 3, role: 'button', name: 'Send' }];
    const w = chat('');
    w.s.elements = numbered('');
    w.act.mockImplementation(async (actions) => {
      for (const a of actions) if (a.kind === 'key.type') w.s.elements[1].value = (w.s.elements[1].value || '') + a.args.text;
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    });
    w.voiceAsk = vi.fn();
    const memory = createStepMemory();
    const asked = await runStep({ macro: 'confirm', params: { action: 'send', text: 'see you at three' } }, { ...w, memory });
    expect(w.act.mock.calls[0][0].map((a) => a.kind)).toEqual(['element.focus', 'key.type']);
    expect(w.s.elements[1].value).toBe('see you at three');
    expect(asked).toMatchObject({ asks: true, line: 'Send "see you at three" to Dana Example? Say yes to go ahead.' });
    expect(w.voiceAsk).toHaveBeenCalledWith('c2');
    expect(await runStep({ macro: 'no', params: {} }, { ...w, memory })).toMatchObject({ line: "Okay, I didn't send it. The message is still in the box." });
    expect(w.act).toHaveBeenCalledTimes(1);
    // A web page's header read as plain text: the one text repeating a conversation's entry names where it goes.
    const web = chat('');
    web.s.elements = [{ n: 1, role: 'button', name: 'Dana Example' }, { n: 2, role: 'button', name: 'Jonas Mockley' }, { n: 3, role: 'statictext', name: 'Dana Example' }, { n: 4, role: 'statictext', name: 'hi' }, { n: 5, role: 'textarea', name: 'composer', value: 'ok', focused: true }];
    expect(await runStep({ macro: 'confirm', params: { action: 'send' } }, { ...web, memory: createStepMemory() })).toMatchObject({ line: 'Send "ok" to Dana Example? Say yes to go ahead.' });
    // Named somewhere else ("…in general") or with no conversation in view: nothing typed here.
    const elsewhere = chat('');
    elsewhere.s.elements = numbered('');
    await runStep({ macro: 'confirm', params: { action: 'send', text: 'lunch at one', target: '#general' } }, { ...elsewhere, memory: createStepMemory() });
    const inbox = chat('');
    inbox.s.elements = [{ n: 1, role: 'textarea', name: 'Message Body' }, { n: 2, role: 'button', name: 'Inbox' }];
    await runStep({ macro: 'confirm', params: { action: 'send', text: 'lunch at one' } }, { ...inbox, memory: createStepMemory() });
    expect(elsewhere.act).not.toHaveBeenCalled();
    expect(inbox.act).not.toHaveBeenCalled();
    // Other words already in the box: left as the person wrote them, nothing asked.
    const other = chat('');
    other.s.elements = numbered('running late');
    expect(await runStep({ macro: 'confirm', params: { action: 'send', text: 'see you at three' } }, { ...other, memory: createStepMemory() })).toMatchObject({ ok: false, line: 'The message box already says "running late", so I left it as it is.' });
    expect(other.act).not.toHaveBeenCalled();
  });
  it("a mail's send, asked and then said yes to, presses the draft's Send button (Return in a mail body is a new line)", async () => {
    const w = chat('');
    Object.assign(w.s, { app: 'Chrome', window: 'Inbox – Mail Example', elements: [{ n: 1, role: 'heading', name: 'Re: Launch checklist' }, { n: 2, role: 'textarea', name: 'Message Body', value: 'Looks good, ship it', focused: true }, { n: 3, role: 'button', name: 'Send' }] });
    w.voiceAsk = vi.fn();
    const memory = createStepMemory();
    const asked = await runStep({ macro: 'confirm', params: { action: 'send' } }, { ...w, memory, os: 'mac' });
    expect(asked).toMatchObject({ asks: true });
    expect(w.voiceAsk).toHaveBeenCalledWith('c3');
    await runStep({ macro: 'yes', params: {} }, { ...w, memory, os: 'mac' });
    const sent = w.act.mock.calls.flatMap((c) => c[0]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: 'element.press', target: { element_id: 3 } });
  });
  it('a rewrite ("make it sound friendlier") writes the whole field over with what the model wrote; no model, nothing typed', async () => {
    const w = chat('running late');
    w.s.elements = [{ n: 1, role: 'heading', name: 'Dana Example' }, { n: 2, role: 'textarea', name: 'composer', value: 'running late', focused: true }];
    w.act.mockImplementation(async (actions) => { for (const a of actions) if (a.kind === 'key.type') w.s.elements[1].value = a.args.text; return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    w.compose = vi.fn(async () => ({ text: "Hi Dana! I'm running a little late, sorry." }));
    const res = await runStep({ macro: 'replace_text', params: { field: 'composer', compose: { instruction: 'make it sound friendlier' } } }, { ...w, memory: createStepMemory(), said: 'make it sound friendlier' });
    expect(w.compose.mock.calls[0][0].context).toMatchObject({ instruction: 'make it sound friendlier', draft: 'running late', to: 'Dana Example', field: 'composer' });
    expect(w.act.mock.calls.flat(2).map((a) => a.kind)).toEqual(['element.focus', 'key.press', 'key.type']);
    expect(w.s.elements[1].value).toBe("Hi Dana! I'm running a little late, sorry.");
    expect(res.record.params).toMatchObject({ composed: true });
    const none = chat('');
    expect(await runStep({ macro: 'type_text', params: { field: 'composer', compose: { instruction: 'tell her hi' } } }, { ...none, memory: createStepMemory() })).toMatchObject({ ok: false, line: "I can't write that here, so nothing was typed." });
    expect(none.act).not.toHaveBeenCalled();
  });
  it('Reply opens the draft with no question; only its send asks, once', async () => {
    const w = chat('');
    Object.assign(w.s, { app: 'Chrome', window: 'Inbox – Mail Example', elements: [{ n: 1, role: 'heading', name: 'Launch checklist' }, { n: 2, role: 'button', name: 'Reply' }] });
    w.voiceAsk = vi.fn();
    w.act.mockImplementation(async (actions) => {
      if (actions.some((a) => a.target?.element_id === 2 || a.target?.label === 'Reply')) w.s.elements = [{ n: 1, role: 'heading', name: 'Launch checklist' }, { n: 3, role: 'textarea', name: 'Message Body', value: 'Thanks, looks good', focused: true }, { n: 4, role: 'button', name: 'Send' }];
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    });
    const memory = createStepMemory();
    const opened = await runStep({ macro: 'click', params: { label: 'Reply' } }, { ...w, memory, os: 'mac' });
    expect(opened.asks).toBeFalsy();
    expect(w.voiceAsk).not.toHaveBeenCalled();
    expect(await runStep({ macro: 'confirm', params: { action: 'send' } }, { ...w, memory, os: 'mac' })).toMatchObject({ asks: true });
    expect(w.voiceAsk).toHaveBeenCalledTimes(1);
    expect(w.voiceAsk).toHaveBeenCalledWith('c4');
  });
  it('a press main holds for a yes (a call button, with sending asking) is asked out loud once; the yes presses it', async () => {
    const w = chat('');
    w.s.elements = [{ n: 1, role: 'heading', name: 'Dana Example' }, { n: 5, role: 'button', name: 'Start a call' }];
    let held = false;
    w.act.mockImplementation(async (actions) => (held ? { results: actions.map((a) => ({ id: a.id, status: 'done' })) } : { results: [{ id: actions[0].id, status: 'asked' }], ask: 'Start a call' }));
    w.voiceAsk = vi.fn(async () => { held = true; return { ok: true }; });
    const memory = createStepMemory();
    const asked = await runStep({ macro: 'click', params: { label: 'Start a call' } }, { ...w, memory });
    expect(w.voiceAsk).toHaveBeenCalledWith('c5');
    expect(asked).toMatchObject({ asks: true, line: 'Start a call in Slack? Say yes to go ahead.' });
    await runStep({ macro: 'yes', params: {} }, { ...w, memory });
    expect(w.permit).toHaveBeenCalled();
    expect(w.act).toHaveBeenCalledTimes(2);
  });
  it('no to a send leaves the draft in the box and posts nothing; a long message is read back short', async () => {
    const w = chat('');
    w.s.elements[1].value = '';
    w.act.mockImplementation(async (actions) => {
      for (const a of actions) if (a.kind === 'key.type') w.s.elements[1].value = (w.s.elements[1].value || '') + a.args.text;
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    });
    const memory = createStepMemory();
    const long = 'the quarterly numbers are in the sheet and the review moved to thursday afternoon at four';
    const asked = await runStep({ macro: 'type_text', params: { text: `${long}\n` } }, { ...w, memory });
    expect(asked.line).toBe('Send "the quarterly numbers are in the sheet and the review moved…" to Dana Example?');
    const calls = w.act.mock.calls.length;
    const no = await runStep({ macro: 'no', params: {} }, { ...w, memory });
    expect(no).toMatchObject({ ok: true, line: "Okay, I didn't send it. The message is still in the box." });
    expect(w.act.mock.calls.length).toBe(calls);
    expect(w.s.elements[1].value).toBe(long);
    expect(memory.get().offer).toBeNull();
  });
  it('a web address goes to a browser, never into the chat app in front', async () => {
    const w = chat('');
    await runStep({ macro: 'browse', params: { op: 'url', url: 'docs.example.com' }, place: { app: 'Slack' } }, { ...w, memory: createStepMemory() });
    expect(w.act.mock.calls[0][0][0]).toMatchObject({ kind: 'app.front', args: { name: 'Google Chrome' } });
  });
  it('a system prompt is never answered', async () => {
    const w = chat('');
    w.s.dialog = { text: 'Example would like to access your Documents folder', buttons: ["Don't Allow", 'Allow'], system: true };
    const out = await runStep({ macro: 'click', params: { label: 'Allow' } }, { ...w, memory: createStepMemory() });
    expect(out.record.macro).toBe('refuse');
    expect(w.act).not.toHaveBeenCalled();
  });
  it('a copy says how much changed on the clipboard, never what it holds', async () => {
    const w = chat('');
    const out = await runStep({ macro: 'clipboard', params: { op: 'copy' } }, { ...w, memory: createStepMemory() });
    expect(out).toMatchObject({ ok: true, line: 'Copied 12 characters to the clipboard.' });
  });
});

describe('steps the desktop runs, and honest lines for what it can\'t (E34, E7, E24)', () => {
  const desk = (screen, results = (actions) => actions.map((a) => ({ id: a.id, status: 'done' }))) => {
    const s = { app: 'Finder', window: 'Documents', windows: [{ app: 'Finder', title: 'Documents', desktop: 2 }], desktops: 3, elements: [], ...screen };
    return { s, see: vi.fn(async () => JSON.parse(JSON.stringify(s))), act: vi.fn(async (actions) => ({ results: results(actions) })) };
  };
  it('the volume is said from the level main read back, never "Done"', async () => {
    const d = desk({}, (actions) => actions.map((a) => ({ id: a.id, status: 'done', ...(a.kind === 'system.volume' ? { system: { volume: 46, muted: false } } : {}) })));
    const r = await runStep({ macro: 'system', params: { op: 'volume_up' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(d.act.mock.calls.flat(2).map((a) => a.kind)).toContain('system.volume');
    expect(r.line).toBe('The volume is at 46% now.');
    const m = await runStep({ macro: 'system', params: { op: 'mute' } }, { ...desk({}, (actions) => actions.map((a) => ({ id: a.id, status: 'done', system: { volume: 46, muted: false } }))), memory: createStepMemory(), os: 'mac' });
    expect(m).toMatchObject({ ok: false, line: "It isn't muted; the volume is at 46%." });
  });
  it('Do Not Disturb, another app\'s notification and moving a window to a desktop: said plainly, nothing run', async () => {
    for (const [macro, params, line] of [
      ['system', { op: 'dnd_on' }, "I can't turn on Do Not Disturb myself; it's in Control Center, under Focus."],
      ['system', { op: 'dismiss_notification' }, "I can't close another app's notification; its close button or a swipe dismisses it."],
      ['window_to_desktop', { all: true }, "I can't put a window on every desktop; its Dock menu has Options, All Desktops."],
      ['window_to_desktop', { n: 2 }, "It's already on desktop 2."],
      ['window_to_desktop', { n: 4 }, "There's no desktop 4; there are 3."],
    ]) {
      const d = desk({});
      const r = await runStep({ macro, params }, { ...d, memory: createStepMemory(), os: 'mac' });
      expect(r).toMatchObject({ ok: false, line });
      expect(d.act.mock.calls.flat(2).filter((a) => a.kind !== 'app.front')).toEqual([]);
    }
  });
  it('a window goes to desktop N by main\'s carry step, and is said moved only when the desktops show it there', async () => {
    const d = desk({});
    const title = d.s.front_window || d.s.window;
    const r = await runStep({ macro: 'window_to_desktop', params: { n: 3 } }, { ...d, memory: createStepMemory(), os: 'mac' });
    const sent = d.act.mock.calls.flat(2).find((a) => a.kind === 'window.to_desktop');
    expect(sent).toMatchObject({ args: { n: 3 }, target: { app: d.s.app } });
    // The fake screen didn't change: the window is still where it was, so it isn't claimed.
    expect(r.ok).toBe(false);
    expect(r.line).toMatch(/still on desktop 2\.$/);
    d.act.mockImplementation(async (actions) => { d.s.windows = d.s.windows.map((w) => (w.title === title ? { ...w, desktop: 3 } : w)); return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    const moved = await runStep({ macro: 'window_to_desktop', params: { n: 3 } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(moved).toMatchObject({ ok: true, line: `Moved ${title} to desktop 3.` });
    const pc = await runStep({ macro: 'window_to_desktop', params: { n: 3 } }, { ...desk({}), memory: createStepMemory(), os: 'win' });
    expect(pc.line).toBe("I can't move a window to another desktop; Task View (Win+Tab) lets you drag it there.");
  });
  it('a control set by its kind ("the slider") is the only one on screen, and said from its value after', async () => {
    const d = desk({ elements: [{ n: 1, role: 'slider', name: 'Volume', value: 40 }] });
    d.act.mockImplementation(async (actions) => { for (const a of actions) if (a.kind === 'key.press') d.s.elements[0].value += a.args.combo === 'right' ? 1 : -1; return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    const r = await runStep({ macro: 'set_value', params: { label: 'slider', value: 25 } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(r).toMatchObject({ ok: true, line: 'Volume is at 25 now.', record: { params: { label: 'Volume' } } });
  });
  it('capitalize retypes the word before the caret with a capital; with no text to see, it says so', async () => {
    const d = desk({ elements: [{ n: 1, role: 'textfield', name: 'Notes', value: 'meeting on monday', focused: true }] });
    await runStep({ macro: 'edit_text', params: { op: 'capitalize' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(d.act.mock.calls.flat(2).find((a) => a.kind === 'key.type')?.args.text).toBe('Monday');
    const blind = desk({ elements: [{ n: 1, role: 'textfield', name: 'Notes', focused: true }] });
    expect(await runStep({ macro: 'edit_text', params: { op: 'capitalize' } }, { ...blind, memory: createStepMemory(), os: 'mac' })).toMatchObject({ ok: false, line: "I can't see the word to capitalize; the field doesn't show its text." });
  });
});

describe('what a step records and reads back', () => {
  const at = (screen) => {
    const s = { app: 'Slack', window: 'Slack', windows: [], elements: [], ...screen };
    return { s, see: vi.fn(async () => JSON.parse(JSON.stringify(s))), act: vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) })) };
  };
  it('"read that" answers from the open dialog, "how many" counts the results, and "is it loading" reads the page', async () => {
    const dialog = at({ dialog: { text: 'Export complete.', buttons: ['OK'] } });
    expect(await runStep({ macro: 'look', params: { question: 'read' } }, { ...dialog, memory: createStepMemory(), os: 'mac' })).toMatchObject({ line: 'The dialog says "Export complete."; its buttons are OK.', record: { params: { target: 'dialog' } } });
    const results = at({ elements: [1, 2, 3].map((n) => ({ n, role: 'result', name: `budget result ${n}`, area: 'results' })) });
    expect(await runStep({ macro: 'look', params: { question: 'count' } }, { ...results, memory: createStepMemory(), os: 'mac' })).toMatchObject({ line: 'There are 3 results on screen.', record: { params: { target: 'results' } } });
    // The second result of a grid is its second row, not the first row's cell.
    const pickIn = at({ elements: [1, 2].flatMap((n) => [{ n: n * 10, role: 'row', name: `budget result ${n}` }, { n: n * 10 + 1, role: 'cell', name: `budget result ${n}` }]) });
    await runStep({ macro: 'click', params: { nth: 2, of: 'results' } }, { ...pickIn, memory: createStepMemory(), os: 'mac' });
    expect(pickIn.act.mock.calls.flat(2).find((a) => /^element|^pointer/.test(a.kind)).target).toMatchObject({ element_id: 20 });
    // A grid's rows are counted, not its cells too.
    const grid = at({ elements: [1, 2].flatMap((n) => [{ n: n * 10, role: 'row', name: `budget result ${n}` }, { n: n * 10 + 1, role: 'cell', name: `budget result ${n}` }]) });
    expect((await runStep({ macro: 'look', params: { question: 'count' } }, { ...grid, memory: createStepMemory(), os: 'mac' })).line).toBe('There are 2 results on screen.');
    const page = at({ app: 'Chrome', window: 'Acme Docs', elements: [{ n: 1, role: 'button', name: 'Stop loading this page' }] });
    expect((await runStep({ macro: 'look', params: { question: 'loading' } }, { ...page, memory: createStepMemory(), os: 'mac' })).line).toBe('Acme Docs is still loading.');
  });
  it('typing, clearing and sending record the field the keys went to; rows are a list', async () => {
    const d = at({ elements: [{ n: 1, role: 'searchfield', name: 'Search', value: 'x', focused: true }] });
    const r = await runStep({ macro: 'replace_text', params: { text: '' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(r.record.params.field).toBe('Search');
    const f = at({ app: 'Finder', elements: [{ n: 1, role: 'row', name: 'Projects' }] });
    const rows = await runStep({ macro: 'list_rows', params: { op: 'expand', label: 'Projects' } }, { ...f, memory: createStepMemory(), os: 'mac' });
    expect(rows.record.params.labels).toEqual(['Projects']);
  });
  it('"the little gear" and "the blue button" are the controls they stand for', async () => {
    const d = at({ elements: [{ n: 1, role: 'button', name: 'Preferences' }, { n: 2, role: 'button', name: 'Activity' }, { n: 3, role: 'button', name: 'Save changes', default: true }, { n: 4, role: 'button', name: 'Cancel' }] });
    expect((await runStep({ macro: 'click', params: { label: 'little gear' } }, { ...d, memory: createStepMemory(), os: 'mac' })).record.params.label).toBe('Preferences');
    expect((await runStep({ macro: 'click', params: { label: 'blue' } }, { ...d, memory: createStepMemory(), os: 'mac' })).record.params.label).toBe('Save changes');
    expect((await runStep({ macro: 'click', params: { label: 'bell' } }, { ...d, memory: createStepMemory(), os: 'mac' })).record.params.label).toBe('Activity');
  });
  it('a setting in an app showing no switches opens its settings first; "notificaciones" is "Desktop notifications"', async () => {
    const d = at({});
    d.act.mockImplementation(async (actions) => {
      if (actions.some((a) => a.kind === 'key.press' && a.args.combo === 'cmd+,')) d.s.elements = [{ n: 1, role: 'switch', name: 'Desktop notifications', checked: true }];
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    });
    const r = await runStep({ macro: 'toggle', params: { label: 'notificaciones', on: false } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(d.act.mock.calls.flat(2).map((a) => a.kind === 'key.press' ? a.args.combo : a.kind)).toContain('cmd+,');
    expect(r.record.params.label).toBe('Desktop notifications');
  });
  it('a bare question key is asked as a question; "toggle it" flips the switch discussed; a shown widget is already there', async () => {
    const r = await runStep({ macro: 'ask', params: { question: 'name', offer_spelling: true } }, { ...at({}), memory: createStepMemory(), os: 'mac' });
    expect(r.line).toBe('Which name do you mean? You can spell it for me.');
    const memory = createStepMemory();
    memory.set({ last_object: { kind: 'switch', name: 'Dark mode' } });
    const d = at({ app: 'Form Lab', elements: [{ n: 1, role: 'switch', name: 'Dark mode', checked: true }] });
    const t = await runStep({ macro: 'toggle', params: {} }, { ...d, memory, os: 'mac' });
    expect(t.record.params).toMatchObject({ label: 'Dark mode', on: false });
    const w = at({ widgets_shown: ['Daily signups'] });
    const widget = vi.fn(async () => ({ handled: true, ok: true, line: "The widget's back on screen." }));
    expect((await runStep({ macro: 'widget_show', params: { title: 'Daily signups' } }, { ...w, widget, memory: createStepMemory(), os: 'mac' })).line).toBe('The Daily signups widget is already on screen.');
    expect(widget).not.toHaveBeenCalled();
  });
  it('"the one at the top" is the first row of the main list, not the sidebar; "the first result" is a result', async () => {
    const d = at({ app: 'Finder', elements: [{ n: 1, role: 'row', name: 'Desktop', area: 'sidebar' }, { n: 2, role: 'row', name: 'Projects' }, { n: 3, role: 'link', name: 'Help' }, { n: 4, role: 'result', name: 'Q3 budget', area: 'results' }] });
    const r = await runStep({ macro: 'click', params: { nth: 1, of: 'row' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(r.record.params.label).toBe('Projects');
    const s = await runStep({ macro: 'click', params: { nth: 1, of: 'result' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(s.record.params.label).toBe('Q3 budget');
  });
  it('an option the menu lacks is not chosen: its options are said and which one is asked', async () => {
    const d = at({ app: 'Form Lab', elements: [{ n: 1, role: 'popup', name: 'Plan', value: 'Free', options: ['Free', 'Team', 'Business'] }] });
    const r = await runStep({ macro: 'pick_option', params: { option: 'premium', menu: 'Plan' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(r).toMatchObject({ ok: false, asks: true, line: 'Plan has no premium option; it has Free, Team or Business. Which one?' });
    expect(d.act).not.toHaveBeenCalled();
  });
  it('"bring back the minimized one" restores that window by its title', async () => {
    const d = at({ app: 'Chrome', windows: [{ app: 'Chrome', title: 'Docs' }, { app: 'Chrome', title: 'Recipes', minimized: true }] });
    await runStep({ macro: 'window_state', params: { state: 'restore' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(d.act.mock.calls[0][0][0]).toMatchObject({ kind: 'window.restore', target: { app: 'Chrome', window_title: 'Recipes' } });
  });
  it('a widget close is said as the screen reads after it, not as the op that ran', async () => {
    const d = at({ widgets_shown: ['Daily signups'] });
    const widget = vi.fn(async () => ({ handled: true, ok: true, line: 'Closed "Daily signups".' }));
    const still = await runStep({ macro: 'widget_close', params: { title: 'Daily signups' } }, { ...d, widget, memory: createStepMemory(), os: 'mac' });
    expect(still).toMatchObject({ ok: false, line: 'The Daily signups widget is still on screen.' });
    widget.mockImplementation(async () => { d.s.widgets_shown = []; return { handled: true, ok: true, line: 'Closed "Daily signups".' }; });
    expect((await runStep({ macro: 'widget_close', params: { title: 'Daily signups' } }, { ...d, widget, memory: createStepMemory(), os: 'mac' })).line).toBe('The Daily signups widget is closed.');
  });
  it('a context menu item said short ("mute") is the one the open menu shows', async () => {
    const d = at({ app: 'Slack', elements: [{ n: 1, role: 'row', name: '#general' }] });
    d.act.mockImplementation(async (actions) => {
      if (actions[0].args?.button === 'right') d.s.elements = [...d.s.elements, ...['Mute channel', 'Copy link'].map((name, i) => ({ n: i + 2, role: 'menuitem', name }))];
      else d.s.elements = d.s.elements.filter((e) => e.role !== 'menuitem');
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    });
    const r = await runStep({ macro: 'context_menu', params: { target: '#general', item: 'Mute' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(d.act.mock.calls[1][0][0]).toMatchObject({ kind: 'element.press', target: { label: 'Mute channel' } });
    expect(r.line).toBe('Chose Mute channel for #general.');
  });
  it('no key or pointer input goes to our own window: "go back" from our widget brings the app before up by name', async () => {
    const d = at({ app: 'Cowork', window: 'widget: Daily signups', windows: [{ app: 'Cowork', title: 'widget: Daily signups' }, { app: 'Finder', title: 'Documents' }] });
    d.act.mockImplementation(async (actions) => { if (actions[0].kind === 'app.front') { d.s.app = actions[0].args.name; d.s.window = 'Documents'; } return { results: actions.map((x) => ({ id: x.id, status: 'done' })) }; });
    const memory = createStepMemory();
    await runStep({ macro: 'go_back', params: {} }, { ...d, memory, os: 'mac' });
    const kinds = d.act.mock.calls.flatMap(([acts]) => acts.map((x) => x.kind));
    expect(kinds).toEqual(['app.front']);
    expect(d.act.mock.calls[0][0][0].args.name).toBe('Finder');
  });
  it('a web app whose suggestions and heading read as text: the suggestion chosen by its place, the heading read back', async () => {
    const side = [{ n: 1, role: 'button', name: 'Minura Testperson' }, { n: 2, role: 'textarea', name: 'composer' }, { n: 3, role: 'statictext', name: 'older note' }];
    const d = at({ app: 'Slack', window: 'Slack', elements: side });
    d.act.mockImplementation(async (actions) => {
      if (actions.some((x) => x.kind === 'key.type')) d.s.elements = [...side, { n: 4, role: 'textfield', name: 'switcher', value: 'M', focused: true }, { n: 5, role: 'statictext', name: 'Minura Testperson' }, { n: 6, role: 'statictext', name: 'Miranda Sample' }];
      if (actions.some((x) => x.args?.combo === 'return')) d.s.elements = [...side, { n: 7, role: 'statictext', name: 'Miranda Sample' }];
      return { results: actions.map((x) => ({ id: x.id, status: 'done' })) };
    });
    const res = await runStep({ macro: 'open_place', params: { name: 'Miranda Sample' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(d.act.mock.calls.at(-1)[0].map((x) => x.args?.combo)).toEqual(['down', 'return']);
    expect(res).toMatchObject({ ok: true, line: 'Miranda Sample is open.' });
  });
  it('a form on the real screen: radios pressed by name or position, a pop-up chosen from, a slider stepped, "tab 3" by its title', async () => {
    const form = (extra = []) => at({ app: 'Chrome', window: 'Form', elements: [
      { n: 1, role: 'tab', name: 'Docs' }, { n: 2, role: 'tab', name: 'Form' }, { n: 3, role: 'tab', name: 'Pricing' },
      { n: 4, role: 'statictext', name: 'Seats' }, { n: 5, role: 'incrementor', name: 'Seats', value: '10' },
      { n: 6, role: 'popupbutton', name: 'Plan', value: 'Free' },
      { n: 7, role: 'radiobutton', name: 'Small', value: '1' }, { n: 8, role: 'radiobutton', name: 'Medium', value: '0' }, { n: 9, role: 'radiobutton', name: 'Large', value: '0' },
      { n: 10, role: 'slider', name: 'Volume', value: '30' }, ...extra] });
    const sent = async (pick, d = form()) => { await runStep(pick, { ...d, memory: createStepMemory(), os: 'mac' }); return d.act.mock.calls.flat(2).map(({ kind, target, args }) => ({ kind, label: target?.label, app: target?.app, args })); };
    expect(await sent({ macro: 'pick_option', params: { option: 'large', menu: 'Size' } })).toEqual([expect.objectContaining({ kind: 'element.press', label: 'Large' })]);
    expect(await sent({ macro: 'pick_option', params: { nth: 2, menu: 'Size' } })).toEqual([expect.objectContaining({ kind: 'element.press', label: 'Medium' })]);
    expect(await sent({ macro: 'pick_option', params: { option: 'team', menu: 'Plan' } })).toEqual([expect.objectContaining({ kind: 'element.select', label: 'Plan', args: { option: 'team' } })]);
    // A menu named by what it offers: the one pop-up holding that option. A date box: replaced, not added to.
    const cal = () => form([{ n: 11, role: 'popupbutton', name: 'View', value: 'Week', options: ['Day', 'Week', 'Month'] }, { n: 12, role: 'AXTextField', name: 'Date', value: 'December 22, 2026' }]);
    expect(await sent({ macro: 'pick_option', params: { option: 'Month', menu: 'Day/Week/Month' } }, cal())).toEqual([expect.objectContaining({ kind: 'element.select', label: 'View', args: { option: 'Month' } })]);
    const to = form([{ n: 12, role: 'AXTextField', name: 'To', value: 'minura' }, { n: 13, role: 'option', name: 'Minura Testperson <minura@example.com>' }]);
    expect(await sent({ macro: 'pick_option', params: { option: 'Minura Testperson', menu: 'To' } }, to)).toEqual([expect.objectContaining({ kind: 'element.press', label: 'Minura Testperson <minura@example.com>' })]);
    const bare = form([{ n: 11, role: 'popupbutton', name: 'View', value: 'Week' }]);
    expect(await sent({ macro: 'pick_option', params: { option: 'Month', menu: 'Day/Week/Month' } }, bare)).toEqual([expect.objectContaining({ kind: 'element.select', label: 'View', args: { option: 'Month' } })]);
    expect((await sent({ macro: 'pick_option', params: { option: 'December 24, 2026', menu: 'date' } }, cal())).map((x) => x.kind)).toEqual(['element.focus', 'key.press', 'key.type']);
    // A slider: focused, one arrow, then the rest by the step that arrow made (a web page's slider takes no value set
    // by Accessibility, and says no step): 30 → 35 by one press is three more to 50.
    const stepper5 = form();
    stepper5.act.mockImplementation(async (actions) => { for (const a of actions) if (a.kind === 'key.press') { const v = stepper5.s.elements.find((e) => e.name === 'Volume'); v.value = String(Number(v.value) + (a.args.combo === 'right' ? 5 : -5)); } return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    const toFifty = await sent({ macro: 'set_value', params: { label: 'Volume', value: 50 } }, stepper5);
    expect(toFifty.map((x) => x.kind)).toEqual(['element.focus', 'key.press', 'key.press', 'key.press', 'key.press']);
    expect(stepper5.s.elements.find((e) => e.name === 'Volume').value).toBe('50');
    expect(await sent({ macro: 'tab', params: { op: 'index', index: 3 } })).toEqual([{ kind: 'tab.switch', label: undefined, app: 'Chrome', args: { title: 'Pricing' } }]);
  });
  it('a scroll is a page (the catalog counts pages), at the area said: a sidebar\'s column, a chat\'s newest text', async () => {
    const els = [{ n: 9, role: 'button', name: 'Back', x: 20, y: 60 }, { n: 1, role: 'button', name: '#general', x: 80, y: 200 }, { n: 2, role: 'button', name: '#random', x: 80, y: 230 }, { n: 3, role: 'button', name: 'Dana', x: 80, y: 260 },
      { n: 6, role: 'button', name: 'Jonas', x: 80, y: 290 }, { n: 7, role: 'button', name: '#design', x: 80, y: 320 },
      { n: 4, role: 'statictext', name: 'older', x: 600, y: 300 }, { n: 5, role: 'statictext', name: 'lunch at 1?', x: 600, y: 520 }];
    const sent = async (params) => { const d = at({ app: 'Slack', elements: els }); await runStep({ macro: 'scroll', params }, { ...d, memory: createStepMemory(), os: 'mac' }); return d.act.mock.calls[0][0][0]; };
    expect(await sent({ dir: 'down', amount: 'page' })).toMatchObject({ kind: 'pointer.scroll', args: { direction: 'down', amount: 1 } });
    expect((await sent({ dir: 'up', amount: 'page', area: 'messages' })).target).toEqual({ point: { x: 600, y: 520 } });
    expect((await sent({ dir: 'down', amount: 'page', area: 'sidebar' })).target).toEqual({ point: { x: 80, y: 260 } });
  });
  it('a scroll the screen shows a beat late is read again before "nothing moved" (live eval: the next turn claimed it)', async () => {
    const rows = (from) => Array.from({ length: 6 }, (_, i) => ({ n: i + 1, role: 'button', name: `#c${from + i}`, x: 80, y: 200 + 30 * i }));
    const d = at({ app: 'Slack', elements: rows(0) });
    const seen = [rows(0), rows(0), rows(4)];
    d.see.mockImplementation(async () => ({ app: 'Slack', elements: seen.length > 1 ? seen.shift() : seen[0] }));
    const r = await runStep({ macro: 'scroll', params: { dir: 'down', amount: 'page', area: 'sidebar' } }, { ...d, memory: createStepMemory(), os: 'mac', wait: async () => {} });
    expect(r.ok).toBe(true);
  });
  it('replace finds the field that holds the words when the page doesn\'t say which has the focus, and changes only them', async () => {
    const d = at({ app: 'Form Lab', elements: [{ n: 1, role: 'textfield', name: 'Name', value: 'D. Example' }, { n: 2, role: 'textarea', name: 'Notes', value: 'Demo moved to Tuesday at 3' }] });
    await runStep({ macro: 'replace_text', params: { find: 'Tuesday', text: 'Wednesday' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    const sent = d.act.mock.calls.flat(2);
    expect(sent[0]).toMatchObject({ kind: 'element.focus', target: { label: 'Notes' } });
    expect(sent.find((a) => a.kind === 'key.type').args.text).toBe('Demo moved to Wednesday at 3');
    const none = at({ app: 'Form Lab', elements: [{ n: 2, role: 'textarea', name: 'Notes', value: 'Demo at 3', focused: true }] });
    await runStep({ macro: 'replace_text', params: { find: 'Tuesday', text: 'Wednesday' } }, { ...none, memory: createStepMemory(), os: 'mac' });
    expect(none.act.mock.calls.flat(2).some((a) => a.kind === 'key.type')).toBe(false);
  });
  it('typing into a field said by name that holds other text replaces it; "type it" after a search replaces the query', async () => {
    const d = at({ app: 'Form Lab', elements: [{ n: 1, role: 'textfield', name: 'Name', value: 'D. Example' }, { n: 2, role: 'textarea', name: 'Notes', value: '' }] });
    await runStep({ macro: 'type_text', params: { field: 'Name', text: 'Minura Testperson' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(d.act.mock.calls.flat(2).map((a) => a.kind)).toEqual(['element.focus', 'key.press', 'key.type']);
    const empty = at({ app: 'Form Lab', elements: [{ n: 2, role: 'textarea', name: 'Notes', value: '' }] });
    await runStep({ macro: 'type_text', params: { field: 'Notes', text: 'call the vendor' } }, { ...empty, memory: createStepMemory(), os: 'mac' });
    expect(empty.act.mock.calls.flat(2).map((a) => a.kind)).toEqual(['element.focus', 'key.type']);
    const memory = createStepMemory();
    memory.set({ typed: { field: 'Search', text: 'MINURA' }, last_macro: { macro: 'search', params: { text: 'MINURA' } } });
    expect(resolvePick({ macro: 'type_text', params: { text: 'MINURA' } }, memory).params.replaces).toBe(true);
  });
  it('"what\'s on the screen" names the app and window, then the newest lines, not the whole history', async () => {
    const d = at({ app: 'Slack', window: 'Slack – acme', elements: [{ n: 1, role: 'statictext', name: 'lunch at 1?' }] });
    d.act.mockImplementation(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done', ...(a.kind === 'read.window' ? { read: ['# general', ...Array.from({ length: 20 }, (_, i) => `older note ${i}`), 'test please ignore', 'lunch at 1?'].join('\n') } : {}) })) }));
    const r = await runStep({ macro: 'look', params: { question: 'overview' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(r.line).toBe('Slack, Slack – acme, # general. The newest: older note 19; test please ignore; lunch at 1?');
  });
  it('a search the app answers with "0 results" is said as no results, read from the search field (not a list named Search results)', async () => {
    const d = at({ app: 'Slack', elements: [{ n: 1, role: 'grid', name: 'Search results' }, { n: 2, role: 'searchfield', name: 'Search', value: '' }] });
    d.act.mockImplementation(async (actions) => { d.s.elements = [{ n: 1, role: 'grid', name: 'Search results' }, { n: 2, role: 'searchfield', name: 'Search', value: 'zebra crossing', focused: true }, { n: 3, role: 'statictext', name: '0 results' }]; return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    expect((await runStep({ macro: 'search', params: { text: 'zebra crossing' } }, { ...d, memory: createStepMemory(), os: 'mac' })).line).toBe('Searched zebra crossing: no results.');
    // Return pressed in the search box: the count the app shows.
    const typed = at({ app: 'Slack', elements: [{ n: 2, role: 'searchfield', name: 'Search', value: 'budget', focused: true }] });
    typed.act.mockImplementation(async (actions) => { typed.s.elements = [{ n: 2, role: 'searchfield', name: 'Search', value: 'budget', focused: true }, { n: 3, role: 'statictext', name: '5 results' }]; return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    expect((await runStep({ macro: 'submit', params: {} }, { ...typed, memory: createStepMemory(), os: 'mac' })).line).toBe('Searched budget: 5 results.');
  });
  it('scrolling to a section is not done by the link to it (its text reads as text too)', async () => {
    const d = at({ app: 'Chrome', elements: [{ n: 1, role: 'link', name: 'Pricing', x: 100, y: 80 }, { n: 2, role: 'statictext', name: 'Pricing', x: 100, y: 80 }, { n: 3, role: 'statictext', name: 'Step 1', x: 300, y: 400 }] });
    let pages = 0;
    d.act.mockImplementation(async (actions) => { pages += 1; if (pages === 2) d.s.elements = [...d.s.elements, { n: 4, role: 'heading', name: 'Pricing plans', x: 300, y: 500 }]; return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    const r = await runStep({ macro: 'scroll_find', params: { text: 'Pricing' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(pages).toBe(2);
    expect(r.ok).toBe(true);
  });
  it("a search on a page with its own search box types in that box, not find in page; a chat app keeps its own search key", async () => {
    const d = at({ app: 'Chrome', window: 'Google', elements: [{ n: 1, role: 'textfield', name: 'Address and search bar', value: 'google.com' }, { n: 3, role: 'textfield', name: 'Search', value: '' }, { n: 4, role: 'button', name: 'Google Search' }] });
    await runStep({ macro: 'search', params: { text: 'weather in lisbon' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    const sent = d.act.mock.calls.flatMap((c) => c[0]);
    expect(sent[0]).toMatchObject({ kind: 'element.press', target: { element_id: 3 } });
    expect(sent.some((a) => a.kind === 'key.press' && a.args.combo === 'cmd+f')).toBe(false);
    // No box on the page: the browser's address bar.
    const bare = at({ app: 'Chrome', window: 'Blog', elements: [{ n: 1, role: 'statictext', name: 'Welcome' }] });
    await runStep({ macro: 'search', params: { text: 'acme pricing' } }, { ...bare, memory: createStepMemory(), os: 'mac' });
    expect(bare.act.mock.calls[0][0][0]).toMatchObject({ kind: 'key.press', args: { combo: 'cmd+l' } });
    const chat = at({ app: 'Slack', elements: [{ n: 2, role: 'searchfield', name: 'Search', value: '' }] });
    await runStep({ macro: 'search', params: { text: 'budget' } }, { ...chat, memory: createStepMemory(), os: 'mac' });
    expect(chat.act.mock.calls[0][0][0]).toMatchObject({ kind: 'key.press', args: { combo: 'cmd+g' } });
  });
  it("typing in a mail's To field waits for the suggestions that come a beat later, and names them", async () => {
    const d = at({ app: 'Chrome', window: 'Compose', elements: [{ n: 1, role: 'textfield', name: 'To', value: '', focused: true }] });
    let reads = 0;
    d.act.mockImplementation(async (actions) => { d.s.elements[0].value = 'minura'; return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    d.see.mockImplementation(async () => {
      reads += 1;
      if (reads >= 4) d.s.elements = [d.s.elements[0], { n: 2, role: 'option', name: 'Minura Testperson <minura@example.com>' }];
      return JSON.parse(JSON.stringify(d.s));
    });
    const r = await runStep({ macro: 'type_text', params: { text: 'minura', field: 'To' } }, { ...d, memory: createStepMemory(), os: 'mac', wait: async () => {} });
    expect(r.line).toBe('To says "minura"; suggestions: Minura Testperson <minura@example.com>.');
  });
  it('suggestions a browser reads as text are named, and "the first suggestion" presses the first of them', async () => {
    const d = at({ app: 'Chrome', window: 'Compose', elements: [{ n: 1, role: 'textfield', name: 'To', value: '', focused: true }, { n: 2, role: 'statictext', name: 'New Message' }] });
    d.act.mockImplementation(async (actions) => {
      if (actions.some((a) => a.kind === 'key.type')) d.s.elements = [{ n: 1, role: 'textfield', name: 'To', value: 'minura', focused: true }, { n: 2, role: 'statictext', name: 'New Message' }, { n: 7, role: 'statictext', name: 'Minura Testperson <minura@example.com>' }];
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    });
    const memory = createStepMemory();
    const r = await runStep({ macro: 'type_text', params: { text: 'minura', field: 'To' } }, { ...d, memory, os: 'mac', wait: async () => {} });
    expect(r.line).toBe('To says "minura"; suggestions: Minura Testperson <minura@example.com>.');
    await runStep({ macro: 'click', params: { nth: 1, of: 'suggestion' } }, { ...d, memory, os: 'mac' });
    expect(d.act.mock.calls.at(-1)[0][0]).toMatchObject({ kind: 'element.press', target: { element_id: 7 } });
  });
  it('a field said shorter than the screen names it ("the title" for Title box) is the one field holding those words', async () => {
    const d = at({ app: 'Chrome', window: 'Deck', elements: [{ n: 4, role: 'textfield', name: 'Title box', value: 'Launch review' }, { n: 5, role: 'textarea', name: 'Body box', value: '' }, { n: 6, role: 'statictext', name: 'Title' }] });
    await runStep({ macro: 'type_text', params: { text: 'Q4 timeline', field: 'Title' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(d.act.mock.calls[0][0][0]).toMatchObject({ kind: 'element.focus', target: { element_id: 4 } });
    // It held other text: replaced, not added to (live: "Timelineq4 timeline").
    expect(d.act.mock.calls.flatMap((c) => c[0]).map((x) => x.args?.combo || x.kind)).toEqual(['element.focus', 'cmd+a', 'key.type']);
  });
  it('"open the third one" on a search page is the third result, not the third of its tabs', async () => {
    const tabs = ['All', 'Images', 'News'].map((name, i) => ({ n: 1 + i, role: 'link', name }));
    const titles = ['Pricing – Acme', 'Plans compared', 'Docs – Getting started'];
    const links = titles.map((name, i) => ({ n: 10 + i, role: 'link', name }));
    const text = titles.flatMap((name, i) => [{ n: 20 + 2 * i, role: 'statictext', name: `https://www.example.com/r${i}` }, { n: 21 + 2 * i, role: 'statictext', name }]);
    const d = at({ app: 'Chrome', window: 'acme - Search', elements: [...tabs, ...links, ...text] });
    await runStep({ macro: 'click', params: { nth: 3, open: true } }, { ...d, memory: createStepMemory(), os: 'mac' });
    // One press on the link (a double click would land its second click on the page it opened).
    expect(d.act.mock.calls[0][0][0]).toMatchObject({ kind: 'element.press', target: { element_id: 12 } });
  });
  it('"go to slide 3" presses the item the page names Slide 3, whatever its role', async () => {
    const d = at({ app: 'Chrome', window: 'Deck', elements: [1, 2, 3, 4].map((n) => ({ n: 10 + n, role: 'statictext', name: `Slide ${n}: Part ${n}` })) });
    await runStep({ macro: 'click', params: { nth: 3, of: 'slide' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(d.act.mock.calls[0][0][0]).toMatchObject({ kind: 'element.press', target: { element_id: 13 } });
  });
  it('"put 42 in B6" goes to the cell by the Name box, enters it, and reads it back in the formula bar', async () => {
    const d = at({ app: 'Chrome', window: 'Budget', elements: [{ n: 1, role: 'textfield', name: 'Name box', value: 'A1' }, { n: 2, role: 'textfield', name: 'Formula bar', value: 'Team' }, { n: 3, role: 'cell', name: 'B6' }] });
    const typed = [];
    d.act.mockImplementation(async (actions) => {
      for (const a of actions) if (a.kind === 'key.type') typed.push(a.args.text);
      if (typed.length >= 3) d.s.elements[1].value = '42';
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    });
    const r = await runStep({ macro: 'type_text', params: { text: '42', field: 'cell B6', submit: true } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(typed).toEqual(['B6', '42', 'B6']);
    expect(d.act.mock.calls[0][0][0]).toMatchObject({ kind: 'element.focus', target: { element_id: 1 } });
    expect(r).toMatchObject({ ok: true, line: 'B6 says "42".' });
  });
  it('"no" asks for a name only after names were offered; with nothing asked it answers nothing', async () => {
    const d = at({ app: 'Slack', elements: [] });
    expect(await runStep({ macro: 'no', params: {} }, { ...d, memory: createStepMemory(), os: 'mac' })).toMatchObject({ ok: true, line: 'Okay.' });
    const offered = createStepMemory();
    offered.set({ question: { kind: 'either_or', options: ['Dana Example', 'Dan Exemplar'] } });
    expect(await runStep({ macro: 'no', params: {} }, { ...d, memory: offered, os: 'mac' })).toMatchObject({ asks: true, line: 'Neither, then. What is the name? You can spell it for me.' });
    const closing = createStepMemory();
    closing.set({ question: { kind: 'yes_no' }, offer: { macro: 'close', params: { what: 'window', confirmed: true } } });
    expect(await runStep({ macro: 'no', params: {} }, { ...d, memory: closing, os: 'mac' })).toMatchObject({ line: "Okay, I won't." });
    expect(d.act).not.toHaveBeenCalled();
  });
  it('a scroll to a word never on the page stops at ten scrolls, as its line says', async () => {
    const d = at({ app: 'Chrome', elements: [{ n: 1, role: 'statictext', name: 'Step 1', x: 300, y: 400 }] });
    let pages = 0;
    d.act.mockImplementation(async (actions) => { pages += 1; return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    const r = await runStep({ macro: 'scroll_find', params: { text: 'pineapple', area: 'page' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(pages).toBe(10);
    expect(r).toMatchObject({ ok: false, line: "I scrolled 10 pages and didn't see pineapple." });
  });
  it('a deletion that changed no field on screen is not claimed', async () => {
    const d = at({ app: 'Notepad Lab', window: 'Untitled Note', elements: [{ n: 1, role: 'textarea', name: 'body', value: 'Ship the release on Friday' }] });
    expect(await runStep({ macro: 'edit_text', params: { op: 'delete_word', count: 2 } }, { ...d, memory: createStepMemory(), os: 'mac' })).toMatchObject({ ok: false, line: 'No text changed, so nothing was deleted.' });
  });
  it('a pick the control does not show after is not claimed; a stepper is read, not its label', async () => {
    const d = at({ app: 'Chrome', window: 'Form', elements: [{ n: 6, role: 'popupbutton', name: 'Plan', value: 'Free' }, { n: 4, role: 'statictext', name: 'Seats' }, { n: 5, role: 'incrementor', name: 'Seats', value: '10' }] });
    expect(await runStep({ macro: 'pick_option', params: { option: 'team', menu: 'Plan' } }, { ...d, memory: createStepMemory(), os: 'mac' })).toMatchObject({ ok: false, line: 'Plan still shows Free.' });
    d.act.mockImplementation(async (actions) => { d.s.elements[2].value = '3'; return { results: actions.map((x) => ({ id: x.id, status: 'done' })) }; });
    expect((await runStep({ macro: 'set_value', params: { label: 'Seats', value: 3 } }, { ...d, memory: createStepMemory(), os: 'mac' })).ok).toBe(true);
  });
  it('"go back" brings up the call\'s previous app by name, never the switcher keys when it knows one', async () => {
    const d = at({ app: 'Chrome', window: 'Docs', windows: [{ app: 'Chrome', title: 'Docs' }, { app: 'Slack', title: 'Slack' }] });
    const memory = createStepMemory();
    memory.left('Slack');
    await runStep({ macro: 'go_back', params: {} }, { ...d, memory, os: 'mac' });
    expect(d.act.mock.calls[0][0]).toEqual([expect.objectContaining({ kind: 'app.front', args: { name: 'Slack' } })]);
  });
  it('input with our window in front and nothing to bring up does not run', async () => {
    const d = at({ app: 'Cowork', window: 'widget: Daily signups', windows: [{ app: 'Cowork', title: 'widget: Daily signups' }] });
    const r = await runStep({ macro: 'press_keys', params: { combo: 'escape' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(r.ok).toBe(false);
    expect(d.act.mock.calls.flatMap(([acts]) => acts).some((x) => /^key\./.test(x.kind))).toBe(false);
  });
  it('a window move reads back by the front window\'s frame: one that kept its frame is not said moved', () => {
    const win = (frame) => ({ id: 1, app: 'Chrome', title: 'Docs', desktop: 1, frame });
    const before = screenFromGiven({ given: { stage: { app: 'Chrome', window: 'Docs' }, windows: [win({ x: 0, y: 136, w: 1100, h: 760 })] } });
    expect(before.frame).toBe(JSON.stringify({ x: 0, y: 136, w: 1100, h: 760 }));
    const same = check('window_place', { where: 'left_half' }, { results: [{ status: 'done' }] }, before, before, {});
    expect(same).toMatchObject({ ok: false, checked: 'frame' });
    const moved = screenFromGiven({ given: { stage: { app: 'Chrome', window: 'Docs' }, windows: [win({ x: 0, y: 38, w: 756, h: 858 })] } });
    expect(check('window_place', { where: 'left_half' }, { results: [{ status: 'done' }] }, before, moved, {}).ok).not.toBe(false);
  });
  it('the real screen: a checkbox reads "0"/"1", a label also shown as text is acted on by the control\'s number, a combo box takes the option as text', async () => {
    const screen = screenFromGiven({ given: { stage: { app: 'Form Lab', table_id: 't1', elements: [{ n: 1, role: 'checkbox', label: 'Subscribe', value: '1' }, { n: 2, role: 'textarea', label: 'Notes', focused: true }] } } });
    expect(screen.elements[0]).toMatchObject({ checked: true });
    // A dialog on the real screen: the helper names each of its elements' dialog by its text.
    const asking = screenFromGiven({ given: { stage: { app: 'Notepad Lab', elements: [{ n: 1, role: 'statictext', label: "Save changes to 'Untitled Note'?", dialog: "Save changes to 'Untitled Note'?" }, { n: 2, role: 'button', label: 'Save', dialog: "Save changes to 'Untitled Note'?" }, { n: 3, role: 'button', label: "Don't Save", dialog: "Save changes to 'Untitled Note'?" }, { n: 4, role: 'button', label: 'Bold' }] } } });
    expect(asking.dialog).toEqual({ text: "Save changes to 'Untitled Note'?", buttons: ['Save', "Don't Save"] });
    expect(screenFromGiven({ given: { stage: { elements: [{ n: 4, role: 'button', label: 'Bold' }] } } }).dialog).toBeUndefined();
    expect(screen.elements[1]).toMatchObject({ focused: true });
    const d = at({ app: 'Form Lab', table_id: 't1', elements: [{ n: 3, role: 'statictext', name: 'City' }, { n: 4, role: 'combobox', name: 'City', value: '' }, { n: 5, role: 'popupbutton', name: 'Plan', value: 'Free' }] });
    await runStep({ macro: 'pick_option', params: { menu: 'City', option: 'Riverton' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(d.act.mock.calls[0][0][0]).toMatchObject({ kind: 'element.set', target: { label: 'City', element_id: 4, table_id: 't1' }, args: { text: 'Riverton' } });
    await runStep({ macro: 'pick_option', params: { menu: 'Plan', nth: 2 } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(d.act.mock.calls[1][0][0]).toMatchObject({ kind: 'element.select', target: { element_id: 5 } });
  });
  it('a web page that scrolled keeps its elements; it moved when they moved on screen', async () => {
    const d = at({ app: 'Chrome', elements: [{ n: 1, role: 'link', name: 'Pricing', y: 300 }, { n: 2, role: 'statictext', name: 'Intro', y: 400 }] });
    d.act.mockImplementation(async (actions) => { d.s.elements = d.s.elements.map((e) => ({ ...e, y: e.y - 500 })); return { results: actions.map((x) => ({ id: x.id, status: 'done' })) }; });
    expect((await runStep({ macro: 'scroll', params: { dir: 'down', amount: 'page' } }, { ...d, memory: createStepMemory(), os: 'mac' })).ok).toBe(true);
    // Moved the other way: not the scroll asked for, and not claimed.
    expect(await runStep({ macro: 'scroll', params: { dir: 'up', amount: 'page' } }, { ...d, memory: createStepMemory(), os: 'mac' })).toMatchObject({ ok: false });
  });
  it('scroll until: "sales pipeline" is found as #sales-pipeline, and a link with the words is not the section', async () => {
    const d = at({ elements: [{ n: 1, role: 'link', name: 'Pricing' }] });
    let page = 0;
    d.act.mockImplementation(async (actions) => { page += 1; if (page === 2) d.s.elements = [...d.s.elements, { n: 2, role: 'heading', name: 'Pricing plans' }, { n: 3, role: 'row', name: '#sales-pipeline', area: 'sidebar' }]; return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    const r = await runStep({ macro: 'scroll_find', params: { text: 'Pricing', area: 'page' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(r.line).toBe('Pricing plans is on screen now.');
    const s = await runStep({ macro: 'scroll_find', params: { text: 'sales pipeline', area: 'sidebar' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(s.record.params.text).toBe('sales-pipeline');
  });
  it('Return in a search box says what it found; "you didn\'t type anything" says what the field showed first', async () => {
    const d = at({ elements: [{ n: 1, role: 'searchfield', name: 'Search', value: 'budget', focused: true }] });
    d.act.mockImplementation(async (actions) => { if (actions.some((a) => a.kind === 'key.press' && a.args.combo === 'return')) d.s.elements = [...d.s.elements, ...[1, 2].map((n) => ({ n: n + 1, role: 'result', name: `budget ${n}`, area: 'results' }))]; return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    expect((await runStep({ macro: 'submit', params: {} }, { ...d, memory: createStepMemory(), os: 'mac' })).line).toBe('Searched budget: 2 results.');
    const memory = createStepMemory();
    memory.set({ last_macro: { macro: 'type_text', params: { text: 'Minura' }, place: { app: 'Slack' } } });
    const e = at({ elements: [{ n: 1, role: 'searchfield', name: 'Search', value: '', focused: true }] });
    expect((await runStep({ macro: 'recheck', params: {} }, { ...e, memory, os: 'mac' })).line).toMatch(/^Search was empty\. /);
  });
  it('a widget control said with where it is: the words on it, and the kind said', () => {
    expect(widgetLabel("wednesday's bar")).toEqual({ label: 'Wed', kind: 'bar' });
    expect(widgetLabel('trials in the legend')).toEqual({ label: 'Trials', kind: 'legend' });
    expect(widgetLabel('example dot net in the widget list')).toEqual({ label: 'Example.net', kind: 'row' });
    expect(widgetLabel('Open in Cowork')).toEqual({ label: 'Open in Cowork', kind: '' });
  });
  it('"in the widget" keeps the widget as the place; a yes to a name is the accepted match', async () => {
    const memory = createStepMemory();
    const r = await runStep({ macro: 'scope', params: {}, place: { app: 'Cowork', window: 'widget: Daily signups' } }, { ...at({}), memory, os: 'mac' });
    expect(r.line).toBe('Okay, in the Daily signups widget.');
    expect(r.asks).toBeFalsy();
    expect(memory.get().last_place).toEqual({ app: 'Cowork', window: 'widget: Daily signups' });
    expect(resolvePick({ macro: 'yes', params: {}, rerun: { macro: 'open_place', params: { name: 'Dana Example' } } }, createStepMemory())).toMatchObject({ params: { via: 'accepted_match' } });
  });
  it('a drag with no item named moves the selection; with nothing selected it asks', async () => {
    const d = at({ app: 'Finder', elements: [{ n: 1, role: 'row', name: 'notes.txt', selected: true }, { n: 2, role: 'row', name: 'Desktop', area: 'sidebar' }] });
    const r = await runStep({ macro: 'drag', params: { to: 'Desktop' } }, { ...d, memory: createStepMemory(), os: 'mac' });
    expect(r.record.params.what).toBe('notes.txt');
    const none = at({ app: 'Finder', elements: [{ n: 2, role: 'row', name: 'Desktop', area: 'sidebar' }] });
    expect(await runStep({ macro: 'drag', params: { to: 'Desktop' } }, { ...none, memory: createStepMemory(), os: 'mac' })).toMatchObject({ ok: false, line: "I don't know what to drag; nothing is selected. Say which one." });
  });
  it('a divider moved a way by an amount: the divider by number, the way and the amount for main; none on screen is said', async () => {
    const two = at({ app: 'Notes Example', window: 'Notes Example', table_id: 't1', elements: [{ n: 4, role: 'splitter', name: '', x: 220, y: 400 }, { n: 9, role: 'splitter', name: '', x: 700, y: 400 }, { n: 5, role: 'row', name: 'Groceries', x: 100, y: 120 }] });
    const r = await runStep({ macro: 'drag', params: { what: 'sidebar divider', to: 'right', amount: 'bit' } }, { ...two, memory: createStepMemory(), os: 'mac' });
    const sent = two.act.mock.calls.flat(2).find((a) => a.kind === 'pointer.drag');
    expect(sent).toMatchObject({ target: { element_id: 4, table_id: 't1' }, args: { direction: 'right', amount: 'bit' } });
    expect(r.record).toMatchObject({ macro: 'drag', params: { what: 'sidebar divider', to: 'right', amount: 'bit' } });
    const bare = at({ app: 'Notes Example', elements: [{ n: 5, role: 'row', name: 'Groceries' }] });
    expect(await runStep({ macro: 'drag', params: { what: 'sidebar divider', to: 'right', amount: 'some' } }, { ...bare, memory: createStepMemory(), os: 'mac' })).toMatchObject({ ok: false, line: "I don't see the sidebar divider on screen." });
    expect(bare.act).not.toHaveBeenCalled();
    // No amount: a drag to a place, as before (the place is a label).
    const old = at({ app: 'Finder', elements: [{ n: 1, role: 'row', name: 'notes.txt' }, { n: 2, role: 'row', name: 'Desktop' }] });
    await runStep({ macro: 'drag', params: { what: 'notes.txt', to: 'Desktop' } }, { ...old, memory: createStepMemory(), os: 'mac' });
    expect(old.act.mock.calls.flat(2).find((a) => a.kind === 'pointer.drag')).toMatchObject({ args: { to: { label: 'Desktop' } } });
  });
  it('a search scoped to direct messages opens them first, seen by their heading, then searches there; else says so', async () => {
    const memory = createStepMemory();
    const s = { app: 'Slack', window: 'Example Co - Slack', windows: [], table_id: 't1', elements: [{ n: 3, role: 'row', name: 'Direct messages', area: 'sidebar' }, { n: 4, role: 'heading', name: '#general' }, { n: 6, role: 'searchfield', name: 'Search Example Co' }] };
    const dm = { see: vi.fn(async () => JSON.parse(JSON.stringify(s))), act: vi.fn(async (actions) => {
      if (actions.some((a) => a.kind === 'element.press' && a.target?.element_id === 3)) s.elements = [{ n: 3, role: 'row', name: 'Direct messages', area: 'sidebar' }, { n: 7, role: 'heading', name: 'Direct messages' }, { n: 8, role: 'searchfield', name: 'Search direct messages' }];
      if (actions.some((a) => a.kind === 'key.type')) s.elements = [...s.elements, { n: 9, role: 'row', name: 'M dana-example' }];
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    }) };
    const r = await runStep({ macro: 'search', params: { text: 'M', scope: 'direct_messages' }, place: { app: 'Slack' } }, { ...dm, memory, os: 'mac' });
    const sent = dm.act.mock.calls.map((c) => c[0]);
    expect(sent[0][0]).toMatchObject({ kind: 'element.press', target: { element_id: 3 } });
    // The search box pressed is the DMs' own, after they showed.
    expect(sent.slice(1).flat()[0]).toMatchObject({ kind: 'element.press', target: { element_id: 8 } });
    expect(r).toMatchObject({ ok: true, record: { params: { text: 'M', scope: 'direct_messages' } } });
    // The view never showed: nothing searched.
    const stuck = at({ app: 'Slack', elements: [{ n: 3, role: 'row', name: 'Direct messages' }, { n: 6, role: 'searchfield', name: 'Search' }] });
    expect(await runStep({ macro: 'search', params: { text: 'M', scope: 'direct_messages' }, place: { app: 'Slack' } }, { ...stuck, memory: createStepMemory(), os: 'mac' })).toMatchObject({ ok: false, line: "I pressed Direct messages, but I can't see the direct messages open, so I didn't search." });
    expect(stuck.act.mock.calls.flat(2).some((a) => a.kind === 'key.type')).toBe(false);
    // No DMs on screen: said; no scope: the app's own search, as before.
    const none = at({ app: 'Slack', elements: [{ n: 6, role: 'searchfield', name: 'Search' }] });
    expect(await runStep({ macro: 'search', params: { text: 'M', scope: 'direct_messages' }, place: { app: 'Slack' } }, { ...none, memory: createStepMemory(), os: 'mac' })).toMatchObject({ ok: false, line: "I don't see the direct messages in Slack, so I didn't search." });
    expect(none.act).not.toHaveBeenCalled();
    const plain = at({ app: 'Slack', elements: [{ n: 3, role: 'row', name: 'Direct messages' }, { n: 6, role: 'searchfield', name: 'Search' }] });
    await runStep({ macro: 'search', params: { text: 'M' }, place: { app: 'Slack' } }, { ...plain, memory: createStepMemory(), os: 'mac' });
    expect(plain.act.mock.calls.flat(2)[0]).toMatchObject({ kind: 'key.press', args: { combo: 'cmd+g' } });
    expect(plain.act.mock.calls.flat(2).some((a) => a.target?.element_id === 3)).toBe(false);
  });
});

describe('a click said with where the thing is ("eng oncall in the sidebar")', () => {
  it('the place is no part of the name', () => {
    expect(withoutWhere('eng oncall in the sidebar')).toBe('eng oncall');
    expect(withoutWhere('Settings at the top of the list')).toBe('Settings');
    expect(withoutWhere('Archive on the toolbar')).toBe('Archive');
    expect(withoutWhere('Line in the sand')).toBe('Line in the sand');
  });
  it('the row by its name alone is clicked; a name not on screen is still not guessed at', async () => {
    const s = { app: 'Slack', window: 'Slack – acme-example', elements: [{ n: 4, role: 'row', name: 'eng-oncall' }, { n: 5, role: 'row', name: 'random' }, { n: 6, role: 'row', name: '#weekly-standup' }] };
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    await runStep({ macro: 'click', params: { label: 'eng oncall in the sidebar' } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac' });
    expect(act.mock.calls[0][0][0].target).toMatchObject({ label: 'eng-oncall' });
    await runStep({ macro: 'click', params: { label: 'weekly standup in the sidebar' } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac' });
    expect(act.mock.calls.at(-1)[0][0].target).toMatchObject({ label: '#weekly-standup' });
    const r = await runStep({ macro: 'click', params: { label: 'design crit in the sidebar' } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac' });
    expect(r).toMatchObject({ ok: false, checked: 'not_found' });
  });
});

describe('a press that brings up the app\'s own question about sending (Save, then "Send invitation emails?")', () => {
  it('asks it out loud; the yes presses its Send', async () => {
    let now = { app: 'Chrome', window: 'Calendar', elements: [{ n: 1, role: 'button', name: 'Save' }] };
    const act = vi.fn(async (actions) => {
      if (actions[0].target?.label === 'Save' || actions[0].target?.element_id === 1) now = { ...now, dialog: { text: 'Send invitation emails?', buttons: ["Don't send", 'Send'] } };
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    });
    const memory = createStepMemory();
    const r = await runStep({ macro: 'click', params: { label: 'Save' } }, { see: async () => now, act, memory, os: 'mac' });
    expect(r).toMatchObject({ asks: true, line: 'Send invitation emails? Say yes to send, or no.' });
    expect(act).toHaveBeenCalledTimes(1);
    await runStep({ macro: 'yes', params: {} }, { see: async () => now, act, memory, os: 'mac' });
    expect(JSON.stringify(act.mock.calls.at(-1)[0])).toContain('Send');
  });
});

describe('"send them, yes" while main holds the send question', () => {
  // The app's own question: the invitations dialog over the calendar.
  const s = { app: 'Chrome', window: 'Calendar', elements: [{ n: 2, role: 'button', name: 'Send', label: 'Send', dialog: 'Send invitation emails?' }], dialog: { text: 'Send invitation emails?', buttons: ["Don't send", 'Send'] } };
  const run = async (said, screen = s) => {
    const act = vi.fn(async (actions, opts) => (opts?.confirm || actions.some((a) => a.confirm) ? { results: actions.map((a) => ({ id: a.id, status: 'done' })) } : { results: [], ask: 'Send', label: 'Send' }));
    const memory = createStepMemory();
    const r = await runStep({ macro: 'click', params: { label: 'Send' } }, { see: async () => screen, act, memory, os: 'mac', said, voiceAsk: vi.fn(async () => ({ ok: true })), permit: vi.fn() });
    return { r, act };
  };
  it('never skips the send question for a message written or dictated (mail, chat): it still asks once', async () => {
    const mail = { app: 'Chrome', window: 'Inbox – Example Mail', elements: [{ n: 2, role: 'button', name: 'Send' }, { n: 3, role: 'textarea', name: 'Message Body', value: 'Looks good, ship it' }] };
    const { r, act } = await run('send it, yes', mail);
    expect(r).toMatchObject({ asks: true });
    expect(act).toHaveBeenCalledTimes(1);
    const slack = { app: 'Slack', window: 'Slack – acme-example', elements: [{ n: 2, role: 'button', name: 'Send' }, { n: 3, role: 'textarea', name: 'Message #general', value: 'on my way' }] };
    expect((await run('yes send it', slack)).r).toMatchObject({ asks: true });
  });
  it('the yes said with it is the yes: no second question', async () => {
    const { r, act } = await run('send them, yes');
    expect(r.asks).not.toBe(true);
    expect(act.mock.calls.length).toBeGreaterThan(1);
  });
  it('without a yes, or with "yes?", it asks', async () => {
    expect((await run('send them')).r).toMatchObject({ asks: true });
    expect((await run('send them, yes?')).r).toMatchObject({ asks: true });
  });
});

describe('screenFromGiven keeps the dialog each element sits in', () => {
  it('so the new question over an open editor is found', () => {
    const scr = screenFromGiven({ given: { stage: { app: 'Chrome', elements: [{ n: 1, role: 'button', label: 'Save', dialog: 'Event editor' }, { n: 2, role: 'button', label: 'Send', dialog: 'Send invitation emails?' }] } } });
    expect(scr.elements.map((e) => e.dialog)).toEqual(['Event editor', 'Send invitation emails?']);
  });
});

describe('the send question over a dialog already open (the event editor)', () => {
  it('is still asked out loud', async () => {
    const editor = [{ n: 1, role: 'button', name: 'Save', label: 'Save', dialog: 'Edit event' }, { n: 4, role: 'textfield', name: 'Add title', value: 'Planning', dialog: 'Edit event' }];
    let now = { app: 'Chrome', window: 'Calendar', elements: editor, dialog: { text: 'Edit event', buttons: ['Save'] } };
    const act = vi.fn(async (actions) => {
      now = { ...now, elements: [...editor, { n: 2, role: 'button', name: 'Send', label: 'Send', dialog: 'Send invitation emails?' }, { n: 3, role: 'button', name: "Don't send", label: "Don't send", dialog: 'Send invitation emails?' }] };
      return { results: actions.map((a) => ({ id: a.id, status: 'done' })) };
    });
    const r = await runStep({ macro: 'click', params: { label: 'Save' } }, { see: async () => now, act, memory: createStepMemory(), os: 'mac' });
    expect(r).toMatchObject({ asks: true, line: 'Send invitation emails for "Planning"? Say yes to send, or no.' });
  });
});

describe('"yeah her" after a type that brought up one suggestion (server pick_option {option, menu})', () => {
  it('presses the suggestion under the field the menu names, never the account button', () => {
    const screen = { app: 'Chrome', elements: [{ n: 1, role: 'textfield', name: 'Add guests', value: 'minura', focused: true }, { n: 2, role: 'statictext', name: 'Minura Testperson <minura@example.com>' }, { n: 3, role: 'button', name: 'You' }] };
    const steps = STEP_MACROS.pick_option.steps({ option: 'Minura Testperson', menu: 'guests' }, { os: 'mac', screen });
    expect(JSON.stringify(steps)).toContain('Minura Testperson <minura@example.com>');
    expect(JSON.stringify(steps)).not.toContain('"You"');
  });
});

describe('"change it to 4500" on a spreadsheet\'s selected cell', () => {
  it('is what a cell said by its reference takes, and says the cell from the formula bar', async () => {
    let bar = '4300';
    const see = async () => ({ app: 'Chrome', window: 'Budget 2026 – Google Sheets', elements: [{ n: 1, role: 'textfield', name: 'Name box', value: 'B3' }, { n: 2, role: 'textfield', name: 'Formula bar', value: bar }] });
    const act = vi.fn(async (actions) => { if (actions.some((a) => a.kind === 'key.type' && a.args.text === '4500')) bar = '4500'; return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    const r = await runStep({ macro: 'replace_text', params: { text: '4500' } }, { see, act, memory: createStepMemory(), os: 'mac' });
    expect(r).toMatchObject({ macro: 'type_text', params: { text: '4500', field: 'cell B3', submit: true }, line: 'B3 says "4500".' });
    // Select all only ever goes to the Name box it focused first, never over the cells.
    const sent = act.mock.calls.flatMap((c) => c[0]);
    expect(sent.findIndex((a) => a.args?.combo === 'cmd+a')).toBe(sent.findIndex((a) => a.kind === 'element.focus') + 1);
  });
});

describe('a new tab is said only from the tabs', () => {
  const tab = (n, name) => ({ n, role: 'tab', name });
  const run = async (afterTabs) => {
    const before = { app: 'Chrome', window: 'acme pricing - Google Search', elements: [tab(1, 'acme pricing - Google Search'), { n: 34, role: 'link', name: 'Acme Docs – Getting started' }] };
    let n = 0;
    const see = async () => (n++ ? { ...before, elements: [...afterTabs, before.elements[1]] } : before);
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    return runStep({ macro: 'click', params: { label: 'Acme Docs – Getting started', new_tab: true } }, { see, act, memory: createStepMemory(), os: 'mac' });
  };
  it('one more tab: opened in a new tab', async () => {
    expect((await run([tab(1, 'acme pricing - Google Search'), tab(2, 'Acme Docs – Getting started')])).line).toBe('Opened Acme Docs – Getting started in a new tab.');
  });
  it('a new tab that shows something else (an error page): said as it is, never as opened', async () => {
    const r = await run([tab(1, 'acme pricing - Google Search'), tab(2, 'www.google.com - Network error')]);
    expect(r).toMatchObject({ ok: false, line: 'A new tab opened, but it shows "www.google.com - Network error", not Acme Docs – Getting started.' });
  });
  it('no new tab: says so, never "Pressed"', async () => {
    const r = await run([tab(1, 'acme pricing - Google Search')]);
    expect(r).toMatchObject({ ok: false, line: 'I clicked Acme Docs – Getting started to open it in a new tab, but no new tab opened.' });
  });
});

describe('"open it in a new tab" (E14-03)', () => {
  it('opens the thing discussed in a new tab, never presses the New Tab button', async () => {
    const memory = createStepMemory();
    memory.set({ last_object: { kind: 'link', name: 'Docs' } });
    const s = { app: 'Chrome', window: 'Acme Docs – Getting started', elements: [{ n: 11, role: 'button', name: 'New Tab' }, { n: 20, role: 'link', name: 'Docs' }] };
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    const resolved = resolvePick({ macro: 'click', params: { new_tab: true } }, memory);
    await runStep(resolved, { see: async () => s, act, memory, os: 'mac', said: 'open it in a new tab', heard: 'open it in a new tab' });
    expect(act.mock.calls[0][0][0]).toMatchObject({ kind: 'pointer.click', args: { button: 'middle' } });
    expect(JSON.stringify(act.mock.calls[0][0][0].target)).not.toContain('New Tab');
  });
});

describe('a click on a name that is only text inside one row (APP-GMAIL-02)', () => {
  it('presses the row', async () => {
    const s = { app: 'Chrome', window: 'Inbox – Example Mail', elements: [
      { n: 1, role: 'row', name: 'Kenzie Example, Lunch on Friday?' }, { n: 2, role: 'row', name: 'Minura Testperson, Launch checklist' },
      { n: 3, role: 'statictext', name: 'Kenzie Example' },
    ] };
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done', verified: true })) }));
    const memory = createStepMemory();
    const r = await runStep({ macro: 'click', params: { label: 'Kenzie Example' } }, { see: async () => s, act, memory, os: 'mac' });
    expect(act.mock.calls[0][0][0].target).toMatchObject({ element_id: 1 });
    // "Delete this" next names the mail by its subject.
    expect(memory.get().last_object.name).toBe('Lunch on Friday?');
    // Said by its subject: the line still says the whole row, and the subject is what "delete this" names.
    const s2 = { ...s, elements: [...s.elements.slice(0, 2), { n: 4, role: 'statictext', name: 'Lunch on Friday?' }] };
    const memory2 = createStepMemory();
    const r2 = await runStep({ macro: 'click', params: { label: 'Lunch on Friday?' } }, { see: async () => s2, act, memory: memory2, os: 'mac' });
    expect(r2.line).toContain('Kenzie Example, Lunch on Friday?');
    expect(memory2.get().last_object.name).toBe('Lunch on Friday?');
    // The name said stays the one said and checked; the line says the row that opened.
    expect(r.params.label).toBe('Kenzie Example');
    expect(r.line).toContain('Kenzie Example, Lunch on Friday?');
  });
  it('"the pricing one" never asks about the address printed under the result', async () => {
    const s = { app: 'Chrome', window: 'acme pricing - Google Search', elements: [
      { n: 2, role: 'statictext', name: 'https://www.example.com/pricing' }, { n: 3, role: 'link', name: 'Pricing – Acme Example' },
    ] };
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done', verified: true })) }));
    const r = await runStep({ macro: 'click', params: { label: 'the pricing one' } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac', said: 'click on the pricing one' });
    expect(r.asks).not.toBe(true);
  });
});

describe('a control the screen read lists several times over (a grid\'s header cell)', () => {
  it('is pressed by its number; two controls of that name in different places are not guessed between', async () => {
    const s = { app: 'Chrome', window: 'Budget – Sheets', elements: [
      { n: 11, role: 'cell', name: 'Column C', x: 300, y: 80 }, { n: 12, role: 'cell', name: 'Column C', x: 301, y: 80 }, { n: 13, role: 'cell', name: 'Column C', x: 302, y: 81 },
      { n: 20, role: 'button', name: 'Reply', x: 10, y: 100 }, { n: 21, role: 'button', name: 'Reply', x: 10, y: 400 },
    ] };
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done', verified: true })) }));
    await runStep({ macro: 'click', params: { label: 'Column C' } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac' });
    expect(act.mock.calls[0][0][0].target).toMatchObject({ element_id: 11 });
    await runStep({ macro: 'click', params: { label: 'Reply' } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac' });
    expect(act.mock.calls.at(-1)[0][0].target.element_id).toBeUndefined();
  });
});

describe('"open that last one in a new tab" on a search page', () => {
  it('is the last result, by its place', async () => {
    const s = { app: 'Chrome', window: 'acme pricing - Google Search', elements: [
      { n: 1, role: 'link', name: 'Images' },
      { n: 2, role: 'statictext', name: 'https://pricing.example.com' }, { n: 3, role: 'link', name: 'Pricing – Acme Example' },
      { n: 4, role: 'statictext', name: 'https://docs.example.com' }, { n: 5, role: 'link', name: 'Acme Docs – Getting started' },
      { n: 6, role: 'link', name: 'Next' },
    ] };
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    await runStep({ macro: 'click', params: { label: 'that last one', new_tab: true } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac' });
    expect(act.mock.calls[0][0][0]).toMatchObject({ target: { element_id: 5 } });
  });
});

describe('a confirm says what it acts on', () => {
  const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
  it('"send it" in a mail draft names who it goes to, from the To field', async () => {
    const s = { app: 'Chrome', window: 'Inbox – Example Mail', elements: [{ n: 1, role: 'textfield', name: 'To', value: 'minura@example.com' }, { n: 2, role: 'textarea', name: 'Message Body', value: 'Looks good' }, { n: 3, role: 'button', name: 'Send' }] };
    const r = await runStep({ macro: 'confirm', params: { action: 'send' } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac' });
    expect(r.line).toBe('Send "Looks good" to minura@example.com? Say yes to go ahead.');
  });
  it('"share it with minura" names the share and the person by the name the screen has', async () => {
    const s = { app: 'Chrome', window: 'Q3 plan – Docs', elements: [{ n: 1, role: 'button', name: 'Share' }, { n: 2, role: 'statictext', name: 'Minura Testperson <minura@example.com>' }] };
    const r = await runStep({ macro: 'confirm', params: { action: 'share', to: 'minura' } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac' });
    expect(r.line).toBe('Share it with Minura Testperson? Say yes to go ahead.');
  });
  it('"delete this slide" names the slide by its title box', async () => {
    const s = { app: 'Chrome', window: 'Deck – Slides', elements: [{ n: 1, role: 'textfield', name: 'Title box', value: 'Risks' }, { n: 2, role: 'button', name: 'Delete slide' }] };
    const r = await runStep({ macro: 'confirm', params: { action: 'delete', target: 'slide' } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac' });
    expect(r.line).toBe('Delete "Risks"? Say yes to go ahead.');
  });
  it('"delete this" after opening a mail names the mail opened', async () => {
    const memory = createStepMemory();
    memory.set({ last_macro: { macro: 'click', params: { label: 'Billing Example, Invoice INV-0042' } }, last_object: { kind: 'click', name: 'Billing Example, Invoice INV-0042' } });
    const s = { app: 'Chrome', window: 'Inbox – Example Mail', elements: [{ n: 1, role: 'button', name: 'Delete' }] };
    const r = await runStep({ macro: 'confirm', params: { action: 'delete' } }, { see: async () => s, act, memory, os: 'mac' });
    expect(r.line).toBe('Delete "Billing Example, Invoice INV-0042"? Say yes to go ahead.');
  });
});

describe('"the first suggestion" under a To field (APP-GMAIL-04)', () => {
  it('presses the suggestion a page shows as text with its address, and claims it only from the field after', async () => {
    const s = { app: 'Chrome', window: 'Inbox – Example Mail', elements: [
      { n: 1, role: 'textfield', name: 'To', value: 'minura', focused: true },
      { n: 2, role: 'statictext', name: 'Minura Testperson <minura@example.com>' },
    ] };
    let now = s;
    const act = vi.fn(async (actions) => { now = { ...s, elements: [{ n: 1, role: 'textfield', name: 'To', value: 'minura' }] }; return { results: actions.map((a) => ({ id: a.id, status: 'done' })) }; });
    const r = await runStep({ macro: 'pick_option', params: { option: 'Minura Testperson', menu: 'To' } }, { see: async () => now, act, memory: createStepMemory(), os: 'mac', wait: async () => {} });
    expect(act.mock.calls[0][0][0].target).toMatchObject({ label: 'Minura Testperson <minura@example.com>' });
    // The field never took it: no "Chose".
    expect(r).toMatchObject({ ok: false, line: 'To still shows minura.' });
  });
  it('a name typed into a field with no suggestions says what the field says, never "Chose"', () => {
    const before = { app: 'Chrome', window: 'w', elements: [{ n: 1, role: 'textfield', name: 'To', value: '' }] };
    const after = { app: 'Chrome', window: 'w', elements: [{ n: 1, role: 'textfield', name: 'To', value: 'Minura Testperson' }] };
    const r = check('pick_option', { option: 'Minura Testperson', menu: 'To' }, { results: [{ status: 'done' }] }, before, after, {});
    expect(r.line).toBe('To says "Minura Testperson".');
  });
});

describe('a press that only retitles its own window (a mail row opened)', () => {
  it('says what was pressed opened, not the new title', () => {
    const before = { app: 'Chrome', window: 'Inbox (3) – Example Mail', elements: [{ n: 1, role: 'row', name: 'Kenzie Example, Lunch on Friday?' }] };
    const after = { app: 'Chrome', window: 'Inbox (2) – Example Mail', elements: [{ n: 1, role: 'row', name: 'Kenzie Example, Lunch on Friday?' }] };
    const r = check('click', { label: 'Kenzie Example, Lunch on Friday?' }, { results: [{ status: 'done' }] }, before, after, {});
    expect(r.line).toBe('Opened Kenzie Example, Lunch on Friday?.');
  });
});

describe('a first name said that is a whole word of one shown name', () => {
  it('is that name, never a question about names that only sound like it', () => {
    const shown = ['Donna Placeholder', 'Dana Example', 'Dan Exemplar', 'Minura Testperson'];
    expect(matchName('Dana', shown)).toEqual({ name: 'Dana Example', fit: 0.95, others: [] });
  });
  it('still asks when the word is in two names', () => {
    expect(matchName('Dana', ['Dana Example', 'Dana Sample']).others).toEqual(['Dana Sample']);
  });
});

describe('"click the pricing one" on a search for pricing', () => {
  it('is the result, never the tab already showing the search', async () => {
    const s = { app: 'Chrome', window: 'acme pricing - Google Search', elements: [
      { n: 3, role: 'tab', name: 'acme pricing - Google Search', value: '1' },
      { n: 9, role: 'link', name: 'Pricing – Acme Example' },
    ] };
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    const r = await runStep({ macro: 'click', params: { label: 'the pricing one' } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac', said: 'click on the pricing one' });
    expect(r.asks).not.toBe(true);
    expect(act.mock.calls[0][0][0].target.label || act.mock.calls[0][0][0].target.element_id).toBeTruthy();
    expect(JSON.stringify(act.mock.calls[0][0][0].target)).toMatch(/Pricing – Acme Example|"element_id":9/);
  });
});

describe('minimized widgets in the screen read (the owner\'s 05:29 call)', () => {
  it('main\'s list of widgets folded into the orb comes through, titles and status', () => {
    const minimized = [{ title: 'Northwind revenue', status: 'ready' }];
    expect(screenFromGiven({ given: { stage: { app: 'Notes Lab' }, windows: [], widgets_minimized: minimized } }).widgets_minimized).toEqual(minimized);
    expect(screenFromGiven({ given: { stage: { app: 'Notes Lab' }, windows: [] } }).widgets_minimized).toBeUndefined();
  });
});

describe('scrolling as a person would (the owner: "you scrolled in the right place but too far")', () => {
  const at = (screen) => {
    const s = { app: 'Notes Lab', window: 'Notes Lab', windows: [], elements: [], ...screen };
    return { s, see: vi.fn(async () => JSON.parse(JSON.stringify(s))), act: vi.fn(), wait: async () => {} };
  };
  // A pane of ten lines, each 40 high, of which six show; a scroll moves them by what main scrolled.
  const pane = () => {
    const lines = Array.from({ length: 10 }, (_, i) => ({ n: i + 1, role: 'statictext', name: `Line ${i + 1}`, y: 100 + i * 40 }));
    const d = at({ app: 'Notes Lab', elements: [{ n: 50, role: 'row', name: 'Inbox', y: 100 }, ...lines] });
    let offset = 0;
    d.act.mockImplementation(async (actions) => {
      const a = actions[0];
      const step = Math.round((a.args.amount ?? 1) * 160) * (a.args.direction === 'up' ? -1 : 1);
      const next = Math.max(0, Math.min(160, offset + step));
      const moved = next - offset;
      offset = next;
      d.s.elements = d.s.elements.map((e) => (e.n === 50 ? e : { ...e, y: e.y - moved }));
      return { results: actions.map((x) => ({ id: x.id, status: 'done' })) };
    });
    return d;
  };
  it('says where the pane is now, and asks "More, or back a bit?" only the first time in a run of scrolls', async () => {
    const d = pane();
    const memory = createStepMemory();
    const first = await runStep({ macro: 'scroll', params: { dir: 'down', amount: 'bit' } }, { ...d, memory, os: 'mac' });
    expect(first.line).toBe('Now at "Line 1". More, or back a bit?');
    const again = await runStep(scrollContinuation('a bit more', memory.get().last_macro), { ...d, memory, os: 'mac' });
    expect(again.line).toMatch(/^Now at "Line \d+"\.$/);
    expect(again.line).not.toMatch(/More, or back/);
  });
  it('at the edge, says so', async () => {
    const d = pane();
    const memory = createStepMemory();
    const r = await runStep({ macro: 'scroll', params: { dir: 'up', amount: 'page' } }, { ...d, memory, os: 'mac' });
    expect(r).toMatchObject({ ok: true, line: 'That looks like the top: nothing moved.', checked: 'edge' });
  });
  it('"more" carries on the same way; "too far" goes back half; "go back a little" goes back a bit; anything else is no continuation', () => {
    const last = { macro: 'scroll', params: { dir: 'down', amount: 'page' } };
    expect(scrollContinuation('more', last)).toMatchObject({ macro: 'scroll', params: { dir: 'down', pages: 1 } });
    expect(scrollContinuation('a bit more', last)).toMatchObject({ params: { dir: 'down', pages: 0.42 } });
    expect(scrollContinuation('too far', last)).toMatchObject({ params: { dir: 'up', pages: 0.5 } });
    expect(scrollContinuation('Oops, you went too far', last)).toMatchObject({ params: { dir: 'up', pages: 0.5 } });
    expect(scrollContinuation('go back a little', last)).toMatchObject({ params: { dir: 'up', pages: 0.42 } });
    expect(scrollContinuation('back', last)).toMatchObject({ params: { dir: 'up' } });
    expect(scrollContinuation('open the first email', last)).toBeNull();
    expect(scrollContinuation('more', { macro: 'click', params: {} })).toBeNull();
    expect(scrollContinuation('more', { macro: 'scroll', params: { amount: 'bottom' } })).toBeNull();
  });
});

describe('what a type step types: the payload only (the owner\'s 05:33 call)', () => {
  it('the quoted words; never where they go, nor what comes after', () => {
    expect(typePayload('\u201cship it\u201d into the currently open terminal prompt and submit it.')).toBe('ship it');
    expect(typePayload('"see you at 3" in the message box')).toBe('see you at 3');
    expect(typePayload("'hello there' and press enter")).toBe('hello there');
    expect(typePayload('ship it into the terminal prompt and press enter')).toBe('ship it');
    expect(typePayload('ship it and submit it')).toBe('ship it');
    expect(typePayload('npm test in the terminal')).toBe('npm test');
    // Plain dictation stays as it is, apostrophes and all.
    expect(typePayload("I'm running late, sorry")).toBe("I'm running late, sorry");
    expect(typePayload('meet me in the lobby')).toBe('meet me in the lobby');
  });
  it("the operator's own text (inputs) wins over its goal", () => {
    expect(typePayload('Type the reply into the chat and send it', { candidate: 'On my way' })).toBe('On my way');
  });
  it('keys that went out are never "nothing was typed", and a type is never tried twice', async () => {
    const s = { app: 'Terminal', window: 'demo — agent — 80×24', elements: [{ n: 1, role: 'group', name: '' }] };
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    const r = await runStep({ macro: 'type_text', params: { text: 'ship it' } }, { see: async () => s, act, memory: createStepMemory(), os: 'mac' });
    expect(r).toMatchObject({ ok: true, checked: 'unverified' });
    expect(r.line).toBe('I typed "ship it" in the terminal, but I couldn\'t check it on screen.');
    expect(r.line).not.toMatch(/nothing was typed/);
  });
});

describe('step-macros.7: the first apps', () => {
  it('type_text submit presses Return after the text', async () => {
    const s = { app: 'Terminal', window: 'demo — zsh — 80×24', elements: [{ n: 1, role: 'terminal', name: 'shell', focused: true }] };
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    const memory = createStepMemory();
    const voiceAsk = vi.fn(async () => ({ ok: true }));
    // Return in a terminal is a send (the owner's 05:33 call): the text goes in, and Return waits for a yes.
    const asked = await runStep({ macro: 'type_text', params: { text: 'ls', submit: true } }, { see: async () => s, act, memory, os: 'mac', voiceAsk });
    expect(act.mock.calls[0][0].map((a) => a.kind === 'key.type' ? a.args.text : a.args?.combo)).toEqual(['ls']);
    expect(asked).toMatchObject({ asks: true, line: 'Send "ls" to the terminal?' });
    expect(voiceAsk).toHaveBeenCalledWith('terminal');
    // The yes: Return, once.
    await runStep(memory.get().offer, { see: async () => s, act, memory, os: 'mac', permit: vi.fn() });
    expect(act.mock.calls[1][0].map((a) => a.args?.combo)).toEqual(['return']);
  });
  it('the server\'s confirm send in a terminal (cowork-server 801f11919) is the one question, then the words and one Return', async () => {
    const s = { app: 'Terminal', window: 'demo — zsh — 80×24', elements: [{ n: 1, role: 'terminal', name: 'shell', focused: true }] };
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    const memory = createStepMemory();
    const asked = await runStep({ macro: 'confirm', params: { action: 'send', text: 'git status', app: 'Terminal' } }, { see: async () => s, act, memory, os: 'mac', voiceAsk: vi.fn(async () => ({ ok: true })) });
    expect(asked).toMatchObject({ asks: true, line: 'Send "git status" to the terminal?' });
    expect(act.mock.calls.flatMap((c) => c[0]).filter((a) => a.kind === 'key.press')).toEqual([]);
    await runStep(memory.get().offer, { see: async () => s, act, memory, os: 'mac', permit: vi.fn() });
    const sent = act.mock.calls.flatMap((c) => c[0]);
    expect(sent.filter((a) => a.kind === 'key.type').map((a) => a.args.text)).toEqual(['git status']);
    expect(sent.filter((a) => a.kind === 'key.press').map((a) => a.args.combo)).toEqual(['return']);
  });
  it('the request says when a process runs in the front terminal and when the editor\'s palette is open', () => {
    expect(terminalRunning({ app: 'Terminal', window: 'demo — npm — 80×24' })).toBe(true);
    expect(terminalRunning({ app: 'Terminal', window: 'demo — zsh — 80×24' })).toBe(false);
    expect(terminalRunning({ app: 'Terminal', window: 'demo — -zsh' })).toBe(false);
    expect(terminalRunning({ app: 'Slack', window: 'a — node' })).toBe(false);
    expect(paletteOpen({ app: 'Visual Studio Code', elements: [{ role: 'combobox', name: 'Type the name of a command to run.', focused: true, value: '>' }] })).toBe(true);
    expect(paletteOpen({ app: 'Visual Studio Code', elements: [{ role: 'textarea', name: 'Editor', focused: true, value: 'const a' }] })).toBe(false);
    const m = createStepMemory();
    expect(m.request('stop it', { app: 'Terminal', window: 'demo — node' }).context).toMatchObject({ running: true });
    expect(m.request('format document', { app: 'Code', elements: [{ name: 'Command palette', focused: true, value: '>' }] }).context).toMatchObject({ palette_open: true });
    // A sentence that stopped before its words: the next request carries the field, once.
    const cut = createStepMemory();
    cut.request('in the body write', { app: 'Chrome' });
    expect(cut.request('see you friday at noon', { app: 'Chrome' }).context.memory).toMatchObject({ pending_field: 'body' });
    expect(cut.request('thanks', { app: 'Chrome' }).context.memory.pending_field).toBeUndefined();
    cut.request('can you put in the body', { app: 'Chrome' });
    expect(cut.request('pending legal review', { app: 'Chrome' }).context.memory).toMatchObject({ pending_field: 'body' });
    cut.request('escribe en el cuerpo', { app: 'Chrome' });
    expect(cut.request('revisión legal pendiente', { app: 'Chrome' }).context.memory).toMatchObject({ pending_field: 'cuerpo' });
    // A mail draft with text in it: draft, kept for its window from another tab, and dropped once it's gone.
    const mail = createStepMemory();
    const compose = [{ n: 1, role: 'textfield', name: 'To', value: 'kenzie@example.net' }, { n: 2, role: 'button', name: 'Send' }];
    expect(mail.request('close it', { app: 'Chrome', window: 'Inbox – Mail', elements: compose }).context).toMatchObject({ draft: true });
    expect(mail.request('close the mail tab', { app: 'Chrome', window: 'Search', elements: [{ n: 1, role: 'textfield', name: 'Search', value: '' }] }).context.draft).toBeUndefined();
    expect(mail.request('close the mail tab', { app: 'Chrome', window: 'Inbox – Mail', elements: [] }).context).toMatchObject({ draft: true });
    expect(mail.request('ok', { app: 'Chrome', window: 'Inbox – Mail', elements: [{ n: 1, role: 'button', name: 'Compose' }] }).context.draft).toBeUndefined();
    expect(createStepMemory().request('hi', { app: 'Chrome', window: 'Inbox – Mail', elements: [{ n: 1, role: 'textfield', name: 'To', value: '' }, { n: 2, role: 'button', name: 'Send' }] }).context.draft).toBeUndefined();
    expect(m.request('hi', { app: 'Slack' }).context).not.toHaveProperty('running');
  });
});

// The owner's 04:35 call (2026-12-23, made-up names): the primitives under every symptom.
describe('the step\'s app is the one in front (04:35: "open the first email" in Chrome raised Slack)', () => {
  it('stepApp: named in these words, else the kind the request needs, else the front app; a remembered app only with nothing else in front', () => {
    expect(stepApp({ front: 'Google Chrome', named: 'Slack', macro: 'click', heard: 'Yes. Can you open the first email about Northwind' })).toEqual({ app: 'Google Chrome', why: 'front' });
    expect(stepApp({ front: 'Google Chrome', named: 'Slack', macro: 'click', heard: 'in Slack, click acme-stats' })).toEqual({ app: 'Slack', why: 'named' });
    expect(stepApp({ front: 'Google Chrome', named: '', macro: 'click', heard: 'open the first email', remembered: 'Slack' })).toEqual({ app: 'Google Chrome', why: 'front' });
    expect(stepApp({ front: '', named: '', macro: 'click', heard: 'click it', remembered: 'Slack' })).toEqual({ app: 'Slack', why: 'remembered' });
    expect(stepApp({ front: 'Slack', named: '', macro: 'browse', heard: 'go to mail.example.com', kind: 'Google Chrome' })).toEqual({ app: 'Google Chrome', why: 'kind' });
    expect(stepApp({ front: 'Google Chrome', named: 'Google Chrome', macro: 'app_open' })).toEqual({ app: 'Google Chrome', why: 'named' });
    expect(namesApp('can you go to chrome', 'Google Chrome')).toBe(true);
    expect(namesApp('open google docs', 'Google Chrome')).toBe(false);
    expect(namesApp('the first email about it', 'Slack')).toBe(false);
  });

  it('a click with Chrome in front and Slack remembered from the step before acts in Chrome, and logs step_app', async () => {
    const memory = createStepMemory();
    memory.place({ app: 'Slack' });
    const rows = [{ n: 1, role: 'row', name: 'Notice of upcoming debit', x: 500, y: 300 }];
    let shown = { app: 'Google Chrome', window: 'Inbox - Mail', elements: rows, windows: [{ app: 'Google Chrome', title: 'Inbox - Mail' }, { app: 'Slack', title: 'acme-stats - Example Co - Slack' }] };
    const act = vi.fn(async (actions) => { if (actions.some((a) => a.kind === 'element.press')) shown = { ...shown, window: 'Notice of upcoming debit - Mail' }; return { results: actions.map((a) => ({ id: a.id, status: 'done', verified: true })) }; });
    const log = vi.fn();
    const res = await runStep({ macro: 'click', params: { label: 'Notice of upcoming debit' } }, { memory, see: async () => shown, act, os: 'mac', said: 'Open the first email about Northwind', heard: 'Yes. Can you open the first email about Northwind', log });
    expect(act.mock.calls.flat(2).some((a) => a.kind === 'app.front')).toBe(false);
    expect(res).toMatchObject({ ok: true });
    expect(log).toHaveBeenCalledWith({ intent: 'step_app', front: 'Google Chrome', chosen: 'Google Chrome', why: 'front' });
  });

  it('an open of a place the operator added to the request ("go to the channel") with Chrome in front stays in Chrome', async () => {
    const memory = createStepMemory();
    const shown = { app: 'Google Chrome', window: 'Inbox - Mail', elements: [], windows: [{ app: 'Google Chrome', title: 'Inbox - Mail' }, { app: 'Slack', title: 'acme-stats - Example Co - Slack' }] };
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done' })) }));
    await runStep({ macro: 'open_place', params: { name: 'acme-stats' }, place: { app: 'Slack' } }, { memory, see: async () => shown, act, os: 'mac', said: 'Go to the acme-stats channel', heard: 'Now go to mail .example dot com' });
    expect(act.mock.calls.flat(2).filter((a) => a.kind === 'app.front')).toEqual([]);
  });
});

describe('a click is said as pressed only once the screen changed (04:35: "Pressed acme-stats", "No, you didn\'t")', () => {
  const before = { app: 'Slack', window: 'northwind-alerts - Example Co - Slack', elements: [{ n: 1, role: 'row', name: 'acme-stats' }, { n: 2, role: 'statictext', name: '10:41' }] };
  it('nothing changed but a clock in the list: not pressed', () => {
    const after = { ...before, elements: [before.elements[0], { n: 2, role: 'statictext', name: '10:42' }] };
    expect(check('click', { label: 'acme-stats' }, { results: [{ status: 'done' }] }, before, after, {})).toMatchObject({ ok: false, line: 'I pressed acme-stats, but nothing on screen changed in northwind-alerts - Example Co - Slack.' });
  });
  it("main's verified press, or a change in the window, is pressed; main's no-change is said as such", () => {
    expect(check('click', { label: 'acme-stats' }, { results: [{ status: 'done', verified: true }] }, before, before, {})).toMatchObject({ ok: true, line: 'Pressed acme-stats.' });
    expect(check('click', { label: 'acme-stats' }, { results: [{ status: 'done' }] }, before, { ...before, window: 'acme-stats - Example Co - Slack' }, {})).toMatchObject({ ok: true });
    expect(check('click', { label: 'acme-stats' }, { results: [{ status: 'failed', code: 'unchanged', error: 'Nothing on screen changed after pressing acme-stats.' }] }, before, before, {})).toMatchObject({ ok: false, line: 'I pressed acme-stats, but nothing on screen changed.' });
  });
  it('the control the request names wins over a picked label it never said ("Manage my sidebar")', () => {
    const els = [{ n: 1, role: 'button', name: 'Manage my sidebar' }, { n: 2, role: 'row', name: 'acmehub_daily_stats' }, { n: 3, role: 'row', name: 'stats' }];
    expect(namedTarget('Manage my sidebar', 'Click the sidebar channel labeled acmehub_daily_stats to open Acme Hub daily stats', els)).toBe('acmehub_daily_stats');
    expect(namedTarget('acmehub_daily_stats', 'click acmehub daily stats', els)).toBe('acmehub_daily_stats');
    // Words that name no control: the pick stands.
    expect(namedTarget('Send', 'send it', els)).toBe('Send');
  });
  it('the click step presses the named control, not the picked one', async () => {
    const els = [{ n: 1, role: 'button', name: 'Manage my sidebar' }, { n: 2, role: 'row', name: 'acmehub_daily_stats' }];
    const act = vi.fn(async (actions) => ({ results: actions.map((a) => ({ id: a.id, status: 'done', verified: true })) }));
    await runStep({ macro: 'click', params: { label: 'Manage my sidebar' } }, { memory: createStepMemory(), see: async () => ({ app: 'Slack', window: 'x', elements: els, windows: [] }), act, os: 'mac', said: 'Click the sidebar channel labeled acmehub_daily_stats' });
    expect(act.mock.calls.flat(2).find((a) => a.kind === 'element.press')).toMatchObject({ target: { label: 'acmehub_daily_stats', element_id: 2 } });
  });
});
