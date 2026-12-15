import { useEffect, useInsertionEffect, useRef, useState } from 'react';
import { isHtmlArtifact } from '../../lib/artifactKinds';
import { loadArtifactFiles } from '../../lib/artifactBundle';

/**
 * Whether an HTML artifact is a folder of files rather than one page
 * (ENG-5509), as the server's `/files` route says (`multi_file`). False until
 * it answers, for anything but an HTML artifact, and on a server without the
 * route, so "Download page only" shows only where Download saves a .zip.
 * `version` asks again (the artifact's content changed).
 *
 * @param {object | null} artifact
 * @param {string | number} [version]
 * @returns {boolean}
 */
export function useArtifactMultiFile(artifact, version = '') {
  const html = isHtmlArtifact(artifact);
  const key = html ? `${artifact?.draftUrl || ''}\n${artifact?.id || ''}\n${artifact?.projectId || ''}\n${version}` : '';
  const [result, setResult] = useState(null);
  // The request reads the artifact as it is when `key` changes; a new object
  // for the same artifact asks nothing again.
  const artifactRef = useRef(artifact);
  useInsertionEffect(() => {
    artifactRef.current = artifact;
  });

  useEffect(() => {
    if (!key) return undefined;
    const controller = new AbortController();
    loadArtifactFiles(artifactRef.current, { signal: controller.signal })
      .then((files) => {
        if (!controller.signal.aborted) setResult({ key, multiFile: files?.multi_file === true });
      }, () => {
        if (!controller.signal.aborted) setResult({ key, multiFile: false });
      });
    return () => controller.abort();
  }, [key]);

  return !!key && result?.key === key && result.multiFile;
}
