import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { ConnectorConnection } from '../api';
import Ico from '../components/Icons';
import Button from '../components/ui/Button';
import {
  codingApi,
  type CodeProject,
  type ProjectConnection,
  type SourceContext,
  type WorkItemSummary,
} from './api';
import {
  availableDeveloperConnections,
  connectionForSource,
  developerConnections,
  developerProviderLabel,
  parseDeveloperSourceUrl,
  sourceContextLabel,
  sourceContextMeta,
  sourceProviderLabel,
  type DeveloperProvider,
} from './developerTools';
import { WorkItemPicker } from './WorkItemPicker';
import { useTranslation } from '../../lib/i18n';

const SEARCH_DELAY_MS = 250;

export function TaskSourceLinks({
  project,
  availableConnections,
  value,
  onChange,
  onOpenConnectors,
  onProjectConnectionsChange,
  onAddingChange,
  busy,
}: {
  project: CodeProject | null;
  availableConnections?: ConnectorConnection[];
  value: SourceContext[];
  onChange: (contexts: SourceContext[]) => void;
  onOpenConnectors: () => void;
  onProjectConnectionsChange?: () => Promise<void> | void;
  onAddingChange: (adding: boolean) => void;
  busy: boolean;
}) {
  const { t } = useTranslation('code');
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState<DeveloperProvider>('github');
  const [query, setQuery] = useState('');
  const [link, setLink] = useState('');
  const [connectionName, setConnectionName] = useState('');
  const [items, setItems] = useState<WorkItemSummary[]>([]);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState(false);
  const addInFlight = useRef(false);
  const mounted = useRef(false);
  const [error, setError] = useState('');
  const assignedConnections = useRef(new Set<string>());
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    onAddingChange(adding);
    return () => { onAddingChange(false); };
  }, [adding, onAddingChange]);
  const connections = useMemo(
    () => availableConnections === undefined
      ? developerConnections(project?.connections || [])
      : availableDeveloperConnections(availableConnections),
    [availableConnections, project?.connections],
  );
  const providers = useMemo(() => (
    ['github', 'linear'] as DeveloperProvider[]
  ).filter((candidate) => connections.some((item) => item.provider === candidate)), [connections]);
  const providerConnections = useMemo(
    () => connections.filter((item) => item.provider === provider),
    [connections, provider],
  );

  useEffect(() => {
    assignedConnections.current = new Set(
      (project?.connections || []).map((item) => `${item.provider}:${item.name}`),
    );
  }, [project?.connections, project?.id]);

  useEffect(() => {
    if (!providers.length) return;
    if (!providers.includes(provider)) setProvider(providers[0]);
  }, [provider, providers]);

  useEffect(() => {
    if (!providerConnections.some((item) => item.name === connectionName)) {
      setConnectionName(providerConnections[0]?.name || '');
    }
  }, [connectionName, providerConnections]);

  const ensureProjectConnection = useCallback(async (connection: ProjectConnection) => {
    if (!project) return;
    const key = `${connection.provider}:${connection.name}`;
    if (assignedConnections.current.has(key)) return;
    await codingApi.updateProject(project.id, {
      connections: [...project.connections, connection],
      ...(project.settings_revision ? { expected_settings_revision: project.settings_revision } : {}),
    }).catch(async (error) => {
      if (error?.status === 409) await onProjectConnectionsChange?.();
      throw error;
    });
    assignedConnections.current.add(key);
    await onProjectConnectionsChange?.();
  }, [onProjectConnectionsChange, project]);

  const addSource = useCallback(async (sourceUrl: string, preferredConnection = '') => {
    if (busy || addInFlight.current) return;
    const parsed = parseDeveloperSourceUrl(sourceUrl);
    if (!parsed) {
      setError(t('taskSourceLinks.invalidLink'));
      setOpen(true);
      return;
    }
    const connection = connectionForSource(connections, parsed, preferredConnection)
      || connectionForSource(connections, parsed, connectionName)
      || connectionForSource(connections, parsed);
    if (!connection) {
      setError(t('taskSourceLinks.chooseAccount', { provider: developerProviderLabel(parsed.provider) }));
      setOpen(true);
      return;
    }
    addInFlight.current = true;
    setAdding(true);
    setError('');
    try {
      await ensureProjectConnection(connection);
      if (!mounted.current) return;
      const context = await codingApi.readSourceContext(project?.id ?? null, {
        provider: parsed.provider,
        kind: parsed.kind,
        url: parsed.url,
        connection_name: connection.name,
      });
      if (!mounted.current) return;
      onChange([...value.filter((item) => item.url !== context.url), context]);
      setLink('');
      setOpen(false);
    } catch (reason) {
      if (!mounted.current) return;
      setError(reason instanceof Error ? reason.message : t('taskSourceLinks.loadFailed'));
      setOpen(true);
    } finally {
      addInFlight.current = false;
      if (mounted.current) setAdding(false);
    }
  }, [busy, connectionName, connections, ensureProjectConnection, onChange, project, t, value]);

  useEffect(() => {
    if (!open || !connectionName || busy || adding) return undefined;
    const connection = providerConnections.find((item) => item.name === connectionName);
    if (!connection) return undefined;
    let active = true;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      try {
        const page = await codingApi.searchWorkItems(project?.id ?? null, {
          provider,
          query: query.trim(),
          connection_name: connection.name,
          limit: 20,
        });
        if (active) setItems(page.items);
      } catch (reason) {
        if (active) {
          setItems([]);
          setError(reason instanceof Error ? reason.message : t('taskSourceLinks.searchFailed'));
        }
      } finally {
        if (active) setSearching(false);
      }
    }, SEARCH_DELAY_MS);
    return () => { active = false; window.clearTimeout(timer); setSearching(false); };
  }, [adding, busy, connectionName, open, project, provider, providerConnections, query, t]);

  return (
    <div className="code-task-sources">
      {value.length > 0 && (
        <div className="code-source-contexts" aria-label={t('taskSourceLinks.linkedAriaLabel')}>
          {value.map((context) => (
            <div className="code-source-card" key={`${context.provider}:${context.url}`}>
              <span className="code-source-card__provider">{sourceProviderLabel(context.provider)}</span>
              <span className="code-source-card__identity">
                <strong>{sourceContextLabel(context)}</strong>
                <span>{context.title}</span>
                {sourceContextMeta(context) && <small>{sourceContextMeta(context)}</small>}
              </span>
              <Button icon size="xxs" variant="subtle" disabled={busy || adding} aria-label={t('taskSourceLinks.remove', { label: sourceContextLabel(context) })} onClick={() => onChange(value.filter((item) => item.url !== context.url))}>{Ico.close(12)}</Button>
            </div>
          ))}
        </div>
      )}

      {open && (
        <WorkItemPicker
          provider={provider}
          onProviderChange={(next) => { setProvider(next); setQuery(''); setItems([]); setError(''); }}
          providers={providers}
          connections={connections}
          connectionName={connectionName}
          onConnectionChange={(name) => { setConnectionName(name); setItems([]); setError(''); }}
          query={query}
          onQueryChange={(next) => { setQuery(next); setError(''); }}
          items={items}
          loading={searching}
          adding={adding}
          error={error}
          link={link}
          onLinkChange={(next) => {
            setLink(next);
            setError('');
            const parsed = parseDeveloperSourceUrl(next);
            if (parsed && providers.includes(parsed.provider)) setProvider(parsed.provider);
          }}
          onChoose={(item) => void addSource(item.url, item.connection_name)}
          onAddLink={() => void addSource(link)}
          onOpenConnectors={onOpenConnectors}
          onClose={() => { setOpen(false); setError(''); }}
          busy={busy || adding}
        />
      )}
      <Button size="sm" variant="subtle" className="code-add-source" onClick={() => { setOpen((current) => !current); setError(''); }} disabled={busy || adding}>
        {Ico.link(12)} {value.length ? t('taskSourceLinks.addAnother') : t('taskSourceLinks.add')}
      </Button>
    </div>
  );
}
