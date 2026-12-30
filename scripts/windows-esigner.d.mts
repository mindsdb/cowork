export function windowsPayloadExecutables(payload: string): string[];
export function createWindowsSigner(toolDir: string): (file: { path: string; hash: string }) => Promise<void>;
