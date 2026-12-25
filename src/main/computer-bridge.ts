/*
 * The computer-control bridge: the routes anton's `computer` tool calls
 * (contract §1), served by Electron main on 127.0.0.1 only.
 *
 * The hardening is browser-bridge.ts's: every request must carry this
 * launch's key as `Authorization: Bearer`, compared in constant time; the
 * Host header must be exactly 127.0.0.1:<port>; any request a web browser
 * sends (Origin or Sec-Fetch-* headers) is refused with 403; no CORS headers
 * are ever sent; JSON bodies are capped at 256 KB.
 *
 * The bridge keeps the display geometry of its last 8 frames, maps /act's
 * frame pixels to global points with it, and hands the helper commands in
 * points. A command that fails a check here (its shape, its bounds, a
 * refused chord) fails in its place in the batch: the ones before it run,
 * the ones after it are skipped. Every refusal is `{ok: false, error, message}`.
 */

import * as http from 'http';
import { timingSafeEqual } from 'crypto';
import type { AddressInfo } from 'net';
import { diagnostic } from '../shared/diagnostics';
import {
  COMPUTER_BRIDGE_VERSION,
  ComputerError,
  type ComputerPermissions,
  type ConfirmReason,
  type ConfirmRequest,
  type DisplayInfo,
  FrameGeometryRing,
  type FrameGeometry,
  frameToGlobal,
  type HelperCommand,
  type HelperStatus,
  maskTerminalOutput,
  MAX_COMPUTER_BODY_BYTES,
  type OverlayRequest,
  parseActRequest,
  parseCommand,
  parseConfirmRequest,
  parseObserveRequest,
  parseOverlayRequest,
  type Parsed,
  toHelperCommand,
} from '../shared/computer-contract';

/** The key's form: 32 random bytes in base64url. */
export const COMPUTER_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** An overlay call with the frame's pixels already mapped to global points. */
export type OverlayCommand =
  | { op: 'state'; state: Extract<OverlayRequest, { op: 'state' }>['state']; label: string }
  | { op: 'preview'; gx: number; gy: number; label: string }
  | { op: 'cancel_preview' }
  | { op: 'answer'; text: string };

