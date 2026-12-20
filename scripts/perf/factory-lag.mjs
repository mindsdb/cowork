// factory-lag.mjs <debug port> <label> [runs] [only,actions]
// Times each Factory action in a running Cowork window over its debugging
// port, and writes one JSON file of results to perf-results/<label>.json.
//
// For each action it records, from the input event to the first paint after
// the screen shows the action's result:
//   - interaction: the Event Timing duration of the click or key, which is
//     input to the next paint, as INP measures it;
//   - settled: input to the paint after the action's result shows, which
//     covers work the click starts and later frames;
//   - long tasks over 50 ms in that span, and the JavaScript functions with
//     the most self time in a CPU profile of the first run;
//   - landed, for an action that goes on after its first answer, such as
//     Start opening the new agent's page: click to that page, in ms.
// With STANDIN_DIR set, each Start's cleanup also stops the stand-in agents
// (standin-claude.mjs) that the Start launched, so later runs keep the load.
// The window must show Factory on the project to measure.
/* global document, requestAnimationFrame, window -- page.evaluate runs these in the window. */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { connect } from './drive.mjs';
import { topFunctions } from './profile.mjs';

const [port, label, runsText = '5', onlyText = ''] = process.argv.slice(2);
const runs = Number(runsText);
const only = new Set(onlyText.split(',').filter(Boolean));
/* Actions to leave out, such as Start on a project whose Start stops at its checks. */
const skip = new Set((process.env.LAG_SKIP ?? '').split(',').filter(Boolean));
const { browser, page } = await connect(port);
page.setDefaultTimeout(5000);
const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 200 });

async function arm() {
  await page.evaluate(() => {
    const record = { events: [], longTasks: [], armedAt: performance.now() };
    window.__lag = record;
    record.observers = [
      new PerformanceObserver(list => { for (const entry of list.getEntries()) record.events.push({ name: entry.name, start: entry.startTime, duration: entry.duration, processing: entry.processingEnd - entry.processingStart }); }),
      new PerformanceObserver(list => { for (const entry of list.getEntries()) record.longTasks.push({ start: entry.startTime, duration: entry.duration }); }),
    ];
    record.observers[0].observe({ type: 'event', durationThreshold: 16 });
    /* Event Timing reports only events of 16 ms or more, so the input's own
       time comes from its event: its timeStamp is when the input happened,
       before any wait in the queue. */
    record.input = event => { if (record.inputAt === undefined && event.isTrusted) record.inputAt = event.timeStamp; };
    for (const type of ['pointerdown', 'keydown', 'beforeinput']) window.addEventListener(type, record.input, { capture: true });
    record.observers[1].observe({ type: 'longtask' });
  });
}

