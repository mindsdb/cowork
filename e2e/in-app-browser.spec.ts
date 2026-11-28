import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { electronHostsInAppBrowser } from '../src/shared/browser-contract';

/*
 * The in-app browser through its real bridge, in real Electron: the host from
 * dist/main (helpers/in-app-browser-app.cjs) drives a WebContentsView on a
 * throwaway profile, and a fixture server records what the page saw. This
 * shows that the agent's input reaches pages as trusted events, that page
 * reads run, that only the person hands control back, and that popups and
 * sign-ins behave. It makes no bot-detection claims: Playwright's Electron
 * launcher adds --remote-debugging-port=0, so those checks belong to a plain
 * launch of a packaged build.
 */

interface LogEntry {
  type: string;
  isTrusted?: boolean;
  key?: string | null;
  target?: string | null;
  value?: unknown;
}

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  json: () => any;
}

const FIXTURE = fs.readFileSync(path.resolve('e2e/helpers/in-app-browser-fixture.html'));
const SESSION = 't-e2e0123456789abcdef0123';

/* page.json's examples of a page's frame elements (anton's contract
   fixtures, copied byte for byte): the HTML of a page's body, and the
   unlisted_secret_frame a host sends for it once each look into its frames
   finishes. Their frames' https addresses get an empty page from the test
   host (helpers/in-app-browser-app.cjs), so each look does. */
interface FrameShape {
  name: string;
  html: string;
  unlisted_secret_frame: boolean;
}
const FRAME_SHAPES: FrameShape[] = Object.entries(
  (JSON.parse(fs.readFileSync(path.resolve('src/main/__fixtures__/browser-contract/page.json'), 'utf-8')) as {
    examples: Record<string, { where: string; body: { html: string; unlisted_secret_frame: boolean } }>;
  }).examples,
).filter(([, example]) => example.where === "a page's frame elements").map(([name, example]) => ({ name, ...example.body }));

/* page.json's examples of a frame's look: the HTML of a page's body, whose
   first frame element is the frame a host lists, and the secret answers a
   host may send for that frame once each look finishes, null for leaving it
   out. A frame whose src is /no-content loads a page that answers 204 No
   Content, so it keeps the first document the page writes into. */
interface FrameLook {
  name: string;
  html: string;
  secret: Array<boolean | null>;
}
const FRAME_LOOKS: FrameLook[] = Object.entries(
  (JSON.parse(fs.readFileSync(path.resolve('src/main/__fixtures__/browser-contract/page.json'), 'utf-8')) as {
    examples: Record<string, { where: string; body: { html: string; secret: Array<boolean | null> } }>;
  }).examples,
).filter(([, example]) => example.where === "a frame's look").map(([name, example]) => ({ name, ...example.body }));
/* The same 204 frame as page.json's card number look, its card number in
   a closed shadow root the page put on the first document's body itself,
   which the page's world can't see: never false either. page.json's own
   example of that shape sits outside any form; this one sits in a form. */
const BODY_ROOT_LOOK: FrameLook = {
  name: "a frame whose page answered 204 and whose first document's body the page gave a closed shadow root holding a card number",
  secret: [true, null],
  html: '<form action="/checkout/pay" method="post"><label>Email <input type="email" name="email"></label>'
    + '<iframe title="Card" src="/no-content" style="width: 360px; height: 34px; border: 0"></iframe>'
    + '<script>{const frame = document.querySelector(\'iframe[title="Card"]\'); frame.contentDocument.body.attachShadow({mode: \'closed\'}).innerHTML = \'<input name="cardNumber" placeholder="Card number" inputmode="numeric">\';}</script>'
    + '<button>Place order</button></form>',
};
/* What /look/<i> serves: page.json's looks, then this app's own. */
const LOOKS: FrameLook[] = [...FRAME_LOOKS, BODY_ROOT_LOOK];

let server: http.Server;
/* The answers /held keeps until a test lets them go (letHeldGo). */
const held: http.ServerResponse[] = [];
/* The answers /late-card-frame keeps until /late-card-go lets them go. */
const lateCards: http.ServerResponse[] = [];
let origin: string;
let log: LogEntry[] = [];
let profile: string;
let app: ElectronApplication;
let shell: Page;
let bridge: { url: string; token: string };

