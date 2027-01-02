import type { CSSProperties } from 'react';
import { shortcut } from '../../lib/shortcutLabel';

/* A button's key in its hint, as plain muted text 8 px after the name, the
   way Cowork's side bar writes its shortcuts rather than in a key chip. */
const KEY_HINT_STYLE: CSSProperties = {
  marginLeft: 8,
  font: '500 11px var(--font-mono)',
  color: 'color-mix(in srgb, var(--surface) 65%, var(--ink))',
};

/* What a format button's hint says: its name, and its key when it has one. */
export function FormatHint({ name, shortcutKey }: { name: string; shortcutKey?: string }) {
  return <>{name}{shortcutKey && <kbd style={KEY_HINT_STYLE}>{shortcut(shortcutKey)}</kbd>}</>;
}
