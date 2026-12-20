export const LOG_TAIL_LINES: number;
export function scrubLog(text: string | null | undefined): string;
export function diagnosticsText(args: { rows: [string, string][]; requestId: string; code: string; log?: string }): string;