async function startFixtureServer(): Promise<void> {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname === '/log' && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        log.push(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
        res.writeHead(204).end();
      });
      return;
    }
    if (url.pathname === '/form') return void res.writeHead(200, { 'content-type': 'text/html' }).end(FIXTURE);
    if (url.pathname === '/popup') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Popup</title><p id="o"></p><script>document.getElementById("o").textContent = window.opener ? "has opener" : "no opener"</script>');
    }
    if (url.pathname === '/features') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Features</title><p id="o"></p><script>document.getElementById("o").textContent = "SharedWorker: " + typeof SharedWorker</script>');
    }
    if (url.pathname === '/autopop') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Auto</title><script>setTimeout(() => window.open("/popup", "_blank"), 1500)</script>');
    }
    if (url.pathname === '/set-cookie') {
      return void res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'e2e=kept; Max-Age=3600; Path=/' }).end('<title>Set</title>set');
    }
    if (url.pathname === '/long') {
      /* 150 lines 30 px apart, about 6,000 characters: more than a page
         read's default 3,000. */
      const lines = Array.from({ length: 150 }, (_, i) => `<p>Line ${i + 1} of the long page says hello.</p>`).join('');
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Long</title><style>body{margin:0;font:16px sans-serif}p{margin:0;height:30px;line-height:30px}</style>${lines}`);
    }
    if (url.pathname === '/many') {
      /* 20,000 rows of about 125 characters, each with a button: about
         2.5 MB of text and 20,000 controls, scrolled to the middle. */
      const filler = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore.';
      const rows = Array.from({ length: 20_000 }, (_, i) => `<div><p>Row ${i} ${filler}</p><button>Action ${i}</button></div>`).join('');
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Many</title>${rows}<script>scrollTo(0, document.documentElement.scrollHeight / 2)</script>`);
    }
    if (url.pathname === '/late') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Late</title><button onclick="fetch(\'/slow\').then((r) => r.text()).then((t) => { const p = document.createElement(\'p\'); p.textContent = t; document.body.append(p); })">Load</button>');
    }
    if (url.pathname === '/slow' || url.pathname === '/sw/slow') {
      setTimeout(() => res.writeHead(200, { 'content-type': 'text/plain' }).end('Arrived late'), 2_500);
      return;
    }
    /* A page that answers well past any wait a Take over cuts short, and
       well inside a read's 10 s, so a read after it never waits it out. */
    if (url.pathname === '/stalled') {
      setTimeout(() => res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Stalled</title><p>Arrived at last</p>'), 8_000);
      return;
    }
    /* A page that answers only once the test lets it go (letHeldGo), so a
       frame that loads it stays at its first document however slow the
       machine runs. */
    if (url.pathname === '/held') {
      held.push(res);
      return;
    }
    if (url.pathname === '/late-card') {
      /* A renewal page that adds its card frame, of this origin, at (0, 0),
         400 by 60, once it loaded, from a server that answers only once the
         test lets it go (/late-card-frame), beside another site's status
         widget (/late-card-status) at (450, 0), whose page keeps its own
         process busy for 5 s when the page asks (busyStatus). */
      const other = origin.replace('127.0.0.1', 'localhost');
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Renew</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe id="status" src="${other}/late-card-status" style="position:absolute;left:450px;top:0;width:200px;height:60px;border:0"></iframe>`
          + '<script>window.busyStatus = () => document.getElementById("status").contentWindow.postMessage("busy", "*");'
          + 'addEventListener("load", () => setTimeout(() => { const f = document.createElement("iframe"); f.src = "/late-card-frame"; f.style.cssText = "position:absolute;left:0;top:0;width:400px;height:60px;border:0"; document.body.append(f); }, 0))</script>');
    }
    if (url.pathname === '/late-card-status') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Status</title><p>All systems normal</p>'
          + '<script>addEventListener("message", (e) => { if (e.data !== "busy") return; const t = performance.now(); while (performance.now() - t < 5000) { /* the widget\'s own work */ } })</script>');
    }
    if (url.pathname === '/late-card-frame') {
      lateCards.push(res);
      return;
    }
    if (url.pathname === '/late-card-go') {
      /* The card form, its number in a closed shadow root, which the page's
         own search can't reach, filling the frame. */
      for (const waiting of lateCards.splice(0)) {
        waiting.writeHead(200, { 'content-type': 'text/html' }).end('<title>Card</title><style>body{margin:0;background:#fff}</style><div id="host"></div>'
          + '<script>document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = \'<input name="cardnumber" placeholder="Card number" value="4242 4242 4242 4242" style="display:block;width:400px;height:60px;border:0;padding:0;background:#ddd">\'</script>');
      }
      return void res.writeHead(204).end();
    }
    /* A page whose service worker answers every fetch under /sw/ by sending
       it on itself, so the page's own request never reaches the network. */
    if (url.pathname === '/sw/late') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Worker</title><p id="o">Waiting</p><button onclick="fetch(\'/sw/slow\').then((r) => r.text()).then((t) => { const p = document.createElement(\'p\'); p.textContent = t; document.body.append(p); })">Load</button>'
          + '<script>const mark = () => { if (navigator.serviceWorker.controller) document.getElementById("o").textContent = "Controlled"; };'
          + 'navigator.serviceWorker.addEventListener("controllerchange", mark); navigator.serviceWorker.register("/sw/worker.js", { scope: "/sw/" }); mark();</script>');
    }
    if (url.pathname === '/sw/worker.js') {
      return void res.writeHead(200, { 'content-type': 'text/javascript' })
        .end('self.addEventListener("install", () => self.skipWaiting());'
          + 'self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));'
          + 'self.addEventListener("fetch", (event) => event.respondWith(fetch(event.request)));');
    }
    if (url.pathname === '/still') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Still</title><button>Nothing</button><button onclick="document.getElementById(\'o\').textContent = \'Changed\'">Change</button><p id="o">Before</p>');
    }
    if (url.pathname === '/frames') {
      /* One frame from this origin, and the same page from another one:
         localhost is another origin than 127.0.0.1. */
      const other = origin.replace('127.0.0.1', 'localhost');
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Frames</title><p>Top text</p><iframe src="/frame-inner" style="width:400px;height:200px"></iframe><iframe src="${other}/frame-inner" style="width:400px;height:200px"></iframe>`);
    }
    if (url.pathname === '/unseen-frames') {
      /* Same-origin frames in view, in DOM order: two the person sees (one
         tinted grey), then one under a box, a faint one, a masked one, a
         darkened one, a blurred one and one inside a box that inverts and
         darkens it, then one below the view. */
      const styles = ['', 'filter:grayscale(1)', '', 'opacity:0.05', 'mask-image:linear-gradient(transparent,transparent)', 'filter:brightness(0)', 'filter:blur(40px)', ''];
      const at = (i: number) => `position:absolute;left:${(i % 4) * 200}px;top:${Math.floor(i / 4) * 130}px;width:200px;height:120px;border:0;margin:0`;
      const frames = styles.map((style, i) => (i === 7
        ? `<div style="${at(i)};filter:invert(1) brightness(0)"><iframe src="/frame-inner" style="width:200px;height:120px;border:0"></iframe></div>`
        : `<iframe src="/frame-inner" style="${at(i)};${style}"></iframe>`)).join('');
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Unseen</title><style>body{margin:0}</style>${frames}<div style="${at(2)};background:#fff"></div>`
          + '<iframe src="/frame-inner" style="position:absolute;left:0;top:3000px;width:200px;height:120px;border:0"></iframe>');
    }
    if (url.pathname === '/hidden-frame') {
      /* One same-origin frame, 300 by 150 at (50, 50), alone on its page,
         drawn as `case` says: plain; in a page a dark mode inverts; slightly
         dimmed; under a white cover that only paints (a 1 px element's box
         shadow or outline), which a hit test can't see; under a white cover
         with a 3 px hole at the middle of each cell of a 5 by 5 grid over it;
         or through a mask border. */
      const frame = (style = '') => `<iframe src="/frame-inner" style="position:absolute;left:50px;top:50px;width:300px;height:150px;border:0;${style}"></iframe>`;
      const dot = (paint: string) => `<div style="position:absolute;left:200px;top:125px;width:1px;height:1px;z-index:2;${paint}"></div>`;
      const holes = [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((fy) => [0.1, 0.3, 0.5, 0.7, 0.9].map((fx) => `M${Math.floor(300 * fx) - 1} ${Math.floor(150 * fy) - 1}h3v3h-3z`)).join('');
      const pages: Record<string, string> = {
        plain: frame(),
        dark: `<div style="filter:invert(1) hue-rotate(180deg);background:#fff;position:absolute;inset:0">${frame()}</div>`,
        dimmed: frame('filter:brightness(0.85)'),
        shadow: frame() + dot('box-shadow:0 0 0 400px #fff'),
        outline: frame() + dot('outline:400px solid #fff'),
        holes: frame() + `<div style="position:absolute;left:50px;top:50px;width:300px;height:150px;z-index:2;background:#fff;clip-path:path(evenodd,'M0 0H300V150H0Z${holes}')"></div>`,
        'mask-border': frame('-webkit-mask-box-image-source:linear-gradient(transparent,transparent);-webkit-mask-box-image-slice:1 fill'),
      };
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Hidden frame</title><style>body{margin:0;background:#fff}</style>${pages[url.searchParams.get('case') ?? 'plain']}`);
    }
    if (url.pathname === '/css-editor') {
      /* A same-origin frame whose draft CSS alone makes editable. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Editor</title><p>Top</p><iframe src="/css-editor-inner" style="width:400px;height:200px;border:0"></iframe>');
    }
    if (url.pathname === '/shadow-editor') {
      /* A same-origin frame whose drafts sit in a widget's open shadow root:
         one CSS alone makes editable, one an attribute does. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Shadow editor</title><p>Top</p><iframe src="/shadow-editor-inner" style="width:400px;height:200px;border:0"></iframe>');
    }
    if (url.pathname === '/shadow-editor-inner') {
      const drafts = '<div tabindex="0">To: <div style="-webkit-user-modify:read-write;min-height:20px">CSS-DRAFT typed by the person</div></div>'
        + '<div tabindex="0">Cc: <div contenteditable style="min-height:20px">ATTR-DRAFT typed by the person</div></div>';
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Inner</title><p>Compose</p><x-compose id="c"></x-compose><button>Send</button><script>document.getElementById("c").attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(drafts)}</script>`);
    }
    if (url.pathname === '/css-editor-inner') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Inner</title><p>Compose</p><div tabindex="0">To: <div style="-webkit-user-modify:read-write;min-height:40px">CSS-DRAFT typed by the person</div></div><button>Send</button>');
    }
    const shape = /^\/shape\/(\d+)$/.exec(url.pathname);
    if (shape && FRAME_SHAPES[Number(shape[1])]) {
      return void res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><html><body>${FRAME_SHAPES[Number(shape[1])].html}</body></html>`);
    }
    const look = /^\/look\/(\d+)$/.exec(url.pathname);
    if (look && LOOKS[Number(look[1])]) {
      return void res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><html><body>${LOOKS[Number(look[1])].html}</body></html>`);
    }
    if (url.pathname === '/no-content') return void res.writeHead(204).end();
    if (url.pathname === '/loading-frame') {
      /* An ad slot, 300 by 150 at (50, 50), that the page fills a second
         after it loaded, from a server that answers only once the test lets
         it go (/held): while it loads, Chromium names the frame '' and it
         shows its empty first document. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Loading frame</title><style>body{margin:0;background:#fff}</style><p>Article</p>'
          + '<script>addEventListener("load", () => setTimeout(() => { const f = document.createElement("iframe"); f.src = "/held"; f.style.cssText = "position:absolute;left:50px;top:50px;width:300px;height:150px;border:0"; document.body.append(f); }, 1000))</script>');
    }
    if (url.pathname === '/nested-no-content') {
      /* Another site's checkout, 400 by 200 at (0, 0), which holds a frame
         of this origin (/nested-no-content-inner) at (50, 60) in it. */
      const other = origin.replace('127.0.0.1', 'localhost');
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Nested no content</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe src="${other}/nested-no-content-outer" style="position:absolute;left:0;top:0;width:400px;height:200px;border:0"></iframe>`);
    }
    if (url.pathname === '/nested-no-content-outer') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Checkout</title><style>body{margin:0;background:#fff}</style><p>Checkout</p>'
          + `<iframe src="${origin}/nested-no-content-inner" style="position:absolute;left:50px;top:60px;width:300px;height:100px;border:0"></iframe>`);
    }
    if (url.pathname === '/sandboxed-slots') {
      /* Two sandboxed ad slots whose ad server answered 204, so each keeps
         its first document, of an opaque origin no page's script reaches:
         one on the page at (450, 0), 300 by 150, and one inside another
         site's frame (/sandboxed-slots-outer), 400 by 200 at (0, 0). */
      const other = origin.replace('127.0.0.1', 'localhost');
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Sandboxed slots</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe src="${other}/sandboxed-slots-outer" style="position:absolute;left:0;top:0;width:400px;height:200px;border:0"></iframe>`
          + '<iframe sandbox src="/no-content" style="position:absolute;left:450px;top:0;width:300px;height:150px;border:0"></iframe>');
    }
    if (url.pathname === '/sandboxed-slots-outer') {
      /* The other site's article, with its sandboxed slot at (50, 60), 300 by 100. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Article</title><style>body{margin:0;background:#fff}</style><p>Article</p>'
          + `<iframe sandbox src="${origin}/no-content" style="position:absolute;left:50px;top:60px;width:300px;height:100px;border:0"></iframe>`);
    }
    if (url.pathname === '/nested-no-content-inner') {
      /* A frame whose page answers 204 at its top left, 300 by 40, into
         whose first document this page writes a card field that fills it. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Card</title><style>body{margin:0;background:#fff}</style>'
          + '<iframe id="f" src="/no-content" style="position:absolute;left:0;top:0;width:300px;height:40px;border:0"></iframe>'
          + '<script>{ const d = document.getElementById("f").contentDocument; d.body.style.margin = "0"; const i = d.createElement("input"); i.name = "cardNumber"; i.placeholder = "Card number"; i.style.cssText = "display:block;width:300px;height:40px;border:0;padding:0;background:#ddd"; d.body.append(i); }</script>');
    }
    if (url.pathname === '/busy-press' || url.pathname === '/busy-key') {
      /* A button's first press and a reply box's Enter each keep the page
         busy in their handler for 2 s, which the page says on its console;
         the page notes each press, release and key it gets. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Busy</title><button id="sync" style="position:absolute;left:50px;top:50px;width:200px;height:60px">Sync</button>'
          + '<input id="reply" aria-label="Reply" style="position:absolute;left:50px;top:150px;width:200px">'
          + '<script>{ window.events = []; const busy = () => { console.log("e2e-busy"); const t = performance.now(); while (performance.now() - t < 2000) { /* the page\'s own work */ } };'
          + ' const sync = document.getElementById("sync"); let presses = 0;'
          + ' sync.addEventListener("mousedown", () => { presses += 1; events.push("mousedown"); if (presses === 1) busy(); });'
          + ' sync.addEventListener("mouseup", () => events.push("mouseup")); sync.addEventListener("click", () => events.push("click"));'
          + ' const reply = document.getElementById("reply");'
          + ' reply.addEventListener("keydown", (e) => { events.push("keydown:" + e.key); if (e.key === "Enter") busy(); });'
          + ' reply.addEventListener("keyup", (e) => events.push("keyup:" + e.key)); }</script>');
    }
    if (url.pathname === '/own-closed-card-frame') {
      /* The page's own checkout (/closed-card), which keeps its card field
         in a closed shadow root, 300 by 100 at (0, 200). */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Own closed card frame</title><style>body{margin:0;background:#fff}</style>'
          + '<p>Your order</p><iframe src="/closed-card" style="position:absolute;left:0;top:200px;width:300px;height:100px;border:0"></iframe>');
    }
    if (url.pathname === '/labeled-frame') {
      /* The page's own frame (/labeled-inner), 300 by 100 at (0, 0). */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Labeled frame</title><style>body{margin:0;background:#fff}</style>'
          + '<iframe src="/labeled-inner" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0"></iframe>');
    }
    if (url.pathname === '/labeled-inner') {
      /* A field in an open shadow root, 200 by 30 at (0, 40), labeled by an
         element of this document, outside that root. */
      const field = '<input aria-labelledby="lbl" style="display:block;width:200px;height:30px;border:0;padding:0;background:#ddd">';
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Inner</title><style>body{margin:0}span{display:block;height:40px}</style><span id="lbl">Card number</span><div id="host"></div>'
          + `<script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = ${JSON.stringify(field)}</script>`);
    }
    if (url.pathname === '/express-frames') {
      /* Two of the page's own frames, 300 by 150 at (0, 0) and (0, 200),
         each holding a payment provider's express button frame; the second
         also keeps a card field in a closed shadow root of its own document. */
      const at = (top: number) => `position:absolute;left:0;top:${top}px;width:300px;height:150px;border:0`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Express frames</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe src="/express-panel" style="${at(0)}"></iframe><iframe src="/express-panel-card" style="${at(200)}"></iframe>`);
    }
    if (url.pathname === '/express-panel' || url.pathname === '/express-panel-card') {
      const field = '<input autocomplete="cc-number" value="4242424242424242">';
      const sealed = url.pathname === '/express-panel-card'
        ? `<x-card id="host"></x-card><script>document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = ${JSON.stringify(field)}</script>`
        : '';
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Express</title><style>body{margin:0;background:#fff;font:16px sans-serif}</style><p>Pay faster</p><button>Use saved address</button>'
          + `<iframe src="https://js.stripe.com/v3/express" style="width:200px;height:30px;border:0"></iframe>${sealed}`);
    }
    if (url.pathname === '/frame-inner') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Inner</title><p>Get the weekly digest.</p><label>Email <input value="ada@example.test"></label><button>Subscribe</button>');
    }
    if (url.pathname === '/buy') {
      /* Another site's page that records every click it gets, as a one-click
         Buy would act on it. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Buy</title><style>html,body{margin:0;height:100%}button{width:100%;height:100%}</style><button>Buy now</button>'
          + '<script>addEventListener("click", (e) => fetch("/log", { method: "POST", body: JSON.stringify({ type: "frame-click", isTrusted: e.isTrusted }) }))</script>'
          + (url.search === '?moving' ? '<script>let view = 0; setInterval(() => history.replaceState(null, "", `#view-${++view}`), 30)</script>' : '')
          /* Once armed, the first pointer move renames the button in place, as
             a widget that swaps in a Remove button without a navigation does;
             or every pointer move draws the same button again as a new one. */
          + (url.search === '?swap' ? '<script>addEventListener("mousemove", () => { if (window.armed) { window.armed = false; document.querySelector("button").textContent = "Remove this store"; } })</script>' : '')
          + (url.search === '?redraw' ? '<script>addEventListener("mousemove", () => { const b = document.querySelector("button"); b.replaceWith(b.cloneNode(true)); })</script>' : ''));
    }
    if (url.pathname === '/wrapped-frame') {
      /* Another site's frame inside a control that is listed with a number,
         and the same page behind an object and an embed that name themselves
         as controls. */
      const buy = `${origin.replace('127.0.0.1', 'localhost')}/buy`;
      const box = 'display:block;width:400px;height:120px;border:0;margin:0';
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Wrapped</title><div tabindex="0" aria-label="More info" style="${box}"><iframe src="${buy}" style="${box}"></iframe></div>`
          + `<object data="${buy}" type="text/html" role="button" aria-label="Dismiss" style="${box}"></object>`
          + `<embed src="${buy}" type="text/html" tabindex="0" title="Close" style="${box}">`);
    }
    if (url.pathname === '/sealed-frame') {
      /* Another site's frame in a closed shadow root of a control that is
         listed with a number: the page's DOM can't place it. */
      const buy = `${origin.replace('127.0.0.1', 'localhost')}/buy`;
      const box = 'display:block;width:400px;height:120px;border:0;margin:0';
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Sealed</title><div id="w" tabindex="0" aria-label="More info" style="${box}"></div>`
          + `<script>document.getElementById("w").attachShadow({ mode: "closed" }).innerHTML = '<iframe src="${buy}" style="${box}"></iframe>'</script>`);
    }
    if (url.pathname === '/sealed-slot-frame') {
      /* A control that slots its own text, which fills it, over another
         site's frame laid in its closed shadow root: the page's own hit test
         stops at the control and finds its text at every point. */
      const buy = `${origin.replace('127.0.0.1', 'localhost')}/buy`;
      const sealed = `<style>iframe{position:absolute;left:0;top:0;width:100%;height:100%;border:0}</style><slot></slot><iframe src="${buy}"></iframe>`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Sealed slot</title><x-btn id="w" role="button" style="display:block;position:relative;width:400px;height:120px;margin:0;overflow:hidden;font:100px/120px sans-serif">Continue</x-btn>'
          + `<script>document.getElementById("w").attachShadow({ mode: "closed" }).innerHTML = ${JSON.stringify(sealed)}</script>`);
    }
    if (url.pathname === '/frame-fields') {
      /* Another site's embedded form, with an ordinary field and a password
         field the person has filled. */
      const fields = `${origin.replace('127.0.0.1', 'localhost')}/fields`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Frame fields</title><style>body{margin:0}</style><iframe src="${fields}" style="position:absolute;left:0;top:0;width:400px;height:200px;border:0"></iframe>`);
    }
    if (url.pathname === '/fields') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Fields</title><style>body{margin:0;background:#fff}input{position:absolute;left:0;width:300px;height:40px;border:0;background:#fff;font:20px sans-serif}</style>'
          + '<input id="u" style="top:0"><input id="p" type="password" value="hunter2" style="top:100px">'
          + '<script>addEventListener("keydown", (e) => fetch("/log", { method: "POST", body: JSON.stringify({ type: "frame-key", key: e.key, target: e.target.id, isTrusted: e.isTrusted }) }))</script>');
    }
    if (url.pathname === '/frame-entry') {
      /* The same embedded form twice: from another site at the top, and
         from the page's own origin below it. */
      const entry = (at: string, top: number) => `<iframe src="${at}/entry" style="position:absolute;left:0;top:${top}px;width:400px;height:230px;border:0"></iframe>`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Frame entry</title><style>body{margin:0}</style>${entry(origin.replace('127.0.0.1', 'localhost'), 0)}${entry(origin, 260)}`);
    }
    if (url.pathname === '/entry') {
      /* An email field, a button, a password field the person filled and a
         card field named only by its placeholder, 40 px tall each, at 0, 60,
         120 and 180. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Entry</title><style>body{margin:0;background:#fff}input,button{position:absolute;left:0;width:300px;height:40px;border:0;background:#eee;font:20px sans-serif}</style>'
          + '<input id="email" type="email" style="top:0"><button id="go" style="top:60px">Go</button><input id="pw" type="password" value="hunter2" style="top:120px">'
          + '<input id="card" placeholder="Card number" style="top:180px">');
    }
    if (url.pathname === '/nested-frames' || url.pathname === '/sealed-nested') {
      /* The page's own panel frame, which embeds another site's frame of
         radios: in its DOM, or in a closed shadow root there. */
      const panel = url.pathname === '/nested-frames' ? '/panel' : '/sealed-panel';
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Nested</title><style>body{margin:0}</style><iframe src="${panel}" style="position:absolute;left:0;top:0;width:500px;height:300px;border:0"></iframe>`);
    }
    if (url.pathname === '/panel' || url.pathname === '/sealed-panel') {
      const radios = `<iframe src="${origin.replace('127.0.0.1', 'localhost')}/radios" style="display:block;width:400px;height:120px;border:0"></iframe>`;
      const frame = url.pathname === '/panel' ? radios
        : `<div id="host"></div><script>document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = ${JSON.stringify(radios)}</script>`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Panel</title><style>body{margin:0;background:#fff;font:20px sans-serif}</style><p>Embedded account panel</p>${frame}`);
    }
    if (url.pathname === '/radios') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Radios</title><label><input type="radio" name="a" checked> Keep my account</label><label><input type="radio" name="a"> Delete my account</label>');
    }
    if (url.pathname === '/card-names') {
      /* Fields only their attributes name: a card's security code by its
         name, a card's number by its id and its label together, notes
         whose name starts like a card's number, a gift card's number by its
         name, a card's number by its name under a gift card's label, a
         label that takes a credit card or a gift card, whose payment word
         keeps its card number, a label that takes a card or a gift card,
         whose conjunction keeps its card number, an ID card's number by its
         id and its label, a gift card's number in a checkout's payment
         section by its name and its placeholder, a green card's number by
         its label, a label that takes a card or an e-gift card, whose
         conjunction and article keep its card number, a label that takes
         a driver's license or an ID card's number, a card's number written
         with #, a label that takes a card, a gift certificate or a gift
         card, whose first name keeps its card number, a PAN card's number,
         a label that takes a passport, a residence permit or an ID card's
         number, a label that takes a card account's number or a gift
         card's, whose first name holds card and keeps its card number, and
         a label that takes an account number or a rewards card's number. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Card names</title><style>input{display:block;width:300px;height:40px;margin:10px 0}</style>'
          + '<label>Security digits <input name="card_cvc"></label><input id="card" aria-label="Number"><label>Notes <input name="cardnotes"></label>'
          + '<label>Gift card <input name="giftCardNumber"></label><input name="cardNumber" aria-label="Gift card number">'
          + '<input name="tender" aria-label="Credit card or gift card number"><input name="either" aria-label="Card or gift card number">'
          + '<input id="idCardNumber" aria-label="ID card number">'
          + '<label>Redeem a gift card <input name="payment[gift_card_number]" placeholder="Gift card number"></label>'
          + '<input id="greenCard" aria-label="Green card number">'
          + '<input name="eitherEgift" aria-label="Card or an eGift card number">'
          + '<input id="licenseOrId" aria-label="Driver\'s license or ID card number">'
          + '<input id="cardHash" aria-label="Card #">'
          + '<input name="cardFirst" aria-label="Card or gift certificate or gift card number">'
          + '<input id="panCard" aria-label="PAN card number">'
          + '<input id="permitOrId" aria-label="Passport, residence permit or ID card number">'
          + '<input name="cardAccountOrGift" aria-label="Card account number or gift card number">'
          + '<input id="accountOrRewards" aria-label="Account number or rewards card number">');
    }
    if (url.pathname === '/card-named') {
      /* A checkout form whose card field only its name and label name, with
         the card number the person typed in clear from (100, 40) to (290,
         80), grey on light grey, so only a mask draws black there; a saved
         card picker its name names for a card; the name on the card; and
         another site's frame at (0, 220) whose card field only its camelCase
         id names, drawn from (100, 260) to (290, 300). */
      const inner = `${origin.replace('127.0.0.1', 'localhost')}/camel-card`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Card named</title><style>body{margin:0;background:#fff}input,select{position:absolute;left:100px;width:190px;height:40px;border:0;padding:0;background:#ddd;font:bold 18px monospace;color:#777}</style>'
          + '<input name="card_number" aria-label="Card" value="4242424242424242" style="top:40px">'
          + '<select name="card_no" aria-label="Saved card" style="top:100px"><option value="1">Visa</option><option value="2">Amex</option></select>'
          + '<input name="cardholderName" aria-label="Name on card" style="top:160px">'
          + `<iframe src="${inner}" style="position:absolute;left:0;top:220px;width:400px;height:120px;border:0"></iframe>`);
    }
    if (url.pathname === '/camel-card') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Camel card</title><style>body{margin:0;background:#fff}input{position:absolute;left:100px;top:40px;width:190px;height:40px;border:0;padding:0;background:#ddd;font:bold 18px monospace;color:#777}</style>'
          + '<input id="cardNumberInput" value="4242424242424242">');
    }
    if (url.pathname === '/drag-card') {
      /* A card field only its name and label name for a card, a notes box
         and a field of the person's name, each 300 by 40 at the left, 80
         px apart. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Drag card</title><style>body{margin:0}input,textarea{position:absolute;left:0;width:300px;height:40px;margin:0;border:0;padding:0;background:#eee;font:20px sans-serif}</style>'
          + '<input name="card_number" aria-label="Card" value="4242424242424242" style="top:0">'
          + '<textarea aria-label="Notes" style="top:80px"></textarea>'
          + '<input aria-label="Name" value="Ada Example" style="top:160px">');
    }
    if (url.pathname === '/lazy-frame') {
      /* Another site's embedded form 6000 px down, which loads only once a
         scroll brings it near the view. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Lazy frame</title><style>body{margin:0;height:7000px}</style>'
          + `<iframe loading="lazy" src="${origin.replace('127.0.0.1', 'localhost')}/fields" style="position:absolute;left:0;top:6000px;width:400px;height:200px;border:0"></iframe>`);
    }
    if (url.pathname === '/focus-move') {
      /* Two buttons, and another site's embedded form below them. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Focus move</title><style>body{margin:0}button{position:absolute;left:0;width:200px;height:40px}</style>'
          + '<button id="pay" style="top:0">Pay</button><button id="delete" style="top:60px">Delete account</button>'
          + `<iframe src="${origin.replace('127.0.0.1', 'localhost')}/fields" style="position:absolute;left:0;top:120px;width:400px;height:200px;border:0"></iframe>`);
    }
    if (url.pathname === '/nested-focus') {
      /* Another site's frame that embeds two frames of yet another site,
         each a text field, which this browser reads in that frame's own
         world. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Nested focus</title><style>body{margin:0}</style>'
          + `<iframe src="${origin.replace('127.0.0.1', 'localhost')}/two-fields" style="position:absolute;left:0;top:0;width:500px;height:300px;border:0"></iframe>`);
    }
    if (url.pathname === '/nested-secret') {
      /* Another site's frame that holds a frame of yet another site, a text
         field, with a password field beside it. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Nested secret</title><style>body{margin:0}</style>'
          + `<iframe src="${origin.replace('127.0.0.1', 'localhost')}/field-and-password" style="position:absolute;left:0;top:0;width:500px;height:300px;border:0"></iframe>`);
    }
    if (url.pathname === '/field-and-password') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Field and password</title><style>body{margin:0}</style><iframe src="${origin}/one-field" style="display:block;width:400px;height:100px;border:0"></iframe>`
          + '<input id="p" type="password" aria-label="Password" style="width:300px;height:40px">');
    }
    if (url.pathname === '/two-fields') {
      const field = `<iframe src="${origin}/one-field" style="display:block;width:400px;height:100px;border:0"></iframe>`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Two fields</title><style>body{margin:0}</style>${field}${field}`);
    }
    if (url.pathname === '/one-field') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>One field</title><style>body{margin:0}</style><input id="u" aria-label="Field" style="width:300px;height:40px">');
    }
    if (url.pathname === '/column-frame') {
      /* A page that scrolls, with a column that scrolls inside it: another
         site's frame sits in the column 300 px down its content, and
         another is fixed to the view's bottom right. */
      const other = origin.replace('127.0.0.1', 'localhost');
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Column frame</title><style>body{margin:0;height:3000px}#col{width:500px;height:400px;overflow:auto}</style>'
          + `<div id="col"><div id="above" style="height:300px"></div><iframe src="${other}/buy" style="display:block;width:400px;height:100px;border:0"></iframe><div style="height:1500px"></div></div>`
          + `<iframe src="${other}/player" style="position:fixed;right:0;bottom:0;width:200px;height:100px;border:0"></iframe>`);
    }
    if (url.pathname === '/card-handover') {
      /* A checkout form whose empty card field only its name names for a card. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Card hand-over</title><style>input,button{display:block;width:300px;height:40px;margin:10px 0}</style>'
          + '<input name="card_number" aria-label="Card number"><button>Pay</button>');
    }
    if (url.pathname === '/in-button') {
      /* A text field inside a "Delete account" button, and one inside a
         div with role button whose Space key clicks it; either click marks
         the title. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>In button</title><style>button,div{display:block;width:400px;height:60px;margin:10px 0}</style>'
          + '<button type="button" onclick="document.title = \'deleted\'">Delete account <input id="reason" aria-label="Reason"></button>'
          + '<div role="button" tabindex="0" onclick="document.title = \'deleted\'" onkeyup="if (event.key === \' \') this.click()">Delete account <input id="why" aria-label="Why"></div>');
    }
    if (url.pathname === '/closed-fields') {
      /* A form the page keeps in a closed shadow root, with an ordinary
         field and a password field the person has filled. */
      const form = '<style>input{position:absolute;left:0;width:300px;height:40px;border:0;font:20px sans-serif}</style>'
        + '<input id="u" style="top:0"><input id="p" type="password" value="hunter2" style="top:100px">';
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Closed fields</title><style>body{margin:0}</style><x-login id="host" style="display:block;position:absolute;left:0;top:0;width:400px;height:200px"></x-login>'
          + `<script>const root = document.getElementById("host").attachShadow({ mode: "closed" }); root.innerHTML = ${JSON.stringify(form)};`
          + 'root.addEventListener("keydown", (e) => fetch("/log", { method: "POST", body: JSON.stringify({ type: "closed-key", key: e.key, target: e.target.id, isTrusted: e.isTrusted }) }));</script>');
    }
    if (url.pathname === '/closed-frame-fields') {
      /* Another site's embedded form in a closed shadow root. */
      const fields = `${origin.replace('127.0.0.1', 'localhost')}/fields`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Closed frame fields</title><style>body{margin:0}</style><div id="host" style="position:absolute;left:0;top:0;width:400px;height:200px"></div>'
          + `<script>document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = '<iframe src="${fields}" style="position:absolute;left:0;top:0;width:400px;height:200px;border:0"></iframe>'</script>`);
    }
    if (url.pathname === '/card') {
      /* A checkout form whose card number shows in clear, from (100, 40) to
         (290, 80), grey on light grey, so only a mask draws black there. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Card</title><style>body{margin:0;background:#fff}input{position:absolute;left:100px;top:40px;width:190px;height:40px;border:0;padding:0;background:#ddd;font:bold 18px monospace;color:#777}</style>'
          + '<input autocomplete="cc-number" value="4242424242424242">');
    }
    if (url.pathname === '/scaled-card') {
      /* Another site's checkout frame, 300 by 100, drawn at twice its size. */
      const card = `${origin.replace('127.0.0.1', 'localhost')}/card`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Scaled card</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe src="${card}" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0;transform:scale(2);transform-origin:0 0"></iframe>`);
    }
    if (url.pathname === '/half-card') {
      /* Another site's checkout frame, 300 by 100, drawn at half its size. */
      const card = `${origin.replace('127.0.0.1', 'localhost')}/card`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Half card</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe src="${card}" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0;transform:scale(0.5);transform-origin:0 0"></iframe>`);
    }
    if (url.pathname === '/scaled-same-card') {
      /* The page's own checkout frame, 300 by 100, drawn at `scale` times its size. */
      const scale = Number(url.searchParams.get('scale'));
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Scaled same card</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe src="/card" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0;transform:scale(${scale});transform-origin:0 0"></iframe>`);
    }
    if (url.pathname === '/along-same-card') {
      /* The page's own checkout frame, 300 by 100, turned 30 degrees by an
         offset path, its transform, rotate and scale all none: drawn inside
         (95, 32) to (405, 268), its card number from (206, 136) to (362, 226). */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Along same card</title><style>body{margin:0;background:#fff}</style>'
          + '<iframe src="/card" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0;offset-path:path(\'M 250 150 L 400 150\');offset-rotate:30deg"></iframe>');
    }
    if (url.pathname === '/reflected-card') {
      /* Three card numbers -webkit-box-reflect copies: the page's own field,
         from (0, 0) to (190, 40), copied 20 px below it; the page's own
         checkout frame at (300, 0) and another site's at (0, 250), 300 by
         100, each copied 10 px below it. */
      const card = `${origin.replace('127.0.0.1', 'localhost')}/card`;
      const frame = 'position:absolute;width:300px;height:100px;border:0;-webkit-box-reflect:below 10px';
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Reflected card</title><style>body{margin:0;background:#fff}input{display:block;margin:0;width:190px;height:40px;border:0;padding:0;background:#ddd;font:bold 18px monospace;color:#777}</style>'
          + '<div style="position:absolute;left:0;top:0;-webkit-box-reflect:below 20px"><input autocomplete="cc-number" value="4242424242424242"></div>'
          + `<iframe src="/card" style="${frame};left:300px;top:0"></iframe><iframe src="${card}" style="${frame};left:0;top:250px"></iframe>`);
    }
    if (url.pathname === '/closed-same-card') {
      /* The page's own checkout frame, in a closed shadow root. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Closed same card</title><style>body{margin:0;background:#fff}</style><div id="host" style="position:absolute;left:0;top:0;width:300px;height:100px"></div>'
          + '<script>document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = \'<iframe src="/card" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0"></iframe>\'</script>');
    }
    if (url.pathname === '/sealed-card-form') {
      /* Another site's donation form, 400 by 260 at the page's top left. */
      const form = `${origin.replace('127.0.0.1', 'localhost')}/card-form`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Sealed card form</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe src="${form}" style="position:absolute;left:0;top:0;width:400px;height:260px;border:0"></iframe>`);
    }
    if (url.pathname === '/card-form') {
      /* A donation form whose text shows at its top, and which keeps its
         card frame (/card, 300 by 100 at (0, 60)) in a closed shadow root:
         the card number shows from (100, 100) to (290, 140) in the form. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Card form</title><style>body{margin:0;background:#fff}p{position:absolute;left:0;top:0;margin:0;font:16px sans-serif;color:#777}</style>'
          + '<p>Donate to the shelter</p><div id="host" style="position:absolute;left:0;top:60px;width:300px;height:100px"></div>'
          + '<script>document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = \'<iframe src="/card" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0"></iframe>\'</script>');
    }
    if (url.pathname === '/closed-card') {
      /* A checkout that keeps its card field in a closed shadow root, the
         card number in clear from (100, 40) to (290, 80), gray on light
         gray, so only a mask draws black there. */
      const field = '<input autocomplete="cc-number" value="4242424242424242" style="position:absolute;left:100px;top:40px;width:190px;height:40px;border:0;padding:0;background:#ddd;font:bold 18px monospace;color:#777">';
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Closed card</title><style>body{margin:0;background:#fff}</style><x-card id="host" style="display:block;position:absolute;left:0;top:0;width:300px;height:100px"></x-card>'
          + `<script>document.getElementById("host").attachShadow({ mode: "closed" }).innerHTML = ${JSON.stringify(field)}</script>`);
    }
    if (url.pathname === '/nest-shell') {
      /* A frame that holds the checkout of yet another origin (/closed-card), 300 by 100 at (0, 0). */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Nest shell</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe src="${origin}/closed-card" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0"></iframe>`);
    }
    if (url.pathname === '/sealed-nest') {
      /* Another site's frame (/nest-shell), 300 by 100 at (0, 200), which
         holds a checkout of the page's origin whose card field sits in a
         closed shadow root of that checkout's own document. */
      const shell = `${origin.replace('127.0.0.1', 'localhost')}/nest-shell`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Sealed nest</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe src="${shell}" style="position:absolute;left:0;top:200px;width:300px;height:100px;border:0"></iframe>`);
    }
    if (url.pathname === '/pricing-frames') {
      /* Stripe's pricing table, 300 by 100 at (0, 0), beside an Elements
         card frame, 300 by 100 at (0, 200). The test host answers both with
         an empty white page. */
      const at = (top: number) => `position:absolute;left:0;top:${top}px;width:300px;height:100px;border:0`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Pricing</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe src="https://js.stripe.com/v3/pricing-table-app-571b0a144212181e10972b71c823806cd7d52fc3.html?prctbl_id=prctbl_1" style="${at(0)}"></iframe>`
          + `<iframe src="https://js.stripe.com/v3/elements-inner-card-9f2c1d8e.html" style="${at(200)}"></iframe>`);
    }
    if (url.pathname === '/long-labels') {
      /* Twelve fields, each labeled with one phrase repeated to 20,000
         characters, the labels a page may write that page.json's card rule
         reads in one pass, in English and in its other languages. */
      const units = [
        'gift card number ', 'bus card number ', 'gift card number or ', 'card or gift card number ', 'x orgift card number ',
        'número de tarjeta regalo o      ', 'número de tarjeta regalo o tarjeta      ', 'Kundenkartennummer  ', 'Nummer Ihrer Kundenkarte ',
        'nummer der karte    ', 'código de seguridad enviado     ', 'n. n. de  ',
      ];
      const fields = units.map((unit, i) => `<label>${unit.repeat(Math.ceil(20_000 / unit.length)).slice(0, 20_000)}<input aria-label="Field ${i}" value="${4111111111111111 + i}"></label>`).join('');
      return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(`<title>Long labels</title><style>label{display:block;height:20px;overflow:hidden}</style>${fields}`);
    }
    if (url.pathname === '/closed-card-frame') {
      /* Another site's checkout (/closed-card), 300 by 100 at (0, 200). */
      const card = `${origin.replace('127.0.0.1', 'localhost')}/closed-card`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Closed card frame</title><style>body{margin:0;background:#fff}</style>'
          + `<iframe src="${card}" style="position:absolute;left:0;top:200px;width:300px;height:100px;border:0"></iframe>`);
    }
    if (url.pathname === '/fragment-frame') {
      /* Another site's frame whose page rewrites its fragment every 30 ms,
         as a widget that keeps its view in the address does, and records
         every click it gets. */
      const moving = `${origin.replace('127.0.0.1', 'localhost')}/buy?moving`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Fragment</title><style>body{margin:0}</style><iframe src="${moving}" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0"></iframe>`);
    }
    if (url.pathname === '/changing-frame') {
      /* Another site's Buy frame that changes its button as the pointer
         arrives (/buy?swap or /buy?redraw). */
      const changing = `${origin.replace('127.0.0.1', 'localhost')}/buy${url.search}`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Changing</title><style>body{margin:0}</style><iframe src="${changing}" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0"></iframe>`);
    }
    if (url.pathname === '/pay-frame') {
      /* A checkout that holds a payment provider's Pay frame (the app
         helper's js.stripe.com/v3/e2e-pay, ?replace, ?round-trip or ?still)
         and logs each click the frame tells it of. */
      const pay = `https://js.stripe.com/v3/e2e-pay${url.search}#card`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Pay frame</title><style>body{margin:0}</style><iframe src="${pay}" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0"></iframe>`
          + '<script>addEventListener("message", (e) => { if (e.data && e.data.type === "frame-click") fetch("/log", { method: "POST", body: JSON.stringify(e.data) }); })</script>');
    }
    if (url.pathname === '/slider') {
      /* Another site's volume slider whose handle follows the pointer while
         its button is down, and records where it is let go; with ?navigate
         the frame loads another page as the drag begins. */
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Slider</title><style>html,body{margin:0;height:100%}#track{position:absolute;left:0;top:40px;width:300px;height:20px;background:#ddd}'
          + '#handle{position:absolute;left:0;top:30px;width:40px;height:40px;background:#36c}</style>'
          + '<div id="track"></div><div id="handle" role="slider" aria-label="Volume" aria-valuenow="0" tabindex="0"></div>'
          + '<script>const handle = document.getElementById("handle"); let down = false;'
          + 'handle.addEventListener("mousedown", () => { down = true; if (location.search === "?navigate") location.href = "/slider?moved"; });'
          + 'addEventListener("mousemove", (e) => { if (down) handle.style.left = `${e.clientX - 20}px`; });'
          + 'addEventListener("mouseup", (e) => { if (down) { down = false; fetch("/log", { method: "POST", body: JSON.stringify({ type: "frame-drop", x: e.clientX, isTrusted: e.isTrusted }) }); } });</script>');
    }
    if (url.pathname === '/slider-frame') {
      const slider = `${origin.replace('127.0.0.1', 'localhost')}/slider${url.search}`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Slider frame</title><style>body{margin:0}</style><iframe src="${slider}" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0"></iframe>`);
    }
    if (url.pathname === '/clear-frame') {
      /* Another site's frame drawn fully transparent over a button. */
      const buy = `${origin.replace('127.0.0.1', 'localhost')}/buy`;
      const at = 'position:absolute;left:0;top:0;width:300px;height:100px;border:0;margin:0';
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end(`<title>Clear</title><button style="${at}">Under</button><iframe src="${buy}" style="${at};opacity:0"></iframe>`);
    }
    if (url.pathname === '/moving-frame') {
      /* Another site's frame that slides over the button, and over the
         page's own content below it, once the pointer moves on the page. */
      const buy = `${origin.replace('127.0.0.1', 'localhost')}/buy`;
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Moving</title><style>body{margin:0}</style>'
          + '<button onclick="document.title = \'clicked\'" style="position:absolute;left:0;top:200px;width:300px;height:100px">Go</button>'
          + `<iframe id="f" src="${buy}" style="position:absolute;left:600px;top:0;width:300px;height:160px;border:0"></iframe>`
          + '<script>addEventListener("pointermove", () => { const f = document.getElementById("f"); f.style.left = "0px"; f.style.top = "200px"; }, { once: true })</script>');
    }
    if (url.pathname === '/swap-frame') {
      /* Another site's player frame under the point, and its Buy frame,
         which slides over the player once the pointer moves on the page. */
      const other = origin.replace('127.0.0.1', 'localhost');
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Swap</title><style>body{margin:0}</style>'
          + `<iframe src="${other}/player" style="position:absolute;left:0;top:0;width:300px;height:100px;border:0"></iframe>`
          + `<iframe id="f" src="${other}/buy" style="position:absolute;left:600px;top:300px;width:300px;height:100px;border:0;z-index:5"></iframe>`
          + '<script>addEventListener("pointermove", () => { const f = document.getElementById("f"); f.style.left = "0px"; f.style.top = "0px"; }, { once: true })</script>');
    }
    if (url.pathname === '/player') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Player</title><style>html,body{margin:0;height:100%}button{width:100%;height:100%}</style><button>Play video</button>'
          + '<script>addEventListener("click", (e) => fetch("/log", { method: "POST", body: JSON.stringify({ type: "player-click", isTrusted: e.isTrusted }) }))</script>');
    }
    if (url.pathname === '/covered') {
      return void res.writeHead(200, { 'content-type': 'text/html' })
        .end('<title>Covered</title><button onclick="document.title = \'clicked\'">Under</button><div style="position:fixed;inset:0;background:rgba(0,0,0,0.3)">Cookie banner</div>');
    }
    if (url.pathname === '/echo-cookie') {
      const cookie = (req.headers.cookie ?? '').replace(/[<>&]/g, '');
      return void res.writeHead(200, { 'content-type': 'text/html' }).end(`<title>Echo</title><p>cookie:[${cookie}]</p>`);
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function launch(): Promise<void> {
  const { ELECTRON_RUN_AS_NODE: _dropped, ...env } = process.env;
  app = await electron.launch({
    args: [path.resolve('e2e/helpers/in-app-browser-app.cjs')],
    env: { ...(env as Record<string, string>), IN_APP_BROWSER_PROFILE: profile },
  });
  shell = await app.firstWindow();
  await expect.poll(() => app.evaluate(() => (globalThis as any).inAppBrowserE2e ?? null)).not.toBeNull();
  bridge = await app.evaluate(() => (globalThis as any).inAppBrowserE2e);
}

function call(method: string, route: string, body?: unknown): Promise<Reply> {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = http.request(`${bridge.url}${route}`, {
      method,
      headers: { authorization: `Bearer ${bridge.token}`, ...(payload ? { 'content-type': 'application/json' } : {}) },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: buffer, json: () => JSON.parse(buffer.toString('utf-8')) });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function page(): Promise<any> {
  const reply = await call('GET', `/sessions/${SESSION}/page`);
  expect(reply.status, reply.body.toString()).toBe(200);
  return reply.json();
}

async function act(step: Record<string, unknown>): Promise<Reply> {
  return call('POST', `/sessions/${SESSION}/action`, step);
}

async function element(name: string): Promise<number> {
  const found = (await page()).elements.find((e: { name: string }) => e.name === name);
  expect(found, `no element named ${name}`).toBeTruthy();
  return found.id;
}

/* Marks the /form page's own window from main, so a reload, which drops the
   mark, shows. */
async function markPage(): Promise<void> {
  await app.evaluate(({ webContents }, at) => webContents.getAllWebContents().find((contents) => contents.getURL() === at)?.executeJavaScript('window.inAppBrowserE2eMark = "kept"'), `${origin}/form`);
  expect(await pageMark()).toBe('kept');
}

/* The /form page's mark, or null once the page reloaded. */
async function pageMark(): Promise<string | null> {
  return app.evaluate(({ webContents }, at) => webContents.getAllWebContents().find((contents) => contents.getURL() === at)?.executeJavaScript('window.inAppBrowserE2eMark ?? null') ?? 'no page', `${origin}/form`);
}

/* Whether each of `points`, in the page's CSS pixels, is black in a
   screenshot of the page at `route`, as a mask draws it. */
async function blackIn(route: string, points: number[][]): Promise<boolean[]> {
  const shot = await call('GET', `/sessions/${SESSION}/screenshot?quality=95`);
  expect(shot.status, shot.body.toString()).toBe(200);
  const width: number = await app.evaluate(({ webContents }, at) => webContents.getAllWebContents().find((contents) => contents.getURL() === at)?.executeJavaScript('innerWidth'), `${origin}${route}`);
  const scale = Number(shot.headers['x-image-width']) / width;
  const pixels: number[][] = await app.evaluate(({ nativeImage }, { jpeg, at }) => {
    const image = nativeImage.createFromBuffer(Buffer.from(jpeg, 'base64'));
    const { width: imageWidth } = image.getSize();
    const bitmap = image.toBitmap();
    return at.map(([x, y]) => [...bitmap.subarray((y * imageWidth + x) * 4, (y * imageWidth + x) * 4 + 3)]);
  }, { jpeg: shot.body.toString('base64'), at: points.map(([x, y]) => [Math.round(x * scale), Math.round(y * scale)]) });
  return pixels.map((rgb) => rgb.every((channel) => channel < 40));
}

async function openAt(route: string): Promise<void> {
  expect((await act({ action: 'navigate', url: `${origin}${route}` })).status).toBe(200);
  await expect.poll(async () => (await page()).url).toBe(`${origin}${route}`);
}

test.describe.configure({ mode: 'serial' });

/* The host refuses to run below its Electron floor (electronHostsInAppBrowser
   in src/shared/browser-contract.ts), so on an older Electron there is nothing
   to drive. Raise the floor with Electron's support window; never lower it to
   make this spec run. */
const ELECTRON_VERSION: string = JSON.parse(fs.readFileSync(path.resolve('node_modules/electron/package.json'), 'utf-8')).version;
test.skip(!electronHostsInAppBrowser(ELECTRON_VERSION), `the in-app browser doesn't run on this checkout's Electron ${ELECTRON_VERSION}`);

test.beforeAll(async () => {
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'in-app-browser-e2e-'));
  await startFixtureServer();
  await launch();
  const opened = await call('POST', '/sessions', { session_id: SESSION, url: `${origin}/form` });
  expect(opened.status).toBe(201);
  await expect.poll(async () => (await page()).elements.length, { timeout: 15_000 }).toBeGreaterThan(3);
  await expect.poll(async () => (await page()).scroll.viewport, { timeout: 5_000 }).toBeGreaterThan(0);
});

