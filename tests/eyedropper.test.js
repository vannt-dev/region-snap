const assert = require("node:assert/strict");
const test = require("node:test");
const annotations = require("../annotations.js");

// A 3 × 2 RGBA buffer, laid out like ImageData: row by row, four bytes a pixel.
const image = {
  width: 3,
  height: 2,
  data: Uint8ClampedArray.from([
    // Row 0: red, green, blue.
    239, 68, 68, 255, 34, 197, 94, 255, 59, 130, 246, 255,
    // Row 1: black, white, half-transparent yellow.
    0, 0, 0, 255, 255, 255, 255, 255, 250, 204, 21, 128,
  ]),
};

test("the eyedropper is a tool of the overlay that makes no mark", () => {
  assert.equal(annotations.TOOLS.includes(annotations.EYEDROPPER), false);
  assert.equal(annotations.EYEDROPPER, "eyedropper");
  assert.equal(
    annotations.createMark(
      annotations.EYEDROPPER,
      { x: 0, y: 0 },
      { x: 50, y: 50 },
      {
        left: 0,
        top: 0,
        width: 100,
        height: 100,
      },
    ),
    null,
  );
});

test("a pixel is read from its row and column of the buffer", () => {
  assert.deepEqual(annotations.pixelColor(image, 0, 0), {
    red: 239,
    green: 68,
    blue: 68,
    alpha: 255,
  });
  assert.deepEqual(annotations.pixelColor(image, 2, 0), {
    red: 59,
    green: 130,
    blue: 246,
    alpha: 255,
  });
  assert.deepEqual(annotations.pixelColor(image, 1, 1), {
    red: 255,
    green: 255,
    blue: 255,
    alpha: 255,
  });
  assert.deepEqual(annotations.pixelColor(image, 2, 1), {
    red: 250,
    green: 204,
    blue: 21,
    alpha: 128,
  });
});

test("a pixel off the buffer, or no buffer, reads as no colour", () => {
  for (const [x, y] of [
    [-1, 0],
    [3, 0],
    [0, 2],
    [0.5, 0],
    [Number.NaN, 0],
  ]) {
    assert.equal(annotations.pixelColor(image, x, y), null, `${x}, ${y}`);
  }
  assert.equal(annotations.pixelColor(null, 0, 0), null);
  assert.equal(annotations.pixelColor({ width: 2, height: 2, data: [1, 2, 3] }, 1, 1), null);
});

test("an opaque colour is written as HEX and rgb()", () => {
  const red = annotations.pixelColor(image, 0, 0);
  assert.equal(annotations.hexColor(red), "#ef4444");
  assert.equal(annotations.rgbColor(red), "rgb(239, 68, 68)");
  const black = annotations.pixelColor(image, 0, 1);
  assert.equal(annotations.hexColor(black), "#000000");
  assert.equal(annotations.rgbColor(black), "rgb(0, 0, 0)");
});

test("a see-through pixel keeps its alpha in both forms", () => {
  const yellow = annotations.pixelColor(image, 2, 1);
  assert.equal(annotations.hexColor(yellow), "#facc1580");
  assert.equal(annotations.rgbColor(yellow), "rgba(250, 204, 21, 0.5)");
  assert.equal(annotations.rgbColor({ red: 1, green: 2, blue: 3, alpha: 0 }), "rgba(1, 2, 3, 0)");
});

test("a click is mapped to the image pixel under it", () => {
  const box = { left: 100, top: 50, width: 200, height: 100 };
  // The image has twice the pixels of the box, as on a 2× display.
  const size = { width: 400, height: 200 };
  assert.deepEqual(annotations.imagePixel({ x: 100, y: 50 }, box, size), { x: 0, y: 0 });
  assert.deepEqual(annotations.imagePixel({ x: 150.4, y: 75.9 }, box, size), { x: 100, y: 51 });
  // The right and bottom edges belong to the last pixel, not one past it.
  assert.deepEqual(annotations.imagePixel({ x: 300, y: 150 }, box, size), { x: 399, y: 199 });
  // At one image pixel per CSS pixel the point is the pixel.
  assert.deepEqual(
    annotations.imagePixel(
      { x: 12.7, y: 3.2 },
      { left: 0, top: 0, width: 40, height: 30 },
      {
        width: 40,
        height: 30,
      },
    ),
    { x: 12, y: 3 },
  );
});

test("a click outside the box, or an empty image, maps to no pixel", () => {
  const box = { left: 100, top: 50, width: 200, height: 100 };
  const size = { width: 200, height: 100 };
  assert.equal(annotations.imagePixel({ x: 99, y: 60 }, box, size), null);
  assert.equal(annotations.imagePixel({ x: 120, y: 151 }, box, size), null);
  assert.equal(annotations.imagePixel({ x: 120, y: 60 }, { ...box, width: 0 }, size), null);
  assert.equal(annotations.imagePixel({ x: 120, y: 60 }, box, { width: 0, height: 100 }), null);
  assert.equal(annotations.imagePixel(null, box, size), null);
});
