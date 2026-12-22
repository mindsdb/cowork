import { useMemo, useState } from 'react';

import Ico from '../components/Icons';
import Alert from '../components/ui/Alert';
import Button from '../components/ui/Button';
import Menu from '../components/ui/Menu';
import {
  CardGrid, CollectionState, FilterRow, ItemCard, ListGroup, ListItem, PageHeader, SearchInput, SortPill, ViewToggle,
  useCollectionView,
} from '../components/collection';
import { projectResources, type CodeProject } from './api';
import { compactAge } from '../lib/formatTime';
import { projectActions } from './projectActions';
import { useTranslation } from '../../lib/i18n';

const SORT_IDS = ['updated', 'name'] as const;

export function CodeProjectsView({
  projects,
  unified = false,
  loading,
  error,
  onOpen,
  onCreate,
  onEdit,
  onDelete,
}: {
  projects: CodeProject[];
  unified?: boolean;
  loading: boolean;
  error: string;
  onOpen: (id: string) => void;
  onCreate: () => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const { t } = useTranslation('code');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('updated');
  // Same layouts and default as Cowork's Projects page.
  const { view, setView, effectiveView } = useCollectionView('anton:code-projects-view');
  const visible = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return projects
      .filter((project) => !normalized || project.name.toLowerCase().includes(normalized) || projectResources(project).some((resource) => resource.name.toLowerCase().includes(normalized)))
      .sort((left, right) => (sort === 'name'
        ? left.name.localeCompare(right.name)
        : Date.parse(right.updated_at) - Date.parse(left.updated_at)));
  }, [projects, query, sort]);

  // One set of slots for the card and the row.
  const slots = (project: CodeProject) => {
    const resources = projectResources(project);
    return {
      leading: Ico.folder(14),
      title: project.name,
      description: resources.map((resource) => resource.name).join(', ') || undefined,
      onActivate: () => onOpen(project.id),
      activateLabel: t('projects.viewTasks', { name: project.name }),
      meta: <>
        <span>{t('projects.resourceCount', { count: resources.length })}</span>
        <time dateTime={project.updated_at}>{compactAge(project.updated_at)}</time>
      </>,
      actions: <Menu
        trigger={<Button icon variant="subtle" size="sm" aria-label={t('projects.actionsAriaLabel', { name: project.name })}>{Ico.moreVert(14)}</Button>}
        items={projectActions(project.id, onEdit, onDelete, unified)}
      />,
    };
  };

  return (
    <main className="code-projects-view titlebar-fade titlebar-fade--page">
      <PageHeader
        title={t('projects.title')}
        subtitle={t('projects.subtitle')}
        actions={<Button variant="primary" onClick={onCreate}>{Ico.plus(14)} {t('projects.new')}</Button>}
      />
      {/* Nothing to search or sort until a project exists. */}
      {(loading || error || projects.length > 0) && <FilterRow
        search={<SearchInput value={query} onChange={setQuery} placeholder={t('projects.search')} shortcut="" />}
        sort={<SortPill value={sort} onChange={setSort} options={SORT_IDS.map((id) => ({ id, label: t(`projects.sort.${id}`) }))} />}
        view={<ViewToggle value={view} onValueChange={setView} />}
      />}

      <div className="mx-8">
        {error ? <Alert variant="danger">{error}</Alert> : (
          <CollectionState
            loading={loading}
            skeleton={effectiveView === 'grid' ? 'cards' : 'group'}
            skeletonCount={4}
            total={projects.length}
            shown={visible.length}
            query={query}
            onClear={() => setQuery('')}
            empty={{
              icon: Ico.folder(20),
              title: t('projects.empty.title'),
              description: t('projects.empty.description'),
              action: { label: t('projects.empty.action'), onClick: onCreate },
            }}
          >
            {effectiveView === 'grid' ? (
              <CardGrid>
                {visible.map((project) => <ItemCard key={project.id} as="article" {...slots(project)} />)}
              </CardGrid>
            ) : (
              <ListGroup aria-label={t('projects.listAriaLabel')}>
                {visible.map((project) => <ListItem key={project.id} as="article" {...slots(project)} />)}
              </ListGroup>
            )}
          </CollectionState>
        )}
      </div>
    </main>
  );
}
