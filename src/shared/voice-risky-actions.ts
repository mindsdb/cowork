// Which computer steps ask the person first (ENG-5770): a click on a control
// whose own label deletes, buys or pays, or sends, posts or calls. Each kind
// is one category with its label words, in this one table, which the
// Settings › Agent › Computer control "Ask before" switches and the guard
// (main's computer-nav.ts, the renderer's computerNav.js) both read. By
// default deleting and sending (posting, replying, calling) ask: what goes
// to another person is shown first and asked about once (the owner: "just
// show what you are about to send and ask for confirmation, should be the
// default behavior"). Buying and paying ask when switched on. A dry run (COWORK_COMPUTER_DRY_RUN=1) stops before a click of
// any category, whatever the switches say.

// Roles whose click acts: a button, a link, a menu item, as AX names them,
// as the helper names them (lowercased, no "AX") and as the browser beside
// the chat names its page's. A tab, a checkbox, a row or a field only
// selects or changes a value: Zoom's "Phone, 4 of 6" tab and a "Send me a
// copy" checkbox are not a call or a send.
const ACTING_ROLES = new Set(['button', 'link', 'menuitem', 'menubutton', 'menubaritem']);

export type AskCategory = 'delete' | 'buy' | 'send';
export type AskBefore = Record<AskCategory, boolean>;

/**
 * The categories, each with the label words that are it and whether it asks
 * by default. `first`: the verb a label starts with ("Delete Note", "Buy
 * now", after an optional "Yes,"); `anywhere`: words that are it wherever
 * they sit ("Video call", "Pay now"). "Order" and "Call" as nouns ("Order
 * history", "Call history") are not.
 */
export const ASK_CATEGORIES: { id: AskCategory; first: string; anywhere?: RegExp; ask: boolean }[] = [
  {
    id: 'delete',
    first: '(?:permanently\\s+)?(?:delete|remove|erase)|trash|discard|move\\s+to\\s+(?:the\\s+)?(?:trash|bin)|empty\\s+(?:the\\s+)?(?:trash|bin)',
    ask: true,
  },
  {
    id: 'buy',
    first: 'buy|purchase|order(?=\\s*$|\\s+now\\b)|place\\s+(?:your\\s+|the\\s+)?order|check\\s*out|pay|subscribe|confirm\\s+(?:the\\s+|your\\s+)?(?:purchase|order|payment)',
    anywhere: /\bpay\s+now\b/i,
    ask: false,
  },
  {
    id: 'send',
    first: 'call(?!\\s+(?:history|log)\\b)|dial|facetime|meet|join|send|submit|reply|forward|post|publish|tweet|share|'
      + 'start\\s+(?:a\\s+|the\\s+)?(?:call|meeting|video)|new\\s+meeting',
    anywhere: /\b(?:audio|video|voice|phone)\s+call\b|\bjoin\s+(?:a\s+|the\s+)?(?:meeting|call)\b/i,
    ask: true,
  },
];

/** What asks before it when the person changed nothing: deleting and sending. */
export const ASK_BEFORE_DEFAULTS: AskBefore = Object.fromEntries(ASK_CATEGORIES.map((c) => [c.id, c.ask])) as AskBefore;

const FIRST = ASK_CATEGORIES.map((c) => ({ id: c.id, re: new RegExp(`^(?:(?:yes|ok),?\\s+)?(?:${c.first})\\b`, 'i'), anywhere: c.anywhere }));

/** Whether clicking a control of this role acts (a button, link or menu item) rather than selects. */
export function isActingRole(role: string): boolean {
  const r = String(role || '').toLowerCase();
  return ACTING_ROLES.has(r.startsWith('ax') ? r.slice(2) : r);
}

/** The category a click on this control is (deleting, buying or paying, sending), or null. */
export function riskCategory(role: string, label: string): AskCategory | null {
  if (!isActingRole(role)) return null;
  const text = String(label ?? '').replace(/\s+/g, ' ').trim();
  return FIRST.find((c) => c.re.test(text))?.id ?? FIRST.find((c) => c.anywhere?.test(text))?.id ?? null;
}

/** Whether a click on this control deletes, buys, pays, sends, posts or calls: what a dry run stops before. */
export function isRiskyControl(role: string, label: string): boolean {
  return riskCategory(role, label) !== null;
}

/** The "Ask before" switches from anything (a saved value, an IPC argument): each a boolean, else its default. */
export function askBeforeOf(value: unknown): AskBefore {
  const given = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return Object.fromEntries(ASK_CATEGORIES.map((c) => [c.id, typeof given[c.id] === 'boolean' ? given[c.id] : c.ask])) as AskBefore;
}

/** The category a click on this control asks the person about, given the switches, or null (it goes ahead). */
export function asksBefore(role: string, label: string, ask: AskBefore = ASK_BEFORE_DEFAULTS): AskCategory | null {
  const category = riskCategory(role, label);
  return category && ask[category] ? category : null;
}