export interface ComputerBridgeDeps {
  /** This launch's key; read on every request. */
  token(): string;
  /** The helper's requests (observe, act, stop). */
  helperRequest(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
  helperStatus(): HelperStatus;
  permissions(): Promise<ComputerPermissions>;
  displays(): Promise<DisplayInfo[]>;
  busy(): boolean;
  /** The helper's input tap runs: Esc twice and taking over can stop the agent. */
  stopControls(): boolean;
  /** Shows the confirm pill and resolves with the person's answer. The target is in global points. */
  confirm(request: ConfirmRequest, target: { gx: number; gy: number } | null): Promise<{ approved: boolean; reason: ConfirmReason }>;
  overlay(command: OverlayCommand): void;
  /** The widget's interactive rects, in global points: never clicked by /act. */
  forbiddenRects(): number[][];
  /** /stop: also ends the widget's turn and clears its state. */
  stopped(): void;
  /** /act started or ended, for the tray's busy dot and the widget. */
  acting?(busy: boolean): void;
  /** The OS's keys (ComputerPlatform): the contract's names as this OS's helper
      presses them, and the chords this OS refuses besides the contract's. A Mac's are the contract's. */
  keys?: { map(keys: readonly string[]): string[]; refuses(keys: readonly string[]): boolean };
  /** POST /voice/anton: Anton's desktop tool (voice-anton.ts). Without it the route answers no_desktop. */
  voiceAnton?(body: unknown): Promise<unknown>;
}

/** A press command with the OS's keys, or the refusal: the contract's
    refusals ran already, on the contract's names. */
export function withOsKeys(command: HelperCommand, keys: ComputerBridgeDeps['keys']): { ok: true; command: HelperCommand } | { ok: false; error: 'refused_chord'; message: string } {
  if (!keys || command.op !== 'press' || !Array.isArray(command.keys)) return { ok: true, command };
  const mapped = keys.map(command.keys as string[]);
  if (keys.refuses(mapped)) return { ok: false, error: 'refused_chord', message: 'That key combination locks, logs out or opens Task Manager, so it is never sent.' };
  return { ok: true, command: { ...command, keys: mapped } };
}

export interface ComputerBridge {
  address: string;
  port: number;
  url: string;
  /** The geometry of the frames the bridge still maps. For tests and the widget. */
  geometry: FrameGeometryRing;
  /** The routes as in-process calls, for main's own callers. */
  ops: ComputerOps;
  close(): Promise<void>;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

export function keyMatches(header: string | undefined, key: string): boolean {
  if (!header || !header.startsWith('Bearer ') || !COMPUTER_KEY_PATTERN.test(key)) return false;
  const presented = Buffer.from(header.slice('Bearer '.length), 'utf-8');
  const expected = Buffer.from(key, 'utf-8');
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

function refusal(req: http.IncomingMessage, port: number, key: string): ComputerError | null {
  if (req.headers.host !== `127.0.0.1:${port}`) return new ComputerError('forbidden', 'wrong host');
  const fromBrowser = req.headers.origin !== undefined || Object.keys(req.headers).some((name) => name.startsWith('sec-fetch-'));
  if (fromBrowser) return new ComputerError('forbidden', 'requests from a web page are refused');
  if (!keyMatches(req.headers.authorization, key)) return new ComputerError('unauthorized', 'missing or invalid credential');
  return null;
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const tooLarge = () => new ComputerError('too_large', `bodies are limited to ${MAX_COMPUTER_BODY_BYTES} bytes`);
    if (Number(req.headers['content-length'] ?? 0) > MAX_COMPUTER_BODY_BYTES) {
      reject(tooLarge());
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_COMPUTER_BODY_BYTES) {
        reject(tooLarge());
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => {
      if (size > MAX_COMPUTER_BODY_BYTES) return;
      if (!size) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
      } catch {
        reject(new ComputerError('bad_command', 'the body is not JSON'));
      }
    });
  });
}

function checked<T>(parsed: Parsed<T>): T {
  if (!parsed.ok) throw new ComputerError('bad_command', parsed.message);
  return parsed.value;
}

type ActResult = Record<string, unknown> & { i: number; ok: boolean };

/** The helper's frame, minus the geometry it carries for the bridge alone. */
function publicFrame(frame: Record<string, unknown>): Record<string, unknown> {
  const { geometry: _geometry, capture: _capture, ...rest } = frame;
  return rest;
}

function geometryOf(frame: Record<string, unknown>): FrameGeometry | null {
  const g = frame.geometry as Record<string, unknown> | undefined;
  const nums = [g?.x, g?.y, g?.width_pt, g?.height_pt, frame.width, frame.height];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return { x: g!.x as number, y: g!.y as number, width_pt: g!.width_pt as number, height_pt: g!.height_pt as number, width: frame.width as number, height: frame.height as number };
}

/** The longest an /act batch may take: its waits and drags, plus room for typing and opening apps. */
export function actTimeoutMs(commands: unknown[]): number {
  const waits = commands.reduce<number>((sum, c) => {
    const ms = (c as { ms?: unknown })?.ms;
    return sum + (typeof ms === 'number' ? ms : 0);
  }, 0);
  return 60_000 + waits;
}

interface BridgeState {
  /* The helper's capture run the frames in the ring came from. */
  capture: unknown;
}

/**
 * The bridge's routes as calls, for the HTTP server and for main's own
 * callers (the voice call's steps, computer-nav.ts): the same parsing, frame
 * mapping, refusals and confirm. Each takes the route's JSON body and
 * resolves with its JSON answer; a refusal throws a ComputerError.
 */
