// The draft-preview hosts, where the web preview frame and "open in a browser
// tab" load a signed draft link: production, staging and dev, all listed
// because one build serves every environment.
export const DRAFT_LINK_ORIGINS: readonly string[] = [
  'https://draft.mindshub.co',
  'https://draft-staging.mindshub.co',
  'https://draft-dev.mindshub.co',
];

// Where the hosted page's preview frame may load artifact content: every host
// on the artifact domain. Draft links (above) and published full-stack apps
// (<host_key>[-<env>].mindshub.co) both live there. A meta CSP can't name the
// host of the artifact on screen: it is read once per page load, the SPA
// switches artifacts without one, and one build serves every environment.
export const ARTIFACT_HOST_FRAME_SOURCES: readonly string[] = ['https://*.mindshub.co'];

const CSP_META = /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")([^"]*)(")/i;
const FRAME_DIRECTIVES = ['frame-src', 'child-src'];

// What each widened directive takes: the frame the artifact domain, and media
// the draft hosts alone, where a web <video> plays a video artifact or a
// generated clip from a signed link (ENG-6072).
const WIDENED: ReadonlyArray<readonly [string, readonly string[]]> = [
  ...FRAME_DIRECTIVES.map((name) => [name, ARTIFACT_HOST_FRAME_SOURCES] as const),
  ['media-src', DRAFT_LINK_ORIGINS],
];

function directiveName(part: string): string {
  return part.trim().split(/\s+/)[0].toLowerCase();
}

/**
 * Lets the web page's preview frame load the artifact domain and its media
 * play from the draft hosts: appends ARTIFACT_HOST_FRAME_SOURCES to the
 * frame-src and child-src directives of the page's CSP meta tag and
 * DRAFT_LINK_ORIGINS to its media-src, and changes nothing else. Only the
 * hosted web build applies it (vite.config.ts), so the self-hosted and
 * white-label pages built from the same template never name the artifact
 * domain.
 *
 * Refuses a missing or duplicate meta tag or directive, and a source the policy
 * already lists, so a changed template fails the build instead of shipping a
 * page that cannot frame artifacts.
 */
export function withDraftLinkFrameSources(html: string): string {
  const metaTags = html.match(/http-equiv="Content-Security-Policy"/gi) ?? [];
  const meta = CSP_META.exec(html);
  if (metaTags.length !== 1 || !meta) {
    throw new Error('The web page needs exactly one Content-Security-Policy meta tag to take the artifact domain.');
  }
  const policy = meta[2];
  for (const origin of [...ARTIFACT_HOST_FRAME_SOURCES, ...DRAFT_LINK_ORIGINS]) {
    if (policy.includes(origin)) {
      throw new Error(`The web page's Content-Security-Policy already lists ${origin}.`);
    }
  }
  const parts = policy.split(';');
  for (const [name] of WIDENED) {
    if (parts.filter((part) => directiveName(part) === name).length !== 1) {
      throw new Error(`The web page's Content-Security-Policy needs exactly one ${name} directive to take the artifact domain.`);
    }
  }

  const widened = parts
    .map((part) => {
      const sources = WIDENED.find(([name]) => name === directiveName(part))?.[1];
      if (!sources) return part;
      const body = part.trimEnd();
      return `${body} ${sources.join(' ')}${part.slice(body.length)}`;
    })
    .join(';');
  return html.replace(CSP_META, (_tag, start: string, _policy: string, end: string) => `${start}${widened}${end}`);
}
