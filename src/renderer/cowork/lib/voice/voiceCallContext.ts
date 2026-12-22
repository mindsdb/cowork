// The voice call's button and card, for surfaces that open over the app (the
// artifact viewer). A modal covers the call's floating card, and a press
// outside it closes the modal, so such a surface shows them itself.
//
// `shortcut`: App's voiceCallShortcut, with every rule its other buttons keep
// ({label, onClick, live, disabled}: start a call, back to a lingering one, on
// a call, another call is on), or null where no call button shows. `card`:
// the call's card, docked, while a call is up; null otherwise.
import { createContext, useContext } from 'react';

export const VoiceCallContext = createContext<{
  shortcut: { label: string; onClick: () => void; live: boolean; disabled: boolean } | null;
  card: React.ReactNode;
}>({ shortcut: null, card: null });

export function useVoiceCallContext() {
  return useContext(VoiceCallContext);
}
