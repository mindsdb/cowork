import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const sibling = path.basename(process.cwd()).replace(/^cowork(?=-|$)/, 'cowork-server');
export const serverDir = path.resolve(process.env.COWORK_E2E_SERVER_DIR || path.join('..', sibling));
export const python = path.join(serverDir, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');

export async function freePort(): Promise<number> {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

export async function waitForServer(child: ChildProcess, url: string, log: string, headers: Record<string, string> = {}): Promise<Response> {
  const deadline = Date.now() + 180_000;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    try {
      const response = await fetch(url, { headers });
      if (response.ok) return response;
    } catch { /* A cold start has yet to bind the port. */ }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('Failed to start ' + url + '\n' + fs.readFileSync(log, 'utf8').slice(-3500));
}
