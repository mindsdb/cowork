/*
 * Screenshots for anton's browser tool.
 *
 * Main captures the view, scales it to at most MAX_SCREENSHOT_WIDTH pixels
 * wide (the width the web pod uses too), and draws the element numbers into
 * the bitmap itself, from boxes the page read returned at capture time. Nothing
 * is drawn into the page, so a page never sees the labels. Element ids are
 * integers, so a small built-in digit font is enough.
 */

import { BridgeError, MAX_SCREENSHOT_WIDTH } from '../shared/browser-contract';
import type { Box, ElementBox, LocateResult } from './browser-page-script';

/** A raw 32-bit bitmap as nativeImage.toBitmap() gives it: 4 bytes a pixel, row by row. */
export interface Bitmap {
  data: Buffer;
  width: number;
  height: number;
}

/* 3x5 digit glyphs, one string per row. */
const DIGITS: Record<string, string[]> = {
  0: ['111', '101', '101', '101', '111'],
  1: ['010', '110', '010', '010', '111'],
  2: ['111', '001', '111', '100', '111'],
  3: ['111', '001', '111', '001', '111'],
  4: ['101', '101', '111', '001', '001'],
  5: ['111', '100', '111', '001', '111'],
  6: ['111', '100', '111', '101', '111'],
  7: ['111', '001', '001', '001', '001'],
  8: ['111', '101', '111', '101', '111'],
  9: ['111', '101', '111', '001', '111'],
};

const SCALE = 2;
const PAD = 2;
const GAP = 2;
export const LABEL_HEIGHT = 5 * SCALE + 2 * PAD;

/* Magenta reads on light and dark pages, and has the same red and blue, so the
   bitmap's channel order can't change it. */
const LABEL_COLOR = [0xc0, 0x1a, 0xc0, 0xff] as const;
const TEXT_COLOR = [0xff, 0xff, 0xff, 0xff] as const;

function setPixel(bitmap: Bitmap, x: number, y: number, color: readonly number[]): void {
  if (x < 0 || y < 0 || x >= bitmap.width || y >= bitmap.height) return;
  const at = (y * bitmap.width + x) * 4;
  bitmap.data[at] = color[0];
  bitmap.data[at + 1] = color[1];
  bitmap.data[at + 2] = color[2];
  bitmap.data[at + 3] = color[3];
}

/* Fills only the part of the rectangle inside the bitmap, so a page's huge
   element box costs no more than the bitmap's own size. A rectangle with a
   value that isn't finite draws nothing. */
function fill(bitmap: Bitmap, x: number, y: number, width: number, height: number, color: readonly number[]): void {
  if (![x, y, width, height].every(Number.isFinite)) return;
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const right = Math.min(bitmap.width, x + width);
  const bottom = Math.min(bitmap.height, y + height);
  for (let row = top; row < bottom; row += 1) {
    for (let col = left; col < right; col += 1) setPixel(bitmap, col, row, color);
  }
}

export function labelWidth(id: number): number {
  const digits = String(id).length;
  return digits * 3 * SCALE + (digits - 1) * GAP + 2 * PAD;
}

/** Outlines each box and draws its number in a tag at its top-left corner, kept
    inside the image. Boxes are in the bitmap's pixels. */
export function drawLabels(bitmap: Bitmap, boxes: ElementBox[]): void {
  for (const box of boxes) {
    const x = Math.round(box.x);
    const y = Math.round(box.y);
    const width = Math.round(box.width);
    const height = Math.round(box.height);
    fill(bitmap, x, y, width, 1, LABEL_COLOR);
    fill(bitmap, x, y + height - 1, width, 1, LABEL_COLOR);
    fill(bitmap, x, y, 1, height, LABEL_COLOR);
    fill(bitmap, x + width - 1, y, 1, height, LABEL_COLOR);
    const tagWidth = labelWidth(box.id);
    const tagX = Math.max(0, Math.min(x, bitmap.width - tagWidth));
    const tagY = Math.max(0, Math.min(y, bitmap.height - LABEL_HEIGHT));
    fill(bitmap, tagX, tagY, tagWidth, LABEL_HEIGHT, LABEL_COLOR);
    let penX = tagX + PAD;
    for (const digit of String(box.id)) {
      DIGITS[digit].forEach((row, rowIndex) => {
        [...row].forEach((bit, colIndex) => {
          if (bit === '1') fill(bitmap, penX + colIndex * SCALE, tagY + PAD + rowIndex * SCALE, SCALE, SCALE, TEXT_COLOR);
        });
      });
      penX += 3 * SCALE + GAP;
    }
  }
}

/** The width a screenshot of a viewport this wide is scaled to. */
export function screenshotWidth(viewportWidth: number): number {
  return Math.max(1, Math.min(MAX_SCREENSHOT_WIDTH, Math.round(viewportWidth)));
}

/** Page CSS pixels per screenshot pixel: how `coords: "screenshot"` points scale back. */
export function screenshotScale(viewportWidth: number): number {
  return viewportWidth / screenshotWidth(viewportWidth);
}

