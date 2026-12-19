import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { scriptSha256 } from '../../../../../../scripts/preview-bundles.mjs';
import pin from './windowHash.json';
import { withLibraryMermaidHash } from './windowPolicy';

const desktop = readFileSync(resolve(__dirname, '../../../../index.html'), 'utf8');

describe('Library Mermaid window policy', () => {
  it('pins the bundled script bytes independently from the generator', () => {
    const script = readFileSync(resolve(__dirname, '../../../preview/generated/library-mermaid.frame.txt'), 'utf8');
    expect(scriptSha256(script)).toBe(pin.sha256);
  });

  it('keeps other scripts available in a desktop policy that allows inline scripts', () => {
    const permissive = '<meta http-equiv="Content-Security-Policy" content="script-src \'self\' \'unsafe-inline\'; style-src \'self\'">';
    expect(withLibraryMermaidHash(permissive)).toBe(permissive);
  });

  it('allows the Mermaid script in a strict desktop policy', () => {
    const strict = desktop.replace(/(script-src[^;]*)'unsafe-inline'/, '$1');
    const meta = withLibraryMermaidHash(strict);
    const directive = /script-src ([^;"]+)/.exec(meta)?.[1].trim().split(/\s+/);
    expect(directive).toContain(`'sha256-${pin.sha256}'`);
    expect(directive).not.toContain("'unsafe-inline'");
    expect(withLibraryMermaidHash(meta)).toBe(meta);
  });
});
