import { useEffect, useInsertionEffect, useRef, useState } from 'react';
import { isHtmlArtifact } from '../../lib/artifactKinds';
import { loadArtifactFiles } from '../../lib/artifactBundle';

// The least time between two asks for the same artifact: a page an agent is
// writing changes its mtime many times a second.
export const MULTI_FILE_MIN_INTERVAL_MS = 5000;

/**
 * Whether an HTML artifact is a folder of files rather than one page
 * (ENG-5509), as the server's `/files` route says (`multi_file`). False until
 * it first answers, for anything but an HTML artifact, and on a server
 * without the route, so "Download page only" shows only where Download saves
 * a .zip.
 *
 * `version` (the artifact's mtime) asks again, at most once per
 * MULTI_FILE_MIN_INTERVAL_MS for the same artifact, the last of a burst
 * winning; the previous answer holds meanwhile.
 *
 * @param {object | null} artifact
 * @param {string | number} [version]
 * @returns {boolean}
 */
export function useArtifactMultiFile(artifact, version = '') {
  const html = isHtmlArtifact(artifact);
  const base = html ? `${artifact?.draftUrl || ''}\n${artifact?.id || ''}\n${artifact?.projectId || ''}` : '';
  const key = base ? `${base}\n${version}` : '';
  const [result, setResult] = useState(null);
  // The request reads the artifact as it is when `key` changes; a new object
  // for the same artifact asks nothing again.
  const artifactRef = useRef(artifact);
  useInsertionEffect(() => {
    artifactRef.current = artifact;
  });
  const lastAskRef = useRef({ base: '', at: 0 });

  useEffect(() => {
    if (!key) return undefined;
    const controller = new AbortController();
    const ask = () => {
      lastAskRef.current = { base, at: Date.now() };
      loadArtifactFiles(artifactRef.current, { signal: controller.signal })
        .then((files) => {
          if (!controller.signal.aborted) setResult({ base, multiFile: files?.multi_file === true });
        }, () => {
          if (!controller.signal.aborted) setResult({ base, multiFile: false });
        });
    };
    const last = lastAskRef.current;
    const wait = last.base === base ? last.at + MULTI_FILE_MIN_INTERVAL_MS - Date.now() : 0;
    let timer = 0;
    if (wait > 0) timer = setTimeout(ask, wait);
    else ask();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [base, key]);

  return !!base && result?.base === base && result.multiFile;
}
