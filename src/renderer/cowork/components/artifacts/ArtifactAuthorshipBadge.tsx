// The "not yours" tag on artifact cards, list rows and the preview header
// (ENG-2979). Takes the result of artifactAuthorship(); renders nothing for
// the viewer's own artifacts. The icon goes through Badge's own `icon` slot,
// as the access badges in ArtifactStatus do.

import Ico from '../Icons';
import { Badge, Tooltip } from '../ui';

type ArtifactAuthorshipBadgeProps = {
  authorship?: { label: string; description: string } | null;
  className?: string;
};

export function ArtifactAuthorshipBadge({ authorship, className }: ArtifactAuthorshipBadgeProps) {
  if (!authorship) return null;
  return (
    <Tooltip content={authorship.description}>
      <Badge variant="muted" size="sm" icon={Ico.user(12)} className={className}>
        {authorship.label}
      </Badge>
    </Tooltip>
  );
}
