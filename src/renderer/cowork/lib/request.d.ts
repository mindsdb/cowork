/**
 * fetch() that attaches the Keycloak Bearer token in web mode (Electron
 * injects the loopback token in main). Use for any direct call to the server.
 */
export function authFetch(url: string, options?: RequestInit): Promise<Response>;
export const UI_LOCALE_HEADER: 'X-Cowork-UI-Locale';
export function withUiLocale<T extends RequestInit>(options?: T): T;
/** The bound a plain JSON request opts into on a "server may be dead" path. */
export const SHORT_REQUEST_TIMEOUT_MS: number;
export function timeoutSignal(
  existingSignal: AbortSignal | null | undefined,
  timeoutMs: number | null | undefined,
): { signal: AbortSignal | null | undefined; cancel: () => void };

/** A refused request: status, the body's code, and when the server asked to retry. */
export type RefusalError = Error & {
  status: number;
  code: string | null;
  retry_after: number | null;
  retry_at: string | null;
  body: Record<string, unknown> | null;
  detail: unknown;
};
export function responseError(res: Response, fallback: string, options?: { fileUpload?: boolean }): Promise<RefusalError>;

export interface ReadJsonOptions {
  /** The message when the body names none. */
  fallback?: string | ((status: number) => string);
  fileUpload?: boolean;
  /** Present, a 404 answers this instead of throwing. */
  notFound?: unknown;
  /** What a 204 answers; `{ ok: true }` unless given. */
  noContent?: unknown;
}
export function jsonInit<T extends RequestInit>(options?: T): T;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function readJson<T = any>(res: Response, options?: ReadJsonOptions): Promise<T>;