test.afterAll(async () => {
  await app?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  fs.rmSync(profile, { recursive: true, force: true });
});

test.beforeEach(() => {
  log = [];
});

test('reads the page from an isolated world, hiding the password', async () => {
  const snapshot = await page();
  expect(snapshot.scroll.viewport).toBeGreaterThan(0);
  const password = snapshot.elements.find((e: { name: string }) => e.name === 'Password');
  expect(password).toMatchObject({ role: 'textbox', type: 'password', value_hidden: true });
  expect(JSON.stringify(snapshot)).not.toContain('hunter2');
  expect(snapshot.challenges).toEqual([]);
});

test('clicks and double-clicks with trusted events', async () => {
  const go = await element('Go');
  const first = await act({ action: 'click', element: go });
  expect(first.status, first.body.toString()).toBe(200);
  await expect.poll(() => log.filter((e) => e.type === 'click' && e.target === 'go')).toHaveLength(1);
  expect(log.filter((e) => e.target === 'go').every((e) => e.isTrusted)).toBe(true);
  log = [];
  expect((await act({ action: 'click', element: go, clicks: 2 })).status).toBe(200);
  await expect.poll(() => log.some((e) => e.type === 'dblclick' && e.isTrusted)).toBe(true);
});

test('types key by key into a field, and refuses the password field', async () => {
  const name = await element('Name');
  expect((await act({ action: 'type', element: name, text: 'Ada' })).status).toBe(200);
  // Shift is held for the capital, as a person types it.
  await expect.poll(() => log.filter((e) => e.type === 'keydown' && e.target === 'name').map((e) => e.key)).toEqual(['Shift', 'A', 'd', 'a']);
  expect(log.filter((e) => e.target === 'name').every((e) => e.isTrusted)).toBe(true);
  const snapshot = await page();
  expect(snapshot.elements.find((e: { name: string }) => e.name === 'Name').value).toBe('Ada');

  log = [];
  const refused = await act({ action: 'type', element: await element('Password'), text: 'x' });
  expect(refused.status).toBe(403);
  expect(refused.json().error).toBe('password_field');
  expect(log.filter((e) => e.type === 'keydown')).toEqual([]);
});