async function collect() {
  return page.evaluate(async () => {
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const painted = performance.now();
    const record = window.__lag;
    for (const observer of record.observers) {
      for (const entry of observer.takeRecords()) {
        if (entry.entryType === 'longtask') record.longTasks.push({ start: entry.startTime, duration: entry.duration });
        else record.events.push({ name: entry.name, start: entry.startTime, duration: entry.duration, processing: entry.processingEnd - entry.processingStart });
      }
      observer.disconnect();
    }
    const inputs = record.events.filter(entry => ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup', 'input', 'beforeinput', 'paste'].includes(entry.name));
    for (const type of ['pointerdown', 'keydown', 'beforeinput']) window.removeEventListener(type, record.input, { capture: true });
    const inputAt = Math.min(record.inputAt ?? Infinity, ...inputs.map(entry => entry.start));
    if (inputAt === Infinity) throw new Error('no input reached the window');
    return {
      interaction: inputs.length ? Math.max(...inputs.map(entry => entry.duration)) : null,
      settled: painted - inputAt,
      // A task already running when the input came delays it too.
      longTasks: record.longTasks.filter(task => task.start + task.duration >= inputAt).map(task => Math.round(task.duration)),
    };
  });
}


const pill = text => page.locator('button:visible').filter({ hasText: text }).first();
const option = name => page.getByRole('option').filter({ hasText: new RegExp(`^${name}`) }).first();
const settle = ms => page.waitForTimeout(ms);
const escape = async () => {
  for (let i = 0; i < 3 && await page.locator('[role=listbox]:visible,[role=menu]:visible,[role=dialog]:visible').count(); i += 1) { await page.keyboard.press('Escape'); await settle(200); }
};

const SIDECAR = process.env.LAG_SIDECAR ?? 'http://127.0.0.1:26867';
const PROJECT = process.env.LAG_PROJECT ?? 'mindsdb';
/* The project the switcher at the sidebar's foot shows. */
const switcher = () => page.locator('[data-factory-project-switcher]:visible').first();
const shownProject = () => switcher().innerText().then(text => text.replace(/^.\n/, '').trim());
async function ensureProject() {
  if ((await shownProject()) === PROJECT) return true;
  await switcher().click();
  await page.locator('[role=menuitem]:visible').filter({ hasText: new RegExp(`^.?${PROJECT}\\d*$`) }).first().click();
  await settle(1500);
  return false;
}
const LONG_ITEM = process.env.LAG_LONG_ITEM ?? 'Long description sample';
const navItem = name => page.locator(':is(button, a):visible').filter({ hasText: new RegExp(`^${name}`) }).first();
const nav = name => navItem(name).click();
/* The page has answered when its crumb names it and, when given, a visible
   element of its content shows (with at least minText characters). Hidden
   kept views stay mounted, so only visible elements count. */
/* Stops the stand-in agents of these Factory sessions: those whose pid file
   is in STANDIN_DIR and whose command line names the session's folder. */
function stopStandins(sessions) {
  const folder = process.env.STANDIN_DIR;
  if (!folder || !sessions.length) return;
  for (const name of readdirSync(folder).filter(name => /^\d+\.json$/.test(name))) {
    const pid = Number(name.slice(0, -5));
    let command = '';
    try { command = execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }); } catch { continue; }
    if (sessions.some(session => command.includes(`/sessions/${session}/`))) {
      try { process.kill(pid, 'SIGTERM'); } catch { /* it already ended */ }
    }
  }
}

const shows = (crumb, content = null, minText = 0, timeout = undefined) => page.waitForFunction(([crumb, content, minText]) => {
  const here = [...document.querySelectorAll('.factory-workspace__crumb-here')].some(el => el.checkVisibility() && el.textContent.includes(crumb));
  if (!here || !content) return here;
  return [...document.querySelectorAll(content)].some(el => el.checkVisibility() && el.textContent.length >= minText);
}, [crumb, content, minText], { timeout });

/* Opens "Run n"'s agent on its Terminal tab: the sidebar row leads to the
   work item or straight to its running agent. */
async function openTerminal(n) {
  await page.locator(':visible').filter({ hasText: new RegExp(`^Run ${n}:`) }).last().click();
  await settle(1000);
  const terminal = page.locator('button:visible, [role=tab]:visible').filter({ hasText: /^Terminal$/ });
  if (!(await terminal.count())) {
    await page.locator('button:visible, a:visible, [role=button]:visible').filter({ hasText: /^Plan/ }).first().click();
    await settle(1000);
  }
  await terminal.first().click();
  await settle(500);
}

/* Each action: what to do first, unmeasured (setup), the measured input,
   and what shows when it has answered (done). The input is a raw mouse click
   at the center of target, found before the measurement starts, or act for
   any other input. A locator's click waits in the page until the element is
   stable, which lines it up after a long task ends; a raw click lands
   whenever it comes, as a person's does, so each one comes at a random
   moment up to 1.5 s after the setup. */
