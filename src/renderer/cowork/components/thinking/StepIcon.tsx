// Step icon registry. Maps the adapter's `step.icon` string to one of
// our existing Ico glyphs (Lucide-equivalent), keeping mdb-ai's naming
// so a verbatim port doesn't need lookups changed.

import type { IconSize } from '../ui/Icon';
import Ico from '../Icons';

const ICON_MAP: Partial<Record<string, typeof Ico.sparkle>> = {
  sparkle:  Ico.sparkle,
  code:     Ico.code,
  search:   Ico.search,
  save:     Ico.save,
  memory:   Ico.brain,
  download: Ico.download,
  cube:     Ico.cube,
  // Anton's narration between steps (ENG-3554).
  note:     Ico.chats,
  // A picture generate_image wrote (ENG-4024).
  image:    Ico.image,
  // The agent's browser (lib/browserSteps.js).
  globe:    Ico.globe,
};

type StepIconProps = { type: string; size?: IconSize };

export function StepIcon({ type, size = 12 }: StepIconProps) {
  const draw = ICON_MAP[type] || Ico.sparkle;
  return draw(size);
}