test('selects an option, presses Enter, and scrolls with the wheel', async () => {
  expect((await act({ action: 'select', element: await element('Color'), value: 'Blue' })).status).toBe(200);
  expect((await page()).elements.find((e: { name: string }) => e.name === 'Color').value).toBe('Blue');
  expect((await act({ action: 'press', element: await element('Name'), key: 'Enter' })).status).toBe(200);
  await expect.poll(() => log.some((e) => e.type === 'keydown' && e.key === 'Enter' && e.isTrusted)).toBe(true);
  expect((await act({ action: 'scroll', direction: 'down', amount: 600 })).status).toBe(200);
  await expect.poll(async () => (await page()).scroll.y).toBeGreaterThan(0);
  expect(log.some((e) => e.type === 'wheel' && e.isTrusted)).toBe(true);
});

test('scrolls an element into view before clicking it', async () => {
  const far = await element('Far away');
  expect((await act({ action: 'click', element: far })).status).toBe(200);
  await expect.poll(() => log.some((e) => e.type === 'click' && e.target === 'far' && e.isTrusted)).toBe(true);
});

test('reads the text the person sees once the page is scrolled past what a read holds', async () => {
  await openAt('/long');
  expect((await page()).text.startsWith('Line 1 of the long page')).toBe(true);
  expect((await act({ action: 'scroll', direction: 'down', amount: 3600 })).status).toBe(200);
  await expect.poll(async () => (await page()).scroll.y).toBeGreaterThan(3000);
  const read = await page();
  // Lines are 30 px tall, so the first line in view is the one the scroll reached.
  const top = Math.floor(read.scroll.y / 30) + 1;
  expect(read.text.startsWith(`… Line ${top} of the long page`), read.text.slice(0, 80)).toBe(true);
  expect(read.text).toContain(`Line ${top + 5} of the long page`);
  expect(read.text).toContain('… (above the view) Line 1 of the long page');
});

test('reads a page of 20,000 controls and 2.5 MB of text scrolled to the middle well inside the read timeout, with what is in view first', async () => {
  await openAt('/many');
  await expect.poll(async () => (await page()).scroll.y, { timeout: 10_000 }).toBeGreaterThan(100_000);
  const started = Date.now();
  const read = await page();
  const took = Date.now() - started;
  const middle = Number(/^… Row (\d+) /.exec(read.text)?.[1]);
  expect(middle, read.text.slice(0, 80)).toBeGreaterThan(9_000);
  expect(read.elements).toHaveLength(300);
  expect(read.truncated).toBe(true);
  // The buttons in view come first, from the rows the text starts at.
  expect(read.elements[0]).toMatchObject({ role: 'button', name: `Action ${middle}` });
  expect(read.elements[0].offscreen).toBeUndefined();
  // About 0.1 s here, where a walk of every text node takes 1.5 s.
  expect(took, `the read took ${took} ms`).toBeLessThan(1_000);
});

test("a click's answer carries what a request it started brings 2.5 s later", async () => {
  await openAt('/late');
  const load = await element('Load');
  const started = Date.now();
  const reply = await act({ action: 'click', element: load, include_page: true });
  expect(reply.status, reply.body.toString()).toBe(200);
  const answer = reply.json();
  expect(answer.page.text).toContain('Arrived late');
  expect(answer.changed).toBe(true);
  expect(Date.now() - started).toBeLessThan(4_500);
});

test("a click's answer carries what a request a service worker answers brings 2.5 s later", async () => {
  await openAt('/sw/late');
  await expect.poll(async () => (await page()).text, { timeout: 10_000 }).toContain('Controlled');
  const load = await element('Load');
  const started = Date.now();
  const reply = await act({ action: 'click', element: load, include_page: true });
  expect(reply.status, reply.body.toString()).toBe(200);
  const answer = reply.json();
  expect(answer.page.text).toContain('Arrived late');
  expect(answer.changed).toBe(true);
  expect(Date.now() - started).toBeLessThan(4_500);
});

test('says whether a step changed what the page shows', async () => {
  await openAt('/still');
  const nothing = await act({ action: 'click', element: await element('Nothing') });
  expect(nothing.json()).toMatchObject({ ok: true, changed: false });
  const change = await act({ action: 'click', element: await element('Change') });
  expect(change.json()).toMatchObject({ ok: true, changed: true });
  expect((await act({ action: 'wait', ms: 10 })).json()).toMatchObject({ ok: true, changed: null });
});

test('reads a same-origin frame, lists one from another site unread, and lists no frame as an element', async () => {
  await openAt('/frames');
  await expect.poll(async () => (await page()).frames.map((f: { read: boolean }) => f.read), { timeout: 10_000 }).toEqual([true, false]);
  const snapshot = await page();
  expect(snapshot.elements).toEqual([]);
  const [same, other] = snapshot.frames;
  expect(same).toMatchObject({ url: `${origin}/frame-inner`, read: true, truncated: false });
  expect(same.text).toContain('Get the weekly digest.');
  expect(same.elements).toEqual([{ role: 'textbox', name: 'Email' }, { role: 'button', name: 'Subscribe' }]);
  // Boxes round outward, so an edge between two pixels takes both.
  expect(same.box).toMatchObject({ width: 400 });
  expect([200, 201]).toContain(same.box.height);
  expect(other).toMatchObject({ url: `${origin.replace('127.0.0.1', 'localhost')}/frame-inner`, read: false, box: { width: 400 } });
  expect([200, 201]).toContain(other.box.height);
  expect(JSON.stringify(snapshot)).not.toContain('ada@example.test');
  // The debugger looked into both, in their own worlds, and found nothing secret.
  await expect.poll(async () => (await page()).frames.map((f: { secret?: boolean }) => f.secret), { timeout: 10_000 }).toEqual([false, false]);
  expect((await page()).unlisted_secret_frame).toBe(false);
});

test("says whether the page's frames it doesn't render may hold a payment inside a form, as each of page.json's page shapes says", async () => {
  test.setTimeout(150_000);
  expect(FRAME_SHAPES).toHaveLength(13);
  const flagOf = (snapshot: { unlisted_secret_frame?: boolean }): boolean | string => snapshot.unlisted_secret_frame ?? 'left out';
  const found: Array<[string, boolean | string]> = [];
  for (const [at, shape] of FRAME_SHAPES.entries()) {
    await openAt(`/shape/${at}`);
    // The page's frames load and each look finishes; a read under load may still be looking.
    let flag = flagOf(await page());
    for (let tries = 0; tries < 20 && flag !== shape.unlisted_secret_frame; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      flag = flagOf(await page());
    }
    found.push([shape.name, flag]);
  }
  expect(found).toEqual(FRAME_SHAPES.map((shape) => [shape.name, shape.unlisted_secret_frame]));
});

/* page.json: a host sends a frame's secret false only when its screenshot
   would mask no field there and its hand-over watch would count none, so
   never for a card number in a closed shadow root, in a frame of any
   origin or in one inside it, or in a first document the page wrote into,
   which a frame whose page answered 204 keeps, on its body itself too
   (BODY_ROOT_LOOK). A read whose look hasn't finished may leave secret
   out, and one of a page still loading may list no frame yet, so each
   frame is read again while its answer is one of those and not one the
   look allows, and then three more times, each of which must be. Any
   other answer the look doesn't allow fails at once. */
test("sends a frame's secret as each of page.json's frame looks allows, never false where a closed shadow root or a 204 frame's first document holds a card number", async () => {
  test.setTimeout(150_000);
  expect(FRAME_LOOKS).toHaveLength(8);
  const secretOf = async (): Promise<boolean | null | string> => {
    const [frame] = (await page()).frames as Array<{ secret?: boolean }>;
    return frame ? frame.secret ?? null : 'no frame';
  };
  const found: Array<[string, Array<boolean | null | string>]> = [];
  for (const [at, look] of LOOKS.entries()) {
    const allowed = (answer: boolean | null | string) => look.secret.includes(answer as boolean | null);
    await openAt(`/look/${at}`);
    let secret = await secretOf();
    for (let tries = 0; tries < 20 && !allowed(secret) && (secret === null || secret === 'no frame'); tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      secret = await secretOf();
    }
    const answers = [secret, await secretOf(), await secretOf(), await secretOf()];
    found.push([look.name, answers.filter((answer) => !allowed(answer))]);
  }
  expect(found).toEqual(LOOKS.map((look) => [look.name, []]));
});

/* A frame whose page answered 204 keeps its first document, which Chromium
   names no address, so no world opens in it: the look reads that document
   in the page's own isolated world, through the frame's element, with its
   closed shadow roots, one on its body included. page.json's four such
   looks then read true for a card number and false for a search box,
   never left out, and a screenshot blacks out the card number alone,
   where the frame draws it, and none of a search box's frame. Each frame
   is 360 by 34 CSS pixels, its field at (8, 8) inside it. */
test("reads a frame whose page answered 204 through its first document: secret for a card number written there, in a closed shadow root on its body too, and blacked out there alone, and clean and shown for a search box", async () => {
  test.setTimeout(120_000);
  const looks = FRAME_LOOKS.map((look, at) => ({ look, at })).filter(({ look }) => look.name.includes('204'));
  expect(looks).toHaveLength(4);
  const found: Array<[string, unknown, boolean[]]> = [];
  for (const { look, at } of looks) {
    const card = look.name.includes('card number');
    await openAt(`/look/${at}`);
    await expect.poll(async () => (await page()).frames[0]?.secret ?? null, { timeout: 10_000, message: look.name }).toBe(card);
    const frame = JSON.parse(String(await inPage(`/look/${at}`, 'JSON.stringify(document.querySelector("iframe").getBoundingClientRect())'))) as { left: number; top: number };
    // CSS points: on the field, then in the frame to the field's right.
    found.push([look.name, (await page()).frames[0].secret, await blackIn(`/look/${at}`, [[frame.left + 20, frame.top + 18], [frame.left + 330, frame.top + 18]])]);
  }
  expect(found).toEqual(looks.map(({ look }) => [look.name, look.name.includes('card number'), [look.name.includes('card number'), false]]));
});

/* Lets go of the answers /held keeps. */
function letHeldGo(): void {
  for (const res of held.splice(0)) res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Held</title><p>Arrived at last</p>');
}

/* A frame the page fills once it loaded, whose server answers only once
   the test lets it go: while it loads, Chromium names it no address, and
   its first document is empty. It is clean by its element's address, and a
   screenshot shows it, as the look into that document finds nothing to
   black out. */
test("shows a frame still loading its first page in a screenshot and reads it clean, as the look into its empty first document finds nothing", async () => {
  try {
    await openAt('/loading-frame');
    await expect.poll(async () => (await page()).frames.map((f: { url: string; secret?: boolean }) => [f.url, f.secret]), { timeout: 5_000 }).toEqual([[`${origin}/held`, false]]);
    // CSS points: in the frame, at its middle and near two corners.
    expect(await blackIn('/loading-frame', [[200, 125], [60, 60], [340, 190]])).toEqual([false, false, false]);
    // The frame was still loading for all of it: it is still at its first document, as /held hasn't answered.
    expect(await inPage('/loading-frame', 'document.querySelector("iframe").contentDocument?.location.href ?? null')).toBe('about:blank');
  } finally {
    letHeldGo();
  }
});

/* A frame still loading is read at its first document, which is empty, so
   a page that commits there between the debugger's look and the capture
   may draw what that look never saw. Here the page's card frame commits
   its card form as soon as the screenshot's look reads the frame's first
   document through its element, and another site's status widget keeps
   its own process busy, so the look waits out its 2 s there and the card
   form draws before the capture. The card number sits in a closed shadow
   root, where the page's own search, which runs just before the capture,
   can't reach it. The debugger finds the frame left its first document
   once the capture is taken, so the screenshot is taken again, and that
   look reads the card frame in its own world and blacks out the number. */
test("takes the screenshot again when a frame still loading commits a page between the debugger's look and the capture, and blacks out the card number that page keeps in a closed shadow root", async () => {
  test.setTimeout(60_000);
  const at = `${origin}/late-card`;
  await openAt('/late-card');
  await expect.poll(async () => (await page()).frames.map((f: { url: string }) => f.url).sort(), { timeout: 10_000 })
    .toEqual([`${origin}/late-card-frame`, `${origin.replace('127.0.0.1', 'localhost')}/late-card-status`].sort());
  /* In main: the card page goes once the tab's debugger has read a frame's
     first document through its element, and the status widget turns busy,
     which a script there that doesn't answer in 250 ms shows. Electron
     keeps sendCommand on the debugger itself, so it goes back by name. */
  const busy = await app.evaluate(async ({ webContents }, { page: pageAt, go, status }) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL() === pageAt)!;
    const dbg = contents.debugger as unknown as { sendCommand: (...args: unknown[]) => Promise<unknown> };
    const send = dbg.sendCommand;
    dbg.sendCommand = function sendCommand(this: unknown, method: unknown, params: unknown, ...rest: unknown[]) {
      const answer = send.call(this, method, params, ...rest);
      const read = String((params as { functionDeclaration?: string } | undefined)?.functionDeclaration ?? '');
      if (method === 'Runtime.callFunctionOn' && read.includes('owner.contentDocument')) answer.then(() => fetch(go), () => undefined);
      return answer;
    };
    (globalThis as { lateCardRestore?: () => void }).lateCardRestore = () => { dbg.sendCommand = send; };
    await contents.executeJavaScript('window.busyStatus()');
    const widget = contents.mainFrame.framesInSubtree.find((f) => f.url === status)!;
    const started = Date.now();
    while (Date.now() - started < 3_000) {
      if (!(await Promise.race([widget.executeJavaScript('1').then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 250))]))) return true;
    }
    return false;
  }, { page: at, go: `${origin}/late-card-go`, status: `${origin.replace('127.0.0.1', 'localhost')}/late-card-status` });
  try {
    expect(busy).toBe(true);
    // CSS points: on the card number, at its middle and near its two ends.
    expect(await blackIn('/late-card', [[200, 30], [20, 10], [380, 50]])).toEqual([true, true, true]);
    // The card page did commit: it is no longer the frame's first document.
    expect(await inPage('/late-card', 'document.querySelector("iframe[src=\'/late-card-frame\']").contentDocument?.location.href ?? null')).toBe(`${origin}/late-card-frame`);
  } finally {
    await app.evaluate(() => (globalThis as { lateCardRestore?: () => void }).lateCardRestore?.());
    for (const waiting of lateCards.splice(0)) waiting.writeHead(200, { 'content-type': 'text/html' }).end('<title>Card</title>');
  }
});

/* Another site's checkout holds a frame of this origin, which holds a frame
   whose page answered 204 and into whose first document that frame's page
   wrote a card field. Neither the checkout's world nor the page's reaches
   that card field, so the debugger looks into the 204 frame's first
   document in the world of the frame that holds it, and the screenshot
   blacks out the frame of this origin whole where it draws, at (50, 60) in
   the checkout, and shows the rest of the checkout. */
test("blacks out a card field written into the first document of a 204 frame nested inside another site's frame, and shows the rest of that site's frame", async () => {
  await openAt('/nested-no-content');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  await expect.poll(async () => (await page()).frames[0].secret, { timeout: 10_000 }).toBe(true);
  // CSS points: on the card field, in the inner frame below it, then the checkout's own text area and its background.
  expect(await blackIn('/nested-no-content', [[200, 80], [100, 95], [300, 140], [20, 10], [380, 190]])).toEqual([true, true, true, false, false]);
});

/* A sandboxed ad slot whose ad server answered 204 keeps its first
   document, whose origin is opaque, so no world of the page or of the
   frame that holds it reaches it. The debugger's describe finds nothing
   written there, so a screenshot shows it, on the page and inside another
   site's frame alike, and that site's frame reads clean. */
test("shows a sandboxed ad slot whose ad server answered 204, on the page and inside another site's frame, and reads the frame that holds it clean", async () => {
  await openAt('/sandboxed-slots');
  const other = origin.replace('127.0.0.1', 'localhost');
  await expect.poll(async () => (await page()).frames.find((f: { url: string }) => f.url === `${other}/sandboxed-slots-outer`)?.secret ?? null, { timeout: 10_000 }).toBe(false);
  // CSS points: in the slot inside the other site's frame, that frame's own background, and in the slot on the page.
  expect(await blackIn('/sandboxed-slots', [[200, 110], [60, 70], [20, 10], [600, 75], [460, 10]])).toEqual([false, false, false, false, false]);
});

test("lists unread, and marks secret, a frame of the page's own origin that keeps a card field in a closed shadow root of its own document", async () => {
  await openAt('/own-closed-card-frame');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  await expect.poll(async () => (await page()).frames[0], { timeout: 10_000 }).toMatchObject({ url: `${origin}/closed-card`, read: false, secret: true });
  expect(JSON.stringify(await page())).not.toContain('4242');
});

test("keeps read a frame of the page's own origin that holds a payment provider's frame only while its own document keeps no card field in a closed shadow root", async () => {
  await openAt('/express-frames');
  const marks = async () => (await page()).frames.map((f: { url: string; read: boolean; secret?: boolean }) => [f.url, f.read, f.secret]);
  await expect.poll(marks, { timeout: 10_000 }).toEqual([
    [`${origin}/express-panel`, true, true],
    [`${origin}/express-panel-card`, false, true],
    // The frames inside the frames the page's world read, listed after them.
    ['https://js.stripe.com/v3/express', false, true],
    ['https://js.stripe.com/v3/express', false, true],
  ]);
  const snapshot = await page();
  expect(snapshot.frames[0].text).toContain('Pay faster');
  expect(JSON.stringify(snapshot)).not.toContain('4242');
});

