import type { ComponentProps } from 'react';

import { FactoryProjectKindsRow } from './FactoryProjectKindsRow';
import { useSharedContextDraft } from './FactoryProjectSharedContextRow';

/* The Factory card as a dialog hosts it, holding the Shared context switch's
   draft, for tests that render the card alone. */
export function KindsRow(props: Omit<ComponentProps<typeof FactoryProjectKindsRow>, 'sharedContext'>) {
  return <FactoryProjectKindsRow {...props} sharedContext={useSharedContextDraft(props.projectId)} />;
}
