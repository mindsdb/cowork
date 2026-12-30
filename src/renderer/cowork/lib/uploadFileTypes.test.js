import { describe, expect, it } from 'vitest';
import serverList from '../__fixtures__/upload_refused_extensions.json';
import { REFUSED_EXTENSIONS, isRefusedUploadName, refusedUploadsSentence, splitRefusedUploads } from './uploadFileTypes';

describe('REFUSED_EXTENSIONS', () => {
  it("is the server's list of always-refused extensions", () => {
    expect([...REFUSED_EXTENSIONS].sort()).toEqual(serverList.extensions);
  });
});

describe('isRefusedUploadName', () => {
  it.each(['a.svg', 'a.zip', 'a.7z', 'a.rar', 'a.tar', 'a.tar.gz', 'a.exe', 'a.DLL', 'a.msi', 'a.dmg', 'a.apk', 'a.so', 'a.dylib', 'a.iso', 'a.JAR', 'a.svgz'])(
    'refuses %s',
    (name) => expect(isRefusedUploadName(name)).toBe(true),
  );

  // Any UTF-8 text is accepted whatever its extension, so only known
  // non-text types are refused here.
  it.each(['a.ts', 'a.md', 'a.pdf', 'a.docx', 'a.png', 'Makefile', 'a.log', 'a.unknownext', 'zip', '.svgrc', '', 'a.bin', 'a.app'])(
    'lets %s through',
    (name) => expect(isRefusedUploadName(name)).toBe(false),
  );
});

describe('splitRefusedUploads', () => {
  it('keeps the order of the files on each side', () => {
    const files = [{ name: 'a.md' }, { name: 'b.zip' }, { name: 'c.ts' }, { name: 'd.exe' }];

    expect(splitRefusedUploads(files)).toEqual({
      allowed: [{ name: 'a.md' }, { name: 'c.ts' }],
      refused: [{ name: 'b.zip' }, { name: 'd.exe' }],
    });
  });
});

describe('refusedUploadsSentence', () => {
  it('is empty when nothing was refused', () => {
    expect(refusedUploadsSentence([])).toBe('');
  });
});
