/*
 * Going to a place by name in an app with a quick switcher (owner retest:
 * "go to the Daily Stats channel" in Slack): the app's own switcher, with no
 * model guess. The key opens it, the name is typed into its field, Return
 * goes there, and the window's title says whether it did. The helper brings
 * the app to the front before each of these (its one rule for every act).
 */

/** The switcher key of the apps that have one, by the app's name as read (lowercase). */
export const SWITCHERS = {
  slack: 'cmd+k',
  discord: 'cmd+k',
  code: 'cmd+p',
  'visual studio code': 'cmd+p',
  cursor: 'cmd+p',
};
// The inputs a place's name comes in, the operator's names for them ({"channel": "Daily Stats"}).
const PLACE_INPUTS = ['channel', 'conversation', 'chat', 'dm', 'room', 'server', 'file', 'place', 'name', 'target', 'destination'];
// "go to", "open", "switch to", "jump to", "take me to", "navigate to".
const GO_TO = /\b(?:go(?:ing)?\s+(?:in)?to|open|switch\s+to|jump\s+to|take\s+me\s+to|navigate\s+to|bring\s+up)\b/i;
// More to do once there: then it goes on step by step.
const AND_THEN = /\b(?:and|then)\b[^.]*\b(?:read|check|send|post|write|reply|type|say|tell|summari[sz]e|find|look|what|who|call|start|join|share|upload|search)\b/i;

const FIELD_ROLE = /^(?:combobox|textfield|searchfield|textarea|text field|search field|AXComboBox|AXTextField|AXSearchField|AXTextArea)$/i;
const itemKey = (it) => `${String(it.role || '').toLowerCase()}|${it.name || ''}|${it.path || ''}`;
const bare = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The switcher's key for `app`, or ''. */
export function switcherKey(app) {
  return SWITCHERS[String(app || '').trim().toLowerCase()] || '';
}

/**
 * The jump an objective asks for in `app`: {key, input, value, only} or
 * null. `only`: going there is the whole objective, so arriving is done.
 */
export function jumpFor({ app, objective }) {
  const key = switcherKey(app);
  const text = String(objective?.text || '');
  const inputs = objective?.inputs || {};
  if (!key || !GO_TO.test(text)) return null;
  const names = Object.keys(inputs).filter((name) => String(inputs[name] || '').trim());
  const input = names.find((name) => PLACE_INPUTS.includes(name.toLowerCase())) || (names.length === 1 ? names[0] : '');
  if (!input) return null;
  return { key, input, value: String(inputs[input]).trim(), only: !AND_THEN.test(text) };
}

/**
 * The switcher's field once it is open: a text field that wasn't there before
 * the key (`before`, the table read then), the focused one first. Never one
 * that was already there (the message box): when the switcher didn't open,
 * there is no field, and nothing is typed.
 */
export function switcherField(items, before = []) {
  const had = new Set((before || []).map(itemKey));
  const fields = (items || []).filter((it) => FIELD_ROLE.test(String(it.role || '')) && it.enabled !== false && !it.secure && !had.has(itemKey(it)));
  return fields.find((it) => it.focused) || fields[0] || null;
}

/**
 * Whether the window is the place now. Its title names it ("mindshub_daily_stats"
 * for "Daily Stats"), or, with the switcher closed (`field` gone), something new
 * since before the jump (`before`) names it: the channel's header or its
 * message box ("Message to mindshub_daily_stats"), never a sidebar row that was
 * there all along.
 */
export function arrived({ title = '', items = [], before = [], field = null, value }) {
  const want = bare(value);
  if (want.length < 2) return false;
  if (bare(title).includes(want)) return true;
  if (field && items.some((it) => itemKey(it) === itemKey(field))) return false;
  const had = new Set(before.map(itemKey));
  return items.some((it) => !had.has(itemKey(it)) && !/^(?:row|cell|AXRow|AXCell)$/i.test(String(it.role || ''))
    && bare(`${it.name || ''} ${it.path || ''}`).includes(want));
}
