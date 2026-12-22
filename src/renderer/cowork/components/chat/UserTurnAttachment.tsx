import type { ReactNode } from 'react';

/** A file sent with a message: the chip both chat and Code Mode show under it. */
export function UserTurnAttachment({ icon, name, meta }: { icon: ReactNode; name: ReactNode; meta?: ReactNode }) {
  return (
    <div className="user-turn-attachment">
      <span className="user-turn-attachment-icon">{icon}</span>
      <span className="user-turn-attachment-name">{name}</span>
      {meta && <span className="user-turn-attachment-meta">{meta}</span>}
    </div>
  );
}
