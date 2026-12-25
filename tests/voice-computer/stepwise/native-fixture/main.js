// The live eval's native fixture app (ENG-5836, the owner's Chrome with an untitled hidden window): one titled window
// on screen, one untitled window off screen and one untitled window minimized, as a browser leaves behind. Run as a
// renamed copy of Electron ("Ledger Lab"); all made up. A control port on 127.0.0.1 (FIXTURE_PORT) lets the harness
// read its windows and focus the off-screen one; nothing else listens.
const { app, BrowserWindow } = require('electron');
const http = require('node:http');

const TITLE = 'Q3 budget – Ledger Lab';
const page = (title, body) => `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><title>${title}</title><body style="font:15px -apple-system;padding:20px">${body}</body>`)}`;
let titled = null;
let offscreen = null;
let minimized = null;

app.whenReady().then(() => {
  // The untitled ones first, so the titled window is the last made (the front one).
  // As a browser's helper window: untitled and smaller than a window, parked off the displays (macOS brings it onto
  // one when it is focused; it stays small).
  offscreen = new BrowserWindow({ x: -4000, y: -4000, width: 160, height: 90, minWidth: 100, minHeight: 60, title: '', show: true });
  offscreen.loadURL(page('', ''));
  offscreen.on('page-title-updated', (e) => e.preventDefault());
  minimized = new BrowserWindow({ x: 120, y: 140, width: 500, height: 300, title: '', show: true });
  minimized.loadURL(page('', ''));
  minimized.on('page-title-updated', (e) => e.preventDefault());
  minimized.once('ready-to-show', () => minimized.minimize());
  setTimeout(() => { if (!minimized.isMinimized()) minimized.minimize(); }, 800);
  titled = new BrowserWindow({ x: 160, y: 120, width: 900, height: 600, title: TITLE, show: true });
  titled.loadURL(page(TITLE, '<h1>Q3 budget</h1><p>Rent 1200 · Travel 300 · Tools 90</p>'));
  titled.on('page-title-updated', (e) => e.preventDefault());

  const windows = () => [['titled', titled], ['offscreen', offscreen], ['minimized', minimized]].map(([k, w]) => ({ k, title: w.getTitle(), focused: w.isFocused(), visible: w.isVisible(), minimized: w.isMinimized(), bounds: w.getBounds() }));
  http.createServer((req, res) => {
    if (req.url === '/state') { res.end(JSON.stringify({ windows: windows(), focused: BrowserWindow.getFocusedWindow()?.getTitle() ?? null })); return; }
    // The case's start: the app in front with its off-screen untitled window as the key window.
    if (req.url === '/focus-untitled') { app.focus({ steal: true }); offscreen.focus(); setTimeout(() => res.end(JSON.stringify({ windows: windows() })), 400); return; }
    if (req.url === '/reset') { if (!minimized.isMinimized()) minimized.minimize(); offscreen.setBounds({ x: -4000, y: -4000, width: 160, height: 90 }); res.end('{}'); return; }
    res.statusCode = 404; res.end('{}');
  }).listen(Number(process.env.FIXTURE_PORT || 0), '127.0.0.1');
});
app.on('window-all-closed', () => app.quit());
