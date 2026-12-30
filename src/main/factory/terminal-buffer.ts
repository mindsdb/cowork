/*
 * A hosted tab's Terminal output, kept in desktop main so it outlives the tab
 * and the pty host. Each chunk gets the next seq; the oldest chunks drop once
 * the buffer holds more than its bound in characters, keeping at least the
 * newest one. Each chunk keeps the pty's size when claude wrote it, so a view
 * that mounts at another size replays it at the size it was drawn for. A view
 * that mounts reads a page after the last seq it drew, then takes the live
 * stream from the page's next seq, as Code mode's Terminal does over the
 * sidecar's TerminalBuffer.
 */

import type { TerminalChunk, TerminalPage, TerminalSize } from '../../shared/factory-launch';

export const MAX_TERMINAL_BUFFER_CHARS = 4 * 1024 * 1024;

export class TerminalBuffer {
  private readonly items: TerminalChunk[] = [];
  private chars = 0;
  private lastSeq = 0;
  private status: TerminalPage['status'] = 'running';
  private exitCode: number | null = null;

  constructor(private readonly maxChars: number = MAX_TERMINAL_BUFFER_CHARS) {}

  get hasOutput(): boolean {
    return this.items.length > 0;
  }

  append(data: string, size?: TerminalSize): TerminalChunk | null {
    if (this.status !== 'running' || data === '') return null;
    this.lastSeq += 1;
    const chunk: TerminalChunk = size ? { seq: this.lastSeq, data, size } : { seq: this.lastSeq, data };
    this.items.push(chunk);
    this.chars += data.length;
    while (this.chars > this.maxChars && this.items.length > 1) {
      this.chars -= this.items.shift()!.data.length;
    }
    return chunk;
  }

  clear(): void {
    this.items.length = 0;
    this.chars = 0;
  }

  finish(exitCode: number | null): void {
    this.status = 'exited';
    this.exitCode = exitCode;
  }

  page(after = 0): TerminalPage {
    return {
      items: this.items.filter((item) => item.seq > after),
      firstSeq: this.items.length > 0 ? this.items[0].seq : this.lastSeq,
      nextSeq: this.lastSeq,
      status: this.status,
      exitCode: this.exitCode,
    };
  }
}
