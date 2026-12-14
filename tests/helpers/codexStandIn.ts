/* What Codex's live tests run `codex exec` with: the installed `codex`, and a
   local stand-in for the Responses API that plays the model. The stand-in
   makes each function call it is given in turn, one per request, then ends
   the turn with a message, and keeps what each request carried: the output
   Codex handed back for each call so far, and the names of the tools Codex
   offered the model. */
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { findOnTabPath, readCodexVersion } from '../../src/main/factory/claude-cli';
import { isOlderVersion } from '../../src/shared/factory-cli';

/* One request the stand-in model got. */
export interface ModelRequest {
  /* The output Codex handed back for each function call so far, by call id. */
  readonly outputs: ReadonlyMap<string, string>;
  /* Every name in the request's `tools`: each tool's, and a namespace's
     beside each of its own tools'. */
  readonly toolNames: readonly string[];
}

/* One function call the stand-in model makes: a tool, in its namespace for an MCP server's. */
export interface ModelCall {
  readonly name: string;
  readonly namespace?: string;
  readonly arguments: string;
}

export interface StandInModel {
  readonly server: Server;
  /* The base_url a model provider in config.toml names. */
  readonly url: string;
  /* Each request the stand-in got, in order; the server adds to it. */
  readonly requests: ModelRequest[];
}

/* The names in a request's `tools`, a namespace's tools included. */
function namesIn(tools: unknown): string[] {
  if (!Array.isArray(tools)) return [];
  return tools.flatMap((tool: unknown) => {
    if (typeof tool !== 'object' || tool === null) return [];
    const { name, tools: inner } = tool as { name?: unknown; tools?: unknown };
    return [...(typeof name === 'string' ? [name] : []), ...namesIn(inner)];
  });
}

/* A Responses API stand-in that makes each of `calls` in turn, then ends
   the turn. Call n has the call id `call_<n>`. */
export async function standInModel(calls: readonly ModelCall[]): Promise<StandInModel> {
  const requests: ModelRequest[] = [];
  let turn = 0;
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      if (req.method !== 'POST') {
        res.writeHead(404).end();
        return;
      }
      let body: { input?: unknown; tools?: unknown } = {};
      try {
        body = JSON.parse(Buffer.concat(parts).toString('utf8')) as { input?: unknown; tools?: unknown };
      } catch { /* An empty or partial body reads as no input. */ }
      const outputs = new Map<string, string>();
      for (const item of Array.isArray(body.input) ? body.input : []) {
        const entry = item as { type?: unknown; call_id?: unknown; output?: unknown };
        if (entry.type === 'function_call_output' && typeof entry.call_id === 'string') {
          outputs.set(entry.call_id, typeof entry.output === 'string' ? entry.output : JSON.stringify(entry.output));
        }
      }
      requests.push({ outputs, toolNames: namesIn(body.tools) });
      const n = turn++;
      const id = `resp_${n}`;
      const item = n < calls.length
        ? { type: 'function_call', id: `fc_${n}`, call_id: `call_${n}`, ...calls[n] }
        : { type: 'message', role: 'assistant', id: `msg_${n}`, content: [{ type: 'output_text', text: 'done' }] };
      const events = [
        { type: 'response.created', response: { id } },
        { type: 'response.output_item.done', output_index: 0, item },
        { type: 'response.completed', response: { id, usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } },
      ];
      const data = events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
      res.writeHead(200, { 'content-type': 'text/event-stream' }).end(data);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, requests };
}

/* The folders a live test looks in for `codex`: the PATH, then
   ~/.local/bin, where Codex's own installer puts it. */
const CODEX_SEARCH_PATH = [process.env.PATH ?? '', join(homedir(), '.local', 'bin')].join(delimiter);

/* The installed `codex`, found as a tab's launch finds it (findOnTabPath()),
   or null. None on Windows, where the live tests' stub servers can't run. */
export function findCodex(): string | null {
  return process.platform === 'win32' ? null : findOnTabPath('codex', { PATH: CODEX_SEARCH_PATH });
}

/* The `codex` a live test runs, or why the test skips on this machine. */
export type LiveCodex =
  | { readonly kind: 'found'; readonly path: string; readonly version: string }
  | { readonly kind: 'skip'; readonly reason: string };

/* The installed `codex` when its version, read as a launch reads it
   (readCodexVersion()), is `minimum` or newer. */
export async function liveCodex(minimum: string): Promise<LiveCodex> {
  if (process.platform === 'win32') return { kind: 'skip', reason: 'The live Codex tests run on macOS and Linux only' };
  const path = findCodex();
  if (path === null) return { kind: 'skip', reason: 'No codex on PATH or in ~/.local/bin' };
  const read = await readCodexVersion(path, { PATH: CODEX_SEARCH_PATH });
  if (!read.ok) return { kind: 'skip', reason: `${path} --version gave no version (${read.reason})` };
  if (isOlderVersion(read.version, minimum)) return { kind: 'skip', reason: `codex ${read.version} is older than ${minimum}` };
  return { kind: 'found', path, version: read.version };
}
