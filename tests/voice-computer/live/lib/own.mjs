// Reads and moves limited to the harness's own windows: its Chrome window (found by a tab on a
// run-folder page), its Terminal windows (ids recorded in the run folder) and TextEdit documents
// whose file is in the run folder. Nothing here touches any other window.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { HANDS_BIN, SPACE_BIN } from './paths.mjs';

const run = promisify(execFile);
const osa = async (lines, ...argv) => (await run('osascript', [...lines.flatMap((l) => ['-e', l]), ...argv], { timeout: 20_000 })).stdout.trim();

/** The harness Chrome window's id (it has a tab on a run-folder page), or 0. */
export async function chromeWindowId(runDir) {
  const out = await osa(['on run argv', 'tell application "Google Chrome"', 'repeat with w in windows', 'repeat with t in tabs of w',
    'if (URL of t) starts with (item 1 of argv) then return id of w', 'end repeat', 'end repeat', 'end tell', 'return 0', 'end run'], `file://${runDir}`).catch(() => '0');
  return Number(out) || 0;
}
export async function chromeTabCount(id) {
  if (!id) return 0;
  return Number(await osa([`tell application "Google Chrome" to count tabs of window id ${id}`]).catch(() => '0')) || 0;
}
export async function chromeActiveUrl(id) {
  return id ? osa([`tell application "Google Chrome" to get URL of active tab of window id ${id}`]).catch(() => '') : '';
}
/** Every tab title of the harness Chrome window. */
export async function chromeTitles(id) {
  if (!id) return [];
  const out = await osa(['set out to ""', `tell application "Google Chrome" to repeat with t in tabs of window id ${id}`, 'set out to out & (title of t) & linefeed', 'end repeat', 'return out']).catch(() => '');
  return out.split('\n').filter(Boolean);
}
/** The harness Chrome window's bounds in global points: {x, y, w, h}, or null. */
export async function chromeBounds(id) {
  if (!id) return null;
  const out = await osa([`tell application "Google Chrome" to get bounds of window id ${id}`]).catch(() => '');
  const [x1, y1, x2, y2] = out.split(',').map((v) => Number(v.trim()));
  return Number.isFinite(x2) ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : null;
}
/** Sets the active tab's URL of the harness window (its own pages only). */
export async function chromeGo(id, url) {
  if (!id || !url.startsWith('file://')) throw new Error('harness pages only');
  await osa(['on run argv', `tell application "Google Chrome" to set URL of active tab of window id ${id} to (item 1 of argv)`, 'end run'], url);
}
/** "Back" on the harness window's active tab (Chrome's own scripting, no keystroke). */
export async function chromeBack(id) {
  if (id) await osa([`tell application "Google Chrome" to go back active tab of window id ${id}`]);
}

/** The harness Terminal window recorded by harness.mjs terminalCat, or 0. */
export function terminalId(runDir) {
  const f = join(runDir, '.terminal-window');
  return existsSync(f) ? Number(readFileSync(f, 'utf8').trim()) || 0 : 0;
}
export async function terminalText(id) {
  return id ? osa([`tell application "Terminal" to get contents of selected tab of window id ${id}`]).catch(() => '') : '';
}
/** A second harness Terminal window, titled `title`, in the run folder; its id. */
export async function terminalExtra(runDir, title) {
  const out = await osa(['on run argv', 'tell application "Terminal"', 'set t to do script ("cd " & quoted form of (item 1 of argv) & "; clear; echo " & quoted form of (item 2 of argv))',
    'delay 0.5', 'set w to first window whose selected tab is t', 'set custom title of selected tab of w to (item 2 of argv)', 'return id of w', 'end tell', 'end run'], runDir, title);
  return Number(out) || 0;
}
export async function terminalTitle(id, title) {
  if (id) await osa(['on run argv', `tell application "Terminal" to set custom title of selected tab of window id ${id} to (item 1 of argv)`, 'end run'], title);
}
export async function terminalClose(id) {
  if (id) await osa([`tell application "Terminal" to close window id ${id}`]).catch(() => {});
}
/** Raises a harness Terminal window (its index, then the app): no other window of the app moves. */
export async function terminalRaise(id) {
  if (id) await osa([`tell application "Terminal" to set index of window id ${id} to 1`, 'tell application "Terminal" to activate']);
}
/** Raises the harness Chrome window. */
export async function chromeRaise(id) {
  if (id) await osa([`tell application "Google Chrome" to set index of window id ${id} to 1`, 'tell application "Google Chrome" to activate']);
}

