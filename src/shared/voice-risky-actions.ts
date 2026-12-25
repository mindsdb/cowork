// Which computer steps ask the person first (ENG-5770): a click on a control
// whose own label deletes, buys or pays, or sends, posts or calls. Each kind
// is one category with its label words, in this one table, which the
// Settings › Agent › Computer control "Ask before" switches and the guard
// (main's computer-nav.ts, the renderer's computerNav.js) both read. By
// default deleting and sending (posting, calling) ask: what goes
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
    first: '(?:permanently\\s+)?(?:delete|remove|erase)|trash|discard|move\\s+to\\s+(?:the\\s+)?(?:trash|bin)|empty\\s+(?:the\\s+)?(?:trash|bin)|eliminar|borrar',
    ask: true,
  },
  {
    id: 'buy',
    first: 'buy|purchase|pagar|comprar|order(?=\\s*$|\\s+now\\b)|place\\s+(?:your\\s+|the\\s+)?order|check\\s*out|pay|subscribe|confirm\\s+(?:the\\s+|your\\s+)?(?:purchase|order|payment)',
    anywhere: /\bpay\s+now\b/i,
    ask: false,
  },
  {
    id: 'send',
    // Forward sends; Reply (and Reply all) sends what its composer holds, so it is a send unless the composer is
    // empty (riskCategory's `draft`; the review of #2127).
    // Commit and Merge publish changes to others (the review of #2127): the button alone or with what it acts on
    // ("Merge pull request", "Squash and merge", "Commit changes"), never "Merge cells" or "Commit history".
    first: 'call(?!\\s+(?:history|log)\\b)|dial|facetime|meet|join|send|submit|reply|forward|post|publish|tweet|share|enviar|'
      + 'start\\s+(?:a\\s+|the\\s+)?(?:call|meeting|video)|new\\s+meeting|'
      + 'commit(?=\\s*$|\\s+(?:changes|all|and\\s+push|to)\\b)|merge(?=\\s*$|\\s+(?:pull\\s+request|request|branch|changes|when\\s+ready)\\b)|'
      + '(?:squash|rebase)\\s+and\\s+merge|confirm\\s+(?:merge|squash)',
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

// A Reply button and nothing else on it: with an empty composer it only opens the reply box.
const REPLY_ONLY = /^[^\p{L}\p{N}]*(?:reply(?:\s+all)?|responder(?:\s+a\s+todos)?)[^\p{L}\p{N}]*$/iu;

// A Forward button and nothing else on it: in a browser that is the page's history, unless a message is in view.
const FORWARD_ONLY = /^[^\p{L}\p{N}]*(?:(?:go\s+)?forward|reenviar|avanzar)[^\p{L}\p{N}]*$/iu;

/** Where a control is, when known: in a browser (`browser`), and whether a message or a share dialog is in view
 *  (`message`). */
export interface RiskPlace { browser?: boolean; message?: boolean }

/** The category a click on this control is (deleting, buying or paying, sending), or null. `draft`, when known: the
 *  text of the composer on screen ('' when it is empty or there is none), so a bare Reply that sends nothing isn't one.
 *  `where`, when known: a bare Forward in a browser with no message or share dialog in view is its history, no send. */
export function riskCategory(role: string, label: string, draft?: string, where?: RiskPlace): AskCategory | null {
  if (!isActingRole(role)) return null;
  const text = String(label ?? '').replace(/\s+/g, ' ').trim();
  if (draft !== undefined && !draft.trim() && REPLY_ONLY.test(text)) return null;
  if (where?.browser && !where.message && FORWARD_ONLY.test(text)) return null;
  return FIRST.find((c) => c.re.test(text))?.id ?? FIRST.find((c) => c.anywhere?.test(text))?.id ?? null;
}

/* A control a second press would undo or repeat (the review of #2127): a toggle (its role, a pressed or selected
   state in its value, or a label like Star, Like, Mute, Mark read, Follow), or a verb with consequences (Approve,
   Merge, Run, Accept, Archive, Confirm, Submit). A press that seemed to change nothing is never pressed again on it. */
const TOGGLE_ROLE = /^(?:ax)?(?:checkbox|switch|toggle(?:button)?|radio(?:button)?|menuitemcheckbox|menuitemradio)$/i;
const TOGGLE_STATE = /^(?:0|1|true|false|on|off|mixed|checked|unchecked|selected|pressed)$/i;
const TOGGLE_LABEL = /^(?:un)?(?:star|like|mute|follow|pin|favou?rite|bookmark|upvote|downvote|watch|subscribe|react)\b|^mark\s+(?:as\s+)?(?:un)?(?:read|done|complete)\b|^(?:turn|switch)\s+(?:on|off)\b/i;
const CONSEQUENTIAL_LABEL = /^(?:(?:yes|ok),?\s+)?(?:approve|merge|squash\s+and\s+merge|rebase\s+and\s+merge|run|re-?run|accept|archive|confirm|submit|commit|deploy|publish)\b/i;

/** Whether a control must be pressed at most once: a toggle, or a verb with consequences (see above). */
export function pressesOnce(role: string, label: string, value?: string | null): boolean {
  const text = String(label ?? '').replace(/\s+/g, ' ').trim();
  return TOGGLE_ROLE.test(String(role || '')) || TOGGLE_STATE.test(String(value ?? '').trim())
    || TOGGLE_LABEL.test(text) || CONSEQUENTIAL_LABEL.test(text);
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
export function asksBefore(role: string, label: string, ask: AskBefore = ASK_BEFORE_DEFAULTS, draft?: string, where?: RiskPlace): AskCategory | null {
  const category = riskCategory(role, label, draft, where);
  return category && ask[category] ? category : null;
}

/* A message that goes to another person by a key, not a button: Return in a
   chat app's message box (Slack, Teams, Discord post on Return; shift+Return
   is a new line), and cmd/ctrl+Return in a mail app's message (Return there is
   a new line). One detection for every path: step mode asks about such a key
   before it runs it, and main's guard stops it like a Send button when
   "Sending, posting or calling" asks. */
export const CHAT_APPS = ['Slack', 'Microsoft Teams', 'Discord'];
export const MAIL_APPS = ['Mail', 'Microsoft Outlook', 'Outlook'];
const sameApp = (list: string[], app: string) => list.some((a) => a.toLowerCase() === String(app || '').trim().toLowerCase());
/** Browsers whose window shows a web mail page by its title. */
const BROWSERS = /^(?:google chrome|chrome|chromium|microsoft edge|edge|safari|firefox|arc|brave browser|opera)$/i;
/** A browser window showing web mail: its title ends in "– Gmail" (or "- Outlook" on Outlook on the web). */
const WEB_MAIL = /[—–-]\s*(?:gmail|outlook)\s*$/i;
/** Whether app (and the front window's title, for web mail in a browser) is a mail app. */
const isMail = (app: string, window?: string) => sameApp(MAIL_APPS, app) || (BROWSERS.test(String(app || '').trim()) && WEB_MAIL.test(String(window || '')));

/** Whether an element is the message box of a chat or mail app: a text area, or a field named composer, message or body.
 *  Web mail in a browser counts by its window's title; there only a field named as the body is the box. */
export function isMessageBox(app: string, role: string, name: string, window?: string): boolean {
  const r = String(role || '').toLowerCase();
  const n = String(name || '').toLowerCase();
  if (sameApp(CHAT_APPS, app)) return /textarea/.test(r) || /composer|message/.test(n);
  if (sameApp(MAIL_APPS, app)) return /textarea|webarea/.test(r) || /message body|^body$|compose/.test(n);
  if (isMail(app, window)) return /message body|^body$/.test(n);
  return false;
}

/* A terminal (the owner's 05:33 call: "ship it" was typed into a Claude Code session and Return pressed, unasked):
   Return after typed text runs it, or sends it to the program running there, so it is a send like a chat's. Terminal
   apps by name, and a code editor whose focused element is its terminal. */
export const TERMINAL_APPS = /^(?:terminal|iterm2?|warp|ghostty|alacritty|kitty|wezterm|hyper|tabby|windows terminal|windowsterminal|command prompt|powershell|terminal lab)$/i;
const EDITORS = /^(?:code|visual studio code|vs ?code|cursor|windsurf|vscode lab)$/i;
/** Whether text typed here goes to a terminal: a terminal app, or an editor's terminal (by its focused element's name). */
export function isTerminal(app: string, focusedName = ''): boolean {
  const a = String(app || '').trim();
  return TERMINAL_APPS.test(a) || (EDITORS.test(a) && /\bterminal\b/i.test(String(focusedName || '')));
}

/** Whether a key combo ("return", "cmd+return", or its parts) posts what the message box of this app holds. */
export function postsMessage(app: string, combo: string | string[], window?: string): boolean {
  const keys = (Array.isArray(combo) ? combo : String(combo || '').split('+')).map((k) => String(k).trim().toLowerCase());
  const key = keys[keys.length - 1];
  if (key !== 'return' && key !== 'enter') return false;
  const mods = keys.slice(0, -1);
  if (mods.includes('shift') || mods.includes('alt') || mods.includes('option')) return false;
  if (sameApp(CHAT_APPS, app)) return mods.every((m) => m === 'cmd' || m === 'ctrl' || m === 'command' || m === 'control');
  if (TERMINAL_APPS.test(String(app || '').trim())) return mods.length === 0;
  if (isMail(app, window)) return mods.length === 1 && ['cmd', 'ctrl', 'command', 'control'].includes(mods[0]);
  return false;
}