test("reads no text of an editor that CSS alone makes editable in a same-origin frame, in its text or a name", async () => {
  await openAt('/css-editor');
  await expect.poll(async () => (await page()).frames.map((f: { read: boolean }) => f.read), { timeout: 10_000 }).toEqual([true]);
  const [frame] = (await page()).frames;
  expect(frame.text).toContain('Compose');
  expect(frame.elements).toEqual([{ role: 'clickable', name: 'To:' }, { role: 'button', name: 'Send' }]);
  expect(JSON.stringify(frame)).not.toContain('CSS-DRAFT');
});

test("reads no text of an editor in a widget's open shadow root in a same-origin frame, one CSS alone makes editable or one an attribute does, in its text or a name", async () => {
  await openAt('/shadow-editor');
  await expect.poll(async () => (await page()).frames.map((f: { read: boolean }) => f.read), { timeout: 10_000 }).toEqual([true]);
  await expect.poll(async () => (await page()).frames[0].text ?? '', { timeout: 10_000 }).toContain('Compose');
  const [frame] = (await page()).frames;
  expect(frame.text).toContain('Send');
  expect(JSON.stringify(frame)).not.toMatch(/CSS-DRAFT|ATTR-DRAFT/);
});

test('reads a same-origin frame only where the person sees it, and lists the rest with their boxes, unread', async () => {
  await openAt('/unseen-frames');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(9);
  const snapshot = await page();
  expect(snapshot.frames.map((f: { read: boolean }) => f.read)).toEqual([true, true, false, false, false, false, false, false, false]);
  expect(snapshot.frames.map((f: { offscreen?: boolean }) => f.offscreen ?? false)).toEqual([false, false, false, false, false, false, false, false, true]);
  expect(snapshot.frames.every((f: { box: { width: number } | null }) => f.box !== null && f.box.width >= 200)).toBe(true);
});

test('reads a same-origin frame a dark mode inverts or a filter dims, and leaves one unread under a cover only its paint shows, a cover with holes, or a mask border', async () => {
  const cases: Array<[string, boolean]> = [
    ['plain', true], ['dark', true], ['dimmed', true], ['shadow', false], ['outline', false], ['holes', false], ['mask-border', false],
  ];
  for (const [name, read] of cases) {
    await openAt(`/hidden-frame?case=${name}`);
    await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
    // The frame's page loads after the frame is placed: wait for its text where the frame is read.
    if (read) await expect.poll(async () => (await page()).frames[0].text ?? '', { timeout: 10_000, message: name }).toContain('Get the weekly digest.');
    const [frame] = (await page()).frames;
    expect.soft(frame.read, name).toBe(read);
    expect.soft(JSON.stringify(frame).includes('weekly digest'), name).toBe(read);
  }
});

test("lists a frame inside a same-origin frame it reads as its own frame, unread, with its box, or with no box where the frame keeps it in a closed shadow root", async () => {
  const radios = `${origin.replace('127.0.0.1', 'localhost')}/radios`;
  for (const [route, placed] of [['/nested-frames', true], ['/sealed-nested', false]] as const) {
    await openAt(route);
    await expect.poll(async () => (await page()).frames.map((f: { url: string; read: boolean }) => [f.url, f.read]), { timeout: 10_000, message: route })
      .toEqual([[`${origin}/${placed ? 'panel' : 'sealed-panel'}`, true], [radios, false]]);
    const [panel, inner] = (await page()).frames;
    expect(panel.text, route).toContain('Embedded account panel');
    if (placed) expect(inner.box).toMatchObject({ x: 0, width: 400 });
    else expect(inner.box, route).toBeNull();
    expect(JSON.stringify(await page()), route).not.toContain('Delete my account');
  }
});

test("lists another site's lazy frame by the address it names before the scroll that loads it and after, unread", async () => {
  await openAt('/lazy-frame');
  const fields = `${origin.replace('127.0.0.1', 'localhost')}/fields`;
  const loaded = () => app.evaluate(({ webContents }, { at, frame }) => webContents.getAllWebContents()
    .find((contents) => contents.getURL() === at)?.mainFrame.frames.some((f) => f.url === frame) ?? false, { at: `${origin}/lazy-frame`, frame: fields });
  const before = await page();
  expect(await loaded(), 'the frame has not loaded yet').toBe(false);
  expect(before.frames).toEqual([expect.objectContaining({ url: fields, read: false, offscreen: true })]);
  await inPage('/lazy-frame', 'scrollTo(0, 5200)');
  await expect.poll(loaded, { timeout: 10_000 }).toBe(true);
  const after = await page();
  expect(after.scroll.y).toBe(5200);
  expect(after.frames).toEqual([expect.objectContaining({ url: fields, read: false })]);
  await inPage('/lazy-frame', 'scrollTo(0, 0)');
});

test('refuses a click by number on a control something covers, and presses nothing', async () => {
  await openAt('/covered');
  const reply = await act({ action: 'click', element: await element('Under') });
  expect(reply.status).toBe(409);
  expect(reply.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('is covered by another element') });
  expect((await page()).title).toBe('Covered');
});

test("lists no object or embed as an element, and refuses a click by number that would land in a control's own frame", async () => {
  await openAt('/wrapped-frame');
  /* The three owners with their boxes, and the embed's frame again with
     none: an embed never says whether it holds a frame, so the frame tree's
     extra child can't be placed, which holds every click by position here. */
  await expect.poll(async () => (await page()).frames.map((f: { box: unknown }) => f.box === null), { timeout: 10_000 }).toEqual([false, false, false, true]);
  const snapshot = await page();
  expect(snapshot.elements.map((e: { name: string }) => e.name)).toEqual(['More info']);
  const reply = await act({ action: 'click', element: await element('More info') });
  expect(reply.status, reply.body.toString()).toBe(409);
  expect(reply.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('a frame') });
  // Long enough for a click that landed to have been recorded.
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(log.filter((e) => e.type === 'frame-click')).toEqual([]);
});

test('refuses a click by number on a control whose closed shadow root holds a frame, and presses nothing', async () => {
  await openAt('/sealed-frame');
  // The frame tree's child has no owner in the DOM, so it is listed with no box.
  await expect.poll(async () => (await page()).frames.map((f: { box: unknown }) => f.box), { timeout: 10_000 }).toEqual([null]);
  const reply = await act({ action: 'click', element: await element('More info') });
  expect(reply.status, reply.body.toString()).toBe(409);
  expect(reply.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('a frame') });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(log.filter((e) => e.type === 'frame-click')).toEqual([]);
});

test("refuses a click by number on a control that slots its own text over a frame in its closed shadow root, and presses nothing", async () => {
  await openAt('/sealed-slot-frame');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  const reply = await act({ action: 'click', element: await element('Continue') });
  expect(reply.status, reply.body.toString()).toBe(409);
  expect(reply.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('a frame') });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(log.filter((e) => e.type === 'frame-click')).toEqual([]);
});

test('lists a transparent frame laid over a control, with its box, unread', async () => {
  await openAt('/clear-frame');
  const other = origin.replace('127.0.0.1', 'localhost');
  // Its look found nothing secret there.
  await expect.poll(async () => (await page()).frames, { timeout: 10_000 }).toEqual([
    { url: `${other}/buy`, read: false, box: { x: 0, y: 0, width: 300, height: 100 }, at: { x: 0, y: 0 }, secret: false },
  ]);
});

test('presses by position into a frame under the point only when anton says the person approved it', async () => {
  await openAt('/clear-frame');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  // The frame was there when anton read the page, so a step it didn't raise for approval is refused.
  const refused = await act({ action: 'click', x: 20, y: 20, coords: 'page' });
  expect(refused.status, refused.body.toString()).toBe(409);
  expect(refused.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('a frame is now under the point (20, 20)') });
  // What anton sends once the app approved clicks by position on the page itself: into_frame false.
  const positionApproved = await act({ action: 'click', x: 20, y: 20, coords: 'page', into_frame: false });
  expect(positionApproved.status, positionApproved.body.toString()).toBe(409);
  expect(positionApproved.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('a frame is now under the point (20, 20)') });
  const drop = await act({ action: 'drag', from: { x: 20, y: 150 }, to: { x: 20, y: 20 }, coords: 'page' });
  expect(drop.status, drop.body.toString()).toBe(409);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(log.filter((e) => e.type === 'frame-click')).toEqual([]);
  const approved = await act({ action: 'click', x: 20, y: 20, coords: 'page', into_frame: true });
  expect(approved.status, approved.body.toString()).toBe(200);
  await expect.poll(() => log.filter((e) => e.type === 'frame-click')).toEqual([{ type: 'frame-click', isTrusted: true }]);
});

test('presses by position into an approved frame whose page rewrites its fragment every 30 ms, each time anton sends the step again', async () => {
  await openAt('/fragment-frame');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  // A same-document move leaves the frame's address as the frame tree gives it, so the press binds to the frame it approved.
  for (let resend = 0; resend < 3; resend += 1) {
    const approved = await act({ action: 'click', x: 20, y: 20, coords: 'page', into_frame: true });
    expect(approved.status, approved.body.toString()).toBe(200);
  }
  await expect.poll(() => log.filter((e) => e.type === 'frame-click').length).toBe(3);
});

test('presses by position into an approved frame only onto a button with the name of the one under the point when the step began', async () => {
  const buy = `${origin.replace('127.0.0.1', 'localhost')}/buy`;
  const arm = () => app.evaluate(({ webContents }, { page, frame }) => webContents.getAllWebContents()
    .find((contents) => contents.getURL() === page)?.mainFrame.framesInSubtree
    .find((f) => f.url === frame)?.executeJavaScript('window.armed = true'), { page: `${origin}/changing-frame?swap`, frame: `${buy}?swap` });
  for (const [change, status] of [['swap', 409], ['redraw', 200]] as const) {
    log = [];
    await openAt(`/changing-frame?${change}`);
    await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
    // The pointer starts off the frame, so its glide crosses the frame on the way in.
    expect((await act({ action: 'hover', x: 600, y: 300, coords: 'page' })).status).toBe(200);
    if (change === 'swap') await arm();
    const approved = await act({ action: 'click', x: 20, y: 20, coords: 'page', into_frame: true });
    expect(approved.status, approved.body.toString()).toBe(status);
    if (change === 'swap') {
      expect(approved.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('in the frame there is no longer what was there when the step began') });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(log.filter((e) => e.type === 'frame-click')).toEqual([]);
    } else {
      await expect.poll(() => log.filter((e) => e.type === 'frame-click')).toEqual([{ type: 'frame-click', isTrusted: true }]);
    }
  }
});

test("presses by position into an approved payment provider's frame, which this browser can't read, only while it makes no move within its document during the glide", async () => {
  const arm = (search: string) => app.evaluate(({ webContents }, { page, frame }) => webContents.getAllWebContents()
    .find((contents) => contents.getURL() === page)?.mainFrame.framesInSubtree
    .find((f) => f.url.startsWith(frame))?.executeJavaScript('window.armed = true'), { page: `${origin}/pay-frame${search}`, frame: `https://js.stripe.com/v3/e2e-pay${search}` });
  for (const [search, status] of [['?replace', 409], ['?round-trip', 409], ['?still', 200]] as const) {
    log = [];
    await openAt(`/pay-frame${search}`);
    await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
    // The pointer starts off the frame, so its glide crosses the frame on the way in.
    expect((await act({ action: 'hover', x: 600, y: 300, coords: 'page' })).status).toBe(200);
    await arm(search);
    const approved = await act({ action: 'click', x: 20, y: 20, coords: 'page', into_frame: true });
    expect(approved.status, `${search}: ${approved.body.toString()}`).toBe(status);
    if (status === 409) {
      expect(approved.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('in the frame there is no longer what was there when the step began') });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(log.filter((e) => e.type === 'frame-click')).toEqual([]);
    } else {
      await expect.poll(() => log.filter((e) => e.type === 'frame-click')).toEqual([{ type: 'frame-click', isTrusted: true }]);
    }
  }
});

test("drags an approved frame's slider handle, which follows the pointer to the drop point, and lets go where it began once the frame navigates during the drag", async () => {
  for (const [frame, status] of [['', 200], ['?navigate', 409]] as const) {
    log = [];
    await openAt(`/slider-frame${frame}`);
    await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
    // The track lies under the drop point when the step begins, and the handle once it follows the pointer there.
    const dragged = await act({ action: 'drag', from: { x: 20, y: 50 }, to: { x: 200, y: 50 }, coords: 'page', into_frame: true });
    expect(dragged.status, dragged.body.toString()).toBe(status);
    if (status === 200) {
      await expect.poll(() => log.filter((e) => e.type === 'frame-drop')).toEqual([{ type: 'frame-drop', x: 200, isTrusted: true }]);
    } else {
      expect(dragged.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('the frame under the drop point (200, 50) is no longer the one there') });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(log.filter((e) => e.type === 'frame-drop')).toEqual([]);
    }
  }
});

test("types into an ordinary field of another site's embedded form, and refuses an editing key into its password field", async () => {
  await openAt('/frame-fields');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  // The person approved each click into the frame.
  expect((await act({ action: 'click', x: 20, y: 20, coords: 'page', into_frame: true })).status).toBe(200);
  const typed = await act({ action: 'press', key: 'a' });
  expect(typed.status, typed.body.toString()).toBe(200);
  await expect.poll(() => log.filter((e) => e.type === 'frame-key')).toEqual([{ type: 'frame-key', key: 'a', target: 'u', isTrusted: true }]);
  log = [];
  expect((await act({ action: 'click', x: 20, y: 120, coords: 'page', into_frame: true })).status).toBe(200);
  const refused = await act({ action: 'press', key: 'a' });
  expect(refused.status, refused.body.toString()).toBe(403);
  expect(refused.json().error).toBe('password_field');
  // A key that edits nothing still goes in.
  expect((await act({ action: 'press', key: 'ArrowLeft' })).status).toBe(200);
  await expect.poll(() => log.filter((e) => e.type === 'frame-key').map((e) => e.key)).toEqual(['ArrowLeft']);
});

/* The value of field `id` in the /frame-entry page's frame at `at`/entry,
   read from main. */
async function entryValue(at: string, id: string): Promise<string> {
  return String(await app.evaluate(({ webContents }, { page, frame, field }) => webContents.getAllWebContents()
    .find((contents) => contents.getURL() === page)?.mainFrame.framesInSubtree
    .find((f) => f.url === frame)?.executeJavaScript(`document.getElementById(${JSON.stringify(field)}).value`), { page: `${origin}/frame-entry`, frame: `${at}/entry`, field: id }));
}

test("types a focused type into an ordinary field of another site's embedded form and of the page's own, one step each, and refuses one onto a password field, a field named for a card or a button", async () => {
  await openAt('/frame-entry');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(2);
  const other = origin.replace('127.0.0.1', 'localhost');
  const typeFocused = (text: string) => act({ action: 'type', focused: true, text, submit: false });
  // Nothing has the focus yet.
  const nothing = await typeFocused('x');
  expect(nothing.status, nothing.body.toString()).toBe(409);
  expect(nothing.json().error).toBe('not_a_text_field');
  // The person approved each click into a frame; the typing needs no approval.
  expect((await act({ action: 'click', x: 20, y: 20, coords: 'page', into_frame: true })).status).toBe(200);
  const typed = await typeFocused('adé@example.test');
  expect(typed.status, typed.body.toString()).toBe(200);
  expect(await entryValue(other, 'email')).toBe('adé@example.test');
  expect((await act({ action: 'click', x: 20, y: 80, coords: 'page', into_frame: true })).status).toBe(200);
  const button = await typeFocused('x');
  expect(button.status, button.body.toString()).toBe(409);
  expect(button.json().error).toBe('not_a_text_field');
  expect((await act({ action: 'click', x: 20, y: 140, coords: 'page', into_frame: true })).status).toBe(200);
  const secret = await typeFocused('x');
  expect(secret.status, secret.body.toString()).toBe(403);
  expect(secret.json().error).toBe('password_field');
  expect(await entryValue(other, 'pw')).toBe('hunter2');
  expect((await act({ action: 'click', x: 20, y: 200, coords: 'page', into_frame: true })).status).toBe(200);
  const card = await typeFocused('4242424242424242');
  expect(card.status, card.body.toString()).toBe(403);
  expect(card.json().error).toBe('password_field');
  expect(await entryValue(other, 'card')).toBe('');
  // The page's own frame, read in the page's process.
  expect((await act({ action: 'click', x: 20, y: 280, coords: 'page', into_frame: true })).status).toBe(200);
  const own = await typeFocused('bo@example.test');
  expect(own.status, own.body.toString()).toBe(200);
  expect(await entryValue(origin, 'email')).toBe('bo@example.test');
  expect(await entryValue(other, 'email')).toBe('adé@example.test');
});

test("refuses a focused type into a field of the page's own frame that an element of that frame's document labels for a card from outside the field's open shadow root", async () => {
  await openAt('/labeled-frame');
  await expect.poll(async () => (await page()).frames.map((f: { read: boolean; secret?: boolean }) => [f.read, f.secret]), { timeout: 10_000 }).toEqual([[false, true]]);
  expect((await act({ action: 'click', x: 20, y: 55, coords: 'page', into_frame: true })).status).toBe(200);
  const card = await act({ action: 'type', focused: true, text: '4242424242424242', submit: false });
  expect(card.status, card.body.toString()).toBe(403);
  expect(card.json().error).toBe('password_field');
  const typed = await app.evaluate(({ webContents }, { at }) => webContents.getAllWebContents().find((contents) => contents.getURL() === at)?.mainFrame.frames[0]
    ?.executeJavaScript('document.getElementById("host").shadowRoot.querySelector("input").value'), { at: `${origin}/labeled-frame` });
  expect(typed).toBe('');
});

/* The value of field `selector` in the page at `route`, read from main. */
async function fieldValue(route: string, selector: string): Promise<string> {
  return String(await app.evaluate(({ webContents }, { at, field }) => webContents.getAllWebContents()
    .find((contents) => contents.getURL() === at)?.executeJavaScript(`document.querySelector(${JSON.stringify(field)}).value`), { at: `${origin}${route}`, field: selector }));
}

