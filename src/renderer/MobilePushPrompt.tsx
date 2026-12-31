// The mobile app's soft push prompt (ENG-4023). Shown once, when the
// user begins composing their first task, instead of the OS prompt at launch: the OS
// asks only once, so it is worth asking when the value is obvious.
// "Turn on" fires the OS prompt; "Not now" waits 14 days (lib/mobilePush.ts).

import { useCallback, useSyncExternalStore } from 'react';
import Button from './cowork/components/ui/Button';
import { Card } from './cowork/components/ui/Card';
import type { MobilePushController } from './lib/mobilePush';

const HIDDEN = { visible: false };

export function MobilePushPrompt({ controller }: { controller: MobilePushController | null }) {
  const subscribe = useCallback(
    (listener: () => void) => controller?.subscribe(listener) ?? (() => {}),
    [controller],
  );
  const state = useSyncExternalStore(subscribe, () => controller?.getSoftPrompt() ?? HIDDEN);
  if (!controller || !state.visible) return null;

  return (
    <Card
      variant="glass"
      padding="compact"
      role="region"
      aria-labelledby="mobile-push-prompt-title"
      data-testid="mobile-push-prompt"
      style={{
        position: 'fixed',
        left: 12,
        right: 12,
        bottom: 'calc(12px + env(safe-area-inset-bottom, 0px))',
        zIndex: 1000,
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-2-5)',
      }}
    >
      <div>
        <div id="mobile-push-prompt-title" className="font-semibold text-base">
          Get notified when your tasks finish
        </div>
        <div className="text-13 text-ink-2 mt-0.5" style={{ lineHeight: 1.45 }}>
          We'll also let you know when a scheduled task runs or someone shares an artifact with you.
        </div>
      </div>
      <div className="flex gap-2 justify-end">
        <Button variant="subtle" size="sm" onClick={() => controller.dismissSoftPrompt()}>
          Not now
        </Button>
        <Button variant="primary" size="sm" onClick={() => { void controller.acceptSoftPrompt(); }}>
          Turn on
        </Button>
      </div>
    </Card>
  );
}
