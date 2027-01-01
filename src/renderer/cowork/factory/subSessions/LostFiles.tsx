/*
 * What ending a session loses with its folders: the files no commit holds,
 * and the folders Cowork couldn't read, whose files nobody can name. End
 * agent's dialog on a session and its work item's Close and Drop show it.
 */
import { useTranslation } from '../../../lib/i18n';

const LIST = 'm-0 grid list-disc gap-1 ps-5';

export function LostFiles({ files, count, unreadFolders }: {
  /* Some of the paths. `count` says how many there are. */
  files: readonly string[];
  count: number;
  unreadFolders: readonly string[];
}) {
  const { t } = useTranslation('factoryAgents');
  return <>
    {count > 0 && <div>
      <p className="m-0">{t('session.end.filesLost', { count })}</p>
      <ul className={LIST}>
        {files.map(file => <li key={file}><code className="break-all">{file}</code></li>)}
        {count > files.length && <li>{t('session.end.moreFiles', { count: count - files.length })}</li>}
      </ul>
    </div>}
    {unreadFolders.length > 0 && <div>
      <p className="m-0">{t('session.end.unreadFolders', { count: unreadFolders.length })}</p>
      <ul className={LIST}>{unreadFolders.map(folder => <li key={folder}><code className="break-all">{folder}</code></li>)}</ul>
    </div>}
  </>;
}