/** The TextEdit documents whose file is under the run folder: [{name, path, chars}]. */
export async function textEditDocs(runDir) {
  const out = await osa(['on run argv', 'set out to ""', 'tell application "TextEdit"', 'repeat with d in documents', 'try',
    'set p to POSIX path of (path of d)', 'if p starts with (item 1 of argv) then set out to out & (name of d) & tab & p & tab & (count of characters of (text of d)) & linefeed',
    'end try', 'end repeat', 'end tell', 'return out', 'end run'], runDir).catch(() => '');
  return out.split('\n').filter(Boolean).map((l) => { const [name, path, chars] = l.split('\t'); return { name, path, chars: Number(chars) }; });
}
/** Whether TextEdit's front window is the harness document `name`. */
export async function textEditFrontIs(name) {
  const front = await osa(['tell application "System Events" to tell process "TextEdit" to get name of front window']).catch(() => '');
  return front === name || front.startsWith(`${name} `) || front.startsWith(`${name} —`);
}
/** The harness TextEdit window's bounds in global points: {x, y, w, h}, or null. */
export async function textEditBounds(name) {
  const out = await osa(['on run argv', 'tell application "TextEdit"', 'repeat with w in windows', 'if (name of w) is (item 1 of argv) then return bounds of w', 'end repeat', 'end tell', 'return ""', 'end run'], name).catch(() => '');
  const [x1, y1, x2, y2] = out.split(',').map((v) => Number(v.trim()));
  return Number.isFinite(x2) ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : null;
}
export async function textEditMinimized(name) {
  const out = await osa(['on run argv', 'tell application "TextEdit"', 'repeat with w in windows', 'if (name of w) is (item 1 of argv) then return miniaturized of w', 'end repeat', 'end tell', 'return "missing"', 'end run'], name).catch(() => 'missing');
  return out === 'missing' ? null : out === 'true';
}
export async function textEditSetMinimized(name, on) {
  await osa(['on run argv', 'tell application "TextEdit"', 'repeat with w in windows', `if (name of w) is (item 1 of argv) then set miniaturized of w to ${on ? 'true' : 'false'}`, 'end repeat', 'end tell', 'end run'], name);
}
/** Closes the harness's TextEdit documents without saving (run-folder files only). */
export async function textEditCloseOwn(runDir) {
  await osa(['on run argv', 'tell application "TextEdit"', 'repeat with d in (documents as list)', 'try',
    'if (POSIX path of (path of d)) starts with (item 1 of argv) then close d saving no', 'end try', 'end repeat', 'end tell', 'end run'], runDir).catch(() => {});
}

/** The app in front, and its front window's title (System Events). */
export async function front() {
  const app = await osa(['tell application "System Events" to get name of first application process whose frontmost is true']).catch(() => '');
  const title = app ? await osa(['on run argv', 'tell application "System Events" to tell process (item 1 of argv) to get name of front window', 'end run'], app).catch(() => '') : '';
  return { app, title };
}
/** A keystroke into the app in front, only when its front window is the one named (a harness window). */
export async function keystrokeInto(app, windowTitle, key, modifiers = []) {
  const f = await front();
  if (f.app !== app || !(f.title === windowTitle || f.title.startsWith(windowTitle))) throw new Error('own-windows check: the harness window is not in front for a keystroke');
  const using = modifiers.length ? ` using {${modifiers.map((m) => `${m} down`).join(', ')}}` : '';
  const isText = key.length > 1 && !/^(return|escape|tab|pagedown)$/.test(key);
  const code = { return: 36, escape: 53, tab: 48, pagedown: 121 }[key];
  await osa([code !== undefined ? `tell application "System Events" to key code ${code}${using}` : `tell application "System Events" to keystroke ${JSON.stringify(key)}${isText ? '' : using}`]);
}

/** The hands tool: pointer, clipboard (test values only), AX lookups on harness windows. */
export const hands = async (...argv) => (await run(HANDS_BIN, argv.map(String), { timeout: 15_000 })).stdout;
export const spaceNow = async () => (await run(SPACE_BIN, [], { timeout: 5_000 }).catch(() => ({ stdout: '0' }))).stdout.trim();
export const chromePid = async () => (await run('pgrep', ['-x', 'Google Chrome']).catch(() => ({ stdout: '' }))).stdout.trim().split('\n')[0] || '';
export const appPid = async (name) => (await run('pgrep', ['-x', name]).catch(() => ({ stdout: '' }))).stdout.trim().split('\n')[0] || '';

/** The text of the harness TextEdit document `name` (a run-folder fixture), or null when it isn't open. */
export async function textEditText(runDir, name) {
  const out = await osa(['on run argv', 'tell application "TextEdit"', 'repeat with d in documents', 'try',
    'if (name of d) is (item 2 of argv) and (POSIX path of (path of d)) starts with (item 1 of argv) then return "1" & (text of d)',
    'end try', 'end repeat', 'end tell', 'return ""', 'end run'], runDir, name).catch(() => '');
  return out ? out.slice(1) : null;
}
/** Raises the harness TextEdit document's window and the app. */
export async function textEditRaise(name) {
  await osa(['on run argv', 'tell application "TextEdit"', 'repeat with w in windows', 'if (name of w) is (item 1 of argv) then set index of w to 1', 'end repeat', 'activate', 'end tell', 'end run'], name);
}
/** The pointer's global point: {x, y}. */
export async function pointer() {
  const [x, y] = (await hands('where')).trim().split(' ').map(Number);
  return { x, y };
}