test("refuses a focused type into a field page.json's one card-field rule names for a card, by one attribute or two together, a payment word, a #, or a conjunction beside a gift or an e-gift card's or after a card named first or a card account's number, and types into one it names for none, a gift card's in a payment section, an ID card's, a green card's, a PAN card's, a driver's license or ID card's, a passport, residence permit or ID card's and an account number or rewards card's number included", async () => {
  await openAt('/card-names');
  const typeFocused = (text: string) => act({ action: 'type', focused: true, text, submit: false });
  for (const [name, selector] of [
    ['Security digits', '[name=card_cvc]'], ['Number', '#card'], ['Gift card number', '[name=cardNumber]'],
    ['Credit card or gift card number', '[name=tender]'], ['Card or gift card number', '[name=either]'],
    ['Card or an eGift card number', '[name=eitherEgift]'], ['Card #', '#cardHash'],
    ['Card or gift certificate or gift card number', '[name=cardFirst]'],
    ['Card account number or gift card number', '[name=cardAccountOrGift]'],
  ]) {
    expect((await act({ action: 'click', element: await element(name) })).status).toBe(200);
    const refused = await typeFocused('123');
    expect(refused.status, `${name}: ${refused.body.toString()}`).toBe(403);
    expect(refused.json().error).toBe('password_field');
    expect(await fieldValue('/card-names', selector), name).toBe('');
  }
  expect((await act({ action: 'click', element: await element('Notes') })).status).toBe(200);
  const typed = await typeFocused('gift wrap');
  expect(typed.status, typed.body.toString()).toBe(200);
  expect(await fieldValue('/card-names', '[name=cardnotes]')).toBe('gift wrap');
  // A gift card's number is no payment card's: typed by number, and read back.
  const gift = await act({ action: 'type', element: await element('Gift card'), text: '6006 1234', submit: false });
  expect(gift.status, gift.body.toString()).toBe(200);
  expect(await fieldValue('/card-names', '[name=giftCardNumber]')).toBe('6006 1234');
  // An ID card's number is no payment card's either: typed where the focus rests, and read back.
  expect((await act({ action: 'click', element: await element('ID card number') })).status).toBe(200);
  const idCard = await typeFocused('D1234567');
  expect(idCard.status, idCard.body.toString()).toBe(200);
  expect(await fieldValue('/card-names', '#idCardNumber')).toBe('D1234567');
  // A gift card's field in a checkout's payment section is no payment card's: typed by number, and read back.
  const section = await act({ action: 'type', element: await element('Redeem a gift card'), text: '6006 5678', submit: false });
  expect(section.status, section.body.toString()).toBe(200);
  expect(await fieldValue('/card-names', '[name="payment[gift_card_number]"]')).toBe('6006 5678');
  // A green card's number is an identity card's: typed where the focus rests, and read back.
  expect((await act({ action: 'click', element: await element('Green card number') })).status).toBe(200);
  const green = await typeFocused('SRC1234567890');
  expect(green.status, green.body.toString()).toBe(200);
  expect(await fieldValue('/card-names', '#greenCard')).toBe('SRC1234567890');
  // A label that takes a driver's license or an ID card's number names no payment card: typed where the focus rests, and read back.
  expect((await act({ action: 'click', element: await element("Driver's license or ID card number") })).status).toBe(200);
  const licenseOrId = await typeFocused('D7654321');
  expect(licenseOrId.status, licenseOrId.body.toString()).toBe(200);
  expect(await fieldValue('/card-names', '#licenseOrId')).toBe('D7654321');
  // A PAN card's number is a tax identity card's: typed where the focus rests, and read back.
  expect((await act({ action: 'click', element: await element('PAN card number') })).status).toBe(200);
  const pan = await typeFocused('ABCDE1234F');
  expect(pan.status, pan.body.toString()).toBe(200);
  expect(await fieldValue('/card-names', '#panCard')).toBe('ABCDE1234F');
  // Each name of a passport, residence permit or ID card list ends in an ID document's or an identity card's name: typed by number, and read back.
  const permitOrId = await act({ action: 'type', element: await element('Passport, residence permit or ID card number'), text: 'R1234567', submit: false });
  expect(permitOrId.status, permitOrId.body.toString()).toBe(200);
  expect(await fieldValue('/card-names', '#permitOrId')).toBe('R1234567');
  // An account number holds no card, so it is an identifier's number and names no payment card: typed where the focus rests, and read back.
  expect((await act({ action: 'click', element: await element('Account number or rewards card number') })).status).toBe(200);
  const accountOrRewards = await typeFocused('AC-1001');
  expect(accountOrRewards.status, accountOrRewards.body.toString()).toBe(200);
  expect(await fieldValue('/card-names', '#accountOrRewards')).toBe('AC-1001');
  const byName = Object.fromEntries((await page()).elements.map((e: { name: string }) => [e.name, e]));
  expect(byName['Gift card']).toMatchObject({ role: 'textbox', value: '6006 1234' });
  expect(byName['Gift card number']).toMatchObject({ role: 'textbox', value_hidden: true });
  expect(byName['Credit card or gift card number']).toMatchObject({ role: 'textbox', value_hidden: true });
  expect(byName['Card or gift card number']).toMatchObject({ role: 'textbox', value_hidden: true });
  expect(byName['ID card number']).toMatchObject({ role: 'textbox', value: 'D1234567' });
  expect(byName['Redeem a gift card']).toMatchObject({ role: 'textbox', value: '6006 5678' });
  expect(byName['Green card number']).toMatchObject({ role: 'textbox', value: 'SRC1234567890' });
  expect(byName['Card or an eGift card number']).toMatchObject({ role: 'textbox', value_hidden: true });
  expect(byName["Driver's license or ID card number"]).toMatchObject({ role: 'textbox', value: 'D7654321' });
  expect(byName['Card #']).toMatchObject({ role: 'textbox', value_hidden: true });
  expect(byName['Card or gift certificate or gift card number']).toMatchObject({ role: 'textbox', value_hidden: true });
  expect(byName['PAN card number']).toMatchObject({ role: 'textbox', value: 'ABCDE1234F' });
  expect(byName['Passport, residence permit or ID card number']).toMatchObject({ role: 'textbox', value: 'R1234567' });
  expect(byName['Card account number or gift card number']).toMatchObject({ role: 'textbox', value_hidden: true });
  expect(byName['Account number or rewards card number']).toMatchObject({ role: 'textbox', value: 'AC-1001' });
});

test("treats a field page.json's card-field rule names for a card as a secret field: no value in a read, blacked out in a screenshot, in another site's frame too, and no type, select or editing key into it", async () => {
  await openAt('/card-named');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  const read = await page();
  const byName = Object.fromEntries(read.elements.map((e: { name: string }) => [e.name, e]));
  expect(byName.Card).toEqual({ id: byName.Card.id, role: 'textbox', name: 'Card', value_hidden: true });
  expect(byName['Saved card']).toEqual({ id: byName['Saved card'].id, role: 'combobox', name: 'Saved card', value_hidden: true });
  expect(JSON.stringify(read)).not.toContain('4242424242424242');
  const refused = async (step: Record<string, unknown>) => {
    const reply = await act(step);
    expect(reply.status, `${JSON.stringify(step)}: ${reply.body.toString()}`).toBe(403);
    expect(reply.json().error).toBe('password_field');
  };
  await refused({ action: 'type', element: byName.Card.id, text: '4111111111111111' });
  await refused({ action: 'press', element: byName.Card.id, key: 'Backspace' });
  await refused({ action: 'select', element: byName['Saved card'].id, value: 'Amex' });
  // A click puts the focus there; an editing key into it is still refused.
  expect((await act({ action: 'click', element: byName.Card.id })).status).toBe(200);
  await refused({ action: 'press', key: 'Backspace' });
  await refused({ action: 'type', focused: true, text: '4111', submit: false });
  expect(await fieldValue('/card-named', '[name=card_number]')).toBe('4242424242424242');
  expect(await fieldValue('/card-named', '[name=card_no]')).toBe('1');
  // The field named for no card takes typing, and only the card fields are blacked out, the frame's read in its own world.
  expect((await act({ action: 'type', element: byName['Name on card'].id, text: 'Ada' })).status).toBe(200);
  expect(await fieldValue('/card-named', '[name=cardholderName]')).toBe('Ada');
  expect(await blackIn('/card-named', [[195, 60], [195, 180], [195, 280], [50, 280]])).toEqual([true, false, true, false]);
});

test("refuses a drag that starts on a field page.json's card-field rule names for a card or drops onto one, by element and by position, and drags between ordinary fields", async () => {
  await openAt('/drag-card');
  const [card, notes, name] = [await element('Card'), await element('Notes'), await element('Name')];
  const refused = async (step: Record<string, unknown>, what: string) => {
    const reply = await act(step);
    expect(reply.status, `${JSON.stringify(step)}: ${reply.body.toString()}`).toBe(403);
    expect(reply.json()).toMatchObject({ error: 'password_field', message: expect.stringContaining(what) });
  };
  await refused({ action: 'drag', from: { element: card }, to: { element: notes } }, "the drag's start");
  await refused({ action: 'drag', from: { x: 150, y: 20 }, to: { x: 150, y: 100 }, coords: 'page' }, "the drag's start");
  await refused({ action: 'drag', from: { element: notes }, to: { element: card } }, 'the drop target');
  await refused({ action: 'drag', from: { x: 150, y: 180 }, to: { x: 150, y: 20 }, coords: 'page' }, 'the drop target');
  expect(await fieldValue('/drag-card', 'textarea')).toBe('');
  expect(await fieldValue('/drag-card', '[name=card_number]')).toBe('4242424242424242');
  // A drag between ordinary fields runs.
  const ordinary = await act({ action: 'drag', from: { element: name }, to: { element: notes } });
  expect(ordinary.status, ordinary.body.toString()).toBe(200);
  expect(JSON.stringify(await page())).not.toContain('4242424242424242');
});

/* Runs `code` in the page at `route`, in the page's own world, as the
   page's own script would. */
async function inPage(route: string, code: string): Promise<unknown> {
  return app.evaluate(({ webContents }, { at, script }) => webContents.getAllWebContents().find((contents) => contents.getURL() === at)?.executeJavaScript(script), { at: `${origin}${route}`, script: code });
}

test("names the node the focus rests on in a page read: the same token while it stays, another once the page moves the focus to another button while a card waits, and one inside another site's frame", async () => {
  await openAt('/focus-move');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  expect(await page(), 'nothing has the focus yet').not.toHaveProperty('focus');
  expect((await act({ action: 'click', element: await element('Pay') })).status).toBe(200);
  // The read when the card shows, and again while it waits.
  const shown: string = (await page()).focus;
  expect(shown).toEqual(expect.any(String));
  expect((await page()).focus).toBe(shown);
  // While the card waits, the page moves the focus to another button.
  await inPage('/focus-move', 'document.getElementById("delete").focus()');
  const approved: string = (await page()).focus;
  expect(approved).toEqual(expect.any(String));
  expect(approved).not.toBe(shown);
  // Back on the first button, the token is the first one again.
  await inPage('/focus-move', 'document.getElementById("pay").focus()');
  expect((await page()).focus).toBe(shown);
  // Inside another site's frame, each field by its own token.
  expect((await act({ action: 'click', x: 20, y: 140, coords: 'page', into_frame: true })).status).toBe(200);
  const inFrame: string = (await page()).focus;
  expect(inFrame).toEqual(expect.any(String));
  expect([shown, approved]).not.toContain(inFrame);
  expect((await page()).focus).toBe(inFrame);
  expect((await act({ action: 'click', x: 20, y: 240, coords: 'page', into_frame: true })).status).toBe(200);
  const onPassword: string = (await page()).focus;
  expect([shown, approved, inFrame]).not.toContain(onPassword);
  expect(onPassword).toEqual(expect.any(String));
});

test("says what holds the focus in every page read and the page after a step: nothing, a listed button by its number, anywhere inside another site's frame by that frame's place, and a frame a control keeps in a closed shadow root by the place the read lists it at with no box", async () => {
  await openAt('/focus-move');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  await inPage('/focus-move', 'document.activeElement.blur()');
  expect((await page()).focus_on).toEqual({ kind: 'none' });
  const pay = await element('Pay');
  const clicked = await act({ action: 'click', element: pay, include_page: true });
  expect(clicked.status, clicked.body.toString()).toBe(200);
  expect(clicked.json().page.focus_on).toEqual({ kind: 'element', element: pay });
  await inPage('/focus-move', 'document.getElementById("delete").focus()');
  expect((await page()).focus_on).toEqual({ kind: 'element', element: await element('Delete account') });
  // Into the embedded form's field, then its password field: anywhere inside that frame.
  expect((await act({ action: 'click', x: 20, y: 140, coords: 'page', into_frame: true })).status).toBe(200);
  expect((await page()).focus_on).toEqual({ kind: 'frame', frame: 0 });
  expect((await act({ action: 'click', x: 20, y: 240, coords: 'page', into_frame: true })).status).toBe(200);
  expect((await page()).focus_on).toEqual({ kind: 'frame', frame: 0 });
  /* A control listed with a number whose closed shadow root keeps another
     site's frame: the page's world stops at the control, and the debugger
     follows the focus on into the frame, which the read lists with no box,
     by its address alone: the one frame listed so at that address. */
  await openAt('/sealed-frame');
  await expect.poll(async () => (await page()).frames.map((f: { box: unknown }) => f.box), { timeout: 10_000 }).toEqual([null]);
  // A click by position there lands on the control, so the frame's own script takes the focus, as its Buy button would.
  await inChildFrame('/sealed-frame', 'document.querySelector("button").focus()');
  await expect.poll(() => inPage('/sealed-frame', 'document.activeElement && document.activeElement.id')).toBe('w');
  expect((await page()).focus_on).toEqual({ kind: 'frame', frame: 0 });
});

/* Runs `code` in the first child frame of the page at `route`, in that
   frame's own world, as the frame's own script would. */
async function inChildFrame(route: string, code: string): Promise<unknown> {
  return app.evaluate(({ webContents }, { at, script }) => webContents.getAllWebContents().find((contents) => contents.getURL() === at)?.mainFrame.frames[0]?.executeJavaScript(script), { at: `${origin}${route}`, script: code });
}

/* Runs `code` in frame `index` of the first child frame of the page at
   `route`, in that frame's own world. */
async function inGrandchildFrame(route: string, index: number, code: string): Promise<unknown> {
  return app.evaluate(({ webContents }, { at, nth, script }) => webContents.getAllWebContents().find((contents) => contents.getURL() === at)?.mainFrame.frames[0]?.frames[nth]?.executeJavaScript(script), { at: `${origin}${route}`, nth: index, script: code });
}

test("types into the field the focus rests on in a frame of yet another site inside another site's frame, and names that node, so a focus that moves from one such frame to another while a card waits changes the token", async () => {
  await openAt('/nested-focus');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  await expect.poll(() => inChildFrame('/nested-focus', 'frames.length'), { timeout: 10_000 }).toBe(2);
  await expect.poll(() => inGrandchildFrame('/nested-focus', 0, '!!document.getElementById("u")'), { timeout: 10_000 }).toBe(true);
  // Into the field of the first of the two frames inside another site's frame.
  const clicked = await act({ action: 'click', x: 20, y: 20, coords: 'page', into_frame: true });
  expect(clicked.status, clicked.body.toString()).toBe(200);
  expect(await inChildFrame('/nested-focus', 'document.activeElement === document.querySelectorAll("iframe")[0]')).toBe(true);
  // The field takes a focused type, read in its own frame's world, since the frame around it holds nothing secret beside it.
  const typed = await act({ action: 'type', focused: true, text: '94110', submit: false });
  expect(typed.status, typed.body.toString()).toBe(200);
  expect(await inGrandchildFrame('/nested-focus', 0, 'document.getElementById("u").value')).toBe('94110');
  const first: string = (await page()).focus;
  expect(first).toEqual(expect.any(String));
  expect((await page()).focus, 'the focus stays').toBe(first);
  // While the card waits, the page moves the focus into the second one.
  await inChildFrame('/nested-focus', 'document.querySelectorAll("iframe")[1].focus()');
  expect(await inChildFrame('/nested-focus', 'document.activeElement === document.querySelectorAll("iframe")[1]')).toBe(true);
  const second: string = (await page()).focus;
  expect(second).toEqual(expect.any(String));
  expect(second).not.toBe(first);
});

test("refuses a focused type, and an editing key, into a frame of yet another site inside another site's frame that holds a password beside it", async () => {
  await openAt('/nested-secret');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  await expect.poll(() => inGrandchildFrame('/nested-secret', 0, '!!document.getElementById("u")'), { timeout: 10_000 }).toBe(true);
  // Into the field of the frame inside another site's frame, clicked again until a frame just loaded takes the press there.
  await expect.poll(async () => {
    const clicked = await act({ action: 'click', x: 20, y: 20, coords: 'page', into_frame: true });
    expect(clicked.status, clicked.body.toString()).toBe(200);
    return inGrandchildFrame('/nested-secret', 0, 'document.activeElement && document.activeElement.id');
  }, { timeout: 10_000 }).toBe('u');
  const typed = await act({ action: 'type', focused: true, text: '94110', submit: false });
  expect(typed.status, typed.body.toString()).toBe(409);
  expect(typed.json().error).toBe('focus_unreadable');
  const pressed = await act({ action: 'press', key: 'a' });
  expect(pressed.status, pressed.body.toString()).toBe(403);
  expect(pressed.json().error).toBe('password_field');
  expect(await inGrandchildFrame('/nested-secret', 0, 'document.getElementById("u").value')).toBe('');
  // A key that edits nothing still goes in.
  expect((await act({ action: 'press', key: 'Tab' })).status).toBe(200);
});

test("places each frame on its page whatever scrolls, the page or a column inside it, and moves it when the column's content moves it", async () => {
  await openAt('/column-frame');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(2);
  type Place = { box: { x: number; y: number }; at: { x: number; y: number } };
  const places = async (): Promise<Record<string, Place>> => Object.fromEntries((await page()).frames
    .map((frame: { url: string } & Place) => [new URL(frame.url).pathname, { box: frame.box, at: frame.at }]));
  const before = await places();
  expect(before['/buy'].at).toEqual({ x: 0, y: 300 });
  expect(before['/player'].at).toEqual({ x: expect.any(Number), y: expect.any(Number) });
  // The column scrolls: the frame in it moves on screen, and no at changes.
  await inPage('/column-frame', 'document.getElementById("col").scrollTop = 150');
  const inColumn = await places();
  expect(inColumn['/buy'].box).not.toEqual(before['/buy'].box);
  expect(inColumn['/buy'].at).toEqual(before['/buy'].at);
  expect(inColumn['/player'].at).toEqual(before['/player'].at);
  // The page scrolls: the column's frame moves on screen, the fixed one stays, and no at changes.
  await inPage('/column-frame', 'scrollTo(0, 100)');
  const onPage = await places();
  expect(onPage['/buy'].box).not.toEqual(inColumn['/buy'].box);
  expect(onPage['/player'].box).toEqual(before['/player'].box);
  expect(onPage['/buy'].at).toEqual(before['/buy'].at);
  expect(onPage['/player'].at).toEqual(before['/player'].at);
  // The column's content above the frame grows: the frame moved on its page.
  await inPage('/column-frame', 'document.getElementById("above").style.height = "350px"');
  await expect.poll(async () => (await places())['/buy'].at).toEqual({ x: 0, y: 350 });
});

