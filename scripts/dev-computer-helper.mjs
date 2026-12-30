#!/usr/bin/env node
// `npm run dev` on macOS: builds the "Talk to your Mac" helper
// (native/computer-helper) when its release binary is missing or older than
// its sources, so an unpackaged run finds it (src/main/computer-helper.ts).
// Elsewhere, or without Swift, it says so and lets dev start: Settings then
// shows how to build it.
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HELPER_PRODUCT = 'CoworkComputerHelper';
export const BUILD_ARGS = ['build', '-c', 'release', '--product', HELPER_PRODUCT];

/** Whether the binary needs a build: missing, or older than any source. */
export function helperStale(binaryMtimeMs, sourceMtimesMs) {
  if (binaryMtimeMs == null) return true;
  return sourceMtimesMs.some((t) => t > binaryMtimeMs);
}

function sourceTimes(pkg) {
  const times = [];
  const walk = (p) => {
    const st = fs.statSync(p);
    if (st.isDirectory()) for (const name of fs.readdirSync(p)) walk(path.join(p, name));
    else times.push(st.mtimeMs);
  };
  walk(path.join(pkg, 'Package.swift'));
  walk(path.join(pkg, 'Sources'));
  return times;
}

function main() {
  if (process.platform !== 'darwin') return;
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pkg = path.join(root, 'native', 'computer-helper');
  const binary = path.join(pkg, '.build', 'release', HELPER_PRODUCT);
  const mtime = fs.existsSync(binary) ? fs.statSync(binary).mtimeMs : null;
  if (!helperStale(mtime, sourceTimes(pkg))) return;
  console.log(`[computer-helper] building ${HELPER_PRODUCT} (swift ${BUILD_ARGS.join(' ')})…`);
  const run = spawnSync('swift', BUILD_ARGS, { cwd: pkg, stdio: 'inherit' });
  if (run.error || run.status !== 0) {
    console.warn('[computer-helper] build failed or Swift is missing: Talk to your Mac stays off. Settings says how to build it.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
