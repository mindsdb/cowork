import type { RefObject } from 'react';

export function useElementWidth(ref: RefObject<HTMLElement | null>): number;
export function useElementWidthOf(element: HTMLElement | null): number;
