import type { ReactElement } from 'react';

export interface TaskModeSamplesProps {
  mode: { samplesVariant?: 'cards' | 'rows'; samples: readonly { label: string; prompt: string }[] };
  /** Gets the picked sample's full prompt. */
  onPick: (prompt: string) => void;
  /** The space above the samples. */
  className?: string;
  /** The prompt whose pick is still being prepared: its row shows a spinner,
   *  and every row reads as unavailable and takes no pick. */
  busyPrompt?: string | null;
}

export default function TaskModeSamples(props: TaskModeSamplesProps): ReactElement;
