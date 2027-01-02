import { useEffect, useState } from 'react';
import { useTranslation } from '../../../lib/i18n';
import { fetchFactoryProjectConnections, type ConnectorConnection, type FactoryProjectConnections } from '../../api';
import Alert from '../../components/ui/Alert';
import Button from '../../components/ui/Button';
import { accountOptions } from '../projects/ProjectConnections';

/** Recognize issue links in prose the same way the sidecar's start_box._draft does. */
export function hasLinearIssueLink(text: string): boolean {
  /* Python's \w is Unicode, so a letter or digit of any script before the link hides it there too. */
  for (const [match] of text.matchAll(/(?<![\p{L}\p{N}_/:])https?:\/\/[^\s<>"']+/giu)) {
    const candidate = match.replace(/[.,;:!?)\]}]+$/, '');
    // urlsplit on the sidecar keeps the literal path, including any dot segments.
    const path = /^https:\/\/linear\.app(?::(?:0*443)?)?(\/[^?#]*)/i.exec(candidate)?.[1];
    if (path && !candidate.includes('\\')
      && /^\/[A-Za-z0-9_-]+\/issue\/[A-Za-z][A-Za-z0-9]*-\d+(?:\/[^/]+)?\/?$/.test(path)) return true;
  }
  return false;
}

export type LinearSetupAction = 'connect' | 'select';

/** What the Start box offers for the project's Linear setup, or null when an agent can read the ticket. The
    sidecar's reader (cowork-server connector_reads.FactoryConnectorReader._linear_setup) needs exactly one
    selected account, usable in Connect Apps and Data, and a team key. */
export function linearSetupAction(project: FactoryProjectConnections, inventory: ConnectorConnection[]): LinearSetupAction | null {
  const usable = accountOptions('linear', inventory, project.connections).filter(account => !account.disabled);
  const selected = project.connections.filter(connection => connection.provider === 'linear');
  const ready = selected.length === 1 && Boolean(project.linear_team)
    && usable.some(account => account.value === selected[0].name);
  if (ready) return null;
  return usable.length > 0 ? 'select' : 'connect';
}

/* A save in another window sends this one no event, so the window's focus reads again too. */
const REFRESH_EVENTS = ['anton:projects-changed', 'focus'] as const;

/* The read's body when it has the two fields the check reads, else null, so a body off the contract shows nothing. */
function checkable(body: FactoryProjectConnections): FactoryProjectConnections | null {
  return Array.isArray(body?.connections) && body.linear_team !== undefined ? body : null;
}

/** `inventory` is the accounts in Connect Apps and Data, which the app keeps current, or null until it is read. */
export function LinearConnectionNotice({ projectId, inventory, onConnect, onSelect }: {
  projectId: string; inventory: ConnectorConnection[] | null; onConnect: () => void; onSelect: () => void;
}) {
  const { t } = useTranslation('factory');
  const [project, setProject] = useState<FactoryProjectConnections | null>(null);
  const [pending, setPending] = useState(true);

  useEffect(() => {
    let latest: AbortController | undefined;
    const refresh = () => {
      latest?.abort();
      const request = new AbortController();
      latest = request;
      setPending(true);
      /* The notice keeps its last answer while a read is in flight, and after a failed one: a failure
         shows neither that Linear is missing nor that it is set up. */
      fetchFactoryProjectConnections(projectId, request.signal).then(
        body => {
          if (request.signal.aborted) return;
          setPending(false);
          const connections = checkable(body);
          if (connections) setProject(connections);
        },
        () => { if (!request.signal.aborted) setPending(false); },
      );
    };
    refresh();
    for (const name of REFRESH_EVENTS) window.addEventListener(name, refresh);
    return () => {
      latest?.abort();
      for (const name of REFRESH_EVENTS) window.removeEventListener(name, refresh);
    };
  }, [projectId]);

  const action = project && inventory ? linearSetupAction(project, inventory) : null;
  /* The live region stays mounted, so a screen reader announces the text when it arrives. */
  return <div role="status" aria-busy={pending || inventory === null} className="factory-start__linear-setup">
    {action && <Alert variant="info" icon={null} className="my-2.5 px-2.5 py-[7px] text-[12px] leading-[18px]">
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
    </Alert>}
  </div>;
}