const ACTIONS = [
  { name: 'kind menu: open', target: () => pill('Kind:'), done: () => page.locator('[role=listbox]:visible').first().waitFor(), after: escape },
  { name: 'kind menu: pick Small fix', setup: () => pill('Kind:').click(), target: () => option('Small fix'), done: () => pill('Kind: Small fix').waitFor() },
  { name: 'kind menu: pick Feature', setup: () => pill('Kind:').click(), target: () => option('Feature'), done: () => pill('Kind: Feature').waitFor() },
  { name: 'mode menu: open', target: () => pill('Mode:'), done: () => page.locator('[role=listbox]:visible,[role=menu]:visible,[role=dialog]:visible').first().waitFor(), after: escape },
  { name: 'model menu: open', target: () => pill('Opus'), done: () => page.locator('[role=listbox]:visible,[role=menu]:visible,[role=dialog]:visible').first().waitFor(), after: escape },
  { name: 'effort menu: open', target: () => pill(/^(Low|Medium|High|Extra high|Max)$/), done: () => page.locator('[role=listbox]:visible,[role=menu]:visible,[role=dialog]:visible').first().waitFor(), after: escape },
  {
    name: 'paste a Linear URL',
    setup: async () => { const box = page.locator('[contenteditable=true]:visible, textarea:visible').first(); await box.click(); await page.keyboard.press('Meta+A'); await page.keyboard.press('Backspace'); },
    act: () => page.keyboard.insertText('https://linear.app/example/issue/ENG-1/an-example-ticket '),
    // Without a Linear connection the prefill answers with its notice.
    done: () => page.getByText(/Linear isn.t connected|ENG-1 ·/).first().waitFor(),
    after: async () => { await page.keyboard.press('Meta+A'); await page.keyboard.press('Backspace'); },
  },
  {
    // Each run makes a draft work item; the after step drops it again.
    name: 'press Start',
    setup: async () => { const box = page.locator('textarea:visible').first(); await box.click(); await box.fill(`Perf start ${Date.now()}`); },
    target: () => page.locator('button:visible').filter({ hasText: /^Start\s*⌘/ }).first(),
    /* Start answers once the new work item's row shows; it then prepares the
       first agent's folders and opens its page. */
    done: () => page.locator('.factory-sidebar__item-title:visible').filter({ hasText: /^Perf start/ }).first().waitFor(),
    then: () => page.waitForFunction(() => [...document.querySelectorAll('.factory-workspace__crumb')]
      .some(crumb => crumb.checkVisibility() && crumb.textContent.includes('Perf start')), null, { timeout: 60_000 }),
    after: async () => {
      const sessions = await page.evaluate(async origin => {
        const state = await (await fetch(`${origin}/api/v1/factory/state`)).json();
        const items = new Set(state.work_items.filter(item => item.title.startsWith('Perf start')).map(item => item.id));
        return state.sessions.filter(session => items.has(session.work_item_id)).map(session => session.session_id);
      }, SIDECAR);
      stopStandins(sessions);
      await page.evaluate(async origin => {
        const state = await (await fetch(`${origin}/api/v1/factory/state`)).json();
        for (const item of state.work_items.filter(item => item.title.startsWith('Perf start') && item.state !== 'dropped')) {
          /* A drop answers with a confirmation first; the second call drops the branches too. */
          const drop = body => fetch(`${origin}/api/v1/factory/work-items/${item.id}/drop`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          }).then(response => response.json());
          const operation_id = crypto.randomUUID();
          const first = await drop({ operation_id });
          if (first.needs_confirm) await drop({ operation_id, confirm: true, confirmation_token: first.confirmation_token, keep_branches: false });
        }
      }, SIDECAR);
      await nav('Start work');
      await pill('Kind:').waitFor();
    },
  },
  { name: 'go to Inbox', target: () => navItem('Inbox'), done: () => shows('Inbox', '[data-index]') },
  { name: 'go to Agents', target: () => navItem('Agents'), done: () => shows('Agents') },
  {
    name: 'go to Library',
    target: () => navItem('Library'),
    /* The list's rows, or its empty state on a project with no pages. */
    done: () => Promise.race([shows('Library', '.factory-library-row'), page.getByText('No pages yet.', { exact: true }).waitFor()]),
  },
  {
    name: 'open the long work item',
    target: () => page.locator(':is(button, a, [role=button], [data-index]):visible').filter({ hasText: LONG_ITEM }).first(),
    done: () => shows(LONG_ITEM, '.markdown-content', 2000),
  },
  {
    // Back from a work item to an agent's open terminal, as a user who checks
    // between the two does. The terminal shows the agent's live output.
    name: 'back to an agent terminal',
    setup: async () => {
      await openTerminal(1);
      await page.locator(':is(button, a, [role=button], [data-index]):visible').filter({ hasText: LONG_ITEM }).first().click();
      await shows(LONG_ITEM, '.markdown-content', 2000);
    },
    target: () => page.getByRole('button', { name: 'Back', exact: true }),
    done: () => shows('Plan', '.xterm'),
  },
  { name: 'forward to the work item', setup: async () => { if (await page.locator('.factory-workspace__crumb-here:visible').filter({ hasText: LONG_ITEM }).count()) await page.getByRole('button', { name: 'Back', exact: true }).click(); await shows('Plan', '.xterm'); }, target: () => page.getByRole('button', { name: 'Forward', exact: true }), done: () => shows(LONG_ITEM, '.markdown-content', 2000) },
  { name: 'back to Start work', target: () => navItem('Start work'), done: () => pill('Kind:').waitFor() },
];

