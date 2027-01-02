import type { HTMLAttributes, ReactNode } from 'react';

export interface OutsidePressLayerProps extends Omit<HTMLAttributes<HTMLDivElement>, 'style' | 'onMouseDown'> {
  /** Called on a press anywhere on the layer, outside the popup above it. */
  onPress: () => void;
  /** Just under the popup's own z-index. */
  zIndex: number;
}

export function OutsidePressLayer(props: OutsidePressLayerProps): ReactNode;
export default OutsidePressLayer;
