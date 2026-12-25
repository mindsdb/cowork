interface RefusalBody {
  message: string;
  code: string | null;
}

export function readRefusalBody(text: string): RefusalBody;
export function parseRefusalBody(text: string): RefusalBody & { body: unknown };
export function refusalMessage(refusal: {
  status: number;
  message: string;
  fallback: string;
  fileUpload?: boolean;
}): string;
export function readRefusalObject(text: string): Record<string, unknown> | null;
export function readRetryAfter(value: string | null | undefined, nowMs?: number): {
  retry_after: number | null;
  retry_at: string | null;
};
/** The code and folder a refused request names in X-MindsHub-Error-Code and X-MindsHub-Error-Folder. */
export interface ErrorHeaders {
  code: string | null;
  folder: string | null;
}
export function readErrorHeaders(headers: Headers | null | undefined): ErrorHeaders;
