/* `?scenario=images`: a findings page, stored at findings/planner-reads.md,
   with a 2880 px screenshot, a small image, a badge and an icon in sentences,
   a timeline strip that the reader draws a few pixels tall, a diagram
   exported as SVG, an https image, and sources the reader refuses,
   inline and in the other forms an image takes, between paragraphs.
   Version 4 adds a paragraph above the screenshot and rewrites the screenshot
   in place under the same name. The harness answers the page-file route from
   `IMAGE_FILES` and `SVG_FILES` and records every file the reader asks for. */

export const IMAGE_FILES: Record<string, { width: number; height: number; color: string; rewritten?: string }> = {
  'images/wide.png': { width: 2880, height: 1600, color: '#3a6ea5', rewritten: '#3aa56e' },
  'images/small.png': { width: 120, height: 80, color: '#a53a6e' },
  'images/passing.png': { width: 90, height: 20, color: '#3aa56e' },
  'images/ok.png': { width: 16, height: 16, color: '#a5a53a' },
  'images/timeline.png': { width: 1600, height: 60, color: '#6ea53a' },
};

/* An `mmdc` export: a viewBox, width="100%" and no height, so the file names
   no size of its own. */
export const SVG_FILES: Record<string, string> = {
  'images/flow.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 1200 600" style="max-width: 1200px;">'
    + '<rect width="1200" height="600" fill="#6e3aa5"/></svg>',
};

/* The sources the reader refuses before any request, by their alt text:
   encoded and plain climbs out of the project, an absolute path, an encoded
   backslash, a file: URL, loopback http URLs to the health and settings
   routes, and a protocol-relative loopback URL. */
export const REFUSED = {
  encodedSlash: '..%2f..%2fcowork.db',
  encodedDots: '%2e%2e/%2e%2e/cowork.db',
  absolute: '/etc/hosts',
  encodedBackslash: '..%5cother.png',
  file: 'file:///etc/hosts',
  health: 'http://127.0.0.1:26866/api/v1/health',
  probe: 'http://127.0.0.1:26866/api/v1/settings/raw',
  encodedDotsAndSlashes: '%2e%2e%2f%2e%2e%2fcowork.db',
  escape: '../../cowork.db',
  protocolRelative: '//127.0.0.1:26866/api/v1/settings/raw',
};

/* The loopback settings URL in each other form an image takes, by its alt
   text: named by reference, inside a link to the same URL, in a table cell
   and in a footnote. Each one reaches the reader's image as an inline one
   does, so each is refused too. */
export const PROBE_FORMS = ['probeByReference', 'probeInLink', 'probeInTable', 'probeInFootnote'];
const probeForms = (probe: string) => [
  `A ![probeByReference][probe] by reference, and a linked [![probeInLink](${probe})](${probe}) one.`,
  `| Step | Screenshot |\n| --- | --- |\n| 3 | ![probeInTable](${probe}) |`,
  'A footnote names one too.[^shot]',
  `[probe]: ${probe}`,
  `[^shot]: ![probeInFootnote](${probe})`,
];

function paragraphs(section: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) =>
    `${section} paragraph ${index + 1}. The planner reads the checkout again on every turn, and each read adds to the step's time.`);
}

export function imagesFixture(params: URLSearchParams, version = 3): { title: string; body: string } | null {
  if (params.get('scenario') !== 'images') return null;
  const title = 'Screens from the CI run';
  const blocks = ['# ' + title, 'Each screenshot shows one failed step.', ...paragraphs('Before', 10)];
  if (version >= 4) blocks.push('A paragraph the agent added above the screenshot.');
  blocks.push(
    '![CI trace](../images/wide.png)',
    ...paragraphs('Between', 4),
    'A small ![badge](../images/small.png) sits in this sentence.',
    'Build ![passing](../images/passing.png) on main, and step 3 ![ok](../images/ok.png) passed.',
    '![timeline](../images/timeline.png)',
    '![flow](../images/flow.svg)',
    'A remote ![remote](https://example.com/remote.png) image sends nothing.',
    ...Object.entries(REFUSED).map(([alt, src]) => `A refused ![${alt}](${src}) source.`),
    ...probeForms(REFUSED.probe),
    'A ![missing](../images/missing.png) file.',
    ...paragraphs('After', 30),
  );
  return { title, body: blocks.join('\n\n') };
}

/* A PNG of the file's size: a solid fill with a frame, so a test can tell it
   decoded, and which version's bytes it shows. An SVG file as it is. */
export async function imageFile(path: string, version = 3): Promise<Blob | null> {
  if (SVG_FILES[path]) return new Blob([SVG_FILES[path]], { type: 'image/svg+xml' });
  const spec = IMAGE_FILES[path];
  if (!spec) return null;
  const canvas = new OffscreenCanvas(spec.width, spec.height);
  const context = canvas.getContext('2d')!;
  context.fillStyle = version >= 4 && spec.rewritten ? spec.rewritten : spec.color;
  context.fillRect(0, 0, spec.width, spec.height);
  context.strokeStyle = '#ffffff';
  context.lineWidth = Math.max(4, spec.width / 120);
  context.strokeRect(0, 0, spec.width, spec.height);
  return canvas.convertToBlob({ type: 'image/png' });
}
