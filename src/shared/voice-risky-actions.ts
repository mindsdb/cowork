// Which voice-call computer steps call, send, buy, pay, delete or post
// (ENG-5770): main's guard stops a click on such a control unless the person
// confirmed it (and always in a dry run), and the renderer asks first.

// Roles whose click acts: a button, a link, a menu item (AX roles, and the
// page roles of the browser beside the chat). A tab, a checkbox, a row or a
// field only selects or changes a value: Zoom's "Phone, 4 of 6" tab and a
// "Send me a copy" checkbox are not a call or a send.
const ACTING_ROLES = new Set(['AXButton', 'AXLink', 'AXMenuItem', 'AXMenuButton', 'AXMenuBarItem', 'button', 'link', 'menuitem']);

// A label that is the action: its first words are the verb ("Send",
// "Buy now", "Move to Trash", "Start Meeting"), after an optional "Yes,".
// "Order" and "Call" as nouns ("Order history", "Call history") are not.
const ACTION_FIRST = new RegExp(
  '^(?:(?:yes|ok),?\\s+)?(?:'
  + 'call(?!\\s+(?:history|log)\\b)|dial|facetime|meet|join|'
  + 'send|submit|reply|forward|'
  + 'buy|purchase|order(?=\\s*$|\\s+now\\b)|place\\s+(?:your\\s+|the\\s+)?order|check\\s*out|pay|subscribe|'
  + 'delete|remove|erase|trash|discard|move\\s+to\\s+(?:the\\s+)?trash|empty\\s+(?:the\\s+)?trash|'
  + 'post|publish|tweet|share|'
  + 'start\\s+(?:a\\s+|the\\s+)?(?:call|meeting|video)|new\\s+meeting'
  + ')\\b',
  'i',
);
// Or a call named anywhere in it ("Video call", "Join meeting", "Pay now").
const ACTION_ANYWHERE = /\b(?:audio|video|voice|phone)\s+call\b|\bjoin\s+(?:a\s+|the\s+)?(?:meeting|call)\b|\bpay\s+now\b/i;

/** Whether clicking a control of this role acts (a button, link or menu item) rather than selects. */
export function isActingRole(role: string): boolean {
  return ACTING_ROLES.has(String(role || ''));
}

/** Whether a click on this control calls, sends, buys, pays, deletes or posts. */
export function isRiskyControl(role: string, label: string): boolean {
  if (!isActingRole(role)) return false;
  const text = String(label ?? '').replace(/\s+/g, ' ').trim();
  return ACTION_FIRST.test(text) || ACTION_ANYWHERE.test(text);
}

// An objective that asks for one of those, wherever the word is.
const RISKY_OBJECTIVE = /\b(call|calls|calling|dial|meet|meeting|join|send|sends|sending|submit|post|publish|share|buy|purchase|order|checkout|pay|payment|delete|remove|erase|trash)\b/i;

/** Whether an objective asks to call, send, buy, pay, delete or post. */
export function isRiskyObjective(text: string): boolean {
  return RISKY_OBJECTIVE.test(String(text ?? ''));
}