export interface ComputerOps {
  healthz(): Promise<Record<string, unknown>>;
  observe(input: unknown): Promise<Record<string, unknown>>;
  act(input: unknown): Promise<Record<string, unknown>>;
  confirm(input: unknown): Promise<Record<string, unknown>>;
  overlay(input: unknown): Promise<Record<string, unknown>>;
  stop(): Promise<Record<string, unknown>>;
  /** Anton's desktop tool (POST /voice/anton): the contract's reply, an error one included. */
  voiceAnton(input: unknown): Promise<unknown>;
  /** What the person can see (contract v1.4): the frontmost app, Cowork included, and the windows on screen. Voice only, never over HTTP. */
  windows(): Promise<Record<string, unknown>>;
  /** To another desktop ({op: "switch", to}) or one window wherever it is ({op: "window", id, title}): contract v1.8, a Mac's helper only. v1.12: a desktop made ({op: "create"}) or one Cowork made removed ({op: "remove", space}). Voice only. */
  desktop(input: { op: 'switch'; to?: number; space?: number } | { op: 'window'; id: number; title: string } | { op: 'carry'; id: number; title: string; to?: number; space?: number } | { op: 'create' } | { op: 'remove'; space?: number; current?: boolean }): Promise<Record<string, unknown>>;
  /** Where the person's attention is (contract v1.9): front window, focused element and selection, the element under the pointer, the clipboard's change count. A Mac's helper only. Voice only. */
  attention(): Promise<Record<string, unknown>>;
  /** A window moved, sized, tiled, minimized, restored, closed or raised by its number (contract v1.10). A Mac's helper only. Voice only. */
  windowStep(input: { op: string; id: number; title?: string; x?: number; y?: number; width?: number; height?: number; side?: string }): Promise<Record<string, unknown>>;
  /** The front app's menu item by its path, pressed (contract v1.10). A Mac's helper only. Voice only. */
  menu(input: { path: string[] }): Promise<Record<string, unknown>>;
  /** computer-map.1's window read (contract v1.13): one app's window as Accessibility nodes, and its menu bar. Read-only; a Mac's helper only. Absent on an older helper. */
  mapWindow?(input: { pid: number; level: 1 | 2; window_title?: string; root?: string[]; menu_depth?: number; menu_path?: string[]; max_nodes?: number; deadline_ms?: number; structure_only?: boolean; text_max?: number; terminal_tail?: boolean }): Promise<Record<string, unknown>>;
  /** The geometry of the frames still mapped. */
  geometry: FrameGeometryRing;
}

// The window list is one CGWindowList call: quick, or the helper is stuck.
const WINDOWS_TIMEOUT_MS = 3000;
// A desktop switch: a Space at a time, each waited for (1.5 s at most), then the window raised.
const DESKTOP_TIMEOUT_MS = 12_000;
// An attention read is a few Accessibility reads, each timed out at 0.1 s.
const ATTENTION_TIMEOUT_MS = 1500;
// A window's map read: the helper's own budget (at most 4 s, 1.2 s by default) and a first read's settle for web content.
const MAP_WINDOW_TIMEOUT_MS = 8000;
// A window step or a menu press: a few Accessibility calls.
const WINDOW_STEP_TIMEOUT_MS = 3000;

