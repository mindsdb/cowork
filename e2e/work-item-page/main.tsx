/* Test-only entry: the work item page boards' fixture
   (visual-fixtures/factory-work-items.tsx), so Playwright can measure the
   page's halves, cards and rows, which jsdom can't lay out. `?scene` names
   the board's scene, as the fixture reads it. The window's saved language
   (`cowork.language` in localStorage) loads before the fixture draws, as the
   app's own entry waits for it. */
import { whenI18nReady } from '../../src/renderer/lib/i18n';

await whenI18nReady();
await import('../../src/renderer/visual-fixtures/factory-work-items');