/** The part of nativeImage this module uses. */
export interface ImageLike {
  getSize(): { width: number; height: number };
  resize(options: { width: number; quality?: 'good' | 'better' | 'best' }): ImageLike;
  toBitmap(): Buffer;
  toJPEG(quality: number): Buffer;
}

export interface Screenshot {
  jpeg: Buffer;
  width: number;
  height: number;
  /** The element a close-up shows, sent back as x-image-element. */
  element?: number;
}

/* A close-up shows its element with this much of the page around it, in CSS
   pixels, enlarged at most CLOSE_UP_MAX_SCALE times. */
export const CLOSE_UP_MARGIN = 24;
export const CLOSE_UP_MAX_SCALE = 3;

export function jpegQuality(raw: string | null): number {
  const quality = raw === null ? 70 : Number(raw);
  return Number.isInteger(quality) && quality >= 1 && quality <= 100 ? quality : 70;
}

/**
 * The capture scaled to the screenshot width, with labels drawn when `boxes`
 * is given (boxes in page CSS pixels, read at capture time), as a JPEG.
 */
export function renderScreenshot(
  capture: ImageLike,
  viewportWidth: number,
  boxes: ElementBox[] | null,
  quality: number,
  fromBitmap: (bitmap: Buffer, size: { width: number; height: number }) => ImageLike,
): Screenshot {
  const width = screenshotWidth(viewportWidth);
  const scaled = capture.resize({ width, quality: 'good' });
  const size = scaled.getSize();
  if (!boxes || !boxes.length) return { jpeg: scaled.toJPEG(quality), ...size };
  const data = scaled.toBitmap();
  if (data.length !== size.width * size.height * 4) return { jpeg: scaled.toJPEG(quality), ...size };
  const factor = size.width / viewportWidth;
  drawLabels({ data, ...size }, boxes.map((box) => ({
    id: box.id,
    x: box.x * factor,
    y: box.y * factor,
    width: box.width * factor,
    height: box.height * factor,
  })));
  return { jpeg: fromBitmap(data, size).toJPEG(quality), ...size };
}

/** How long a close-up waits for the page to settle after scrolling to its element. */
export const CLOSE_UP_SCROLL_QUIET_MS = 1_000;
/* Then it reads the element this often until its box is the same twice in a
   row, at most this many times (1 s), as a step does before its click. */
const CLOSE_UP_STILL_MS = 100;
const CLOSE_UP_STILL_READS = 10;

/**
 * The area a close-up of element `id` shows (closeUpArea), after scrolling
 * the page to the element when it is not wholly on the screen, as a step on
 * it does. `locate(reveal)` reads the element, scrolled to the centre with
 * `reveal`; `settle` waits for the page after that scroll.
 */
export async function closeUpTarget(
  id: number, locate: (reveal: boolean) => Promise<LocateResult>, settle: () => Promise<void>,
  pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<Box> {
  let located = await locate(false);
  if (located.found && located.shown && !located.inViewport) {
    await locate(true);
    await settle();
    located = await locate(false);
    for (let read = 0; read < CLOSE_UP_STILL_READS && located.found; read += 1) {
      await pause(CLOSE_UP_STILL_MS);
      const was = located.box;
      located = await locate(false);
      if (located.found && Math.max(
        Math.abs(located.box.x - was.x), Math.abs(located.box.y - was.y),
        Math.abs(located.box.width - was.width), Math.abs(located.box.height - was.height),
      ) < 1) break;
    }
  }
  return closeUpArea(located, id);
}

/**
 * The part of the viewport a close-up of element `id` shows: its box plus
 * CLOSE_UP_MARGIN, cut to the viewport, in whole CSS pixels. An element not
 * on the screen or with no box gets bad_request, one gone from the page
 * stale_element.
 */
export function closeUpArea(located: LocateResult, id: number): Box {
  if (!located.found) throw new BridgeError('stale_element', `element ${id} is no longer on the page`);
  const { box, viewport } = located;
  const left = Math.max(0, Math.floor(box.x - CLOSE_UP_MARGIN));
  const top = Math.max(0, Math.floor(box.y - CLOSE_UP_MARGIN));
  const right = Math.min(viewport.width, Math.ceil(box.x + box.width + CLOSE_UP_MARGIN));
  const bottom = Math.min(viewport.height, Math.ceil(box.y + box.height + CLOSE_UP_MARGIN));
  if (!located.shown || !located.inViewport || box.width <= 0 || box.height <= 0 || right <= left || bottom <= top) {
    throw new BridgeError('bad_request', `element ${id} can't be shown on the screen: it is hidden, or a panel cuts it off; scroll that panel, then ask again`);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The capture of a close-up's area, enlarged up to CLOSE_UP_MAX_SCALE times
    and at most MAX_SCREENSHOT_WIDTH wide, with no labels, as a JPEG. */
export function renderCloseUp(capture: ImageLike, area: Box, quality: number, element: number): Screenshot {
  const width = Math.max(1, Math.min(MAX_SCREENSHOT_WIDTH, Math.round(area.width * CLOSE_UP_MAX_SCALE)));
  const scaled = capture.resize({ width, quality: 'best' });
  return { jpeg: scaled.toJPEG(quality), ...scaled.getSize(), element };
}