export function createComputerOps(deps: ComputerBridgeDeps): ComputerOps {
  const ring = new FrameGeometryRing();
  const state: BridgeState = { capture: undefined };
  return {
    windows: () => deps.helperRequest('windows', {}, WINDOWS_TIMEOUT_MS),
    desktop: (input) => deps.helperRequest('desktop', { ...input }, DESKTOP_TIMEOUT_MS),
    attention: () => deps.helperRequest('attention', {}, ATTENTION_TIMEOUT_MS),
    windowStep: (input) => deps.helperRequest('window', { ...input }, WINDOW_STEP_TIMEOUT_MS),
    menu: (input) => deps.helperRequest('menu', { path: input.path }, WINDOW_STEP_TIMEOUT_MS),
    mapWindow: (input) => deps.helperRequest('map_window', { ...input }, MAP_WINDOW_TIMEOUT_MS),
    geometry: ring,
    async healthz() {
      const [permissions, displays] = await Promise.all([deps.permissions(), deps.displays().catch(() => [])]);
      return {
        ok: true, version: COMPUTER_BRIDGE_VERSION, helper: deps.helperStatus(), permissions, displays, busy: deps.busy(),
        stop_controls: deps.stopControls(),
      };
    },
    async observe(input: unknown) {
      const body = checked(parseObserveRequest(input));
      const result = await deps.helperRequest('observe', { ...body }, body.timeout_ms + 15_000);
      const frame = result.frame as Record<string, unknown> | null | undefined;
      if (frame && typeof frame.seq === 'number') {
        // A new capture run (a restart, another display): the older frames no longer map the screen.
        if (frame.capture !== undefined && frame.capture !== state.capture) {
          ring.clear();
          state.capture = frame.capture;
        }
        const g = geometryOf(frame);
        if (g) ring.add(frame.seq, g);
      }
      // `stopped`: the stop that was pending when this observe began; the helper cleared it.
      // v1.7: a terminal's output leaves the desktop with its secrets masked.
      return {
        ok: true, ...result, frame: frame ? publicFrame(frame) : null, stopped: result.stopped ?? null,
        ...(result.elements ? { elements: maskTerminalOutput(result.elements) } : {}),
      };
    },
    async act(input: unknown) {
      const body = checked(parseActRequest(input));
      const geometry = ring.get(body.frame_seq);
      const mapped: HelperCommand[] = [];
      let failure: ActResult | null = null;
      for (const [i, raw] of body.commands.entries()) {
        const parsed = parseCommand(raw);
        if (!parsed.ok) {
          failure = { i, ok: false, error: 'bad_command', message: parsed.message };
          break;
        }
        const cmd = parsed.value;
        const needsMapping = cmd.op === 'move' || cmd.op === 'click' || cmd.op === 'drag' || cmd.op === 'scroll';
        if (needsMapping && !geometry) {
          failure = { i, ok: false, error: 'no_frame_mapping', message: `frame ${body.frame_seq} is no longer mapped; observe again` };
          break;
        }
        const converted = toHelperCommand(cmd, geometry ?? { x: 0, y: 0, width_pt: 1, height_pt: 1, width: 1, height: 1 });
        const out = converted.ok ? withOsKeys(converted.command, deps.keys) : converted;
        if (!out.ok) {
          failure = { i, ok: false, error: out.error, message: out.message };
          break;
        }
        mapped.push(out.command);
      }
      let results: ActResult[] = [];
      let stopped: unknown = null;
      let lastSeq: unknown = ring.latest()?.seq ?? body.frame_seq;
      if (mapped.length) {
        deps.acting?.(true);
        try {
          const answer = await deps.helperRequest('act', {
            commands: mapped,
            table_id: body.table_id,
            forbidden_rects: deps.forbiddenRects(),
          }, actTimeoutMs(mapped)).catch(async (error: unknown) => {
            // A batch that outlived its time must not keep acting after anton gave up on it.
            if (error instanceof ComputerError && error.code === 'timeout') await deps.helperRequest('stop', {}, 5000).catch(() => undefined);
            throw error;
          });
          results = (answer.results as ActResult[] | undefined) ?? [];
          stopped = answer.stopped ?? null;
          lastSeq = answer.last_seq ?? lastSeq;
        } finally {
          deps.acting?.(false);
        }
      }
      const ranClean = results.length === mapped.length && results.every((r) => r.ok);
      if (failure && ranClean) results.push(failure);
      // Whatever did not run reads as skipped, one entry per command.
      for (let i = results.length; i < body.commands.length; i += 1) results.push({ i, ok: false, error: 'skipped' });
      return { ok: true, results, stopped, last_seq: lastSeq };
    },
    async confirm(input: unknown) {
      const body = checked(parseConfirmRequest(input));
      let target: { gx: number; gy: number } | null = null;
      if (body.target) {
        const g = ring.get(body.target.frame_seq);
        if (g) {
          const p = frameToGlobal(g, body.target.x, body.target.y);
          target = { gx: p.x, gy: p.y };
        }
      }
      const answer = await deps.confirm(body, target);
      return { ok: true, approved: answer.approved, reason: answer.reason };
    },
    async overlay(input: unknown) {
      const body = checked(parseOverlayRequest(input));
      if (body.op === 'preview') {
        const g = ring.get(body.frame_seq);
        if (g) {
          const p = frameToGlobal(g, body.x, body.y);
          deps.overlay({ op: 'preview', gx: p.x, gy: p.y, label: body.label });
        }
      } else {
        deps.overlay(body);
      }
      return { ok: true };
    },
    async voiceAnton(input: unknown) {
      if (!deps.voiceAnton) {
        const b = (input && typeof input === 'object' ? input : {}) as { id?: unknown; op?: unknown };
        return { ok: false, id: typeof b.id === 'string' ? b.id : '', op: typeof b.op === 'string' ? b.op : '', error: { code: 'no_desktop', message: "This desktop doesn't take Anton's requests." } };
      }
      return deps.voiceAnton(input);
    },
    async stop() {
      try {
        await deps.helperRequest('stop', {}, 5000);
      } finally {
        deps.stopped();
      }
      return { ok: true };
    },
  };
}

