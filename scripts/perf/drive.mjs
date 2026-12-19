// drive.mjs <debug port> <command> [args]: drives a running Cowork window over
// its Chromium debugging port, for a lag measurement run.
//   text [n]                 the window's text
//   shot <file>              a screenshot
//   click <text> [loose]     click the first element with that text
//   clickrole <role> <name>  click by role and accessible name
//   clicksel <selector>      click by CSS selector
//   fill <selector> <value>  fill an input
//   eval <js>                evaluate in the page and print the JSON
/* global document -- page.evaluate runs these in the window. */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(fileURLToPath(new URL('../../package.json', import.meta.url)));
const { chromium } = require('@playwright/test');

export async function connect(port) {
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const pages = browser.contexts().flatMap(context => context.pages())
    .filter(page => !page.url().startsWith('devtools://') && !page.url().includes('notification'));
  const page = pages.find(candidate => candidate.url().includes('index.html')) ?? pages[0];
  if (!page) throw new Error('no window');
  return { browser, page };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [port, command, ...args] = process.argv.slice(2);
  const { browser, page } = await connect(port);
  try {
    if (command === 'text') console.log((await page.evaluate(() => document.body.innerText)).slice(0, Number(args[0] ?? 2500)));
    else if (command === 'shot') { await page.screenshot({ path: args[0] }); console.log('saved', args[0]); }
    else if (command === 'click') { await page.getByText(args[0], { exact: args[1] !== 'loose' }).first().click({ timeout: 8000 }); console.log('clicked', args[0]); }
    else if (command === 'clickrole') { await page.getByRole(args[0], { name: args[1] }).first().click({ timeout: 8000 }); console.log('clicked', args[1]); }
    else if (command === 'clicksel') { await page.locator(args[0]).first().click({ timeout: 8000 }); console.log('clicked', args[0]); }
    else if (command === 'fill') { await page.locator(args[0]).first().fill(args[1], { timeout: 8000 }); console.log('filled', args[0]); }
    else if (command === 'eval') console.log(JSON.stringify(await page.evaluate(args[0]), null, 1)?.slice(0, 6000));
    else if (command === 'url') console.log(page.url());
    else throw new Error(`unknown command ${command}`);
  } finally {
    await browser.close();
  }
}
