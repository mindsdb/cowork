import { describe, expect, it } from 'vitest';

import { zoomedSize } from './ImageZoom';

const ROOM = { width: 1200, height: 600 };

describe('zoomedSize', () => {
  it('fits a large screenshot to the room, never below the size the page showed it at', () => {
    expect(zoomedSize({ width: 2880, height: 1600 }, ROOM, { width: 900, height: 500 }, false, false)).toEqual({ width: 1080, height: 600 });
  });

  it('shows a small raster image at its own pixels, never above them', () => {
    expect(zoomedSize({ width: 120, height: 80 }, ROOM, { width: 120, height: 80 }, false, false)).toEqual({ width: 120, height: 80 });
  });

  it('keeps a tall screenshot at the page\'s size when that is larger than the room, so the view scrolls', () => {
    expect(zoomedSize({ width: 1440, height: 4000 }, ROOM, { width: 900, height: 2500 }, false, false)).toEqual({ width: 900, height: 2500 });
  });

  it('scales a vector image up to fill the room', () => {
    expect(zoomedSize({ width: 600, height: 400 }, ROOM, { width: 600, height: 400 }, true, false)).toEqual({ width: 900, height: 600 });
  });

  it('keeps a tall diagram at the page\'s size when the room is shorter', () => {
    expect(zoomedSize({ width: 140, height: 750 }, ROOM, { width: 140, height: 750 }, true, false)).toEqual({ width: 140, height: 750 });
  });

  it('keeps a diagram at least the page\'s size in both directions when the page\'s box has a slightly different shape', () => {
    // The natural size is whole pixels, while the page lays the drawing out at its own shape.
    const size = zoomedSize({ width: 141, height: 1157 }, ROOM, { width: 140.4, height: 1153.6 }, true, false);
    expect(size.width).toBeGreaterThanOrEqual(140.4);
    expect(size.height).toBeGreaterThanOrEqual(1153.6);
    expect(size).toEqual({ width: 141, height: 1154 });
  });

  it('shows the image\'s own pixels at Actual size', () => {
    expect(zoomedSize({ width: 2880, height: 1600 }, ROOM, { width: 900, height: 500 }, false, true)).toEqual({ width: 2880, height: 1600 });
    expect(zoomedSize({ width: 600, height: 400 }, ROOM, { width: 600, height: 400 }, true, true)).toEqual({ width: 600, height: 400 });
  });
});
