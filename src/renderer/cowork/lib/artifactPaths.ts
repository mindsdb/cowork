import i18n from '../../lib/i18n';

export type ArtifactPaths = { path?: string; canonicalPath?: string; file_path?: string };

const tr = (key: string) => i18n.t(`messages.artifactPaths.${key}`, { ns: 'projects' });
function textValue(value: unknown) {
  return value == null ? '' : String(value).trim();
}

export function isAbsoluteArtifactPath(value: unknown) {
  const text = textValue(value);
  return text.startsWith('/')
    || /^[a-zA-Z]:[\\/]/.test(text)
    || text.startsWith('\\\\');
}

function pathSeparator(basePath: string) {
  const text = textValue(basePath);
  return text.includes('\\') && !text.includes('/') ? '\\' : '/';
}

function trimTrailingSeparators(value: unknown) {
  return textValue(value).replace(/[\\/]+$/, '');
}

function joinProjectPath(basePath: string, parts: string[]) {
  const sep = pathSeparator(basePath);
  const base = trimTrailingSeparators(basePath);
  const cleaned = parts
    .flatMap((part) => textValue(part).replace(/\\/g, '/').split('/'))
    .filter(Boolean);
  return [base, ...cleaned].join(sep);
}

/*
 * What the user sees under the card title (ENG-2171). Stored paths carry
 * storage detail the user never chose and cannot act on, such as
 * `conversations/<uuid>/.anton/artifacts/deck/index.html`. Show the part below
 * the artifacts or output folder, or the file name for any other `.anton`
 * internal. Display only: `canonicalPath` stays the full path every action uses.
 */
const AGENT_OUTPUT_DIRS = new Set(['artifacts', 'output']);

// `relative` is true only for a stored relative path, the one place the dotless
// `anton/output` shim applies. In an absolute path `anton/` is a real folder.
export function friendlyArtifactDisplayPath(value: unknown, { relative = false } = {}) {
  const text = textValue(value);
  const parts = text.replace(/\\/g, '/').replace(/^\.\//, '').split('/').filter(Boolean);
  for (let i = parts.length - 2; i >= 0; i -= 1) {
    const segment = parts[i];
    if (segment !== '.anton' && !(relative && segment === 'anton' && i === 0)) continue;
    const below = parts.slice(i + 1);
    if (below.length > 1 && AGENT_OUTPUT_DIRS.has(below[0])) return below.slice(1).join('/');
    return parts[parts.length - 1];
  }
  return text;
}

function relativeToProject(canonicalPath: string, projectPath: string) {
  const canonical = textValue(canonicalPath);
  const base = trimTrailingSeparators(projectPath);
  if (!canonical || !base) return '';
  const canonicalCmp = canonical.replace(/\\/g, '/');
  const baseCmp = base.replace(/\\/g, '/');
  if (canonicalCmp === baseCmp) return '';
  if (!canonicalCmp.startsWith(`${baseCmp}/`)) return '';
  return canonicalCmp.slice(baseCmp.length + 1);
}

export function normalizeArtifactPath(rawPath: unknown, projectPath?: string | null) {
  const raw = textValue(rawPath);
  const base = textValue(projectPath);
  if (!raw) {
    return {
      rawPath: raw,
      canonicalPath: '',
      displayPath: '',
      actionDisabledReason: tr('noPath'),
    };
  }

  if (isAbsoluteArtifactPath(raw)) {
    return {
      rawPath: raw,
      canonicalPath: raw,
      displayPath: friendlyArtifactDisplayPath(relativeToProject(raw, base) || raw),
      actionDisabledReason: '',
    };
  }

  if (!base) {
    return {
      rawPath: raw,
      canonicalPath: '',
      displayPath: friendlyArtifactDisplayPath(raw, { relative: true }),
      actionDisabledReason: tr('relativeNoProject'),
    };
  }

  const normalized = raw.replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.includes('.') || parts.includes('..')) {
    return {
      rawPath: raw,
      canonicalPath: '',
      displayPath: friendlyArtifactDisplayPath(raw, { relative: true }),
      actionDisabledReason: tr('outsideProject'),
    };
  }

  let canonicalPath;
  if (normalized.startsWith('.anton/output/')) {
    canonicalPath = joinProjectPath(base, ['.anton', 'output', normalized.slice('.anton/output/'.length)]);
  } else if (normalized.startsWith('anton/output/')) {
    // Compatibility shim for streamed display paths that omit the
    // leading dot. Actions still target the real `.anton/output` dir.
    canonicalPath = joinProjectPath(base, ['.anton', 'output', normalized.slice('anton/output/'.length)]);
  } else {
    canonicalPath = joinProjectPath(base, [normalized]);
  }

  return {
    rawPath: raw,
    canonicalPath,
    displayPath: friendlyArtifactDisplayPath(raw, { relative: true }),
    actionDisabledReason: '',
  };
}

export function normalizeArtifactRecord<T extends ArtifactPaths>(artifact: T, projectPath?: string | null) {
  const rawPath = artifact?.canonicalPath || artifact?.file_path || artifact?.path || '';
  const normalized = normalizeArtifactPath(rawPath, projectPath);
  return {
    ...artifact,
    ...normalized,
    path: normalized.canonicalPath || rawPath,
    file_path: normalized.canonicalPath || rawPath,
  };
}
