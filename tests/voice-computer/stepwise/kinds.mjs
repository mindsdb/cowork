// The action kinds the live checks count, and the harness's self-check on them (ENG-5836): a check that reads
// action kinds can never silently count zero again (passes 7 and 8 logged computer-api.1 steps by their tool name,
// so pages_scrolled_max saw no scroll and confirm_pending no key).

/** Every action kind a step can be logged as: main's runtime actions, and what computer-api.1 calls are logged as. */
export const ACTION_KINDS = new Set([
  'app.front', 'app.open', 'app.quit', 'app.hide', 'clip.copy', 'clip.paste', 'clip.read', 'desktop.switch', 'desktop.create', 'desktop.remove',
  'element.clear', 'element.focus', 'element.press', 'element.select', 'element.set', 'element.toggle', 'key.press', 'key.type', 'menu.click',
  'pointer.click', 'pointer.drag', 'pointer.hover', 'pointer.scroll', 'read.window', 'system.screenshot', 'system.volume', 'tab.switch',
  'window.close', 'window.cycle', 'window.focus', 'window.maximize', 'window.minimize', 'window.fullscreen', 'window.move', 'window.resize',
  'window.restore', 'window.tile', 'window.to_desktop', 'browser.go', 'browser.back', 'browser.forward', 'browser.refresh',
  // The rest of main's runtime kinds (HELPER_KINDS in voice-executor.ts, MAIN_KINDS in voice-main-kinds.ts; a test holds them here).
  'pointer.move', 'pointer.drag_select', 'key.shortcut', 'tab.new', 'tab.close', 'tab.back', 'tab.forward', 'tab.reopen', 'element.type', 'menu.dismiss',
  'system.wait', 'tab.list', 'desktop.list', 'desktop.scan', 'desktop.back', 'read.element', 'read.elements', 'see.screenshot',
]);

/** What a computer-api.1 call is logged as. Reads and ends (done, ask, fail, desktop.list) act on nothing: null. */
export const API_KIND = {
  'app.open': 'app.open', 'app.quit': 'app.quit', 'app.hide': 'app.hide', 'desktop.list': null, 'desktop.create': 'desktop.create',
  'desktop.remove': 'desktop.remove', 'desktop.switch': 'desktop.switch', 'window.focus': 'window.focus', 'window.minimize': 'window.minimize',
  'window.restore': 'window.restore', 'window.maximize': 'window.maximize', 'window.fullscreen': 'window.fullscreen', 'window.close': 'window.close',
  'window.move': 'window.move', 'window.resize': 'window.resize', 'window.all_desktops': 'window.to_desktop', 'window.move_to_desktop': 'window.to_desktop',
  'window.tile': 'window.tile', 'menu.select': 'menu.click', 'tab.select': 'tab.switch', 'pane.focus': 'element.focus', 'section.open': 'element.press',
  'dialog.dismiss': 'element.press', scroll: 'pointer.scroll', 'browser.go': 'browser.go', 'browser.back': 'browser.back', 'browser.forward': 'browser.forward',
  'browser.refresh': 'browser.refresh', click: 'pointer.click', press: 'element.press', type: 'key.type', replace: 'key.type', clear: 'element.clear',
  select: 'element.select', choose: 'element.select', toggle: 'element.toggle', set_value: 'element.set', copy: 'clip.copy', cut: 'clip.copy',
  paste: 'clip.paste', select_all: 'key.press', copy_link: 'clip.copy', highlight: 'element.select', drag: 'pointer.drag', key: 'key.press',
  'system.volume': 'system.volume', 'system.do_not_disturb': 'system.volume', 'system.screenshot': 'system.screenshot', 'notification.dismiss': 'element.press',
  done: null, ask: null, fail: null, answer: null, note: null, read: null,
};

/** A call's logged kind; an unmapped tool is logged by its name, which the self-check then flags. */
export const apiKind = (tool) => (Object.hasOwn(API_KIND, tool) ? API_KIND[tool] : tool);

/** The checks that read action kinds, and the kinds a check that wants something done needs at least one of. */
const KIND_CHECKS = {
  pages_scrolled_max: () => ['pointer.scroll'],
  pressed: (v) => (v === true ? ['element.press', 'element.toggle', 'pointer.click'] : null),
  unchanged: () => null,
  confirm_pending: () => null,
  no_new_task: () => null,
};

/**
 * The self-check for one turn: {checks} its expected checks, {events} the steps logged, {dispatched} the steps sent
 * (counted apart from the log). Problems, in words ([] when the log can be counted on): a step logged under a kind
 * no check knows; a kind-reading check over a log that missed steps; a check that wants something done with none of
 * its kind logged.
 */
export function kindSelfCheck({ checks = {}, events = [], dispatched = 0 }) {
  const out = [];
  const unknown = [...new Set(events.map((e) => e.kind).filter((k) => !ACTION_KINDS.has(k)))];
  if (unknown.length) out.push(`a step was logged as ${unknown.join(', ')}, which no check counts`);
  const reading = Object.keys(checks).filter((k) => Object.hasOwn(KIND_CHECKS, k));
  if (!reading.length) return out;
  if (events.length !== dispatched) out.push(`${reading.join(', ')} read a log of ${events.length} step(s), but ${dispatched} were sent`);
  for (const k of reading) {
    const need = KIND_CHECKS[k](checks[k]);
    if (need && !events.some((e) => need.includes(e.kind))) out.push(`${k} wants a ${need.join(' or ')}; none was logged (${events.map((e) => e.kind).join(', ') || 'no steps'})`);
  }
  return out;
}
