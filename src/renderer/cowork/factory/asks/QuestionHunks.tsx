import { useEffect, useState } from 'react';
import Button from '../../components/ui/Button';
import { useTranslation } from '../../../lib/i18n';
import { readFactoryRoute } from '../factoryRead';
import { askRoute } from './askRoute';

interface ConflictFile {
  path: string;
  repository: string;
  hunks: string;
  incomplete?: boolean;
}

function isConflictFile(file: unknown): file is ConflictFile {
  return typeof file === 'object' && file !== null
    && 'path' in file && typeof file.path === 'string'
    && 'repository' in file && typeof file.repository === 'string'
    && 'hunks' in file && typeof file.hunks === 'string'
    && (!('incomplete' in file) || typeof file.incomplete === 'boolean');
}

export function QuestionHunks({ askId, paths }: { askId: string; paths: string[] }) {
  const { t } = useTranslation('factory');
  const [files, setFiles] = useState<ConflictFile[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const result = await readFactoryRoute(askRoute(askId, 'hunks'), signal);
        if (signal.aborted) return;
        const body = result.kind === 'body' ? result.body : null;
        const entries = body && typeof body === 'object' && 'files' in body ? body.files : null;
        setFiles(Array.isArray(entries) ? entries.filter(isConflictFile) : []);
      } catch {
        if (!signal.aborted) setFiles([]);
      }
    }
    void load();
    return () => controller.abort();
  }, [askId, attempt]);

  const recorded = [...new Set(paths)];
  const byPath = new Map(files?.map(file => [file.path, file]));
  return <div className="factory-ask__files" aria-busy={files === null}>
    {recorded.map(path => {
      const file = byPath.get(path);
      return <figure key={path}>
        <figcaption>{file && <strong>{file.repository} </strong>}<code>{path}</code></figcaption>
        {file?.hunks && <pre>{file.hunks}</pre>}
        {file?.incomplete && <p>{t('asks.hunksIncomplete')}</p>}
        {files !== null && !file?.hunks && !file?.incomplete && <p>{t('asks.hunksUnavailable')}</p>}
      </figure>;
    })}
    {files !== null && recorded.some(path => !byPath.has(path)) &&
      <Button size="sm" onClick={() => { setFiles(null); setAttempt(value => value + 1); }}>{t('startBox.retry')}</Button>}
  </div>;
}
