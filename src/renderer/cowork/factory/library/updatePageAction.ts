import { libraryMarkdownAddress } from '../../components/markdown/markdownReader';
import type { MenuItem } from '../../components/ui/Menu';
import type { Translate } from '../inbox/inboxLabels';
import { requestPageUpdate, type PageUpdateTarget } from '../start/pageUpdateStart';
import { canUpdateWithAgent, type PageSummary } from './pages';

export function pageUpdateTarget(page: Pick<PageSummary, 'page_id' | 'project_id' | 'title'>): PageUpdateTarget {
  return { pageId: page.page_id, projectId: page.project_id, address: libraryMarkdownAddress(page.page_id, page.title) };
}

/* "Update it with an agent" for a page an agent may update, and nothing for
   any other page. Its click opens the Start box and sends nothing. `t` reads
   the factoryLibrary namespace. */
export function updatePageItems(page: PageSummary, t: Translate): MenuItem[] {
  if (!canUpdateWithAgent(page.kind)) return [];
  return [{ id: 'update-with-agent', label: t('actions.updateWithAgent'), onClick: () => requestPageUpdate(pageUpdateTarget(page)) }];
}
