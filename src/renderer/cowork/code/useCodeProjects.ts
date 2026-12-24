import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { codingApi, type CodeProject } from './api';
import { DEFAULT_CODING_AGENT_MODEL } from './defaults';
import { trackProjectCreated } from '../lib/analytics';
import i18n from '../../lib/i18n';

const LAST_PROJECT_KEY = 'mindshub-code:last-project';
const NO_PROJECT_STORAGE_VALUE = '__no_code_project__';


export function useCodeProjects(sessionProjectId?: string | null) {
  const [projects, setProjects] = useState<CodeProject[]>([]);
  const [selectedId, setSelectedIdState] = useState<string | null>(sessionProjectId || null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const generation = useRef(0);
  const readProjects = useCallback(() => {
    const request = ++generation.current;
    return codingApi.projects().then((page) => {
      if (request !== generation.current) return;
      setProjects(page.items);
      setError('');
      setSelectedIdState((current) => {
        if (sessionProjectId && page.items.some((item) => item.id === sessionProjectId)) return sessionProjectId;
        if (current && page.items.some((item) => item.id === current)) return current;
        const stored = localStorage.getItem(LAST_PROJECT_KEY);
        if (stored === NO_PROJECT_STORAGE_VALUE) return null;
        return page.items.some((item) => item.id === stored) ? stored : page.items[0]?.id || null;
      });
    }).catch((reason: unknown) => {
      if (request !== generation.current) return;
      setError(reason instanceof Error ? reason.message : i18n.t('projects.loadFailed', { ns: 'code' }));
    }).finally(() => {
      if (request === generation.current) setLoading(false);
    });
  }, [sessionProjectId]);

  const load = useCallback(() => {
    setLoading(true);
    return readProjects();
  }, [readProjects]);

  useEffect(() => { void readProjects(); }, [readProjects]);

  const [seen, setSeen] = useState({ projects, sessionProjectId });
  if (seen.projects !== projects || seen.sessionProjectId !== sessionProjectId) {
    if (seen.sessionProjectId !== sessionProjectId) setLoading(true);
    setSeen({ projects, sessionProjectId });
    if (sessionProjectId && projects.some((item) => item.id === sessionProjectId)) {
      setSelectedIdState(sessionProjectId);
    }
  }

  const setSelectedId = useCallback((id: string | null) => {
    setSelectedIdState(id);
    if (id) localStorage.setItem(LAST_PROJECT_KEY, id);
    else localStorage.setItem(LAST_PROJECT_KEY, NO_PROJECT_STORAGE_VALUE);
  }, []);

  const selected = useMemo(
    () => projects.find((item) => item.id === selectedId) || null,
    [projects, selectedId],
  );

  const save = useCallback(async (project: CodeProject | null, values: Partial<CodeProject> & Pick<CodeProject, 'name' | 'resources'>) => {
    const saved = project
      ? await codingApi.updateProject(project.id, values)
      : await codingApi.createProject({
          name: values.name,
          resources: values.resources,
          connections: values.connections || [],
          environment: values.environment || { variables: {}, port_names: ['PORT'] },
          skill_sources: values.skill_sources || [],
          default_engine_id: values.default_engine_id || 'codex',
          default_model: values.default_model || DEFAULT_CODING_AGENT_MODEL,
          default_reasoning_effort: values.default_reasoning_effort ?? null,
          permission_mode: values.permission_mode || 'supervised',
          ...(values.default_workspace_mode !== undefined ? { default_workspace_mode: values.default_workspace_mode } : {}),
        });
    if (!project) trackProjectCreated({ from: 'code_view' });
    await load();
    setSelectedId(saved.id);
    return saved;
  }, [load, setSelectedId]);

  // Put a project the server just returned into the list at once, so the view
  // reflects a successful save even if the refresh that follows fails.
  const replace = useCallback((saved: CodeProject) => {
    setProjects((current) => current.map((item) => (item.id === saved.id ? saved : item)));
  }, []);

  const remove = useCallback(async (id: string) => {
    await codingApi.deleteProject(id);
    if (selectedId === id) setSelectedId(null);
    await load();
  }, [load, selectedId, setSelectedId]);

  return { projects, selected, selectedId, setSelectedId, loading, error, load, save, replace, remove };
}
