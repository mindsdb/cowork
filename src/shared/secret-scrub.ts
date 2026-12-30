// Secret-shaped values masked out of text (ENG-5770): the sidecar's log tail
// (renderer/cowork/lib/diagnostics.js scrubLog), and a terminal's lines, which
// a voice task reads (contract v1.7: main masks them before they leave the
// desktop, src/main/computer-bridge.ts).

const REDACTED = '[redacted]';

// Ordered most specific first. Each keeps enough shape for the line to stay
// readable — a reader still sees that a key was present and where.
//
// `[^\S\n]` rather than `\s` throughout: `\s` matches a newline, so a line
// ending in a bare keyword would swallow the next line's first token.

// Names whose value is a secret. A bare `key` is deliberately NOT here: a
// sidecar built on SQLModel and Alembic logs idempotency_key, primary_key,
// sort_key and foreign_key constantly, and blanking those takes the
// explanation out of the log along with nothing of value. The prefixes below
// cover the real credential names, AWS_SECRET_ACCESS_KEY included.
const SECRET_NAME =
  '(?:api|secret|private|signing|encryption|access|auth)[_-]?key'
  + '|secret|password|passwd|pwd|token|credential|cookie|session|signature';

// Authorization schemes in common use, kept so a redacted header still says
// which kind of credential it carried.
const AUTH_SCHEME =
  'bearer|basic|digest|token|negotiate|ntlm|apikey|api-key|key|ssws|dpop|gnap|hoba|mutual|vapid'
  + '|aws4-hmac-sha256|scram-sha-1|scram-sha-256';

const SECRET_PATTERNS: Array<[RegExp, string | ((...m: string[]) => string)]> = [
  // DSN credentials: scheme://user:secret@host — keep user and host. The
  // username is optional because `redis://:pass@host` is the normal form.
  [/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]*:)([^\s@/]+)(@)/gi, `$1${REDACTED}$3`],
  // Authorization headers, before the generic rule. The generic one would
  // consume the scheme word and stamp [redacted] beside an intact credential,
  // which reads as handled and is worse than leaving the line alone.
  // The name and value may be quoted, as a JSON or Python dict of headers prints
  // them, or quoted behind any number of backslashes, as nested JSON is. Only a
  // known scheme word is kept, and everything after it to the end of the line is
  // redacted: escapes are never counted, so no nesting depth can end it early.
  [new RegExp(
    `\\b(authorization(?:\\\\*["'])?[^\\S\n]*[=:][^\\S\n]*)((?:\\\\*["'])?)(?:(${AUTH_SCHEME})[^\\S\n]+)?\\S[^\n]*`,
    'gi'), (_m: string, head: string, quote: string, scheme: string) => `${head}${quote}${scheme ? `${scheme} ` : ''}${REDACTED}`],
  // Bearer tokens anywhere else.
  [/\b(bearer[^\S\n]+)[\w.\-~+/]{8,}={0,2}/gi, `$1${REDACTED}`],
  // Provider key shapes that are recognisable on their own.
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\b(gh[pousr]_[A-Za-z0-9]{16,})/g, REDACTED],
  // Google API keys, which Gemini uses: AIza and 35 more characters.
  [/(?<![0-9A-Za-z-])AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g, REDACTED],
  // AWS access key ids.
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, REDACTED],
  // Quoted values, in any quote style and behind any number of backslashes
  // (Python repr, JSON, JSON stored inside a JSON string). The value is
  // redacted to the end of its line rather than to a closing quote: escapes are
  // never counted, so no nesting depth or quote inside the secret can end it early.
  [new RegExp(
    `((?:^|[^\\w\\-/])(?:\\\\*["'])?[\\w-]*(?:${SECRET_NAME}))((?:\\\\*["'])?[^\\S\n]*[=:][^\\S\n]*)(\\\\*["'])[^\n]*`,
    'gim'), `$1$2$3${REDACTED}`],
  // Bare values. A name preceded by `/` is skipped: `/api/v1/secret: 200` is a
  // request path and a status code, not a key and a secret.
  // The name is matched with its prefix, not on a word boundary:
  // `_` is a word character, so `\b` would never match GITHUB_CLIENT_SECRET,
  // and main/credential-provisioning.ts spreads exactly those names into the
  // sidecar's environment.
  [new RegExp(
    `((?:^|[^\\w\\-/])[\\w-]*(?:${SECRET_NAME}))([^\\S\n]*[=:][^\\S\n]*)([^\\s"',;]+)`,
    'gim'), `$1$2${REDACTED}`],
];

/** `text` with secret-shaped values replaced by [redacted]. Never null. */
export function scrubSecrets(text: string | null | undefined): string {
  if (!text) return '';
  let out = String(text);
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement as string);
  return out;
}

// A terminal's lines also carry exports and flags a log rarely does:
// `export STRIPE_KEY=rk_live…`, `--password hunter22`, `token: …`. A name
// ending in key, token, password or secret with a value of 8 or more
// characters after `=` or `:`; the words password, passwd, token and secret
// (or such a flag) followed by a value; and a key pasted bare: 32 or more
// letters and digits in mixed case (a git hash is lower case, a uuid has dashes).
const TERMINAL_PATTERNS: Array<[RegExp, string]> = [
  [/(\b[\w-]*(?:key|token|passw(?:or)?d|secret)s?)([^\S\n]*[=:][^\S\n]*)(["']?)[^\s"']{8,}/gi, `$1$2$3${REDACTED}`],
  [/(\b(?:password|passwd|token|secret)|--?[\w-]*(?:key|token|passw(?:or)?d|secret))([^\S\n]+)(?![=:])\S{4,}/gi, `$1$2${REDACTED}`],
  [/(?<![\w/.+-])(?=[A-Za-z0-9_+]*\d)(?=[A-Za-z0-9_+]*[a-z])(?=[A-Za-z0-9_+]*[A-Z])[A-Za-z0-9_+]{32,}={0,2}(?![\w/.-])/g, REDACTED],
];

/** A terminal's line, masked: scrubSecrets, then the terminal's own patterns. */
export function scrubTerminalLine(line: string | null | undefined): string {
  let out = scrubSecrets(line);
  for (const [pattern, replacement] of TERMINAL_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}
