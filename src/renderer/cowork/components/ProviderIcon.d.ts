import type { CSSProperties, JSX } from 'react';

export interface ProviderIconProps {
  /* The company behind the model, such as `anthropic`. An unknown one draws a neutral mark. */
  maker: string | null | undefined;
  size?: number;
  className?: string;
  style?: CSSProperties;
  nudgeY?: number;
}

export function ProviderIcon(props: ProviderIconProps): JSX.Element;
export default ProviderIcon;
