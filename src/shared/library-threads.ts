/** Paths mirrored by cowork.factory.contract. */
export const FACTORY_LIBRARY_THREADS_PATH = '/api/v1/factory/library/pages/{page_id}/threads';
export const FACTORY_LIBRARY_THREAD_PATH = FACTORY_LIBRARY_THREADS_PATH + '/{thread_id}';

export function libraryThreadsPath(pageId: string, threadId?: string): string {
  const path = threadId === undefined ? FACTORY_LIBRARY_THREADS_PATH : FACTORY_LIBRARY_THREAD_PATH.replace('{thread_id}', encodeURIComponent(threadId));
  return path.replace('{page_id}', encodeURIComponent(pageId));
}