async function route(ops: ComputerOps, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const method = req.method ?? 'GET';
  const { pathname } = new URL(req.url ?? '/', 'http://127.0.0.1');

  if (method === 'GET' && pathname === '/healthz') {
    sendJson(res, 200, await ops.healthz());
    return;
  }
  if (method !== 'POST') throw new ComputerError('not_found', `no route for ${method} ${pathname}`);

  switch (pathname) {
    case '/observe':
      sendJson(res, 200, await ops.observe(await readBody(req)));
      return;
    case '/act':
      sendJson(res, 200, await ops.act(await readBody(req)));
      return;
    case '/confirm':
      sendJson(res, 200, await ops.confirm(await readBody(req)));
      return;
    case '/overlay':
      sendJson(res, 200, await ops.overlay(await readBody(req)));
      return;
    // Anton's desktop tool: always 200 with the contract's reply, an error one included.
    case '/voice/anton':
      sendJson(res, 200, await ops.voiceAnton(await readBody(req)));
      return;
    case '/stop':
      await readBody(req).catch(() => undefined);
      sendJson(res, 200, await ops.stop());
      return;
    default:
      throw new ComputerError('not_found', `no route for ${method} ${pathname}`);
  }
}

/** Starts the bridge on 127.0.0.1 and a free port. */
export function startComputerBridge(deps: ComputerBridgeDeps): Promise<ComputerBridge> {
  const ops = createComputerOps(deps);
  const server = http.createServer((req, res) => {
    const port = (server.address() as AddressInfo).port;
    const refused = refusal(req, port, deps.token());
    if (refused) {
      diagnostic('main.computer-bridge', 'WARNING', `computer_bridge_refused_${refused.code}`, { status: refused.status });
      req.resume();
      sendJson(res, refused.status, refused.body());
      return;
    }
    route(ops, req, res).catch((error: unknown) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof ComputerError) {
        if (error.code === 'too_large') res.setHeader('connection', 'close');
        sendJson(res, error.status, error.body());
        return;
      }
      diagnostic('main.computer-bridge', 'ERROR', 'computer_bridge_route_failed', error);
      sendJson(res, 500, { ok: false, error: 'internal', message: 'the computer bridge failed to answer' });
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 0;
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      server.off('error', reject);
      const { address, port } = server.address() as AddressInfo;
      resolve({
        address,
        port,
        url: `http://127.0.0.1:${port}`,
        geometry: ops.geometry,
        ops,
        close: () => new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
      });
    });
  });
}