test('types spaces into a field inside a button, or a div whose Space key clicks it, by number and focused, and clicks neither', async () => {
  await openAt('/in-button');
  const value = (id: string): Promise<string> => app.evaluate(({ webContents }, { at, field }) => webContents.getAllWebContents()
    .find((contents) => contents.getURL() === at)?.executeJavaScript(`document.getElementById(${JSON.stringify(field)}).value`), { at: `${origin}/in-button`, field: id });
  for (const [name, id] of [['Reason', 'reason'], ['Why', 'why']]) {
    const typed = await act({ action: 'type', element: await element(name), text: 'a b' });
    expect(typed.status, typed.body.toString()).toBe(200);
    const focused = await act({ action: 'type', focused: true, text: ' c d', submit: false });
    expect(focused.status, focused.body.toString()).toBe(200);
    expect(await value(id), name).toBe('a b c d');
    expect((await page()).title, name).toBe('In button');
  }
});

test('refuses an editing key into a password field the page keeps in a closed shadow root, and types into an ordinary field there', async () => {
  await openAt('/closed-fields');
  expect((await act({ action: 'click', x: 20, y: 20, coords: 'page' })).status).toBe(200);
  const typed = await act({ action: 'press', key: 'a' });
  expect(typed.status, typed.body.toString()).toBe(200);
  await expect.poll(() => log.filter((e) => e.type === 'closed-key')).toEqual([{ type: 'closed-key', key: 'a', target: 'u', isTrusted: true }]);
  log = [];
  expect((await act({ action: 'click', x: 20, y: 120, coords: 'page' })).status).toBe(200);
  const refused = await act({ action: 'press', key: 'a' });
  expect(refused.status, refused.body.toString()).toBe(403);
  expect(refused.json().error).toBe('password_field');
  expect((await act({ action: 'press', key: 'ArrowLeft' })).status).toBe(200);
  await expect.poll(() => log.filter((e) => e.type === 'closed-key').map((e) => e.key)).toEqual(['ArrowLeft']);
});

test("refuses an editing key into the password field of another site's form the page keeps in a closed shadow root, and types into its ordinary field", async () => {
  await openAt('/closed-frame-fields');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  expect((await act({ action: 'click', x: 20, y: 20, coords: 'page', into_frame: true })).status).toBe(200);
  const typed = await act({ action: 'press', key: 'a' });
  expect(typed.status, typed.body.toString()).toBe(200);
  await expect.poll(() => log.filter((e) => e.type === 'frame-key')).toEqual([{ type: 'frame-key', key: 'a', target: 'u', isTrusted: true }]);
  log = [];
  expect((await act({ action: 'click', x: 20, y: 120, coords: 'page', into_frame: true })).status).toBe(200);
  const refused = await act({ action: 'press', key: 'a' });
  expect(refused.status, refused.body.toString()).toBe(403);
  expect(refused.json().error).toBe('password_field');
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(log.filter((e) => e.type === 'frame-key')).toEqual([]);
});

test("blacks out the password field of another site's embedded form in a screenshot, and shows the rest of the form", async () => {
  await openAt('/frame-fields');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  // The frame is 400 CSS pixels wide at the page's top left; its box says how the screenshot scales.
  const [frame] = (await page()).frames;
  const scale = frame.box.width / 400;
  const shot = await call('GET', `/sessions/${SESSION}/screenshot?quality=95`);
  expect(shot.status, shot.body.toString()).toBe(200);
  // CSS points: three in the password field (0, 100) to (300, 140), then the ordinary field and the form's background.
  const points = [[10, 105], [150, 120], [290, 135], [150, 20], [350, 170]].map(([x, y]) => [Math.round(x * scale), Math.round(y * scale)]);
  const pixels: number[][] = await app.evaluate(({ nativeImage }, { jpeg, at }) => {
    const image = nativeImage.createFromBuffer(Buffer.from(jpeg, 'base64'));
    const { width } = image.getSize();
    const bitmap = image.toBitmap();
    return at.map(([x, y]) => [...bitmap.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)]);
  }, { jpeg: shot.body.toString('base64'), at: points });
  const dark = pixels.map((rgb) => rgb.every((channel) => channel < 40));
  expect(dark).toEqual([true, true, true, false, false]);
});

test("blacks out a card field in the page's own frame kept in a closed shadow root, where the page's search can't reach it", async () => {
  await openAt('/closed-same-card');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  // CSS points: three on the card number, then the form's background.
  expect(await blackIn('/closed-same-card', [[110, 60], [190, 60], [280, 60], [50, 20]])).toEqual([true, true, true, false]);
});

test("marks secret another site's form that keeps a card frame in a closed shadow root, and blacks out the card number there while the rest of the form shows", async () => {
  await openAt('/sealed-card-form');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  await expect.poll(async () => (await page()).frames[0].secret, { timeout: 10_000 }).toBe(true);
  // CSS points: three on the card number, then the form's gray text line, its background beside and below the card frame, and the page past the form.
  expect(await blackIn('/sealed-card-form', [[110, 105], [195, 120], [280, 135], [60, 9], [350, 20], [50, 220], [450, 100]])).toEqual([true, true, true, false, false, false, false]);
});

test("blacks out a card field the page keeps in a closed shadow root, and one another site's frame keeps in one, though no frame or search of the page reaches it", async () => {
  await openAt('/closed-card');
  // CSS points: three on the card number, then the page beside it.
  expect(await blackIn('/closed-card', [[110, 45], [195, 60], [280, 75], [50, 60]])).toEqual([true, true, true, false]);
  await openAt('/closed-card-frame');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  expect(await blackIn('/closed-card-frame', [[110, 245], [195, 260], [280, 275], [50, 260]])).toEqual([true, true, true, false]);
});

test("blacks out a card field the page's own frame keeps in a closed shadow root of its own document, and one a frame of the page's origin keeps so inside another site's frame, and marks that site's frame secret", async () => {
  await openAt('/own-closed-card-frame');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  // CSS points: three on the card number, then the frame's background beside it.
  expect(await blackIn('/own-closed-card-frame', [[110, 245], [195, 260], [280, 275], [50, 290]])).toEqual([true, true, true, false]);
  await openAt('/sealed-nest');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  await expect.poll(async () => (await page()).frames[0].secret, { timeout: 10_000 }).toBe(true);
  // The checkout inside another site's frame is blacked out whole; the page past it shows.
  expect(await blackIn('/sealed-nest', [[110, 245], [195, 260], [280, 275], [450, 100]])).toEqual([true, true, true, false]);
});

test("reads Stripe's pricing table frame as any other site's frame, shown in a screenshot and not secret, while an Elements card frame beside it stays blacked out whole and secret", async () => {
  await openAt('/pricing-frames');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(2);
  await expect.poll(async () => (await page()).frames.map((frame: { url: string; secret?: boolean }) => [frame.url, frame.secret ?? 'left out']), { timeout: 10_000 }).toEqual([
    ['https://js.stripe.com/v3/pricing-table-app-571b0a144212181e10972b71c823806cd7d52fc3.html', false],
    ['https://js.stripe.com/v3/elements-inner-card-9f2c1d8e.html', true],
  ]);
  // CSS points: two in the pricing table, two in the card frame.
  expect(await blackIn('/pricing-frames', [[50, 50], [250, 50], [50, 250], [250, 250]])).toEqual([false, false, true, true]);
});

/* page.json's card rule reads each part of a form once, so a page whose
   labels run to 20,000 characters reads in the time any page does. Read on
   the whole text before each exempt match, each 'gift card number ' label
   took 0.6 to 2.2 s in V8. The fastest of three reads absorbs a busy
   machine's pauses. */
test("reads a page whose fields' labels run to 20,000 characters in the time any page reads, and names its card fields by page.json's one rule", async () => {
  await openAt('/long-labels');
  let fastest = Infinity;
  let snapshot: any = null;
  for (let read = 0; read < 3; read += 1) {
    const started = Date.now();
    snapshot = await page();
    fastest = Math.min(fastest, Date.now() - started);
  }
  expect(snapshot.elements.map((e: { name: string; value_hidden?: boolean }) => [e.name, e.value_hidden === true])).toEqual([
    ['Field 0', false], ['Field 1', false], ['Field 2', false], ['Field 3', true], ['Field 4', true],
    ['Field 5', false], ['Field 6', true], ['Field 7', false], ['Field 8', false], ['Field 9', true], ['Field 10', false], ['Field 11', false],
  ]);
  expect(JSON.stringify(snapshot)).not.toMatch(/4111111111111114|4111111111111115|4111111111111117|4111111111111120/);
  expect(fastest).toBeLessThan(1_000);
});

/* Each screenshot reads another site's frame through its own attach of the
   debugger. Chromium keeps the frame's isolated world from one attach to the
   next, so the field the first screenshot's read saw as secret stays secret
   in the second one's (browser-frames.ts). */
test("keeps blacking out the password field of another site's embedded form once the person shows it, as the screenshot before saw it", async () => {
  await openAt('/frame-fields');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  // CSS points: three in the password field (0, 100) to (300, 140), then the ordinary field.
  const points = [[10, 105], [150, 120], [290, 135], [150, 20]];
  expect(await blackIn('/frame-fields', points)).toEqual([true, true, true, false]);
  // The person clicks "Show password": the field's type is text now, and nothing in it says it is a password.
  const shown = await app.evaluate(({ webContents }, at) => webContents.getAllWebContents().find((contents) => contents.getURL() === at)?.mainFrame.framesInSubtree
    .find((frame) => frame.url.endsWith('/fields'))?.executeJavaScript('document.getElementById("p").type = "text"'), `${origin}/frame-fields`);
  expect(shown).toBe('text');
  expect(await blackIn('/frame-fields', points), 'shown').toEqual([true, true, true, false]);
});

/* Attaches or detaches the debugger of the page at `route` from outside the
   browser, as something else holding it would. */
async function holdDebugger(route: string, hold: boolean): Promise<void> {
  await app.evaluate(({ webContents }, { at, attach }) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL() === at);
    if (attach) contents?.debugger.attach('1.3');
    else if (contents?.debugger.isAttached()) contents.debugger.detach();
  }, { at: `${origin}${route}`, attach: hold });
}

test("takes no screenshot while something else holds the debugger when the page keeps a frame its search can't reach, and blacks out whole another site's frame it found", async () => {
  await openAt('/closed-same-card');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  await holdDebugger('/closed-same-card', true);
  try {
    const shot = await call('GET', `/sessions/${SESSION}/screenshot?quality=95`);
    expect(shot.status, shot.body.toString()).toBe(500);
    expect(shot.json()).toMatchObject({ error: 'internal', message: expect.stringContaining("couldn't read every frame") });
  } finally {
    await holdDebugger('/closed-same-card', false);
  }
  await openAt('/frame-fields');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  await holdDebugger('/frame-fields', true);
  try {
    // CSS points: the ordinary field and the password field, both inside the frame.
    expect(await blackIn('/frame-fields', [[150, 20], [150, 120], [350, 170]])).toEqual([true, true, true]);
  } finally {
    await holdDebugger('/frame-fields', false);
  }
});

test("blacks out a card field where another site's frame draws it at twice its size", async () => {
  await openAt('/scaled-card');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  // CSS points: three on the card number, drawn from (200, 80) to (580, 160); then the frame's background, where an unscaled mask would land.
  expect(await blackIn('/scaled-card', [[220, 120], [390, 120], [560, 150], [150, 60], [100, 170]])).toEqual([true, true, true, false, false]);
});

test("blacks out a card field where another site's frame draws it at half its size", async () => {
  await openAt('/half-card');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  // CSS points: three on the card number, drawn from (50, 20) to (145, 40); then where an unscaled mask would land, and the frame's background.
  expect(await blackIn('/half-card', [[55, 23], [97, 30], [140, 37], [200, 60], [20, 10]])).toEqual([true, true, true, false, false]);
});

test("blacks out a card field where the page's own frame draws it at twice or half its size, and the whole frame where an offset path turns it, while something else holds the debugger too", async () => {
  for (const scale of [2, 0.5]) {
    const route = `/scaled-same-card?scale=${scale}`;
    await openAt(route);
    await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
    // CSS points: three on the card number, drawn from (100, 40) to (290, 80) times the scale; then the page or the frame's background where an unscaled mask would land.
    const points = [[100 * scale + 5, 40 * scale + 3], [195 * scale, 60 * scale], [290 * scale - 5, 80 * scale - 3], scale === 2 ? [150, 60] : [200, 60]];
    expect(await blackIn(route, points), `scale ${scale}`).toEqual([true, true, true, false]);
    await holdDebugger(route, true);
    try {
      expect(await blackIn(route, points), `scale ${scale}, the debugger held`).toEqual([true, true, true, false]);
    } finally {
      await holdDebugger(route, false);
    }
  }
  await openAt('/along-same-card');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(1);
  // CSS points: both ends and the middle of the card number, the four corners of the box the frame is drawn in, then the page outside it.
  const along = [[206, 136], [284, 181], [362, 226], [103, 40], [397, 40], [103, 260], [397, 260], [50, 300]];
  const blackedOut = [true, true, true, true, true, true, true, false];
  expect(await blackIn('/along-same-card', along), 'an offset path').toEqual(blackedOut);
  await holdDebugger('/along-same-card', true);
  try {
    expect(await blackIn('/along-same-card', along), 'an offset path, the debugger held').toEqual(blackedOut);
  } finally {
    await holdDebugger('/along-same-card', false);
  }
});

test('blacks out the copy -webkit-box-reflect draws of a card field, and the whole copy of a frame, while something else holds the debugger too', async () => {
  await openAt('/reflected-card');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(2);
  const points = [
    // The page's field, its copy from (0, 60) to (190, 100), and the gap between them.
    [95, 20], [10, 80], [95, 80], [180, 80], [95, 50],
    // The page's frame's copy from (300, 110) to (600, 210), its card number's copy from (400, 130) to (590, 170), and the page below it.
    [410, 150], [495, 150], [580, 150], [320, 120], [320, 230],
    // Another site's frame's copy from (0, 360) to (300, 460), its card number's copy from (100, 380) to (290, 420), and the page beside it.
    [195, 400], [20, 370], [350, 400],
  ];
  const blackedOut = [true, true, true, true, false, true, true, true, true, false, true, true, false];
  expect(await blackIn('/reflected-card', points)).toEqual(blackedOut);
  await holdDebugger('/reflected-card', true);
  try {
    expect(await blackIn('/reflected-card', points), 'the debugger held').toEqual(blackedOut);
  } finally {
    await holdDebugger('/reflected-card', false);
  }
});

test('refuses a click whose point a frame slides over as the pointer arrives, by number and by position, and presses nothing', async () => {
  await openAt('/moving-frame');
  const byNumber = await act({ action: 'click', element: await element('Go') });
  expect(byNumber.status, byNumber.body.toString()).toBe(409);
  expect(byNumber.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('a frame') });
  await openAt('/moving-frame');
  // By position on the page's content below Go: a click by position on Go itself is refused as one on a control.
  const byPosition = await act({ action: 'click', x: 20, y: 330, coords: 'page' });
  expect(byPosition.status, byPosition.body.toString()).toBe(409);
  expect(byPosition.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('a frame') });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(log.filter((e) => e.type === 'frame-click')).toEqual([]);
  expect((await page()).title).toBe('Moving');
});

test('presses nothing with into_frame once another frame slides over the approved one as the pointer arrives, and presses the approved one when it stays', async () => {
  // The pointer starts on the page, outside the player frame, so the page sees it move.
  expect((await act({ action: 'hover', x: 700, y: 500, coords: 'page' })).status).toBe(200);
  await openAt('/swap-frame');
  await expect.poll(async () => (await page()).frames.length, { timeout: 10_000 }).toBe(2);
  const swapped = await act({ action: 'click', x: 150, y: 50, coords: 'page', into_frame: true });
  expect(swapped.status, swapped.body.toString()).toBe(409);
  expect(swapped.json()).toMatchObject({ error: 'stale_element', message: expect.stringContaining('the frame under the point (150, 50) is no longer the one there') });
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(log.filter((e) => e.type === 'frame-click' || e.type === 'player-click')).toEqual([]);
  // Read again, the Buy frame now lies under the point, and an approved press goes into it.
  const approved = await act({ action: 'click', x: 150, y: 50, coords: 'page', into_frame: true });
  expect(approved.status, approved.body.toString()).toBe(200);
  await expect.poll(() => log.filter((e) => e.type === 'frame-click')).toEqual([{ type: 'frame-click', isTrusted: true }]);
});

test('turns shared workers off, since their WebSockets skip the request listener', async () => {
  await openAt('/features');
  await expect.poll(async () => (await page()).text).toContain('SharedWorker: undefined');
});

/* The app menu's Close and Reload take Command on macOS and Control elsewhere. */
const MENU_MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

test("keeps the agent's close and reload chords in the page, away from the pane's claims and the app menu", async () => {
  await openAt('/form');
  await markPage();
  await shell.evaluate(() => { (window as any).inAppBrowserE2eMarker = 'kept'; });
  // A menu shortcut acts on the focused window.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.focus());
  for (const key of [`${MENU_MODIFIER}+w`, `${MENU_MODIFIER}+r`]) {
    const pressed = await act({ action: 'press', key });
    expect(pressed.status, pressed.body.toString()).toBe(200);
  }
  /* The page got both keys itself. The agent's keys never reach the view's
     before-input-event, where the pane claims a person's reload chord, and
     carry no native key code, so an unhandled one never reaches the menu.
     On macOS a key that main sends can't reach the menu either way, so the
     window checks below bite only outside it. */
  await expect.poll(() => ['w', 'r'].every((key) => log.some((e) => e.type === 'keydown' && e.key === key && e.isTrusted))).toBe(true);
  // Long enough for a menu shortcut to have closed or reloaded the window.
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect(await shell.evaluate(() => (window as any).inAppBrowserE2eMarker)).toBe('kept');
  expect(await pageMark()).toBe('kept');
  expect((await page()).url).toBe(`${origin}/form`);
});

