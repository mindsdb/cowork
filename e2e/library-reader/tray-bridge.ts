/* Test-only stand-in for src/renderer/platform/factory-tray.ts, which
   vite.config.ts hands to host.ts in place of the real one. `&screen=` with
   one of desktop main's screen blockers (any ScreenBlocker, such as dialog,
   mode or insert_unseen) makes every Send come back as desktop main answers
   a send its screen check held: `input_not_clear` with detail `screen` and
   that blocker. `&stopped=cleared` makes it come back as a send Cowork's
   Stop cut short after Cowork took its words back out of the input
   (`not_delivered` with detail `stopped`), and `&stopped=leftover` as one
   that may have left them there (`input_not_clear` with detail `stopped`
   and `leftover`). `&typing=other_words` makes it come back as a send whose
   typing the screen check stopped because the input didn't match what
   Cowork had typed (`input_not_clear` with detail `screen`, no blocker and
   `leftover`). `&failed=` with one of desktop main's failures (any
   TraySendFailure, such as unavailable or page_check_failed) makes it fail
   that way. Without any of them, the tray gets the real module's answer for
   a shell with no tray. */
import type { FactoryTrayBridge, FactoryTrayClient, ScreenBlocker, TraySendFailure, TraySendOutcome } from '../../src/shared/factory-tray';
import { deliveryBridge } from './tray-pages';
import { factoryTrayHost as shellTray } from '../../src/renderer/platform/factory-tray';

/* Every blocker, so a new one fails the type check here until it is named. */
const SCREEN_BLOCKERS: Readonly<Record<ScreenBlocker, true>> = {
  unrecognized: true, mode: true, insert_unseen: true, interrupting_enter: true, dialog: true, menu: true, esc_hint: true,
  prompt_hooks: true, unread: true, no_mirror: true, mirror_dropped: true, host_gone: true, tool_waits: true,
};

/* Every failure, so a new one fails the type check here until it is named. */
const SEND_FAILURES: Readonly<Record<TraySendFailure, true>> = { not_main_frame: true, page_check_failed: true, unavailable: true };

const HELD = { kind: 'returned', sendId: 'send-held', agentName: 'Scope', staleNoteIds: [] } as const;
const STOPS: Readonly<Record<string, TraySendOutcome>> = {
  cleared: { ...HELD, reason: 'not_delivered', detail: 'stopped' },
  leftover: { ...HELD, reason: 'input_not_clear', detail: 'stopped', leftover: true },
};
const TYPING_HOLDS: Readonly<Record<string, TraySendOutcome>> = {
  other_words: { ...HELD, reason: 'input_not_clear', detail: 'screen', leftover: true },
};

function heldAnswer(params: URLSearchParams): TraySendOutcome | null {
  const blocker = params.get('screen');
  if (blocker !== null) {
    if (!Object.hasOwn(SCREEN_BLOCKERS, blocker)) throw new Error(`No screen blocker ${blocker}`);
    return { ...HELD, reason: 'input_not_clear', detail: 'screen', screen: blocker as ScreenBlocker };
  }
  const failure = params.get('failed');
  if (failure !== null) {
    if (!Object.hasOwn(SEND_FAILURES, failure)) throw new Error(`No send failure ${failure}`);
    return { kind: 'failed', failure: failure as TraySendFailure };
  }
  const typing = params.get('typing');
  if (typing !== null) {
    if (!Object.hasOwn(TYPING_HOLDS, typing)) throw new Error(`No typing hold ${typing}`);
    return TYPING_HOLDS[typing];
  }
  const stop = params.get('stopped');
  if (stop === null) return null;
  if (!Object.hasOwn(STOPS, stop)) throw new Error(`No stop ${stop}`);
  return STOPS[stop];
}

export function factoryTrayHost(bridge: FactoryTrayBridge | undefined): FactoryTrayClient {
  if (new URLSearchParams(location.search).get('tray') === 'delivery') {
    return {
      send: request => deliveryBridge!.send(request),
      transfer: request => deliveryBridge!.transfer(request),
      retry: request => deliveryBridge!.retry(request),
      reopen: request => deliveryBridge!.reopen(request),
      reopenSend: request => deliveryBridge!.reopenSend(request),
      reopenCheck: request => deliveryBridge!.reopenCheck(request),
    };
  }
  const held = heldAnswer(new URLSearchParams(location.search));
  if (held === null) return shellTray(bridge);
  return {
    send: async () => held, retry: async () => held, transfer: async () => held, reopen: async () => held, reopenSend: async () => held,
    reopenCheck: async () => ({ kind: 'checked' }),
  };
}
