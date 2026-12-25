// Esc twice (the owner's "double ESC doesn't work"): the helper counts it whenever a call is live or voice work is
// pending, main hands it here as stop_all, and everything voice runs stops: the plan and its step, Anton's desktop
// `do`, a widget voice is changing or making, and the call. With no call and no work it is never armed (main), so Esc
// stays the person's own key.

/** Whether voice work is pending with or without a call: what arms Esc twice once the call is over. */
export function voiceWorkPending({ tasks = null, generating = null, updating = null, callWork = null } = {}) {
  return Boolean(tasks?.pending?.()) || (generating?.size ?? 0) > 0 || (updating?.size ?? 0) > 0 || (callWork?.all?.().length ?? 0) > 0;
}

/**
 * Stops it all, and says what it stopped (for the call's log): `tasks` (computerTasks: the plan, its step, Anton's
 * desktop do, main's actions), each widget being changed or made (`widgetGoals`, failed with the reason so the old
 * widget stays), and the call (`endCall`, when one runs).
 */
export function stopEverything({ tasks = null, widgetGoals = [], failWidget = null, callRunning = false, endCall = null, log = null } = {}) {
  const stopped = [];
  if (tasks?.pending?.()) stopped.push('plan');
  tasks?.stop?.('Stopped by Esc twice.');
  const goals = [...new Set([...widgetGoals].map(String))];
  for (const goal of goals) failWidget?.(goal, 'Stopped by Esc twice.');
  if (goals.length) stopped.push(`widgets:${goals.length}`);
  if (callRunning) { stopped.push('call'); endCall?.(); }
  log?.('stop_key', { press: 2, fired: true, stopped: stopped.join(',') || 'nothing' });
  log?.('stopped', { reason: 'escape', what: stopped.join(',') || 'nothing' });
  return stopped;
}