await nav('Start work');
await pill('Kind:').waitFor();
const results = {};
for (const action of ACTIONS) {
  if ((only.size && !only.has(action.name)) || skip.has(action.name)) continue;
  results[action.name] = [];
  for (let run = 0; run < runs; run += 1) {
    try {
      if (action.setup) { await action.setup(); await settle(400); }
      if (action.target) await action.target().scrollIntoViewIfNeeded();
      const box = action.target ? await action.target().boundingBox() : null;
      if (action.target && !box) throw new Error('target not on screen');
      /* A layout change between here and the click could send it elsewhere,
         so the click must land on the target as it stands now. */
      if (box && !(await action.target().evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [box.x + box.width / 2, box.y + box.height / 2]))) throw new Error('target covered');
      await arm();
      if (run === 0) await cdp.send('Profiler.start');
      await new Promise(done => setTimeout(done, Math.random() * 1500));
      const clicked = Date.now();
      if (box) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      else await action.act();
      await action.done();
      const measured = await collect();
      if (action.then) { await action.then(); measured.landed = Date.now() - clicked; }
      if (run === 0) measured.profile = topFunctions((await cdp.send('Profiler.stop')).profile).lines;
      if (action.after) await action.after();
      if (!(await ensureProject())) throw new Error('misclick: the window left the project');
      results[action.name].push(measured);
    } catch (error) {
      if (run === 0) await cdp.send('Profiler.stop').catch(() => {});
      results[action.name].push({ error: String(error).slice(0, 200) });
      await escape().catch(() => {});
    }
    await settle(800);
  }
  const ok = results[action.name].filter(row => !row.error);
  const median = key => { const values = ok.map(row => row[key]).filter(value => value != null).sort((a, b) => a - b); return values.length ? Math.round(values[Math.floor(values.length / 2)]) : null; };
  console.log(`${action.name.padEnd(28)} interaction ${String(median('interaction')).padStart(5)} ms  settled ${String(median('settled')).padStart(5)} ms  long tasks ${JSON.stringify(ok.map(row => row.longTasks))}${median('landed') !== null ? `  landed ${median('landed')} ms` : ''}${ok.length < runs ? `  errors ${runs - ok.length}` : ''}`);
}

mkdirSync('perf-results', { recursive: true });
writeFileSync(`perf-results/${label}.json`, JSON.stringify(results, null, 1));
console.log(`wrote perf-results/${label}.json`);
await browser.close();
