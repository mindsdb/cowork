import { useEffect, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { fetchDatasources, fetchFactoryProjectConnections } from '../../api';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { accountOptions } from '../projects/ProjectConnections';

/** Recognize issue links in prose the same way the sidecar's start_box._draft does. */
export function hasLinearIssueLink(text: string): boolean {
  for (const [match] of text.matchAll(/(?<![\w/:])https?:\/\/[^\s<>"']+/gi)) {
    const candidate = match.replace(/[.,;:!?)\]}]+$/, '');
    // urlsplit on the sidecar keeps the literal path, including any dot segments.
    const path = /^https:\/\/linear\.app(?::(?:0*443)?)?(\/[^?#]*)/i.exec(candidate)?.[1];
    if (path && !candidate.includes('\\')
      && /^\/[A-Za-z0-9_-]+\/issue\/[A-Za-z][A-Za-z0-9]*-\d+(?:\/[^/]+)?\/?$/.test(path)) return true;
  }
  return false;
}

type Action = 'connect' | 'select';

export function LinearConnectionNotice({ projectId, onConnect, onSelect }: {
  projectId: string; onConnect: () => void; onSelect: () => void;
}) {
  const { t } = useTranslation('factory');
  const [action, setAction] = useState<Action | null>(null);

  useEffect(() => {
    let latest: AbortController;
    const refresh = () => {
      latest?.abort();
      const request = new AbortController();
      latest = request;
      setAction(null);
      void Promise.all([fetchFactoryProjectConnections(projectId, request.signal), fetchDatasources()])
        .then(([project, inventory]) => {
          if (request.signal.aborted) return;
          const accounts = accountOptions('linear', inventory.connections, project.connections);
          const usable = accounts.filter(account => !account.disabled);
          const selected = project.connections.filter(connection => connection.provider === 'linear');
          // Multiple selections have their own ambiguity message in the project settings.
          if (selected.length > 1 || usable.some(account => account.value === selected[0]?.name)) return;
          setAction(usable.length > 0 ? 'select' : 'connect');
        }).catch(() => { /* A failed lookup cannot establish that Linear is missing. */ });
    };
    refresh();
    window.addEventListener('anton:connections-changed', refresh);
    window.addEventListener('anton:projects-changed', refresh);
    return () => {
      latest.abort();
      window.removeEventListener('anton:connections-changed', refresh);
      window.removeEventListener('anton:projects-changed', refresh);
    };
  }, [projectId]);

  if (!action) return null;
  return <Alert role="status" variant="info" icon={null} className="my-2.5 px-2.5 py-[7px] text-[12px] leading-[18px]">
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
      <span className="min-w-0 flex-[1_1_14rem]">
        {t(action === 'connect' ? 'startBox.linearSetup.noAccount' : 'startBox.linearSetup.noSelection', {
          apps: t('shell:sidebar.nav.connectApps'), connections: t('connections.title'),
        })}
      </span>
      <Button type="button" size="xs" className="ml-auto" onClick={action === 'connect' ? onConnect : onSelect}>
        {t(action === 'connect' ? 'startBox.linearSetup.connect' : 'startBox.linearSetup.select')}
      </Button>
    </div>
  </Alert>;
}
