// Types for what TypeScript tests take from common.mjs.
export interface HarnessScreen { app: string; window: string; windows?: Array<{ app: string; title: string; minimized?: boolean }> }
export function titledFront<S extends HarnessScreen>(screen: S, app: string, known: (title: string) => boolean): { screen: S; taken: boolean };
