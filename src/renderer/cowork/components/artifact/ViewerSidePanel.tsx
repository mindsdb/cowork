// The viewer's one side panel (ENG-4455), shared by Live edit, Comments and
// Stats. It stays mounted while any of them is open and only swaps what is in
// it, with a short fade of the new content, so moving between them never
// slides a panel out and another in. It slides in when the first opens and
// out when the last closes (usePresence), still showing what it held.

import { useState } from 'react';
import { usePresence } from './usePresence';
import { SidePanel } from '../SidePanel';

type ViewerSidePanelProps = {
  id?: string;
  mode: string | null;
  label?: string;
  children: (mode: string) => React.ReactNode;
};

export function ViewerSidePanel({ id, mode, label, children }: ViewerSidePanelProps) {
  const presence = usePresence(!!mode);
  // While it slides out the panel keeps the content it was closed on.
  const [lastMode, setLastMode] = useState(mode);
  if (mode && mode !== lastMode) setLastMode(mode);
  const shown = mode || lastMode;
  if (!presence.mounted || !shown) return null;
  return (
    <SidePanel
      id={id}
      aria-label={label}
      floating={false}
      width={342}
      className={`artifact-side-panel${presence.leaving ? ' is-leaving' : ''}`}
      data-mode={shown}
      data-testid="viewer-side-panel"
    >
      <div key={shown} className="artifact-side-panel-content">{children(shown)}</div>
    </SidePanel>
  );
}
