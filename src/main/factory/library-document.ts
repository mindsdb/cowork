import {
  FACTORY_DEFAULT_PICKS_PATH, FACTORY_KIND_OF_WORK_PATH, FACTORY_MEMORY_FOLDER_PATH, FACTORY_STANDARDS_PATH, FACTORY_START_PREFILL_PATH,
  FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH, FACTORY_TRAY_NOTE_PATH, FACTORY_TRAY_NOTES_PATH, FACTORY_TRAY_RESOLVE_PATH,
  FACTORY_TRAY_ANTON_RESPONSE_PATH, FACTORY_TRAY_PREVIEW_PATH, FACTORY_TRAY_SENDS_PATH, FACTORY_TRAY_TAKE_BACK_PATH, isLibraryCreatePath,
  FACTORY_LIBRARY_PASSAGE_WRITER_PATH, LIBRARY_LINEAR_ROUTES,
} from '../../shared/factory-contract';
import { FACTORY_LIBRARY_THREAD_PATH, FACTORY_LIBRARY_THREADS_PATH } from '../../shared/library-threads';
import type { FactoryEditScope } from '../server-process';

/** Desktop account and organization switches reload the top-level document.
 * A request queued in its old renderer still belongs to the store
 * that supplied its data, even if it reaches Electron after the switch. */
export function libraryDocumentScope(
  contents: { on(event: 'did-navigate', listener: () => void): unknown },
  currentScope: () => FactoryEditScope | null,
  canEdit: (scope: FactoryEditScope) => boolean,
): () => (() => boolean) | null {
  let document: { store?: FactoryEditScope } = {};
  contents.on('did-navigate', () => { document = {}; });
  return () => {
    const origin = document;
    const store = origin.store ?? currentScope();
    if (!store) return null;
    return () => {
      // Bind only when the request can go out. A refused first request
      // during a switch or its rollback never supplied this document's data.
      if (!canEdit(store) || (origin.store && origin.store !== store && !canEdit(origin.store))) return false;
      origin.store = store;
      return true;
    };
  };
}

interface TrayRoute {
  readonly method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  readonly pattern: RegExp;
  readonly kind: 'read' | 'write';
}

/* Matches a contract path: each `{name}` is one path segment, and a `/` may
   end the path. */
function routePattern(template: string): RegExp {
  const parts = template.split(/\{[^}]+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${parts.join('[^/]+')}/?$`);
}

const TRAY_ROUTES: readonly TrayRoute[] = [
  { method: 'GET', pattern: routePattern(FACTORY_LIBRARY_THREADS_PATH), kind: 'read' },
  { method: 'POST', pattern: routePattern(FACTORY_LIBRARY_THREADS_PATH), kind: 'write' },
  { method: 'PATCH', pattern: routePattern(FACTORY_LIBRARY_THREAD_PATH), kind: 'write' },
  { method: 'POST', pattern: routePattern(FACTORY_LIBRARY_PASSAGE_WRITER_PATH), kind: 'read' },
  { method: 'GET', pattern: routePattern(FACTORY_TRAY_ANTON_RESPONSE_PATH), kind: 'read' },
  { method: 'POST', pattern: routePattern(FACTORY_TRAY_ANTON_RESPONSE_PATH), kind: 'write' },
  { method: 'POST', pattern: routePattern(FACTORY_TRAY_PREVIEW_PATH), kind: 'write' },
  { method: 'GET', pattern: routePattern(FACTORY_TRAY_NOTES_PATH), kind: 'read' },
  { method: 'GET', pattern: routePattern(FACTORY_TRAY_SENDS_PATH), kind: 'read' },
  { method: 'POST', pattern: routePattern(FACTORY_TRAY_NOTES_PATH), kind: 'write' },
  { method: 'DELETE', pattern: routePattern(FACTORY_TRAY_NOTE_PATH), kind: 'write' },
  { method: 'POST', pattern: routePattern(FACTORY_TRAY_RESOLVE_PATH), kind: 'write' },
  { method: 'POST', pattern: routePattern(FACTORY_TRAY_TAKE_BACK_PATH), kind: 'write' },
];

/* The window's tray routes: its notes and sends are a page's, so each binds to
   the store that supplied the page. Resolve and Back to tray are the window's
   writes on a send. A tray write also carries the signed-in
   assertion (server-token-listener.ts). The send and its delivery are not
   here: desktop main alone posts them, with the launch's app secret. */
export function trayStoreRequest(path: string, method: string): 'read' | 'write' | null {
  return TRAY_ROUTES.find((route) => route.method === method && route.pattern.test(path))?.kind ?? null;
}

const LINEAR_ROUTES = LIBRARY_LINEAR_ROUTES.map(({ method, path }) => ({ method, pattern: routePattern(path) }));

export function documentStoreRequest(path: string, method: string): 'read' | 'write' | null {
  if (LINEAR_ROUTES.some(route => route.method === method && route.pattern.test(path))) return method === 'GET' ? 'read' : 'write';
  const route = path.replace(/\/$/, '');
  if (method === 'GET' && [FACTORY_KIND_OF_WORK_PATH, FACTORY_DEFAULT_PICKS_PATH, FACTORY_START_PREFILL_PATH,
    FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH, FACTORY_STANDARDS_PATH, FACTORY_MEMORY_FOLDER_PATH].includes(route)) return 'read';
  if (method === 'GET' && /^\/api\/v1\/factory\/library\/(?:preferences|folder-tree|pages(?:\/[^/]+)?)\/?$/.test(path)) return 'read';
  if (method === 'PATCH' && /^\/api\/v1\/factory\/library\/preferences\/?$/.test(path)) return 'write';
  if (method === 'GET' && /^\/api\/v1\/factory\/library\/pages\/[^/]+\/versions(?:\/\d+)?\/?$/.test(path)) return 'read';
  if (method === 'GET' && /^\/api\/v1\/factory\/library\/pages\/[^/]+\/files\/.+$/.test(path)) return 'read';
  if (method === 'DELETE' && /^\/api\/v1\/factory\/library\/pages\/[^/]+\/?$/.test(path)) return 'write';
  if (method === 'POST' && /^\/api\/v1\/factory\/library\/pages\/actions(?:\/[^/]+\/undo)?\/?$/.test(path)) return 'write';
  if (method === 'POST' && /^\/api\/v1\/factory\/library\/pages\/[^/]+\/(?:read|unread|restore|delete|file|images|versions|versions\/\d+\/restore)\/?$/.test(path)) return 'write';
  /* An image stored where no page exists yet goes to the project's Library
     folder in the store that supplied the project. */
  if (method === 'POST' && /^\/api\/v1\/factory\/library\/projects\/[^/]+\/images\/?$/.test(path)) return 'write';
  if (method === 'POST' && isLibraryCreatePath(path)) return 'write';
  return trayStoreRequest(path, method);
}