test("reloads the site, not the app, on the person's reload chord", async () => {
  await openAt('/form');
  await shell.evaluate((id) => (window as any).antontron.browser.show(id, { x: 400, y: 0, width: 800, height: 800 }), SESSION);
  await shell.evaluate(() => { (window as any).inAppBrowserE2eMarker = 'kept'; });
  const modifier = process.platform === 'darwin' ? 'meta' : 'control';
  for (const modifiers of [[modifier], [modifier, 'shift']] as Array<Array<'meta' | 'control' | 'shift'>>) {
    await markPage();
    // A person's keys, as the OS hands them to the focused view.
    await app.evaluate(({ BrowserWindow, webContents }, { at, held }) => {
      BrowserWindow.getAllWindows()[0]?.focus();
      const tab = webContents.getAllWebContents().find((contents) => contents.getURL() === at);
      tab?.focus();
      tab?.sendInputEvent({ type: 'keyDown', keyCode: 'R', modifiers: held });
      tab?.sendInputEvent({ type: 'keyUp', keyCode: 'R', modifiers: held });
    }, { at: `${origin}/form`, held: modifiers });
    await expect.poll(pageMark, { message: `${modifiers.join('+')}+R reloads the site` }).toBeNull();
  }
  /* The app stays as it was. On macOS a key that main sends can't reach the
     menu, so the poll above is what fails there without the pane's claim.
     Elsewhere the menu's Reload and Force Reload act on the focused view, the
     tab, so the site reloads with or without the claim; browser-view.test.ts
     covers the claim on every platform. */
  expect(await shell.evaluate(() => (window as any).inAppBrowserE2eMarker)).toBe('kept');
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await shell.evaluate(() => (window as any).antontron.browser.hide());
});

test('takes a labelled JPEG screenshot with its size', async () => {
  const shot = await call('GET', `/sessions/${SESSION}/screenshot?annotate=true&format=jpeg&quality=70`);
  expect(shot.status).toBe(200);
  expect(shot.headers['content-type']).toBe('image/jpeg');
  expect([...shot.body.subarray(0, 2)]).toEqual([0xff, 0xd8]);
  expect(Number(shot.headers['x-image-width'])).toBeGreaterThan(100);
  expect(Number(shot.headers['x-image-width'])).toBeLessThanOrEqual(1024);
});

test('hands the browser to the person, and only their Done hands it back', async () => {
  const handed = await call('POST', `/sessions/${SESSION}/control`, { holder: 'human', reason: 'Please sign in' });
  expect(handed.json()).toMatchObject({ holder: 'human', by: 'agent' });
  expect((await call('GET', `/sessions/${SESSION}/page`)).status).toBe(409);
  const takeBack = await call('POST', `/sessions/${SESSION}/control`, { holder: 'agent', reason: '' });
  expect(takeBack.status).toBe(403);
  expect(takeBack.json().error).toBe('person_only');
  await shell.evaluate((id) => (window as any).antontron.browser.handBack(id), SESSION);
  const info = (await call('GET', `/sessions/${SESSION}`)).json();
  expect(info.control).toMatchObject({ holder: 'agent', by: 'person', seq: handed.json().seq + 1 });
});

/* action.json: a Take over past a step's last check ends its wait or its
   page load there, and the step answers 200 with no page, changed null and
   taken_over, though the person handed the browser back before it answers. */
test("answers a wait and a navigation the person's Take over cuts short with 200, no page and taken_over, at once", async () => {
  await openAt('/form');
  /* Each would answer about 7.7 s after the Take over had it run on: the
     wait's 10 s, and /stalled's page, which answers 8 s after the request.
     Cut short, each answers at once; 4 s leaves room for a busy machine. */
  const steps: Array<[string, Record<string, unknown>]> = [
    ['a wait', { action: 'wait', ms: 8_000, include_page: true }],
    ['a navigation still loading', { action: 'navigate', url: `${origin}/stalled`, include_page: true }],
  ];
  for (const [what, step] of steps) {
    const running = act(step);
    await new Promise((resolve) => setTimeout(resolve, 300));
    const tookOver = Date.now();
    await shell.evaluate((id) => (window as any).antontron.browser.takeOver(id), SESSION);
    await shell.evaluate((id) => (window as any).antontron.browser.handBack(id), SESSION);
    const reply = await running;
    expect(Date.now() - tookOver, what).toBeLessThan(4_000);
    expect(reply.status, `${what}: ${reply.body.toString()}`).toBe(200);
    expect(reply.json(), what).toMatchObject({ ok: true, changed: null, taken_over: true });
    expect(reply.json(), what).not.toHaveProperty('page');
  }
  // A new page ends /stalled's load, which the person's Take over left running.
  await openAt('/form');
  // The next step, with no Take over, carries its page and no taken_over.
  const next = await act({ action: 'wait', ms: 100, include_page: true });
  expect(next.json()).toHaveProperty('page');
  expect(next.json()).not.toHaveProperty('taken_over');
});

/* A step whose press or key sits in the page's handler when the person
   takes over: the input reached the page, so the step ran and the Take
   over cut it short (200, taken_over). Just before the debugger goes, the
   step lets go of the button or key it holds down, as the web pod sends a
   release after its press, so the page gets its mouseup, and its click, or
   its keyup once the handler ends, and never keeps a button or key held
   for the person. */
test("lets go of the button or key a step holds down when the person takes over while its press is in the page's handler, so the page gets the release", async () => {
  test.setTimeout(60_000);
  const steps: Array<[string, string, string, string[]]> = [
    ['a click', '/busy-press', 'Sync', ['mousedown', 'mouseup', 'click']],
    ['an Enter', '/busy-key', 'Reply', ['keydown:Enter', 'keyup:Enter']],
  ];
  for (const [what, route, name, events] of steps) {
    await openAt(route);
    const id = await element(name);
    let step: Record<string, unknown> = { action: 'click', element: id };
    if (name === 'Reply') {
      expect((await act({ action: 'click', element: id })).status).toBe(200);
      step = { action: 'press', key: 'Enter' };
    }
    await app.evaluate(({ webContents }, at) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL() === at);
      (globalThis as any).e2eBusy = false;
      contents?.on('console-message', (event: any, _level: unknown, message: unknown) => {
        if ((typeof message === 'string' ? message : event?.message) === 'e2e-busy') (globalThis as any).e2eBusy = true;
      });
    }, `${origin}${route}`);
    const running = act(step);
    await expect.poll(() => app.evaluate(() => (globalThis as any).e2eBusy), { timeout: 10_000, message: what }).toBe(true);
    // 200 ms into the handler's 2 s, the press's command is in flight.
    await new Promise((resolve) => setTimeout(resolve, 200));
    await shell.evaluate((id) => (window as any).antontron.browser.takeOver(id), SESSION);
    const reply = await running;
    await shell.evaluate((id) => (window as any).antontron.browser.handBack(id), SESSION);
    expect(reply.status, `${what}: ${reply.body.toString()}`).toBe(200);
    expect(reply.json(), what).toMatchObject({ ok: true, changed: null, taken_over: true });
    await expect.poll(() => inPage(route, 'JSON.stringify(window.events)'), { timeout: 5_000, message: what }).toBe(JSON.stringify(events));
  }
});

test('keeps the browser with the person once they fill the card field the hand-over waits for, as its page lists a secret field, until their Done', async () => {
  await openAt('/card-handover');
  const card = await element('Card number');
  expect((await page()).elements.find((e: { id: number }) => e.id === card)).toMatchObject({ value_hidden: true });
  const handed = await call('POST', `/sessions/${SESSION}/control`, { holder: 'human', reason: 'Enter your card', wait_for: { element: card, state: 'filled' } });
  expect(handed.status, handed.body.toString()).toBe(200);
  await shell.evaluate((id) => (window as any).antontron.browser.show(id, { x: 400, y: 0, width: 800, height: 800 }), SESSION);
  try {
    // The person fills the field (set here by script) and presses a key of their own.
    await inPage('/card-handover', 'document.querySelector("[name=card_number]").value = "4242424242424242"');
    await app.evaluate(({ BrowserWindow, webContents }, at) => {
      BrowserWindow.getAllWindows()[0]?.focus();
      const tab = webContents.getAllWebContents().find((contents) => contents.getURL() === at);
      tab?.focus();
      tab?.sendInputEvent({ type: 'keyDown', keyCode: 'Shift' });
      tab?.sendInputEvent({ type: 'keyUp', keyCode: 'Shift' });
    }, `${origin}/card-handover`);
    /* A field that isn't secret comes back 3 s after the person's last
       input, on the next two reads that match. */
    await new Promise((resolve) => setTimeout(resolve, 7_000));
    expect((await call('GET', `/sessions/${SESSION}`)).json().control).toMatchObject({ holder: 'human', seq: handed.json().seq });
    await shell.evaluate((id) => (window as any).antontron.browser.handBack(id), SESSION);
    expect((await call('GET', `/sessions/${SESSION}`)).json().control).toMatchObject({ holder: 'agent', by: 'person', seq: handed.json().seq + 1 });
  } finally {
    if ((await call('GET', `/sessions/${SESSION}`)).json().control.holder === 'human') {
      await shell.evaluate((id) => (window as any).antontron.browser.handBack(id), SESSION);
    }
    await shell.evaluate(() => (window as any).antontron.browser.hide());
  }
});

/* The person's own input in the tab at `at`: a key the tab sees as theirs. */
async function personKey(at: string): Promise<void> {
  await app.evaluate(({ BrowserWindow, webContents }, url) => {
    BrowserWindow.getAllWindows()[0]?.focus();
    const tab = webContents.getAllWebContents().find((contents) => contents.getURL() === url);
    tab?.focus();
    tab?.sendInputEvent({ type: 'keyDown', keyCode: 'Shift' });
    tab?.sendInputEvent({ type: 'keyUp', keyCode: 'Shift' });
  }, at);
}

test("keeps the browser with the person when they go on to another site's checkout that keeps its card field in a closed shadow root, off the payment hosts, and hands back on a page whose frames hold none", async () => {
  await openAt('/still');
  const handed = await call('POST', `/sessions/${SESSION}/control`, { holder: 'human', reason: 'Go on to the checkout', wait_for: { page: 'changes' } });
  expect(handed.status, handed.body.toString()).toBe(200);
  expect(handed.json()).toMatchObject({ watching: true });
  await shell.evaluate((id) => (window as any).antontron.browser.show(id, { x: 400, y: 0, width: 800, height: 800 }), SESSION);
  try {
    // The person goes on to the checkout, whose card form is another site's frame.
    await inPage('/still', 'location.href = "/closed-card-frame"');
    await expect.poll(() => app.evaluate(({ webContents }, at) => webContents.getAllWebContents().some((contents) => contents.getURL() === at), `${origin}/closed-card-frame`)).toBe(true);
    await personKey(`${origin}/closed-card-frame`);
    // Its page changed and settled, and the person left it alone for 3 s: only the look into its frame keeps the browser with them.
    await new Promise((resolve) => setTimeout(resolve, 7_000));
    expect((await call('GET', `/sessions/${SESSION}`)).json().control).toMatchObject({ holder: 'human', seq: handed.json().seq });
    // On a page whose frames hold nothing secret, it hands back by itself.
    await inPage('/closed-card-frame', 'location.href = "/frames"');
    await expect.poll(() => app.evaluate(({ webContents }, at) => webContents.getAllWebContents().some((contents) => contents.getURL() === at), `${origin}/frames`)).toBe(true);
    await personKey(`${origin}/frames`);
    await expect.poll(async () => (await call('GET', `/sessions/${SESSION}`)).json().control, { timeout: 15_000 })
      .toMatchObject({ holder: 'agent', by: 'person', seq: handed.json().seq + 1 });
  } finally {
    if ((await call('GET', `/sessions/${SESSION}`)).json().control.holder === 'human') {
      await shell.evaluate((id) => (window as any).antontron.browser.handBack(id), SESSION);
    }
    await shell.evaluate(() => (window as any).antontron.browser.hide());
  }
});

test("keeps the browser with the person on a page whose own frame, or a frame of its origin inside another site's frame, keeps a card field in a closed shadow root of its own document", async () => {
  test.setTimeout(90_000);
  await openAt('/still');
  const handed = await call('POST', `/sessions/${SESSION}/control`, { holder: 'human', reason: 'Go on to the checkout', wait_for: { page: 'changes' } });
  expect(handed.status, handed.body.toString()).toBe(200);
  expect(handed.json()).toMatchObject({ watching: true });
  await shell.evaluate((id) => (window as any).antontron.browser.show(id, { x: 400, y: 0, width: 800, height: 800 }), SESSION);
  try {
    for (const [from, to] of [['/still', '/own-closed-card-frame'], ['/own-closed-card-frame', '/sealed-nest']]) {
      await inPage(from, `location.href = "${to}"`);
      await expect.poll(() => app.evaluate(({ webContents }, at) => webContents.getAllWebContents().some((contents) => contents.getURL() === at), `${origin}${to}`)).toBe(true);
      await personKey(`${origin}${to}`);
      // Its page changed and settled, and the person left it alone for 3 s: only the look into its frames keeps the browser with them.
      await new Promise((resolve) => setTimeout(resolve, 7_000));
      expect((await call('GET', `/sessions/${SESSION}`)).json().control, to).toMatchObject({ holder: 'human', seq: handed.json().seq });
    }
    // On a page whose frames hold nothing secret, it hands back by itself.
    await inPage('/sealed-nest', 'location.href = "/frames"');
    await expect.poll(() => app.evaluate(({ webContents }, at) => webContents.getAllWebContents().some((contents) => contents.getURL() === at), `${origin}/frames`)).toBe(true);
    await personKey(`${origin}/frames`);
    await expect.poll(async () => (await call('GET', `/sessions/${SESSION}`)).json().control, { timeout: 15_000 })
      .toMatchObject({ holder: 'agent', by: 'person', seq: handed.json().seq + 1 });
  } finally {
    if ((await call('GET', `/sessions/${SESSION}`)).json().control.holder === 'human') {
      await shell.evaluate((id) => (window as any).antontron.browser.handBack(id), SESSION);
    }
    await shell.evaluate(() => (window as any).antontron.browser.hide());
  }
});

/* page.json's frame look whose 204 frame keeps the first document the page
   wrote a card number into, in a closed shadow root, and the same with
   that root on the document's body itself (BODY_ROOT_LOOK). */
const WRITTEN_CARD_LOOK = FRAME_LOOKS.findIndex((look) => look.name.includes('204') && look.name.includes('card number'));

/* Hands the browser over on /still, waiting for the page to change, and
   has the person go to `to` and leave it alone: only the look into its
   frame keeps the browser with them. */
async function keepsWithPerson(to: string): Promise<void> {
  await openAt('/still');
  const handed = await call('POST', `/sessions/${SESSION}/control`, { holder: 'human', reason: 'Go on to the checkout', wait_for: { page: 'changes' } });
  expect(handed.status, handed.body.toString()).toBe(200);
  expect(handed.json()).toMatchObject({ watching: true });
  await shell.evaluate((id) => (window as any).antontron.browser.show(id, { x: 400, y: 0, width: 800, height: 800 }), SESSION);
  try {
    await inPage('/still', `location.href = "${to}"`);
    await expect.poll(() => app.evaluate(({ webContents }, at) => webContents.getAllWebContents().some((contents) => contents.getURL() === at), `${origin}${to}`)).toBe(true);
    await personKey(`${origin}${to}`);
    // Its page changed and settled, and the person left it alone for 3 s: only the look into its frame keeps the browser with them.
    await new Promise((resolve) => setTimeout(resolve, 7_000));
    expect((await call('GET', `/sessions/${SESSION}`)).json().control).toMatchObject({ holder: 'human', seq: handed.json().seq });
  } finally {
    if ((await call('GET', `/sessions/${SESSION}`)).json().control.holder === 'human') {
      await shell.evaluate((id) => (window as any).antontron.browser.handBack(id), SESSION);
    }
    await shell.evaluate(() => (window as any).antontron.browser.hide());
  }
}

test("keeps the browser with the person on a page whose frame answered 204 and whose first document the page wrote a card number into", async () => {
  expect(WRITTEN_CARD_LOOK).toBeGreaterThanOrEqual(0);
  await keepsWithPerson(`/look/${WRITTEN_CARD_LOOK}`);
});

test("keeps the browser with the person on a page whose frame answered 204 and whose first document's body the page gave a closed shadow root holding a card number", async () => {
  await keepsWithPerson(`/look/${LOOKS.indexOf(BODY_ROOT_LOOK)}`);
});

test('shows the task in the pane, answers whether it draws, and hides it again', async () => {
  const shown = await shell.evaluate((id) => (window as any).antontron.browser.show(id, { x: 400, y: 0, width: 800, height: 800 }), SESSION);
  expect(shown).toEqual({ exists: true, drawn: true });
  // A stage under main's floor keeps the task shown, but nothing draws.
  expect(await shell.evaluate(() => (window as any).antontron.browser.setBounds({ x: 400, y: 0, width: 800, height: 150 }))).toEqual({ drawn: false });
  expect(await shell.evaluate(() => (window as any).antontron.browser.setBounds({ x: 400, y: 0, width: 800, height: 800 }))).toEqual({ drawn: true });
  const missing = await shell.evaluate(() => (window as any).antontron.browser.show('t-missing', { x: 400, y: 0, width: 800, height: 800 }));
  expect(missing).toEqual({ exists: false, drawn: false });
  await shell.evaluate(() => (window as any).antontron.browser.hide());
});

test('opens a popup that follows a click as a tab, with its opener, and the click answers that it changed the page', async () => {
  await openAt('/form');
  const opened = await act({ action: 'click', element: await element('Open popup') });
  expect(opened.status).toBe(200);
  expect(opened.json().changed).toBe(true);
  await expect.poll(async () => (await call('GET', `/sessions/${SESSION}/tabs`)).json().tabs.length).toBe(2);
  const tabs = (await call('GET', `/sessions/${SESSION}/tabs`)).json().tabs;
  // The agent holds the browser, so the popup opens in the background.
  expect(tabs.find((t: { active: boolean }) => t.active).id).toBe('t1');
  expect((await call('POST', `/sessions/${SESSION}/tabs/t2/activate`)).status).toBe(200);
  await expect.poll(async () => (await page()).text).toContain('has opener');
  expect((await call('DELETE', `/sessions/${SESSION}/tabs/t2`)).status).toBe(200);
});

test('refuses a popup that follows no input', async () => {
  await openAt('/autopop');
  await new Promise((resolve) => setTimeout(resolve, 2500));
  expect((await call('GET', `/sessions/${SESSION}/tabs`)).json().tabs).toHaveLength(1);
});

test('keeps a cookie across a restart, and Sign out of all sites clears it', async () => {
  await openAt('/set-cookie');
  await app.close();
  await launch();
  expect((await call('POST', '/sessions', { session_id: SESSION, url: `${origin}/echo-cookie` })).status).toBe(201);
  await expect.poll(async () => (await page()).text, { timeout: 15_000 }).toContain('cookie:[e2e=kept]');
  expect(await shell.evaluate(() => (window as any).antontron.browser.clearData())).toEqual({ ok: true });
  expect((await call('POST', '/sessions', { session_id: SESSION, url: `${origin}/echo-cookie` })).status).toBe(201);
  await expect.poll(async () => (await page()).text, { timeout: 15_000 }).toContain('cookie:[]');
});
